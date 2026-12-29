import { WSOL } from "../../extension/src/shared/solana-net";
import { CASH_MINT, JUPUSD_MINT, PYUSD_MINT, USDC_MINT, USDG_MINT, USDT_MINT } from "../../extension/src/shared/solana-swap";
import { formatUsd } from "./amount";
import { parseDecimal } from "../../extension/src/shared/solana-ux";

const STABLES = new Set([USDC_MINT, USDT_MINT, PYUSD_MINT, CASH_MINT, JUPUSD_MINT, USDG_MINT]);

export function priceKey(mint: string): string {
  return mint === "SOL" || mint === WSOL ? WSOL : mint;
}

/** Live USD price, with a $1 fallback for dollar stables when the quote is missing. */
export function usdPriceFor(mint: string, prices: Record<string, number>): number | null {
  const key = priceKey(mint);
  const live = prices[key] ?? prices[mint];
  if (typeof live === "number" && Number.isFinite(live) && live > 0) return live;
  if (STABLES.has(key) || STABLES.has(mint)) return 1;
  return null;
}

export function usdValue(amount: string, decimals: number, mint: string, prices: Record<string, number>): number | null {
  const price = usdPriceFor(mint, prices);
  const raw = parseDecimal(amount || "0", decimals);
  if (price == null || raw == null) return null;
  return (Number(raw) / 10 ** decimals) * price;
}

export function formatUsdApprox(amount: string, decimals: number, mint: string, prices: Record<string, number>): string {
  const value = usdValue(amount, decimals, mint, prices);
  if (value == null) return "—";
  return `~${formatUsd(value)}`;
}

export function formatCompactUsd(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `$${(value / 1_000_000_000).toLocaleString("en-US", { maximumFractionDigits: 2 })}B`;
  if (abs >= 1_000_000) return `$${(value / 1_000_000).toLocaleString("en-US", { maximumFractionDigits: 2 })}M`;
  if (abs >= 1_000) return `$${(value / 1_000).toLocaleString("en-US", { maximumFractionDigits: 2 })}K`;
  return formatUsd(value);
}

export function formatChangePct(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
}

/** Shared 24h % change. Home and Token Detail both read this cached map. */
export function change24hFor(mint: string, changes: Record<string, number>): number | null {
  const key = priceKey(mint);
  const value = changes[key] ?? changes[mint];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
