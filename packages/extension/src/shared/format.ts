export function formatUnits(wei: string | bigint, decimals = 18, maxFrac = 6): string {
  const v = BigInt(wei);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  let frac = (abs % base).toString().padStart(decimals, "0").slice(0, maxFrac).replace(/0+$/, "");
  if (!frac && abs % base !== 0n && whole === 0n) return (neg ? "-" : "") + "<0." + "0".repeat(maxFrac - 1) + "1";
  return (neg ? "-" : "") + whole.toLocaleString("en-US") + (frac ? "." + frac : "");
}

export function parseUnits(amount: string, decimals = 18): bigint {
  const s = amount.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error("enter a number like 1.5");
  const [w, f = ""] = s.split(".");
  if (f.length > decimals) throw new Error(`at most ${decimals} decimals`);
  return BigInt(w) * 10n ** BigInt(decimals) + BigInt(f.padEnd(decimals, "0") || "0");
}

export const shortAddr = (a: string) => (a.length > 14 ? `${a.slice(0, 8)}…${a.slice(-6)}` : a);

export function isAddress(a: string) {
  return /^0x[0-9a-fA-F]{1,64}$/.test(a.trim()) && BigInt(a.trim()) < 2n ** 251n && BigInt(a.trim()) > 0n;
}

export type ParsedAmount = { ok: true; value: string } | { ok: false; error: string };

/**
 * Reads an amount as typed (or pasted) into a plain decimal string `parseUnits` accepts: digits,
 * at most one ".", no separators. "" means empty. Nothing is rewritten silently: anything unclear
 * comes back as an error for the field to show.
 *   "1,234.56" and "1.234,56" -> "1234.56" (the first separator kind is the thousands one)
 *   "1,5" -> "1.5" (a lone comma is a decimal point) but "1,234" is ambiguous -> error
 *   "1e-5", "-3", "+1", letters -> error;  more than `decimals` places -> error
 */
export function parseAmountInput(input: string, decimals: number): ParsedAmount {
  const s = String(input ?? "").replace(/[\s   ]/g, "");
  if (!s) return { ok: true, value: "" };
  const bad = (error: string): ParsedAmount => ({ ok: false, error });
  if (!/^[0-9.,]+$/.test(s)) return bad("Enter a number like 1.5 (digits and one decimal point).");
  const hasDot = s.includes("."), hasComma = s.includes(",");
  let whole: string, frac: string | null;
  const grouped = (sep: string, part: string): string | null => {
    // "1,234,567": the first group 1-3 digits, every later group exactly 3.
    const g = part.split(sep);
    if (!/^\d{1,3}$/.test(g[0]!) || g.slice(1).some((x) => !/^\d{3}$/.test(x))) return null;
    return g.join("");
  };
  if (hasDot && hasComma) {
    const thousands = s.indexOf(",") < s.indexOf(".") ? "," : ".";
    const dec = thousands === "," ? "." : ",";
    const at = s.indexOf(dec);
    if (s.indexOf(dec, at + 1) >= 0 || s.indexOf(thousands, at) >= 0) return bad("That number has its separators mixed up. Use one decimal point, like 1234.56.");
    const w = grouped(thousands, s.slice(0, at));
    if (w === null) return bad("That number has its separators mixed up. Use one decimal point, like 1234.56.");
    whole = w; frac = s.slice(at + 1);
  } else if (hasComma || hasDot) {
    const sep = hasComma ? "," : ".";
    const parts = s.split(sep);
    if (parts.length === 2) {
      if (sep === "," && /^\d{3}$/.test(parts[1]!) && parts[0] !== "" && parts[0] !== "0") {
        return bad(`Is that ${parts[0]}${parts[1]} or ${parts[0]}.${parts[1]}? Use a dot for decimals, with no thousands separator.`);
      }
      whole = parts[0]!; frac = parts[1]!;
    } else {
      const w = grouped(sep, s);
      if (w === null) return bad("Use one decimal point, like 1.5.");
      whole = w; frac = null;
    }
  } else {
    whole = s; frac = null;
  }
  if (frac !== null && frac !== "" && decimals === 0) return bad("This token has no decimal places. Enter a whole number.");
  if (frac !== null && frac.length > decimals) return bad(`At most ${decimals} decimal places for this token.`);
  whole = whole.replace(/^0+(?=\d)/, "") || "0";
  return { ok: true, value: frac ? `${whole}.${frac}` : whole };
}

/** A clean amount ("12.345") cut to `decimals` places, for when the token changes under it. */
export function fitDecimals(value: string, decimals: number): string {
  const [w, f = ""] = value.split(".");
  const frac = f.slice(0, Math.max(0, decimals)).replace(/0+$/, "");
  return frac ? `${w}.${frac}` : (w ?? "");
}
