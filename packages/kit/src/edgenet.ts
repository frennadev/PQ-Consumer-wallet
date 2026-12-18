// Solana Edgenet transactions: SIMD-0759 v2 with an ML-DSA-44 typed signer.
// The byte layout was checked against a confirmed Edgenet transaction
// (66a1d858a2d023dd64f71dfe62b4895b746c940f1cc98399a6d0fd3be065b8bb):
// version 0x82, the v1 message layout, and one typed signature at the tail.
// The transaction id is BLAKE3("solana-tx-message-v1" || message), 32 bytes.
import { ed25519 } from "@noble/curves/ed25519";
import { blake3 } from "@noble/hashes/blake3";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";

export const ML_DSA_44_SCHEME = 0x01;
export const ML_DSA_44_PK_LEN = 1312;
export const ML_DSA_44_SIG_LEN = 2420;
/** scheme || bump || public key || signature */
export const ML_DSA_44_TYPED_LEN = 1 + 1 + ML_DSA_44_PK_LEN + ML_DSA_44_SIG_LEN;
export const V2_VERSION = 0x82;
/** SIMD-0742, active on Edgenet. */
export const EDGENET_PACKET = 8192;
/** A confirmed system transfer on Edgenet used these limits and landed. */
export const EDGENET_COMPUTE_UNITS = 10_000;
export const EDGENET_LOADED_DATA = 65_536;
/** One signature, no priority fee. */
export const EDGENET_SIGNATURE_FEE = 5_000n;

const TX_ID_PREFIX = "solana-tx-message-v1";
const DERIVE_DOMAIN = "solana-ml-dsa-44-key-derive-v1";
const TYPED_SIGNER = "typed-signer";
const PDA_MARKER = "ProgramDerivedAddress";
const SYSTEM_PROGRAM = new Uint8Array(32);

const MAX_ADDRESSES = 64;
const MAX_INSTRUCTIONS = 64;

export interface V2Instruction {
  program: Uint8Array;
  accounts: Uint8Array[];
  data: Uint8Array;
}

export interface V2Message {
  signers: Uint8Array[];
  writableUnsigned: Uint8Array[];
  readonlyUnsigned: Uint8Array[];
  blockhash: Uint8Array;
  instructions: V2Instruction[];
  computeUnitLimit: number;
  loadedAccountsDataSizeLimit: number;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function text(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function keyId(key: Uint8Array): string {
  return bytesToHex(key);
}

function pushU16(out: number[], value: number) {
  out.push(value & 0xff, (value >>> 8) & 0xff);
}

function pushU32(out: number[], value: number) {
  out.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
}

/** On-curve check used by create_program_address. An address that decompresses is rejected. */
export function onCurve(bytes: Uint8Array): boolean {
  try {
    ed25519.ExtendedPoint.fromHex(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * ML-DSA-44 key for one account, from the wallet's BIP39 seed.
 * SIMD-0759 derives the 32-byte keygen seed as
 * SHA-256("solana-ml-dsa-44-key-derive-v1" || seed). The account index is
 * included so two accounts from the same words do not share an address.
 * The caller wipes `secretKey`.
 */
export function mldsa44FromWalletSeed(walletSeed: Uint8Array, account = 0): { publicKey: Uint8Array; secretKey: Uint8Array } {
  if (walletSeed.length < 16) throw new Error("missing wallet seed");
  if (!Number.isInteger(account) || account < 0 || account >= 2 ** 31) throw new Error("bad account index");
  const index = new Uint8Array(4);
  new DataView(index.buffer).setUint32(0, account, false);
  const xi = sha256(concat(text(DERIVE_DOMAIN), index, walletSeed));
  index.fill(0);
  try {
    const keys = ml_dsa44.keygen(xi);
    if (keys.publicKey.length !== ML_DSA_44_PK_LEN || keys.secretKey.length !== ml_dsa44.lengths.secretKey) {
      throw new Error("ML-DSA-44 key is the wrong size");
    }
    return { publicKey: keys.publicKey, secretKey: keys.secretKey };
  } finally {
    xi.fill(0);
  }
}

/**
 * Typed-signer address. For ML-DSA-44 this is the System Program address of
 * seeds "typed-signer", the scheme byte, SHA-256(public key), and the bump.
 * The bump is the largest in 0..255 that lands off the Ed25519 curve.
 */
export function typedSignerAddress(scheme: number, publicKey: Uint8Array): { address: Uint8Array; bump: number } {
  if (!Number.isInteger(scheme) || scheme < 1 || scheme > 255) throw new Error("bad signature scheme");
  if (publicKey.length !== ML_DSA_44_PK_LEN) throw new Error("ML-DSA-44 public key is the wrong size");
  const hashedKey = sha256(publicKey);
  for (let bump = 255; bump >= 0; bump--) {
    const address = sha256(concat(
      text(TYPED_SIGNER),
      Uint8Array.of(scheme),
      hashedKey,
      Uint8Array.of(bump),
      SYSTEM_PROGRAM,
      text(PDA_MARKER),
    ));
    if (!onCurve(address)) return { address, bump };
  }
  throw new Error("no typed signer address");
}

/** v2 message. Signatures are not included; they are appended after this. */
export function compileV2Message(tx: V2Message): Uint8Array {
  if (tx.blockhash.length !== 32) throw new Error("bad transaction header");
  if (tx.signers.length < 1) throw new Error("bad transaction header");
  if (tx.instructions.length < 1 || tx.instructions.length > MAX_INSTRUCTIONS) throw new Error("too many instructions");
  const keys = [...tx.signers, ...tx.writableUnsigned, ...tx.readonlyUnsigned];
  if (keys.length > MAX_ADDRESSES) throw new Error("too many addresses");
  const seen = new Set<string>();
  for (const key of keys) {
    if (key.length !== 32) throw new Error("bad transaction header");
    const id = keyId(key);
    if (seen.has(id)) throw new Error("duplicate address");
    seen.add(id);
  }
  const indexOf = (key: Uint8Array) => {
    const i = keys.findIndex((item) => same(item, key));
    if (i < 0) throw new Error("an instruction account was lost while compiling");
    return i;
  };

  let mask = 0;
  const config: number[] = [];
  if (!Number.isInteger(tx.computeUnitLimit) || tx.computeUnitLimit < 1 || tx.computeUnitLimit > 0xffffffff) {
    throw new Error("compute unit limit is not set");
  }
  mask |= 0b100;
  pushU32(config, tx.computeUnitLimit);
  if (!Number.isInteger(tx.loadedAccountsDataSizeLimit) || tx.loadedAccountsDataSizeLimit < 1 || tx.loadedAccountsDataSizeLimit > 0xffffffff) {
    throw new Error("loaded accounts data size is not set");
  }
  mask |= 0b1000;
  pushU32(config, tx.loadedAccountsDataSizeLimit);

  const body: number[] = [V2_VERSION, tx.signers.length, 0, tx.readonlyUnsigned.length];
  pushU32(body, mask);
  body.push(...tx.blockhash, tx.instructions.length, keys.length);
  for (const key of keys) body.push(...key);
  body.push(...config);
  for (const ix of tx.instructions) {
    if (ix.accounts.length > 255 || ix.data.length > 65535) throw new Error("instruction does not fit");
    body.push(indexOf(ix.program), ix.accounts.length);
    pushU16(body, ix.data.length);
  }
  for (const ix of tx.instructions) {
    for (const account of ix.accounts) body.push(indexOf(account));
    body.push(...ix.data);
  }
  return Uint8Array.from(body);
}

/** System Program transfer: instruction index 2, then the lamports as a little-endian u64. */
export function systemTransferData(lamports: bigint): Uint8Array {
  if (lamports <= 0n || lamports > 0xffff_ffff_ffff_ffffn) throw new Error("bad transfer amount");
  const data = new Uint8Array(12);
  const view = new DataView(data.buffer);
  view.setUint32(0, 2, true);
  view.setBigUint64(4, lamports, true);
  return data;
}

/**
 * ML-DSA-44 over the v2 message. The typed-signer address is the FIPS 204
 * context string, so a signature for one bump is not valid for another.
 */
export function signMlDsa44(message: Uint8Array, secretKey: Uint8Array, address: Uint8Array): Uint8Array {
  if (address.length !== 32) throw new Error("bad typed signer address");
  const signature = ml_dsa44.sign(message, secretKey, { extraEntropy: false, context: address });
  if (signature.length !== ML_DSA_44_SIG_LEN) throw new Error("ML-DSA-44 signature is the wrong size");
  return signature;
}

export function verifyMlDsa44(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array, address: Uint8Array): boolean {
  if (signature.length !== ML_DSA_44_SIG_LEN || publicKey.length !== ML_DSA_44_PK_LEN || address.length !== 32) return false;
  return ml_dsa44.verify(signature, message, publicKey, { context: address });
}

export function appendMlDsa44Signature(message: Uint8Array, bump: number, publicKey: Uint8Array, signature: Uint8Array): Uint8Array {
  if (message[0] !== V2_VERSION) throw new Error("not a v2 message");
  if (!Number.isInteger(bump) || bump < 0 || bump > 255) throw new Error("bad bump");
  if (publicKey.length !== ML_DSA_44_PK_LEN || signature.length !== ML_DSA_44_SIG_LEN) throw new Error("ML-DSA-44 signature is the wrong size");
  const out = new Uint8Array(message.length + ML_DSA_44_TYPED_LEN);
  out.set(message);
  const tail = message.length;
  out[tail] = ML_DSA_44_SCHEME;
  out[tail + 1] = bump;
  out.set(publicKey, tail + 2);
  out.set(signature, tail + 2 + ML_DSA_44_PK_LEN);
  if (out.length > EDGENET_PACKET) throw new Error("this transaction is over the 8192-byte packet limit");
  return out;
}

/** 64 lowercase hex characters. Edgenet's RPC returns this from sendTransaction. */
export function transactionIdHex(message: Uint8Array): string {
  if (message[0] !== V2_VERSION) throw new Error("not a v2 message");
  return bytesToHex(blake3(concat(text(TX_ID_PREFIX), message)));
}

/** Decimal kilobytes plus the exact byte count. A one-signer transfer is about 3.9 KB. */
export function formatTxSize(bytes: number): string {
  if (!Number.isInteger(bytes) || bytes < 1) throw new Error("bad transaction size");
  const kb = (Math.round((bytes / 1000) * 10) / 10).toFixed(1);
  const grouped = bytes.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${kb} KB (${grouped} bytes)`;
}

export interface SignedTransfer {
  transaction: Uint8Array;
  message: Uint8Array;
  id: string;
  address: Uint8Array;
  bump: number;
  bytes: number;
}

/** Build, sign, and name one native SOL transfer. The caller wipes `secretKey`. */
export function buildMlDsaTransfer(args: {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  to: Uint8Array;
  lamports: bigint;
  blockhash: Uint8Array;
  computeUnitLimit?: number;
  loadedAccountsDataSizeLimit?: number;
}): SignedTransfer {
  if (args.to.length !== 32) throw new Error("bad recipient");
  const { address, bump } = typedSignerAddress(ML_DSA_44_SCHEME, args.publicKey);
  if (same(address, args.to)) throw new Error("choose a different recipient");
  const message = compileV2Message({
    signers: [address],
    writableUnsigned: [args.to],
    readonlyUnsigned: [SYSTEM_PROGRAM],
    blockhash: args.blockhash,
    instructions: [{
      program: SYSTEM_PROGRAM,
      accounts: [address, args.to],
      data: systemTransferData(args.lamports),
    }],
    computeUnitLimit: args.computeUnitLimit ?? EDGENET_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: args.loadedAccountsDataSizeLimit ?? EDGENET_LOADED_DATA,
  });
  const signature = signMlDsa44(message, args.secretKey, address);
  const transaction = appendMlDsa44Signature(message, bump, args.publicKey, signature);
  return {
    transaction,
    message,
    id: transactionIdHex(message),
    address,
    bump,
    bytes: transaction.length,
  };
}

/** Split a single-signer ML-DSA-44 v2 transaction. Used to check the live fixture. */
export function splitMlDsaTransaction(bytes: Uint8Array): {
  message: Uint8Array;
  scheme: number;
  bump: number;
  publicKey: Uint8Array;
  signature: Uint8Array;
} {
  if (bytes.length <= ML_DSA_44_TYPED_LEN || bytes[0] !== V2_VERSION) throw new Error("not a v2 transaction");
  const message = bytes.subarray(0, bytes.length - ML_DSA_44_TYPED_LEN);
  const tail = bytes.subarray(message.length);
  if (tail[0] !== ML_DSA_44_SCHEME) throw new Error("not an ML-DSA-44 signer");
  return {
    message,
    scheme: tail[0],
    bump: tail[1],
    publicKey: tail.subarray(2, 2 + ML_DSA_44_PK_LEN),
    signature: tail.subarray(2 + ML_DSA_44_PK_LEN),
  };
}
