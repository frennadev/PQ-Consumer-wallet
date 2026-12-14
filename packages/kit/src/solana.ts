// Solana adapters. The Falcon derivation in keys.ts is unchanged: the same
// Falcon-512 key is used on Starknet and Solana. These helpers only pad the
// signature for Blueshift's verifier and derive the Solana ed25519 key.
import { hmac } from "@noble/hashes/hmac";
import { sha512 } from "@noble/hashes/sha2";
import { ed25519 } from "@noble/curves/ed25519";

/** Blueshift solana-falcon512 accepts only this length. Shorter wire signatures are zero-padded. */
export const FALCON_SOLANA_SIG_LEN = 666;

/**
 * Zero-pad a compressed Falcon-512 signature (header 0x39) to 666 bytes.
 * Do not use this on the Starknet path: felt encoding and noble verify the unpadded bytes.
 * A non-zero tail is rejected by the verifier, so this never lengthens a 666-byte signature.
 */
export function padFalconSignature(sig: Uint8Array): Uint8Array {
  if (sig.length === 0 || sig[0] !== 0x39) throw new Error("expected a compressed Falcon-512 signature");
  if (sig.length > FALCON_SOLANA_SIG_LEN) throw new Error("Falcon signature is longer than 666 bytes");
  const out = new Uint8Array(FALCON_SOLANA_SIG_LEN);
  out.set(sig);
  return out;
}

const HARDENED = 0x80000000;

/** SLIP-0010 ed25519 private key. Every index must be hardened. */
export function slip10Ed25519(seed: Uint8Array, path: readonly number[]): Uint8Array {
  let I = hmac(sha512, new TextEncoder().encode("ed25519 seed"), seed);
  let key = I.slice(0, 32);
  let chain = I.slice(32);
  for (const index of path) {
    if ((index >>> 0) < HARDENED) throw new Error("ed25519 derivation is hardened only");
    const data = new Uint8Array(1 + 32 + 4);
    data[0] = 0;
    data.set(key, 1);
    new DataView(data.buffer).setUint32(33, index);
    I = hmac(sha512, chain, data);
    key = I.slice(0, 32);
    chain = I.slice(32);
  }
  return key;
}

/** m/44'/501'/${account}'/0' from the BIP39 seed. The secret is 32 bytes; zero it after signing. */
export function solanaEd25519(bip39Seed: Uint8Array, account = 0): { secretKey: Uint8Array; publicKey: Uint8Array } {
  if (!Number.isInteger(account) || account < 0 || account >= 2 ** 31) throw new Error("bad account index");
  const secretKey = slip10Ed25519(bip39Seed, [44 + HARDENED, 501 + HARDENED, account + HARDENED, 0 + HARDENED]);
  return { secretKey, publicKey: ed25519.getPublicKey(secretKey) };
}

export function signEd25519(message: Uint8Array, secretKey: Uint8Array): Uint8Array {
  return ed25519.sign(message, secretKey);
}
