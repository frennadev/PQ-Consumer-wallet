// Encoding for AetherPqAccount: CREATE2 address, signed-call digest, and calldata.
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import artifacts from "./xlayer-pq-artifacts.json";
import { checksumAddress, hexOf, keccak, pad32, padAddress, selector, strip0x } from "./xlayer-codec.js";
import { MLDSA65_PK, MLDSA65_SIG } from "./xlayer-mldsa.js";

export const ML_DSA_PRECOMPILE = "0x786c617965720000000000000000000000000100";
export const SLH_DSA_PRECOMPILE = "0x786c617965720000000000000000000000000101";
export const ENTRY_POINT_V07 = "0x0000000071727De22E5E9d8BAf0edAc6f37da032";
export const PQ_DOMAIN = keccak(new TextEncoder().encode("AetherPqAccount.v1"));

/** Empty until a funded relayer is configured. The account already lets any submitter pay gas. */
export const XLAYER_PQ_RELAYER_URL = "";
export const XLAYER_PQ_BUNDLER_URL = "";

export interface PqCall {
  target: string;
  value: bigint;
  data: string;
}

export function pqFactoryBytecode(): string {
  return artifacts.AetherPqFactory.bytecode;
}

export function pqAccountBytecode(): string {
  return artifacts.AetherPqAccount.bytecode;
}

function word(value: bigint | number): string {
  return pad32(typeof value === "number" ? BigInt(value) : value);
}

function padBytes(data: Uint8Array): Uint8Array {
  const n = Math.ceil(data.length / 32) * 32;
  const out = new Uint8Array(n);
  out.set(data);
  return out;
}

/** ABI-encode a dynamic `bytes` value, including the length word. */
export function encodeBytes(data: Uint8Array): Uint8Array {
  const len = hexToBytes(word(data.length));
  const body = padBytes(data);
  const out = new Uint8Array(32 + body.length);
  out.set(len, 0);
  out.set(body, 32);
  return out;
}

export function accountInitCode(publicKey: Uint8Array): Uint8Array {
  if (publicKey.length !== MLDSA65_PK) throw new Error("ML-DSA-65 public key is the wrong size");
  const creation = hexToBytes(strip0x(pqAccountBytecode()));
  // constructor(bytes): offset, then the bytes encoding.
  const args = new Uint8Array(32 + 32 + padBytes(publicKey).length);
  args.set(hexToBytes(word(32)), 0);
  args.set(encodeBytes(publicKey), 32);
  const out = new Uint8Array(creation.length + args.length);
  out.set(creation, 0);
  out.set(args, creation.length);
  return out;
}

export function pqAccountSalt(owner: string, index: number): Uint8Array {
  const packed = new Uint8Array(64);
  packed.set(hexToBytes(padAddress(owner)), 0);
  packed.set(hexToBytes(word(index)), 32);
  return keccak(packed);
}

export function create2Address(factory: string, salt: Uint8Array, initCode: Uint8Array): string {
  const packed = new Uint8Array(1 + 20 + 32 + 32);
  packed[0] = 0xff;
  packed.set(hexToBytes(padAddress(factory)).slice(12), 1);
  packed.set(salt, 21);
  packed.set(keccak(initCode), 53);
  return checksumAddress("0x" + bytesToHex(keccak(packed).slice(12)));
}

export function predictPqAccount(factory: string, publicKey: Uint8Array, owner: string, index: number): string {
  return create2Address(factory, pqAccountSalt(owner, index), accountInitCode(publicKey));
}

export function encodeCreateAccount(publicKey: Uint8Array, salt: Uint8Array): string {
  // createAccount(bytes,bytes32)
  const head = selector("createAccount(bytes,bytes32)");
  const saltHex = bytesToHex(salt);
  const bytesEnc = encodeBytes(publicKey);
  // offset of bytes = 64 (two head words)
  return head + word(64) + saltHex + bytesToHex(bytesEnc);
}

export function encodeGetAddress(publicKey: Uint8Array, salt: Uint8Array): string {
  const head = selector("getAddress(bytes,bytes32)");
  return head + word(64) + bytesToHex(salt) + bytesToHex(encodeBytes(publicKey));
}

function encodeCallTuple(call: PqCall): Uint8Array {
  const data = call.data && call.data !== "0x" ? hexToBytes(strip0x(call.data)) : new Uint8Array();
  // dynamic tuple: target, value, offset of data (96), then data
  const dataEnc = encodeBytes(data);
  const out = new Uint8Array(96 + dataEnc.length);
  out.set(hexToBytes(padAddress(call.target)), 0);
  out.set(hexToBytes(word(call.value)), 32);
  out.set(hexToBytes(word(96)), 64);
  out.set(dataEnc, 96);
  return out;
}

/** Array body of Call[]: length, element offsets, then tuples. */
export function encodeCalls(calls: PqCall[]): Uint8Array {
  const tuples = calls.map(encodeCallTuple);
  const offsets: number[] = [];
  let cursor = calls.length * 32;
  for (const tuple of tuples) {
    offsets.push(cursor);
    cursor += tuple.length;
  }
  const out = new Uint8Array(32 + calls.length * 32 + tuples.reduce((n, t) => n + t.length, 0));
  out.set(hexToBytes(word(calls.length)), 0);
  for (let i = 0; i < calls.length; i++) out.set(hexToBytes(word(offsets[i]!)), 32 + i * 32);
  let at = 32 + calls.length * 32;
  for (const tuple of tuples) {
    out.set(tuple, at);
    at += tuple.length;
  }
  return out;
}

/** abi.encode(calls), which is what the account hashes. */
export function encodeCallsAbi(calls: PqCall[]): Uint8Array {
  const body = encodeCalls(calls);
  const out = new Uint8Array(32 + body.length);
  out.set(hexToBytes(word(32)), 0);
  out.set(body, 32);
  return out;
}

export function pqDigest(chainId: number, account: string, nonce: bigint, calls: PqCall[]): Uint8Array {
  const encodedCalls = encodeCallsAbi(calls);
  const callsHash = keccak(encodedCalls);
  const packed = new Uint8Array(32 * 5);
  packed.set(PQ_DOMAIN, 0);
  packed.set(hexToBytes(word(chainId)), 32);
  packed.set(hexToBytes(padAddress(account)), 64);
  packed.set(hexToBytes(word(nonce)), 96);
  packed.set(callsHash, 128);
  return keccak(packed);
}

export function encodeExecuteSigned(calls: PqCall[], nonce: bigint, signature: Uint8Array): string {
  if (signature.length !== MLDSA65_SIG) throw new Error("ML-DSA-65 signature is the wrong size");
  // executeSigned(Call[],uint256,bytes)
  const callsEnc = encodeCalls(calls);
  const sigEnc = encodeBytes(signature);
  const callsOffset = 96; // three head words
  const sigOffset = callsOffset + callsEnc.length;
  return selector("executeSigned((address,uint256,bytes)[],uint256,bytes)")
    + word(callsOffset)
    + word(nonce)
    + word(sigOffset)
    + bytesToHex(callsEnc)
    + bytesToHex(sigEnc);
}

export function encodeNonce(): string {
  return selector("nonce()");
}

export function encodePublicKey(): string {
  return selector("publicKey()");
}

export function relayerConfigured(url = XLAYER_PQ_RELAYER_URL): boolean {
  return /^https:\/\//.test(url.trim());
}

export { hexOf };
