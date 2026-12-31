// SIMD-0385 reader. The wallet builds these bytes; this checks them and signs
// the message (everything before the signature tail) without changing it.
import { createPrivateKey, sign as nodeSign } from "node:crypto";
import { Keypair, PublicKey } from "@solana/web3.js";
import { RelayRefuse } from "./policy.js";

const V1_PREFIX = 0x81;
const KNOWN_MASK = 0b11111;

export interface ParsedV1 {
  numRequiredSignatures: number;
  readonlySigned: number;
  readonlyUnsigned: number;
  addresses: PublicKey[];
  instructions: { programId: PublicKey; keys: PublicKey[]; signer: boolean[]; writable: boolean[]; data: Uint8Array }[];
  computeUnitLimit: number | null;
  loadedAccountsDataSizeLimit: number | null;
  priorityFeeLamports: bigint | null;
  /** Bytes covered by the signatures. The signatures themselves are not included. */
  message: Uint8Array;
}

export function parseV1(bytes: Uint8Array): ParsedV1 {
  if (bytes[0] !== V1_PREFIX || bytes.length < 42) throw new RelayRefuse("unreadable transaction");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sigs = bytes[1];
  const readonlySigned = bytes[2];
  const readonlyUnsigned = bytes[3];
  const mask = view.getUint32(4, true);
  const feeBits = mask & 0b11;
  if ((mask & ~KNOWN_MASK) !== 0 || (feeBits !== 0 && feeBits !== 0b11)) throw new RelayRefuse("unreadable transaction");
  const numIx = bytes[40];
  const numAddr = bytes[41];
  if (sigs > 12 || numIx > 64 || numAddr > 64 || numAddr < sigs) throw new RelayRefuse("unreadable transaction");
  if (readonlySigned > sigs || readonlyUnsigned > numAddr - sigs) throw new RelayRefuse("unreadable transaction");

  let offset = 42;
  if (offset + numAddr * 32 > bytes.length) throw new RelayRefuse("unreadable transaction");
  const addresses: PublicKey[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < numAddr; i++) {
    const key = new PublicKey(bytes.subarray(offset, offset + 32));
    const id = key.toBase58();
    if (seen.has(id)) throw new RelayRefuse("duplicate address");
    seen.add(id);
    addresses.push(key);
    offset += 32;
  }

  let priorityFeeLamports: bigint | null = null;
  let computeUnitLimit: number | null = null;
  let loadedAccountsDataSizeLimit: number | null = null;
  if (feeBits === 0b11) {
    if (offset + 8 > bytes.length) throw new RelayRefuse("unreadable transaction");
    priorityFeeLamports = view.getBigUint64(offset, true);
    offset += 8;
  }
  if (mask & 0b100) {
    if (offset + 4 > bytes.length) throw new RelayRefuse("unreadable transaction");
    computeUnitLimit = view.getUint32(offset, true);
    offset += 4;
  }
  if (mask & 0b1000) {
    if (offset + 4 > bytes.length) throw new RelayRefuse("unreadable transaction");
    loadedAccountsDataSizeLimit = view.getUint32(offset, true);
    offset += 4;
  }
  if (mask & 0b10000) {
    if (offset + 4 > bytes.length) throw new RelayRefuse("unreadable transaction");
    const heap = view.getUint32(offset, true);
    if (heap < 32 * 1024 || heap > 256 * 1024 || heap % 1024 !== 0) throw new RelayRefuse("heap size is not allowed");
    offset += 4;
  }

  if (offset + numIx * 4 > bytes.length) throw new RelayRefuse("unreadable transaction");
  const headers: { program: number; accounts: number; dataLen: number }[] = [];
  for (let i = 0; i < numIx; i++) {
    headers.push({
      program: bytes[offset],
      accounts: bytes[offset + 1],
      dataLen: view.getUint16(offset + 2, true),
    });
    offset += 4;
  }
  const instructions: ParsedV1["instructions"] = [];
  for (const header of headers) {
    if (header.program >= numAddr) throw new RelayRefuse("unreadable transaction");
    if (offset + header.accounts + header.dataLen > bytes.length) throw new RelayRefuse("unreadable transaction");
    const keys: PublicKey[] = [];
    const signer: boolean[] = [];
    const writable: boolean[] = [];
    for (let i = 0; i < header.accounts; i++) {
      const index = bytes[offset++];
      if (index >= numAddr) throw new RelayRefuse("unreadable transaction");
      keys.push(addresses[index]);
      signer.push(index < sigs);
      writable.push(v1Writable(index, sigs, readonlySigned, readonlyUnsigned, numAddr));
    }
    instructions.push({
      programId: addresses[header.program],
      keys,
      signer,
      writable,
      data: Uint8Array.from(bytes.subarray(offset, offset + header.dataLen)),
    });
    offset += header.dataLen;
  }
  if (offset + sigs * 64 !== bytes.length) throw new RelayRefuse("unreadable transaction");
  return {
    numRequiredSignatures: sigs,
    readonlySigned,
    readonlyUnsigned,
    addresses,
    instructions,
    computeUnitLimit,
    loadedAccountsDataSizeLimit,
    priorityFeeLamports,
    message: bytes.subarray(0, offset),
  };
}

function v1Writable(index: number, sigs: number, readonlySigned: number, readonlyUnsigned: number, numAddr: number): boolean {
  if (index < sigs) return index < sigs - readonlySigned;
  return index < numAddr - readonlyUnsigned;
}

/** Ed25519 over the message. The seed is the first 32 bytes of a Solana secret key. */
function ed25519Sign(message: Uint8Array, seed: Uint8Array): Uint8Array {
  const pkcs8 = Buffer.concat([
    Buffer.from("302e020100300506032b657004220420", "hex"),
    Buffer.from(seed),
  ]);
  const key = createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
  return new Uint8Array(nodeSign(null, Buffer.from(message), key));
}

/** Writes the fee-payer signature at the tail. The message bytes stay as received. */
export function signV1Untouched(bytes: Uint8Array, feePayer: Keypair): Uint8Array {
  const parsed = parseV1(bytes);
  if (parsed.numRequiredSignatures !== 1 && parsed.numRequiredSignatures !== 2) throw new RelayRefuse("the fee payer must be the only signer");
  if (!parsed.addresses[0]?.equals(feePayer.publicKey)) throw new RelayRefuse("this relayer is not the fee payer");
  const signed = new Uint8Array(bytes);
  signed.set(ed25519Sign(parsed.message, feePayer.secretKey.subarray(0, 32)), parsed.message.length);
  for (let i = 0; i < parsed.message.length; i++) {
    if (signed[i] !== bytes[i]) throw new RelayRefuse("message changed");
  }
  return signed;
}
