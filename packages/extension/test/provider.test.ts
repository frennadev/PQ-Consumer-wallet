// The in-page provider (src/inpage.ts) as dapp libraries see it: discovery by get-starknet v4
// (starknetkit), starknet-react's injected-connector scan, the Wallet Standard (get-starknet v5+),
// and starknet.js WalletAccount / WalletAccountV5 driving it. A fake page window plus a fake
// content script stand in for the browser; the libraries are the real ones.
import { describe, it, expect, beforeAll } from "vitest";
import { isWalletObject, scanObjectForWallets } from "@starknet-io/get-starknet-core";
import { isStarknetWallet } from "@starknet-io/get-starknet-wallet-standard-v6/features";
import { WalletAccount, WalletAccountV5, RpcProvider } from "starknet";
import { CHAIN_ID, CHANNEL_IN, CHANNEL_OUT, IS_MAINNET, WALLET_ID, WALLET_NAME } from "../src/shared/network.js";

const IN = CHANNEL_IN;
const OUT = CHANNEL_OUT;
const ADDR = "0x0123";

// ---------------------------------------------------------------- fake page + content script

const page = new EventTarget() as EventTarget & Record<string, any>;
page.location = { origin: "https://dapp.example" };
page.postMessage = (data: unknown) => {
  queueMicrotask(() => page.dispatchEvent(Object.assign(new Event("message"), { data, source: page })));
};
(globalThis as any).window = page;

/** What the wallet answers, per method. */
let answers: Record<string, unknown> = {};
const seen: { type: string; params: unknown }[] = [];
page.addEventListener("message", (e: any) => {
  if (e.data?.source !== IN) return;
  const { id, type, params } = e.data;
  seen.push({ type, params });
  const a = answers[type];
  page.postMessage(a instanceof Error ? { source: OUT, id, error: { code: 113, message: a.message } } : { source: OUT, id, result: a });
});
const emit = (event: string, data: unknown) => page.postMessage({ source: OUT, event, data });
const tick = () => new Promise((r) => setTimeout(r, 5));

// A Wallet Standard app, registered before the wallet (the usual order is the opposite; both work).
const early: any[] = [];
page.addEventListener("wallet-standard:register-wallet", (e: any) => e.detail({ register: (w: unknown) => early.push(w) }));

beforeAll(async () => { await import("../src/inpage.js"); });
const injected = () => page[`starknet_${WALLET_ID}`];

describe("per-build identity (mainnet and Sepolia installed together)", () => {
  it("mainnet keeps the id live dapps detect; Sepolia gets its own id and channels", async () => {
    const { vi } = await import("vitest");
    const load = async (net: string) => {
      vi.resetModules();
      const prev = process.env.PQ_NETWORK;
      process.env.PQ_NETWORK = net;
      try { return await import("../src/shared/network.js"); } finally { if (prev === undefined) delete process.env.PQ_NETWORK; else process.env.PQ_NETWORK = prev; }
    };
    const main = await load("SN_MAIN");
    const sep = await load("SN_SEPOLIA");
    expect(main.WALLET_ID).toBe("pqvault");
    expect(sep.WALLET_ID).toBe("pqvault_sepolia");
    expect(main.CHANNEL_IN).not.toBe(sep.CHANNEL_IN);
    expect(main.CHANNEL_OUT).not.toBe(sep.CHANNEL_OUT);
    expect(WALLET_ID).toBe(IS_MAINNET ? "pqvault" : "pqvault_sepolia");
  });
});

describe("injected window object", () => {
  it("is found by get-starknet v4 (starknetkit) and has the SNIP members", () => {
    expect(isWalletObject(injected())).toBe(true);
    expect(scanObjectForWallets(page, isWalletObject).map((w: any) => w.id)).toEqual([WALLET_ID]);
    expect(injected()).toMatchObject({ id: WALLET_ID, name: WALLET_NAME, chainId: CHAIN_ID, isHybridPostQuantum: true });
    expect(typeof injected().version).toBe("string");
    expect(String(injected().icon)).not.toBe("");
  });

  it("passes starknet-react's useInjectedConnectors check (needs the legacy members too)", () => {
    // @starknet-react/core 5.0.3, connectors/discovery.ts isWalletObject
    const keys = ["request", "isConnected", "provider", "enable", "isPreauthorized", "on", "off", "version", "id", "name", "icon"];
    expect(keys.filter((k) => !(k in injected()))).toEqual([]);
  });

  it("cannot be replaced or changed by the page", () => {
    expect(() => { "use strict"; (page as any)[`starknet_${WALLET_ID}`] = {}; }).toThrow();
    expect(Object.isFrozen(injected())).toBe(true);
  });
});

describe("starknet.js WalletAccount over the injected object", () => {
  it("connects, follows accountsChanged, and sends invoke/sign in the SNIP shape", async () => {
    answers = { wallet_requestAccounts: [ADDR], wallet_addInvokeTransaction: { transaction_hash: "0x77" }, wallet_signTypedData: ["0x1", "0x2"] };
    const acc = await WalletAccount.connect(new RpcProvider({ nodeUrl: "http://127.0.0.1:1" }), injected());
    expect(acc.address).toBe(ADDR);
    expect(injected().isConnected).toBe(true);
    expect(injected().selectedAddress).toBe(ADDR);
    expect(await acc.execute([{ contractAddress: "0x1", entrypoint: "transfer", calldata: ["1"] }])).toEqual({ transaction_hash: "0x77" });
    expect(seen.at(-1)).toEqual({ type: "wallet_addInvokeTransaction", params: { calls: [{ contract_address: "0x1", entry_point: "transfer", calldata: ["1"] }] } });
    expect(await acc.signMessage({} as any)).toEqual(["0x1", "0x2"]);
    emit("accountsChanged", ["0x0456"]);
    await tick();
    expect(acc.address).toBe("0x0456");
    emit("accountsChanged", []); // lock or disconnect in the wallet
    await tick();
    expect(injected().isConnected).toBe(false);
  });

  it("legacy enable / isPreauthorized wrap the request API", async () => {
    answers = { wallet_requestAccounts: [ADDR], wallet_getPermissions: ["accounts"] };
    expect(await injected().enable()).toEqual([ADDR]);
    expect(await injected().isPreauthorized()).toBe(true);
    answers.wallet_getPermissions = [];
    expect(await injected().isPreauthorized()).toBe(false);
    emit("accountsChanged", []);
    await tick();
  });

  it("errors keep the wallet API code", async () => {
    answers = { wallet_requestAccounts: new Error("User refused the operation") };
    await expect(injected().request({ type: "wallet_requestAccounts" })).rejects.toMatchObject({ code: 113 });
    await expect(injected().request({} as any)).rejects.toMatchObject({ code: 114 });
  });
});

describe("Wallet Standard (get-starknet v5+)", () => {
  const late: any[] = [];
  const announce = () => page.dispatchEvent(Object.assign(new Event("wallet-standard:app-ready"), { detail: { register: (w: unknown) => late.push(w) } }));

  it("registers with apps that listen before and after it loads", () => {
    expect(early).toHaveLength(2);
    announce();
    expect(late).toHaveLength(2);
    expect(late[0]).toBe(early[0]);
    expect(early[0].chains).toEqual([`starknet:${CHAIN_ID}`]);
    expect(early[1].chains).toContain("solana:mainnet");
    expect(early[1].name).not.toBe(early[0].name);
  });

  it("has the required Starknet features, this build's chain, and the injected name (get-starknet dedupes by name)", () => {
    const w = early[0];
    expect(isStarknetWallet(w)).toBe(true);
    expect(w).toMatchObject({ version: "1.0.0", name: WALLET_NAME, chains: [`starknet:${CHAIN_ID}`] });
    expect(w.name).toBe(injected().name);
    expect(w.features["starknet:walletApi"]).toMatchObject({ version: "1.0.0", id: WALLET_ID, walletVersion: injected().version });
    expect(String(w.icon)).toBe(String(injected().icon));
  });

  it("connect / events / disconnect, and WalletAccountV5 drives it", async () => {
    const w = early[0];
    answers = { wallet_requestAccounts: [], wallet_requestChainId: CHAIN_ID, wallet_addInvokeTransaction: { transaction_hash: "0x88" } };
    expect(await w.features["standard:connect"].connect({ silent: true })).toEqual({ accounts: [] });
    expect(seen.at(-1)).toEqual({ type: "wallet_requestAccounts", params: { silent_mode: true } });

    const changes: any[] = [];
    const off = w.features["standard:events"].on("change", (c: any) => changes.push(c));
    answers.wallet_requestAccounts = [ADDR];
    const acc = await WalletAccountV5.connect(new RpcProvider({ nodeUrl: "http://127.0.0.1:1" }), w);
    expect(acc.address).toBe(ADDR);
    expect(w.accounts).toEqual([{ address: ADDR, publicKey: new Uint8Array(), chains: [`starknet:${CHAIN_ID}`], features: [] }]);
    expect(changes.at(-1).accounts[0].address).toBe(ADDR);
    expect(await acc.execute([{ contractAddress: "0x1", entrypoint: "x", calldata: [] }])).toEqual({ transaction_hash: "0x88" });

    emit("accountsChanged", ["0x0999"]);
    await tick();
    expect(acc.address).toBe("0x0999");

    await w.features["standard:disconnect"].disconnect();
    expect(w.accounts).toEqual([]);
    expect(changes.at(-1)).toEqual({ accounts: [] });
    off();
    emit("accountsChanged", ["0x0aaa"]); // not connected on this page any more: not adopted
    await tick();
    expect(w.accounts).toEqual([]);
  });
});
