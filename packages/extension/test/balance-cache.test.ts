// Balance cache rules: shown instantly, but never stale.
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";

const session: Record<string, any> = {};
const local: Record<string, any> = {};
const area = (obj: Record<string, any>) => ({
  get: async (k: string) => (k in obj ? { [k]: obj[k] } : {}),
  set: async (o: Record<string, any>) => { Object.assign(obj, structuredClone(o)); },
  remove: async (k: string) => { delete obj[k]; },
  clear: async () => { for (const k of Object.keys(obj)) delete obj[k]; },
});
(globalThis as any).chrome = { storage: { local: area(local), session: area(session) } };
const store = await import("../src/background/store.js");
const A = "0xabc";
const entry = (STRK: string, at = Date.now()) => ({ address: A, STRK, ETH: "0", at });

beforeEach(() => { for (const o of [session, local]) for (const k of Object.keys(o)) delete o[k]; });
afterEach(() => vi.useRealTimers());

describe("balance cache", () => {
  it("returns what was read, for the same address only", async () => {
    await store.putBalances("a1", entry("5"), Date.now());
    expect((await store.cachedBalances("a1", A))?.STRK).toBe("5");
    expect(await store.cachedBalances("a1", "0xdef")).toBeNull();
  });

  it("never returns entries older than the TTL", async () => {
    await store.putBalances("a1", entry("5", Date.now() - store.BALANCE_TTL_MS - 1), Date.now());
    expect(await store.cachedBalances("a1", A)).toBeNull();
  });

  it("a transaction drops the entry", async () => {
    await store.putBalances("a1", entry("5"), Date.now());
    await store.addTxNote({ hash: "0x1", accountId: "a1", label: "Sent", at: Date.now() });
    expect(await store.cachedBalances("a1", A)).toBeNull();
  });

  it("a read that started before the drop cannot write its older result back", async () => {
    const startedAt = Date.now() - 1000;
    await store.dropBalances("a1");
    await store.putBalances("a1", entry("5"), startedAt);
    expect(await store.cachedBalances("a1", A)).toBeNull();
    await store.putBalances("a1", entry("4"), Date.now() + 1);
    expect((await store.cachedBalances("a1", A))?.STRK).toBe("4");
  });

  it("lock wipes it (session storage is cleared)", async () => {
    await store.putBalances("a1", entry("5"), Date.now());
    await store.clearSession();
    expect(await store.cachedBalances("a1", A)).toBeNull();
  });
});

describe("other-token cache", () => {
  const rows = [{ token: "0x1", symbol: "AETHER", decimals: 18, balance: "7" }];
  it("same rules: address match, TTL, dropped by a transaction, no late writes, wiped on lock", async () => {
    await store.putTokens("a1", { address: A, rows, at: Date.now() }, Date.now());
    expect((await store.cachedTokens("a1", A))?.rows).toEqual(rows);
    expect(await store.cachedTokens("a1", "0xdef")).toBeNull();

    await store.putTokens("a1", { address: A, rows, at: Date.now() - store.BALANCE_TTL_MS - 1 }, Date.now());
    expect(await store.cachedTokens("a1", A)).toBeNull();

    await store.putTokens("a1", { address: A, rows, at: Date.now() }, Date.now());
    await store.addTxNote({ hash: "0x2", accountId: "a1", label: "Sent", at: Date.now() });
    expect(await store.cachedTokens("a1", A)).toBeNull();
    await store.putTokens("a1", { address: A, rows, at: Date.now() }, Date.now() - 1000);
    expect(await store.cachedTokens("a1", A)).toBeNull();

    await store.putTokens("a1", { address: A, rows, at: Date.now() }, Date.now() + 1);
    await store.clearSession();
    expect(await store.cachedTokens("a1", A)).toBeNull();
  });
});
