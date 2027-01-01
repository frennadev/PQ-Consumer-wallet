import { hkdf } from "@noble/hashes/hkdf";
import { sha512 } from "@noble/hashes/sha2";
import { mnemonicToSeedSync } from "@scure/bip39";
import { padFalconSignature, signEd25519, solanaEd25519 } from "../../../kit/src/solana";
import { PROFILE, isValidMnemonic, newMnemonic, normalizeMnemonic } from "../../../kit/src/keys";
import { findVaultPda, b58encode, mldsaVaultId } from "../../../extension/src/shared/solana-vault";
import { mldsaFromSeed, mldsaSign, MLDSA_SIG } from "../../../extension/src/shared/mldsa";
import { falconKeygen, falconSign, falconVerify } from "./falcon";

const utf8 = (s: string) => new TextEncoder().encode(s);

export { isValidMnemonic, newMnemonic, normalizeMnemonic };

export function seedFromMnemonic(mnemonic: string): Uint8Array {
  const words = normalizeMnemonic(mnemonic);
  if (!isValidMnemonic(words)) throw new Error("Those words are not a recovery phrase.");
  return mnemonicToSeedSync(words);
}

export interface VaultKeys {
  /**
   * Ed25519 system identity. Pays rent / fees for pure ML-DSA vaults and is the
   * LEGACY Falcon hybrid vault PDA seed. It is not vault authority for pure ML-DSA.
   */
  edSecret: Uint8Array;
  edPublic: Uint8Array;
  /** Current signing Ed25519 (legacy hybrid spends / tx-level user sigs). */
  signSecret: Uint8Array;
  signPublic: Uint8Array;
  falconSecret: Uint8Array;
  falconPublic: Uint8Array;
  mldsaSecret: Uint8Array;
  mldsaPublic: Uint8Array;
  /** Default vault PDA: legacy Falcon identity unless `scheme` selects pure ML-DSA. */
  vault: Uint8Array;
  address: string;
  identityIndex: number;
  signingIndex: number;
}

function falconFor(seed: Uint8Array, index: number) {
  const falconSeed = hkdf(sha512, seed, utf8(PROFILE), utf8(`falcon-512/noble/account/${index}`), 48);
  const falcon = falconKeygen(falconSeed);
  falconSeed.fill(0);
  return falcon;
}

/**
 * Same Solana identity the extension derives for this index.
 * Pass `scheme: "mldsa"` so `vault` / `address` use the pure ML-DSA PDA.
 */
export function vaultKeysFromSeed(
  seed: Uint8Array,
  index = 0,
  signingIndex = index,
  scheme: "falcon" | "mldsa" = "falcon",
): VaultKeys {
  const identity = solanaEd25519(seed, index);
  const signing = signingIndex === index ? identity : solanaEd25519(seed, signingIndex);
  const falcon = falconFor(seed, signingIndex);
  const mldsa = mldsaFromSeed(seed, signingIndex);
  // PDA stays bound to the create-time identity ML-DSA key even after rotate.
  let pdaSeed = identity.publicKey;
  if (scheme === "mldsa") {
    if (signingIndex === index) {
      pdaSeed = mldsaVaultId(mldsa.publicKey);
    } else {
      const idMldsa = mldsaFromSeed(seed, index);
      pdaSeed = mldsaVaultId(idMldsa.publicKey);
      idMldsa.secretKey.fill(0);
    }
  }
  const pda = findVaultPda(pdaSeed);
  return {
    edSecret: identity.secretKey,
    edPublic: identity.publicKey,
    signSecret: signing.secretKey,
    signPublic: signing.publicKey,
    falconSecret: falcon.secretKey,
    falconPublic: falcon.publicKey,
    mldsaSecret: mldsa.secretKey,
    mldsaPublic: mldsa.publicKey,
    vault: pda.address,
    address: b58encode(pda.address),
    identityIndex: index,
    signingIndex,
  };
}

export function wipeKeys(keys: VaultKeys) {
  keys.edSecret.fill(0);
  if (keys.signSecret !== keys.edSecret) keys.signSecret.fill(0);
  keys.falconSecret.fill(0);
  keys.mldsaSecret.fill(0);
}

export function signVaultMessage(keys: VaultKeys, message: Uint8Array, scheme: "falcon" | "mldsa" = "falcon"): { edSig: Uint8Array; falcon: Uint8Array } {
  if (scheme === "mldsa") {
    // Pure ML-DSA: no vault Ed25519 signature is packed. Fee-payer tx sigs stay elsewhere.
    const sig = mldsaSign(message, keys.mldsaSecret);
    if (sig.length !== MLDSA_SIG) throw new Error("bad ML-DSA signature");
    return { edSig: new Uint8Array(64), falcon: sig };
  }
  const edSig = signEd25519(message, keys.signSecret);
  const raw = falconSign(message, keys.falconSecret);
  if (!falconVerify(raw, message, keys.falconPublic)) throw new Error("Falcon signature failed verification");
  return { edSig, falcon: padFalconSignature(raw) };
}
