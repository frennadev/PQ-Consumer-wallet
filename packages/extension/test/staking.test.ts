// Staking: parsing of the staking / pool / Endur view results, the calls each action builds, and
// the checks run on a simulation before signing. Results below are real mainnet answers
// (starknet_call on Dec 11, 2026), so the layouts are the deployed ones.
import { describe, expect, it } from "vitest";
import {
  ENDUR_VAULTS, STAKING_CONTRACT, STAKING_TOKEN_ORDER, approveCall, assertFelts, assertStakingEffects, cancelExitCall, claimRewardsCall,
  commissionText, delegateCalls, exitActionCall, exitIntentCall, liquidClaimCall, liquidDepositCalls, liquidRedeemCall,
  parsePoolMember, parseStakerInfo, parseStakerPoolInfo, parseStakingParams, parseTokenStates, parseWithdrawRequest,
  sharesToAssets, tokenById, vaultById, waitText, parsePoolMemberV0, switchCalls, strkAprFrom, apyFromRates, aprAfterCommission, rateText,
} from "../src/background/staking.js";
import { SNAPSHOT_POOLS, SNAPSHOT_STAKERS } from "../src/background/staking-snapshot.js";

const STRK = tokenById("STRK").address;
const WBTC = tokenById("WBTC").address;
const ME = "0x1e7abb5650254f4047b5cf704b10ca550b39ff152b7e94f9bc69016596afe2d";
const POOL = "0x2cb02c72e8a0975e69e88298443e984d965a49eab38f5bdde1f5072daa09cfe";
const E18 = 10n ** 18n;
const U128 = 1n << 128n;

describe("parsing view results", () => {
  it("reads staker_pool_info (commission and one pool per token)", () => {
    const r = ["0x0", "0xc8", "0x2", "0x1c202d2a02866c57d4950a461c1e870ace37a07ebcf2d92c62764f768233692", STRK, "0x8a51b2dd3b189a92f4732",
      "0x14f4dad63c2c1af66de9a816eb31801f391792d208b1b56e1155c23d7b2ba80", WBTC, "0x646604"];
    const p = parseStakerPoolInfo(r);
    expect(p.commission).toBe(200);
    expect(p.pools).toHaveLength(2);
    expect(p.pools[1]).toEqual({ pool: "0x14f4dad63c2c1af66de9a816eb31801f391792d208b1b56e1155c23d7b2ba80", token: WBTC, amount: 0x646604n });
    expect(parseStakerPoolInfo(["0x1", "0x0"])).toEqual({ commission: null, pools: [] });
  });
  it("refuses a pool list longer than the data or a commission above 100%", () => {
    expect(() => parseStakerPoolInfo(["0x0", "0xc8", "0x3", "0x1", STRK, "0x1"])).toThrow(/pool list/);
    expect(() => parseStakerPoolInfo(["0x0", "0x2711", "0x0"])).toThrow(/above 100%/);
  });
  it("reads get_staker_info_v1 (Some with no exit, Some exiting, None)", () => {
    const live = parseStakerInfo(["0x0", "0x5050348b", "0x6ec0adeb", "0x1", "0x87f739fee25c9c80000", "0xc5fac504d44a2f6ce8", "0x0", "0x1c20", "0x8a51", "0xc8"]);
    expect(live).toMatchObject({ unstakeTime: null, amountOwn: 0x87f739fee25c9c80000n });
    expect(parseStakerInfo(["0x0", "0x1", "0x2", "0x0", "0x6b18f77b", "0x10", "0x0", "0x1"])?.unstakeTime).toBe(0x6b18f77b);
    expect(parseStakerInfo(["0x1"])).toBeNull();
  });
  it("reads get_pool_member_info_v1 (member, member leaving, not a member)", () => {
    const m = parsePoolMember(["0x0", ME, "0x4bcae1cfea910480000", "0x59b591379d72f9be", "0x3e8", "0x0", "0x1"])!;
    expect(m.amount).toBe(0x4bcae1cfea910480000n);
    expect(m.unclaimed).toBe(0x59b591379d72f9ben);
    expect(m.commission).toBe(1000);
    expect(m.unpoolTime).toBeNull();
    const leaving = parsePoolMember(["0x0", ME, "0x0", "0xe4e8e5bd3dd06", "0x3e8", "0x1d6e0b0c4c7a3dbd3ca", "0x0", "0x6b0e0f1f"])!;
    expect(leaving.unpoolAmount).toBe(0x1d6e0b0c4c7a3dbd3can);
    expect(leaving.unpoolTime).toBe(0x6b0e0f1f);
    expect(parsePoolMember(["0x1"])).toBeNull();
    expect(() => parsePoolMember(["0x2"])).toThrow();
    expect(() => parsePoolMember(["0x0", ME, "0x" + U128.toString(16), "0x0", "0x0", "0x0", "0x1"])).toThrow(/bad amount/);
  });
  it("reads the exit window and which tokens take new stake", () => {
    const params = parseStakingParams(["0x43c33c1937564800000", STRK, "0x10398fe6", "0x69565cd9", "0x9035556d", "0x93a80"]);
    expect(params.exitWaitS).toBe(604_800);
    expect(params.minStake).toBe(20_000n * E18);
    const t = parseTokenStates(["0x2", STRK, "0x1", tokenById("LBTC").address, "0x0"]);
    expect(t.get(STRK)).toBe(true);
    expect(t.get(tokenById("LBTC").address)).toBe(false);
  });
  it("reads an Endur withdraw request", () => {
    const w = parseWithdrawRequest(["0x7cdf10bb50feb7eff0", "0x0", "0x684c54e491875a783f", "0x0", "0x0", "0x6b16ed95", "0x6b202815", "0x740e", "0x0"]);
    expect(w).toEqual({ assets: 0x7cdf10bb50feb7eff0n, shares: 0x684c54e491875a783fn, claimed: false, timestamp: 0x6b16ed95, claimTime: 0x6b202815 });
    expect(w.claimTime - w.timestamp).toBe(604_800);
  });
});

describe("calls", () => {
  it("delegating approves exactly the amount for the pool, then enters or adds", () => {
    const enter = delegateCalls({ pool: POOL, token: STRK, amount: 5n * E18, member: ME, existing: false });
    expect(enter.map((c) => c.entrypoint)).toEqual(["approve", "enter_delegation_pool"]);
    expect(enter[0]).toEqual({ contractAddress: STRK, entrypoint: "approve", calldata: [POOL, "0x4563918244f40000", "0x0"] });
    expect(enter[1]).toEqual({ contractAddress: POOL, entrypoint: "enter_delegation_pool", calldata: [ME, "0x4563918244f40000"] });
    const add = delegateCalls({ pool: POOL, token: STRK, amount: 5n * E18, member: ME, existing: true });
    expect(add[1]!.entrypoint).toBe("add_to_delegation_pool");
    expect(add[1]!.calldata).toEqual([ME, "0x4563918244f40000"]);
  });
  it("never builds a zero, negative or out-of-range amount, and approvals are never unlimited", () => {
    expect(() => delegateCalls({ pool: POOL, token: STRK, amount: 0n, member: ME, existing: false })).toThrow();
    expect(() => delegateCalls({ pool: POOL, token: STRK, amount: U128, member: ME, existing: false })).toThrow(/too large/);
    expect(() => approveCall(STRK, POOL, -1n)).toThrow();
    expect(() => exitIntentCall(POOL, 0n)).toThrow();
    expect(() => delegateCalls({ pool: "0x0", token: STRK, amount: 1n, member: ME, existing: false })).toThrow(/pool/);
    const a = approveCall(STRK, POOL, 123n);
    expect(BigInt(a.calldata[1]!) + (BigInt(a.calldata[2]!) << 128n)).toBe(123n);
  });
  it("claim, exit intent, cancel and exit action target the pool", () => {
    expect(claimRewardsCall(POOL, ME)).toEqual({ contractAddress: POOL, entrypoint: "claim_rewards", calldata: [ME] });
    expect(exitIntentCall(POOL, 10n * E18)).toEqual({ contractAddress: POOL, entrypoint: "exit_delegation_pool_intent", calldata: ["0x8ac7230489e80000"] });
    expect(cancelExitCall(POOL)).toEqual({ contractAddress: POOL, entrypoint: "exit_delegation_pool_intent", calldata: ["0x0"] });
    expect(exitActionCall(POOL, ME)).toEqual({ contractAddress: POOL, entrypoint: "exit_delegation_pool_action", calldata: [ME] });
  });
  it("Endur: exact approve + deposit to self, redeem to self, claim by request id", () => {
    const x = vaultById("xSTRK")!;
    const dep = liquidDepositCalls(x, 5n * E18, ME);
    expect(dep).toEqual([
      { contractAddress: STRK, entrypoint: "approve", calldata: [x.lst, "0x4563918244f40000", "0x0"] },
      { contractAddress: x.lst, entrypoint: "deposit", calldata: ["0x4563918244f40000", "0x0", ME] },
    ]);
    expect(liquidRedeemCall(x, E18, ME)).toEqual({ contractAddress: x.lst, entrypoint: "redeem", calldata: ["0xde0b6b3a7640000", "0x0", ME, ME] });
    expect(liquidClaimCall(x, 10795n)).toEqual({ contractAddress: x.queue, entrypoint: "claim_withdrawal", calldata: ["0x2a2b"] });
    const wb = liquidDepositCalls(vaultById("xWBTC")!, 1_000_000n, ME);
    expect(wb[0]!.contractAddress).toBe(WBTC);
    assertFelts([...dep, ...wb]);
  });
});

describe("simulation checks", () => {
  const out = (token: string, v: bigint, symbol = "") => ({ token, amount: (-v).toString(), symbol });
  const inn = (token: string, v: bigint) => ({ token, amount: v.toString() });
  it("a stake must spend exactly the amount, and nothing else", () => {
    expect(() => assertStakingEffects([out(STRK, 5n * E18)], { spend: { token: STRK, amount: 5n * E18 } })).not.toThrow();
    expect(() => assertStakingEffects([out(STRK, 6n * E18)], { spend: { token: STRK, amount: 5n * E18 } })).toThrow(/exactly/);
    expect(() => assertStakingEffects([], { spend: { token: STRK, amount: 5n * E18 } })).toThrow(/exactly/);
    expect(() => assertStakingEffects([out(STRK, 5n * E18), out(WBTC, 1n, "WBTC")], { spend: { token: STRK, amount: 5n * E18 } })).toThrow(/also spends WBTC/);
    expect(() => assertStakingEffects(undefined, { spend: { token: STRK, amount: 1n } })).toThrow(/could not show/);
  });
  it("a deposit must also deliver the vault token", () => {
    const x = vaultById("xSTRK")!;
    const exp = { spend: { token: STRK, amount: 5n * E18 }, receive: { token: x.lst } };
    expect(() => assertStakingEffects([out(STRK, 5n * E18), inn(x.lst, 4n * E18)], exp)).not.toThrow();
    expect(() => assertStakingEffects([out(STRK, 5n * E18)], exp)).toThrow(/receive/);
  });
  it("claim, unstake and withdraw may not spend anything", () => {
    expect(() => assertStakingEffects([], {})).not.toThrow();
    expect(() => assertStakingEffects([out(STRK, 1n, "STRK")], {})).toThrow(/also spends STRK/);
    expect(() => assertStakingEffects([inn(STRK, 10n)], { receive: { token: STRK, min: 10n } })).not.toThrow();
    expect(() => assertStakingEffects([inn(STRK, 9n)], { receive: { token: STRK, min: 10n } })).toThrow(/receive/);
  });
});

describe("constants and helpers", () => {
  it("snapshot indexes point at real entries, one pool per (validator, token)", () => {
    expect(SNAPSHOT_STAKERS.length).toBeGreaterThan(200);
    const seen = new Set<string>();
    for (const [pool, s, t] of SNAPSHOT_POOLS) {
      expect(pool).toMatch(/^0x[0-9a-f]{1,64}$/);
      expect(SNAPSHOT_STAKERS[s]).toBeDefined();
      expect(STAKING_TOKEN_ORDER[t]).toBeDefined();
      const k = `${s}:${t}`;
      expect(seen.has(k)).toBe(false);
      seen.add(k);
    }
  });
  it("every Endur vault's asset is a known token, addresses are distinct", () => {
    for (const v of ENDUR_VAULTS) expect(tokenById(v.asset)).toBeDefined();
    const all = [STAKING_CONTRACT, ...STAKING_TOKEN_ORDER.map((t) => t.address), ...ENDUR_VAULTS.flatMap((v) => [v.lst, v.queue])].map((a) => BigInt(a));
    expect(new Set(all).size).toBe(all.length);
  });
  it("formats commission, waits and share values", () => {
    expect(commissionText(500)).toBe("5%");
    expect(commissionText(250)).toBe("2.5%");
    expect(commissionText(null)).toBe("Not set");
    expect(waitText(604_800)).toBe("7 days");
    expect(waitText(86_400 + 3 * 3600 + 5)).toBe("1 day 3 hours");
    expect(waitText(90)).toBe("2 minutes");
    expect(sharesToAssets(2n * E18, 1_196_281_012_000_000_000n)).toBe(2_392_562_024_000_000_000n);
  });
});

describe("legacy pools, moving stake and rates", () => {
  it("reads a v0 pool member (index field between amount and rewards)", () => {
    const m = parsePoolMemberV0(["0x0", ME, "0x64", "0x7", "0x9", "0x1f4", "0x0", "0x0", "0x6b0e0f1f"])!;
    expect(m).toEqual({ rewardAddress: ME, amount: 100n, unclaimed: 9n, commission: 500, unpoolAmount: 0n, unpoolTime: 0x6b0e0f1f });
    expect(parsePoolMemberV0(["0x1"])).toBeNull();
  });
  it("switching is an exit intent then switch_delegation_pool(to_staker, to_pool, amount) on the old pool", () => {
    const TO = "0x14f4dad63c2c1af66de9a816eb31801f391792d208b1b56e1155c23d7b2ba80";
    const c = switchCalls(POOL, "0x68b5f8e8eb23a42ad290800f229f09b1bcc8d43537dd27a127769ffa13b59f1", TO, E18);
    expect(c).toEqual([
      { contractAddress: POOL, entrypoint: "exit_delegation_pool_intent", calldata: ["0xde0b6b3a7640000"] },
      { contractAddress: POOL, entrypoint: "switch_delegation_pool", calldata: ["0x68b5f8e8eb23a42ad290800f229f09b1bcc8d43537dd27a127769ffa13b59f1", TO, "0xde0b6b3a7640000"] },
    ]);
    expect(() => switchCalls(POOL, ME, POOL, E18)).toThrow(/another/);
  });
  it("STRK rate from epoch rewards (mainnet reads of Dec 11, 2026), after commission, and share-price growth", () => {
    const apr = strkAprFrom(["0x313850d167f4b0f43a5", "0x10681af077fc3afc136"], ["0xe10", "0x859", "0x126d342", "0x3aab", "0x863", "0xe10"], ["0x5b2d85054a078744b50766e"])!;
    expect(apr).toBeCloseTo(0.0722, 4);
    expect(aprAfterCommission(apr, 1000)).toBeCloseTo(0.065, 3);
    expect(rateText(apr)).toBe("7.2%");
    expect(strkAprFrom(["0x1"], ["0x0"], ["0x1"])).toBeNull();
    // xSTRK convert_to_assets(1e18) one week apart on mainnet: about 6.4% a year.
    expect(apyFromRates(0x109affaf0a431c00n, 0x10a03001a0efe0afn, 617_060)).toBeCloseTo(0.064, 2);
    expect(apyFromRates(0n, 1n, 1e6)).toBeNull();
  });
});
