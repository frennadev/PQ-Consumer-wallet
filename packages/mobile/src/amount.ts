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

/** Dollars typed on the keypad, as token text the send and swap builders accept. Rounds down, so it never exceeds what was typed. */
export function tokensForUsd(usd: string, price: number | null, decimals: number): string {
  const value = Number(usd);
  if (!usd || !Number.isFinite(value) || value <= 0 || price == null || !(price > 0)) return "";
  const places = Math.min(decimals, 9);
  const units = value / price;
  if (!Number.isFinite(units) || units >= 1e15) return "";
  const text = (Math.floor(units * 10 ** places) / 10 ** places).toFixed(places);
  return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
}

/** How much of a balance an amount is, 0..100, for the share slider. */
export function shareOf(raw: bigint | null, max: bigint): number {
  if (raw == null || raw <= 0n || max <= 0n) return 0;
  return raw >= max ? 100 : Number((raw * 100n) / max);
}

/** Pulls an address or .sol name out of a scanned code: plain, `solana:` pay links, or with a query. */
export function addressFromCode(data: string): string {
  const text = data.trim();
  return (text.replace(/^(solana|ethereum|starknet):(\/\/)?(pay-)?/i, "").split(/[?@/]/)[0] ?? text).trim();
}

/** An ordinary wallet pays its own way: the network fee, and the deposits on the two coin accounts a swap may open. */
const SWAP_RESERVE = 5_000_000n;

/** The most that can go into a swap. A vault's SOL balance already leaves out what it must keep. */
export function swapRoom(balance: bigint, paysOwnFee: boolean): bigint {
  if (!paysOwnFee) return balance;
  return balance > SWAP_RESERVE ? balance - SWAP_RESERVE : 0n;
}
