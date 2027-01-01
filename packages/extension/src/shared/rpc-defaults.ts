/**
 * Historical mainnet Starknet RPC default lists. Used by tests and by comments in
 * store migration. Not imported by the mainnet extension bundle.
 */
export const OLD_MAINNET_DEFAULTS = [
  "https://api.zan.top/public/starknet-mainnet/rpc/v0_10",
  "https://starknet-rpc.publicnode.com",
];

export const PREV_MAINNET_DEFAULTS = [
  "https://starknet-rpc.publicnode.com",
  "https://api.zan.top/public/starknet-mainnet/rpc/v0_10",
];

export const PREV_MAINNET_DEFAULTS_WITH_FALLBACK = [
  "https://starknet-rpc.publicnode.com",
  "https://api.zan.top/public/starknet-mainnet/rpc/v0_10",
  "https://starknet-mainnet.g.alchemy.com/starknet/version/rpc/v0_10/demo",
];

export const SEPOLIA_DEFAULT_RPC_URLS = [
  "https://api.zan.top/public/starknet-sepolia/rpc/v0_10",
  "https://starknet-sepolia.drpc.org",
  "https://starknet-sepolia-rpc.publicnode.com",
];
