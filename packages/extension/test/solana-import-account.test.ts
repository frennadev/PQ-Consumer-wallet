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
import { compileV0 } from "../src/shared/solana-tx.js";
import { b58decode, b58encode } from "../src/shared/solana-vault.js";
import { JUPITER_PROGRAM, SYSTEM_PROGRAM, TOKEN_PROGRAM } from "../src/shared/solana-net.js";
import { encryptVault, decryptVault } from "../src/background/vault.js";
import { parseDappTransaction } from "../src/shared/solana-dapp.js";
import { parseWithTables } from "../src/shared/solana-preview-run.js";
import { readFileSync } from "node:fs";

const FAST = { N: 2 ** 10, r: 8, p: 1 };
const WORDS = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const PHANTOM0 = "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk";
const SOLFLARE0 = "GjJyeC1r2RgkuoCWMyPYkCWSGSGLcz266EaAkLA27AhL";
const PASS = "correct horse";
const WSOL = "So11111111111111111111111111111111111111112";
const FEE_WSOL_ATA = "BtjezxYtPDFxmEbLBXRxZngLoSjw9rvq5MyEAc1KPcCH";

function feeAccountRead(address: string | undefined) {
  if (address === WSOL) return { value: { owner: TOKEN_PROGRAM, lamports: 1, data: { parsed: { info: { decimals: 9 } } } } };
  if (address === FEE_WSOL_ATA) return { value: { owner: TOKEN_PROGRAM, lamports: 1, data: ["", "base64"] } };
  return null;
}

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

const TABLE_KEY = new Uint8Array(32).fill(9);

function tableData(addresses: Uint8Array[]): string {
  const data = new Uint8Array(56 + addresses.length * 32);
  addresses.forEach((address, index) => data.set(address, 56 + index * 32));
  return Buffer.from(data).toString("base64");
}

/** v0 swap-shaped transaction: the payer signs, and the route accounts sit in a lookup table. */
function jupiterLikeBytes(owner: Uint8Array, lookedUp: Uint8Array[]): Uint8Array {
  return compileV0({
    payer: owner,
    blockhash: new Uint8Array(32).fill(7),
    lookups: [{ key: TABLE_KEY, addresses: lookedUp }],
    instructions: [{
      programId: b58decode(JUPITER_PROGRAM),
      keys: [
        { pubkey: owner, isSigner: true, isWritable: true },
        ...lookedUp.map((pubkey, index) => ({ pubkey, isSigner: false, isWritable: index === 0 })),
      ],
      data: Uint8Array.of(1, 2, 3, 4),
    }],
  });
}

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
          : method === "getAccountInfo" ? feeAccountRead(body.params?.[0])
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
      const route = [dest.publicKey, b58decode(TOKEN_PROGRAM)];
      const swapTx = jupiterLikeBytes(pair.publicKey, route);
      expect(parseDappTransaction(swapTx).ok).toBe(false);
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
          : method === "getAccountInfo" && body.params?.[0] === b58encode(TABLE_KEY)
            ? { value: { lamports: 1, owner: "AddressLookupTab1e1111111111111111111111111", data: [tableData(route), "base64"] } }
          : method === "getAccountInfo" ? feeAccountRead(body.params?.[0])
          : null;
        return { ok: true, json: async () => ({ result }) };
      });
      const swap = await imported.prepareImportedSwap(saved.id, "0.001", 50, null, "SOL", "");
      expect(swap.imported).toBe(true);
      expect(swap.signatures).toEqual(["Ed25519"]);
      expect(swap.holdId).toBeTruthy();
      expect(swap.signPreview?.decoded.some((row) => row.program === JUPITER_PROGRAM)).toBe(true);
      const swapPreview = await imported.previewImportedHold(swap.holdId, saved.address);
      expect(swapPreview.decoded.some((row) => row.program === JUPITER_PROGRAM)).toBe(true);
      expect(JSON.stringify(swap)).not.toContain(b58encode(pair.secretKey));
      const swapSigned = await imported.signImportedHold(swap.holdId, false);
      expect(swapSigned.transaction.length).toBeGreaterThan(10);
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

describe("imported lookup tables, multi-transaction requests, and lock", () => {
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

  function mockChain(owner: Uint8Array, route: Uint8Array[], table: "ok" | "missing") {
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => {
      if (String(url).includes("/swap/")) {
        const tx = jupiterLikeBytes(owner, route);
        let raw = "";
        for (const b of tx) raw += String.fromCharCode(b);
        return { ok: true, json: async () => ({ swapTransaction: btoa(raw), inAmount: "1000000", outAmount: "1000", otherAmountThreshold: "990" }) };
      }
      if (String(url).includes("/quote")) {
        return { ok: true, json: async () => ({ inAmount: "1000000", outAmount: "1000", otherAmountThreshold: "990" }) };
      }
      const body = JSON.parse(String(init?.body ?? "{}"));
      const method = body.method;
      const result = method === "getBalance" ? { value: 2_000_000_000 }
        : method === "getTokenAccountsByOwner" ? { value: [] }
        : method === "simulateTransaction" ? { value: { err: null } }
        : method === "getAccountInfo" && table === "ok" && body.params?.[0] === b58encode(TABLE_KEY)
          ? { value: { lamports: 1, owner: "AddressLookupTab1e1111111111111111111111111", data: [tableData(route), "base64"] } }
        : method === "getAccountInfo" ? feeAccountRead(body.params?.[0])
        : method === "getMultipleAccounts" ? { value: (body.params?.[0] as string[]).map(() => null) }
        : null;
      return { ok: true, json: async () => ({ result }) };
    }));
  }

  it("resolves a Jupiter-shaped lookup table, previews it, and signs the same bytes for swap and dApp", async () => {
    const pair = keyFromMnemonic(WORDS, 0, "phantom");
    const dest = keyFromMnemonic(WORDS, 1, "phantom");
    try {
      const saved = await imported.saveImportedAccount({ password: PASS, privateKey: b58encode(pair.secretKey), fromWelcome: true });
      const route = [dest.publicKey, b58decode(TOKEN_PROGRAM)];
      mockChain(pair.publicKey, route, "ok");
      const tx = jupiterLikeBytes(pair.publicKey, route);
      expect(parseDappTransaction(tx).ok).toBe(false);
      const tables = [route];
      const signed = signImportedTransaction(tx, pair.secretKey, tables);
      const message = signed.subarray(1 + signed[0] * 64);
      expect(ed25519.verify(signed.subarray(1, 65), message, pair.publicKey)).toBe(true);

      let raw = "";
      for (const b of tx) raw += String.fromCharCode(b);
      const resolved = await parseWithTables(tx, async (method, params) => {
        if (method !== "getAccountInfo") throw new Error(method);
        expect(params[0]).toBe(b58encode(TABLE_KEY));
        return { value: { data: [tableData(route), "base64"] } };
      });
      expect(resolved?.keys.map((key) => b58encode(key))).toContain(b58encode(dest.publicKey));
      expect(resolved?.instructions[0]?.accounts.some((account) => b58encode(account.key) === b58encode(dest.publicKey))).toBe(true);

      const dapp = await imported.prepareImportedDapp(saved.id, [btoa(raw)]);
      expect(dapp.blocked).toBeUndefined();
      expect(dapp.holdId).toBeTruthy();
      expect(dapp.signPreview?.decoded.some((row) => row.program === JUPITER_PROGRAM)).toBe(true);
      const dappPreview = await imported.previewImportedHold(dapp.holdId, saved.address);
      expect(dappPreview.decoded.some((row) => row.program === JUPITER_PROGRAM)).toBe(true);
      expect(JSON.stringify(dappPreview)).not.toMatch(/vault transaction/i);
      const dappSigned = await imported.signImportedHold(dapp.holdId, false);
      const dappBytes = Uint8Array.from(atob(dappSigned.transaction), (ch) => ch.charCodeAt(0));
      expect(dappBytes.subarray(1 + dappBytes[0] * 64)).toEqual(tx.subarray(1 + tx[0] * 64));
      expect(ed25519.verify(dappBytes.subarray(1, 65), dappBytes.subarray(1 + dappBytes[0] * 64), pair.publicKey)).toBe(true);

      const swap = await imported.prepareImportedSwap(saved.id, "0.001", 50, null, "SOL", "");
      expect(swap.holdId).toBeTruthy();
      expect(swap.signPreview?.decoded.some((row) => row.program === JUPITER_PROGRAM)).toBe(true);
      const swapPreview = await imported.previewImportedHold(swap.holdId, saved.address);
      expect(swapPreview.decoded.some((row) => row.program === JUPITER_PROGRAM)).toBe(true);
      const swapSigned = await imported.signImportedHold(swap.holdId, false);
      const swapBytes = Uint8Array.from(atob(swapSigned.transaction), (ch) => ch.charCodeAt(0));
      expect(swapBytes.subarray(1 + swapBytes[0] * 64)).toEqual(tx.subarray(1 + tx[0] * 64));
      expect(ed25519.verify(swapBytes.subarray(1, 65), swapBytes.subarray(1 + swapBytes[0] * 64), pair.publicKey)).toBe(true);
    } finally { wipe(pair); wipe(dest); }
  });

  it("refuses a lookup table that cannot be loaded, without vault wording", async () => {
    const pair = keyFromMnemonic(WORDS, 0, "phantom");
    const dest = keyFromMnemonic(WORDS, 1, "phantom");
    try {
      const saved = await imported.saveImportedAccount({ password: PASS, privateKey: b58encode(pair.secretKey), fromWelcome: true });
      const route = [dest.publicKey, b58decode(TOKEN_PROGRAM)];
      mockChain(pair.publicKey, route, "missing");
      const tx = jupiterLikeBytes(pair.publicKey, route);
      let raw = "";
      for (const b of tx) raw += String.fromCharCode(b);
      const dapp = await imported.prepareImportedDapp(saved.id, [btoa(raw)]);
      expect(dapp.holdId).toBe("");
      expect(dapp.blocked).toMatch(/lookup table that could not be loaded/);
      expect(dapp.blocked).not.toMatch(/vault/i);
      await expect(imported.prepareImportedSwap(saved.id, "0.001", 50, null, "SOL", "")).rejects.toThrow(/lookup table that could not be loaded/);
      expect(() => signImportedTransaction(tx, pair.secretKey)).toThrow(/lookup table that could not be loaded/);
      expect(() => signImportedTransaction(tx, pair.secretKey)).not.toThrow(/vault/i);
    } finally { wipe(pair); wipe(dest); }
  });

  it("refuses a request with more than one transaction before holding or signing", async () => {
    const pair = keyFromMnemonic(WORDS, 0, "phantom");
    const dest = keyFromMnemonic(WORDS, 1, "phantom");
    try {
      const saved = await imported.saveImportedAccount({ password: PASS, privateKey: b58encode(pair.secretKey), fromWelcome: true });
      const one = transferBytes(pair.publicKey, dest.publicKey);
      let raw = "";
      for (const b of one) raw += String.fromCharCode(b);
      const refused = await imported.prepareImportedDapp(saved.id, [btoa(raw), btoa(raw)]);
      expect(refused.holdId).toBe("");
      expect(refused.blocked).toMatch(/more than one transaction/);
      expect(imported.isImportedHold("missing")).toBe(false);
    } finally { wipe(pair); wipe(dest); }
  });

  it("says the wallet is locked instead of reporting a missing SOL balance", async () => {
    const pair = keyFromMnemonic(WORDS, 0, "phantom");
    const dest = keyFromMnemonic(WORDS, 1, "phantom");
    try {
      const saved = await imported.saveImportedAccount({ password: PASS, privateKey: b58encode(pair.secretKey), fromWelcome: true });
      await wallet.lock();
      await expect(imported.prepareImportedTransfer(saved.id, b58encode(dest.publicKey), "0.001")).rejects.toThrow(/^locked$/);
      await expect(imported.prepareImportedSwap(saved.id, "0.001", 50, null, "SOL", "")).rejects.toThrow(/^locked$/);
      const one = transferBytes(pair.publicKey, dest.publicKey);
      let raw = "";
      for (const b of one) raw += String.fromCharCode(b);
      await expect(imported.prepareImportedDapp(saved.id, [btoa(raw)])).rejects.toThrow(/^locked$/);
      await expect(imported.signImportedMessage(saved.id, new TextEncoder().encode("hello"))).rejects.toThrow(/locked/);
      await expect(imported.loadPersistedImport(saved.id)).rejects.toThrow(/locked/);
      const overview = await imported.importedOverview(saved.id);
      expect(overview.error).toBe("locked");
    } finally { wipe(pair); wipe(dest); }
  });

  it("keeps the original reset wording unless an imported key makes it inaccurate", () => {
    const popup = readFileSync(new URL("../src/ui/popup.tsx", import.meta.url), "utf8");
    expect(popup).toContain("Forgot password? Restore from words");
    expect(popup).toContain("This removes the wallet from this browser. You need your recovery words to restore it. Your accounts on chain are not affected.");
    expect(popup).toContain("Only continue if your recovery words are written down. Without them you cannot get these accounts back.");
    expect(popup).toContain("You need your recovery words, or the imported key if this wallet has no words, to restore it.");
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
