// Instruction codec for the hybrid vault. Byte layout matches solana/vault/src/lib.rs.
import { sha256 } from "@noble/hashes/sha2";
import { ed25519 } from "@noble/curves/ed25519";
import { SOLANA_PROGRAM_ID } from "./solana-net.js";

export const VAULT_LEN = 3300;
/** Pubkey of the account that paid the vault rent. Close refunds only this account. */
export const OFF_RENT_PAYER = 3268;
export const FALCON_WIRE = 897;
export const FALCON_SIG = 666;
/** Scheme byte in the vault account. 1 is Falcon-512. 2 is the ML-DSA-44 hybrid. */
export const SCHEME_FALCON = 1;
export const SCHEME_MLDSA = 2;
export const MLDSA_PK_LEN = 1312;
export const MLDSA_SIG_LEN = 2420;
export const MLDSA_PREPARED_LEN = 20544;
export const ML_OFF_PK = 84;
export const ML_OFF_DELAY = 1396;
export const ML_OFF_READY = 1404;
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
/** Tag 8 grow/prepare steps needed after tag 7 (Solana +10,240 growth cap). */
export const MLDSA_EXPAND_STEPS = 3;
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
export const MAX_CPI_IX = 8;
export const MAX_CPI_ACCOUNTS = 64;
/** Rent used by the program: (128 + account size) * 6960 lamports. */
export const LAMPORTS_PER_BYTE = 6960;
export function rentExempt(bytes: number): number {
  return (128 + bytes) * LAMPORTS_PER_BYTE;
}
export const VAULT_RENT = rentExempt(VAULT_LEN);
export const VAULT_RENT_MLDSA = rentExempt(VAULT_LEN_MLDSA);

/** Falcon unless the account is an ML-DSA vault (scheme byte 2, at least compact size). */
export function schemeOfVault(data: Uint8Array | null | undefined): "falcon" | "mldsa" {
  if (data && data.length >= ML_OFF_PREPARED && data[0] === 0x41 && data[9] === SCHEME_MLDSA) return "mldsa";
  return "falcon";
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
  try { ed25519.ExtendedPoint.fromHex(bytes); return true; }
  catch { return false; }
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

export function initMessage(programId: Uint8Array, ed: Uint8Array, falconWire: Uint8Array, delay: bigint, lamports: bigint): Uint8Array {
  const digest = sha256(concat(programId, ed, falconWire, u64(delay), u64(lamports)));
  return concat(text(INIT_DOMAIN), digest);
}

/** Ed25519-only. The Falcon key is committed later, by a both-signature instruction over [`pendingHash`]. */
export function stageMessage(vault: Uint8Array, currentEd: Uint8Array, newEd: Uint8Array, wire: Uint8Array): Uint8Array {
  const digest = sha256(concat(vault, currentEd, newEd, wire));
  return concat(text(STAGE_DOMAIN), digest);
}

export function pendingHash(ed: Uint8Array, wire: Uint8Array): Uint8Array {
  return sha256(concat(ed, wire));
}

export function stageInstruction(newEd: Uint8Array, wire: Uint8Array, edSig: Uint8Array): Uint8Array {
  if (newEd.length !== 32 || (wire.length !== FALCON_WIRE && wire.length !== MLDSA_PK_LEN) || edSig.length !== 64) {
    throw new Error("bad stage instruction");
  }
  return concat(u8(5), newEd, wire, edSig);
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
  return head.startsWith(SIGN_DOMAIN_V2) || head.startsWith(SIGN_DOMAIN) || head.startsWith(INIT_DOMAIN) || head.startsWith(STAGE_DOMAIN);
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
  if (kind === 5) return [{ label: "Action", value: "Cancel recovery" }];
  if (kind === 7) return [{ label: "Action", value: "Finish recovery" }];
  if (kind === 8) return [{ label: "Action", value: "Close the vault and return its rent" }];
  return [{ label: "Action", value: "Vault instruction" }];
}
