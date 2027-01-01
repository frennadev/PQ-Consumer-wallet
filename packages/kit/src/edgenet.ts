// Solana Edgenet native ML-DSA-44 transactions (SIMD-0759 v2, 8,192-byte packets).
// Mainnet vault spends do not use this file. A typed signer pays its own fee.
import { ed25519 } from "@noble/curves/ed25519";
import { blake3 } from "@noble/hashes/blake3";
import { sha256 } from "@noble/hashes/sha2";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { ATA_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, associatedTokenAddress } from "./ata.js";
import { b58decode, b58encode } from "./b58.js";

export const EDGENET_RPC = "https://edgenet.solana.com";
export const EDGENET_WS = "wss://edgenet.solana.com";
/** Explorer for one transaction. The id is 64 hex characters, not a base58 signature. */
export function edgenetExplorerTx(txid: string): string {
  const id = normalizeEdgenetTxId(txid);
  return `https://explorer.solana.com/tx/${id}?cluster=custom&customUrl=https%3A%2F%2Fedgenet.solana.com`;
}
export function edgenetExplorerAddress(address: string): string {
  return `https://explorer.solana.com/address/${address}?cluster=custom&customUrl=https%3A%2F%2Fedgenet.solana.com`;
}

/** SIMD-0759 version byte. Decimal 130. */
export const V2_PREFIX = 0x82;
/** SIMD-0742 packet limit, active on Edgenet. */
export const V2_PACKET = 8192;
export const ED25519_SCHEME = 0x00;
export const MLDSA_SCHEME = 0x01;
export const MLDSA_PK = 1312;
export const MLDSA_SIG = 2420;
/** scheme || signature. */
export const ED25519_ENTRY = 1 + 64;
/** scheme || bump || public key || signature. */
export const MLDSA_ENTRY = 1 + 1 + MLDSA_PK + MLDSA_SIG;
/** SIMD-0784 proposal. Not active on Edgenet. */
export const V2_PACKET_12K = 12_288;

/** Compute units and loaded-account data requested by a confirmed native SOL transfer. */
export const EDGENET_COMPUTE_UNITS = 10_000;
export const EDGENET_LOADED_DATA = 65_536;
/**
 * Loaded-accounts data request for Edgenet v2 packets that invoke SPL Token,
 * Token-2022, or the Associated Token Account program. Live Edgenet simulation
 * of a SOL + SPL + Token-2022 packet failed with MaxLoadedAccountsDataSizeExceeded
 * at 65,536 and succeeded at 1,048,576.
 */
export const EDGENET_TOKEN_LOADED_DATA = 1_048_576;
/** One signature. Edgenet charges the base fee and nothing extra for ML-DSA-44. */
export const EDGENET_FEE_LAMPORTS = 5_000;
/** Rent-exempt minimum for an empty system account, so a new address can hold SOL. */
export const EDGENET_RENT_LAMPORTS = 890_880;

const SYSTEM_PROGRAM = new Uint8Array(32);
const TOKEN_PROGRAM = b58decode(TOKEN_PROGRAM_ID);
const TOKEN_2022_PROGRAM = b58decode(TOKEN_2022_PROGRAM_ID);
const ATA_PROGRAM = b58decode(ATA_PROGRAM_ID);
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

/** Bytes of the message, everything before the typed signatures. */
export function v2Message(packet: Uint8Array): Uint8Array {
  return parseV2(packet).message;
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

export interface TypedSignature {
  scheme: number;
  bump?: number;
  publicKey?: Uint8Array;
  signature: Uint8Array;
}

export interface ParsedV2 {
  numRequiredSignatures: number;
  numReadonlySigned: number;
  numReadonlyUnsigned: number;
  /** Lifetime specifier. A recent blockhash expires; a durable nonce does not. */
  blockhash: Uint8Array;
  addresses: Uint8Array[];
  instructions: { program: number; accounts: number[]; data: Uint8Array }[];
  computeUnitLimit: number | null;
  loadedAccountsDataSizeLimit: number | null;
  message: Uint8Array;
  signatures: TypedSignature[];
}

function typedEntryLength(scheme: number): number {
  if (scheme === ED25519_SCHEME) return ED25519_ENTRY;
  if (scheme === MLDSA_SCHEME) return MLDSA_ENTRY;
  throw new Error("unknown typed signature scheme");
}

/**
 * Parse a v2 packet. The transaction id is never `signatures[0]`: an ML-DSA-44
 * entry is 3,734 bytes, and Edgenet names the transaction by the message hash.
 */
export function parseV2(packet: Uint8Array): ParsedV2 {
  if (packet.length < 42 || packet[0] !== V2_PREFIX) throw new Error("not a v2 transaction");
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const numRequiredSignatures = packet[1]!;
  const numReadonlySigned = packet[2]!;
  const numReadonlyUnsigned = packet[3]!;
  const mask = view.getUint32(4, true);
  const feeBits = mask & 0b11;
  if ((mask & ~0b11111) !== 0 || (feeBits !== 0 && feeBits !== 0b11)) throw new Error("not a v2 transaction");
  const numIx = packet[40]!;
  const numAddr = packet[41]!;
  if (numRequiredSignatures < 1 || numRequiredSignatures > 12 || numIx > 64 || numAddr > 64 || numAddr < numRequiredSignatures) {
    throw new Error("not a v2 transaction");
  }
  if (numReadonlySigned >= numRequiredSignatures || numReadonlyUnsigned > numAddr - numRequiredSignatures) {
    throw new Error("not a v2 transaction");
  }
  const blockhash = packet.subarray(8, 40);

  let offset = 42;
  if (offset + numAddr * 32 > packet.length) throw new Error("not a v2 transaction");
  const addresses: Uint8Array[] = [];
  for (let i = 0; i < numAddr; i++) {
    addresses.push(packet.subarray(offset, offset + 32));
    offset += 32;
  }
  if (feeBits === 0b11) {
    if (offset + 8 > packet.length) throw new Error("not a v2 transaction");
    offset += 8;
  }
  let computeUnitLimit: number | null = null;
  let loadedAccountsDataSizeLimit: number | null = null;
  if (mask & 0b100) {
    if (offset + 4 > packet.length) throw new Error("not a v2 transaction");
    computeUnitLimit = view.getUint32(offset, true);
    offset += 4;
  }
  if (mask & 0b1000) {
    if (offset + 4 > packet.length) throw new Error("not a v2 transaction");
    loadedAccountsDataSizeLimit = view.getUint32(offset, true);
    offset += 4;
  }
  if (mask & 0b10000) {
    if (offset + 4 > packet.length) throw new Error("not a v2 transaction");
    offset += 4;
  }
  if (offset + numIx * 4 > packet.length) throw new Error("not a v2 transaction");
  const headers: { program: number; accounts: number; dataLen: number }[] = [];
  for (let i = 0; i < numIx; i++) {
    headers.push({
      program: packet[offset]!,
      accounts: packet[offset + 1]!,
      dataLen: view.getUint16(offset + 2, true),
    });
    offset += 4;
  }
  const instructions: ParsedV2["instructions"] = [];
  for (const header of headers) {
    if (header.program >= numAddr) throw new Error("not a v2 transaction");
    if (offset + header.accounts + header.dataLen > packet.length) throw new Error("not a v2 transaction");
    const accounts: number[] = [];
    for (let i = 0; i < header.accounts; i++) {
      const index = packet[offset++]!;
      if (index >= numAddr) throw new Error("not a v2 transaction");
      accounts.push(index);
    }
    instructions.push({
      program: header.program,
      accounts,
      data: packet.subarray(offset, offset + header.dataLen),
    });
    offset += header.dataLen;
  }

  const message = packet.subarray(0, offset);
  const signatures: TypedSignature[] = [];
  for (let i = 0; i < numRequiredSignatures; i++) {
    if (offset >= packet.length) throw new Error("not a v2 transaction");
    const scheme = packet[offset]!;
    const len = typedEntryLength(scheme);
    if (offset + len > packet.length) throw new Error("not a v2 transaction");
    if (scheme === ED25519_SCHEME) {
      signatures.push({ scheme, signature: packet.subarray(offset + 1, offset + len) });
    } else {
      signatures.push({
        scheme,
        bump: packet[offset + 1],
        publicKey: packet.subarray(offset + 2, offset + 2 + MLDSA_PK),
        signature: packet.subarray(offset + 2 + MLDSA_PK, offset + len),
      });
    }
    offset += len;
  }
  if (offset !== packet.length) throw new Error("not a v2 transaction");
  return {
    numRequiredSignatures,
    numReadonlySigned,
    numReadonlyUnsigned,
    blockhash,
    addresses,
    instructions,
    computeUnitLimit,
    loadedAccountsDataSizeLimit,
    message,
    signatures,
  };
}

const HEX64 = /^[0-9a-fA-F]{64}$/;
const INDEX_PAD = 0xff;

function hexOf(bytes: Uint8Array): string {
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return hex;
}

function looksLikeTypedSignature(text: string): boolean {
  if (text.length < 200) return false;
  try {
    const raw = b58decode(text);
    return raw.length === MLDSA_ENTRY || raw.length === ED25519_ENTRY;
  } catch {
    return false;
  }
}

/**
 * Canonical Edgenet id. Hex stays hex. A base58 index key (id || 32 0xff bytes)
 * becomes hex. A classic 64-byte signature stays base58. An ML-DSA-44
 * `signatures[0]` blob is rejected.
 */
export function normalizeEdgenetTxId(value: string): string {
  const text = value.trim();
  if (!text) throw new Error("missing transaction id");
  if (HEX64.test(text)) return text.toLowerCase();
  if (looksLikeTypedSignature(text)) throw new Error("that is a typed signature, not a transaction id");
  let raw: Uint8Array;
  try { raw = b58decode(text); }
  catch { throw new Error("that is not a transaction id"); }
  if (raw.length === 64 && raw.subarray(32).every((b) => b === INDEX_PAD)) return hexOf(raw.subarray(0, 32));
  if (raw.length === 64) return text;
  throw new Error("that is not a transaction id");
}

/** True when the value can name an Edgenet transaction or a classic signature. */
export function isEdgenetTxId(value: string): boolean {
  try { normalizeEdgenetTxId(value); return true; }
  catch { return false; }
}

/** Transaction id of a signed or unsigned v2 packet. Never reads signatures[0]. */
export function edgenetTxIdFromPacket(packet: Uint8Array): string {
  return edgenetTxId(parseV2(packet).message);
}

/**
 * First signature bytes, for callers that used to treat signatures[0] as the id.
 * Always throws for v2: the id is the message hash.
 */
export function rejectSignatureAsTxId(packet: Uint8Array): never {
  const parsed = parseV2(packet);
  const first = parsed.signatures[0];
  const size = first ? (first.scheme === MLDSA_SCHEME ? MLDSA_ENTRY : ED25519_ENTRY) : 0;
  throw new Error(`v2 signatures[0] is a ${size}-byte typed signature, not the transaction id`);
}

export interface V2IxAccount { pubkey: Uint8Array; isSigner: boolean; isWritable: boolean }
export interface V2Instruction { programId: Uint8Array; keys: V2IxAccount[]; data: Uint8Array }

export interface CompiledV2 {
  packet: Uint8Array;
  message: Uint8Array;
  signers: Uint8Array[];
}

function keyId(bytes: Uint8Array): string {
  return hexOf(bytes);
}

interface KeyMeta { isSigner: boolean; isWritable: boolean; isInvoked: boolean }

/** Unsigned v2 packet. Signature slots are zeroed and sized by scheme. */
export function compileV2(args: {
  feePayer: Uint8Array;
  blockhash: Uint8Array;
  instructions: V2Instruction[];
  signerSchemes: { address: Uint8Array; scheme: number; bump?: number; publicKey?: Uint8Array }[];
  computeUnitLimit?: number;
  loadedAccountsDataSizeLimit?: number;
}): CompiledV2 {
  if (args.blockhash.length !== 32 || args.feePayer.length !== 32) throw new Error("bad transaction header");
  if (!args.instructions.length || args.instructions.length > 64) throw new Error("too many instructions");
  if (!args.signerSchemes.length || args.signerSchemes.length > 12) throw new Error("bad transaction header");
  if (!same(args.signerSchemes[0]!.address, args.feePayer)) throw new Error("the fee payer must sign");
  const cu = args.computeUnitLimit ?? EDGENET_COMPUTE_UNITS;
  const dataLimit = args.loadedAccountsDataSizeLimit ?? loadedDataLimitFor(args.instructions);
  if (!Number.isInteger(cu) || cu < 1 || cu > 0xffffffff) throw new Error("compute unit limit is not set");
  if (!Number.isInteger(dataLimit) || dataLimit < 1 || dataLimit > 0xffffffff) throw new Error("loaded accounts data size is not set");

  const metas = new Map<string, KeyMeta>();
  const touch = (key: Uint8Array): KeyMeta => {
    if (key.length !== 32) throw new Error("bad transaction header");
    const name = keyId(key);
    let meta = metas.get(name);
    if (!meta) {
      meta = { isSigner: false, isWritable: false, isInvoked: false };
      metas.set(name, meta);
    }
    return meta;
  };
  const payerMeta = touch(args.feePayer);
  payerMeta.isSigner = true;
  payerMeta.isWritable = true;
  for (const signer of args.signerSchemes) touch(signer.address).isSigner = true;
  for (const ix of args.instructions) {
    touch(ix.programId).isInvoked = true;
    for (const key of ix.keys) {
      const meta = touch(key.pubkey);
      meta.isSigner ||= key.isSigner;
      meta.isWritable ||= key.isWritable;
    }
  }

  const entries = [...metas.entries()];
  const writableSigners = entries.filter(([, m]) => m.isSigner && m.isWritable);
  const readonlySigners = entries.filter(([, m]) => m.isSigner && !m.isWritable);
  const writableNonSigners = entries.filter(([, m]) => !m.isSigner && m.isWritable);
  const readonlyNonSigners = entries.filter(([, m]) => !m.isSigner && !m.isWritable);
  if (!writableSigners.length || writableSigners[0]![0] !== keyId(args.feePayer)) throw new Error("the fee payer must sign");
  const ordered = [...writableSigners, ...readonlySigners, ...writableNonSigners, ...readonlyNonSigners];
  if (ordered.length > 64) throw new Error("too many accounts");
  const keys = ordered.map(([name]) => {
    if (keyId(args.feePayer) === name) return args.feePayer;
    for (const signer of args.signerSchemes) if (keyId(signer.address) === name) return signer.address;
    for (const ix of args.instructions) {
      if (keyId(ix.programId) === name) return ix.programId;
      for (const key of ix.keys) if (keyId(key.pubkey) === name) return key.pubkey;
    }
    throw new Error("missing account");
  });
  const indexOf = (key: Uint8Array) => {
    const name = keyId(key);
    const i = keys.findIndex((item) => keyId(item) === name);
    if (i < 0) throw new Error("an instruction account was lost while compiling");
    return i;
  };

  const mask = 0b1100;
  const config: number[] = [];
  pushU32(config, cu);
  pushU32(config, dataLimit);
  const body: number[] = [
    V2_PREFIX,
    writableSigners.length + readonlySigners.length,
    readonlySigners.length,
    readonlyNonSigners.length,
  ];
  pushU32(body, mask);
  body.push(...args.blockhash, args.instructions.length, keys.length);
  for (const key of keys) body.push(...key);
  body.push(...config);
  for (const ix of args.instructions) {
    if (ix.keys.length > 255 || ix.data.length > 65535) throw new Error("instruction does not fit");
    body.push(indexOf(ix.programId), ix.keys.length);
    pushU16(body, ix.data.length);
  }
  for (const ix of args.instructions) {
    for (const key of ix.keys) body.push(indexOf(key.pubkey));
    body.push(...ix.data);
  }

  const signerKeys = [...writableSigners, ...readonlySigners].map(([name]) => keys.find((key) => keyId(key) === name)!);
  let sigBytes = 0;
  const schemes = signerKeys.map((address) => {
    const found = args.signerSchemes.find((row) => same(row.address, address));
    if (!found) throw new Error("missing signer scheme");
    sigBytes += typedEntryLength(found.scheme);
    return found;
  });
  const out = new Uint8Array(body.length + sigBytes);
  out.set(body);
  let at = body.length;
  for (const signer of schemes) {
    out[at] = signer.scheme;
    if (signer.scheme === MLDSA_SCHEME) {
      if (signer.bump == null || !signer.publicKey || signer.publicKey.length !== MLDSA_PK) throw new Error("ML-DSA-44 public key is the wrong size");
      out[at + 1] = signer.bump;
      out.set(signer.publicKey, at + 2);
    }
    at += typedEntryLength(signer.scheme);
  }
  if (out.length > V2_PACKET) throw new Error("this transaction is over the 8192-byte packet limit");
  return { packet: out, message: out.subarray(0, body.length), signers: signerKeys };
}

export interface V2Secret {
  address: Uint8Array;
  scheme: number;
  secretKey: Uint8Array;
}

/** Fill every typed signature slot. Ed25519 signs the message. ML-DSA-44 uses the address as context. */
export function signV2(packet: Uint8Array, secrets: V2Secret[]): Uint8Array {
  const parsed = parseV2(packet);
  const signed = new Uint8Array(packet);
  let at = parsed.message.length;
  for (let i = 0; i < parsed.signatures.length; i++) {
    const address = parsed.addresses[i]!;
    const secret = secrets.find((row) => same(row.address, address));
    if (!secret) throw new Error("missing signer");
    const scheme = parsed.signatures[i]!.scheme;
    if (secret.scheme !== scheme) throw new Error("signer scheme does not match");
    if (scheme === ED25519_SCHEME) {
      const sig = ed25519.sign(parsed.message, secret.secretKey);
      if (sig.length !== 64) throw new Error("Ed25519 signature is the wrong size");
      signed.set(sig, at + 1);
      at += ED25519_ENTRY;
    } else {
      const sig = ml_dsa44.sign(parsed.message, secret.secretKey, { context: address, extraEntropy: false });
      if (sig.length !== MLDSA_SIG) throw new Error("ML-DSA-44 signature is the wrong size");
      signed.set(sig, at + 2 + MLDSA_PK);
      const pk = signed.subarray(at + 2, at + 2 + MLDSA_PK);
      if (!ml_dsa44.verify(sig, parsed.message, pk, { context: address })) throw new Error("ML-DSA-44 signature did not verify");
      at += MLDSA_ENTRY;
    }
  }
  return signed;
}

export interface MigrationToken {
  mint: Uint8Array;
  source: Uint8Array;
  amount: bigint;
  decimals: number;
  program: Uint8Array;
  createAta: boolean;
}

export interface MigrationPlan {
  feePayer: Uint8Array;
  source: Uint8Array;
  dest: Uint8Array;
  destBump: number;
  destPublicKey: Uint8Array;
  sourcePaysFee: boolean;
  lamports: bigint;
  tokens: MigrationToken[];
}

const SYSTEM_ID = SYSTEM_PROGRAM;
const ATA_ID = ATA_PROGRAM;

/** True when a v2 packet loads SPL Token, Token-2022, or the ATA program. */
export function loadsTokenPrograms(instructions: { programId: Uint8Array }[]): boolean {
  return instructions.some((ix) => same(ix.programId, TOKEN_PROGRAM) || same(ix.programId, TOKEN_2022_PROGRAM) || same(ix.programId, ATA_PROGRAM));
}

/** Native SOL packets keep 65,536. Token and ATA packets request 1,048,576. */
export function loadedDataLimitFor(instructions: { programId: Uint8Array }[]): number {
  return loadsTokenPrograms(instructions) ? EDGENET_TOKEN_LOADED_DATA : EDGENET_LOADED_DATA;
}

function systemTransfer(lamports: bigint): Uint8Array {
  const data = new Uint8Array(12);
  const view = new DataView(data.buffer);
  view.setUint32(0, 2, true);
  view.setBigUint64(4, lamports, true);
  return data;
}

function transferChecked(amount: bigint, decimals: number): Uint8Array {
  const data = new Uint8Array(10);
  data[0] = 12;
  new DataView(data.buffer).setBigUint64(1, amount, true);
  data[9] = decimals;
  return data;
}

/** Instructions that move SOL and tokens from an Ed25519 owner to an ML-DSA-44 owner. */
export function migrationInstructions(plan: MigrationPlan): V2Instruction[] {
  if (same(plan.source, plan.dest)) throw new Error("choose a different address");
  const instructions: V2Instruction[] = [];
  for (const token of plan.tokens) {
    if (token.amount <= 0n) continue;
    if (!Number.isInteger(token.decimals) || token.decimals < 0 || token.decimals > 18) throw new Error("bad token");
    const destAta = associatedTokenAddress({
      owner: plan.dest,
      mint: token.mint,
      tokenProgram: token.program,
      allowOwnerOffCurve: true,
    });
    if (token.createAta) {
      instructions.push({
        programId: ATA_ID,
        keys: [
          { pubkey: plan.feePayer, isSigner: true, isWritable: true },
          { pubkey: destAta, isSigner: false, isWritable: true },
          { pubkey: plan.dest, isSigner: false, isWritable: false },
          { pubkey: token.mint, isSigner: false, isWritable: false },
          { pubkey: SYSTEM_ID, isSigner: false, isWritable: false },
          { pubkey: token.program, isSigner: false, isWritable: false },
        ],
        data: Uint8Array.of(1),
      });
    }
    instructions.push({
      programId: token.program,
      keys: [
        { pubkey: token.source, isSigner: false, isWritable: true },
        { pubkey: token.mint, isSigner: false, isWritable: false },
        { pubkey: destAta, isSigner: false, isWritable: true },
        { pubkey: plan.source, isSigner: true, isWritable: false },
      ],
      data: transferChecked(token.amount, token.decimals),
    });
  }
  if (plan.lamports > 0n) {
    instructions.push({
      programId: SYSTEM_ID,
      keys: [
        { pubkey: plan.source, isSigner: true, isWritable: true },
        { pubkey: plan.dest, isSigner: false, isWritable: true },
      ],
      data: systemTransfer(plan.lamports),
    });
  }
  if (!instructions.length) throw new Error("nothing to migrate");
  return instructions;
}

/** One TxV2 packet. Ed25519 always signs the source. ML-DSA-44 signs when it pays the fee. */
export function compileEdgenetMigration(plan: MigrationPlan & {
  blockhash: Uint8Array;
  computeUnitLimit?: number;
  loadedAccountsDataSizeLimit?: number;
}): CompiledV2 {
  const instructions = migrationInstructions(plan);
  const signerSchemes = plan.sourcePaysFee
    ? [{ address: plan.source, scheme: ED25519_SCHEME }]
    : [
      { address: plan.dest, scheme: MLDSA_SCHEME, bump: plan.destBump, publicKey: plan.destPublicKey },
      { address: plan.source, scheme: ED25519_SCHEME },
    ];
  if (!plan.sourcePaysFee && !same(plan.feePayer, plan.dest)) throw new Error("the fee payer must sign");
  if (plan.sourcePaysFee && !same(plan.feePayer, plan.source)) throw new Error("the fee payer must sign");
  return compileV2({
    feePayer: plan.feePayer,
    blockhash: plan.blockhash,
    instructions,
    signerSchemes,
    computeUnitLimit: plan.computeUnitLimit ?? 200_000,
    loadedAccountsDataSizeLimit: plan.loadedAccountsDataSizeLimit ?? loadedDataLimitFor(instructions),
  });
}

export function migrationFeeLamports(sourcePaysFee: boolean): number {
  return sourcePaysFee ? EDGENET_FEE_LAMPORTS : EDGENET_FEE_LAMPORTS * 2;
}

