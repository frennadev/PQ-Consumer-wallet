// X Layer (OKX Ethereum L2). Public RPC URLs only. No API keys live here.
// Facts checked against https://web3.okx.com/onchainos/dev-docs/xlayer/developer/build-on-xlayer/network-information
// and a live eth_chainId on 30 Dec 2026: mainnet 0xc4 (196), testnet 0x7a0 (1952).

export const XLAYER_MAINNET_CHAIN_ID = 196;
export const XLAYER_TESTNET_CHAIN_ID = 1952;
export const XLAYER_TESTNET_CHAIN_ID_HEX = "0x7a0";
/** Local test builds set PQ_XLAYER_TESTNET=1. Store builds stay on chain 196. */
export const XLAYER_USE_TESTNET = typeof __PQ_XLAYER_TESTNET__ !== "undefined" && __PQ_XLAYER_TESTNET__ === true;
/**
 * ML-DSA-65 X Layer accounts are testnet-only. The mainnet factory is not deployed,
 * so store and other mainnet builds hide the upgrade UI for this release.
 */
export const XLAYER_PQ_UI_ENABLED = XLAYER_USE_TESTNET;
export const XLAYER_CHAIN_ID = XLAYER_USE_TESTNET ? XLAYER_TESTNET_CHAIN_ID : XLAYER_MAINNET_CHAIN_ID;
export const XLAYER_CHAIN_ID_HEX = XLAYER_USE_TESTNET ? XLAYER_TESTNET_CHAIN_ID_HEX : "0xc4";
export const XLAYER_NAME = XLAYER_USE_TESTNET ? "X Layer testnet" : "X Layer";
export const OKB_DECIMALS = 18;
export const OKB_SYMBOL = "OKB";
/** Native coin sentinel used by aggregators. This wallet uses the zero address for OKB. */
export const OKB_NATIVE = "0x0000000000000000000000000000000000000000";

export const XLAYER_MAINNET_RPCS = [
  "https://rpc.xlayer.tech",
  "https://xlayer.drpc.org",
  // Last: from some networks it accepts the connection and then never answers.
  "https://xlayerrpc.okx.com",
] as const;

export const XLAYER_TESTNET_RPCS = [
  "https://testrpc.xlayer.tech/terigon",
  "https://xlayertestrpc.okx.com/terigon",
] as const;

export const XLAYER_RPCS = XLAYER_USE_TESTNET ? XLAYER_TESTNET_RPCS : XLAYER_MAINNET_RPCS;

/** Official explorer from the X Layer docs. OKLink also serves this chain. */
export const XLAYER_EXPLORER = XLAYER_USE_TESTNET
  ? "https://web3.okx.com/explorer/xlayer-test"
  : "https://web3.okx.com/explorer/xlayer";
export const XLAYER_EXPLORER_TX = `${XLAYER_EXPLORER}/tx/`;
export const XLAYER_EXPLORER_ADDRESS = `${XLAYER_EXPLORER}/address/`;
export const XLAYER_EXPLORER_TOKEN = `${XLAYER_EXPLORER}/token/`;

export const WOKB = "0xe538905cf8410324e03A5A23C1c177a474D59b2b";
export const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";

/**
 * CREATE2 factory for ML-DSA-65 accounts. Empty on a network until that factory is deployed.
 * Testnet is filled after the testnet deploy. Mainnet stays empty until a funded deploy.
 */
export const XLAYER_PQ_FACTORY_MAINNET = "";
export const XLAYER_PQ_FACTORY_TESTNET = "0xdd6dd75ce8aa447ee2af8ca5d6f60cbd6a59a5c7";
export const XLAYER_PQ_FACTORY = XLAYER_USE_TESTNET ? XLAYER_PQ_FACTORY_TESTNET : XLAYER_PQ_FACTORY_MAINNET;

/** Testnet-only swap venue. Empty until the testnet deploy. Mainnet uses the live routers. */
export const XLAYER_TESTNET_SWAP = "0xbd05e69faf7a7351a9839aeceedb4e8dac163c70";
export const XLAYER_TESTNET_TOKEN = "0xb71f14661146738e764b853cc2c5a8206fd92244";

/**
 * EVM address that receives the Aetherbase swap fee on X Layer.
 * Empty until the owner sets it. While it is empty, X Layer swaps charge no Aetherbase fee.
 */
export const XLAYER_SWAP_FEE_RECIPIENT = "";

export interface XLayerToken {
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  /** Always listed, even at a zero balance. */
  builtin?: boolean;
}

/** Tokens named by the official X Layer contracts page, plus the live USDC used by OKX announcements. */
export const XLAYER_KNOWN_TOKENS: readonly XLayerToken[] = [
  { address: WOKB, symbol: "WOKB", name: "Wrapped OKB", decimals: 18 },
  { address: "0x5A77f1443D16ee5761d310e38b62f77f726bC71c", symbol: "WETH", name: "Wrapped Ether", decimals: 18 },
  { address: "0x1E4a5963aBFD975d8c9021ce480b42188849D41d", symbol: "USDT", name: "Tether USD", decimals: 6 },
  { address: "0x779Ded0c9e1022225f8E0630b35a9b54bE713736", symbol: "USDT0", name: "USDT0", decimals: 6 },
  { address: "0xb6ceceab302e2e4948951ee7843fc24e92933061", symbol: "USDC", name: "USD Coin", decimals: 6 },
  { address: "0x74b7F16337b8972027F6196A17a631aC6dE26d22", symbol: "USDC", name: "USD Coin", decimals: 6 },
  { address: "0xA8CE8aee21bC2A48a5EF670afCc9274C7bbbC035", symbol: "USDC.e", name: "Bridged USDC", decimals: 6 },
  { address: "0x4ae46a509F6b1D9056937BA4500cb143933D2dc8", symbol: "USDG", name: "Global Dollar", decimals: 6 },
  { address: "0xb7C00000bcDEeF966b20B3D884B98E64d2b06b4f", symbol: "xBTC", name: "OKX Wrapped BTC", decimals: 8 },
  { address: "0xe7b000003a45145decf8a28fc755ad5ec5ea025a", symbol: "xETH", name: "OKX Wrapped ETH", decimals: 18 },
  { address: "0x505000008de8748dbd4422ff4687a4fc9beba15b", symbol: "xSOL", name: "OKX Wrapped SOL", decimals: 9 },
];

export interface XLayerVenue {
  id: string;
  name: string;
  kind: "v2" | "v3";
  router: string;
  factory?: string;
  quoter?: string;
}

/** On-chain routers. Quotes are eth_call against these; no aggregator secret is used. */
export const XLAYER_MAINNET_VENUES: readonly XLayerVenue[] = [
  { id: "uniswap-v2", name: "Uniswap V2", kind: "v2", router: "0x182a927119d56008d921126764bf884221b10f59", factory: "0xDf38F24fE153761634Be942F9d859f3DBA857E95" },
  { id: "potato-v2", name: "PotatoSwap", kind: "v2", router: "0x881fb2f98c13d521009464e7d1cbf16e1b394e8e", factory: "0x630DB8E822805c82Ca40a54daE02dd5aC31f7fcF" },
  { id: "dyor-v2", name: "DYORSwap", kind: "v2", router: "0xfb001fbbace32f09cb6d3c449b935183de53ee96", factory: "0x2CcaDb1e437AA9cDc741574bDa154686B1F04C09" },
  { id: "uniswap-v3", name: "Uniswap V3", kind: "v3", router: "0x4f0c28f5926afda16bf2506d5d9e57ea190f9bca", factory: "0x4b2ab38dbf28d31d467aa8993f6c2585981d6804", quoter: "0x976183ac3d09840d243a88c0268badb3b3e3259f" },
  { id: "potato-v3", name: "PotatoSwap V3", kind: "v3", router: "0xB45D0149249488333E3F3f9F359807F4b810C1FC", factory: "0xa1415fAe79c4B196d087F02b8aD5a622B8A827E5", quoter: "0x5A6f3723346aF54a4D0693bfC1718D64d4915C3e" },
];

export const XLAYER_VENUES: readonly XLayerVenue[] = XLAYER_USE_TESTNET
  ? (XLAYER_TESTNET_SWAP ? [{ id: "aether-test", name: "Aether test swap", kind: "v2", router: XLAYER_TESTNET_SWAP }] : [])
  : XLAYER_MAINNET_VENUES;

export const V3_FEES = [100, 500, 3000, 10000] as const;

export function knownToken(address: string): XLayerToken | undefined {
  const key = address.trim().toLowerCase();
  return XLAYER_KNOWN_TOKENS.find((token) => token.address.toLowerCase() === key);
}

export function isOkb(address: string): boolean {
  const key = address.trim().toLowerCase();
  return key === OKB_NATIVE || key === "okb" || key === "";
}

export function feeRecipientReady(recipient = XLAYER_SWAP_FEE_RECIPIENT): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(recipient.trim()) && !/^0x0{40}$/i.test(recipient.trim());
}

/** Fee charged on the next X Layer swap. Zero while the recipient is unset, even if the holder tier is not free. */
export function xlayerSwapFeeBps(tierBps: number, recipient = XLAYER_SWAP_FEE_RECIPIENT): number {
  if (!feeRecipientReady(recipient)) return 0;
  if (!Number.isInteger(tierBps) || tierBps <= 0) return 0;
  return Math.min(tierBps, 500);
}

export function xlayerExplorerTx(hash: string): string {
  return XLAYER_EXPLORER_TX + hash;
}

export function xlayerExplorerAddress(address: string): string {
  return XLAYER_EXPLORER_ADDRESS + address;
}

export function xlayerExplorerToken(address: string): string {
  return XLAYER_EXPLORER_TOKEN + address;
}

export function parseChainId(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const text = value.trim();
    const n = text.startsWith("0x") || text.startsWith("0X") ? Number.parseInt(text, 16) : Number(text);
    return Number.isInteger(n) ? n : null;
  }
  return null;
}

export function isXLayerChainId(value: unknown): boolean {
  return parseChainId(value) === XLAYER_CHAIN_ID;
}
