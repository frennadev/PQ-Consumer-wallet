import type { EcdsaProfile, AccountKind } from "@pq-vault/kit";
import { IS_MAINNET } from "./network.js";
export { CHAIN_ID, IS_MAINNET, NETWORK_LABEL, WALLET_NAME } from "./network.js";

export type AccountStatus = "undeployed" | "classical" | "hybrid";

export interface StoredAccount {
  id: string;
  label: string;
  address: string;
  /** How the ECDSA key is derived from the words (wallet the account came from). */
  profile: EcdsaProfile;
  /** Derivation index of the keys the account currently holds (changes on rotation). */
  keyIndex: number;
  status: AccountStatus;
  kind?: AccountKind;
  /** True once stored keys were read back and matched, and a hybrid test transfer succeeded. */
  verified: boolean;
  /** Created by this wallet (plain OZ account, deployed then migrated). */
  createdHere?: boolean;
  /** Unix milliseconds when this account became hybrid. Used so pre-upgrade history stays unbadged. */
  upgradedAt?: number;
  /** imported-solana: original Ed25519 address, no Starknet side. Absent on vault accounts. */
  origin?: "imported-solana";
  /** Original Solana address of an imported account. Public. */
  solanaAddress?: string;
  /** Signing scheme. Ed25519 today. Another scheme can be stored later without a storage migration. */
  signingScheme?: "ed25519";
}

export interface Settings {
  autoLockMinutes: number;
  rpcUrls: string[];
  /** Which chain the wallet opens on. Solana is the default. */
  activeChain?: "solana" | "starknet";
  /** Solana cluster. Mainnet is the default. Edgenet is the ML-DSA-44 testnet. Vector is the opt-in Devnet prototype. Devnet stays for older tests. */
  solanaCluster?: "mainnet-beta" | "devnet" | "edgenet" | "vector";
  /** Fee-paying relayer. Empty until one is deployed. https, or http on localhost. */
  relayerUrl?: string;
  /**
   * Kept for storage compatibility. New vaults on Devnet are pure ML-DSA by
   * default; this flag is ignored for create gating. Mainnet create stays hidden.
   */
  mldsaHybridVaults?: boolean;
}

// Default Starknet RPC list is injected at build time (__PQ_DEFAULT_RPC_URLS__) so a mainnet
// package never embeds retired public hosts. The keyed node URL stays on the relayer.
declare const __PQ_DEFAULT_RPC_URLS__: string | undefined;

function defaultRpcUrls(): string[] {
  if (typeof __PQ_DEFAULT_RPC_URLS__ === "string" && __PQ_DEFAULT_RPC_URLS__) {
    try {
      const parsed = JSON.parse(__PQ_DEFAULT_RPC_URLS__) as unknown;
      if (Array.isArray(parsed) && parsed.every((u) => typeof u === "string") && parsed.length) {
        return parsed as string[];
      }
    } catch { /* fall through */ }
  }
  // Last resort when the define is missing (should not happen in a built package).
  return IS_MAINNET
    ? ["https://aether-relayer.onrender.com/starknet/rpc"]
    : ["https://starknet-sepolia.drpc.org"];
}

export const DEFAULT_SETTINGS: Settings = {
  autoLockMinutes: 15,
  activeChain: "solana",
  solanaCluster: "mainnet-beta",
  relayerUrl: "",
  mldsaHybridVaults: false,
  // Mainnet: only the relayer proxy. The keyed Starknet node stays on the server.
  // Before signing, readAgreed asks every configured provider; with a single URL it
  // needs one answer (still fails closed if that provider is down or on the wrong chain).
  // A second URL the user adds in Settings restores the two-provider agreement check.
  rpcUrls: defaultRpcUrls(),
};

export interface Balances {
  STRK: string;
  ETH: string;
}

export interface AccountView extends StoredAccount {
  balances?: Balances;
  /** Set when `balances` came from the short-lived cache (shown while fresh ones load; never used for decisions). */
  balancesCachedAt?: number;
  /** The last refresh could not reach the network (raw message, for Details). Balances, if any, are older ones. */
  balancesError?: string;
  problems?: string[];
  /** Set when the account can be taken with an ECDSA signature alone (threat model C3). */
  emergency?: string;
  /** Set when the account's verifier is on the kit's revoked list (decision D10). */
  verifierRevoked?: string;
  /** Classic account this wallet cannot sign for alone (guardian, multisig, unknown class...), in plain words. */
  cannotSign?: string;
  /** Set while this account's upgrade transaction is in flight or landed but not verified yet. */
  upgrade?: "in-flight";
}

export interface FeeQuote {
  /** id of a prepared transaction held by the background until confirmed or dropped */
  prepId: string;
  /** Estimated fee: what the network is expected to charge (fri). */
  overallFee: string;
  /** Fee limit: the most it may charge, every resource at its bound plus the tip (fri). The STRK
   * balance must cover this for the network to accept the transaction. */
  maxFee: string;
  /** Part of maxFee that is the priority tip (fri). */
  tipFee: string;
  /** STRK balance when quoted (fri). */
  balance: string;
  unit: string;
  calls: { contractAddress: string; entrypoint: string; calldata: string[] }[];
  /** Token balance changes for the account, from the simulation (base units, signed; fee not included). */
  changes?: TokenChange[];
  /** ERC-20 allowances the calls grant. */
  allowances?: TokenAllowance[];
  /** True when the simulation ran but what it does to the account's tokens could not be worked out. */
  effectsUnknown?: boolean;
  /** Token details of the contracts the calls transfer or approve on (null = not an ERC-20). See shared/calls.ts. */
  tokens?: Record<string, { symbol: string; decimals: number } | null>;
  /** True when the relayer will pay the network fee. The user is not charged STRK. */
  sponsored?: boolean;
}

export interface TokenInfo { token: string; symbol: string; decimals: number; name?: string }
export interface TokenBalance extends TokenInfo {
  balance: string;
  /** https logo URL. */
  logo?: string;
  /** USD price per whole token, when a source gave one. Display only. */
  usd?: number;
  /** The user added this contract by address. Shown even when the balance is zero. */
  watched?: boolean;
  /** STRK or ETH, which the wallet always lists. */
  builtin?: boolean;
  /** False when the index says the token is not verified. Absent when it did not say. */
  verified?: boolean;
  /** The amount is the raw integer because decimals were not known. */
  raw?: boolean;
}
export interface TokenChange extends TokenInfo { amount: string; logo?: string; usd?: number }
export interface TokenAllowance extends TokenInfo { spender: string; amount: string; unlimited: boolean }

export interface PublicState {
  initialized: boolean;
  unlocked: boolean;
  accounts: AccountView[];
  selectedId: string | null;
  settings: Settings;
  connections: string[];
  /** Which chain each connected site last used. Absent entries are Starknet. */
  connectionChains?: Record<string, "solana" | "starknet" | "xlayer">;
  /** False when this wallet was started from a private key and has no recovery words. */
  hasWords?: boolean;
}

export function isImportedAccount(account: { origin?: string } | null | undefined): boolean {
  return account?.origin === "imported-solana";
}

/** Pending dapp request shown in the approval window. */
export type ApprovalRequest =
  | { id: string; origin: string; kind: "connect" }
  | { id: string; origin: string; kind: "invoke"; calls: FeeQuote["calls"]; accountId: string }
  | { id: string; origin: string; kind: "signTypedData"; typedData: unknown; accountId: string }
  | { id: string; origin: string; kind: "solanaConnect"; accountId: string; vault?: string }
  | { id: string; origin: string; kind: "solanaMessage"; accountId: string; keyIndex: number; message: string; vault?: string }
  | { id: string; origin: string; kind: "solanaTx"; accountId: string; note: string; holdId?: string; send?: boolean; vault?: string; lines?: { label: string; value: string }[]; transactions?: string[] }
  | { id: string; origin: string; kind: "xlayerConnect"; accountId: string; address: string }
  | { id: string; origin: string; kind: "xlayerMessage"; accountId: string; message: string; address: string }
  | { id: string; origin: string; kind: "xlayerTx"; accountId: string; address: string; holdId: string; lines: { label: string; value: string }[] };

export const MIGRATION_STEPS = ["Check the account", "Send upgrade + migrate", "Read keys back from chain", "Hybrid test transfer"] as const;

export interface MigrationProgress {
  accountId: string;
  step: number; // index into MIGRATION_STEPS; == length when done
  txHash?: string;
  testTxHash?: string;
  error?: string;
}

const VOYAGER = IS_MAINNET ? "https://voyager.online/" : "https://sepolia.voyager.online/";
export const EXPLORER_TX = VOYAGER + "tx/";
export const EXPLORER_CONTRACT = VOYAGER + "contract/";
/** Test-token faucet; none on mainnet. */
export const FAUCET_URL: string | null = IS_MAINNET ? null : "https://starknet-faucet.vercel.app/";

// ---------------------------------------------------------------- transaction history

/** One transaction that touched the account, newest first in a history list. */
export interface HistoryItem {
  hash: string;
  block: number;
  /** Unix seconds; missing while the block time is not known yet. */
  time?: number;
  /**
   * send / receive = a token moved one way; swap = tokens left and others came in (a trade, a
   * bridge or pool deposit); call = the account paid a fee for something else (deploy, upgrade,
   * approval, a dapp call).
   */
  kind: "send" | "receive" | "swap" | "call";
  /** "STRK", "ETH", or the token contract address. The wallet fills in symbol/decimals below. */
  token?: string;
  /** Amount in the token's base units, as a decimal string (what left for a swap). */
  amount?: string;
  symbol?: string;
  decimals?: number;
  logo?: string;
  /** USD price per whole token now (display only). */
  usd?: number;
  /** A token the wallet knows nothing good about (not STRK/ETH, not listed, not added by the user). */
  unverified?: boolean;
  /** Swap: what came in. */
  in?: { token: string; amount?: string; symbol?: string; decimals?: number; logo?: string; usd?: number; unverified?: boolean };
  /** Other tokens that also moved the same way in this transaction. */
  more?: number;
  counterparty?: string;
  /** Fee this account paid, in STRK wei. */
  fee?: string;
  /** What the wallet itself did, when it sent it ("Hybrid upgrade", "Approved on app.ekubo.org"). */
  label?: string;
  /** pending = sent, not on chain yet; reverted = on chain, did nothing but the fee; failed = never included. */
  status: "pending" | "confirmed" | "reverted" | "failed";
  /** Why it reverted or failed, in one line. */
  reason?: string;
  /** Sent from this wallet but not on chain yet (same as status "pending"). */
  pending?: boolean;
}

export interface HistoryPage {
  items: HistoryItem[];
  /** False once the scan reached the start of the chain. */
  more: boolean;
  /** From what this wallet remembered, without asking the chain (shown first, then refreshed). */
  cached?: boolean;
}

/** What the wallet remembers about a transaction it sent itself. */
export interface TxNote {
  hash: string;
  accountId: string;
  label: string;
  at: number;
  kind?: "send" | "swap" | "call";
  /** "STRK", "ETH" or a token contract address. */
  token?: string;
  amount?: string;
  to?: string;
  /** Swap: the token bought. */
  inToken?: string;
  /** Signing scheme at the moment this wallet sent the transaction. */
  schemeHint?: "starknet-pq" | "starknet-classical";
  accountStatus?: "undeployed" | "classical" | "hybrid";
}

/** A recipient this account sent to before (from the wallet's own notes). */
export interface RecentRecipient {
  address: string;
  at: number;
  /** How many sends went there. */
  count: number;
}

/** What the wallet could tell about a send's recipient from the chain. */
export interface RecipientCheck {
  /** account = deployed account contract; undeployed = nothing there yet (a new wallet, or a typo);
   * token = a token contract (funds sent there are lost); contract = some other contract. */
  kind: "account" | "undeployed" | "token" | "contract" | "unknown";
  symbol?: string;
  /** Sent there before from this account. */
  known?: boolean;
}
