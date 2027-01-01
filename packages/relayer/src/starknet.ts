// Starknet JSON-RPC proxy. The Alchemy (or other keyed) URL stays in
// STARKNET_RPC_URL and is never written to a response or a log line.
import type http from "node:http";
import { RelayRefuse } from "./policy.js";

/** Methods the extension actually sends (reads, fee estimate/simulate, invoke, deploy). */
export const STARKNET_RPC_METHODS = new Set([
  "starknet_call",
  "starknet_getClassHashAt",
  "starknet_getClassAt",
  "starknet_getNonce",
  "starknet_getEvents",
  "starknet_blockNumber",
  "starknet_chainId",
  "starknet_specVersion",
  "starknet_estimateFee",
  "starknet_simulateTransactions",
  "starknet_getTransactionReceipt",
  "starknet_getTransactionStatus",
  "starknet_getTransactionByHash",
  "starknet_getBlockWithTxHashes",
  "starknet_addInvokeTransaction",
  "starknet_addDeployAccountTransaction",
]);

export const STARKNET_RPC_BATCH_LIMIT = 32;
export const STARKNET_RPC_BODY_LIMIT = 256 * 1024;

const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const ETH = "0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7";
/** hash.getSelectorFromName("balance_of") */
const BALANCE_OF = "0x35a73cd311a05d46deda634c5ee045db92f811b4e74bca4437fcb5302b7af33";

interface RpcCall { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown }

export function normalizeStarknetCall(call: RpcCall, index: number): {
  jsonrpc: "2.0";
  id: string | number;
  method: string;
  params: unknown;
} {
  if (!call || typeof call !== "object" || Array.isArray(call)) throw new RelayRefuse("bad request");
  if (typeof call.method !== "string" || !STARKNET_RPC_METHODS.has(call.method)) {
    throw new RelayRefuse("method is not allowed");
  }
  // Starknet accepts positional arrays and named objects depending on the method.
  if (call.params !== undefined && call.params !== null && typeof call.params !== "object") {
    throw new RelayRefuse("bad request");
  }
  const id = typeof call.id === "string" || typeof call.id === "number" ? call.id : index;
  return { jsonrpc: "2.0", id, method: call.method, params: call.params ?? [] };
}

function scrub(value: unknown, secrets: string[]): void {
  if (Array.isArray(value)) {
    for (const item of value) scrub(item, secrets);
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") {
      let next = item.replace(/https?:\/\/\S+/g, "[rpc]");
      for (const secret of secrets) {
        if (secret && next.includes(secret)) next = next.split(secret).join("[rpc]");
      }
      (value as Record<string, unknown>)[key] = next;
    } else scrub(item, secrets);
  }
}

export function sanitizeStarknetBody(text: string, rpcUrl: string | null): string {
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch { throw new RelayRefuse("rpc failed"); }
  const secrets: string[] = [];
  if (rpcUrl) {
    secrets.push(rpcUrl);
    try {
      const path = new URL(rpcUrl).pathname;
      const parts = path.split("/").filter(Boolean);
      const key = parts[parts.length - 1];
      if (key && key !== "v0_10" && key.length >= 16) secrets.push(key);
    } catch { /* ignore */ }
  }
  scrub(parsed, secrets);
  return JSON.stringify(parsed);
}

export async function forwardStarknetRpc(rpcUrl: string, body: string): Promise<string> {
  try {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    return sanitizeStarknetBody(await res.text(), rpcUrl);
  } catch (e) {
    if (e instanceof RelayRefuse) throw e;
    throw new RelayRefuse("rpc failed");
  }
}

export function starknetRpcError(message: string, status: number) {
  const code = status === 429 ? -32029 : status === 503 ? -32000 : message === "method is not allowed" ? -32601 : -32600;
  return { jsonrpc: "2.0", id: null, error: { code, message } };
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{1,64}$/;

export function readStarknetAddress(raw: string | null): string {
  const value = (raw ?? "").trim();
  if (!value) throw new RelayRefuse("missing address");
  if (!ADDRESS_RE.test(value)) throw new RelayRefuse("that is not a Starknet address");
  try {
    // Normalize without losing the 0x prefix length the chain expects.
    return `0x${BigInt(value).toString(16)}`;
  } catch {
    throw new RelayRefuse("that is not a Starknet address");
  }
}

function u256(words: unknown): string {
  if (!Array.isArray(words) || words.length < 2) throw new RelayRefuse("rpc failed");
  const low = BigInt(String(words[0]));
  const high = BigInt(String(words[1]));
  return (low + (high << 128n)).toString();
}

async function balanceCall(
  forward: (body: string) => Promise<string>,
  token: string,
  owner: string,
): Promise<string> {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "starknet_call",
    params: [{
      contract_address: token,
      entry_point_selector: BALANCE_OF,
      calldata: [owner],
    }, "latest"],
  });
  const text = await forward(body);
  const parsed = JSON.parse(text) as { result?: unknown; error?: { message?: string } };
  if (parsed.error || !parsed.result) throw new RelayRefuse("could not read balances");
  return u256(parsed.result);
}

export async function readStarknetBalances(
  address: string,
  forward: (body: string) => Promise<string>,
): Promise<{ STRK: string; ETH: string }> {
  const owner = readStarknetAddress(address);
  const [strk, eth] = await Promise.all([
    balanceCall(forward, STRK, owner),
    balanceCall(forward, ETH, owner),
  ]);
  return { STRK: strk, ETH: eth };
}

export function starknetQuery(req: http.IncomingMessage): URLSearchParams {
  try {
    return new URL(req.url || "/", "http://local").searchParams;
  } catch {
    return new URLSearchParams();
  }
}
