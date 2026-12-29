import { gcm } from "@noble/ciphers/aes";
import { pbkdf2Async } from "@noble/hashes/pbkdf2";
import { sha256 } from "@noble/hashes/sha2";
import { randomBytes } from "@noble/hashes/utils";

/** Legacy v1 wraps used 120k sync iterations and froze Hermes for several seconds. */
export const LEGACY_ITERATIONS = 120_000;
/**
 * v2 iteration budget. Ciphertext already sits in Android Keystore via SecureStore,
 * so this KDF only has to wrap the password. 10k async rounds stay under a second on Hermes.
 */
export const CURRENT_ITERATIONS = 10_000;
const ASYNC_TICK_MS = 8;

interface PackedSecret {
  v?: number;
  c?: number;
  salt?: string;
  iv?: string;
  data?: string;
}

function toB64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromB64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));
}

function iterationsOf(row: PackedSecret): number {
  if (typeof row.c === "number" && Number.isInteger(row.c) && row.c >= 1) return row.c;
  return row.v === 2 ? CURRENT_ITERATIONS : LEGACY_ITERATIONS;
}

async function deriveKey(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  return pbkdf2Async(sha256, password, salt, { c: iterations, dkLen: 32, asyncTick: ASYNC_TICK_MS });
}

export function secretNeedsUpgrade(packed: string): boolean {
  try {
    const row = JSON.parse(packed) as PackedSecret;
    return row.v !== 2 || iterationsOf(row) !== CURRENT_ITERATIONS;
  } catch {
    return false;
  }
}

/** Password-wrap a secret. Android Keystore / SecureStore holds the ciphertext. */
export async function encryptSecret(password: string, plain: string): Promise<string> {
  if (password.length < 8) throw new Error("Use a password of at least 8 characters.");
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await deriveKey(password, salt, CURRENT_ITERATIONS);
  try {
    const cipher = gcm(key, iv).encrypt(new TextEncoder().encode(plain));
    return JSON.stringify({ v: 2, c: CURRENT_ITERATIONS, salt: toB64(salt), iv: toB64(iv), data: toB64(cipher) });
  } finally {
    key.fill(0);
  }
}

export async function decryptSecret(password: string, packed: string): Promise<string> {
  const row = JSON.parse(packed) as PackedSecret;
  if (!row.salt || !row.iv || !row.data) throw new Error("This wallet could not be read.");
  const key = await deriveKey(password, fromB64(row.salt), iterationsOf(row));
  try {
    const plain = gcm(key, fromB64(row.iv)).decrypt(fromB64(row.data));
    return new TextDecoder().decode(plain);
  } catch {
    throw new Error("That password does not unlock this wallet.");
  } finally {
    key.fill(0);
  }
}
