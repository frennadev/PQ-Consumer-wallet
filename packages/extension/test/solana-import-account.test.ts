// Persistent Solana import: parsing, derivation, encryption, lock wipe, signing.
// Throwaway keys only. No mainnet transactions.
import "fake-indexeddb/auto";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ed25519 } from "@noble/curves/ed25519";
import {
  addressesFromMnemonic, keyFromMnemonic, keyFromPrivate, publicFromSecret, secretFromBase64, secretToBase64,
} from "../src/shared/solana-import.js";
import { signImportedTransaction } from "../src/shared/solana-txsign.js";
import { compileV1, V1_COMPUTE_UNITS, V1_LOADED_DATA } from "../src/shared/solana-v1.js";
import { b58decode, b58encode } from "../src/shared/solana-vault.js";
import { SYSTEM_PROGRAM } from "../src/shared/solana-net.js";
import { encryptVault, decryptVault } from "../src/background/vault.js";
import { parseDappTransaction } from "../src/shared/solana-dapp.js";

const FAST = { N: 2 ** 10, r: 8, p: 1 };
const WORDS = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const PHANTOM0 = "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk";
const SOLFLARE0 = "GjJyeC1r2RgkuoCWMyPYkCWSGSGLcz266EaAkLA27AhL";
const PASS = "correct horse";

const local: Record<string, any> = {};
const session: Record<string, any> = {};
const area = (obj: Record<string, any>) => ({
  get: async (k: string | string[] | null) => {
    if (k == null) return { ...obj };
    const keys = Array.isArray(k) ? k : [k];
    return Object.fromEntries(keys.filter((key) => key in obj).map((key) => [key, obj[key]]));
  },
  set: async (o: Record<string, any>) => { Object.assign(obj, o); },
  clear: async () => { for (const k of Object.keys(obj)) delete obj[k]; },
  remove: async (k: string) => { delete obj[k]; },
});
(globalThis as any).chrome = {
  storage: { local: area(local), session: area(session) },
  alarms: { create: async () => {}, clear: async () => {} },
  runtime: { id: "x" },
  action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
  notifications: { create: async () => {} },
};

function wipe(pair: { secretKey: Uint8Array }) { pair.secretKey.fill(0); }

function transferBytes(owner: Uint8Array, dest: Uint8Array): Uint8Array {
  const data = new Uint8Array(12);
  new DataView(data.buffer).setUint32(0, 2, true);
  new DataView(data.buffer).setBigUint64(4, 1000n, true);
  return compileV1({
    signers: [owner],
    writableUnsigned: [dest],
    readonlyUnsigned: [b58decode(SYSTEM_PROGRAM)],
    blockhash: new Uint8Array(32).fill(7),
    instructions: [{ program: b58decode(SYSTEM_PROGRAM), accounts: [owner, dest], data }],
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: V1_LOADED_DATA,
  });
}

describe("imported key parsing", () => {
  it("accepts a 64-byte base58 secret, a 32-byte seed, and a JSON byte array", () => {
    const pair = keyFromMnemonic(WORDS, 0, "phantom");
    try {
      const full = keyFromPrivate(b58encode(pair.secretKey));
      const seed = keyFromPrivate(b58encode(pair.secretKey.slice(0, 32)));
      const json = keyFromPrivate(JSON.stringify([...pair.secretKey]));
      const jsonSeed = keyFromPrivate(JSON.stringify([...pair.secretKey.slice(0, 32)]));
      expect(publicFromSecret(full.secretKey)).toBe(PHANTOM0);
      expect(publicFromSecret(seed.secretKey)).toBe(PHANTOM0);
      expect(publicFromSecret(json.secretKey)).toBe(PHANTOM0);
      expect(publicFromSecret(jsonSeed.secretKey)).toBe(PHANTOM0);
      full.secretKey.fill(0); seed.secretKey.fill(0); json.secretKey.fill(0); jsonSeed.secretKey.fill(0);
    } finally { wipe(pair); }
  });

  it("rejects a bad key and a mismatched public key", () => {
    expect(() => keyFromPrivate("")).toThrow(/Paste the private key/);
    expect(() => keyFromPrivate("not-a-key")).toThrow(/base58/);
    expect(() => keyFromPrivate("[1,2,3]")).toThrow(/32 or 64/);
    const pair = keyFromMnemonic(WORDS, 0, "phantom");
    try {
      const bad = pair.secretKey.slice();
      bad[63] ^= 1;
      expect(() => keyFromPrivate(b58encode(bad))).toThrow(/does not match/);
      bad.fill(0);
    } finally { wipe(pair); }
  });
});

describe("known derivation vectors", () => {
  it("matches Phantom and Solflare account 0 for the BIP39 test phrase", () => {
    const phantom = keyFromMnemonic(WORDS, 0, "phantom");
    const solflare = keyFromMnemonic(WORDS, 0, "solflare");
    try {
      expect(b58encode(phantom.publicKey)).toBe(PHANTOM0);
      expect(b58encode(solflare.publicKey)).toBe(SOLFLARE0);
      const choices = addressesFromMnemonic(WORDS, 2);
      expect(choices.some((row) => row.kind === "phantom" && row.address === PHANTOM0)).toBe(true);
      expect(choices.some((row) => row.kind === "solflare" && row.address === SOLFLARE0)).toBe(true);
    } finally { wipe(phantom); wipe(solflare); }
  });

  it("rejects phrases that are not 12 or 24 words", () => {
    expect(() => keyFromMnemonic("abandon abandon abandon", 0)).toThrow(/12 or 24/);
  });
});

describe("encryption at rest", () => {
  it("keeps an imported secret out of the ciphertext and still opens an older words vault", async () => {
    const pair = keyFromMnemonic(WORDS, 0, "phantom");
    try {
      const packed = secretToBase64(pair.secretKey);
      const blob = await encryptVault(PASS, { imported: { a1: { scheme: "ed25519", secret: packed } } }, FAST);
      const text = JSON.stringify(blob);
      expect(text).not.toContain(packed);
      expect(text).not.toContain(b58encode(pair.secretKey));
      const opened = await decryptVault(PASS, blob);
      expect(opened.mnemonic).toBeUndefined();
      expect(opened.imported?.a1.scheme).toBe("ed25519");
      expect(secretFromBase64(opened.imported!.a1.secret)).toEqual(pair.secretKey);

      const old = await encryptVault(PASS, { mnemonic: WORDS }, FAST);
      expect((await decryptVault(PASS, old)).mnemonic).toBe(WORDS);
    } finally { wipe(pair); }
  });
});

describe("imported account signing", () => {
  it("signs an ordinary transfer and refuses a transaction for another account", () => {
    const pair = keyFromMnemonic(WORDS, 0, "phantom");
    const other = keyFromMnemonic(WORDS, 1, "phantom");
    try {
      const bytes = transferBytes(pair.publicKey, other.publicKey);
      const parsed = parseDappTransaction(bytes);
      expect(parsed.ok).toBe(true);
      const signed = signImportedTransaction(bytes, pair.secretKey);
      expect(signed).not.toEqual(bytes);
      expect(() => signImportedTransaction(bytes, other.secretKey)).toThrow(/not for the selected account/);
      const message = signed.subarray(0, signed.length - 64);
      expect(ed25519.verify(signed.subarray(signed.length - 64), message, pair.publicKey)).toBe(true);
    } finally { wipe(pair); wipe(other); }
  });
});

describe("wallet storage for imported accounts", () => {
  let wallet: typeof import("../src/background/wallet.js");
  let imported: typeof import("../src/background/imported.js");
  let store: typeof import("../src/background/store.js");

  beforeEach(async () => {
    for (const obj of [local, session]) for (const k of Object.keys(obj)) delete obj[k];
    wallet = await import("../src/background/wallet.js");
    imported = await import("../src/background/imported.js");
    store = await import("../src/background/store.js");
    await store.clearVault();
    await wallet.lock();
  });

  afterEach(async () => {
    await wallet.lock();
    vi.unstubAllGlobals();
  });

  it("starts from a private key with no invented words, unlocks, and wipes the secret on lock", async () => {
    const pair = keyFromMnemonic(WORDS, 0, "phantom");
    try {
      const saved = await imported.saveImportedAccount({ password: PASS, privateKey: b58encode(pair.secretKey), fromWelcome: true });
      expect(saved.address).toBe(PHANTOM0);
      const state = await wallet.publicState(false);
      expect(state.hasWords).toBe(false);
      expect(state.accounts[0]?.origin).toBe("imported-solana");
      expect(JSON.stringify(state)).not.toContain(b58encode(pair.secretKey));
      expect(JSON.stringify(local)).not.toContain(b58encode(pair.secretKey));
      expect(JSON.stringify(local)).not.toContain(secretToBase64(pair.secretKey));
      const live = await wallet.importedSecretFor(saved.id);
      expect(live).toEqual(pair.secretKey);
      live.fill(0);
      await wallet.lock();
      expect(session.importedSecrets).toBeUndefined();
      expect(session.unlocked).toBeUndefined();
      await expect(wallet.importedSecretFor(saved.id)).rejects.toThrow(/locked/);
      await wallet.unlock(PASS);
      const again = await wallet.importedSecretFor(saved.id);
      expect(publicFromSecret(again)).toBe(PHANTOM0);
      again.fill(0);
      await expect(wallet.revealWords(PASS)).rejects.toThrow(/no recovery words/);
    } finally { wipe(pair); }
  });

  it("keeps recovery words the user typed, and does not invent words for a private key", async () => {
    const saved = await imported.saveImportedAccount({ password: PASS, mnemonic: WORDS, kind: "phantom", index: 0, fromWelcome: true });
    expect(saved.address).toBe(PHANTOM0);
    expect((await wallet.publicState(false)).hasWords).toBe(true);
    expect(await wallet.revealWords(PASS)).toBe(WORDS);
    const secret = await wallet.importedSecretFor(saved.id);
    expect(publicFromSecret(secret)).toBe(PHANTOM0);
    secret.fill(0);
  });

  it("keeps an older words vault unlocking after the stored format gained imported secrets", async () => {
    await wallet.initVault(WORDS, PASS, true);
    await wallet.lock();
    await wallet.unlock(PASS);
    expect(await wallet.revealWords(PASS)).toBe(WORDS);
    const pair = keyFromMnemonic(WORDS, 0, "solflare");
    try {
      const saved = await imported.saveImportedAccount({ password: PASS, privateKey: b58encode(pair.secretKey) });
      expect(saved.address).toBe(SOLFLARE0);
      await wallet.lock();
      await wallet.unlock(PASS);
      expect(await wallet.revealWords(PASS)).toBe(WORDS);
      const secret = await wallet.importedSecretFor(saved.id);
      expect(publicFromSecret(secret)).toBe(SOLFLARE0);
      secret.fill(0);
    } finally { wipe(pair); }
  });

  it("rejects a duplicate address and deletes the secret when the account is removed", async () => {
    const pair = keyFromMnemonic(WORDS, 0, "phantom");
    try {
      const first = await imported.saveImportedAccount({ password: PASS, privateKey: b58encode(pair.secretKey), fromWelcome: true });
      await expect(imported.saveImportedAccount({ password: PASS, privateKey: b58encode(pair.secretKey) })).rejects.toThrow(/already in this list/);
      await wallet.removeImportedSecret(first.id, PASS);
      const accounts = (await store.getAccounts()).filter((row) => row.id !== first.id);
      await store.setAccounts(accounts);
      await expect(wallet.importedSecretFor(first.id)).rejects.toThrow(/not available/);
      const blob = await store.getVault();
      const opened = await decryptVault(PASS, blob!);
      expect(opened.imported?.[first.id]).toBeUndefined();
    } finally { wipe(pair); }
  });

  it("prepares a send, a swap hold, and a dapp signature without putting the secret in the preview", async () => {
    const pair = keyFromMnemonic(WORDS, 0, "phantom");
    const dest = keyFromMnemonic(WORDS, 1, "phantom");
    try {
      const saved = await imported.saveImportedAccount({ password: PASS, privateKey: b58encode(pair.secretKey), fromWelcome: true });
      const fetchMock = vi.fn(async (_url: string, init?: { body?: string }) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const method = body.method;
        const result = method === "getBalance" ? { value: 2_000_000_000 }
          : method === "getTokenAccountsByOwner" ? { value: [] }
          : method === "getLatestBlockhash" ? { value: { blockhash: b58encode(new Uint8Array(32).fill(3)) } }
          : method === "simulateTransaction" ? { value: { err: null } }
          : method === "sendTransaction" ? "5".repeat(64)
          : method === "getSignaturesForAddress" ? []
          : method === "getAccountInfo" ? { value: null }
          : null;
        return { ok: true, json: async () => ({ result }) };
      });
      vi.stubGlobal("fetch", fetchMock);
      const send = await imported.prepareImportedTransfer(saved.id, b58encode(dest.publicKey), "0.001");
      expect(send.imported).toBe(true);
      expect(send.signatures).toEqual(["Ed25519"]);
      expect(send.lines.some((line) => line.value.includes("Not post-quantum"))).toBe(true);
      expect(JSON.stringify(send)).not.toContain(b58encode(pair.secretKey));
      expect(send.holdId).toBeTruthy();
      const dappTx = transferBytes(pair.publicKey, dest.publicKey);
      let raw = "";
      for (const b of dappTx) raw += String.fromCharCode(b);
      const dapp = await imported.prepareImportedDapp(saved.id, [btoa(raw)]);
      expect(dapp.holdId).toBeTruthy();
      expect(JSON.stringify(dapp)).not.toContain(secretToBase64(pair.secretKey));
      const signed = await imported.signImportedHold(dapp.holdId, false);
      expect(signed.transaction.length).toBeGreaterThan(10);
      const swapTx = transferBytes(pair.publicKey, dest.publicKey);
      let swapRaw = "";
      for (const b of swapTx) swapRaw += String.fromCharCode(b);
      fetchMock.mockImplementation(async (url: string, init?: { body?: string }) => {
        if (String(url).includes("/swap/")) {
          return { ok: true, json: async () => ({ swapTransaction: btoa(swapRaw), inAmount: "1000000", outAmount: "1000", otherAmountThreshold: "990" }) };
        }
        if (String(url).includes("/quote")) {
          return { ok: true, json: async () => ({ inAmount: "1000000", outAmount: "1000", otherAmountThreshold: "990" }) };
        }
        const body = JSON.parse(String(init?.body ?? "{}"));
        const method = body.method;
        const result = method === "getBalance" ? { value: 2_000_000_000 }
          : method === "getTokenAccountsByOwner" ? { value: [] }
          : method === "simulateTransaction" ? { value: { err: null } }
          : method === "getAccountInfo" ? { value: null }
          : null;
        return { ok: true, json: async () => ({ result }) };
      });
      const swap = await imported.prepareImportedSwap(saved.id, "0.001", 50, null, "SOL", "");
      expect(swap.imported).toBe(true);
      expect(swap.signatures).toEqual(["Ed25519"]);
      expect(JSON.stringify(swap)).not.toContain(b58encode(pair.secretKey));
      const message = new TextEncoder().encode("hello");
      const sig = await imported.signImportedMessage(saved.id, message);
      expect(ed25519.verify(sig, message, pair.publicKey)).toBe(true);
    } finally { wipe(pair); wipe(dest); }
  });

  it("does not save a key from the one-time Phantom move path", async () => {
    await wallet.initVault(WORDS, PASS, true);
    const solana = await import("../src/background/solana.js");
    const pair = keyFromMnemonic(WORDS, 0, "phantom");
    try {
      vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: { body?: string }) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const method = body.method;
        const result = method === "getBalance" ? { value: 0 }
          : method === "getTokenAccountsByOwner" ? { value: [] }
          : method === "getAccountInfo" ? { value: null }
          : null;
        return { ok: true, json: async () => ({ result }) };
      }));
      const accounts = await store.getAccounts();
      await solana.previewImport(accounts[0]!.id, 0, "", b58encode(pair.secretKey));
      const blob = await store.getVault();
      const opened = await decryptVault(PASS, blob!);
      expect(opened.imported).toBeUndefined();
      expect(JSON.stringify(local)).not.toContain(b58encode(pair.secretKey));
      solana.wipeImportedKey();
    } finally { wipe(pair); }
  });
});

describe("pages cannot read the imported secret", () => {
  it("json-safe UI results drop byte arrays", () => {
    const jsonSafe = (v: unknown) => JSON.parse(JSON.stringify(v ?? null, (_, x) => (typeof x === "bigint" ? x.toString() : x instanceof Uint8Array ? undefined : x)));
    const pair = keyFromMnemonic(WORDS, 0, "phantom");
    try {
      expect(jsonSafe({ secret: pair.secretKey, address: PHANTOM0 })).toEqual({ address: PHANTOM0 });
    } finally { wipe(pair); }
  });

  it("dapp connect and Starknet requests never return the imported secret", async () => {
    for (const obj of [local, session]) for (const k of Object.keys(obj)) delete obj[k];
    (globalThis as any).chrome.windows = { create: async () => ({ id: 1 }), remove: async () => {}, update: async () => ({}), onRemoved: { addListener: () => {} } };
    (globalThis as any).chrome.runtime.getURL = (p: string) => `chrome-extension://x/${p}`;
    const wallet = await import("../src/background/wallet.js");
    const imported = await import("../src/background/imported.js");
    const store = await import("../src/background/store.js");
    const dapp = await import("../src/background/dapp.js");
    await store.clearVault();
    await wallet.lock();
    const pair = keyFromMnemonic(WORDS, 0, "phantom");
    try {
      const key = b58encode(pair.secretKey);
      const saved = await imported.saveImportedAccount({ password: PASS, privateKey: key, fromWelcome: true });
      vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: { body?: string }) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const method = body.method;
        const result = method === "getBalance" ? { value: 1_000_000 }
          : method === "getTokenAccountsByOwner" ? { value: [] }
          : method === "getAccountInfo" ? { value: null }
          : null;
        return { ok: true, json: async () => ({ result }) };
      }));
      await expect(dapp.handleRequest("https://a.xyz", "wallet_requestAccounts", {})).rejects.toMatchObject({ message: expect.stringMatching(/Solana only/) });
      const silent = await dapp.handleRequest("https://a.xyz", "solana_connect", { silent: true });
      expect(silent).toEqual({ address: null });
      await store.setLocal("connections", { "https://a.xyz": [saved.address] });
      const connected = await dapp.handleRequest("https://a.xyz", "solana_connect", { silent: true });
      const packed = JSON.stringify({ silent, connected, local, sessionPublic: { accounts: local } });
      expect(connected).toMatchObject({ address: PHANTOM0 });
      expect(packed).not.toContain(key);
      expect(packed).not.toContain(secretToBase64(pair.secretKey));
      expect(JSON.stringify(local)).not.toContain(key);
    } finally { wipe(pair); }
  });

  it("preview and public state return the address and never the secret", async () => {
    for (const obj of [local, session]) for (const k of Object.keys(obj)) delete obj[k];
    const wallet = await import("../src/background/wallet.js");
    const imported = await import("../src/background/imported.js");
    const store = await import("../src/background/store.js");
    await store.clearVault();
    await wallet.lock();
    const pair = keyFromMnemonic(WORDS, 0, "phantom");
    try {
      const key = b58encode(pair.secretKey);
      expect(imported.previewImportKey(key)).toEqual({ address: PHANTOM0 });
      const saved = await imported.saveImportedAccount({ password: PASS, privateKey: key, fromWelcome: true });
      const state = await wallet.publicState(false);
      const packed = JSON.stringify({ state, saved, local });
      expect(packed).not.toContain(key);
      expect(packed).not.toContain(secretToBase64(pair.secretKey));
      expect(saved.address).toBe(PHANTOM0);
      await imported.wipeImportedSecretsFromMemory();
      await wallet.lock();
      await expect(wallet.importedSecretFor(saved.id)).rejects.toThrow(/locked/);
    } finally { wipe(pair); }
  });
});
