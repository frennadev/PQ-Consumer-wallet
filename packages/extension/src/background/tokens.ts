// ERC-20 metadata as Starknet contracts actually return it. `symbol` and `name` are either one
// short-string felt or a Cairo ByteArray (data_len, data words, pending_word, pending_len).
import { byteArray, shortString } from "starknet";

export function decodeCairoString(felts: string[]): string {
  if (!felts?.length) throw new Error("empty string");
  if (felts.length === 1) return shortString.decodeShortString(felts[0]);
  const n = Number(felts[0]);
  if (!Number.isInteger(n) || n < 0 || felts.length < n + 3) throw new Error("bad byte array");
  return byteArray.stringFromByteArray({
    data: felts.slice(1, 1 + n),
    pending_word: felts[1 + n]!,
    pending_word_len: Number(felts[2 + n]),
  });
}

/** Decimals felt. Refuses values no ERC-20 the wallet will send should have. */
export function parseDecimals(felts: string[]): number {
  if (!felts?.length) throw new Error("no decimals");
  const n = Number(felts[0]);
  if (!Number.isInteger(n) || n < 0 || n > 36) throw new Error("unusual token decimals");
  return n;
}

/** Printable ASCII only, trimmed and capped. Empty when nothing usable remains. */
export function cleanTokenText(s: string, max: number): string {
  return s.replace(/[^\x20-\x7e]/g, "").trim().slice(0, max);
}

export interface HeldCandidate {
  token: string;
  /** Null when the balance read failed. */
  balance: string | null;
  /** The user added this contract by address. Shown even at a zero balance. */
  watched: boolean;
}

/**
 * A discovered token is shown only with a positive balance (it is "held").
 * A token the user added is shown either way, so they can see it and send it later.
 */
export function visibleHeld(items: HeldCandidate[]): HeldCandidate[] {
  return items.filter((i) => {
    if (i.watched) return true;
    if (i.balance === null) return false;
    try { return BigInt(i.balance) > 0n; } catch { return false; }
  });
}
