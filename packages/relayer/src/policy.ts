// What the relayer is willing to sign. It is the fee payer and nothing else.
// The swap fee is Jupiter's platform fee. Holder tiers change that fee in
// holder.ts. Do not add a payout account to a vault instruction.
import { createHash, createPublicKey, verify as verifyEd25519 } from "node:crypto";
import { AddressLookupTableAccount, ComputeBudgetProgram, PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";
import { parseV1 } from "./v1.js";
import { inspectProtect, isProtectTransaction, type AccountDataLoader } from "./protect.js";

export const VAULT_PROGRAM_ID = "FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK";
export const VAULT_LEN = 3300;
/** ML-DSA-44 vault. Falcon vaults stay 3300 bytes. */
/** Prepared ML-DSA vault (after create + expand). Recovery arming grows to FULL. */
export const VAULT_LEN_MLDSA = 24712;
/** Sized for a backup prepared key so arming recovery does not need a later top-up. */
export const VAULT_LEN_MLDSA_FULL = 45260;
/** Clients fund FULL rent at create (~0.316 SOL). Relayer never sponsors it. */
export const MLDSA_RENT = (128 + VAULT_LEN_MLDSA_FULL) * 6960;
/** @deprecated Prefer MLDSA_RENT (FULL). Kept for readers that still mean the prepared size. */
export const MLDSA_RENT_PREPARED = (128 + VAULT_LEN_MLDSA) * 6960;
/** Falcon verify plus a swap CPI. Above this, the relayer will not sign. */
export const MAX_COMPUTE_UNITS = 1_400_000;
/** price * units / 1_000_000, in lamports. An abuse cap, not a charge. On v1 this is the total priority fee. Honest swaps use 1,400. */
export const MAX_PRIORITY_LAMPORTS = 50_000n;
/**
 * v1 has to name this limit. A swap loads Jupiter's program, which is about 2.9 MiB,
 * plus the pool program, the vault, and the token programs. 8 MiB covers that.
 * Create still requests 512 KiB.
 */
export const MAX_LOADED_ACCOUNTS_DATA = 8 * 1024 * 1024;
/** Same rent formula as the program: (128 + size) * 6960. */
export const VAULT_RENT = (128 + VAULT_LEN) * 6960;
/** Rent-exempt minimum of the zero-data purse. The relayer may fund it once. */
export const PURSE_RENT = (128 + 0) * 6960;
/** Tiny room if the cluster rent moves by a few thousand lamports. Not a fee, and not enough to withdraw. */
export const INIT_LAMPORT_CUSHION = 100_000;
/**
 * Absolute create ceiling for legacy Falcon creates. New Falcon creates (tag 0)
 * are refused by the program and by this relayer; the constant remains for close
 * refund accounting and tests that still build historical Falcon init bytes.
 * ML-DSA vault rent (~0.316 SOL FULL) is never sponsored: the user must pay it
 * so a create flood cannot drain the fee payer. Tag 7 is still refused on
 * mainnet even when the user pays.
 */
export const MAX_FALCON_INIT_LAMPORTS = VAULT_RENT + INIT_LAMPORT_CUSHION;
/** @deprecated Prefer MAX_FALCON_INIT_LAMPORTS. Kept for callers that still import the old name. */
export const MAX_INIT_LAMPORTS = MAX_FALCON_INIT_LAMPORTS;
/** Clusters that may accept an ML-DSA vault create (user-paid rent). Mainnet stays refused. */
export function mldsaInitAllowed(cluster: string | undefined): boolean {
  const name = (cluster ?? "mainnet-beta").trim().toLowerCase();
  return name === "devnet" || name === "localnet" || name === "localhost" || name === "testnet";
}
/**
 * MultisigConfig and Proposal account rents. Tags 7–8 are reserved for ML-DSA;
 * shared vault uses 9–14. Headers store rent_payer so execute/cancel/expiry
 * can return the fee payer's rent.
 */
/** Both end with generation u64 and epoch u64. */
export const MSIG_LEN = 88 + 5 * (32 + 1 + 7 + 1024) + 16;
/** Pure ML-DSA MultisigConfig: 5 slots of 8+1312 after the 88-byte head, then generation and epoch. */
export const MSIG_LEN_ML = 88 + 5 * (8 + 1312) + 16;
export const PROP_LEN = 98 + 1200 + 16;
export const MSIG_RENT = (128 + MSIG_LEN) * 6960;
export const MSIG_RENT_ML = (128 + MSIG_LEN_ML) * 6960;
export const MPREP_LEN = 4 + 20544;
export const MPREP_COMPACT_LEN = 4 + 1312;
export const MPREP_RENT = (128 + MPREP_LEN) * 6960;
export const MPREP_RENT_COMPACT = (128 + MPREP_COMPACT_LEN) * 6960;
export const MSIG_HEADER_MLDSA = 1 + 1 + 8 + 8 + 2420;
export const PROP_RENT = (128 + PROP_LEN) * 6960;
export const MAX_MSIG_CREATE_LAMPORTS = MSIG_RENT + PROP_RENT + INIT_LAMPORT_CUSHION;
export const TAG_ENABLE_MULTISIG = 9;
export const TAG_ACCEPT_INVITE = 10;
export const TAG_CREATE_PROPOSAL = 11;
export const TAG_APPROVE_PROPOSAL = 12;
export const TAG_EXECUTE_PROPOSAL = 13;
export const TAG_CANCEL_PROPOSAL = 14;
const COMPUTE = ComputeBudgetProgram.programId.toBase58();

export class RelayRefuse extends Error {}

export interface Inspected {
  /** Vault accounts a spend touches. */
  vaults: string[];
  /** Ed25519 identities an init would create. */
  inits: string[];
  initLamports: number;
  /** Tag-11 create_proposal instructions in this transaction. */
  proposalCreates: number;
  /** Proposer identities for drain caps: `${vault}:${signerIndex}`. */
  proposalSigners?: string[];
  /**
   * Set when this is a protect move. rentLamports is what the relayer may spend
   * on the fee and on new token accounts. It is a budget, not a charge.
   */
  protect?: { rentLamports: number };
  /** Fee, priority, purse seed, and protect rent. Vault create rent is on the init budget. */
  sponsorLamports: number;
}

interface Ix {
  programId: PublicKey;
  keys: PublicKey[];
  signer: boolean[];
  writable: boolean[];
  data: Uint8Array;
}

/** Lamports on one account, or null when the account is missing. */
export type LamportsLoader = (key: PublicKey) => Promise<number | null>;

/** Raw lookup-table account data, or null when the account is missing. */
export type TableLoader = (key: PublicKey) => Promise<Uint8Array | null>;

/** Token accounts that still exist for a vault. Amount 0 still counts: its rent has not come back. */
export interface OpenTokenAccount { address: PublicKey; amount: bigint }
export type TokenAccountLoader = (owner: PublicKey) => Promise<OpenTokenAccount[]>;

function versioned(bytes: Uint8Array): boolean {
  const sigs = bytes[0] ?? 0;
  if (sigs < 1 || sigs > 8) return false;
  return bytes[1 + sigs * 64] === 0x80;
}

async function instructionsOf(bytes: Uint8Array, feePayer: PublicKey, loadTable?: TableLoader): Promise<Ix[]> {
  if (versioned(bytes)) {
    let tx: VersionedTransaction;
    try { tx = VersionedTransaction.deserialize(bytes); }
    catch { throw new RelayRefuse("unreadable transaction"); }
    const message = tx.message;
    if (message.header.numRequiredSignatures !== 1) throw new RelayRefuse("the fee payer must be the only signer");
    const lookups = message.addressTableLookups ?? [];
    if (lookups.length > 3) throw new RelayRefuse("too many address lookup tables");
    const tables: AddressLookupTableAccount[] = [];
    for (const lookup of lookups) {
      if (!loadTable) throw new RelayRefuse("address lookup tables need the relayer RPC");
      const data = await loadTable(lookup.accountKey);
      if (!data) throw new RelayRefuse("could not load an address lookup table");
      try {
        tables.push(new AddressLookupTableAccount({
          key: lookup.accountKey,
          state: AddressLookupTableAccount.deserialize(data),
        }));
      } catch {
        throw new RelayRefuse("address lookup table is not valid");
      }
    }
    const keys = message.getAccountKeys({ addressLookupTableAccounts: tables }).keySegments().flat();
    if (!keys[0]?.equals(feePayer)) throw new RelayRefuse("this relayer is not the fee payer");
    const header = message.header;
    return message.compiledInstructions.map((ix) => compiledIx(
      must(keys[ix.programIdIndex]),
      ix.accountKeyIndexes.map((i) => must(keys[i])),
      ix.accountKeyIndexes,
      header.numRequiredSignatures,
      header.numReadonlySignedAccounts,
      header.numReadonlyUnsignedAccounts,
      keys.length,
      Uint8Array.from(ix.data),
    ));
  }
  let tx: Transaction;
  try { tx = Transaction.from(bytes); }
  catch { throw new RelayRefuse("unreadable transaction"); }
  if (tx.signatures.length !== 1) throw new RelayRefuse("the fee payer must be the only signer");
  const message = tx.compileMessage();
  if (!message.accountKeys[0]?.equals(feePayer)) throw new RelayRefuse("this relayer is not the fee payer");
  const header = message.header;
  return message.compiledInstructions.map((ix) => compiledIx(
    message.accountKeys[ix.programIdIndex],
    ix.accountKeyIndexes.map((i) => message.accountKeys[i]),
    ix.accountKeyIndexes,
    header.numRequiredSignatures,
    header.numReadonlySignedAccounts,
    header.numReadonlyUnsignedAccounts,
    message.accountKeys.length,
    Uint8Array.from(ix.data),
  ));
}

function compiledIx(
  programId: PublicKey,
  keys: PublicKey[],
  indexes: number[],
  sigs: number,
  readonlySigned: number,
  readonlyUnsigned: number,
  numAddr: number,
  data: Uint8Array,
): Ix {
  return {
    programId,
    keys,
    signer: indexes.map((index) => index < sigs),
    writable: indexes.map((index) => indexWritable(index, sigs, readonlySigned, readonlyUnsigned, numAddr)),
    data,
  };
}

function indexWritable(index: number, sigs: number, readonlySigned: number, readonlyUnsigned: number, numAddr: number): boolean {
  if (index < sigs) return index < sigs - readonlySigned;
  return index < numAddr - readonlyUnsigned;
}

function must(key: PublicKey | undefined): PublicKey {
  if (!key) throw new RelayRefuse("transaction account is missing");
  return key;
}

function noteCompute(data: Uint8Array, budget: { limit: number; price: bigint }) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data[0] === 2 && data.length === 5) {
    const limit = view.getUint32(1, true);
    if (limit > MAX_COMPUTE_UNITS) throw new RelayRefuse("compute unit limit is too high");
    budget.limit = Math.max(budget.limit, limit);
    return;
  }
  if (data[0] === 3 && data.length === 9) {
    budget.price = view.getBigUint64(1, true);
    return;
  }
  if (data[0] === 4 && data.length === 5) {
    const limit = view.getUint32(1, true);
    if (limit > MAX_LOADED_ACCOUNTS_DATA) throw new RelayRefuse("loaded accounts data size is too high");
    return;
  }
  throw new RelayRefuse("compute budget instruction is not allowed");
}

function purseAddress(vault: PublicKey, programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("purse"), vault.toBuffer()], programId)[0];
}

/** One system transfer of the purse rent, from the relayer to that vault's purse. */
function isPurseSeed(ix: Ix, feePayer: PublicKey, vault: PublicKey, programId: PublicKey): boolean {
  if (ix.data.length < 12 || !ix.keys[0]?.equals(feePayer) || !ix.keys[1]) return false;
  const view = new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
  if (view.getUint32(0, true) !== 2) return false;
  // The purse's rent comes from the rent sysvar. This constant is only the most
  // the relayer will fund, not the amount the chain requires.
  const amount = view.getBigUint64(4, true);
  if (amount === 0n || amount > BigInt(PURSE_RENT)) return false;
  return ix.keys[1].equals(purseAddress(vault, programId));
}

/** Top up a member prepared-key account so tag 8 can grow it. Capped at full mprep rent. */
function isMprepFund(ix: Ix, feePayer: PublicKey, expandTargets: PublicKey[]): boolean {
  if (ix.data.length < 12 || !ix.keys[0]?.equals(feePayer) || !ix.keys[1]) return false;
  const view = new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
  if (view.getUint32(0, true) !== 2) return false;
  const amount = view.getBigUint64(4, true);
  if (amount === 0n || amount > BigInt(MPREP_RENT)) return false;
  return expandTargets.some((key) => key.equals(ix.keys[1]!));
}

/** Owner of one account, base58. Used to check a leftover sweep pays a vault. */
export type AccountOwnerLoader = (key: PublicKey) => Promise<string | null>;

export async function inspect(
  bytes: Uint8Array,
  feePayer: PublicKey,
  programId = new PublicKey(VAULT_PROGRAM_ID),
  loadTable?: TableLoader,
  tokenAccounts?: TokenAccountLoader,
  accountOwner?: AccountOwnerLoader,
  accountData?: AccountDataLoader,
  lamportsOf?: LamportsLoader,
  cluster = "mainnet-beta",
): Promise<Inspected> {
  if (bytes[0] === 0x81) return inspectV1(bytes, feePayer, programId, tokenAccounts, accountOwner, accountData, lamportsOf, cluster);
  const ixs = await instructionsOf(bytes, feePayer, loadTable);
  return applyInstructions(ixs, feePayer, programId, tokenAccounts, false, lamportsOf, cluster);
}

const JUPITER_PROGRAM_ID = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const ATA_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const SWAP_PROGRAMS = new Set([SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ATA_PROGRAM_ID, JUPITER_PROGRAM_ID]);
/** LEGACY Falcon hybrid: tag, nonce, expiry, ed25519, Falcon. The action starts here. */
const SPEND_ACTION = 1 + 8 + 8 + 64 + 666;
/** Pure ML-DSA-44: tag, nonce, expiry, ML-DSA sig. No Ed25519 vault signature. */
const MLDSA_SPEND_ACTION = 1 + 8 + 8 + 2420;

/** Scheme byte in a vault account. Missing data is treated as Falcon. */
export function schemeOfVault(data: Uint8Array | null | undefined): 1 | 2 {
  if (!data || data.length < 10 || data[0] !== 0x41) return 1;
  return data[9] === 2 ? 2 : 1;
}

function actionOffset(data: Uint8Array, scheme: 1 | 2): number {
  return scheme === 2 ? MLDSA_SPEND_ACTION : SPEND_ACTION;
}

/** Action kind after a Falcon or ML-DSA spend header. -1 when the header is not a spend. v1 and v2 use the same layout. */
function vaultActionKind(data: Uint8Array): number {
  if (data[0] !== 1) return -1;
  const offset = actionOffset(data, data.length > MLDSA_SPEND_ACTION ? 2 : 1);
  if (data.length < offset + 1) return -1;
  return data[offset];
}

/** Rent for one new token account, with room for a few of them. Not a fee. */
const MAX_ATA_RENT_LAMPORTS = 20_000_000n;

async function inspectV1(
  bytes: Uint8Array,
  feePayer: PublicKey,
  programId: PublicKey,
  tokenAccounts?: TokenAccountLoader,
  accountOwner?: AccountOwnerLoader,
  accountData?: AccountDataLoader,
  lamportsOf?: LamportsLoader,
  cluster = "mainnet-beta",
): Promise<Inspected> {
  const parsed = parseV1(bytes);
  if (parsed.numRequiredSignatures !== 1 && parsed.numRequiredSignatures !== 2) {
    throw new RelayRefuse("the fee payer must be the only signer");
  }
  if (!parsed.addresses[0]?.equals(feePayer)) throw new RelayRefuse("this relayer is not the fee payer");
  if (parsed.computeUnitLimit == null || parsed.computeUnitLimit < 1) throw new RelayRefuse("compute unit limit is not set");
  if (parsed.computeUnitLimit > MAX_COMPUTE_UNITS) throw new RelayRefuse("compute unit limit is too high");
  if (parsed.loadedAccountsDataSizeLimit == null || parsed.loadedAccountsDataSizeLimit < 1) {
    throw new RelayRefuse("loaded accounts data size is not set");
  }
  if (parsed.loadedAccountsDataSizeLimit > MAX_LOADED_ACCOUNTS_DATA) throw new RelayRefuse("loaded accounts data size is too high");
  if (parsed.priorityFeeLamports != null && parsed.priorityFeeLamports > MAX_PRIORITY_LAMPORTS) {
    throw new RelayRefuse("compute budget is too high");
  }
  if (parsed.numRequiredSignatures === 2) {
    if (parsed.instructions.some((ix) => ix.programId.equals(programId))) {
      // User-paid ML-DSA create: fee payer + rent payer. Tag 7/8 only; rent is not sponsored.
      if (parsed.instructions.every((ix) => {
        if (!ix.programId.equals(programId)) return false;
        const tag = ix.data[0];
        return tag === 7 || tag === 8;
      })) {
        const seen = await applyInstructions(parsed.instructions, feePayer, programId, tokenAccounts, true, lamportsOf, cluster);
        seen.sponsorLamports += parsed.priorityFeeLamports == null ? 0 : Number(parsed.priorityFeeLamports);
        return seen;
      }
      if (parsed.instructions.some((ix) => ix.programId.toBase58() === JUPITER_PROGRAM_ID)) {
        return Promise.resolve(inspectSplitSwap(parsed, feePayer, programId));
      }
      if (parsed.instructions.some((ix) => ix.programId.equals(programId) && vaultActionKind(ix.data) === 2)) {
        return Promise.resolve(inspectOpeningSwap(parsed, feePayer, programId));
      }
      return Promise.resolve(inspectTokenSend(parsed, feePayer, programId));
    }
    if (isProtectTransaction(parsed)) return inspectProtect(parsed, feePayer, programId, accountOwner, accountData);
    if (isImport(parsed)) return inspectImport(parsed, feePayer, programId, accountOwner);
    if (isSignerSweep(parsed)) return inspectSweep(parsed, feePayer, programId, accountOwner);
    return Promise.resolve(inspectSplitSwap(parsed, feePayer, programId));
  }
  const seen = await applyInstructions(parsed.instructions, feePayer, programId, tokenAccounts, true, lamportsOf, cluster);
  seen.sponsorLamports += parsed.priorityFeeLamports == null ? 0 : Number(parsed.priorityFeeLamports);
  return seen;
}

const IMPORT_PROGRAMS = new Set([SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, ATA_PROGRAM_ID]);

function isImport(parsed: ReturnType<typeof parseV1>): boolean {
  return parsed.instructions.some((ix) => {
    const id = ix.programId.toBase58();
    return (id === TOKEN_PROGRAM_ID || id === TOKEN_2022_PROGRAM_ID) && (ix.data[0] === 3 || ix.data[0] === 12);
  }) && parsed.instructions.every((ix) => IMPORT_PROGRAMS.has(ix.programId.toBase58()));
}

/** A send that opens the recipient's token account. Rent is withdrawn from the vault to the signing key, which pays the create. */
function inspectTokenSend(parsed: ReturnType<typeof parseV1>, feePayer: PublicKey, programId: PublicKey): Inspected {
  const user = parsed.addresses[1];
  if (!user || user.equals(feePayer)) throw new RelayRefuse("the token send signer is not allowed");
  let vault = "";
  let spl = 0;
  let sol = 0;
  for (const ix of parsed.instructions) {
    if (ix.keys.some((key) => key.equals(feePayer))) throw new RelayRefuse("the token send would spend the relayer's SOL");
    const id = ix.programId.toBase58();
    if (ix.programId.equals(programId)) {
      const offset = actionOffset(ix.data, ix.data.length > MLDSA_SPEND_ACTION ? 2 : 1);
      const kind = ix.data[offset];
      if (ix.data[0] !== 1 || (kind !== 0 && kind !== 1)) throw new RelayRefuse("a token send has an unknown vault action");
      if (kind === 0) {
        if (sol) throw new RelayRefuse("a token send may withdraw SOL once");
        const amount = new DataView(ix.data.buffer, ix.data.byteOffset + offset + 33, 8).getBigUint64(0, true);
        if (amount <= 0n || amount > MAX_ATA_RENT_LAMPORTS) throw new RelayRefuse("the rent withdrawn for a new token account is too high");
        sol += 1;
      } else spl += 1;
      if (!ix.keys[0]) throw new RelayRefuse("vault instruction has no account");
      vault = ix.keys[0].toBase58();
    } else if (!IMPORT_PROGRAMS.has(id)) {
      throw new RelayRefuse("only the vault program is sponsored");
    }
  }
  if (!vault || spl !== 1) throw new RelayRefuse("nothing for the vault to do");
  return { vaults: [vault], inits: [], initLamports: 0, proposalCreates: 0, sponsorLamports: 15_000 };
}

/**
 * Sweep an imported Ed25519 wallet into one vault. SOL and closed-account rent go to that vault.
 * Token transfers must be authorised by the imported key. The relayer only pays the network fee.
 */
async function inspectImport(
  parsed: ReturnType<typeof parseV1>,
  feePayer: PublicKey,
  programId: PublicKey,
  accountOwner?: AccountOwnerLoader,
): Promise<Inspected> {
  const user = parsed.addresses[1];
  if (!user || user.equals(feePayer)) throw new RelayRefuse("the import signer is not allowed");
  if (!accountOwner) throw new RelayRefuse("import destination was not checked");
  let vault: PublicKey | null = null;
  const remember = (key: PublicKey) => {
    if (!vault) vault = key;
    else if (!vault.equals(key)) throw new RelayRefuse("the import must pay one vault");
  };
  for (const ix of parsed.instructions) {
    if (ix.keys.some((key) => key.equals(feePayer) && ix.programId.toBase58() !== ATA_PROGRAM_ID)) {
      throw new RelayRefuse("the import would spend the relayer's SOL");
    }
    const id = ix.programId.toBase58();
    if (id === SYSTEM_PROGRAM_ID) {
      if (ix.data.length !== 12 || ix.data[0] !== 2 || !ix.keys[0]?.equals(user) || !ix.keys[1]) throw new RelayRefuse("bad import");
      remember(ix.keys[1]);
    } else if (id === ATA_PROGRAM_ID) {
      // A create the relayer pays for is a protect move, with its own caps.
      // An import pays its own token accounts.
      if (ix.keys[0]?.equals(feePayer)) throw new RelayRefuse("the import must pay for its own token accounts");
      const owner = ix.keys[2];
      if (!owner) throw new RelayRefuse("bad import");
      remember(owner);
    } else if (id === TOKEN_PROGRAM_ID || id === TOKEN_2022_PROGRAM_ID) {
      if (ix.data[0] === 9) {
        if (!ix.keys[1] || !ix.keys[2]?.equals(user)) throw new RelayRefuse("a closed account must return its rent to the vault");
        remember(ix.keys[1]);
      } else if (ix.data[0] === 3 || ix.data[0] === 12) {
        const authority = ix.data[0] === 3 ? ix.keys[2] : ix.keys[3];
        if (!authority?.equals(user)) throw new RelayRefuse("the import must be signed by the imported key");
      } else {
        throw new RelayRefuse("bad import");
      }
    } else {
      throw new RelayRefuse("only the vault program is sponsored");
    }
  }
  if (!vault) throw new RelayRefuse("nothing for the vault to do");
  const owner = await accountOwner(vault);
  if (owner !== programId.toBase58()) throw new RelayRefuse("the import must pay a vault");
  return { vaults: [vault.toBase58()], inits: [], initLamports: 0, proposalCreates: 0, sponsorLamports: 15_000 };
}

function isSignerSweep(parsed: ReturnType<typeof parseV1>): boolean {
  return parsed.instructions.length > 0 && parsed.instructions.every((ix) => {
    const id = ix.programId.toBase58();
    return id === SYSTEM_PROGRAM_ID || id === TOKEN_PROGRAM_ID || id === TOKEN_2022_PROGRAM_ID;
  });
}

/**
 * SOL and empty token accounts left on the signing key, returned to that key's vault.
 * The fee payer signs and is not an instruction account. The destination's owner is
 * checked so this cannot pay an arbitrary address.
 */
async function inspectSweep(
  parsed: ReturnType<typeof parseV1>,
  feePayer: PublicKey,
  programId: PublicKey,
  accountOwner?: AccountOwnerLoader,
): Promise<Inspected> {
  const user = parsed.addresses[1];
  if (!user || user.equals(feePayer)) throw new RelayRefuse("the sweep signer is not allowed");
  const destinations: PublicKey[] = [];
  let transfers = 0;
  const takeDest = (key: PublicKey) => {
    if (key.equals(feePayer) || key.equals(user)) throw new RelayRefuse("the sweep must return to the vault");
    destinations.push(key);
  };
  for (const ix of parsed.instructions) {
    if (ix.keys.some((key) => key.equals(feePayer))) throw new RelayRefuse("the sweep would spend the relayer's SOL");
    const id = ix.programId.toBase58();
    if (id === SYSTEM_PROGRAM_ID) {
      if (transfers) throw new RelayRefuse("a sweep may transfer once");
      if (ix.data.length !== 12 || ix.keys.length !== 2) throw new RelayRefuse("bad sweep");
      if (ix.data[0] !== 2 || ix.data[1] !== 0 || ix.data[2] !== 0 || ix.data[3] !== 0) throw new RelayRefuse("bad sweep");
      const lamports = new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength).getBigUint64(4, true);
      if (lamports <= 0n) throw new RelayRefuse("bad sweep");
      if (!ix.keys[0]?.equals(user)) throw new RelayRefuse("the sweep must come from the signing key");
      if (!ix.keys[1]) throw new RelayRefuse("bad sweep");
      takeDest(ix.keys[1]);
      transfers += 1;
    } else {
      if (ix.data.length !== 1 || ix.data[0] !== 9 || ix.keys.length !== 3) throw new RelayRefuse("a sweep may only close an empty token account");
      if (!ix.keys[2]?.equals(user) || !ix.keys[0] || !ix.keys[1]) throw new RelayRefuse("the sweep must come from the signing key");
      if (ix.keys[0].equals(user) || ix.keys[0].equals(feePayer)) throw new RelayRefuse("bad sweep");
      takeDest(ix.keys[1]);
    }
  }
  const destination = destinations[0];
  if (!destination || destinations.some((key) => !key.equals(destination))) throw new RelayRefuse("the sweep must return to one vault");
  if (!accountOwner) throw new RelayRefuse("sweep destination was not checked");
  const owner = await accountOwner(destination);
  if (owner !== programId.toBase58()) throw new RelayRefuse("the sweep must return to the vault");
  return { vaults: [destination.toBase58()], inits: [], initLamports: 0, proposalCreates: 0, sponsorLamports: 15_000 };
}

/**
 * Token-input swap. The vault cannot pay rent, so it first withdraws the token-account
 * rent to the signing key. That key opens the output account, then one or two vault
 * instructions run the route as CPI. A SOL hop uses the second route when both legs
 * do not fit in one CPI. Same bounds as a single-signer spend: one vault, the relayer's
 * SOL is not touched, and the withdraw can only be rent.
 */
function inspectOpeningSwap(parsed: ReturnType<typeof parseV1>, feePayer: PublicKey, programId: PublicKey): Inspected {
  const user = parsed.addresses[1];
  if (!user || user.equals(feePayer)) throw new RelayRefuse("the swap signer is not allowed");
  let vault = "";
  let swaps = 0;
  let rent = 0;
  for (const ix of parsed.instructions) {
    if (ix.keys.some((key) => key.equals(feePayer))) throw new RelayRefuse("the swap would spend the relayer's SOL");
    const id = ix.programId.toBase58();
    if (ix.programId.equals(programId)) {
      const kind = vaultActionKind(ix.data);
      if (kind === 0) {
        const offset = actionOffset(ix.data, ix.data.length > MLDSA_SPEND_ACTION ? 2 : 1);
        if (ix.data.length < offset + 1 + 32 + 8) throw new RelayRefuse("a swap may only withdraw rent");
        const amount = new DataView(ix.data.buffer, ix.data.byteOffset + offset + 33, 8).getBigUint64(0, true);
        // A zero transfer whose fourth account is the purse only moves the vault's
        // extra SOL onto the purse. It does not pay the signing key.
        if (amount === 0n && ix.keys[0] && ix.keys[3]?.equals(purseAddress(ix.keys[0], programId))) {
          // one such sweep is enough; a second is just another zero transfer
        } else {
          if (rent) throw new RelayRefuse("a swap may withdraw SOL once");
          const dest = new PublicKey(ix.data.subarray(offset + 1, offset + 33));
          if (!dest.equals(user) || !ix.keys[1]?.equals(user)) throw new RelayRefuse("the rent withdraw must pay the swap signer");
          if (amount <= 0n || amount > MAX_ATA_RENT_LAMPORTS) throw new RelayRefuse("the rent withdrawn for a new token account is too high");
          rent += 1;
        }
      } else if (kind === 2) {
        if (swaps >= 2) throw new RelayRefuse("a swap may run two routes");
        swaps += 1;
      } else {
        throw new RelayRefuse("a token send has an unknown vault action");
      }
      if (!ix.keys[0]) throw new RelayRefuse("vault instruction has no account");
      const idVault = ix.keys[0].toBase58();
      if (vault && vault !== idVault) throw new RelayRefuse("a swap must use one vault");
      vault = idVault;
    } else if (id === ATA_PROGRAM_ID) {
      if (ix.data.length !== 1 || (ix.data[0] !== 0 && ix.data[0] !== 1)) throw new RelayRefuse("a swap may only open a token account");
      if (!ix.keys[0]?.equals(user)) throw new RelayRefuse("the token account must be opened by the swap signer");
    } else {
      throw new RelayRefuse("only the vault program is sponsored");
    }
  }
  if (!vault || swaps < 1 || rent !== 1) throw new RelayRefuse("nothing for the vault to do");
  return { vaults: [vault], inits: [], initLamports: 0, proposalCreates: 0, sponsorLamports: 15_000 };
}

/**
 * A swap the vault cannot run itself. The system program will not debit an
 * account that carries data, so the vault pays SOL to the second signer and
 * Jupiter swaps from that key. The fee payer is never one of the instruction accounts.
 */
function inspectSplitSwap(parsed: ReturnType<typeof parseV1>, feePayer: PublicKey, programId: PublicKey): Inspected {
  const user = parsed.addresses[1];
  if (!user || user.equals(feePayer)) throw new RelayRefuse("the swap signer is not allowed");
  let vaults: string[] = [];
  let jupiter = 0;
  let solWithdraws = 0;
  let tokenWithdraws = 0;
  for (const ix of parsed.instructions) {
    if (ix.keys.some((key) => key.equals(feePayer))) throw new RelayRefuse("the swap would spend the relayer's SOL");
    const id = ix.programId.toBase58();
    if (ix.programId.equals(programId)) {
      const offset = actionOffset(ix.data, ix.data.length > MLDSA_SPEND_ACTION ? 2 : 1);
      const kind = ix.data[offset];
      if (ix.data.length < offset + 1 || ix.data[0] !== 1 || (kind !== 0 && kind !== 1)) {
        throw new RelayRefuse("a swap may only withdraw SOL or a token");
      }
      if (kind === 0) {
        if (ix.data.length < offset + 1 + 32 + 8) throw new RelayRefuse("a swap may only withdraw SOL or a token");
        const amount = new DataView(ix.data.buffer, ix.data.byteOffset + offset + 33, 8).getBigUint64(0, true);
        if (amount === 0n && ix.keys[0] && ix.keys[3]?.equals(purseAddress(ix.keys[0], programId))) {
          // The sweep. The real withdraw is the other SOL instruction.
        } else {
          if (solWithdraws) throw new RelayRefuse("a swap may withdraw SOL once");
          const dest = new PublicKey(ix.data.subarray(offset + 1, offset + 33));
          if (!dest.equals(user) || !ix.keys[1]?.equals(user)) throw new RelayRefuse("the withdraw must pay the swap signer");
          solWithdraws += 1;
        }
      } else {
        if (tokenWithdraws) throw new RelayRefuse("a swap may withdraw a token once");
        tokenWithdraws += 1;
      }
      if (!ix.keys[0]) throw new RelayRefuse("vault instruction has no account");
      vaults = [ix.keys[0].toBase58()];
    } else if (SWAP_PROGRAMS.has(id)) {
      if (id === JUPITER_PROGRAM_ID) jupiter += 1;
    } else {
      throw new RelayRefuse("only the vault program is sponsored");
    }
  }
  if (!vaults.length || jupiter < 1 || (!solWithdraws && !tokenWithdraws)) throw new RelayRefuse("nothing for the vault to do");
  return { vaults, inits: [], initLamports: 0, proposalCreates: 0, sponsorLamports: 15_000 };
}

async function applyInstructions(
  ixs: Ix[],
  feePayer: PublicKey,
  programId: PublicKey,
  tokenAccounts: TokenAccountLoader | undefined,
  v1: boolean,
  lamportsOf?: LamportsLoader,
  cluster = "mainnet-beta",
): Promise<Inspected> {
  if (!ixs.length) throw new RelayRefuse("empty transaction");
  const out: Inspected = { vaults: [], inits: [], initLamports: 0, proposalCreates: 0, sponsorLamports: 0 };
  const budget = { limit: 0, price: 0n };
  let vaultKey: PublicKey | null = null;
  const expandTargets: PublicKey[] = [];
  for (const ix of ixs) {
    if (ix.programId.equals(programId) && ix.data[0] === 1 && ix.keys[0]) {
      if (vaultKey && !vaultKey.equals(ix.keys[0])) throw new RelayRefuse("a transaction must use one vault");
      vaultKey = ix.keys[0];
    }
    if (ix.programId.equals(programId) && ix.data[0] === 8 && ix.keys[0]) expandTargets.push(ix.keys[0]);
  }
  let seeds = 0;
  let mprepFunds = 0;
  for (const ix of ixs) {
    const id = ix.programId.toBase58();
    if (id === COMPUTE) {
      // v1 ignores ComputeBudget instructions. The message config is the budget.
      if (!v1) noteCompute(ix.data, budget);
      continue;
    }
    if (id === SYSTEM_PROGRAM_ID) {
      if (isMprepFund(ix, feePayer, expandTargets)) {
        if (mprepFunds) throw new RelayRefuse("the prepared member key can be funded once");
        if (lamportsOf) {
          const held = await lamportsOf(ix.keys[1]!);
          if (held != null && held >= MPREP_RENT) throw new RelayRefuse("the prepared member key is already funded");
        }
        mprepFunds += 1;
        out.sponsorLamports += MPREP_RENT;
        continue;
      }
      if (!vaultKey || !isPurseSeed(ix, feePayer, vaultKey, programId)) throw new RelayRefuse("only the vault program is sponsored");
      if (seeds) throw new RelayRefuse("the purse can be opened once");
      if (lamportsOf) {
        const held = await lamportsOf(ix.keys[1]);
        if (held != null && held >= PURSE_RENT) throw new RelayRefuse("the purse is already funded");
      }
      seeds += 1;
      out.sponsorLamports += PURSE_RENT;
      continue;
    }
    if (!ix.programId.equals(programId)) throw new RelayRefuse("only the vault program is sponsored");
    const tag = ix.data[0];
    if (tag === 0) {
      // New Falcon creates are refused. Existing scheme-1 vaults keep withdraw/close only.
      throw new RelayRefuse("New vaults use the extra-strong signature only. Older vaults can still move and close.");
    }
    if (tag === 7 && !mldsaInitAllowed(cluster)) throw new RelayRefuse("ML-DSA vaults are not available");
    refuseFeePayerSpend(ix, feePayer, programId);
    if (tag === 7) {
      // Pure ML-DSA init: tag | pk[1312] | delay | lamports. User pays FULL rent (~0.316 SOL).
      const lamportAt = 1 + 1312 + 8;
      const minLen = 1 + 1312 + 8 + 8;
      const rent = MLDSA_RENT;
      const cap = MLDSA_RENT + INIT_LAMPORT_CUSHION;
      if (ix.data.length < minLen || ix.keys.length < 2) throw new RelayRefuse("bad vault init");
      // Never sponsor the ML-DSA account. The user (not the fee payer) must fund it.
      if (ix.keys[0]?.equals(feePayer)) {
        throw new RelayRefuse("Extra-strong vault rent (~0.316 SOL) must be paid by you. The relayer will not cover it.");
      }
      if (!ix.signer[0] || !ix.writable[0]) throw new RelayRefuse("the vault create payer must sign");
      const lamports = Number(new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength).getBigUint64(lamportAt, true));
      if (lamports < rent || lamports > cap) throw new RelayRefuse("init asks for more than vault rent");
      requireVaultCreate(ix, programId);
      // Fingerprint only (first 32 bytes of the public key).
      out.inits.push(Buffer.from(ix.data.subarray(1, 33)).toString("hex"));
      out.vaults.push(ix.keys[1].toBase58());
    } else if (tag === 6) {
      if (ix.keys.length < 2) throw new RelayRefuse("bad vault close");
      // Falcon creates are relayer-paid, so rent returns to the fee payer. ML-DSA creates
      // are user-paid; on-chain rent_payer enforces the refund destination.
      if (ix.keys[1].equals(feePayer)) {
        // Falcon-style refund to the sponsor.
      } else if (ix.writable[1] === false) {
        throw new RelayRefuse("vault rent refund account must be writable");
      }
      if (tokenAccounts) {
        const open = await tokenAccounts(ix.keys[0]);
        for (const row of open) {
          if (row.amount > 0n) throw new RelayRefuse("withdraw tokens before closing the vault");
          if (!ix.keys.some((key) => key.equals(row.address))) throw new RelayRefuse("a token account is still open");
        }
      }
      out.vaults.push(ix.keys[0].toBase58());
    } else if (tag === 8) {
      // Grow + prepare an ML-DSA vault. Anyone may submit; no fee-payer authority.
      if (!ix.keys.length || ix.data.length !== 1) throw new RelayRefuse("bad vault expand");
      out.vaults.push(ix.keys[0].toBase58());
    } else if (tag === 1 || tag === 2 || tag === 3 || tag === 4 || tag === 5) {
      if (!ix.keys.length) throw new RelayRefuse("vault instruction has no account");
      out.vaults.push(ix.keys[0].toBase58());
    } else if (tag === TAG_ENABLE_MULTISIG) {
      const mldsa = ix.data.length >= MSIG_HEADER_MLDSA;
      if (ix.data.length < (mldsa ? MSIG_HEADER_MLDSA : 748)) throw new RelayRefuse("bad shared vault enable");
      if (ix.keys.length < 4) throw new RelayRefuse("bad shared vault enable");
      if (!ix.keys[2]?.equals(feePayer)) throw new RelayRefuse("the relayer must fund the shared vault setup");
      out.vaults.push(ix.keys[0].toBase58());
      out.sponsorLamports += mldsa ? MSIG_RENT_ML : MSIG_RENT;
    } else if (tag === TAG_ACCEPT_INVITE) {
      if (!ix.keys.length) throw new RelayRefuse("vault instruction has no account");
      const mldsa = ix.data.length >= MSIG_HEADER_MLDSA;
      if (mldsa) {
        if (ix.keys.length < 5) throw new RelayRefuse("bad shared vault join");
        if (!ix.keys[3]?.equals(feePayer)) throw new RelayRefuse("the relayer must fund the member key setup");
        out.sponsorLamports += MPREP_RENT_COMPACT;
      }
      out.vaults.push(ix.keys[0].toBase58());
    } else if (tag === TAG_APPROVE_PROPOSAL) {
      if (!ix.keys.length) throw new RelayRefuse("vault instruction has no account");
      if (ix.data.length >= MSIG_HEADER_MLDSA) {
        const owner = (ix.data[1] ?? 0) === 0;
        if (ix.keys.length < (owner ? 3 : 4)) throw new RelayRefuse("bad shared vault approve");
      }
      out.vaults.push(ix.keys[0].toBase58());
    } else if (tag === TAG_CREATE_PROPOSAL) {
      const mldsa = ix.data.length >= MSIG_HEADER_MLDSA;
      if (ix.data.length < (mldsa ? MSIG_HEADER_MLDSA : 748)) throw new RelayRefuse("bad proposal create");
      if (ix.keys.length < 5) throw new RelayRefuse("bad proposal create");
      if (!ix.keys[3]?.equals(feePayer)) throw new RelayRefuse("the relayer must fund the proposal account");
      const vault = ix.keys[0].toBase58();
      out.vaults.push(vault);
      out.proposalCreates += 1;
      out.proposalSigners = out.proposalSigners ?? [];
      out.proposalSigners.push(`${vault}:${ix.data[1] ?? 0}`);
      out.sponsorLamports += PROP_RENT;
    } else if (tag === TAG_EXECUTE_PROPOSAL) {
      if (ix.data.length < 9) throw new RelayRefuse("bad proposal execute");
      if (ix.keys.length < 3) throw new RelayRefuse("bad proposal execute");
      const rentPayer = ix.keys[ix.keys.length - 1];
      if (!rentPayer?.equals(feePayer)) throw new RelayRefuse("proposal rent must return to the fee payer");
      out.vaults.push(ix.keys[0].toBase58());
    } else if (tag === TAG_CANCEL_PROPOSAL) {
      const mldsaSigned = ix.data.length === MSIG_HEADER_MLDSA;
      if (ix.data.length !== 9 && !mldsaSigned && ix.data.length < 748) throw new RelayRefuse("bad proposal cancel");
      if (ix.keys.length < 4) throw new RelayRefuse("bad proposal cancel");
      // Owner signed cancel is vault, msig, proposal, rent. Other members also pass mprep.
      if (mldsaSigned && (ix.data[1] ?? 0) !== 0 && ix.keys.length < 5) throw new RelayRefuse("bad proposal cancel");
      // Falcon signed cancel ends with rent_payer. Pure ML-DSA signed cancel keeps rent at index 3.
      const rentPayer = mldsaSigned ? ix.keys[3] : ix.keys[ix.keys.length - 1];
      if (!rentPayer?.equals(feePayer)) throw new RelayRefuse("proposal rent must return to the fee payer");
      out.vaults.push(ix.keys[0].toBase58());
    } else {
      throw new RelayRefuse("unknown vault instruction");
    }
  }
  if (!v1 && budget.price > 0n) {
    const units = BigInt(budget.limit || MAX_COMPUTE_UNITS);
    if (budget.price * units / 1_000_000n > MAX_PRIORITY_LAMPORTS) throw new RelayRefuse("compute budget is too high");
  }
  if (!out.vaults.length) throw new RelayRefuse("nothing for the vault to do");
  const priority = !v1 && budget.price > 0n
    ? Number(budget.price * BigInt(budget.limit || MAX_COMPUTE_UNITS) / 1_000_000n)
    : 0;
  out.sponsorLamports += 10_000 + priority;
  return out;
}

const INIT_DOMAIN = Buffer.from("aetherbase-vault-init-v1");
const ED25519_SPKI = Buffer.from("302a300506032b6570032100", "hex");

/**
 * The fee payer may fund a create, receive a close refund, or seed a purse.
 * Any other instruction that names it as a signer or writable account is refused,
 * including accounts inside a vault CPI.
 */
function refuseFeePayerSpend(ix: Ix, feePayer: PublicKey, programId: PublicKey) {
  const tag = ix.data[0];
  // Never let the fee payer fund ML-DSA rent. Say so before the generic spend refuse.
  if (tag === 7 && ix.keys[0]?.equals(feePayer)) {
    throw new RelayRefuse("Extra-strong vault rent (~0.316 SOL) must be paid by you. The relayer will not cover it.");
  }
  for (let i = 0; i < ix.keys.length; i++) {
    if (!ix.keys[i]?.equals(feePayer)) continue;
    // Tag 0 creates are refused above. Shared-vault setup / proposal rent may still use the fee payer.
    const createPayer = (tag === TAG_ENABLE_MULTISIG && i === 2)
      || (tag === TAG_CREATE_PROPOSAL && i === 3)
      || (tag === TAG_ACCEPT_INVITE && i === 3)
      || (tag === TAG_EXECUTE_PROPOSAL && i === ix.keys.length - 1)
      || (tag === TAG_CANCEL_PROPOSAL && (ix.data.length === MSIG_HEADER_MLDSA ? i === 3 : i === ix.keys.length - 1));
    const closeRefund = tag === 6 && i === 1;
    if (createPayer || closeRefund) continue;
    if (ix.signer[i] || ix.writable[i]) throw new RelayRefuse("the transaction would spend the relayer's SOL");
    throw new RelayRefuse("the transaction would spend the relayer's SOL");
  }
  if (tag === 1) refuseFeePayerCpi(ix, feePayer);
  void programId;
}

/** Vault execute action 2. Inner account indexes point at this instruction's account list. */
function refuseFeePayerCpi(ix: Ix, feePayer: PublicKey) {
  const falcon = ix.data.length <= MLDSA_SPEND_ACTION ? SPEND_ACTION : MLDSA_SPEND_ACTION;
  if (ix.data.length < falcon + 2 || ix.data[falcon] !== 2) return;
  let cursor = falcon + 1;
  const count = ix.data[cursor] ?? 0;
  cursor += 1;
  for (let n = 0; n < count; n++) {
    if (cursor + 2 > ix.data.length) throw new RelayRefuse("unreadable vault CPI");
    const nAcc = ix.data[cursor + 1] ?? 0;
    cursor += 2;
    for (let i = 0; i < nAcc; i++) {
      if (cursor + 2 > ix.data.length) throw new RelayRefuse("unreadable vault CPI");
      const index = ix.data[cursor] ?? 0;
      const flags = ix.data[cursor + 1] ?? 0;
      cursor += 2;
      const key = ix.keys[index];
      if (key?.equals(feePayer) && (flags & 1 || flags & 2)) {
        throw new RelayRefuse("the transaction would spend the relayer's SOL");
      }
    }
    if (cursor + 2 > ix.data.length) throw new RelayRefuse("unreadable vault CPI");
    const len = ix.data[cursor]! | (ix.data[cursor + 1]! << 8);
    cursor += 2 + len;
  }
}

const MLDSA_ID_DOMAIN = Buffer.from("aetherbase-vault-mldsa-id-v1");

/**
 * A create the vault program would accept.
 * LEGACY Falcon (tag 0): length 1010, Ed25519 init sig, PDA = ["vault", ed].
 * Pure ML-DSA (tag 7): length 1329, no vault Ed25519, PDA = ["vault", sha256(domain||pk)].
 */
function requireVaultCreate(ix: Ix, programId: PublicKey): void {
  const tag = ix.data[0];
  if ((tag !== 0 && tag !== 7) || ix.keys.length < 2) {
    throw new RelayRefuse("not an aetherbase vault create");
  }

  if (tag === 7) {
    // Pure ML-DSA-44: tag | pk[1312] | delay u64 | lamports u64.
    const len = 1 + 1312 + 8 + 8;
    if (ix.data.length !== len) throw new RelayRefuse("not an aetherbase vault create");
    const pk = Buffer.from(ix.data.subarray(1, 1 + 1312));
    const id = createHash("sha256").update(MLDSA_ID_DOMAIN).update(pk).digest();
    let pda: PublicKey;
    try {
      [pda] = PublicKey.findProgramAddressSync([Buffer.from("vault"), id], programId);
    } catch {
      throw new RelayRefuse("not an aetherbase vault create");
    }
    if (!ix.keys[1].equals(pda)) throw new RelayRefuse("not an aetherbase vault create");
    return;
  }

  // LEGACY Falcon hybrid create for existing mainnet vaults / pre-upgrade clusters.
  const wireLen = 897;
  const delayAt = 930;
  const lamportAt = 938;
  const sigAt = 946;
  const len = sigAt + 64;
  if (ix.data.length !== len) throw new RelayRefuse("not an aetherbase vault create");
  const view = new DataView(ix.data.buffer, ix.data.byteOffset, ix.data.byteLength);
  const ed = Buffer.from(ix.data.subarray(1, 33));
  const wire = ix.data.subarray(33, 33 + wireLen);
  const delay = view.getBigUint64(delayAt, true);
  const lamports = view.getBigUint64(lamportAt, true);
  const sig = ix.data.subarray(sigAt, sigAt + 64);
  let pda: PublicKey;
  try {
    [pda] = PublicKey.findProgramAddressSync([Buffer.from("vault"), ed], programId);
  } catch {
    throw new RelayRefuse("not an aetherbase vault create");
  }
  if (!ix.keys[1].equals(pda)) throw new RelayRefuse("not an aetherbase vault create");
  const digest = createHash("sha256");
  digest.update(programId.toBytes());
  digest.update(ed);
  digest.update(wire);
  const delayBytes = Buffer.alloc(8);
  delayBytes.writeBigUInt64LE(delay);
  const lamportBytes = Buffer.alloc(8);
  lamportBytes.writeBigUInt64LE(lamports);
  digest.update(delayBytes);
  digest.update(lamportBytes);
  const message = Buffer.concat([INIT_DOMAIN, digest.digest()]);
  let ok = false;
  try {
    const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI, ed]), format: "der", type: "spki" });
    ok = verifyEd25519(null, message, key, sig);
  } catch {
    ok = false;
  }
  if (!ok) throw new RelayRefuse("not an aetherbase vault create");
}
