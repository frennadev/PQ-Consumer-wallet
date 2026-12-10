// AVNU quote parsing and the checks before a swap is signed. Fetch is mocked; nothing is sent.
import { describe, expect, it } from "vitest";
import {
  AVNU_API, assertSwapCalls, assertSwapFills, fetchAvnuBuild, fetchAvnuQuotes, minReceived, parseAvnuQuote, parseBps,
} from "../src/background/swap.js";

const CHAIN = "0x534e5f4d41494e";
const SELL = "0x49d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7";
const BUY = "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const TAKER = "0x717bb53016d25bd2b449659e0185b5fc3444196758db3ddcaa3cd40f667324d";
const ROUTER = "0x4270219d365d6b017231b52e92b3fb5d7c8378b05e9abc97724537a80e93b0f";
const GUARD = "0x99";

const quoteJson = {
  quoteId: "04194b20-3a1e-42ef-814b-28d64eb18301",
  sellTokenAddress: SELL,
  sellAmount: "0xde0b6b3a7640000",
  sellAmountInUsd: 1482.02,
  buyTokenAddress: BUY,
  buyAmount: "0x765b55632272c800000",
  buyAmountInUsd: 1476.88,
  fee: { avnuFeesBps: "0xa", integratorFeesBps: "0x0" },
  chainId: CHAIN,
  priceImpact: -40.08,
  gasFees: "0x7cf6ee53f895ec0",
  routes: [{ name: "Ekubo", percent: 0.85 }, { name: "Ekubo", percent: 0.15 }],
};

const expectQuote = { sellToken: SELL, buyToken: BUY, chainId: CHAIN };

describe("quote parsing", () => {
  it("reads amounts, the AVNU fee, price impact and routes", () => {
    const q = parseAvnuQuote(quoteJson, expectQuote);
    expect(q.sellAmount).toBe(10n ** 18n);
    expect(q.buyAmount).toBe(BigInt("0x765b55632272c800000"));
    expect(q.avnuFeeBps).toBe(10);
    expect(q.priceImpactBps).toBeCloseTo(-40.08);
    expect(q.routes.map((r) => r.name)).toEqual(["Ekubo", "Ekubo"]);
    expect(q.sellUsd).toBeCloseTo(1482.02);
  });

  it("parses hex basis points", () => {
    expect(parseBps("0xa")).toBe(10);
    expect(parseBps("30")).toBe(30);
  });

  it("refuses another network, another pair, and a missing id", () => {
    expect(() => parseAvnuQuote({ ...quoteJson, chainId: "0x534e5f5345504f4c4941" }, expectQuote)).toThrow(/different Starknet network/);
    expect(() => parseAvnuQuote({ ...quoteJson, buyTokenAddress: "0x1234" }, expectQuote)).toThrow(/different pair/);
    expect(() => parseAvnuQuote({ ...quoteJson, quoteId: "nope" }, expectQuote)).toThrow(/quote id/);
  });

  it("computes the minimum received from slippage", () => {
    expect(minReceived(10_000n, 0.01)).toBe(9_900n);
    expect(minReceived(10_000n, 0.005)).toBe(9_950n);
    expect(() => minReceived(1n, 0.9)).toThrow(/Slippage/);
    expect(() => minReceived(1n, 0)).toThrow(/Slippage/);
  });
});

const okBuild = {
  chainId: CHAIN,
  calls: [
    { contractAddress: SELL, entrypoint: "approve", calldata: [ROUTER, "0xde0b6b3a7640000", "0x0"] },
    { contractAddress: ROUTER, entrypoint: "multi_route_swap", calldata: [SELL, "0xde0b6b3a7640000"] },
  ],
};
const expectCalls = { chainId: CHAIN, sellToken: SELL, account: TAKER, guard: GUARD };

describe("swap calls before they can be signed", () => {
  it("keeps an approve of the sold token plus the swap", () => {
    const calls = assertSwapCalls(okBuild, expectCalls);
    expect(calls.map((c) => c.entrypoint)).toEqual(["approve", "multi_route_swap"]);
  });

  it("refuses an approval larger than the amount sold", () => {
    const capped = { ...expectCalls, sellAmount: 10n ** 18n };
    expect(assertSwapCalls(okBuild, capped)).toHaveLength(2);
    const big = { contractAddress: SELL, entrypoint: "approve", calldata: [ROUTER, "0xffffffffffffffffffffffffffffffff", "0xffffffffffffffffffffffffffffffff"] };
    expect(() => assertSwapCalls({ chainId: CHAIN, calls: [big, okBuild.calls[1]] }, capped)).toThrow(/more than you are selling/);
  });

  it("allows a swap with no approve", () => {
    expect(assertSwapCalls({ chainId: CHAIN, calls: [okBuild.calls[1]] }, expectCalls)).toHaveLength(1);
  });

  it("refuses a call to the account, the guard, a second approval, and a different token", () => {
    expect(() => assertSwapCalls({ chainId: CHAIN, calls: [{ contractAddress: TAKER, entrypoint: "upgrade", calldata: ["0x1"] }] }, expectCalls)).toThrow(/account itself/);
    expect(() => assertSwapCalls({ chainId: CHAIN, calls: [{ contractAddress: GUARD, entrypoint: "swap", calldata: [] }] }, expectCalls)).toThrow(/guard/);
    const extra = { contractAddress: SELL, entrypoint: "approve", calldata: [ROUTER, "0x1", "0x0"] };
    expect(() => assertSwapCalls({ chainId: CHAIN, calls: [okBuild.calls[0], extra, okBuild.calls[1]] }, expectCalls)).toThrow(/more than one approval/);
    expect(() => assertSwapCalls({
      chainId: CHAIN,
      calls: [{ contractAddress: BUY, entrypoint: "approve", calldata: [ROUTER, "0x1", "0x0"] }],
    }, expectCalls)).toThrow(/different token/);
  });

  it("refuses transferFrom, a transfer of another token, and a key-changing entry point", () => {
    expect(() => assertSwapCalls({ chainId: CHAIN, calls: [{ contractAddress: SELL, entrypoint: "transferFrom", calldata: [TAKER, "0x1", "0x0"] }] }, expectCalls)).toThrow(/transferFrom/);
    expect(() => assertSwapCalls({ chainId: CHAIN, calls: [{ contractAddress: BUY, entrypoint: "transfer", calldata: [ROUTER, "0x1", "0x0"] }] }, expectCalls)).toThrow(/did not choose/);
    expect(() => assertSwapCalls({ chainId: CHAIN, calls: [{ contractAddress: ROUTER, entrypoint: "migrate", calldata: [] }] }, expectCalls)).toThrow(/will not sign/);
  });

  it("refuses a call value outside the field and the wrong chain", () => {
    const huge = "0x" + (2n ** 251n + 17n * 2n ** 192n + 1n).toString(16);
    expect(() => assertSwapCalls({ chainId: CHAIN, calls: [{ contractAddress: ROUTER, entrypoint: "swap", calldata: [huge] }] }, expectCalls)).toThrow(/field/);
    expect(() => assertSwapCalls({ ...okBuild, chainId: "0x1" }, expectCalls)).toThrow(/different Starknet network/);
  });
});

describe("simulation must match the quote", () => {
    const sell = -(10n ** 18n);
  const buy = 9_900n;
  const expected = { sellToken: SELL, buyToken: BUY, sellAmount: 10n ** 18n, minOut: 9_900n };

  it("accepts spending the sold token and receiving the minimum", () => {
    expect(() => assertSwapFills(
      [{ token: SELL, amount: sell.toString(), symbol: "ETH" }, { token: BUY, amount: buy.toString(), symbol: "STRK" }],
      expected,
    )).not.toThrow();
  });

  it("refuses no movement, spending more, receiving less, or spending a second token", () => {
    expect(() => assertSwapFills([], expected)).toThrow(/no token movement/);
    expect(() => assertSwapFills([{ token: SELL, amount: "-1", symbol: "ETH" }], expected)).toThrow(/less than the minimum/);
    expect(() => assertSwapFills(
      [{ token: SELL, amount: (-(10n ** 18n) - 1n).toString(), symbol: "ETH" }, { token: BUY, amount: buy.toString() }],
      expected,
    )).toThrow(/more than the quoted/);
    expect(() => assertSwapFills(
      [{ token: SELL, amount: sell.toString() }, { token: BUY, amount: buy.toString() }, { token: "0x55", amount: "-1", symbol: "USDC" }],
      expected,
    )).toThrow(/also spends USDC/);
  });
});

describe("AVNU requests", () => {
  it("asks the mainnet host with no API key and reads the first quote", async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const fetchImpl = async (url: string, init?: RequestInit) => {
      seen.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
      return new Response(JSON.stringify([quoteJson]), { status: 200 });
    };
    const q = await fetchAvnuQuotes({
      network: "SN_MAIN", chainId: CHAIN, sellToken: SELL, buyToken: BUY, sellAmount: 10n ** 18n, taker: TAKER,
    }, fetchImpl as typeof fetch);
    expect(q.quoteId).toBe(quoteJson.quoteId);
    expect(seen[0].url.startsWith(`${AVNU_API.SN_MAIN}/swap/v3/quotes?`)).toBe(true);
    expect(seen[0].url).toContain("size=1");
    expect(seen[0].headers["x-api-key"]).toBeUndefined();
    expect(JSON.stringify(seen[0].headers)).not.toMatch(/api-key|authorization/i);
  });

  it("uses the Sepolia host and says when there is no route", async () => {
    let host = "";
    const fetchImpl = async (url: string) => {
      host = new URL(url).host;
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    };
    await expect(fetchAvnuQuotes({
      network: "SN_SEPOLIA", chainId: "0x534e5f5345504f4c4941", sellToken: SELL, buyToken: BUY, sellAmount: 1n, taker: TAKER,
    }, fetchImpl as typeof fetch)).rejects.toThrow(/No swap route/);
    expect(host).toBe("sepolia.api.avnu.fi");
  });

  it("builds calls with includeApprove and does not sign anything", async () => {
    let body: any;
    const fetchImpl = async (_url: string, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify(okBuild), { status: 200 });
    };
    const calls = await fetchAvnuBuild({
      network: "SN_MAIN", chainId: CHAIN, quoteId: quoteJson.quoteId, taker: TAKER, slippage: 0.01,
      sellToken: SELL, account: TAKER, guard: GUARD,
    }, fetchImpl as typeof fetch);
    expect(body).toEqual({ quoteId: quoteJson.quoteId, takerAddress: TAKER, slippage: 0.01, includeApprove: true });
    expect(calls).toHaveLength(2);
  });

  it("turns a service failure into a sentence and does not echo the request", async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ messages: ["no liquidity"] }), { status: 400 });
    await expect(fetchAvnuQuotes({
      network: "SN_MAIN", chainId: CHAIN, sellToken: SELL, buyToken: BUY, sellAmount: 1n, taker: TAKER,
    }, fetchImpl as typeof fetch)).rejects.toThrow("no liquidity");
    const down = async () => { throw new Error(`connect ECONNREFUSED ${TAKER}`); };
    await expect(fetchAvnuQuotes({
      network: "SN_MAIN", chainId: CHAIN, sellToken: SELL, buyToken: BUY, sellAmount: 1n, taker: TAKER,
    }, down as typeof fetch)).rejects.toThrow("The swap service did not answer. Try again.");
  });
});
