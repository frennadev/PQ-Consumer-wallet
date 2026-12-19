import { afterEach, describe, expect, it } from "vitest";
import { homepagePriceMints, priceMintBatches, readPriceBatch, SOLANA_PRICE_BATCH, uniquePriceMints } from "../src/shared/solana-prices.js";

const WSOL = "So11111111111111111111111111111111111111112";

function mintAt(index: number): string {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const tag = `${alphabet[index % alphabet.length]}${alphabet[Math.floor(index / alphabet.length) % alphabet.length]}`;
  return `TokenMint${tag}AAAAAAAAAAAAAAAAAAAAAAAAAAAAA`.slice(0, 44);
}

describe("Solana price mint batches", () => {
  it("keeps every valid mint and drops duplicates and junk", () => {
    expect(uniquePriceMints([WSOL, "nope", WSOL, mintAt(1)])).toEqual([WSOL, mintAt(1)]);
    expect(homepagePriceMints(WSOL, [
      { mint: "SOL", decimals: 9 },
      { mint: mintAt(1), decimals: 6 },
      { mint: mintAt(2), decimals: 0 },
    ])).toEqual([WSOL, mintAt(1)]);
  });

  it("chunks more than eight mints without dropping the tail", () => {
    const mints = [WSOL, ...Array.from({ length: 30 }, (_, index) => mintAt(index))];
    expect(mints.length).toBeGreaterThan(8);
    const batches = priceMintBatches(mints);
    expect(SOLANA_PRICE_BATCH).toBeGreaterThanOrEqual(25);
    expect(SOLANA_PRICE_BATCH).toBeLessThanOrEqual(30);
    expect(batches.length).toBe(2);
    expect(batches[0]).toHaveLength(SOLANA_PRICE_BATCH);
    expect(batches.flat()).toEqual(mints);
  });

  it("reads only positive prices from a batch body", () => {
    const ids = [mintAt(1), mintAt(2), mintAt(3)];
    expect(readPriceBatch(ids, {
      [ids[0]]: { usdPrice: 1.25 },
      [ids[1]]: { usdPrice: 0 },
      [ids[2]]: { usdPrice: Number.NaN },
    })).toEqual({ [ids[0]]: 1.25 });
  });
});

describe("solanaPrices fetch batches", () => {
  const original = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = original;
  });

  it("loads more than eight mints across batches and keeps going when one batch fails", async () => {
    const { solanaPrices } = await import("../src/background/solana.js");
    const mints = [WSOL, ...Array.from({ length: 30 }, (_, index) => mintAt(index))];
    const seen: string[][] = [];
    globalThis.fetch = async (input) => {
      const url = new URL(String(input));
      const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean);
      seen.push(ids);
      if (seen.length === 1) return new Response("no", { status: 503 });
      const body: Record<string, { usdPrice: number }> = {};
      for (const mint of ids) body[mint] = { usdPrice: 2 };
      return new Response(JSON.stringify(body), { status: 200 });
    };
    const prices = await solanaPrices(mints);
    expect(seen.length).toBe(2);
    expect(seen.flat().length).toBe(mints.length);
    expect(prices[mints[0]]).toBeUndefined();
    expect(prices[mints[mints.length - 1]]).toBe(2);
    expect(Object.keys(prices).length).toBe(mints.length - seen[0].length);
  });
});
