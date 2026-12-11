// Staking chain reads and preparation (staking-chain.ts) against a scripted JSON-RPC node: the
// overview, the membership scan's saved progress, validator status when a read fails, Max for a
// STRK stake, and the calls prepare builds. Fetch, storage and the wallet are mocked; nothing is sent.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => { process.env.PQ_NETWORK = "SN_MAIN"; });

const local: Record<string, any> = {};
(globalThis as any).chrome = {
  storage: {
    local: {
      get: async (k: string) => (k in local ? { [k]: structuredClone(local[k]) } : {}),
      set: async (o: Record<string, any>) => { Object.assign(local, structuredClone(o)); },
    },
  },
};

const ME = "0x1e7abb5650254f4047b5cf704b10ca550b39ff152b7e94f9bc69016596afe2d";
vi.mock("../src/background/store.js", () => ({ getSettings: async () => ({ rpcUrls: ["https://rpc.test"] }) }));
vi.mock("../src/background/wallet.js", () => ({
  getAccount: async (id: string) => ({ id, address: ME, status: "deployed" }),
  usdPrices: async () => ({ STRK: { price: "50000000", decimals: 8 } }),
  dropPrepared: vi.fn(),
}));

import { hash } from "starknet";
import * as chain from "../src/background/staking-chain.js";
import { SNAPSHOT_BLOCK, SNAPSHOT_POOLS, SNAPSHOT_STAKERS } from "../src/background/staking-snapshot.js";
import { ENDUR_VAULTS, STAKING_CONTRACT, tokenById } from "../src/background/staking.js";
import type { FeeQuote } from "../src/shared/types.js";

const sel = (n: string) => hash.getSelectorFromName(n);
const big = (a: string) => BigInt(a);
const E18 = 10n ** 18n;
const STRK = tokenById("STRK").address;
const MAINNET = "0x534e5f4d41494e";
const HEAD = SNAPSHOT_BLOCK + 5_000;

// Two STRK pools of live validators, and one legacy (v0) pool whose validator left.
const [POOL_A, SA] = [SNAPSHOT_POOLS[0]![0], SNAPSHOT_STAKERS[SNAPSHOT_POOLS[0]![1]]!];
const [POOL_B, SB] = [SNAPSHOT_POOLS[1]![0], SNAPSHOT_STAKERS[SNAPSHOT_POOLS[1]![1]]!];
const LEGACY = "0xf22f71d97edee5144b75dbff509e0e189d46806beeab500d3a511b75c020e9";
const LEGACY_STAKER = SNAPSHOT_STAKERS[SNAPSHOT_POOLS.find(([p]) => big(p) === big(LEGACY))![1]]!;

const NONE = ["0x1"];
const memberV1 = (amount: bigint, unclaimed = 0n) => ["0x0", ME, "0x" + amount.toString(16), "0x" + unclaimed.toString(16), "0x3e8", "0x0", "0x1"];
const memberV0 = (amount: bigint) => ["0x0", ME, "0x" + amount.toString(16), "0x5", "0x7", "0x1f4", "0x0", "0x1"];
const stakerLive = ["0x0", "0x1", "0x2", "0x1", "0x10", "0x0", "0x1"];
const stakerPools = (pool: string) => ["0x0", "0xc8", "0x1", pool, STRK, "0x10"];

type Answer = string[] | "error";
/** What the node answers: by "<address>:<selector name>" (any calldata), else the defaults. */
let calls: Record<string, Answer | ((calldata: string[]) => Answer)> = {};
let events: { staking: () => any; members: () => any; mints: () => any } = { staking: () => ({ events: [] }), members: () => ({ events: [] }), mints: () => ({ events: [] }) };
const names = ["get_pool_member_info_v1", "get_pool_member_info", "get_staker_info_v1", "staker_pool_info", "contract_parameters_v1", "get_tokens",
  "is_paused", "balance_of", "convert_to_assets", "get_data_median", "calculate_current_epoch_rewards", "get_epoch_info", "get_total_stake_for_token"];
const bySel = new Map(names.map((n) => [big(sel(n)), n]));
const key = (to: string, name: string) => `${big(to).toString(16)}:${name}`;
const on = (to: string, name: string, a: Answer | ((cd: string[]) => Answer)) => { calls[key(to, name)] = a; };

function defaults(name: string): Answer {
  switch (name) {
    case "get_pool_member_info_v1": case "get_pool_member_info": return NONE;
    case "contract_parameters_v1": return ["0x43c33c1937564800000", STRK, "0x1", "0x2", "0x9035556d1ee136e7722ae4e78f92828553a45eed3bc9b2aba90788ec2ca112", "0x93a80"];
    case "get_tokens": return ["0x1", STRK, "0x1"];
    case "is_paused": return ["0x0"];
    case "balance_of": return ["0x0", "0x0"];
    case "convert_to_assets": return ["0x" + E18.toString(16), "0x0"];
    case "get_data_median": return ["0x5f5e100", "0x8"];
    case "calculate_current_epoch_rewards": return ["0x" + (14_527n * E18).toString(16), "0x0"];
    case "get_epoch_info": return ["0xe10", "0x859", "0x1", "0x1", "0x859", "0xe10"];
    case "get_total_stake_for_token": return ["0x" + (1_763_635_358n * E18).toString(16)];
    case "get_staker_info_v1": return stakerLive;
    case "staker_pool_info": return ["0x1", "0x0"];
  }
  return "error";
}

function answer(m: any): any {
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id: m.id, result });
  const bad = (message = "Contract error") => ({ jsonrpc: "2.0", id: m.id, error: { code: 40, message } });
  if (m.method === "starknet_chainId") return ok(MAINNET);
  if (m.method === "starknet_blockNumber") return ok(HEAD);
  if (m.method === "starknet_getBlockWithTxHashes") return ok({ timestamp: 1_800_000_000 - (HEAD - m.params[0].block_number) * 2 });
  if (m.method === "starknet_getEvents") {
    const f = m.params.filter;
    const which = f.address && big(f.address) === big(STAKING_CONTRACT) ? "staking" : f.keys?.[0]?.length === 2 ? "members" : "mints";
    try { return ok(events[which]()); } catch (e) { return bad(String((e as Error).message)); }
  }
  if (m.method === "starknet_call") {
    const { contract_address: to, entry_point_selector: s, calldata } = m.params[0];
    const name = bySel.get(big(s)) ?? "?";
    const a = calls[key(to, name)];
    const r = typeof a === "function" ? a(calldata) : a ?? defaults(name);
    return r === "error" ? bad("Requested entry point does not exist in the contract") : ok(r);
  }
  return bad("method");
}

globalThis.fetch = (async (_url: string, init: any) => {
  const body = JSON.parse(init.body);
  const out = Array.isArray(body) ? body.map(answer) : answer(body);
  return new Response(JSON.stringify(out), { status: 200 });
}) as any;

const quote = (over: Partial<FeeQuote> = {}): FeeQuote => ({
  prepId: "p1", overallFee: "1000000000000000000", maxFee: "2250000000000000000", tipFee: "0", balance: (100n * E18).toString(), unit: "FRI", calls: [], changes: [], ...over,
});

beforeEach(() => {
  for (const k of Object.keys(local)) delete local[k];
  calls = {};
  events = { staking: () => ({ events: [] }), members: () => ({ events: [] }), mints: () => ({ events: [] }) };
  chain._forTests.resetCaches();
});

describe("overview", () => {
  it("finds positions in v1 and legacy v0 pools and reads balances, prices and the STRK rate", async () => {
    on(POOL_A, "get_pool_member_info_v1", memberV1(5n * E18, E18));
    on(LEGACY, "get_pool_member_info", memberV0(3n * E18));
    on(LEGACY, "get_pool_member_info_v1", "error");
    on(STAKING_CONTRACT, "get_staker_info_v1", (cd) => (big(cd[0]!) === big(LEGACY_STAKER) ? NONE : stakerLive));
    on(STRK, "balance_of", ["0x" + (10n * E18).toString(16), "0x0"]);
    const ov = await chain.overview("acc");
    expect(ov.positions.map((p) => big(p.pool))).toEqual([big(POOL_A), big(LEGACY)]);
    const a = ov.positions[0]!, legacy = ov.positions[1]!;
    expect(a).toMatchObject({ amount: (5n * E18).toString(), unclaimed: E18.toString(), validatorGone: false, validatorUnknown: false });
    expect(legacy).toMatchObject({ amount: (3n * E18).toString(), unclaimed: "7", commission: 500, validatorGone: true });
    expect(ov.balances.STRK).toBe((10n * E18).toString());
    expect(ov.prices).toEqual({ STRK: 0.5, BTC: 1 });
    expect(ov.strkApr).toBeCloseTo(0.0722, 3);
    expect(ov.unread).toBe(0);
    expect(ov.scanIncomplete).toBe(false);
    expect(ov.liquid.find((l) => l.vault === "xSTRK")!.apy).toBe(0); // the rate did not grow
    // Saved for the next visit, for this account and address only.
    expect((await chain.savedOverview("acc"))?.positions).toHaveLength(2);
    expect(await chain.savedOverview("other")).toBeNull();
  });

  it("a validator whose status read fails is unknown, never 'gone'", async () => {
    on(POOL_A, "get_pool_member_info_v1", memberV1(5n * E18));
    on(STAKING_CONTRACT, "get_staker_info_v1", "error");
    const ov = await chain.overview("acc");
    expect(ov.positions[0]).toMatchObject({ validatorGone: false, validatorExiting: false, validatorUnknown: true });
  });

  it("an unreadable position or vault state is counted, not shown as empty or paused", async () => {
    let n = 0;
    on(POOL_A, "get_pool_member_info_v1", () => (n++ === 0 ? memberV1(5n * E18) : "error")); // found by the scan, then fails
    on(POOL_A, "get_pool_member_info", "error");
    on(ENDUR_VAULTS[0]!.lst, "is_paused", "error");
    const ov = await chain.overview("acc");
    expect(ov.positions).toEqual([]);
    expect(ov.unread).toBe(1);
    expect(ov.liquid[0]!.paused).toBeNull();
    expect(ov.liquid[1]!.paused).toBe(false);
  });
});

describe("membership scan", () => {
  const saved = () => local.stakingMembers.acc as { block: number; pools: string[]; retry: string[] };

  it("keeps pools that did not answer on a retry list and finds the position once they do", async () => {
    let up = false;
    on(POOL_B, "get_pool_member_info_v1", () => (up ? memberV1(2n * E18) : "error"));
    on(POOL_B, "get_pool_member_info", "error");
    let ov = await chain.overview("acc");
    expect(ov.positions).toEqual([]);
    expect(ov.scanIncomplete).toBe(true);
    expect(saved().retry.map(big)).toEqual([big(POOL_B)]);
    up = true;
    ov = await chain.overview("acc", true);
    expect(ov.positions.map((p) => big(p.pool))).toEqual([big(POOL_B)]);
    expect(saved().retry).toEqual([]);
    expect(ov.scanIncomplete).toBe(false);
  });

  it("never saves progress past what pool discovery covers", async () => {
    events.staking = () => { throw new Error("node down"); };
    await chain.overview("acc");
    expect(saved().block).toBe(SNAPSHOT_BLOCK);
    expect((await chain.overview("acc", true)).scanIncomplete).toBe(true);
    events.staking = () => ({ events: [] });
    await chain.overview("acc", true);
    expect(saved().block).toBe(HEAD);
  });

  it("does not advance when the event read fails, and picks up the pool when it works", async () => {
    await chain.overview("acc"); // first look: nothing, block = HEAD
    local.stakingMembers.acc.block = HEAD - 500;
    local.stakingPools.block = HEAD;
    events.members = () => { throw new Error("too busy"); };
    await chain.overview("acc", true);
    expect(saved().block).toBe(HEAD - 500);
    on(POOL_A, "get_pool_member_info_v1", memberV1(E18));
    events.members = () => ({ events: [{ from_address: POOL_A, keys: [sel("NewPoolMember"), ME, SA], data: [] }, { from_address: "0x123", keys: [sel("NewPoolMember"), ME], data: [] }] });
    const ov = await chain.overview("acc", true);
    expect(saved().block).toBe(HEAD);
    expect(saved().pools.map(big)).toEqual([big(POOL_A)]);
    expect(ov.positions).toHaveLength(1);
  });

  it("Rescan starts the account's scan over", async () => {
    await chain.overview("acc");
    local.stakingMembers.acc.pools = [];
    on(POOL_A, "get_pool_member_info_v1", memberV1(E18));
    const ov = await chain.rescan("acc");
    expect(ov.positions).toHaveLength(1);
  });
});

describe("validators", () => {
  it("lists only validators the chain says are live, with the network rate", async () => {
    on(STAKING_CONTRACT, "get_staker_info_v1", (cd) => (big(cd[0]!) === big(SA) ? stakerLive : big(cd[0]!) === big(SB) ? "error" : NONE));
    on(STAKING_CONTRACT, "staker_pool_info", (cd) => (big(cd[0]!) === big(SA) ? stakerPools(POOL_A) : big(cd[0]!) === big(SB) ? stakerPools(POOL_B) : ["0x1", "0x0"]));
    const list = await chain.validators();
    expect(list.map((v) => big(v.staker))).toEqual([big(SA)]);
    expect(list[0]!.strkApr).toBeCloseTo(0.0722, 3);
  });
});

describe("prepare and Max", () => {
  const liveA = () => {
    on(STAKING_CONTRACT, "get_staker_info_v1", stakerLive);
    on(STAKING_CONTRACT, "staker_pool_info", (cd) => (big(cd[0]!) === big(SB) ? stakerPools(POOL_B) : stakerPools(POOL_A)));
  };

  it("delegating approves exactly the amount and enters the pool", async () => {
    liveA();
    on(STRK, "balance_of", ["0x" + (100n * E18).toString(16), "0x0"]);
    const invoke = vi.fn(async () => quote({ changes: [{ token: STRK, amount: (-(10n * E18)).toString(), symbol: "STRK" }] }));
    const q = await chain.prepare("acc", { kind: "delegate", pool: POOL_A, amount: (10n * E18).toString() }, invoke);
    expect(invoke.mock.calls[0]![0].map((c: any) => c.entrypoint)).toEqual(["approve", "enter_delegation_pool"]);
    expect(big(q.target)).toBe(big(POOL_A));
  });

  it("refuses a validator whose status cannot be read", async () => {
    on(STAKING_CONTRACT, "get_staker_info_v1", "error");
    on(STAKING_CONTRACT, "staker_pool_info", stakerPools(POOL_A));
    await expect(chain.prepare("acc", { kind: "delegate", pool: POOL_A, amount: "1" }, vi.fn())).rejects.toThrow(/Couldn't read this validator/);
  });

  it("a STRK stake over balance minus the fee limit says the largest amount that works", async () => {
    liveA();
    on(STRK, "balance_of", ["0x" + (100n * E18).toString(16), "0x0"]);
    const invoke = async () => quote({ changes: [{ token: STRK, amount: (-(99n * E18)).toString(), symbol: "STRK" }] });
    // 100 - 2.25 x 1.1 = 97.525
    await expect(chain.prepare("acc", { kind: "delegate", pool: POOL_A, amount: (99n * E18).toString() }, invoke)).rejects.toThrow(/most you can stake now is 97\.525 STRK/);
  });

  it("Max simulates the stake and keeps the fee limit plus 10% back", async () => {
    liveA();
    on(STRK, "balance_of", ["0x" + (100n * E18).toString(16), "0x0"]);
    const invoke = vi.fn(async () => quote());
    const m = await chain.maxStake("acc", { pool: POOL_A }, invoke);
    expect(big(m.max)).toBe(100n * E18 - 2_475_000_000_000_000_000n);
    expect(big(m.feeReserve)).toBe(2_475_000_000_000_000_000n);
    expect(invoke.mock.calls[0]![0].map((c: any) => c.entrypoint)).toEqual(["approve", "enter_delegation_pool"]);
  });

  it("Max with too little STRK says how much to keep for fees", async () => {
    liveA();
    on(STRK, "balance_of", ["0x" + (E18 / 2n).toString(16), "0x0"]);
    const invoke = async () => { throw new Error("Not enough STRK for this transaction's fee limit: the network requires a balance of at least 2.2500 STRK (you have 0.5000)."); };
    const m = await chain.maxStake("acc", { vault: "xSTRK" }, invoke);
    expect(m.max).toBe("0");
    expect(big(m.feeReserve)).toBe(2_475_000_000_000_000_000n);
  });

  it("moving stake: exit intent then switch_delegation_pool, nothing leaves the account", async () => {
    liveA();
    on(POOL_A, "get_pool_member_info_v1", memberV1(5n * E18));
    const invoke = vi.fn(async () => quote());
    const q = await chain.prepare("acc", { kind: "switch", pool: POOL_A, toPool: POOL_B, amount: (5n * E18).toString() }, invoke);
    const sent = invoke.mock.calls[0]![0] as any[];
    expect(sent.map((c) => c.entrypoint)).toEqual(["exit_delegation_pool_intent", "switch_delegation_pool"]);
    expect(sent[1].calldata.map(big)).toEqual([big(SB), big(POOL_B), 5n * E18]);
    expect(q.historyLabel).toMatch(/^Moved 5 STRK/);
    await expect(chain.prepare("acc", { kind: "switch", pool: POOL_A, toPool: POOL_A, amount: "1" }, invoke)).rejects.toThrow(/another validator/);
  });

  it("unstaking from a validator that left can be withdrawn at once; otherwise after the exit window", async () => {
    on(LEGACY, "get_pool_member_info", memberV0(3n * E18));
    on(STAKING_CONTRACT, "get_staker_info_v1", NONE);
    const now = Date.now() / 1000;
    const gone = await chain.prepare("acc", { kind: "unstake", pool: LEGACY, amount: E18.toString() }, async () => quote());
    expect(Math.abs(gone.releaseAt! - now)).toBeLessThan(5);
    on(POOL_A, "get_pool_member_info_v1", memberV1(5n * E18));
    on(STAKING_CONTRACT, "get_staker_info_v1", stakerLive);
    const live = await chain.prepare("acc", { kind: "unstake", pool: POOL_A, amount: E18.toString() }, async () => quote());
    expect(Math.abs(live.releaseAt! - (now + 604_800))).toBeLessThan(5);
  });
});
