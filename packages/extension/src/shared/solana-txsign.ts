// Sign a Solana transaction with an imported Ed25519 key. The caller wipes the secret.
import { signEd25519 } from "@pq-vault/kit";
import { parseDappTransaction } from "./solana-dapp.js";
import { b58encode } from "./solana-vault.js";

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function signatureCount(bytes: Uint8Array): { count: number; v1: boolean; messageAt: number } {
  if (!bytes.length) throw new Error("This transaction could not be read.");
  if (bytes[0] === 0x81) {
    const count = bytes[1];
    if (count < 1 || count > 12) throw new Error("This transaction could not be read.");
    return { count, v1: true, messageAt: 0 };
  }
  const count = bytes[0];
  if (count < 1 || count > 8) throw new Error("This transaction could not be read.");
  return { count, v1: false, messageAt: 1 + count * 64 };
}

function messageBytes(bytes: Uint8Array): Uint8Array {
  const { count, v1, messageAt } = signatureCount(bytes);
  if (v1) return bytes.subarray(0, bytes.length - count * 64);
  return bytes.subarray(messageAt);
}

function signatureOffset(bytes: Uint8Array, index: number): number {
  const { count, v1 } = signatureCount(bytes);
  if (index < 0 || index >= count) throw new Error("This account is not a signer on that transaction.");
  if (v1) return bytes.length - count * 64 + index * 64;
  return 1 + index * 64;
}

function slotEmpty(bytes: Uint8Array, index: number): boolean {
  const at = signatureOffset(bytes, index);
  for (let i = 0; i < 64; i++) if (bytes[at + i] !== 0) return false;
  return true;
}

/** Place this key's signature. Other required signatures must already be present, or this account must be the only remaining signer. Pass loaded lookup tables when the transaction uses them. */
export function signImportedTransaction(bytes: Uint8Array, secretKey: Uint8Array, tables?: Uint8Array[][]): Uint8Array {
  if (secretKey.length !== 64) throw new Error("missing key");
  const parsed = parseDappTransaction(bytes, tables);
  if (!parsed.ok) {
    throw new Error(parsed.lookupKeys?.length || /lookup table/i.test(parsed.message)
      ? "This transaction uses an address lookup table that could not be loaded."
      : parsed.message);
  }
  const pub = secretKey.slice(32);
  const index = parsed.tx.signers.findIndex((key) => same(key, pub));
  if (index < 0) throw new Error("This transaction is not for the selected account.");
  const out = bytes.slice();
  const seed = secretKey.slice(0, 32);
  try {
    out.set(signEd25519(messageBytes(out), seed), signatureOffset(out, index));
  } finally {
    seed.fill(0);
  }
  for (let i = 0; i < parsed.tx.signers.length; i++) {
    if (i === index) continue;
    if (slotEmpty(out, i)) {
      throw new Error("This transaction needs a signature from another account. This wallet cannot add that signature.");
    }
  }
  return out;
}

export function importedSignerAddress(secretKey: Uint8Array): string {
  return b58encode(secretKey.slice(32));
}
