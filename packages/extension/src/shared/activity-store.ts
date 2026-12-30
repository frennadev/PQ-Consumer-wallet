import type { SolanaCluster } from "./solana-net.js";

/** One action this wallet submitted, kept so Activity can label it after a restart. */
export interface LocalWalletActivity {
  id: string;
  accountId: string;
  chain: "solana" | "starknet" | "xlayer";
  cluster?: SolanaCluster;
  kind: "protect" | "edgenet-send" | "edgenet-migrate" | "vector-migrate" | "vector-transfer" | "send" | "swap";
  action: string;
  summary?: string;
  at: number;
  status: "pending" | "confirmed" | "failed";
  schemeHint?: "falcon" | "mldsa" | "ed25519";
  signedByAccount?: boolean;
}
