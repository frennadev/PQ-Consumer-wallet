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
import { formatUnits, shortAddr } from "../shared/format.js";
import { SNAPSHOT_BLOCK, SNAPSHOT_POOLS, SNAPSHOT_STAKERS } from "./staking-snapshot.js";
import {
  ENDUR_VAULTS, EXIT_WAIT_FALLBACK_S, PRAGMA, PRAGMA_BTC_USD, STAKING_CONTRACT, STAKING_TOKEN_ORDER,
  assertFelts, assertStakingEffects, cancelExitCall, claimRewardsCall, delegateCalls, exitActionCall, exitIntentCall, hex,
  liquidClaimCall, liquidDepositCalls, liquidRedeemCall, parsePoolMember, parseStakerInfo, parseStakerPoolInfo, parseStakingParams,
  parseTokenStates, parseWithdrawRequest, sameAddr, tokenByAddress, tokenById, u256At, vaultById, waitText,
  type LiquidView, type PlainCall, type PositionView, type StakeTokenId, type StakingAction, type StakingOverview,
  type ValidatorView, type VaultId, type WithdrawalView,
} from "./staking.js";

const BATCH = 100;
const sel = (name: string) => hash.getSelectorFromName(name);
const SEL = {
  stakerPoolInfo: sel("staker_pool_info"), stakerInfo: sel("get_staker_info_v1"), member: sel("get_pool_member_info_v1"),
  params: sel("contract_parameters_v1"), tokens: sel("get_tokens"), paused: sel("is_paused"), balance: sel("balance_of"),
  toAssets: sel("convert_to_assets"), median: sel("get_data_median"), request: sel("get_request_info"), ownerOf: sel("owner_of"),
};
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

async function knownPools(): Promise<KnownPool[]> {
  const extra = await discoverPools();
  const list: KnownPool[] = SNAPSHOT_POOLS.map(([pool, s, t]) => ({ pool, staker: SNAPSHOT_STAKERS[s]!, token: STAKING_TOKEN_ORDER[t]!.id }));
  for (const [pool, staker, token] of extra.pools) {
    if (!list.some((p) => sameAddr(p.pool, pool))) list.push({ pool, staker, token: tokenByAddress(token)!.id });
  }
  return list;
}

async function poolEntry(pool: string): Promise<KnownPool> {
  const p = (await knownPools()).find((x) => sameAddr(x.pool, pool));
  if (!p) throw new Error("This is not a delegation pool of the Starknet staking contract.");
  return p;
}

// ---------------------------------------------------------------- validators

interface StakerState { staker: string; exists: boolean; exiting: boolean; commission: number | null; ownStake: bigint; pools: { pool: string; token: string; amount: bigint }[] }

async function readStakers(stakers: string[]): Promise<Map<string, StakerState>> {
  const reqs: Req[] = stakers.flatMap((s) => [
    { to: STAKING_CONTRACT, selector: SEL.stakerInfo, calldata: [s] },
    { to: STAKING_CONTRACT, selector: SEL.stakerPoolInfo, calldata: [s] },
  ]);
  const res = await readMany(reqs);
  const out = new Map<string, StakerState>();
  stakers.forEach((s, i) => {
    const infoRaw = res[2 * i], poolRaw = res[2 * i + 1];
    let info = null, pools = null;
    try { info = infoRaw ? parseStakerInfo(infoRaw) : null; } catch { info = null; }
    try { pools = poolRaw ? parseStakerPoolInfo(poolRaw) : null; } catch { pools = null; }
    out.set(hex(s), {
      staker: hex(s),
      exists: !!info,
      exiting: !!info && info.unstakeTime !== null,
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
  const states = await readStakers(stakers);
  const list: ValidatorView[] = [];
  for (const st of states.values()) {
    if (!st.exists || st.exiting || !st.pools.length) continue;
    const ps = st.pools.flatMap((p) => {
      const t = tokenByAddress(p.token);
      return t ? [{ pool: p.pool, token: t.id, amount: p.amount.toString() }] : [];
    });
    if (ps.length) list.push({ staker: st.staker, commission: st.commission, ownStake: st.ownStake.toString(), pools: ps });
  }
  const strkIn = (v: ValidatorView) => BigInt(v.pools.find((p) => p.token === "STRK")?.amount ?? "0") + BigInt(v.ownStake);
  list.sort((a, b) => (strkIn(b) > strkIn(a) ? 1 : strkIn(b) < strkIn(a) ? -1 : 0));
  validatorCache = { at: Date.now(), list };
  return list;
}

// ---------------------------------------------------------------- the account's positions

const overviewCache = new Map<string, StakingOverview>();
const OVERVIEW_TTL = 30_000;

async function stakingState(): Promise<{ exitWaitS: number; paused: boolean; open: StakeTokenId[] }> {
  const [params, tokens, paused] = await readMany([
    { to: STAKING_CONTRACT, selector: SEL.params, calldata: [] },
    { to: STAKING_CONTRACT, selector: SEL.tokens, calldata: [] },
    { to: STAKING_CONTRACT, selector: SEL.paused, calldata: [] },
  ]);
  if (!params || !tokens || !paused) throw new Error("Could not read the staking contract. Try again.");
  const states = parseTokenStates(tokens);
  const open = STAKING_TOKEN_ORDER.filter((t) => [...states].some(([a, on]) => on && sameAddr(a, t.address))).map((t) => t.id);
  return { exitWaitS: parseStakingParams(params).exitWaitS || EXIT_WAIT_FALLBACK_S, paused: paused[0] !== "0x0", open };
}

async function readPrices(): Promise<{ STRK?: number; BTC?: number }> {
  const out: { STRK?: number; BTC?: number } = {};
  try {
    const p = await wallet.usdPrices();
    if (p) out.STRK = Number(p.STRK.price) / 10 ** p.STRK.decimals;
  } catch { /* shown without USD */ }
  try {
    const r = await readOne({ to: PRAGMA, selector: SEL.median, calldata: ["0x0", PRAGMA_BTC_USD] }, "the BTC price");
    const v = Number(BigInt(r[0]!)) / 10 ** Number(BigInt(r[1]!));
    if (Number.isFinite(v) && v > 0) out.BTC = v;
  } catch { /* shown without USD */ }
  return out;
}

interface MemberScan { address: string; block: number; pools: string[] }
const MEMBER_KEY = "stakingMembers";
const NEW_MEMBER_KEY = sel("NewPoolMember");
const MEMBER_CHANGED_KEY = sel("PoolMemberBalanceChanged");

async function saveMemberScan(accountId: string, scan: MemberScan) {
  const all = ((await chrome.storage.local.get(MEMBER_KEY))[MEMBER_KEY] as Record<string, MemberScan> | undefined) ?? {};
  all[accountId] = scan;
  await chrome.storage.local.set({ [MEMBER_KEY]: all });
}

/**
 * Pools this account is (or was) a member of. The first look asks every known pool (about 720
 * reads, once per account); after that, only new NewPoolMember / PoolMemberBalanceChanged events
 * that name the account are read, from where the last look stopped.
 */
async function memberPools(accountId: string, me: string): Promise<KnownPool[]> {
  const pools = await knownPools();
  const all = ((await chrome.storage.local.get(MEMBER_KEY))[MEMBER_KEY] as Record<string, MemberScan> | undefined) ?? {};
  let scan = all[accountId];
  const head = Number(await rpcCall("starknet_blockNumber", []));
  if (!scan || !sameAddr(scan.address, me)) {
    const res = await readMany(pools.map((p) => ({ to: p.pool, selector: SEL.member, calldata: [me] })));
    const found: string[] = [];
    res.forEach((r, k) => { try { if (r && parsePoolMember(r)) found.push(hex(pools[k]!.pool)); } catch { /* unreadable */ } });
    scan = { address: me, block: head, pools: found };
    await saveMemberScan(accountId, scan);
  } else if (scan.block < head) {
    for (let w = 0; w < 8 && scan.block < head; w++) {
      const from = scan.block + 1;
      const to = Math.min(head, from + 300_000 - 1);
      let token: string | undefined;
      let pages = 0;
      try {
        do {
          const r = await rpcCall("starknet_getEvents", { filter: { from_block: { block_number: from }, to_block: { block_number: to }, keys: [[NEW_MEMBER_KEY, MEMBER_CHANGED_KEY], [me]], chunk_size: 1000, ...(token ? { continuation_token: token } : {}) } });
          for (const e of r?.events ?? []) {
            const p = pools.find((x) => sameAddr(x.pool, e.from_address));
            if (p && !scan.pools.some((x) => sameAddr(x, p.pool))) scan.pools.push(hex(p.pool));
          }
          token = r?.continuation_token;
        } while (token && ++pages < 40);
      } catch { break; }
      if (token) break;
      scan.block = to;
    }
    await saveMemberScan(accountId, scan);
  }
  return pools.filter((p) => scan!.pools.some((x) => sameAddr(x, p.pool)));
}

/** Remember a pool right after a stake is prepared, so it shows before the event scan sees it. */
async function rememberMemberPool(accountId: string, me: string, pool: string) {
  const all = ((await chrome.storage.local.get(MEMBER_KEY))[MEMBER_KEY] as Record<string, MemberScan> | undefined) ?? {};
  const scan = all[accountId];
  if (scan && sameAddr(scan.address, me) && !scan.pools.some((x) => sameAddr(x, pool))) {
    scan.pools.push(hex(pool));
    await saveMemberScan(accountId, scan);
  }
}

export async function overview(accountId: string, fresh = false): Promise<StakingOverview> {
  assertMainnet();
  const acc = await wallet.getAccount(accountId);
  const me = hex(acc.address);
  const hit = overviewCache.get(me);
  if (!fresh && hit && Date.now() - hit.at < OVERVIEW_TTL) return hit;

  const pools = await memberPools(accountId, me);
  const vaults = ENDUR_VAULTS;
  const balanceTokens = [...STAKING_TOKEN_ORDER.map((t) => ({ id: t.id as StakeTokenId | VaultId, address: t.address })), ...vaults.map((v) => ({ id: v.id as StakeTokenId | VaultId, address: v.lst }))];
  const reqs: Req[] = [
    ...pools.map((p) => ({ to: p.pool, selector: SEL.member, calldata: [me] })),
    ...balanceTokens.map((t) => ({ to: t.address, selector: SEL.balance, calldata: [me] })),
    ...vaults.map((v) => ({ to: v.lst, selector: SEL.toAssets, calldata: [hex(E18), "0x0"] })),
    ...vaults.map((v) => ({ to: v.lst, selector: SEL.paused, calldata: [] })),
  ];
  // One after another: public nodes throttle parallel batches.
  const st = await stakingState();
  const prices = await readPrices();
  const res = await readMany(reqs);
  let i = 0;
  const memberRaw = res.slice(i, (i += pools.length));
  const balRaw = res.slice(i, (i += balanceTokens.length));
  const rateRaw = res.slice(i, (i += vaults.length));
  const pausedRaw = res.slice(i, (i += vaults.length));

  const mine: { p: KnownPool; m: NonNullable<ReturnType<typeof parsePoolMember>> }[] = [];
  memberRaw.forEach((r, k) => {
    if (!r) return; // a pool that did not answer is left out, never shown as empty
    try {
      const m = parsePoolMember(r);
      if (m && (m.amount > 0n || m.unclaimed > 0n || m.unpoolAmount > 0n)) mine.push({ p: pools[k]!, m });
    } catch { /* unreadable: left out */ }
  });
  const states = mine.length ? await readStakers([...new Set(mine.map((x) => hex(x.p.staker)))]) : new Map<string, StakerState>();
  const positions: PositionView[] = mine.map(({ p, m }) => {
    const s = states.get(hex(p.staker));
    return {
      pool: hex(p.pool), staker: hex(p.staker), token: p.token,
      amount: m.amount.toString(), unclaimed: m.unclaimed.toString(), unpoolAmount: m.unpoolAmount.toString(), unpoolTime: m.unpoolTime,
      commission: m.commission, rewardAddress: m.rewardAddress,
      validatorGone: !!s && !s.exists, validatorExiting: !!s && s.exiting,
    };
  });

  const balances: StakingOverview["balances"] = {};
  balanceTokens.forEach((t, k) => { const r = balRaw[k]; if (r) { try { balances[t.id] = u256At(r, 0).toString(); } catch { /* left out */ } } });
  const liquid: LiquidView[] = vaults.map((v, k) => {
    let rate = 0n;
    try { rate = rateRaw[k] ? u256At(rateRaw[k]!, 0) : 0n; } catch { rate = 0n; }
    const shares = BigInt(balances[v.id] ?? "0");
    return { vault: v.id, shares: shares.toString(), assets: ((shares * rate) / E18).toString(), rate: rate.toString(), paused: pausedRaw[k]?.[0] !== "0x0" };
  });

  const view: StakingOverview = { ...st, positions, liquid, balances, prices, at: Date.now() };
  overviewCache.set(me, view);
  return view;
}

// ---------------------------------------------------------------- Endur withdraw requests

interface WithdrawScan { address: string; block: number; ids: [VaultId, string][] }
const WD_KEY = "stakingWithdrawals";
const WD_LOOKBACK_DAYS = 21;

/** Withdraw request NFTs minted to the account (Endur queues), found by event scan, then read on chain. */
export async function withdrawals(accountId: string): Promise<WithdrawalView[]> {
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
    try {
      do {
        // Mints only (from = 0) to this account; the queue contracts are matched below.
        const r = await rpcCall("starknet_getEvents", { filter: { from_block: { block_number: from }, to_block: { block_number: to }, keys: [[TRANSFER_KEY], ["0x0"], [me]], chunk_size: 1000, ...(token ? { continuation_token: token } : {}) } });
        for (const e of r?.events ?? []) {
          const v = ENDUR_VAULTS.find((x) => sameAddr(x.queue, e.from_address));
          const k: string[] = e.keys ?? [];
          if (!v || k.length < 5) continue;
          const id = (BigInt(k[3]!) + (BigInt(k[4]!) << 128n)).toString();
          if (!scan.ids.some(([vv, ii]) => vv === v.id && ii === id)) scan.ids.push([v.id, id]);
        }
        token = r?.continuation_token;
      } while (token && ++pages < 40);
    } catch { break; }
    if (token) break;
    scan.block = to;
  }
  all[accountId] = scan;
  await chrome.storage.local.set({ [WD_KEY]: all });
  if (!scan.ids.length) return [];
  const res = await readMany(scan.ids.flatMap(([v, id]) => {
    const q = vaultById(v)!.queue;
    return [{ to: q, selector: SEL.request, calldata: [hex(id)] }, { to: q, selector: SEL.ownerOf, calldata: [hex(id), "0x0"] }];
  }));
  const out: WithdrawalView[] = [];
  scan.ids.forEach(([v, id], k) => {
    const r = res[2 * k], owner = res[2 * k + 1];
    if (!r) return;
    try {
      const w = parseWithdrawRequest(r);
      // Moved to someone else (the NFT is transferable): not this account's any more.
      if (!w.claimed && owner && !sameAddr(owner[0]!, me)) return;
      out.push({ vault: v, id, assets: w.assets.toString(), claimed: w.claimed, requestedAt: w.timestamp, claimableAt: w.claimTime });
    } catch { /* left out */ }
  });
  // Paid-out requests older than a week are history, not something to watch.
  const now = Date.now() / 1000;
  return out.filter((w) => !w.claimed || now - w.requestedAt < 7 * 86_400).sort((a, b) => b.requestedAt - a.requestedAt);
}

// ---------------------------------------------------------------- preparing a transaction

export type Invoke = (calls: Call[]) => Promise<FeeQuote>;
export interface StakingQuote extends FeeQuote { historyLabel: string; target: string }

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

async function member(pool: string, who: string) {
  const r = await readOne({ to: pool, selector: SEL.member, calldata: [who] }, "your position in this pool");
  return parsePoolMember(r);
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

  switch (action?.kind) {
    case "delegate": {
      const amount = amountOf(action.amount);
      const p = await poolEntry(action.pool);
      const token = tokenById(p.token);
      const st = await stakingState();
      const states = await readStakers([p.staker]);
      const s = states.get(hex(p.staker));
      if (st.paused) throw new Error("Staking is paused by the protocol right now. Try again later.");
      if (!st.open.includes(token.id)) throw new Error(`The staking contract does not take new ${token.symbol} stake right now.`);
      if (!s?.exists) throw new Error("This validator has left. Choose another one.");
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
      calls = [exitIntentCall(p.pool, amount)];
      expect = {};
      label = `Started unstaking ${fmt(amount, p.token)}`;
      target = p.pool;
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
      throw new Error(`Keep some STRK for the network fee: this stake leaves less than the fee limit (${formatUnits(BigInt(quote.maxFee), 18, 4)} STRK). Lower the amount.`);
    }
  } catch (e) {
    wallet.dropPrepared(quote.prepId);
    throw e;
  }
  overviewCache.delete(me);
  if (action.kind === "delegate") await rememberMemberPool(accountId, me, target).catch(() => {});
  return { ...quote, historyLabel: label, target };
}

/** Tests only. */
export const _forTests = { resetCaches: () => { validatorCache = null; overviewCache.clear(); } };
