import { afterEach, describe, expect, it, vi } from "vitest";
import { hash, num } from "starknet";
import {
  HOLDINGS_CAP, UNKNOWN_TOKEN, fetchBalanceOfBatch, fetchVoyagerHoldings, holdingsToRefresh,
  parseVoyagerBalances, rankHoldings, voyagerApiKey, voyagerHoldingsUrl, type IndexedToken,
} from "../src/background/holdings.js";

const KEY = "voyager-test-key";
const OWNER = "0x1234";
const USDC = "0x053c91253bc9682c04929ca02ed00b3e423f6710d2ee7e0d5ebb06f3ecf368a8";
const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";

function token(partial: Partial<IndexedToken> & { token: string }): IndexedToken {
  return { name: "Name", symbol: "SYM", decimals: 18, balance: "1", verified: true, ...partial };
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.PQ_VOYAGER_API_KEY;
});

describe("Voyager holdings", () => {
  it("builds one holdings URL per network and does not put a key in it", () => {
    const main = voyagerHoldingsUrl("SN_MAIN", num.toHex(OWNER));
    const sep = voyagerHoldingsUrl("SN_SEPOLIA", num.toHex(OWNER));
    expect(main).toBe(`https://public-api.voyager.online/beta/contracts/${num.toHex(OWNER)}/token-balances`);
    expect(sep).toBe(`https://public-sepolia-api.voyager.online/beta/contracts/${num.toHex(OWNER)}/token-balances`);
    expect(main + sep).not.toContain(KEY);
  });

  it("reads the key from the environment and ignores a blank one", () => {
    expect(voyagerApiKey()).toBe("");
    process.env.PQ_VOYAGER_API_KEY = "  short  ";
    expect(voyagerApiKey()).toBe("");
    process.env.PQ_VOYAGER_API_KEY = KEY;
    expect(voyagerApiKey()).toBe(KEY);
  });

  it("parses the token-balances shape, including hex decimals", () => {
    const rows = parseVoyagerBalances({
      erc20TokenBalances: [
        { address: USDC, name: "USD Coin", symbol: "USDC", decimals: "0x6", balance: "0001250500000", isVerified: true, price: 1, iconLogo: "https://example.com/usdc.png" },
        { address: "0x99", name: "", symbol: "", decimals: null, balance: "5", isVerified: false, iconLogo: "http://nope" },
        { address: "not-an-address", symbol: "NO" },
      ],
      totalTokensCount: 2,
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ symbol: "USDC", decimals: 6, balance: "1250500000", usd: 1, verified: true, logo: "https://example.com/usdc.png" });
    expect(rows[1]).toMatchObject({ symbol: "", decimals: null, verified: false, logo: undefined, usd: undefined });
  });

  it("drops the indexer's price for an unverified token", () => {
    const rows = parseVoyagerBalances({
      erc20TokenBalances: [{ address: "0x99", name: "Claim at scam.xyz", symbol: "SCAM", decimals: 18, balance: "1000", isVerified: false, price: 12345 }],
    });
    expect(rows[0]).toMatchObject({ verified: false, usd: undefined });
  });

  it("does not fetch when there is no key", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await fetchVoyagerHoldings(OWNER, "SN_SEPOLIA")).toEqual({ ok: false, reason: "no-key" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends one GET with the key in a header and not in the URL", async () => {
    process.env.PQ_VOYAGER_API_KEY = KEY;
    const seen: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return new Response(JSON.stringify({ erc20TokenBalances: [] }), { status: 200 });
    });
    const result = await fetchVoyagerHoldings(OWNER, "SN_MAIN");
    expect(result).toEqual({ ok: true, tokens: [] });
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toContain("/token-balances");
    expect(seen[0].url).not.toContain(KEY);
    const headers = seen[0].init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe(KEY);
    expect(seen[0].init.method).toBe("GET");
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it("treats a refused or broken response as a failure without echoing the key", async () => {
    process.env.PQ_VOYAGER_API_KEY = KEY;
    vi.stubGlobal("fetch", async () => new Response("no", { status: 429 }));
    const denied = await fetchVoyagerHoldings(OWNER, "SN_SEPOLIA");
    expect(denied).toEqual({ ok: false, reason: "failed" });
    expect(JSON.stringify(denied)).not.toContain(KEY);
    vi.stubGlobal("fetch", async () => { throw new Error(`down ${KEY} ${OWNER}`); });
    const down = await fetchVoyagerHoldings(OWNER, "SN_SEPOLIA");
    expect(down).toEqual({ ok: false, reason: "failed" });
    expect(JSON.stringify(down)).not.toContain(KEY);
    expect(JSON.stringify(down)).not.toContain(OWNER);
  });
});

describe("which holdings to show", () => {
  const builtin = (t: string) => t === num.toHex(STRK);

  it("drops STRK, hides zeros, keeps an added token at zero, and labels an unknown token", () => {
    const indexed = [
      token({ token: num.toHex(STRK), symbol: "STRK", balance: "9" }),
      token({ token: num.toHex("0x10"), symbol: "USDC", balance: "0" }),
      token({ token: num.toHex("0x11"), symbol: "DAI", balance: "5" }),
      token({ token: num.toHex("0x12"), name: "", symbol: "", decimals: null, balance: "7", verified: false }),
    ];
    const rows = rankHoldings(indexed, new Map(), [{ token: num.toHex("0x10"), symbol: "USDC", decimals: 6, name: "USD Coin" }], builtin);
    expect(rows.map((r) => r.symbol)).toEqual(["Unknown", "DAI", "USDC"]);
    const unknown = rows[0]!;
    expect(unknown.name).toBe(UNKNOWN_TOKEN);
    expect(unknown.raw).toBe(true);
    expect(unknown.verified).toBe(false);
    expect(rows[2]).toMatchObject({ watched: true, balance: "0" });
  });

  it("prefers the RPC balance over the indexer's, and hides a token whose call failed", () => {
    const tokenAddr = num.toHex("0x20");
    const indexed = [token({ token: tokenAddr, symbol: "EKUBO", balance: "100" })];
    const live = new Map<string, string | null>([[tokenAddr, "3"]]);
    expect(rankHoldings(indexed, live, [], () => false)[0]!.balance).toBe("3");
    const failed = new Map<string, string | null>([[tokenAddr, null]]);
    expect(rankHoldings(indexed, failed, [], () => false)).toEqual([]);
  });

  it("caps the refresh list and the shown list at the largest balances", () => {
    const many = Array.from({ length: HOLDINGS_CAP + 5 }, (_, i) => token({
      token: num.toHex(i + 1),
      symbol: `T${i}`,
      balance: String(i + 1),
    }));
    const refresh = holdingsToRefresh(many, () => false);
    expect(refresh).toHaveLength(HOLDINGS_CAP);
    expect(refresh[0]!.balance).toBe(String(HOLDINGS_CAP + 5));
    const shown = rankHoldings(refresh, new Map(), [], () => false);
    expect(shown).toHaveLength(HOLDINGS_CAP);
    expect(shown.some((r) => r.balance === "1")).toBe(false);
  });
});

describe("batched balanceOf", () => {
  it("sends one JSON-RPC batch and pairs results by id", async () => {
    const tokens = [num.toHex("0xaa"), num.toHex("0xbb")];
    const seen: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      const asked = JSON.parse(String(init.body)) as { id: number }[];
      const body = [
        { jsonrpc: "2.0", id: asked[1]!.id, result: ["0x2", "0x0"] },
        { jsonrpc: "2.0", id: asked[0]!.id, error: { code: 40, message: "no" } },
      ];
      return new Response(JSON.stringify(body), { status: 200 });
    });
    const got = await fetchBalanceOfBatch("https://rpc.example/v0_10", tokens, OWNER);
    expect(seen).toHaveLength(1);
    expect(seen[0].init.method).toBe("POST");
    const headers = seen[0].init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBeUndefined();
    expect(headers.authorization).toBeUndefined();
    const asked = JSON.parse(String(seen[0].init.body)) as { method: string; params: [{ entry_point_selector: string; calldata: string[] }, string] }[];
    expect(asked).toHaveLength(2);
    expect(asked.every((c) => c.method === "starknet_call")).toBe(true);
    expect(asked[0]!.params[0].entry_point_selector).toBe(hash.getSelectorFromName("balance_of"));
    expect(asked[0]!.params[0].calldata).toEqual([num.toHex(OWNER)]);
    expect(asked[0]!.params[1]).toBe("latest");
    expect(got).toEqual([null, "2"]);
    expect(JSON.stringify(seen[0].init.body)).not.toContain(KEY);
  });

  it("refuses a node that does not return a batch", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { message: "batch off" } }), { status: 200 }));
    await expect(fetchBalanceOfBatch("https://rpc.example/v0_10", ["0x1"], OWNER)).rejects.toThrow("balance batch failed");
  });
});
