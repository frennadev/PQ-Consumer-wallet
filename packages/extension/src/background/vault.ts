// Encrypted vault for the BIP39 words and any imported Solana secrets
// (spec section 5, "Storage in the extension", Proposed).
//   key   = scrypt(password, salt, N=2^16, r=8, p=1, 32 bytes)   memory-hard, ~64 MiB
//   blob  = AES-256-GCM(key, iv, JSON(secret), aad = "pq-vault/v1")
// Existing vaults store JSON({ mnemonic }). A wallet that started from a private key
// stores JSON({ imported }) with no words. Imported secrets sit in the same blob, under
// the same password, so unlocking an older vault still works.
// While unlocked the words and imported secrets live in chrome.storage.session (memory
// only, cleared on browser restart, not readable by content scripts).
import { scryptAsync } from "@noble/hashes/scrypt";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

export interface VaultBlob {
  v: 1;
  kdf: { name: "scrypt"; N: number; r: number; p: number; salt: string };
  iv: string;
  ct: string;
}

export type SigningScheme = "ed25519";

export interface ImportedSecret {
  /** Signing scheme for this account. Another scheme can be added later without a new blob version. */
  scheme: SigningScheme;
  /** Base64 of the 64-byte Ed25519 secret. Never written outside this encrypted blob and session memory. */
  secret: string;
}

export interface VaultSecret {
  mnemonic?: string;
  imported?: Record<string, ImportedSecret>;
}

const AAD = new TextEncoder().encode("pq-vault/v1");
export const KDF_DEFAULT = { N: 2 ** 16, r: 8, p: 1 };
export const MIN_PASSWORD = 8;

const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));

async function aesKey(password: string, kdf: VaultBlob["kdf"]): Promise<CryptoKey> {
  const raw = await scryptAsync(new TextEncoder().encode(password.normalize("NFKC")), hexToBytes(kdf.salt), { N: kdf.N, r: kdf.r, p: kdf.p, dkLen: 32 });
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  raw.fill(0);
  return key;
}

export async function encryptVault(password: string, secret: VaultSecret, kdfParams = KDF_DEFAULT): Promise<VaultBlob> {
  if (password.length < MIN_PASSWORD) throw new Error(`password must be at least ${MIN_PASSWORD} characters`);
  const kdf = { name: "scrypt" as const, ...kdfParams, salt: bytesToHex(rand(16)) };
  const iv = rand(12);
  const key = await aesKey(password, kdf);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: AAD }, key, new TextEncoder().encode(JSON.stringify(secret))));
  return { v: 1, kdf, iv: bytesToHex(iv), ct: bytesToHex(ct) };
}

export class WrongPasswordError extends Error {
  constructor() { super("wrong password"); }
}

export async function decryptVault(password: string, blob: VaultBlob): Promise<VaultSecret> {
  if (blob.v !== 1 || blob.kdf.name !== "scrypt") throw new Error("unsupported vault format");
  const key = await aesKey(password, blob.kdf);
  let pt: ArrayBuffer;
  try {
    pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: hexToBytes(blob.iv), additionalData: AAD }, key, hexToBytes(blob.ct));
  } catch {
    throw new WrongPasswordError();
  }
  return JSON.parse(new TextDecoder().decode(pt));
}
