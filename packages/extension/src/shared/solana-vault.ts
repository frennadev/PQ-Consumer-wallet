// Instruction codec for the hybrid vault. Byte layout matches solana/vault/src/lib.rs.
import { sha256 } from "@noble/hashes/sha2";
import { ed25519 } from "@noble/curves/ed25519";
import { SOLANA_PROGRAM_ID } from "./solana-net.js";

export const VAULT_LEN = 2180;
export const FALCON_WIRE = 897;
export const FALCON_SIG = 666;
export const SIGN_DOMAIN = "aetherbase-vault-v1";
export const INIT_DOMAIN = "aetherbase-vault-init-v1";
/** Rent used by the program: (128 + account size) * 6960 lamports. */
export const LAMPORTS_PER_BYTE = 6960;
export function rentExempt(bytes: number): number {
  return (128 + bytes) * LAMPORTS_PER_BYTE;
}
export const VAULT_RENT = rentExempt(VAULT_LEN);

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
export function findVaultPda(identity: Uint8Array, programId = b58decode(SOLANA_PROGRAM_ID)): { address: Uint8Array; bump: number } {
  if (identity.length !== 32) throw new Error("vault identity must be 32 bytes");
  return findProgramAddress([text("vault"), identity], programId);
}

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

/** Associated token account for owner + mint. Read with getAccountInfo; the scan method is blocked on the public RPC. */
export function associatedTokenAddress(owner: Uint8Array, mint: Uint8Array): Uint8Array {
  return findProgramAddress([owner, b58decode(TOKEN_PROGRAM), mint], b58decode(ATA_PROGRAM)).address;
}

export function spendMessage(vault: Uint8Array, tag: number, nonce: bigint, expiry: bigint, action: Uint8Array): Uint8Array {
  const digest = sha256(concat(vault, u8(tag), u64(nonce), u64(expiry), action));
  return concat(text(SIGN_DOMAIN), digest);
}

export function initMessage(programId: Uint8Array, ed: Uint8Array, falconWire: Uint8Array, delay: bigint, lamports: bigint): Uint8Array {
  const digest = sha256(concat(programId, ed, falconWire, u64(delay), u64(lamports)));
  return concat(text(INIT_DOMAIN), digest);
}

export function readNonce(data: Uint8Array): bigint {
  if (data.length < VAULT_LEN || data[0] !== 0x41) return 0n;
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(OFF_NONCE, true);
}

export function readBump(data: Uint8Array): number {
  return data[OFF_BUMP] ?? 0;
}

export function solTransferAction(dest: Uint8Array, lamports: bigint): Uint8Array {
  return concat(u8(0), dest, u64(lamports));
}

/** True when a dapp asked us to sign the vault domain itself. That would be a spend. */
export function isVaultDomain(message: Uint8Array): boolean {
  const head = new TextDecoder().decode(message.subarray(0, Math.min(message.length, 32)));
  return head.startsWith(SIGN_DOMAIN) || head.startsWith(INIT_DOMAIN);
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
      { label: "Amount", value: `${Number(lamports) / 1e9} SOL` },
    ];
  }
  if (kind === 1 && action.length === 105) {
    return [
      { label: "Action", value: "Send an SPL token from the vault" },
      { label: "From", value: b58encode(action.subarray(33, 65)) },
      { label: "To", value: b58encode(action.subarray(65, 97)) },
    ];
  }
  if (kind === 2) return [{ label: "Action", value: "Run a program from the vault" }, { label: "Inner instructions", value: String(action[1] ?? 0) }];
  return [{ label: "Action", value: "Vault instruction" }];
}
