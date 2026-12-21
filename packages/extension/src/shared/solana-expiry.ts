// Transaction lifetime for the pre-sign preview. A recent blockhash expires.
// A durable nonce, a missing lifetime, or a Vector validUntil of u64::MAX does not.
import { SYSTEM_PROGRAM } from "./solana-net.js";
import { VECTOR_PROGRAM_ID } from "./vector-mode.js";
import { b58encode } from "./solana-vault.js";
import type { ParsedIx, ParsedTx } from "./solana-dapp.js";

/** Solana keeps a recent blockhash valid for about 150 slots, near 60 seconds. */
export const BLOCKHASH_EXPIRY_LABEL = "~60s blockhash expiry";
export const DURABLE_NONCE_LABEL = "Durable nonce: this transaction does not expire";
export const NON_EXPIRING_LABEL = "This transaction does not expire";
export const VECTOR_NO_EXPIRY_LABEL = "Vector validUntil is unset, so this transaction does not expire";

const NEVER_EXPIRES_SLOT = (1n << 64n) - 1n;
const ADVANCE_NONCE = 4;

export type ExpiryKind = "blockhash" | "durable-nonce" | "none" | "unknown";

export interface TxExpiry {
  kind: ExpiryKind;
  expires: boolean;
  durableNonce: boolean;
  highSeverity: boolean;
  label: string;
  badge: string | null;
}

function u32(data: Uint8Array, offset: number): number {
  return new DataView(data.buffer, data.byteOffset + offset, 4).getUint32(0, true);
}

function u64(data: Uint8Array, offset: number): bigint {
  return new DataView(data.buffer, data.byteOffset + offset, 8).getBigUint64(0, true);
}

function zeroHash(hash: Uint8Array | undefined): boolean {
  if (!hash || hash.length !== 32) return true;
  return hash.every((byte) => byte === 0);
}

/** System Program AdvanceNonceAccount. Durable-nonce transactions start with this. */
export function isAdvanceNonce(ix: ParsedIx): boolean {
  return b58encode(ix.program) === SYSTEM_PROGRAM && ix.data.length >= 4 && u32(ix.data, 0) === ADVANCE_NONCE;
}

export function usesDurableNonce(tx: Pick<ParsedTx, "instructions">): boolean {
  return tx.instructions.some(isAdvanceNonce);
}

/** Vector Advance stores validUntil as a little-endian u64 after discriminator 0. */
export function vectorValidUntil(instructions: ParsedIx[]): bigint | null {
  for (const ix of instructions) {
    if (b58encode(ix.program) !== VECTOR_PROGRAM_ID || ix.data.length < 9 || ix.data[0] !== 0) continue;
    return u64(ix.data, 1);
  }
  return null;
}

export function inspectExpiry(tx: ParsedTx): TxExpiry {
  if (usesDurableNonce(tx)) {
    return {
      kind: "durable-nonce",
      expires: false,
      durableNonce: true,
      highSeverity: true,
      label: DURABLE_NONCE_LABEL,
      badge: "Does not expire",
    };
  }
  const until = vectorValidUntil(tx.instructions);
  if (until === NEVER_EXPIRES_SLOT) {
    return {
      kind: "none",
      expires: false,
      durableNonce: false,
      highSeverity: true,
      label: VECTOR_NO_EXPIRY_LABEL,
      badge: "Does not expire",
    };
  }
  if (tx.blockhash && !zeroHash(tx.blockhash)) {
    return {
      kind: "blockhash",
      expires: true,
      durableNonce: false,
      highSeverity: false,
      label: BLOCKHASH_EXPIRY_LABEL,
      badge: null,
    };
  }
  if (!tx.blockhash) {
    return {
      kind: "unknown",
      expires: true,
      durableNonce: false,
      highSeverity: false,
      label: BLOCKHASH_EXPIRY_LABEL,
      badge: null,
    };
  }
  return {
    kind: "none",
    expires: false,
    durableNonce: false,
    highSeverity: true,
    label: NON_EXPIRING_LABEL,
    badge: "Does not expire",
  };
}

/** The most severe lifetime in a batch. A durable nonce or a missing expiry wins. */
export function inspectExpiryBatch(transactions: ParsedTx[]): TxExpiry {
  if (!transactions.length) {
    return {
      kind: "unknown",
      expires: true,
      durableNonce: false,
      highSeverity: false,
      label: BLOCKHASH_EXPIRY_LABEL,
      badge: null,
    };
  }
  const rows = transactions.map(inspectExpiry);
  return rows.find((row) => row.highSeverity) ?? rows[0]!;
}

export function expiryWarning(expiry: TxExpiry): { level: "danger"; code: "non-expiring"; highSeverity: true; text: string } | null {
  if (!expiry.highSeverity) return null;
  const text = expiry.durableNonce
    ? "This transaction uses a durable nonce, so it does not expire. Never sign something that does not expire."
    : "This transaction does not expire. Never sign something that does not expire.";
  return { level: "danger", code: "non-expiring", highSeverity: true, text };
}
