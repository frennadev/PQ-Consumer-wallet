/**
 * Staking on Starknet mainnet: the protocol's own delegation pools (STRK and BTC wrappers) and
 * Endur's liquid staking vaults (xSTRK and the xBTC family). This file is pure: addresses,
 * parsers for the contracts' view results, the calls a staking action needs, and the checks run
 * on a simulation before anything is signed. No starknet.js import, so the popup may read the
 * constants and types too. Chain reads and signing live in staking-chain.ts.
 *
 * Sources (read 2026-12-11; every address below was also checked on chain via publicnode: class
 * hash present and a view call answered as expected):
 *   Staking contract and BTC tokens  https://docs.starknet.io/learn/cheatsheets/chain-info
 *   Delegation entry points           https://docs.starknet.io/learn/protocol/staking
 *   Staking ABI (v3.0.0 on chain)     contract_parameters_v1 -> exit_wait_window 604800 s (7 days)
 *   Active tokens                     get_tokens: STRK, WBTC, tBTC, SolvBTC, strkBTC enabled; LBTC disabled
 *   Endur LSTs and withdraw queues    https://docs.endur.fi/docs/developers/contracts.md
 *                                      (each LST's get_config names the same queue on chain)
 *   Endur redeem timing               https://docs.endur.fi/docs/faqs.md ("a few hours to 1-2 days
 *                                      under good circumstances", can take longer)
 */

export const STAKING_CONTRACT = "0xca1702e64c81d9a07b86bd2c540188d92a2c73cf5cc0e508d949015e7e84a7";
/** Pragma oracle (mainnet) for USD prices; the wallet already reads STRK/USD and ETH/USD from it. */
export const PRAGMA = "0x2a85bd616f912537c50a49a4076db02c00b29b2cdc8a197ce92ed1837fa875b";
export const PRAGMA_BTC_USD = "0x4254432f555344"; // "BTC/USD"
/** Seven days, as read from contract_parameters_v1. The live value is read again before use. */
export const EXIT_WAIT_FALLBACK_S = 604_800;
/** Commission is in basis points of 10,000 (200 = 2%). */
export const COMMISSION_DENOMINATOR = 10_000;
const U128 = 1n << 128n;
const FIELD = 2n ** 251n + 17n * 2n ** 192n + 1n;

export type StakeTokenId = "STRK" | "WBTC" | "tBTC" | "SolvBTC" | "LBTC" | "strkBTC";
export interface StakeToken { id: StakeTokenId; symbol: string; name: string; address: string; decimals: number; btc: boolean }

/** Order matters: staking-snapshot.ts refers to tokens by index into this list. */
export const STAKING_TOKEN_ORDER: StakeToken[] = [
  { id: "STRK", symbol: "STRK", name: "Starknet Token", address: "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d", decimals: 18, btc: false },
  { id: "WBTC", symbol: "WBTC", name: "Wrapped BTC", address: "0x3fe2b97c1fd336e750087d68b9b867997fd64a2661ff3ca5a7c771641e8e7ac", decimals: 8, btc: true },
  { id: "tBTC", symbol: "tBTC", name: "Threshold tBTC", address: "0x4daa17763b286d1e59b97c283c0b8c949994c361e426a28f743c67bdfe9a32f", decimals: 18, btc: true },
  { id: "SolvBTC", symbol: "SolvBTC", name: "Solv BTC", address: "0x593e034dda23eea82d2ba9a30960ed42cf4a01502cc2351dc9b9881f9931a68", decimals: 18, btc: true },
  { id: "LBTC", symbol: "LBTC", name: "Lombard LBTC", address: "0x36834a40984312f7f7de8d31e3f6305b325389eaeea5b1c0664b2fb936461a4", decimals: 8, btc: true },
  { id: "strkBTC", symbol: "strkBTC", name: "Starknet BTC", address: "0x787150e306e6eae6e3f79dea881770e8bbff2c1b8eb490f969669ee945b3135", decimals: 8, btc: true },
];

export type VaultId = "xSTRK" | "xWBTC" | "xtBTC" | "xsBTC" | "xLBTC" | "xstrkBTC";
/** An Endur liquid staking vault (ERC-4626 deposit; redeem goes through a withdraw queue NFT). */
export interface LiquidVault { id: VaultId; symbol: string; lst: string; queue: string; asset: StakeTokenId; decimals: number }

export const ENDUR_VAULTS: LiquidVault[] = [
  { id: "xSTRK", symbol: "xSTRK", lst: "0x28d709c875c0ceac3dce7065bec5328186dc89fe254527084d1689910954b0a", queue: "0x518a66e579f9eb1603f5ffaeff95d3f013788e9c37ee94995555026b9648b6", asset: "STRK", decimals: 18 },
  { id: "xWBTC", symbol: "xWBTC", lst: "0x6a567e68c805323525fe1649adb80b03cddf92c23d2629a6779f54192dffc13", queue: "0x670cdfa77487203cdf11d58db9617988d3a8fc2b22730594ed7d193a0430f72", asset: "WBTC", decimals: 8 },
  { id: "xtBTC", symbol: "xtBTC", lst: "0x43a35c1425a0125ef8c171f1a75c6f31ef8648edcc8324b55ce1917db3f9b91", queue: "0x35b194007fb5d9fd10cb1f8772ef45cced853e7b3239367de0e19ecba85d75a", asset: "tBTC", decimals: 18 },
  { id: "xsBTC", symbol: "xsBTC", lst: "0x580f3dc564a7b82f21d40d404b3842d490ae7205e6ac07b1b7af2b4a5183dc9", queue: "0x45f4f8affbfa6ef794f3b5eee7855bd19321745c5b442ad935cad4ae6a61006", asset: "SolvBTC", decimals: 18 },
  { id: "xLBTC", symbol: "xLBTC", lst: "0x7dd3c80de9fcc5545f0cb83678826819c79619ed7992cc06ff81fc67cd2efe0", queue: "0x293caaca81259f02f17bd85de5056624626fc7cb25ff79f104c3ef07a4649ec", asset: "LBTC", decimals: 8 },
  { id: "xstrkBTC", symbol: "xstrkBTC", lst: "0x47751b3532fabca89b0f2e35ca1cb45e5a7b11d5e3d3663dfa1f4406b45fd88", queue: "0x535b6a83818d3ec384e90c1ad0bc05d7b2807ad455903d91d64b6f75f4ac11f", asset: "strkBTC", decimals: 8 },
];

export const tokenById = (id: StakeTokenId): StakeToken => STAKING_TOKEN_ORDER.find((t) => t.id === id)!;
export const tokenByAddress = (a: string): StakeToken | undefined => STAKING_TOKEN_ORDER.find((t) => sameAddr(t.address, a));
export const vaultById = (id: string): LiquidVault | undefined => ENDUR_VAULTS.find((v) => v.id === id);

export function sameAddr(a: string, b: string): boolean {
  try { return BigInt(a) === BigInt(b); } catch { return false; }
}
export const hex = (v: bigint | string | number) => "0x" + BigInt(v).toString(16);

// ---------------------------------------------------------------- parsing view results

function felt(r: string[], i: number, what: string): bigint {
  const v = r[i];
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(v)) throw new Error(`The staking contract returned an unreadable ${what}.`);
  return BigInt(v);
}
function u128At(r: string[], i: number, what: string): bigint {
  const v = felt(r, i, what);
  if (v >= U128) throw new Error(`The staking contract returned a bad ${what}.`);
  return v;
}
export function u256At(r: string[], i: number, what = "amount"): bigint {
  return u128At(r, i, what) + (u128At(r, i + 1, what) << 128n);
}

export interface PoolInfo { pool: string; token: string; amount: bigint }
export interface StakerPoolInfo { commission: number | null; pools: PoolInfo[] }

/** staking.staker_pool_info -> StakerPoolInfoV2 { commission: Option<u16>, pools: Span<PoolInfo> }. */
export function parseStakerPoolInfo(r: string[]): StakerPoolInfo {
  let i = 0;
  const tag = felt(r, i++, "commission");
  let commission: number | null = null;
  if (tag === 0n) commission = Number(felt(r, i++, "commission"));
  else if (tag !== 1n) throw new Error("The staking contract returned an unreadable commission.");
  if (commission !== null && commission > COMMISSION_DENOMINATOR) throw new Error("The staking contract returned a commission above 100%.");
  const n = Number(felt(r, i++, "pool count"));
  if (n > 64 || r.length < i + 3 * n) throw new Error("The staking contract returned a bad pool list.");
  const pools: PoolInfo[] = [];
  for (let k = 0; k < n; k++) {
    pools.push({ pool: hex(felt(r, i, "pool")), token: hex(felt(r, i + 1, "token")), amount: u128At(r, i + 2, "pool amount") });
    i += 3;
  }
  return { commission, pools };
}

export interface StakerInfo { rewardAddress: string; operationalAddress: string; unstakeTime: number | null; amountOwn: bigint }

/** staking.get_staker_info_v1 -> Option<StakerInfoV1>. Null when the staker no longer exists. */
export function parseStakerInfo(r: string[]): StakerInfo | null {
  const tag = felt(r, 0, "staker");
  if (tag === 1n) return null;
  if (tag !== 0n) throw new Error("The staking contract returned an unreadable staker.");
  const rewardAddress = hex(felt(r, 1, "reward address"));
  const operationalAddress = hex(felt(r, 2, "operational address"));
  const ut = felt(r, 3, "unstake time");
  let i = 4;
  let unstakeTime: number | null = null;
  if (ut === 0n) unstakeTime = Number(felt(r, i++, "unstake time"));
  else if (ut !== 1n) throw new Error("The staking contract returned an unreadable unstake time.");
  return { rewardAddress, operationalAddress, unstakeTime, amountOwn: u128At(r, i, "own stake") };
}

export interface PoolMember {
  rewardAddress: string;
  /** Delegated and earning. */
  amount: bigint;
  /** STRK rewards waiting to be claimed (BTC pools pay rewards in STRK too). */
  unclaimed: bigint;
  commission: number;
  /** Amount on its way out after an unstake request. */
  unpoolAmount: bigint;
  /** Unix seconds when unpoolAmount can be withdrawn; null when nothing is on its way out. */
  unpoolTime: number | null;
}

/**
 * pool.get_pool_member_info_v1 -> Option<PoolMemberInfoV1>. Null when the address is not a member.
 * Old (v0) pools have no _v1 entry point: see parsePoolMemberV0.
 */
export function parsePoolMember(r: string[]): PoolMember | null {
  const tag = felt(r, 0, "pool member");
  if (tag === 1n) return null;
  if (tag !== 0n) throw new Error("The pool returned an unreadable member.");
  const rewardAddress = hex(felt(r, 1, "reward address"));
  const amount = u128At(r, 2, "amount");
  const unclaimed = u128At(r, 3, "rewards");
  const commission = Number(felt(r, 4, "commission"));
  const unpoolAmount = u128At(r, 5, "unstaking amount");
  const t = felt(r, 6, "unstake time");
  let unpoolTime: number | null = null;
  if (t === 0n) unpoolTime = Number(felt(r, 7, "unstake time"));
  else if (t !== 1n) throw new Error("The pool returned an unreadable unstake time.");
  return { rewardAddress, amount, unclaimed, commission, unpoolAmount, unpoolTime };
}

/**
 * v0 pool get_pool_member_info -> Option<PoolMemberInfo> { reward_address, amount, index,
 * unclaimed_rewards, commission, unpool_amount, unpool_time: Option<Timestamp> }. Layout from the
 * class ABI on chain (class 0x72ddc6cc…6516: seven pools of validators that left before v1,
 * e.g. 0xf22f71…20e9 and 0x53a71a…88d4; they answer ["0x1"] for a non-member).
 */
export function parsePoolMemberV0(r: string[]): PoolMember | null {
  const tag = felt(r, 0, "pool member");
  if (tag === 1n) return null;
  if (tag !== 0n) throw new Error("The pool returned an unreadable member.");
  const rewardAddress = hex(felt(r, 1, "reward address"));
  const amount = u128At(r, 2, "amount");
  u128At(r, 3, "index");
  const unclaimed = u128At(r, 4, "rewards");
  const commission = Number(felt(r, 5, "commission"));
  const unpoolAmount = u128At(r, 6, "unstaking amount");
  const t = felt(r, 7, "unstake time");
  let unpoolTime: number | null = null;
  if (t === 0n) unpoolTime = Number(felt(r, 8, "unstake time"));
  else if (t !== 1n) throw new Error("The pool returned an unreadable unstake time.");
  return { rewardAddress, amount, unclaimed, commission, unpoolAmount, unpoolTime };
}

export interface StakingParams { minStake: bigint; token: string; exitWaitS: number }

/** staking.contract_parameters_v1 -> StakingContractInfoV1. */
export function parseStakingParams(r: string[]): StakingParams & { rewardSupplier: string } {
  if (r.length < 6) throw new Error("The staking contract returned unreadable parameters.");
  return { minStake: u128At(r, 0, "minimum stake"), token: hex(felt(r, 1, "token")), rewardSupplier: hex(felt(r, 4, "reward supplier")), exitWaitS: Number(felt(r, 5, "exit wait")) };
}

/** Seconds in a (Julian) year, for annual rates. */
export const YEAR_S = 31_557_600;

/**
 * Yearly reward rate of STRK staked (before the validator's commission), from three reads:
 * reward_supplier.calculate_current_epoch_rewards (STRK part, the first u128), the epoch length in
 * seconds (staking.get_epoch_info, first field) and the STRK staked in total
 * (staking.get_total_stake_for_token(STRK)). Checked on Dec 11, 2026: 14,527 STRK per 3,600 s epoch
 * over 1.764B STRK = 7.22%; Endur's xSTRK rate grew 6.4% a year over the same weeks, which is that
 * rate after commissions and Endur's 15% fee. Null when a read does not make sense.
 */
export function strkAprFrom(epochRewards: string[], epochInfo: string[], totalStake: string[]): number | null {
  try {
    const perEpoch = u128At(epochRewards, 0, "epoch rewards");
    const duration = Number(felt(epochInfo, 0, "epoch duration"));
    const total = u128At(totalStake, 0, "total stake");
    if (!duration || total === 0n) return null;
    const apr = (Number(perEpoch) * (YEAR_S / duration)) / Number(total);
    return Number.isFinite(apr) && apr > 0 && apr < 1 ? apr : null;
  } catch { return null; }
}

/** Yearly rate after the validator's commission (basis points). */
export function aprAfterCommission(apr: number | null | undefined, commission: number | null): number | null {
  if (apr == null) return null;
  return apr * (1 - (commission ?? 0) / COMMISSION_DENOMINATOR);
}

/** "7.1%" (or null when unknown). */
export function rateText(r: number | null | undefined): string | null {
  return r == null ? null : `${(r * 100).toLocaleString("en-US", { maximumFractionDigits: 1, minimumFractionDigits: 1 })}%`;
}

/** Compounded yearly growth between two share prices `dt` seconds apart. */
export function apyFromRates(then: bigint, now: bigint, dt: number): number | null {
  if (then <= 0n || now <= 0n || dt < 86_400) return null;
  const g = Number((now * 10n ** 12n) / then) / 1e12;
  const apy = Math.pow(g, YEAR_S / dt) - 1;
  return Number.isFinite(apy) && apy > -0.5 && apy < 1 ? apy : null;
}

/** staking.get_tokens -> Span<(ContractAddress, bool)>: which tokens accept new stake. */
export function parseTokenStates(r: string[]): Map<string, boolean> {
  const n = Number(felt(r, 0, "token count"));
  if (n > 32 || r.length < 1 + 2 * n) throw new Error("The staking contract returned a bad token list.");
  const out = new Map<string, boolean>();
  for (let k = 0; k < n; k++) out.set(hex(felt(r, 1 + 2 * k, "token")), felt(r, 2 + 2 * k, "token state") === 1n);
  return out;
}

export interface WithdrawRequest { assets: bigint; shares: bigint; claimed: boolean; timestamp: number; claimTime: number }

/** Endur withdraw queue get_request_info -> WithdrawRequest. */
export function parseWithdrawRequest(r: string[]): WithdrawRequest {
  if (r.length < 7) throw new Error("The withdraw queue returned an unreadable request.");
  return { assets: u256At(r, 0), shares: u256At(r, 2), claimed: felt(r, 4, "claimed flag") === 1n, timestamp: Number(felt(r, 5, "time")), claimTime: Number(felt(r, 6, "claim time")) };
}

// ---------------------------------------------------------------- calls

export interface PlainCall { contractAddress: string; entrypoint: string; calldata: string[] }

function u128Arg(v: bigint, what: string): string {
  if (v <= 0n) throw new Error(`Enter ${what}.`);
  if (v >= U128) throw new Error(`The ${what} is too large.`);
  return hex(v);
}
function u256Args(v: bigint, what: string): [string, string] {
  if (v <= 0n) throw new Error(`Enter ${what}.`);
  if (v >= U128 * U128) throw new Error(`The ${what} is too large.`);
  return [hex(v & (U128 - 1n)), hex(v >> 128n)];
}
function addr(a: string, what: string): string {
  let v: bigint;
  try { v = BigInt(a); } catch { throw new Error(`Bad ${what} address.`); }
  if (v <= 0n || v >= 2n ** 251n) throw new Error(`Bad ${what} address.`);
  return hex(v);
}

/** ERC-20 approve for exactly `amount`: never an unlimited allowance. */
export function approveCall(token: string, spender: string, amount: bigint): PlainCall {
  return { contractAddress: addr(token, "token"), entrypoint: "approve", calldata: [addr(spender, "spender"), ...u256Args(amount, "an amount")] };
}

/**
 * Delegate to a pool: approve the pool for exactly `amount`, then enter (first time) or add to
 * an existing position. Rewards go to the member's own address.
 */
export function delegateCalls(a: { pool: string; token: string; amount: bigint; member: string; existing: boolean }): PlainCall[] {
  const pool = addr(a.pool, "pool");
  const member = addr(a.member, "account");
  const amt = u128Arg(a.amount, "an amount");
  return [
    approveCall(a.token, pool, a.amount),
    a.existing
      ? { contractAddress: pool, entrypoint: "add_to_delegation_pool", calldata: [member, amt] }
      : { contractAddress: pool, entrypoint: "enter_delegation_pool", calldata: [member, amt] },
  ];
}

export function claimRewardsCall(pool: string, member: string): PlainCall {
  return { contractAddress: addr(pool, "pool"), entrypoint: "claim_rewards", calldata: [addr(member, "account")] };
}

/**
 * Ask to leave a pool. The amount stops earning at once and can be withdrawn after the exit
 * window (7 days on mainnet). A second request replaces the first (and restarts the wait).
 */
export function exitIntentCall(pool: string, amount: bigint): PlainCall {
  return { contractAddress: addr(pool, "pool"), entrypoint: "exit_delegation_pool_intent", calldata: [u128Arg(amount, "an amount")] };
}

/**
 * Move stake that is on its way out (after an exit intent) straight into another validator's pool
 * of the same token, without the exit wait. ABI (both pool classes on chain):
 * switch_delegation_pool(to_staker: ContractAddress, to_pool: ContractAddress, amount: u128) -> u128.
 */
export function switchPoolCall(pool: string, toStaker: string, toPool: string, amount: bigint): PlainCall {
  return { contractAddress: addr(pool, "pool"), entrypoint: "switch_delegation_pool", calldata: [addr(toStaker, "validator"), addr(toPool, "pool"), u128Arg(amount, "an amount")] };
}

/** Exit intent for `amount`, then switch the same amount: one transaction, no waiting. */
export function switchCalls(pool: string, toStaker: string, toPool: string, amount: bigint): PlainCall[] {
  if (sameAddr(pool, toPool)) throw new Error("Choose another validator's pool.");
  return [exitIntentCall(pool, amount), switchPoolCall(pool, toStaker, toPool, amount)];
}

export function exitActionCall(pool: string, member: string): PlainCall {
  return { contractAddress: addr(pool, "pool"), entrypoint: "exit_delegation_pool_action", calldata: [addr(member, "account")] };
}

/** Endur deposit: approve the vault for exactly `amount` of its asset, then ERC-4626 deposit. */
export function liquidDepositCalls(v: LiquidVault, amount: bigint, receiver: string): PlainCall[] {
  return [
    approveCall(tokenById(v.asset).address, v.lst, amount),
    { contractAddress: v.lst, entrypoint: "deposit", calldata: [...u256Args(amount, "an amount"), addr(receiver, "account")] },
  ];
}

/** Endur redeem: burns `shares` and puts a withdraw request (an NFT) in the queue for the owner. */
export function liquidRedeemCall(v: LiquidVault, shares: bigint, owner: string): PlainCall {
  const o = addr(owner, "account");
  return { contractAddress: v.lst, entrypoint: "redeem", calldata: [...u256Args(shares, "an amount"), o, o] };
}

/** Endur pays out finished requests on its own; this claims one that is ready but still waiting. */
export function liquidClaimCall(v: LiquidVault, requestId: bigint): PlainCall {
  if (requestId < 0n || requestId >= U128) throw new Error("Bad withdrawal request.");
  return { contractAddress: v.queue, entrypoint: "claim_withdrawal", calldata: [hex(requestId)] };
}

// ---------------------------------------------------------------- checks on the simulation

export interface Change { token: string; amount: string; symbol?: string }

/**
 * What the simulated transaction must do to the account's tokens. `spend`: exactly this leaves
 * (and nothing else does). `receive`: this token must arrive (at least `min`). Without `spend`,
 * nothing may leave at all. The network fee is not part of `changes`.
 */
export function assertStakingEffects(
  changes: Change[] | undefined,
  expected: { spend?: { token: string; amount: bigint }; receive?: { token: string; min?: bigint } },
) {
  if (!changes) throw new Error("Refusing to sign: the simulation could not show what this does to your tokens. Nothing was sent.");
  const amt = (token: string) => {
    const row = changes.find((c) => sameAddr(c.token, token));
    return row ? BigInt(row.amount) : 0n;
  };
  for (const c of changes) {
    const v = BigInt(c.amount);
    if (v < 0n && !(expected.spend && sameAddr(c.token, expected.spend.token))) {
      throw new Error(`Refusing to sign: the simulation also spends ${c.symbol || "another token"}. Nothing was sent.`);
    }
  }
  if (expected.spend && -amt(expected.spend.token) !== expected.spend.amount) {
    throw new Error("Refusing to sign: the simulation does not move exactly the amount you entered. Nothing was sent.");
  }
  if (expected.receive && amt(expected.receive.token) < (expected.receive.min ?? 1n)) {
    throw new Error("Refusing to sign: the simulation does not show the tokens you should receive. Nothing was sent.");
  }
}

// ---------------------------------------------------------------- display helpers (UI and background)

/** "5%" or "2.5%" from basis points. */
export function commissionText(bps: number | null): string {
  if (bps === null) return "Not set";
  return `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
}

/** "7 days", "1 day 4 hours", "3 hours", "12 minutes". */
export function waitText(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const d = Math.floor(s / 86_400), h = Math.floor((s % 86_400) / 3_600), m = Math.ceil((s % 3_600) / 60);
  const p = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (d) return h ? `${p(d, "day")} ${p(h, "hour")}` : p(d, "day");
  if (h) return p(h, "hour");
  return p(Math.max(1, m), "minute");
}

/** Shares -> assets using a rate read as convert_to_assets(10^18). */
export function sharesToAssets(shares: bigint, ratePerE18: bigint): bigint {
  return (shares * ratePerE18) / 10n ** 18n;
}

/** Calldata must be field elements: a last check on anything built here. */
export function assertFelts(calls: PlainCall[]) {
  for (const c of calls) for (const x of c.calldata) if (BigInt(x) < 0n || BigInt(x) >= FIELD) throw new Error("A staking call had a value outside the Starknet field.");
}

// ---------------------------------------------------------------- what the popup sees (JSON-safe)

export interface ValidatorView {
  staker: string;
  /** Basis points; null when the validator has not set one. */
  commission: number | null;
  /** Validator's own STRK stake (base units). */
  ownStake: string;
  /** Pools that take new stake: one per token the validator accepts. */
  pools: { pool: string; token: StakeTokenId; amount: string }[];
  /** Network-wide yearly STRK rate before commission (see strkAprFrom); null when unread. */
  strkApr?: number | null;
}

export interface PositionView {
  pool: string;
  staker: string;
  token: StakeTokenId;
  amount: string;
  /** STRK. */
  unclaimed: string;
  unpoolAmount: string;
  unpoolTime: number | null;
  commission: number;
  rewardAddress: string;
  /** The validator left (the chain said so): the stake earns nothing and can only be withdrawn or moved. */
  validatorGone: boolean;
  /** The validator asked to leave: new stake is refused; withdraw is open after its exit. */
  validatorExiting: boolean;
  /** The validator's status could not be read: neither gone nor fine is known. */
  validatorUnknown?: boolean;
  /** When a leaving validator's own exit completes (unix seconds), if known. */
  validatorExitTime?: number | null;
}

export interface LiquidView {
  vault: VaultId;
  shares: string;
  /** The shares' value in the vault's asset now (convert_to_assets). */
  assets: string;
  /** Assets per 10^18 shares. */
  rate: string;
  /** Null when the vault's state could not be read (not shown as paused). */
  paused: boolean | null;
  /** Yearly growth of the share price over the last week, when it could be read. */
  apy?: number | null;
}

export interface StakingOverview {
  exitWaitS: number;
  paused: boolean;
  /** Tokens the staking contract takes new stake in. */
  open: StakeTokenId[];
  positions: PositionView[];
  liquid: LiquidView[];
  /** Wallet balances of the stakable tokens and the vault shares (base units). */
  balances: Partial<Record<StakeTokenId | VaultId, string>>;
  /** USD per whole token; BTC applies to every BTC wrapper (they track BTC, not exactly). */
  prices: { STRK?: number; BTC?: number };
  /** Yearly STRK staking rate before commission (0.072 = 7.2%), null when it could not be read. */
  strkApr?: number | null;
  /** Positions or balances that did not answer: the list may be missing some. */
  unread?: number;
  /** Some pools could not be checked for this account yet (they are retried, or Rescan). */
  scanIncomplete?: boolean;
  at: number;
}

export interface WithdrawalView { vault: VaultId; id: string; assets: string; claimed: boolean; requestedAt: number; claimableAt: number }
/** Endur redeem requests and how many could not be read (or the scan did not finish). */
export interface WithdrawalsView { items: WithdrawalView[]; unread: number; incomplete: boolean }
/** Most that can go into a stake: STRK keeps back the fee limit (plus 10%). */
export interface StakingMax { max: string; balance: string; feeReserve: string }

export type StakingAction =
  | { kind: "delegate"; pool: string; amount: string }
  | { kind: "claim"; pools: string[] }
  | { kind: "unstake"; pool: string; amount: string }
  | { kind: "cancelUnstake"; pool: string }
  | { kind: "withdraw"; pool: string }
  | { kind: "liquidDeposit"; vault: VaultId; amount: string }
  | { kind: "liquidRedeem"; vault: VaultId; shares: string }
  | { kind: "liquidClaim"; vault: VaultId; requestId: string }
  | { kind: "switch"; pool: string; toPool: string; amount: string };

/** Stop unstaking: an exit intent for 0 puts everything on its way out back to earning. */
export function cancelExitCall(pool: string): PlainCall {
  return { contractAddress: addr(pool, "pool"), entrypoint: "exit_delegation_pool_intent", calldata: ["0x0"] };
}
