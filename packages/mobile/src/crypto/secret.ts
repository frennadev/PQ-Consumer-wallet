import { gcm } from "@noble/ciphers/aes";
import { pbkdf2 } from "@noble/hashes/pbkdf2";
import { sha256 } from "@noble/hashes/sha2";
import { randomBytes } from "@noble/hashes/utils";

const ITERATIONS = 120_000;

function toB64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromB64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));
}

/** Password-wrap a secret. Android Keystore / SecureStore holds the ciphertext. */
export function encryptSecret(password: string, plain: string): string {
  if (password.length < 8) throw new Error("Use a password of at least 8 characters.");
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = pbkdf2(sha256, password, salt, { c: ITERATIONS, dkLen: 32 });
  const cipher = gcm(key, iv).encrypt(new TextEncoder().encode(plain));
  key.fill(0);
  return JSON.stringify({ v: 1, salt: toB64(salt), iv: toB64(iv), data: toB64(cipher) });
}

export function decryptSecret(password: string, packed: string): string {
  const row = JSON.parse(packed) as { salt?: string; iv?: string; data?: string };
  if (!row.salt || !row.iv || !row.data) throw new Error("This wallet could not be read.");
  const key = pbkdf2(sha256, password, fromB64(row.salt), { c: ITERATIONS, dkLen: 32 });
  try {
    const plain = gcm(key, fromB64(row.iv)).decrypt(fromB64(row.data));
    return new TextDecoder().decode(plain);
  } catch {
    throw new Error("That password does not unlock this wallet.");
  } finally {
    key.fill(0);
  }
}
