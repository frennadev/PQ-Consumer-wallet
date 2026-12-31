// ML-DSA-65 (FIPS 204) for X Layer accounts. Derived from the wallet seed on a
// path that is separate from Solana ML-DSA-44 and from the secp256k1 X Layer key.
// The secret is never written to disk: the vault already encrypts the recovery words.
import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha2";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

export const MLDSA65_PK = 1952;
export const MLDSA65_SK = 4032;
export const MLDSA65_SIG = 3309;
export const MLDSA65_SEED = 32;

export const XLAYER_MLDSA65_SALT = "aetherbase-xlayer-mldsa65-v1";

/** Deterministic ML-DSA-65 key for one X Layer account index. Caller wipes `secretKey`. */
export function xlayerMldsaFromSeed(seed: Uint8Array, index: number): { publicKey: Uint8Array; secretKey: Uint8Array; keySeed: Uint8Array } {
  if (seed.length < 16) throw new Error("missing wallet seed");
  if (!Number.isInteger(index) || index < 0 || index >= 2 ** 31) throw new Error("bad account index");
  const keySeed = hkdf(sha256, seed, new TextEncoder().encode(XLAYER_MLDSA65_SALT), new TextEncoder().encode(`xlayer:${index}`), MLDSA65_SEED);
  try {
    const keys = ml_dsa65.keygen(keySeed);
    if (keys.publicKey.length !== MLDSA65_PK || keys.secretKey.length !== MLDSA65_SK) {
      throw new Error("ML-DSA-65 key is the wrong size");
    }
    return { publicKey: keys.publicKey, secretKey: keys.secretKey, keySeed: keySeed.slice() };
  } finally {
    keySeed.fill(0);
  }
}

/** Hedged signature, matching the X Layer SDK default. */
export function xlayerMldsaSign(message: Uint8Array, secretKey: Uint8Array): Uint8Array {
  const sig = ml_dsa65.sign(message, secretKey);
  if (sig.length !== MLDSA65_SIG) throw new Error("ML-DSA-65 signature is the wrong size");
  return sig;
}

export function xlayerMldsaSignDeterministic(message: Uint8Array, secretKey: Uint8Array): Uint8Array {
  const sig = ml_dsa65.sign(message, secretKey, { extraEntropy: false });
  if (sig.length !== MLDSA65_SIG) throw new Error("ML-DSA-65 signature is the wrong size");
  return sig;
}

export function xlayerMldsaVerify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
  if (signature.length !== MLDSA65_SIG || publicKey.length !== MLDSA65_PK) return false;
  return ml_dsa65.verify(signature, message, publicKey);
}

/** Precompile calldata: pk(1952) || sig(3309) || msg. */
export function encodeMlDsaVerifyInput(publicKey: Uint8Array, signature: Uint8Array, message: Uint8Array): Uint8Array {
  if (publicKey.length !== MLDSA65_PK || signature.length !== MLDSA65_SIG) throw new Error("bad ML-DSA-65 input");
  const out = new Uint8Array(publicKey.length + signature.length + message.length);
  out.set(publicKey, 0);
  out.set(signature, publicKey.length);
  out.set(message, publicKey.length + signature.length);
  return out;
}
