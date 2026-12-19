// Unified Solana + Starknet activity: merge, dedupe, PQ badges, explorer URLs, filters.
// Pure: no network and no storage. Badges come only from real scheme metadata.

import { SOLANA_PROGRAM_ID, type SolanaCluster } from "./solana-net.js";
import { MLDSA44_VERIFIER_ID, VECTOR_PROGRAM_ID } from "./vector-mode.js";
import { IS_MAINNET } from "./network.js";

export type ActivityChain = "solana" | "starknet";
export type ActivityFilter = "all" | "solana" | "starknet";
export type ActivityStatus = "pending" | "confirmed" | "failed" | "reverted";
export type ActivityStatusLabel = "Confirmed" | "Failed" | "Pending";
export type PqBadge = "Falcon-512" | "ML-DSA-44" | "Starknet PQ";
export type SchemeLabel = PqBadge | "Solana" | "Ed25519" | "Starknet";
export type StarknetNet = "mainnet" | "sepolia";

export interface ActivitySourceItem {
  id: string;
  chain: ActivityChain;
  cluster?: SolanaCluster;
  starknetNetwork?: StarknetNet;
  /** Unix milliseconds. Missing while the chain has not given a time. */
  time: number | null;
  status: ActivityStatus;
  action: string;
  summary?: string;
  local?: boolean;
  programs?: string[];
  /** True when this transaction was verified by the Falcon vault program. */
  vaultVerified?: boolean;
  /** Known signing scheme from this wallet's own record or from chain metadata. */
  schemeHint?: "falcon" | "mldsa" | "ed25519" | "starknet-pq" | "starknet-classical";
  /** True when this account signed the transaction. Incoming transfers stay false. */
  signedByAccount?: boolean;
  accountStatus?: "undeployed" | "classical" | "hybrid";
}

export interface ActivityItem extends ActivitySourceItem {
  statusLabel: ActivityStatusLabel;
  badge: PqBadge | null;
  scheme: SchemeLabel;
  explorerUrl: string;
  when: string;
}

export interface ActivityFeedResult {
  items: ActivityItem[];
  captions: string[];
}

const EDGENET_EXPLORER = "https://explorer.solana.com/tx/";
const EDGENET_CLUSTER = "?cluster=custom&customUrl=https%3A%2F%2Fedgenet.solana.com";

export function statusLabel(status: ActivityStatus): ActivityStatusLabel {
  if (status === "pending") return "Pending";
  if (status === "failed" || status === "reverted") return "Failed";
  return "Confirmed";
}

export function relativeWhen(time: number | null, now = Date.now()): string {
  if (time == null || !Number.isFinite(time) || time <= 0) return "";
  const delta = Math.max(0, now - time);
  if (delta < 45_000) return "Just now";
  if (delta < 3_600_000) return `${Math.max(1, Math.round(delta / 60_000))}m ago`;
  if (delta < 86_400_000) return `${Math.max(1, Math.round(delta / 3_600_000))}h ago`;
  const d = new Date(time);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: sameYear ? undefined : "numeric" });
}

/** Exact block-explorer proof URL for a signature or Starknet hash. */
export function explorerUrl(item: Pick<ActivitySourceItem, "id" | "chain" | "cluster" | "starknetNetwork">): string {
  const id = item.id.trim();
  if (item.chain === "starknet") {
    const mainnet = (item.starknetNetwork ?? (IS_MAINNET ? "mainnet" : "sepolia")) === "mainnet";
    return `${mainnet ? "https://voyager.online/tx/" : "https://sepolia.voyager.online/tx/"}${id}`;
  }
  const cluster = item.cluster ?? "mainnet-beta";
  if (cluster === "edgenet") return `${EDGENET_EXPLORER}${id}${EDGENET_CLUSTER}`;
  if (cluster === "devnet" || cluster === "vector") return `https://explorer.solana.com/tx/${id}?cluster=devnet`;
  return `https://solscan.io/tx/${id}`;
}

function programsOf(item: ActivitySourceItem): string[] {
  return item.programs ?? [];
}

function vaultVerified(item: ActivitySourceItem): boolean {
  if (item.vaultVerified) return true;
  if (item.schemeHint === "falcon") return true;
  return programsOf(item).includes(SOLANA_PROGRAM_ID);
}

function vectorMldsa(item: ActivitySourceItem): boolean {
  if (item.schemeHint === "mldsa") return true;
  const programs = programsOf(item);
  return programs.includes(MLDSA44_VERIFIER_ID);
}

/**
 * PQ badge from real transaction or network metadata.
 * Plain Ed25519 spends, incoming transfers, and Vector migrate (still Ed25519) get no PQ badge.
 */
export function classifyPq(item: ActivitySourceItem): { badge: PqBadge | null; scheme: SchemeLabel } {
  if (item.chain === "starknet") {
    const hybrid = item.accountStatus === "hybrid" || item.schemeHint === "starknet-pq";
    if (hybrid && item.signedByAccount && item.schemeHint !== "starknet-classical") {
      return { badge: "Starknet PQ", scheme: "Starknet PQ" };
    }
    return { badge: null, scheme: "Starknet" };
  }

  const cluster = item.cluster ?? "mainnet-beta";
  if (cluster === "edgenet") {
    if (item.schemeHint === "mldsa" || (item.signedByAccount && item.local)) {
      return { badge: "ML-DSA-44", scheme: "ML-DSA-44" };
    }
    if (item.signedByAccount && item.schemeHint !== "ed25519") {
      return { badge: "ML-DSA-44", scheme: "ML-DSA-44" };
    }
    return { badge: null, scheme: "Ed25519" };
  }

  if (cluster === "vector") {
    if (vectorMldsa(item) && item.action !== "Vector Migrate") {
      return { badge: "ML-DSA-44", scheme: "ML-DSA-44" };
    }
    return { badge: null, scheme: "Ed25519" };
  }

  if (vaultVerified(item) && (cluster === "mainnet-beta" || cluster === "devnet")) {
    return { badge: "Falcon-512", scheme: "Falcon-512" };
  }
  return { badge: null, scheme: item.signedByAccount ? "Ed25519" : "Solana" };
}

export function actionFromLocalSolana(kind: string, amount?: string): string {
  if (kind === "swap") return "Swap";
  if (kind === "protect") return "Protect";
  if (kind === "vector-migrate") return "Vector Migrate";
  if (kind === "vector-transfer") return "Send";
  if (kind === "edgenet-send") return "Send";
  if (/protect/i.test(amount ?? "")) return "Protect";
  return "Send";
}

export function actionFromStarknet(kind: string, label?: string): string {
  const text = `${label ?? ""} ${kind}`;
  if (/upgrade|hybrid|migrat/i.test(text) && !/test transfer/i.test(text)) return "Starknet Upgrade";
  if (/deploy/i.test(text)) return "Deploy";
  if (/emergency|register/i.test(text)) return "Register keys";
  if (kind === "swap" || /swap/i.test(text)) return "Swap";
  if (kind === "receive") return "Receive";
  if (kind === "send") return "Send";
  if (kind === "call") return label?.trim() || "Contract call";
  return "Send";
}

export function actionFromChainTitle(title: string, detail?: string): string {
  const text = `${title} ${detail ?? ""}`;
  if (/protect/i.test(text)) return "Protect";
  if (/vector migrate|migrat/i.test(text) && /vector/i.test(text)) return "Vector Migrate";
  if (/swap/i.test(text)) return "Swap";
  if (/received/i.test(text)) return "Receive";
  if (/sent/i.test(text)) return "Send";
  return title.trim() || "Transaction";
}

function keyOf(item: ActivitySourceItem): string {
  const id = item.id.trim();
  if (item.chain === "starknet") {
    try { return `starknet:${BigInt(id).toString(16)}`; } catch { return `starknet:${id.toLowerCase()}`; }
  }
  return `solana:${id}`;
}

function richer(a: ActivitySourceItem, b: ActivitySourceItem): ActivitySourceItem {
  const time = Math.max(a.time ?? 0, b.time ?? 0) || a.time || b.time;
  const status = a.status === "pending" && b.status !== "pending" ? b.status
    : b.status === "pending" && a.status !== "pending" ? a.status
    : (a.local ? a.status : b.status);
  return {
    ...b,
    ...a,
    time: time || null,
    status,
    action: a.local && a.action ? a.action : (b.action || a.action),
    summary: a.summary || b.summary,
    programs: [...new Set([...(a.programs ?? []), ...(b.programs ?? [])])],
    vaultVerified: !!(a.vaultVerified || b.vaultVerified),
    schemeHint: a.schemeHint || b.schemeHint,
    signedByAccount: !!(a.signedByAccount || b.signedByAccount),
    accountStatus: a.accountStatus || b.accountStatus,
    local: !!(a.local || b.local),
    cluster: a.cluster || b.cluster,
    starknetNetwork: a.starknetNetwork || b.starknetNetwork,
  };
}

/** Deduplicate by chain + signature/hash, newest first. Local labels win; chain status wins over pending. */
export function mergeActivity(groups: ActivitySourceItem[][], now = Date.now()): ActivityItem[] {
  const map = new Map<string, ActivitySourceItem>();
  for (const group of groups) {
    for (const row of group) {
      if (!row?.id) continue;
      const key = keyOf(row);
      const prev = map.get(key);
      map.set(key, prev ? richer(prev, row) : row);
    }
  }
  const merged = [...map.values()].sort((a, b) => {
    const pending = Number(b.status === "pending") - Number(a.status === "pending");
    if (pending) return pending;
    return (b.time ?? 0) - (a.time ?? 0);
  });
  return merged.map((row) => {
    const pq = classifyPq(row);
    return {
      ...row,
      statusLabel: statusLabel(row.status),
      badge: pq.badge,
      scheme: pq.scheme,
      explorerUrl: explorerUrl(row),
      when: relativeWhen(row.time, now),
    };
  });
}

export function filterActivity(items: ActivityItem[], filter: ActivityFilter): ActivityItem[] {
  if (filter === "solana") return items.filter((row) => row.chain === "solana");
  if (filter === "starknet") return items.filter((row) => row.chain === "starknet");
  return items;
}

/**
 * Merge local + on-chain history. A failed chain still shows the other chain and local rows,
 * with a short caption. Never drops local history because RPC failed.
 */
export function assembleActivityFeed(input: {
  local: ActivitySourceItem[];
  solana: ActivitySourceItem[] | { error: string };
  starknet: ActivitySourceItem[] | { error: string };
  filter?: ActivityFilter;
  now?: number;
}): ActivityFeedResult {
  const captions: string[] = [];
  const solanaLocal = input.local.filter((row) => row.chain === "solana");
  const starknetLocal = input.local.filter((row) => row.chain === "starknet");
  const solanaChain = Array.isArray(input.solana) ? input.solana : [];
  const starknetChain = Array.isArray(input.starknet) ? input.starknet : [];
  if (!Array.isArray(input.solana)) captions.push("Couldn't reach Solana. Showing saved Solana activity.");
  if (!Array.isArray(input.starknet)) captions.push("Couldn't reach Starknet. Showing saved Starknet activity.");
  const items = filterActivity(
    mergeActivity([input.local, solanaChain, starknetChain, solanaLocal, starknetLocal], input.now),
    input.filter ?? "all",
  );
  return { items, captions };
}

export function starknetNetworkOf(isMainnet = IS_MAINNET): StarknetNet {
  return isMainnet ? "mainnet" : "sepolia";
}

export { VECTOR_PROGRAM_ID };
