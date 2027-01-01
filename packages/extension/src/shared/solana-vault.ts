// Instruction codec for the Solana vault. Byte layout matches solana/vault/src/lib.rs.
// Scheme 1 (Falcon-512 + Ed25519) is LEGACY for existing mainnet hybrid vaults.
// Scheme 2 is pure ML-DSA-44: the ML-DSA signature is the only vault authorization.
import { sha256 } from "@noble/hashes/sha2";
import { ed25519 } from "@noble/curves/ed25519";
import { SOLANA_PROGRAM_ID } from "./solana-net.js";

export const VAULT_LEN = 3300;
/** Pubkey of the account that paid the vault rent. Close refunds only this account. */
export const OFF_RENT_PAYER = 3268;
export const FALCON_WIRE = 897;
export const FALCON_SIG = 666;
/** Scheme byte in the vault account. 1 is legacy Falcon-512 hybrid. 2 is pure ML-DSA-44. */
export const SCHEME_FALCON = 1;
export const SCHEME_MLDSA = 2;
export const MLDSA_PK_LEN = 1312;
export const MLDSA_SIG_LEN = 2420;
export const MLDSA_PREPARED_LEN = 20544;
/** Domain bound into the vault PDA id for pure ML-DSA vaults. */
export const MLDSA_ID_DOMAIN = "aetherbase-vault-mldsa-id-v1";
export const ML_OFF_PK = 84;
export const ML_OFF_DELAY = 1396;
export const ML_OFF_READY = 1404;
/** Unused on pure ML-DSA (was hybrid Ed25519 backup). Kept so compact offsets stay stable. */
export const ML_OFF_BACKUP_ED = 1412;
export const ML_OFF_BACKUP_PK = 1444;
export const ML_OFF_PENDING_ED = 2756;
export const ML_OFF_PENDING_PK = 2788;
export const ML_OFF_PENDING_HASH = 4100;
export const ML_OFF_RENT_PAYER = 4132;
/** Compact ML-DSA account before tag 8 grows it for the prepared key. */
export const VAULT_LEN_MLDSA_COMPACT = 4164;
/** u8. 1 when the prepared key is stored. */
export const ML_OFF_PREPARED_READY = 4164;
/** 4-byte aligned start of the prepared key. */
export const ML_OFF_PREPARED = 4168;
export const VAULT_LEN_MLDSA = 24712;
/** Backup prepared key region (grown by tag 8 after set-recovery). */
export const ML_OFF_BACKUP_PREPARED_READY = VAULT_LEN_MLDSA;
export const ML_OFF_BACKUP_PREPARED = 24716;
export const VAULT_LEN_MLDSA_FULL = ML_OFF_BACKUP_PREPARED + MLDSA_PREPARED_LEN; // 45260
/** Tag 8 grow/prepare steps needed after tag 7 (Solana +10,240 growth cap). */
export const MLDSA_EXPAND_STEPS = 3;
/** Extra tag 8 steps to grow from primary-ready size to backup-prepared size. */
export const MLDSA_BACKUP_EXPAND_STEPS = 3;
export const SIGN_DOMAIN = "aetherbase-vault-v1";
/** Program id, cluster genesis, and a real expiry. v1 signatures still verify on chain. */
export const SIGN_DOMAIN_V2 = "aetherbase-vault-v2";
/** The program rejects a v2 deadline further than this many slots ahead of its own clock. */
export const MAX_EXPIRY_SLOTS = 300n;
/**
 * Deadline used by the wallet. Half the program window, so a node a little behind
 * the slot we read still sees expiry - slot <= MAX_EXPIRY_SLOTS, and a node a little
 * ahead still sees the deadline in the future. Slots are about 400 ms.
 */
export const EXPIRY_MARGIN_SLOTS = 150n;
export const INIT_DOMAIN = "aetherbase-vault-init-v1";
export const STAGE_DOMAIN = "aetherbase-vault-stage-v1";
export const MSIG_DOMAIN = "aetherbase-vault-msig-v1";

export const OFF_MODE = 11;
export const MODE_SINGLE = 0;
export const MODE_MULTISIG = 1;

export const MSIG_DISC = "AETHRMS1";
export const PROP_DISC = "AETHRPR1";
export const MSIG_HEADER = 1 + 1 + 8 + 8 + 64 + FALCON_SIG;
/** Pure ML-DSA shared-vault header: tag | signer | id | expiry | mldsa_sig[2420]. */
export const MSIG_HEADER_MLDSA = 1 + 1 + 8 + 8 + MLDSA_SIG_LEN;
/** MultisigConfig version for pure ML-DSA members. */
export const MSIG_VERSION_MLDSA = 2;
/** state(1) + pad(7) + pk_or_hash(1312). */
export const SLOT_LEN_ML = 8 + MLDSA_PK_LEN;
export const OFF_MSIG_SLOTS_ML = 88;
export const OFF_MSIG_GENERATION_ML = OFF_MSIG_SLOTS_ML + 5 * SLOT_LEN_ML;
export const OFF_MSIG_EPOCH_ML = OFF_MSIG_GENERATION_ML + 8;
export const MSIG_LEN_ML = OFF_MSIG_EPOCH_ML + 8;
/** ready(1) + pad(3) + prepared(20544). Prepared bytes start at offset 4. */
export const MPREP_PREPARED_OFF = 4;
export const MPREP_LEN = MPREP_PREPARED_OFF + MLDSA_PREPARED_LEN;
/** Compact mprep before tag 8: ready + pad + pk. */
export const MPREP_COMPACT_LEN = MPREP_PREPARED_OFF + MLDSA_PK_LEN;
/** Tag 8 grow steps for a compact mprep (+10,240 each). */
export const MPREP_EXPAND_STEPS = 3;
/**
 * MultisigConfig size. Header includes rent_payer at offset 56; signer slots
 * start at 88. Generation (slot of enable) and epoch (member removals) follow
 * the slots. Tags 7–8 are reserved for ML-DSA create/expand on the sibling PR.
 */
export const OFF_MSIG_GENERATION = 88 + 5 * (32 + 1 + 7 + 1024);
export const OFF_MSIG_EPOCH = OFF_MSIG_GENERATION + 8;
export const MSIG_LEN = OFF_MSIG_EPOCH + 8;
export const MAX_PROP_ACTION = 1200;
/** Proposal header includes rent_payer (32) before the action bytes. */
export const PROP_HEAD = 98;
/** Copied from the config when the proposal is opened. */
export const OFF_PROP_GENERATION = PROP_HEAD + MAX_PROP_ACTION;
export const OFF_PROP_EPOCH = OFF_PROP_GENERATION + 8;
export const PROP_LEN = OFF_PROP_EPOCH + 8;
export const OFF_PROP_RENT_PAYER = 64;
export const OFF_PROP_ACTION_LEN = 96;
export const OFF_PROP_ACTION = 98;
export const OFF_PROP_STATUS = 10;
export const OFF_PROP_THRESHOLD = 11;
export const OFF_PROP_MASK = 12;
export const OFF_PROP_ID = 16;
export const OFF_MSIG_RENT_PAYER = 56;
export const OFF_MSIG_SLOTS = 88;
export const MSIG_SLOT_LEN = 32 + 1 + 7 + 1024;
/** Vault recovery ready slot. Zero means no pending recovery. */
export const OFF_READY = 1116;

export const SLOT_EMPTY = 0;
export const SLOT_INVITED = 1;
export const SLOT_ACTIVE = 2;

export const PROP_ACTIVE = 0;
export const PROP_EXECUTED = 1;
export const PROP_CANCELLED = 2;

export const ACTION_SET_THRESHOLD = 9;
export const ACTION_ADD_SIGNER = 10;
export const ACTION_REMOVE_SIGNER = 11;
export const ACTION_SET_INVITE = 12;
export const ACTION_SET_BACKUP = 13;

/** Instruction tags. 7–8 reserved for ML-DSA; shared vault starts at 9. */
export const TAG_ENABLE_MULTISIG = 9;
export const TAG_ACCEPT_INVITE = 10;
export const TAG_CREATE_PROPOSAL = 11;
export const TAG_APPROVE_PROPOSAL = 12;
export const TAG_EXECUTE_PROPOSAL = 13;
export const TAG_CANCEL_PROPOSAL = 14;
export const MAX_CPI_IX = 8;
export const MAX_CPI_ACCOUNTS = 64;
/** Rent used by the program: (128 + account size) * 6960 lamports. */
export const LAMPORTS_PER_BYTE = 6960;
export function rentExempt(bytes: number): number {
  return (128 + bytes) * LAMPORTS_PER_BYTE;
}
export const VAULT_RENT = rentExempt(VAULT_LEN);
export const VAULT_RENT_MLDSA = rentExempt(VAULT_LEN_MLDSA);
export const VAULT_RENT_MLDSA_FULL = rentExempt(VAULT_LEN_MLDSA_FULL);

/**
 * Legacy Falcon unless the on-chain account is a pure ML-DSA vault.
 * Prefer scheme byte 2. A vault-program account that is not the 3,300-byte
 * Falcon layout is also ML-DSA, including compact and mid-prepare sizes.
 */
export function schemeOfVault(data: Uint8Array | null | undefined): "falcon" | "mldsa" {
  if (!data || data.length < 10 || data[0] !== 0x41) return "falcon";
  if (data[9] === SCHEME_MLDSA) return "mldsa";
  if (data.length >= VAULT_LEN_MLDSA_COMPACT && data.length !== VAULT_LEN) return "mldsa";
  return "falcon";
}

/** PDA identity for a pure ML-DSA vault: sha256(domain || pk). */
export function mldsaVaultId(pk: Uint8Array): Uint8Array {
  if (pk.length !== MLDSA_PK_LEN) throw new Error("bad ML-DSA public key");
  return sha256(concat(text(MLDSA_ID_DOMAIN), pk));
}

/** Spend instruction header length: legacy hybrid includes Ed25519; pure ML-DSA does not. */
export function spendHeaderLen(scheme: "falcon" | "mldsa"): number {
  return scheme === "mldsa" ? 1 + 8 + 8 + MLDSA_SIG_LEN : 1 + 8 + 8 + 64 + FALCON_SIG;
}

/** True when tag 8 has finished writing the prepared key. */
export function mldsaPreparedReady(data: Uint8Array | null | undefined): boolean {
  return !!data
    && data.length >= VAULT_LEN_MLDSA
    && data[9] === SCHEME_MLDSA
    && data[ML_OFF_PREPARED_READY] === 1;
}

export function vaultRentOf(data: Uint8Array): number {
  return schemeOfVault(data) === "mldsa" ? VAULT_RENT_MLDSA : VAULT_RENT;
}
export const MSIG_RENT = rentExempt(MSIG_LEN);
export const MSIG_RENT_ML = rentExempt(MSIG_LEN_ML);
export const MPREP_RENT = rentExempt(MPREP_LEN);
export const MPREP_RENT_COMPACT = rentExempt(MPREP_COMPACT_LEN);
export const PROP_RENT = rentExempt(PROP_LEN);

const OFF_NONCE = 12;
const OFF_BUMP = 10;

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function b58encode(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const size = Math.ceil(bytes.length * 138 / 100) + 1;
  const b58 = new Uint8Array(size);
  let length = 0;
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    let j = 0;
    for (let k = size - 1; (carry !== 0 || j < length) && k >= 0; k--, j++) {
      carry += 256 * b58[k];
      b58[k] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    length = j;
  }
  let it = size - length;
  while (it < size && b58[it] === 0) it++;
  let out = "1".repeat(zeros);
  for (; it < size; it++) out += B58[b58[it]];
  return out;
}

export function b58decode(text: string): Uint8Array {
  const bytes = [0];
  for (const ch of text) {
    const val = B58.indexOf(ch);
    if (val < 0) throw new Error("not a base58 address");
    let carry = val;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  // A leading "1" is a leading zero byte. The accumulator already holds one zero, so the
  // last "1" must not add another or the system address (32 ones) becomes 33 bytes.
  for (let i = 0; text[i] === "1" && i < text.length - 1; i++) bytes.push(0);
  return Uint8Array.from(bytes.reverse());
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const n = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const u8 = (n: number) => Uint8Array.of(n & 0xff);
function u64(n: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
}
const text = (s: string) => new TextEncoder().encode(s);

export function onCurve(bytes: Uint8Array): boolean {
  // @noble/curves 1.x: ExtendedPoint.fromHex. 2.x: Point.fromBytes (ExtendedPoint is gone).
  // Calling a missing API always throws and every PDA wrongly uses bump 255.
  try {
    const api = ed25519 as {
      Point?: { fromBytes: (b: Uint8Array) => unknown };
      ExtendedPoint?: { fromHex: (b: Uint8Array | string) => unknown };
    };
    if (api.Point?.fromBytes) {
      api.Point.fromBytes(bytes);
      return true;
    }
    if (api.ExtendedPoint?.fromHex) {
      api.ExtendedPoint.fromHex(bytes);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function findProgramAddress(seeds: Uint8Array[], programId: Uint8Array): { address: Uint8Array; bump: number } {
  if (programId.length !== 32) throw new Error("program id must be 32 bytes");
  for (let bump = 255; bump >= 0; bump--) {
    const hash = sha256(concat(...seeds, u8(bump), programId, text("ProgramDerivedAddress")));
    if (!onCurve(hash)) return { address: hash, bump };
  }
  throw new Error("no program address");
}

/** PDA seeds: "vault" || ed25519 identity || bump. The identity never changes when keys rotate. */
/** System-owned purse. Seeds: "purse" || vault address || bump. Spendable SOL lives here. */
export function findPursePda(vault: Uint8Array, programId = b58decode(SOLANA_PROGRAM_ID)): { address: Uint8Array; bump: number } {
  if (vault.length !== 32) throw new Error("vault address must be 32 bytes");
  return findProgramAddress([text("purse"), vault], programId);
}

/** Rent-exempt minimum of a zero-data system account. The purse keeps this. */
export const PURSE_RENT = (128 + 0) * 6960;

/**
 * SOL the user can send. The data account keeps its rent. Once the purse
 * exists it keeps its own rent too, so a withdrawal cannot close it.
 */
export function spendableVaultSol(vaultLamports: bigint, purseLamports: bigint, vaultRent = BigInt(VAULT_RENT), purseRent = BigInt(PURSE_RENT)): bigint {
  const vaultFree = vaultLamports > vaultRent ? vaultLamports - vaultRent : 0n;
  const purseFree = purseLamports > purseRent ? purseLamports - purseRent : 0n;
  return vaultFree + purseFree;
}

export interface SolPart { amount: bigint; fromPurse: boolean }

/**
 * Where a SOL send is paid from. The program pays from the purse or from the vault account, never
 * both in one spend, so a send larger than the purse takes two. Null when there is not enough.
 * The vault part goes first: a purse spend sweeps the vault's extra SOL onto the purse.
 */
export function splitSolSend(lamports: bigint, vaultFree: bigint, purseFree: bigint): SolPart[] | null {
  const pursePart = purseFree >= lamports ? lamports : purseFree;
  const vaultPart = lamports - pursePart;
  if (vaultPart > vaultFree) return null;
  return [
    ...(vaultPart > 0n ? [{ amount: vaultPart, fromPurse: false }] : []),
    ...(pursePart > 0n ? [{ amount: pursePart, fromPurse: true }] : []),
  ];
}

export function findVaultPda(identity: Uint8Array, programId = b58decode(SOLANA_PROGRAM_ID)): { address: Uint8Array; bump: number } {
  if (identity.length !== 32) throw new Error("vault identity must be 32 bytes");
  return findProgramAddress([text("vault"), identity], programId);
}

export function findMsigPda(vault: Uint8Array, programId = b58decode(SOLANA_PROGRAM_ID)): { address: Uint8Array; bump: number } {
  if (vault.length !== 32) throw new Error("vault address must be 32 bytes");
  return findProgramAddress([text("msig"), vault], programId);
}

/** `generation` comes from the vault's MultisigConfig ({@link readMsigState}). */
export function findProposalPda(vault: Uint8Array, generation: bigint, proposalId: bigint, programId = b58decode(SOLANA_PROGRAM_ID)): { address: Uint8Array; bump: number } {
  if (vault.length !== 32) throw new Error("vault address must be 32 bytes");
  return findProgramAddress([text("proposal"), vault, u64(generation), u64(proposalId)], programId);
}

/** Prepared ML-DSA member key. Seeds: "mprep" || vault || index_u8. */
export function findMprepPda(vault: Uint8Array, index: number, programId = b58decode(SOLANA_PROGRAM_ID)): { address: Uint8Array; bump: number } {
  if (vault.length !== 32) throw new Error("vault address must be 32 bytes");
  if (!Number.isInteger(index) || index < 0 || index > 255) throw new Error("bad member slot");
  return findProgramAddress([text("mprep"), vault, u8(index)], programId);
}

/** True when this MultisigConfig stores pure ML-DSA members. */
export function msigIsMldsa(data: Uint8Array | null | undefined): boolean {
  return !!data && data.length >= MSIG_LEN_ML && data[8] === MSIG_VERSION_MLDSA;
}

export function readMode(data: Uint8Array): number {
  if (data.length < VAULT_LEN || data[0] !== 0x41) return MODE_SINGLE;
  return data[OFF_MODE] ?? MODE_SINGLE;
}

/** Shared-vault digest: program || cluster || vault || tag || signer || id || expiry || sha256(body). */
export function msigDigest(
  programId: Uint8Array,
  cluster: Uint8Array,
  vault: Uint8Array,
  tag: number,
  signerIndex: number,
  id: bigint,
  expiry: bigint,
  body: Uint8Array,
  /** When true, `body` is already the sha256 bound into the digest (approvals and cancel). */
  bodyIsHash = false,
): Uint8Array {
  if (programId.length !== 32 || cluster.length !== 32 || vault.length !== 32) throw new Error("bad multisig digest");
  const bodyHash = bodyIsHash ? body : sha256(body);
  if (bodyIsHash && bodyHash.length !== 32) throw new Error("bad multisig digest");
  return sha256(concat(programId, cluster, vault, u8(tag), u8(signerIndex), u64(id), u64(expiry), bodyHash));
}

export function msigMessage(
  programId: Uint8Array,
  cluster: Uint8Array,
  vault: Uint8Array,
  tag: number,
  signerIndex: number,
  id: bigint,
  expiry: bigint,
  body: Uint8Array,
  bodyIsHash = false,
): Uint8Array {
  return concat(text(MSIG_DOMAIN), msigDigest(programId, cluster, vault, tag, signerIndex, id, expiry, body, bodyIsHash));
}

/** Signed to open, approve or cancel. The generation stops replay after a recovery and re-enable. */
export function proposalActionHash(generation: bigint, action: Uint8Array): Uint8Array {
  return sha256(concat(u64(generation), action));
}

export interface MsigInvite { ed: Uint8Array; falconHash: Uint8Array }

/** Tag 9 body: threshold | n_invites | (ed[32] || hash[32])×n. */
export function enableMultisigBody(threshold: number, invites: MsigInvite[]): Uint8Array {
  if (threshold < 1 || invites.length < 1 || invites.length > 4) throw new Error("bad shared vault setup");
  const parts = [u8(threshold), u8(invites.length)];
  for (const row of invites) {
    if (row.ed.length !== 32 || row.falconHash.length !== 32) throw new Error("bad invite");
    parts.push(row.ed, row.falconHash);
  }
  return concat(...parts);
}

/** Tag 9 body for a pure ML-DSA vault: threshold | n_invites | sha256(pk)[32]×n. */
export function enableMultisigBodyMldsa(threshold: number, hashes: Uint8Array[]): Uint8Array {
  if (threshold < 1 || hashes.length < 1 || hashes.length > 4) throw new Error("bad shared vault setup");
  const parts = [u8(threshold), u8(hashes.length)];
  for (const hash of hashes) {
    if (hash.length !== 32) throw new Error("bad invite");
    parts.push(hash);
  }
  return concat(...parts);
}

/** Pack a hybrid-signed multisig instruction (tags 9–12, 14). */
export function multisigInstruction(
  tag: number,
  signerIndex: number,
  id: bigint,
  expiry: bigint,
  edSig: Uint8Array,
  falconSig: Uint8Array,
  body: Uint8Array = new Uint8Array(),
): Uint8Array {
  if (edSig.length !== 64 || falconSig.length !== FALCON_SIG) throw new Error("bad multisig signatures");
  return concat(u8(tag), u8(signerIndex), u64(id), u64(expiry), edSig, falconSig, body);
}

/** Pack a pure ML-DSA multisig instruction (tags 9–12, 14). */
export function multisigInstructionMldsa(
  tag: number,
  signerIndex: number,
  id: bigint,
  expiry: bigint,
  mldsaSig: Uint8Array,
  body: Uint8Array = new Uint8Array(),
): Uint8Array {
  if (mldsaSig.length !== MLDSA_SIG_LEN) throw new Error("bad ML-DSA multisig signature");
  return concat(u8(tag), u8(signerIndex), u64(id), u64(expiry), mldsaSig, body);
}

/** Tag 13: proposal id only. */
export function executeProposalData(proposalId: bigint): Uint8Array {
  return concat(u8(TAG_EXECUTE_PROPOSAL), u64(proposalId));
}

/** Tag 14 while expired: proposal id. Active cancel uses a full multisig header. */
export function cancelProposalData(proposalId: bigint, signed?: {
  signerIndex: number;
  expiry: bigint;
  edSig: Uint8Array;
  falconSig: Uint8Array;
}): Uint8Array {
  if (!signed) return concat(u8(TAG_CANCEL_PROPOSAL), u64(proposalId));
  return multisigInstruction(TAG_CANCEL_PROPOSAL, signed.signerIndex, proposalId, signed.expiry, signed.edSig, signed.falconSig);
}

export function setThresholdAction(threshold: number): Uint8Array {
  if (threshold < 1 || threshold > 255) throw new Error("bad threshold");
  return Uint8Array.of(ACTION_SET_THRESHOLD, threshold);
}

export function addSignerAction(ed: Uint8Array, falconWire: Uint8Array): Uint8Array {
  if (ed.length !== 32 || falconWire.length !== FALCON_WIRE) throw new Error("bad signer");
  return concat(u8(ACTION_ADD_SIGNER), ed, falconWire);
}

export function removeSignerAction(ed: Uint8Array): Uint8Array {
  if (ed.length !== 32) throw new Error("bad signer");
  return concat(u8(ACTION_REMOVE_SIGNER), ed);
}

/** Pure ML-DSA remove: `11 || sha256(pk)[32]`. Same 33-byte layout as Falcon remove. */
export function removeSignerActionMldsa(hash: Uint8Array): Uint8Array {
  if (hash.length !== 32) throw new Error("bad signer");
  return concat(u8(ACTION_REMOVE_SIGNER), hash);
}

export function setInviteAction(ed: Uint8Array, falconHash: Uint8Array): Uint8Array {
  if (ed.length !== 32 || falconHash.length !== 32) throw new Error("bad invite");
  return concat(u8(ACTION_SET_INVITE), ed, falconHash);
}

/** Pure ML-DSA invite: `12 || sha256(pk)[32]`. */
export function setInviteActionMldsa(hash: Uint8Array): Uint8Array {
  if (hash.length !== 32) throw new Error("bad invite");
  return concat(u8(ACTION_SET_INVITE), hash);
}

/** One line a vault owner sends to the person they invited. Safe to share: it holds no secret. */
export interface SharedInvite {
  vault: string;
  /** Slot the person was given in the member list. The owner is 0. */
  memberIndex: number;
  /** Ed25519 key the vault expects to join. */
  ed: string;
  /** SHA-256 over that key and its Falcon-512 key, as 64 hex characters. */
  falconHash: string;
}

/** One line a person sends to a vault owner so they can be invited. */
export interface MemberCode {
  ed: string;
  falconHash: string;
  /** Pure ML-DSA member codes use version 2 and identify the person by sha256(pk). */
  scheme?: "falcon" | "mldsa";
}

export const SHARED_INVITE_PREFIX = "pq-shared-vault";
export const MEMBER_CODE_PREFIX = "pq-shared-member";
export const MAX_MSIG_MEMBERS = 5;

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

export function hexTo32(hex: string): Uint8Array {
  const clean = hex.trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) throw new Error("A key fingerprint is 64 characters, 0-9 and a-f.");
  return Uint8Array.from({ length: 32 }, (_, i) => Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16));
}

/** The same 32-byte key in its one canonical spelling, or null. */
function key32(text: string): string | null {
  if (text.length < 32 || text.length > 44) return null;
  try {
    const raw = b58decode(text);
    return raw.length === 32 ? b58encode(raw) : null;
  } catch { return null; }
}

function hash32(text: string): string | null {
  return /^[0-9a-f]{64}$/i.test(text) ? text.toLowerCase() : null;
}

export function encodeSharedInvite(invite: SharedInvite): string {
  const vault = key32(invite.vault);
  const hash = hash32(invite.falconHash);
  if (!vault || !hash || !Number.isInteger(invite.memberIndex) || invite.memberIndex < 1 || invite.memberIndex >= MAX_MSIG_MEMBERS) {
    throw new Error("bad invite");
  }
  // Version 2: the invited slot stores only sha256(pk). The fingerprint is that hash.
  if (invite.ed === b58encode(hexTo32(hash))) {
    return [SHARED_INVITE_PREFIX, "2", vault, invite.memberIndex, hash].join(":");
  }
  const ed = key32(invite.ed);
  if (!ed) throw new Error("bad invite");
  return [SHARED_INVITE_PREFIX, "1", vault, invite.memberIndex, ed, hash].join(":");
}

/** Reads an invite back. Line breaks a chat app added are ignored. */
export function parseSharedInvite(text: string): SharedInvite {
  const parts = text.replace(/\s+/g, "").split(":");
  if (parts[0] === MEMBER_CODE_PREFIX) throw new Error("That is a member code. Ask the vault owner for the invite they made from it.");
  if (parts[0] !== SHARED_INVITE_PREFIX) throw new Error("That is not a shared vault invite. It starts with pq-shared-vault.");
  if (parts[1] !== "1" && parts[1] !== "2") throw new Error("This invite is from a newer version. Update Aetherbase and try again.");
  const vault = key32(parts[2] ?? "");
  const memberIndex = /^[1-4]$/.test(parts[3] ?? "") ? Number(parts[3]) : 0;
  if (parts[1] === "2") {
    const falconHash = hash32(parts[4] ?? "");
    if (parts.length !== 5 || !vault || !falconHash || !memberIndex) throw new Error("This invite is incomplete. Copy the whole line and try again.");
    return { vault, memberIndex, ed: b58encode(hexTo32(falconHash)), falconHash };
  }
  const ed = key32(parts[4] ?? "");
  const falconHash = hash32(parts[5] ?? "");
  if (parts.length !== 6 || !vault || !ed || !falconHash || !memberIndex) throw new Error("This invite is incomplete. Copy the whole line and try again.");
  return { vault, memberIndex, ed, falconHash };
}

export function encodeMemberCode(code: MemberCode): string {
  const hash = hash32(code.falconHash);
  if (!hash) throw new Error("bad member code");
  if (code.scheme === "mldsa" || code.ed === b58encode(hexTo32(hash))) {
    return [MEMBER_CODE_PREFIX, "2", hash].join(":");
  }
  const ed = key32(code.ed);
  if (!ed) throw new Error("bad member code");
  return [MEMBER_CODE_PREFIX, "1", ed, hash].join(":");
}

/** Reads a member code, or an address and fingerprint typed next to each other. */
export function parseMemberCode(text: string): MemberCode {
  const trimmed = text.trim();
  const flat = trimmed.replace(/\s+/g, "");
  if (flat.startsWith(`${SHARED_INVITE_PREFIX}:`)) throw new Error("That is an invite, not a member code. Ask the person for their member code.");
  let parts: string[];
  if (flat.startsWith(`${MEMBER_CODE_PREFIX}:`)) {
    const [, version, ...rest] = flat.split(":");
    if (version === "2") {
      const falconHash = hash32(rest[0] ?? "");
      if (rest.length !== 1 || !falconHash) throw new Error("This member code is incomplete. Copy the whole line and try again.");
      return { ed: b58encode(hexTo32(falconHash)), falconHash, scheme: "mldsa" };
    }
    if (version !== "1") throw new Error("This member code is from a newer version. Update Aetherbase and try again.");
    parts = rest;
  } else parts = trimmed.split(/[\s:,]+/);
  if (parts.length === 1) {
    const falconHash = hash32(parts[0] ?? "");
    if (falconHash) return { ed: b58encode(hexTo32(falconHash)), falconHash, scheme: "mldsa" };
  }
  const ed = key32(parts[0] ?? "");
  const falconHash = hash32(parts[1] ?? "");
  if (parts.length !== 2 || !ed || !falconHash) throw new Error("This member code is incomplete. Copy the whole line and try again.");
  // A vault address never signs, so a member built on one could never join.
  if (!onCurve(b58decode(ed))) throw new Error("That address is a vault, not a person's key. Ask them for the member code from their app.");
  return { ed, falconHash };
}

/** Installs the staged key as the backup key of a shared vault. */
export function setBackupAction(delay: bigint, hash: Uint8Array): Uint8Array {
  if (hash.length !== 32) throw new Error("bad staged key hash");
  return concat(u8(ACTION_SET_BACKUP), u64(delay), hash);
}

const OFF_MSIG_THRESHOLD = 10;
const OFF_MSIG_NEXT = 48;
const OFF_PROP_EXPIRY = 24;

export interface ProposalView {
  id: bigint;
  status: number;
  threshold: number;
  approvalMask: number;
  expiry: bigint;
  generation: bigint;
  epoch: bigint;
  action: Uint8Array;
  /** Account that paid the proposal's rent. Execute and cancel must return it there. */
  rentPayer: Uint8Array;
}

export interface MsigState {
  threshold: number;
  nextProposal: bigint;
  generation: bigint;
  epoch: bigint;
}

export function readMsigState(data: Uint8Array): MsigState {
  const ml = msigIsMldsa(data);
  if (data.length < (ml ? MSIG_LEN_ML : MSIG_LEN)) throw new Error("not a multisig account");
  const head = new TextDecoder().decode(data.subarray(0, MSIG_DISC.length));
  if (head !== MSIG_DISC) throw new Error("not a multisig account");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    threshold: data[OFF_MSIG_THRESHOLD] ?? 0,
    nextProposal: view.getBigUint64(OFF_MSIG_NEXT, true),
    generation: view.getBigUint64(ml ? OFF_MSIG_GENERATION_ML : OFF_MSIG_GENERATION, true),
    epoch: view.getBigUint64(ml ? OFF_MSIG_EPOCH_ML : OFF_MSIG_EPOCH, true),
  };
}

export function readMsigNextProposal(data: Uint8Array): bigint {
  return readMsigState(data).nextProposal;
}

/** False once a member was removed after the proposal opened. It can only be closed. */
export function proposalIsCurrent(prop: ProposalView, msig: MsigState): boolean {
  return prop.generation === msig.generation && prop.epoch === msig.epoch;
}

/** Approvals the program will ask for: the stricter of then and now. */
export function approvalsNeeded(prop: ProposalView, msig: MsigState): number {
  return Math.max(prop.threshold, msig.threshold);
}

export function readProposal(data: Uint8Array): ProposalView {
  if (data.length < PROP_LEN) throw new Error("not a proposal account");
  const head = new TextDecoder().decode(data.subarray(0, PROP_DISC.length));
  if (head !== PROP_DISC) throw new Error("not a proposal account");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const actionLen = view.getUint16(OFF_PROP_ACTION_LEN, true);
  return {
    id: view.getBigUint64(OFF_PROP_ID, true),
    status: data[OFF_PROP_STATUS] ?? 0,
    threshold: data[OFF_PROP_THRESHOLD] ?? 0,
    approvalMask: data[OFF_PROP_MASK] ?? 0,
    expiry: view.getBigUint64(OFF_PROP_EXPIRY, true),
    generation: view.getBigUint64(OFF_PROP_GENERATION, true),
    epoch: view.getBigUint64(OFF_PROP_EPOCH, true),
    action: data.subarray(OFF_PROP_ACTION, OFF_PROP_ACTION + actionLen),
    rentPayer: data.subarray(OFF_PROP_RENT_PAYER, OFF_PROP_RENT_PAYER + 32),
  };
}

/** Recovery ready-slot. `0n` means nothing is pending. */
export function readRecoveryReady(data: Uint8Array): bigint {
  const off = schemeOfVault(data) === "mldsa" ? ML_OFF_READY : OFF_READY;
  if (data.length < off + 8) return 0n;
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(off, true);
}

export interface MsigMemberView {
  index: number;
  ed: Uint8Array;
  state: number;
  /** Key fingerprint the invited person has to prove. Only set while the invite is open. */
  inviteHash?: Uint8Array;
}

/** Active and invited members from a MultisigConfig account. */
export function readMsigMembers(data: Uint8Array): MsigMemberView[] {
  const ml = msigIsMldsa(data);
  if (data.length < (ml ? MSIG_LEN_ML : MSIG_LEN)) throw new Error("not a multisig account");
  const head = new TextDecoder().decode(data.subarray(0, MSIG_DISC.length));
  if (head !== MSIG_DISC) throw new Error("not a multisig account");
  const out: MsigMemberView[] = [];
  for (let i = 0; i < 5; i++) {
    if (ml) {
      const at = OFF_MSIG_SLOTS_ML + i * SLOT_LEN_ML;
      const state = data[at] ?? SLOT_EMPTY;
      if (state === SLOT_EMPTY) continue;
      if (state === SLOT_INVITED) {
        const inviteHash = data.subarray(at + 8, at + 40);
        out.push({ index: i, ed: inviteHash, state, inviteHash });
      } else {
        const pk = data.subarray(at + 8, at + 8 + MLDSA_PK_LEN);
        out.push({ index: i, ed: mldsaPendingHash(pk), state });
      }
      continue;
    }
    const at = OFF_MSIG_SLOTS + i * MSIG_SLOT_LEN;
    const state = data[at + 32] ?? SLOT_EMPTY;
    if (state === SLOT_EMPTY) continue;
    out.push({
      index: i,
      ed: data.subarray(at, at + 32),
      state,
      ...(state === SLOT_INVITED ? { inviteHash: data.subarray(at + 40, at + 72) } : {}),
    });
  }
  return out;
}

/** Plain-language labels for bits set in a proposal approval mask. */
export function approvedMemberLabels(mask: number, members: MsigMemberView[]): string[] {
  const labels: string[] = [];
  for (const member of members) {
    if (member.state !== SLOT_ACTIVE || (mask & (1 << member.index)) === 0) continue;
    const ed = b58encode(member.ed);
    labels.push(`Member ${member.index} (${ed.slice(0, 4)}…${ed.slice(-4)})`);
  }
  return labels;
}

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

/**
 * Associated token account for owner + mint. The token program defaults to classic SPL Token;
 * pass Token-2022 when that program owns the mint. `allowOwnerOffCurve` defaults to true so
 * vault PDAs and ML-DSA-44 typed-signer addresses derive. Pass false to reject an off-curve owner.
 */
export function associatedTokenAddress(owner: Uint8Array, mint: Uint8Array, tokenProgram?: Uint8Array, allowOwnerOffCurve = true): Uint8Array {
  if (owner.length !== 32) throw new Error("owner must be 32 bytes");
  if (!allowOwnerOffCurve && !onCurve(owner)) throw new Error("owner is off curve");
  return findProgramAddress([owner, tokenProgram ?? b58decode(TOKEN_PROGRAM), mint], b58decode(ATA_PROGRAM)).address;
}

export function spendMessage(vault: Uint8Array, tag: number, nonce: bigint, expiry: bigint, action: Uint8Array): Uint8Array {
  const digest = sha256(concat(vault, u8(tag), u64(nonce), u64(expiry), action));
  return concat(text(SIGN_DOMAIN), digest);
}

/** Slot deadline for a v2 spend. Stays inside the program window from a confirmed slot. */
export function expiryFor(slot: bigint): bigint {
  if (slot < 0n) throw new Error("expiry is required");
  const expiry = slot + EXPIRY_MARGIN_SLOTS;
  if (expiry <= 0n || expiry <= slot || expiry - slot > MAX_EXPIRY_SLOTS) throw new Error("expiry is required");
  return expiry;
}

/** v2 preimage: program id || cluster || vault || tag || nonce || expiry || action. */
export function spendMessageV2(
  programId: Uint8Array,
  cluster: Uint8Array,
  vault: Uint8Array,
  tag: number,
  nonce: bigint,
  expiry: bigint,
  action: Uint8Array,
): Uint8Array {
  if (programId.length !== 32 || cluster.length !== 32 || vault.length !== 32) throw new Error("bad v2 spend");
  if (expiry <= 0n) throw new Error("expiry is required");
  const digest = sha256(concat(programId, cluster, vault, u8(tag), u64(nonce), u64(expiry), action));
  return concat(text(SIGN_DOMAIN_V2), digest);
}

function u16(n: number): Uint8Array {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, n, true);
  return out;
}

/** sha256(program || nAcc || each pubkey || flags || u16le(dataLen) || data). */
export function ixBinding(program: Uint8Array, accounts: { key: Uint8Array; flags: number }[], data: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [program, u8(accounts.length)];
  for (const account of accounts) parts.push(account.key, u8(account.flags));
  parts.push(u16(data.length), data);
  return sha256(concat(...parts));
}

/** sha256(nIx || ixHash || ...). The CPI action ends with this. */
export function cpiBinding(ixHashes: Uint8Array[]): Uint8Array {
  return sha256(concat(u8(ixHashes.length), ...ixHashes));
}

/** LEGACY Falcon hybrid init message (Ed25519 binds the Falcon wire key). */
export function initMessage(programId: Uint8Array, ed: Uint8Array, falconWire: Uint8Array, delay: bigint, lamports: bigint): Uint8Array {
  const digest = sha256(concat(programId, ed, falconWire, u64(delay), u64(lamports)));
  return concat(text(INIT_DOMAIN), digest);
}

/** Pure ML-DSA create: tag 7 | pk | delay | lamports. No Ed25519 vault key. */
export function initMldsaInstruction(pk: Uint8Array, delay: bigint, lamports: bigint): Uint8Array {
  if (pk.length !== MLDSA_PK_LEN) throw new Error("bad ML-DSA init");
  return concat(u8(7), pk, u64(delay), u64(lamports));
}

/** LEGACY: Ed25519-only stage. The Falcon key is committed later over [`pendingHash`]. */
export function stageMessage(vault: Uint8Array, currentEd: Uint8Array, newEd: Uint8Array, wire: Uint8Array): Uint8Array {
  const digest = sha256(concat(vault, currentEd, newEd, wire));
  return concat(text(STAGE_DOMAIN), digest);
}

/** Pure ML-DSA stage message: vault || current pk || new pk. */
export function stageMessageMldsa(vault: Uint8Array, currentPk: Uint8Array, newPk: Uint8Array): Uint8Array {
  if (vault.length !== 32 || currentPk.length !== MLDSA_PK_LEN || newPk.length !== MLDSA_PK_LEN) {
    throw new Error("bad ML-DSA stage message");
  }
  return concat(text(STAGE_DOMAIN), sha256(concat(vault, currentPk, newPk)));
}

/** LEGACY Falcon pending commitment. */
export function pendingHash(ed: Uint8Array, wire: Uint8Array): Uint8Array {
  return sha256(concat(ed, wire));
}

/** Pure ML-DSA pending / invite commitment: sha256(pk). */
export function mldsaPendingHash(pk: Uint8Array): Uint8Array {
  if (pk.length !== MLDSA_PK_LEN) throw new Error("bad ML-DSA public key");
  return sha256(pk);
}

/** LEGACY Falcon stage instruction. */
export function stageInstruction(newEd: Uint8Array, wire: Uint8Array, edSig: Uint8Array): Uint8Array {
  if (newEd.length !== 32 || wire.length !== FALCON_WIRE || edSig.length !== 64) {
    throw new Error("bad stage instruction");
  }
  return concat(u8(5), newEd, wire, edSig);
}

/** Pure ML-DSA stage: tag 5 | new_pk | mldsa_sig. */
export function stageMldsaInstruction(newPk: Uint8Array, mldsaSig: Uint8Array): Uint8Array {
  if (newPk.length !== MLDSA_PK_LEN || mldsaSig.length !== MLDSA_SIG_LEN) throw new Error("bad ML-DSA stage");
  return concat(u8(5), newPk, mldsaSig);
}

/**
 * Pack a spend instruction.
 * Legacy Falcon: tag | nonce | expiry | ed_sig | falcon_sig | action.
 * Pure ML-DSA: tag | nonce | expiry | mldsa_sig | action (no Ed25519 vault sig).
 */
export function spendInstruction(
  tag: number,
  nonce: bigint,
  expiry: bigint,
  action: Uint8Array,
  sigs: { scheme: "falcon"; edSig: Uint8Array; pqSig: Uint8Array } | { scheme: "mldsa"; pqSig: Uint8Array },
): Uint8Array {
  if (sigs.scheme === "mldsa") {
    if (sigs.pqSig.length !== MLDSA_SIG_LEN) throw new Error("bad ML-DSA spend signature");
    return concat(u8(tag), u64(nonce), u64(expiry), sigs.pqSig, action);
  }
  if (sigs.edSig.length !== 64 || sigs.pqSig.length !== FALCON_SIG) throw new Error("bad Falcon spend signatures");
  return concat(u8(tag), u64(nonce), u64(expiry), sigs.edSig, sigs.pqSig, action);
}

export function rotateAction(hash: Uint8Array): Uint8Array {
  if (hash.length !== 32) throw new Error("bad staged key");
  return concat(u8(3), hash);
}

export function setRecoveryAction(delaySlots: bigint, hash: Uint8Array): Uint8Array {
  if (hash.length !== 32) throw new Error("bad staged key");
  return concat(u8(4), u64(delaySlots), hash);
}

export const CANCEL_RECOVERY = Uint8Array.of(5);
export const START_RECOVERY = Uint8Array.of(6);
export const FINISH_RECOVERY = Uint8Array.of(7);
/** Tag 6. Both signatures. The account list carries the stored rent payer. */
export const CLOSE_VAULT = Uint8Array.of(8);

export interface CpiAccount { key: Uint8Array; signer: boolean; writable: boolean }
export interface CpiIx { program: Uint8Array; accounts: CpiAccount[]; data: Uint8Array }

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** CPI action whose accounts are indexes into `order` (the vault instruction's account list). */
export function cpiAction(ixs: CpiIx[], order: Uint8Array[]): Uint8Array {
  if (ixs.length < 1 || ixs.length > MAX_CPI_IX) throw new Error("a route must be 1 to 8 instructions");
  const indexOf = (k: Uint8Array) => {
    const i = order.findIndex((a) => same(a, k));
    if (i < 0) throw new Error("an account in the route is missing from the vault instruction");
    return i;
  };
  const parts: Uint8Array[] = [u8(2), u8(ixs.length)];
  for (const ix of ixs) {
    if (ix.accounts.length < 1 || ix.accounts.length > MAX_CPI_ACCOUNTS) throw new Error(`each inner instruction can use at most ${MAX_CPI_ACCOUNTS} accounts`);
    if (ix.data.length > 65535) throw new Error("an inner instruction is too large");
    parts.push(u8(indexOf(ix.program)), u8(ix.accounts.length));
    for (const account of ix.accounts) {
      parts.push(u8(indexOf(account.key)), u8((account.signer ? 1 : 0) | (account.writable ? 2 : 0)));
    }
    const len = new Uint8Array(2);
    new DataView(len.buffer).setUint16(0, ix.data.length, true);
    parts.push(len, ix.data);
  }
  const hashes = ixs.map((ix) => ixBinding(
    ix.program,
    ix.accounts.map((account) => ({ key: account.key, flags: (account.signer ? 1 : 0) | (account.writable ? 2 : 0) })),
    ix.data,
  ));
  parts.push(cpiBinding(hashes));
  return concat(...parts);
}

export function readRentPayer(data: Uint8Array): Uint8Array {
  if (schemeOfVault(data) === "mldsa") return data.slice(ML_OFF_RENT_PAYER, ML_OFF_RENT_PAYER + 32);
  if (data.length < VAULT_LEN) throw new Error("vault account is the wrong size");
  return data.slice(OFF_RENT_PAYER, OFF_RENT_PAYER + 32);
}

export function readNonce(data: Uint8Array): bigint {
  const min = schemeOfVault(data) === "mldsa" ? VAULT_LEN_MLDSA : VAULT_LEN;
  if (data.length < min || data[0] !== 0x41) return 0n;
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(OFF_NONCE, true);
}

export function readBump(data: Uint8Array): number {
  return data[OFF_BUMP] ?? 0;
}

function solText(lamports: bigint): string {
  const whole = lamports / 1_000_000_000n;
  const frac = (lamports % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return `${whole.toString()}${frac ? `.${frac}` : ""}`;
}

export function solTransferAction(dest: Uint8Array, lamports: bigint): Uint8Array {
  return concat(u8(0), dest, u64(lamports));
}

/** SPL transfer: token program, source account, destination account, amount. 105 bytes. */
export function splTransferAction(program: Uint8Array, source: Uint8Array, dest: Uint8Array, amount: bigint): Uint8Array {
  if (program.length !== 32 || source.length !== 32 || dest.length !== 32) throw new Error("bad token transfer");
  return concat(u8(1), program, source, dest, u64(amount));
}

/** True when a dapp asked us to sign the vault domain itself. That would be a spend. */
export function isVaultDomain(message: Uint8Array): boolean {
  const head = new TextDecoder().decode(message.subarray(0, Math.min(message.length, 32)));
  return head.startsWith(SIGN_DOMAIN_V2) || head.startsWith(SIGN_DOMAIN) || head.startsWith(INIT_DOMAIN) || head.startsWith(STAGE_DOMAIN) || head.startsWith(MSIG_DOMAIN);
}

export interface PreviewLine { label: string; value: string }

/** Human description of an execute action. Does not invent prices. */
export function describeAction(action: Uint8Array): PreviewLine[] {
  const kind = action[0];
  if (kind === 0 && action.length === 41) {
    const dest = b58encode(action.subarray(1, 33));
    const lamports = new DataView(action.buffer, action.byteOffset + 33, 8).getBigUint64(0, true);
    return [
      { label: "Action", value: "Send SOL from the vault" },
      { label: "To", value: dest },
      { label: "Amount", value: `${solText(lamports)} SOL` },
    ];
  }
  if (kind === 1 && action.length === 105) {
    const amount = new DataView(action.buffer, action.byteOffset + 97, 8).getBigUint64(0, true);
    return [
      { label: "Action", value: "Send an SPL token from the vault" },
      { label: "From", value: b58encode(action.subarray(33, 65)) },
      { label: "To", value: b58encode(action.subarray(65, 97)) },
      { label: "Amount", value: amount.toString() },
    ];
  }
  if (kind === 2) return [{ label: "Action", value: "Run a program from the vault" }, { label: "Inner instructions", value: String(action[1] ?? 0) }];
  if (kind === 3 && action.length === 33) return [{ label: "Action", value: "Install the staged key" }];
  if (kind === 4 && action.length === 41) {
    const delay = new DataView(action.buffer, action.byteOffset + 1, 8).getBigUint64(0, true);
    return [{ label: "Action", value: "Arm recovery" }, { label: "Delay", value: `${delay} slots` }];
  }
  if (kind === ACTION_SET_BACKUP && action.length === 41) {
    const delay = new DataView(action.buffer, action.byteOffset + 1, 8).getBigUint64(0, true);
    return [{ label: "Action", value: "Change the backup recovery key" }, { label: "Delay", value: `${delay} slots` }];
  }
  if (kind === 5) return [{ label: "Action", value: "Cancel recovery" }];
  if (kind === 7) return [{ label: "Action", value: "Finish recovery" }];
  if (kind === 8) return [{ label: "Action", value: "Close the vault and return its rent" }];
  if (kind === ACTION_SET_THRESHOLD && action.length === 2) {
    return [{ label: "Action", value: "Change how many members must approve" }, { label: "Approvals needed", value: String(action[1]) }];
  }
  if (kind === ACTION_ADD_SIGNER && action.length === 1 + 32 + FALCON_WIRE) {
    return [{ label: "Action", value: "Add a vault member" }, { label: "Member", value: b58encode(action.subarray(1, 33)) }];
  }
  if (kind === ACTION_REMOVE_SIGNER && action.length === 33) {
    return [{ label: "Action", value: "Remove a vault member" }, { label: "Member", value: b58encode(action.subarray(1, 33)) }];
  }
  if (kind === ACTION_SET_INVITE && action.length === 65) {
    return [{ label: "Action", value: "Invite a new member" }, { label: "Member", value: b58encode(action.subarray(1, 33)) }];
  }
  if (kind === ACTION_SET_INVITE && action.length === 33) {
    return [{ label: "Action", value: "Invite a new member" }, { label: "Member", value: b58encode(action.subarray(1, 33)) }];
  }
  return [{ label: "Action", value: "Vault instruction" }];
}
