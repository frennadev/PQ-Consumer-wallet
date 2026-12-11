// Activity: the account's history lines (home's "Recent activity" and the History screen).
// Every line says what happened, with what token and how much, to or from whom, when, and where it
// stands; open it for the full counterparty, fee, reason and transaction hash.
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { rpc } from "./rpc.js";
import { Btn, Copy, Err, Header, Skeleton, TokenMark, usdText } from "./components.js";
import { Icon, type IconName } from "./icons.js";
import { formatUnits, shortAddr } from "../shared/format.js";
import type { AccountView, HistoryItem, HistoryPage } from "../shared/types.js";
import { EXPLORER_CONTRACT, EXPLORER_TX } from "../shared/types.js";

const DAY = 86_400;
export function dayLabel(t: number) {
  const d = new Date(t * 1000);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const start = today.getTime() / 1000;
  if (t >= start) return "Today";
  if (t >= start - DAY) return "Yesterday";
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}
const clock = (t: number) => new Date(t * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const fullTime = (t: number) => new Date(t * 1000).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

const siteOf = (label?: string) => (label && /^Approved on /.test(label) ? label.slice("Approved on ".length) : null);
const failed = (i: HistoryItem) => i.status === "reverted" || i.status === "failed";
const sym = (x: { symbol?: string; token?: string }) => x.symbol ?? (x.token && x.token.length < 8 ? x.token : "token");
const amt = (x: { amount?: string; decimals?: number }, frac = 4) => (x.amount ? formatUnits(x.amount, x.decimals ?? 18, frac) : "");

/** What the line is called. */
export function itemTitle(i: HistoryItem): string {
  if (i.kind === "send") return failed(i) ? "Send failed" : i.status === "pending" ? "Sending" : "Sent";
  if (i.kind === "receive") return "Received";
  if (i.kind === "swap") return failed(i) ? "Swap failed" : "Swapped";
  const l = i.label ?? "";
  if (/test transfer/i.test(l)) return "Test transfer";
  if (siteOf(l)) return failed(i) ? "App transaction failed" : "App transaction";
  if (l === "Token approval") return "Approved spending";
  return l || "Contract call";
}

function itemIcon(i: HistoryItem): IconName {
  if (failed(i)) return "alert";
  if (i.kind === "send") return "send";
  if (i.kind === "receive") return "receive";
  if (i.kind === "swap") return "swap";
  const l = i.label ?? "";
  if (siteOf(l) || /approv/i.test(l)) return "plug";
  if (/upgrade|classical|Registered|Verifier/i.test(l)) return "shield";
  if (/Rotated|Deployed/.test(l)) return "key";
  if (/test transfer/i.test(l)) return "shieldCheck";
  return "activity";
}

/** Second line: who, which pair, which site, or why it failed; then the time. */
function itemSub(i: HistoryItem): string {
  const bits: string[] = [];
  if (i.status === "pending") bits.push("Waiting for the network");
  else if (failed(i) && i.reason) bits.push(i.reason);
  else if (i.kind === "send" && i.counterparty) bits.push(`To ${shortAddr(i.counterparty)}`);
  else if (i.kind === "receive" && i.counterparty) bits.push(`From ${shortAddr(i.counterparty)}`);
  else if (i.kind === "swap" && i.in) bits.push(`${sym(i)} → ${sym(i.in)}`);
  else if (siteOf(i.label)) bits.push(siteOf(i.label)!);
  else if (i.fee) bits.push(`Fee ${formatUnits(i.fee, 18, 4)} STRK`);
  if (i.time && i.status !== "pending") bits.push(clock(i.time));
  return bits.join(" · ");
}

function StatusBadge({ i }: { i: HistoryItem }) {
  if (i.status === "pending") return <span class="badge badge--pending"><span class="spinner spinner--xs" aria-hidden="true" />Pending</span>;
  if (i.status === "reverted") return <span class="badge badge--bad">Reverted</span>;
  if (i.status === "failed") return <span class="badge badge--bad">Failed</span>;
  return null;
}

/** The amount column: signed, in the token's own decimals, with USD underneath when a price is known. */
function Amount({ i }: { i: HistoryItem }) {
  if (failed(i) || !i.amount) return null;
  if (i.kind === "swap" && i.in) {
    return (
      <span class="tx__value">
        {i.in.amount ? <b class="num tx__amount tx__amount--receive">+{amt(i.in)} <span>{sym(i.in)}</span></b> : <b class="num tx__amount"><span>{sym(i.in)}</span></b>}
        <small class="num">−{amt(i)} {sym(i)}</small>
      </span>
    );
  }
  const sign = i.kind === "send" ? "−" : i.kind === "receive" ? "+" : "";
  const usd = i.unverified ? null : usdText(i.amount, i.decimals ?? 18, i.usd);
  return (
    <span class="tx__value">
      <b class={`num tx__amount tx__amount--${i.kind}`}>{sign}{amt(i)} <span>{sym(i)}</span></b>
      {usd && <small class="num">{usd}</small>}
    </span>
  );
}

function Row({ label, children }: { label: string; children: ComponentChildren }) {
  return <><dt>{label}</dt><dd>{children}</dd></>;
}

function AddrCell({ address, what }: { address: string; what: string }) {
  return (
    <span class="addr-cell">
      <a href={EXPLORER_CONTRACT + address} target="_blank" rel="noreferrer" title={address}><code>{shortAddr(address)}</code></a>
      <Copy text={address} bare what={what} />
    </span>
  );
}

/** Everything about one line, shown when it is opened. */
function Detail({ i }: { i: HistoryItem }) {
  // No dollar value for an unverified token: its price, if any, is the spammer's.
  const usd = i.amount && !i.unverified ? usdText(i.amount, i.decimals ?? 18, i.usd) : null;
  const inUsd = i.in?.amount && !i.in.unverified ? usdText(i.in.amount, i.in.decimals ?? 18, i.in.usd) : null;
  const status = i.status === "pending" ? "Pending: sent, not on chain yet" : i.status === "reverted" ? "Reverted: it ran but undid itself; only the fee was paid" : i.status === "failed" ? "Failed: not included, nothing was paid" : "Confirmed";
  const site = siteOf(i.label);
  return (
    <div class="tx-detail">
      <dl class="tx-detail__rows">
        <Row label="Status"><span class={failed(i) ? "tx-detail__bad" : i.status === "pending" ? "" : "tx-detail__ok"}>{status}</span></Row>
        {i.reason && <Row label="Reason"><span class="tx-detail__reason">{i.reason}</span></Row>}
        {i.time && <Row label="Time">{fullTime(i.time)}</Row>}
        {i.amount && i.kind !== "call" && (
          <Row label={i.kind === "receive" ? "Received" : i.kind === "swap" ? "Paid" : failed(i) ? "Tried to send" : "Sent"}>
            <span class="num">{amt(i, 18)} {sym(i)}</span>{usd && <small class="num"> · {usd}</small>}
          </Row>
        )}
        {i.in && <Row label="Received"><span class="num">{i.in.amount ? `${amt(i.in, 18)} ` : ""}{sym(i.in)}</span>{inUsd && <small class="num"> · {inUsd}</small>}</Row>}
        {i.counterparty && i.kind !== "swap" && <Row label={i.kind === "receive" ? "From" : "To"}><AddrCell address={i.counterparty} what={i.kind === "receive" ? "sender address" : "recipient address"} /></Row>}
        {site && <Row label="App">{site}</Row>}
        {i.fee && <Row label="Network fee"><span class="num">{formatUnits(i.fee, 18, 6)} STRK</span></Row>}
        {i.token && i.token.startsWith("0x") && <Row label="Token"><AddrCell address={i.token} what="token address" /></Row>}
        <Row label="Transaction">
          <span class="addr-cell"><code title={i.hash}>{shortAddr(i.hash)}</code><Copy text={i.hash} bare what="transaction hash" /></span>
        </Row>
      </dl>
      {(i.unverified || i.in?.unverified) && (
        <p class="notice notice--warn small"><Icon name="alert" size={14} /><span>This token is not on any list the wallet knows. It may be spam: do not open links or sites it mentions.</span></p>
      )}
      <a class="tx-detail__link" href={EXPLORER_TX + i.hash} target="_blank" rel="noreferrer">View on Voyager<Icon name="external" size={12} /></a>
    </div>
  );
}

/** One history line; opens to its details. */
export function HistoryRow({ i }: { i: HistoryItem }) {
  const [open, setOpen] = useState(false);
  const id = `tx-${i.hash.slice(2, 14)}`;
  const tok = i.kind === "swap" && i.in ? i.in : i;
  return (
    <li class={`tx-item${open ? " is-open" : ""}`}>
      <button type="button" class="tx" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <span class={`tx__icon tx__icon--${failed(i) ? "bad" : i.kind}`}>
          {tok.token && i.kind !== "call" && !failed(i)
            ? <><TokenMark token={tok.token} symbol={tok.symbol} logo={tok.logo} size={36} /><span class="tx__dir"><Icon name={itemIcon(i)} size={11} /></span></>
            : <Icon name={itemIcon(i)} size={18} />}
        </span>
        <span class="tx__main">
          <span class="tx__title">{itemTitle(i)}<StatusBadge i={i} /></span>
          <small class="tx__sub">{(i.unverified || i.in?.unverified) && !failed(i) && <span class="badge badge--warn badge--tiny">Unverified</span>}<span>{itemSub(i)}</span></small>
        </span>
        <Amount i={i} />
      </button>
      {open && <div id={id}><Detail i={i} /></div>}
    </li>
  );
}

function RowsSkeleton({ n }: { n: number }) {
  return <>{Array.from({ length: n }, (_, k) => <li key={k} class="tx tx--ghost"><span class="tx__icon" /><span class="tx__main"><Skeleton w="40%" /><Skeleton w="60%" /></span></li>)}</>;
}

/**
 * Keeps a history page current: what the wallet remembers first, then a fresh read; while a line is
 * pending, asks again every few seconds so it turns confirmed (or failed) without reopening.
 */
function useHistory(account: AccountView, count: number) {
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [failedLoad, setFailed] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [n, setN] = useState(count);
  const [tick, setTick] = useState(0);
  const [retry, setRetry] = useState(0);
  // The account shown now: an answer for another one (asked before switching) is dropped.
  const current = useRef(account.id);
  current.current = account.id;
  useEffect(() => {
    let live = true;
    setPage(null); setFailed(null); setN(count); setTick(0);
    rpc<HistoryPage>("history", { id: account.id, count, cached: true }).then((p) => { if (live && p.items.length) setPage((cur) => cur ?? p); }).catch(() => {});
    setLoading(true);
    rpc<HistoryPage>("history", { id: account.id, count })
      .then((p) => { if (live) setPage(p); })
      .catch((e) => { if (live) setFailed(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [account.id, retry]);
  const pending = !!page?.items.some((i) => i.status === "pending");
  useEffect(() => {
    if (!pending || tick > 60) return; // about five minutes of follow-up
    let live = true;
    const id = account.id;
    const t = setTimeout(() => {
      rpc<HistoryPage>("history", { id, count: n }).then((p) => { if (live && current.current === id) setPage(p); }).catch(() => {}).finally(() => { if (live) setTick((x) => x + 1); });
    }, 5_000);
    return () => { live = false; clearTimeout(t); };
  }, [pending, tick, account.id, n]);
  const older = async () => {
    const id = account.id;
    setLoading(true); setFailed(null);
    try {
      const p = await rpc<HistoryPage>("history", { id, count: n + 25, older: true });
      if (current.current !== id) return;
      setPage(p); setN(n + 25);
    }
    catch (e) { if (current.current === id) setFailed(e instanceof Error ? e.message : String(e)); }
    finally { if (current.current === id) setLoading(false); }
  };
  return { page, failed: failedLoad, loading, older, reload: () => setRetry((x) => x + 1) };
}

/** The last few lines on the home screen. */
export function RecentActivity({ account, onAll }: { account: AccountView; onAll: () => void }) {
  const { page, failed: err } = useHistory(account, 3);
  if (err && !page) return null;
  return (
    <section class="recent" aria-label="Recent activity">
      <div class="recent__head"><h2>Recent activity</h2><button class="link-btn" onClick={onAll}>See all</button></div>
      <ul class="txs">
        {!page ? <RowsSkeleton n={2} /> : page.items.length ? page.items.slice(0, 3).map((i) => <HistoryRow key={i.hash} i={i} />) : <li class="txs__empty">No transactions yet.</li>}
      </ul>
    </section>
  );
}

export function History({ account, onBack }: { account: AccountView; onBack: () => void }) {
  const { page, failed: err, loading, older, reload } = useHistory(account, 25);
  const groups: { day: string; items: HistoryItem[] }[] = [];
  for (const i of page?.items ?? []) {
    const day = i.status === "pending" ? "Pending" : i.time ? dayLabel(i.time) : "Earlier";
    const g = groups[groups.length - 1];
    if (g && g.day === day) g.items.push(i); else groups.push({ day, items: [i] });
  }
  return (
    <main>
      <Header title="History" onBack={onBack} />
      {!page && !err && <ul class="txs"><RowsSkeleton n={5} /></ul>}
      {page && !page.items.length && !loading && (
        <div class="empty">
          <span class="empty__icon"><Icon name="history" size={22} /></span>
          <strong>No transactions found yet</strong>
          <p>Tokens you send or receive, and everything this account signs, show up here.</p>
        </div>
      )}
      {groups.map((g) => (
        <section key={g.day} class="txs-day" aria-label={g.day}>
          <h2>{g.day}</h2>
          <ul class="txs">{g.items.map((i) => <HistoryRow key={i.hash} i={i} />)}</ul>
        </section>
      ))}
      <Err msg={err} />
      {err && !loading && <Btn kind="ghost" onClick={() => (page ? older() : reload())}>Try again</Btn>}
      {page?.more && !err && (
        <button class="btn ghost" disabled={loading} onClick={older}>
          {loading ? <><span class="spinner" aria-label="working" />Looking further back…</> : "Load older"}
        </button>
      )}
      {page && <a class="history__all" href={EXPLORER_CONTRACT + account.address} target="_blank" rel="noreferrer">Full history on Voyager<Icon name="external" size={12} /></a>}
      {!!page?.items.length && <p class="hint center-text">Tap a line for its details. Shows every token received, STRK and ETH sent, and every transaction this account signed.</p>}
    </main>
  );
}
