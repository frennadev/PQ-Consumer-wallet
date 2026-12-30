// Hex, keccak, EIP-55, RLP, and the small ABI pieces X Layer reads and writes.
import { keccak_256 } from "@noble/hashes/sha3";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

export function strip0x(value: string): string {
  return value.startsWith("0x") || value.startsWith("0X") ? value.slice(2) : value;
}

export function hexOf(bytes: Uint8Array): string {
  return "0x" + bytesToHex(bytes);
}

export function bytesOf(hex: string): Uint8Array {
  const raw = strip0x(hex);
  if (raw.length % 2) throw new Error("odd hex");
  return hexToBytes(raw);
}

export function keccak(data: Uint8Array | string): Uint8Array {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return keccak_256(bytes);
}

export function selector(signature: string): string {
  return hexOf(keccak(signature).slice(0, 4));
}

export function isEvmAddress(value: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(value.trim());
}

export function checksumAddress(value: string): string {
  if (!isEvmAddress(value)) throw new Error("Enter an X Layer address.");
  const lower = strip0x(value).toLowerCase();
  const hash = bytesToHex(keccak(lower));
  let out = "0x";
  for (let i = 0; i < 40; i++) out += Number.parseInt(hash[i]!, 16) >= 8 ? lower[i]!.toUpperCase() : lower[i]!;
  return out;
}

export function sameAddress(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export function pad32(value: bigint | number | string): string {
  const n = typeof value === "bigint" ? value : typeof value === "number" ? BigInt(value) : BigInt(value);
  if (n < 0n) throw new Error("negative word");
  return n.toString(16).padStart(64, "0");
}

export function padAddress(address: string): string {
  if (!isEvmAddress(address)) throw new Error("Enter an X Layer address.");
  return strip0x(address).toLowerCase().padStart(64, "0");
}

export function decodeUint(data: string, word = 0): bigint {
  const raw = strip0x(data);
  const start = word * 64;
  if (raw.length < start + 64) throw new Error("short ABI word");
  return BigInt("0x" + raw.slice(start, start + 64));
}

export function decodeAddressWord(data: string, word = 0): string {
  const raw = strip0x(data);
  const start = word * 64;
  if (raw.length < start + 64) throw new Error("short ABI word");
  return checksumAddress("0x" + raw.slice(start + 24, start + 64));
}

/** ABI string, or a bytes32 symbol used by older tokens. */
export function decodeString(data: string): string {
  const raw = strip0x(data);
  if (!raw) return "";
  if (raw.length === 64) {
    const bytes = hexToBytes(raw);
    const end = bytes.findIndex((b) => b === 0);
    return new TextDecoder().decode(end < 0 ? bytes : bytes.slice(0, end)).trim();
  }
  if (raw.length < 128) return "";
  const offset = Number(BigInt("0x" + raw.slice(0, 64)));
  const lenAt = offset * 2;
  if (raw.length < lenAt + 64) return "";
  const len = Number(BigInt("0x" + raw.slice(lenAt, lenAt + 64)));
  const start = lenAt + 64;
  return new TextDecoder().decode(hexToBytes(raw.slice(start, start + len * 2))).trim();
}

export function encodeCall(signature: string, words: string[]): string {
  return selector(signature) + words.join("");
}

type RlpInput = Uint8Array | RlpInput[];

function rlpLen(len: number, offset: number): Uint8Array {
  if (len < 56) return Uint8Array.of(offset + len);
  const hex = len.toString(16);
  const body = hexToBytes(hex.length % 2 ? "0" + hex : hex);
  return Uint8Array.of(offset + 55 + body.length, ...body);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

export function rlpEncode(input: RlpInput): Uint8Array {
  if (input instanceof Uint8Array) {
    if (input.length === 1 && input[0]! < 0x80) return input;
    return concat([rlpLen(input.length, 0x80), input]);
  }
  const body = concat(input.map(rlpEncode));
  return concat([rlpLen(body.length, 0xc0), body]);
}

export function intBytes(value: bigint): Uint8Array {
  if (value < 0n) throw new Error("negative integer");
  if (value === 0n) return new Uint8Array();
  let hex = value.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  return hexToBytes(hex);
}

export function utf8Bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}
