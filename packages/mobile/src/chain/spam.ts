import { USDC_MINT, USDT_MINT } from "../../../extension/src/shared/solana-swap";
import { AETHER_MINT } from "../../../relayer/src/tiers";
import { WSOL } from "../../../extension/src/shared/solana-net";
import { usdValue } from "../price";
import type { TokenRow } from "./tokens";
import { isGasCoin, networkOf } from "./networks";

const ALWAYS_VISIBLE = new Set(["SOL", WSOL, USDC_MINT, USDT_MINT, AETHER_MINT]);
const DUST_USD = 0.01;

export function alwaysVisibleToken(token: Pick<TokenRow, "mint" | "symbol">): boolean {
  if (ALWAYS_VISIBLE.has(token.mint)) return true;
  // Elsewhere only the coin itself vouches for a row. Anyone can name a token "USDC".
  if (networkOf(token.mint) !== "solana") return isGasCoin(token.mint) || token.mint === "starknet:ETH";
  const symbol = token.symbol.trim().toUpperCase();
  return symbol === "SOL" || symbol === "USDC" || symbol === "USDT" || symbol === "$AETHER" || symbol === "AETHER";
}

/** Hide unknown zero-price and dust rows while SOL, USDC, USDT, and $AETHER stay listed. */
export function visiblePortfolioTokens(
  tokens: TokenRow[],
  prices: Record<string, number>,
  hideSpam: boolean,
): TokenRow[] {
  if (!hideSpam) return tokens;
  return tokens.filter((token) => {
    if (alwaysVisibleToken(token)) return true;
    const value = usdValue(token.amount || "0", token.decimals, token.mint, prices);
    if (value == null) return false;
    return value >= DUST_USD;
  });
}
