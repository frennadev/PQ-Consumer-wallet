// Opt-in Blueshift Vector prototype. Devnet only. No dollars, no mainnet vault.
import { solanaHoldings, type ChainSnapshot } from "./portfolio.js";
import { WSOL } from "./solana-net.js";

/** Shown on the prototype screen and in Settings. Verifiers are in audit. */
export const VECTOR_PROTOTYPE_LABEL = "Prototype · Devnet (Verifiers in audit)";

/** Public Devnet RPC. Already allowed by the extension manifest. */
export const VECTOR_DEVNET_RPC = "https://api.devnet.solana.com";

/**
 * Live Devnet lookup on 18 Dec 2026: both verifiers are executable programs.
 * The Vector program account is absent on Devnet, testnet, and as a program
 * on mainnet (that address is an ordinary system account there).
 */
export const VECTOR_PROGRAM_ID = "vectorcLBXJ2TuoKuUygkEi6FWqvBnbHDEDWoYamfjV";
export const ED25519_VERIFIER_ID = "ed25519X8gRBz9c7nyELiDri7uNGYUdAVjQTAC1VijG";
export const MLDSA44_VERIFIER_ID = "MLDSA44TaUaTDm3hyxNPM5JTq4ZnjVLeRKicWeXuWzA";

/** ML-DSA-44 Verify + Advance is about 260K CU. 600K covers the transfer too. */
export const MLDSA_EXECUTE_CU = 600_000;
/** Key expansion during migrate is about 1.12M CU, so the transaction asks for the maximum. */
export const MIGRATE_CU = 1_400_000;
export const ED25519_EXECUTE_CU = 200_000;
export const VECTOR_INIT_CU = 400_000;
export const VECTOR_LOADED_DATA = 64 * 1024 * 1024;
export const VECTOR_HEAP = 256 * 1024;

export const COMPUTE_BUDGET_PROGRAM_ID = "ComputeBudget111111111111111111111111111111";

export function vectorExplorerTx(signature: string): string {
  return `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
}

export function vectorExplorerAddress(address: string): string {
  return `https://explorer.solana.com/address/${address}?cluster=devnet`;
}

/**
 * SOL held by the Vector prototype, priced the way the homepage prices a testnet.
 * A caller-supplied dollar price is ignored. The result cannot enter the mainnet total.
 */
export function vectorDevnetSnapshot(lamports: string): ChainSnapshot {
  return {
    chain: "solana",
    network: "testnet",
    phase: "ready",
    prices: "unavailable",
    assets: solanaHoldings({
      lamports,
      tokens: [],
      prices: { [WSOL]: 250 },
      network: "testnet",
      wsol: WSOL,
    }),
  };
}
