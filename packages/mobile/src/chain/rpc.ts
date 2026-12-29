import { fallbackRpcUrl, rpcUrl } from "./config";

let rpcSeq = 1;

function rateLimited(status: number, message: string): boolean {
  return status === 429 || /too many requests/i.test(message);
}

async function rpcAt<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12_000);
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

/** Relayer first on mainnet, then the public cluster RPC. Same fallback the extension uses. */
export async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const primary = rpcUrl();
  let wait = 700;
  let last = "RPC error";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await rpcAt<T>(primary, method, params);
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
      if (/too many requests/i.test(last) && attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, wait));
        wait *= 2;
        continue;
      }
      break;
    }
  }
  const fallback = fallbackRpcUrl();
  if (fallback && fallback !== primary) {
    try {
      return await rpcAt<T>(fallback, method, params);
    } catch (error) {
      throw error instanceof Error ? error : new Error(last);
    }
  }
  throw new Error(last);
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
