// What a transaction does to the account's tokens, read from its simulation (the same one that
// prices the fee): token transfers in and out, plus ERC-20 allowances it grants. Shown in the
// approval window as "You send / You receive / Allows", like other wallets.
import { num } from "starknet";
import { TRANSFER_KEY } from "./history.js";

const eq = (a: string, b: string) => { try { return BigInt(a) === BigInt(b); } catch { return false; } };
const U128 = 1n << 128n;

export interface Transfer { token: string; from: string; to: string; value: bigint }

/** Transfer events emitted anywhere in a call tree (an execute_invocation of a simulated trace). */
export function transfersInTrace(invocation: any, out: Transfer[] = []): Transfer[] {
  if (!invocation || typeof invocation !== "object") return out;
  const token = invocation.contract_address;
  for (const e of invocation.events ?? []) {
    const keys: string[] = e.keys ?? [];
    const data: string[] = e.data ?? [];
    if (!token || !keys.length || !eq(keys[0], TRANSFER_KEY)) continue;
    // Cairo 1 tokens index from/to as keys; older ones put everything in data.
    if (keys.length >= 3 && data.length >= 2) out.push({ token, from: keys[1], to: keys[2], value: BigInt(data[0]) + (BigInt(data[1]) << 128n) });
    else if (keys.length === 1 && data.length >= 4) out.push({ token, from: data[0], to: data[1], value: BigInt(data[2]) + (BigInt(data[3]) << 128n) });
  }
  for (const c of invocation.calls ?? []) transfersInTrace(c, out);
  return out;
}

/** Net change per token for `account` (positive = received). Zero nets are left out. */
export function netChanges(transfers: Transfer[], account: string): Map<string, bigint> {
  const net = new Map<string, bigint>();
  for (const t of transfers) {
    const key = num.toHex(t.token);
    let d = 0n;
    if (eq(t.to, account)) d += t.value;
    if (eq(t.from, account)) d -= t.value;
    if (d) net.set(key, (net.get(key) ?? 0n) + d);
  }
  for (const [k, v] of net) if (v === 0n) net.delete(k);
  return net;
}

export interface Allowance { token: string; spender: string; amount: bigint; unlimited: boolean }

/** ERC-20 `approve` / `increase_allowance` calls: who may spend how much of which token. */
export function allowancesInCalls(calls: { contractAddress: string; entrypoint: string; calldata: string[] }[]): Allowance[] {
  const out: Allowance[] = [];
  for (const c of calls) {
    const ep = c.entrypoint;
    // ERC-20 approve(spender, u256) is exactly 3 felts. ERC-721 approve(to, token_id) looks the
    // same: the caller (wallet.ts tokenEffects) keeps only contracts that answer as ERC-20 tokens.
    if (!["approve", "increase_allowance", "increaseAllowance"].includes(ep) || c.calldata.length !== 3) continue;
    const low = BigInt(c.calldata[1]);
    const high = BigInt(c.calldata[2]);
    const amount = low + (high << 128n);
    out.push({ token: num.toHex(c.contractAddress), spender: num.toHex(c.calldata[0]), amount, unlimited: high >= U128 / 2n || amount >= (U128 * U128) / 2n });
  }
  return out;
}

/** Tokens that sent `account` something in a list of receipt events (both Transfer layouts). */
export function tokensReceived(events: { from_address?: string; keys?: string[]; data?: string[] }[], account: string): string[] {
  const out = new Set<string>();
  for (const e of events) {
    const keys = e.keys ?? [];
    const data = e.data ?? [];
    if (!e.from_address || !keys.length || !eq(keys[0], TRANSFER_KEY)) continue;
    const to = keys.length >= 3 ? keys[2] : keys.length === 1 && data.length >= 4 ? data[1] : undefined;
    if (to && eq(to, account)) out.add(num.toHex(e.from_address));
  }
  return [...out];
}
