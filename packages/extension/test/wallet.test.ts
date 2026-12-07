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
(globalThis as any).chrome = {
  storage: { local: area(local), session: area(session) },
  alarms: { create: async () => {}, clear: async () => {} },
  runtime: { id: "x" },
  action: {
    setBadgeText: async ({ text }: any) => { badge.text = text; },
    setBadgeBackgroundColor: async () => {},
    setTitle: async ({ title }: any) => { badge.title = title; },
  },
};

// ---- scripted chain
const chain = {
  classHash: "0x0",
  state: null as any, // what readHybridState returns
  executed: [] as any[],
  kind: "openzeppelin",
  liar: null as string | null, // this RPC URL reports a foreign Falcon key and class
  down: null as string | null, // this RPC URL fails
};
const RPC_A = "https://rpc-a.test";
const RPC_B = "https://rpc-b.test";

vi.mock("starknet", async (orig) => {
  const real: any = await orig();
  class RpcProvider {
    nodeUrl: string;
    constructor(o: any) { this.nodeUrl = o.nodeUrl; }
    async getChainId() { return "0x534e5f5345504f4c4941"; }
    async getClassHashAt() {
      if (this.nodeUrl === chain.down) throw new Error("fetch failed");
      return this.nodeUrl === chain.liar ? "0xbad" : chain.classHash;
    }
    async getEstimateTip() { return { recommendedTip: 1_000_000n }; }
    async callContract() { return ["0x0", "0x0"]; }
  }
  class Account {
    constructor(public opts: any) {}
    async simulateTransaction() {
      return { simulated_transactions: [{ transaction_trace: {}, resourceBounds: {}, overall_fee: 1n, unit: "FRI" }] };
    }
    async execute(calls: any) {
      chain.executed.push(calls);
      return { transaction_hash: "0xfeed" };
    }
    async signMessage() { return ["0x1"]; }
  }
  return { ...real, RpcProvider, Account };
});

vi.mock("@pq-vault/kit", async (orig) => {
  const real: any = await orig();
  return {
    ...real,
    readHybridState: async (p: any) => {
      if (p.nodeUrl === chain.down) throw new Error("fetch failed");
      const s = structuredClone(chain.state);
      if (p.nodeUrl === chain.liar) s.falconFelts = s.falconFelts.map(() => "0x1");
      return s;
    },
    inspectAccount: async (_p: unknown, address: string) => ({
      address, classHash: chain.classHash, kind: chain.kind, migratable: chain.kind !== "pq-hybrid", needs: [], drops: [], reason: "", currentEcdsaKey: null,
    }),
  };
});

const kit = await import("@pq-vault/kit");
const wallet = await import("../src/background/wallet.js");

// PUBLIC test words from the published vectors; never fund them.
const { readFileSync } = await import("node:fs");
const vectors = JSON.parse(readFileSync(new URL("../../kit/test/fixtures/vectors-v0.1.json", import.meta.url), "utf8"));
const WORDS: string = vectors.keyVectors.find((v: any) => v.source.includes("public fixture 0")).words;

let keys: Awaited<ReturnType<typeof wallet.keysFor>>;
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

  it("classical (migration) send refuses if the class changed since the quote", async () => {
    local.accounts = [account({ status: "classical" })];
    chain.classHash = kit.OZ_ACCOUNT_CLASS;
    const q = await wallet.prepareInvoke("a1", [wallet.transferCall("STRK", "0x1", 1n)], "classical");
    chain.classHash = pinned;
    await expect(wallet.sendPrepared(q.prepId)).rejects.toThrow(/class changed since the quote/);
    expect(chain.executed).toHaveLength(0);
  });

  it("typed-data signing is checked too", async () => {
    chain.state.falconFelts[3] = "0x1";
    await expect(wallet.signTypedData("a1", {} as any)).rejects.toThrow(/refusing to sign/);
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

  it("fails closed when only one of two providers answers", async () => {
    chain.down = RPC_B;
    await expect(send()).rejects.toThrow(/second RPC provider/);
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
