// X Layer price text, spam hiding, and swap warnings. Pure: no network.

/** Unit price in dollars. Sub-cent prices keep their digits, so $0.0000184 does not become $0.00. */
export function formatXlayerPrice(value: number | null | undefined): string | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return null;
  if (value >= 1) {
    return "$" + value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (value >= 0.01) return "$" + value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  const exp = Math.floor(Math.log10(value));
  let decimals = Math.min(8, Math.max(6, -exp + 2));
  let text = value.toFixed(decimals);
  while (Number(text) === 0 && decimals < 12) {
    decimals += 1;
    text = value.toFixed(decimals);
  }
  const trimmed = text.replace(/0+$/, "").replace(/\.$/, "");
  return "$" + trimmed;
}

/** Dollar value of a balance. Dust above zero reads "< $0.01". */
export function formatXlayerValue(value: number | null | undefined): string | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return null;
  if (value < 0.01) return "< $0.01";
  return "$" + value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function holdingUsd(balance: string, decimals: number, price?: number | null): number | null {
  if (price == null || !Number.isFinite(price) || price <= 0) return null;
  if (!/^\d+$/.test(balance)) return null;
  const units = Number(BigInt(balance)) / 10 ** decimals;
  if (!Number.isFinite(units)) return null;
  const value = units * price;
  return Number.isFinite(value) ? value : null;
}

const ALWAYS = new Set(["okb", "wokb", "usdt", "usdt0", "usdc", "usdc.e", "usdg"]);

/** Same rule as the Solana list: hide unpriced rows and dust under one cent, unless the user added the token. */
export function hideXlayerSpam(row: {
  native?: boolean;
  watched?: boolean;
  verified?: boolean;
  symbol: string;
  balance: string;
  decimals: number;
  usd?: number;
}): boolean {
  if (row.native || row.watched || row.verified) return false;
  if (ALWAYS.has(row.symbol.trim().toLowerCase())) return false;
  const value = holdingUsd(row.balance, row.decimals, row.usd);
  if (value == null) return true;
  return value < 0.01;
}

/** Wider slippage when the pool is thin or the quote already moves the price. */
export function suggestedSlippageBps(priceImpactPct: number, liquidityUsd?: number | null): number {
  if (liquidityUsd != null && liquidityUsd > 0 && liquidityUsd < 5_000) return 500;
  if (liquidityUsd != null && liquidityUsd > 0 && liquidityUsd < 25_000) return 300;
  if (priceImpactPct >= 8) return 500;
  if (priceImpactPct >= 3) return 300;
  if (priceImpactPct >= 1) return 100;
  return 50;
}

export interface SwapWarning {
  level: "warn" | "block";
  text: string;
}

export function swapWarnings(input: {
  priceImpactPct: number;
  sellable: boolean;
  taxBps?: number;
  curve?: boolean;
  partialFill?: boolean;
}): SwapWarning[] {
  const out: SwapWarning[] = [];
  if (!input.sellable) {
    out.push({ level: "block", text: "This coin did not quote a sale back. It may be impossible to sell." });
  }
  if (input.taxBps && input.taxBps >= 100) {
    out.push({ level: "warn", text: `This coin takes a ${Math.round(input.taxBps / 100)}% tax on the trade.` });
  } else if (input.taxBps && input.taxBps > 0) {
    out.push({ level: "warn", text: "This coin takes a tax on transfers. The amount you receive can be lower than the quote." });
  }
  if (input.priceImpactPct >= 5) {
    out.push({ level: "warn", text: `Price impact is ${input.priceImpactPct.toFixed(2)}%. The price moved a lot for this size.` });
  }
  if (input.curve) {
    out.push({ level: "warn", text: "This coin is still on its launch curve. The price moves with every trade, and it can fall to zero." });
  }
  if (input.partialFill) {
    out.push({ level: "warn", text: "The curve can only fill part of this buy. Unspent OKB comes back in the same transaction." });
  }
  return out;
}

/** Price of one token in dollars, from a quote of `amountIn` base units into a dollar stable. */
export function priceFromStableQuote(amountIn: bigint, tokenDecimals: number, stableOut: bigint, stableDecimals: number, stableUsd: number): number | null {
  if (amountIn <= 0n || stableOut <= 0n || !(stableUsd > 0)) return null;
  const tokens = Number(amountIn) / 10 ** tokenDecimals;
  const dollars = (Number(stableOut) / 10 ** stableDecimals) * stableUsd;
  if (!(tokens > 0) || !Number.isFinite(dollars)) return null;
  const price = dollars / tokens;
  return Number.isFinite(price) && price > 0 ? price : null;
}
