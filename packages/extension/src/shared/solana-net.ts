// Solana cluster config. Mainnet is the default. Tests and a settings switch can
// select devnet. No API keys live here: public RPC URLs only. A Helius URL, if
// the relayer uses one, stays in that service's environment.

export type SolanaCluster = "mainnet-beta" | "devnet";
export type ChainName = "solana" | "starknet";

/** The vault program id. The same key is used on every cluster; mainnet is not deployed until the owner says so. */
export const SOLANA_PROGRAM_ID = "9jt4q4X3mqF7tF9sWzDwJh72kX1yQ8Bn39NTycZJ3rhk";

export const SOLANA_CLUSTERS: Record<SolanaCluster, {
  label: string;
  rpc: string;
  explorer: string;
  /** Jupiter's public lite API. It quotes mainnet markets only. */
  jupiter: string | null;
  usdc: string;
}> = {
  "mainnet-beta": {
    label: "Mainnet",
    // api.mainnet-beta.solana.com answers 403 to a browser or extension Origin.
    // publicnode allows those reads and needs no API key.
    rpc: "https://solana-rpc.publicnode.com",
    explorer: "https://explorer.solana.com",
    jupiter: "https://lite-api.jup.ag",
    usdc: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  },
  devnet: {
    label: "Devnet",
    rpc: "https://api.devnet.solana.com",
    explorer: "https://explorer.solana.com/?cluster=devnet",
    jupiter: null,
    usdc: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  },
};

export const DEFAULT_SOLANA_CLUSTER: SolanaCluster = "mainnet-beta";
export const DEFAULT_CHAIN: ChainName = "solana";

export function solanaClusterOf(value: unknown): SolanaCluster {
  return value === "devnet" ? "devnet" : DEFAULT_SOLANA_CLUSTER;
}

export function chainOf(value: unknown): ChainName {
  return value === "starknet" ? "starknet" : DEFAULT_CHAIN;
}

export const WSOL = "So11111111111111111111111111111111111111112";
export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
