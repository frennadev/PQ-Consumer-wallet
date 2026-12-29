import { hkdf } from "@noble/hashes/hkdf";
import { sha512 } from "@noble/hashes/sha2";
import { mnemonicToSeedSync } from "@scure/bip39";
import { padFalconSignature, signEd25519, solanaEd25519 } from "../../../kit/src/solana";
import { PROFILE, isValidMnemonic, newMnemonic, normalizeMnemonic } from "../../../kit/src/keys";
import { findVaultPda, b58encode } from "../../../extension/src/shared/solana-vault";
import { falconKeygen, falconSign, falconVerify } from "./falcon";

const utf8 = (s: string) => new TextEncoder().encode(s);

export { isValidMnemonic, newMnemonic, normalizeMnemonic };

export function seedFromMnemonic(mnemonic: string): Uint8Array {
  const words = normalizeMnemonic(mnemonic);
  if (!isValidMnemonic(words)) throw new Error("Those words are not a recovery phrase.");
  return mnemonicToSeedSync(words);
}

export interface VaultKeys {
  edSecret: Uint8Array;
  edPublic: Uint8Array;
  falconSecret: Uint8Array;
  falconPublic: Uint8Array;
  vault: Uint8Array;
  address: string;
}

/** Same Solana identity and Falcon-512 key the extension derives for this index. */
export function vaultKeysFromSeed(seed: Uint8Array, index = 0): VaultKeys {
  const ed = solanaEd25519(seed, index);
  const falconSeed = hkdf(sha512, seed, utf8(PROFILE), utf8(`falcon-512/noble/account/${index}`), 48);
  const falcon = falconKeygen(falconSeed);
  falconSeed.fill(0);
  const pda = findVaultPda(ed.publicKey);
  return {
    edSecret: ed.secretKey,
    edPublic: ed.publicKey,
    falconSecret: falcon.secretKey,
    falconPublic: falcon.publicKey,
    vault: pda.address,
    address: b58encode(pda.address),
  };
}

export function wipeKeys(keys: VaultKeys) {
  keys.edSecret.fill(0);
  keys.falconSecret.fill(0);
}

export function signVaultMessage(keys: VaultKeys, message: Uint8Array): { edSig: Uint8Array; falcon: Uint8Array } {
  const edSig = signEd25519(message, keys.edSecret);
  const raw = falconSign(message, keys.falconSecret);
  if (!falconVerify(raw, message, keys.falconPublic)) throw new Error("Falcon signature failed verification");
  return { edSig, falcon: padFalconSignature(raw) };
}
