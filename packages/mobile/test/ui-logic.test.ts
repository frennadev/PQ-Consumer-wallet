import { afterEach, describe, expect, it, vi } from "vitest";
import { addressFromCode, percentOf, shareOf, swapRoom, tokensForUsd } from "../src/amount";
import { importedOverview, overviewUsd, vaultOverview } from "../src/chain/overview";
import { memoryStore } from "../src/storage/memory";
import { listWatch, toggleWatch } from "../src/storage/watch";

const ADDRESS = "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk";

describe("amounts typed on the keypad", () => {
  it("turns dollars into coins and never rounds up", () => {
    expect(tokensForUsd("10", 3, 6)).toBe("3.333333");
    expect(tokensForUsd("50", 100, 9)).toBe("0.5");
    expect(tokensForUsd("7", 1, 0)).toBe("7");
    for (const bad of ["", "0", ".", "-1"]) expect(tokensForUsd(bad, 3, 6)).toBe("");
    expect(tokensForUsd("10", null, 6)).toBe("");
    expect(tokensForUsd("10", 0, 6)).toBe("");
  });

  it("keeps the slider inside 0 to 100", () => {
    expect(shareOf(null, 100n)).toBe(0);
    expect(shareOf(5n, 0n)).toBe(0);
    expect(shareOf(25n, 100n)).toBe(25);
    expect(shareOf(500n, 100n)).toBe(100);
  });

  it("leaves SOL for the fee when an ordinary wallet swaps its maximum", () => {
    expect(swapRoom(2_632_836_980n, true)).toBe(2_627_836_980n);
    expect(percentOf(swapRoom(1_000_000_000n, true), 100, 9)).toBe("0.995");
    expect(swapRoom(5_000_000n, true)).toBe(0n);
    expect(swapRoom(1_000n, true)).toBe(0n);
    expect(swapRoom(1_000n, false)).toBe(1_000n);
  });

  it("reads an address out of a scanned code", () => {
    expect(addressFromCode(` ${ADDRESS}\n`)).toBe(ADDRESS);
    expect(addressFromCode(`solana:${ADDRESS}?amount=1&label=Shop`)).toBe(ADDRESS);
    expect(addressFromCode(`SOLANA://${ADDRESS}`)).toBe(ADDRESS);
    expect(addressFromCode("toly.sol")).toBe("toly.sol");
  });
});

describe("saved coins", () => {
  it("adds, removes, and survives a damaged list", async () => {
    memoryStore.clear();
    const coin = { mint: "A", symbol: "A", name: "Coin A", decimals: 6 };
    await toggleWatch(memoryStore, coin);
    await toggleWatch(memoryStore, { ...coin, mint: "B" });
    expect((await listWatch(memoryStore)).map((row) => row.mint)).toEqual(["B", "A"]);
    await toggleWatch(memoryStore, coin);
    expect((await listWatch(memoryStore)).map((row) => row.mint)).toEqual(["B"]);
    await memoryStore.set("aether.watch", "{not json");
    expect(await listWatch(memoryStore)).toEqual([]);
  });
});

describe("a balance that could not be read", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  // The session relies on this: without the error, offline looks like an empty wallet, or a vault nobody set up.
  it("is reported as an error, not as zero", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
    expect((await importedOverview(ADDRESS)).error).toBeTruthy();
    expect((await vaultOverview(ADDRESS)).error).toBeTruthy();
  });

  it("has no dollar value until a price is known", async () => {
    const overview = { address: ADDRESS, exists: true, imported: true, sol: "1", nonce: "0", tokens: [{ mint: "SOL", amount: "1000000000", decimals: 9, symbol: "SOL", name: "Solana" }] };
    expect(overviewUsd(overview, {})).toBeNull();
  });
});
