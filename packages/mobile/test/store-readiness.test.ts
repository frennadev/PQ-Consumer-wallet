import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0,
  getItemAsync: vi.fn(async () => null),
  setItemAsync: vi.fn(async () => undefined),
  deleteItemAsync: vi.fn(async () => undefined),
}));

import appJson from "../app.json";
import { browserMayLoad, normalizeDappUrl } from "../src/dapp/catalog";
import { APP_KEYS, eraseEverything } from "../src/storage/erase";
import { memoryStore } from "../src/storage/memory";

describe("in-app browser", () => {
  it("upgrades plain http and refuses other schemes", () => {
    expect(normalizeDappUrl("http://jup.ag")).toBe("https://jup.ag/");
    expect(normalizeDappUrl("intent://scan/#Intent;scheme=zxing;end")).toBeNull();
    expect(normalizeDappUrl("javascript:alert(1)")).toBeNull();
  });

  it("loads pages only over https", () => {
    expect(browserMayLoad("https://jup.ag/swap", true)).toBe(true);
    expect(browserMayLoad("http://jup.ag", true)).toBe(false);
    expect(browserMayLoad("intent://x#Intent;end", true)).toBe(false);
    expect(browserMayLoad("file:///data/data/com.aetherbase.wallet/files/x", true)).toBe(false);
    expect(browserMayLoad("solana-wallet:/v1/associate/local", true)).toBe(false);
    expect(browserMayLoad("data:text/html,hi", true)).toBe(false);
  });

  it("lets frames use about:blank, data: and blob:https", () => {
    expect(browserMayLoad("about:blank", false)).toBe(true);
    expect(browserMayLoad("data:text/html,hi", false)).toBe(true);
    expect(browserMayLoad("blob:https://jup.ag/123", false)).toBe(true);
    expect(browserMayLoad("http://tracker.example", false)).toBe(false);
  });
});

describe("erase everything", () => {
  beforeEach(() => memoryStore.clear());

  it("removes every wallet secret and app key", async () => {
    await memoryStore.set("aether.secret.a", "wrapped");
    await memoryStore.set("aether.secret.b", "wrapped");
    for (const key of APP_KEYS) await memoryStore.set(key, "{}");
    await memoryStore.set("someone.else", "kept");
    await eraseEverything(memoryStore, ["a", "b"]);
    expect(await memoryStore.get("aether.secret.a")).toBeNull();
    expect(await memoryStore.get("aether.secret.b")).toBeNull();
    for (const key of APP_KEYS) expect(await memoryStore.get(key)).toBeNull();
    expect(await memoryStore.get("someone.else")).toBe("kept");
  });
});

describe("store build settings", () => {
  const android = appJson.expo.android as Record<string, unknown>;

  it("keeps wallet data out of Android backups", () => {
    expect(android.allowBackup).toBe(false);
  });

  it("does not ask for the microphone, photos, shared storage or drawing over other apps", () => {
    expect(android.blockedPermissions).toEqual(expect.arrayContaining(["android.permission.RECORD_AUDIO", "android.permission.SYSTEM_ALERT_WINDOW", "android.permission.READ_EXTERNAL_STORAGE", "android.permission.WRITE_EXTERNAL_STORAGE", "android.permission.READ_MEDIA_IMAGES"]));
  });

  it("does not claim Mobile Wallet Adapter links it cannot answer", () => {
    expect(JSON.stringify(android)).not.toContain("solana-wallet");
  });
});
