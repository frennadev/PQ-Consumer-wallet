// HTTP entry. Bind 0.0.0.0:$PORT. The fee-payer secret is only read from the
// environment and is never written to a response or a log line.
import http from "node:http";
import { Connection, Keypair, PublicKey, Transaction as LegacyTx, VersionedTransaction } from "@solana/web3.js";
import { inspect, VAULT_PROGRAM_ID, RelayRefuse, type OpenTokenAccount } from "./policy.js";
import { RateLimits } from "./limits.js";
import { signV1Untouched } from "./v1.js";
import { createExposureCache, readExposure, rpcSources, type ExposureReport } from "./exposure.js";
import type { HolderProof, HolderService } from "./holder.js";
import { readRelayAuth, requireRelayAuth } from "./auth.js";
import {
  forwardStarknetRpc,
  normalizeStarknetCall,
  readStarknetBalances,
  sanitizeStarknetBody,
  STARKNET_RPC_BATCH_LIMIT,
  STARKNET_RPC_BODY_LIMIT,
  starknetQuery,
  starknetRpcError,
} from "./starknet.js";
import type { StarknetSponsor, SponsorNetwork } from "./starknet-sponsor.js";
export { STARKNET_RPC_METHODS } from "./starknet.js";

export interface RelayerOptions {
  cluster: string;
  programId: string;
  /** Null until RELAYER_FEE_PAYER and SOLANA_RPC_URL are both set. Health still returns 200. */
  feePayer: Keypair | null;
  rpcUrl: string | null;
  /** Alchemy (or other) Starknet mainnet URL. Null until STARKNET_RPC_URL is set. */
  starknetRpcUrl?: string | null;
  limits: RateLimits;
  send?: (bytes: Uint8Array) => Promise<string>;
  /** Test double for POST /v1/rpc. Production forwards to rpcUrl and never returns that URL. */
  rpcForward?: (body: string) => Promise<string>;
  /** Test double for POST /starknet/rpc. Production forwards to starknetRpcUrl and never returns that URL. */
  starknetRpcForward?: (body: string) => Promise<string>;
  /**
   * Test double for GET /exposure/:address. Production reads through rpcUrl,
   * never returns that URL, and does not sign or spend the fee payer.
   */
  exposureRead?: (address: string) => Promise<ExposureReport>;
  /** Clock for the exposure cache. Tests move it to expire an entry. */
  exposureNow?: () => number;
  /** SNIP-29 paymaster. The key is never written to a response or a log. */
  paymaster?: { url: string; apiKey: string; forward?: (url: string, body: string, apiKey: string) => Promise<string> } | null;
  /** Self-hosted Starknet sponsor. When available it replaces AVNU for deploy + upgrade. */
  starknetSponsor?: StarknetSponsor | null;
  /** Tier check. Production always sets this. Tests that omit it keep the previous sponsor rules. */
  holder?: HolderService | null;
  /** Simulate the unsigned transaction before the fee payer signs. Tests stub this. */
  simulate?: (bytes: Uint8Array) => Promise<void>;
  /** When true, /v1/relay requires a vault-owner signature over the body. Off until the store build ships it. */
  requireRequestAuth?: boolean;
  /** When true, /v1/relay and /v1/rpc refuse a missing Origin. Off so the published extension and the mobile app keep working. */
  requireOrigin?: boolean;
  /** Called after a limit or quota changes, so a restart can reload the counters. */
  persist?: () => Promise<void>;
}

function json(res: http.ServerResponse, status: number, body: unknown, extra?: Record<string, string>) {
  const raw = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(raw), ...extra });
  res.end(raw);
}

async function readBody(req: http.IncomingMessage, max = 4096, tooLarge = "transaction is too large"): Promise<string> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const chunk of req) {
    const buf = Buffer.from(chunk);
    n += buf.length;
    if (n > max) throw new RelayRefuse(tooLarge);
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Reads the extension actually sends. sendTransaction is not one of them: vault txs go to /v1/relay. */
export const RPC_METHODS = new Set([
  "getAccountInfo",
  "getMultipleAccounts",
  "getLatestBlockhash",
  "getSlot",
  "getGenesisHash",
  "getTokenAccountsByOwner",
  "getSignaturesForAddress",
  "getTransaction",
  "getBalance",
  "simulateTransaction",
]);
export const RPC_BATCH_LIMIT = 8;
export const RPC_BODY_LIMIT = 32 * 1024;
/** A 4,096-byte v1 transaction is 5,464 characters of base64. A holder proof for 32 accounts sits on top. */
export const RELAY_BODY_LIMIT = 48 * 1024;
const EXTENSION_ORIGIN = "chrome-extension://fpdpncdcckpddippjlpgdiefoojmfchf";
const PREVIEW_ORIGINS = new Set([
  "https://pq-vault-preview.onrender.com",
  "https://pq-vault-preview-mainnet.onrender.com",
]);

function originOf(req: http.IncomingMessage): string {
  const raw = req.headers.origin;
  return typeof raw === "string" ? raw : "";
}

function originAllowed(origin: string): boolean {
  return origin === EXTENSION_ORIGIN || PREVIEW_ORIGINS.has(origin);
}

function corsHeaders(req: http.IncomingMessage): Record<string, string> | null {
  const origin = originOf(req);
  if (!origin || !originAllowed(origin)) return null;
  return {
    "access-control-allow-origin": origin,
    vary: "Origin",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "600",
  };
}

function clientAddress(req: http.IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-for"];
  const raw = Array.isArray(forwarded) ? forwarded.join(",") : forwarded;
  if (raw) {
    const parts = raw.split(",").map((part) => part.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1].slice(0, 64);
  }
  return (req.socket.remoteAddress || "unknown").slice(0, 64);
}

interface RpcCall { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown }

function normalizeCall(call: RpcCall, index: number): { jsonrpc: "2.0"; id: string | number; method: string; params: unknown[] } {
  if (!call || typeof call !== "object" || Array.isArray(call)) throw new RelayRefuse("bad request");
  if (typeof call.method !== "string" || !RPC_METHODS.has(call.method)) throw new RelayRefuse("method is not allowed");
  if (call.params !== undefined && !Array.isArray(call.params)) throw new RelayRefuse("bad request");
  const id = typeof call.id === "string" || typeof call.id === "number" ? call.id : index;
  return { jsonrpc: "2.0", id, method: call.method, params: call.params ?? [] };
}

function scrubRpc(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) scrubRpc(item);
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") (value as Record<string, unknown>)[key] = item.replace(/https?:\/\/\S+/g, "[rpc]");
    else scrubRpc(item);
  }
}

function sanitizeRpcBody(text: string): string {
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch { throw new RelayRefuse("rpc failed"); }
  scrubRpc(parsed);
  return JSON.stringify(parsed);
}

async function defaultForward(rpcUrl: string, body: string): Promise<string> {
  try {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    return sanitizeRpcBody(await res.text());
  } catch (e) {
    if (e instanceof RelayRefuse) throw e;
    throw new RelayRefuse("rpc failed");
  }
}

function rpcError(message: string, status: number) {
  const code = status === 429 ? -32029 : status === 503 ? -32000 : message === "method is not allowed" ? -32601 : -32600;
  return { jsonrpc: "2.0", id: null, error: { code, message } };
}

const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022_PROGRAM = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");

async function loadTokenAccounts(rpcUrl: string, owner: PublicKey): Promise<OpenTokenAccount[]> {
  const conn = new Connection(rpcUrl, "confirmed");
  const open: OpenTokenAccount[] = [];
  try {
    for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
      const page = await conn.getTokenAccountsByOwner(owner, { programId });
      for (const row of page.value) {
        if (row.account.data.length < 72) continue;
        open.push({ address: row.pubkey, amount: row.account.data.readBigUInt64LE(64) });
      }
    }
  } catch {
    throw new RelayRefuse("could not check token accounts");
  }
  return open;
}

async function loadTable(rpcUrl: string | null, key: PublicKey): Promise<Uint8Array | null> {
  if (!rpcUrl) return null;
  const info = await new Connection(rpcUrl, "confirmed").getAccountInfo(key);
  return info ? new Uint8Array(info.data) : null;
}

async function loadAccountData(rpcUrl: string, key: PublicKey): Promise<Uint8Array | null> {
  try {
    const info = await new Connection(rpcUrl, "confirmed").getAccountInfo(key);
    return info ? new Uint8Array(info.data) : null;
  } catch {
    throw new RelayRefuse("could not check the protect destination");
  }
}

async function loadLamports(rpcUrl: string, key: PublicKey): Promise<number | null> {
  try {
    const info = await new Connection(rpcUrl, "confirmed").getAccountInfo(key);
    return info ? info.lamports : null;
  } catch {
    throw new RelayRefuse("could not check the purse");
  }
}

async function simulateRpc(rpcUrl: string, bytes: Uint8Array): Promise<void> {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "simulateTransaction",
      params: [Buffer.from(bytes).toString("base64"), { encoding: "base64", sigVerify: false, commitment: "confirmed" }],
    }),
  });
  const body = await res.json() as { result?: { value?: { err?: unknown } }; error?: { message?: string } };
  if (body.error || body.result?.value?.err) {
    throw new RelayRefuse("the cluster rejected the transaction");
  }
}

async function loadOwner(rpcUrl: string, key: PublicKey): Promise<string | null> {
  try {
    const info = await new Connection(rpcUrl, "confirmed").getAccountInfo(key);
    return info ? info.owner.toBase58() : null;
  } catch {
    throw new RelayRefuse("could not check the sweep destination");
  }
}

const EXPOSURE_CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-max-age": "600",
};

export function createServer(opts: RelayerOptions) {
  const program = new PublicKey(opts.programId);
  const exposureCache = createExposureCache(60_000, opts.exposureNow);
  const exposureInflight = new Map<string, Promise<ExposureReport>>();
  return http.createServer(async (req, res) => {
    try {
      const url = req.url?.split("?")[0];
      if (req.method === "GET" && url === "/health") {
        json(res, 200, {
          ok: true,
          cluster: opts.cluster,
          programId: opts.programId,
          configured: !!opts.feePayer && !!opts.rpcUrl,
          starknetRpc: !!(opts.starknetRpcUrl || opts.starknetRpcForward),
        });
        return;
      }
      if (req.method === "GET" && url === "/v1/info") {
        if (!opts.feePayer) return json(res, 503, { error: "relayer is not configured" });
        const starknetSponsor = opts.starknetSponsor ? await opts.starknetSponsor.isAvailable() : false;
        const starknetTxSponsor = opts.starknetSponsor ? await opts.starknetSponsor.txAvailable() : false;
        json(res, 200, {
          feePayer: opts.feePayer.publicKey.toBase58(),
          programId: opts.programId,
          cluster: opts.cluster,
          starknetSponsor,
          starknetTxSponsor,
          // Old builds only read paymaster. True when either path can sponsor.
          paymaster: starknetSponsor || !!opts.paymaster?.apiKey,
        });
        return;
      }
      if ((req.method === "POST" || req.method === "OPTIONS" || req.method === "GET") && (url === "/starknet/rpc" || url === "/starknet/balance")) {
        const cors = corsHeaders(req);
        const origin = originOf(req);
        if ((origin && !originAllowed(origin)) || (!origin && opts.requireOrigin)) {
          json(res, 403, url === "/starknet/balance" ? { error: "origin is not allowed" } : starknetRpcError("origin is not allowed", 403), cors ?? undefined);
          return;
        }
        if (req.method === "OPTIONS") {
          res.writeHead(204, cors ?? { vary: "Origin" });
          res.end();
          return;
        }
        try {
          if (!opts.starknetRpcUrl && !opts.starknetRpcForward) {
            // Plain message: do not echo the env name, upstream URL, or key.
            json(res, 503, { error: "starknet rpc is not configured" }, cors ?? undefined);
            return;
          }
          if (url === "/starknet/balance") {
            if (req.method !== "GET") {
              json(res, 405, { error: "method is not allowed" }, cors ?? undefined);
              return;
            }
            opts.limits.hitIp(clientAddress(req), 2);
            const address = starknetQuery(req).get("address");
            const forward = opts.starknetRpcForward
              ? async (body: string) => sanitizeStarknetBody(await opts.starknetRpcForward!(body), opts.starknetRpcUrl ?? null)
              : (body: string) => forwardStarknetRpc(opts.starknetRpcUrl as string, body);
            const balances = await readStarknetBalances(address ?? "", forward);
            json(res, 200, balances, cors ?? undefined);
            return;
          }
          if (req.method !== "POST") {
            json(res, 405, starknetRpcError("method is not allowed", 405), cors ?? undefined);
            return;
          }
          const text = await readBody(req, STARKNET_RPC_BODY_LIMIT, "request is too large");
          const parsed = JSON.parse(text) as RpcCall | RpcCall[];
          const batch = Array.isArray(parsed) ? parsed : [parsed];
          if (batch.length < 1 || batch.length > STARKNET_RPC_BATCH_LIMIT) throw new RelayRefuse("bad request");
          opts.limits.hitIp(clientAddress(req), batch.length);
          const calls = batch.map((call, index) => normalizeStarknetCall(call, index));
          const payload = JSON.stringify(Array.isArray(parsed) ? calls : calls[0]);
          const upstream = opts.starknetRpcForward
            ? sanitizeStarknetBody(await opts.starknetRpcForward(payload), opts.starknetRpcUrl ?? null)
            : await forwardStarknetRpc(opts.starknetRpcUrl as string, payload);
          const raw = Buffer.from(upstream);
          res.writeHead(200, {
            "content-type": "application/json",
            "content-length": raw.length,
            ...(cors ?? {}),
          });
          res.end(raw);
        } catch (e) {
          const message = e instanceof RelayRefuse ? e.message : "rpc failed";
          if (!(e instanceof RelayRefuse) && !(e instanceof SyntaxError)) console.error("starknet rpc failed");
          const status = message === "too many requests" ? 429
            : message === "starknet rpc is not configured" ? 503
            : message === "could not read balances" ? 502
            : 400;
          if (url === "/starknet/balance") {
            json(res, status, { error: e instanceof SyntaxError ? "bad request" : message }, cors ?? undefined);
          } else {
            json(res, status, starknetRpcError(e instanceof SyntaxError ? "bad request" : message, status), cors ?? undefined);
          }
        }
        return;
      }
      if ((req.method === "POST" || req.method === "OPTIONS") && url === "/v1/rpc") {
        const cors = corsHeaders(req);
        const origin = originOf(req);
        if ((origin && !originAllowed(origin)) || (!origin && opts.requireOrigin)) {
          json(res, 403, rpcError("origin is not allowed", 403));
          return;
        }
        if (req.method === "OPTIONS") {
          res.writeHead(204, cors ?? { vary: "Origin" });
          res.end();
          return;
        }
        try {
          if (!opts.rpcUrl && !opts.rpcForward) {
            json(res, 503, rpcError("relayer is not configured", 503), cors ?? undefined);
            return;
          }
          const text = await readBody(req, RPC_BODY_LIMIT, "request is too large");
          const parsed = JSON.parse(text) as RpcCall | RpcCall[];
          const batch = Array.isArray(parsed) ? parsed : [parsed];
          if (batch.length < 1 || batch.length > RPC_BATCH_LIMIT) throw new RelayRefuse("bad request");
          opts.limits.hitIp(clientAddress(req), batch.length);
          const calls = batch.map((call, index) => normalizeCall(call, index));
          if (calls.some((call) => call.method === "simulateTransaction")) opts.limits.hitSimulate(clientAddress(req));
          const payload = JSON.stringify(Array.isArray(parsed) ? calls : calls[0]);
          const upstream = opts.rpcForward
            ? sanitizeRpcBody(await opts.rpcForward(payload))
            : await defaultForward(opts.rpcUrl as string, payload);
          const raw = Buffer.from(upstream);
          res.writeHead(200, {
            "content-type": "application/json",
            "content-length": raw.length,
            ...(cors ?? {}),
          });
          res.end(raw);
        } catch (e) {
          const message = e instanceof RelayRefuse ? e.message : "rpc failed";
          if (!(e instanceof RelayRefuse) && !(e instanceof SyntaxError)) console.error("rpc failed");
          const status = message === "too many requests" ? 429 : message === "relayer is not configured" ? 503 : 400;
          json(res, status, rpcError(e instanceof SyntaxError ? "bad request" : message, status), cors ?? undefined);
        }
        return;
      }
      if ((req.method === "POST" || req.method === "OPTIONS") && (
        url === "/v1/paymaster"
        || url === "/v1/starknet/sponsor/deploy"
        || url === "/v1/starknet/sponsor/upgrade/build"
        || url === "/v1/starknet/sponsor/upgrade/execute"
        || url === "/v1/starknet/sponsor/tx/build"
        || url === "/v1/starknet/sponsor/tx/execute"
      )) {
        const cors = corsHeaders(req);
        const origin = originOf(req);
        if ((origin && !originAllowed(origin)) || (!origin && opts.requireOrigin)) {
          json(res, 403, { error: "origin is not allowed" }, cors ?? undefined);
          return;
        }
        if (req.method === "OPTIONS") {
          res.writeHead(204, cors ?? { vary: "Origin" });
          res.end();
          return;
        }
        try {
          if (url === "/v1/paymaster") {
            await handlePaymaster(req, res, opts, cors);
          } else {
            await handleStarknetSponsor(req, res, opts, cors, url);
          }
        } catch (e) {
          const scrubbed = opts.starknetSponsor && !(e instanceof RelayRefuse) && !(e instanceof SyntaxError)
            ? opts.starknetSponsor.scrub(e)
            : (e instanceof Error ? e.message : "sponsor failed");
          const message = e instanceof RelayRefuse || e instanceof SyntaxError
            ? (e instanceof SyntaxError ? "bad request" : e.message)
            : scrubbed;
          if (!(e instanceof RelayRefuse) && !(e instanceof SyntaxError)) console.error("starknet sponsor failed");
          const status = message === "too many requests" || message.includes("from this address") || message.includes("budget is spent") || message.includes("sponsored transactions")
            ? 429
            : message === "paymaster is not configured"
              || message === "starknet sponsor is not available"
              || message === "hybrid v2 class is not declared"
              ? 503
              : 400;
          const body = url === "/v1/paymaster"
            ? { jsonrpc: "2.0", id: 1, error: { code: status, message } }
            : { error: message };
          json(res, status, body, cors ?? undefined);
        }
        return;
      }
      if ((req.method === "POST" || req.method === "OPTIONS") && (url === "/v1/holder" || url === "/v1/relay")) {
        const cors = corsHeaders(req);
        const origin = originOf(req);
        if ((origin && !originAllowed(origin)) || (!origin && opts.requireOrigin && url === "/v1/relay")) {
          json(res, 403, { error: "origin is not allowed" }, cors ?? undefined);
          return;
        }
        if (req.method === "OPTIONS") {
          res.writeHead(204, cors ?? { vary: "Origin" });
          res.end();
          return;
        }
        if (url === "/v1/holder") {
          if (!opts.holder) return json(res, 503, { error: "relayer is not configured" }, cors ?? undefined);
          opts.limits.hitHolder(clientAddress(req));
          const payload = JSON.parse(await readBody(req, RELAY_BODY_LIMIT, "request is too large")) as { proof?: unknown };
          const view = await opts.holder.status(readProof(payload.proof));
          json(res, 200, view, cors ?? undefined);
          return;
        }
        if (!opts.feePayer || !opts.rpcUrl) return json(res, 503, { error: "relayer is not configured" }, cors ?? undefined);
        const payload = JSON.parse(await readBody(req, RELAY_BODY_LIMIT, "request is too large")) as { transaction?: string; broadcast?: boolean; holder?: unknown; auth?: unknown };
        if (!payload.transaction) throw new RelayRefuse("missing transaction");
        requireRelayAuth(readRelayAuth(payload.auth), payload.transaction, payload.holder, Math.floor(Date.now() / 1000), !!opts.requireRequestAuth);
        const ip = clientAddress(req);
        opts.limits.preAdmit(ip);
        const bytes = Buffer.from(payload.transaction, "base64");
        const rpcUrl = opts.rpcUrl;
        const seen = await inspect(
          bytes,
          opts.feePayer.publicKey,
          program,
          (key) => loadTable(rpcUrl, key),
          (owner) => loadTokenAccounts(rpcUrl, owner),
          (key) => loadOwner(rpcUrl, key),
          (key) => loadAccountData(rpcUrl, key),
          (key) => loadLamports(rpcUrl, key),
          opts.cluster,
        );
        opts.limits.admit(ip, seen);
        if (opts.holder) {
          await opts.holder.admit({ proof: readProof(payload.holder), vaults: seen.vaults, bytes: Uint8Array.from(bytes), ip });
        }
        const txBytes = Uint8Array.from(bytes);
        if (opts.simulate) await opts.simulate(txBytes);
        else if (!opts.send) await simulateRpc(rpcUrl, txBytes);
        const signed = signUntouched(txBytes, opts.feePayer);
        if (opts.persist) await opts.persist();
        // Published wallets ask for a signature without a broadcast. Simulate first, then return the bytes.
        if (payload.broadcast === false) {
          json(res, 200, { signature: feePayerSignature(signed), transaction: Buffer.from(signed).toString("base64") }, cors ?? undefined);
          return;
        }
        const signature = opts.send ? await opts.send(signed) : await sendRpc(opts.rpcUrl, signed);
        json(res, 200, { signature, transaction: Buffer.from(signed).toString("base64") }, cors ?? undefined);
        return;
      }
      if (url === "/exposure" || url?.startsWith("/exposure/")) {
        await handleExposure(req, res, opts, exposureCache, exposureInflight);
        return;
      }
      json(res, 404, { error: "not found" });
    } catch (e) {
      const message = e instanceof RelayRefuse || e instanceof SyntaxError ? (e instanceof Error ? e.message : "bad request") : "relay failed";
      if (!(e instanceof RelayRefuse) && !(e instanceof SyntaxError)) console.error("relay failed");
      json(res, 400, { error: message }, corsHeaders(req) ?? undefined);
    }
  });
}

/**
 * Public read of one address. Cache and rate limit live here.
 * This path never calls send, never signs, and never reads the fee payer.
 */
async function handleExposure(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  opts: RelayerOptions,
  cache: ReturnType<typeof createExposureCache>,
  inflight: Map<string, Promise<ExposureReport>>,
) {
  if (req.method === "OPTIONS") {
    res.writeHead(204, EXPOSURE_CORS);
    res.end();
    return;
  }
  if (req.method !== "GET") {
    json(res, 405, { error: "method is not allowed" }, EXPOSURE_CORS);
    return;
  }
  const path = req.url?.split("?")[0] ?? "";
  if (path === "/exposure") {
    json(res, 400, { error: "missing address" }, EXPOSURE_CORS);
    return;
  }
  const match = path.match(/^\/exposure\/([^/]+)$/);
  if (!match) {
    json(res, 404, { error: "not found" }, EXPOSURE_CORS);
    return;
  }
  let raw = match[1];
  try { raw = decodeURIComponent(raw).trim(); }
  catch {
    json(res, 400, { error: "that is not a Solana address" }, EXPOSURE_CORS);
    return;
  }
  try {
    opts.limits.hitExposure(clientAddress(req));
    const read = opts.exposureRead ?? (opts.rpcUrl ? (address: string) => readExposure(address, rpcSources(opts.rpcUrl as string), opts.programId) : null);
    if (!read) {
      json(res, 503, { error: "relayer is not configured" }, EXPOSURE_CORS);
      return;
    }
    const cached = cache.get(raw);
    const report = cached ?? await loadExposure(raw, read, inflight);
    if (!cached) cache.set(report.address, report);
    json(res, 200, report, { ...EXPOSURE_CORS, "cache-control": "public, max-age=60" });
  } catch (e) {
    const refused = e instanceof RelayRefuse ? e.message : "";
    if (refused === "too many requests") {
      json(res, 429, { error: "too many requests" }, EXPOSURE_CORS);
      return;
    }
    if (refused === "that is not a Solana address" || refused === "missing address") {
      json(res, 400, { error: refused }, EXPOSURE_CORS);
      return;
    }
    if (!(e instanceof RelayRefuse)) console.error("exposure read failed");
    json(res, 502, { error: "could not read this address" }, EXPOSURE_CORS);
  }
}

async function loadExposure(
  address: string,
  read: (address: string) => Promise<ExposureReport>,
  inflight: Map<string, Promise<ExposureReport>>,
): Promise<ExposureReport> {
  const existing = inflight.get(address);
  if (existing) return existing;
  const pending = read(address).finally(() => { inflight.delete(address); });
  inflight.set(address, pending);
  return pending;
}

function readProof(raw: unknown): HolderProof | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as { expires?: unknown; accounts?: unknown };
  if (!Array.isArray(row.accounts)) return null;
  const accounts: HolderProof["accounts"] = [];
  for (const item of row.accounts) {
    if (!item || typeof item !== "object") return null;
    const account = item as { address?: unknown; signature?: unknown; identity?: unknown };
    if (typeof account.address !== "string" || typeof account.signature !== "string") return null;
    accounts.push({
      address: account.address,
      signature: account.signature,
      ...(typeof account.identity === "string" && account.identity ? { identity: account.identity } : {}),
    });
  }
  const expires = typeof row.expires === "number" ? row.expires : Number(row.expires);
  if (!Number.isInteger(expires)) return null;
  return { expires, accounts };
}

/** Adds the fee-payer signature and does not change the message. */
function signUntouched(bytes: Uint8Array, feePayer: Keypair): Uint8Array {
  if (bytes[0] === 0x81) return signV1Untouched(bytes, feePayer);
  try {
    const tx = VersionedTransaction.deserialize(bytes);
    const before = Buffer.from(tx.message.serialize());
    tx.sign([feePayer]);
    if (!Buffer.from(tx.message.serialize()).equals(before)) throw new RelayRefuse("message changed");
    return tx.serialize();
  } catch (e) {
    if (e instanceof RelayRefuse) throw e;
    const tx = LegacyTx.from(bytes);
    const before = tx.serializeMessage();
    tx.partialSign(feePayer);
    if (!tx.serializeMessage().equals(before)) throw new RelayRefuse("message changed");
    return tx.serialize();
  }
}

async function forwardPaymaster(url: string, body: string, apiKey: string): Promise<string> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-paymaster-api-key": apiKey },
    body,
  });
  const text = await res.text();
  if (text.includes(apiKey)) return text.split(apiKey).join("[key]");
  return text;
}

function readNetwork(raw: unknown): SponsorNetwork {
  if (raw === "sepolia" || raw === "mainnet") return raw;
  throw new RelayRefuse("network is not allowed");
}

async function admitStarknetHolder(opts: RelayerOptions, ip: string, proof: HolderProof | null, address?: string) {
  if (!opts.holder) return;
  await opts.holder.admitSponsored({ proof, address, ip });
}

async function handlePaymaster(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  opts: RelayerOptions,
  cors: Record<string, string> | null,
) {
  const sponsorOn = opts.starknetSponsor ? await opts.starknetSponsor.isAvailable() : false;
  if (!sponsorOn && !opts.paymaster?.apiKey) {
    throw new RelayRefuse("paymaster is not configured");
  }
  const payload = await readBody(req, 64 * 1024, "request is too large");
  let parsed: { method?: unknown; params?: unknown; network?: unknown; holder?: unknown };
  try { parsed = JSON.parse(payload) as typeof parsed; }
  catch { throw new RelayRefuse("bad request"); }
  const method = parsed.method;
  if (method !== "paymaster_isAvailable" && method !== "paymaster_buildTransaction" && method !== "paymaster_executeTransaction" && method !== "paymaster_getSupportedTokens") {
    throw new RelayRefuse("method is not allowed");
  }
  if (sponsorOn && opts.starknetSponsor) {
    const ip = clientAddress(req);
    opts.limits.hitStarknetSponsor(ip);
    const network = readNetwork(parsed.network ?? "mainnet");
    const address = readPaymasterAddress(method as string, parsed.params);
    const type = (parsed.params as { transaction?: { type?: string } } | undefined)?.transaction?.type;
    if (method === "paymaster_executeTransaction") {
      await admitStarknetHolder(opts, ip, readProof(parsed.holder), address);
    }
    const result = await opts.starknetSponsor.handlePaymaster(method as string, parsed.params, network);
    if (method === "paymaster_executeTransaction" && type === "deploy" && result && typeof result === "object") {
      const row = result as { status?: string; transaction_hash?: string; feeFri?: bigint };
      if (row.status !== "already-deployed") {
        opts.limits.hitStarknetDeployIp(ip);
        if (typeof row.feeFri === "bigint") opts.limits.hitStarknetFri(row.feeFri);
      }
    } else if (method === "paymaster_executeTransaction" && type === "invoke" && result && typeof result === "object") {
      const row = result as { feeFri?: bigint };
      if (typeof row.feeFri === "bigint") opts.limits.hitStarknetFri(row.feeFri);
    }
    if (opts.persist) await opts.persist();
    const publicResult = stripFeeFri(result);
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, result: publicResult });
    const raw = Buffer.from(body);
    res.writeHead(200, { "content-type": "application/json", "content-length": raw.length, ...(cors ?? {}) });
    res.end(raw);
    return;
  }
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: parsed.params });
  const host = opts.paymaster!.url || (parsed.network === "sepolia" ? "https://sepolia.paymaster.avnu.fi" : "https://starknet.paymaster.avnu.fi");
  const upstream = opts.paymaster!.forward
    ? await opts.paymaster!.forward(host, body, opts.paymaster!.apiKey)
    : await forwardPaymaster(host, body, opts.paymaster!.apiKey);
  const raw = Buffer.from(upstream);
  res.writeHead(200, { "content-type": "application/json", "content-length": raw.length, ...(cors ?? {}) });
  res.end(raw);
}

function readPaymasterAddress(method: string, params: unknown): string | undefined {
  if (!params || typeof params !== "object") return undefined;
  const row = params as { transaction?: { type?: string; deployment?: { address?: string }; invoke?: { user_address?: string } } };
  const tx = row.transaction;
  if (!tx) return undefined;
  if (tx.type === "deploy") return typeof tx.deployment?.address === "string" ? tx.deployment.address : undefined;
  if (tx.type === "invoke") return typeof tx.invoke?.user_address === "string" ? tx.invoke.user_address : undefined;
  void method;
  return undefined;
}

function stripFeeFri(result: unknown): unknown {
  if (!result || typeof result !== "object" || Array.isArray(result)) return result;
  const { feeFri: _feeFri, ...rest } = result as Record<string, unknown>;
  void _feeFri;
  return rest;
}

async function handleStarknetSponsor(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  opts: RelayerOptions,
  cors: Record<string, string> | null,
  url: string,
) {
  if (!opts.starknetSponsor || !(await opts.starknetSponsor.isAvailable())) {
    throw new RelayRefuse("starknet sponsor is not available");
  }
  const ip = clientAddress(req);
  opts.limits.hitStarknetSponsor(ip);
  const payload = JSON.parse(await readBody(req, 64 * 1024, "request is too large")) as Record<string, unknown>;
  const network = readNetwork(payload.network ?? "mainnet");
  const holder = readProof(payload.holder);

  if (url === "/v1/starknet/sponsor/deploy") {
    const address = typeof payload.address === "string" ? payload.address : "";
    await admitStarknetHolder(opts, ip, holder, address);
    const result = await opts.starknetSponsor.deploy({
      address,
      classHash: String(payload.classHash ?? ""),
      salt: String(payload.salt ?? ""),
      calldata: Array.isArray(payload.calldata) ? payload.calldata.map(String) : [],
      network,
    });
    if (!("status" in result)) {
      opts.limits.hitStarknetDeployIp(ip);
      opts.limits.hitStarknetFri(result.feeFri);
    }
    if (opts.persist) await opts.persist();
    if ("status" in result) return json(res, 200, { status: result.status }, cors ?? undefined);
    return json(res, 200, { transaction_hash: result.transaction_hash }, cors ?? undefined);
  }

  if (url === "/v1/starknet/sponsor/upgrade/build") {
    const address = typeof payload.address === "string" ? payload.address : "";
    // Build does not spend gas; only rate-limit. Quota commits on execute.
    void address;
    const built = await opts.starknetSponsor.buildUpgrade({
      address,
      calls: Array.isArray(payload.calls) ? payload.calls as never : [],
      network,
    });
    return json(res, 200, {
      buildId: built.buildId,
      typed_data: built.typed_data,
      parameters: built.parameters,
    }, cors ?? undefined);
  }

  if (url === "/v1/starknet/sponsor/upgrade/execute") {
    const buildId = typeof payload.buildId === "string" ? payload.buildId : "";
    const build = opts.starknetSponsor.peekBuild(buildId);
    await admitStarknetHolder(opts, ip, holder, build?.address);
    const result = await opts.starknetSponsor.executeUpgrade({
      buildId,
      signature: payload.signature,
    });
    opts.limits.hitStarknetFri(result.feeFri);
    if (opts.persist) await opts.persist();
    return json(res, 200, { transaction_hash: result.transaction_hash }, cors ?? undefined);
  }

  if (url === "/v1/starknet/sponsor/tx/build" || url === "/v1/starknet/sponsor/tx/execute") {
    if (!(await opts.starknetSponsor.txAvailable())) {
      throw new RelayRefuse("starknet sponsor is not available");
    }
  }

  if (url === "/v1/starknet/sponsor/tx/build") {
    const address = typeof payload.address === "string" ? payload.address : "";
    // Build does not spend gas; only rate-limit. Quota commits on execute.
    void address;
    const built = await opts.starknetSponsor.buildTx({
      address,
      calls: Array.isArray(payload.calls) ? payload.calls as never : [],
      network,
    });
    return json(res, 200, {
      buildId: built.buildId,
      typed_data: built.typed_data,
      parameters: built.parameters,
    }, cors ?? undefined);
  }

  if (url === "/v1/starknet/sponsor/tx/execute") {
    const buildId = typeof payload.buildId === "string" ? payload.buildId : "";
    const build = opts.starknetSponsor.peekBuild(buildId);
    await admitStarknetHolder(opts, ip, holder, build?.address);
    const result = await opts.starknetSponsor.executeTx({
      buildId,
      signature: payload.signature,
    });
    opts.limits.hitStarknetFri(result.feeFri);
    if (opts.persist) await opts.persist();
    return json(res, 200, { transaction_hash: result.transaction_hash }, cors ?? undefined);
  }

  throw new RelayRefuse("not found");
}

function feePayerSignature(bytes: Uint8Array): string {
  // The first signature is 64 bytes. v1 keeps it at the tail; legacy keeps it after the count.
  const raw = bytes[0] === 0x81 ? bytes.subarray(bytes.length - 64) : bytes.subarray(1, 65);
  return base58(raw);
}

function base58(bytes: Uint8Array): string {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;
  const size = Math.ceil(bytes.length * 138 / 100) + 1;
  const b = new Uint8Array(size);
  let length = 0;
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    let j = 0;
    for (let k = size - 1; (carry !== 0 || j < length) && k >= 0; k--, j++) {
      carry += 256 * b[k];
      b[k] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    length = j;
  }
  let it = size - length;
  while (it < size && b[it] === 0) it += 1;
  let out = "1".repeat(zeros);
  for (; it < size; it++) out += alphabet[b[it]];
  return out;
}

async function sendRpc(rpcUrl: string, bytes: Uint8Array): Promise<string> {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "sendTransaction",
      params: [Buffer.from(bytes).toString("base64"), { encoding: "base64", skipPreflight: false }],
    }),
  });
  const body = await res.json() as { result?: string; error?: { message?: string } };
  if (!body.result) throw new RelayRefuse((body.error?.message || "the cluster rejected the transaction").replace(/https?:\/\/\S+/g, "[rpc]"));
  return body.result;
}

export function listen(server: http.Server) {
  const port = Number(process.env.PORT || 10000);
  server.listen(port, "0.0.0.0");
  return port;
}

export { VAULT_PROGRAM_ID };
