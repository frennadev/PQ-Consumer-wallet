/** Price history and numbers for coins on every network but Solana, from the same public sources as Solana's. */
import { WOKB } from "../../../extension/src/shared/xlayer-net";
import { bare, infoOf, networkOf, type SideNetwork } from "./networks";
import type { MarketToken } from "./market";
import { EVM, EVM_COINS, geckoIdOf, geckoRows, type EvmNetwork } from "./evm-coins";
import { STARKNET_COINS, starknetId } from "./starknet";
import { XLAYER_COINS } from "./xlayer";
import { fetchChartJson, sampleChartPoints, type ChartPoint, type ChartRange, type TokenMarket } from "./token-meta";

const COINS: Record<string, string> = { "xlayer:okb": "okb", [`xlayer:${WOKB.toLowerCase()}`]: "okb", "starknet:STRK": "starknet", "starknet:ETH": "ethereum" };
const coinIdOf = (mint: string) => COINS[mint] ?? geckoIdOf(mint);
const POOLS = "https://api.geckoterminal.com/api/v2/networks";
const CHAINS: Record<SideNetwork, string> = { ethereum: EVM.ethereum.pools, base: EVM.base.pools, xlayer: "x-layer", starknet: "starknet-alpha" };
const chainOf = (mint: string) => CHAINS[networkOf(mint) as SideNetwork];
const addressOf = (mint: string) => (networkOf(mint) === "starknet" ? `0x${bare(mint).slice(2).padStart(64, "0")}` : bare(mint));
const DAYS: Record<ChartRange, string> = { "1H": "1", "1D": "1", "1W": "7", "1M": "30", "1Y": "365" };
const CANDLES: Record<ChartRange, string> = { "1H": "minute?aggregate=1&limit=60", "1D": "minute?aggregate=15&limit=96", "1W": "hour?aggregate=4&limit=42", "1M": "hour?aggregate=12&limit=60", "1Y": "day?aggregate=1&limit=365" };
const num = (value: unknown) => { const n = value == null || value === "" ? NaN : Number(value); return Number.isFinite(n) ? n : null; };

export async function sideChart(mint: string, range: ChartRange): Promise<ChartPoint[]> {
  const coin = coinIdOf(mint);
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
  const listed = geckoIdOf(mint) ? await geckoRows().then((rows) => rows.get(geckoIdOf(mint)!)).catch(() => undefined) : undefined;
  if (listed) return { ...none, price: listed.price, change24h: listed.change, marketCap: listed.marketCap, volume24h: listed.volume, high24h: listed.high, low24h: listed.low };
  const coin = coinIdOf(mint);
  if (coin) {
    const body = (await fetchChartJson(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${coin}`)) as Record<string, unknown>[] | null;
    const row = Array.isArray(body) ? body[0] : null;
    return row ? { ...none, price: num(row.current_price), change24h: num(row.price_change_percentage_24h), marketCap: num(row.market_cap), volume24h: num(row.total_volume), high24h: num(row.high_24h), low24h: num(row.low_24h) } : none;
  }
  const body = (await fetchChartJson(`${POOLS}/${chainOf(mint)}/tokens/${addressOf(mint)}`)) as { data?: { attributes?: { price_usd?: string; market_cap_usd?: string; fdv_usd?: string; volume_usd?: { h24?: string }; total_reserve_in_usd?: string } } } | null;
  const row = body?.data?.attributes;
  return row ? { ...none, price: num(row.price_usd), marketCap: num(row.market_cap_usd) ?? num(row.fdv_usd), volume24h: num(row.volume_usd?.h24), liquidity: num(row.total_reserve_in_usd) } : none;
}

/** Less than this to trade against and the price is not one anybody can get. */
const REAL_USD = 50_000;
const safeLogo = (url: unknown) => (typeof url === "string" && /^https:\/\/\S+$/.test(url) && !/missing/.test(url) ? url : undefined);

/** The coins worth showing on one network: its own coin, then the biggest. Throws when the prices cannot be read. */
export async function sideList(network: SideNetwork): Promise<MarketToken[]> {
  const own = infoOf(network).coin;
  return (network === "xlayer" ? await xlayerList() : network === "starknet" ? await starknetList() : await evmList(network)).sort((a, b) => Number(b.mint === own) - Number(a.mint === own) || (b.marketCap ?? 0) - (a.marketCap ?? 0));
}

async function evmList(network: EvmNetwork): Promise<MarketToken[]> {
  const listed = await geckoRows();
  const rows = EVM_COINS[network].flatMap(({ gecko, ...coin }): MarketToken[] => {
    const row = listed.get(gecko);
    // Wrapped ETH is the same money under another name.
    if (!row?.price || coin.symbol === "WETH") return [];
    return [{ mint: coin.mint, symbol: coin.symbol, name: coin.name, decimals: coin.decimals, logo: coin.logo ?? row.logo, price: row.price, change24h: row.change, volume24h: row.volume, marketCap: row.marketCap }];
  });
  if (!rows.length) throw new Error("no prices");
  return rows;
}

async function xlayerList(): Promise<MarketToken[]> {
  const coins = XLAYER_COINS.filter((row) => row.mint !== "xlayer:okb" && row.mint !== `xlayer:${WOKB.toLowerCase()}`);
  const [okb, body] = await Promise.all([
    sideMarket("xlayer:okb").catch(() => null),
    fetchChartJson(`${POOLS}/x-layer/tokens/multi/${coins.map((row) => bare(row.mint)).join(",")}`) as Promise<{ data?: { attributes?: { address?: string; price_usd?: string; image_url?: string; market_cap_usd?: string; volume_usd?: { h24?: string }; total_reserve_in_usd?: string } }[] } | null>,
  ]);
  const found = new Map((body?.data ?? []).map((row) => [`xlayer:${row.attributes?.address?.toLowerCase()}`, row.attributes!]));
  const rows = coins.flatMap((coin): MarketToken[] => {
    const row = found.get(coin.mint);
    const price = num(row?.price_usd);
    if (!row || !price || (num(row.total_reserve_in_usd) ?? 0) < REAL_USD) return [];
    return [{ mint: coin.mint, symbol: coin.symbol, name: coin.name, decimals: coin.decimals, logo: safeLogo(row.image_url), price, change24h: null, volume24h: num(row.volume_usd?.h24), marketCap: num(row.market_cap_usd) }];
  });
  const own = XLAYER_COINS[0]!;
  if (okb?.price) rows.push({ mint: own.mint, symbol: own.symbol, name: own.name, decimals: own.decimals, logo: own.logo, price: okb.price, change24h: okb.change24h, volume24h: okb.volume24h, marketCap: okb.marketCap });
  if (!rows.length) throw new Error("no prices");
  return rows;
}

async function starknetList(): Promise<MarketToken[]> {
  const body = (await fetchChartJson("https://starknet.impulse.avnu.fi/v1/tokens?page=0&size=40")) as { address?: string; symbol?: string; name?: string; decimals?: number; logoUri?: string; verified?: boolean; market?: { currentPrice?: number; marketCap?: number; starknetTvl?: number; starknetVolume24h?: number; priceChangePercentage24h?: number } }[] | null;
  const rows = (Array.isArray(body) ? body : []).flatMap((row): MarketToken[] => {
    const price = num(row.market?.currentPrice);
    if (!row.verified || !row.address || !row.symbol || typeof row.decimals !== "number" || !price || (num(row.market?.starknetTvl) ?? 0) < REAL_USD || /legacy/i.test(row.symbol)) return [];
    const mint = starknetId(row.address);
    return [{ mint, symbol: row.symbol, name: row.name || row.symbol, decimals: row.decimals, logo: STARKNET_COINS.find((coin) => coin.mint === mint)?.logo ?? safeLogo(row.logoUri), price, change24h: num(row.market?.priceChangePercentage24h), volume24h: num(row.market?.starknetVolume24h), marketCap: num(row.market?.marketCap) }];
  });
  if (!rows.length) throw new Error("no prices");
  return rows;
}
