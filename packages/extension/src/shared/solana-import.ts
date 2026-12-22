// Move a Phantom or Solflare account into the vault. The secret stays in memory
// at the caller. This module only derives and plans. It does not store or log keys.
import { mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
import { ed25519 } from "@noble/curves/ed25519";
import { slip10Ed25519 } from "@pq-vault/kit";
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

export type DerivationKind = "phantom" | "solflare";

export interface DerivedChoice {
  kind: DerivationKind;
  index: number;
  path: string;
  address: string;
  label: string;
}

const HARDENED = 0x80000000;
const PATH = (index: number) => `m/44'/501'/${index}'/0'`;
const SOLFLARE_PATH = (index: number) => `m/44'/501'/${index}'`;

export function phantomPath(index: number): string {
  if (!Number.isInteger(index) || index < 0 || index > 100) throw new Error("account index must be 0 to 100");
  return PATH(index);
}

export function solflarePath(index: number): string {
  if (!Number.isInteger(index) || index < 0 || index > 100) throw new Error("account index must be 0 to 100");
  return SOLFLARE_PATH(index);
}

function normalizeWords(mnemonic: string): string {
  const words = mnemonic.trim().toLowerCase().split(/\s+/).filter(Boolean).join(" ");
  const count = words ? words.split(" ").length : 0;
  if (count !== 12 && count !== 24) throw new Error("Use 12 or 24 recovery words.");
  if (!validateMnemonic(words, wordlist)) throw new Error("Those words are not a recovery phrase.");
  return words;
}

function keypairFromSeed(secret: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array } {
  const pub = ed25519.getPublicKey(secret);
  const secretKey = new Uint8Array(64);
  secretKey.set(secret);
  secretKey.set(pub, 32);
  return { publicKey: pub, secretKey };
}

function derivePath(seed: Uint8Array, path: number[]): { publicKey: Uint8Array; secretKey: Uint8Array } {
  const secret = slip10Ed25519(seed, path);
  try {
    return keypairFromSeed(secret);
  } finally {
    secret.fill(0);
  }
}

/** Phantom and Solflare account 0 uses m/44'/501'/0'/0'. Returns a 64-byte secret. Caller wipes it. */
export function keyFromMnemonic(mnemonic: string, account = 0, kind: DerivationKind = "phantom"): { publicKey: Uint8Array; secretKey: Uint8Array } {
  const words = normalizeWords(mnemonic);
  const seed = mnemonicToSeedSync(words);
  try {
    if (kind === "solflare") {
      if (!Number.isInteger(account) || account < 0 || account > 100) throw new Error("account index must be 0 to 100");
      return derivePath(seed, [44 + HARDENED, 501 + HARDENED, account + HARDENED]);
    }
    phantomPath(account);
    return derivePath(seed, [44 + HARDENED, 501 + HARDENED, account + HARDENED, 0 + HARDENED]);
  } finally {
    seed.fill(0);
  }
}

/** Addresses on the usual Phantom and Solflare paths, so the user can pick the one they already use. */
export function addressesFromMnemonic(mnemonic: string, count = 5): DerivedChoice[] {
  const words = normalizeWords(mnemonic);
  const seed = mnemonicToSeedSync(words);
  const n = Math.max(1, Math.min(10, count));
  const out: DerivedChoice[] = [];
  try {
    for (let i = 0; i < n; i++) {
      const phantom = derivePath(seed, [44 + HARDENED, 501 + HARDENED, i + HARDENED, 0 + HARDENED]);
      out.push({
        kind: "phantom",
        index: i,
        path: PATH(i),
        address: b58encode(phantom.publicKey),
        label: i === 0 ? "Phantom" : `Phantom account ${i + 1}`,
      });
      phantom.secretKey.fill(0);
      const solflare = derivePath(seed, [44 + HARDENED, 501 + HARDENED, i + HARDENED]);
      const address = b58encode(solflare.publicKey);
      solflare.secretKey.fill(0);
      if (address !== out[out.length - 1]?.address) {
        out.push({
          kind: "solflare",
          index: i,
          path: SOLFLARE_PATH(i),
          address,
          label: i === 0 ? "Solflare" : `Solflare account ${i + 1}`,
        });
      }
    }
    return out;
  } finally {
    seed.fill(0);
  }
}

function fromBytes(bytes: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array } {
  if (bytes.length === 64) {
    const secret = bytes.slice(0, 32);
    const pub = ed25519.getPublicKey(secret);
    const given = bytes.slice(32);
    let match = true;
    for (let i = 0; i < 32; i++) if (pub[i] !== given[i]) match = false;
    secret.fill(0);
    if (!match) {
      bytes.fill(0);
      throw new Error("That private key does not match its public key.");
    }
    const secretKey = new Uint8Array(64);
    secretKey.set(bytes);
    bytes.fill(0);
    return { publicKey: secretKey.slice(32), secretKey };
  }
  if (bytes.length === 32) {
    const pair = keypairFromSeed(bytes);
    bytes.fill(0);
    return pair;
  }
  bytes.fill(0);
  throw new Error("A Solana private key is 32 or 64 bytes.");
}

function parseJsonKey(text: string): Uint8Array | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("[")) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(trimmed); }
  catch { throw new Error("That JSON private key could not be read."); }
  if (!Array.isArray(parsed) || (parsed.length !== 32 && parsed.length !== 64)) {
    throw new Error("A JSON private key is a list of 32 or 64 bytes.");
  }
  const bytes = new Uint8Array(parsed.length);
  for (let i = 0; i < parsed.length; i++) {
    const n = parsed[i];
    if (!Number.isInteger(n) || n < 0 || n > 255) throw new Error("That JSON private key could not be read.");
    bytes[i] = n;
  }
  return bytes;
}

/** Phantom's exported key is 64 bytes. A 32-byte seed and a JSON byte array are accepted too. Caller wipes the result. */
export function keyFromPrivate(text: string): { publicKey: Uint8Array; secretKey: Uint8Array } {
  const raw = text.trim();
  if (!raw) throw new Error("Paste the private key.");
  const json = parseJsonKey(raw);
  if (json) return fromBytes(json);
  if (/\s/.test(raw)) throw new Error("Paste the private key as one base58 string, or as a JSON byte array.");
  let bytes: Uint8Array;
  try { bytes = b58decode(raw); }
  catch { throw new Error("That is not a base58 private key."); }
  return fromBytes(bytes);
}

export function publicFromSecret(secretKey: Uint8Array): string {
  if (secretKey.length !== 64) throw new Error("missing key");
  return b58encode(secretKey.slice(32));
}

export function secretToBase64(secretKey: Uint8Array): string {
  let text = "";
  for (const byte of secretKey) text += String.fromCharCode(byte);
  return btoa(text);
}

export function secretFromBase64(text: string): Uint8Array {
  const raw = Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));
  if (raw.length !== 64) {
    raw.fill(0);
    throw new Error("missing key");
  }
  return raw;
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

export const NOT_POST_QUANTUM = "Ed25519. Not post-quantum.";
