// ML-DSA-44 (FIPS 204) for new Solana vaults under the Devnet extra-strong setting.
// Falcon-512 remains LEGACY for existing mainnet hybrid vaults only.
// Keys are derived from the wallet seed. Nothing here is written to disk or logged.
import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha2";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";

export const MLDSA_PK = 1312;
export const MLDSA_SIG = 2420;
export type PqScheme = "falcon" | "mldsa";

export function schemeOf(value: unknown): PqScheme {
  return value === "mldsa" ? "mldsa" : "falcon";
}

/** Deterministic ML-DSA-44 key for one vault index. Caller wipes `secretKey`. */
export function mldsaFromSeed(seed: Uint8Array, index: number): { publicKey: Uint8Array; secretKey: Uint8Array } {
  if (seed.length < 16) throw new Error("missing wallet seed");
  const ikm = hkdf(sha256, seed, new TextEncoder().encode("aetherbase-mldsa44-v1"), new TextEncoder().encode(`solana:${index}`), 32);
  try {
    const keys = ml_dsa44.keygen(ikm);
    if (keys.publicKey.length !== MLDSA_PK || keys.secretKey.length !== ml_dsa44.lengths.secretKey) {
      throw new Error("ML-DSA-44 key is the wrong size");
    }
    return { publicKey: keys.publicKey, secretKey: keys.secretKey };
  } finally {
    ikm.fill(0);
  }
}

/**
 * Deterministic ML-DSA-44 key for the Vector prototype. A different HKDF label
 * from the vault key, so this prototype never signs with the Falcon vault's key.
 * Caller wipes `secretKey`.
 */
export function vectorMldsaFromSeed(seed: Uint8Array, index: number): { publicKey: Uint8Array; secretKey: Uint8Array } {
  if (seed.length < 16) throw new Error("missing wallet seed");
  if (!Number.isInteger(index) || index < 0 || index >= 2 ** 31) throw new Error("bad account index");
  const ikm = hkdf(sha256, seed, new TextEncoder().encode("aetherbase-vector-mldsa44-v1"), new TextEncoder().encode(`vector:${index}`), 32);
  try {
    const keys = ml_dsa44.keygen(ikm);
    if (keys.publicKey.length !== MLDSA_PK || keys.secretKey.length !== ml_dsa44.lengths.secretKey) {
      throw new Error("ML-DSA-44 key is the wrong size");
    }
    return { publicKey: keys.publicKey, secretKey: keys.secretKey };
  } finally {
    ikm.fill(0);
  }
}

/** Deterministic signature (no extra entropy), so a review can be repeated. */
export function mldsaSign(message: Uint8Array, secretKey: Uint8Array): Uint8Array {
  const sig = ml_dsa44.sign(message, secretKey, { extraEntropy: false });
  if (sig.length !== MLDSA_SIG) throw new Error("ML-DSA-44 signature is the wrong size");
  return sig;
}

export function mldsaVerify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
  if (signature.length !== MLDSA_SIG || publicKey.length !== MLDSA_PK) return false;
  return ml_dsa44.verify(signature, message, publicKey);
}
