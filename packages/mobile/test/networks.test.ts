import "../src/polyfills";
import { afterEach, describe, expect, it, vi } from "vitest";
import { falcon512 } from "@noble/post-quantum/falcon.js";
import * as wallet from "../../extension/src/background/wallet";
import { deriveFromSeed, falconVerify, signatureFelts } from "@pq-vault/kit";
import { IS_MAINNET } from "../../extension/src/shared/network";
import { XLAYER_CHAIN_ID } from "../../extension/src/shared/xlayer-net";
import { activityAmount, activityKind, mergeActivity } from "../src/chain/activity";
import { closeEngine, engineFor, openEngine } from "../src/chain/engine";
import { addressNetwork, bare, coinsUsd, networkOf, plainError } from "../src/chain/networks";
import { checkSideRecipient, prepareSideSend, readSide, sideActivity, sideAddress } from "../src/chain/side";
import { visiblePortfolioTokens } from "../src/chain/spam";
import { falconKeygen, forgetFalcon } from "../src/crypto/falcon";
import { seedFromMnemonic } from "../src/crypto/keys";
import { createHost } from "../src/host";
import { addressFromCode } from "../src/amount";

const WORDS = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const OTHER = "legal winner thank year wave sausage worth useful legal winner thank yellow";
const EVM = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";
const TO = "0x000000000000000000000000000000000000dEaD";
const OKB = { mint: "xlayer:okb", symbol: "OKB", name: "OKB", decimals: 18, amount: "1000000000000000000" };
const start = (walletId = "w", words = WORDS) => openEngine({ walletId, name: "W", index: 0, seed: seedFromMnemonic(words) });

/** A stand-in X Layer node. `sent` counts what reached it. */
function node(over: Record<string, (params: unknown[]) => unknown> = {}) {
  const sent: string[] = [];
  const answer: Record<string, (params: unknown[]) => unknown> = {
    eth_getBalance: () => "0xde0b6b3a7640000", eth_call: () => "0x", eth_getCode: () => "0x", eth_estimateGas: () => "0x5208",
    eth_getBlockByNumber: () => ({ baseFeePerGas: "0x1312d00" }), eth_maxPriorityFeePerGas: () => "0x1", eth_gasPrice: () => "0x1312d01",
    eth_getTransactionCount: () => "0x0", eth_sendRawTransaction: ([raw]) => { sent.push(String(raw)); return `0x${"ab".repeat(32)}`; }, eth_getTransactionReceipt: () => ({ status: "0x1" }), ...over,
  };
  vi.stubGlobal("fetch", async (_url: string, init?: { body?: string }) => {
    if (!init?.body) return { ok: false, status: 404, json: async () => ({}) };
    const one = (row: { id: number; method: string; params: unknown[] }) => {
      try { return { id: row.id, result: answer[row.method]!(row.params) }; } catch (err) { return { id: row.id, error: { message: (err as Error).message } }; }
    };
    const body = JSON.parse(init.body);
    return { ok: true, status: 200, json: async () => (Array.isArray(body) ? body.map(one) : one(body)) };
  });
  return sent;
}
afterEach(() => { vi.unstubAllGlobals(); closeEngine(); });

describe("one set of words, three networks", () => {
  it("runs on the real networks", () => { expect(IS_MAINNET).toBe(true); expect(XLAYER_CHAIN_ID).toBe(196); });

  it("opens the standard EVM address and the extension's Starknet address", async () => {
    await start();
    expect(await sideAddress("xlayer", "w")).toBe(EVM);
    const own = wallet.vaultAddress(deriveFromSeed(seedFromMnemonic(WORDS), 0, "pq").ecdsaPublicKey);
    expect(BigInt(await sideAddress("starknet", "w"))).toBe(BigInt(own));
    expect(await sideAddress("starknet", "w")).toHaveLength(66);
  });

  it("makes Falcon signatures Starknet accepts without WebAssembly", () => {
    // The phone signs with noble; the kit's reference build and its on-chain layout must both take the result.
    const pair = falcon512.keygen(new Uint8Array(48).fill(7));
    const message = new Uint8Array(32).fill(9);
    const raw = falcon512.sign(message, pair.secretKey);
    expect(falconVerify(raw, message, pair.publicKey)).toBe(true);
    const felts = signatureFelts(raw, pair.publicKey);
    expect(felts).toHaveLength(60);
    expect(felts.every((felt) => felt >= 0n && felt < 2n ** 251n)).toBe(true);
  });

  it("hands out copies of a key, so wiping one leaves the other", () => {
    const seed = new Uint8Array(48).fill(3);
    const a = falconKeygen(seed);
    a.secretKey.fill(0);
    expect(falconKeygen(seed).secretKey.some((byte) => byte !== 0)).toBe(true);
    forgetFalcon();
  });
});

describe("locking", () => {
  it("answers nobody once locked, even when it locks while opening", async () => {
    const opening = start();
    closeEngine();
    await opening.catch(() => undefined);
    await expect(engineFor("w")).rejects.toThrow("Unlock");
    expect(await wallet.isUnlocked()).toBe(false);
    await expect(wallet.sessionSeed()).rejects.toThrow("locked");
  });

  it("never signs one wallet's review with another wallet's key", async () => {
    const sent = node();
    await start("a");
    const review = await prepareSideSend("a", OKB, TO, 1000n);
    await start("b", OTHER);
    await expect(engineFor("a")).rejects.toThrow("Unlock");
    await expect(review.send()).rejects.toThrow("Unlock");
    expect(sent).toHaveLength(0);
  });

  it("keeps the seed and words out of what is stored", async () => {
    await start();
    const saved = JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.session.get(null)]);
    expect(saved).not.toContain("abandon");
    expect(saved).not.toContain(Buffer.from(seedFromMnemonic(WORDS)).toString("hex").slice(0, 24));
  });
});

describe("X Layer", () => {
  it("shows a balance only when it was really read", async () => {
    await start();
    node({ eth_getBalance: () => { throw new Error("busy"); } });
    await expect(readSide("xlayer", "w", [])).rejects.toThrow();
    let n = 0;
    node({ eth_call: () => { n++; if (n === 1) throw new Error("busy"); return n === 2 ? "0x" + "5".padStart(64, "0") : "0x" + "0".repeat(64); } });
    const read = await readSide("xlayer", "w", []);
    expect(read.coins.map((coin) => coin.amount)).toEqual(["1000000000000000000", "5"]);
  });

  it("refuses to review what the balance cannot cover", async () => {
    node({ eth_getBalance: () => "0x3e8" });
    await start();
    await expect(prepareSideSend("w", OKB, TO, 1000n)).rejects.toThrow("insufficient funds");
  });

  it("does not call a send failed when the node already has it", async () => {
    const sent = node({ eth_sendRawTransaction: () => { throw new Error("already known"); } });
    await start("k");
    const hash = await (await prepareSideSend("k", OKB, TO, 1000n)).send();
    expect(hash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(sent).toHaveLength(0);
    const [row] = await sideActivity("xlayer", "k");
    expect(row).toMatchObject({ signature: hash, network: "xlayer", status: "confirmed", detail: `To ${TO}` });
  });

  it("sends a review once", async () => {
    const sent = node();
    await start();
    const review = await prepareSideSend("w", OKB, TO, 1000n);
    await review.send();
    await expect(review.send()).rejects.toThrow();
    expect(sent).toHaveLength(1);
  });
});

describe("sending to the right network", () => {
  const STARK = `0x${"1".repeat(63)}`;
  it("tells addresses apart", () => {
    expect([addressNetwork(EVM), addressNetwork(STARK), addressNetwork("So11111111111111111111111111111111111111112"), addressNetwork("0x12")]).toEqual(["xlayer", "starknet", null, null]);
    expect([networkOf("SOL"), networkOf("xlayer:okb"), networkOf("starknet:STRK"), bare("starknet:0x1"), bare("SOL")]).toEqual(["solana", "xlayer", "starknet", "0x1", "SOL"]);
    expect(addressFromCode(`ethereum:${EVM}@196?value=1`)).toBe(EVM);
  });
  it("stops an address from the other network, a typo and a coin's own address", async () => {
    await start();
    const block = async (network: "xlayer" | "starknet", to: string) => (await checkSideRecipient(network, "w", EVM, to)).block;
    expect(await block("starknet", EVM)).toContain("would be lost");
    expect(await block("xlayer", STARK)).toContain("would be lost");
    expect(await block("xlayer", EVM.replace("Ef", "eF"))).toContain("typo");
    expect(await block("xlayer", "0x1E4a5963aBFD975d8c9021ce480b42188849D41d")).toContain("coin address");
    expect(await block("xlayer", "abc")).toContain("X Layer");
  });
});

describe("what the user reads", () => {
  it("never shows a raw address or method name", () => {
    for (const text of ["refusing to sign: account runs an unpinned class 0x1234567890abcdef1234", "call multi_route_swap failed", "x".repeat(400), "EVM error: OutOfFunds", "Network request failed"]) {
      expect(plainError(new Error(text), "xlayer", true)).not.toMatch(/0x|_|refusing|EVM|xxxx/);
    }
  });
  it("is zero only when there is nothing, and unknown when a price is missing", () => {
    const coin = { mint: "xlayer:0x1", symbol: "X", name: "X", decimals: 0 };
    expect(coinsUsd([{ ...coin, amount: "0" }], {})).toBe(0);
    expect(coinsUsd([{ ...coin, amount: "2" }], {})).toBeNull();
    expect(coinsUsd([{ ...coin, amount: "2" }], { "xlayer:0x1": 3 })).toBe(6);
  });
  it("hides an unpriced coin that calls itself USDC on another network", () => {
    const fake = { mint: "starknet:0x99", symbol: "USDC", name: "USDC", decimals: 6, amount: "5000000" };
    expect(visiblePortfolioTokens([fake, OKB], {}, true)).toEqual([OKB]);
  });
  it("reads amounts with digits and dots in the symbol, newest first", () => {
    const row = (title: string, time: number | null) => ({ signature: title, slot: 0, time, status: "confirmed" as const, title, detail: "", programs: [] });
    expect(activityAmount(row("Sent 1,200.5 USDT0", 1))).toBe("−1,200.5 USDT0");
    expect(activityKind(row("Received 1 USDC.e", 1))).toBe("received");
    expect(mergeActivity([row("a", 1)], null, [row("b", 3), row("c", null)]).map((item) => item.title)).toEqual(["b", "a", "c"]);
  });
});

it("gives back its own copy of stored data, and survives a broken file", async () => {
  const files = new Map<string, string>([["bad", "{"]]);
  const { local } = createHost({ read: (key) => files.get(key) ?? null, write: (key, text) => { files.set(key, text); }, remove: (key) => { files.delete(key); } }).storage;
  await local.set({ list: [1] });
  ((await local.get("list")).list as number[]).push(2);
  expect((await local.get("list")).list).toEqual([1]);
  expect(await local.get("bad")).toEqual({});
});
