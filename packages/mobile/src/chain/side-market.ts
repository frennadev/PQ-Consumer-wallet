/** Price history and numbers for coins on X Layer and Starknet, from the same public sources as Solana's. */
import { WOKB } from "../../../extension/src/shared/xlayer-net";
import { bare, networkOf } from "./networks";
import { fetchChartJson, sampleChartPoints, type ChartPoint, type ChartRange, type TokenMarket } from "./token-meta";

const COINS: Record<string, string> = { "xlayer:okb": "okb", [`xlayer:${WOKB.toLowerCase()}`]: "okb", "starknet:STRK": "starknet", "starknet:ETH": "ethereum" };
const POOLS = "https://api.geckoterminal.com/api/v2/networks";
const chainOf = (mint: string) => (networkOf(mint) === "xlayer" ? "x-layer" : "starknet-alpha");
const addressOf = (mint: string) => (networkOf(mint) === "starknet" ? `0x${bare(mint).slice(2).padStart(64, "0")}` : bare(mint));
const DAYS: Record<ChartRange, string> = { "1H": "1", "1D": "1", "1W": "7", "1M": "30", "1Y": "365" };
const CANDLES: Record<ChartRange, string> = { "1H": "minute?aggregate=1&limit=60", "1D": "minute?aggregate=15&limit=96", "1W": "hour?aggregate=4&limit=42", "1M": "hour?aggregate=12&limit=60", "1Y": "day?aggregate=1&limit=365" };
const num = (value: unknown) => { const n = value == null || value === "" ? NaN : Number(value); return Number.isFinite(n) ? n : null; };

export async function sideChart(mint: string, range: ChartRange): Promise<ChartPoint[]> {
  const coin = COINS[mint];
  if (coin) {
    const body = (await fetchChartJson(`https://api.coingecko.com/api/v3/coins/${coin}/market_chart?vs_currency=usd&days=${DAYS[range]}`)) as { prices?: [number, number][] } | null;
    const rows = (body?.prices ?? []).map(([t, p]) => ({ t, p }));
    const hour = range === "1H" ? rows.filter((row) => row.t >= Date.now() - 3_600_000) : [];
    return sampleChartPoints(hour.length > 1 ? hour : rows);
  }
  const address = addressOf(mint);
  const pools = (await fetchChartJson(`${POOLS}/${chainOf(mint)}/tokens/${address}/pools?page=1`)) as { data?: { attributes?: { address?: string } }[] } | null;
  const pool = pools?.data?.[0]?.attributes?.address;
  if (!pool) return [];
  const body = (await fetchChartJson(`${POOLS}/${chainOf(mint)}/pools/${pool}/ohlcv/${CANDLES[range]}&currency=usd&token=${address}`)) as { data?: { attributes?: { ohlcv_list?: number[][] } } } | null;
  return sampleChartPoints((body?.data?.attributes?.ohlcv_list ?? []).map((row) => ({ t: row[0]! * 1000, p: row[4]! })).reverse());
}

export async function sideMarket(mint: string): Promise<TokenMarket> {
  const none: TokenMarket = { price: null, change24h: null, marketCap: null, volume24h: null, high24h: null, low24h: null, liquidity: null };
  const coin = COINS[mint];
  if (coin) {
    const body = (await fetchChartJson(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${coin}`)) as Record<string, unknown>[] | null;
    const row = Array.isArray(body) ? body[0] : null;
    return row ? { ...none, price: num(row.current_price), change24h: num(row.price_change_percentage_24h), marketCap: num(row.market_cap), volume24h: num(row.total_volume), high24h: num(row.high_24h), low24h: num(row.low_24h) } : none;
  }
  const body = (await fetchChartJson(`${POOLS}/${chainOf(mint)}/tokens/${addressOf(mint)}`)) as { data?: { attributes?: { price_usd?: string; market_cap_usd?: string; fdv_usd?: string; volume_usd?: { h24?: string }; total_reserve_in_usd?: string } } } | null;
  const row = body?.data?.attributes;
  return row ? { ...none, price: num(row.price_usd), marketCap: num(row.market_cap_usd) ?? num(row.fdv_usd), volume24h: num(row.volume_usd?.h24), liquidity: num(row.total_reserve_in_usd) } : none;
}
