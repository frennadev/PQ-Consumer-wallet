// Wallet API handler with an in-memory chrome mock (no network).
import { describe, it, expect, beforeEach, vi } from "vitest";

const local: Record<string, any> = {};
const session: Record<string, any> = {};
const created: string[] = [];
const area = (obj: Record<string, any>) => ({
  get: async (k: string) => (k in obj ? { [k]: obj[k] } : {}),
  set: async (o: Record<string, any>) => { Object.assign(obj, o); },
  clear: async () => { for (const k of Object.keys(obj)) delete obj[k]; },
});
(globalThis as any).chrome = {
  storage: { local: area(local), session: area(session) },
  alarms: { create: async () => {}, clear: async () => {} },
  runtime: { getURL: (p: string) => `chrome-extension://x/${p}`, id: "x" },
  windows: { create: vi.fn(async ({ url }: any) => { created.push(url); return { id: 1 }; }), remove: async () => {}, update: async () => ({}), onRemoved: { addListener: () => {} } },
};

const dapp = await import("../src/background/dapp.js");
const SEPOLIA = "0x534e5f5345504f4c4941";
const HYBRID = { id: "a1", label: "A", address: "0xabc", profile: "pq", keyIndex: 0, status: "hybrid", verified: true };

beforeEach(() => {
  for (const o of [local, session]) for (const k of Object.keys(o)) delete o[k];
  created.length = 0;
});

describe("wallet API", () => {
  it("reports this build's chain and refuses the other one", async () => {
    const { CHAIN_ID, IS_MAINNET } = await import("../src/shared/network.js");
    const other = IS_MAINNET ? SEPOLIA : "0x534e5f4d41494e";
    expect(await dapp.handleRequest("https://a.xyz", "wallet_requestChainId", undefined)).toBe(CHAIN_ID);
    await expect(dapp.handleRequest("https://a.xyz", "wallet_switchStarknetChain", { chainId: other })).rejects.toMatchObject({ code: 112 });
    expect(await dapp.handleRequest("https://a.xyz", "wallet_switchStarknetChain", { chainId: CHAIN_ID })).toBe(true);
  });

  it("silent requestAccounts on an unknown origin returns [] without a popup", async () => {
    expect(await dapp.handleRequest("https://a.xyz", "wallet_requestAccounts", { silent_mode: true })).toEqual([]);
    expect(created).toHaveLength(0);
  });

  it("connect needs approval; refusal gives USER_REFUSED_OP", async () => {
    local.accounts = [HYBRID];
    session.mnemonic = "x";
    const p = dapp.handleRequest("https://a.xyz", "wallet_requestAccounts", {});
    await vi.waitFor(() => expect(created).toHaveLength(1));
    const id = created[0].split("#")[1];
    expect(dapp.getApproval(id)).toMatchObject({ kind: "connect", origin: "https://a.xyz" });
    dapp.settleApproval(id, false);
    await expect(p).rejects.toMatchObject({ code: 113 });
    expect(await dapp.handleRequest("https://a.xyz", "wallet_getPermissions", undefined)).toEqual([]);
  });

  it("rejecting a connect request (e.g. from the locked screen) withdraws the earlier permission", async () => {
    local.accounts = [HYBRID];
    local.connections = { "https://a.xyz": true }; // connected before; the wallet is now locked
    const p = dapp.handleRequest("https://a.xyz", "wallet_requestAccounts", {});
    await vi.waitFor(() => expect(created).toHaveLength(1));
    dapp.settleApproval(created[0].split("#")[1], false);
    await expect(p).rejects.toMatchObject({ code: 113 });
    expect(local.connections).toEqual({});
    expect(await dapp.handleRequest("https://a.xyz", "wallet_getPermissions", undefined)).toEqual([]);
  });

  it("approved connect exposes only the selected account, only while unlocked", async () => {
    local.accounts = [HYBRID];
    session.mnemonic = "x";
    const p = dapp.handleRequest("https://a.xyz", "wallet_requestAccounts", {});
    await vi.waitFor(() => expect(created).toHaveLength(1));
    await dapp.confirmConnect(created[0].split("#")[1], "a1");
    expect(await p).toEqual(["0xabc"]);
    expect(await dapp.handleRequest("https://a.xyz", "wallet_getPermissions", undefined)).toEqual(["accounts"]);
    // another origin is not connected
    expect(await dapp.handleRequest("https://b.xyz", "wallet_requestAccounts", { silent_mode: true })).toEqual([]);
    delete session.mnemonic; // locked
    expect(await dapp.connectedAccounts("https://a.xyz")).toEqual([]);
  });

  it("a classic (not upgraded) account connects and signs like any wallet; the upgrade is optional", async () => {
    local.accounts = [{ ...HYBRID, status: "classical" }];
    session.mnemonic = "x";
    const p = dapp.handleRequest("https://a.xyz", "wallet_requestAccounts", {});
    await vi.waitFor(() => expect(created).toHaveLength(1));
    await dapp.confirmConnect(created[0].split("#")[1], "a1");
    expect(await p).toEqual(["0xabc"]);
    // An invoke goes to the approval window, bound to this account (checked on chain before signing).
    const inv = dapp.handleRequest("https://a.xyz", "wallet_addInvokeTransaction", { calls: [{ contract_address: "0x1", entry_point: "x", calldata: [] }] });
    await vi.waitFor(() => expect(created).toHaveLength(2));
    const id = created[1].split("#")[1];
    expect(dapp.getApproval(id)).toMatchObject({ kind: "invoke", accountId: "a1" });
    dapp.settleApproval(id, true, "0xfeed");
    expect(await inv).toEqual({ transaction_hash: "0xfeed" });
  });

  it("classic accounts still cannot be made to call themselves", async () => {
    local.accounts = [{ ...HYBRID, status: "classical" }];
    local.connections = { "https://a.xyz": ["0xabc"] };
    session.mnemonic = "x";
    await expect(dapp.handleRequest("https://a.xyz", "wallet_addInvokeTransaction", { calls: [{ contract_address: "0xabc", entry_point: "upgrade", calldata: ["0x1"] }] }))
      .rejects.toMatchObject({ code: 114, message: expect.stringMatching(/call itself/) });
    expect(created).toHaveLength(0);
  });

  it("undeployed accounts are never exposed to dapps", async () => {
    local.accounts = [{ ...HYBRID, status: "undeployed" }];
    local.connections = { "https://a.xyz": true };
    session.mnemonic = "x";
    expect(await dapp.connectedAccounts("https://a.xyz")).toEqual([]);
    await expect(dapp.handleRequest("https://a.xyz", "wallet_addInvokeTransaction", { calls: [{ contract_address: "0x1", entry_point: "x", calldata: [] }] }))
      .rejects.toThrow(/no deployed account/);
  });

  it("invoke and sign require a connection and validate payloads", async () => {
    local.accounts = [HYBRID];
    session.mnemonic = "x";
    await expect(dapp.handleRequest("https://a.xyz", "wallet_addInvokeTransaction", { calls: [] })).rejects.toMatchObject({ code: 113 });
    local.connections = { "https://a.xyz": true };
    await expect(dapp.handleRequest("https://a.xyz", "wallet_addInvokeTransaction", { calls: [] })).rejects.toMatchObject({ code: 114 });
    await expect(dapp.handleRequest("https://a.xyz", "wallet_signTypedData", { nope: 1 })).rejects.toMatchObject({ code: 114 });
  });

  // Threat model E1: a self-call such as rotate_falcon_public_key only needs the current ECDSA key
  // for its proof, so a quantum attacker could take the account if the user approved it.
  it.each([
    ["rotate_falcon_public_key", "0xabc"],
    ["rotate_ecdsa_public_key", "0xABC"],
    ["set_verifier_class_hash", "0x0000000000000000000000000000000000000000000000000000000000000abc"],
    ["upgrade", "0xabc"],
    ["transfer", "0xabc"],
  ])("refuses a dapp self-call (%s to %s) before asking the user", async (entry_point, contract_address) => {
    local.accounts = [HYBRID];
    local.connections = { "https://a.xyz": true };
    session.mnemonic = "x";
    const calls = [{ contract_address: "0x1", entry_point: "approve", calldata: [] }, { contract_address, entry_point, calldata: ["0x1"] }];
    await expect(dapp.handleRequest("https://a.xyz", "wallet_addInvokeTransaction", { calls })).rejects.toMatchObject({ code: 114, message: expect.stringMatching(/call itself/) });
    expect(created).toHaveLength(0);
  });

  it("refuses dapp calls to the verifier switch guard", async () => {
    local.accounts = [HYBRID];
    local.connections = { "https://a.xyz": true };
    session.mnemonic = "x";
    const { GUARD_INSTANCE } = await import("@pq-vault/kit");
    const calls = [{ contract_address: GUARD_INSTANCE, entry_point: "assert_compatible", calldata: ["0xabc", "0x1"] }];
    await expect(dapp.handleRequest("https://a.xyz", "wallet_addInvokeTransaction", { calls })).rejects.toMatchObject({ code: 114, message: expect.stringMatching(/guard/) });
    expect(created).toHaveLength(0);
  });

  it("ordinary calls still reach the user for approval", async () => {
    local.accounts = [HYBRID];
    local.connections = { "https://a.xyz": true };
    session.mnemonic = "x";
    const p = dapp.handleRequest("https://a.xyz", "wallet_addInvokeTransaction", { calls: [{ contract_address: "0x1", entry_point: "transfer", calldata: [] }] });
    await vi.waitFor(() => expect(created).toHaveLength(1));
    dapp.settleApproval(created[0].split("#")[1], false);
    await expect(p).rejects.toMatchObject({ code: 113 });
  });

  it("invoke opens an approval carrying normalized calls", async () => {
    local.accounts = [HYBRID];
    local.connections = { "https://a.xyz": true };
    session.mnemonic = "x";
    const p = dapp.handleRequest("https://a.xyz", "wallet_addInvokeTransaction", { calls: [{ contract_address: "0x01", entry_point: "transfer", calldata: ["1", "0x2"] }] });
    await vi.waitFor(() => expect(created).toHaveLength(1));
    const id = created[0].split("#")[1];
    expect(dapp.getApproval(id)).toMatchObject({ kind: "invoke", calls: [{ contractAddress: "0x1", entrypoint: "transfer", calldata: ["0x1", "0x2"] }] });
    dapp.settleApproval(id, true, "0xhash");
    expect(await p).toEqual({ transaction_hash: "0xhash" });
  });

  it("unknown methods fail with UNKNOWN_ERROR", async () => {
    await expect(dapp.handleRequest("https://a.xyz", "wallet_nope", {})).rejects.toMatchObject({ code: 163 });
  });
});

describe("wallet API hardening", () => {
  const B = { ...HYBRID, id: "b1", label: "B", address: "0xdef" };

  it("a site sees only the account it was granted, not one selected later", async () => {
    local.accounts = [HYBRID, B];
    local.selectedId = "a1";
    session.mnemonic = "x";
    const p = dapp.handleRequest("https://a.xyz", "wallet_requestAccounts", {});
    await vi.waitFor(() => expect(created).toHaveLength(1));
    await dapp.confirmConnect(created[0].split("#")[1], "a1");
    expect(await p).toEqual(["0xabc"]);
    local.selectedId = "b1";
    expect(await dapp.connectedAccounts("https://a.xyz")).toEqual([]);
    await expect(dapp.handleRequest("https://a.xyz", "wallet_addInvokeTransaction", { calls: [{ contract_address: "0x1", entry_point: "x", calldata: [] }] }))
      .rejects.toMatchObject({ code: 113 });
  });

  it("connect grants the account the window showed; refused if the selection changed meanwhile (finding 10)", async () => {
    local.accounts = [HYBRID, B];
    local.selectedId = "a1";
    session.mnemonic = "x";
    const p = dapp.handleRequest("https://a.xyz", "wallet_requestAccounts", {});
    await vi.waitFor(() => expect(created).toHaveLength(1));
    const id = created[0].split("#")[1];
    local.selectedId = "b1"; // switched in the popup while the window showed A
    await expect(dapp.confirmConnect(id, "a1")).rejects.toThrow(/selected account changed/);
    await expect(dapp.confirmConnect(id, undefined)).rejects.toThrow(/selected account changed/);
    expect(local.connections ?? {}).toEqual({});
    // A direct settle without the shown id grants nothing either.
    dapp.settleApproval(id, true);
    await expect(p).rejects.toMatchObject({ code: 113 });
    expect(local.connections ?? {}).toEqual({});
  });

  it("one open approval per site: a second connect shares it, other requests are refused", async () => {
    local.accounts = [HYBRID];
    session.mnemonic = "x";
    const p1 = dapp.handleRequest("https://a.xyz", "wallet_requestAccounts", {});
    await vi.waitFor(() => expect(created).toHaveLength(1));
    const p2 = dapp.handleRequest("https://a.xyz", "wallet_requestAccounts", {});
    await new Promise((r) => setTimeout(r, 20));
    expect(created).toHaveLength(1);
    await dapp.confirmConnect(created[0].split("#")[1], "a1");
    expect(await p1).toEqual(["0xabc"]);
    expect(await p2).toEqual(["0xabc"]);
  });

  it("closing the connect window keeps an earlier permission; Reject withdraws it", async () => {
    local.accounts = [HYBRID];
    local.connections = { "https://a.xyz": ["0x999"] };
    session.mnemonic = "x";
    const p = dapp.handleRequest("https://a.xyz", "wallet_requestAccounts", {});
    await vi.waitFor(() => expect(created).toHaveLength(1));
    dapp.settleApproval(created[0].split("#")[1], false, undefined, true);
    await expect(p).rejects.toMatchObject({ code: 113 });
    expect(local.connections["https://a.xyz"]).toEqual(["0x999"]);
  });

  it("typed data for another network is refused before asking", async () => {
    local.accounts = [HYBRID];
    local.connections = { "https://a.xyz": true };
    session.mnemonic = "x";
    const { IS_MAINNET } = await import("../src/shared/network.js");
    const other = IS_MAINNET ? "SN_SEPOLIA" : "SN_MAIN";
    const data = { types: { StarknetDomain: [{ name: "name", type: "shortstring" }, { name: "version", type: "shortstring" }, { name: "chainId", type: "shortstring" }, { name: "revision", type: "shortstring" }], M: [{ name: "a", type: "felt" }] },
      primaryType: "M", domain: { name: "x", version: "1", chainId: other, revision: "1" }, message: { a: "1" } };
    await expect(dapp.handleRequest("https://a.xyz", "wallet_signTypedData", data)).rejects.toMatchObject({ code: 114, message: expect.stringMatching(/another network/) });
    expect(created).toHaveLength(0);
  });
});

describe("typed data that would act for the account", () => {
  const domainType = [{ name: "name", type: "shortstring" }, { name: "version", type: "shortstring" }, { name: "chainId", type: "shortstring" }, { name: "revision", type: "shortstring" }];
  async function setup() {
    local.accounts = [HYBRID];
    local.connections = { "https://a.xyz": true };
    session.mnemonic = "x";
    const { CHAIN_ID } = await import("../src/shared/network.js");
    return CHAIN_ID;
  }

  it("refuses SNIP-9 outside execution (revision 1 and 2) without asking", async () => {
    const chainId = await setup();
    for (const [primaryType, name] of [["OutsideExecution", "Account.execute_from_outside"], ["OutsideExecution", "Anything"], ["Whatever", "Account.execute_from_outside"]]) {
      const data = { types: { StarknetDomain: domainType, [primaryType]: [{ name: "caller", type: "ContractAddress" }], Call: [{ name: "To", type: "ContractAddress" }] },
        primaryType, domain: { name, version: "2", chainId, revision: "1" }, message: { caller: "0x1" } };
      await expect(dapp.handleRequest("https://a.xyz", "wallet_signTypedData", data)).rejects.toMatchObject({ code: 113, message: expect.stringMatching(/outside execution/) });
    }
    expect(created).toHaveLength(0);
  });

  it("refuses session keys", async () => {
    const chainId = await setup();
    const data = { types: { StarknetDomain: domainType, Session: [{ name: "a", type: "felt" }] }, primaryType: "Session", domain: { name: "SessionAccount.session", version: "1", chainId, revision: "1" }, message: { a: "1" } };
    await expect(dapp.handleRequest("https://a.xyz", "wallet_signTypedData", data)).rejects.toMatchObject({ code: 113, message: expect.stringMatching(/session/) });
  });

  it("refuses typed data that does not bind the chain id", async () => {
    const chainId = await setup();
    const noValue = { types: { StarknetDomain: domainType, M: [{ name: "a", type: "felt" }] }, primaryType: "M", domain: { name: "x", version: "1", revision: "1" }, message: { a: "1" } };
    await expect(dapp.handleRequest("https://a.xyz", "wallet_signTypedData", noValue)).rejects.toMatchObject({ code: 114, message: expect.stringMatching(/does not name a network/) });
    const notHashed = { types: { StarkNetDomain: [{ name: "name", type: "felt" }], M: [{ name: "a", type: "felt" }] }, primaryType: "M", domain: { name: "x", chainId }, message: { a: "1" } };
    await expect(dapp.handleRequest("https://a.xyz", "wallet_signTypedData", notHashed)).rejects.toMatchObject({ code: 114, message: expect.stringMatching(/domain type/) });
    expect(created).toHaveLength(0);
  });

  it("a normal sign-in message on this network is shown to the user", async () => {
    const chainId = await setup();
    const data = { types: { StarknetDomain: domainType, Login: [{ name: "nonce", type: "felt" }] }, primaryType: "Login", domain: { name: "Ekubo", version: "1", chainId, revision: "1" }, message: { nonce: "7" } };
    void dapp.handleRequest("https://a.xyz", "wallet_signTypedData", data).catch(() => {});
    await vi.waitFor(() => expect(created).toHaveLength(1));
  });
});

describe("wallet API compatibility with dapp libraries", () => {
  it("switchStarknetChain accepts the chain id as hex or short string, refuses others with UNLISTED_NETWORK", async () => {
    const { CHAIN_ID, IS_MAINNET } = await import("../src/shared/network.js");
    const name = IS_MAINNET ? "SN_MAIN" : "SN_SEPOLIA";
    expect(await dapp.handleRequest("https://a.xyz", "wallet_switchStarknetChain", { chainId: name })).toBe(true);
    expect(await dapp.handleRequest("https://a.xyz", "wallet_switchStarknetChain", { chainId: BigInt(CHAIN_ID).toString() })).toBe(true);
    for (const bad of [IS_MAINNET ? "SN_SEPOLIA" : "SN_MAIN", undefined, "", "not a chain at all, far too long"]) {
      await expect(dapp.handleRequest("https://a.xyz", "wallet_switchStarknetChain", { chainId: bad })).rejects.toMatchObject({ code: 112 });
    }
  });

  it("wallet_disconnect (starknetkit) withdraws the site's permission and tells the site", async () => {
    local.accounts = [HYBRID];
    local.connections = { "https://a.xyz": ["0xabc"], "https://b.xyz": ["0xabc"] };
    session.mnemonic = "x";
    const events: unknown[] = [];
    dapp.setEmitter((origin, event, data) => events.push([origin, event, data]));
    expect(await dapp.handleRequest("https://a.xyz", "wallet_disconnect", undefined)).toBe(true);
    expect(local.connections).toEqual({ "https://b.xyz": ["0xabc"] });
    expect(events).toEqual([["https://a.xyz", "accountsChanged", []]]);
    // a site without permission: nothing to do, still fine
    expect(await dapp.handleRequest("https://c.xyz", "wallet_disconnect", undefined)).toBe(true);
    dapp.setEmitter(() => {});
  });
});

describe("the website's Protect button", () => {
  const windows = (globalThis as any).chrome.windows;
  it("opens the Protect screen for our own site, ignores what the page sends, and reuses the window", async () => {
    for (const site of ["https://www.aetherbase.xyz", "https://aetherbase.xyz"]) expect(await dapp.handleRequest(site, "aether_canProtect", undefined)).toBe(true);
    expect(created).toEqual([]);
    await dapp.handleRequest("https://www.aetherbase.xyz", "aether_openProtect", { url: "https://evil.example", address: "x" });
    expect(created).toEqual(["chrome-extension://x/popup.html#protect"]);
    const update = vi.spyOn(windows, "update").mockResolvedValueOnce({ id: 1 });
    await dapp.handleRequest("https://www.aetherbase.xyz", "aether_openProtect", undefined);
    expect(update).toHaveBeenCalledWith(1, { focused: true });
    expect(created).toHaveLength(1);
    // Closed by the user: the next press opens a new one.
    update.mockRejectedValueOnce(new Error("No window with id: 1."));
    await dapp.handleRequest("https://www.aetherbase.xyz", "aether_openProtect", undefined);
    expect(created).toHaveLength(2);
    update.mockRestore();
  });

  it("lets Chrome place the window when the chosen place is off screen", async () => {
    vi.spyOn(windows, "update").mockRejectedValueOnce(new Error("No window"));
    windows.create.mockRejectedValueOnce(new Error("Invalid value for bounds."));
    expect(await dapp.handleRequest("https://www.aetherbase.xyz", "aether_openProtect", undefined)).toBe(true);
    expect(windows.create.mock.lastCall[0]).not.toHaveProperty("left");
    vi.restoreAllMocks();
  });

  it("refuses every other site", async () => {
    for (const site of ["https://evil.example", "http://www.aetherbase.xyz", "https://aetherbase.xyz.evil.example", "https://app.aetherbase.xyz", "http://localhost:3000"]) {
      await expect(dapp.handleRequest(site, "aether_canProtect", undefined)).rejects.toThrow();
      await expect(dapp.handleRequest(site, "aether_openProtect", undefined)).rejects.toThrow();
    }
    expect(created).toEqual([]);
  });
});
