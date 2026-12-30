// Unified activity feed: local records plus live Solana and Starknet history.
// One chain failing never hides the other chain or saved local rows.
import * as store from "./store.js";
import * as wallet from "./wallet.js";
import * as solana from "./solana.js";
import * as edgenet from "./edgenet.js";
import * as vector from "./vector.js";
import * as xlayer from "./xlayer.js";
import {
  actionFromChainTitle,
  actionFromLocalSolana,
  actionFromStarknet,
  assembleActivityFeed,
  clusterOfLocalSolana,
  inspectSolanaTransaction,
  isVectorMigrate,
  starknetNetworkOf,
  starknetSchemeForNote,
  upgradeTimeFromStarknetHistory,
  type ActivityFeedResult,
  type ActivityFilter,
  type ActivitySourceItem,
} from "../shared/activity.js";
import type { LocalWalletActivity } from "../shared/activity-store.js";
import { SOLANA_CLUSTERS, SOLANA_PROGRAM_ID, solanaClusterOf, type SolanaCluster } from "../shared/solana-net.js";
import { parseSignatureList } from "../shared/solana-history.js";
import { IS_MAINNET } from "../shared/types.js";
import { MLDSA44_VERIFIER_ID, VECTOR_DEVNET_RPC, VECTOR_PROGRAM_ID } from "../shared/vector-mode.js";
import type { SolanaActivity } from "../shared/solana-ux.js";
import type { HistoryItem } from "../shared/types.js";

const LOCAL_CAP = 40;

export async function rememberWalletActivity(item: LocalWalletActivity): Promise<void> {
  const list = (await store.getLocal("walletActivity")) ?? [];
  const next = [...list.filter((row) => row.id !== item.id), item].slice(-LOCAL_CAP);
  await store.setLocal("walletActivity", next);
}

async function listWalletActivity(accountId: string): Promise<LocalWalletActivity[]> {
  return ((await store.getLocal("walletActivity")) ?? []).filter((row) => row.accountId === accountId);
}

function localFromSolana(row: SolanaActivity, current: SolanaCluster, imported = false): ActivitySourceItem {
  const cluster = clusterOfLocalSolana(row.cluster, current);
  return {
    id: row.signature,
    chain: "solana",
    cluster,
    time: row.at,
    status: row.status,
    action: actionFromLocalSolana(row.kind, row.amount),
    summary: row.kind === "swap" && row.received ? `${row.amount} → ${row.received}` : row.amount,
    local: true,
    vaultVerified: !imported && (cluster === "mainnet-beta" || cluster === "devnet"),
    schemeHint: imported ? "ed25519" : cluster === "mainnet-beta" || cluster === "devnet" ? "falcon" : undefined,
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

function fromStarknet(
  item: HistoryItem,
  accountStatus: ActivitySourceItem["accountStatus"],
  upgradedAt: number | undefined,
  noteScheme?: ActivitySourceItem["schemeHint"],
): ActivitySourceItem {
  const signed = item.kind !== "receive";
  const time = item.time ? item.time * 1000 : null;
  const action = actionFromStarknet(item.kind, item.label);
  const summary = item.label || (item.symbol ? item.symbol : undefined);
  const draft: ActivitySourceItem = {
    id: item.hash,
    chain: "starknet",
    starknetNetwork: starknetNetworkOf(IS_MAINNET),
    time,
    status: item.status,
    action,
    summary,
    signedByAccount: signed,
    accountStatus,
    upgradedAt,
  };
  const recorded = noteScheme === "starknet-pq" || noteScheme === "starknet-classical" ? noteScheme : undefined;
  const schemeHint = !signed
    ? undefined
    : recorded
      ?? (starknetSchemeForNote(`${item.label ?? ""} ${action}`, accountStatus) === "starknet-classical"
        || (upgradedAt != null && time != null && time < upgradedAt)
        ? "starknet-classical"
        : accountStatus === "hybrid" && upgradedAt != null && time != null && time >= upgradedAt
          ? "starknet-pq"
          : accountStatus === "classical" ? "starknet-classical" : undefined);
  return { ...draft, schemeHint };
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

async function inspectTx(url: string, signature: string): Promise<{ programs: string[]; vectorIxs: number[] }> {
  try {
    const tx = await clusterRpc<Parameters<typeof inspectSolanaTransaction>[0]>(url, "getTransaction", [signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1 }]);
    return inspectSolanaTransaction(tx);
  } catch {
    return { programs: [], vectorIxs: [] };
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
      signedByAccount: /^Sent\b|^Migrate\b/i.test(row.title),
      schemeHint: /^Sent\b|^Migrate\b/i.test(row.title) ? "mldsa" as const : undefined,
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
        const inspected = await inspectTx(url, item.signature);
        const programs = inspected.programs;
        const vectorIx = programs.includes(VECTOR_PROGRAM_ID);
        const row: ActivitySourceItem = {
          id: item.signature,
          chain: "solana",
          cluster: "vector",
          time: item.blockTime ?? null,
          status: item.err ? "failed" : "confirmed",
          action: "Send",
          summary: "Vector",
          programs,
          vectorIxs: inspected.vectorIxs,
          signedByAccount: vectorIx,
        };
        const migrate = isVectorMigrate(row);
        const mldsa = !migrate && programs.includes(MLDSA44_VERIFIER_ID);
        out.push({
          ...row,
          action: migrate ? "Vector Migrate" : "Send",
          summary: migrate ? "Ed25519 to ML-DSA-44" : mldsa ? "Vector" : "Vector · Ed25519",
          schemeHint: migrate ? "ed25519" : mldsa ? "mldsa" : "ed25519",
        });
      }
    }
    return out;
  }
  const imported = (await store.getAccounts()).find((row) => row.id === accountId);
  if (imported?.origin === "imported-solana") {
    const { importedHistory } = await import("./imported.js");
    const rows = await importedHistory(accountId);
    return rows.map((row) => ({
      id: row.signature,
      chain: "solana" as const,
      cluster,
      time: row.time,
      status: row.status === "failed" ? "failed" as const : "confirmed" as const,
      action: "Send",
      summary: row.detail,
      signedByAccount: true,
      vaultVerified: false,
      schemeHint: "ed25519" as const,
    }));
  }
  const rows = await solana.vaultHistory(accountId, index);
  return rows.map((row) => fromVaultHistory(row, cluster));
}

async function loadStarknetChain(accountId: string): Promise<ActivitySourceItem[]> {
  const acc = await wallet.getAccount(accountId);
  const page = await wallet.accountHistory(accountId, 25);
  const notes = ((await store.getLocal("txNotes")) ?? []).filter((note) => note.accountId === accountId);
  const noteByHash = new Map(notes.map((note) => {
    try { return [BigInt(note.hash).toString(16), note] as const; } catch { return [note.hash.toLowerCase(), note] as const; }
  }));
  const upgradedAt = acc.upgradedAt ?? upgradeTimeFromStarknetHistory(page.items);
  return page.items.map((item) => {
    let note;
    try { note = noteByHash.get(BigInt(item.hash).toString(16)); } catch { note = noteByHash.get(item.hash.toLowerCase()); }
    return fromStarknet(item, acc.status, upgradedAt, note?.schemeHint);
  });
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
    const imported = (await store.getAccounts()).find((row) => row.id === accountId)?.origin === "imported-solana";
    solanaLocal = recorded.map((row) => localFromSolana(row, cluster, imported));
  } catch { /* local vault sends still load from walletActivity below */ }

  const notes = ((await store.getLocal("txNotes")) ?? []).filter((note) => note.accountId === accountId);
  let accountStatus: ActivitySourceItem["accountStatus"];
  let upgradedAt: number | undefined;
  try {
    const acc = await wallet.getAccount(accountId);
    accountStatus = acc.status;
    upgradedAt = acc.upgradedAt;
  } catch { accountStatus = undefined; }
  const starknetNotes: ActivitySourceItem[] = notes.map((note) => {
    const action = actionFromStarknet(note.kind ?? "call", note.label);
    const schemeHint = note.schemeHint
      ?? (upgradedAt != null && note.at < upgradedAt
        ? "starknet-classical" as const
        : starknetSchemeForNote(note.label, note.accountStatus ?? (upgradedAt != null ? accountStatus : undefined)));
    return {
      id: note.hash,
      chain: "starknet" as const,
      starknetNetwork: starknetNetworkOf(IS_MAINNET),
      time: note.at,
      status: "pending" as const,
      action,
      summary: note.label,
      local: true,
      signedByAccount: true,
      accountStatus: note.accountStatus ?? accountStatus,
      upgradedAt,
      schemeHint,
    };
  });

  const local = [...solanaLocal, ...localRows.map(localFromWallet), ...starknetNotes];

  let solanaChain: ActivitySourceItem[] | { error: string } = [];
  try {
    solanaChain = await loadSolanaChain(accountId, index, cluster);
  } catch (error) {
    solanaChain = { error: error instanceof Error ? error.message : "Could not reach Solana." };
  }

  let starknetChain: ActivitySourceItem[] | { error: string } = [];
  try {
    const imported = (await store.getAccounts()).find((row) => row.id === accountId)?.origin === "imported-solana";
    if (accountId && !imported) starknetChain = await loadStarknetChain(accountId);
  } catch (error) {
    starknetChain = { error: error instanceof Error ? error.message : "Could not reach Starknet." };
  }

  let xlayerChain: ActivitySourceItem[] | { error: string } = [];
  try {
    const imported = (await store.getAccounts()).find((row) => row.id === accountId)?.origin === "imported-solana";
    if (accountId && !imported) {
      const rows = await xlayer.listActivity(accountId, index);
      xlayerChain = rows.map((row) => ({
        id: row.hash,
        chain: "xlayer" as const,
        time: row.at,
        status: row.status,
        action: row.action,
        summary: row.summary,
        signedByAccount: row.action !== "Receive",
      }));
    }
  } catch (error) {
    xlayerChain = { error: error instanceof Error ? error.message : "Could not reach X Layer." };
  }

  const assembled = assembleActivityFeed({ local, solana: solanaChain, starknet: starknetChain, xlayer: xlayerChain, filter });
  return {
    ...assembled,
    cluster,
    clusterLabel: SOLANA_CLUSTERS[cluster].label,
  };
}
