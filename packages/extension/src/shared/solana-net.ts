// Solana cluster config. Mainnet is the default. Tests and a settings switch can
// select devnet. No API keys live here: public RPC URLs only. A Helius URL, if
// the relayer uses one, stays in that service's environment.

export type SolanaCluster = "mainnet-beta" | "devnet" | "edgenet";
export type ChainName = "solana" | "starknet";

/** The vault program id. The same key is used on every cluster; mainnet is not deployed until the owner says so. */
export const SOLANA_PROGRAM_ID = "FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK";
/** Jupiter platform fee on Solana swaps only. 80 basis points is 0.8%. Sends and vault actions are not charged. */
export const SWAP_FEE_BPS = 80;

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
  edgenet: {
    label: "Edgenet · Testnet",
    rpc: "https://edgenet.solana.com",
    explorer: "https://explorer.solana.com",
    jupiter: null,
    usdc: "",
  },
};

export const EDGENET_RPC = SOLANA_CLUSTERS.edgenet.rpc;

function edgenetExplorer(path: string): string {
  return `https://explorer.solana.com/${path}?cluster=custom&customUrl=${encodeURIComponent(EDGENET_RPC)}`;
}

/** Explorer link for one Edgenet transaction. `txid` is the 64-character hex id. */
export function edgenetExplorerTx(txid: string): string {
  return edgenetExplorer(`tx/${txid}`);
}

/** Explorer link for an Edgenet address. */
export function edgenetExplorerAddress(address: string): string {
  return edgenetExplorer(`address/${address}`);
}

/** SOL from lamports, trimming trailing zeros. */
export function formatLamports(lamports: bigint): string {
  const neg = lamports < 0n;
  const value = neg ? -lamports : lamports;
  const whole = value / 1_000_000_000n;
  const frac = (value % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  const text = frac ? `${whole.toString()}.${frac}` : whole.toString();
  return neg ? `-${text}` : text;
}

export const DEFAULT_SOLANA_CLUSTER: SolanaCluster = "mainnet-beta";
export const DEFAULT_CHAIN: ChainName = "solana";

export function solanaClusterOf(value: unknown): SolanaCluster {
  if (value === "devnet" || value === "edgenet") return value;
  return DEFAULT_SOLANA_CLUSTER;
}

export function chainOf(value: unknown): ChainName {
  return value === "starknet" ? "starknet" : DEFAULT_CHAIN;
}

export const WSOL = "So11111111111111111111111111111111111111112";
export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
export const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const JUPITER_PROGRAM = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
/** Mainnet wallet that receives the 0.8% Jupiter fee. A build can replace it with AETHER_SWAP_FEE_WALLET. */
export const DEFAULT_SWAP_FEE_WALLET = "BtCX49SwFAYDgwpvfYnaBtDKwFtrzQtZq1VHCRu3NSjG";

declare const __PQ_SOLANA_RPC__: string | undefined;
declare const __PQ_RELAYER_URL__: string | undefined;
declare const __AETHER_SWAP_FEE_WALLET__: string | undefined;

/**
 * Mainnet RPC from the build. Production builds inline the relayer's public
 * /v1/rpc proxy, which can answer getTokenAccountsByOwner. Empty uses the
 * public RPC and a USDC-only balance. A keyed node URL is never inlined.
 */
/** https, or http to this computer, including a path such as the relayer's /v1/rpc. */
export function solanaRpcFromBuild(raw: string): string {
  const url = raw.trim();
  if (/^https:\/\/\S+$/.test(url)) return url;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/\S*)?$/i.test(url)) return url;
  return "";
}

export function configuredSolanaRpc(): string {
  const raw = typeof __PQ_SOLANA_RPC__ !== "undefined" ? __PQ_SOLANA_RPC__ : "";
  return solanaRpcFromBuild(raw);
}

/**
 * Relayer origin from the build. Production builds use the public aether-relayer
 * service. A URL saved in settings replaces it. Empty until PQ_RELAYER_URL is set
 * on a non-production build.
 */
export function configuredRelayerUrl(): string {
  const raw = typeof __PQ_RELAYER_URL__ !== "undefined" ? __PQ_RELAYER_URL__.trim().replace(/\/$/, "") : "";
  if (/^https:\/\/\S+$/.test(raw)) return raw;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(raw)) return raw;
  return "";
}

/**
 * Public key that receives the 0.8% Jupiter platform fee on Solana swaps.
 * A base58 value in the build replaces the mainnet default. Never a secret.
 */
export function configuredSwapFeeWallet(): string {
  const raw = typeof __AETHER_SWAP_FEE_WALLET__ !== "undefined" ? __AETHER_SWAP_FEE_WALLET__.trim() : "";
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(raw) ? raw : DEFAULT_SWAP_FEE_WALLET;
}
