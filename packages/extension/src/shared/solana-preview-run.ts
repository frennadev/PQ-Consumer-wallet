// Runs the pre-sign preview against an RPC: reads the accounts, simulates, and hands the
// result to solana-preview.ts. The transaction simulated is the vault wrap the wallet holds
// and will send, never the app's own message. A vault is a program account, so a message
// that names it as fee payer always fails with InvalidAccountForFee.
import { parseDappTransaction, type ParsedTx } from "./solana-dapp.js";
import {
  decodeInnerInstructions, previewTransactions, readMintDecimals, readTokenAccount, simulationParams, watchedAccounts,
  type MintMeta, type PreviewAccount, type RawInnerInstruction, type SignPreview, type TxSimulation,
} from "./solana-preview.js";
import { lookupAddresses } from "./solana-tx.js";
import { isExpiredSpend } from "./solana-ux.js";
import { b58encode } from "./solana-vault.js";

export type PreviewCall = <T>(method: string, params: unknown[]) => Promise<T>;

interface RpcAccountRow {
  lamports?: number | string;
  owner?: string;
  data?: [string, string] | string | null;
}

interface SimValue {
  err?: unknown;
  unitsConsumed?: number;
  accounts?: (RpcAccountRow | null)[] | null;
  innerInstructions?: { instructions?: RawInnerInstruction[] }[] | null;
}

/** Enough to read any token account or mint. Pool and order-book accounts can be 100 KB. */
const HEAD = { offset: 0, length: 166 };

function lamportsOfRow(value: number | string | undefined): bigint {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return BigInt(Math.trunc(value));
  if (typeof value === "string" && /^\d+$/.test(value)) return BigInt(value);
  return 0n;
}

export function base64Bytes(text: string): Uint8Array | null {
  try { return Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0)); }
  catch { return null; }
}

function bytesFromAccount(data: RpcAccountRow["data"]): Uint8Array | null {
  const text = Array.isArray(data) ? data[0] : typeof data === "string" ? data : "";
  return text ? base64Bytes(text) : null;
}

function toPreviewAccount(row: RpcAccountRow | null | undefined): PreviewAccount | null {
  if (!row) return null;
  return { lamports: lamportsOfRow(row.lamports), program: row.owner || "", data: bytesFromAccount(row.data) };
}

async function readAccounts(call: PreviewCall, addresses: string[]): Promise<Record<string, PreviewAccount | null>> {
  const out: Record<string, PreviewAccount | null> = {};
  for (let i = 0; i < addresses.length; i += 100) {
    const chunk = addresses.slice(i, i + 100);
    const res = await call<{ value?: (RpcAccountRow | null)[] }>("getMultipleAccounts", [chunk, { encoding: "base64", dataSlice: HEAD }]);
    const rows = res.value ?? [];
    if (rows.length < chunk.length) throw new Error("RPC error");
    chunk.forEach((address, index) => { out[address] = toPreviewAccount(rows[index]); });
  }
  return out;
}

/** Legacy, v0 with its lookup tables loaded, or v1. Null when it cannot be read. */
export async function parseWithTables(bytes: Uint8Array, call: PreviewCall): Promise<ParsedTx | null> {
  let read = parseDappTransaction(bytes);
  if (!read.ok && read.lookupKeys?.length) {
    const tables: Uint8Array[][] = [];
    for (const key of read.lookupKeys) {
      const info = await call<{ value: RpcAccountRow | null }>("getAccountInfo", [b58encode(key), { encoding: "base64" }]);
      const raw = bytesFromAccount(info.value?.data ?? null);
      if (!raw) return null;
      tables.push(lookupAddresses(raw));
    }
    read = parseDappTransaction(bytes, tables);
  }
  return read.ok ? read.tx : null;
}

async function simulate(call: PreviewCall, transaction: string, parsed: ParsedTx, watch: string[]): Promise<TxSimulation> {
  const run = async (inner: boolean) => {
    const result = await call<{ value?: SimValue }>("simulateTransaction", simulationParams(transaction, watch, inner));
    if (!result?.value) throw new Error("RPC error");
    return result.value;
  };
  let value: SimValue;
  try { value = await run(true); }
  catch (error) {
    // An older node rejects the innerInstructions option itself.
    if (!/innerInstructions|invalid param/i.test(error instanceof Error ? error.message : "")) throw error;
    value = await run(false);
  }
  const inner = decodeInnerInstructions(parsed.keys, value.innerInstructions ?? []);
  if (value.err) return { err: value.err, inner };
  if (!value.accounts || value.accounts.length < watch.length) return { unavailable: true, inner };
  const post: Record<string, PreviewAccount | null> = {};
  watch.forEach((address, index) => { post[address] = toPreviewAccount(value.accounts?.[index]); });
  return { err: null, unitsConsumed: value.unitsConsumed, post, inner };
}

/**
 * Preview one vault request. `wrapped` is the held transaction and `requested` is what the
 * app asked for, which is read only for warnings. A failed read or simulation still returns
 * those warnings, marked unavailable.
 */
export async function previewWrapped(args: {
  owner: string;
  purse: string;
  wrapped: Uint8Array;
  requested: ParsedTx[];
  call: PreviewCall;
  /** Signs the same request again. Used once, when the held signature is past its slot window. */
  rebuild?: () => Promise<Uint8Array>;
}): Promise<SignPreview> {
  const { owner, purse, requested, call } = args;
  let pre: Record<string, PreviewAccount | null> = {};
  const mints: Record<string, MintMeta> = {};
  const result = (transactions: ParsedTx[], simulations: TxSimulation[]) =>
    previewTransactions({ owner, purse, wrapped: true, requested, transactions, pre, simulations, mints });
  try {
    const attempt = async (bytes: Uint8Array): Promise<{ tx: ParsedTx; sim: TxSimulation } | null> => {
      const tx = await parseWithTables(bytes, call);
      if (!tx) return null;
      const present = new Set(tx.keys.map(b58encode));
      const writable = tx.instructions.flatMap((ix) => ix.accounts.filter((account) => account.writable).map((account) => b58encode(account.key)));
      pre = await readAccounts(call, [...new Set([owner, purse, ...writable])].filter((address) => present.has(address)));
      let text = "";
      for (const byte of bytes) text += String.fromCharCode(byte);
      return { tx, sim: await simulate(call, btoa(text), tx, watchedAccounts(owner, [tx], pre, purse, true)) };
    };
    let ran = await attempt(args.wrapped);
    if (ran?.sim.err && args.rebuild && isExpiredSpend(JSON.stringify(ran.sim.err))) ran = await attempt(await args.rebuild());
    if (!ran) return result([], []);

    const missing = new Set<string>();
    for (const account of [...Object.values(pre), ...Object.values(ran.sim.post ?? {})]) {
      const token = account && readTokenAccount(account.program, account.data);
      if (token) missing.add(b58encode(token.mint));
    }
    if (missing.size) {
      // Without decimals an amount would be shown in raw units, so a failure here is a failed preview.
      for (const [mint, account] of Object.entries(await readAccounts(call, [...missing]))) {
        const decimals = readMintDecimals(account?.data ?? null);
        if (decimals !== null) mints[mint] = { decimals };
      }
    }
    return result([ran.tx], [ran.sim]);
  } catch {
    return result([], []);
  }
}
