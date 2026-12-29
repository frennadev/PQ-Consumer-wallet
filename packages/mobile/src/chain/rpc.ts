import { fallbackRpcUrl, rpcUrl } from "./config";

let rpcSeq = 1;

/** Primary relayer RPC must fail fast so a dead endpoint cannot stall quotes. */
export const PRIMARY_RPC_TIMEOUT_MS = 3_500;
/** Public cluster RPC keeps the previous, more patient timeout. */
export const FALLBACK_RPC_TIMEOUT_MS = 12_000;
/** After a primary failure, skip the relayer and probe it again after this window. */
export const RPC_CIRCUIT_MS = 60_000;

let primaryOpenUntil = 0;

function rateLimited(status: number, message: string): boolean {
  return status === 429 || /too many requests/i.test(message);
}

export function resetRpcCircuit(): void {
  primaryOpenUntil = 0;
}

export function rpcCircuitOpen(now = Date.now()): boolean {
  return now < primaryOpenUntil;
}

export function tripRpcCircuit(now = Date.now()): void {
  primaryOpenUntil = now + RPC_CIRCUIT_MS;
}

async function rpcAt<T>(url: string, method: string, params: unknown[], timeoutMs: number): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "cache-control": "no-cache", Accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: rpcSeq++, method, params }),
      signal: ctrl.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw new Error("The Solana network timed out.");
    throw error;
  } finally {
    clearTimeout(timer);
  }
  const body = (await res.json().catch(() => ({}))) as { result?: T; error?: { message?: string } };
  const message = body.error?.message || "";
  if (rateLimited(res.status, message)) throw new Error(message || "too many requests");
  if (body.error || !res.ok) throw new Error(message || "RPC error");
  return body.result as T;
}

/** Relayer first on mainnet, then the public cluster RPC. A failed primary opens a 60s circuit. */
export async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const primary = rpcUrl();
  const fallback = fallbackRpcUrl();
  const canFallback = !!fallback && fallback !== primary;
  const skipPrimary = canFallback && rpcCircuitOpen();

  if (!skipPrimary) {
    try {
      return await rpcAt<T>(primary, method, params, canFallback ? PRIMARY_RPC_TIMEOUT_MS : FALLBACK_RPC_TIMEOUT_MS);
    } catch (error) {
      const last = error instanceof Error ? error.message : String(error);
      if (!canFallback) throw error instanceof Error ? error : new Error(last);
      tripRpcCircuit();
      try {
        return await rpcAt<T>(fallback, method, params, FALLBACK_RPC_TIMEOUT_MS);
      } catch (fallbackError) {
        throw fallbackError instanceof Error ? fallbackError : new Error(last);
      }
    }
  }

  return rpcAt<T>(fallback, method, params, FALLBACK_RPC_TIMEOUT_MS);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function base64ToBytes(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const n = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function u64(n: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
