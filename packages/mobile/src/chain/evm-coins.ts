/** Ethereum and Base: where they live, what to list there, and what it costs. Every address was read on-chain. */
import type { TokenHit } from "./token-meta";

export type EvmNetwork = "ethereum" | "base";

export interface EvmChain {
  id: EvmNetwork;
  label: string;
  chainId: number;
  /** In order. The third is a backup that takes only three reads at a time. */
  rpcs: [string, string, string];
  /** Uniswap V3: SwapRouter02 and QuoterV2. */
  router: string;
  quoter: string;
  weth: string;
  /** Where dollar coins trade. Some have next to nothing against ETH. */
  usdc: string;
  /** GeckoTerminal's name for it. */
  pools: string;
  /** Base also charges for the space a transaction takes on Ethereum. */
  l1Oracle?: string;
  /** The least worth tipping, in wei per gas, so a quiet network's suggestion of nothing still gets in. */
  minTip: bigint;
}

export const EVM: Record<EvmNetwork, EvmChain> = {
  ethereum: {
    id: "ethereum", label: "Ethereum", chainId: 1, pools: "eth", minTip: 10_000_000n,
    rpcs: ["https://ethereum-rpc.publicnode.com", "https://rpc.mevblocker.io", "https://eth.drpc.org"],
    router: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45", quoter: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e",
    weth: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
  },
  base: {
    id: "base", label: "Base", chainId: 8453, pools: "base", minTip: 1_000_000n,
    rpcs: ["https://mainnet.base.org", "https://base-rpc.publicnode.com", "https://base.drpc.org"],
    router: "0x2626664c2603336E57B271c5C0b26F421741e481", quoter: "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a",
    weth: "0x4200000000000000000000000000000000000006", usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", l1Oracle: "0x420000000000000000000000000000000000000F",
  },
};

/** `gecko` is the coin's name at CoinGecko, which one request prices on both networks. */
export interface EvmCoin extends TokenHit { gecko: string }

const row = (network: EvmNetwork) => (address: string, symbol: string, name: string, decimals: number, gecko: string): EvmCoin => ({ mint: `${network}:${address.toLowerCase()}`, symbol, name, decimals, gecko });
const eth = row("ethereum");
const base = row("base");
const ETH_LOGO = "https://coin-images.coingecko.com/coins/images/279/large/ethereum.png";
const native = (network: EvmNetwork): EvmCoin => ({ mint: `${network}:eth`, symbol: "ETH", name: "Ether", decimals: 18, gecko: "ethereum", logo: ETH_LOGO });

/** The network's own coin is always first. */
export const EVM_COINS: Record<EvmNetwork, EvmCoin[]> = {
  ethereum: [
    native("ethereum"),
    eth("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", "USDC", "USD Coin", 6, "usd-coin"),
    eth("0xdAC17F958D2ee523a2206206994597C13D831ec7", "USDT", "Tether", 6, "tether"),
    eth("0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", "WETH", "Wrapped Ether", 18, "weth"),
    eth("0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599", "WBTC", "Wrapped Bitcoin", 8, "wrapped-bitcoin"),
    eth("0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf", "cbBTC", "Coinbase Bitcoin", 8, "coinbase-wrapped-btc"),
    eth("0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0", "wstETH", "Lido Staked Ether", 18, "wrapped-steth"),
    eth("0x6B175474E89094C44Da98b954EedeAC495271d0F", "DAI", "Dai", 18, "dai"),
    eth("0x6c3ea9036406852006290770BEdFcAbA0e23A0e8", "PYUSD", "PayPal USD", 6, "paypal-usd"),
    eth("0x514910771AF9Ca656af840dff83E8264EcF986CA", "LINK", "Chainlink", 18, "chainlink"),
    eth("0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984", "UNI", "Uniswap", 18, "uniswap"),
    eth("0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9", "AAVE", "Aave", 18, "aave"),
  ],
  base: [
    native("base"),
    base("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "USDC", "USD Coin", 6, "usd-coin"),
    base("0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", "USDT", "Tether", 6, "tether"),
    base("0x4200000000000000000000000000000000000006", "WETH", "Wrapped Ether", 18, "weth"),
    base("0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf", "cbBTC", "Coinbase Bitcoin", 8, "coinbase-wrapped-btc"),
    base("0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22", "cbETH", "Coinbase Staked Ether", 18, "coinbase-wrapped-staked-eth"),
    base("0xc1CBa3fCea344f92D9239c08C0568f6F2F0ee452", "wstETH", "Lido Staked Ether", 18, "wrapped-steth"),
    base("0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb", "DAI", "Dai", 18, "dai"),
    base("0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42", "EURC", "Euro Coin", 6, "euro-coin"),
    base("0x940181a94A35A4569E4529A3CDfB74e38FD98631", "AERO", "Aerodrome", 18, "aerodrome-finance"),
  ],
};

export const geckoIdOf = (mint: string) => [...EVM_COINS.ethereum, ...EVM_COINS.base].find((coin) => coin.mint === mint)?.gecko;

export interface GeckoRow { price: number | null; change: number | null; marketCap: number | null; volume: number | null; high: number | null; low: number | null; logo?: string }
const num = (value: unknown) => { const n = value == null || value === "" ? NaN : Number(value); return Number.isFinite(n) ? n : null; };
const IDS = [...new Set([...EVM_COINS.ethereum, ...EVM_COINS.base].map((coin) => coin.gecko))].join(",");
const FRESH_MS = 30_000;
let last: { at: number; rows: Promise<Map<string, GeckoRow>> } | null = null;

/** Every listed coin in one request, shared by both networks and the market. Throws when it cannot be read. */
export function geckoRows(): Promise<Map<string, GeckoRow>> {
  if (last && Date.now() - last.at < FRESH_MS) return last.rows;
  const rows = (async () => {
    const res = await fetch(`https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${IDS}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(9_000) });
    const body = res.ok ? ((await res.json()) as Record<string, unknown>[]) : null;
    if (!Array.isArray(body) || !body.length) throw new Error("no prices");
    return new Map(body.map((item) => [String(item.id), {
      price: num(item.current_price), change: num(item.price_change_percentage_24h), marketCap: num(item.market_cap), volume: num(item.total_volume), high: num(item.high_24h), low: num(item.low_24h),
      ...(typeof item.image === "string" && /^https:\/\/\S+$/.test(item.image) ? { logo: item.image } : {}),
    }]));
  })();
  last = { at: Date.now(), rows };
  rows.catch(() => { last = null; });
  return rows;
}
export const forgetGeckoRows = () => { last = null; };
