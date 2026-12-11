// What the user types on the send screen: amounts and recipient addresses. Pure functions, no
// starknet.js, so the popup can use them without pulling the library in.

export type AmountParse = { ok: true; wei: bigint } | { ok: false; error: string };

/**
 * A typed amount in base units. Accepts "1.5", "1,5", "1,234.5", "1.234,5" and "1,234,567";
 * refuses what could be read two ways ("1,234": one thousand two hundred thirty-four, or 1.234?),
 * exponents, signs, and more decimals than the token has. The error says why, in plain words.
 */
export function parseSendAmount(input: string, decimals: number, symbol = "This token"): AmountParse {
  const s = String(input ?? "").trim().replace(/[\s  ']/g, "");
  if (!s) return { ok: false, error: "Enter an amount." };
  if (/[eE]/.test(s)) return { ok: false, error: "Write the amount in full digits (no e notation)." };
  if (/^[+-]/.test(s)) return { ok: false, error: "Enter a positive amount, without a sign." };
  if (!/^[0-9.,]+$/.test(s)) return { ok: false, error: "Use only digits and a dot for decimals." };
  const dot = s.indexOf("."), comma = s.indexOf(",");
  let whole: string, frac = "";
  const grouped = (body: string, sep: string) => {
    const parts = body.split(sep);
    return parts[0]!.length >= 1 && parts[0]!.length <= 3 && parts.slice(1).every((p) => p.length === 3) ? parts.join("") : null;
  };
  if (dot >= 0 && comma >= 0) {
    // Both: the first one is the thousands separator, the last one the decimal point.
    const [thou, dec] = dot < comma ? [".", ","] : [",", "."];
    if (s.indexOf(dec) !== s.lastIndexOf(dec) || s.lastIndexOf(thou) > s.indexOf(dec)) return { ok: false, error: "This number is not clear. Use a dot for decimals, like 1234.5." };
    const [w, f] = s.split(dec) as [string, string];
    const g = grouped(w, thou);
    if (g === null) return { ok: false, error: "This number is not clear. Use a dot for decimals, like 1234.5." };
    whole = g; frac = f;
  } else if (comma >= 0 || dot >= 0) {
    const sep = comma >= 0 ? "," : ".";
    const n = s.split(sep).length - 1;
    if (n === 1) {
      const [w, f] = s.split(sep) as [string, string];
      // "1,234" could be 1234 or 1.234: ask instead of guessing. "1.234" is a decimal.
      if (sep === "," && f.length === 3 && w.length > 0) return { ok: false, error: "Use a dot for decimals (1.234), or leave out the comma (1234)." };
      whole = w; frac = f;
    } else {
      const g = grouped(s, sep);
      if (g === null) return { ok: false, error: "This number is not clear. Use a dot for decimals, like 1234.5." };
      whole = g;
    }
  } else whole = s;
  if (!whole && !frac) return { ok: false, error: "Enter an amount." };
  if (!/^\d*$/.test(whole) || !/^\d*$/.test(frac)) return { ok: false, error: "Use only digits and a dot for decimals." };
  if (frac.length > decimals) {
    return { ok: false, error: decimals === 0 ? `${symbol} only allows whole numbers.` : `${symbol} allows at most ${decimals} decimal${decimals === 1 ? "" : "s"}.` };
  }
  const wei = BigInt(whole || "0") * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
  return { ok: true, wei };
}

/** 0x + 64 hex digits: the form explorers, exchanges and other wallets show. */
export function padAddress(a: string): string {
  try { return "0x" + BigInt(a.trim()).toString(16).padStart(64, "0"); } catch { return a; }
}

/**
 * True when an address has fewer significant hex digits than almost any real account (they are
 * hashes, so 60+ digits). A cut-off paste ("0x1234") is a valid felt and would send to nobody.
 */
export function looksIncompleteAddress(a: string): boolean {
  try { return BigInt(a.trim()).toString(16).length < 50; } catch { return false; }
}
