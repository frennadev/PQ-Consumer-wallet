// Transaction history from the chain: Transfer events into and out of the account, grouped by
// transaction. Every transaction the account sends pays its fee as a STRK Transfer to the
// sequencer, so the outgoing scan also finds deploys, upgrades, swaps and dapp calls; their
// receipts (read once, kept) add the other tokens they moved and whether they reverted.
import type { HistoryItem, TxNote } from "../shared/types.js";

export const TRANSFER_KEY = "0x99cd8bde557814842a3121e8ddfd433a539b8c9f14bf31ebf108d12e6196e9";
/** Fee recipient on mainnet and Sepolia (checked Dec 8, 2026: the blocks' sequencer_address). */
export const FEE_RECIPIENT = "0x1176a1bd84444c89232ec27754698e5d2e7e1a7f1539f12027f28b23ec9f3d8";

export interface RawEvent {
  /** "STRK", "ETH", or the token contract address (normalized hex) for any other token. */
  token: string;
  from: string;
  to: string;
  value: bigint;
  hash: string;
  block: number;
  /** Position of the event in its transaction, when the node says (RPC 0.10 `event_index`). */
  idx?: number;
  /** Which scan filter found it (wallet.ts scanTransfers): the same event can come from two. */
  src?: number;
}

/** What a transaction's receipt said, kept per hash: receipts never change once accepted. */
export interface ReceiptInfo {
  /** False when the transaction reverted (the fee was still charged). */
  ok: boolean;
  reason?: string;
  /** Every token Transfer in it that touches the account (fee included), when it succeeded. */
  moves?: { token: string; from: string; to: string; value: string }[];
  /** The fee actually charged and its token ("STRK" for v3, "ETH" for old transactions). */
  fee?: { token: string; amount: string };
}

const eq = (a: string, b: string) => { try { return BigInt(a) === BigInt(b); } catch { return false; } };
export const normHash = (h: string) => "0x" + BigInt(h).toString(16);

/**
 * Parses one emitted event. Current tokens emit keys [Transfer, from, to] and data [low, high];
 * events from the pre-Cairo-1 ETH contract carry everything in data.
 */
export function parseTransfer(token: string, e: { keys: string[]; data: string[]; transaction_hash: string; block_number?: number; event_index?: number }): RawEvent | null {
  if (e.block_number == null || !e.keys?.length || !eq(e.keys[0], TRANSFER_KEY)) return null;
  let from: string, to: string, low: string, high: string;
  if (e.keys.length >= 3 && e.data.length >= 2) [from, to, low, high] = [e.keys[1], e.keys[2], e.data[0], e.data[1]];
  else if (e.keys.length === 1 && e.data.length >= 4) [from, to, low, high] = [e.data[0], e.data[1], e.data[2], e.data[3]];
  else return null;
  try {
    const t: RawEvent = { token, from, to, value: BigInt(low) + (BigInt(high) << 128n), hash: normHash(e.transaction_hash), block: e.block_number };
    if (typeof e.event_index === "number") t.idx = e.event_index;
    return t;
  } catch { return null; }
}

/** Token transfers in a receipt's events that touch `account`. `keyOf` maps a contract to "STRK"/"ETH"/address. */
export function movesFromReceipt(events: { from_address?: string; keys?: string[]; data?: string[] }[], account: string, keyOf: (address: string) => string): ReceiptInfo["moves"] {
  const out: NonNullable<ReceiptInfo["moves"]> = [];
  for (const e of events ?? []) {
    if (!e.from_address || !e.keys?.length) continue;
    const t = parseTransfer(keyOf(e.from_address), { keys: e.keys, data: e.data ?? [], transaction_hash: "0x0", block_number: 0 });
    if (!t || !(eq(t.from, account) || eq(t.to, account))) continue;
    out.push({ token: t.token, from: t.from, to: t.to, value: t.value.toString() });
  }
  return out;
}

/** A revert reason short enough for one line: the innermost readable message. */
export function shortReason(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const s = String(raw);
  // Cairo panics end with the felt decoded as text in quotes or parentheses, e.g. ('u256_sub Overflow').
  const quoted = [...s.matchAll(/\('([^']{2,80})'\)|"([^"]{2,80})"/g)].map((m) => m[1] ?? m[2]).filter((x) => !/^0x[0-9a-f]+$/i.test(x));
  const pick = quoted.length ? quoted[quoted.length - 1]! : s.split("\n").map((l) => l.trim()).filter(Boolean).pop() ?? s;
  return pick.length > 120 ? pick.slice(0, 117) + "…" : pick;
}

interface Side { token: string; amount: bigint; counterparty: string }

/** Per token: how much left (or came in) and the biggest counterparty. Largest token first. */
function sides(list: RawEvent[], account: string, dir: "out" | "in"): Side[] {
  const by = new Map<string, { amount: bigint; best: RawEvent }>();
  for (const e of list) {
    const k = e.token;
    const cur = by.get(k);
    if (!cur) by.set(k, { amount: e.value, best: e });
    else { cur.amount += e.value; if (e.value > cur.best.value) cur.best = e; }
  }
  return [...by.entries()]
    .map(([token, v]) => ({ token, amount: v.amount, counterparty: dir === "out" ? v.best.to : v.best.from }))
    .sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0));
}

/**
 * Groups transfers by transaction and turns each into one history line, newest first. Receipt
 * moves (when known) replace the scanned events of that transaction, since they include every
 * token. Zero-value transfers are ignored (a common address-poisoning trick).
 */
export function summarize(events: RawEvent[], account: string, notes: TxNote[] = [], receipts: Record<string, ReceiptInfo> = {}): HistoryItem[] {
  const byTx = new Map<string, RawEvent[]>();
  // The same event can come back from more than one filter (a self-transfer, STRK in the any-token
  // scan), but two identical transfers in one transaction are two events. With the node's event
  // index that is exact; without it, keep as many copies as the one filter that saw the most.
  const base = (e: RawEvent) => `${normHash(e.hash)}|${e.token}|${BigInt(e.from)}|${BigInt(e.to)}|${e.value}`;
  const most = new Map<string, number>();
  const perSrc = new Map<string, number>();
  for (const e of events) {
    if (e.idx != null || e.src == null) continue; // no source known: one copy, as before
    const k = `${base(e)}|${e.src}`;
    const n = (perSrc.get(k) ?? 0) + 1;
    perSrc.set(k, n);
    most.set(base(e), Math.max(most.get(base(e)) ?? 0, n));
  }
  const seen = new Set<string>();
  const kept = new Map<string, number>();
  for (const e of events) {
    const b = base(e);
    if (e.idx != null) {
      const k = `${b}|#${e.idx}`;
      if (seen.has(k)) continue;
      seen.add(k);
    } else {
      const n = kept.get(b) ?? 0;
      if (n >= (most.get(b) ?? 1)) continue;
      kept.set(b, n + 1);
    }
    const h = normHash(e.hash);
    const list = byTx.get(h) ?? [];
    list.push(e);
    byTx.set(h, list);
  }
  const noteOf = new Map(notes.map((n) => [normHash(n.hash), n]));
  const items: HistoryItem[] = [];
  for (const [hash, scanned] of byTx) {
    const rc = receipts[hash];
    const block = scanned[0].block;
    const isFee = (e: RawEvent) => e.token === "STRK" && eq(e.from, account) && eq(e.to, FEE_RECIPIENT);
    let fee = scanned.filter(isFee).reduce((s, e) => s + e.value, 0n);
    let list: RawEvent[] = rc?.moves ? rc.moves.map((m) => ({ ...m, value: BigInt(m.value), hash, block })) : scanned;
    if (rc?.fee) {
      // The receipt names the fee exactly: take out the one transfer that paid it, wherever it went
      // (the sequencer address differs between networks and devnets).
      const amount = BigInt(rc.fee.amount);
      const idx = list.map((e, k) => [e, k] as const).reverse().find(([e]) => e.token === rc.fee!.token && eq(e.from, account) && e.value === amount)?.[1];
      if (idx !== undefined) list = list.filter((_, k) => k !== idx);
      if (rc.fee.token === "STRK") fee = amount;
    }
    const moves = list.filter((e) => !isFee(e) && e.value > 0n);
    const out = sides(moves.filter((e) => eq(e.from, account) && !eq(e.to, account)), account, "out");
    const inn = sides(moves.filter((e) => eq(e.to, account) && !eq(e.from, account)), account, "in");
    const note = noteOf.get(hash);
    const base: HistoryItem = { hash, block, kind: "call", status: rc && !rc.ok ? "reverted" : "confirmed", fee: fee ? fee.toString() : undefined, label: note?.label };
    if (rc && !rc.ok) {
      base.reason = shortReason(rc.reason);
      // Nothing moved; say what it tried to do, from the wallet's own note.
      if (note?.token && note.amount) Object.assign(base, { kind: "send", token: note.token, amount: note.amount, counterparty: note.to });
      items.push(base);
      continue;
    }
    if (out.length && inn.length) {
      items.push({ ...base, kind: "swap", token: out[0].token, amount: out[0].amount.toString(), counterparty: out[0].counterparty, in: { token: inn[0].token, amount: inn[0].amount.toString() } });
    } else if (out.length) {
      items.push({ ...base, kind: "send", token: out[0].token, amount: out[0].amount.toString(), counterparty: out[0].counterparty, more: out.length > 1 ? out.length - 1 : undefined });
    } else if (inn.length) {
      items.push({ ...base, kind: "receive", token: inn[0].token, amount: inn[0].amount.toString(), counterparty: inn[0].counterparty, more: inn.length > 1 ? inn.length - 1 : undefined });
    } else {
      items.push(base);
    }
  }
  for (const it of items) for (const k of Object.keys(it) as (keyof HistoryItem)[]) if (it[k] === undefined) delete it[k];
  return items.sort((a, b) => b.block - a.block);
}

/** How long a sent transaction the chain has not returned stays listed (failed ones stay too). */
export const NOTE_PENDING_MS = 30 * 60_000;
export const NOTE_FAILED_MS = 24 * 60 * 60_000;
/** A sent transaction no node knows this long after sending was dropped (nothing was sent). */
export const DROPPED_AFTER_MS = 3 * 60_000;

/**
 * Lines for transactions this wallet sent that the chain scan has not returned yet. `status`
 * holds what the node said about each (by normalized hash): still on its way, reverted, rejected,
 * or unknown (not found: dropped once it stays unknown for a few minutes).
 */
export function pendingFromNotes(
  notes: TxNote[], items: HistoryItem[], now: number,
  status: Record<string, { state: string; reason?: string }> = {},
): HistoryItem[] {
  const known = new Set(items.map((i) => i.hash));
  const shown = new Set<string>();
  const out: HistoryItem[] = [];
  for (const n of [...notes].sort((a, b) => b.at - a.at)) {
    const hash = normHash(n.hash);
    if (known.has(hash) || shown.has(hash)) continue;
    const s = status[hash];
    const age = now - n.at;
    const dropped = s?.state === "unknown" && age > DROPPED_AFTER_MS;
    const failed = s?.state === "reverted" || s?.state === "rejected" || dropped;
    const landed = s?.state === "succeeded";
    if (age > (failed || landed ? NOTE_FAILED_MS : NOTE_PENDING_MS)) continue;
    shown.add(hash);
    const item: HistoryItem = {
      hash, block: Number.MAX_SAFE_INTEGER, time: Math.floor(n.at / 1000),
      // On chain but outside the blocks scanned so far ("Load older" reaches it): confirmed.
      status: s?.state === "reverted" ? "reverted" : failed ? "failed" : landed ? "confirmed" : "pending",
      pending: (!failed && !landed) || undefined,
      label: n.label,
      kind: n.kind === "swap" ? "swap" : n.token ? "send" : "call",
      token: n.token, amount: n.amount, counterparty: n.kind === "swap" ? undefined : n.to,
    };
    if (n.kind === "swap" && n.inToken) item.in = { token: n.inToken };
    if (failed) item.reason = s?.state === "rejected" ? "The network did not accept it" + (s.reason ? `: ${shortReason(s.reason)}` : "") : dropped ? "The network did not pick it up. Nothing was sent." : shortReason(s?.reason);
    for (const k of Object.keys(item) as (keyof HistoryItem)[]) if (item[k] === undefined) delete item[k];
    out.push(item);
  }
  return out;
}

/**
 * What a transaction did, read from the transaction itself, for history lines this wallet has no note for
 * (sent before notes existed, from another wallet, or a note that was lost). `names` maps selectors
 * (normalized hex) to entrypoint names. Returns null when it is just some contract call.
 */
export function labelFromTx(tx: { type?: string; calldata?: string[] } | null | undefined, account: string, names: Map<string, string>): string | null {
  if (!tx) return null;
  if (tx.type === "DEPLOY_ACCOUNT") return "Deployed account";
  if (tx.type !== "INVOKE" || !tx.calldata?.length) return null;
  // Cairo 1 multicall: [count, (to, selector, data_len, ...data) * count].
  const d = tx.calldata;
  const calls: { to: string; name: string | undefined; data: string[] }[] = [];
  try {
    let i = 1;
    for (let k = 0, n = Number(BigInt(d[0])); k < n && k < 32; k++) {
      const len = Number(BigInt(d[i + 2]));
      calls.push({ to: d[i], name: names.get(normHash(d[i + 1])), data: d.slice(i + 3, i + 3 + len) });
      i += 3 + len;
    }
  } catch { return null; }
  if (!calls.length) return null;
  const has = (n: string) => calls.some((c) => c.name === n);
  if (has("migrate")) return has("upgrade") ? "Hybrid upgrade" : "Registered keys";
  if (has("finish_rollback")) return "Returned to classical";
  if (has("rotate_ecdsa_public_key") || has("rotate_falcon_public_key")) return "Rotated keys";
  if (has("set_verifier_class_hash")) return "Verifier update";
  if (calls.length === 1 && calls[0].name === "transfer" && calls[0].data[0] && eq(calls[0].data[0], account)) return "Test transfer";
  if (calls.every((c) => c.name === "approve")) return "Token approval";
  if (has("multi_route_swap") || has("swap_exact_token_to") || has("swap")) return "Swap";
  return null;
}
