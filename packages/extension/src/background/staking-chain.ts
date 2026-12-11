/**
 * Staking reads and transaction preparation (service worker only). Everything is read on chain
 * through the RPC providers in Settings; no staking API, no key. Transactions are built from
 * staking.ts and go through the same prepareInvoke -> review -> send path as a transfer; the
 * simulated token movements must match what the user asked for or nothing is signed.
 *
 * Reads use JSON-RPC batches (one HTTP request carries up to BATCH calls) and start each batch
 * with starknet_chainId, so a provider on another network is never believed.
 */
import { hash } from "starknet";
import type { Call } from "starknet";
import * as store from "./store.js";
import * as wallet from "./wallet.js";
import { CHAIN_ID, IS_MAINNET } from "../shared/types.js";
import type { FeeQuote } from "../shared/types.js";
import { formatUnits, parseUnits, shortAddr } from "../shared/format.js";
import { SNAPSHOT_BLOCK, SNAPSHOT_POOLS, SNAPSHOT_STAKERS } from "./staking-snapshot.js";
import {
  ENDUR_VAULTS, EXIT_WAIT_FALLBACK_S, PRAGMA, PRAGMA_BTC_USD, STAKING_CONTRACT, STAKING_TOKEN_ORDER,
  apyFromRates, assertFelts, assertStakingEffects, cancelExitCall, claimRewardsCall, delegateCalls, exitActionCall, exitIntentCall, hex,
  liquidClaimCall, liquidDepositCalls, liquidRedeemCall, parsePoolMember, parsePoolMemberV0, parseStakerInfo, parseStakerPoolInfo, parseStakingParams,
  parseTokenStates, parseWithdrawRequest, sameAddr, strkAprFrom, switchCalls, tokenByAddress, tokenById, u256At, vaultById, waitText,
  type LiquidView, type PlainCall, type PoolMember, type PositionView, type StakeTokenId, type StakingAction, type StakingMax, type StakingOverview,
  type ValidatorView, type VaultId, type WithdrawalView, type WithdrawalsView,
} from "./staking.js";

const BATCH = 100;
const sel = (name: string) => hash.getSelectorFromName(name);
const SEL = {
  stakerPoolInfo: sel("staker_pool_info"), stakerInfo: sel("get_staker_info_v1"), member: sel("get_pool_member_info_v1"),
  params: sel("contract_parameters_v1"), tokens: sel("get_tokens"), paused: sel("is_paused"), balance: sel("balance_of"),
  toAssets: sel("convert_to_assets"), median: sel("get_data_median"), request: sel("get_request_info"), ownerOf: sel("owner_of"),
  memberV0: sel("get_pool_member_info"), epochRewards: sel("calculate_current_epoch_rewards"), epochInfo: sel("get_epoch_info"),
  totalForToken: sel("get_total_stake_for_token"),
};
/**
 * The staking contract's reward supplier (contract_parameters_v1 field 4, read Dec 11, 2026). Its
 * epoch rewards give the yearly rate; the live parameter is compared before the rate is shown.
 */
const REWARD_SUPPLIER = "0x9035556d1ee136e7722ae4e78f92828553a45eed3bc9b2aba90788ec2ca112";
/**
 * Pools of the first (v0) pool class 0x72ddc6cc…6516: they answer get_pool_member_info, not
 * get_pool_member_info_v1 (class ABI read on chain). Every other pool is tried with _v1 first; a
 * pool that refuses one entry point is asked with the other, so an upgrade on either side is fine.
 */
const LEGACY_POOLS = new Set([
  "0xf22f71d97edee5144b75dbff509e0e189d46806beeab500d3a511b75c020e9", "0x230c938d5f0d3726ee5cd0d94f1eafd460a465b3baf33e783fe6153fb3e5185",
  "0x53a71ab74c691c96de911da76c10d17f8480d75227cf70508137c8ee5c488d4", "0x9882fbd2c4b013f62f281ab227ddcb66331e4a43b090eef3421a88ad346e7f",
  "0x5523cdaddf65ec141277b3a2504914c8875aaa38af6a101190eb62c33f03904", "0x7558d4acdee7f0841f393fa7d17eba4064da152dbe8db7120e07a85334043c5",
  "0x38647babad464dd0224202a062e71fe3a49fc45bc16a4e14828853cae7bc537",
].map((a) => hex(a)));
const NEW_POOL_KEY = sel("NewDelegationPool");
const TRANSFER_KEY = sel("Transfer");
const BLOCKS_PER_DAY = 52_000; // ~1.66 s blocks (epoch: 2,147 blocks per 3,600 s on Dec 11, 2026)
const E18 = 10n ** 18n;

interface Req { to: string; selector: string; calldata: string[] }

export function assertMainnet() {
  if (!IS_MAINNET) throw new Error("Staking is available on Starknet mainnet.");
}

async function post(url: string, body: unknown): Promise<any> {
  const r = await fetch(url, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(body),
    credentials: "omit",
    referrerPolicy: "no-referrer",
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`RPC ${r.status}`);
  return r.json();
}

/** A public node said "slow down" (HTTP 429, or rate-limit errors inside a 200 batch). */
class RateLimited extends Error {}
const RATE_LIMIT = /rate limit|too many requests|429/i;

/** One batch on one provider: chain id first, then the calls. Item errors (a contract that reverts) become null. */
async function batchOn(url: string, reqs: Req[]): Promise<(string[] | null)[]> {
  const body = [
    { jsonrpc: "2.0", id: 0, method: "starknet_chainId", params: [] },
    ...reqs.map((q, i) => ({ jsonrpc: "2.0", id: i + 1, method: "starknet_call", params: [{ contract_address: q.to, entry_point_selector: q.selector, calldata: q.calldata }, "latest"] })),
  ];
  let out: any;
  try { out = await post(url, body); } catch (e) { throw RATE_LIMIT.test(String((e as Error)?.message)) ? new RateLimited("rate limited") : e; }
  if (!Array.isArray(out)) throw RATE_LIMIT.test(JSON.stringify(out ?? "")) ? new RateLimited("rate limited") : new Error("RPC batch refused");
  const byId = new Map<number, any>(out.map((x: any) => [Number(x?.id), x]));
  // Never take a partly throttled batch: a throttled call would look like "no position".
  if (out.some((x: any) => x?.error && RATE_LIMIT.test(String(x.error.message ?? "")))) throw new RateLimited("rate limited");
  const chain = byId.get(0)?.result;
  if (typeof chain !== "string" || !sameAddr(chain, CHAIN_ID)) throw new Error("RPC is on another network");
  return reqs.map((_, i) => {
    const x = byId.get(i + 1);
    return x && Array.isArray(x.result) && !x.error ? (x.result as string[]) : null;
  });
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * All calls, BATCH at a time and one batch at a time (public nodes throttle parallel batches),
 * each batch failing over across providers, with short waits when a node asks to slow down.
 */
export async function readMany(reqs: Req[]): Promise<(string[] | null)[]> {
  const { rpcUrls } = await store.getSettings();
  const out: (string[] | null)[] = [];
  for (let i = 0; i < reqs.length; i += BATCH) {
    const chunk = reqs.slice(i, i + BATCH);
    let got: (string[] | null)[] | null = null;
    let last: unknown;
    for (const url of rpcUrls) {
      for (let attempt = 0; attempt < 3 && !got; attempt++) {
        try { got = await batchOn(url, chunk); } catch (e) {
          last = e;
          if (!(e instanceof RateLimited)) break;
          await pause(900 * (attempt + 1));
        }
      }
      if (got) break;
    }
    if (!got) throw new Error(`Could not read staking data from the RPC providers (${(last as Error)?.message ?? "no answer"}). Try again.`);
    out.push(...got);
  }
  return out;
}

async function readOne(req: Req, what: string): Promise<string[]> {
  const [r] = await readMany([req]);
  if (!r) throw new Error(`Could not read ${what}. Try again.`);
  return r;
}

async function rpcCall(method: string, params: unknown): Promise<any> {
  const { rpcUrls } = await store.getSettings();
  let last: unknown;
  for (const url of rpcUrls) {
    try {
      const [chain, res] = await post(url, [{ jsonrpc: "2.0", id: 0, method: "starknet_chainId", params: [] }, { jsonrpc: "2.0", id: 1, method, params }]).then((a: any[]) => [a.find((x) => x.id === 0), a.find((x) => x.id === 1)]);
      if (!sameAddr(chain?.result, CHAIN_ID)) throw new Error("RPC is on another network");
      if (res?.error) throw new Error(String(res.error.message ?? "RPC error"));
      return res.result;
    } catch (e) { last = e; }
  }
  throw last ?? new Error("no RPC answered");
}

// ---------------------------------------------------------------- known pools

interface KnownPool { pool: string; staker: string; token: StakeTokenId }
interface ScanState { block: number; pools: [string, string, string][] }
const SCAN_KEY = "stakingPools";
const SCAN_WINDOW = 250_000;
const SCAN_WINDOWS_PER_CALL = 8;

/** Pools opened after the snapshot, from the staking contract's NewDelegationPool events. Resumes where it stopped. */
async function discoverPools(): Promise<ScanState> {
  const saved = ((await chrome.storage.local.get(SCAN_KEY))[SCAN_KEY] as ScanState | undefined) ?? { block: SNAPSHOT_BLOCK, pools: [] };
  const state: ScanState = { block: Math.max(saved.block, SNAPSHOT_BLOCK), pools: [...saved.pools] };
  let head: number;
  try { head = Number(await rpcCall("starknet_blockNumber", [])); } catch { return state; }
  for (let w = 0; w < SCAN_WINDOWS_PER_CALL && state.block < head; w++) {
    const from = state.block + 1;
    const to = Math.min(head, from + SCAN_WINDOW - 1);
    try {
      let token: string | undefined;
      let pages = 0;
      do {
        const r = await rpcCall("starknet_getEvents", { filter: { from_block: { block_number: from }, to_block: { block_number: to }, address: STAKING_CONTRACT, keys: [[NEW_POOL_KEY]], chunk_size: 1000, ...(token ? { continuation_token: token } : {}) } });
        for (const e of r?.events ?? []) {
          const k: string[] = e.keys ?? [];
          if (k.length < 3 || !sameAddr(e.from_address, STAKING_CONTRACT)) continue;
          const tok = k.length > 3 ? k[3]! : tokenById("STRK").address;
          if (!tokenByAddress(tok)) continue; // a token this wallet does not know yet
          if (!state.pools.some((p) => sameAddr(p[0], k[2]!))) state.pools.push([hex(k[2]!), hex(k[1]!), hex(tok)]);
        }
        token = r?.continuation_token;
      } while (token && ++pages < 40);
      if (token) break; // too many pages: try this window again next time
      state.block = to;
    } catch { break; }
  }
  await chrome.storage.local.set({ [SCAN_KEY]: state });
  return state;
}

/** Every known pool, and the block up to which pool discovery is complete. */
async function knownPoolsCovered(): Promise<{ list: KnownPool[]; coveredTo: number }> {
  const extra = await discoverPools();
  const list: KnownPool[] = SNAPSHOT_POOLS.map(([pool, s, t]) => ({ pool, staker: SNAPSHOT_STAKERS[s]!, token: STAKING_TOKEN_ORDER[t]!.id }));
  for (const [pool, staker, token] of extra.pools) {
    if (!list.some((p) => sameAddr(p.pool, pool))) list.push({ pool, staker, token: tokenByAddress(token)!.id });
  }
  return { list, coveredTo: extra.block };
}
const knownPools = async () => (await knownPoolsCovered()).list;

async function poolEntry(pool: string): Promise<KnownPool> {
  const p = (await knownPools()).find((x) => sameAddr(x.pool, pool));
  if (!p) throw new Error("This is not a delegation pool of the Starknet staking contract.");
  return p;
}

// ---------------------------------------------------------------- validators

/**
 * `exists` is true or false only when the chain answered that; null when the read failed or
 * could not be parsed. Nothing is ever called "gone" on a null.
 */
interface StakerState { staker: string; exists: boolean | null; exiting: boolean; unstakeTime: number | null; commission: number | null; ownStake: bigint; pools: { pool: string; token: string; amount: bigint }[] }

async function readStakers(stakers: string[]): Promise<Map<string, StakerState>> {
  const reqs: Req[] = stakers.flatMap((s) => [
    { to: STAKING_CONTRACT, selector: SEL.stakerInfo, calldata: [s] },
    { to: STAKING_CONTRACT, selector: SEL.stakerPoolInfo, calldata: [s] },
  ]);
  const res = await readMany(reqs);
  const out = new Map<string, StakerState>();
  stakers.forEach((s, i) => {
    const infoRaw = res[2 * i], poolRaw = res[2 * i + 1];
    let info: ReturnType<typeof parseStakerInfo> | undefined, pools = null;
    try { info = infoRaw ? parseStakerInfo(infoRaw) : undefined; } catch { info = undefined; }
    try { pools = poolRaw ? parseStakerPoolInfo(poolRaw) : null; } catch { pools = null; }
    out.set(hex(s), {
      staker: hex(s),
      exists: info === undefined ? null : info !== null,
      exiting: !!info && info.unstakeTime !== null,
      unstakeTime: info?.unstakeTime ?? null,
      commission: pools?.commission ?? null,
      ownStake: info?.amountOwn ?? 0n,
      pools: pools?.pools ?? [],
    });
  });
  return out;
}

let validatorCache: { at: number; list: ValidatorView[] } | null = null;
const VALIDATOR_TTL = 5 * 60_000;

/** Validators taking delegations now (not leaving), biggest STRK pool first. */
export async function validators(): Promise<ValidatorView[]> {
  assertMainnet();
  if (validatorCache && Date.now() - validatorCache.at < VALIDATOR_TTL) return validatorCache.list;
  const pools = await knownPools();
  const stakers = [...new Set(pools.map((p) => hex(p.staker)))];
  const [states, apr] = await Promise.all([readStakers(stakers), strkApr().catch(() => null)]);
  const list: ValidatorView[] = [];
  for (const st of states.values()) {
    if (st.exists !== true || st.exiting || !st.pools.length) continue;
    const ps = st.pools.flatMap((p) => {
      const t = tokenByAddress(p.token);
      return t ? [{ pool: p.pool, token: t.id, amount: p.amount.toString() }] : [];
    });
    if (ps.length) list.push({ staker: st.staker, commission: st.commission, ownStake: st.ownStake.toString(), pools: ps, strkApr: apr });
  }
  const strkIn = (v: ValidatorView) => BigInt(v.pools.find((p) => p.token === "STRK")?.amount ?? "0") + BigInt(v.ownStake);
  list.sort((a, b) => (strkIn(b) > strkIn(a) ? 1 : strkIn(b) < strkIn(a) ? -1 : 0));
  validatorCache = { at: Date.now(), list };
  return list;
}

// ---------------------------------------------------------------- the account's positions

const overviewCache = new Map<string, StakingOverview>();
const OVERVIEW_TTL = 30_000;
const SAVED_KEY = "stakingOverviews";

function stateFrom(params: string[] | null, tokens: string[] | null, paused: string[] | null): { exitWaitS: number; paused: boolean; open: StakeTokenId[]; rewardSupplier: string } {
  if (!params || !tokens || !paused) throw new Error("Could not read the staking contract. Try again.");
  const states = parseTokenStates(tokens);
  const open = STAKING_TOKEN_ORDER.filter((t) => [...states].some(([a, on]) => on && sameAddr(a, t.address))).map((t) => t.id);
  const p = parseStakingParams(params);
  return { exitWaitS: p.exitWaitS || EXIT_WAIT_FALLBACK_S, paused: paused[0] !== "0x0", open, rewardSupplier: p.rewardSupplier };
}

const STATE_REQS: Req[] = [
  { to: STAKING_CONTRACT, selector: SEL.params, calldata: [] },
  { to: STAKING_CONTRACT, selector: SEL.tokens, calldata: [] },
  { to: STAKING_CONTRACT, selector: SEL.paused, calldata: [] },
];
const APR_REQS: Req[] = [
  { to: REWARD_SUPPLIER, selector: SEL.epochRewards, calldata: [] },
  { to: STAKING_CONTRACT, selector: SEL.epochInfo, calldata: [] },
  { to: STAKING_CONTRACT, selector: SEL.totalForToken, calldata: [tokenById("STRK").address] },
];

async function stakingState() {
  const [params, tokens, paused] = await readMany(STATE_REQS);
  return stateFrom(params ?? null, tokens ?? null, paused ?? null);
}

let aprCache: { at: number; v: number | null } | null = null;
const APR_TTL = 10 * 60_000;
function aprFrom(rewardSupplier: string, r: (string[] | null)[]): number | null {
  if (!sameAddr(rewardSupplier, REWARD_SUPPLIER) || !r[0] || !r[1] || !r[2]) return null;
  return strkAprFrom(r[0], r[1], r[2]);
}
/** Network STRK staking rate (before commission), cached for a few minutes. */
async function strkApr(): Promise<number | null> {
  if (aprCache && Date.now() - aprCache.at < APR_TTL) return aprCache.v;
  const r = await readMany([STATE_REQS[0]!, ...APR_REQS]);
  const v = r[0] ? aprFrom(parseStakingParams(r[0]).rewardSupplier, r.slice(1)) : null;
  aprCache = { at: Date.now(), v };
  return v;
}

let apyCache: { at: number; v: number | null } | null = null;
const APY_TTL = 6 * 3_600_000;
/** xSTRK's yearly growth from its share price now and a week ago (historical starknet_call). */
async function xstrkApy(head: number): Promise<number | null> {
  if (apyCache && Date.now() - apyCache.at < APY_TTL) return apyCache.v;
  const v = vaultById("xSTRK")!;
  const past = Math.max(0, head - 7 * BLOCKS_PER_DAY);
  const rate = (block: unknown) => rpcCall("starknet_call", [{ contract_address: v.lst, entry_point_selector: SEL.toAssets, calldata: [hex(E18), "0x0"] }, block]);
  const time = (n: number) => rpcCall("starknet_getBlockWithTxHashes", [{ block_number: n }]).then((b: any) => Number(b?.timestamp));
  const [now, then, tNow, tThen] = await Promise.all([rate({ block_number: head }), rate({ block_number: past }), time(head), time(past)]);
  const apy = apyFromRates(u256At(then, 0), u256At(now, 0), tNow - tThen);
  apyCache = { at: Date.now(), v: apy };
  return apy;
}

/** BTC/USD from Pragma (in the main batch); STRK from the wallet's price reader. */
function btcPrice(r: string[] | null): number | undefined {
  if (!r) return undefined;
  try {
    const v = Number(BigInt(r[0]!)) / 10 ** Number(BigInt(r[1]!));
    return Number.isFinite(v) && v > 0 ? v : undefined;
  } catch { return undefined; }
}

type MemberRead = PoolMember | null | undefined;

/**
 * Membership of `me` in each pool: a member, null (the pool says "not a member"), or undefined
 * (no answer: unknown). Legacy pools are asked with the v0 entry point first, every other pool
 * with _v1; a refusal is asked again with the other one.
 */
async function readMembers(pools: string[], me: string): Promise<MemberRead[]> {
  const legacy = (p: string) => LEGACY_POOLS.has(hex(p));
  const ask = (p: string, v0: boolean): Req => ({ to: p, selector: v0 ? SEL.memberV0 : SEL.member, calldata: [me] });
  const parse = (r: string[], v0: boolean): MemberRead => { try { return v0 ? parsePoolMemberV0(r) : parsePoolMember(r); } catch { return undefined; } };
  const first = await readMany(pools.map((p) => ask(p, legacy(p))));
  const out: MemberRead[] = first.map((r, k) => (r ? parse(r, legacy(pools[k]!)) : undefined));
  const again = first.flatMap((r, k) => (r ? [] : [k]));
  if (again.length) {
    const second = await readMany(again.map((k) => ask(pools[k]!, !legacy(pools[k]!))));
    again.forEach((k, j) => { const r = second[j]; if (r) out[k] = parse(r, !legacy(pools[k]!)); });
  }
  return out;
}

/**
 * Where the membership scan of an account stands. `block`: events are read up to here (never past
 * what pool discovery covers, so no member event of a pool not yet known is skipped). `retry`:
 * pools whose first read did not answer; they are asked again on every look until they do.
 */
interface MemberScan { address: string; block: number; pools: string[]; retry?: string[] }
const MEMBER_KEY = "stakingMembers";
const NEW_MEMBER_KEY = sel("NewPoolMember");
const MEMBER_CHANGED_KEY = sel("PoolMemberBalanceChanged");
/** More than this many blocks behind the head (~30 min) and the list may miss a new position. */
const SCAN_LAG_OK = 1_000;

async function loadScans(): Promise<Record<string, MemberScan>> {
  return ((await chrome.storage.local.get(MEMBER_KEY))[MEMBER_KEY] as Record<string, MemberScan> | undefined) ?? {};
}
async function saveMemberScan(accountId: string, scan: MemberScan | null) {
  const all = await loadScans();
  if (scan) all[accountId] = scan; else delete all[accountId];
  await chrome.storage.local.set({ [MEMBER_KEY]: all });
}

/**
 * Pools this account is (or was) a member of. The first look asks every known pool (about 720
 * reads, once per account); after that, only new NewPoolMember / PoolMemberBalanceChanged events
 * that name the account are read, from where the last look stopped. Progress is saved only as far
 * as it is complete: a window that failed is read again next time, a pool that did not answer
 * stays on the retry list.
 */
async function memberPools(accountId: string, me: string): Promise<{ pools: KnownPool[]; incomplete: boolean }> {
  const [{ list: pools, coveredTo }, head, all] = await Promise.all([
    knownPoolsCovered(), rpcCall("starknet_blockNumber", []).then(Number), loadScans(),
  ]);
  const upTo = Math.min(head, coveredTo);
  let scan = all[accountId];
  if (!scan || !sameAddr(scan.address, me)) {
    const res = await readMembers(pools.map((p) => p.pool), me);
    const found: string[] = [], retry: string[] = [];
    res.forEach((m, k) => { if (m === undefined) retry.push(hex(pools[k]!.pool)); else if (m) found.push(hex(pools[k]!.pool)); });
    // Events after discovery's coverage are read on a later look, once their pools are known.
    scan = { address: me, block: upTo, pools: found, retry };
  } else {
    scan = { ...scan, pools: [...scan.pools], retry: [...(scan.retry ?? [])] };
    if (scan.retry!.length) {
      const res = await readMembers(scan.retry!, me);
      const still: string[] = [];
      res.forEach((m, k) => {
        const p = scan!.retry![k]!;
        if (m === undefined) still.push(p);
        else if (m && !scan!.pools.some((x) => sameAddr(x, p))) scan!.pools.push(hex(p));
      });
      scan.retry = still;
    }
    for (let w = 0; w < 8 && scan.block < upTo; w++) {
      const from = scan.block + 1;
      const to = Math.min(upTo, from + 300_000 - 1);
      let token: string | undefined;
      let pages = 0;
      const seen: string[] = [];
      try {
        do {
          const r = await rpcCall("starknet_getEvents", { filter: { from_block: { block_number: from }, to_block: { block_number: to }, keys: [[NEW_MEMBER_KEY, MEMBER_CHANGED_KEY], [me]], chunk_size: 1000, ...(token ? { continuation_token: token } : {}) } });
          for (const e of r?.events ?? []) {
            const p = pools.find((x) => sameAddr(x.pool, e.from_address));
            if (p) seen.push(hex(p.pool)); // other contracts with same-named events are not pools
          }
          token = r?.continuation_token;
        } while (token && ++pages < 40);
      } catch { break; }
      if (token) break; // too many pages: this window again next time
      for (const p of seen) if (!scan.pools.some((x) => sameAddr(x, p))) scan.pools.push(p);
      scan.block = to;
    }
  }
  await saveMemberScan(accountId, scan);
  const incomplete = !!scan.retry?.length || scan.block < head - SCAN_LAG_OK;
  return { pools: pools.filter((p) => scan!.pools.some((x) => sameAddr(x, p.pool))), incomplete };
}

/** Remember a pool right after a stake is prepared, so it shows before the event scan sees it. */
async function rememberMemberPool(accountId: string, me: string, pool: string) {
  const scan = (await loadScans())[accountId];
  if (scan && sameAddr(scan.address, me) && !scan.pools.some((x) => sameAddr(x, pool))) {
    scan.pools.push(hex(pool));
    await saveMemberScan(accountId, scan);
  }
}

/** The last overview of an account (public chain data only), shown at once while a fresh one loads. */
export async function savedOverview(accountId: string): Promise<StakingOverview | null> {
  if (!IS_MAINNET) return null;
  const acc = await wallet.getAccount(accountId);
  const all = ((await chrome.storage.local.get(SAVED_KEY))[SAVED_KEY] as Record<string, { address: string; view: StakingOverview }> | undefined) ?? {};
  const hit = all[accountId];
  return hit && sameAddr(hit.address, acc.address) ? hit.view : null;
}
async function saveOverview(accountId: string, address: string, view: StakingOverview | null) {
  const all = ((await chrome.storage.local.get(SAVED_KEY))[SAVED_KEY] as Record<string, { address: string; view: StakingOverview }> | undefined) ?? {};
  if (view) all[accountId] = { address, view }; else delete all[accountId];
  await chrome.storage.local.set({ [SAVED_KEY]: all });
}

export async function overview(accountId: string, fresh = false): Promise<StakingOverview> {
  assertMainnet();
  const acc = await wallet.getAccount(accountId);
  const me = hex(acc.address);
  const hit = overviewCache.get(me);
  if (!fresh && hit && Date.now() - hit.at < OVERVIEW_TTL) return hit;

  const vaults = ENDUR_VAULTS;
  const balanceTokens = [...STAKING_TOKEN_ORDER.map((t) => ({ id: t.id as StakeTokenId | VaultId, address: t.address })), ...vaults.map((v) => ({ id: v.id as StakeTokenId | VaultId, address: v.lst }))];
  // One batch for everything that does not depend on the account's pools, alongside the pool scan
  // and the STRK price; then one round for the positions and their validators.
  const reqs: Req[] = [
    ...STATE_REQS, ...APR_REQS,
    { to: PRAGMA, selector: SEL.median, calldata: ["0x0", PRAGMA_BTC_USD] },
    ...balanceTokens.map((t) => ({ to: t.address, selector: SEL.balance, calldata: [me] })),
    ...vaults.map((v) => ({ to: v.lst, selector: SEL.toAssets, calldata: [hex(E18), "0x0"] })),
    ...vaults.map((v) => ({ to: v.lst, selector: SEL.paused, calldata: [] })),
  ];
  const head = rpcCall("starknet_blockNumber", []).then(Number);
  head.catch(() => {});
  const [scan, res, usd, apy] = await Promise.all([
    memberPools(accountId, me),
    readMany(reqs),
    wallet.usdPrices().catch(() => null),
    head.then((h) => xstrkApy(h)).catch(() => null),
  ]);
  let i = 0;
  const stateRaw = res.slice(i, (i += STATE_REQS.length));
  const aprRaw = res.slice(i, (i += APR_REQS.length));
  const btcRaw = res[i++] ?? null;
  const balRaw = res.slice(i, (i += balanceTokens.length));
  const rateRaw = res.slice(i, (i += vaults.length));
  const pausedRaw = res.slice(i, (i += vaults.length));
  const { rewardSupplier, ...st } = stateFrom(stateRaw[0] ?? null, stateRaw[1] ?? null, stateRaw[2] ?? null);
  const apr = aprFrom(rewardSupplier, aprRaw);
  aprCache = { at: Date.now(), v: apr };

  const pools = scan.pools;
  const [members, states] = await Promise.all([
    pools.length ? readMembers(pools.map((p) => p.pool), me) : Promise.resolve([] as MemberRead[]),
    pools.length ? readStakers([...new Set(pools.map((p) => hex(p.staker)))]) : Promise.resolve(new Map<string, StakerState>()),
  ]);
  let unread = 0;
  const positions: PositionView[] = [];
  members.forEach((m, k) => {
    if (m === undefined) { unread++; return; } // never shown as empty: counted and said
    if (!m || (m.amount === 0n && m.unclaimed === 0n && m.unpoolAmount === 0n)) return;
    const p = pools[k]!;
    const s = states.get(hex(p.staker));
    positions.push({
      pool: hex(p.pool), staker: hex(p.staker), token: p.token,
      amount: m.amount.toString(), unclaimed: m.unclaimed.toString(), unpoolAmount: m.unpoolAmount.toString(), unpoolTime: m.unpoolTime,
      commission: m.commission, rewardAddress: m.rewardAddress,
      validatorGone: s?.exists === false, validatorExiting: s?.exists === true && s.exiting,
      validatorUnknown: !s || s.exists === null, validatorExitTime: s?.unstakeTime ?? null,
    });
  });

  const balances: StakingOverview["balances"] = {};
  balanceTokens.forEach((t, k) => {
    const r = balRaw[k];
    let ok = false;
    if (r) { try { balances[t.id] = u256At(r, 0).toString(); ok = true; } catch { /* counted below */ } }
    if (!ok && vaults.some((v) => v.id === t.id)) unread++; // vault shares are positions too
  });
  const liquid: LiquidView[] = vaults.map((v, k) => {
    let rate = 0n;
    try { rate = rateRaw[k] ? u256At(rateRaw[k]!, 0) : 0n; } catch { rate = 0n; }
    const shares = BigInt(balances[v.id] ?? "0");
    const pr = pausedRaw[k];
    return {
      vault: v.id, shares: shares.toString(), assets: ((shares * rate) / E18).toString(), rate: rate.toString(),
      paused: pr && pr.length ? pr[0] !== "0x0" : null,
      ...(v.id === "xSTRK" ? { apy } : {}),
    };
  });

  const prices: StakingOverview["prices"] = {};
  if (usd) prices.STRK = Number(usd.STRK.price) / 10 ** usd.STRK.decimals;
  const btc = btcPrice(btcRaw);
  if (btc) prices.BTC = btc;

  const view: StakingOverview = { ...st, positions, liquid, balances, prices, strkApr: apr, unread, scanIncomplete: scan.incomplete, at: Date.now() };
  overviewCache.set(me, view);
  await saveOverview(accountId, me, view).catch(() => {});
  return view;
}

/** Start the account's pool and withdrawal scans over (the Rescan button), then read again. */
export async function rescan(accountId: string): Promise<StakingOverview> {
  assertMainnet();
  await saveMemberScan(accountId, null);
  const all = ((await chrome.storage.local.get(WD_KEY))[WD_KEY] as Record<string, WithdrawScan> | undefined) ?? {};
  delete all[accountId];
  await chrome.storage.local.set({ [WD_KEY]: all });
  return overview(accountId, true);
}

// ---------------------------------------------------------------- Endur withdraw requests

interface WithdrawScan { address: string; block: number; ids: [VaultId, string][] }
const WD_KEY = "stakingWithdrawals";
const WD_LOOKBACK_DAYS = 21;

/** Withdraw request NFTs minted to the account (Endur queues), found by event scan, then read on chain. */
export async function withdrawals(accountId: string): Promise<WithdrawalsView> {
  assertMainnet();
  const acc = await wallet.getAccount(accountId);
  const me = hex(acc.address);
  const all = ((await chrome.storage.local.get(WD_KEY))[WD_KEY] as Record<string, WithdrawScan> | undefined) ?? {};
  const head = Number(await rpcCall("starknet_blockNumber", []));
  let scan = all[accountId];
  if (!scan || !sameAddr(scan.address, me)) scan = { address: me, block: Math.max(0, head - WD_LOOKBACK_DAYS * BLOCKS_PER_DAY), ids: [] };
  for (let w = 0; w < 8 && scan.block < head; w++) {
    const from = scan.block + 1;
    const to = Math.min(head, from + 300_000 - 1);
    let token: string | undefined;
    let pages = 0;
    const seen: [VaultId, string][] = [];
    try {
      do {
        // Mints only (from = 0) to this account; the queue contracts are matched below.
        const r = await rpcCall("starknet_getEvents", { filter: { from_block: { block_number: from }, to_block: { block_number: to }, keys: [[TRANSFER_KEY], ["0x0"], [me]], chunk_size: 1000, ...(token ? { continuation_token: token } : {}) } });
        for (const e of r?.events ?? []) {
          const v = ENDUR_VAULTS.find((x) => sameAddr(x.queue, e.from_address));
          const k: string[] = e.keys ?? [];
          if (!v || k.length < 5) continue;
          seen.push([v.id, (BigInt(k[3]!) + (BigInt(k[4]!) << 128n)).toString()]);
        }
        token = r?.continuation_token;
      } while (token && ++pages < 40);
    } catch { break; }
    if (token) break;
    for (const [v, id] of seen) if (!scan.ids.some(([vv, ii]) => vv === v && ii === id)) scan.ids.push([v, id]);
    scan.block = to;
  }
  all[accountId] = scan;
  await chrome.storage.local.set({ [WD_KEY]: all });
  const incomplete = scan.block < head - SCAN_LAG_OK;
  if (!scan.ids.length) return { items: [], unread: 0, incomplete };
  const res = await readMany(scan.ids.flatMap(([v, id]) => {
    const q = vaultById(v)!.queue;
    return [{ to: q, selector: SEL.request, calldata: [hex(id)] }, { to: q, selector: SEL.ownerOf, calldata: [hex(id), "0x0"] }];
  }));
  const out: WithdrawalView[] = [];
  let unread = 0;
  scan.ids.forEach(([v, id], k) => {
    const r = res[2 * k], owner = res[2 * k + 1];
    if (!r) { unread++; return; }
    try {
      const w = parseWithdrawRequest(r);
      // Moved to someone else (the NFT is transferable): not this account's any more.
      if (!w.claimed && owner && !sameAddr(owner[0]!, me)) return;
      out.push({ vault: v, id, assets: w.assets.toString(), claimed: w.claimed, requestedAt: w.timestamp, claimableAt: w.claimTime });
    } catch { unread++; }
  });
  // Paid-out requests older than a week are history, not something to watch.
  const now = Date.now() / 1000;
  return { items: out.filter((w) => !w.claimed || now - w.requestedAt < 7 * 86_400).sort((a, b) => b.requestedAt - a.requestedAt), unread, incomplete };
}

// ---------------------------------------------------------------- preparing a transaction

export type Invoke = (calls: Call[]) => Promise<FeeQuote>;
/**
 * `target`: the pool or vault the action touches (the popup marks that card pending).
 * `releaseAt`: for an unstake, when the amount is expected to be withdrawable (unix seconds).
 */
export interface StakingQuote extends FeeQuote { historyLabel: string; target: string; releaseAt?: number }

const amountOf = (s: string, what = "an amount"): bigint => {
  let v: bigint;
  try { v = BigInt(s); } catch { throw new Error(`Enter ${what}.`); }
  if (v <= 0n) throw new Error(`Enter ${what}.`);
  return v;
};
const fmt = (v: bigint, id: StakeTokenId | VaultId) => {
  const t = STAKING_TOKEN_ORDER.find((x) => x.id === id);
  const d = t ? t.decimals : vaultById(id)!.decimals;
  return `${formatUnits(v, d, d === 8 ? 6 : 4)} ${t ? t.symbol : vaultById(id)!.symbol}`;
};

async function member(pool: string, who: string): Promise<PoolMember | null> {
  const [m] = await readMembers([pool], who);
  if (m === undefined) throw new Error("Could not read your position in this pool. Try again.");
  return m;
}

/** Expected withdraw time after an exit intent now: at once when the validator left. */
function releaseTime(s: StakerState | undefined, exitWaitS: number): number {
  const now = Math.floor(Date.now() / 1000);
  if (s?.exists === false) return now;
  if (s?.exiting && s.unstakeTime !== null) return Math.max(now, Math.min(s.unstakeTime, now + exitWaitS));
  return now + exitWaitS;
}

/** The fee-limit message for a STRK stake that leaves too little for the fee. */
function feeRefusal(balance: bigint, maxFee: bigint): string {
  const reserve = (maxFee * 11n) / 10n;
  const most = balance > reserve ? balance - reserve : 0n;
  return most > 0n
    ? `Keep some STRK for the network fee (its limit is ${formatUnits(maxFee, 18, 4)} STRK). The most you can stake now is ${formatUnits(most, 18, 4)} STRK.`
    : `Keep about ${formatUnits(reserve, 18, 4)} STRK for fees: there is not enough STRK to stake after the network fee limit.`;
}

/**
 * Most that can be staked with a validator or deposited in an Endur vault. Other tokens: the
 * balance. STRK: the calls are simulated with a small probe amount, like wallet.maxSendable, and
 * the fee limit plus 10% stays behind (a hybrid account's limit is well above 1 STRK).
 */
export async function maxStake(accountId: string, target: { pool?: string; vault?: string }, invoke: Invoke): Promise<StakingMax> {
  assertMainnet();
  const acc = await wallet.getAccount(accountId);
  const me = hex(acc.address);
  let tokenAddr: string, isStrk: boolean, build: (amount: bigint) => PlainCall[];
  if (target?.vault) {
    const v = vaultById(String(target.vault));
    if (!v) throw new Error("Unknown liquid staking vault.");
    const t = tokenById(v.asset);
    tokenAddr = t.address; isStrk = t.id === "STRK";
    build = (a) => liquidDepositCalls(v, a, me);
  } else {
    const p = await poolEntry(String(target?.pool));
    const t = tokenById(p.token);
    tokenAddr = t.address; isStrk = t.id === "STRK";
    const existing = isStrk ? !!(await member(p.pool, me)) : false;
    build = (a) => delegateCalls({ pool: p.pool, token: t.address, amount: a, member: me, existing });
  }
  const balance = await balanceOf(tokenAddr, me);
  if (!isStrk) return { max: balance.toString(), balance: balance.toString(), feeReserve: "0" };
  if (balance === 0n) return { max: "0", balance: "0", feeReserve: "0" };
  const probe = balance < 10n ** 16n ? balance : 10n ** 16n;
  let q: FeeQuote;
  try {
    q = await invoke(build(probe).map((c) => ({ contractAddress: c.contractAddress, entrypoint: c.entrypoint, calldata: c.calldata })));
  } catch (e) {
    // The wallet refuses when the balance is below the fee limit itself: nothing can be staked.
    const m = /at least ([\d.]+) STRK/.exec(String((e as Error)?.message ?? e));
    if (m) {
      let need = 0n;
      try { need = parseUnits(m[1]!, 18); } catch { /* keep 0 */ }
      return { max: "0", balance: balance.toString(), feeReserve: ((need * 11n) / 10n).toString() };
    }
    throw e;
  }
  wallet.dropPrepared(q.prepId);
  const have = BigInt(q.balance);
  const reserve = (BigInt(q.maxFee) * 11n) / 10n;
  const max = have > reserve ? have - reserve : 0n;
  return { max: max.toString(), balance: have.toString(), feeReserve: reserve.toString() };
}
async function balanceOf(token: string, who: string): Promise<bigint> {
  return u256At(await readOne({ to: token, selector: SEL.balance, calldata: [who] }, "your balance"), 0);
}

/**
 * Builds the calls for one staking action, simulates them through `invoke` (the wallet's normal
 * prepareInvoke) and refuses unless the simulated token movements are exactly what was asked.
 */
export async function prepare(accountId: string, action: StakingAction, invoke: Invoke): Promise<StakingQuote> {
  assertMainnet();
  const acc = await wallet.getAccount(accountId);
  if (acc.status === "undeployed") throw new Error("Deploy this account before staking.");
  const me = hex(acc.address);
  let calls: PlainCall[];
  let expect: Parameters<typeof assertStakingEffects>[1];
  let label: string;
  let target = "";
  let strkOut = 0n;
  let releaseAt: number | undefined;
  let switchTo = "";

  switch (action?.kind) {
    case "delegate": {
      const amount = amountOf(action.amount);
      const p = await poolEntry(action.pool);
      const token = tokenById(p.token);
      const [st, states] = await Promise.all([stakingState(), readStakers([p.staker])]);
      const s = states.get(hex(p.staker));
      if (st.paused) throw new Error("Staking is paused by the protocol right now. Try again later.");
      if (!st.open.includes(token.id)) throw new Error(`The staking contract does not take new ${token.symbol} stake right now.`);
      if (!s || s.exists === null) throw new Error("Couldn't read this validator's status. Try again.");
      if (!s.exists) throw new Error("This validator has left. Choose another one.");
      if (s.exiting) throw new Error("This validator is leaving and takes no new stake. Choose another one.");
      if (!s.pools.some((x) => sameAddr(x.pool, p.pool))) throw new Error("This pool no longer belongs to the validator. Choose again.");
      const m = await member(p.pool, me);
      const bal = await balanceOf(token.address, me);
      if (amount > bal) throw new Error(`Amount is more than your ${token.symbol} balance.`);
      if (m && !sameAddr(m.rewardAddress, me)) throw new Error("Rewards for your position in this pool go to another address. Change it from the wallet that set it, or choose another validator.");
      calls = delegateCalls({ pool: p.pool, token: token.address, amount, member: me, existing: !!m });
      expect = { spend: { token: token.address, amount } };
      label = `Staked ${fmt(amount, token.id)} with ${shortAddr(hex(p.staker))}`;
      target = p.pool;
      if (token.id === "STRK") strkOut = amount;
      break;
    }
    case "claim": {
      if (!Array.isArray(action.pools) || !action.pools.length || action.pools.length > 12) throw new Error("Choose what to claim.");
      calls = [];
      let total = 0n;
      for (const pool of action.pools) {
        const p = await poolEntry(String(pool));
        const m = await member(p.pool, me);
        if (!m || m.unclaimed === 0n) continue;
        if (!sameAddr(m.rewardAddress, me)) throw new Error("Rewards for one of these positions go to another address, not this account.");
        calls.push(claimRewardsCall(p.pool, me));
        total += m.unclaimed;
        target ||= p.pool;
      }
      if (!calls.length) throw new Error("There are no rewards to claim yet.");
      expect = { receive: { token: tokenById("STRK").address, min: 1n } };
      label = `Claimed ${fmt(total, "STRK")} staking rewards`;
      break;
    }
    case "unstake": {
      const amount = amountOf(action.amount);
      const p = await poolEntry(action.pool);
      const m = await member(p.pool, me);
      if (!m) throw new Error("You have no stake in this pool.");
      if (amount > m.amount + m.unpoolAmount) throw new Error("Amount is more than your stake in this pool.");
      const [st, states] = await Promise.all([stakingState(), readStakers([p.staker])]);
      releaseAt = releaseTime(states.get(hex(p.staker)), st.exitWaitS);
      calls = [exitIntentCall(p.pool, amount)];
      expect = {};
      label = `Started unstaking ${fmt(amount, p.token)}`;
      target = p.pool;
      break;
    }
    case "switch": {
      // Out of one validator's pool and into another's, same token, in one transaction.
      const amount = amountOf(action.amount);
      const p = await poolEntry(action.pool);
      const to = await poolEntry(action.toPool);
      if (sameAddr(p.pool, to.pool)) throw new Error("Choose another validator.");
      if (p.token !== to.token) throw new Error("Stake can only move to a pool of the same token.");
      const m = await member(p.pool, me);
      if (!m) throw new Error("You have no stake in this pool.");
      if (amount > m.amount + m.unpoolAmount) throw new Error("Amount is more than your stake in this pool.");
      const states = await readStakers([to.staker]);
      const s = states.get(hex(to.staker));
      if (!s || s.exists === null) throw new Error("Couldn't read the new validator's status. Try again.");
      if (!s.exists) throw new Error("That validator has left. Choose another one.");
      if (s.exiting) throw new Error("That validator is leaving and takes no new stake. Choose another one.");
      if (!s.pools.some((x) => sameAddr(x.pool, to.pool))) throw new Error("That pool no longer belongs to the validator. Choose again.");
      calls = switchCalls(p.pool, to.staker, to.pool, amount);
      expect = {};
      label = `Moved ${fmt(amount, p.token)} to ${shortAddr(hex(to.staker))}`;
      target = p.pool;
      switchTo = to.pool;
      break;
    }
    case "cancelUnstake": {
      const p = await poolEntry(action.pool);
      const m = await member(p.pool, me);
      if (!m || m.unpoolAmount === 0n) throw new Error("Nothing is being unstaked from this pool.");
      calls = [cancelExitCall(p.pool)];
      expect = {};
      label = `Cancelled unstaking ${fmt(m.unpoolAmount, p.token)}`;
      target = p.pool;
      break;
    }
    case "withdraw": {
      const p = await poolEntry(action.pool);
      const m = await member(p.pool, me);
      if (!m || m.unpoolAmount === 0n || m.unpoolTime === null) throw new Error("Nothing is waiting to be withdrawn from this pool.");
      const left = m.unpoolTime - Date.now() / 1000;
      if (left > 0) throw new Error(`The waiting period is not over: ${waitText(left)} left.`);
      calls = [exitActionCall(p.pool, me)];
      expect = { receive: { token: tokenById(p.token).address, min: m.unpoolAmount } };
      label = `Withdrew ${fmt(m.unpoolAmount, p.token)} from staking`;
      target = p.pool;
      break;
    }
    case "liquidDeposit": {
      const v = vaultById(String(action.vault));
      if (!v) throw new Error("Unknown liquid staking vault.");
      const amount = amountOf(action.amount);
      const asset = tokenById(v.asset);
      const bal = await balanceOf(asset.address, me);
      const pausedRaw = await readOne({ to: v.lst, selector: SEL.paused, calldata: [] }, "the vault");
      if (pausedRaw[0] !== "0x0") throw new Error(`Endur has paused ${v.symbol} right now. Try again later.`);
      if (amount > bal) throw new Error(`Amount is more than your ${asset.symbol} balance.`);
      calls = liquidDepositCalls(v, amount, me);
      expect = { spend: { token: asset.address, amount }, receive: { token: v.lst, min: 1n } };
      label = `Staked ${fmt(amount, asset.id)} with Endur for ${v.symbol}`;
      target = v.lst;
      if (asset.id === "STRK") strkOut = amount;
      break;
    }
    case "liquidRedeem": {
      const v = vaultById(String(action.vault));
      if (!v) throw new Error("Unknown liquid staking vault.");
      const shares = amountOf(action.shares);
      const bal = await balanceOf(v.lst, me);
      if (shares > bal) throw new Error(`Amount is more than your ${v.symbol} balance.`);
      calls = [liquidRedeemCall(v, shares, me)];
      expect = { spend: { token: v.lst, amount: shares } };
      label = `Asked Endur to redeem ${fmt(shares, v.id)}`;
      target = v.lst;
      break;
    }
    case "liquidClaim": {
      const v = vaultById(String(action.vault));
      if (!v) throw new Error("Unknown liquid staking vault.");
      const id = amountOf(action.requestId, "a request");
      const [req, owner] = await readMany([
        { to: v.queue, selector: SEL.request, calldata: [hex(id)] },
        { to: v.queue, selector: SEL.ownerOf, calldata: [hex(id), "0x0"] },
      ]);
      if (!req || !owner) throw new Error("Could not read this withdrawal request. Try again.");
      const w = parseWithdrawRequest(req);
      if (!sameAddr(owner[0]!, me)) throw new Error("This withdrawal request belongs to another address.");
      if (w.claimed) throw new Error("This withdrawal was already paid out.");
      calls = [liquidClaimCall(v, id)];
      expect = { receive: { token: tokenById(v.asset).address, min: 1n } };
      label = `Claimed ${fmt(w.assets, v.asset)} from Endur`;
      target = v.queue;
      break;
    }
    default:
      throw new Error("Unknown staking action.");
  }

  assertFelts(calls);
  const quote = await invoke(calls.map((c) => ({ contractAddress: c.contractAddress, entrypoint: c.entrypoint, calldata: c.calldata })));
  try {
    assertStakingEffects(quote.changes, expect);
    // The fee is paid in STRK after the calls run: staking almost all STRK would leave too little.
    if (strkOut && strkOut + BigInt(quote.maxFee) > BigInt(quote.balance)) {
      throw new Error(feeRefusal(BigInt(quote.balance), BigInt(quote.maxFee)));
    }
  } catch (e) {
    wallet.dropPrepared(quote.prepId);
    throw e;
  }
  overviewCache.delete(me);
  if (action.kind === "delegate") await rememberMemberPool(accountId, me, target).catch(() => {});
  if (switchTo) await rememberMemberPool(accountId, me, switchTo).catch(() => {});
  return { ...quote, historyLabel: label, target, ...(releaseAt !== undefined ? { releaseAt } : {}) };
}

/** Tests only. */
export const _forTests = { resetCaches: () => { validatorCache = null; overviewCache.clear(); aprCache = null; apyCache = null; } };
