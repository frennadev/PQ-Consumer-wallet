// Solana Edgenet native ML-DSA-44 transactions (SIMD-0759 v2, 8,192-byte packets).
// Mainnet vault spends do not use this file. A typed signer pays its own fee.
import { ed25519 } from "@noble/curves/ed25519";
import { blake3 } from "@noble/hashes/blake3";
import { sha256 } from "@noble/hashes/sha2";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";

export const EDGENET_RPC = "https://edgenet.solana.com";
export const EDGENET_WS = "wss://edgenet.solana.com";
/** Explorer for one transaction. The id is 64 hex characters, not a base58 signature. */
export function edgenetExplorerTx(txid: string): string {
  return `https://explorer.solana.com/tx/${txid}?cluster=custom&customUrl=https%3A%2F%2Fedgenet.solana.com`;
}
export function edgenetExplorerAddress(address: string): string {
  return `https://explorer.solana.com/address/${address}?cluster=custom&customUrl=https%3A%2F%2Fedgenet.solana.com`;
}

/** SIMD-0759 version byte. Decimal 130. */
export const V2_PREFIX = 0x82;
/** SIMD-0742 packet limit, active on Edgenet. */
export const V2_PACKET = 8192;
export const MLDSA_SCHEME = 0x01;
export const MLDSA_PK = 1312;
export const MLDSA_SIG = 2420;
/** scheme || bump || public key || signature. */
export const MLDSA_ENTRY = 1 + 1 + MLDSA_PK + MLDSA_SIG;

/** Compute units and loaded-account data that a confirmed Edgenet transfer used. */
export const EDGENET_COMPUTE_UNITS = 10_000;
export const EDGENET_LOADED_DATA = 65_536;
/** One signature. Edgenet charges the base fee and nothing extra for ML-DSA-44. */
export const EDGENET_FEE_LAMPORTS = 5_000;
/** Rent-exempt minimum for an empty system account, so a new address can hold SOL. */
export const EDGENET_RENT_LAMPORTS = 890_880;

const SYSTEM_PROGRAM = new Uint8Array(32);
const DOMAIN = new TextEncoder().encode("solana-ml-dsa-44-key-derive-v1");
const PDA_MARK = new TextEncoder().encode("ProgramDerivedAddress");
const TYPED = new TextEncoder().encode("typed-signer");
const TX_DOMAIN = new TextEncoder().encode("solana-tx-message-v1");

export interface EdgenetKeypair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  address: Uint8Array;
  bump: number;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function onCurve(bytes: Uint8Array): boolean {
  try { ed25519.ExtendedPoint.fromHex(bytes); return true; }
  catch { return false; }
}

/**
 * 32-byte ML-DSA seed from the wallet's BIP39 seed.
 * Account 0 is sha256("solana-ml-dsa-44-key-derive-v1" || seed), the derivation
 * in SIMD-0759. Later accounts append a little-endian index so they do not share a key.
 */
export function edgenetMlDsaSeed(bip39Seed: Uint8Array, account = 0): Uint8Array {
  if (bip39Seed.length < 16) throw new Error("missing wallet seed");
  if (!Number.isInteger(account) || account < 0 || account >= 2 ** 31) throw new Error("bad account index");
  const extra = account === 0 ? new Uint8Array() : new Uint8Array(4);
  if (account !== 0) new DataView(extra.buffer).setUint32(0, account, true);
  return sha256(concat(DOMAIN, bip39Seed, extra));
}

/** Canonical typed-signer address: the highest bump in 0..255 that is off the ed25519 curve. */
export function typedSignerAddress(publicKey: Uint8Array): { address: Uint8Array; bump: number } {
  if (publicKey.length !== MLDSA_PK) throw new Error("ML-DSA-44 public key is the wrong size");
  const keyHash = sha256(publicKey);
  for (let bump = 255; bump >= 0; bump--) {
    const address = sha256(concat(TYPED, Uint8Array.of(MLDSA_SCHEME), keyHash, Uint8Array.of(bump), SYSTEM_PROGRAM, PDA_MARK));
    if (!onCurve(address)) return { address, bump };
  }
  throw new Error("no typed signer address");
}

/** Deterministic ML-DSA-44 key and the Edgenet address it signs for. Caller wipes secretKey. */
export function edgenetKeypair(bip39Seed: Uint8Array, account = 0): EdgenetKeypair {
  const xi = edgenetMlDsaSeed(bip39Seed, account);
  try {
    const keys = ml_dsa44.keygen(xi);
    if (keys.publicKey.length !== MLDSA_PK || keys.secretKey.length !== ml_dsa44.lengths.secretKey) {
      throw new Error("ML-DSA-44 key is the wrong size");
    }
    const { address, bump } = typedSignerAddress(keys.publicKey);
    return { publicKey: keys.publicKey, secretKey: keys.secretKey, address, bump };
  } finally {
    xi.fill(0);
  }
}

export interface V2Transfer {
  feePayer: Uint8Array;
  recipient: Uint8Array;
  lamports: bigint;
  blockhash: Uint8Array;
  bump: number;
  publicKey: Uint8Array;
  computeUnitLimit?: number;
  loadedAccountsDataSizeLimit?: number;
}

function pushU16(out: number[], value: number) {
  out.push(value & 0xff, (value >>> 8) & 0xff);
}
function pushU32(out: number[], value: number) {
  out.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
}
function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Unsigned v2 packet. The ML-DSA-44 signature slot is zeroed.
 * Layout matches a confirmed Edgenet transfer: version 0x82, the v1 message
 * header, then scheme || bump || public key || signature.
 */
export function compileEdgenetTransfer(tx: V2Transfer): Uint8Array {
  if (tx.blockhash.length !== 32 || tx.feePayer.length !== 32 || tx.recipient.length !== 32) throw new Error("bad transaction header");
  if (tx.publicKey.length !== MLDSA_PK) throw new Error("ML-DSA-44 public key is the wrong size");
  if (same(tx.feePayer, tx.recipient)) throw new Error("choose a different address");
  if (tx.lamports <= 0n || tx.lamports > 2n ** 64n - 1n) throw new Error("bad amount");
  const cu = tx.computeUnitLimit ?? EDGENET_COMPUTE_UNITS;
  const dataLimit = tx.loadedAccountsDataSizeLimit ?? EDGENET_LOADED_DATA;
  if (!Number.isInteger(cu) || cu < 1 || cu > 0xffffffff) throw new Error("compute unit limit is not set");
  if (!Number.isInteger(dataLimit) || dataLimit < 1 || dataLimit > 0xffffffff) throw new Error("loaded accounts data size is not set");
  if (tx.bump < 0 || tx.bump > 255) throw new Error("bad bump");

  // Bit 2 is compute units (u32). Bit 3 is loaded account data (u32).
  const mask = 0b1100;
  const config: number[] = [];
  pushU32(config, cu);
  pushU32(config, dataLimit);

  const keys = [tx.feePayer, tx.recipient, SYSTEM_PROGRAM];
  const body: number[] = [V2_PREFIX, 1, 0, 1];
  pushU32(body, mask);
  body.push(...tx.blockhash, 1, keys.length);
  for (const key of keys) body.push(...key);
  body.push(...config);
  const ix = new Uint8Array(12);
  const view = new DataView(ix.buffer);
  view.setUint32(0, 2, true);
  view.setBigUint64(4, tx.lamports, true);
  body.push(2, 2);
  pushU16(body, ix.length);
  body.push(0, 1, ...ix);

  const out = new Uint8Array(body.length + MLDSA_ENTRY);
  out.set(body);
  const sigAt = body.length;
  out[sigAt] = MLDSA_SCHEME;
  out[sigAt + 1] = tx.bump;
  out.set(tx.publicKey, sigAt + 2);
  if (out.length > V2_PACKET) throw new Error("this transaction is over the 8192-byte packet limit");
  return out;
}

/** Bytes of the message, everything before the typed signature. */
export function v2Message(packet: Uint8Array): Uint8Array {
  if (packet.length < MLDSA_ENTRY + 40 || packet[0] !== V2_PREFIX) throw new Error("not a v2 transaction");
  return packet.subarray(0, packet.length - MLDSA_ENTRY);
}

/**
 * Transaction id Edgenet accepts: BLAKE3("solana-tx-message-v1" || message),
 * as 64 lowercase hex characters.
 */
export function edgenetTxId(message: Uint8Array): string {
  const hash = blake3(concat(TX_DOMAIN, message));
  let hex = "";
  for (const b of hash) hex += b.toString(16).padStart(2, "0");
  return hex;
}

/** Sign the message with the typed-signer address as the FIPS 204 context. Deterministic. */
export function signEdgenetTransfer(packet: Uint8Array, secretKey: Uint8Array, address: Uint8Array): Uint8Array {
  if (address.length !== 32) throw new Error("bad typed signer address");
  const message = v2Message(packet);
  const sig = ml_dsa44.sign(message, secretKey, { context: address, extraEntropy: false });
  if (sig.length !== MLDSA_SIG) throw new Error("ML-DSA-44 signature is the wrong size");
  const signed = new Uint8Array(packet);
  signed.set(sig, message.length + 2 + MLDSA_PK);
  const pk = signed.subarray(message.length + 2, message.length + 2 + MLDSA_PK);
  if (!ml_dsa44.verify(sig, message, pk, { context: address })) throw new Error("ML-DSA-44 signature did not verify");
  return signed;
}

/** Decimal kilobytes, so a 3,898-byte transfer reads as 3.9 KB. */
export function formatTxBytes(bytes: number): string {
  return `${(bytes / 1000).toFixed(1)} KB`;
}
