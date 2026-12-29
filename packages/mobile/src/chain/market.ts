import { WSOL } from "../../../extension/src/shared/solana-net";
import { USDC_MINT, USDT_MINT } from "../../../extension/src/shared/solana-swap";
import { AETHER_MINT } from "../../../relayer/src/tiers";
import { searchSolanaTokens } from "./token-meta";

export type MarketCategory = "Trending" | "Majors" | "DeFi" | "Memes";

export const MARKET_CATEGORIES: MarketCategory[] = ["Trending", "Majors", "DeFi", "Memes"];

export interface MarketToken {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  logo?: string;
  price: number | null;
  change24h: number | null;
  volume24h: number | null;
  marketCap: number | null;
}

const FETCH_MS = 8_000;
const JUPITER = "https://lite-api.jup.ag";

const MAJORS: { mint: string; symbol: string; name: string; decimals: number }[] = [
  { mint: WSOL, symbol: "SOL", name: "Solana", decimals: 9 },
  { mint: USDC_MINT, symbol: "USDC", name: "USD Coin", decimals: 6 },
  { mint: USDT_MINT, symbol: "USDT", name: "Tether", decimals: 6 },
  { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", name: "Jupiter", decimals: 6 },
  { mint: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL", symbol: "JTO", name: "Jito", decimals: 9 },
  { mint: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3", symbol: "PYTH", name: "Pyth Network", decimals: 6 },
  { mint: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R", symbol: "RAY", name: "Raydium", decimals: 6 },
  { mint: "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE", symbol: "ORCA", name: "Orca", decimals: 6 },
  { mint: AETHER_MINT, symbol: "$AETHER", name: "Aetherbase", decimals: 6 },
];

interface JupiterTokenRow {
  id?: string;
  symbol?: string;
  name?: string;
  decimals?: number;
  icon?: string;
  usdPrice?: number;
  mcap?: number;
  tags?: string[];
  stats24h?: { priceChange?: number; buyVolume?: number; sellVolume?: number };
}

async function fetchJson(url: string): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_MS);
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

function num(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : typeof value === "number" ? value : NaN;
  return Number.isFinite(n) ? n : null;
}

function volumeOf(row: JupiterTokenRow): number | null {
  const buy = num(row.stats24h?.buyVolume) ?? 0;
  const sell = num(row.stats24h?.sellVolume) ?? 0;
  const total = buy + sell;
  return total > 0 ? total : null;
}

export function marketTokenFromJupiter(row: JupiterTokenRow): MarketToken | null {
  if (!row.id || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(row.id)) return null;
  const decimals = Number(row.decimals);
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  const symbol = (row.symbol || row.id.slice(0, 4)).slice(0, 16);
  const logo = typeof row.icon === "string" && row.icon.startsWith("https://") ? row.icon : undefined;
  return {
    mint: row.id === WSOL ? "SOL" : row.id,
    symbol,
    name: (row.name || symbol).slice(0, 40),
    decimals,
    logo,
    price: num(row.usdPrice),
    change24h: num(row.stats24h?.priceChange),
    volume24h: volumeOf(row),
    marketCap: num(row.mcap),
  };
}

function asTokenList(body: unknown): MarketToken[] {
  if (!Array.isArray(body)) return [];
  const out: MarketToken[] = [];
  const seen = new Set<string>();
  for (const row of body as JupiterTokenRow[]) {
    const token = marketTokenFromJupiter(row);
    if (!token || seen.has(token.mint)) continue;
    seen.add(token.mint);
    out.push(token);
  }
  return out;
}

async function jupiterList(path: string): Promise<MarketToken[]> {
  return asTokenList(await fetchJson(`${JUPITER}${path}`));
}

async function dexBoosted(): Promise<MarketToken[]> {
  const body = (await fetchJson("https://api.dexscreener.com/token-boosts/top/v1")) as
    | { chainId?: string; tokenAddress?: string; icon?: string; description?: string }[]
    | null;
  if (!Array.isArray(body)) return [];
  const mints = body.filter((row) => row.chainId === "solana" && row.tokenAddress).map((row) => row.tokenAddress!);
  if (!mints.length) return [];
  const pairs = (await fetchJson(`https://api.dexscreener.com/tokens/v1/solana/${mints.slice(0, 20).join(",")}`)) as
    | {
        baseToken?: { address?: string; name?: string; symbol?: string };
        info?: { imageUrl?: string };
        priceUsd?: string;
        priceChange?: { h24?: number };
        volume?: { h24?: number };
        marketCap?: number;
        fdv?: number;
      }[]
    | null;
  if (!Array.isArray(pairs)) return [];
  const out: MarketToken[] = [];
  const seen = new Set<string>();
  for (const pair of pairs) {
    const mint = pair.baseToken?.address;
    if (!mint || seen.has(mint) || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) continue;
    seen.add(mint);
    out.push({
      mint: mint === WSOL ? "SOL" : mint,
      symbol: (pair.baseToken?.symbol || mint.slice(0, 4)).slice(0, 16),
      name: (pair.baseToken?.name || pair.baseToken?.symbol || mint.slice(0, 4)).slice(0, 40),
      decimals: mint === WSOL ? 9 : 6,
      logo: pair.info?.imageUrl?.startsWith("https://") ? pair.info.imageUrl : undefined,
      price: num(pair.priceUsd),
      change24h: num(pair.priceChange?.h24),
      volume24h: num(pair.volume?.h24),
      marketCap: num(pair.marketCap) ?? num(pair.fdv),
    });
  }
  return out;
}

async function geckoMajors(): Promise<MarketToken[]> {
  const body = (await fetchJson(
    "https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=20&page=1&sparkline=false&price_change_percentage=24h",
  )) as
    | { id?: string; symbol?: string; name?: string; image?: string; current_price?: number; price_change_percentage_24h?: number; total_volume?: number; market_cap?: number }[]
    | null;
  if (!Array.isArray(body)) return [];
  const bySymbol = new Map(MAJORS.map((row) => [row.symbol.toLowerCase().replace("$", ""), row]));
  const out: MarketToken[] = [];
  for (const row of body) {
    const mapped = bySymbol.get((row.symbol || "").toLowerCase());
    if (!mapped) continue;
    out.push({
      mint: mapped.mint === WSOL ? "SOL" : mapped.mint,
      symbol: mapped.symbol,
      name: row.name || mapped.name,
      decimals: mapped.decimals,
      logo: typeof row.image === "string" && row.image.startsWith("https://") ? row.image : undefined,
      price: num(row.current_price),
      change24h: num(row.price_change_percentage_24h),
      volume24h: num(row.total_volume),
      marketCap: num(row.market_cap),
    });
  }
  return out;
}

async function pricedMajors(): Promise<MarketToken[]> {
  const ids = MAJORS.map((row) => row.mint).join(",");
  const prices = (await fetchJson(`${JUPITER}/price/v3?ids=${encodeURIComponent(ids)}`)) as Record<
    string,
    { usdPrice?: number; priceChange24h?: number }
  > | null;
  const listed = await jupiterList(`/tokens/v2/search?query=${encodeURIComponent("SOL")}`);
  const byMint = new Map(listed.map((row) => [row.mint === "SOL" ? WSOL : row.mint, row]));
  return MAJORS.map((row) => {
    const live = byMint.get(row.mint);
    const quote = prices?.[row.mint];
    return {
      mint: row.mint === WSOL ? "SOL" : row.mint,
      symbol: row.symbol,
      name: row.name,
      decimals: row.decimals,
      logo: live?.logo,
      price: num(quote?.usdPrice) ?? live?.price ?? null,
      change24h: num(quote?.priceChange24h) ?? live?.change24h ?? null,
      volume24h: live?.volume24h ?? null,
      marketCap: live?.marketCap ?? null,
    };
  });
}

function tagged(rows: MarketToken[], source: JupiterTokenRow[], tag: string): MarketToken[] {
  const allowed = new Set(
    source.filter((row) => (row.tags ?? []).includes(tag) && row.id).map((row) => (row.id === WSOL ? "SOL" : row.id!)),
  );
  const hit = rows.filter((row) => allowed.has(row.mint) || allowed.has(row.mint === "SOL" ? WSOL : row.mint));
  return hit.length ? hit : rows;
}

export async function loadMarket(category: MarketCategory): Promise<MarketToken[]> {
  if (category === "Trending") {
    const trending = await jupiterList("/tokens/v2/toptrending/24h?limit=40");
    if (trending.length) return trending;
    const traded = await jupiterList("/tokens/v2/toptraded/24h?limit=40");
    if (traded.length) return traded;
    return dexBoosted();
  }
  if (category === "Majors") {
    const verified = await fetchJson(`${JUPITER}/tokens/v2/tag?query=verified`);
    const rows = asTokenList(verified);
    const majors = tagged(rows, Array.isArray(verified) ? (verified as JupiterTokenRow[]) : [], "major");
    if (majors.length >= 3) return majors.slice(0, 40);
    const priced = await pricedMajors();
    if (priced.some((row) => row.price != null)) return priced;
    return geckoMajors();
  }
  if (category === "DeFi") {
    const verified = await fetchJson(`${JUPITER}/tokens/v2/tag?query=verified`);
    const rows = asTokenList(verified);
    const defi = tagged(rows, Array.isArray(verified) ? (verified as JupiterTokenRow[]) : [], "defi")
      .slice()
      .sort((a, b) => (b.volume24h ?? 0) - (a.volume24h ?? 0));
    if (defi.length) return defi.slice(0, 40);
    return (await pricedMajors()).filter((row) => ["JUP", "RAY", "ORCA", "JTO", "PYTH"].includes(row.symbol));
  }
  const verified = await fetchJson(`${JUPITER}/tokens/v2/tag?query=verified`);
  const rows = asTokenList(verified);
  const memes = tagged(rows, Array.isArray(verified) ? (verified as JupiterTokenRow[]) : [], "meme")
    .slice()
    .sort((a, b) => (b.volume24h ?? 0) - (a.volume24h ?? 0));
  if (memes.length) return memes.slice(0, 40);
  const boosted = await dexBoosted();
  if (boosted.length) return boosted;
  return jupiterList("/tokens/v2/toptrending/24h?limit=40");
}

export async function searchMarket(query: string): Promise<MarketToken[]> {
  const needle = query.trim();
  if (!needle) return [];
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(needle)) {
    const hits = await searchSolanaTokens(needle);
    const listed = await jupiterList(`/tokens/v2/search?query=${encodeURIComponent(needle)}`);
    if (listed.length) return listed;
    return hits.map((hit) => ({
      mint: hit.mint,
      symbol: hit.symbol,
      name: hit.name,
      decimals: hit.decimals,
      logo: hit.logo,
      price: null,
      change24h: null,
      volume24h: null,
      marketCap: null,
    }));
  }
  const listed = await jupiterList(`/tokens/v2/search?query=${encodeURIComponent(needle.slice(0, 64))}`);
  if (listed.length) return listed;
  const hits = await searchSolanaTokens(needle);
  return hits.map((hit) => ({
    mint: hit.mint,
    symbol: hit.symbol,
    name: hit.name,
    decimals: hit.decimals,
    logo: hit.logo,
    price: null,
    change24h: null,
    volume24h: null,
    marketCap: null,
  }));
}

export function marketRowToToken(row: MarketToken): { mint: string; amount: string; decimals: number; symbol: string; name: string } {
  return { mint: row.mint, amount: "0", decimals: row.decimals, symbol: row.symbol, name: row.name };
}
