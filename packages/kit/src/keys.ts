// Port of upstream signer/pq_keys.mjs: key backup profile "starknet-pq-backup-v0.1".
// One BIP39 mnemonic -> STARK-curve ECDSA key + Falcon-512 key.
//
// ECDSA profiles:
//   "pq"      BIP32 from the BIP39 seed, m/44'/9004'/0'/0/i, grindKey
//   "argentx" Argent X / Ready: BIP39 -> Ethereum key m/44'/60'/0'/0/0 -> BIP32 master seed ->
//             m/44'/9004'/0'/0/i -> grindKey (checked upstream against argent-x vectors)
//   "braavos" same computation as "pq". UNCONFIRMED against real Braavos accounts (spec s5).
// The Falcon key always comes from the BIP39 seed:
//   HKDF-SHA512(ikm=seed, salt="starknet-pq-backup-v0.1", info="falcon-512/noble/account/{i}", 48)
//   -> Falcon-512 reference keygen with seed48 as its randombytes() input. This is the key noble
//      0.6.1's falcon512.keygen(seed48) gives; the profile was defined with noble.
// Computed with the PQClean reference in WebAssembly (falcon_ref.ts, threat model K6). It equals
// noble's keygen on every published vector and on random seeds (test/vectors.test.ts, test/wasm.test.ts,
// tools/independent-deriver).
//
// FROZEN-PROFILE WARNING (decision D6): do not change the keygen, the PQClean commit or
// @noble/post-quantum without re-running the derivation vectors in test/.
import { mnemonicToSeedSync, validateMnemonic, generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
import { HDKey } from "@scure/bip32";
import { getStarkKey, grindKey } from "@scure/starknet";
import { hkdf } from "@noble/hashes/hkdf";
import { sha512 } from "@noble/hashes/sha2";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import { falconKeygen } from "./falcon_ref.js";
import { publicKeyFelts } from "./falcon.js";

export const PROFILE = "starknet-pq-backup-v0.1";
export const ECDSA_PROFILES = ["pq", "argentx", "braavos"] as const;
export type EcdsaProfile = (typeof ECDSA_PROFILES)[number];

export interface AccountKeys {
  ecdsaPrivateKey: string;
  ecdsaPublicKey: string;
  falconPublicKey: Uint8Array;
  falconSecretKey: Uint8Array;
}
export interface PreparedKeys extends AccountKeys {
  /** The 29 felts the account stores as its Falcon public key (hex). */
  falconFelts: string[];
}

const utf8 = (s: string) => new TextEncoder().encode(s);
const hex0x = (h: string) => (h.startsWith("0x") ? h : "0x" + h);

function starkKeyFromMaster(masterSeed: Uint8Array, index: number) {
  const node = HDKey.fromMasterSeed(masterSeed).derive(`m/44'/9004'/0'/0/${index}`);
  if (!node.privateKey) throw new Error("BIP32 derivation produced no private key");
  const ecdsaPrivateKey = hex0x(grindKey(node.privateKey));
  const ecdsaPublicKey = "0x" + BigInt(getStarkKey(ecdsaPrivateKey)).toString(16);
  return { ecdsaPrivateKey, ecdsaPublicKey };
}

/** Argent X: an Ethereum private key (hex) is the master seed, leading zero bytes dropped. */
export function argentStarkKeyFromSecret(secretHex: string, index = 0) {
  let h = BigInt(secretHex).toString(16);
  if (h.length % 2) h = "0" + h;
  return starkKeyFromMaster(hexToBytes(h), index);
}

export function ethereumPrivateKey(seed: Uint8Array, index = 0): string {
  if (!Number.isInteger(index) || index < 0 || index >= 2 ** 31) throw new Error("bad account index");
  const node = HDKey.fromMasterSeed(seed).derive(`m/44'/60'/0'/0/${index}`);
  if (!node.privateKey) throw new Error("BIP32 derivation produced no private key");
  return "0x" + bytesToHex(node.privateKey);
}

export function isValidMnemonic(mnemonic: string): boolean {
  return validateMnemonic(normalizeMnemonic(mnemonic), wordlist);
}

export function normalizeMnemonic(mnemonic: string): string {
  return mnemonic.trim().toLowerCase().split(/\s+/).join(" ");
}

/** A fresh 24-word mnemonic (256 bits of entropy from the platform CSPRNG). */
export function newMnemonic(): string {
  return generateMnemonic(wordlist, 256);
}

export function mnemonicToSeed(mnemonic: string): Uint8Array {
  const m = normalizeMnemonic(mnemonic);
  if (!validateMnemonic(m, wordlist)) throw new Error("invalid mnemonic");
  return mnemonicToSeedSync(m);
}

/** Both keys from a 64-byte BIP39 seed (so a vault can hold the seed instead of the words). */
export function deriveFromSeed(seed: Uint8Array, index = 0, ecdsaProfile: EcdsaProfile = "pq"): AccountKeys {
  if (!ECDSA_PROFILES.includes(ecdsaProfile)) throw new Error(`unknown ECDSA profile ${ecdsaProfile}`);
  if (!Number.isInteger(index) || index < 0 || index >= 2 ** 31) throw new Error("bad account index");
  const { ecdsaPrivateKey, ecdsaPublicKey } =
    ecdsaProfile === "argentx" ? argentStarkKeyFromSecret(ethereumPrivateKey(seed), index) : starkKeyFromMaster(seed, index);
  const falconSeed = hkdf(sha512, seed, utf8(PROFILE), utf8(`falcon-512/noble/account/${index}`), 48);
  const { publicKey: falconPublicKey, secretKey: falconSecretKey } = falconKeygen(falconSeed);
  falconSeed.fill(0);
  return { ecdsaPrivateKey, ecdsaPublicKey, falconPublicKey, falconSecretKey };
}

export function deriveAccountKeys(mnemonic: string, index = 0, ecdsaProfile: EcdsaProfile = "pq"): AccountKeys {
  return deriveFromSeed(mnemonicToSeed(mnemonic), index, ecdsaProfile);
}

/** Adds the on-chain Falcon public key felts. */
export function prepareKeys(keys: AccountKeys): PreparedKeys {
  return { ...keys, falconFelts: publicKeyFelts(keys.falconPublicKey).map((f) => "0x" + f.toString(16)) };
}
