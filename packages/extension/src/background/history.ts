// Transaction history from the chain: STRK and ETH Transfer events into and out of the account,
// grouped by transaction. Every transaction the account sends pays its fee as a STRK Transfer to
// the sequencer, so the outgoing scan also finds deploys, upgrades and dapp calls.
import type { HistoryItem, TxNote } from "../shared/types.js";

export const TRANSFER_KEY = "0x99cd8bde557814842a3121e8ddfd433a539b8c9f14bf31ebf108d12e6196e9";
/** Fee recipient on mainnet and Sepolia (checked Dec 8, 2026: the blocks' sequencer_address). */
export const FEE_RECIPIENT = "0x1176a1bd84444c89232ec27754698e5d2e7e1a7f1539f12027f28b23ec9f3d8";

export interface RawEvent {
  token: "STRK" | "ETH";
  from: string;
  to: string;
  value: bigint;
  hash: string;
  block: number;
}

const eq = (a: string, b: string) => { try { return BigInt(a) === BigInt(b); } catch { return false; } };
export const normHash = (h: string) => "0x" + BigInt(h).toString(16);

/**
 * Parses one emitted event. Current STRK and ETH emit keys [Transfer, from, to] and data
 * [low, high]; events from the pre-Cairo-1 ETH contract carry everything in data.
 */
export function parseTransfer(token: "STRK" | "ETH", e: { keys: string[]; data: string[]; transaction_hash: string; block_number?: number }): RawEvent | null {
  if (e.block_number == null || !e.keys.length || !eq(e.keys[0], TRANSFER_KEY)) return null;
  let from: string, to: string, low: string, high: string;
  if (e.keys.length >= 3 && e.data.length >= 2) [from, to, low, high] = [e.keys[1], e.keys[2], e.data[0], e.data[1]];
  else if (e.keys.length === 1 && e.data.length >= 4) [from, to, low, high] = [e.data[0], e.data[1], e.data[2], e.data[3]];
  else return null;
  return { token, from, to, value: BigInt(low) + (BigInt(high) << 128n), hash: normHash(e.transaction_hash), block: e.block_number };
}

/** Groups transfers by transaction and turns each into one history line. Newest first. */
export function summarize(events: RawEvent[], account: string, notes: TxNote[] = []): HistoryItem[] {
  const byTx = new Map<string, RawEvent[]>();
  const seen = new Set<string>();
  for (const e of events) {
    // The same event comes back from both the "from" and the "to" scan when it is a self-transfer.
    const k = `${e.hash}|${e.token}|${e.from}|${e.to}|${e.value}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const h = normHash(e.hash);
    const list = byTx.get(h) ?? [];
    list.push(e);
    byTx.set(h, list);
  }
  const noteOf = new Map(notes.map((n) => [normHash(n.hash), n]));
  const items: HistoryItem[] = [];
  for (const [hash, list] of byTx) {
    const fee = list.filter((e) => e.token === "STRK" && eq(e.from, account) && eq(e.to, FEE_RECIPIENT)).reduce((s, e) => s + e.value, 0n);
    const moves = list.filter((e) => !(e.token === "STRK" && eq(e.from, account) && eq(e.to, FEE_RECIPIENT)));
    const out = moves.filter((e) => eq(e.from, account) && !eq(e.to, account));
    const inn = moves.filter((e) => eq(e.to, account) && !eq(e.from, account));
    const note = noteOf.get(hash);
    const base = { hash, block: list[0].block, fee: fee ? fee.toString() : undefined, label: note?.label };
    const biggest = (l: RawEvent[]) => l.reduce((a, b) => (b.value > a.value ? b : a));
    if (out.length && !inn.length) {
      const m = biggest(out);
      items.push({ ...base, kind: "send", token: m.token, amount: m.value.toString(), counterparty: m.to });
    } else if (inn.length && !out.length) {
      const m = biggest(inn);
      items.push({ ...base, kind: "receive", token: m.token, amount: m.value.toString(), counterparty: m.from });
    } else {
      items.push({ ...base, kind: "call" });
    }
  }
  return items.sort((a, b) => b.block - a.block);
}

/** Notes for transactions this wallet sent that the chain scan has not returned yet. */
export function pendingFromNotes(notes: TxNote[], items: HistoryItem[], now: number): HistoryItem[] {
  const known = new Set(items.map((i) => i.hash));
  return notes
    .filter((n) => !known.has(normHash(n.hash)) && now - n.at < 30 * 60_000)
    .sort((a, b) => b.at - a.at)
    .map((n) => ({
      hash: normHash(n.hash), block: Number.MAX_SAFE_INTEGER, time: Math.floor(n.at / 1000), pending: true, label: n.label,
      kind: n.token ? "send" : "call", token: n.token, amount: n.amount, counterparty: n.to,
    }));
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
  if (calls.length === 1 && calls[0].name === "approve") return "Token approval";
  return null;
}
