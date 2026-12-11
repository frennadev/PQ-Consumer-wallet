// AVNU quote parsing and the checks before a swap is signed. Fetch is mocked; nothing is sent.
import { describe, expect, it } from "vitest";
import { friendlyError } from "../src/shared/errors.js";
import {
  AVNU_API, AVNU_BUSY, AVNU_EXCHANGE, assertStrkLeftForFee, assertSwapCalls, decodeMultiRouteSwap, assertSwapFills, fetchAvnuBuild, fetchAvnuQuotes, minReceived, parseAvnuQuote, parseBps,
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

// A real mainnet /swap/v3/build (1 STRK -> AETHER, 1% slippage; ROUTER is AVNU's exchange),
// re-pointed at this file's pair. Layout from the exchange class ABI (multi_route_swap).
const SELL_AMT = 10n ** 18n;
const BUY_AMT = BigInt("0x150448d368e2f300000");
const MIN_OUT = minReceived(BUY_AMT, 0.01);
const hx = (n: bigint) => "0x" + n.toString(16);
const swapCalldata = (o: Partial<Record<"sell" | "sellAmt" | "buy" | "min" | "to" | "fee", string>> = {}) => [
  o.sell ?? SELL, o.sellAmt ?? hx(SELL_AMT), "0x0", o.buy ?? BUY, hx(BUY_AMT), "0x0", o.min ?? hx(MIN_OUT), "0x0",
  o.to ?? TAKER, o.fee ?? "0x0", "0x0", "0x1",
  SELL, BUY, "0x5dd3d2f4429af886cd1a3b08289dbcea99a294197e9eb43b0e0325b4b", "0xe8d4a51000", "0x6",
  BUY, SELL, "0x28f5c28f5c28f5c28f5c28f5c28f5c2", "0x4e20", "0x6c90ced674399bf62eb83b6288e16c62c5e5a33819ce903452d8b278e739d52", "0x35e3e64d1c00000000000000000",
];
const approveCall = (o: { token?: string; spender?: string; amount?: bigint; entrypoint?: string } = {}) =>
  ({ contractAddress: o.token ?? SELL, entrypoint: o.entrypoint ?? "approve", calldata: [o.spender ?? ROUTER, hx(o.amount ?? SELL_AMT), "0x0"] });
const swapCall = (o: Parameters<typeof swapCalldata>[0] = {}, at = ROUTER, entrypoint = "multi_route_swap") =>
  ({ contractAddress: at, entrypoint, calldata: swapCalldata(o) });
const okBuild = { chainId: CHAIN, calls: [approveCall(), swapCall()] };
const expectCalls = { chainId: CHAIN, network: "SN_MAIN" as const, sellToken: SELL, buyToken: BUY, account: TAKER, sellAmount: SELL_AMT, minOut: MIN_OUT };
const build = (...calls: unknown[]) => ({ chainId: CHAIN, calls });

describe("swap calls before they can be signed (allowlist)", () => {
  it("pins the AVNU exchange per network", () => {
    expect(BigInt(AVNU_EXCHANGE.SN_MAIN)).toBe(BigInt(ROUTER));
    expect(BigInt(AVNU_EXCHANGE.SN_SEPOLIA)).toBe(BigInt("0x02c56e8b00dbe2a71e57472685378fc8988bba947e9a99b26a00fade2b4fe7c2"));
  });

  it("keeps approve(exchange) + multi_route_swap, and a swap with no approve", () => {
    expect(assertSwapCalls(okBuild, expectCalls).map((c) => c.entrypoint)).toEqual(["approve", "multi_route_swap"]);
    expect(assertSwapCalls(build(swapCall()), expectCalls)).toHaveLength(1);
    expect(assertSwapCalls(build(approveCall({ entrypoint: "increase_allowance" }), swapCall()), expectCalls)).toHaveLength(2);
  });

  it("decodes the swap arguments", () => {
    const d = decodeMultiRouteSwap(swapCalldata());
    expect(d.sellAmount).toBe(SELL_AMT);
    expect(d.buyAmount).toBe(BUY_AMT);
    expect(d.minAmount).toBe(MIN_OUT);
    expect(BigInt(d.beneficiary)).toBe(BigInt(TAKER));
    expect(d.routes).toBe(1n);
  });

  it("refuses an approval: too large, of another token, for another spender, second, or after the swap", () => {
    expect(() => assertSwapCalls(build(approveCall({ amount: SELL_AMT + 1n }), swapCall()), expectCalls)).toThrow(/more than you are selling/);
    expect(() => assertSwapCalls(build(approveCall({ token: BUY }), swapCall()), expectCalls)).toThrow(/different token/);
    expect(() => assertSwapCalls(build(approveCall({ spender: "0x1234" }), swapCall()), expectCalls)).toThrow(/spender other than the AVNU exchange/);
    expect(() => assertSwapCalls(build(approveCall({ spender: TAKER }), swapCall()), expectCalls)).toThrow(/spender other than/);
    expect(() => assertSwapCalls(build(approveCall(), approveCall(), swapCall()), expectCalls)).toThrow(/unexpected number of calls/);
    expect(() => assertSwapCalls(build(swapCall(), approveCall()), expectCalls)).toThrow(/unexpected place/);
    const huge = { contractAddress: SELL, entrypoint: "approve", calldata: [ROUTER, "0xffffffffffffffffffffffffffffffff", "0xffffffffffffffffffffffffffffffff"] };
    expect(() => assertSwapCalls(build(huge, swapCall()), expectCalls)).toThrow(/more than you are selling/);
  });

  it("refuses a swap on another contract, a second swap, or none", () => {
    expect(() => assertSwapCalls(build(swapCall({}, "0x1234")), expectCalls)).toThrow(/not the AVNU exchange/);
    expect(() => assertSwapCalls(build(swapCall(), swapCall()), expectCalls)).toThrow(/more than one trade/);
    expect(() => assertSwapCalls(build(approveCall()), expectCalls)).toThrow(/did not include the trade/);
    // The Sepolia exchange is not accepted on mainnet.
    expect(() => assertSwapCalls(build(swapCall({}, AVNU_EXCHANGE.SN_SEPOLIA)), expectCalls)).toThrow(/not the AVNU exchange/);
  });

  it("refuses a swap with another pair, amount, beneficiary, a lower minimum or an integrator fee", () => {
    expect(() => assertSwapCalls(build(swapCall({ buy: "0x55" })), expectCalls)).toThrow(/different pair/);
    expect(() => assertSwapCalls(build(swapCall({ sell: "0x55" })), expectCalls)).toThrow(/different pair/);
    expect(() => assertSwapCalls(build(swapCall({ sellAmt: hx(SELL_AMT + 1n) })), expectCalls)).toThrow(/different amount/);
    expect(() => assertSwapCalls(build(swapCall({ to: "0x1234" })), expectCalls)).toThrow(/not this account/);
    expect(() => assertSwapCalls(build(swapCall({ min: hx(MIN_OUT / 2n) })), expectCalls)).toThrow(/minimum is lower/);
    expect(() => assertSwapCalls(build(swapCall({ min: "0x0" })), { ...expectCalls, minOut: 0n })).toThrow(/minimum is lower/);
    expect(() => assertSwapCalls(build(swapCall({ fee: "0x1e" })), expectCalls)).toThrow(/integrator fee/);
    // A minimum above ours is fine (tighter for the user).
    expect(assertSwapCalls(build(swapCall({ min: hx(MIN_OUT + 1n) })), expectCalls)).toHaveLength(1);
  });

  it("refuses every other entry point, including ones the old blocklist allowed", () => {
    for (const [at, ep] of [
      [SELL, "transferFrom"], [SELL, "transfer"], [BUY, "transfer"], [SELL, "set_approval_for_all"], [ROUTER, "swap_exact_token_to"],
      [ROUTER, "migrate"], [ROUTER, "upgrade"], [TAKER, "upgrade"], [GUARD, "swap"], [ROUTER, "set_swap_exact_token_to_fees_bps"],
    ]) {
      expect(() => assertSwapCalls(build({ contractAddress: at, entrypoint: ep, calldata: swapCalldata() }), expectCalls)).toThrow(/will not sign|unexpected place/);
    }
  });

  it("refuses a call value outside the field, a bad u256, a short call and the wrong chain", () => {
    const huge = "0x" + (2n ** 251n + 17n * 2n ** 192n + 1n).toString(16);
    expect(() => assertSwapCalls(build(swapCall({ to: huge })), expectCalls)).toThrow(/field/);
    expect(() => assertSwapCalls(build(swapCall({ sellAmt: hx(2n ** 128n) })), expectCalls)).toThrow(/bad sell amount/);
    expect(() => assertSwapCalls(build({ contractAddress: ROUTER, entrypoint: "multi_route_swap", calldata: ["0x1"] }), expectCalls)).toThrow(/incomplete/);
    expect(() => assertSwapCalls({ ...okBuild, chainId: "0x1" }, expectCalls)).toThrow(/different Starknet network/);
  });
});

describe("selling STRK leaves STRK for the fee", () => {
  const S = 10n ** 18n;
  it("passes when amount + fee limit fit", () => {
    expect(() => assertStrkLeftForFee(8n * S, S, 10n * S)).not.toThrow();
  });
  it("refuses 9.8 of 10 STRK with a 1 STRK fee limit and says the most", () => {
    expect(() => assertStrkLeftForFee(98n * S / 10n, S, 10n * S)).toThrow(/at most 8\.9 STRK/);
  });
  it("says the fee when nothing is left", () => {
    expect(() => assertStrkLeftForFee(S, 2n * S, S)).toThrow(/needs up to 2 STRK/);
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
      sellToken: SELL, buyToken: BUY, account: TAKER, sellAmount: SELL_AMT, minOut: MIN_OUT,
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

  it("words a 429 for swaps, not as an RPC problem", async () => {
    const busy = async () => new Response(JSON.stringify({ messages: ["Too many requests"] }), { status: 429 });
    await expect(fetchAvnuQuotes({
      network: "SN_MAIN", chainId: CHAIN, sellToken: SELL, buyToken: BUY, sellAmount: 1n, taker: TAKER,
    }, busy as typeof fetch)).rejects.toThrow(AVNU_BUSY);
    const f = friendlyError(AVNU_BUSY).text;
    expect(f).toMatch(/swap price service is busy/);
    expect(f).not.toMatch(/RPC/);
  });
});
