// Signing guards in wallet.ts (threat model E4, C3) with a scripted chain: no network.
// `starknet`'s Account/RpcProvider and the kit's chain readers are replaced; key derivation,
// verifyStoredKeys and the call builders are the real ones.
import "fake-indexeddb/auto";
import { describe, it, expect, beforeEach, vi } from "vitest";

const local: Record<string, any> = {};
const session: Record<string, any> = {};
const area = (obj: Record<string, any>) => ({
  get: async (k: string) => (k in obj ? { [k]: obj[k] } : {}),
  set: async (o: Record<string, any>) => { Object.assign(obj, o); },
  clear: async () => { for (const k of Object.keys(obj)) delete obj[k]; },
  remove: async (k: string) => { delete obj[k]; },
});
const badge = { text: "", title: "" };
const notes: string[] = [];
(globalThis as any).chrome = {
  storage: { local: area(local), session: area(session) },
  alarms: { create: async () => {}, clear: async () => {} },
  runtime: { id: "x" },
  action: {
    setBadgeText: async ({ text }: any) => { badge.text = text; },
    setBadgeBackgroundColor: async () => {},
    setTitle: async ({ title }: any) => { badge.title = title; },
  },
  notifications: { create: async (id: string) => { notes.push(id); } },
};

// ---- scripted chain
const chain = {
  classHash: "0x0",
  state: null as any, // what readHybridState returns
  executed: [] as any[],
  kind: "openzeppelin",
  liar: null as string | null, // this RPC URL reports a foreign Falcon key and class
  fees: { bounds: {} as any, swapBounds: null as any, balance: 0n, tip: 1_000_000n, l2Price: 0n, sentDetails: null as any },
  down: null as string | null, // this RPC URL fails
  hang: null as string | null, // this RPC URL never answers
  flaky: { url: null as string | null, failures: 0 }, // this RPC URL rate-limits this many times first
  declared: new Set<string>(), // class hashes getClassByHash finds
  storage: {} as Record<string, string>, // storage slot -> value, for getStorageAt
  onExecute: null as null | (() => void), // what the chain looks like after a sent tx lands
  classic: {} as Record<string, unknown>, // signer setup readClassicSigner reports, over the class defaults
  lastSigner: null as unknown, // signer the last executed/signed Account was built with
  simSigner: null as unknown, // signer the last simulation's Account was built with (not a send)
  slow: null as null | { url: string; ms: number; liar?: boolean }, // this RPC URL answers late (and maybe wrong)
  txStatus: {} as Record<string, any>, // getTransactionStatus answers by hash; missing = not found
  waitFails: false, // waitForTransaction throws (a node hiccup while waiting)
  executeDelayMs: 0,
  simOpts: null as any, // options of the last simulateTransaction
  callContractFails: false, // token reads (symbol/decimals) fail: not an ERC-20
  executeError: null as any, // execute throws this (after signing)
  recipient: "account" as "account" | "token" | "contract",
  nonceBlocks: [] as string[],
  /** Address (decimal bigint string) -> inspectAccount kind. Missing entries use `kind`. */
  kinds: null as null | Record<string, string>,
  /** Address (decimal bigint string) -> STRK/ETH balance. Null keeps the single `fees.balance` for every owner. */
  balances: null as null | Record<string, { STRK?: bigint; ETH?: bigint }>,
};
const addrKey = (a: unknown) => { try { return BigInt(a as string).toString(); } catch { return String(a); } };
const RPC_A = "https://rpc-a.test";
const RPC_B = "https://rpc-b.test";

vi.mock("starknet", async (orig) => {
  const real: any = await orig();
  class RpcProvider {
    nodeUrl: string;
    constructor(o: any) { this.nodeUrl = o.nodeUrl; }
    async getChainId() {
      if (this.nodeUrl === chain.hang) await new Promise(() => {});
      return this.nodeUrl.includes("other-chain") ? "0x534e5f474f45524c49" : (await import("../src/shared/network.js")).CHAIN_ID;
    }
    async getClassHashAt() {
      if (this.nodeUrl === chain.down) throw new Error("fetch failed");
      if (this.nodeUrl === chain.flaky.url && chain.flaky.failures > 0) { chain.flaky.failures--; throw new Error("429 Too Many Requests"); }
      return this.nodeUrl === chain.liar ? "0xbad" : chain.classHash;
    }
    async getEstimateTip() { return { recommendedTip: chain.fees.tip }; }
    async getBlockWithTxHashes() { return { l2_gas_price: { price_in_fri: "0x" + chain.fees.l2Price.toString(16) } }; }
    async getClassByHash(h: string) {
      if (![...chain.declared].some((d) => BigInt(d) === BigInt(h))) throw new Error("Class hash not found");
      return { abi: [] };
    }
    async getStorageAt(_a: string, key: string) { return { value: chain.storage[BigInt(key).toString()] ?? "0x0", last_update_block: 0 }; }
    async waitForTransaction() { if (chain.waitFails) throw new Error("fetch failed while waiting"); return { execution_status: "SUCCEEDED" }; }
    async getTransactionStatus(h: string) {
      const s = chain.txStatus[BigInt(h).toString()];
      if (!s) throw new Error("29: Transaction hash not found");
      if (s === "429") throw new Error("429 Too Many Requests");
      return s;
    }
    async callContract(c: any) {
      const entrypoint = c?.entrypoint;
      if (chain.callContractFails && entrypoint !== "balance_of" && entrypoint !== "balanceOf") throw new Error("Entry point not found");
      if (entrypoint === "supports_interface") return [chain.recipient === "account" ? "0x1" : "0x0"];
      if (entrypoint === "decimals") return chain.recipient === "token" ? ["0x12"] : (() => { throw new Error("Requested entrypoint does not exist"); })();
      if (entrypoint === "symbol") return ["0x" + Buffer.from("USDC").toString("hex")];
      if ((entrypoint === "balance_of" || entrypoint === "balanceOf") && chain.balances && c?.calldata?.[0] != null) {
        // Kit, not starknet: this mock's `real` is the starknet module. Imported here so the
        // factory does not load the kit while the kit mock is still being set up.
        const tokens = (await import("@pq-vault/kit")).TOKENS;
        const row = chain.balances[addrKey(c.calldata[0])] ?? {};
        const token = addrKey(c.contractAddress ?? "");
        const v = token === addrKey(tokens.ETH.address) ? (row.ETH ?? 0n) : token === addrKey(tokens.STRK.address) ? (row.STRK ?? 0n) : 0n;
        return ["0x" + v.toString(16), "0x0"];
      }
      return ["0x" + chain.fees.balance.toString(16), "0x0"];
    }
    async getNonceForAddress(_a: string, block: string) { chain.nonceBlocks.push(block); return "0x7"; }
  }
  class Account {
    constructor(public opts: any) {}
    async simulateTransaction(tx: any, opts: any) {
      chain.simOpts = opts;
      chain.simSigner = this.opts.signer;
      const calls = tx?.[0]?.payload ?? [];
      const swap = calls.find((c: any) => c?.entrypoint === "multi_route_swap");
      const bounds = swap && chain.fees.swapBounds ? chain.fees.swapBounds : chain.fees.bounds;
      // A swap review reads the trace. A transfer simulation stays empty, as before.
      let trace: any = {};
      if (swap) {
        const data = swap.calldata ?? [];
        const ev = (token: string, from: string, to: string, amt: bigint) => ({
          contract_address: token,
          events: [{ keys: ["0x99cd8bde557814842a3121e8ddfd433a539b8c9f14bf31ebf108d12e6196e9", from, to], data: ["0x" + amt.toString(16), "0x0"] }],
          calls: [],
        });
        trace = { execute_invocation: { calls: [ev(String(data[0]), "0xabc", "0x1", BigInt(data[1] ?? 0)), ev(String(data[3]), "0x1", "0xabc", BigInt(data[4] ?? 0))] } };
      }
      return { simulated_transactions: [{ transaction_trace: trace, resourceBounds: bounds, overall_fee: 1n, unit: "FRI" }] };
    }
    async execute(calls: any, details?: any) {
      chain.lastSigner = this.opts.signer;
      if (chain.executeError) {
        // Like starknet.js: sign the transaction first, then the submission fails.
        if (typeof this.opts.signer === "object") await this.opts.signer.signRaw("0xbeef");
        throw chain.executeError;
      }
      if (chain.executeDelayMs) await new Promise((r) => setTimeout(r, chain.executeDelayMs));
      chain.fees.sentDetails = details;
      chain.executed.push(calls);
      chain.onExecute?.();
      return { transaction_hash: "0xfeed" };
    }
    // Like starknet.js: a custom signer's array as it is, a plain key's signature as { r, s }.
    async signMessage() { chain.lastSigner = this.opts.signer; return typeof this.opts.signer === "string" ? { r: 1n, s: 2n, recovery: 0 } : ["0x1"]; }
    async getNonce(block?: string) { chain.nonceBlocks.push(String(block)); return "0x7"; }
  }
  return { ...real, RpcProvider, Account };
});

vi.mock("@pq-vault/kit", async (orig) => {
  const real: any = await orig();
  return {
    ...real,
    readHybridState: async (p: any) => {
      if (p.nodeUrl === chain.down) throw new Error("fetch failed");
      if (chain.slow && p.nodeUrl === chain.slow.url) {
        await new Promise((r) => setTimeout(r, chain.slow!.ms));
        if (chain.slow.liar) { const s = structuredClone(chain.state); s.ecdsaPublicKey = "0x1"; return s; }
      }
      if (p.nodeUrl === chain.flaky.url && chain.flaky.failures > 0) { chain.flaky.failures--; throw new Error("429 Too Many Requests"); }
      const s = structuredClone(chain.state);
      if (p.nodeUrl === chain.liar) s.falconFelts = s.falconFelts.map(() => "0x1");
      return s;
    },
    readClassicSigner: async (p: any) => {
      if (p.nodeUrl === chain.down) throw new Error("fetch failed");
      if (p.nodeUrl === chain.flaky.url && chain.flaky.failures > 0) { chain.flaky.failures--; throw new Error("429 Too Many Requests"); }
      const cls = p.nodeUrl === chain.liar ? "0xbad" : chain.classHash;
      if (real.isPinnedAccountClass(cls)) return { classHash: cls, family: "hybrid", starkKeys: [] };
      const c = real.classicClass(cls);
      if (!c) return { classHash: cls, family: "unknown", starkKeys: [] };
      const defaults = c.family === "argent" ? { owners: 1, ownerType: 0, guardian: false } : c.family === "braavos" ? { strongSigners: 0, multisigThreshold: 0 } : {};
      return { classHash: cls, family: c.family, label: c.label, starkKeys: [keys.ecdsaPublicKey], ...defaults, ...structuredClone(chain.classic) };
    },
    inspectAccount: async (_p: unknown, address: string) => {
      const kind = chain.kinds?.[addrKey(address)] ?? chain.kind;
      return {
        address, classHash: chain.classHash, kind, migratable: kind !== "pq-hybrid" && kind !== "not-deployed",
        needs: [], drops: [], reason: kind === "not-deployed" ? "no contract at this address (not deployed yet)" : "", currentEcdsaKey: null,
      };
    },
  };
});

const kit = await import("@pq-vault/kit");
const wallet = await import("../src/background/wallet.js");
const { AVNU_EXCHANGE, assertStrkLeftForFee } = await import("../src/background/swap.js");
const { CHAIN_ID, IS_MAINNET } = await import("../src/shared/network.js");
const store = await import("../src/background/store.js");
const { encryptVault } = await import("../src/background/vault.js");
const { hash } = await import("starknet");
wallet.retryDelay.ms = 1; // keep retries fast in tests

// PUBLIC test words from the published vectors; never fund them.
const { readFileSync } = await import("node:fs");
const vectors = JSON.parse(readFileSync(new URL("../../kit/test/fixtures/vectors-v0.1.json", import.meta.url), "utf8"));
const WORDS: string = vectors.keyVectors.find((v: any) => v.source.includes("public fixture 0")).words;

let keys: Awaited<ReturnType<typeof wallet.keysFor>>;
const ARGENT_040 = "0x036078334509b514626504edc9fb252328d1a240e4e948bef8d0c08dff45927f";
const ARGENT_050 = "0x073414441639dcd11d1846f287650a00c60c416b9d3ba45d31c651672125b2c2";
const BRAAVOS_120 = "0x3957f9f5a1cbfe918cedc2015c85200ca51a5f7506ecb6de98a5207b759bf8a";
const pinned = kit.CLASSES.HybridMigratableAccount;
const goodState = () => ({ classHash: pinned, registered: true, ecdsaPublicKey: keys.ecdsaPublicKey, falconFelts: [...keys.falconFelts], verifierClassHash: kit.VERIFIERS["shake-baseline"] });
const account = (over: Record<string, unknown> = {}) => ({ id: "a1", label: "A", address: "0xabc", profile: "pq", keyIndex: 0, status: "hybrid", verified: true, ...over });
const send = (calls: any[] = [wallet.transferCall("STRK", "0x1", 1n)]) => wallet.prepareInvoke("a1", calls, "hybrid");

beforeEach(async () => {
  for (const o of [local, session]) for (const k of Object.keys(o)) delete o[k];
  session.mnemonic = WORDS;
  keys ??= await wallet.keysFor("pq", 0);
  chain.executed.length = 0;
  chain.classHash = pinned;
  chain.kind = "pq-hybrid";
  chain.state = goodState();
  chain.liar = chain.down = null;
  chain.fees = { bounds: {}, swapBounds: null, balance: 0n, tip: 1_000_000n, l2Price: 0n, sentDetails: null };
  wallet.resetTipCache();
  chain.flaky = { url: null, failures: 0 };
  chain.declared = new Set();
  chain.storage = {};
  chain.onExecute = null;
  chain.classic = {};
  chain.lastSigner = null;
  chain.simSigner = null;
  chain.slow = null;
  chain.hang = null;
  wallet.rpcTimeout.ms = 15_000;
  wallet.resetRpcPins();
  wallet.resetProviderRest();
  chain.txStatus = {};
  chain.waitFails = false;
  chain.executeDelayMs = 0;
  chain.simOpts = null;
  chain.callContractFails = false;
  chain.executeError = null;
  chain.recipient = "account";
  chain.nonceBlocks = [];
  chain.kinds = null;
  chain.balances = null;
  wallet.AGREE_GRACE_MS.ms = 50;
  local.accounts = [account()];
  local.settings = { autoLockMinutes: 15, rpcUrls: [RPC_A, RPC_B] };
});

describe("checks right before signing (threat model E4)", () => {
  it("signs when chain state matches the words", async () => {
    const q = await send();
    expect(await wallet.sendPrepared(q.prepId)).toBe("0xfeed");
    expect(chain.executed).toHaveLength(1);
  });

  it("refuses to quote when the stored Falcon key is not ours", async () => {
    chain.state.falconFelts[0] = "0x1";
    await expect(send()).rejects.toThrow(/refusing to sign: stored Falcon key differs/);
  });

  it("refuses to send when keys change between quote and send", async () => {
    const q = await send();
    chain.state.ecdsaPublicKey = "0x123";
    await expect(wallet.sendPrepared(q.prepId)).rejects.toThrow(/refusing to sign: stored ECDSA key differs/);
    expect(chain.executed).toHaveLength(0);
  });

  it("refuses to send when the class or verifier is no longer pinned", async () => {
    let q = await send();
    chain.state.classHash = "0xbad";
    await expect(wallet.sendPrepared(q.prepId)).rejects.toThrow(/unpinned class 0xbad/);
    chain.state = goodState();
    q = await send();
    chain.state.verifierClassHash = kit.CLASSES.HybridPoseidonAccount;
    await expect(wallet.sendPrepared(q.prepId)).rejects.toThrow(/verifier .* is not a pinned class/);
    expect(chain.executed).toHaveLength(0);
  });

  it("refuses to send when keys were unregistered (bootstrap state)", async () => {
    const q = await send();
    chain.state.registered = false;
    await expect(wallet.sendPrepared(q.prepId)).rejects.toThrow(/not registered/);
  });

  it("classical send refuses if the class changed since the quote", async () => {
    local.accounts = [account({ status: "classical" })];
    chain.classHash = kit.OZ_ACCOUNT_CLASS;
    let q = await wallet.prepareInvoke("a1", [wallet.transferCall("STRK", "0x1", 1n)], "classical");
    chain.classHash = ARGENT_040; // another allowlisted class, same key
    await expect(wallet.sendPrepared(q.prepId, undefined, { ecdsaOnly: true })).rejects.toThrow(/class changed since the quote/);
    chain.classHash = kit.OZ_ACCOUNT_CLASS;
    q = await wallet.prepareInvoke("a1", [wallet.transferCall("STRK", "0x1", 1n)], "classical");
    chain.classHash = pinned; // upgraded meanwhile: no ECDSA-only signature for it
    await expect(wallet.sendPrepared(q.prepId, undefined, { ecdsaOnly: true })).rejects.toThrow(/refusing to sign: this account is upgraded to hybrid/);
    expect(chain.executed).toHaveLength(0);
  });

  it("typed-data signing is checked too", async () => {
    chain.state.falconFelts[3] = "0x1";
    await expect(wallet.signTypedData("a1", {} as any)).rejects.toThrow(/refusing to sign/);
  });
});

describe("classic accounts: ECDSA signing without the upgrade", () => {
  const classic = (over: Record<string, unknown> = {}) => { local.accounts = [account({ status: "classical", verified: false, ...over })]; };
  const transfer = () => wallet.prepareInvoke("a1", [wallet.transferCall("STRK", "0x1", 1n)]);
  const ack = { ecdsaOnly: true as const };
  beforeEach(() => { chain.classHash = kit.OZ_ACCOUNT_CLASS; classic(); });

  it("a classic OpenZeppelin account sends with its ECDSA key, checked and simulated first", async () => {
    const q = await transfer();
    expect(await wallet.sendPrepared(q.prepId, undefined, ack)).toBe("0xfeed");
    // The plain key ([r, s], no Falcon), wrapped only to learn the transaction hash before submitting.
    expect(chain.lastSigner).not.toBeInstanceOf(kit.HybridSigner);
    expect((chain.lastSigner as any).pk).toBe(keys.ecdsaPrivateKey);
  });

  it.each([["Argent 0.4.0", ARGENT_040], ["Argent 0.5.0", ARGENT_050], ["Braavos 1.2.0", BRAAVOS_120]])("%s without extra signers is signed too", async (_, cls) => {
    chain.classHash = cls;
    expect(await wallet.sendPrepared((await transfer()).prepId, undefined, ack)).toBe("0xfeed");
  });

  it("an undeployed account must be deployed first", async () => {
    classic({ status: "undeployed" });
    await expect(transfer()).rejects.toThrow(/Deploy this account first/);
  });

  it("refuses a Ready/Argent account with a guardian (2FA): its transactions need the guardian", async () => {
    chain.classHash = ARGENT_040;
    chain.classic = { guardian: true };
    await expect(transfer()).rejects.toThrow(/refusing to sign: this Ready \/ Argent X 0\.4\.0 account has a guardian/);
    expect(chain.executed).toHaveLength(0);
  });

  it("refuses when a guardian is added between quote and send", async () => {
    chain.classHash = ARGENT_050;
    const q = await transfer();
    chain.classic = { guardian: true };
    await expect(wallet.sendPrepared(q.prepId, undefined, ack)).rejects.toThrow(/has a guardian/);
    expect(chain.executed).toHaveLength(0);
  });

  it("refuses Argent accounts with several owners or a non-STARK owner", async () => {
    chain.classHash = ARGENT_050;
    chain.classic = { owners: 2, starkKeys: [] };
    await expect(transfer()).rejects.toThrow(/has 2 owners/);
    chain.classic = { ownerType: 4, starkKeys: [] };
    await expect(transfer()).rejects.toThrow(/owner is not a Starknet key/);
  });

  it("refuses Braavos accounts with a hardware/passkey signer or multisig", async () => {
    chain.classHash = BRAAVOS_120;
    chain.classic = { strongSigners: 1 };
    await expect(transfer()).rejects.toThrow(/hardware or passkey signer/);
    chain.classic = { multisigThreshold: 2 };
    await expect(transfer()).rejects.toThrow(/is a multisig/);
  });

  it("refuses a class that is not on the allowlist", async () => {
    chain.classHash = "0x1234";
    await expect(transfer()).rejects.toThrow(/runs a class this wallet does not know \(0x1234\)/);
  });

  it("refuses when the on-chain key is not the key from the words, also between quote and send", async () => {
    chain.classic = { starkKeys: ["0x123"] };
    await expect(transfer()).rejects.toThrow(/not the key from your recovery words/);
    chain.classic = {};
    const q = await transfer();
    chain.classic = { starkKeys: ["0x123"] };
    await expect(wallet.sendPrepared(q.prepId, undefined, ack)).rejects.toThrow(/not the key from your recovery words/);
    expect(chain.executed).toHaveLength(0);
  });

  it("refuses when providers disagree about the signer setup", async () => {
    chain.liar = RPC_B;
    await expect(transfer()).rejects.toThrow(/disagree about the account class and signer/);
  });

  it("an account upgraded outside the wallet gets no ECDSA-only signature", async () => {
    chain.classHash = pinned;
    await expect(transfer()).rejects.toThrow(/upgraded to hybrid/);
  });

  it("a bootstrap-exposed account gets an ECDSA signature for the rescue only", async () => {
    chain.classHash = pinned;
    chain.state = { ...goodState(), registered: false, falconFelts: [], verifierClassHash: "0x0" };
    await expect(transfer()).rejects.toThrow(/upgraded to hybrid/);
    const migrate = { contractAddress: "0xabc", entrypoint: "migrate", calldata: ["0x1"] };
    await expect(wallet.prepareInvoke("a1", [migrate, migrate])).rejects.toThrow(/upgraded to hybrid/);
    await expect(wallet.signTypedData("a1", {} as any, ack)).rejects.toThrow(/upgraded to hybrid/);
  });

  it("typed data: the plain [r, s] felts, after the same checks", async () => {
    expect(await wallet.signTypedData("a1", {} as any, ack)).toEqual(["0x1", "0x2"]);
    expect(chain.lastSigner).toBe(keys.ecdsaPrivateKey);
    chain.classHash = ARGENT_040;
    chain.classic = { guardian: true };
    await expect(wallet.signTypedData("a1", {} as any, ack)).rejects.toThrow(/has a guardian/);
  });

  it("typed data for an OKX account is refused (its own check rejects [r, s]); its transactions are signed", async () => {
    chain.classHash = "0x1c0bb51e2ce73dc007601a1e7725453627254016c28f118251a71bbb0507fcb";
    await expect(wallet.signTypedData("a1", {} as any, ack)).rejects.toThrow(/OKX accounts do not accept message signatures/);
    expect(await wallet.sendPrepared((await transfer()).prepId, undefined, ack)).toBe("0xfeed");
  });

  it("the home screen says up front when the wallet cannot sign for an account", async () => {
    expect((await wallet.refreshAccount(local.accounts[0])).cannotSign).toBeUndefined();
    chain.classHash = ARGENT_040;
    chain.classic = { guardian: true };
    expect((await wallet.refreshAccount(local.accounts[0])).cannotSign).toMatch(/cannot sign for this account: this Ready \/ Argent X 0\.4\.0 account has a guardian/);
  });

  it("a hybrid account is never signed with ECDSA alone by default", async () => {
    local.accounts = [account()];
    chain.classHash = pinned;
    expect(await wallet.sendPrepared((await transfer()).prepId)).toBe("0xfeed");
    expect(chain.lastSigner).not.toBe(keys.ecdsaPrivateKey);
    expect(chain.lastSigner).toBeInstanceOf(kit.HybridSigner);
  });
});

describe("pre-upgrade ECDSA needs an explicit choice", () => {
  const ack = { ecdsaOnly: true as const };
  const transfer = () => wallet.prepareInvoke("a1", [wallet.transferCall("STRK", "0x1", 1n)]);
  beforeEach(() => {
    local.accounts = [account({ status: "classical", verified: false })];
    chain.classHash = kit.OZ_ACCOUNT_CLASS;
  });

  it("refuses a classical quote with no ecdsaOnly ack, and sends when the user chose it", async () => {
    const refused = await transfer();
    await expect(wallet.sendPrepared(refused.prepId)).rejects.toThrow(/Choose Upgrade first, or confirm ECDSA only/);
    expect(chain.executed).toHaveLength(0);
    expect(chain.lastSigner).toBeNull();
    const q = await transfer();
    expect(await wallet.sendPrepared(q.prepId, undefined, ack)).toBe("0xfeed");
    expect((chain.lastSigner as any).pk).toBe(keys.ecdsaPrivateKey);
  });

  it("refuses a classical quote once the account is stored as hybrid, with or without the ack", async () => {
    const quiet = await transfer();
    const acked = await transfer();
    local.accounts = [account()];
    chain.classHash = pinned;
    chain.state = goodState();
    await expect(wallet.sendPrepared(quiet.prepId)).rejects.toThrow(/just upgraded/);
    await expect(wallet.sendPrepared(acked.prepId, undefined, ack)).rejects.toThrow(/just upgraded/);
    expect(chain.executed).toHaveLength(0);
    expect(chain.lastSigner).toBeNull();
  });

  it("holds signing while an upgrade is in flight, and a failure before send does not", async () => {
    local.migration = { accountId: "a1", step: 1 };
    await expect(transfer()).rejects.toThrow(/still finishing/);
    local.migration = { accountId: "a1", step: 1, error: "stopped before send" };
    const q = await transfer();
    expect(await wallet.sendPrepared(q.prepId, undefined, ack)).toBe("0xfeed");
    const held = await transfer();
    local.migration = { accountId: "a1", step: 2, txHash: "0xabc", error: "could not read keys back" };
    await expect(wallet.sendPrepared(held.prepId, undefined, ack)).rejects.toThrow(/still finishing/);
    expect(chain.executed).toHaveLength(1);
  });

  it("an upgrade-purpose quote sends without the ack", async () => {
    local.accounts = [account({ status: "classical", kind: "pq-hybrid", verified: false })];
    chain.classHash = pinned;
    chain.state = { ...goodState(), registered: false, falconFelts: [], verifierClassHash: "0x0" };
    const q = await wallet.prepareMigration("a1", false);
    expect(await wallet.sendPrepared(q.prepId)).toBe("0xfeed");
    expect(chain.lastSigner).not.toBeInstanceOf(kit.HybridSigner);
  });

  it("a hybrid quote ignores ecdsaOnly and never produces a classical signature", async () => {
    local.accounts = [account()];
    chain.classHash = pinned;
    chain.state = goodState();
    const q = await transfer();
    expect(await wallet.sendPrepared(q.prepId, undefined, ack)).toBe("0xfeed");
    expect(chain.lastSigner).toBeInstanceOf(kit.HybridSigner);
    await expect(wallet.prepareInvoke("a1", [wallet.transferCall("STRK", "0x1", 1n)], "classical")).rejects.toThrow(/upgraded to hybrid/);
    expect(chain.executed).toHaveLength(1);
  });

  it("typed data follows the same ack, and a hybrid account ignores it", async () => {
    await expect(wallet.signTypedData("a1", {} as any)).rejects.toThrow(/Choose Upgrade first/);
    expect(await wallet.signTypedData("a1", {} as any, ack)).toEqual(["0x1", "0x2"]);
    local.accounts = [account()];
    chain.classHash = pinned;
    chain.state = goodState();
    await wallet.signTypedData("a1", {} as any, ack);
    expect(chain.lastSigner).toBeInstanceOf(kit.HybridSigner);
  });

  it("signerFor follows the gate, including hold, emergency and cannot-sign", () => {
    expect(wallet.signerFor({ status: "hybrid" })).toBe("hybrid");
    expect(wallet.signerFor({ status: "classical" })).toBe("classical");
    expect(wallet.signerFor({ status: "hybrid", upgrade: "in-flight" })).toBe("hybrid");
    expect(() => wallet.signerFor({ status: "undeployed" })).toThrow(/Deploy this account first/);
    expect(() => wallet.signerFor({ status: "classical", upgrade: "in-flight" })).toThrow(/still finishing/);
    expect(() => wallet.signerFor({ status: "hybrid", emergency: "Emergency: register keys" })).toThrow(/Emergency: register keys/);
    expect(() => wallet.signerFor({ status: "classical", cannotSign: "This wallet cannot sign for this account: guardian." })).toThrow(/guardian/);
  });

  it("the account view is in-flight only while the upgrade can still land", async () => {
    local.accounts = [account()];
    chain.classHash = pinned;
    local.migration = { accountId: "a1", step: 1 };
    expect((await wallet.refreshAccount(local.accounts[0])).upgrade).toBe("in-flight");
    local.migration = { accountId: "a1", step: 1, error: "no tx" };
    expect((await wallet.refreshAccount(local.accounts[0])).upgrade).toBeUndefined();
    local.migration = { accountId: "a1", step: 2, txHash: "0x1", error: "verify failed" };
    expect((await wallet.refreshAccount(local.accounts[0])).upgrade).toBe("in-flight");
    local.migration = { accountId: "other", step: 1 };
    expect((await wallet.refreshAccount(local.accounts[0])).upgrade).toBeUndefined();
  });
});

describe("bootstrap-exposed accounts (threat model C3)", () => {
  const exposed = () => ({ ...goodState(), registered: false, falconFelts: [], verifierClassHash: "0x0" });

  it("a classical account whose class was replaced without migrate raises the emergency", async () => {
    local.accounts = [account({ status: "classical" })];
    chain.state = exposed();
    const view = await wallet.refreshAccount(local.accounts[0]);
    expect(view.emergency).toMatch(/Emergency/);
  });

  it("a classical account on its own class does not", async () => {
    local.accounts = [account({ status: "classical" })];
    chain.classHash = kit.OZ_ACCOUNT_CLASS;
    const view = await wallet.refreshAccount(local.accounts[0]);
    expect(view.emergency).toBeUndefined();
    expect(view.problems).toEqual([]);
  });

  it("the fix is migrate alone (never upgrade), signed classically", async () => {
    local.accounts = [account({ status: "classical", kind: "pq-hybrid" })];
    chain.state = exposed();
    const q = await wallet.prepareMigration("a1", false);
    expect(q.calls.map((c) => c.entrypoint)).toEqual(["migrate"]);
    expect(BigInt(q.calls[0]!.calldata[0]!)).toBe(BigInt(keys.ecdsaPublicKey));
    expect(await wallet.sendPrepared(q.prepId)).toBe("0xfeed");
  });

  it("an already registered hybrid account gets no rescue", async () => {
    local.accounts = [account({ status: "classical", kind: "pq-hybrid" })];
    await expect(wallet.prepareMigration("a1", false)).rejects.toThrow(/already hybrid/);
  });

  it("import accepts an exposed account the words control, as classical", async () => {
    local.accounts = [];
    chain.state = exposed();
    const { account: acc } = await wallet.importAccount("0xdef", "pq");
    expect(acc).toMatchObject({ status: "classical", kind: "pq-hybrid", keyIndex: 0 });
  });
});

describe("fees: tip cap and balance check (mainnet upgrade refused for 'Resources bounds exceed balance')", () => {
  // The real case: tip 50.1e9 per gas, L2 price ~16.8e9, 206M L2 gas, balance 9.96 STRK.
  const bounds = { l1_gas: { max_amount: "0x0", max_price_per_unit: "0x2c6f0f7e712a" }, l2_gas: { max_amount: "0xc4c52a0", max_price_per_unit: "0x5e1e72b2b" }, l1_data_gas: { max_amount: "0x12f0", max_price_per_unit: "0xcbc2ee7df" } };

  it("caps the tip at a tenth of the L2 gas price", async () => {
    Object.assign(chain.fees, { bounds, balance: 9_961_593_674_462_715_952n, tip: 50_104_000_321n, l2Price: 16_800_000_000n });
    const q = await send();
    expect(BigInt(q.tipFee)).toBe(206_328_480n * 1_680_000_000n); // shown to the user
    expect(BigInt(q.maxFee)).toBe(wallet.maxFee(bounds, 1_680_000_000n));
    expect(q.balance).toBe("9961593674462715952");
    await wallet.sendPrepared(q.prepId);
    expect(chain.fees.sentDetails.tip).toBe(1_680_000_000n);
  });

  it("with the cap, that upgrade fits the 9.96 STRK balance", () => {
    const most = wallet.maxFee(bounds, 1_680_000_000n);
    expect(most < 9_961_593_674_462_715_952n).toBe(true);
    expect(wallet.maxFee(bounds, 50_104_000_321n) > 9_961_593_674_462_715_952n).toBe(true); // the old tip did not
  });

  it("refuses in plain words when the fee limit exceeds the balance, before signing", async () => {
    Object.assign(chain.fees, { bounds, balance: 10n ** 17n, tip: 1_000_000n, l2Price: 16_800_000_000n });
    await expect(send()).rejects.toThrow(/Not enough STRK for this transaction's fee limit.*you have 0\.1000/);
    expect(chain.executed).toHaveLength(0);
  });
});

describe("every RPC provider must be on this build's network", () => {
  it("refuses to sign, and does not fail over, when a provider reports another chain", async () => {
    local.settings.rpcUrls = [RPC_A, "https://other-chain.test"];
    await expect(send()).rejects.toThrow(/is not on Starknet (Sepolia|Mainnet)/);
    expect(chain.executed).toHaveLength(0);
  });

  it("the extension's network matches the kit's pins", async () => {
    const net = await import("../src/shared/network.js");
    expect(net.IS_MAINNET).toBe(kit.IS_MAINNET);
  });
});

describe("RPC providers must agree before signing (threat model E4)", () => {
  it("refuses when one provider reports different keys", async () => {
    chain.liar = RPC_B;
    await expect(send()).rejects.toThrow(/providers disagree/);
  });

  it("refuses when a provider turns liar between quote and send", async () => {
    const q = await send();
    chain.liar = RPC_A;
    await expect(wallet.sendPrepared(q.prepId)).rejects.toThrow(/providers disagree/);
    expect(chain.executed).toHaveLength(0);
  });

  it("classical signing: disagreement about the class is refused", async () => {
    local.accounts = [account({ status: "classical" })];
    chain.classHash = kit.OZ_ACCOUNT_CLASS;
    chain.liar = RPC_B;
    await expect(wallet.prepareInvoke("a1", [wallet.transferCall("STRK", "0x1", 1n)], "classical")).rejects.toThrow(/disagree about the account class/);
  });

  it("fails closed when only one of two providers answers, and says which one did not", async () => {
    chain.down = RPC_B;
    await expect(send()).rejects.toThrow(/second RPC provider \(rpc-b\.test did not answer\)/);
  });

  it("a provider that rate-limits briefly is retried, and signing goes ahead", async () => {
    chain.flaky = { url: RPC_B, failures: 2 };
    const q = await send();
    expect(await wallet.sendPrepared(q.prepId)).toBe("0xfeed");
  });

  it("a provider that keeps rate-limiting counts as down (fails closed)", async () => {
    chain.flaky = { url: RPC_B, failures: 100 };
    await expect(send()).rejects.toThrow(/second RPC provider/);
  });

  it("with three providers, one down is fine (two agree)", async () => {
    local.settings.rpcUrls = [RPC_A, RPC_B, "https://rpc-c.test"];
    chain.down = RPC_B;
    const q = await send();
    expect(await wallet.sendPrepared(q.prepId)).toBe("0xfeed");
  });

  it("contract errors are not retried as if they were network trouble", () => {
    expect(wallet.isTransient(new Error("Contract error: Account: invalid signature"))).toBe(false);
    expect(wallet.isTransient(new Error("429 Too Many Requests"))).toBe(true);
    expect(wallet.isTransient(new Error("fetch failed"))).toBe(true);
  });

  it("a single configured provider is enough", async () => {
    local.settings.rpcUrls = [RPC_A];
    const q = await send();
    expect(await wallet.sendPrepared(q.prepId)).toBe("0xfeed");
  });
});

describe("emergency badge (threat model C3)", () => {
  const exposed = () => ({ ...goodState(), registered: false, falconFelts: [], verifierClassHash: "0x0" });

  it("background check sets the badge for an exposed account and clears it after", async () => {
    local.accounts = [account({ status: "classical" })];
    chain.state = exposed();
    expect(await wallet.checkEmergencies()).toEqual(["a1"]);
    expect(badge.text).toBe("!");
    expect(badge.title).toMatch(/NOW/);
    chain.state = goodState();
    expect(await wallet.checkEmergencies()).toEqual([]);
    expect(badge.text).toBe("");
  });

  it("shows a system notification once per newly exposed account, again if it comes back", async () => {
    notes.length = 0;
    local.accounts = [account({ status: "classical" })];
    chain.state = exposed();
    await wallet.checkEmergencies();
    await wallet.checkEmergencies();
    expect(notes).toEqual(["emergency:a1"]);
    chain.state = goodState();
    await wallet.checkEmergencies();
    chain.state = exposed();
    await wallet.checkEmergencies();
    expect(notes).toEqual(["emergency:a1", "emergency:a1"]);
  });

  it("works while locked (no keys needed)", async () => {
    delete session.mnemonic;
    local.accounts = [account({ status: "classical" })];
    chain.state = exposed();
    expect(await wallet.checkEmergencies()).toEqual(["a1"]);
  });

  it("refreshing the popup state sets it too", async () => {
    local.accounts = [account({ status: "classical" })];
    chain.state = exposed();
    badge.text = "";
    await wallet.publicState(true);
    expect(badge.text).toBe("!");
  });
});

describe("return to classical (gate 7, D10)", () => {
  const PW = "correct horse battery";
  const slot = (n: string) => BigInt(hash.getSelectorFromName(n)).toString();
  /** The chain after a clean rollback lands: OZ class, same ECDSA key, Falcon storage cleared. */
  const landsClean = () => {
    chain.classHash = kit.OZ_ACCOUNT_CLASS;
    chain.storage[slot("Account_public_key")] = keys.ecdsaPublicKey;
  };

  beforeEach(async () => {
    await store.setVault(await encryptVault(PW, { mnemonic: WORDS }, { N: 2 ** 10, r: 8, p: 1 }));
    chain.declared.add(kit.ROLLBACK_CLASS);
  });

  it("needs the password again", async () => {
    await expect(wallet.prepareRollback("a1", "wrong password")).rejects.toThrow(/wrong password/);
  });

  it("is refused while the rollback class is not declared on the network", async () => {
    chain.declared.clear();
    await expect(wallet.prepareRollback("a1", PW)).rejects.toThrow(/not available on this network yet/);
  });

  it("builds [upgrade(pinned helper), finish_rollback(OZ)] and passes the checks before signing", async () => {
    const q = await wallet.prepareRollback("a1", PW);
    expect(q.calls.map((c) => [c.entrypoint, BigInt(c.calldata[0]!)])).toEqual([
      ["upgrade", BigInt(kit.ROLLBACK_CLASS)],
      ["finish_rollback", BigInt(kit.OZ_ACCOUNT_CLASS)],
    ]);
  });

  it("is refused when the stored keys are not ours", async () => {
    chain.state.falconFelts[0] = "0x1";
    await expect(wallet.prepareRollback("a1", PW)).rejects.toThrow(/differs/);
  });

  it("marks the account classical after the chain shows a clean rollback", async () => {
    const q = await wallet.prepareRollback("a1", PW);
    chain.onExecute = landsClean;
    expect(await wallet.runRollback("a1", q.prepId)).toBe("0xfeed");
    expect(local.accounts[0]).toMatchObject({ status: "classical", kind: "openzeppelin", verified: false });
  });

  it("keeps the account hybrid if storage was not cleared", async () => {
    const q = await wallet.prepareRollback("a1", PW);
    chain.onExecute = () => { landsClean(); chain.storage[slot("falcon_public_key")] = "0x1d"; };
    await expect(wallet.runRollback("a1", q.prepId)).rejects.toThrow(/Falcon key not cleared/);
    expect(local.accounts[0].status).toBe("hybrid");
  });

  it("keeps the account hybrid if the class is not the OpenZeppelin one", async () => {
    const q = await wallet.prepareRollback("a1", PW);
    chain.onExecute = () => { landsClean(); chain.classHash = kit.ROLLBACK_CLASS; };
    await expect(wallet.runRollback("a1", q.prepId)).rejects.toThrow(/not the OpenZeppelin class/);
    expect(local.accounts[0].status).toBe("hybrid");
  });
});

describe("one-time account update (free transactions)", () => {
  it("hides the Settings offer while the flag is off and the class is undeclared", async () => {
    expect(kit.MIGRATE_TO_V2).toBe(false);
    chain.declared.delete(kit.HYBRID_V2_CLASS);
    expect(await wallet.upgradeToV2Available("a1")).toBe(false);
  });

  it("offers the update when the class is declared even if the flag is off", async () => {
    expect(kit.MIGRATE_TO_V2).toBe(false);
    chain.declared.add(kit.HYBRID_V2_CLASS);
    expect(await wallet.upgradeToV2Available("a1")).toBe(true);
  });

  it("is refused while the class is not declared", async () => {
    chain.declared.delete(kit.HYBRID_V2_CLASS);
    await expect(wallet.prepareUpgradeToV2("a1")).rejects.toThrow(/not available/);
  });

  it("builds upgrade(HYBRID_V2_CLASS) when declared and keys match", async () => {
    chain.declared.add(kit.HYBRID_V2_CLASS);
    const q = await wallet.prepareUpgradeToV2("a1");
    expect(q.calls.map((c) => [c.entrypoint, BigInt(c.calldata[0]!)])).toEqual([
      ["upgrade", BigInt(kit.HYBRID_V2_CLASS)],
    ]);
  });

  it("refuses when already updated", async () => {
    chain.declared.add(kit.HYBRID_V2_CLASS);
    chain.state = { ...chain.state, classHash: kit.HYBRID_V2_CLASS };
    chain.classHash = kit.HYBRID_V2_CLASS;
    expect(await wallet.upgradeToV2Available("a1")).toBe(false);
    await expect(wallet.prepareUpgradeToV2("a1")).rejects.toThrow(/already updated/);
  });

  it("checks the class hash after send", async () => {
    chain.declared.add(kit.HYBRID_V2_CLASS);
    chain.state = goodState();
    chain.classHash = kit.CLASSES.HybridMigratableAccount;
    const q = await wallet.prepareUpgradeToV2("a1");
    chain.onExecute = () => { chain.classHash = kit.HYBRID_V2_CLASS; };
    expect(await wallet.runUpgradeToV2("a1", q.prepId)).toBe("0xfeed");
  });
});

describe("revoked verifier (decision D10)", () => {
  it("a hybrid account on a revoked verifier is told so", async () => {
    const v = chain.state.verifierClassHash;
    kit.REVOKED_VERIFIERS[v] = "accepts forged signatures (test)";
    try {
      const view = await wallet.refreshAccount(local.accounts[0]);
      expect(view.verifierRevoked).toMatch(/known flaw.*accepts forged signatures \(test\)/);
    } finally {
      delete kit.REVOKED_VERIFIERS[v];
    }
    expect((await wallet.refreshAccount(local.accounts[0])).verifierRevoked).toBeUndefined();
  });
});

describe("fee estimate", () => {
  it("undoes starknet.js's 50% amount and price padding (mainnet upgrade 0x154fe9…: 2.956 STRK charged)", async () => {
    const { likelyFee } = await import("../src/background/wallet.js");
    const bounds = { l1_gas: { max_amount: "0x0", max_price_per_unit: "0x4baff5e7b2d8" }, l2_gas: { max_amount: 206328480n, max_price_per_unit: 31454034217n }, l1_data_gas: { max_amount: 4848n, max_price_per_unit: 251505242329n } };
    const fee = Number(likelyFee(bounds, 500000004n)) / 1e18;
    expect(fee).toBeGreaterThan(2.94);
    expect(fee).toBeLessThan(2.97);
  });
});

describe("provider order", () => {
  it("keeps settings order and moves a provider that just failed to the end for 30 s", async () => {
    const { providerOrder, resetProviderRest, PROVIDER_REST_MS } = await import("../src/background/wallet.js");
    resetProviderRest();
    const urls = ["https://a", "https://b", "https://c"];
    expect(providerOrder(urls)).toEqual(urls);
    expect(PROVIDER_REST_MS).toBe(30_000);
  });
});

describe("a prepared transaction is sent once", () => {
  it("two sends of the same prepId at once sign once and both get the same hash", async () => {
    chain.executeDelayMs = 20;
    const q = await send();
    const [a, b] = await Promise.all([wallet.sendPrepared(q.prepId), wallet.sendPrepared(q.prepId)]);
    expect(a).toBe("0xfeed");
    expect(b).toBe("0xfeed");
    expect(chain.executed).toHaveLength(1);
  });

  it("a later repeat of a sent prepId returns the first hash instead of signing again", async () => {
    const q = await send();
    await wallet.sendPrepared(q.prepId);
    expect(await wallet.sendPrepared(q.prepId)).toBe("0xfeed");
    expect(chain.executed).toHaveLength(1);
  });

  it("a failure before submitting is not kept: the same prepId then asks for a new review", async () => {
    const q = await send();
    chain.state.ecdsaPublicKey = "0x123";
    await expect(wallet.sendPrepared(q.prepId)).rejects.toThrow(/refusing to sign/);
    chain.state = goodState();
    await expect(wallet.sendPrepared(q.prepId)).rejects.toThrow(/review the transaction again/);
    const q2 = await send();
    expect(await wallet.sendPrepared(q2.prepId)).toBe("0xfeed");
  });

  it("a refusal by the node (an RPC error code) is passed on and not kept", async () => {
    const q = await send();
    chain.executeError = Object.assign(new Error("RPC: starknet_addInvokeTransaction 52: Invalid transaction nonce"), { baseError: { code: 52, message: "Invalid transaction nonce" } });
    const signed: string[] = [];
    await expect(wallet.sendPrepared(q.prepId, async (h) => { signed.push(h); })).rejects.toThrow(/nonce/);
    expect(signed).toEqual(["0xbeef"]); // the caller saw the hash and takes its note back
    await expect(wallet.sendPrepared(q.prepId)).rejects.toThrow(/review the transaction again/);
  });

  it("a local error after signing (not a transport failure) is passed on, not shown as maybe sent", async () => {
    const q = await send();
    chain.executeError = new Error("Cannot convert undefined to a BigInt");
    await expect(wallet.sendPrepared(q.prepId, async () => {})).rejects.toThrow(/BigInt/);
    expect(wallet.wasUnconfirmed("0xbeef")).toBe(false);
  });

  it("no answer after signing: returns the signed hash to follow, never an error that invites paying twice", async () => {
    const q = await send();
    chain.executeError = new Error("fetch failed");
    const signed: string[] = [];
    expect(await wallet.sendPrepared(q.prepId, async (h) => { signed.push(h); })).toBe("0xbeef");
    expect(signed).toEqual(["0xbeef"]);
    expect(wallet.wasUnconfirmed("0xbeef")).toBe(true);
    // A repeat gets the same hash; nothing is signed again.
    expect(await wallet.sendPrepared(q.prepId)).toBe("0xbeef");
    const [st] = await wallet.pendingStatus("a1", "0xbeef");
    expect(st).toMatchObject({ hash: "0xbeef", state: "unknown", unconfirmed: true });
  });

  it("a timeout after signing is followed and not submitted again", async () => {
    const q = await send();
    chain.executeError = new Error("RPC timeout after 15 s");
    expect(await wallet.sendPrepared(q.prepId)).toBe("0xbeef");
    expect(wallet.wasUnconfirmed("0xbeef")).toBe(true);
    expect(await wallet.sendPrepared(q.prepId)).toBe("0xbeef");
    expect(chain.executed).toHaveLength(0);
  });

  it("the nonce is read at the block being built, so a quick second send gets the next one", async () => {
    const q = await send();
    await wallet.sendPrepared(q.prepId);
    expect(chain.nonceBlocks[0]).toBe("pre_confirmed");
  });

  it("an unknown prepId is refused", async () => {
    await expect(wallet.sendPrepared("nope")).rejects.toThrow(/expired/);
  });

  it("the nonce is read alongside the check and passed to execute", async () => {
    const q = await send();
    await wallet.sendPrepared(q.prepId);
    expect(chain.fees.sentDetails.nonce).toBe("0x7");
  });
});

describe("post-upgrade test transfer: reviewed, then sent once", () => {
  beforeEach(() => { local.accounts = [account({ verified: false })]; });

  it("the upgrade alone sends one transaction and stops at the test transfer", async () => {
    local.accounts = [account({ status: "classical", verified: false })];
    chain.classHash = kit.OZ_ACCOUNT_CLASS;
    chain.kind = "openzeppelin";
    const q = await wallet.prepareInvoke("a1", [wallet.transferCall("STRK", "0x1", 1n)], "classical", "upgrade");
    chain.onExecute = () => { chain.classHash = pinned; };
    const p = await wallet.runMigration("a1", q.prepId);
    expect(chain.executed).toHaveLength(1);
    expect(p.step).toBe(3);
    expect(p.testTxHash).toBeUndefined();
    expect(local.accounts[0]).toMatchObject({ status: "hybrid", verified: false });
  });

  it("shows what it sends: 1 fri of STRK to the account itself", async () => {
    const q = await wallet.prepareTestTransfer("a1");
    expect(q.amount).toBe("1");
    expect(q.calls).toHaveLength(1);
    expect(q.calls[0]!.entrypoint).toBe("transfer");
    expect(BigInt(q.calls[0]!.calldata[0]!)).toBe(BigInt("0xabc"));
    expect(chain.executed).toHaveLength(0);
  });

  it("only the reviewed prep can be sent as the test, and a double press sends once", async () => {
    const other = await send();
    await expect(wallet.runTestTransfer("a1", other.prepId)).rejects.toThrow(/not reviewed/);
    chain.executeDelayMs = 20;
    const q = await wallet.prepareTestTransfer("a1");
    const [a, b] = await Promise.all([wallet.runTestTransfer("a1", q.prepId), wallet.runTestTransfer("a1", q.prepId)]);
    expect(a).toBe(b);
    expect(chain.executed).toHaveLength(1);
    expect(local.accounts[0].verified).toBe(true);
  });

  it("if waiting fails, a retry follows the first transfer instead of sending another", async () => {
    chain.waitFails = true;
    const q = await wallet.prepareTestTransfer("a1");
    await expect(wallet.runTestTransfer("a1", q.prepId)).rejects.toThrow(/fetch failed/);
    expect(chain.executed).toHaveLength(1);
    expect(local.accounts[0].verified).toBe(false);
    // Still on its way: no second transfer is offered.
    chain.txStatus[BigInt("0xfeed").toString()] = { finality_status: "RECEIVED" };
    expect((await wallet.testTransferStatus("a1")).state).toBe("pending");
    await expect(wallet.prepareTestTransfer("a1")).rejects.toThrow(/already on its way/);
    // It lands: the account is verified without another transfer.
    chain.txStatus[BigInt("0xfeed").toString()] = { finality_status: "ACCEPTED_ON_L2", execution_status: "SUCCEEDED" };
    expect((await wallet.testTransferStatus("a1")).state).toBe("succeeded");
    expect(local.accounts[0].verified).toBe(true);
    expect(chain.executed).toHaveLength(1);
  });

  it("a reverted test transfer can be reviewed and sent again", async () => {
    chain.waitFails = true;
    const q = await wallet.prepareTestTransfer("a1");
    await wallet.runTestTransfer("a1", q.prepId).catch(() => {});
    chain.txStatus[BigInt("0xfeed").toString()] = { finality_status: "ACCEPTED_ON_L2", execution_status: "REVERTED", failure_reason: "boom" };
    expect(await wallet.testTransferStatus("a1")).toMatchObject({ state: "failed" });
    chain.waitFails = false;
    const q2 = await wallet.prepareTestTransfer("a1");
    await wallet.runTestTransfer("a1", q2.prepId);
    expect(chain.executed).toHaveLength(2);
  });
});

describe("agreement check settles once two providers agree", () => {
  it("does not wait for a slow third provider beyond the grace period", async () => {
    local.settings.rpcUrls = [RPC_A, RPC_B, "https://rpc-c.test"];
    chain.slow = { url: "https://rpc-c.test", ms: 3_000 };
    const t0 = Date.now();
    const q = await send();
    expect(Date.now() - t0).toBeLessThan(1_500);
    expect(await wallet.sendPrepared(q.prepId)).toBe("0xfeed");
  });

  it("a third provider that disagrees within the grace period still refuses", async () => {
    local.settings.rpcUrls = [RPC_A, RPC_B, "https://rpc-c.test"];
    wallet.AGREE_GRACE_MS.ms = 400;
    chain.slow = { url: "https://rpc-c.test", ms: 30, liar: true };
    await expect(send()).rejects.toThrow(/providers disagree/);
  });

  it("a silent endpoint is skipped and the next one answers", async () => {
    wallet.rpcTimeout.ms = 80;
    chain.hang = RPC_A;
    const t0 = Date.now();
    const b = await wallet.balancesOf("0xabc");
    expect(BigInt(b.STRK)).toBeGreaterThanOrEqual(0n);
    expect(Date.now() - t0).toBeLessThan(400);
  });

  it("a silent second provider fails the signing check instead of hanging", async () => {
    wallet.rpcTimeout.ms = 80;
    chain.hang = RPC_B;
    const t0 = Date.now();
    await expect(send()).rejects.toThrow(/did not answer|timeout/);
    expect(Date.now() - t0).toBeLessThan(1_000);
  });

  it("with two providers configured, both must still answer", async () => {
    chain.slow = { url: RPC_B, ms: 300 };
    const t0 = Date.now();
    await send();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(280);
  });
});

describe("send: obviously wrong recipients and Max", () => {
  it("refuses an Ethereum address and a token contract", async () => {
    await expect(wallet.prepareTransfer("a1", "STRK", "0x" + "ab".repeat(20), 1n)).rejects.toThrow(/Ethereum address/);
    await expect(wallet.prepareTransfer("a1", "ETH", kit.TOKENS.STRK.address, 1n)).rejects.toThrow(/token contract/);
    expect(chain.executed).toHaveLength(0);
  });

  it("refuses a STRK amount that leaves too little for the fee limit, and says the most it can send", async () => {
    const bounds = { l2_gas: { max_amount: "0x" + (1_000_000n).toString(16), max_price_per_unit: "0x" + (1_000_000_000n).toString(16) } };
    Object.assign(chain.fees, { bounds, balance: 10n ** 18n });
    const fee = wallet.maxFee(bounds, 1_000_000n);
    await expect(wallet.prepareTransfer("a1", "STRK", "0x1234", 10n ** 18n)).rejects.toThrow(/at most 0\.99/);
    const ok = await wallet.prepareTransfer("a1", "STRK", "0x1234", 10n ** 18n - fee);
    expect(ok.prepId).toBeTruthy();
    const m = await wallet.maxSendable("a1", "STRK");
    expect(BigInt(m.max)).toBe(10n ** 18n - (fee * 11n) / 10n);
  });

  it("the STRK-for-gas floor is a transfer's fee limit plus 10%, not three times it", async () => {
    const bounds = { l2_gas: { max_amount: "0x" + (1_000_000n).toString(16), max_price_per_unit: "0x" + (1_000_000_000n).toString(16) } };
    Object.assign(chain.fees, { bounds, balance: 10n ** 22n });
    const limit = wallet.maxFee(bounds, 1_000_000n);
    const r = await wallet.swapFeeReserve("a1");
    expect(BigInt(r.min)).toBe(limit);
    expect(BigInt(r.likely)).toBe(wallet.likelyFee(bounds, 1_000_000n));
    expect(BigInt(r.reserve)).toBe((limit * 11n) / 10n);
    expect(BigInt(r.reserve)).toBeLessThan((limit * 3n * 11n) / 10n);
    expect(r.short).toBe(false);
  });

  // The Max button used to hold back a transfer's fee. The review simulates the swap multicall,
  // which costs more, and then refused the amount. Both account types go through that review check.
  it.each(["hybrid", "classical"] as const)("swap Max holds back the swap fee limit plus 10% on a %s account", async (kind) => {
    if (kind === "classical") {
      local.accounts = [account({ status: "classical", verified: false })];
      chain.classHash = kit.OZ_ACCOUNT_CLASS;
    }
    const transferBounds = { l2_gas: { max_amount: "0x3e8", max_price_per_unit: "0x3e8" } };
    const swapBounds = { l2_gas: { max_amount: "0x" + (500_000_000n).toString(16), max_price_per_unit: "0x" + (1_000_000_000n).toString(16) } };
    const balance = 3n * 10n ** 18n;
    Object.assign(chain.fees, { bounds: transferBounds, swapBounds, balance });
    const transferLimit = wallet.maxFee(transferBounds, chain.fees.tip);
    const swapLimit = wallet.maxFee(swapBounds, chain.fees.tip);
    expect(swapLimit).toBeGreaterThan((transferLimit * 11n) / 10n);

    const network = IS_MAINNET ? "SN_MAIN" : "SN_SEPOLIA";
    const buy = 10n ** 18n;
    const u256 = (n: bigint) => ["0x" + (n & ((1n << 128n) - 1n)).toString(16), "0x" + (n >> 128n).toString(16)];
    let lastSell = 0n;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.includes("api.avnu.fi")) return realFetch(input);
      const body = (payload: unknown) => new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
      if (url.includes("/quotes")) {
        lastSell = BigInt(new URL(url).searchParams.get("sellAmount") || "0");
        return body([{
          quoteId: "04194b20-3a1e-42ef-814b-28d64eb18301",
          chainId: CHAIN_ID,
          sellTokenAddress: kit.TOKENS.STRK.address,
          buyTokenAddress: kit.TOKENS.ETH.address,
          sellAmount: "0x" + lastSell.toString(16),
          buyAmount: "0x" + buy.toString(16),
          gasFees: "0x1",
          routes: [{ name: "Ekubo", percent: 1 }],
        }]);
      }
      return body({
        chainId: CHAIN_ID,
        calls: [{
          contractAddress: AVNU_EXCHANGE[network],
          entrypoint: "multi_route_swap",
          calldata: [
            kit.TOKENS.STRK.address, ...u256(lastSell),
            kit.TOKENS.ETH.address, ...u256(buy), ...u256(buy),
            "0xabc", "0x0", "0x0", "0x1",
          ],
        }],
      });
    }) as typeof fetch;
    try {
      const m = await wallet.maxSwap("a1", "ETH", 0.01);
      expect(BigInt(m.feeLimit)).toBe(swapLimit);
      expect(BigInt(m.reserve)).toBe((swapLimit * 11n) / 10n);
      expect(BigInt(m.max) + BigInt(m.reserve)).toBe(balance);
      expect(BigInt(m.reserve)).toBeGreaterThan((transferLimit * 11n) / 10n);
      if (kind === "hybrid") expect(chain.simSigner).toBeInstanceOf(kit.HybridSigner);
      else expect(chain.simSigner).toBe(keys.ecdsaPrivateKey);
      expect(chain.simOpts.skipValidate).toBe(false);

      const view = await wallet.quoteSwap("a1", "STRK", "ETH", m.max, 0.01);
      const prepared = await wallet.prepareSwap("a1", view.quoteId, 0.01);
      expect(BigInt(prepared.maxFee)).toBe(swapLimit);
      expect(() => assertStrkLeftForFee(BigInt(m.max), BigInt(prepared.maxFee), balance)).not.toThrow();

      // The amount a transfer-shaped Max would have filled does not pass the review.
      const transferMax = (balance - (transferLimit * 11n) / 10n).toString();
      const bad = await wallet.quoteSwap("a1", "STRK", "ETH", transferMax, 0.01);
      await expect(wallet.prepareSwap("a1", bad.quoteId, 0.01)).rejects.toThrow(/Not enough STRK left for the network fee/);
      expect(chain.executed).toHaveLength(0);
      expect(chain.lastSigner).toBeNull();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("refuses a token contract only the chain can recognise (not STRK/ETH, not the token sent)", async () => {
    chain.recipient = "token";
    chain.fees.balance = 10n ** 20n;
    await expect(wallet.prepareTransfer("a1", "STRK", "0x" + "12".repeat(31), 1n)).rejects.toThrow(/USDC token contract, not a wallet/);
    chain.recipient = "account";
    expect((await wallet.prepareTransfer("a1", "STRK", "0x" + "12".repeat(31), 1n)).prepId).toBeTruthy();
  });

  it("an amount above the balance says so with the balance, not as a contract error", async () => {
    chain.fees.balance = 5n * 10n ** 17n;
    await expect(wallet.prepareTransfer("a1", "ETH", "0x" + "12".repeat(31), 10n ** 18n, 18, "ETH")).rejects.toThrow("Amount is more than your balance (0.5 ETH).");
  });

  it("node error codes are read as numbers: a 429 is not 'transaction not found', a 520 not 'no contract'", async () => {
    expect(await wallet.txStatus("0xabc")).toEqual({ state: "unknown" }); // the mock's "29: Transaction hash not found"
    chain.txStatus[BigInt("0x1abc").toString()] = "429";
    expect((await wallet.txStatus("0x1abc")).state).toBe("pending");
  });

  it("recent recipients come from this wallet's own sends only", async () => {
    local.txNotes = [
      { hash: "0x1", accountId: "a1", label: "Sent 1 STRK", at: 1, kind: "send", token: "STRK", amount: "1", to: "0x0b0b" },
      { hash: "0x2", accountId: "a1", label: "Swapped", at: 2, kind: "swap", token: "STRK", amount: "1", inToken: "ETH" },
      { hash: "0x3", accountId: "a1", label: "Sent 2 STRK", at: 3, kind: "send", token: "STRK", amount: "2", to: "0xb0b" },
      { hash: "0x4", accountId: "a1", label: "Sent", at: 4, token: "ETH", amount: "2", to: "0xca7" },
      { hash: "0x5", accountId: "other", label: "Sent", at: 5, kind: "send", to: "0xd06" },
    ];
    const r = await wallet.recentRecipients("a1");
    expect(r.map((x) => x.address)).toEqual(["0xca7", "0xb0b"]);
    expect(r[1]!.count).toBe(2);
  });
});

// ---------------------------------------------------------------- security review fixes

describe("lock races and key wiping (finding 9)", () => {
  it("a derivation running when the wallet locks does not put keys back", async () => {
    await wallet.keysFor("pq", 0); // seed cached: the derivation below resumes right after lock() starts
    const p = wallet.keysFor("pq", 5);
    const l = wallet.lock();
    await expect(p).rejects.toThrow(/locked/);
    await l;
    await expect(wallet.keysFor("pq", 5)).rejects.toThrow(/locked/);
    await expect(wallet.keysFor("pq", 0)).rejects.toThrow(/locked/);
  });

  it("zeroes cached Falcon secret keys on lock", async () => {
    const k = await wallet.keysFor("pq", 3);
    expect(k.falconSecretKey.some((b) => b !== 0)).toBe(true);
    await wallet.lock();
    expect(k.falconSecretKey.every((b) => b === 0)).toBe(true);
  });
});

describe("wrong-password throttle (finding 11a)", () => {
  const PW = "correct horse battery";
  beforeEach(async () => {
    await store.setVault(await encryptVault(PW, { mnemonic: WORDS }, { N: 2 ** 10, r: 8, p: 1 }));
    Object.assign(wallet.PW_THROTTLE, { free: 2, baseMs: 60_000, capMs: 30_000 });
  });

  it("the delay grows and is capped", () => {
    Object.assign(wallet.PW_THROTTLE, { free: 3, baseMs: 1_000, capMs: 30_000 });
    expect([0, 1, 2, 3, 4, 5, 8, 20].map(wallet.passwordDelayMs)).toEqual([0, 0, 0, 1_000, 2_000, 4_000, 30_000, 30_000]);
  });

  it("refuses attempts while waiting, even the right password; the count survives a popup reopen", async () => {
    await expect(wallet.unlock("wrong 1")).rejects.toThrow(/wrong password/);
    await expect(wallet.revealWords("wrong 2")).rejects.toThrow(/wrong password/);
    expect(local.pwFailures.count).toBe(2); // in chrome.storage.local, not popup memory
    await expect(wallet.unlock(PW)).rejects.toThrow(/Too many wrong passwords/);
    local.pwFailures.at -= 60_000; // the wait is over
    await wallet.unlock(PW);
    expect(local.pwFailures).toBeNull();
  });

  it("parallel guesses are counted one by one", async () => {
    const r = await Promise.allSettled(["a1234567", "b1234567", "c1234567", "d1234567"].map((p) => wallet.unlock(p)));
    expect(r.map((x) => (x as any).reason?.message)).toEqual(["wrong password", "wrong password", expect.stringMatching(/Too many/), expect.stringMatching(/Too many/)]);
  });
});

describe("setup runs once (finding 11b)", () => {
  it("two setups at once: the second sees the first's vault", async () => {
    await store.clearVault();
    const r = await Promise.allSettled([wallet.initVault(WORDS, "password one", false), wallet.initVault(WORDS, "password two", false)]);
    expect(r[0].status).toBe("fulfilled");
    expect((r[1] as any).reason?.message).toMatch(/vault already exists/);
  });
});

describe("simulation (finding 11c)", () => {
  it("simulates with the query version, so the signature it carries is not a valid transaction", async () => {
    await send();
    expect(chain.simOpts).toMatchObject({ skipValidate: false, version: "0x100000000000000000000000000000003" });
    expect(BigInt(wallet.SIMULATION_VERSION)).toBe((1n << 128n) + 3n);
  });
});

describe("approval details (finding 2)", () => {
  const NFT = "0x7777";
  it("an approve on a contract that is not an ERC-20 (an NFT's approve(to, id)) is no token allowance", async () => {
    chain.callContractFails = true;
    const q = await send([{ contractAddress: NFT, entrypoint: "approve", calldata: ["0x99", "0x5", "0x0"] }]);
    expect(q.allowances).toEqual([]);
    expect(q.tokens).toEqual({ [NFT]: null });
  });

  it("an ERC-20 approve is an allowance with the token's decimals", async () => {
    const q = await send([{ contractAddress: kit.TOKENS.STRK.address, entrypoint: "approve", calldata: ["0x99", "0x5", "0x0"] }]);
    expect(q.allowances).toMatchObject([{ symbol: "STRK", decimals: 18, amount: "5", unlimited: false }]);
    expect(Object.values(q.tokens!)).toEqual([{ symbol: "STRK", decimals: 18 }]);
    expect(q.effectsUnknown).toBeUndefined();
  });
});

describe("key indices: rotation, retired keys, resume (finding 4)", () => {
  const OZ_ADDR = (k: { ecdsaPublicKey: string }) => "0x" + BigInt(hash.calculateContractAddressFromHash(k.ecdsaPublicKey, kit.OZ_ACCOUNT_CLASS, [k.ecdsaPublicKey], 0)).toString(16);
  const stateFor = (k: Awaited<ReturnType<typeof wallet.keysFor>>) => ({ ...goodState(), ecdsaPublicKey: k.ecdsaPublicKey, falconFelts: [...k.falconFelts] });

  it("rotates to the lowest index never used, not keyIndex + 1, and remembers both", async () => {
    local.usedKeyIndices = { pq: [0, 1] }; // 1 was retired by an earlier rotation
    const q = await wallet.prepareRotation("a1");
    expect(q.nextIndex).toBe(2);
    const next = await wallet.keysFor("pq", 2);
    chain.onExecute = () => { chain.state = stateFor(next); };
    expect(await wallet.runRotation("a1", q.prepId, 2)).toBe("0xfeed");
    expect(local.accounts[0].keyIndex).toBe(2);
    expect(local.usedKeyIndices.pq).toEqual([0, 1, 2]);
    expect(local.pendingKeyChanges).toEqual({});
  });

  it("refuses a rotation index the page made up, and stops when no index below the restore limit is left", async () => {
    const q = await wallet.prepareRotation("a1");
    await expect(wallet.runRotation("a1", q.prepId, 7)).rejects.toThrow(/not reviewed here/);
    expect(chain.executed).toHaveLength(0);
    local.usedKeyIndices = { pq: Array.from({ length: wallet.KEY_INDEX_LIMIT }, (_, i) => i) };
    await expect(wallet.prepareRotation("a1")).rejects.toThrow(/already used/);
  });

  it("persists the rotation before sending; a later unlock finishes it from the chain", async () => {
    const q = await wallet.prepareRotation("a1");
    const next = await wallet.keysFor("pq", q.nextIndex);
    chain.onExecute = () => { chain.state = stateFor(next); };
    chain.waitFails = true; // the popup closed / node hiccup while waiting
    await expect(wallet.runRotation("a1", q.prepId, q.nextIndex)).rejects.toThrow(/fetch failed/);
    expect(local.accounts[0].keyIndex).toBe(0);
    expect(local.pendingKeyChanges.a1).toMatchObject({ kind: "rotate", fromIndex: 0, nextIndex: q.nextIndex, txHash: "0xfeed" });
    // Another rotation must wait for it.
    chain.waitFails = false;
    await wallet.resumeKeyChanges();
    expect(local.accounts[0].keyIndex).toBe(q.nextIndex);
    expect(local.pendingKeyChanges).toEqual({});
  });

  it("drops a pending rotation that reverted, keeping the old index", async () => {
    local.pendingKeyChanges = { a1: { kind: "rotate", accountId: "a1", address: "0xabc", fromIndex: 0, nextIndex: 4, txHash: "0x55", at: Date.now() } };
    chain.txStatus[BigInt("0x55").toString()] = { finality_status: "ACCEPTED_ON_L2", execution_status: "REVERTED" };
    await wallet.resumeKeyChanges();
    expect(local.accounts[0].keyIndex).toBe(0);
    expect(local.pendingKeyChanges).toEqual({});
  });

  it("a pending rotation blocks a new one while the chain has not decided", async () => {
    local.pendingKeyChanges = { a1: { kind: "rotate", accountId: "a1", address: "0xabc", fromIndex: 0, nextIndex: 4, txHash: "0x56", at: Date.now() } };
    chain.txStatus[BigInt("0x56").toString()] = { finality_status: "RECEIVED" };
    await expect(wallet.prepareRotation("a1")).rejects.toThrow(/still waiting for the network/);
  });

  it("a new account never reuses a retired index or an address already listed", async () => {
    const k0 = await wallet.keysFor("pq", 0);
    // Vault account created at index 0 and rotated to 1: its address is still index 0's.
    local.accounts = [account({ address: OZ_ADDR(k0), keyIndex: 1 })];
    const a = await wallet.createNewAccount();
    expect(a.keyIndex).toBe(2);
    expect(local.accounts).toHaveLength(2);
    expect(local.usedKeyIndices.pq).toEqual([0, 2]);
    local.usedKeyIndices.pq.push(3); // retired by a rotation
    expect((await wallet.createNewAccount()).keyIndex).toBe(4);
  });
});

describe("create another account from the same words", () => {
  const PW = "correct horse battery";
  const FAST = { N: 2 ** 10, r: 8, p: 1 };
  const OZ_ADDR = (k: { ecdsaPublicKey: string }) => "0x" + BigInt(hash.calculateContractAddressFromHash(k.ecdsaPublicKey, kit.OZ_ACCOUNT_CLASS, [k.ecdsaPublicKey], 0)).toString(16);
  const at = async (index: number) => wallet.keysFor("pq", index);

  it("keeps an older account record as it is and derives the next ECDSA and Falcon index", async () => {
    const k0 = await at(0);
    // Shape from before this feature: no createdHere, no usedKeyIndices. Must not be rewritten.
    const older = { id: "a1", label: "Vault 1", address: OZ_ADDR(k0), profile: "pq" as const, keyIndex: 0, status: "classical" as const, verified: true };
    local.accounts = [older];
    const created = await wallet.createNewAccount();
    expect(local.accounts[0]).toEqual(older);
    expect(created).toMatchObject({ label: "Vault 2", profile: "pq", keyIndex: 1, status: "undeployed", verified: false, createdHere: true });
    expect(local.selectedId).toBe(created.id);
    const got = await at(1);
    const derived = kit.prepareKeys(kit.deriveAccountKeys(WORDS, 1, "pq"));
    expect(got.ecdsaPublicKey).toBe(derived.ecdsaPublicKey);
    expect(got.ecdsaPrivateKey).toBe(derived.ecdsaPrivateKey);
    expect(got.falconFelts).toEqual(derived.falconFelts);
    expect(got.ecdsaPublicKey).not.toBe(k0.ecdsaPublicKey);
    expect(got.falconFelts).not.toEqual(k0.falconFelts);
    expect(BigInt(created.address)).toBe(BigInt(OZ_ADDR(got)));
    // Index 0 stays reserved because the existing account holds it. Only the new index is written down.
    expect(local.usedKeyIndices.pq).toEqual([1]);
    expect((await wallet.createNewAccount()).keyIndex).toBe(2);
  });

  it("survives lock, unlock, a cleared session, and a rename", async () => {
    await store.setVault(await encryptVault(PW, { mnemonic: WORDS }, FAST));
    const k0 = await at(0);
    local.accounts = [account({ address: OZ_ADDR(k0), keyIndex: 0, status: "undeployed", label: "Vault 1", createdHere: true, verified: false })];
    const created = await wallet.createNewAccount();
    expect(created.label).toBe("Vault 2");
    await store.updateAccount(created.id, { label: "Holiday" });
    await wallet.lock();
    expect(await wallet.isUnlocked()).toBe(false);
    // Browser restart drops session storage and keeps chrome.storage.local.
    await chrome.storage.session.clear();
    const stored = (await store.getAccounts()).find((a) => a.id === created.id);
    expect(stored).toMatchObject({ label: "Holiday", keyIndex: 1, status: "undeployed", profile: "pq" });
    expect(BigInt(stored!.address)).toBe(BigInt(created.address));
    await wallet.unlock(PW);
    expect(await wallet.isUnlocked()).toBe(true);
    expect((await store.getAccounts()).find((a) => a.id === created.id)?.label).toBe("Holiday");
    expect(local.accounts[0]).toMatchObject({ id: "a1", keyIndex: 0, label: "Vault 1" });
  });

  it("restore finds a deployed account past an empty index, and a funded account that is not deployed yet", async () => {
    const k0 = await at(0);
    const k1 = await at(1);
    const k2 = await at(2);
    const k3 = await at(3);
    local.accounts = [account({ address: OZ_ADDR(k0), keyIndex: 0, status: "classical", kind: "openzeppelin", label: "Vault 1", createdHere: true })];
    chain.kind = "not-deployed";
    chain.kinds = { [addrKey(OZ_ADDR(k2))]: "openzeppelin", [addrKey(OZ_ADDR(k3))]: "pq-hybrid" };
    chain.state = { ...goodState(), ecdsaPublicKey: k3.ecdsaPublicKey, falconFelts: [...k3.falconFelts] };
    chain.balances = { [addrKey(OZ_ADDR(k1))]: { STRK: 5n * 10n ** 18n } };
    const found = await wallet.discoverCreatedAccounts();
    expect(found.map((a) => a.keyIndex)).toEqual([1, 2, 3]);
    expect(found[0]).toMatchObject({ status: "undeployed", label: "Vault 2", profile: "pq", createdHere: true });
    expect(BigInt(found[0].address)).toBe(BigInt(OZ_ADDR(k1)));
    expect(found[1]).toMatchObject({ status: "classical", kind: "openzeppelin", keyIndex: 2, label: "Vault 3" });
    expect(found[2]).toMatchObject({ status: "hybrid", kind: "pq-hybrid", keyIndex: 3, label: "Vault 4" });
    // The empty indexes after the last real account are not invented.
    expect(local.accounts).toHaveLength(4);
    expect((await wallet.createNewAccount()).keyIndex).toBe(4);
  });

  it("restores an unfunded account by creating the next index, which is the same address", async () => {
    const k0 = await at(0);
    const k1 = await at(1);
    local.accounts = [account({ address: OZ_ADDR(k0), keyIndex: 0, status: "classical", kind: "openzeppelin", label: "Vault 1", createdHere: true })];
    local.usedKeyIndices = { pq: [0] };
    chain.kind = "not-deployed";
    expect(await wallet.discoverCreatedAccounts()).toEqual([]);
    const again = await wallet.createNewAccount();
    expect(again).toMatchObject({ keyIndex: 1, status: "undeployed", label: "Vault 2", createdHere: true });
    expect(BigInt(again.address)).toBe(BigInt(OZ_ADDR(k1)));
  });

  it("does not revive a retired index, even when that address holds STRK", async () => {
    const k0 = await at(0);
    const k1 = await at(1);
    local.accounts = [account({ address: OZ_ADDR(k0), keyIndex: 0, status: "classical", kind: "openzeppelin", label: "Vault 1", createdHere: true })];
    local.usedKeyIndices = { pq: [1] };
    chain.kind = "not-deployed";
    chain.balances = { [addrKey(OZ_ADDR(k1))]: { ETH: 2n * 10n ** 18n } };
    expect(await wallet.discoverCreatedAccounts()).toEqual([]);
    expect(local.accounts.some((a) => BigInt(a.address) === BigInt(OZ_ADDR(k1)))).toBe(false);
    expect((await wallet.createNewAccount()).keyIndex).toBe(2);
  });

  it("recovers an account funded with ETH only", async () => {
    const k0 = await at(0);
    const k1 = await at(1);
    local.accounts = [account({ address: OZ_ADDR(k0), keyIndex: 0, status: "undeployed", label: "Vault 1", createdHere: true, verified: false })];
    chain.kind = "not-deployed";
    chain.balances = { [addrKey(OZ_ADDR(k1))]: { ETH: 1n } };
    const found = await wallet.discoverCreatedAccounts();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ keyIndex: 1, status: "undeployed", label: "Vault 2" });
    expect(BigInt(found[0].address)).toBe(BigInt(OZ_ADDR(k1)));
  });
});

describe("everyday Starknet sponsoring", () => {
  const RELAYER = "https://relayer.test";
  const bounds = { l2_gas: { max_amount: "0x" + (1_000_000n).toString(16), max_price_per_unit: "0x" + (1_000_000_000n).toString(16) } };
  const outside = kit.outsideExecutionTypedData(
    CHAIN_ID,
    { caller: "0x22", nonce: "0x1", execute_after: 1, execute_before: 9_999_999_999 },
    [{ contractAddress: kit.TOKENS.STRK.address, entrypoint: "transfer", calldata: ["0x1234", "0x1", "0x0"] }],
  ).typedData;

  const asV2 = () => {
    chain.classHash = kit.HYBRID_V2_CLASS;
    chain.state = { ...goodState(), classHash: kit.HYBRID_V2_CLASS };
    Object.assign(chain.fees, { bounds, balance: 10n ** 18n });
    local.settings = { ...local.settings, relayerUrl: RELAYER };
  };

  it("falls back to a self-paid quote when txSponsorAvailable is false", async () => {
    asV2();
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${RELAYER}/v1/info`) return new Response(JSON.stringify({ starknetTxSponsor: false, paymaster: true }), { status: 200 });
      throw new Error(`unexpected fetch`);
    }) as typeof fetch;
    try {
      expect(await wallet.txSponsorAvailable()).toBe(false);
      const q = await wallet.prepareTransfer("a1", "STRK", "0x1234", 10n ** 17n);
      expect(q.sponsored).toBeUndefined();
      expect(BigInt(q.maxFee)).toBeGreaterThan(0n);
      expect(q.prepId).toBeTruthy();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("quotes a covered fee for a v2 transfer and sends the hybrid signature to the relayer", async () => {
    asV2();
    const realFetch = globalThis.fetch;
    const seen: { path: string; body: any }[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${RELAYER}/v1/info`) return new Response(JSON.stringify({ starknetTxSponsor: true }), { status: 200 });
      if (url === `${RELAYER}/v1/starknet/sponsor/tx/build`) {
        seen.push({ path: "build", body: JSON.parse(String(init?.body ?? "{}")) });
        return new Response(JSON.stringify({ buildId: "b1", typed_data: outside, parameters: {} }), { status: 200 });
      }
      if (url === `${RELAYER}/v1/starknet/sponsor/tx/execute`) {
        seen.push({ path: "execute", body: JSON.parse(String(init?.body ?? "{}")) });
        return new Response(JSON.stringify({ transaction_hash: "0xabc" }), { status: 200 });
      }
      throw new Error("unexpected fetch");
    }) as typeof fetch;
    try {
      const full = 10n ** 18n;
      const q = await wallet.prepareTransfer("a1", "STRK", "0x1234", full);
      expect(q.sponsored).toBe(true);
      expect(q.overallFee).toBe("0");
      expect(q.maxFee).toBe("0");
      expect(seen[0]?.body.calls?.[0]?.entrypoint).toBe("transfer");
      expect(seen[0]?.body.network).toBe(IS_MAINNET ? "mainnet" : "sepolia");
      const hash = await wallet.sendPrepared(q.prepId);
      expect(hash).toBe("0xabc");
      expect(seen[1]?.body.buildId).toBe("b1");
      expect(seen[1]?.body.signature).toHaveLength(62);
      expect(chain.executed).toHaveLength(0);
      const m = await wallet.maxSendable("a1", "STRK");
      expect(m.feeReserve).toBe("0");
      expect(m.max).toBe(full.toString());
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
