// Shared vaults (M-of-N), for the extension and the phone app. Everything here works on an
// explicit vault address: a member usually joins a vault that somebody else created, so
// nothing may assume the wallet's own vault. Keys stay with the caller, which passes `sign`.
import { SOLANA_PROGRAM_ID, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "./solana-net.js";
import {
  ACTION_REMOVE_SIGNER, ACTION_SET_BACKUP, ACTION_SET_INVITE, ACTION_SET_THRESHOLD, ACTION_ADD_SIGNER, CANCEL_RECOVERY, MAX_EXPIRY_SLOTS, MAX_MSIG_MEMBERS, MODE_MULTISIG,
  MLDSA_PK_LEN, MPREP_COMPACT_LEN, MPREP_EXPAND_STEPS, MPREP_LEN, MPREP_RENT, PROP_ACTIVE, SLOT_ACTIVE, SLOT_INVITED,
  TAG_ACCEPT_INVITE, TAG_APPROVE_PROPOSAL, TAG_CANCEL_PROPOSAL, TAG_CREATE_PROPOSAL, TAG_ENABLE_MULTISIG,
  approvalsNeeded, associatedTokenAddress, b58decode, b58encode, bytesToHex, cancelProposalData, describeAction, enableMultisigBody, enableMultisigBodyMldsa, encodeSharedInvite, executeProposalData,
  expiryFor, findMprepPda, findMsigPda, findProposalPda, findPursePda, hexTo32, mldsaPendingHash, mldsaPreparedReady, msigIsMldsa, msigMessage, multisigInstruction, multisigInstructionMldsa, parseMemberCode, pendingHash, proposalActionHash, proposalIsCurrent,
  readMode, readMsigMembers, readMsigState, readNonce, readProposal, readRecoveryReady, removeSignerAction, removeSignerActionMldsa, schemeOfVault,
  setInviteAction, setInviteActionMldsa, setThresholdAction, solTransferAction, splTransferAction,
  type MemberCode, type MsigMemberView, type MsigState, type PreviewLine, type ProposalView,
} from "./solana-vault.js";
import { accountKind, formatToken, parseDecimal } from "./solana-ux.js";
import { V1_COMPUTE_UNITS, V1_LOADED_DATA, compileV1 } from "./solana-v1.js";

export type SharedRpc = <T>(method: string, params: unknown[]) => Promise<T>;
/** Public keys this wallet signs with. Pure ML-DSA vaults use `mldsa`; Falcon vaults use `ed` and `falcon`. */
export interface SharedMe { ed: Uint8Array; falcon: Uint8Array; mldsa?: Uint8Array }
export type SharedSign = (message: Uint8Array) => Promise<{ edSig: Uint8Array; falcon: Uint8Array }> | { edSig: Uint8Array; falcon: Uint8Array };

/** 32-byte id the member list stores: Ed25519 for Falcon vaults, sha256(pk) for pure ML-DSA. */
export function sharedMemberId(me: SharedMe, scheme: "falcon" | "mldsa"): Uint8Array {
  if (scheme === "mldsa") {
    if (!me.mldsa || me.mldsa.length !== MLDSA_PK_LEN) throw new Error("This wallet has no extra-strong key for that vault.");
    return mldsaPendingHash(me.mldsa);
  }
  return me.ed;
}

/** A vault somebody else owns that this wallet joined, or was invited to. */
export interface SharedMembership {
  vault: string;
  signerIndex: number;
  /** Key the vault knows this wallet by. It stays the same when the wallet changes its own keys later. */
  signingIndex: number;
  cluster: string;
}

export type SharedStepKind =
  | { kind: "accept"; vault: string; signerIndex: number; ed?: string; falconHash?: string }
  | { kind: "approve" | "cancel" | "execute"; proposalId: string }
  | { kind: "createSol"; to: string; amount: string }
  /** `token` is the coin's address; `amount` is what people type, in whole coins. */
  | { kind: "createToken"; to: string; token: string; amount: string }
  | { kind: "setThreshold"; threshold: number }
  | { kind: "inviteMember"; ed: string; falconHash: string }
  | { kind: "removeMember"; ed: string }
  | { kind: "cancelRecovery" };
/** Every step may name the vault it is for. Without one it is the wallet's own vault. */
export type SharedStep = SharedStepKind & { vault?: string };

export interface SharedMemberView {
  index: number;
  ed: string;
  active: boolean;
  you: boolean;
  /** The line to send this person. Only while they have not joined. */
  invite?: string;
}
export interface SharedProposalView {
  id: string;
  title: string;
  lines: PreviewLine[];
  threshold: number;
  approvals: number;
  approvedBy: string[];
  youApproved: boolean;
  expired: boolean;
  /** A member was removed after it was opened, so it can never run. Anyone may clear it. */
  stale: boolean;
  slotsLeft: number;
  /** Enough members approved and it can still run. */
  ready: boolean;
}
export interface SharedToken { mint: string; account: string; program: string; amount: string; decimals: number }
export interface SharedVaultView {
  vault: string;
  exists: boolean;
  shared: boolean;
  /** Falcon hybrid, or pure ML-DSA. Empty vaults stay Falcon until the chain says otherwise. */
  scheme: "falcon" | "mldsa";
  /** This wallet's place in the vault, read from the chain. Null when it is not in the list. */
  signerIndex: number | null;
  /** False while an invite is still waiting to be accepted. */
  joined: boolean;
  threshold: number;
  members: SharedMemberView[];
  proposals: SharedProposalView[];
  recoveryPending: boolean;
  recoverySlotsLeft: number;
  /** Lamports that can leave the vault. */
  sol: string;
  /** Most lamports one proposal can send: the vault keeps SOL in two places. */
  maxSend: string;
  tokens: SharedToken[];
}

const TIME_UP = "Time is up for this proposal. Start it again.";
const STALE = "A member was removed after this was proposed, so it cannot run. Propose it again.";
const SLOT_SECONDS = 0.4;
/**
 * A proposal dies with the deadline its author signed, so this asks for most of the
 * program's 300 slots. The rest covers a node that is some slots behind.
 */
const PROPOSAL_SLOTS = 240n;

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);
const shortKey = (key: string) => `${key.slice(0, 4)}…${key.slice(-4)}`;
export const memberName = (member: { index: number; you?: boolean }) => (member.you ? "You" : member.index === 0 ? "Owner" : `Member ${member.index}`);

export function timeLeftText(slots: number): string {
  if (slots <= 0) return "Time is up";
  const seconds = Math.round(slots * SLOT_SECONDS);
  if (seconds < 90) return `${Math.max(1, seconds)} seconds left`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes} minutes left`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} hours left` : `${Math.round(hours / 24)} days left`;
}

// ---------------------------------------------------------------- chain reads

interface Account { data: Uint8Array; owner: string; lamports: bigint; executable: boolean }

function base64Bytes(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));
}

/** Confirmed, not finalized: a proposal lives about a minute and a half, and finality takes a good part of that. */
async function readAccounts(rpc: SharedRpc, keys: Uint8Array[]): Promise<(Account | null)[]> {
  const out: (Account | null)[] = [];
  for (let i = 0; i < keys.length; i += 100) {
    const page = await rpc<{ value: ({ data: [string, string]; owner: string; lamports: number; executable?: boolean } | null)[] }>(
      "getMultipleAccounts", [keys.slice(i, i + 100).map(b58encode), { encoding: "base64", commitment: "confirmed" }],
    );
    for (const row of page.value) out.push(row ? { data: base64Bytes(row.data[0]), owner: row.owner, lamports: BigInt(row.lamports), executable: !!row.executable } : null);
  }
  return out;
}

const readSlot = async (rpc: SharedRpc) => BigInt(await rpc<number>("getSlot", [{ commitment: "confirmed" }]));

function vaultKey(address: string): Uint8Array {
  let key: Uint8Array;
  try { key = b58decode(address.trim()); } catch { throw new Error("That is not a Solana address."); }
  if (key.length !== 32) throw new Error("That is not a Solana address.");
  return key;
}

interface SharedAccounts { vault: Uint8Array; vaultAccount: Account; msig: Uint8Array; members: MsigMemberView[]; config: MsigState; scheme: "falcon" | "mldsa" }

async function readShared(rpc: SharedRpc, address: string): Promise<SharedAccounts> {
  const vault = vaultKey(address);
  const msig = findMsigPda(vault).address;
  const [vaultAccount, config] = await readAccounts(rpc, [vault, msig]);
  if (!vaultAccount || vaultAccount.owner !== SOLANA_PROGRAM_ID) throw new Error("There is no vault at that address on this network.");
  if (readMode(vaultAccount.data) !== MODE_MULTISIG || !config || config.owner !== SOLANA_PROGRAM_ID) throw new Error("That vault is not shared yet.");
  const scheme = schemeOfVault(vaultAccount.data);
  if (scheme === "mldsa" && !msigIsMldsa(config.data)) throw new Error("That vault is not shared yet.");
  return { vault, vaultAccount, msig, members: readMsigMembers(config.data), config: readMsigState(config.data), scheme };
}

/** Where these keys sit in the member list. The chain decides; a stored number can be out of date. */
export function signerIndexOf(members: MsigMemberView[], ed: Uint8Array): number {
  const mine = members.find((member) => sameBytes(member.ed, ed));
  if (!mine) throw new Error("This wallet is not a member of that vault.");
  if (mine.state !== SLOT_ACTIVE) throw new Error("Accept the invite first. Then you can act in this vault.");
  return mine.index;
}

async function readPools(rpc: SharedRpc, vault: Uint8Array, vaultAccount: Account) {
  const purse = findPursePda(vault).address;
  const [[purseAccount], vaultRent, purseRent] = await Promise.all([
    readAccounts(rpc, [purse]),
    rpc<number>("getMinimumBalanceForRentExemption", [vaultAccount.data.length]),
    rpc<number>("getMinimumBalanceForRentExemption", [0]),
  ]);
  const above = (have: bigint, keep: number) => (have > BigInt(keep) ? have - BigInt(keep) : 0n);
  return { purse, vaultFree: above(vaultAccount.lamports, vaultRent), purseFree: above(purseAccount?.lamports ?? 0n, purseRent) };
}

async function readTokens(rpc: SharedRpc, vault: string): Promise<SharedToken[]> {
  const out: SharedToken[] = [];
  for (const program of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    const page = await rpc<{ value: { pubkey: string; account: { data: { parsed?: { info?: { mint?: string; tokenAmount?: { amount?: string; decimals?: number } } } } } }[] }>(
      "getTokenAccountsByOwner", [vault, { programId: program }, { encoding: "jsonParsed", commitment: "confirmed" }],
    );
    for (const row of page.value) {
      const info = row.account.data.parsed?.info;
      if (!info?.mint || !info.tokenAmount?.amount || info.tokenAmount.decimals == null) continue;
      out.push({ mint: info.mint, account: row.pubkey, program, amount: info.tokenAmount.amount, decimals: info.tokenAmount.decimals });
    }
  }
  return out;
}

/** Owner and coin of a token account, from its raw bytes. */
function tokenAccountOf(account: Account | null | undefined): { mint: string; owner: string } | null {
  if (!account || (account.owner !== TOKEN_PROGRAM && account.owner !== TOKEN_2022_PROGRAM) || account.data.length < 165) return null;
  // Token-2022 marks what a longer account is at byte 165: 2 is a token account.
  if (account.data.length > 165 && account.data[165] !== 2) return null;
  return { mint: b58encode(account.data.subarray(0, 32)), owner: b58encode(account.data.subarray(32, 64)) };
}

/** What a proposal does, naming the person who receives a token rather than only their token account. */
async function proposalLines(rpc: SharedRpc, actions: Uint8Array[], tokens: SharedToken[]): Promise<PreviewLine[][]> {
  const sends = actions.filter((action) => action[0] === 1 && action.length === 105).map((action) => action.slice(65, 97));
  const accounts = sends.length ? await readAccounts(rpc, sends) : [];
  let next = 0;
  return actions.map((action) => {
    const plain = describeAction(action);
    if (action[0] !== 1 || action.length !== 105) return plain;
    const to = tokenAccountOf(accounts[next++]);
    const token = tokens.find((row) => row.account === b58encode(action.subarray(33, 65)));
    const raw = new DataView(action.buffer, action.byteOffset + 97, 8).getBigUint64(0, true);
    return [
      { label: "Action", value: "Send tokens from the vault" },
      { label: "To", value: to?.owner ?? b58encode(action.subarray(65, 97)) },
      { label: "Amount", value: token ? `${formatToken(raw, token.decimals, token.decimals)} ${shortKey(token.mint)}` : `${raw} units of an unknown token` },
      ...(token ? [{ label: "Token", value: token.mint }] : []),
      { label: to ? "Token account" : "Goes to token account", value: b58encode(action.subarray(65, 97)) },
    ];
  });
}

function activeApprovals(prop: ProposalView, members: MsigMemberView[]): MsigMemberView[] {
  return members.filter((member) => member.state === SLOT_ACTIVE && (prop.approvalMask & (1 << member.index)) !== 0);
}

/** Everything the shared-vault screen shows, for any vault address. */
export async function readSharedVault(rpc: SharedRpc, address: string, me: Uint8Array): Promise<SharedVaultView> {
  const vault = vaultKey(address);
  const msig = findMsigPda(vault).address;
  const view: SharedVaultView = {
    vault: b58encode(vault), exists: false, shared: false, scheme: "falcon", signerIndex: null, joined: false, threshold: 0, members: [], proposals: [],
    recoveryPending: false, recoverySlotsLeft: 0, sol: "0", maxSend: "0", tokens: [],
  };
  const [[vaultAccount, config], slot] = await Promise.all([readAccounts(rpc, [vault, msig]), readSlot(rpc)]);
  if (!vaultAccount || vaultAccount.owner !== SOLANA_PROGRAM_ID) return view;
  view.exists = true;
  view.scheme = schemeOfVault(vaultAccount.data);
  const ready = readRecoveryReady(vaultAccount.data);
  view.recoveryPending = ready !== 0n;
  view.recoverySlotsLeft = view.recoveryPending && ready > slot ? Number(ready - slot) : 0;
  if (readMode(vaultAccount.data) !== MODE_MULTISIG || !config || config.owner !== SOLANA_PROGRAM_ID) return view;
  if (view.scheme === "mldsa" && !msigIsMldsa(config.data)) return view;

  view.shared = true;
  const current = readMsigState(config.data);
  view.threshold = current.threshold;
  const members = readMsigMembers(config.data);
  view.members = members.map((member) => ({
    index: member.index,
    ed: b58encode(member.ed),
    active: member.state === SLOT_ACTIVE,
    you: sameBytes(member.ed, me),
    ...(member.state === SLOT_INVITED && member.inviteHash
      ? { invite: encodeSharedInvite({
        vault: view.vault, memberIndex: member.index, ed: b58encode(member.ed), falconHash: bytesToHex(member.inviteHash),
      }) }
      : {}),
  }));
  const mine = view.members.find((member) => member.you);
  view.signerIndex = mine?.index ?? null;
  view.joined = mine?.active ?? false;

  const [pools, tokens] = await Promise.all([readPools(rpc, vault, vaultAccount), readTokens(rpc, view.vault).catch(() => [])]);
  view.sol = String(pools.vaultFree + pools.purseFree);
  view.maxSend = String(pools.vaultFree > pools.purseFree ? pools.vaultFree : pools.purseFree);
  view.tokens = tokens.filter((token) => token.amount !== "0");

  // A finished proposal's account is closed, so only the open ones are still there.
  const next = current.nextProposal;
  const ids = Array.from({ length: Number(next > 100n ? 100n : next) }, (_, i) => next - 1n - BigInt(i));
  const accounts = ids.length ? await readAccounts(rpc, ids.map((id) => findProposalPda(vault, current.generation, id).address)) : [];
  const open = accounts.flatMap((account) => {
    if (!account || account.owner !== SOLANA_PROGRAM_ID) return [];
    const prop = readProposal(account.data);
    return prop.status === PROP_ACTIVE ? [prop] : [];
  });
  const lines = await proposalLines(rpc, open.map((prop) => prop.action), tokens);
  view.proposals = open.map((prop, i) => {
    const approved = activeApprovals(prop, members);
    const expired = slot > prop.expiry;
    const stale = !proposalIsCurrent(prop, current);
    const needed = approvalsNeeded(prop, current);
    return {
      id: prop.id.toString(),
      title: lines[i]!.find((line) => line.label === "Action")?.value ?? "Vault instruction",
      lines: lines[i]!.filter((line) => line.label !== "Action"),
      threshold: needed,
      approvals: approved.length,
      approvedBy: approved.map((member) => memberName({ index: member.index, you: sameBytes(member.ed, me) })),
      youApproved: approved.some((member) => sameBytes(member.ed, me)),
      expired,
      stale,
      slotsLeft: expired ? 0 : Number(prop.expiry - slot),
      ready: !expired && !stale && approved.length >= needed,
    };
  });
  return view;
}

// ---------------------------------------------------------------- transactions

export interface PreparedShared {
  vault: string;
  lines: PreviewLine[];
  /** False when the step needs no signature from this wallet: run, or clear an expired proposal. */
  signed: boolean;
  /** Slot, blockhash and signatures are taken each time this runs, so a slow review does not expire. */
  build: (sign: SharedSign) => Promise<Uint8Array>;
  /** Extra packets after the first. Pure ML-DSA join parks the key, prepares it, then confirms. */
  follow?: (sign: SharedSign) => Promise<Uint8Array[]>;
}

/** Vault instructions paid for by the relayer. Every account but the programs is writable. */
function compileShared(
  feePayer: Uint8Array,
  blockhash: string,
  accounts: Uint8Array[],
  data: Uint8Array,
  extra: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }[] = [],
  loaded = V1_LOADED_DATA,
): Uint8Array {
  const program = b58decode(SOLANA_PROGRAM_ID);
  const fixed = [SYSTEM_PROGRAM, TOKEN_PROGRAM, TOKEN_2022_PROGRAM].map(b58decode);
  const writable: Uint8Array[] = [];
  const readonly = [program];
  const instructions = [{ program, accounts, data }, ...extra];
  for (const ix of instructions) {
    for (const key of ix.accounts) {
      if (sameBytes(key, feePayer) || [...writable, ...readonly].some((have) => sameBytes(have, key))) continue;
      (fixed.some((item) => sameBytes(item, key)) ? readonly : writable).push(key);
    }
    if (!sameBytes(ix.program, program) && !readonly.some((have) => sameBytes(have, ix.program))) {
      readonly.push(ix.program);
    }
  }
  return compileV1({
    signers: [feePayer], writableUnsigned: writable, readonlyUnsigned: readonly, blockhash: b58decode(blockhash),
    instructions,
    computeUnitLimit: V1_COMPUTE_UNITS, loadedAccountsDataSizeLimit: loaded,
  });
}

function systemTransfer(lamports: bigint): Uint8Array {
  const data = new Uint8Array(12);
  const view = new DataView(data.buffer);
  view.setUint32(0, 2, true);
  view.setBigUint64(4, lamports, true);
  return data;
}

const freshBlockhash = async (rpc: SharedRpc) => (await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash;

/**
 * Signs one member instruction. Opening, approving and cancelling a proposal sign `signedHash`
 * in place of the body's own hash. That hash is never part of the instruction.
 */
async function signedData(rpc: SharedRpc, sign: SharedSign, args: {
  vault: Uint8Array; tag: number; signerIndex: number; id: bigint; body?: Uint8Array; signedHash?: Uint8Array; slots?: bigint; mldsa?: boolean;
}): Promise<Uint8Array> {
  const [genesis, slot] = await Promise.all([rpc<string>("getGenesisHash", []), readSlot(rpc)]);
  const body = args.body ?? new Uint8Array();
  const expiry = args.slots && args.slots <= MAX_EXPIRY_SLOTS ? slot + args.slots : expiryFor(slot);
  const message = msigMessage(b58decode(SOLANA_PROGRAM_ID), b58decode(genesis), args.vault, args.tag, args.signerIndex, args.id, expiry, args.signedHash ?? body, !!args.signedHash);
  const signed = await sign(message);
  if (args.mldsa) return multisigInstructionMldsa(args.tag, args.signerIndex, args.id, expiry, signed.falcon, body);
  return multisigInstruction(args.tag, args.signerIndex, args.id, expiry, signed.edSig, signed.falcon, body);
}

/** Accounts for running a proposal, in the order the program reads them. */
export function executeAccounts(action: Uint8Array, args: { vault: Uint8Array; msig: Uint8Array; proposal: Uint8Array; rentPayer: Uint8Array; purse?: Uint8Array }): Uint8Array[] {
  const tail = [args.msig, args.proposal, args.rentPayer];
  switch (action[0]) {
    case 0:
      return [args.vault, action.slice(1, 33), b58decode(SYSTEM_PROGRAM), ...(args.purse ? [args.purse] : []), ...tail];
    case 1:
      return [args.vault, action.slice(33, 65), action.slice(65, 97), action.slice(1, 33), ...tail];
    case CANCEL_RECOVERY[0]:
    case ACTION_SET_THRESHOLD:
    case ACTION_ADD_SIGNER:
    case ACTION_REMOVE_SIGNER:
    case ACTION_SET_INVITE:
    case ACTION_SET_BACKUP:
      return [args.vault, ...tail];
    default:
      throw new Error("This app cannot run that kind of proposal.");
  }
}

/** The one place a SOL proposal pays from, or null when neither holds enough. */
function solSource(lamports: bigint, pools: { vaultFree: bigint; purseFree: bigint }): "vault" | "purse" | null {
  if (pools.vaultFree >= lamports) return "vault";
  return pools.purseFree >= lamports ? "purse" : null;
}

async function createAction(rpc: SharedRpc, step: SharedStep, state: SharedAccounts, feePayer: Uint8Array): Promise<{ action: Uint8Array; lines: PreviewLine[] }> {
  const active = state.members.filter((member) => member.state === SLOT_ACTIVE).length;
  const described = (action: Uint8Array) => ({ action, lines: describeAction(action) });
  if (step.kind === "createSol") {
    const to = vaultKey(step.to);
    const lamports = parseDecimal(step.amount, 9);
    if (lamports == null || lamports <= 0n) throw new Error("Enter how much SOL to send, with at most 9 decimal places.");
    if (sameBytes(to, state.vault)) throw new Error("That is this vault's own address.");
    if (sameBytes(to, feePayer)) throw new Error("That address pays the network fees. Pick another one.");
    const [[dest], pools] = await Promise.all([readAccounts(rpc, [to]), readPools(rpc, state.vault, state.vaultAccount)]);
    const kind = accountKind(dest ? { executable: dest.executable, owner: dest.owner, dataLength: dest.data.length } : null);
    if (kind === "program" || kind === "mint" || kind === "token") throw new Error("That address is not a wallet. SOL sent there could not be used.");
    if (!dest) {
      const least = BigInt(await rpc<number>("getMinimumBalanceForRentExemption", [0]));
      if (lamports < least) throw new Error(`This amount is too small to open a new account. Send at least ${formatToken(least, 9, 9)} SOL.`);
    }
    if (!solSource(lamports, pools)) {
      const most = pools.vaultFree > pools.purseFree ? pools.vaultFree : pools.purseFree;
      throw new Error(lamports > pools.vaultFree + pools.purseFree ? "The vault does not hold that much SOL." : `One proposal can send up to ${formatToken(most, 9, 9)} SOL. Split this into two.`);
    }
    return described(solTransferAction(to, lamports));
  }
  if (step.kind === "createToken") {
    const to = vaultKey(step.to);
    const token = (await readTokens(rpc, b58encode(state.vault))).filter((row) => row.mint === step.token).sort((a, b) => (BigInt(b.amount) > BigInt(a.amount) ? 1 : -1))[0];
    if (!token) throw new Error("The vault does not hold that token.");
    const raw = parseDecimal(step.amount, token.decimals);
    if (raw == null || raw <= 0n) throw new Error(`Enter how much to send, with at most ${token.decimals} decimal places.`);
    if (raw > BigInt(token.amount)) throw new Error("The vault does not hold that much of this token.");
    const program = b58decode(token.program);
    const ata = associatedTokenAddress(to, b58decode(token.mint), program);
    const [given, opened] = await readAccounts(rpc, [to, ata]);
    const direct = tokenAccountOf(given);
    if (direct && direct.mint !== token.mint) throw new Error("That token account is for a different token.");
    if (!direct && given && (given.executable || given.owner === TOKEN_PROGRAM || given.owner === TOKEN_2022_PROGRAM)) throw new Error("That address is not a wallet. Tokens sent there could not be used.");
    // A proposal is one vault instruction, so it cannot open the account on the way.
    if (!direct && !tokenAccountOf(opened)) throw new Error("This person has never held this token, so they have no account to receive it. Ask them to add the token first, then try again.");
    const dest = direct ? to : ata;
    if (b58encode(dest) === token.account) throw new Error("That is this vault's own address.");
    const action = splTransferAction(program, b58decode(token.account), dest, raw);
    return { action, lines: (await proposalLines(rpc, [action], [token]))[0]! };
  }
  if (step.kind === "setThreshold") {
    if (!Number.isInteger(step.threshold) || step.threshold < 1 || step.threshold > active) throw new Error(`Pick a number from 1 to ${active}. Only members who joined count.`);
    if (step.threshold === state.config.threshold) throw new Error("That is already the number of approvals needed.");
    return described(setThresholdAction(step.threshold));
  }
  if (step.kind === "inviteMember") {
    const hash = hexTo32(step.falconHash);
    if (state.members.length >= MAX_MSIG_MEMBERS) throw new Error(`A shared vault has room for ${MAX_MSIG_MEMBERS} members.`);
    if (state.scheme === "mldsa") {
      const id = vaultKey(step.ed);
      if (!sameBytes(id, hash)) throw new Error("Ask that person for the extra-strong member code from their app.");
      if (state.members.some((member) => sameBytes(member.ed, hash))) throw new Error("That person is already in this vault.");
      return described(setInviteActionMldsa(hash));
    }
    const ed = vaultKey(step.ed);
    if (state.members.some((member) => sameBytes(member.ed, ed))) throw new Error("That person is already in this vault.");
    return described(setInviteAction(ed, hash));
  }
  if (step.kind === "removeMember") {
    const ed = vaultKey(step.ed);
    const target = state.members.find((member) => sameBytes(member.ed, ed));
    if (!target) throw new Error("That person is not in this vault.");
    if (target.state !== SLOT_ACTIVE) throw new Error("An open invite cannot be withdrawn. It can be removed after the person joins.");
    if (active - 1 < state.config.threshold) throw new Error("Lower the number of approvals needed first. Otherwise nobody could move money.");
    return described(state.scheme === "mldsa" ? removeSignerActionMldsa(ed) : removeSignerAction(ed));
  }
  if (step.kind === "cancelRecovery") {
    if (readRecoveryReady(state.vaultAccount.data) === 0n) throw new Error("No recovery is in progress.");
    return described(CANCEL_RECOVERY);
  }
  throw new Error("Unknown shared vault step.");
}

/** Checks a step against the chain and returns what to review and how to build it. Throws in plain words. */
export async function prepareSharedStep(rpc: SharedRpc, me: SharedMe, step: SharedStep & { vault: string }, feePayer: Uint8Array): Promise<PreparedShared> {
  const state = await readShared(rpc, step.vault);
  const { vault, msig, members, scheme } = state;
  const address = b58encode(vault);
  const meId = sharedMemberId(me, scheme);
  const mldsa = scheme === "mldsa";
  const finish = async (accounts: Uint8Array[], data: Uint8Array, extra?: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }[], loaded?: number) =>
    compileShared(feePayer, await freshBlockhash(rpc), accounts, data, extra, loaded);

  if (step.kind === "accept") {
    const slot = members.find((member) => member.index === step.signerIndex);
    if (step.ed != null && step.ed !== b58encode(meId)) throw new Error("This invite was made for a different wallet. Switch to the account whose member code you sent.");
    if (slot && slot.state === SLOT_ACTIVE && sameBytes(slot.ed, meId)) throw new Error("You already joined this vault.");
    if (!slot || slot.state !== SLOT_INVITED) throw new Error("This invite is not open any more. Ask the owner for a new one.");
    if (!sameBytes(slot.ed, meId)) throw new Error("This invite was made for a different wallet. Switch to the account whose member code you sent.");
    const hash = mldsa ? mldsaPendingHash(me.mldsa!) : pendingHash(me.ed, me.falcon);
    if (!slot.inviteHash || !sameBytes(slot.inviteHash, hash) || (step.falconHash != null && step.falconHash !== bytesToHex(hash))) {
      throw new Error("This invite does not match this wallet's quantum key. Send the owner your member code again.");
    }
    const lines = [
      { label: "Action", value: "Join a shared vault" },
      { label: "You will be", value: `Member ${slot.index}` },
      { label: "Approvals needed", value: `${state.config.threshold} of ${members.length} members` },
    ];
    if (!mldsa) {
      return {
        vault: address, signed: true, lines,
        build: async (sign) => finish([vault, msig], await signedData(rpc, sign, { vault, tag: TAG_ACCEPT_INVITE, signerIndex: slot.index, id: 0n, body: me.falcon })),
      };
    }
    const mprep = findMprepPda(vault, slot.index).address;
    const acceptAccounts = [vault, msig, mprep, feePayer, b58decode(SYSTEM_PROGRAM)];
    const acceptBody = me.mldsa!;
    const parkOrConfirm = async (sign: SharedSign) => finish(acceptAccounts, await signedData(rpc, sign, { vault, tag: TAG_ACCEPT_INVITE, signerIndex: slot.index, id: 0n, body: acceptBody, mldsa: true }));
    const expandPacket = async () => {
      const [prep] = await readAccounts(rpc, [mprep]);
      const have = prep?.lamports ?? 0n;
      const need = BigInt(MPREP_RENT);
      const program = b58decode(SOLANA_PROGRAM_ID);
      const extra: { program: Uint8Array; accounts: Uint8Array[]; data: Uint8Array }[] = [];
      // Fund the prepared-key account before tag 8 grows it. Expand itself has no payer.
      if (have < need) extra.push({ program: b58decode(SYSTEM_PROGRAM), accounts: [feePayer, mprep], data: systemTransfer(need - have) });
      const expands = Array.from({ length: MPREP_EXPAND_STEPS }, () => ({ program, accounts: [mprep], data: Uint8Array.of(8) }));
      const first = expands[0]!;
      return compileShared(feePayer, await freshBlockhash(rpc), first.accounts, first.data, [...extra, ...expands.slice(1)], 2 * 1024 * 1024);
    };
    const [prep] = await readAccounts(rpc, [mprep]);
    const ready = !!prep && prep.owner === SOLANA_PROGRAM_ID && prep.data.length >= MPREP_LEN && prep.data[0] === 1;
    const parked = !!prep && prep.owner === SOLANA_PROGRAM_ID && prep.data.length >= MPREP_COMPACT_LEN;
    if (ready) {
      return { vault: address, signed: true, lines, build: parkOrConfirm };
    }
    if (parked) {
      return { vault: address, signed: true, lines, build: async () => expandPacket(), follow: async (sign) => [await parkOrConfirm(sign)] };
    }
    return {
      vault: address, signed: true, lines,
      build: parkOrConfirm,
      follow: async (sign) => [await expandPacket(), await parkOrConfirm(sign)],
    };
  }

  if (step.kind === "approve" || step.kind === "cancel" || step.kind === "execute") {
    if (!/^\d{1,19}$/.test(step.proposalId)) throw new Error("That proposal is not open any more.");
    const id = BigInt(step.proposalId);
    const proposal = findProposalPda(vault, state.config.generation, id).address;
    const [[account], slot] = await Promise.all([readAccounts(rpc, [proposal]), readSlot(rpc)]);
    const prop = account?.owner === SOLANA_PROGRAM_ID ? readProposal(account.data) : null;
    if (!prop || prop.status !== PROP_ACTIVE) throw new Error("That proposal is not open any more.");
    const expired = slot > prop.expiry;
    const stale = !proposalIsCurrent(prop, state.config);
    const needed = approvalsNeeded(prop, state.config);
    const approved = activeApprovals(prop, members);
    const rentPayer = prop.rentPayer.slice();
    if (step.kind !== "approve" && !sameBytes(rentPayer, feePayer)) throw new Error("This proposal was paid for by another relayer. Use that relayer to finish it.");
    const tokens = prop.action[0] === 1 ? await readTokens(rpc, address) : [];
    const what = (await proposalLines(rpc, [prop.action], tokens))[0]!;
    const title = what.find((line) => line.label === "Action")?.value ?? "Vault instruction";
    const rest = what.filter((line) => line.label !== "Action");
    const signedHash = proposalActionHash(prop.generation, prop.action);

    if (step.kind === "approve") {
      const signerIndex = signerIndexOf(members, meId);
      if (expired) throw new Error(TIME_UP);
      if (stale) throw new Error(STALE);
      if (approved.some((member) => member.index === signerIndex)) throw new Error("You already approved this.");
      // Owner approve uses the vault prepared key, so the account list is vault, msig, proposal.
      // Other pure ML-DSA members also pass their prepared-key account.
      const accounts = mldsa && signerIndex !== 0
        ? [vault, msig, proposal, findMprepPda(vault, signerIndex).address]
        : [vault, msig, proposal];
      return {
        vault: address, signed: true,
        lines: [{ label: "Action", value: `Approve: ${title}` }, ...rest, { label: "Approvals after this", value: `${approved.length + 1} of ${needed}` }],
        build: async (sign) => finish(accounts, await signedData(rpc, sign, { vault, tag: TAG_APPROVE_PROPOSAL, signerIndex, id, signedHash, mldsa })),
      };
    }
    if (step.kind === "cancel") {
      // Anyone may clear a proposal that can no longer run. Once time is up the program refuses a signature.
      const open = !expired && !stale;
      const signerIndex = open ? signerIndexOf(members, meId) : 0;
      const over = async () => stale || (await readSlot(rpc)) > prop.expiry;
      // Signed owner cancel uses the vault prepared key. Other members also pass mprep.
      const cancelAccounts = mldsa && open && signerIndex !== 0
        ? [vault, msig, proposal, rentPayer, findMprepPda(vault, signerIndex).address]
        : [vault, msig, proposal, rentPayer];
      return {
        vault: address, signed: open,
        lines: [{ label: "Action", value: `${open ? "Cancel" : "Clear"}: ${title}` }, { label: "Proposal", value: `#${id}` }],
        build: async (sign) => finish(cancelAccounts, await over()
          ? cancelProposalData(id)
          : await signedData(rpc, sign, { vault, tag: TAG_CANCEL_PROPOSAL, signerIndex, id, signedHash, mldsa })),
      };
    }
    if (expired) throw new Error(TIME_UP);
    if (stale) throw new Error(STALE);
    if (approved.length < needed) throw new Error(`This still needs ${needed - approved.length} more approval${needed - approved.length === 1 ? "" : "s"}.`);
    let purse: Uint8Array | undefined;
    if (prop.action[0] === 0) {
      const pools = await readPools(rpc, vault, state.vaultAccount);
      const from = solSource(new DataView(prop.action.buffer, prop.action.byteOffset + 33, 8).getBigUint64(0, true), pools);
      if (!from) throw new Error("The vault no longer holds enough SOL for this.");
      if (from === "purse") purse = pools.purse;
    }
    const accounts = executeAccounts(prop.action, { vault, msig, proposal, rentPayer, purse });
    return { vault: address, signed: false, lines: [{ label: "Action", value: title }, ...rest], build: () => finish(accounts, executeProposalData(id)) };
  }

  const signerIndex = signerIndexOf(members, meId);
  const { action, lines } = await createAction(rpc, step, state, feePayer);
  const title = lines.find((line) => line.label === "Action")?.value ?? "Vault instruction";
  return {
    vault: address, signed: true,
    lines: [
      { label: "Action", value: `Propose: ${title}` },
      ...lines.filter((line) => line.label !== "Action"),
      { label: "Approvals", value: `1 of ${state.config.threshold} with yours` },
      { label: "Time to approve", value: `About ${Math.round(Number(PROPOSAL_SLOTS) * SLOT_SECONDS)} seconds` },
    ],
    build: async (sign) => {
      // Another member may have opened a proposal since the review, so the number is read again.
      const { nextProposal: id, generation } = (await readShared(rpc, address)).config;
      const data = await signedData(rpc, sign, { vault, tag: TAG_CREATE_PROPOSAL, signerIndex, id, body: action, signedHash: proposalActionHash(generation, action), slots: PROPOSAL_SLOTS, mldsa });
      const accounts = [vault, msig, findProposalPda(vault, generation, id).address, feePayer, b58decode(SYSTEM_PROGRAM)];
      if (mldsa && signerIndex !== 0) accounts.push(findMprepPda(vault, signerIndex).address);
      return finish(accounts, data);
    },
  };
}

/** Turns the wallet's own vault into a shared one. The owner is member 0; the rest still have to accept. */
export async function prepareEnableShared(rpc: SharedRpc, me: SharedMe, address: string, threshold: number, invites: MemberCode[], feePayer: Uint8Array): Promise<PreparedShared> {
  const vault = vaultKey(address);
  const [preview] = await readAccounts(rpc, [vault]);
  if (!preview || preview.owner !== SOLANA_PROGRAM_ID) throw new Error("Create your vault first. Then you can share it.");
  const scheme = schemeOfVault(preview.data);
  const you = b58encode(sharedMemberId(me, scheme));
  const problem = inviteProblem(invites, you) ?? thresholdProblem(threshold, invites.length + 1);
  if (problem) throw new Error(problem);
  if (scheme === "mldsa") {
    if (invites.some((row) => row.scheme !== "mldsa" && row.ed !== b58encode(hexTo32(row.falconHash)))) {
      throw new Error("Ask each person for the extra-strong member code from their app.");
    }
  } else if (invites.some((row) => row.scheme === "mldsa")) {
    throw new Error("That member code is for an extra-strong vault. Ask for the older member code.");
  }
  const read = async () => {
    const [account] = await readAccounts(rpc, [vault]);
    if (!account || account.owner !== SOLANA_PROGRAM_ID) throw new Error("Create your vault first. Then you can share it.");
    if (schemeOfVault(account.data) === "mldsa" && !mldsaPreparedReady(account.data)) throw new Error("Finish preparing this vault first. Then you can share it.");
    if (readMode(account.data) === MODE_MULTISIG) throw new Error("This vault is already shared.");
    if (readRecoveryReady(account.data) !== 0n) throw new Error("A recovery is in progress. Cancel it or finish it before you share this vault.");
    return account.data;
  };
  await read();
  const msig = findMsigPda(vault).address;
  const mldsa = scheme === "mldsa";
  const body = mldsa
    ? enableMultisigBodyMldsa(threshold, invites.map((row) => hexTo32(row.falconHash)))
    : enableMultisigBody(threshold, invites.map((row) => ({ ed: b58decode(row.ed), falconHash: hexTo32(row.falconHash) })));
  return {
    vault: b58encode(vault), signed: true,
    lines: [
      { label: "Action", value: "Share this vault" },
      { label: "Members", value: `You and ${invites.length} more` },
      { label: "Approvals needed", value: `${threshold} of ${invites.length + 1}` },
    ],
    build: async (sign) => {
      const data = await signedData(rpc, sign, { vault, tag: TAG_ENABLE_MULTISIG, signerIndex: 0, id: readNonce(await read()), body, mldsa });
      return compileShared(feePayer, await freshBlockhash(rpc), [vault, msig, feePayer, b58decode(SYSTEM_PROGRAM)], data);
    },
  };
}

/** Plain words for the program's shared-vault error codes, or null when it is some other failure. */
export function sharedErrorText(raw: string): string | null {
  const hit = raw.match(/custom program error: 0x([0-9a-f]+)\b/i);
  const code = hit ? Number.parseInt(hit[1]!, 16) : Number(raw.match(/"Custom"\s*:\s*(\d+)/)?.[1] ?? Number.NaN);
  switch (code) {
    case 3: return "The vault changed while you were reviewing. Try again.";
    case 4: return "Time ran out before this was confirmed. Try again.";
    case 14: return SHARED_BLOCKS_DIRECT;
    case 15: return "That proposal is not open any more.";
    case 16: return "Not enough members have approved, or that would leave too few members to approve anything.";
    case 17: return "The vault does not accept this member. They may have left, or already be in it.";
    case 18: return "You already approved this.";
    default: return null;
  }
}

export const SHARED_BLOCKS_DIRECT = "This vault is shared, so its members have to approve this. Open Shared vault in Settings and start a proposal.";

/** Spends, closes and key changes the owner signs alone stop working once a vault is shared. Recovery (tags 2 and 3) does not. */
export async function refuseDirectWhenShared(rpc: SharedRpc, vault: Uint8Array, tags: number[]): Promise<void> {
  if (tags.every((tag) => tag === 2 || tag === 3)) return;
  const [account] = await readAccounts(rpc, [vault]);
  if (account && readMode(account.data) === MODE_MULTISIG) throw new Error(SHARED_BLOCKS_DIRECT);
}

// ---------------------------------------------------------------- setup steps

export interface SharedSetup {
  step: "closed" | "members" | "threshold" | "review";
  rows: { key: number; code: string }[];
  threshold: string;
  error: string | null;
}
export type SharedSetupEvent =
  | { type: "open" } | { type: "close" } | { type: "back" }
  | { type: "add" } | { type: "remove"; key: number } | { type: "code"; key: number; code: string }
  | { type: "threshold"; value: string }
  /** `you` is the owner's own Ed25519 address, so they cannot invite themselves. */
  | { type: "next"; you: string };

export const SHARED_SETUP: SharedSetup = { step: "closed", rows: [{ key: 1, code: "" }], threshold: "2", error: null };

function inviteProblem(invites: MemberCode[], you: string): string | null {
  if (!invites.length) return "Add at least one member.";
  if (invites.length > MAX_MSIG_MEMBERS - 1) return `A shared vault has room for ${MAX_MSIG_MEMBERS} members, including you.`;
  if (invites.some((row) => row.ed === you)) return "That is your own member code. You are already in the vault.";
  if (new Set(invites.map((row) => row.ed)).size !== invites.length) return "The same person is listed twice.";
  return null;
}

function thresholdProblem(threshold: number, members: number): string | null {
  return Number.isInteger(threshold) && threshold >= 1 && threshold <= members ? null : `Pick a whole number from 1 to ${members}.`;
}

/** The people typed in so far. Throws in plain words on a code that cannot be read. */
export function setupInvites(state: SharedSetup): MemberCode[] {
  return state.rows.filter((row) => row.code.trim()).map((row) => parseMemberCode(row.code));
}

/** The set-up steps, the same in both apps: members, approvals needed, review. */
export function sharedSetup(state: SharedSetup, event: SharedSetupEvent): SharedSetup {
  const clean = { ...state, error: null };
  switch (event.type) {
    case "open": return { ...SHARED_SETUP, step: "members" };
    case "close": return SHARED_SETUP;
    case "back": return { ...clean, step: state.step === "review" ? "threshold" : state.step === "threshold" ? "members" : "closed" };
    case "add": return state.rows.length >= MAX_MSIG_MEMBERS - 1 ? state : { ...clean, rows: [...state.rows, { key: Math.max(0, ...state.rows.map((row) => row.key)) + 1, code: "" }] };
    case "remove": return state.rows.length <= 1 ? state : { ...clean, rows: state.rows.filter((row) => row.key !== event.key) };
    case "code": return { ...clean, rows: state.rows.map((row) => (row.key === event.key ? { ...row, code: event.code } : row)) };
    case "threshold": return { ...clean, threshold: event.value };
    case "next": {
      try {
        const invites = setupInvites(state);
        const problem = inviteProblem(invites, event.you);
        if (problem) return { ...state, error: problem };
        const members = invites.length + 1;
        if (state.step === "members") {
          const kept = thresholdProblem(Number(state.threshold), members) == null;
          return { ...clean, step: "threshold", threshold: kept ? state.threshold : String(Math.min(2, members)) };
        }
        if (state.step === "threshold") {
          const wrong = /^\d+$/.test(state.threshold.trim()) ? thresholdProblem(Number(state.threshold), members) : `Pick a whole number from 1 to ${members}.`;
          return wrong ? { ...state, error: wrong } : { ...clean, step: "review" };
        }
        return state;
      } catch (error) {
        return { ...state, error: error instanceof Error ? error.message : String(error) };
      }
    }
  }
}
