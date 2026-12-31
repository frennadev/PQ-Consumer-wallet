// Optional relay request proof. The published extension does not send this yet,
// so enforcement stays behind RELAY_REQUIRE_REQUEST_AUTH. A Chrome extension
// cannot keep a shared secret. The vault owner's Ed25519 key signs the body.
import { createHash, createPublicKey, verify as verifyEd25519 } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { RelayRefuse } from "./policy.js";

export const RELAY_AUTH_DOMAIN = "aetherbase-relay-v1";
export const RELAY_AUTH_TTL_SEC = 120;
const ED25519_SPKI = Buffer.from("302a300506032b6570032100", "hex");

export interface RelayAuth {
  identity: string;
  expires: number;
  signature: string;
}

export function relayAuthMessage(expires: number, transaction: string, holder: unknown): Uint8Array {
  const body = createHash("sha256").update(transaction).update("\n").update(JSON.stringify(holder ?? null)).digest("hex");
  return new TextEncoder().encode(`${RELAY_AUTH_DOMAIN}\nexpires:${expires}\n${body}`);
}

export function readRelayAuth(raw: unknown): RelayAuth | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as { identity?: unknown; expires?: unknown; signature?: unknown };
  if (typeof row.identity !== "string" || typeof row.signature !== "string") return null;
  const expires = typeof row.expires === "number" ? row.expires : Number(row.expires);
  if (!Number.isInteger(expires)) return null;
  return { identity: row.identity, expires, signature: row.signature };
}

export function requireRelayAuth(auth: RelayAuth | null, transaction: string, holder: unknown, nowSec: number, required: boolean) {
  if (!auth) {
    if (required) throw new RelayRefuse("relay request is not signed");
    return;
  }
  if (auth.expires < nowSec - 30 || auth.expires > nowSec + RELAY_AUTH_TTL_SEC) {
    throw new RelayRefuse("relay request expired");
  }
  let identity: PublicKey;
  let signature: Uint8Array;
  try {
    identity = new PublicKey(auth.identity);
    signature = b58decode(auth.signature);
  } catch {
    throw new RelayRefuse("relay request is not signed");
  }
  const message = relayAuthMessage(auth.expires, transaction, holder);
  if (!verify(message, signature, identity.toBytes())) throw new RelayRefuse("relay request is not signed");
}

function verify(message: Uint8Array, signature: Uint8Array, publicKey: Uint8Array): boolean {
  if (publicKey.length !== 32 || signature.length !== 64) return false;
  try {
    const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI, Buffer.from(publicKey)]), format: "der", type: "spki" });
    return verifyEd25519(null, Buffer.from(message), key, Buffer.from(signature));
  } catch {
    return false;
  }
}

function b58decode(text: string): Uint8Array {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const bytes = [0];
  for (const ch of text) {
    const val = alphabet.indexOf(ch);
    if (val < 0) throw new Error("base58");
    let carry = val;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  for (let i = 0; text[i] === "1" && i < text.length - 1; i++) bytes.push(0);
  return Uint8Array.from(bytes.reverse());
}
