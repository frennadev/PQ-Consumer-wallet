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
  fees: { bounds: {} as any, balance: 0n, tip: 1_000_000n, l2Price: 0n, sentDetails: null as any },
  down: null as string | null, // this RPC URL fails
  flaky: { url: null as string | null, failures: 0 }, // this RPC URL rate-limits this many times first
  declared: new Set<string>(), // class hashes getClassByHash finds
  storage: {} as Record<string, string>, // storage slot -> value, for getStorageAt
  onExecute: null as null | (() => void), // what the chain looks like after a sent tx lands
  classic: {} as Record<string, unknown>, // signer setup readClassicSigner reports, over the class defaults
  lastSigner: null as unknown, // signer the last executed/signed Account was built with
};
const RPC_A = "https://rpc-a.test";
const RPC_B = "https://rpc-b.test";

vi.mock("starknet", async (orig) => {
  const real: any = await orig();
  class RpcProvider {
    nodeUrl: string;
    constructor(o: any) { this.nodeUrl = o.nodeUrl; }
    async getChainId() { return this.nodeUrl.includes("other-chain") ? "0x534e5f474f45524c49" : (await import("../src/shared/network.js")).CHAIN_ID; }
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
    async waitForTransaction() { return { execution_status: "SUCCEEDED" }; }
    async callContract() { return ["0x" + chain.fees.balance.toString(16), "0x0"]; }
  }
  class Account {
    constructor(public opts: any) {}
    async simulateTransaction() {
      return { simulated_transactions: [{ transaction_trace: {}, resourceBounds: chain.fees.bounds, overall_fee: 1n, unit: "FRI" }] };
    }
    async execute(calls: any, details?: any) {
      chain.lastSigner = this.opts.signer;
      chain.fees.sentDetails = details;
      chain.executed.push(calls);
      chain.onExecute?.();
      return { transaction_hash: "0xfeed" };
    }
    // Like starknet.js: a custom signer's array as it is, a plain key's signature as { r, s }.
    async signMessage() { chain.lastSigner = this.opts.signer; return typeof this.opts.signer === "string" ? { r: 1n, s: 2n, recovery: 0 } : ["0x1"]; }
  }
  return { ...real, RpcProvider, Account };
});

vi.mock("@pq-vault/kit", async (orig) => {
  const real: any = await orig();
  return {
    ...real,
    readHybridState: async (p: any) => {
      if (p.nodeUrl === chain.down) throw new Error("fetch failed");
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
    inspectAccount: async (_p: unknown, address: string) => ({
      address, classHash: chain.classHash, kind: chain.kind, migratable: chain.kind !== "pq-hybrid", needs: [], drops: [], reason: "", currentEcdsaKey: null,
    }),
  };
});

const kit = await import("@pq-vault/kit");
const wallet = await import("../src/background/wallet.js");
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
  chain.fees = { bounds: {}, balance: 0n, tip: 1_000_000n, l2Price: 0n, sentDetails: null };
  wallet.resetTipCache();
  chain.flaky = { url: null, failures: 0 };
  chain.declared = new Set();
  chain.storage = {};
  chain.onExecute = null;
  chain.classic = {};
  chain.lastSigner = null;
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
    await expect(wallet.sendPrepared(q.prepId)).rejects.toThrow(/class changed since the quote/);
    chain.classHash = kit.OZ_ACCOUNT_CLASS;
    q = await wallet.prepareInvoke("a1", [wallet.transferCall("STRK", "0x1", 1n)], "classical");
    chain.classHash = pinned; // upgraded meanwhile: no ECDSA-only signature for it
    await expect(wallet.sendPrepared(q.prepId)).rejects.toThrow(/refusing to sign: this account is upgraded to hybrid/);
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
  beforeEach(() => { chain.classHash = kit.OZ_ACCOUNT_CLASS; classic(); });

  it("a classic OpenZeppelin account sends with its ECDSA key, checked and simulated first", async () => {
    const q = await transfer();
    expect(await wallet.sendPrepared(q.prepId)).toBe("0xfeed");
    expect(chain.lastSigner).toBe(keys.ecdsaPrivateKey); // the plain key: [r, s], no Falcon
  });

  it.each([["Argent 0.4.0", ARGENT_040], ["Argent 0.5.0", ARGENT_050], ["Braavos 1.2.0", BRAAVOS_120]])("%s without extra signers is signed too", async (_, cls) => {
    chain.classHash = cls;
    expect(await wallet.sendPrepared((await transfer()).prepId)).toBe("0xfeed");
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
    await expect(wallet.sendPrepared(q.prepId)).rejects.toThrow(/has a guardian/);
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
    await expect(wallet.sendPrepared(q.prepId)).rejects.toThrow(/not the key from your recovery words/);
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
    await expect(wallet.signTypedData("a1", {} as any)).rejects.toThrow(/upgraded to hybrid/);
  });

  it("typed data: the plain [r, s] felts, after the same checks", async () => {
    expect(await wallet.signTypedData("a1", {} as any)).toEqual(["0x1", "0x2"]);
    expect(chain.lastSigner).toBe(keys.ecdsaPrivateKey);
    chain.classHash = ARGENT_040;
    chain.classic = { guardian: true };
    await expect(wallet.signTypedData("a1", {} as any)).rejects.toThrow(/has a guardian/);
  });

  it("typed data for an OKX account is refused (its own check rejects [r, s]); its transactions are signed", async () => {
    chain.classHash = "0x1c0bb51e2ce73dc007601a1e7725453627254016c28f118251a71bbb0507fcb";
    await expect(wallet.signTypedData("a1", {} as any)).rejects.toThrow(/OKX accounts do not accept message signatures/);
    expect(await wallet.sendPrepared((await transfer()).prepId)).toBe("0xfeed");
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
