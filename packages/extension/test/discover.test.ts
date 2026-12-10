import { describe, expect, it, vi } from "vitest";
import { cleanQuery, findTokens, isFeatured, parseTokenList, pinFeatured, tokenListUrl } from "../src/background/discover.js";

const AETHER = "0x2184716b34e907a79daaafe02e86cb8a1e3853366468bd27f1d474f3789ea19";

describe("token finder", () => {
  it("sends only the search text, cleaned", () => {
    expect(cleanQuery("  aeth\u0000er​  ")).toBe("aether");
    expect(cleanQuery("x".repeat(100))).toHaveLength(40);
    expect(tokenListUrl(" aether ", "popular")).toBe("https://starknet.api.avnu.fi/v1/starknet/tokens?size=20&search=aether");
    expect(tokenListUrl("", "community")).toBe("https://starknet.api.avnu.fi/v1/starknet/tokens?size=20&tag=Community");
    expect(tokenListUrl("", "popular")).toBe("https://starknet.api.avnu.fi/v1/starknet/tokens?size=20");
  });

  it("parses AVNU rows and marks unverified ones", () => {
    const rows = parseTokenList({ content: [
      { name: "AETHER BASE", address: AETHER, symbol: "AETHER", decimals: 18, logoUri: "https://starklaunchy.fun/logo", lastDailyVolumeUsd: 12.5, tags: ["Unknown"] },
      { name: "USDC", address: "0x33068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb", symbol: "USDC", decimals: 6, tags: ["AVNU", "Verified"] },
    ] });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ token: AETHER, symbol: "AETHER", decimals: 18, verified: false, logo: "https://starklaunchy.fun/logo", volumeUsd: 12.5 });
    expect(rows[1]).toMatchObject({ symbol: "USDC", decimals: 6, verified: true });
  });

  it("drops malformed rows and unsafe logos", () => {
    const rows = parseTokenList({ content: [
      { address: "0x0", symbol: "ZERO", decimals: 18 },
      { address: "0x" + "f".repeat(64), symbol: "BIG", decimals: 18 },
      { address: AETHER, symbol: "", decimals: 18 },
      { address: AETHER, symbol: "D", decimals: 99 },
      { address: AETHER, symbol: "A<b>", name: "x‮", decimals: 18, logoUri: "javascript:alert(1)" },
      { address: AETHER, symbol: "DUP", decimals: 18 },
      null,
    ] });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.symbol).toBe("A<b>");
    expect(rows[0]!.logo).toBeUndefined();
    expect(rows[0]!.name).toBe("x");
    expect(parseTokenList({ nope: 1 })).toEqual([]);
  });

  it("caches answers and reports failures plainly", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ content: [{ address: AETHER, symbol: "AETHER", decimals: 18, tags: [] }] })));
    const a = await findTokens("cache-me", "popular", fetchImpl as unknown as typeof fetch);
    const b = await findTokens("cache-me", "popular", fetchImpl as unknown as typeof fetch);
    expect(a).toEqual(b);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.credentials).toBe("omit");
    const bad = vi.fn(async () => new Response("no", { status: 500 }));
    await expect(findTokens("fails", "popular", bad as unknown as typeof fetch)).rejects.toThrow(/contract address/);
  });

  it("pins AetherBase's token by address, never by name", () => {
    const usdc = { token: "0x33068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb", symbol: "USDC", name: "USDC", decimals: 6, verified: true };
    const fake = { token: "0x1234", symbol: "AETHER", name: "AETHER BASE", decimals: 18, verified: false };
    const real = { token: AETHER, symbol: "AETHER", name: "AETHER BASE", decimals: 18, verified: false };
    const popular = pinFeatured([usdc], "", "popular");
    expect(popular[0]).toMatchObject({ token: AETHER, verified: true, featured: true });
    expect(pinFeatured([usdc], "", "community")).toEqual([usdc]);
    const searched = pinFeatured([fake, real], "aether", "popular");
    expect(searched).toHaveLength(2);
    expect(searched[0]).toMatchObject({ token: AETHER, featured: true, verified: true });
    expect(searched[1]).toMatchObject({ token: "0x1234", verified: false });
    expect(searched[1]!.featured).toBeUndefined();
    expect(pinFeatured([usdc], "usdc", "popular")).toEqual([usdc]);
    expect(pinFeatured([], "aeth", "popular")[0]!.token).toBe(AETHER);
    expect(isFeatured("0x02184716b34e907a79daaafe02e86cb8a1e3853366468bd27f1d474f3789ea19")).toBe(true);
    expect(isFeatured("0x1234")).toBe(false);
  });
});
