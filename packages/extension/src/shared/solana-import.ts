// Move a Phantom or Solflare account into the vault. The secret stays in memory
// at the caller. This module only derives and plans. It does not store or log keys.
import { HDKey } from "@scure/bip32";
import { mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
import { ed25519 } from "@noble/curves/ed25519";
import { b58decode, b58encode } from "./solana-vault.js";

export interface ImportAsset {
  kind: "sol" | "token" | "nft";
  mint: string;
  amount: bigint;
  decimals: number;
  symbol: string;
  /** Token account to close after the transfer. Absent for native SOL. */
  account?: Uint8Array;
  program?: Uint8Array;
}

export interface ImportBatch {
  /** Token and NFT moves in this transaction. SOL is only on the last batch. */
  tokens: ImportAsset[];
  sol: bigint;
}

const PATH = (index: number) => `m/44'/501'/${index}'/0'`;

export function phantomPath(index: number): string {
  if (!Number.isInteger(index) || index < 0 || index > 100) throw new Error("account index must be 0 to 100");
  return PATH(index);
}

/** Phantom and Solflare account 0 uses m/44'/501'/0'/0'. Returns a 64-byte secret. Caller wipes it. */
export function keyFromMnemonic(mnemonic: string, account = 0): { publicKey: Uint8Array; secretKey: Uint8Array } {
  const words = mnemonic.trim().toLowerCase().split(/\s+/).filter(Boolean).join(" ");
  if (!validateMnemonic(words, wordlist)) throw new Error("Those words are not a recovery phrase.");
  const seed = mnemonicToSeedSync(words);
  try {
    const node = HDKey.fromMasterSeed(seed).derive(phantomPath(account));
    if (!node.privateKey || node.privateKey.length !== 32) throw new Error("Could not derive that account.");
    const pub = ed25519.getPublicKey(node.privateKey);
    const secretKey = new Uint8Array(64);
    secretKey.set(node.privateKey);
    secretKey.set(pub, 32);
    node.privateKey.fill(0);
    return { publicKey: pub, secretKey };
  } finally {
    seed.fill(0);
  }
}

/** Phantom's exported key is 64 bytes. A 32-byte seed is accepted too. Caller wipes the result. */
export function keyFromPrivate(text: string): { publicKey: Uint8Array; secretKey: Uint8Array } {
  const raw = text.trim();
  if (!raw || /\s/.test(raw)) throw new Error("Paste the private key as one base58 string.");
  let bytes: Uint8Array;
  try { bytes = b58decode(raw); }
  catch { throw new Error("That is not a base58 private key."); }
  if (bytes.length === 64) {
    const secret = bytes.slice(0, 32);
    const pub = ed25519.getPublicKey(secret);
    const given = bytes.slice(32);
    let match = true;
    for (let i = 0; i < 32; i++) if (pub[i] !== given[i]) match = false;
    secret.fill(0);
    bytes.fill(0);
    if (!match) throw new Error("That private key does not match its public key.");
    const secretKey = new Uint8Array(64);
    // re-decode; the first buffer was wiped
    const again = b58decode(raw);
    secretKey.set(again);
    again.fill(0);
    return { publicKey: secretKey.slice(32), secretKey };
  }
  if (bytes.length === 32) {
    const pub = ed25519.getPublicKey(bytes);
    const secretKey = new Uint8Array(64);
    secretKey.set(bytes);
    secretKey.set(pub, 32);
    bytes.fill(0);
    return { publicKey: pub, secretKey };
  }
  bytes.fill(0);
  throw new Error("A Solana private key is 32 or 64 bytes.");
}

export function publicFromSecret(secretKey: Uint8Array): string {
  if (secretKey.length !== 64) throw new Error("missing key");
  return b58encode(secretKey.slice(32));
}

/**
 * As few transactions as the packet allows. Each batch holds a few token moves.
 * Native SOL is attached to the last batch so rent from closed accounts can be included by the caller.
 */
export function planSweep(assets: ImportAsset[], perBatch = 4): ImportBatch[] {
  const tokens = assets.filter((row) => row.kind !== "sol" && row.amount > 0n);
  const sol = assets.find((row) => row.kind === "sol")?.amount ?? 0n;
  const size = Math.max(1, Math.min(8, perBatch));
  const batches: ImportBatch[] = [];
  for (let i = 0; i < tokens.length; i += size) {
    batches.push({ tokens: tokens.slice(i, i + size), sol: 0n });
  }
  if (!batches.length) {
    if (sol > 0n) batches.push({ tokens: [], sol });
    return batches;
  }
  batches[batches.length - 1].sol = sol;
  return batches;
}

export const QUANTUM_EXPOSURE = "This is an ordinary Ed25519 key, the kind Phantom and Solflare use. A quantum computer that can forge Ed25519 could spend it. Moving the funds into your vault means a later spend needs both Ed25519 and a post-quantum signature.";
