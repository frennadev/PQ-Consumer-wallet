// Swap screen, laid out like the swap pages people know from other wallets and DEXes: a "You pay"
// card and a "You receive" card, a token button on each that opens a searchable list, quotes that
// update as you type and refresh on their own, and slippage behind a settings button.
// Quotes come from AVNU through the background; nothing is signed until the review step.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { rpc } from "./rpc.js";
import { Btn, Err, FeeBox, Header, TokenIcon, TokenLogo } from "./components.js";
import { Icon } from "./icons.js";
import { IMPACT_WARN_BPS } from "../background/swap.js";
import { formatUnits, isAddress, parseUnits, shortAddr } from "../shared/format.js";
import type { FoundToken } from "../background/discover.js";
import { AETHER_TOKEN, isFeatured } from "../shared/featured.js";
import type { AccountView, FeeQuote, TokenBalance } from "../shared/types.js";
import { EXPLORER_CONTRACT, EXPLORER_TX, IS_MAINNET } from "../shared/types.js";

const STRK_ADDR = "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const ETH_ADDR = "0x49d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7";
/** Kept back by Max when paying with STRK: a hybrid transaction costs about 1 to 1.14 STRK. */
const FEE_RESERVE = 1_500_000_000_000_000_000n;
const QUOTE_DEBOUNCE_MS = 450;
const QUOTE_REFRESH_MS = 15_000;
const SLIPPAGE_PRESETS = [0.005, 0.01, 0.03];

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sameAddr = (a: string, b: string) => { try { return BigInt(a) === BigInt(b); } catch { return false; } };
const hex = (a: string) => "0x" + BigInt(a).toString(16);
const builtinId = (addr: string): "STRK" | "ETH" | null => (sameAddr(addr, STRK_ADDR) ? "STRK" : sameAddr(addr, ETH_ADDR) ? "ETH" : null);
const pct = (s: number) => `${(s * 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
const fmtUsd = (v: number) => (v > 0 && v < 0.01 ? "<$0.01" : "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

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
}

interface SwapView {
  quoteId: string;
  sellToken: string;
  buyToken: string;
  sellSymbol: string;
  buySymbol: string;
  sellDecimals: number;
  buyDecimals: number;
  sellAmount: string;
  buyAmount: string;
  minReceived: string;
  slippage: number;
  priceImpactBps: number | null;
  avnuFeeBps: number;
  routes: { name: string; percent: number }[];
  gasFees: string;
  sellUsd?: number;
  buyUsd?: number;
}

const STRK: Tok = { id: "STRK", token: STRK_ADDR, symbol: "STRK", name: "Starknet", decimals: 18, verified: true };
const ETH: Tok = { id: "ETH", token: ETH_ADDR, symbol: "ETH", name: "Ether", decimals: 18, verified: true };
const AETHER: Tok = { id: hex(AETHER_TOKEN), token: AETHER_TOKEN, symbol: "AETHER", name: "AetherBase", decimals: 18, logo: "brand/mark.png", verified: true, featured: true };

function fromBalance(t: TokenBalance, verified = t.verified !== false): Tok {
  const id = builtinId(t.token) ?? hex(t.token);
  const tok: Tok = { id, token: t.token, symbol: t.symbol, name: t.name || t.symbol, decimals: t.decimals, balance: t.balance, verified: verified || isFeatured(t.token) };
  if (t.logo) tok.logo = t.logo;
  if (t.usd) tok.usd = t.usd;
  if (isFeatured(t.token)) tok.featured = true;
  return tok;
}

/** Up to 6 decimals for small amounts, fewer as the number grows, so the big figure stays readable. */
function fmtAmount(wei: string | bigint, decimals: number): string {
  const v = BigInt(wei);
  const whole = v / 10n ** BigInt(decimals);
  const frac = whole >= 10_000n ? 2 : whole >= 1n ? 4 : 6;
  return formatUnits(v, decimals, frac);
}

/** Keeps what the user types to digits and one decimal point, at most `decimals` places. */
function cleanAmount(v: string, decimals: number): string {
  let s = v.replace(/,/g, ".").replace(/[^0-9.]/g, "");
  const i = s.indexOf(".");
  if (i >= 0) s = s.slice(0, i + 1) + s.slice(i + 1).replace(/\./g, "").slice(0, decimals);
  if (s.startsWith(".")) s = "0" + s;
  return s.replace(/^0+(?=\d)/, "");
}

function TokenMark({ t, size = 28 }: { t: Tok; size?: number }) {
  return t.id === "STRK" || t.id === "ETH" ? <TokenIcon sym={t.id} size={size} /> : <TokenLogo t={t} size={size} />;
}

function TokenButton({ t, onClick, label }: { t: Tok | null; onClick: () => void; label: string }) {
  return (
    <button type="button" class={`tok-btn${t ? "" : " tok-btn--empty"}`} onClick={onClick} aria-label={label}>
      {t && <TokenMark t={t} size={24} />}
      <span>{t ? t.symbol : "Select token"}</span>
      <Icon name="chevron" size={14} />
    </button>
  );
}

export function Swap({ account, onBack }: { account: AccountView; onBack: () => void }) {
  const [held, setHeld] = useState<Tok[]>([]);
  const [sell, setSell] = useState<Tok>(STRK);
  const [buy, setBuy] = useState<Tok | null>(IS_MAINNET ? AETHER : ETH);
  const [amount, setAmount] = useState("");
  const [slippage, setSlippage] = useState(0.01);
  const [customPct, setCustomPct] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [picking, setPicking] = useState<"sell" | "buy" | null>(null);
  const [ack, setAck] = useState(false);
  const [impactOk, setImpactOk] = useState(false);
  const [quote, setQuote] = useState<SwapView | null>(null);
  const [quotedAt, setQuotedAt] = useState(0);
  const [quoting, setQuoting] = useState(false);
  const [quoteErr, setQuoteErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [invertRate, setInvertRate] = useState(false);
  const [stage, setStage] = useState<"form" | "review" | "sent">("form");
  const [prepared, setPrepared] = useState<FeeQuote | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const reqId = useRef(0);

  useEffect(() => {
    rpc<TokenBalance[]>("otherTokens", { id: account.id })
      .then((rows) => setHeld(rows.filter((r) => !r.builtin).map((r) => fromBalance(r))))
      .catch(() => {});
  }, [account.id]);

  // Balances follow the account view (STRK, ETH) and the held list (everything else).
  const withBalance = (t: Tok): Tok => {
    if (t.id === "STRK") return { ...t, ...(account.balances ? { balance: account.balances.STRK } : {}) };
    if (t.id === "ETH") return { ...t, ...(account.balances ? { balance: account.balances.ETH } : {}) };
    const h = held.find((x) => x.id === t.id);
    return h ? { ...t, balance: h.balance ?? t.balance, ...(h.usd ? { usd: h.usd } : {}), ...(t.logo || !h.logo ? {} : { logo: h.logo }) } as Tok : t;
  };
  const pay = withBalance(sell);
  const get = buy ? withBalance(buy) : null;
  const yours = useMemo(() => [withBalance(STRK), withBalance(ETH), ...held], [held, account.balances]);

  const amountWei = useMemo(() => {
    if (!amount) return null;
    try { const w = parseUnits(amount, pay.decimals); return w > 0n ? w : null; } catch { return null; }
  }, [amount, pay.decimals]);
  const balWei = pay.balance != null ? BigInt(pay.balance) : null;
  const tooMuch = amountWei != null && balWei != null && amountWei > balWei;
  const ready = stage === "form" && !!get && amountWei != null && !tooMuch && pay.id !== get.id;

  // Live quote: after typing pauses, and again every 15 s while the screen is open.
  useEffect(() => {
    if (!ready || !get || amountWei == null) {
      reqId.current++;
      setQuoting(false); setQuoteErr(null);
      if (!amountWei) setQuote(null);
      return;
    }
    const my = ++reqId.current;
    setQuoting(true); setQuoteErr(null);
    const t = setTimeout(async () => {
      try {
        const q = await rpc<SwapView>("quoteSwap", { id: account.id, sellToken: pay.id, buyToken: get.id, sellAmountWei: amountWei.toString(), slippage });
        if (my === reqId.current) { setQuote(q); setQuotedAt(Date.now()); }
      } catch (e) {
        if (my === reqId.current) { setQuote(null); setQuoteErr(errMsg(e)); }
      } finally {
        if (my === reqId.current) setQuoting(false);
      }
    }, tick ? 0 : QUOTE_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [ready, pay.id, get?.id, amountWei?.toString(), slippage, tick]);

  useEffect(() => {
    if (stage !== "form") return;
    const i = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(i);
  }, [stage]);
  useEffect(() => {
    if (ready && !quoting && quotedAt && now - quotedAt >= QUOTE_REFRESH_MS && !document.hidden) setTick((x) => x + 1);
  }, [now]);

  const fresh = !!quote && !!get && amountWei != null && quote.sellAmount === amountWei.toString()
    && sameAddr(quote.sellToken, pay.token) && sameAddr(quote.buyToken, get.token);
  const needAck = !!get && !get.verified;
  const steep = fresh && quote!.priceImpactBps != null && quote!.priceImpactBps <= IMPACT_WARN_BPS;
  const left = quotedAt ? Math.max(0, Math.ceil((QUOTE_REFRESH_MS - (now - quotedAt)) / 1000)) : 0;

  const choose = (side: "sell" | "buy", t: Tok) => {
    setErr(null); setPicking(null);
    if (side === "sell") {
      if (get && get.id === t.id) setBuy(sell);
      setSell(t);
      setAmount((a) => cleanAmount(a, t.decimals));
    } else {
      if (t.id === pay.id) setSell(buy ?? (t.id === "STRK" ? ETH : STRK));
      setBuy(t);
      setAck(false);
    }
    setImpactOk(false);
  };
  const flip = () => {
    if (!buy) return;
    setSell(buy); setBuy(sell); setAck(!!sell.verified); setImpactOk(false); setErr(null);
    setAmount((a) => cleanAmount(a, buy.decimals));
  };
  const max = () => {
    if (balWei == null) return;
    const w = pay.id === "STRK" ? (balWei > FEE_RESERVE ? balWei - FEE_RESERVE : 0n) : balWei;
    setAmount(w > 0n ? formatUnits(w, pay.decimals, pay.decimals).replace(/,/g, "") : "");
  };

  const review = async () => {
    if (!quote) return;
    setErr(null);
    try {
      setPrepared(await rpc<FeeQuote>("prepareSwap", { id: account.id, quoteId: quote.quoteId, slippage: quote.slippage }));
      setStage("review");
    } catch (e) {
      const m = errMsg(e);
      if (/expired|new quote|Slippage changed/i.test(m)) { setTick((x) => x + 1); setErr("The price moved. The quote is updated: check it and review again."); }
      else setErr(m);
    }
  };
  const backToForm = () => { if (prepared) rpc("drop", { prepId: prepared.prepId }).catch(() => {}); setPrepared(null); setStage("form"); setTick((x) => x + 1); };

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
    return (
      <main>
        <Header title="Swap" onBack={onBack} />
        <section class="result">
          <span class="result__icon"><Icon name="check" size={28} /></span>
          <h2 class="result__title">Swap sent</h2>
          <p class="muted">The tokens arrive once the network accepts the transaction, usually within seconds.</p>
          <a class="btn ghost" href={EXPLORER_TX + tx} target="_blank" rel="noreferrer">View on Voyager<Icon name="external" size={14} /></a>
          <Btn onClick={() => { setTx(null); setAmount(""); setQuote(null); setStage("form"); }}>Swap again</Btn>
          <Btn kind="ghost" onClick={onBack}>Done</Btn>
        </section>
      </main>
    );
  }

  const rateText = (() => {
    if (!fresh || !quote) return null;
    const s = BigInt(quote.sellAmount), b = BigInt(quote.buyAmount);
    if (s === 0n || b === 0n) return null;
    const scale = 10n ** 18n;
    if (!invertRate) {
      const per = (b * 10n ** BigInt(quote.sellDecimals) * scale) / s;
      return `1 ${quote.sellSymbol} = ${fmtAmount(per / scale, quote.buyDecimals)} ${quote.buySymbol}`;
    }
    const per = (s * 10n ** BigInt(quote.buyDecimals) * scale) / b;
    return `1 ${quote.buySymbol} = ${fmtAmount(per / scale, quote.sellDecimals)} ${quote.sellSymbol}`;
  })();
  const routes = fresh ? quote!.routes.filter((r) => r.name).map((r) => `${r.name}${quote!.routes.length > 1 ? ` ${Math.round(r.percent * 100)}%` : ""}`).join(" · ") : "";
  const impactClass = fresh && quote!.priceImpactBps != null ? (quote!.priceImpactBps <= IMPACT_WARN_BPS ? "is-bad" : quote!.priceImpactBps <= -100 ? "is-warn" : "") : "";

  if (stage === "review" && prepared && quote && get) {
    return (
      <main>
        <Header title="Review swap" onBack={backToForm} />
        <section class="stack">
          <div class="swap-review">
            <div class="swap-review__row">
              <span class="label">You pay</span>
              <span class="swap-review__amt"><TokenMark t={pay} size={28} /><b class="num">{fmtAmount(quote.sellAmount, quote.sellDecimals)}</b> {quote.sellSymbol}</span>
              {quote.sellUsd != null && <small class="muted num">{fmtUsd(quote.sellUsd)}</small>}
            </div>
            <span class="swap-review__arrow" aria-hidden="true"><Icon name="chevron" size={16} /></span>
            <div class="swap-review__row">
              <span class="label">You receive</span>
              <span class="swap-review__amt"><TokenMark t={get} size={28} /><b class="num">{fmtAmount(quote.buyAmount, quote.buyDecimals)}</b> {quote.buySymbol}</span>
              <small class="muted">At least <span class="num">{fmtAmount(quote.minReceived, quote.buyDecimals)} {quote.buySymbol}</span>, or nothing happens</small>
            </div>
          </div>
          <dl class="swap-details">
            {rateText && <><dt>Rate</dt><dd class="num">{rateText}</dd></>}
            <dt>Price impact</dt><dd class={`num ${impactClass}`}>{quote.priceImpactBps == null ? "Not quoted" : `${(quote.priceImpactBps / 100).toFixed(2)}%`}</dd>
            <dt>Max slippage</dt><dd class="num">{pct(quote.slippage)}</dd>
            <dt>AVNU fee</dt><dd class="num">{(quote.avnuFeeBps / 100).toFixed(2)}%</dd>
            {routes && <><dt>Route</dt><dd>{routes}</dd></>}
          </dl>
          <FeeBox quote={prepared} />
          <Btn onClick={async () => { setErr(null); try { setTx(await rpc<string>("send", { prepId: prepared.prepId })); setPrepared(null); setStage("sent"); } catch (e) { setErr(errMsg(e)); } }}>Confirm swap</Btn>
          <p class="hint center-text">Signed on this device with your account's keys. The wallet simulated this trade: only {quote.sellSymbol} leaves your account.</p>
          <Err msg={err} />
        </section>
      </main>
    );
  }

  let cta = "Review swap";
  let canReview = false;
  if (!get) cta = "Select a token";
  else if (amountWei == null) cta = "Enter an amount";
  else if (tooMuch) cta = `Not enough ${pay.symbol}`;
  else if (quoteErr && !quoting) cta = "No quote right now";
  else if (!fresh) cta = "Getting the best price…";
  else if (needAck && !ack) cta = "Confirm the token address first";
  else if (steep && !impactOk) cta = "Confirm the price impact first";
  else canReview = true;

  const ring = 2 * Math.PI * 8;
  return (
    <main>
      <Header
        title="Swap"
        onBack={onBack}
        right={
          <>
            {ready && (
              <button type="button" class="icon-btn quote-timer" onClick={() => setTick((x) => x + 1)} aria-label={quoting ? "Updating quote" : `Refresh quote (updates in ${left} s)`} title="Refresh quote">
                <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" class={quoting ? "spin" : ""}>
                  <circle cx="10" cy="10" r="8" class="quote-timer__track" />
                  <circle cx="10" cy="10" r="8" class="quote-timer__bar" style={{ strokeDasharray: ring, strokeDashoffset: quoting ? ring * 0.7 : ring * (1 - left / (QUOTE_REFRESH_MS / 1000)) }} />
                </svg>
              </button>
            )}
            <button type="button" class={`icon-btn${settingsOpen ? " is-on" : ""}`} onClick={() => setSettingsOpen((o) => !o)} aria-label="Slippage settings" aria-expanded={settingsOpen}>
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
                <label key={s}><input type="radio" name="slippage" checked={slippage === s && customPct === ""} onChange={() => { setSlippage(s); setCustomPct(""); }} />{pct(s)}</label>
              ))}
            </div>
              <input class="num swap-settings__custom" inputMode="decimal" placeholder="Custom" aria-label="Custom slippage percent" value={customPct} onInput={(e) => {
                const v = cleanAmount((e.target as HTMLInputElement).value, 2);
                setCustomPct(v);
                const n = Number(v);
                if (Number.isFinite(n) && n >= 0.01 && n <= 50) setSlippage(n / 100);
              }} />
            </div>
            <p class="hint">If the price moves against you by more than this before the trade lands, it is cancelled and only the network fee is spent.{slippage > 0.05 ? " High slippage can be exploited by bots." : ""}</p>
          </div>
        )}

        <div class="swap-cards">
          <div class="swap-card">
            <div class="swap-card__top"><span class="label">You pay</span>
              {pay.balance != null && (
                <span class="swap-card__bal">Balance <span class="num">{fmtAmount(pay.balance, pay.decimals)}</span>
                  {balWei != null && balWei > 0n && <button type="button" class="link-btn" onClick={max}>Max</button>}
                </span>
              )}
            </div>
            <div class="swap-card__main">
              <input class={`swap-input num${tooMuch ? " is-bad" : ""}`} inputMode="decimal" autoComplete="off" placeholder="0" aria-label={`Amount of ${pay.symbol} to pay`} value={amount}
                onInput={(e) => { const v = cleanAmount((e.target as HTMLInputElement).value, pay.decimals); (e.target as HTMLInputElement).value = v; setAmount(v); setErr(null); }} />
              <TokenButton t={pay} label={`Pay with ${pay.symbol}. Change token`} onClick={() => setPicking("sell")} />
            </div>
            <div class="swap-card__foot">{fresh && quote!.sellUsd != null ? <span class="num">{fmtUsd(quote!.sellUsd)}</span> : <span>&nbsp;</span>}</div>
          </div>

          <button type="button" class="swap-flip" onClick={flip} disabled={!buy} aria-label="Switch tokens"><Icon name="swap" size={16} /></button>

          <div class="swap-card swap-card--out">
            <div class="swap-card__top"><span class="label">You receive</span>
              {get?.balance != null && <span class="swap-card__bal">Balance <span class="num">{fmtAmount(get.balance, get.decimals)}</span></span>}
            </div>
            <div class="swap-card__main">
              <output class={`swap-input swap-input--out num${quoting ? " is-loading" : ""}${quote && !fresh ? " is-stale" : ""}`} aria-live="polite" aria-label="Estimated amount you receive">
                {quote && get && (fresh || quoting) ? fmtAmount(quote.buyAmount, quote.buyDecimals) : quoting ? <span class="skeleton" style={{ width: "5ch" }} /> : "0"}
              </output>
              <TokenButton t={get} label={get ? `Receive ${get.symbol}. Change token` : "Select a token to receive"} onClick={() => setPicking("buy")} />
            </div>
            <div class="swap-card__foot">
              {fresh && quote!.buyUsd != null ? <span class="num">{fmtUsd(quote!.buyUsd)}{quote!.sellUsd ? <span class={`swap-diff ${impactClass}`}> ({(((quote!.buyUsd - quote!.sellUsd) / quote!.sellUsd) * 100).toFixed(2)}%)</span> : null}</span> : <span>&nbsp;</span>}
            </div>
          </div>
        </div>

        {needAck && get && (
          <div class="swap-warn">
            <p><b>{get.symbol} is not verified.</b> Anyone can create a token with this name. Check that <a href={EXPLORER_CONTRACT + get.token} target="_blank" rel="noreferrer">{shortAddr(get.token)}</a> is the address the project itself publishes.</p>
            <label class="check"><input type="checkbox" checked={ack} onChange={(e) => setAck((e.target as HTMLInputElement).checked)} /> I checked the contract address</label>
          </div>
        )}

        {fresh && (
          <div class="swap-info">
            <div class="swap-info__head">
              <button type="button" class="swap-info__rate num" onClick={() => setInvertRate((x) => !x)} aria-label={`${rateText}. Show the other way round`}>{rateText}</button>
              <button type="button" class={`swap-info__sum ${impactClass}`} onClick={() => setDetailsOpen((o) => !o)} aria-expanded={detailsOpen} aria-label="Trade details">
                {quote!.priceImpactBps != null && quote!.priceImpactBps <= -100 ? `Impact ${(quote!.priceImpactBps / 100).toFixed(2)}%` : "Details"}<Icon name="chevron" size={14} />
              </button>
            </div>
            {detailsOpen && (
              <dl class="swap-details">
                <dt>Minimum received</dt><dd class="num">{fmtAmount(quote!.minReceived, quote!.buyDecimals)} {quote!.buySymbol}</dd>
                <dt>Price impact</dt><dd class={`num ${impactClass}`}>{quote!.priceImpactBps == null ? "Not quoted" : `${(quote!.priceImpactBps / 100).toFixed(2)}%`}</dd>
                <dt>Max slippage</dt><dd class="num">{pct(quote!.slippage)}</dd>
                <dt>AVNU fee</dt><dd class="num">{(quote!.avnuFeeBps / 100).toFixed(2)}%</dd>
                <dt>Network fee</dt><dd>Shown before you confirm</dd>
                {routes && <><dt>Route</dt><dd>{routes}</dd></>}
              </dl>
            )}
          </div>
        )}

        {steep && (
          <label class="check swap-warn-check"><input type="checkbox" checked={impactOk} onChange={(e) => setImpactOk((e.target as HTMLInputElement).checked)} /> Price impact is {(quote!.priceImpactBps! / 100).toFixed(2)}%. I accept losing that much value on this trade</label>
        )}

        <Btn disabled={!canReview} onClick={review}>{cta}</Btn>
        {quoteErr && !quoting && <Err msg={quoteErr} />}
        <Err msg={err} />
      </section>
    </main>
  );
}

/**
 * Token list for either side. Paying: tokens you hold. Receiving: your tokens, then AVNU's popular
 * or community lists, or search results, or a pasted contract address. A picked token is read
 * from its contract before it is used.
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
  const text = q.trim();
  const lower = text.toLowerCase();
  const byAddress = isAddress(text);
  const searchRemote = side === "buy" && IS_MAINNET;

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

  const pickRemote = async (address: string, verified: boolean, logo?: string) => {
    setErr(null); setBusy(address);
    try {
      const row = await rpc<TokenBalance>("lookupToken", { id: account.id, address });
      const t = fromBalance(logo && !row.logo ? { ...row, logo } : row, verified || !!row.builtin);
      if (side === "sell" && (!t.balance || BigInt(t.balance) === 0n)) throw new Error(`You hold no ${t.symbol}.`);
      onPick(t);
    } catch (e) { setErr(errMsg(e)); }
    finally { setBusy(null); }
  };

  const row = (t: Tok) => (
    <li class="asset" key={t.id}>
      <button type="button" class={`asset__pick${current === t.id ? " is-current" : ""}`} onClick={() => onPick(t)}>
        <TokenMark t={t} size={36} />
        <span class="asset__name">{t.symbol}<small>{t.name}</small></span>
        <span class="asset__value">
          {t.balance != null && <b class="num">{fmtAmount(t.balance, t.decimals)}</b>}
          {t.featured ? <small class="badge badge--ours">AetherBase</small> : t.usd && t.balance ? <small class="num">{fmtUsd(Number(formatUnits(t.balance, t.decimals, 6).replace(/,/g, "")) * t.usd)}</small> : null}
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
                      {t.featured ? <span class="badge badge--ours">AetherBase</span> : t.verified ? <span class="badge">Verified</span> : <span class="badge badge--warn">Unverified</span>}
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
