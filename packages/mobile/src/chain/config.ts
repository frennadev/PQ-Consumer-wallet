import {
  DEFAULT_SOLANA_CLUSTER,
  SOLANA_CLUSTERS,
  configuredSwapFeeWallet,
  type SolanaCluster,
} from "../../../extension/src/shared/solana-net";

export const RELAYER_ORIGIN = "https://aether-relayer.onrender.com";
export const RELAYER_RPC = `${RELAYER_ORIGIN}/v1/rpc`;
export const STARKNET_RPC = `${RELAYER_ORIGIN}/starknet/rpc`;

export type Cluster = SolanaCluster;

let cluster: Cluster = DEFAULT_SOLANA_CLUSTER;
let relayerUrl = RELAYER_ORIGIN;

export function getCluster(): Cluster {
  return cluster;
}

export function setCluster(next: Cluster) {
  cluster = next;
}

export function getRelayerUrl(): string {
  return relayerUrl.replace(/\/$/, "");
}

export function setRelayerUrl(next: string) {
  const trimmed = next.trim().replace(/\/$/, "");
  relayerUrl = trimmed || RELAYER_ORIGIN;
}

export function clusterMeta() {
  return SOLANA_CLUSTERS[cluster];
}

export function rpcUrl(): string {
  if (cluster === "mainnet-beta") return `${getRelayerUrl()}/v1/rpc`;
  return SOLANA_CLUSTERS[cluster].rpc;
}

export function fallbackRpcUrl(): string {
  return SOLANA_CLUSTERS[cluster].rpc;
}

export function swapFeeWallet(): string {
  return configuredSwapFeeWallet();
}

export function explorerTx(signature: string): string {
  if (cluster === "mainnet-beta") return `https://explorer.solana.com/tx/${signature}`;
  if (cluster === "devnet" || cluster === "vector") return `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
  return `https://explorer.solana.com/tx/${signature}?cluster=custom&customUrl=${encodeURIComponent(SOLANA_CLUSTERS[cluster].rpc)}`;
}

export function explorerAddress(address: string): string {
  if (cluster === "mainnet-beta") return `https://explorer.solana.com/address/${address}`;
  if (cluster === "devnet" || cluster === "vector") return `https://explorer.solana.com/address/${address}?cluster=devnet`;
  return `https://explorer.solana.com/address/${address}?cluster=custom&customUrl=${encodeURIComponent(SOLANA_CLUSTERS[cluster].rpc)}`;
}
