import { formatToken, parseDecimal } from "../../extension/src/shared/solana-ux";

export const PERCENTS = [25, 50, 75, 100] as const;

/** Apply a keypad key to the current amount text. */
export function applyKey(current: string, key: string, decimals: number): string {
  if (key === "back") return current.slice(0, -1);
  if (key === ".") {
    if (decimals === 0 || current.includes(".")) return current;
    return current ? `${current}.` : "0.";
  }
  if (!/^[0-9]$/.test(key)) return current;
  if (current === "0") return key;
  const next = current + key;
  const frac = next.split(".")[1] ?? "";
  if (frac.length > decimals) return current;
  if (next.replace(".", "").length > 18) return current;
  return next;
}

/** Percent of a raw balance, as the decimal text the send and swap screens show. */
export function percentOf(raw: bigint, percent: number, decimals: number): string {
  if (raw <= 0n || percent <= 0) return "0";
  const part = percent >= 100 ? raw : (raw * BigInt(percent)) / 100n;
  return formatToken(part, decimals, decimals);
}

export function parseAmount(text: string, decimals: number): bigint | null {
  return parseDecimal(text, decimals);
}

export function shortAddress(address: string): string {
  if (address.length <= 12) return address;
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

/** Keep the typed amount on flip, or carry the quoted receive amount when it is keypad-safe. */
export function flipSwapAmount(amount: string, outAmount: string | undefined, receiveDecimals: number): string {
  if (outAmount && /^[0-9]+$/.test(outAmount) && outAmount !== "0") {
    const formatted = formatToken(BigInt(outAmount), receiveDecimals, receiveDecimals);
    if (formatted && !formatted.startsWith("<") && parseDecimal(formatted, receiveDecimals) != null) return formatted;
  }
  return amount;
}

function trimUsdFraction(text: string): string {
  if (!text.includes(".")) return text;
  return text.replace(/(\.\d*?[1-9])0+$/, "$1").replace(/\.0+$/, "");
}

/** USD display that keeps sub-cent token prices readable instead of rounding to $0.00. */
export function formatUsd(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || value === 0) return "$0.00";
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  if (abs >= 1) {
    return `${sign}${abs.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (abs >= 0.01) return `${sign}$${abs.toFixed(4)}`;
  const exp = Math.floor(Math.log10(abs));
  let decimals = Math.min(8, Math.max(6, -exp + 2));
  let text = abs.toFixed(decimals);
  while (Number(text) === 0 && decimals < 12) {
    decimals += 1;
    text = abs.toFixed(decimals);
  }
  return `${sign}$${trimUsdFraction(text)}`;
}

/** Split a USD string so whole dollars stay crisp and cents can dim. */
export function formatUsdParts(value: number | null | undefined): { whole: string; frac: string } {
  const text = formatUsd(value);
  const dot = text.lastIndexOf(".");
  if (dot < 0) return { whole: text, frac: "" };
  return { whole: text.slice(0, dot), frac: text.slice(dot) };
}
