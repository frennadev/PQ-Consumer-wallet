// Stake screen: positions and rewards, then three ways in: STRK with a validator (native
// delegation), liquid STRK or BTC with Endur, and BTC with a validator. Every action is read and
// built by the background (staking-chain.ts), simulated, and shown here for review before signing.
// Waiting periods are said in plain words wherever money is locked.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Fragment, type ComponentChildren } from "preact";
import { rpc } from "./rpc.js";
import { Btn, Err, FeeBox, Header, SigningChoice, SkyDot, TokenEffects, TokenIcon, fmtUsd } from "./components.js";
import { ECDSA_WARNING, HOLD_STAKE, JUST_UPGRADED, UPGRADE_FIRST, ecdsaOnlyLabel, signingGate, upgradedDuringReview } from "../shared/signing-policy.js";
import { Icon } from "./icons.js";
import {
  ENDUR_VAULTS, STAKING_TOKEN_ORDER, aprAfterCommission, commissionText, rateText, tokenById, vaultById, waitText,
  type LiquidView, type PositionView, type StakeTokenId, type StakingAction, type StakingMax, type StakingOverview, type ValidatorView,
  type VaultId, type WithdrawalView, type WithdrawalsView,
} from "../background/staking.js";
import { formatUnits, parseUnits, shortAddr } from "../shared/format.js";
import type { AccountView, FeeQuote } from "../shared/types.js";
import { EXPLORER_CONTRACT, EXPLORER_TX } from "../shared/types.js";

type Quote = FeeQuote & { historyLabel: string; target?: string; releaseAt?: number };
type TxState = "pending" | "unknown" | "succeeded" | "reverted" | "rejected";
/** A sent staking transaction being followed until it lands (its card shows "Pending"). */
interface Pending { tx: string; target: string; state: TxState }
const ENDUR_FEE_NOTE = "Endur keeps 15% of the rewards (its performance fee); there is no fee on the amount you stake or redeem.";
const MAX_CLAIM = 12;

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const big = (v: string | undefined) => { try { return BigInt(v ?? "0"); } catch { return 0n; } };
const same = (a: string | undefined, b: string | undefined) => { try { return !!a && !!b && BigInt(a) === BigInt(b); } catch { return false; } };
const decOf = (id: StakeTokenId | VaultId) => (STAKING_TOKEN_ORDER.find((t) => t.id === id)?.decimals ?? vaultById(id)?.decimals ?? 18);
const symOf = (id: StakeTokenId | VaultId) => (STAKING_TOKEN_ORDER.find((t) => t.id === id)?.symbol ?? vaultById(id)?.symbol ?? id);
const dateText = (t: number) => new Date(t * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
/** "just now", "40 s ago", "3 min ago", "2 h ago". */
function agoText(at: number): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 10) return "just now";
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} d ago`;
}
/** When an unstake started now is expected to be withdrawable (the chain's own date shows on the card after). */
function expectedRelease(pos: PositionView, exitWaitS: number): number {
  const now = Math.floor(Date.now() / 1000);
  if (pos.validatorGone) return now;
  if (pos.validatorExiting && pos.validatorExitTime) return Math.max(now, Math.min(pos.validatorExitTime, now + exitWaitS));
  return now + exitWaitS;
}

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
  | { kind: "switch"; pos: PositionView; toPool: string; v: ValidatorView }
  | { kind: "deposit"; vault: VaultId }
  | { kind: "redeem"; vault: VaultId };

type View =
  | { name: "home" }
  | { name: "pick"; btc: boolean; from?: PositionView }
  | { name: "liquid" }
  | { name: "amount"; op: Op }
  | { name: "review"; quote: Quote; title: string; lines: [string, ComponentChildren][]; note?: string; cta: string; back: View }
  | { name: "sent"; tx: string; title: string; note: string };

/** The status line of a sent transaction, as it lands. */
function TxLine({ state }: { state: TxState }) {
  return (
    <p class="tx-state" role="status">
      {state === "succeeded" ? <><Icon name="check" size={14} />Confirmed on Starknet</>
        : state === "reverted" ? <><Icon name="alert" size={14} />It reverted: only the fee was paid. See Voyager for the reason.</>
          : state === "rejected" ? <><Icon name="alert" size={14} />The network did not accept it. Nothing was paid.</>
            : <><span class="spinner spinner--xs" aria-hidden="true" />Waiting for it to land. You can close this window.</>}
    </p>
  );
}

/** A short inline problem with a retry link (reads that failed are said, never shown as empty). */
function ReadProblem({ children, action, onAction }: { children: ComponentChildren; action: string; onAction: () => void }) {
  return (
    <p class="stk-problem" role="status">
      <Icon name="info" size={16} />
      <span>{children}</span>
      <button type="button" class="link-btn" onClick={onAction}>{action}</button>
    </p>
  );
}

export function Stake({ account, onBack, onUpgrade, onRefresh }: { account: AccountView; onBack: () => void; onUpgrade?: () => void; onRefresh?: () => void }) {
  const gate = signingGate(account);
  const [view, setView] = useState<View>({ name: "home" });
  const [ov, setOv] = useState<StakingOverview | null>(null);
  /** The overview shown is the saved one from the last visit (a fresh read is on its way or failed). */
  const [stale, setStale] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [rescanning, setRescanning] = useState(false);
  const [wd, setWd] = useState<WithdrawalsView | null>(null);
  const [wdErr, setWdErr] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  /** How followed transactions ended (the "sent" screen keeps saying it after the chip goes). */
  const [landed, setLanded] = useState<Record<string, TxState>>({});
  const [err, setErr] = useState<string | null>(null);
  const freshIn = useRef(false);

  // The last overview first (public chain data kept in storage), then a fresh read.
  useEffect(() => {
    let live = true;
    rpc<StakingOverview | null>("stakingSaved", { id: account.id })
      .then((o) => { if (live && o && !freshIn.current) { setOv(o); setStale(true); } })
      .catch(() => {});
    return () => { live = false; };
  }, [account.id]);

  useEffect(() => {
    let live = true;
    setLoadErr(null); setLoading(true); setWdErr(null);
    rpc<StakingOverview>("stakingOverview", { id: account.id, fresh: tick > 0 })
      .then((o) => { if (live) { freshIn.current = true; setOv(o); setStale(false); } })
      .catch((e) => { if (live) setLoadErr(errMsg(e)); })
      .finally(() => { if (live) setLoading(false); });
    rpc<WithdrawalsView>("stakingWithdrawals", { id: account.id })
      .then((w) => { if (live) setWd(w); })
      .catch((e) => { if (live) setWdErr(errMsg(e)); });
    return () => { live = false; };
  }, [account.id, tick]);

  // A sent transaction: follow it until it lands, then read everything again.
  useEffect(() => {
    if (!pending || (pending.state !== "pending" && pending.state !== "unknown")) return;
    let live = true, n = 0;
    let timer: ReturnType<typeof setTimeout>;
    const poll = () => rpc<{ hash: string; state: TxState }[]>("pendingStatus", { id: account.id }).then((list) => {
      if (!live) return;
      const mine = list.find((x) => same(x.hash, pending.tx));
      const state = mine?.state ?? "unknown";
      if (state === "pending" || state === "unknown") {
        if (++n < 60) timer = setTimeout(poll, 4_000);
        else { setPending(null); setTick((t) => t + 1); }
        return;
      }
      setPending({ ...pending, state });
      setLanded((m) => ({ ...m, [pending.tx]: state }));
      setTick((t) => t + 1);
    }).catch(() => { if (live && ++n < 60) timer = setTimeout(poll, 4_000); });
    timer = setTimeout(poll, 2_500);
    return () => { live = false; clearTimeout(timer); };
  }, [pending?.tx, pending?.state, account.id]);
  // Once the fresh read after landing is in, the card loses its chip.
  useEffect(() => { if (pending && pending.state !== "pending" && pending.state !== "unknown" && !loading) setPending(null); }, [loading]);

  const go = (v: View) => { document.body.dataset.dir = "fwd"; setErr(null); setView(v); };
  const home = () => { document.body.dataset.dir = "back"; setErr(null); setView({ name: "home" }); };
  const refresh = () => setTick((t) => t + 1);
  const rescan = async () => {
    setRescanning(true); setLoadErr(null);
    try {
      freshIn.current = true;
      setOv(await rpc<StakingOverview>("stakingRescan", { id: account.id })); setStale(false);
      setWdErr(null);
      rpc<WithdrawalsView>("stakingWithdrawals", { id: account.id }).then(setWd).catch((e) => setWdErr(errMsg(e)));
    }
    catch (e) { setLoadErr(errMsg(e)); }
    finally { setRescanning(false); }
  };

  /** Prepare (simulate) an action and open the review. `r` may use the quote (e.g. its release date). */
  const review = async (action: StakingAction, r: Omit<Extract<View, { name: "review" }>, "name" | "quote"> | ((q: Quote) => Omit<Extract<View, { name: "review" }>, "name" | "quote">)) => {
    setErr(null);
    if (signingGate(account).kind === "hold-upgrading") { setErr(HOLD_STAKE); return; }
    try {
      const quote = await rpc<Quote>("prepareStaking", { id: account.id, action });
      go({ name: "review", quote, ...(typeof r === "function" ? r(quote) : r) });
    } catch (e) { setErr(errMsg(e)); }
  };

  if (view.name === "sent") {
    return (
      <main>
        <Header title="Stake" onBack={() => home()} />
        <section class="result">
          {(() => {
            const state: TxState = landed[view.tx] ?? (pending && same(pending.tx, view.tx) ? pending.state : "unknown");
            return (
              <>
                <span class="result__icon"><Icon name={state === "reverted" || state === "rejected" ? "alert" : "check"} size={28} /></span>
                <h2 class="result__title">{view.title}</h2>
                <p class="muted">{view.note}</p>
                <TxLine state={state} />
              </>
            );
          })()}
          <a class="btn ghost" href={EXPLORER_TX + view.tx} target="_blank" rel="noreferrer">View on Voyager<Icon name="external" size={14} /></a>
          <Btn onClick={() => home()}>Done</Btn>
        </section>
      </main>
    );
  }

  if (view.name === "review") {
    const back = () => { rpc("drop", { prepId: view.quote.prepId }).catch(() => {}); setErr(null); setView(view.back); };
    const signStake = async (ecdsaOnly: boolean) => {
      setErr(null);
      try {
        const tx = await rpc<string>("send", { prepId: view.quote.prepId, ...(ecdsaOnly ? { ecdsaOnly: true } : {}) });
        setPending({ tx, target: view.quote.target ?? "", state: "pending" });
        go({ name: "sent", tx, title: view.cta.replace(/^Sign and /, "").replace(/^./, (c) => c.toUpperCase()) + " sent", note: view.note ?? "The Stake screen updates once the network includes it, usually within seconds." });
      } catch (e) {
        const m = errMsg(e);
        if (upgradedDuringReview(m)) {
          rpc("drop", { prepId: view.quote.prepId }).catch(() => {});
          setView(view.back);
          setErr(JUST_UPGRADED);
          onRefresh?.();
          return;
        }
        setErr(/still finishing/i.test(m) ? HOLD_STAKE : m);
      }
    };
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
          <FeeBox quote={view.quote} strkUsd={ov?.prices.STRK} />
          {gate.kind === "hold-upgrading" ? (
            <p class="notice notice--warn small"><Icon name="alert" size={14} /><span>{HOLD_STAKE}</span></p>
          ) : gate.kind === "ecdsa-warn" ? (
            <SigningChoice verb="stake" ecdsaLabel={ecdsaOnlyLabel("stake", view.cta)} onUpgrade={onUpgrade ? () => { rpc("drop", { prepId: view.quote.prepId }).catch(() => {}); onUpgrade(); } : undefined} onEcdsa={() => signStake(true)} />
          ) : (
            <Btn keepLabel onClick={() => signStake(false)}>{view.cta}</Btn>
          )}
          <p class="hint center-text">{gate.kind === "ecdsa-warn" ? "The wallet simulated it first: the token changes above are what it does." : "Signed on this device with your account's keys. The wallet simulated it first: the token changes above are what it does."}</p>
          <Err msg={err} />
        </section>
      </main>
    );
  }

  if (view.name === "pick") {
    const from = view.from;
    return <PickValidator btc={view.btc} ov={ov} from={from} onBack={() => home()} onPick={(v, token, pool) => go({ name: "amount", op: from ? { kind: "switch", pos: from, toPool: pool, v } : { kind: "delegate", token, pool, v } })} />;
  }
  if (view.name === "liquid") return <PickVault ov={ov} onBack={() => home()} onPick={(vault) => go({ name: "amount", op: { kind: "deposit", vault } })} />;
  if (view.name === "amount") return <Amount op={view.op} ov={ov} loadErr={loadErr} onRetry={refresh} account={account} err={err} onBack={() => home()} onReview={review} self={view} />;

  // ---------------------------------------------------------------- home
  const prices = ov?.prices ?? {};
  const positions = ov?.positions ?? [];
  const liquid = (ov?.liquid ?? []).filter((l) => big(l.shares) > 0n);
  const claimable = positions
    .filter((p) => big(p.unclaimed) > 0n && same(p.rewardAddress, account.address))
    .sort((a, b) => (big(b.unclaimed) > big(a.unclaimed) ? 1 : big(b.unclaimed) < big(a.unclaimed) ? -1 : 0));
  const rewards = claimable.reduce((s, p) => s + big(p.unclaimed), 0n);
  // One claim transaction takes at most MAX_CLAIM positions: the biggest first, and it says so.
  const batch = claimable.slice(0, MAX_CLAIM);
  const batchTotal = batch.reduce((s, p) => s + big(p.unclaimed), 0n);
  let total = 0;
  let priced = !!ov;
  for (const p of positions) { const u = usd(big(p.amount) + big(p.unpoolAmount), p.token, prices); if (u === null) priced = false; else total += u; }
  for (const l of liquid) { const u = usd(l.assets, vaultById(l.vault)!.asset, prices); if (u === null) priced = false; else total += u; }
  const rewardsUsd = usd(rewards, "STRK", prices);
  const requests = (wd?.items ?? []).filter((w) => !w.claimed);
  const waiting = !ov && !loadErr;
  const failed = !ov && !!loadErr;
  const isPending = (target: string) => !!pending && same(pending.target, target) && (pending.state === "pending" || pending.state === "unknown");

  return (
    <main>
      <Header title="Stake" onBack={onBack} right={
        <button type="button" class="icon-btn" onClick={refresh} disabled={loading} aria-label="Refresh" title="Refresh">{loading && ov ? <span class="spinner spinner--xs" aria-hidden="true" /> : <Icon name="rotate" />}</button>
      } />
      <section class="stack stk">
        {gate.kind === "ecdsa-warn" && (
          <>
            <p class="notice notice--warn small"><Icon name="alert" size={14} /><span>{ECDSA_WARNING.stake}</span></p>
            {onUpgrade && <Btn onClick={onUpgrade}>{UPGRADE_FIRST}</Btn>}
          </>
        )}
        <div class="stk-summary">
          <span class="label">Staked</span>
          <b class="stk-summary__total num">{waiting ? <span class="skeleton" style={{ width: "7ch" }} /> : failed ? "—" : priced ? fmtUsd(total) : plural(positions.length + liquid.length, "position")}</b>
          <div class="stk-summary__rewards">
            <span>Rewards to claim</span>
            <b class="num">{waiting ? <span class="skeleton" style={{ width: "5ch" }} /> : failed ? "—" : <>{amt(rewards, 18)} STRK{rewardsUsd !== null && rewards > 0n ? <small> · {fmtUsd(rewardsUsd)}</small> : null}</>}</b>
          </div>
          {ov && (stale || loading) && <span class="stk-updated" role="status">{loading ? <span class="spinner spinner--xs" aria-hidden="true" /> : null}Updated {agoText(ov.at)}{loading ? " · refreshing" : ""}</span>}
          {batch.length > 0 && (
            <Btn kind="ghost" onClick={() => review({ kind: "claim", pools: batch.map((p) => p.pool) }, {
              title: `Claim ${amt(batchTotal, 18)} STRK`, cta: "Sign and claim", back: { name: "home" },
              lines: [["From", claimable.length > batch.length ? `${batch.length} of ${claimable.length} positions (the largest)` : plural(batch.length, "position")], ["Paid to", "This account"]],
              ...(claimable.length > batch.length ? { note: `One transaction claims up to ${MAX_CLAIM} positions. Claim again afterwards for the other ${claimable.length - batch.length}.` } : {}),
            })}>{claimable.length > batch.length ? `Claim ${amt(batchTotal, 18)} STRK (${batch.length} of ${claimable.length})` : "Claim all rewards"}</Btn>
          )}
        </div>

        {loadErr && (failed
          ? <div class="stk-fail"><Err msg={loadErr} /><Btn kind="ghost" onClick={refresh}>Retry</Btn></div>
          : <ReadProblem action="Retry" onAction={refresh}>Couldn't refresh. Showing what was read {agoText(ov!.at)}.</ReadProblem>)}
        {waiting && <p class="hint center-text">Reading your stake from the staking contracts. The first look checks every pool and can take about 20 seconds.</p>}
        {ov?.paused && <div class="warn"><b>Staking is paused by the protocol.</b> New stakes and withdrawals wait until it resumes.</div>}
        {!!ov?.unread && <ReadProblem action="Retry" onAction={refresh}>Couldn't read {plural(ov.unread, "position")}. The list below may be missing {ov.unread === 1 ? "it" : "them"}.</ReadProblem>}
        {ov?.scanIncomplete && !ov.unread && <ReadProblem action={rescanning ? "Rescanning…" : "Rescan"} onAction={rescan}>Some pools couldn't be checked for this account yet. They are tried again on every refresh.</ReadProblem>}
        {wdErr && <ReadProblem action="Retry" onAction={refresh}>Couldn't read your Endur redeem requests.</ReadProblem>}
        {!wdErr && !!wd?.unread && <ReadProblem action="Retry" onAction={refresh}>Couldn't read {plural(wd.unread, "Endur redeem request")}.</ReadProblem>}

        {(positions.length > 0 || liquid.length > 0 || requests.length > 0) && <h2 class="list-h">Your staking</h2>}
        {positions.map((p) => <PositionCard key={p.pool} p={p} ov={ov!} me={account.address} pending={isPending(p.pool)} onAction={(kind) => {
          const sym = symOf(p.token), d = decOf(p.token);
          if (kind === "claim") return review({ kind: "claim", pools: [p.pool] }, { title: `Claim ${amt(p.unclaimed, 18)} STRK`, cta: "Sign and claim", back: { name: "home" }, lines: [["Validator", shortAddr(p.staker)], ["Paid to", "This account"]] });
          if (kind === "withdraw") return review({ kind: "withdraw", pool: p.pool }, { title: `Withdraw ${amt(p.unpoolAmount, d)} ${sym}`, cta: "Sign and withdraw", back: { name: "home" }, lines: [["Validator", shortAddr(p.staker)], ["Back to", "This account"]] });
          if (kind === "cancel") return review({ kind: "cancelUnstake", pool: p.pool }, { title: `Keep ${amt(p.unpoolAmount, d)} ${sym} staked`, cta: "Sign and cancel unstaking", back: { name: "home" }, lines: [["Validator", shortAddr(p.staker)]], note: "The amount on its way out goes back to earning rewards. Nothing moves out of your stake." });
          if (kind === "unstake") return go({ name: "amount", op: { kind: "unstake", pos: p } });
          if (kind === "move") return go({ name: "pick", btc: tokenById(p.token).btc, from: p });
          const v: ValidatorView = { staker: p.staker, commission: p.commission, ownStake: "0", pools: [{ pool: p.pool, token: p.token, amount: "0" }] };
          return go({ name: "amount", op: { kind: "delegate", token: p.token, pool: p.pool, v } });
        }} />)}
        {liquid.map((l) => <LiquidCard key={l.vault} l={l} ov={ov!} pending={isPending(vaultById(l.vault)!.lst)} onRedeem={() => go({ name: "amount", op: { kind: "redeem", vault: l.vault } })} onAdd={() => go({ name: "amount", op: { kind: "deposit", vault: l.vault } })} />)}
        {requests.map((w) => <RequestCard key={w.vault + w.id} w={w} pending={isPending(vaultById(w.vault)!.queue)} onClaim={() => {
          const v = vaultById(w.vault)!;
          return review({ kind: "liquidClaim", vault: w.vault, requestId: w.id }, { title: `Claim ${amt(w.assets, decOf(v.asset))} ${symOf(v.asset)}`, cta: "Sign and claim", back: { name: "home" }, lines: [["From", `Endur ${v.symbol} withdraw queue`], ["Request", `#${w.id}`]] });
        }} />)}
        {ov && !ov.scanIncomplete && !ov.unread && (
          <p class="hint stk-rescan">Missing a position? <button type="button" class="link-btn" onClick={rescan} disabled={rescanning}>{rescanning ? "Rescanning…" : "Rescan every pool"}</button></p>
        )}
        <Err msg={err} />

        <h2 class="list-h">Start staking</h2>
        <button type="button" class="stk-opt" onClick={() => go({ name: "pick", btc: false })}>
          <Mark id="STRK" size={36} />
          <span class="stk-opt__text"><b>STRK with a validator</b><small>Earn STRK rewards from the network{ov?.strkApr ? `, about ${rateText(ov.strkApr)} a year before commission` : ""}. Unstaking takes {waitText(ov?.exitWaitS ?? 604_800)}.</small></span>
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

const PendingChip = () => <span class="stk-chip" role="status"><span class="spinner spinner--xs" aria-hidden="true" />Pending</span>;

function PositionCard({ p, ov, me, pending, onAction }: { p: PositionView; ov: StakingOverview; me: string; pending: boolean; onAction: (k: "claim" | "unstake" | "withdraw" | "cancel" | "add" | "move") => unknown }) {
  const d = decOf(p.token), sym = symOf(p.token);
  const now = Date.now() / 1000;
  const unpool = big(p.unpoolAmount);
  const ready = unpool > 0n && p.unpoolTime !== null && p.unpoolTime <= now;
  const value = usd(big(p.amount) + unpool, p.token, ov.prices);
  const mine = same(p.rewardAddress, me);
  const rate = p.token === "STRK" && !p.validatorGone ? aprAfterCommission(ov.strkApr, p.commission) : null;
  const leaving = p.validatorGone || p.validatorExiting;
  return (
    <div class={`stk-pos${pending ? " is-pending" : ""}`}>
      <div class="stk-pos__head">
        <Mark id={p.token} />
        <span class="stk-pos__name"><b class="num">{amt(big(p.amount) + unpool, d)} {sym}</b><small>Validator <a href={EXPLORER_CONTRACT + p.staker} target="_blank" rel="noreferrer">{shortAddr(p.staker)}</a></small></span>
        {pending ? <PendingChip /> : value !== null && <span class="stk-pos__usd num">{fmtUsd(value)}</span>}
      </div>
      <dl class="stk-pos__rows">
        <dt>Rewards</dt><dd class="num">{amt(p.unclaimed, 18)} STRK</dd>
        <dt>Commission</dt><dd class="num">{commissionText(p.commission)}</dd>
        {rate !== null && <><dt>Reward rate</dt><dd class="num">≈ {rateText(rate)} a year</dd></>}
        {unpool > 0n && <><dt>Unstaking</dt><dd class="num">{amt(unpool, d)} {sym}</dd></>}
      </dl>
      {p.validatorGone && <p class="stk-status stk-status--warn">This validator has left the network. Your stake earns nothing now: move it to another validator, or unstake and withdraw it without the usual wait.</p>}
      {p.validatorExiting && <p class="stk-status stk-status--warn">This validator is leaving{p.validatorExitTime ? ` (on ${dateText(p.validatorExitTime)})` : ""}. New stake is refused: move your {sym} to another validator, or unstake.</p>}
      {p.validatorUnknown && <p class="stk-status">Couldn't read this validator's status right now. Refresh to try again.</p>}
      {!mine && <p class="stk-status stk-status--warn">Rewards for this position go to {shortAddr(p.rewardAddress)}, not this account.</p>}
      {unpool > 0n && (ready
        ? <p class="stk-status stk-status--ok">The waiting period is over: withdraw {amt(unpool, d)} {sym} to your account.</p>
        : <p class="stk-status stk-status--wait">{amt(unpool, d)} {sym} can be withdrawn on {dateText(p.unpoolTime!)} ({waitText(p.unpoolTime! - now)} left). It earns nothing meanwhile.</p>)}
      <div class="stk-pos__acts">
        {ready && <Btn onClick={() => onAction("withdraw")} disabled={pending}>Withdraw</Btn>}
        {leaving && (big(p.amount) > 0n || (unpool > 0n && !ready)) && <Btn onClick={() => onAction("move")} disabled={pending}>Move</Btn>}
        {big(p.unclaimed) > 0n && mine && <Btn kind="ghost" onClick={() => onAction("claim")} disabled={pending}>Claim</Btn>}
        {big(p.amount) > 0n && <Btn kind="ghost" onClick={() => onAction("unstake")} disabled={pending}>Unstake</Btn>}
        {unpool > 0n && !ready && !leaving && <Btn kind="ghost" onClick={() => onAction("cancel")} disabled={pending}>Keep staked</Btn>}
        {!leaving && !p.validatorUnknown && ov.open.includes(p.token) && <Btn kind="ghost" onClick={() => onAction("add")} disabled={pending}>Add</Btn>}
      </div>
    </div>
  );
}

function LiquidCard({ l, ov, pending, onRedeem, onAdd }: { l: LiquidView; ov: StakingOverview; pending: boolean; onRedeem: () => void; onAdd: () => void }) {
  const v = vaultById(l.vault)!;
  const value = usd(l.assets, v.asset, ov.prices);
  return (
    <div class={`stk-pos${pending ? " is-pending" : ""}`}>
      <div class="stk-pos__head">
        <Mark id={l.vault} />
        <span class="stk-pos__name"><b class="num">{amt(l.shares, v.decimals)} {v.symbol}</b><small>Endur liquid staking · worth {amt(l.assets, decOf(v.asset))} {symOf(v.asset)}</small></span>
        {pending ? <PendingChip /> : value !== null && <span class="stk-pos__usd num">{fmtUsd(value)}</span>}
      </div>
      <p class="stk-status">Rewards are added to the value of {v.symbol}; there is nothing to claim.{l.apy ? ` Over the last week it grew at about ${rateText(l.apy)} a year.` : ""}</p>
      {l.paused === true && <p class="stk-status stk-status--warn">Endur has paused {v.symbol} for now.</p>}
      <div class="stk-pos__acts">
        <Btn kind="ghost" onClick={onRedeem} disabled={l.paused === true || pending}>Redeem</Btn>
        <Btn kind="ghost" onClick={onAdd} disabled={l.paused === true || pending}>Add</Btn>
      </div>
    </div>
  );
}

function RequestCard({ w, pending, onClaim }: { w: WithdrawalView; pending: boolean; onClaim: () => unknown }) {
  const v = vaultById(w.vault)!;
  const ready = Date.now() / 1000 >= w.claimableAt;
  return (
    <div class={`stk-pos${pending ? " is-pending" : ""}`}>
      <div class="stk-pos__head">
        <Mark id={v.asset} />
        <span class="stk-pos__name"><b class="num">{amt(w.assets, decOf(v.asset))} {symOf(v.asset)}</b><small>Redeeming from Endur · requested {dateText(w.requestedAt)}</small></span>
        {pending && <PendingChip />}
      </div>
      {/* The queue's claim time is when a claim may first be tried, not a promise of payment. */}
      <p class="stk-status stk-status--wait">{ready
        ? "Endur has not paid this out yet. If its queue has the funds, you can claim it yourself now."
        : "Endur pays it to this account on its own, usually within hours to 2 days. When many people redeem at once it can take longer."}</p>
      {ready && <div class="stk-pos__acts"><Btn kind="ghost" onClick={onClaim} disabled={pending}>Claim</Btn></div>}
    </div>
  );
}

// ---------------------------------------------------------------- choosing where to stake

function PickValidator({ btc, ov, from, onBack, onPick }: { btc: boolean; ov: StakingOverview | null; from?: PositionView; onBack: () => void; onPick: (v: ValidatorView, token: StakeTokenId, pool: string) => void }) {
  const tokens = from ? [tokenById(from.token)] : STAKING_TOKEN_ORDER.filter((t) => t.btc === btc && (!ov || ov.open.includes(t.id)));
  const held = tokens.find((t) => big(ov?.balances[t.id]) > 0n);
  const [token, setToken] = useState<StakeTokenId>(from ? from.token : btc ? (held ?? tokens[0] ?? tokenById("WBTC")).id : "STRK");
  const [list, setList] = useState<ValidatorView[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [n, setN] = useState(0);
  useEffect(() => { setErr(null); rpc<ValidatorView[]>("stakingValidators").then(setList).catch((e) => setErr(errMsg(e))); }, [n]);
  const d = decOf(token);
  const rows = useMemo(() => (list ?? [])
    .filter((v) => !from || !same(v.staker, from.staker))
    .map((v) => ({ v, pool: v.pools.find((p) => p.token === token) }))
    .filter((r) => r.pool && (!q.trim() || r.v.staker.toLowerCase().includes(q.trim().toLowerCase().replace(/^0x0*/, ""))))
    .sort((a, b) => (big(b.pool!.amount) > big(a.pool!.amount) ? 1 : big(b.pool!.amount) < big(a.pool!.amount) ? -1 : 0)), [list, token, q, from]);
  const myPools = new Set((ov?.positions ?? []).map((p) => BigInt(p.pool).toString()));
  return (
    <main>
      <Header title={from ? "Move to a validator" : btc ? "Stake Bitcoin" : "Choose a validator"} onBack={onBack} />
      <section class="stack">
        {from && <p class="lede">Your {symOf(from.token)} moves in one transaction, without the {waitText(ov?.exitWaitS ?? 604_800)} unstaking wait.</p>}
        {btc && !from && (
          <div class="chips" role="radiogroup" aria-label="Token to stake">
            {tokens.map((t) => (
              <label class="chip-opt" key={t.id}><input type="radio" name="btc-token" checked={token === t.id} onChange={() => setToken(t.id)} />{t.symbol}{big(ov?.balances[t.id]) > 0n ? ` · ${amt(ov!.balances[t.id]!, t.decimals)}` : ""}</label>
            ))}
          </div>
        )}
        {btc && !from && ov && big(ov.balances[token]) === 0n && <p class="notice"><Icon name="info" size={16} /><span>You hold no {symOf(token)} in this account. Swap or receive some first.</span></p>}
        <input type="search" spellcheck={false} autoComplete="off" placeholder="Search by address" aria-label="Search validators" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
        <p class="hint">Commission is the share of rewards the validator keeps{token === "STRK" ? "; the yearly rate shown is after it, and changes with how much is staked network-wide" : ""}. Validators have no names on chain: open one on Voyager to see who runs it.</p>
        {!list && !err && <ul class="assets" aria-label="Loading">{[0, 1, 2, 3, 4].map((i) => <li class="asset" key={i}><span class="skeleton asset__glyph" /><span class="asset__name"><span class="skeleton" style={{ width: "12ch" }} /><small><span class="skeleton" style={{ width: "16ch" }} /></small></span></li>)}</ul>}
        {list && rows.length === 0 && <p class="muted">{q ? "No validator matches." : `No validator takes ${symOf(token)} right now.`}</p>}
        {rows.length > 0 && (
          <ul class="assets" aria-label="Validators">
            {rows.map(({ v, pool }) => {
              const rate = token === "STRK" ? aprAfterCommission(v.strkApr ?? ov?.strkApr, v.commission) : null;
              return (
                <li class="asset" key={v.staker}>
                  <button type="button" class="asset__pick" onClick={() => onPick(v, token, pool!.pool)}>
                    <SkyDot seed={v.staker} size={36} />
                    <span class="asset__name"><code class="stk-addr">{shortAddr(v.staker)}</code><small>{commissionText(v.commission)} commission{rate !== null ? ` · ≈ ${rateText(rate)}/yr` : ""}{myPools.has(BigInt(pool!.pool).toString()) ? " · you stake here" : ""}</small></span>
                    <span class="asset__value"><b class="num">{compact(pool!.amount, d)}</b><small>{symOf(token)} delegated</small></span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {err && <div class="stk-fail"><Err msg={err} /><Btn kind="ghost" onClick={() => setN((x) => x + 1)}>Retry</Btn></div>}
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
            const closed = l?.paused === true || (ov ? !ov.open.includes(v.asset) : false);
            const rate = l && big(l.rate) > 0n ? amt(big(l.rate) * 10n ** BigInt(decOf(v.asset)) / 10n ** 18n, decOf(v.asset)) : null;
            const apy = l?.apy ? ` · ≈ ${rateText(l.apy)}/yr` : "";
            return (
              <li class="asset" key={v.id}>
                <button type="button" class="asset__pick" disabled={closed} onClick={() => onPick(v.id)}>
                  <Mark id={v.id} size={36} />
                  <span class="asset__name">{v.symbol}<small>{closed ? `Not taking ${symOf(v.asset)} right now` : rate ? `1 ${v.symbol} = ${rate} ${symOf(v.asset)}${apy}` : `Stake ${symOf(v.asset)}`}</small></span>
                  <span class="asset__value">{bal !== undefined ? <><b class="num">{amt(bal, decOf(v.asset))}</b><small>{symOf(v.asset)} you hold</small></> : !ov ? <span class="skeleton" style={{ width: "6ch" }} /> : null}</span>
                </button>
              </li>
            );
          })}
        </ul>
        {ov?.liquid.some((l) => l.apy) && <p class="hint">The yearly rate is xSTRK's value growth over the last week, after Endur's fee. Past growth is not a promise.</p>}
        <p class="hint">Redeeming goes through Endur's queue: usually a few hours to 2 days, longer when many people redeem at once. To exit at once, swap xSTRK on the Swap screen instead, at the market price.</p>
      </section>
    </main>
  );
}

// ---------------------------------------------------------------- amount

function Amount({ op, ov, loadErr, onRetry, account, err, onBack, onReview, self }: {
  op: Op; ov: StakingOverview | null; loadErr: string | null; onRetry: () => void; account: AccountView; err: string | null; onBack: () => void; self: View;
  onReview: (a: StakingAction, r: Omit<Extract<View, { name: "review" }>, "name" | "quote"> | ((q: Quote) => Omit<Extract<View, { name: "review" }>, "name" | "quote">)) => Promise<void>;
}) {
  const [value, setValue] = useState("");
  const [maxNote, setMaxNote] = useState<string | null>(null);
  const [maxErr, setMaxErr] = useState<string | null>(null);
  const [maxBusy, setMaxBusy] = useState(false);
  const exitWaitS = ov?.exitWaitS ?? 604_800;
  const wait = waitText(exitWaitS);
  // What is entered and where it comes from.
  const id: StakeTokenId | VaultId = op.kind === "delegate" ? op.token : op.kind === "unstake" || op.kind === "switch" ? op.pos.token : op.kind === "deposit" ? vaultById(op.vault)!.asset : op.vault;
  const d = decOf(id), sym = symOf(id);
  const fromStake = op.kind === "unstake" || op.kind === "switch";
  // The balance comes with the overview; the stake to unstake or move is already known.
  const known = fromStake || !!ov;
  const max: bigint = fromStake ? big(op.pos.amount) + big(op.pos.unpoolAmount) : big(ov?.balances[id]);
  const wei = useMemo(() => { try { const w = parseUnits(value || "0", d); return w > 0n ? w : null; } catch { return null; } }, [value, d]);
  const tooMuch = known && wei !== null && wei > max;
  const vault = op.kind === "deposit" || op.kind === "redeem" ? vaultById(op.vault)! : null;
  const rate = vault ? big(ov?.liquid.find((l) => l.vault === vault.id)?.rate) : 0n;
  const priceId: StakeTokenId = vault ? vault.asset : (id as StakeTokenId);
  const worth = wei === null || !ov ? null : usd(op.kind === "redeem" ? (wei * rate) / 10n ** 18n : wei, priceId, ov.prices);
  const setMax = async () => {
    setMaxNote(null); setMaxErr(null);
    // STRK going into a stake: the background simulates it and keeps the real fee limit back.
    if (id === "STRK" && (op.kind === "delegate" || op.kind === "deposit")) {
      setMaxBusy(true);
      try {
        const m = await rpc<StakingMax>("stakingMax", { id: account.id, target: op.kind === "delegate" ? { pool: op.pool } : { vault: op.vault } });
        const w = big(m.max), reserve = big(m.feeReserve);
        if (w <= 0n) {
          setValue("");
          setMaxErr(reserve > 0n ? `Keep about ${formatUnits(reserve, 18, 4)} STRK for fees: your STRK balance is too low to stake after the network fee.` : "There is no STRK to stake in this account.");
          return;
        }
        setValue(formatUnits(w, d, d).replace(/,/g, ""));
        if (reserve > 0n) setMaxNote(`Leaves about ${formatUnits(reserve, 18, 4)} STRK for the network fee.`);
      } catch (e) { setMaxErr(errMsg(e)); }
      finally { setMaxBusy(false); }
      return;
    }
    setValue(max > 0n ? formatUnits(max, d, d).replace(/,/g, "") : "");
  };

  let title = "", label = "You stake", cta = "Review", info: ComponentChildren = null;
  const releaseLine = (t: number) => (t - Date.now() / 1000 < 120 ? "Right away" : `About ${dateText(t)}`);
  if (op.kind === "delegate") {
    title = `Stake ${sym}`;
    const r = op.token === "STRK" ? aprAfterCommission(op.v.strkApr ?? ov?.strkApr, op.v.commission) : null;
    info = (
      <dl class="swap-details stk-info">
        <dt>Validator</dt><dd><a href={EXPLORER_CONTRACT + op.v.staker} target="_blank" rel="noreferrer">{shortAddr(op.v.staker)}</a></dd>
        <dt>Commission</dt><dd class="num">{commissionText(op.v.commission)} of rewards</dd>
        {r !== null && <><dt>Reward rate</dt><dd class="num">≈ {rateText(r)} a year, after commission</dd></>}
        <dt>Rewards</dt><dd>In STRK, claim any time</dd>
        <dt>To get it back</dt><dd>Unstake, wait {wait}, withdraw</dd>
      </dl>
    );
  } else if (op.kind === "unstake") {
    title = "Unstake";
    label = "You unstake";
    const had = big(op.pos.unpoolAmount);
    const at = expectedRelease(op.pos, exitWaitS);
    info = (
      <>
        <p class="stk-wait"><Icon name="history" size={16} /><span>{op.pos.validatorGone
          ? "This validator has left, so there is no waiting: you can withdraw the amount as soon as this transaction lands."
          : op.pos.validatorExiting && at < Date.now() / 1000 + exitWaitS - 60
            ? `The amount stops earning now. Because the validator is leaving, it should be withdrawable on about ${dateText(at)} (${waitText(at - Date.now() / 1000)}). The card shows the exact date once this lands.`
            : `The amount stops earning now. You can withdraw it in ${wait}, on about ${dateText(at)}.`}</span></p>
        {had > 0n && <div class="warn">You already asked to unstake {amt(had, d)} {sym}. This request replaces that one{op.pos.validatorGone ? "" : `, and the wait starts again`}. Enter the total you want out.</div>}
      </>
    );
  } else if (op.kind === "switch") {
    title = `Move ${sym}`;
    label = "You move";
    const had = big(op.pos.unpoolAmount);
    const r = op.pos.token === "STRK" ? aprAfterCommission(op.v.strkApr ?? ov?.strkApr, op.v.commission) : null;
    info = (
      <>
        <dl class="swap-details stk-info">
          <dt>From</dt><dd><a href={EXPLORER_CONTRACT + op.pos.staker} target="_blank" rel="noreferrer">{shortAddr(op.pos.staker)}</a></dd>
          <dt>To</dt><dd><a href={EXPLORER_CONTRACT + op.v.staker} target="_blank" rel="noreferrer">{shortAddr(op.v.staker)}</a></dd>
          <dt>Commission</dt><dd class="num">{commissionText(op.v.commission)} of rewards</dd>
          {r !== null && <><dt>Reward rate</dt><dd class="num">≈ {rateText(r)} a year, after commission</dd></>}
          <dt>Waiting</dt><dd>None: one transaction</dd>
        </dl>
        {had > 0n && <div class="warn">{amt(had, d)} {sym} is already on its way out of this pool. Moving replaces that request: enter the total you want to move.</div>}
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
        <dt>To get {sym} back</dt><dd>Redeem: usually hours to 2 days</dd>
      </dl>
    );
  } else {
    title = `Redeem ${vault!.symbol}`;
    label = "You redeem";
    const out = wei !== null && rate > 0n ? (wei * rate) / 10n ** 18n : null;
    info = (
      <>
        <dl class="swap-details stk-info"><dt>You receive later</dt><dd class="num">{out !== null ? `≈ ${amt(out, decOf(vault!.asset))} ${symOf(vault!.asset)}` : symOf(vault!.asset)}</dd></dl>
        <p class="stk-wait"><Icon name="history" size={16} /><span>Your {vault!.symbol} leaves now. Endur sends the {symOf(vault!.asset)} to this account on its own, usually within a few hours to 2 days; when many people redeem at once it can take longer. Need it at once? Swap {vault!.symbol} instead.</span></p>
      </>
    );
  }

  const go = () => {
    if (wei === null || tooMuch || !known) return;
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
      const pos = op.pos;
      return onReview({ kind: "unstake", pool: pos.pool, amount }, (q) => {
        const at = q.releaseAt ?? expectedRelease(pos, exitWaitS);
        const now = q.releaseAt !== undefined && at - Date.now() / 1000 < 120;
        return {
          title: `Unstake ${shown}`, cta: "Sign and unstake", back: self,
          lines: [["Validator", shortAddr(pos.staker)], ["Withdraw from", releaseLine(at)]],
          note: now
            ? `Nothing arrives yet: once this lands, tap Withdraw on the Stake screen to move the ${sym} to your account.`
            : `Nothing arrives yet. Around ${dateText(at)}, come back here and tap Withdraw to move the ${sym} to your account; the Stake screen shows the exact time.`,
        };
      });
    }
    if (op.kind === "switch") {
      return onReview({ kind: "switch", pool: op.pos.pool, toPool: op.toPool, amount }, {
        title: `Move ${shown}`, cta: "Sign and move", back: self,
        lines: [["From", shortAddr(op.pos.staker)], ["To", shortAddr(op.v.staker)], ["Commission", commissionText(op.v.commission)]],
        note: `One transaction: an unstake request for ${shown}, then a switch into the new validator's pool. No ${sym} leaves your stake and there is no ${wait} wait.`,
      });
    }
    if (op.kind === "deposit") {
      return onReview({ kind: "liquidDeposit", vault: vault!.id, amount }, {
        title: `Stake ${shown} with Endur`, cta: "Sign and stake", back: self,
        lines: [["You get", vault!.symbol], ["Approval", `Exactly ${shown}, for Endur's ${vault!.symbol} vault`]],
        note: `Getting ${sym} back means redeeming ${vault!.symbol}: usually hours to 2 days, longer when many people redeem at once.`,
      });
    }
    return onReview({ kind: "liquidRedeem", vault: vault!.id, shares: amount }, {
      title: `Redeem ${shown}`, cta: "Sign and redeem", back: self,
      lines: [["You receive", `${symOf(vault!.asset)}, later`], ["Paid by", "Endur's withdraw queue"]],
      note: `Endur pays the ${symOf(vault!.asset)} to this account automatically, usually within hours to 2 days, longer when many people redeem at once. It shows on the Stake screen until then.`,
    });
  };

  let btn = cta;
  if (!known) btn = loadErr ? "Couldn't read your balance" : "Reading your balance…";
  else if (wei === null) btn = "Enter an amount";
  else if (tooMuch) btn = fromStake ? "More than your stake" : `Not enough ${sym}`;

  return (
    <main>
      <Header title={title} onBack={onBack} />
      <section class="stack swap">
        <div class="swap-card">
          <div class="swap-card__top"><span class="label">{label}</span>
            <span class="swap-card__bal">{fromStake ? "Staked" : "Balance"} <span class="num">{known ? amt(max, d) : loadErr ? "—" : <span class="skeleton" style={{ width: "5ch" }} />}</span>
              {known && max > 0n && <button type="button" class="link-btn" onClick={setMax} disabled={maxBusy}>{maxBusy ? "…" : "Max"}</button>}
            </span>
          </div>
          <div class="swap-card__main">
            <input class={`swap-input num${tooMuch ? " is-bad" : ""}`} inputMode="decimal" autoComplete="off" placeholder="0" autoFocus aria-label={`Amount of ${sym}`} value={value}
              onInput={(e) => { const v = cleanAmount((e.target as HTMLInputElement).value, d); (e.target as HTMLInputElement).value = v; setValue(v); setMaxNote(null); setMaxErr(null); }} />
            <span class="tok-btn stk-tok"><Mark id={id} size={24} /><span>{sym}</span></span>
          </div>
          <div class="swap-card__foot">{worth !== null ? <span class="num">{fmtUsd(worth)}</span> : <span>&nbsp;</span>}</div>
        </div>
        {maxNote && <p class="hint">{maxNote}</p>}
        {maxErr && <p class="stk-status stk-status--warn" role="alert">{maxErr}</p>}
        {!known && loadErr && <ReadProblem action="Retry" onAction={onRetry}>Couldn't read your balance. {loadErr}</ReadProblem>}
        {info}
        <Btn disabled={!known || wei === null || tooMuch} onClick={go}>{btn}</Btn>
        <Err msg={err} />
      </section>
    </main>
  );
}
