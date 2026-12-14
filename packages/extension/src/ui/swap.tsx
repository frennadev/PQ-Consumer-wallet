// Swap screen, laid out like the swap pages people know from other wallets and DEXes: a "You pay"
// card and a "You receive" card, a token button on each that opens a searchable list, quotes that
// update as you type and refresh on their own, and slippage behind a settings button.
// Quotes come from AVNU through the background; nothing is signed until the review step.
// The pure rules (freshness, back-off, rates, impact) live in swap-logic.ts.
import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { rpc } from "./rpc.js";
import { Btn, Err, FeeBox, Header, SigningChoice, TokenIcon, TokenLogo, fmtUsd } from "./components.js";
import { HOLD_STAKE, JUST_UPGRADED, ecdsaOnlyLabel, signingGate, upgradedDuringReview } from "../shared/signing-policy.js";
import { Icon } from "./icons.js";
import { IMPACT_WARN_BPS } from "../background/swap.js";
import { keepForFee, swapFeeLimit } from "../shared/fee-reserve.js";
import { fitDecimals, formatUnits, isAddress, parseAmountInput, parseUnits, shortAddr } from "../shared/format.js";
import type { FoundToken } from "../background/discover.js";
import { AETHER_TOKEN, isFeatured } from "../shared/featured.js";
import type { AccountView, FeeQuote, TokenBalance } from "../shared/types.js";
import { EXPLORER_CONTRACT, EXPLORER_TX, IS_MAINNET } from "../shared/types.js";
import {
  QUOTE_DEBOUNCE_MS, QUOTE_REFRESH_MS, fmtAmount, impactBps, impactStillAccepted, isExpiredError, isFreshQuote,
  parseCustomSlippage, preparedMismatch, quoteHeaderBusy, quoteRetryMs, rateText, restoreSlippage, sameAddr, samePair, swapInputSize, type QuoteKey,
} from "./swap-logic.js";

const STRK_ADDR = "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const ETH_ADDR = "0x49d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7";
const SLIPPAGE_PRESETS = [0.005, 0.01, 0.03];
const SLIPPAGE_KEY = "swap.slippage";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const hex = (a: string) => "0x" + BigInt(a).toString(16);
const builtinId = (addr: string): "STRK" | "ETH" | null => (sameAddr(addr, STRK_ADDR) ? "STRK" : sameAddr(addr, ETH_ADDR) ? "ETH" : null);
const pct = (s: number) => `${(s * 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
const fmtImpact = (bps: number) => `${(bps / 100).toFixed(2)}%`;

/** A token as this screen uses it. `id` is "STRK", "ETH" or the contract address. */
interface Tok {
  id: string;
  token: string;
  symbol: string;
  name: string;
  decimals: number;
  balance?: string;
  logo?: string;
  usd?: number;
  verified: boolean;
  featured?: boolean;
  /** Balance is a raw integer: decimals were not known. Read from the contract before use. */
  raw?: boolean;
}

interface SwapView extends QuoteKey {
  quoteId: string;
  sellSymbol: string;
  buySymbol: string;
  sellDecimals: number;
  buyDecimals: number;
  buyAmount: string;
  minReceived: string;
  priceImpactBps: number | null;
  avnuFeeBps: number;
  routes: { name: string; percent: number }[];
  gasFees: string;
  sellUsd?: number;
  buyUsd?: number;
}

type PreparedSwap = FeeQuote & { minReceived: string; sellAmount: string; sellToken: string; buyToken: string; historyLabel: string };
type TxState = "pending" | "succeeded" | "reverted" | "rejected" | "unknown";
interface FeeReserve { reserve: string; min: string; likely?: string; lastLimit?: string; short: boolean }

/** Fee limit plus 10%, scaled by this quote's gas estimate when the transfer simulation measured one. */
function heldForSwap(r: FeeReserve, gasFees?: string): bigint {
  if (r.short) return 0n;
  if (r.likely == null && r.lastLimit == null) return BigInt(r.reserve);
  let gas = 0n;
  try { gas = gasFees ? BigInt(gasFees) : 0n; } catch { gas = 0n; }
  return keepForFee(swapFeeLimit(BigInt(r.min), BigInt(r.likely || "0"), gas, BigInt(r.lastLimit || "0")));
}

const STRK: Tok = { id: "STRK", token: STRK_ADDR, symbol: "STRK", name: "Starknet", decimals: 18, verified: true };
const ETH: Tok = { id: "ETH", token: ETH_ADDR, symbol: "ETH", name: "Ether", decimals: 18, verified: true };
const AETHER: Tok = { id: hex(AETHER_TOKEN), token: AETHER_TOKEN, symbol: "AETHER", name: "AetherBase", decimals: 18, logo: "brand/mark.png", verified: true, featured: true };

/** Only an explicit `verified: true` (or a built-in / featured token) counts as verified. */
function fromBalance(t: TokenBalance, verified = t.verified === true): Tok {
  const id = builtinId(t.token) ?? hex(t.token);
  const tok: Tok = { id, token: t.token, symbol: t.symbol, name: t.name || t.symbol, decimals: t.decimals, balance: t.balance, verified: verified || !!t.builtin || !!builtinId(t.token) || isFeatured(t.token) };
  if (t.logo) tok.logo = t.logo;
  if (t.usd) tok.usd = t.usd;
  if (t.raw) tok.raw = true;
  if (isFeatured(t.token)) tok.featured = true;
  return tok;
}

/** Re-fits a typed amount to another token's decimals (0 decimals drops the point). Unclear text stays as typed. */
function refit(text: string, decimals: number): string {
  const p = parseAmountInput(text, 77);
  return p.ok ? fitDecimals(p.value, decimals) : text;
}

function readSlippage(): number {
  try { return restoreSlippage(localStorage.getItem(SLIPPAGE_KEY), 0.01); } catch { return 0.01; }
}
function saveSlippage(v: number) {
  try { localStorage.setItem(SLIPPAGE_KEY, String(v)); } catch { /* not persisted */ }
}

function TokenMark({ t, size = 28 }: { t: Tok; size?: number }) {
  return t.id === "STRK" || t.id === "ETH" ? <TokenIcon sym={t.id} size={size} /> : <TokenLogo t={t} size={size} />;
}

function TokenButton({ t, onClick, label, disabled }: { t: Tok | null; onClick: () => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" class={`tok-btn${t ? "" : " tok-btn--empty"}`} onClick={onClick} aria-label={label} disabled={disabled}>
      {t && <TokenMark t={t} size={24} />}
      <span>{t ? t.symbol : "Select token"}</span>
      <Icon name="chevron" size={14} />
    </button>
  );
}

/** An error placed right above the action it is about, scrolled into view when it appears. */
function ErrNear({ msg }: { msg: string | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (msg) ref.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }); }, [msg]);
  return <div ref={ref}><Err msg={msg} /></div>;
}

export function Swap({ account, onBack, onUpgrade, onRefresh }: { account: AccountView; onBack: () => void; onUpgrade?: () => void; onRefresh?: () => void }) {
  const gate = signingGate(account);
  const [held, setHeld] = useState<Tok[]>([]);
  const [bal, setBal] = useState<{ STRK: string; ETH: string } | null>(null);
  const [sell, setSell] = useState<Tok>(STRK);
  const [buy, setBuy] = useState<Tok | null>(IS_MAINNET ? AETHER : ETH);
  const [amountText, setAmountText] = useState("");
  const [slippage, setSlippage] = useState(readSlippage);
  const [customPct, setCustomPct] = useState(() => (SLIPPAGE_PRESETS.includes(slippage) ? "" : String(Math.round(slippage * 10_000) / 100)));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [picking, setPicking] = useState<"sell" | "buy" | null>(null);
  const [ackFor, setAckFor] = useState<string | null>(null);
  const [impactAck, setImpactAck] = useState<{ key: string; bps: number } | null>(null);
  const [quote, setQuote] = useState<SwapView | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteErr, setQuoteErr] = useState<string | null>(null);
  const [nextAt, setNextAt] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [invertRate, setInvertRate] = useState(false);
  const [stage, setStage] = useState<"form" | "review" | "sent">("form");
  const [preparing, setPreparing] = useState(false);
  const [sending, setSending] = useState(false);
  const [shown, setShown] = useState<SwapView | null>(null);
  const [prepared, setPrepared] = useState<PreparedSwap | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  const [txState, setTxState] = useState<TxState>("pending");
  const [err, setErr] = useState<string | null>(null);
  const [maxNote, setMaxNote] = useState<string | null>(null);
  const [feeRes, setFeeRes] = useState<FeeReserve | null>(null);
  const [strkUsd, setStrkUsd] = useState<number | null>(null);
  const [announce, setAnnounce] = useState("");
  const reqId = useRef(0);
  const failures = useRef(0);
  const lastKey = useRef<string | null>(null);
  const announcedKey = useRef<string | null>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const loadHeld = () => rpc<TokenBalance[]>("otherTokens", { id: account.id })
    .then((rows) => { if (alive.current) setHeld(rows.filter((r) => !r.builtin).map((r) => fromBalance(r))); })
    .catch(() => {});
  const loadBalances = () => rpc<{ STRK: string; ETH: string }>("balancesOf", { address: account.address })
    .then((b) => { if (alive.current) setBal(b); })
    .catch(() => {});
  const loadFeeReserve = () => rpc<FeeReserve>("swapFeeReserve", { id: account.id })
    .then((r) => { if (alive.current) setFeeRes(r); return r; });
  useEffect(() => {
    loadHeld();
    loadFeeReserve().catch(() => {});
    rpc<Record<"STRK", { price: string; decimals: number }> | null>("usdPrices")
      .then((r) => { if (alive.current && r) setStrkUsd(Number(r.STRK.price) / 10 ** r.STRK.decimals); })
      .catch(() => {});
  }, [account.id]);

  // Balances: the latest read here, else the account view (STRK, ETH); the held list for the rest.
  const balances = bal ?? account.balances ?? null;
  const withBalance = (t: Tok): Tok => {
    if (t.id === "STRK") return { ...t, ...(balances ? { balance: balances.STRK } : {}) };
    if (t.id === "ETH") return { ...t, ...(balances ? { balance: balances.ETH } : {}) };
    const h = held.find((x) => x.id === t.id && !x.raw);
    return h ? { ...t, balance: h.balance ?? t.balance, ...(h.usd ? { usd: h.usd } : {}), ...(t.logo || !h.logo ? {} : { logo: h.logo }) } as Tok : t;
  };
  const pay = withBalance(sell);
  const get = buy ? withBalance(buy) : null;
  const yours = useMemo(() => [withBalance(STRK), withBalance(ETH), ...held], [held, balances]);

  const parsed = parseAmountInput(amountText, pay.decimals);
  const inputErr = parsed.ok ? null : parsed.error;
  const cleanValue = parsed.ok ? parsed.value : "";
  const amountWei = useMemo(() => {
    if (!cleanValue) return null;
    try { const w = parseUnits(cleanValue, pay.decimals); return w > 0n ? w : null; } catch { return null; }
  }, [cleanValue, pay.decimals]);
  const balWei = pay.balance != null ? BigInt(pay.balance) : null;
  const strkBal = balances ? BigInt(balances.STRK) : null;
  const tooMuch = amountWei != null && balWei != null && amountWei > balWei;
  // Selling another token still needs STRK for the fee: none at all, or less than any transaction needs.
  const gasShort = pay.id !== "STRK" && (strkBal === 0n || !!feeRes?.short || (strkBal != null && feeRes != null && strkBal < BigInt(feeRes.min)));
  const want: QuoteKey | null = get && amountWei != null ? { sellToken: pay.token, buyToken: get.token, sellAmount: amountWei.toString(), slippage } : null;
  const key = want ? `${hex(want.sellToken)}|${hex(want.buyToken)}|${want.sellAmount}|${want.slippage}` : "";
  const heldUp = gate.kind === "hold-upgrading";
  const ready = stage === "form" && !preparing && !heldUp && !!want && !!get && !tooMuch && !gasShort && pay.id !== get.id;

  // Live quote: after typing pauses, then again every 15 s; after an error 15/30/60 s later, and
  // not at all for errors a retry cannot fix (no route, balance).
  useEffect(() => {
    if (!ready || !get || amountWei == null) {
      reqId.current++;
      setQuoting(false);
      if (!want || tooMuch || gasShort) { setQuoteErr(null); setNextAt(null); failures.current = 0; lastKey.current = null; }
      if (!want) setQuote(null);
      return;
    }
    const changed = key !== lastKey.current;
    if (changed) failures.current = 0;
    lastKey.current = key;
    const my = ++reqId.current;
    setQuoting(true); setNextAt(null);
    const t = setTimeout(async () => {
      try {
        const q = await rpc<SwapView>("quoteSwap", { id: account.id, sellToken: pay.id, buyToken: get.id, sellAmountWei: amountWei.toString(), slippage });
        if (my !== reqId.current) return;
        failures.current = 0;
        setQuote(q); setQuoteErr(null); setNextAt(Date.now() + QUOTE_REFRESH_MS);
      } catch (e) {
        if (my !== reqId.current) return;
        const m = errMsg(e);
        failures.current += 1;
        const wait = quoteRetryMs(failures.current, m);
        setQuote(null); setQuoteErr(m);
        setNextAt(wait == null ? null : Date.now() + wait);
      } finally {
        if (my === reqId.current) setQuoting(false);
      }
    }, changed ? QUOTE_DEBOUNCE_MS : 0);
    return () => clearTimeout(t);
  }, [ready, key, tick]);

  useEffect(() => {
    if (stage !== "form") return;
    const i = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(i);
  }, [stage]);
  useEffect(() => {
    if (ready && !quoting && nextAt != null && now >= nextAt && !document.hidden) { setNextAt(null); setTick((x) => x + 1); }
  }, [now]);

  const fresh = isFreshQuote(quote, want);
  const q = fresh ? quote! : null;
  // While a new amount is quoted for the same pair and slippage, the old figure stays, dimmed.
  const sameShape = !!quote && !!get && samePair(quote, pay.token, get.token) && quote.slippage === slippage;
  const impact = q ? impactBps(q) : null;
  const needAck = !!get && !get.verified;
  const acked = !!get && ackFor === get.id;
  const steep = impact != null && impact <= IMPACT_WARN_BPS;
  const impactOk = !!impactAck && impactAck.key === key && impactStillAccepted(impactAck.bps, impact);
  const left = nextAt != null ? Math.max(0, Math.ceil((nextAt - now) / 1000)) : 0;

  // Screen readers hear the received amount once per new input, not on every refresh.
  useEffect(() => {
    if (q && announcedKey.current !== key) { announcedKey.current = key; setAnnounce(`You receive about ${fmtAmount(q.buyAmount, q.buyDecimals)} ${q.buySymbol}`); }
  }, [q?.quoteId, key]);

  // Escape closes the settings panel (the token list handles its own).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && settingsOpen && !picking) setSettingsOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [settingsOpen, picking]);

  const locked = preparing || stage !== "form";
  const choose = (side: "sell" | "buy", t: Tok) => {
    setErr(null); setPicking(null); setMaxNote(null);
    if (side === "sell") {
      if (get && get.id === t.id) { setBuy(sell); setAckFor(null); }
      setSell(t);
      setAmountText((a) => refit(a, t.decimals));
    } else {
      if (t.id === pay.id) {
        const next = buy ?? (t.id === "STRK" ? ETH : STRK);
        setSell(next);
        setAmountText((a) => refit(a, next.decimals));
      }
      setBuy(t);
      setAckFor(null);
    }
    setImpactAck(null);
  };
  const flip = () => {
    if (!buy || locked) return;
    setSell(buy); setBuy(sell); setAckFor(null); setImpactAck(null); setErr(null); setMaxNote(null);
    setAmountText((a) => refit(a, buy.decimals));
  };
  const max = async () => {
    if (balWei == null || locked) return;
    setErr(null); setMaxNote(null);
    let w = balWei;
    if (pay.id === "STRK") {
      let r = feeRes;
      try { r ??= await loadFeeReserve(); } catch (e) { return setErr(errMsg(e)); }
      if (!r) return;
      const gas = quote && get && samePair(quote, pay.token, get.token) ? quote.gasFees : undefined;
      const reserve = heldForSwap(r, gas);
      w = !r.short && balWei > reserve ? balWei - reserve : 0n;
      if (w <= 0n) return setErr("Not enough STRK to cover the network fee.");
      setMaxNote(`Leaves about ${formatUnits(reserve, 18, 4)} STRK for the fee limit.`);
    }
    setAmountText(w > 0n ? formatUnits(w, pay.decimals, pay.decimals).replace(/,/g, "") : "");
  };
  const setCustom = (text: string) => {
    setCustomPct(text);
    const p = parseCustomSlippage(text);
    if (p.ok && p.value != null) { setSlippage(p.value); saveSlippage(p.value); }
  };
  const customErr = (() => { const p = parseCustomSlippage(customPct); return p.ok ? null : p.error; })();

  let cta = "Review swap";
  let canReview = false;
  if (heldUp) cta = "Upgrade finishing";
  else if (!get) cta = "Select a token";
  else if (inputErr) cta = "Check the amount";
  else if (amountWei == null) cta = "Enter an amount";
  else if (tooMuch) cta = `Not enough ${pay.symbol}`;
  else if (gasShort) cta = "Not enough STRK for gas";
  else if (preparing) cta = "Checking the account and estimating the fee…";
  else if (quoteErr && !quoting) cta = "No quote right now";
  else if (!fresh) cta = "Getting the best price…";
  else if (needAck && !acked) cta = "Confirm the token address first";
  else if (steep && !impactOk) cta = "Confirm the price impact first";
  else canReview = true;

  // The trade reviewed is the quote on screen at the click: inputs are locked while it is prepared,
  // and the prepared calls must match it.
  const review = async () => {
    if (!canReview || !q || preparing) return;
    const snap = q;
    setErr(null); setPreparing(true);
    try {
      const p = await rpc<PreparedSwap>("prepareSwap", { id: account.id, quoteId: snap.quoteId, slippage: snap.slippage });
      if (!alive.current) { rpc("drop", { prepId: p.prepId }).catch(() => {}); return; }
      const bad = preparedMismatch(snap, p);
      if (bad) { rpc("drop", { prepId: p.prepId }).catch(() => {}); setErr(bad); return; }
      setShown(snap); setPrepared(p); setStage("review");
    } catch (e) {
      const m = errMsg(e);
      if (isExpiredError(m)) { setTick((x) => x + 1); setErr("The price moved. The quote is updated: check it and review again."); }
      else setErr(m);
    } finally {
      if (alive.current) setPreparing(false);
    }
  };
  const backToForm = () => {
    if (sending) return;
    if (prepared) rpc("drop", { prepId: prepared.prepId }).catch(() => {});
    setPrepared(null); setShown(null); setErr(null); setStage("form"); setTick((x) => x + 1);
  };
  const upgradeFirst = () => { backToForm(); onUpgrade?.(); };
  const confirm = async (ecdsaOnly = false) => {
    if (!prepared || sending) return;
    setSending(true); setErr(null);
    try {
      const h = await rpc<string>("send", { prepId: prepared.prepId, ...(ecdsaOnly ? { ecdsaOnly: true } : {}) });
      setTx(h); setTxState("pending"); setPrepared(null); setStage("sent");
    } catch (e) {
      const m = errMsg(e);
      if (upgradedDuringReview(m)) {
        if (prepared) rpc("drop", { prepId: prepared.prepId }).catch(() => {});
        setPrepared(null); setShown(null); setStage("form"); setTick((x) => x + 1);
        setErr(JUST_UPGRADED);
        onRefresh?.();
        return;
      }
      if (isExpiredError(m)) {
        setPrepared(null); setShown(null); setStage("form"); setTick((x) => x + 1);
        setErr("The review timed out before you confirmed. Nothing was sent. Here is a new quote: check it and review again.");
      } else setErr(m);
    } finally {
      setSending(false);
    }
  };
  const swapAgain = () => {
    setTx(null); setShown(null); setAmountText(""); setQuote(null); setErr(null); setMaxNote(null); setStage("form");
    loadHeld(); loadBalances(); loadFeeReserve().catch(() => {});
  };

  // After sending: follow the transaction until it lands (same wording as Send).
  useEffect(() => {
    if (!tx) return;
    let live = true, n = 0;
    const poll = () => rpc<{ hash: string; state: TxState }[]>("pendingStatus", { id: account.id }).then((list) => {
      const mine = list.find((x) => sameAddr(x.hash, tx));
      if (!live) return;
      if (mine) setTxState(mine.state);
      if ((!mine || mine.state === "pending" || mine.state === "unknown") && ++n < 60) timer = setTimeout(poll, 4_000);
    }).catch(() => { if (live && ++n < 60) timer = setTimeout(poll, 4_000); });
    let timer = setTimeout(poll, 2_500);
    return () => { live = false; clearTimeout(timer); };
  }, [tx]);

  if (picking) {
    return (
      <TokenSelect
        side={picking}
        account={account}
        yours={yours}
        current={picking === "sell" ? pay.id : get?.id ?? null}
        onClose={() => setPicking(null)}
        onPick={(t) => choose(picking, t)}
      />
    );
  }

  if (stage === "sent" && tx) {
    const failed = txState === "reverted" || txState === "rejected";
    return (
      <main>
        <Header title="Swap" onBack={onBack} />
        <section class="result">
          <span class="result__icon"><Icon name={failed ? "alert" : "check"} size={28} /></span>
          <h2 class="result__title">{txState === "succeeded" ? "Swapped" : failed ? "Not swapped" : "Swap sent"}</h2>
          {shown && <p class="muted"><b class="num">{fmtAmount(shown.sellAmount, shown.sellDecimals)} {shown.sellSymbol}</b> for {shown.buySymbol}</p>}
          <p class="tx-state" role="status">
            {txState === "succeeded" ? <><Icon name="check" size={14} />Confirmed on Starknet</>
              : txState === "reverted" ? <><Icon name="alert" size={14} />It reverted: only the fee was paid. See Voyager for the reason.</>
                : txState === "rejected" ? <><Icon name="alert" size={14} />The network did not accept it. Nothing was paid.</>
                  : <><span class="spinner spinner--xs" aria-hidden="true" />Waiting for it to land. You can close this window.</>}
          </p>
          <a class="btn ghost" href={EXPLORER_TX + tx} target="_blank" rel="noreferrer">View on Voyager<Icon name="external" size={14} /></a>
          <Btn onClick={onBack}>Done</Btn>
          <Btn kind="ghost" onClick={swapAgain}>Swap again</Btn>
        </section>
      </main>
    );
  }

  if (stage === "review" && prepared && shown && get) {
    const s = shown;
    const sImpact = impactBps(s);
    const sClass = sImpact == null ? "" : sImpact <= IMPACT_WARN_BPS ? "is-bad" : sImpact <= -100 ? "is-warn" : "";
    const sRoutes = s.routes.filter((r) => r.name).map((r) => `${r.name}${s.routes.length > 1 ? ` ${Math.round(r.percent * 100)}%` : ""}`).join(" · ");
    return (
      <main>
        <Header title="Review swap" onBack={backToForm} />
        <section class="stack">
          <div class="swap-review">
            <div class="swap-review__row">
              <span class="label">You pay</span>
              <span class="swap-review__amt"><TokenMark t={pay} size={28} /><b class="num">{fmtAmount(prepared.sellAmount, s.sellDecimals)}</b> {s.sellSymbol}</span>
              {s.sellUsd != null && <small class="muted num">{fmtUsd(s.sellUsd)}</small>}
            </div>
            <span class="swap-review__arrow" aria-hidden="true"><Icon name="chevron" size={16} /></span>
            <div class="swap-review__row">
              <span class="label">You receive</span>
              <span class="swap-review__amt"><TokenMark t={get} size={28} /><b class="num">{fmtAmount(s.buyAmount, s.buyDecimals)}</b> {s.buySymbol}</span>
              <small class="muted">At least <span class="num">{fmtAmount(prepared.minReceived, s.buyDecimals)} {s.buySymbol}</span>, or nothing happens</small>
            </div>
          </div>
          <dl class="swap-details">
            <dt>Rate</dt><dd class="num">{rateText(s, s.sellSymbol, s.buySymbol, invertRate)}</dd>
            <dt>Price impact</dt><dd class={`num ${sClass}`}>{sImpact == null ? "Not quoted" : `${fmtImpact(sImpact)}${s.priceImpactBps == null ? " (from USD prices)" : ""}`}</dd>
            <dt>Max slippage</dt><dd class="num">{pct(s.slippage)}</dd>
            <dt>AVNU fee</dt><dd class="num">{(s.avnuFeeBps / 100).toFixed(2)}%</dd>
            {sRoutes && <><dt>Route</dt><dd>{sRoutes}</dd></>}
          </dl>
          <FeeBox quote={prepared} strkUsd={strkUsd} />
          <ErrNear msg={err} />
          {gate.kind === "hold-upgrading" ? (
            <p class="notice notice--warn small"><Icon name="alert" size={14} /><span>{HOLD_STAKE}</span></p>
          ) : gate.kind === "ecdsa-warn" ? (
            <SigningChoice verb="swap" ecdsaLabel={ecdsaOnlyLabel("swap")} busy={sending} onUpgrade={onUpgrade ? upgradeFirst : undefined} onEcdsa={() => confirm(true)} />
          ) : (
            <Btn keepLabel disabled={sending} onClick={() => confirm(false)}>{sending ? "Sending…" : "Confirm swap"}</Btn>
          )}
          <p class="hint center-text">{gate.kind === "ecdsa-warn" ? `The wallet simulated this trade: only ${s.sellSymbol} leaves your account.` : `Signed on this device with your account's keys. The wallet simulated this trade: only ${s.sellSymbol} leaves your account.`}</p>
        </section>
      </main>
    );
  }

  const rate = q ? rateText(q, q.sellSymbol, q.buySymbol, invertRate) : null;
  const routes = q ? q.routes.filter((r) => r.name).map((r) => `${r.name}${q.routes.length > 1 ? ` ${Math.round(r.percent * 100)}%` : ""}`).join(" · ") : "";
  const impactClass = impact != null ? (impact <= IMPACT_WARN_BPS ? "is-bad" : impact <= -100 ? "is-warn" : "") : "";
  const shownQuote = q ?? (sameShape ? quote : null);
  const reserveWei = feeRes && !feeRes.short ? heldForSwap(feeRes, shownQuote?.gasFees) : null;
  const headerBusy = quoteHeaderBusy(quoting, !!shownQuote);
  const strkFeeHint = pay.id === "STRK" && amountWei != null && balWei != null && !tooMuch && reserveWei != null && amountWei + reserveWei > balWei;
  let outText = "";
  let outView: ComponentChildren;
  if (q) { outText = fmtAmount(q.buyAmount, q.buyDecimals); outView = outText; }
  else if (quoting && sameShape) { outText = fmtAmount(quote!.buyAmount, quote!.buyDecimals); outView = outText; }
  else if (quoting) outView = <span class="skeleton" style={{ width: "5ch" }} />;
  else { outText = "0"; outView = "0"; }
  const paySize = swapInputSize(amountText);
  const outSize = swapInputSize(outText);

  const ring = 2 * Math.PI * 8;
  return (
    <main>
      <Header
        title="Swap"
        onBack={onBack}
        right={
          <>
            {ready && !(quoteErr && !quoting && nextAt == null) && (
              <button type="button" class="icon-btn quote-timer" onClick={() => { if (!quoting) setTick((x) => x + 1); }} aria-label="Refresh quote" title="Refresh quote">
                <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" class={headerBusy ? "spin" : ""}>
                  <circle cx="10" cy="10" r="8" class="quote-timer__track" />
                  <circle cx="10" cy="10" r="8" class="quote-timer__bar" style={{ strokeDasharray: ring, strokeDashoffset: headerBusy ? ring * 0.7 : nextAt == null ? ring : ring * (1 - Math.min(1, left / (QUOTE_REFRESH_MS / 1000))) }} />
                </svg>
              </button>
            )}
            <button type="button" class={`icon-btn${settingsOpen ? " is-on" : ""}`} onClick={() => setSettingsOpen((o) => !o)} aria-label="Slippage settings" aria-expanded={settingsOpen} disabled={preparing}>
              <Icon name="settings" />
            </button>
          </>
        }
      />
      <section class="stack swap">
        {settingsOpen && (
          <div class="swap-settings">
            <div class="swap-settings__head"><span>Max slippage</span><b class="num">{pct(slippage)}</b></div>
            <div class="swap-settings__row">
              <div class="segmented" role="radiogroup" aria-label="Max slippage">
                {SLIPPAGE_PRESETS.map((s) => (
                  <label key={s}><input type="radio" name="slippage" checked={slippage === s && customPct === ""} disabled={preparing} onChange={() => { setSlippage(s); setCustomPct(""); saveSlippage(s); }} />{pct(s)}</label>
                ))}
              </div>
              <input class={`num swap-settings__custom${customErr ? " is-bad" : ""}`} inputMode="decimal" placeholder="Custom" aria-label="Custom slippage percent" aria-invalid={!!customErr} aria-describedby={customErr ? "slip-err" : undefined}
                value={customPct} disabled={preparing} onInput={(e) => setCustom((e.target as HTMLInputElement).value)} />
            </div>
            {customErr && <p class="swap-field-err" id="slip-err">{customErr}. Still using {pct(slippage)}.</p>}
            <p class="hint">If the price moves against you by more than this before the trade lands, it is cancelled and only the network fee is spent.{slippage > 0.05 ? " High slippage can be exploited by bots." : ""}</p>
          </div>
        )}

        <div class="swap-cards">
          <div class="swap-card">
            <div class="swap-card__top"><span class="label">You pay</span>
              {pay.balance != null && (
                <span class="swap-card__bal">Balance <span class="num">{fmtAmount(pay.balance, pay.decimals)}</span>
                  {balWei != null && balWei > 0n && <button type="button" class="link-btn" onClick={max} disabled={locked}>Max</button>}
                </span>
              )}
            </div>
            <div class="swap-card__main">
              <input class={`swap-input num${paySize ? ` ${paySize}` : ""}${tooMuch || inputErr ? " is-bad" : ""}`} inputMode="decimal" autoComplete="off" placeholder="0" aria-label={`Amount of ${pay.symbol} to pay`} title={amountText}
                aria-invalid={!!inputErr || tooMuch} aria-describedby={inputErr ? "amount-err" : undefined} value={amountText} disabled={preparing}
                onInput={(e) => { setAmountText((e.target as HTMLInputElement).value); setErr(null); setMaxNote(null); }}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (canReview) review(); } }} />
              <TokenButton t={pay} label={`Pay with ${pay.symbol}. Change token`} onClick={() => setPicking("sell")} disabled={locked} />
            </div>
            <div class="swap-card__foot">{q && q.sellUsd != null ? <span class="num">{fmtUsd(q.sellUsd)}</span> : <span>&nbsp;</span>}</div>
          </div>

          <button type="button" class="swap-flip" onClick={flip} disabled={!buy || locked} aria-label="Switch tokens"><Icon name="swap" size={16} /></button>

          <div class="swap-card swap-card--out">
            <div class="swap-card__top"><span class="label">You receive</span>
              {get?.balance != null && <span class="swap-card__bal">Balance <span class="num">{fmtAmount(get.balance, get.decimals)}</span></span>}
            </div>
            <div class="swap-card__main">
              <output class={`swap-input swap-input--out num${outSize ? ` ${outSize}` : ""}${quoting ? " is-loading" : ""}`} aria-label="Estimated amount you receive" title={outText || undefined}>
                {outView}
              </output>
              <TokenButton t={get} label={get ? `Receive ${get.symbol}. Change token` : "Select a token to receive"} onClick={() => setPicking("buy")} disabled={locked} />
            </div>
            <div class="swap-card__foot">
              {q && q.buyUsd != null ? <span class="num">{fmtUsd(q.buyUsd)}{q.sellUsd ? <span class={`swap-diff ${impactClass}`}> ({(((q.buyUsd - q.sellUsd) / q.sellUsd) * 100).toFixed(2)}%)</span> : null}</span> : <span>&nbsp;</span>}
            </div>
          </div>
        </div>
        <p class="sr-only" role="status">{announce}</p>

        {inputErr && <p class="swap-field-err" id="amount-err">{inputErr}</p>}
        {maxNote && <p class="hint">{maxNote}</p>}
        {strkFeeHint && <p class="hint">Leave {formatUnits(reserveWei!, 18, 4)} STRK for the fee limit. You can swap up to {formatUnits(balWei! > reserveWei! ? balWei! - reserveWei! : 0n, 18, 4)} STRK.</p>}
        {gasShort && <p class="notice notice--warn small"><Icon name="alert" size={14} /><span>Swaps pay the network fee in STRK, and this account has too little. Add STRK first.</span></p>}

        {needAck && get && (
          <div class="swap-warn">
            <p><b>{get.symbol} is not verified.</b> Anyone can create a token with this name. Check that <a href={EXPLORER_CONTRACT + get.token} target="_blank" rel="noreferrer">{shortAddr(get.token)}</a> is the address the project itself publishes.</p>
            <label class="check"><input type="checkbox" checked={acked} disabled={preparing} onChange={(e) => setAckFor((e.target as HTMLInputElement).checked ? get.id : null)} /> I checked the contract address</label>
          </div>
        )}

        {q && (
          <div class="swap-info">
            <div class="swap-info__head">
              <button type="button" class="swap-info__rate num" onClick={() => setInvertRate((x) => !x)} title="Show the other way round">{rate}</button>
              <button type="button" class={`swap-info__sum ${impactClass}`} onClick={() => setDetailsOpen((o) => !o)} aria-expanded={detailsOpen} aria-label="Trade details">
                {impact != null && impact <= -100 ? `Impact ${fmtImpact(impact)}` : "Details"}<Icon name="chevron" size={14} />
              </button>
            </div>
            {detailsOpen && (
              <dl class="swap-details">
                <dt>Minimum received</dt><dd class="num">{fmtAmount(q.minReceived, q.buyDecimals)} {q.buySymbol}</dd>
                <dt>Price impact</dt><dd class={`num ${impactClass}`}>{impact == null ? "Not quoted" : `${fmtImpact(impact)}${q.priceImpactBps == null ? " (from USD prices)" : ""}`}</dd>
                <dt>Max slippage</dt><dd class="num">{pct(q.slippage)}</dd>
                <dt>AVNU fee</dt><dd class="num">{(q.avnuFeeBps / 100).toFixed(2)}%</dd>
                <dt>Network fee</dt><dd>Shown before you confirm</dd>
                {routes && <><dt>Route</dt><dd>{routes}</dd></>}
              </dl>
            )}
          </div>
        )}

        {steep && (
          <label class="check swap-warn-check"><input type="checkbox" checked={impactOk} disabled={preparing} onChange={(e) => setImpactAck((e.target as HTMLInputElement).checked ? { key, bps: impact! } : null)} /> Price impact is {fmtImpact(impact!)}. I accept losing that much value on this trade</label>
        )}

        {quoteErr && !quoting && <Err msg={quoteErr} />}
        <ErrNear msg={err} />
        <Btn keepLabel disabled={(!canReview && cta !== "No quote right now") || preparing} onClick={cta === "No quote right now" ? () => setTick((x) => x + 1) : review}>{cta}</Btn>
      </section>
    </main>
  );
}

/**
 * Token list for either side. Paying: tokens you hold. Receiving: your tokens, then AVNU's popular
 * or community lists, or search results, or a pasted contract address. A token whose decimals are
 * not known (or one from a remote list) is read from its contract before it is used.
 */
function TokenSelect({ side, account, yours, current, onPick, onClose }: {
  side: "sell" | "buy";
  account: AccountView;
  yours: Tok[];
  current: string | null;
  onPick: (t: Tok) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<"popular" | "community">("popular");
  const [remote, setRemote] = useState<FoundToken[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const alive = useRef(true);
  const seq = useRef(0);
  useEffect(() => () => { alive.current = false; }, []);
  const text = q.trim();
  const lower = text.toLowerCase();
  const byAddress = isAddress(text);
  const searchRemote = side === "buy" && IS_MAINNET;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (!searchRemote || byAddress) { setRemote([]); return; }
    let live = true;
    setRemote(null); setErr(null);
    const t = setTimeout(() => {
      rpc<FoundToken[]>("findTokens", { query: text, kind })
        .then((r) => { if (live) setRemote(r); })
        .catch((e) => { if (live) { setRemote([]); setErr(errMsg(e)); } });
    }, text ? 300 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [text, kind, byAddress, searchRemote]);

  const match = (t: { symbol: string; name: string; token: string }) =>
    !lower || t.symbol.toLowerCase().includes(lower) || t.name.toLowerCase().includes(lower) || (byAddress && sameAddr(t.token, text));
  const mine = yours.filter((t) => (side === "sell" ? t.balance != null && BigInt(t.balance) > 0n : true) && match(t));
  const others = (remote ?? []).filter((r) => !yours.some((y) => sameAddr(y.token, r.token)));
  const pastedKnown = byAddress && (mine.length > 0 || others.some((r) => sameAddr(r.token, text)));

  /** Reads the token from its contract (symbol, decimals, balance), then picks it if still wanted. */
  const pickRemote = async (address: string, verified: boolean, logo?: string) => {
    if (busy) return;
    const my = ++seq.current;
    setErr(null); setBusy(address);
    try {
      const row = await rpc<TokenBalance>("lookupToken", { id: account.id, address });
      if (!alive.current || my !== seq.current) return;
      const t = fromBalance(logo && !row.logo ? { ...row, logo } : row, verified || !!row.builtin);
      if (side === "sell" && (!t.balance || BigInt(t.balance) === 0n)) throw new Error(`You hold no ${t.symbol}.`);
      onPick(t);
    } catch (e) { if (alive.current && my === seq.current) setErr(errMsg(e)); }
    finally { if (alive.current && my === seq.current) setBusy(null); }
  };

  const badge = (t: { featured?: boolean; verified: boolean }) =>
    t.featured ? <span class="badge badge--ours">AetherBase</span> : t.verified ? <span class="badge">Verified</span> : <span class="badge badge--warn">Unverified</span>;

  const row = (t: Tok) => (
    <li class="asset" key={t.id}>
      <button type="button" class={`asset__pick${current === t.id ? " is-current" : ""}`} disabled={!!busy}
        onClick={() => (t.raw ? pickRemote(t.token, t.verified, t.logo) : onPick(t))}>
        <TokenMark t={t} size={36} />
        <span class="asset__name">{busy === t.token ? "Reading the contract…" : t.symbol}<small>{t.name}</small></span>
        <span class="asset__value">
          {t.balance != null && !t.raw && <b class="num">{fmtAmount(t.balance, t.decimals)}</b>}
          {side === "buy" ? badge(t)
            : t.featured ? <small class="badge badge--ours">AetherBase</small>
              : t.usd && t.verified !== false && t.balance && !t.raw ? <small class="num">{fmtUsd(Number(formatUnits(t.balance, t.decimals, 6).replace(/,/g, "")) * t.usd)}</small> : null}
        </span>
      </button>
    </li>
  );

  return (
    <main>
      <Header title={side === "sell" ? "Pay with" : "Receive"} onBack={onClose} />
      <section class="stack">
        <input type="search" autoFocus spellcheck={false} autoComplete="off" placeholder={searchRemote ? "Search name or paste address" : "Search your tokens"} aria-label="Search tokens" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
        {searchRemote && !text && (
          <div class="chips" role="radiogroup" aria-label="Token list">
            <label class="chip-opt"><input type="radio" name="token-list" checked={kind === "popular"} onChange={() => setKind("popular")} />Popular</label>
            <label class="chip-opt"><input type="radio" name="token-list" checked={kind === "community"} onChange={() => setKind("community")} />Community &amp; memes</label>
          </div>
        )}

        {mine.length > 0 && (
          <>
            <h2 class="list-h">Your tokens</h2>
            <ul class="assets" aria-label="Your tokens">{mine.map(row)}</ul>
          </>
        )}

        {side === "buy" && byAddress && !pastedKnown && (
          <ul class="assets" aria-label="Token by address">
            <li class="asset">
              <button type="button" class="asset__pick" disabled={!!busy} onClick={() => pickRemote(text, isFeatured(text))}>
                <span class="effect__glyph asset__glyph" aria-hidden="true">#</span>
                <span class="asset__name">{busy ? "Reading the contract…" : "Use this contract"}<small>{shortAddr(text)}</small></span>
              </button>
            </li>
          </ul>
        )}

        {searchRemote && !byAddress && (
          <>
            <h2 class="list-h">{text ? "Results" : kind === "popular" ? "Popular" : "Community & memes"}</h2>
            {remote === null && <ul class="assets" aria-label="Loading">{[0, 1, 2, 3].map((i) => <li class="asset" key={i}><span class="skeleton asset__glyph" /><span class="asset__name"><span class="skeleton" style={{ width: "6ch" }} /><small><span class="skeleton" style={{ width: "12ch" }} /></small></span></li>)}</ul>}
            {remote && others.length === 0 && !err && <p class="muted">{text ? "No tokens found. Paste the token's contract address instead." : "Nothing to show."}</p>}
            {others.length > 0 && (
              <ul class="assets" aria-label="Tokens">
                {others.map((t) => (
                  <li class="asset" key={t.token}>
                    <button type="button" class="asset__pick" disabled={!!busy} onClick={() => pickRemote(t.token, t.verified, t.logo)}>
                      <TokenLogo t={t} size={36} />
                      <span class="asset__name">{busy === t.token ? "Reading the contract…" : t.symbol}<small>{t.name} · {shortAddr(t.token)}</small></span>
                      {badge(t)}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {side === "sell" && mine.length === 0 && <p class="muted">{text ? "None of your tokens match." : "No tokens with a balance yet."}</p>}
        {searchRemote && <p class="hint">Token list from AVNU; only your search text is sent. Anyone can create a token with any name, so check the address.</p>}
        <Err msg={err} />
      </section>
    </main>
  );
}
