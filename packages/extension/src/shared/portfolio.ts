// Cross-chain homepage totals. Pure: no RPC, no DOM. Mainnet dollars are Solana
// mainnet plus Starknet mainnet. Edgenet, Devnet, and Sepolia never enter that sum.

export type PortfolioChain = "solana" | "starknet" | "xlayer";
export type PortfolioFilter = "all" | PortfolioChain;
export type ChainPhase = "loading" | "ready" | "error";
export type ChainNetwork = "mainnet" | "testnet";
export type PricePhase = "loading" | "ready" | "unavailable";

export interface PortfolioAsset {
  id: string;
  chain: PortfolioChain;
  symbol: string;
  /** Base units, as a decimal integer string. */
  raw: string;
  decimals: number;
  /** Dollar value of this holding. Null when it must not be priced (no quote, or a testnet). */
  usd: number | null;
  native: boolean;
  address: string;
  note?: string;
  /** Unit price in dollars, when the chain priced the token. */
  unitUsd?: number | null;
}

export interface ChainSnapshot {
  chain: PortfolioChain;
  network: ChainNetwork;
  phase: ChainPhase;
  prices: PricePhase;
  /** True while a secondary read (other tokens) is still in flight. The USD so far is usable. */
  updating?: boolean;
  assets: PortfolioAsset[];
}

export interface PortfolioTotals {
  /** Sum of ready mainnet chains. Null when no mainnet chain has a price yet. Never treats a gap as $0. */
  totalUsd: number | null;
  solanaUsd: number | null;
  starknetUsd: number | null;
  xlayerUsd: number | null;
  /** A mainnet chain is still loading, failed, or missing prices, so the figure is not the whole portfolio. */
  partial: boolean;
  solana: ChainSnapshot;
  starknet: ChainSnapshot;
  xlayer: ChainSnapshot;
}

const NATIVE_RANK: Record<string, number> = { SOL: 0, STRK: 1, ETH: 2, OKB: 3 };

const EMPTY_XLAYER: ChainSnapshot = { chain: "xlayer", network: "mainnet", phase: "ready", prices: "ready", assets: [] };

/** Dollar value of a raw balance at a per-token price. Null when the price cannot be used. */
export function tokenUsd(raw: string, decimals: number, price?: number | null): number | null {
  if (price == null || !Number.isFinite(price) || price <= 0) return null;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) return null;
  if (!/^\d+$/.test(raw)) return null;
  let units: number;
  try { units = Number(BigInt(raw)) / 10 ** decimals; } catch { return null; }
  if (!Number.isFinite(units)) return null;
  const value = units * price;
  return Number.isFinite(value) ? value : null;
}

export function isZeroRaw(raw: string): boolean {
  try { return BigInt(raw) === 0n; } catch { return false; }
}

/** Testnet holdings stay visible, but their dollar figures are dropped so they cannot be summed later. */
export function displayAssets(chain: ChainSnapshot): PortfolioAsset[] {
  if (chain.phase !== "ready") return [];
  if (chain.network !== "testnet") return chain.assets;
  return chain.assets.map((asset) => ({ ...asset, usd: null }));
}

/** Mainnet USD for one chain. Loading, error, missing prices, and every testnet return null — not zero. */
export function chainMainnetUsd(chain: ChainSnapshot): number | null {
  if (chain.network !== "mainnet" || chain.phase !== "ready" || chain.prices !== "ready") return null;
  let sum = 0;
  for (const asset of chain.assets) {
    if (asset.usd == null || !Number.isFinite(asset.usd) || asset.usd < 0) continue;
    sum += asset.usd;
  }
  return sum;
}

function mainnetIncomplete(chain: ChainSnapshot): boolean {
  if (chain.network !== "mainnet") return false;
  if (chain.phase === "loading" || chain.phase === "error") return true;
  if (chain.prices === "loading" || chain.prices === "unavailable") return true;
  return !!chain.updating;
}

export function combinePortfolio(solana: ChainSnapshot, starknet: ChainSnapshot, xlayer: ChainSnapshot = EMPTY_XLAYER): PortfolioTotals {
  const solanaUsd = chainMainnetUsd(solana);
  const starknetUsd = chainMainnetUsd(starknet);
  const xlayerUsd = xlayer.assets.length || xlayer.phase !== "ready" ? chainMainnetUsd(xlayer) : null;
  const parts = [solanaUsd, starknetUsd, xlayerUsd].filter((value): value is number => value != null);
  const xlayerCounts = xlayer !== EMPTY_XLAYER;
  return {
    totalUsd: parts.length ? parts.reduce((sum, value) => sum + value, 0) : null,
    solanaUsd,
    starknetUsd,
    xlayerUsd,
    partial: mainnetIncomplete(solana) || mainnetIncomplete(starknet) || (xlayerCounts && mainnetIncomplete(xlayer)),
    solana,
    starknet,
    xlayer,
  };
}

/** Priced holdings first, then other non-zero balances, then zero native tokens, then empty accounts. */
export function sortPortfolioAssets(assets: PortfolioAsset[]): PortfolioAsset[] {
  const group = (asset: PortfolioAsset) => {
    const zero = isZeroRaw(asset.raw);
    if (!zero && asset.usd != null && asset.usd > 0) return 0;
    if (!zero) return 1;
    if (asset.native) return 2;
    return 3;
  };
  return assets.slice().sort((a, b) => {
    const ga = group(a);
    const gb = group(b);
    if (ga !== gb) return ga - gb;
    if (ga === 0) {
      const delta = (b.usd ?? 0) - (a.usd ?? 0);
      if (delta !== 0) return delta;
    }
    if (ga === 2) {
      const ra = NATIVE_RANK[a.symbol] ?? 9;
      const rb = NATIVE_RANK[b.symbol] ?? 9;
      if (ra !== rb) return ra - rb;
    }
    const symbol = a.symbol.localeCompare(b.symbol);
    if (symbol !== 0) return symbol;
    return a.id.localeCompare(b.id);
  });
}

export function filterPortfolioAssets(assets: PortfolioAsset[], filter: PortfolioFilter): PortfolioAsset[] {
  if (filter === "all") return assets;
  return assets.filter((asset) => asset.chain === filter);
}

export function visibleAssets(solana: ChainSnapshot, starknet: ChainSnapshot, filter: PortfolioFilter, xlayer: ChainSnapshot = EMPTY_XLAYER): PortfolioAsset[] {
  const rows = [...displayAssets(solana), ...displayAssets(starknet), ...displayAssets(xlayer)];
  return sortPortfolioAssets(filterPortfolioAssets(rows, filter));
}

export type PillDetail = "loading" | "unavailable" | "testnet" | "error" | { usd: number };

function chainStillLoading(chain: ChainSnapshot): boolean {
  return chain.phase === "loading" || (chain.network === "mainnet" && chain.phase === "ready" && chain.prices === "loading");
}

export function chainPillDetail(chain: ChainSnapshot, usd: number | null): PillDetail {
  if (chainStillLoading(chain)) return "loading";
  if (chain.phase === "error") return "error";
  if (chain.network === "testnet") return "testnet";
  if (usd == null) return "unavailable";
  return { usd };
}

/** True while a chain that could change the total is still in flight and no dollar figure exists yet. */
export function portfolioWaiting(totals: PortfolioTotals): boolean {
  if (totals.totalUsd != null) return false;
  return chainStillLoading(totals.solana) || chainStillLoading(totals.starknet) || chainStillLoading(totals.xlayer);
}

/** Short line under the hero. Testnet exclusion is stated on its own; a failed chain does not blank the other. */
export function totalCaption(totals: PortfolioTotals): string | null {
  const solanaTest = totals.solana.network === "testnet";
  const starknetTest = totals.starknet.network === "testnet";
  if (solanaTest && starknetTest) return "Testnet balances stay off the mainnet total.";
  const solanaDown = totals.solana.phase === "error";
  const starknetDown = totals.starknet.phase === "error";
  if (solanaDown && starknetDown) return "Solana and Starknet couldn't be reached.";
  if (solanaDown && totals.starknetUsd != null) return withUnpriced("Solana couldn't be reached. Showing the Starknet balance.", totals);
  if (starknetDown && totals.solanaUsd != null) return withUnpriced("Starknet couldn't be reached. Showing the Solana balance.", totals);
  if (solanaDown) return "Solana couldn't be reached.";
  if (starknetDown) return "Starknet couldn't be reached.";
  if (totals.solana.prices === "unavailable" && totals.solana.network === "mainnet" && totals.solana.phase === "ready") return withUnpriced("Solana dollar prices are unavailable.", totals);
  if (totals.starknet.prices === "unavailable" && totals.starknet.network === "mainnet" && totals.starknet.phase === "ready") return withUnpriced("Starknet dollar prices are unavailable.", totals);
  if (totals.partial && totals.totalUsd != null) return withUnpriced("One network is still loading.", totals);
  if (solanaTest) return withUnpriced("Solana testnet is not included in this total.", totals);
  if (starknetTest) return withUnpriced("Starknet testnet is not included in this total.", totals);
  return unpricedCaption(unpricedHoldingCount(totals));
}

function withUnpriced(caption: string, totals: PortfolioTotals): string {
  const extra = unpricedCaption(unpricedHoldingCount(totals));
  return extra ? `${caption} ${extra}` : caption;
}

/** Non-zero mainnet Solana holdings whose dollar price never came back. Zero balances stay out. */
export function unpricedHoldingCount(totals: PortfolioTotals): number {
  const chain = totals.solana;
  if (chain.network !== "mainnet" || chain.phase !== "ready" || chain.prices !== "ready") return 0;
  let count = 0;
  for (const asset of chain.assets) {
    if (isZeroRaw(asset.raw) || asset.usd != null) continue;
    count += 1;
  }
  return count;
}

export function unpricedCaption(count: number): string | null {
  if (count <= 0) return null;
  return count === 1 ? "Excludes 1 unpriced token" : `Excludes ${count} unpriced tokens`;
}

/** Dollar line for an asset row. Unpriced non-zero holdings stay labeled instead of blank. */
export function holdingUsdLabel(asset: PortfolioAsset, chain: ChainSnapshot): string | null {
  if (asset.usd != null && Number.isFinite(asset.usd) && asset.usd > 0) return null;
  if (chain.network !== "mainnet" || chain.phase !== "ready" || chain.prices !== "ready") return null;
  if (isZeroRaw(asset.raw) || asset.usd != null) return null;
  return "Unpriced";
}

export interface SolanaHoldingInput {
  lamports: string;
  tokens: { mint: string; symbol: string; amount: string; decimals: number }[];
  /** Map of mint -> USD price. Wrapped SOL uses the wSOL mint. Ignored on testnet. */
  prices: Record<string, number> | null;
  network: ChainNetwork;
  wsol: string;
}

/** SOL is always listed, including a zero balance. NFTs (0 decimals) stay out of this list. */
export function solanaHoldings(input: SolanaHoldingInput): PortfolioAsset[] {
  const quote = (mint: string) => (input.network === "mainnet" && input.prices ? input.prices[mint] : undefined);
  const sol: PortfolioAsset = {
    id: "solana:SOL",
    chain: "solana",
    symbol: "SOL",
    raw: input.lamports || "0",
    decimals: 9,
    native: true,
    address: input.wsol,
    usd: tokenUsd(input.lamports || "0", 9, quote(input.wsol)),
  };
  const tokens = input.tokens.filter((token) => token.decimals > 0).map((token): PortfolioAsset => ({
    id: `solana:${token.mint}`,
    chain: "solana",
    symbol: token.symbol || "Token",
    raw: token.amount || "0",
    decimals: token.decimals,
    native: false,
    address: token.mint,
    usd: tokenUsd(token.amount || "0", token.decimals, quote(token.mint)),
  }));
  return [sol, ...tokens];
}

export interface StarknetHoldingInput {
  strk: string;
  eth: string;
  strkAddress: string;
  ethAddress: string;
  /** Per-token USD prices. Ignored on testnet. */
  prices: { STRK?: number; ETH?: number } | null;
  network: ChainNetwork;
  others?: { token: string; symbol: string; balance: string; decimals: number; usd?: number; verified?: boolean; watched?: boolean; name?: string }[];
}

/** STRK and ETH always stay in the list. Unverified airdrops that the user did not add are left out. */
export function starknetHoldings(input: StarknetHoldingInput): PortfolioAsset[] {
  const live = input.network === "mainnet";
  const core = (symbol: "STRK" | "ETH", raw: string, address: string): PortfolioAsset => ({
    id: `starknet:${symbol}`,
    chain: "starknet",
    symbol,
    raw: raw || "0",
    decimals: 18,
    native: true,
    address,
    usd: live ? tokenUsd(raw || "0", 18, input.prices?.[symbol]) : null,
  });
  const others = (input.others ?? []).filter((token) => token.verified !== false || token.watched).map((token): PortfolioAsset => ({
    id: `starknet:${token.token}`,
    chain: "starknet",
    symbol: token.symbol || "Token",
    raw: token.balance || "0",
    decimals: token.decimals,
    native: false,
    address: token.token,
    note: token.name,
    usd: live ? tokenUsd(token.balance || "0", token.decimals, token.verified === false ? undefined : token.usd) : null,
  }));
  return [core("STRK", input.strk, input.strkAddress), core("ETH", input.eth, input.ethAddress), ...others];
}

export function xlayerHoldings(input: {
  okb: string;
  tokens: { address: string; symbol: string; balance: string; decimals: number; usd?: number; native?: boolean }[];
}): PortfolioAsset[] {
  return input.tokens.filter((token) => token.decimals > 0).map((token): PortfolioAsset => ({
    id: `xlayer:${token.native ? "OKB" : token.address.toLowerCase()}`,
    chain: "xlayer",
    symbol: token.symbol || "Token",
    raw: token.balance || "0",
    decimals: token.decimals,
    native: !!token.native,
    address: token.address,
    usd: tokenUsd(token.balance || "0", token.decimals, token.usd),
    unitUsd: token.usd ?? null,
  }));
}
