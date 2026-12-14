// Pure rules behind the swap screen (ui/swap.tsx), kept apart so they can be tested without a DOM.
import { formatUnits } from "../shared/format.js";

export const QUOTE_DEBOUNCE_MS = 450;
export const QUOTE_REFRESH_MS = 15_000;
/** After failed quotes: wait 15 s, then 30 s, then 60 s, then stop. AVNU allows 300 requests per 5 minutes. */
const BACKOFF_MS = [15_000, 30_000, 60_000];

/** What a quote is for, as the screen holds it. */
export interface QuoteKey {
  sellToken: string;
  buyToken: string;
  sellAmount: string;
  slippage: number;
}

export interface QuoteLike extends QuoteKey {
  quoteId: string;
  buyAmount: string;
  minReceived: string;
  sellDecimals: number;
  buyDecimals: number;
  priceImpactBps: number | null;
  sellUsd?: number;
  buyUsd?: number;
}

export const sameAddr = (a: string, b: string) => { try { return BigInt(a) === BigInt(b); } catch { return false; } };

/** Errors that another try with the same inputs will not fix: no auto retry for these. */
export function isPermanentQuoteError(msg: string): boolean {
  return /No swap route|more than the balance|Choose two different|Enter an amount|not a token|did not answer as a token|readable token|different pair|different Starknet network|upgrade|hybrid|ECDSA/i.test(msg);
}

/**
 * The header ring spins only while the first quote is loading. A refresh of a quote already on
 * screen keeps the countdown, so the control does not spin for the whole auto-refresh.
 */
export function quoteHeaderBusy(quoting: boolean, hasVisibleQuote: boolean): boolean {
  return quoting && !hasVisibleQuote;
}

/** Automatic quote retries after a failure. The fourth failure stops; the button can try again. */
export const QUOTE_RETRY_CAP = 3;

/** Delay before the next automatic quote after `failures` failures in a row, or null for none. */
export function quoteRetryMs(failures: number, msg: string): number | null {
  if (isPermanentQuoteError(msg) || failures > QUOTE_RETRY_CAP) return null;
  return BACKOFF_MS[Math.min(Math.max(failures, 1), BACKOFF_MS.length) - 1]!;
}

/**
 * Font step for a swap amount. Thresholds are the character counts where 30px overflows the
 * field: smaller type, the full value stays in the input, and ellipsis is only the last resort.
 */
export function swapInputSize(text: string): "" | "swap-input--md" | "swap-input--sm" | "swap-input--xs" {
  const n = text.length;
  if (n > 17) return "swap-input--xs";
  if (n > 13) return "swap-input--sm";
  if (n > 9) return "swap-input--md";
  return "";
}

export function samePair(q: Pick<QuoteKey, "sellToken" | "buyToken">, sellToken: string, buyToken: string): boolean {
  return sameAddr(q.sellToken, sellToken) && sameAddr(q.buyToken, buyToken);
}

/** The quote is for exactly what the form shows now: pair, amount and slippage. */
export function isFreshQuote(q: QuoteKey | null, want: QuoteKey | null): boolean {
  return !!q && !!want && samePair(q, want.sellToken, want.buyToken) && q.sellAmount === want.sellAmount && q.slippage === want.slippage;
}

/**
 * Price impact in basis points (negative = losing value). AVNU's figure when it gave one, else
 * the USD difference between what is paid and what is received. Null when neither is known.
 */
export function impactBps(q: Pick<QuoteLike, "priceImpactBps" | "sellUsd" | "buyUsd">): number | null {
  if (q.priceImpactBps != null && Number.isFinite(q.priceImpactBps)) return q.priceImpactBps;
  if (q.sellUsd != null && q.buyUsd != null && q.sellUsd > 0 && Number.isFinite(q.buyUsd)) return ((q.buyUsd - q.sellUsd) / q.sellUsd) * 10_000;
  return null;
}

/** An accepted impact still covers a new quote only if the new one is no worse. */
export function impactStillAccepted(acceptedBps: number | null, currentBps: number | null): boolean {
  return acceptedBps != null && currentBps != null && currentBps >= acceptedBps;
}

/**
 * `n / 10^scale` for display. At 1 or more: thousands separators and 2 (from 10,000) or 4
 * decimals. Below 1: `sig` significant digits, so a tiny rate never reads "0".
 */
export function fmtScaled(n: bigint, scale: number, sig = 4): string {
  if (n < 0n) return "-" + fmtScaled(-n, scale, sig);
  const base = 10n ** BigInt(scale);
  const whole = n / base;
  if (whole > 0n) return formatUnits(n, scale, whole >= 10_000n ? 2 : 4);
  if (n === 0n) return "0";
  const frac = n.toString().padStart(scale, "0");
  const first = frac.search(/[1-9]/);
  const digits = frac.slice(0, first + sig).replace(/0+$/, "");
  return "0." + digits;
}

/** An amount in a token's base units, as the swap screen shows it. */
export const fmtAmount = (wei: string | bigint, decimals: number) => fmtScaled(BigInt(wei), decimals);

/** "1 STRK = 0.00001234 ETH", computed with 18 extra digits so small rates keep their digits. */
export function rateText(q: Pick<QuoteLike, "sellAmount" | "buyAmount" | "sellDecimals" | "buyDecimals">, sellSymbol: string, buySymbol: string, invert = false): string | null {
  const s = BigInt(q.sellAmount), b = BigInt(q.buyAmount);
  if (s === 0n || b === 0n) return null;
  const P = 18n;
  if (!invert) return `1 ${sellSymbol} = ${fmtScaled((b * 10n ** BigInt(q.sellDecimals) * 10n ** P) / s, q.buyDecimals + 18)} ${buySymbol}`;
  return `1 ${buySymbol} = ${fmtScaled((s * 10n ** BigInt(q.buyDecimals) * 10n ** P) / b, q.sellDecimals + 18)} ${sellSymbol}`;
}

/** The prepared (built and simulated) swap must be the trade the review screen shows. */
export function preparedMismatch(
  shown: Pick<QuoteLike, "sellToken" | "buyToken" | "sellAmount" | "minReceived">,
  prepared: { sellToken: string; buyToken: string; sellAmount: string; minReceived: string },
): string | null {
  if (!samePair(prepared, shown.sellToken, shown.buyToken) || prepared.sellAmount !== shown.sellAmount) {
    return "The prepared swap did not match the quote you saw. Nothing was signed. Review it again.";
  }
  if (BigInt(prepared.minReceived) < BigInt(shown.minReceived)) {
    return "The prepared swap has a lower minimum than the quote you saw. Nothing was signed. Review it again.";
  }
  return null;
}

/** A quote or prepared transaction that timed out: go back to the form and quote again. */
export const isExpiredError = (msg: string) => /expired|new quote|Slippage changed/i.test(msg);

export const SLIPPAGE_MIN_PCT = 0.01;
export const SLIPPAGE_MAX_PCT = 50;

/** Custom slippage typed as a percent. Empty means "use the preset". */
export function parseCustomSlippage(text: string): { ok: true; value: number | null } | { ok: false; error: string } {
  const t = text.trim().replace(",", ".");
  if (!t) return { ok: true, value: null };
  if (!/^\d{0,2}(\.\d{0,2})?$/.test(t) || t === ".") return { ok: false, error: "Enter 0.01–50%" };
  const n = Number(t);
  if (!Number.isFinite(n) || n < SLIPPAGE_MIN_PCT || n > SLIPPAGE_MAX_PCT) return { ok: false, error: "Enter 0.01–50%" };
  return { ok: true, value: Math.round(n * 100) / 10_000 };
}

/** A remembered slippage (fraction), or the default when missing or out of range. */
export function restoreSlippage(stored: string | null, fallback: number): number {
  const n = Number(stored);
  return stored != null && Number.isFinite(n) && n >= SLIPPAGE_MIN_PCT / 100 && n <= SLIPPAGE_MAX_PCT / 100 ? n : fallback;
}
