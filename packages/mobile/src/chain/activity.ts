import { parseChainTransaction, parseSignatureList, type ChainActivity } from "../../../extension/src/shared/solana-history";
import { rpc } from "./rpc";
import { symbolFor } from "./tokens";
import { formatUsd } from "../amount";
import { usdPriceFor } from "../price";
import type { Network } from "./networks";

/** A row from any of the three networks. No `network` means Solana. */
export interface ActivityItem extends ChainActivity {
  network?: Network;
  /** The coin that moved, when it is known by address and not only by its symbol. */
  mint?: string;
  /** Sent, and not confirmed yet. */
  pending?: boolean;
}

export async function loadActivity(address: string): Promise<ChainActivity[]> {
  const list = await rpc<unknown>("getSignaturesForAddress", [address, { limit: 20 }]);
  const rows = parseSignatureList(list);
  const times = new Map<string, number>();
  if (Array.isArray(list)) {
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const signature = String((item as { signature?: unknown }).signature ?? "");
      const blockTime = (item as { blockTime?: unknown }).blockTime;
      if (signature && typeof blockTime === "number") times.set(signature, blockTime * 1000);
    }
  }
  const out: ChainActivity[] = [];
  for (const row of rows) {
    try {
      const raw = await rpc<unknown>("getTransaction", [row.signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1 }]);
      const parsed = parseChainTransaction(row.signature, raw as never, address, {
        EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "USDC",
      });
      if (parsed) {
        out.push(parsed.time == null && times.has(row.signature) ? { ...parsed, time: times.get(row.signature)! } : parsed);
        continue;
      }
    } catch {
      /* keep a short row when the body cannot be read */
    }
    out.push({
      signature: row.signature,
      slot: row.slot,
      time: times.get(row.signature) ?? null,
      status: row.err ? "failed" : "confirmed",
      title: row.err ? "Failed transaction" : "Transaction",
      detail: row.signature.slice(0, 8),
      programs: [],
    });
  }
  return out;
}

export function activitySymbol(mint: string): string {
  return symbolFor(mint);
}

export type ActivityKind = "sent" | "received" | "swapped" | "vault" | "failed";

export function activityKind(row: ChainActivity): ActivityKind {
  if (row.status === "failed" || /^Failed/i.test(row.title)) return "failed";
  if (/^Swapped\b/i.test(row.title) || row.detail === "Swap") return "swapped";
  if (/^Sent\b/i.test(row.title)) return "sent";
  if (/^Received\b/i.test(row.title)) return "received";
  return "vault";
}

export function activityAmount(row: ChainActivity): string {
  const match = row.title.match(/^(?:Sent|Received|Swapped)\s+([0-9.,<]+)\s+(\S+)/);
  if (!match) return row.title;
  const sign = activityKind(row) === "received" ? "+" : activityKind(row) === "sent" ? "−" : "";
  return `${sign}${match[1]} ${match[2]}`;
}

export function activityUsd(row: ActivityItem, prices: Record<string, number>): string | null {
  const match = row.title.match(/^(?:Sent|Received|Swapped)\s+([0-9.,]+)\s+(\S+)/);
  if (!match) return null;
  const amount = Number(match[1]!.replace(/,/g, ""));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const symbol = match[2]!.toUpperCase();
  const mint = symbol === "SOL" ? "SOL" : symbol === "USDC" ? "USDC" : symbol;
  const price = usdPriceFor(row.mint ? row.mint : mint === "USDC" ? "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" : mint, prices);
  if (price == null) return null;
  return formatUsd(amount * price);
}

export function activityParty(row: ChainActivity): string {
  const fromDetail = row.detail.match(/^(?:To|From)\s+(\S+)/);
  if (fromDetail?.[1]) {
    const value = fromDetail[1];
    return value.length > 12 ? `${value.slice(0, 4)}…${value.slice(-4)}` : value;
  }
  return row.signature.length > 12 ? `${row.signature.slice(0, 4)}…${row.signature.slice(-4)}` : row.signature;
}

function startOfDay(ms: number): number {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

export function activityDateLabel(time: number | null, now = Date.now()): string {
  if (time == null) return "Earlier";
  const today = startOfDay(now);
  const day = startOfDay(time);
  if (day === today) return "Today";
  if (day === today - 86_400_000) return "Yesterday";
  return new Date(time).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function groupActivityByDate<R extends ChainActivity>(rows: R[], now = Date.now()): { label: string; rows: R[] }[] {
  const groups: { label: string; rows: R[] }[] = [];
  for (const row of rows) {
    const label = activityDateLabel(row.time, now);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.rows.push(row);
    else groups.push({ label, rows: [row] });
  }
  return groups;
}

/** Newest first. A row whose time is not known yet goes last, under "Earlier". */
export function mergeActivity(...lists: (ActivityItem[] | null)[]): ActivityItem[] {
  return lists.flatMap((rows) => rows ?? []).sort((a, b) => (b.time ?? 0) - (a.time ?? 0));
}
