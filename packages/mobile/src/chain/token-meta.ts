import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM, WSOL } from "../../../extension/src/shared/solana-net";
import { AETHER_MINT } from "../../../relayer/src/tiers";
import { clusterMeta } from "./config";
import { rpc } from "./rpc";
import { nameFor, symbolFor } from "./tokens";

export interface TokenHit {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  logo?: string;
}

const KNOWN_LOGOS: Record<string, string> = {
  SOL: "https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/So11111111111111111111111111111111111111112/logo.png",
  USDC: "https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/logo.png",
  USDT: "https://static.datapi.jup.ag/token-icons/36574a5ee2cd469e059d070180985e59fbd57c82a54ea95763fab39973174100.webp",
  $AETHER: "https://static.datapi.jup.ag/token-icons/259ee657c0b9064c92d22524a5ce58abb4abc59ce68b26a661d0a9d41fed9c8d.webp",
};

const logoCache = new Map<string, string>();

export function knownLogo(symbol: string, mint?: string): string | undefined {
  if (mint && logoCache.get(mint)) return logoCache.get(mint);
  if (mint === WSOL) return KNOWN_LOGOS.SOL;
  if (mint === AETHER_MINT) return KNOWN_LOGOS.$AETHER;
  const key = symbol.trim().toUpperCase();
  if (key === "$AETHER" || key === "AETHER") return KNOWN_LOGOS.$AETHER;
  return KNOWN_LOGOS[key];
}

export function rememberLogo(mint: string, logo?: string) {
  if (logo && logo.startsWith("https://")) logoCache.set(mint, logo);
}

export async function searchSolanaTokens(query: string): Promise<TokenHit[]> {
  const needle = query.trim().slice(0, 64);
  if (!needle) return [];
  const base = clusterMeta().jupiter;
  if (!base) return [];
  try {
    const res = await fetch(`${base}/tokens/v2/search?query=${encodeURIComponent(needle)}`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return [];
    const list = (await res.json()) as { id?: string; symbol?: string; name?: string; decimals?: number; icon?: string }[];
    if (!Array.isArray(list)) return [];
    const out: TokenHit[] = [];
    for (const row of list) {
      if (!row.id || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(row.id)) continue;
      const decimals = Number(row.decimals);
      if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) continue;
      const symbol = (row.symbol || row.id.slice(0, 4)).slice(0, 16);
      const name = (row.name || symbol).slice(0, 40);
      const logo = typeof row.icon === "string" && row.icon.startsWith("https://") ? row.icon : undefined;
      rememberLogo(row.id, logo);
      out.push({ mint: row.id, symbol, name, decimals, logo });
      if (out.length >= 20) break;
    }
    return out;
  } catch {
    return [];
  }
}

export async function lookupMint(mint: string): Promise<TokenHit> {
  if (mint === "SOL" || mint === WSOL) return { mint: "SOL", symbol: "SOL", name: "Solana", decimals: 9, logo: knownLogo("SOL") };
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) throw new Error("That is not a token address.");
  const info = await rpc<{ value: { owner?: string; data?: [string, string] } | null }>("getAccountInfo", [mint, { encoding: "base64" }]);
  const owner = info.value?.owner ?? "";
  if (owner !== TOKEN_PROGRAM && owner !== TOKEN_2022_PROGRAM) throw new Error("That account is not a token on Solana.");
  const raw = Uint8Array.from(atob(info.value?.data?.[0] ?? ""), (ch) => ch.charCodeAt(0));
  if (raw.length < 45) throw new Error("That token could not be read.");
  const decimals = raw[44] ?? 0;
  let symbol = symbolFor(mint);
  let name = nameFor(mint);
  let logo: string | undefined;
  try {
    const hits = await searchSolanaTokens(mint);
    const hit = hits.find((row) => row.mint === mint);
    if (hit?.symbol) symbol = hit.symbol;
    if (hit?.name) name = hit.name;
    logo = hit?.logo;
  } catch {
    /* the short symbol is enough */
  }
  return { mint, symbol, name, decimals, logo };
}

const CHART_TIMEOUT_MS = 8_000;

export async function fetchChartJson(url: string): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CHART_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { Accept: "application/json" }, signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function sampleChartPrices(prices: number[], count = 48): number[] {
  const clean = prices.filter((n) => Number.isFinite(n) && n > 0);
  if (clean.length <= count) return clean;
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const idx = Math.round((i / (count - 1)) * (clean.length - 1));
    out.push(clean[idx]!);
  }
  return out;
}

export type ChartRange = "1H" | "1D" | "1W" | "1M" | "1Y";

export interface ChartPoint {
  t: number;
  p: number;
}

export interface TokenMarket {
  price: number | null;
  change24h: number | null;
  marketCap: number | null;
  volume24h: number | null;
  high24h: number | null;
  low24h: number | null;
  liquidity: number | null;
}

function daysFor(range: ChartRange): string {
  if (range === "1H" || range === "1D") return "1";
  if (range === "1W") return "7";
  if (range === "1M") return "30";
  return "365";
}

function coingeckoChartUrl(mint: string, range: ChartRange = "1D"): string {
  const days = daysFor(range);
  if (mint === WSOL) return `https://api.coingecko.com/api/v3/coins/solana/market_chart?vs_currency=usd&days=${days}`;
  return `https://api.coingecko.com/api/v3/coins/solana/contract/${mint}/market_chart?vs_currency=usd&days=${days}`;
}

export function sampleChartPoints(points: ChartPoint[], count = 48): ChartPoint[] {
  const clean = points.filter((row) => Number.isFinite(row.p) && row.p > 0 && Number.isFinite(row.t));
  if (clean.length <= count) return clean;
  const out: ChartPoint[] = [];
  for (let i = 0; i < count; i++) {
    const idx = Math.round((i / (count - 1)) * (clean.length - 1));
    out.push(clean[idx]!);
  }
  return out;
}

async function coingeckoSeries(mint: string, range: ChartRange): Promise<ChartPoint[]> {
  const body = (await fetchChartJson(coingeckoChartUrl(mint, range))) as { prices?: [number, number][] } | null;
  let points = (body?.prices ?? []).map((row) => ({ t: Number(row[0]), p: Number(row[1]) }));
  if (range === "1H") {
    const cut = Date.now() - 60 * 60 * 1000;
    const hour = points.filter((row) => row.t >= cut);
    if (hour.length > 1) points = hour;
  }
  return sampleChartPoints(points);
}

async function coingeckoChart(mint: string): Promise<number[]> {
  const series = await coingeckoSeries(mint, "1D");
  return sampleChartPrices(series.map((row) => row.p));
}

function sparkFromChange(price: number, changes: Array<number | null | undefined>): number[] {
  if (!Number.isFinite(price) || price <= 0) return [];
  const points = changes
    .map((pct) => (typeof pct === "number" && Number.isFinite(pct) ? price / (1 + pct / 100) : null))
    .filter((n): n is number => n != null && n > 0);
  points.push(price);
  return points.length > 1 ? points : [];
}

async function dexSparkline(mint: string): Promise<number[]> {
  const body = (await fetchChartJson(`https://api.dexscreener.com/latest/dex/tokens/${mint}`)) as {
    pairs?: { priceUsd?: string; priceChange?: { m5?: number; h1?: number; h6?: number; h24?: number } }[];
  } | null;
  const pair = body?.pairs?.[0];
  const price = Number(pair?.priceUsd);
  return sparkFromChange(price, [pair?.priceChange?.h24, pair?.priceChange?.h6, pair?.priceChange?.h1, pair?.priceChange?.m5]);
}

async function jupiterSparkline(mint: string): Promise<number[]> {
  const body = (await fetchChartJson(`https://lite-api.jup.ag/price/v3?ids=${encodeURIComponent(mint)}`)) as Record<
    string,
    { usdPrice?: number; priceChange24h?: number }
  > | null;
  const row = body?.[mint];
  return sparkFromChange(Number(row?.usdPrice), [row?.priceChange24h]);
}

function sparkPoints(prices: number[]): ChartPoint[] {
  const now = Date.now();
  return prices.map((p, i) => ({ t: now - (prices.length - 1 - i) * 60_000, p }));
}

/** CoinGecko public market chart, then a DexScreener/Jupiter sparkline. Empty means no history. */
export async function tokenChart(mint: string): Promise<number[]> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return [];
  const history = await coingeckoChart(mint);
  if (history.length > 1) return history;
  const dex = await dexSparkline(mint);
  if (dex.length > 1) return dex;
  return jupiterSparkline(mint);
}

export async function tokenChartSeries(mint: string, range: ChartRange = "1D"): Promise<ChartPoint[]> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return [];
  const history = await coingeckoSeries(mint, range);
  if (history.length > 1) return history;
  const dex = await dexSparkline(mint);
  if (dex.length > 1) return sparkPoints(dex);
  return sparkPoints(await jupiterSparkline(mint));
}

function num(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : typeof value === "number" ? value : NaN;
  return Number.isFinite(n) ? n : null;
}

export async function tokenMarket(mint: string): Promise<TokenMarket> {
  const empty: TokenMarket = { price: null, change24h: null, marketCap: null, volume24h: null, high24h: null, low24h: null, liquidity: null };
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return empty;
  const geckoUrl =
    mint === WSOL
      ? "https://api.coingecko.com/api/v3/coins/solana?localization=false&tickers=false&community_data=false&developer_data=false"
      : `https://api.coingecko.com/api/v3/coins/solana/contract/${mint}`;
  const gecko = (await fetchChartJson(geckoUrl)) as {
    market_data?: {
      current_price?: { usd?: number };
      price_change_percentage_24h?: number;
      market_cap?: { usd?: number };
      total_volume?: { usd?: number };
      high_24h?: { usd?: number };
      low_24h?: { usd?: number };
    };
  } | null;
  const md = gecko?.market_data;
  const fromGecko: TokenMarket = {
    price: num(md?.current_price?.usd),
    change24h: num(md?.price_change_percentage_24h),
    marketCap: num(md?.market_cap?.usd),
    volume24h: num(md?.total_volume?.usd),
    high24h: num(md?.high_24h?.usd),
    low24h: num(md?.low_24h?.usd),
    liquidity: null,
  };
  const dex = (await fetchChartJson(`https://api.dexscreener.com/latest/dex/tokens/${mint}`)) as {
    pairs?: {
      priceUsd?: string;
      marketCap?: number;
      fdv?: number;
      liquidity?: { usd?: number };
      volume?: { h24?: number };
      priceChange?: { h24?: number };
    }[];
  } | null;
  const pair = dex?.pairs?.[0];
  return {
    price: fromGecko.price ?? num(pair?.priceUsd),
    change24h: fromGecko.change24h ?? num(pair?.priceChange?.h24),
    marketCap: fromGecko.marketCap ?? num(pair?.marketCap) ?? num(pair?.fdv),
    volume24h: fromGecko.volume24h ?? num(pair?.volume?.h24),
    high24h: fromGecko.high24h,
    low24h: fromGecko.low24h,
    liquidity: num(pair?.liquidity?.usd),
  };
}

export async function logosFor(mints: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(
    mints.map(async (mint) => {
      const key = mint === "SOL" ? WSOL : mint;
      const cached = logoCache.get(key) || knownLogo(mint === "SOL" ? "SOL" : symbolFor(mint), key);
      if (cached) {
        out[mint] = cached;
        return;
      }
      const hits = await searchSolanaTokens(key);
      const hit = hits.find((row) => row.mint === key);
      if (hit?.logo) {
        rememberLogo(key, hit.logo);
        out[mint] = hit.logo;
      }
    }),
  );
  return out;
}
