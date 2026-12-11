// Stake screen: positions and rewards, then three ways in: STRK with a validator (native
// delegation), liquid STRK or BTC with Endur, and BTC with a validator. Every action is read and
// built by the background (staking-chain.ts), simulated, and shown here for review before signing.
// Waiting periods are said in plain words wherever money is locked.
import { useEffect, useMemo, useState } from "preact/hooks";
import { Fragment, type ComponentChildren } from "preact";
import { rpc } from "./rpc.js";
import { Btn, Err, FeeBox, Header, SkyDot, TokenEffects, TokenIcon } from "./components.js";
import { Icon } from "./icons.js";
import {
  ENDUR_VAULTS, STAKING_TOKEN_ORDER, commissionText, tokenById, vaultById, waitText,
  type LiquidView, type PositionView, type StakeTokenId, type StakingAction, type StakingOverview, type ValidatorView,
  type VaultId, type WithdrawalView,
} from "../background/staking.js";
import { formatUnits, parseUnits, shortAddr } from "../shared/format.js";
import type { AccountView, FeeQuote } from "../shared/types.js";
import { EXPLORER_CONTRACT, EXPLORER_TX } from "../shared/types.js";

type Quote = FeeQuote & { historyLabel: string };
/** Kept back by Max when staking STRK: the network fee is paid in STRK. */
const FEE_RESERVE = 1_500_000_000_000_000_000n;
const ENDUR_FEE_NOTE = "Endur keeps 15% of the rewards (its performance fee); there is no fee on the amount you stake or redeem.";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const big = (v: string | undefined) => { try { return BigInt(v ?? "0"); } catch { return 0n; } };
const decOf = (id: StakeTokenId | VaultId) => (STAKING_TOKEN_ORDER.find((t) => t.id === id)?.decimals ?? vaultById(id)?.decimals ?? 18);
const symOf = (id: StakeTokenId | VaultId) => (STAKING_TOKEN_ORDER.find((t) => t.id === id)?.symbol ?? vaultById(id)?.symbol ?? id);
const fmtUsd = (v: number) => (v > 0 && v < 0.01 ? "<$0.01" : "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const dateText = (t: number) => new Date(t * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** Up to 6 decimals for small amounts, fewer as the number grows. */
function amt(wei: string | bigint, decimals: number): string {
  const v = typeof wei === "bigint" ? wei : big(wei);
  const whole = v / 10n ** BigInt(decimals);
  return formatUnits(v, decimals, whole >= 100_000n ? 0 : whole >= 100n ? 2 : whole >= 1n ? 4 : 6);
}
/** Compact stake size for validator rows: 326.1M, 12.4K. */
function compact(wei: string | bigint, decimals: number): string {
  const n = Number(typeof wei === "bigint" ? wei : big(wei)) / 10 ** decimals;
  return n.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 1 });
}
function usd(wei: string | bigint, id: StakeTokenId, prices: StakingOverview["prices"]): number | null {
  const p = tokenById(id).btc ? prices.BTC : prices.STRK;
  if (!p) return null;
  const v = (Number(typeof wei === "bigint" ? wei : big(wei)) / 10 ** decOf(id)) * p;
  return Number.isFinite(v) ? v : null;
}
function cleanAmount(v: string, decimals: number): string {
  let s = v.replace(/,/g, ".").replace(/[^0-9.]/g, "");
  const i = s.indexOf(".");
  if (i >= 0) s = s.slice(0, i + 1) + s.slice(i + 1).replace(/\./g, "").slice(0, decimals);
  if (s.startsWith(".")) s = "0" + s;
  return s.replace(/^0+(?=\d)/, "");
}

function Mark({ id, size = 32 }: { id: StakeTokenId | VaultId; size?: number }) {
  if (id === "STRK") return <TokenIcon sym="STRK" size={size} />;
  const v = vaultById(id);
  const btc = v ? tokenById(v.asset).btc : tokenById(id as StakeTokenId).btc;
  const st = { width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.46)}px` };
  return (
    <span class={`stk-mark${btc ? " stk-mark--btc" : ""}${v ? " stk-mark--lst" : ""}`} style={st} aria-hidden="true">
      {btc ? "₿" : "S"}
      {v && <span class="stk-mark__x">x</span>}
    </span>
  );
}

/** What the amount step is for. */
type Op =
  | { kind: "delegate"; token: StakeTokenId; pool: string; v: ValidatorView }
  | { kind: "unstake"; pos: PositionView }
  | { kind: "deposit"; vault: VaultId }
  | { kind: "redeem"; vault: VaultId };

type View =
  | { name: "home" }
  | { name: "pick"; btc: boolean }
  | { name: "liquid" }
  | { name: "amount"; op: Op }
  | { name: "review"; quote: Quote; title: string; lines: [string, ComponentChildren][]; note?: string; cta: string; back: View }
  | { name: "sent"; tx: string; title: string; note: string };

export function Stake({ account, onBack }: { account: AccountView; onBack: () => void }) {
  const [view, setView] = useState<View>({ name: "home" });
  const [ov, setOv] = useState<StakingOverview | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [wd, setWd] = useState<WithdrawalView[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setLoadErr(null);
    rpc<StakingOverview>("stakingOverview", { id: account.id, fresh: tick > 0 })
      .then((o) => { if (live) setOv(o); })
      .catch((e) => { if (live) setLoadErr(errMsg(e)); });
    rpc<WithdrawalView[]>("stakingWithdrawals", { id: account.id })
      .then((w) => { if (live) setWd(w); })
      .catch(() => { if (live) setWd([]); });
    return () => { live = false; };
  }, [account.id, tick]);

  const go = (v: View) => { document.body.dataset.dir = "fwd"; setErr(null); setView(v); };
  const home = (refresh = false) => { document.body.dataset.dir = "back"; setErr(null); setView({ name: "home" }); if (refresh) setTick((t) => t + 1); };

  /** Prepare (simulate) an action and open the review. */
  const review = async (action: StakingAction, r: Omit<Extract<View, { name: "review" }>, "name" | "quote">) => {
    setErr(null);
    try {
      const quote = await rpc<Quote>("prepareStaking", { id: account.id, action });
      go({ name: "review", quote, ...r });
    } catch (e) { setErr(errMsg(e)); }
  };

  if (view.name === "sent") {
    return (
      <main>
        <Header title="Stake" onBack={() => home(true)} />
        <section class="result">
          <span class="result__icon"><Icon name="check" size={28} /></span>
          <h2 class="result__title">{view.title}</h2>
          <p class="muted">{view.note}</p>
          <a class="btn ghost" href={EXPLORER_TX + view.tx} target="_blank" rel="noreferrer">View on Voyager<Icon name="external" size={14} /></a>
          <Btn onClick={() => home(true)}>Done</Btn>
        </section>
      </main>
    );
  }

  if (view.name === "review") {
    const back = () => { rpc("drop", { prepId: view.quote.prepId }).catch(() => {}); setErr(null); setView(view.back); };
    return (
      <main>
        <Header title="Review" onBack={back} />
        <section class="stack">
          <div class="stk-review">
            <b class="stk-review__title">{view.title}</b>
            <dl class="swap-details">{view.lines.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}</dl>
          </div>
          <TokenEffects quote={view.quote} />
          {view.note && <p class="stk-wait"><Icon name="history" size={16} /><span>{view.note}</span></p>}
          <FeeBox quote={view.quote} />
          <Btn onClick={async () => {
            setErr(null);
            try {
              const tx = await rpc<string>("send", { prepId: view.quote.prepId });
              go({ name: "sent", tx, title: view.cta.replace(/^Sign and /, "").replace(/^./, (c) => c.toUpperCase()) + " sent", note: view.note ?? "It shows up here once the network includes it, usually within seconds." });
            } catch (e) { setErr(errMsg(e)); }
          }}>{view.cta}</Btn>
          <p class="hint center-text">Signed on this device with your account's keys. The wallet simulated it first: the token changes above are what it does.</p>
          <Err msg={err} />
        </section>
      </main>
    );
  }

  if (view.name === "pick") return <PickValidator btc={view.btc} ov={ov} onBack={() => home()} onPick={(v, token, pool) => go({ name: "amount", op: { kind: "delegate", token, pool, v } })} />;
  if (view.name === "liquid") return <PickVault ov={ov} onBack={() => home()} onPick={(vault) => go({ name: "amount", op: { kind: "deposit", vault } })} />;
  if (view.name === "amount" && ov) return <Amount op={view.op} ov={ov} err={err} onBack={() => home()} onReview={review} self={view} />;

  // ---------------------------------------------------------------- home
  const prices = ov?.prices ?? {};
  const positions = ov?.positions ?? [];
  const liquid = (ov?.liquid ?? []).filter((l) => big(l.shares) > 0n);
  const claimable = positions.filter((p) => big(p.unclaimed) > 0n && p.rewardAddress && BigInt(p.rewardAddress) === BigInt(account.address));
  const rewards = claimable.reduce((s, p) => s + big(p.unclaimed), 0n);
  let total = 0;
  let priced = !!ov;
  for (const p of positions) { const u = usd(big(p.amount) + big(p.unpoolAmount), p.token, prices); if (u === null) priced = false; else total += u; }
  for (const l of liquid) { const u = usd(l.assets, vaultById(l.vault)!.asset, prices); if (u === null) priced = false; else total += u; }
  const rewardsUsd = usd(rewards, "STRK", prices);
  const pending = (wd ?? []).filter((w) => !w.claimed);

  return (
    <main>
      <Header title="Stake" onBack={onBack} right={
        <button type="button" class="icon-btn" onClick={() => setTick((t) => t + 1)} aria-label="Refresh" title="Refresh"><Icon name="rotate" /></button>
      } />
      <section class="stack stk">
        <div class="stk-summary">
          <span class="label">Staked</span>
          <b class="stk-summary__total num">{!ov ? <span class="skeleton" style={{ width: "7ch" }} /> : priced ? fmtUsd(total) : `${positions.length + liquid.length} position${positions.length + liquid.length === 1 ? "" : "s"}`}</b>
          <div class="stk-summary__rewards">
            <span>Rewards to claim</span>
            <b class="num">{!ov ? <span class="skeleton" style={{ width: "5ch" }} /> : <>{amt(rewards, 18)} STRK{rewardsUsd !== null && rewards > 0n ? <small> · {fmtUsd(rewardsUsd)}</small> : null}</>}</b>
          </div>
          {rewards > 0n && (
            <Btn kind="ghost" onClick={() => review({ kind: "claim", pools: claimable.slice(0, 12).map((p) => p.pool) }, {
              title: `Claim ${amt(rewards, 18)} STRK`, cta: "Sign and claim", back: { name: "home" },
              lines: [["From", `${claimable.length} position${claimable.length === 1 ? "" : "s"}`], ["Paid to", "This account"]],
            })}>Claim all rewards</Btn>
          )}
        </div>

        {loadErr && <Err msg={loadErr} />}
        {!ov && !loadErr && <p class="hint center-text">Reading your stake from the staking contracts. The first look checks every pool and can take about 20 seconds.</p>}
        {ov?.paused && <div class="warn"><b>Staking is paused by the protocol.</b> New stakes and withdrawals wait until it resumes.</div>}

        {(positions.length > 0 || liquid.length > 0 || pending.length > 0) && <h2 class="list-h">Your staking</h2>}
        {positions.map((p) => <PositionCard key={p.pool} p={p} ov={ov!} me={account.address} onAction={(kind) => {
          const sym = symOf(p.token), d = decOf(p.token);
          if (kind === "claim") return review({ kind: "claim", pools: [p.pool] }, { title: `Claim ${amt(p.unclaimed, 18)} STRK`, cta: "Sign and claim", back: { name: "home" }, lines: [["Validator", shortAddr(p.staker)], ["Paid to", "This account"]] });
          if (kind === "withdraw") return review({ kind: "withdraw", pool: p.pool }, { title: `Withdraw ${amt(p.unpoolAmount, d)} ${sym}`, cta: "Sign and withdraw", back: { name: "home" }, lines: [["Validator", shortAddr(p.staker)], ["Back to", "This account"]] });
          if (kind === "cancel") return review({ kind: "cancelUnstake", pool: p.pool }, { title: `Keep ${amt(p.unpoolAmount, d)} ${sym} staked`, cta: "Sign and cancel unstaking", back: { name: "home" }, lines: [["Validator", shortAddr(p.staker)]], note: "The amount on its way out goes back to earning rewards. Nothing moves out of your stake." });
          if (kind === "unstake") return go({ name: "amount", op: { kind: "unstake", pos: p } });
          const v: ValidatorView = { staker: p.staker, commission: p.commission, ownStake: "0", pools: [{ pool: p.pool, token: p.token, amount: "0" }] };
          return go({ name: "amount", op: { kind: "delegate", token: p.token, pool: p.pool, v } });
        }} />)}
        {liquid.map((l) => <LiquidCard key={l.vault} l={l} ov={ov!} onRedeem={() => go({ name: "amount", op: { kind: "redeem", vault: l.vault } })} onAdd={() => go({ name: "amount", op: { kind: "deposit", vault: l.vault } })} />)}
        {pending.map((w) => {
          const v = vaultById(w.vault)!;
          const ready = Date.now() / 1000 >= w.claimableAt;
          return (
            <div class="stk-pos" key={w.vault + w.id}>
              <div class="stk-pos__head">
                <Mark id={v.asset} />
                <span class="stk-pos__name"><b class="num">{amt(w.assets, decOf(v.asset))} {symOf(v.asset)}</b><small>Redeeming from Endur · requested {dateText(w.requestedAt)}</small></span>
              </div>
              <p class="stk-status stk-status--wait">{ready
                ? "Endur has not paid this out yet. You can claim it yourself now."
                : `Endur pays it to this account on its own, usually within hours to 2 days. Its queue says by ${dateText(w.claimableAt)} at the latest.`}</p>
              {ready && <div class="stk-pos__acts"><Btn kind="ghost" onClick={() => review({ kind: "liquidClaim", vault: w.vault, requestId: w.id }, { title: `Claim ${amt(w.assets, decOf(v.asset))} ${symOf(v.asset)}`, cta: "Sign and claim", back: { name: "home" }, lines: [["From", `Endur ${v.symbol} withdraw queue`], ["Request", `#${w.id}`]] })}>Claim</Btn></div>}
            </div>
          );
        })}
        <Err msg={err} />

        <h2 class="list-h">Start staking</h2>
        <button type="button" class="stk-opt" onClick={() => go({ name: "pick", btc: false })}>
          <Mark id="STRK" size={36} />
          <span class="stk-opt__text"><b>STRK with a validator</b><small>Earn STRK rewards from the network. Unstaking takes {waitText(ov?.exitWaitS ?? 604_800)}.</small></span>
          <Icon name="chevron" size={16} />
        </button>
        <button type="button" class="stk-opt" onClick={() => go({ name: "liquid" })}>
          <Mark id="xSTRK" size={36} />
          <span class="stk-opt__text"><b>Liquid staking with Endur</b><small>Get xSTRK (or xBTC) right away; it grows in value. Redeeming usually takes hours to 2 days.</small></span>
          <Icon name="chevron" size={16} />
        </button>
        <button type="button" class="stk-opt" onClick={() => go({ name: "pick", btc: true })}>
          <Mark id="WBTC" size={36} />
          <span class="stk-opt__text"><b>Bitcoin with a validator</b><small>Stake WBTC, tBTC, SolvBTC or strkBTC. Rewards are paid in STRK. Unstaking takes {waitText(ov?.exitWaitS ?? 604_800)}.</small></span>
          <Icon name="chevron" size={16} />
        </button>
        <p class="hint">Your stake stays in Starknet's staking contracts (or Endur's), never with AetherBase. Rewards are not guaranteed: a validator can go offline or raise its commission. Endur is a separate protocol with its own contracts and risks.</p>
      </section>
    </main>
  );
}

function PositionCard({ p, ov, me, onAction }: { p: PositionView; ov: StakingOverview; me: string; onAction: (k: "claim" | "unstake" | "withdraw" | "cancel" | "add") => unknown }) {
  const d = decOf(p.token), sym = symOf(p.token);
  const now = Date.now() / 1000;
  const unpool = big(p.unpoolAmount);
  const ready = unpool > 0n && p.unpoolTime !== null && p.unpoolTime <= now;
  const value = usd(big(p.amount) + unpool, p.token, ov.prices);
  const mine = BigInt(p.rewardAddress) === BigInt(me);
  return (
    <div class="stk-pos">
      <div class="stk-pos__head">
        <Mark id={p.token} />
        <span class="stk-pos__name"><b class="num">{amt(big(p.amount) + unpool, d)} {sym}</b><small>Validator <a href={EXPLORER_CONTRACT + p.staker} target="_blank" rel="noreferrer">{shortAddr(p.staker)}</a></small></span>
        {value !== null && <span class="stk-pos__usd num">{fmtUsd(value)}</span>}
      </div>
      <dl class="stk-pos__rows">
        <dt>Rewards</dt><dd class="num">{amt(p.unclaimed, 18)} STRK</dd>
        <dt>Commission</dt><dd class="num">{commissionText(p.commission)}</dd>
        {unpool > 0n && <><dt>Unstaking</dt><dd class="num">{amt(unpool, d)} {sym}</dd></>}
      </dl>
      {p.validatorGone && <p class="stk-status stk-status--warn">This validator has left the network. Your stake earns nothing: unstake it and withdraw.</p>}
      {p.validatorExiting && !p.validatorGone && <p class="stk-status stk-status--warn">This validator is leaving. New stake is refused; unstake to move your {sym} elsewhere.</p>}
      {!mine && <p class="stk-status stk-status--warn">Rewards for this position go to {shortAddr(p.rewardAddress)}, not this account.</p>}
      {unpool > 0n && (ready
        ? <p class="stk-status stk-status--ok">The waiting period is over: withdraw {amt(unpool, d)} {sym} to your account.</p>
        : <p class="stk-status stk-status--wait">{amt(unpool, d)} {sym} can be withdrawn on {dateText(p.unpoolTime!)} ({waitText(p.unpoolTime! - now)} left). It earns nothing meanwhile.</p>)}
      <div class="stk-pos__acts">
        {ready && <Btn onClick={() => onAction("withdraw")}>Withdraw</Btn>}
        {big(p.unclaimed) > 0n && mine && <Btn kind="ghost" onClick={() => onAction("claim")}>Claim</Btn>}
        {big(p.amount) > 0n && <Btn kind="ghost" onClick={() => onAction("unstake")}>Unstake</Btn>}
        {unpool > 0n && !ready && !p.validatorGone && <Btn kind="ghost" onClick={() => onAction("cancel")}>Keep staked</Btn>}
        {!p.validatorGone && !p.validatorExiting && ov.open.includes(p.token) && <Btn kind="ghost" onClick={() => onAction("add")}>Add</Btn>}
      </div>
    </div>
  );
}

function LiquidCard({ l, ov, onRedeem, onAdd }: { l: LiquidView; ov: StakingOverview; onRedeem: () => void; onAdd: () => void }) {
  const v = vaultById(l.vault)!;
  const value = usd(l.assets, v.asset, ov.prices);
  return (
    <div class="stk-pos">
      <div class="stk-pos__head">
        <Mark id={l.vault} />
        <span class="stk-pos__name"><b class="num">{amt(l.shares, v.decimals)} {v.symbol}</b><small>Endur liquid staking · worth {amt(l.assets, decOf(v.asset))} {symOf(v.asset)}</small></span>
        {value !== null && <span class="stk-pos__usd num">{fmtUsd(value)}</span>}
      </div>
      <p class="stk-status">Rewards are added to the value of {v.symbol}; there is nothing to claim.</p>
      <div class="stk-pos__acts">
        <Btn kind="ghost" onClick={onRedeem} disabled={l.paused}>Redeem</Btn>
        <Btn kind="ghost" onClick={onAdd} disabled={l.paused}>Add</Btn>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- choosing where to stake

function PickValidator({ btc, ov, onBack, onPick }: { btc: boolean; ov: StakingOverview | null; onBack: () => void; onPick: (v: ValidatorView, token: StakeTokenId, pool: string) => void }) {
  const tokens = STAKING_TOKEN_ORDER.filter((t) => t.btc === btc && (!ov || ov.open.includes(t.id)));
  const held = tokens.find((t) => big(ov?.balances[t.id]) > 0n);
  const [token, setToken] = useState<StakeTokenId>(btc ? (held ?? tokens[0] ?? tokenById("WBTC")).id : "STRK");
  const [list, setList] = useState<ValidatorView[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => { rpc<ValidatorView[]>("stakingValidators").then(setList).catch((e) => setErr(errMsg(e))); }, []);
  const d = decOf(token);
  const rows = useMemo(() => (list ?? [])
    .map((v) => ({ v, pool: v.pools.find((p) => p.token === token) }))
    .filter((r) => r.pool && (!q.trim() || r.v.staker.toLowerCase().includes(q.trim().toLowerCase().replace(/^0x0*/, ""))))
    .sort((a, b) => (big(b.pool!.amount) > big(a.pool!.amount) ? 1 : big(b.pool!.amount) < big(a.pool!.amount) ? -1 : 0)), [list, token, q]);
  const myPools = new Set((ov?.positions ?? []).map((p) => BigInt(p.pool).toString()));
  return (
    <main>
      <Header title={btc ? "Stake Bitcoin" : "Choose a validator"} onBack={onBack} />
      <section class="stack">
        {btc && (
          <div class="chips" role="radiogroup" aria-label="Token to stake">
            {tokens.map((t) => (
              <label class="chip-opt" key={t.id}><input type="radio" name="btc-token" checked={token === t.id} onChange={() => setToken(t.id)} />{t.symbol}{big(ov?.balances[t.id]) > 0n ? ` · ${amt(ov!.balances[t.id]!, t.decimals)}` : ""}</label>
            ))}
          </div>
        )}
        {btc && ov && big(ov.balances[token]) === 0n && <p class="notice"><Icon name="info" size={16} /><span>You hold no {symOf(token)} in this account. Swap or receive some first.</span></p>}
        <input type="search" spellcheck={false} autoComplete="off" placeholder="Search by address" aria-label="Search validators" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
        <p class="hint">Commission is the share of rewards the validator keeps. Validators have no names on chain: open one on Voyager to see who runs it.</p>
        {!list && !err && <ul class="assets" aria-label="Loading">{[0, 1, 2, 3, 4].map((i) => <li class="asset" key={i}><span class="skeleton asset__glyph" /><span class="asset__name"><span class="skeleton" style={{ width: "12ch" }} /><small><span class="skeleton" style={{ width: "16ch" }} /></small></span></li>)}</ul>}
        {list && rows.length === 0 && <p class="muted">{q ? "No validator matches." : `No validator takes ${symOf(token)} right now.`}</p>}
        {rows.length > 0 && (
          <ul class="assets" aria-label="Validators">
            {rows.map(({ v, pool }) => (
              <li class="asset" key={v.staker}>
                <button type="button" class="asset__pick" onClick={() => onPick(v, token, pool!.pool)}>
                  <SkyDot seed={v.staker} size={36} />
                  <span class="asset__name"><code class="stk-addr">{shortAddr(v.staker)}</code><small>{commissionText(v.commission)} commission{myPools.has(BigInt(pool!.pool).toString()) ? " · you stake here" : ""}</small></span>
                  <span class="asset__value"><b class="num">{compact(pool!.amount, d)}</b><small>{symOf(token)} delegated</small></span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <Err msg={err} />
      </section>
    </main>
  );
}

function PickVault({ ov, onBack, onPick }: { ov: StakingOverview | null; onBack: () => void; onPick: (v: VaultId) => void }) {
  return (
    <main>
      <Header title="Liquid staking" onBack={onBack} />
      <section class="stack">
        <p class="lede">Endur stakes for you across validators and gives you a token (xSTRK, or xWBTC and friends for Bitcoin) that grows in value as rewards come in. You can swap or send it any time. {ENDUR_FEE_NOTE}</p>
        <ul class="assets" aria-label="Endur vaults">
          {ENDUR_VAULTS.map((v) => {
            const l = ov?.liquid.find((x) => x.vault === v.id);
            const bal = ov?.balances[v.asset];
            const closed = !!l?.paused || (ov ? !ov.open.includes(v.asset) : false);
            const rate = l && big(l.rate) > 0n ? amt(big(l.rate) * 10n ** BigInt(decOf(v.asset)) / 10n ** 18n, decOf(v.asset)) : null;
            return (
              <li class="asset" key={v.id}>
                <button type="button" class="asset__pick" disabled={closed} onClick={() => onPick(v.id)}>
                  <Mark id={v.id} size={36} />
                  <span class="asset__name">{v.symbol}<small>{closed ? `Not taking ${symOf(v.asset)} right now` : rate ? `1 ${v.symbol} = ${rate} ${symOf(v.asset)}` : `Stake ${symOf(v.asset)}`}</small></span>
                  <span class="asset__value">{bal !== undefined && <><b class="num">{amt(bal, decOf(v.asset))}</b><small>{symOf(v.asset)} you hold</small></>}</span>
                </button>
              </li>
            );
          })}
        </ul>
        <p class="hint">Redeeming goes through Endur's queue: usually a few hours to 2 days, longer (up to about 7 days) when many people redeem at once. To exit at once, swap xSTRK on the Swap screen instead, at the market price.</p>
      </section>
    </main>
  );
}

// ---------------------------------------------------------------- amount

function Amount({ op, ov, err, onBack, onReview, self }: {
  op: Op; ov: StakingOverview; err: string | null; onBack: () => void; self: View;
  onReview: (a: StakingAction, r: Omit<Extract<View, { name: "review" }>, "name" | "quote">) => Promise<void>;
}) {
  const [value, setValue] = useState("");
  const wait = waitText(ov.exitWaitS);
  // What is entered and where it comes from.
  const id: StakeTokenId | VaultId = op.kind === "delegate" ? op.token : op.kind === "unstake" ? op.pos.token : op.kind === "deposit" ? vaultById(op.vault)!.asset : op.vault;
  const d = decOf(id), sym = symOf(id);
  const max: bigint = op.kind === "unstake" ? big(op.pos.amount) + big(op.pos.unpoolAmount) : big(ov.balances[id]);
  const wei = useMemo(() => { try { const w = parseUnits(value || "0", d); return w > 0n ? w : null; } catch { return null; } }, [value, d]);
  const tooMuch = wei !== null && wei > max;
  const vault = op.kind === "deposit" || op.kind === "redeem" ? vaultById(op.vault)! : null;
  const rate = vault ? big(ov.liquid.find((l) => l.vault === vault.id)?.rate) : 0n;
  const priceId: StakeTokenId = vault ? vault.asset : (id as StakeTokenId);
  const worth = wei === null ? null : usd(op.kind === "redeem" ? (wei * rate) / 10n ** 18n : wei, priceId, ov.prices);
  const setMax = () => {
    const keep = id === "STRK" && op.kind !== "unstake" ? FEE_RESERVE : 0n;
    const w = max > keep ? max - keep : 0n;
    setValue(w > 0n ? formatUnits(w, d, d).replace(/,/g, "") : "");
  };

  let title = "", label = "You stake", cta = "Review", info: ComponentChildren = null;
  if (op.kind === "delegate") {
    title = `Stake ${sym}`;
    info = (
      <dl class="swap-details stk-info">
        <dt>Validator</dt><dd><a href={EXPLORER_CONTRACT + op.v.staker} target="_blank" rel="noreferrer">{shortAddr(op.v.staker)}</a></dd>
        <dt>Commission</dt><dd class="num">{commissionText(op.v.commission)} of rewards</dd>
        <dt>Rewards</dt><dd>In STRK, claim any time</dd>
        <dt>To get it back</dt><dd>Unstake, wait {wait}, withdraw</dd>
      </dl>
    );
  } else if (op.kind === "unstake") {
    title = "Unstake";
    label = "You unstake";
    const had = big(op.pos.unpoolAmount);
    info = (
      <>
        <p class="stk-wait"><Icon name="history" size={16} /><span>The amount stops earning now. You can withdraw it in {wait}, on about {dateText(Date.now() / 1000 + ov.exitWaitS)}.</span></p>
        {had > 0n && <div class="warn">You already asked to unstake {amt(had, d)} {sym}. This request replaces that one, and the {wait} start again. Enter the total you want out.</div>}
      </>
    );
  } else if (op.kind === "deposit") {
    title = `Stake ${sym} with Endur`;
    const out = wei !== null && rate > 0n ? (wei * 10n ** 18n) / rate : null;
    info = (
      <dl class="swap-details stk-info">
        <dt>You get now</dt><dd class="num">{out !== null ? `≈ ${amt(out, vault!.decimals)} ${vault!.symbol}` : vault!.symbol}</dd>
        <dt>Rewards</dt><dd>Added to {vault!.symbol}'s value</dd>
        <dt>Endur fee</dt><dd>15% of rewards</dd>
        <dt>To get {sym} back</dt><dd>Redeem: hours to 2 days, up to ~7</dd>
      </dl>
    );
  } else {
    title = `Redeem ${vault!.symbol}`;
    label = "You redeem";
    const out = wei !== null ? (wei * rate) / 10n ** 18n : null;
    info = (
      <>
        <dl class="swap-details stk-info"><dt>You receive later</dt><dd class="num">{out !== null ? `≈ ${amt(out, decOf(vault!.asset))} ${symOf(vault!.asset)}` : symOf(vault!.asset)}</dd></dl>
        <p class="stk-wait"><Icon name="history" size={16} /><span>Your {vault!.symbol} leaves now. Endur sends the {symOf(vault!.asset)} to this account on its own, usually within a few hours to 2 days, and up to about 7 days when many people redeem. Need it at once? Swap {vault!.symbol} instead.</span></p>
      </>
    );
  }

  const go = () => {
    if (wei === null || tooMuch) return;
    const amount = wei.toString();
    const shown = `${amt(wei, d)} ${sym}`;
    if (op.kind === "delegate") {
      return onReview({ kind: "delegate", pool: op.pool, amount }, {
        title: `Stake ${shown}`, cta: "Sign and stake", back: self,
        lines: [["Validator", shortAddr(op.v.staker)], ["Commission", commissionText(op.v.commission)], ["Approval", `Exactly ${shown}, for this pool only`]],
        note: `Unstaking takes ${wait}: your ${sym} earns nothing during that time and can then be withdrawn.`,
      });
    }
    if (op.kind === "unstake") {
      return onReview({ kind: "unstake", pool: op.pos.pool, amount }, {
        title: `Unstake ${shown}`, cta: "Sign and unstake", back: self,
        lines: [["Validator", shortAddr(op.pos.staker)], ["Withdraw from", dateText(Date.now() / 1000 + ov.exitWaitS)]],
        note: `Nothing arrives yet. In ${wait}, come back here and tap Withdraw to move the ${sym} to your account.`,
      });
    }
    if (op.kind === "deposit") {
      return onReview({ kind: "liquidDeposit", vault: vault!.id, amount }, {
        title: `Stake ${shown} with Endur`, cta: "Sign and stake", back: self,
        lines: [["You get", vault!.symbol], ["Approval", `Exactly ${shown}, for Endur's ${vault!.symbol} vault`]],
        note: `Getting ${sym} back means redeeming ${vault!.symbol}: usually hours to 2 days, up to about 7 days.`,
      });
    }
    return onReview({ kind: "liquidRedeem", vault: vault!.id, shares: amount }, {
      title: `Redeem ${shown}`, cta: "Sign and redeem", back: self,
      lines: [["You receive", `${symOf(vault!.asset)}, later`], ["Paid by", "Endur's withdraw queue"]],
      note: `Endur pays the ${symOf(vault!.asset)} to this account automatically, usually within hours to 2 days, up to about 7 days. It shows on the Stake screen until then.`,
    });
  };

  let btn = cta;
  if (wei === null) btn = "Enter an amount";
  else if (tooMuch) btn = op.kind === "unstake" ? "More than your stake" : `Not enough ${sym}`;

  return (
    <main>
      <Header title={title} onBack={onBack} />
      <section class="stack swap">
        <div class="swap-card">
          <div class="swap-card__top"><span class="label">{label}</span>
            <span class="swap-card__bal">{op.kind === "unstake" ? "Staked" : "Balance"} <span class="num">{amt(max, d)}</span>
              {max > 0n && <button type="button" class="link-btn" onClick={setMax}>Max</button>}
            </span>
          </div>
          <div class="swap-card__main">
            <input class={`swap-input num${tooMuch ? " is-bad" : ""}`} inputMode="decimal" autoComplete="off" placeholder="0" autoFocus aria-label={`Amount of ${sym}`} value={value}
              onInput={(e) => { const v = cleanAmount((e.target as HTMLInputElement).value, d); (e.target as HTMLInputElement).value = v; setValue(v); }} />
            <span class="tok-btn stk-tok"><Mark id={id} size={24} /><span>{sym}</span></span>
          </div>
          <div class="swap-card__foot">{worth !== null ? <span class="num">{fmtUsd(worth)}</span> : <span>&nbsp;</span>}</div>
        </div>
        {info}
        <Btn disabled={wei === null || tooMuch} onClick={go}>{btn}</Btn>
        <Err msg={err} />
      </section>
    </main>
  );
}
