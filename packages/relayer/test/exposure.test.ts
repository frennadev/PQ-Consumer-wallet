import { describe, expect, it, afterEach } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { RateLimits } from "../src/limits.js";
import { createServer } from "../src/server.js";
import { VAULT_PROGRAM_ID } from "../src/policy.js";
import {
  EXPOSURE_CAP, EXPOSURE_DEADLINE_MS, EXPOSURE_PAGE, PUBLIC_KEY_NOTE,
  createExposureCache, formatUnits, jupiterPrices, parseSolanaAddress, readExposure,
  type ExposureReport, type ExposureSources,
} from "../src/exposure.js";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SYSTEM = "11111111111111111111111111111111";

function address(): string {
  return Keypair.generate().publicKey.toBase58();
}

function account(lamports: number, owner: string | null) {
  if (owner == null) return { value: null };
  return { value: { lamports, owner, executable: false, data: ["", "base64"] } };
}

function tokenPage(rows: { mint: string; amount: string; decimals: number }[]) {
  return {
    value: rows.map((row) => ({
      pubkey: address(),
      account: {
        data: {
          parsed: { info: { mint: row.mint, tokenAmount: { amount: row.amount, decimals: row.decimals, uiAmountString: row.amount } } },
          program: "spl-token",
        },
      },
    })),
  };
}

function sig(name: string, blockTime: number | null) {
  return { signature: name, slot: 1, err: null, blockTime };
}

function sources(partial: {
  pages?: { signature: string; blockTime: number | null }[][];
  lamports?: number;
  owner?: string | null;
  spl?: { mint: string; amount: string; decimals: number }[];
  token2022?: { mint: string; amount: string; decimals: number }[];
  prices?: Record<string, number> | null;
  symbols?: Record<string, string>;
  onRpc?: (method: string, params: unknown[]) => void;
}): ExposureSources & { rpcCalls: string[] } {
  const pages = partial.pages ?? [[]];
  const rpcCalls: string[] = [];
  return {
    rpcCalls,
    async rpc(method, params) {
      rpcCalls.push(method);
      partial.onRpc?.(method, params);
      if (method === "getAccountInfo") return account(partial.lamports ?? 0, partial.owner === undefined ? SYSTEM : partial.owner);
      if (method === "getTokenAccountsByOwner") {
        const program = (params[1] as { programId?: string }).programId ?? "";
        const rows = program.startsWith("Tokenz") ? partial.token2022 ?? [] : partial.spl ?? [];
        return tokenPage(rows);
      }
      if (method === "getSignaturesForAddress") {
        const before = (params[1] as { before?: string }).before;
        const index = before ? pages.findIndex((page) => page.at(-1)?.signature === before) + 1 : 0;
        return pages[index] ?? [];
      }
      throw new Error(`unexpected ${method}`);
    },
    async prices() { return partial.prices === undefined ? {} : partial.prices; },
    async symbols() { return partial.symbols ?? {}; },
  };
}

describe("exposure read", () => {
  it("accepts an off-curve address and rejects a bad one", () => {
    const [pda] = PublicKey.findProgramAddressSync([Buffer.from("exposure")], Keypair.generate().publicKey);
    expect(PublicKey.isOnCurve(pda.toBytes())).toBe(false);
    expect(parseSolanaAddress(pda.toBase58())).toBe(pda.toBase58());
    expect(() => parseSolanaAddress("not-an-address")).toThrow(/not a Solana address/);
    expect(() => parseSolanaAddress(`${address()}extra`)).toThrow(/not a Solana address/);
  });

  it("formats token amounts without binary floating point", () => {
    expect(formatUnits(0n, 9)).toBe("0");
    expect(formatUnits(1_500_000_000n, 9)).toBe("1.5");
    expect(formatUnits(1n, 9)).toBe("0.000000001");
    expect(formatUnits(1_000_000n, 6)).toBe("1");
  });

  it("always reports the public key, the first signature, balances, and a vault", async () => {
    const owner = address();
    const mint = address();
    const src = sources({
      owner: VAULT_PROGRAM_ID,
      lamports: 2_500_000_000,
      pages: [[sig("newest", 1_800_000_000), sig("oldest", 1_700_000_000)]],
      spl: [
        { mint: USDC, amount: "1500000", decimals: 6 },
        { mint: USDC, amount: "500000", decimals: 6 },
        { mint, amount: "0", decimals: 6 },
      ],
      token2022: [{ mint: address(), amount: "42", decimals: 0 }],
      prices: { So11111111111111111111111111111111111111112: 100, [USDC]: 1 },
      symbols: { [USDC]: "USDC" },
    });
    const report = await readExposure(owner, src, VAULT_PROGRAM_ID);
    expect(report.publicKey).toEqual({ onChain: true, note: PUBLIC_KEY_NOTE });
    expect(report.isVault).toBe(true);
    expect(report.programId).toBe(VAULT_PROGRAM_ID);
    expect(report.history).toMatchObject({
      firstSeen: "2023-11-14T22:13:20.000Z",
      signature: "oldest",
      scanned: 2,
      capped: false,
      cap: EXPOSURE_CAP,
    });
    expect(report.balances.sol).toMatchObject({ lamports: "2500000000", uiAmount: "2.5", usd: 250 });
    const usdc = report.balances.tokens.find((row) => row.mint === USDC);
    expect(usdc).toMatchObject({ program: "spl", amount: "2000000", uiAmount: "2", symbol: "USDC", usd: 2 });
    expect(report.balances.tokens.some((row) => row.amount === "0")).toBe(false);
    expect(report.balances.tokens.some((row) => row.program === "token-2022")).toBe(true);
    expect(report.balances.unpriced).toBe(1);
    expect(report.balances.usdTotal).toBe(252);
    expect(report.balances.prices).toBe("ok");
    expect(JSON.stringify(report)).not.toMatch(/safe|https?:\/\//i);
  });

  it("says when there is no history and when the price feed is down", async () => {
    const src = sources({
      owner: null,
      pages: [[]],
      prices: null,
      spl: [{ mint: USDC, amount: "1000000", decimals: 6 }],
    });
    const report = await readExposure(`  ${address()}  `, src, VAULT_PROGRAM_ID);
    expect(report.history).toMatchObject({ firstSeen: null, signature: null, scanned: 0, capped: false });
    expect(report.isVault).toBe(false);
    expect(report.balances.sol.lamports).toBe("0");
    expect(report.balances.prices).toBe("unavailable");
    expect(report.balances.usdTotal).toBeNull();
    expect(report.balances.unpriced).toBe(0);
    expect(report.balances.tokens[0].usd).toBeNull();
    expect(report.publicKey.onChain).toBe(true);
  });

  it("stops at the cap and at the deadline, and keeps the oldest time it reached", async () => {
    const pages = Array.from({ length: EXPOSURE_PAGE > 0 ? 12 : 0 }, (_, page) => (
      Array.from({ length: EXPOSURE_PAGE }, (_, i) => sig(`p${page}i${i}`, 1_800_000_000 - page * 10_000 - i))
    ));
    const capped = sources({ pages, lamports: 0, owner: SYSTEM });
    const hit = await readExposure(address(), capped, VAULT_PROGRAM_ID);
    expect(hit.history.capped).toBe(true);
    expect(hit.history.scanned).toBe(EXPOSURE_CAP);
    expect(hit.history.signature).toBe(`p9i${EXPOSURE_PAGE - 1}`);
    expect(capped.rpcCalls.filter((method) => method === "getSignaturesForAddress")).toHaveLength(10);

    let ticks = 0;
    const timed = sources({ pages, lamports: 0, owner: SYSTEM });
    const early = await readExposure(address(), timed, VAULT_PROGRAM_ID, () => {
      ticks += 1;
      return ticks === 1 ? 5_000 : 5_000 + EXPOSURE_DEADLINE_MS + 1;
    });
    expect(early.history.capped).toBe(true);
    expect(early.history.scanned).toBe(EXPOSURE_PAGE);
    expect(early.history.signature).toBe(`p0i${EXPOSURE_PAGE - 1}`);
    expect(timed.rpcCalls.filter((method) => method === "getSignaturesForAddress")).toHaveLength(1);
  });

  it("leaves an unpriced token out of the total and omits accounts past the list cap", async () => {
    const rows = Array.from({ length: 101 }, (_, i) => ({ mint: Keypair.generate().publicKey.toBase58(), amount: String(i + 1), decimals: 0 }));
    const priced = rows[100].mint;
    const src = sources({
      spl: rows,
      prices: { [priced]: 3, So11111111111111111111111111111111111111112: 10 },
      lamports: 1_000_000_000,
      owner: SYSTEM,
    });
    const report = await readExposure(address(), src, VAULT_PROGRAM_ID);
    expect(report.balances.tokens).toHaveLength(100);
    expect(report.balances.tokensOmitted).toBe(1);
    expect(report.balances.tokens.some((row) => row.amount === "1")).toBe(false);
    expect(report.balances.tokens[0].amount).toBe("101");
    expect(report.balances.tokens[0].usd).toBe(303);
    expect(report.balances.unpriced).toBe(99);
    expect(report.balances.usdTotal).toBe(313);
  });

  it("keeps a result for 60 seconds", () => {
    let now = 10_000;
    const cache = createExposureCache(60_000, () => now);
    const report = { address: "addr" } as ExposureReport;
    cache.set("addr", report);
    expect(cache.get("addr")).toBe(report);
    now += 59_999;
    expect(cache.get("addr")).toBe(report);
    now += 1;
    expect(cache.get("addr")).toBeUndefined();
  });
});

describe("jupiter prices", () => {
  afterEach(() => { /* fetch is restored per test */ });

  it("reads dollar prices and treats a failed feed as unavailable", async () => {
    const mint = address();
    const original = globalThis.fetch;
    globalThis.fetch = async (input) => {
      const url = String(input);
      expect(url.startsWith("https://lite-api.jup.ag/price/v3?")).toBe(true);
      return new Response(JSON.stringify({ [mint]: { usdPrice: 1.5 }, skip: { usdPrice: 0 } }), { status: 200 });
    };
    try {
      expect(await jupiterPrices([mint, "skip"])).toEqual({ [mint]: 1.5 });
    } finally {
      globalThis.fetch = original;
    }
    globalThis.fetch = async () => new Response("no", { status: 429 });
    try {
      expect(await jupiterPrices([mint])).toBeNull();
    } finally {
      globalThis.fetch = original;
    }
  });
});

function listen(opts: {
  limits?: RateLimits;
  rpcUrl?: string | null;
  read?: (address: string) => Promise<ExposureReport>;
  now?: () => number;
  send?: (bytes: Uint8Array) => Promise<string>;
}) {
  const sent: Uint8Array[] = [];
  const server = createServer({
    cluster: "mainnet-beta",
    programId: VAULT_PROGRAM_ID,
    feePayer: Keypair.generate(),
    rpcUrl: opts.rpcUrl === undefined ? null : opts.rpcUrl,
    limits: opts.limits ?? new RateLimits(),
    exposureRead: opts.read,
    exposureNow: opts.now,
    send: opts.send ?? (async (bytes) => { sent.push(bytes); return "sig"; }),
  });
  return new Promise<{ port: number; sent: Uint8Array[]; close: () => Promise<void> }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const info = server.address();
      if (!info || typeof info === "string") throw new Error("no port");
      resolve({
        port: info.port,
        sent,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

describe("GET /exposure", () => {
  it("returns a cached public read and does not sign", async () => {
    let now = 1_000;
    let reads = 0;
    const key = address();
    const rpc = await listen({
      now: () => now,
      read: async (addr) => {
        reads += 1;
        const report = await readExposure(addr, sources({
          lamports: 42,
          owner: SYSTEM,
          pages: [[sig("only", 1_700_000_000)]],
          prices: {},
        }), VAULT_PROGRAM_ID);
        return report;
      },
    });
    const first = await fetch(`http://127.0.0.1:${rpc.port}/exposure/${key}`, { headers: { origin: "https://example.test" } });
    expect(first.status).toBe(200);
    expect(first.headers.get("access-control-allow-origin")).toBe("*");
    expect(first.headers.get("cache-control")).toContain("max-age=60");
    const body = await first.json() as ExposureReport;
    expect(body.address).toBe(key);
    expect(body.publicKey.onChain).toBe(true);
    expect(body.history.signature).toBe("only");
    const second = await fetch(`http://127.0.0.1:${rpc.port}/exposure/${key}`);
    expect(second.status).toBe(200);
    expect(reads).toBe(1);
    now += 60_000;
    await fetch(`http://127.0.0.1:${rpc.port}/exposure/${key}`);
    expect(reads).toBe(2);
    expect(rpc.sent).toHaveLength(0);
    const denied = await fetch(`http://127.0.0.1:${rpc.port}/v1/rpc`, {
      method: "POST",
      headers: { origin: "https://example.test", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBalance", params: [key] }),
    });
    expect(denied.status).toBe(403);
    await rpc.close();
  });

  it("limits each address and each IP, and refuses anything that is not a read", async () => {
    let now = 5_000;
    const limits = new RateLimits(6, 60, 3, () => now, 60, 20, 3, 1_000_000_000, 12, 500_000_000, 200_000_000, 1_000_000_000, 30, 2, 100);
    limits.hitExposure("1.1.1.1");
    limits.hitExposure("1.1.1.1");
    expect(() => limits.hitExposure("1.1.1.1")).toThrow(/too many requests/);
    expect(() => limits.hitIp("1.1.1.1", 1)).not.toThrow();
    now += 60_001;
    expect(() => limits.hitExposure("1.1.1.1")).not.toThrow();

    const rpc = await listen({
      limits: new RateLimits(6, 60, 3, () => 1, 60, 20, 3, 1_000_000_000, 12, 500_000_000, 200_000_000, 1_000_000_000, 30, 2, 100),
      read: async (addr) => readExposure(addr, sources({ owner: null, prices: null }), VAULT_PROGRAM_ID),
    });
    const key = address();
    const ok = async () => fetch(`http://127.0.0.1:${rpc.port}/exposure/${key}`, { headers: { "x-forwarded-for": "8.8.8.8" } });
    expect((await ok()).status).toBe(200);
    expect((await ok()).status).toBe(200);
    const limited = await ok();
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "too many requests" });
    const bad = await fetch(`http://127.0.0.1:${rpc.port}/exposure/not-an-address`);
    expect(bad.status).toBe(400);
    expect(await bad.text()).not.toMatch(/https?:\/\//);
    const missing = await fetch(`http://127.0.0.1:${rpc.port}/exposure`);
    expect(missing.status).toBe(400);
    const posted = await fetch(`http://127.0.0.1:${rpc.port}/exposure/${key}`, { method: "POST" });
    expect(posted.status).toBe(405);
    const options = await fetch(`http://127.0.0.1:${rpc.port}/exposure/${key}`, { method: "OPTIONS" });
    expect(options.status).toBe(204);
    expect(options.headers.get("access-control-allow-origin")).toBe("*");
    expect(rpc.sent).toHaveLength(0);
    await rpc.close();
  });

  it("stays quiet when the node URL is missing or the read fails", async () => {
    const unconfigured = await listen({});
    const missing = await fetch(`http://127.0.0.1:${unconfigured.port}/exposure/${address()}`);
    expect(missing.status).toBe(503);
    expect(await missing.text()).not.toMatch(/https?:\/\//);
    expect(unconfigured.sent).toHaveLength(0);
    await unconfigured.close();

    const secret = "http://127.0.0.1:9/super-secret-rpc-key";
    const broken = await listen({ rpcUrl: secret });
    const failed = await fetch(`http://127.0.0.1:${broken.port}/exposure/${address()}`);
    expect(failed.status).toBe(502);
    const text = await failed.text();
    expect(text).toContain("could not read this address");
    expect(text).not.toContain("super-secret-rpc-key");
    expect(text).not.toContain("127.0.0.1");
    expect(broken.sent).toHaveLength(0);
    await broken.close();
  });
});
