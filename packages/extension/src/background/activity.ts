// Unified activity feed: local records plus live Solana and Starknet history.
// One chain failing never hides the other chain or saved local rows.
import * as store from "./store.js";
import * as wallet from "./wallet.js";
import * as solana from "./solana.js";
import * as edgenet from "./edgenet.js";
import * as vector from "./vector.js";
import {
  actionFromChainTitle,
  actionFromLocalSolana,
  actionFromStarknet,
  assembleActivityFeed,
  starknetNetworkOf,
  type ActivityFeedResult,
  type ActivityFilter,
  type ActivitySourceItem,
} from "../shared/activity.js";
import type { LocalWalletActivity } from "../shared/activity-store.js";
import { SOLANA_CLUSTERS, SOLANA_PROGRAM_ID, solanaClusterOf, type SolanaCluster } from "../shared/solana-net.js";
import { parseSignatureList } from "../shared/solana-history.js";
import { IS_MAINNET } from "../shared/types.js";
import { VECTOR_DEVNET_RPC, VECTOR_PROGRAM_ID } from "../shared/vector-mode.js";
import type { HistoryItem } from "../shared/types.js";
import type { SolanaActivity } from "../shared/solana-ux.js";

const LOCAL_CAP = 40;

export async function rememberWalletActivity(item: LocalWalletActivity): Promise<void> {
  const list = (await store.getLocal("walletActivity")) ?? [];
  const next = [...list.filter((row) => row.id !== item.id), item].slice(-LOCAL_CAP);
  await store.setLocal("walletActivity", next);
}

async function listWalletActivity(accountId: string): Promise<LocalWalletActivity[]> {
  return ((await store.getLocal("walletActivity")) ?? []).filter((row) => row.accountId === accountId);
}

function localFromSolana(row: SolanaActivity, cluster: SolanaCluster): ActivitySourceItem {
  return {
    id: row.signature,
    chain: "solana",
    cluster,
    time: row.at,
    status: row.status,
    action: actionFromLocalSolana(row.kind, row.amount),
    summary: row.kind === "swap" && row.received ? `${row.amount} → ${row.received}` : row.amount,
    local: true,
    vaultVerified: cluster === "mainnet-beta" || cluster === "devnet",
    schemeHint: cluster === "mainnet-beta" || cluster === "devnet" ? "falcon" : undefined,
    signedByAccount: true,
  };
}

function localFromWallet(row: LocalWalletActivity): ActivitySourceItem {
  return {
    id: row.id,
    chain: row.chain,
    cluster: row.cluster,
    time: row.at,
    status: row.status,
    action: row.action,
    summary: row.summary,
    local: true,
    schemeHint: row.schemeHint,
    signedByAccount: row.signedByAccount !== false,
    vaultVerified: row.schemeHint === "falcon",
  };
}

function fromVaultHistory(row: { signature: string; time: number | null; status: string; title: string; detail: string; programs?: string[] }, cluster: SolanaCluster): ActivitySourceItem {
  const programs = row.programs ?? [];
  const vault = programs.includes(SOLANA_PROGRAM_ID);
  const incoming = /^Received\b/i.test(row.title);
  return {
    id: row.signature,
    chain: "solana",
    cluster,
    time: row.time,
    status: row.status === "failed" ? "failed" : "confirmed",
    action: actionFromChainTitle(row.title, row.detail),
    summary: row.title,
    programs,
    vaultVerified: vault,
    signedByAccount: vault,
    schemeHint: vault ? "falcon" : incoming ? undefined : undefined,
  };
}

function fromStarknet(item: HistoryItem, accountStatus: ActivitySourceItem["accountStatus"]): ActivitySourceItem {
  const signed = item.kind !== "receive";
  return {
    id: item.hash,
    chain: "starknet",
    starknetNetwork: starknetNetworkOf(IS_MAINNET),
    time: item.time ? item.time * 1000 : null,
    status: item.status,
    action: actionFromStarknet(item.kind, item.label),
    summary: item.label || (item.symbol ? item.symbol : undefined),
    signedByAccount: signed,
    accountStatus,
    schemeHint: accountStatus === "hybrid" && signed ? "starknet-pq" : accountStatus === "classical" ? "starknet-classical" : undefined,
  };
}

async function clusterRpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    cache: "no-store",
    signal: AbortSignal.timeout(12_000),
  });
  const body = await res.json() as { result?: T; error?: { message?: string } };
  if (body.error) throw new Error(body.error.message || "RPC error");
  return body.result as T;
}

async function signaturesFor(url: string, address: string): Promise<{ signature: string; slot: number; err: boolean; blockTime?: number | null }[]> {
  const page = await clusterRpc<unknown>(url, "getSignaturesForAddress", [address, { limit: 12 }]);
  const listed = parseSignatureList(page);
  const times = new Map<string, number | null>();
  if (Array.isArray(page)) {
    for (const row of page) {
      if (!row || typeof row !== "object") continue;
      const signature = String((row as { signature?: unknown }).signature ?? "");
      const blockTime = (row as { blockTime?: unknown }).blockTime;
      if (signature) times.set(signature, typeof blockTime === "number" ? blockTime * 1000 : null);
    }
  }
  return listed.map((row) => ({ ...row, blockTime: times.get(row.signature) ?? null }));
}

async function programsOfTx(url: string, signature: string): Promise<string[]> {
  try {
    const tx = await clusterRpc<{
      transaction?: { message?: { accountKeys?: unknown[]; instructions?: { programId?: string }[] } };
    } | null>(url, "getTransaction", [signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1 }]);
    const keys = tx?.transaction?.message?.accountKeys ?? [];
    const fromKeys = keys.map((key) => (typeof key === "string" ? key : key && typeof key === "object" && "pubkey" in key ? String((key as { pubkey?: unknown }).pubkey ?? "") : "")).filter(Boolean);
    const fromIx = (tx?.transaction?.message?.instructions ?? []).map((ix) => ix.programId ?? "").filter(Boolean);
    return [...new Set([...fromKeys, ...fromIx])];
  } catch {
    return [];
  }
}

async function loadSolanaChain(accountId: string, index: number, cluster: SolanaCluster): Promise<ActivitySourceItem[]> {
  if (cluster === "edgenet") {
    const rows = await edgenet.edgenetHistory(index);
    return rows.map((row) => ({
      id: row.id,
      chain: "solana" as const,
      cluster,
      time: null,
      status: row.status,
      action: actionFromChainTitle(row.title, row.detail),
      summary: row.detail,
      signedByAccount: /^Sent\b/i.test(row.title),
      schemeHint: /^Sent\b/i.test(row.title) ? "mldsa" as const : undefined,
    }));
  }
  if (cluster === "vector") {
    const overview = await vector.vectorOverview(index);
    if (overview.error && !overview.initialized) throw new Error(overview.error);
    const url = VECTOR_DEVNET_RPC;
    const addresses = [overview.vectorAddress, overview.systemAddress].filter(Boolean);
    const seen = new Set<string>();
    const out: ActivitySourceItem[] = [];
    for (const address of addresses) {
      const list = await signaturesFor(url, address);
      for (const item of list) {
        if (seen.has(item.signature)) continue;
        seen.add(item.signature);
        const programs = await programsOfTx(url, item.signature);
        const mldsa = programs.includes("MLDSA44TaUaTDm3hyxNPM5JTq4ZnjVLeRKicWeXuWzA");
        const vectorIx = programs.includes(VECTOR_PROGRAM_ID);
        out.push({
          id: item.signature,
          chain: "solana",
          cluster: "vector",
          time: item.blockTime ?? null,
          status: item.err ? "failed" : "confirmed",
          action: vectorIx && !mldsa && overview.verifier === "ML-DSA-44" ? "Vector Migrate" : "Send",
          summary: overview.verifier === "ML-DSA-44" ? "Vector" : "Vector · Ed25519",
          programs,
          signedByAccount: vectorIx,
          schemeHint: mldsa ? "mldsa" : "ed25519",
        });
      }
    }
    return out;
  }
  const rows = await solana.vaultHistory(accountId, index);
  return rows.map((row) => fromVaultHistory(row, cluster));
}

async function loadStarknetChain(accountId: string): Promise<ActivitySourceItem[]> {
  const acc = await wallet.getAccount(accountId);
  const page = await wallet.accountHistory(accountId, 25);
  return page.items.map((item) => fromStarknet(item, acc.status));
}

export async function activityFeed(accountId: string, index: number, filter: ActivityFilter = "all"): Promise<ActivityFeedResult & {
  cluster: SolanaCluster;
  clusterLabel: string;
}> {
  const settings = await store.getSettings();
  const cluster = solanaClusterOf(settings.solanaCluster);
  const localRows = await listWalletActivity(accountId);
  let solanaLocal: ActivitySourceItem[] = [];
  try {
    const recorded = await solana.listSolanaActivity(accountId);
    solanaLocal = recorded.map((row) => localFromSolana(row, cluster === "edgenet" || cluster === "vector" ? "mainnet-beta" : cluster));
  } catch { /* local vault sends still load from walletActivity below */ }

  const notes = ((await store.getLocal("txNotes")) ?? []).filter((note) => note.accountId === accountId);
  let accountStatus: ActivitySourceItem["accountStatus"];
  try { accountStatus = (await wallet.getAccount(accountId)).status; } catch { accountStatus = undefined; }
  const starknetNotes: ActivitySourceItem[] = notes.map((note) => ({
    id: note.hash,
    chain: "starknet" as const,
    starknetNetwork: starknetNetworkOf(IS_MAINNET),
    time: note.at,
    status: "pending" as const,
    action: actionFromStarknet(note.kind ?? "call", note.label),
    summary: note.label,
    local: true,
    signedByAccount: true,
    accountStatus,
    schemeHint: accountStatus === "hybrid" ? "starknet-pq" as const : accountStatus === "classical" ? "starknet-classical" as const : undefined,
  }));

  const local = [...solanaLocal, ...localRows.map(localFromWallet), ...starknetNotes];

  let solanaChain: ActivitySourceItem[] | { error: string } = [];
  try {
    solanaChain = await loadSolanaChain(accountId, index, cluster);
  } catch (error) {
    solanaChain = { error: error instanceof Error ? error.message : "Could not reach Solana." };
  }

  let starknetChain: ActivitySourceItem[] | { error: string } = [];
  try {
    if (accountId) starknetChain = await loadStarknetChain(accountId);
  } catch (error) {
    starknetChain = { error: error instanceof Error ? error.message : "Could not reach Starknet." };
  }

  const assembled = assembleActivityFeed({ local, solana: solanaChain, starknet: starknetChain, filter });
  return {
    ...assembled,
    cluster,
    clusterLabel: SOLANA_CLUSTERS[cluster].label,
  };
}
