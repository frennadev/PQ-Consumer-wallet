/**
 * Starknet <-> Solana bridge catalog and quote ranking.
 * Routes: Hyperlane warp (StarkGate) for native SOL and the Solana tokens StarkGate lists,
 * and Layerswap for USDC, USDT, and conversions. This wallet adds no fee of its own.
 */

export type BridgeChain = "starknet" | "solana";
export type BridgeRouteId = "hyperlane" | "layerswap";

export interface BridgeAsset {
  id: string;
  chain: BridgeChain;
  symbol: string;
  name: string;
  decimals: number;
  /** Starknet contract, Solana mint, or "SOL" for native lamports. */
  address: string;
  native?: boolean;
}

export interface BridgeQuote {
  id: string;
  route: BridgeRouteId;
  routeLabel: string;
  from: BridgeAsset;
  to: BridgeAsset;
  amountIn: string;
  amountOut: string;
  minAmountOut: string;
  feeAmount: string;
  feeSymbol: string;
  feeUsd?: number;
  etaSeconds: number;
  etaLabel: string;
  receiveUsd?: number;
  payUsd?: number;
  /** Hyperlane interchain gas, in the origin chain's gas token. */
  gasFee?: string;
  gasSymbol?: string;
  trackerHint: string;
}

export const STARKNET_USDC = "0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb";
export const STARKNET_USDT = "0x068f5c6a61780768455de69077e07e89787839bf8166decfbf92b645209c0fb8";
export const STARKNET_ETH = "0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7";
export const STARKNET_STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
export const SOLANA_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SOLANA_USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

export const BRIDGE_ASSETS: BridgeAsset[] = [
  { id: "sn-strk", chain: "starknet", symbol: "STRK", name: "Starknet", decimals: 18, address: STARKNET_STRK },
  { id: "sn-eth", chain: "starknet", symbol: "ETH", name: "Ether", decimals: 18, address: STARKNET_ETH },
  { id: "sn-usdc", chain: "starknet", symbol: "USDC", name: "USD Coin", decimals: 6, address: STARKNET_USDC },
  { id: "sn-usdt", chain: "starknet", symbol: "USDT", name: "Tether", decimals: 6, address: STARKNET_USDT },
  { id: "sn-sol", chain: "starknet", symbol: "SOL", name: "Solana", decimals: 9, address: "0x01e70aedffd376afe33cebdf51ed5365131dccb2a5b2cb36d02b785442912b9b" },
  { id: "sol-sol", chain: "solana", symbol: "SOL", name: "Solana", decimals: 9, address: "SOL", native: true },
  { id: "sol-usdc", chain: "solana", symbol: "USDC", name: "USD Coin", decimals: 6, address: SOLANA_USDC },
  { id: "sol-usdt", chain: "solana", symbol: "USDT", name: "Tether", decimals: 6, address: SOLANA_USDT },
];

export function assetById(id: string): BridgeAsset | undefined {
  return BRIDGE_ASSETS.find((row) => row.id === id);
}

export function assetsOn(chain: BridgeChain): BridgeAsset[] {
  return BRIDGE_ASSETS.filter((row) => row.chain === chain);
}

export function defaultDestination(from: BridgeAsset): BridgeAsset {
  const other: BridgeChain = from.chain === "starknet" ? "solana" : "starknet";
  const same = BRIDGE_ASSETS.find((row) => row.chain === other && row.symbol === from.symbol);
  if (same) return same;
  if (from.symbol === "SOL") return BRIDGE_ASSETS.find((row) => row.id === "sn-usdc")!;
  if (from.chain === "starknet") return BRIDGE_ASSETS.find((row) => row.id === "sol-usdc")!;
  return BRIDGE_ASSETS.find((row) => row.id === "sn-usdc")!;
}

/** Layerswap .NET duration, e.g. "00:00:08.6527412". */
export function parseLayerswapEta(value: unknown): number {
  if (typeof value !== "string") return 30;
  const m = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(value.trim());
  if (!m) return 30;
  return Math.max(1, Math.round(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])));
}

export function etaLabel(seconds: number): string {
  if (seconds < 45) return "About a minute";
  if (seconds < 90) return "About 1 minute";
  if (seconds < 3600) return `About ${Math.max(2, Math.round(seconds / 60))} minutes`;
  return `About ${Math.round(seconds / 3600)} hours`;
}

/** Route fee or Hyperlane gas, as the quote and review screens show it. */
export function bridgeFeeText(quote: Pick<BridgeQuote, "route" | "feeAmount" | "feeSymbol" | "feeUsd" | "gasFee" | "gasSymbol">): string {
  if (quote.route === "hyperlane") {
    const symbol = quote.gasSymbol ?? quote.feeSymbol;
    const raw = quote.gasFee ?? quote.feeAmount;
    const decimals = symbol === "SOL" ? 9 : 18;
    return `${formatTokenAmount(raw, decimals)} ${symbol}`;
  }
  const usd = quote.feeUsd != null ? ` · $${quote.feeUsd.toFixed(2)}` : "";
  return `${quote.feeAmount} ${quote.feeSymbol}${usd}`;
}

export function formatTokenAmount(raw: string | bigint, decimals: number, maxFrac = 6): string {
  const v = typeof raw === "bigint" ? raw : BigInt(raw);
  const base = 10n ** BigInt(decimals);
  const whole = v / base;
  let frac = (v % base).toString().padStart(decimals, "0").slice(0, maxFrac).replace(/0+$/, "");
  return frac ? `${whole.toLocaleString("en-US")}.${frac}` : whole.toLocaleString("en-US");
}

export function parseDecimalAmount(text: string, decimals: number): bigint {
  const s = text.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error("Enter an amount.");
  const [w, f = ""] = s.split(".");
  if (f.length > decimals) throw new Error(`Use at most ${decimals} decimal places.`);
  const raw = BigInt(w) * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
  if (raw <= 0n) throw new Error("Enter an amount.");
  return raw;
}

export function decimalFromRaw(raw: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals);
  const whole = raw / base;
  const frac = (raw % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

/** Best quote first: more received, then lower fee, then faster. */
export function rankQuotes(quotes: BridgeQuote[]): BridgeQuote[] {
  return [...quotes].sort((a, b) => {
    const out = BigInt(b.amountOut) - BigInt(a.amountOut);
    if (out !== 0n) return out > 0n ? 1 : -1;
    const fee = Number(a.feeUsd ?? 0) - Number(b.feeUsd ?? 0);
    if (fee !== 0) return fee;
    return a.etaSeconds - b.etaSeconds;
  });
}

export function hyperlaneSupports(from: BridgeAsset, to: BridgeAsset): boolean {
  if (from.chain === to.chain) return false;
  return from.symbol === "SOL" && to.symbol === "SOL";
}

export function layerswapPair(from: BridgeAsset, to: BridgeAsset): { source: string; dest: string } | null {
  if (from.chain === to.chain) return null;
  const source = layerswapToken(from);
  const dest = layerswapToken(to);
  if (!source || !dest) return null;
  return { source, dest };
}

function layerswapToken(asset: BridgeAsset): string | null {
  if (asset.chain === "solana") {
    if (asset.symbol === "SOL" || asset.symbol === "USDC" || asset.symbol === "USDT") return asset.symbol;
    return null;
  }
  if (asset.symbol === "USDC" || asset.symbol === "USDT" || asset.symbol === "ETH" || asset.symbol === "STRK") return asset.symbol;
  return null;
}

export function layerswapNetwork(chain: BridgeChain): string {
  return chain === "solana" ? "SOLANA_MAINNET" : "STARKNET_MAINNET";
}
