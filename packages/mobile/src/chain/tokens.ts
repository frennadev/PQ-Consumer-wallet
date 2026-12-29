import { AETHER_DECIMALS, AETHER_MINT } from "../../../relayer/src/tiers";
import { SOLANA_CLUSTERS } from "../../../extension/src/shared/solana-net";
import { CASH_MINT, JUPUSD_MINT, PYUSD_MINT, USDG_MINT, USDT_MINT } from "../../../extension/src/shared/solana-swap";
import { WSOL } from "../../../extension/src/shared/solana-net";

export interface TokenRow {
  mint: string;
  amount: string;
  decimals: number;
  symbol: string;
  name: string;
}

export function symbolFor(mint: string): string {
  if (mint === "SOL" || mint === WSOL) return "SOL";
  if (mint === SOLANA_CLUSTERS["mainnet-beta"].usdc || mint === SOLANA_CLUSTERS.devnet.usdc) return "USDC";
  if (mint === USDT_MINT) return "USDT";
  if (mint === PYUSD_MINT) return "PYUSD";
  if (mint === CASH_MINT) return "CASH";
  if (mint === JUPUSD_MINT) return "JupUSD";
  if (mint === USDG_MINT) return "USDG";
  if (mint === AETHER_MINT) return "$AETHER";
  return mint.slice(0, 4);
}

export function nameFor(mint: string): string {
  const symbol = symbolFor(mint);
  if (symbol === "SOL") return "Solana";
  if (symbol === "USDC") return "USD Coin";
  if (symbol === "USDT") return "Tether";
  if (symbol === "$AETHER") return "Aetherbase";
  return symbol;
}

export function decimalsFor(mint: string, fallback = 6): number {
  if (mint === "SOL" || mint === WSOL) return 9;
  if (mint === AETHER_MINT) return AETHER_DECIMALS;
  return fallback;
}

export function solRow(lamports: string): TokenRow {
  return { mint: "SOL", amount: lamports, decimals: 9, symbol: "SOL", name: "Solana" };
}
