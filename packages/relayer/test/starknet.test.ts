import { describe, expect, it } from "vitest";
import { createServer, STARKNET_RPC_METHODS } from "../src/server.js";
import { RateLimits } from "../src/limits.js";
import { VAULT_PROGRAM_ID } from "../src/policy.js";

const EXTENSION_ORIGIN = "chrome-extension://fpdpncdcckpddippjlpgdiefoojmfchf";
const UPSTREAM = "http://127.0.0.1:9/starknet-secret/v0_10/alchemy-key-should-not-leak";

describe("allowed Starknet methods", () => {
  it("covers the reads, fee paths, invoke and deploy the extension sends", () => {
    expect([...STARKNET_RPC_METHODS].sort()).toEqual([
      "starknet_addDeployAccountTransaction",
      "starknet_addInvokeTransaction",
      "starknet_blockNumber",
      "starknet_call",
      "starknet_chainId",
      "starknet_estimateFee",
      "starknet_getBlockWithTxHashes",
      "starknet_getClassAt",
      "starknet_getClassHashAt",
      "starknet_getEvents",
      "starknet_getNonce",
      "starknet_getTransactionByHash",
      "starknet_getTransactionReceipt",
      "starknet_getTransactionStatus",
      "starknet_simulateTransactions",
      "starknet_specVersion",
    ]);
  });
});

describe("starknet rpc proxy", () => {
  async function listen(opts: {
    limits?: RateLimits;
    forward?: (body: string) => Promise<string>;
    starknetRpcUrl?: string | null;
  } = {}) {
    const forwarded: string[] = [];
    const server = createServer({
      cluster: "mainnet-beta",
      programId: VAULT_PROGRAM_ID,
      feePayer: null,
      rpcUrl: null,
      starknetRpcUrl: opts.starknetRpcUrl === undefined ? UPSTREAM : opts.starknetRpcUrl,
      limits: opts.limits ?? new RateLimits(),
      starknetRpcForward: opts.forward ?? (async (body) => {
        forwarded.push(body);
        return JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } });
      }),
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const base = `http://127.0.0.1:${address.port}`;
    return {
      forwarded,
      base,
      close: () => server.close(),
      post: (body: unknown, headers: Record<string, string> = {}) => fetch(`${base}/starknet/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
      get: (path: string, headers: Record<string, string> = {}) => fetch(`${base}${path}`, { headers }),
    };
  }

  it("reports starknetRpc on /health and returns a plain 503 when unset", async () => {
    const off = await listen({ starknetRpcUrl: null, forward: undefined });
    // Override: create without forwarder.
    off.close();
    const server = createServer({
      cluster: "mainnet-beta",
      programId: VAULT_PROGRAM_ID,
      feePayer: null,
      rpcUrl: null,
      starknetRpcUrl: null,
      limits: new RateLimits(),
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const health = await fetch(`http://127.0.0.1:${address.port}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ starknetRpc: false });
    const rpc = await fetch(`http://127.0.0.1:${address.port}/starknet/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "starknet_chainId", params: [] }),
    });
    expect(rpc.status).toBe(503);
    const text = await rpc.text();
    expect(text).toContain("starknet rpc is not configured");
    expect(text).not.toMatch(/STARKNET_RPC_URL|alchemy|https?:\/\//i);
    server.close();
  });

  it("forwards allowed methods and batches, including object params", async () => {
    const rpc = await listen({});
    const one = await rpc.post({ jsonrpc: "2.0", id: 7, method: "starknet_chainId", params: [] });
    expect(one.status).toBe(200);
    expect(JSON.parse(rpc.forwarded[0]).method).toBe("starknet_chainId");
    const call = await rpc.post({
      jsonrpc: "2.0", id: 8, method: "starknet_call",
      params: [{ contract_address: "0x1", entry_point_selector: "0x2", calldata: [] }, "latest"],
    });
    expect(call.status).toBe(200);
    const events = await rpc.post({
      jsonrpc: "2.0", id: 9, method: "starknet_getEvents",
      params: { filter: { from_block: "latest", to_block: "latest", chunk_size: 1 } },
    });
    expect(events.status).toBe(200);
    expect(JSON.parse(rpc.forwarded[2]).params.filter).toBeTruthy();
    const batch = await rpc.post([
      { jsonrpc: "2.0", id: 1, method: "starknet_blockNumber", params: [] },
      { jsonrpc: "2.0", id: 2, method: "starknet_addInvokeTransaction", params: { invoke_transaction: { type: "INVOKE" } } },
      { jsonrpc: "2.0", id: 3, method: "starknet_addDeployAccountTransaction", params: { deploy_account_transaction: { type: "DEPLOY_ACCOUNT" } } },
    ]);
    expect(batch.status).toBe(200);
    const sent = JSON.parse(rpc.forwarded[3]) as { method: string }[];
    expect(sent.map((row) => row.method)).toEqual([
      "starknet_blockNumber",
      "starknet_addInvokeTransaction",
      "starknet_addDeployAccountTransaction",
    ]);
    rpc.close();
  });

  it("refuses methods the wallet does not send and does not call upstream", async () => {
    const rpc = await listen({});
    for (const method of ["starknet_addDeclareTransaction", "starknet_traceTransaction", "eth_call"]) {
      const res = await rpc.post({ jsonrpc: "2.0", id: 1, method, params: [] });
      expect(res.status).toBe(400);
      expect((await res.json() as { error: { message: string } }).error.message).toBe("method is not allowed");
    }
    expect(rpc.forwarded).toEqual([]);
    rpc.close();
  });

  it("caps a batch and a request body without echoing the upstream URL", async () => {
    const rpc = await listen({});
    const big = Array.from({ length: 33 }, (_, id) => ({ jsonrpc: "2.0", id, method: "starknet_chainId", params: [] }));
    expect((await rpc.post(big)).status).toBe(400);
    const wide = await fetch(`${rpc.base}/starknet/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: `{"jsonrpc":"2.0","id":1,"method":"starknet_call","params":["${"a".repeat(300_000)}"]}`,
    });
    expect(wide.status).toBe(400);
    expect(await wide.text()).not.toContain(UPSTREAM);
    expect(rpc.forwarded).toEqual([]);
    rpc.close();
  });

  it("rate limits an IP and scrubs upstream errors for the extension origin", async () => {
    let now = 5_000;
    const rpc = await listen({
      limits: new RateLimits(6, 60, 3, () => now, 2),
      forward: async () => JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -1, message: `down ${UPSTREAM}` } }),
    });
    const res = await rpc.post(
      { jsonrpc: "2.0", id: 1, method: "starknet_chainId", params: [] },
      { origin: EXTENSION_ORIGIN },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(EXTENSION_ORIGIN);
    const body = await res.json() as { error: { message: string } };
    expect(body.error.message).toBe("down [rpc]");
    expect(JSON.stringify(body)).not.toContain("alchemy-key");
    expect(JSON.stringify(body)).not.toContain(UPSTREAM);
    const headers = { "x-forwarded-for": "1.1.1.1, 9.9.9.9" };
    expect((await rpc.post({ jsonrpc: "2.0", id: 1, method: "starknet_chainId", params: [] }, headers)).status).toBe(200);
    expect((await rpc.post({ jsonrpc: "2.0", id: 1, method: "starknet_chainId", params: [] }, headers)).status).toBe(200);
    const blocked = await rpc.post({ jsonrpc: "2.0", id: 1, method: "starknet_chainId", params: [] }, { "x-forwarded-for": "8.8.8.8, 9.9.9.9" });
    expect(blocked.status).toBe(429);
    const evil = await rpc.post({ jsonrpc: "2.0", id: 1, method: "starknet_chainId", params: [] }, { origin: "https://evil.example" });
    expect(evil.status).toBe(403);
    rpc.close();
  });

  it("returns STRK and ETH balances and validates the address", async () => {
    const rpc = await listen({
      forward: async (body) => {
        const parsed = JSON.parse(body) as { params: [{ contract_address: string }] };
        const token = parsed.params[0].contract_address;
        const low = token.startsWith("0x04718") ? "0xa" : "0xb";
        return JSON.stringify({ jsonrpc: "2.0", id: 1, result: [low, "0x0"] });
      },
    });
    const bad = await rpc.get("/starknet/balance");
    expect(bad.status).toBe(400);
    const res = await rpc.get("/starknet/balance?address=0x1234", { origin: EXTENSION_ORIGIN });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(EXTENSION_ORIGIN);
    expect(await res.json()).toEqual({ STRK: "10", ETH: "11" });
    const health = await rpc.get("/health");
    expect(await health.json()).toMatchObject({ starknetRpc: true });
    rpc.close();
  });
});
