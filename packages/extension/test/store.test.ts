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

describe("protect reminder", () => {
  it("keeps one public reminder per account and drops it when dismissed", async () => {
    await store.setProtectReminder({ accountId: "a", from: "From111", vault: "Vault111", at: 1 });
    await store.setProtectReminder({ accountId: "a", from: "From222", vault: "Vault222", at: 2 });
    await store.setProtectReminder({ accountId: "b", from: "Other", vault: "VaultB", at: 3 });
    expect(await store.protectReminder("a")).toEqual({ accountId: "a", from: "From222", vault: "Vault222", at: 2 });
    await store.clearProtectReminder("a");
    expect(await store.protectReminder("a")).toBeNull();
    expect((await store.protectReminder("b"))?.from).toBe("Other");
    expect(JSON.stringify(local.protectReminders)).not.toMatch(/secret|mnemonic|private/i);
  });
});

describe("mainnet RPC migration to the relayer", () => {
  it("upgrades a saved publicnode+zan+Alchemy default list when every URL is retired", async () => {
    const { DEFAULT_SETTINGS } = await import("../src/shared/types.js");
    const { PREV_MAINNET_DEFAULTS_WITH_FALLBACK } = await import("../src/shared/rpc-defaults.js");
    local.settings = { autoLockMinutes: 15, rpcUrls: [...PREV_MAINNET_DEFAULTS_WITH_FALLBACK] };
    const upgraded = await store.getSettings();
    // Sepolia build: every URL is a retired mainnet host, so settings fall back to defaults.
    expect(upgraded.rpcUrls).toEqual(DEFAULT_SETTINGS.rpcUrls);
  });
});

describe("RPC providers on save (finding 7)", () => {
  it("accepts plain http only for a node on this computer", () => {
    expect(store.normalizeRpcUrls(["http://127.0.0.1:5050/rpc", "http://localhost:9545", "http://[::1]:6060", "http://192.168.1.5:9545", "http://localhost.evil.test"]))
      .toEqual(["http://127.0.0.1:5050/rpc", "http://localhost:9545", "http://[::1]:6060"]);
  });

  it("keeps one https URL per origin, so one provider cannot count as two", () => {
    expect(store.normalizeRpcUrls([" https://a.test/rpc ", "https://a.test/v2?key=1", "http://b.test", "https://B.test/x", "junk", "https://b.test/y"]))
      .toEqual(["https://a.test/rpc", "https://B.test/x"]);
  });

  it("says which lines were left out and why, and keeps the same URLs", () => {
    const lines = [" https://a.test/rpc ", "https://a.test/v2?key=1", "http://b.test", "https://B.test/x", "junk", "http://127.0.0.1:5050", "", "http://192.168.1.5:9545"];
    const reviewed = store.reviewRpcLines(lines);
    expect(reviewed.urls).toEqual(store.normalizeRpcUrls(lines));
    expect(reviewed.rejected).toEqual([
      { line: "https://a.test/v2?key=1", why: "same provider as an earlier line" },
      { line: "http://b.test", why: "http is only kept for a node on this computer" },
      { line: "junk", why: "not a valid URL" },
      { line: "http://192.168.1.5:9545", why: "http is only kept for a node on this computer" },
    ]);
    expect(reviewed.urls).toContain("http://127.0.0.1:5050");
  });

  it("saveSettings stores the deduplicated list and refuses an empty one", async () => {
    const s = await store.saveSettings({ rpcUrls: ["https://a.test", "https://a.test/"] , autoLockMinutes: 9999 });
    expect(s.rpcUrls).toEqual(["https://a.test"]);
    expect(s.autoLockMinutes).toBe(240);
    expect(local.settings.rpcUrls).toEqual(["https://a.test"]);
    await expect(store.saveSettings({ rpcUrls: ["http://x.test"] })).rejects.toThrow(/at least one RPC URL that starts with https/);
  });
});

describe("distinct providers", () => {
  it("counts origins", async () => {
    const { distinctProviders } = await import("../src/shared/network.js");
    expect(distinctProviders(["https://a.test/1", "https://a.test/2"])).toBe(1);
    expect(distinctProviders(["https://a.test", "https://b.test"])).toBe(2);
  });
});
