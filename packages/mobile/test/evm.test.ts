import "../src/polyfills";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeEngine, openEngine } from "../src/chain/engine";
import { encodeQuote, encodeSwap } from "../src/chain/evm-codec";
import { EVM, EVM_COINS, forgetGeckoRows, geckoIdOf } from "../src/chain/evm-coins";
import { addressFits, coinFor, explorerFor, kindsOf, plainError } from "../src/chain/networks";
import { checkSideRecipient, coinsOf, findCoin, prepareSideSend, prepareSideSwap, quoteSide, readSide, sideActivity, sideAddress, sideRoom, SIDE } from "../src/chain/side";
import { sideList } from "../src/chain/side-market";
import { seedFromMnemonic } from "../src/crypto/keys";
import { checksumAddress, encodeCall, pad32, selector } from "../../extension/src/shared/xlayer-codec";

const WORDS = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const ME = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";
const TO = "0x1111111111111111111111111111111111111111";
const ETHER = 10n ** 18n;
const word = (n: bigint | number) => `0x${pad32(BigInt(n))}`;
const coin = (network: "ethereum" | "base", symbol: string, amount = 0n) => ({ ...EVM_COINS[network].find((row) => row.symbol === symbol)!, amount: amount.toString() });
const start = () => openEngine({ walletId: "w", name: "W", index: 0, seed: seedFromMnemonic(WORDS) });

interface Call { to: string; data: string; from?: string; value?: string }
/** A stand-in node. `call` answers contract reads; anything it leaves out answers with zero. */
function node(over: { call?: (tx: Call) => string | undefined; rpc?: Record<string, (params: unknown[], url: string) => unknown>; web?: (url: string) => unknown } = {}) {
  const sent: { raw: string; url: string }[] = [];
  const asked: string[] = [];
  const answer: Record<string, (params: unknown[], url: string) => unknown> = {
    eth_getBalance: () => `0x${ETHER.toString(16)}`, eth_getCode: () => "0x", eth_estimateGas: () => "0x5208",
    eth_call: ([tx]) => over.call?.(tx as Call) ?? word(0),
    eth_getBlockByNumber: () => ({ baseFeePerGas: "0x3b9aca00" }), eth_maxPriorityFeePerGas: () => "0x5f5e100",
    eth_getTransactionCount: () => "0x7", eth_getTransactionByHash: () => ({}), eth_getTransactionReceipt: () => null,
    eth_sendRawTransaction: ([raw], url) => { sent.push({ raw: String(raw), url }); return `0x${"ab".repeat(32)}`; }, ...over.rpc,
  };
  vi.stubGlobal("fetch", async (url: string, init?: { body?: string }) => {
    if (!init?.body) { const body = over.web?.(String(url)); return { ok: body != null, status: body == null ? 404 : 200, json: async () => body }; }
    const one = (row: { id: number; method: string; params: unknown[] }) => {
      asked.push(row.method);
      try { return { id: row.id, result: answer[row.method]!(row.params, url) }; } catch (err) { if ((err as Error).name === "Down") throw err; return { id: row.id, error: { message: (err as Error).message } }; }
    };
    const body = JSON.parse(init.body);
    const rows = Array.isArray(body) ? body.map(one) : one(body);
    return { ok: true, status: 200, json: async () => rows };
  });
  return { sent, asked };
}
const down = () => { const err = new Error("fetch failed"); err.name = "Down"; throw err; };

beforeEach(forgetGeckoRows);
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); closeEngine(); });

describe("one EVM address, three networks", () => {
  it("is the same standard address everywhere, and says EVM once", async () => {
    await start();
    expect(await Promise.all((["ethereum", "base", "xlayer"] as const).map((id) => sideAddress(id, "w")))).toEqual([ME, ME, ME]);
    expect(SIDE).toEqual(["ethereum", "base", "xlayer", "starknet"]);
    expect(kindsOf(["solana", ...SIDE])).toBe("Solana · EVM · Starknet");
    expect((["ethereum", "base", "xlayer", "starknet", "solana"] as const).map((id) => addressFits(ME, id))).toEqual([true, true, true, false, false]);
    expect(explorerFor("base", "coin", "0x1")).toBe("https://basescan.org/token/0x1");
  });
  it("lists coins with valid addresses, once each, all with a price source", () => {
    for (const id of ["ethereum", "base"] as const) {
      const rows = coinsOf(id);
      expect(rows[0]!.mint).toBe(`${id}:eth`);
      expect(new Set(rows.map((row) => row.mint)).size).toBe(rows.length);
      for (const row of rows.slice(1)) expect(row.mint).toMatch(new RegExp(`^${id}:0x[0-9a-f]{40}$`));
      expect(rows.every((row) => geckoIdOf(row.mint))).toBe(true);
      for (const address of [EVM[id].router, EVM[id].quoter, EVM[id].weth]) expect(checksumAddress(address)).toBe(address);
    }
  });
  it("starts a send to a scanned address from the most valuable coin that can go there", () => {
    const row = (mint: string, amount: string) => ({ mint, symbol: "", name: "", decimals: 0, amount });
    expect(coinFor(TO, [row("SOL", "9"), row("base:eth", "0"), row("base:0x1", "5"), row("ethereum:eth", "1")])).toBe("base:0x1");
    expect(coinFor(TO, [row("SOL", "9")])).toBe("ethereum:eth");
    expect(coinFor(`0x${"1".repeat(63)}`, [])).toBe("starknet:STRK");
  });
});

describe("balances", () => {
  it("keeps the last coins on screen when a listed one cannot be read", async () => {
    await start();
    const usdc = coin("base", "USDC").mint.slice(5);
    node({ call: ({ to }) => { if (to === usdc) throw new Error("rate limited"); return word(0); } });
    await expect(readSide("base", "w", [])).rejects.toThrow("did not answer");
    node({ call: ({ to }) => word(to === usdc ? 5 : 0) });
    expect((await readSide("base", "w", [])).coins.map((row) => [row.mint, row.amount])).toEqual([["base:eth", ETHER.toString()], [`base:${usdc}`, "5"]]);
  });
  it("asks the next node for only what the first could not answer", async () => {
    await start();
    let refused = 0;
    node({ rpc: { eth_call: ([, ,], url) => { if (url === EVM.ethereum.rpcs[0] && refused++ < 1) throw new Error("rate limited"); return word(3); } } });
    expect((await readSide("ethereum", "w", [])).coins).toHaveLength(EVM_COINS.ethereum.length);
  });
  it("finds a coin wherever it exists, and does not call it missing when a network was silent", async () => {
    await start();
    const there = (name: string) => ({ to, data }: Call) => (to && data === selector("decimals()") ? word(6) : data === selector("symbol()") || data === selector("name()") ? `0x${Buffer.from(name).toString("hex").padEnd(64, "0")}` : undefined);
    node({ call: there("ABC"), rpc: { eth_getCode: (_p, url) => (url.includes("base") ? "0x60" : "0x") } });
    expect(await findCoin(["ethereum", "base", "xlayer"], "w", TO)).toEqual([{ mint: `base:${TO}`, symbol: "ABC", name: "ABC", decimals: 6 }]);
    node();
    await expect(findCoin(["ethereum", "base"], "w", TO)).rejects.toThrow("no coin at that address on Ethereum or Base");
    node({ rpc: { eth_getCode: (_p, url) => (url.includes("base") ? down() : "0x") } });
    await expect(findCoin(["ethereum", "base"], "w", TO)).rejects.toThrow("Can’t reach Base");
  });
});

describe("sending", () => {
  it("signs for the coin's own network, and never charges more than the fee shown", async () => {
    await start();
    const { sent } = node({ call: ({ to }) => (to === EVM.base.l1Oracle ? word(10n ** 12n) : undefined) });
    const eth = await prepareSideSend("w", coin("ethereum", "ETH"), TO, 1000n);
    // 25,200 gas at twice the base fee plus the tip.
    expect(eth.signPreview.feeText).toBe("Up to 0.0000529 ETH");
    await eth.send();
    await (await prepareSideSend("w", coin("base", "ETH"), TO, 1000n)).send();
    // Type 2, then a list whose first item is the chain: 1 is the byte 01, 8453 is 82 2105.
    expect(sent[0]!.raw).toMatch(/^0x02f8..01/);
    expect(sent[1]!.raw).toMatch(/^0x02f8..822105/);
    expect(sent.map((row) => row.url)).toEqual([EVM.ethereum.rpcs[0], EVM.base.rpcs[0]]);
  });
  it("counts Base's charge for space on Ethereum in the fee and in what is left behind", async () => {
    await start();
    const l1 = ETHER / 1000n;
    node({ call: ({ to }) => (to === EVM.base.l1Oracle ? word(l1) : undefined) });
    expect((await prepareSideSend("w", coin("base", "ETH"), TO, 1n)).signPreview.feeText).toBe("Up to 0.00105 ETH");
    await expect(prepareSideSend("w", coin("base", "ETH"), TO, ETHER - l1)).rejects.toThrow("insufficient funds");
    const room = await sideRoom("w", coin("base", "ETH", ETHER));
    expect(room).toBeLessThan(ETHER - 2n * l1);
    await expect(prepareSideSend("w", coin("base", "ETH"), TO, room)).resolves.toBeTruthy();
    expect(await sideRoom("w", coin("base", "USDC", 5n))).toBe(5n);
  });
  it("asks again when the fee has gone up since the review", async () => {
    await start();
    let base = 10n ** 9n;
    const { sent } = node({ rpc: { eth_getBlockByNumber: () => ({ baseFeePerGas: `0x${base.toString(16)}` }) } });
    const made = await prepareSideSend("w", coin("ethereum", "ETH"), TO, 1n);
    base = 2n * 10n ** 9n;
    await expect(made.send()).rejects.toThrow("fee went up");
    expect(sent).toHaveLength(0);
  });
  it("sends a review once, even when tapped twice, and never after a lock", async () => {
    await start();
    const { sent } = node();
    const made = await prepareSideSend("w", coin("ethereum", "ETH"), TO, 1n);
    const both = await Promise.allSettled([made.send(), made.send()]);
    expect(both.map((row) => row.status).sort()).toEqual(["fulfilled", "rejected"]);
    await expect(made.send()).rejects.toThrow("expired");
    const other = await prepareSideSend("w", coin("base", "USDC"), TO, 1n).catch(() => null);
    expect(other).toBeNull(); // a coin that answers "no"
    const late = await prepareSideSend("w", coin("base", "ETH"), TO, 1n);
    closeEngine();
    await expect(late.send()).rejects.toThrow("Unlock");
    expect(sent).toHaveLength(1);
  });
  it("counts as sent once any node may have it, but not when all refused it", async () => {
    await start();
    // The first node goes quiet after taking it; the second would refuse a copy.
    node({ rpc: { eth_sendRawTransaction: (_p, url) => { if (url === EVM.base.rpcs[0]) down(); throw new Error("nonce too low"); } } });
    expect(await (await prepareSideSend("w", coin("base", "ETH"), TO, 1n)).send()).toMatch(/^0x[0-9a-f]{64}$/);
    expect((await sideActivity("base", "w")).at(-1)).toMatchObject({ network: "base", pending: true, detail: `To ${TO}` });
    vi.setSystemTime(Date.now() + 600_000);
    node({ rpc: { eth_getTransactionCount: () => "0x9", eth_sendRawTransaction: () => { throw new Error("insufficient funds for gas"); } } });
    await expect((await prepareSideSend("w", coin("base", "ETH"), TO, 1n)).send()).rejects.toThrow("insufficient funds");
  });
  it("does not replace a payment that is still on its way", async () => {
    await start();
    vi.setSystemTime(Date.now() + 3_600_000);
    let seen: unknown = null;
    const { sent } = node({ rpc: { eth_getTransactionCount: () => "0x20", eth_getTransactionByHash: () => seen } });
    await (await prepareSideSend("w", coin("ethereum", "ETH"), TO, 1n)).send();
    const next = await prepareSideSend("w", coin("ethereum", "ETH"), TO, 1n);
    await expect(next.send()).rejects.toThrow("still working on your last one");
    seen = {};
    await next.send();
    expect(sent).toHaveLength(2);
    // The number after 0x20.
    expect(sent[1]!.raw).toMatch(/^0x02f8..0121/);
  });
});

describe("who it goes to", () => {
  it("knows a coin, a wallet with added features, and an app", async () => {
    await start();
    const check = (to: string) => checkSideRecipient("base", "w", ME, to);
    node();
    expect((await check(coin("base", "USDC").mint.slice(5))).block).toContain("coin address");
    expect((await check(ME)).warns).toEqual(["This is your own address."]);
    expect((await check(`0x${"1".repeat(63)}`)).block).toContain("Base coins sent there would be lost");
    expect((await checkSideRecipient("starknet", "w", "0x1", TO)).block).toContain("Starknet coins sent there would be lost");
    node({ rpc: { eth_getCode: () => `0xef0100${"2".repeat(40)}` } });
    expect(await check(TO)).toEqual({ address: TO, block: "", warns: [] });
    node({ rpc: { eth_getCode: () => "0x60" }, call: () => { throw new Error("execution reverted"); } });
    expect((await check(TO)).warns).toEqual([expect.stringContaining("may belong to an app")]);
  });
});

describe("swapping", () => {
  const SWAP = selector("multicall(uint256,bytes[])");
  /** Each pool pays `rate` per coin; only the 0.05% pool exists. */
  const pools = (state: { allowance: bigint; rate?: bigint }) => (tx: Call) => {
    if (tx.data.startsWith(selector("allowance(address,address)"))) return word(state.allowance);
    if (tx.to !== EVM.ethereum.quoter) return undefined;
    if (!tx.data.includes("0001f4") || tx.data.length > 10 + 64 * 5) throw new Error("execution reverted");
    return word(BigInt(`0x${tx.data.slice(74, 138)}`) * (state.rate ?? 2n));
  };
  const eth = () => coin("ethereum", "ETH");
  const usdt = () => coin("ethereum", "USDT");

  it("finds the best pool, and says when there is none", async () => {
    node({ call: pools({ allowance: 0n }) });
    const quote = await quoteSide("w", eth(), usdt(), 1_000_000n, 100);
    expect(quote).toMatchObject({ outAmount: "2000000", otherAmountThreshold: "1980000", priceImpactPct: "0", route: "Uniswap" });
    node({ call: () => { throw new Error("execution reverted"); } });
    await expect(quoteSide("w", eth(), usdt(), 1n, 100)).rejects.toThrow("no swap route");
  });
  it("goes through dollars when that pays more than the pool against ETH", async () => {
    const usdc = EVM.base.usdc.slice(2).toLowerCase();
    // The one direct pool is nearly empty: a fifth of the money comes back.
    node({ call: (tx) => { if (tx.to !== EVM.base.quoter) return undefined; const raw = BigInt(`0x${tx.data.slice(74, 138)}`); return word(tx.data.includes(usdc) ? raw : raw / 5n); } });
    const quote = await quoteSide("w", coin("base", "ETH"), coin("base", "EURC"), 1_000_000n, 100);
    expect(quote.outAmount).toBe("1000000");
  });
  it("sells ETH in one step and keeps the least that was promised", async () => {
    await start();
    const state = { allowance: 0n, rate: 2n };
    const { sent } = node({ call: pools(state) });
    const quote = await quoteSide("w", eth(), usdt(), 1_000_000n, 100);
    const made = await prepareSideSwap("w", eth(), usdt(), 1_000_000n, 100, quote);
    expect(made.next).toBeUndefined();
    expect(made.quote!.otherAmountThreshold).toBe("1980000");
    vi.setSystemTime(Date.now() + 7_200_000);
    await expect(made.send()).rejects.toThrow("expired");
    state.rate = 1n;
    await expect(prepareSideSwap("w", eth(), usdt(), 1_000_000n, 100, quote)).rejects.toThrow("price moved");
    expect(sent).toHaveLength(0);
  });
  it("clears Tether's old limit, allows this amount only, then swaps", async () => {
    await start();
    vi.setSystemTime(Date.now() + 10_800_000);
    const state = { allowance: 5n };
    let count = 0x40;
    const steps: string[] = [];
    node({ call: (tx) => { if (tx.from) steps.push(tx.data); return pools(state)(tx); }, rpc: { eth_getTransactionReceipt: () => ({ status: "0x1" }), eth_getTransactionCount: () => `0x${(count++).toString(16)}` } });
    const quote = await quoteSide("w", usdt(), eth(), 1_000_000n, 100);
    const clear = await prepareSideSwap("w", usdt(), eth(), 1_000_000n, 100, quote);
    expect(clear.step).toContain("clear the old limit");
    const hash = await clear.send();
    state.allowance = 0n;
    const allow = await clear.next!(hash);
    expect(allow.step).toBeUndefined();
    const second = await allow.send();
    state.allowance = 1_000_000n;
    const swap = await allow.next!(second);
    expect(swap.next).toBeUndefined();
    const approve = (amount: bigint) => encodeCall("approve(address,uint256)", [pad32(BigInt(EVM.ethereum.router)), pad32(amount)]);
    expect(steps.slice(0, 2)).toEqual([approve(0n), approve(1_000_000n)]);
    expect(steps[2]!.startsWith(SWAP)).toBe(true);
    // Paid out as plain ETH, to this wallet.
    expect(steps[2]).toContain(`${selector("unwrapWETH9(uint256,address)").slice(2)}${pad32(1_980_000n)}${pad32(BigInt(ME))}`);
  });
  it("wraps one for one, without a pool or an approval", async () => {
    await start();
    const { asked } = node();
    const quote = await quoteSide("w", eth(), coin("ethereum", "WETH"), 5n, 100);
    expect(quote).toMatchObject({ outAmount: "5", otherAmountThreshold: "5" });
    expect((await prepareSideSwap("w", coin("ethereum", "WETH"), eth(), 5n, 100, quote)).next).toBeUndefined();
    expect(asked).not.toContain("eth_sendRawTransaction");
  });
  it("encodes routes the way Uniswap reads them", () => {
    const [a, b, c] = [1, 2, 3].map((n) => `0x${String(n).repeat(40)}`) as [string, string, string];
    expect(encodeQuote({ path: [a, b], fees: [500] }, 9n)).toBe(`${selector("quoteExactInput(bytes,uint256)")}${pad32(64n)}${pad32(9n)}${pad32(43n)}${"1".repeat(40)}0001f4${"2".repeat(40)}${"0".repeat(42)}`);
    const data = encodeSwap({ route: { path: [a, b, c], fees: [500, 3000] }, to: a, amountIn: 9n, minOut: 8n, deadline: 7n, nativeOut: false });
    expect(data).toContain(`${"1".repeat(40)}0001f4${"2".repeat(40)}000bb8${"3".repeat(40)}`);
    expect((data.length - 10) % 64).toBe(0);
  });
});

it("prices both networks from one request, and fails loudly when there is none", async () => {
  let asked = 0;
  node({ web: (url) => { if (!url.includes("coins/markets")) return null; asked++; return [{ id: "ethereum", current_price: 1600, market_cap: 5 }, { id: "weth", current_price: 1600 }, { id: "aerodrome-finance", current_price: 0.4, market_cap: 9 }]; } });
  expect((await sideList("base")).map((row) => row.symbol)).toEqual(["ETH", "AERO"]);
  expect((await sideList("ethereum")).map((row) => row.symbol)).toEqual(["ETH"]);
  expect(asked).toBe(1);
  forgetGeckoRows();
  node();
  await expect(sideList("base")).rejects.toThrow();
});

it("explains a stuck payment in plain words", () => {
  expect(plainError(new Error("replacement transaction underpriced"), "ethereum", true)).toContain("still working on your last one");
});
