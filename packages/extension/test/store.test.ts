// Threat model K5: the encrypted vault lives in IndexedDB (extension origin only), not in
// chrome.storage.local, which content scripts can read. Older vaults move over on first read.
import "fake-indexeddb/auto";
import { describe, it, expect, beforeEach } from "vitest";

const local: Record<string, any> = {};
(globalThis as any).chrome = {
  storage: {
    local: {
      get: async (k: string) => (k in local ? { [k]: local[k] } : {}),
      set: async (o: Record<string, any>) => { Object.assign(local, o); },
      remove: async (k: string) => { delete local[k]; },
      clear: async () => { for (const k of Object.keys(local)) delete local[k]; },
    },
  },
};
const store = await import("../src/background/store.js");
const blob = (ct: string) => ({ v: 1 as const, kdf: { name: "scrypt" as const, N: 1024, r: 8, p: 1, salt: "00" }, iv: "11", ct });

beforeEach(async () => {
  for (const k of Object.keys(local)) delete local[k];
  await store.clearVault();
});

describe("vault storage", () => {
  it("new vaults go to IndexedDB, never chrome.storage.local", async () => {
    await store.setVault(blob("aa"));
    expect(await store.getVault()).toEqual(blob("aa"));
    expect(local.vault).toBeUndefined();
  });

  it("a vault from an older version moves to IndexedDB and leaves chrome.storage.local", async () => {
    local.vault = blob("bb");
    local.accounts = [{ id: "a1" }];
    expect(await store.getVault()).toEqual(blob("bb"));
    expect(local.vault).toBeUndefined();
    expect(local.accounts).toEqual([{ id: "a1" }]); // public data stays
    expect(await store.getVault()).toEqual(blob("bb"));
  });

  it("an interrupted move (copy done, old copy left) is finished", async () => {
    await store.setVault(blob("cc"));
    local.vault = blob("cc");
    expect(await store.getVault()).toEqual(blob("cc"));
    expect(local.vault).toBeUndefined();
  });

  it("clearVault removes it", async () => {
    await store.setVault(blob("dd"));
    await store.clearVault();
    expect(await store.getVault()).toBeUndefined();
  });
});
