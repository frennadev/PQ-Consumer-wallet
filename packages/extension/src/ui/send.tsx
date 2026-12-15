// Send, receive, and the post-upgrade test transfer. Every signing action here shows what it does
// first, then signs once: the button is busy while it runs, and the background sends a reviewed
// transaction only once whatever the popup does.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { rpc } from "./rpc.js";
import { AddressGroups, AddressQr, Btn, Copy, Err, FeeBox, Field, Header, More, SigningChoice, SkyDot, Steps, TokenIcon, TokenLogo, TokenMark, usdText } from "./components.js";
import { HOLD_SEND, JUST_UPGRADED, ecdsaOnlyLabel, signingGate, upgradedDuringReview } from "../shared/signing-policy.js";
import { Icon } from "./icons.js";
import { formatUnits, isAddress, shortAddr } from "../shared/format.js";
import { looksIncompleteAddress, padAddress, parseSendAmount } from "../shared/input.js";
import { DROPPED_AFTER_MS } from "../background/history.js";
import type { AccountView, FeeQuote, RecentRecipient, RecipientCheck, TokenBalance } from "../shared/types.js";
import { EXPLORER_TX, NETWORK_LABEL } from "../shared/types.js";
import { CORE_TOKENS, checkAddressInput } from "../shared/tokens.js";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

const ago = (ms: number) => {
  const m = Math.round((Date.now() - ms) / 60_000);
  if (m < 2) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
};

/** USD price per whole STRK / ETH (mainnet oracle); null where there is none. */
function useCorePrices() {
  const [p, setP] = useState<{ STRK?: number; ETH?: number } | null>(null);
  useEffect(() => {
    rpc<Record<"STRK" | "ETH", { price: string; decimals: number }> | null>("usdPrices")
      .then((r) => setP(r ? { STRK: Number(r.STRK.price) / 10 ** r.STRK.decimals, ETH: Number(r.ETH.price) / 10 ** r.ETH.decimals } : null))
      .catch(() => setP(null));
  }, []);
  return p;
}

function RecipientNote({ check }: { check: RecipientCheck | null | "loading" }) {
  if (check === "loading") return <p class="addr-note"><span class="spinner spinner--xs" aria-hidden="true" />Checking the address on chain…</p>;
  if (!check) return null;
  if (check.kind === "token") return null; // shown as a blocking error instead
  if (check.kind === "undeployed") return <p class="notice notice--warn small"><Icon name="info" size={14} /><span>No account is deployed at this address yet. That is normal for a new wallet or some exchange deposit addresses. Check every character before sending.</span></p>;
  if (check.kind === "contract") return <p class="notice notice--warn small"><Icon name="alert" size={14} /><span>This is a contract, not a regular account. Only send if you know it accepts tokens.</span></p>;
  if (check.known) return <p class="addr-note addr-note--ok"><Icon name="check" size={13} />You sent to this address before.</p>;
  if (check.kind === "account") return <p class="addr-note"><Icon name="check" size={13} />A Starknet account. First send to it from this wallet.</p>;
  if (check.kind === "unknown") return <p class="addr-note">Could not check this address on chain right now. Check every character before sending.</p>;
  return null;
}

const tokenBlock = (c: RecipientCheck) => `This is ${c.symbol ? `the ${c.symbol}` : "a"} token contract, not a wallet. Tokens sent to it are lost.`;

type SendState = "pending" | "succeeded" | "reverted" | "rejected" | "unknown";

/** A token this account can send, for the picker. */
interface Choice { token: string; symbol: string; logo?: string; balance?: string; decimals: number }

export function Send({ account, onBack, onUpgrade, onRefresh, token: initialToken = "STRK" }: { account: AccountView; onBack: () => void; onUpgrade?: () => void; onRefresh?: () => void; token?: string }) {
  const hybrid = account.status === "hybrid";
  const gate = signingGate(account);
  // "STRK", "ETH", or the address of another token this account holds (fresh read below).
  const [token, setToken] = useState<string>(initialToken);
  const [others, setOthers] = useState<TokenBalance[]>([]);
  const [recent, setRecent] = useState<RecentRecipient[]>([]);
  const prices = useCorePrices();
  useEffect(() => {
    // Get the review ready while the user types: keys, provider connections and the tip.
    rpc("warmSend", { id: account.id }).catch(() => {});
    rpc<TokenBalance[]>("otherTokens", { id: account.id }).then(setOthers).catch(() => {});
    rpc<RecentRecipient[]>("recentRecipients", { id: account.id }).then(setRecent).catch(() => {});
  }, [account.id]);
  const other = others.find((t) => t.token === token);
  // A token listed with its raw amount (decimals unknown) gets its decimals from the contract before
  // an amount can be typed: never send raw units by mistake.
  const [contractDec, setContractDec] = useState<Record<string, number | "failed" | "loading">>({});
  useEffect(() => {
    if (!other?.raw || contractDec[other.token] !== undefined) return;
    setContractDec((m) => ({ ...m, [other.token]: "loading" }));
    rpc<TokenBalance>("lookupToken", { id: account.id, address: other.token })
      .then((t) => {
        setContractDec((m) => ({ ...m, [other.token]: t.decimals }));
        setOthers((list) => list.map((x) => (x.token === other.token ? { ...x, decimals: t.decimals, symbol: t.symbol, balance: t.balance, raw: undefined } : x)));
      })
      .catch(() => setContractDec((m) => ({ ...m, [other.token]: "failed" })));
  }, [other?.token, other?.raw]);
  const decState = other?.raw ? contractDec[other.token] : undefined;
  const decimals = other ? other.decimals : 18;
  const symbol = other ? other.symbol : token;
  const price = other ? (other.verified === false ? undefined : other.usd) : token === "STRK" || token === "ETH" ? prices?.[token] : undefined;
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [maxNote, setMaxNote] = useState<string | null>(null);
  const [quote, setQuote] = useState<FeeQuote | null>(null);
  const [tx, setTx] = useState<{ hash: string; at: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // The last send attempt failed: the background forgot that quote, so the way on is a new review.
  const [stale, setStale] = useState(false);
  // Review opened while an upgrade is still finishing: the line, and Edit, and no signing button.
  const [holdReview, setHoldReview] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [picking, setPicking] = useState(false);
  // Remembered balances only paint the home screen; sending always works from a fresh read.
  const bal = other ? (other.raw ? undefined : other.balance) : token === "STRK" || token === "ETH" ? (account.balancesCachedAt ? undefined : account.balances?.[token]) : undefined;
  const parsed = useMemo(() => parseSendAmount(amount, decimals, symbol), [amount, decimals, symbol]);
  const amountWei = parsed.ok ? parsed.wei : null;
  const usd = amountWei ? usdText(amountWei, decimals, price) : null;
  const shownAmount = amountWei !== null ? formatUnits(amountWei, decimals, decimals) : amount;

  const tokenContracts = useMemo(() => [
    ...Object.entries(CORE_TOKENS).map(([s, a]) => ({ symbol: s, address: a })),
    ...others.map((t) => ({ symbol: t.symbol, address: t.token })),
  ], [others]);
  const recipient = to.trim();
  const verdict = checkAddressInput(to, account.address, tokenContracts);
  const incomplete = (verdict.level === "ok" || verdict.level === "warn") && looksIncompleteAddress(recipient);
  const [incompleteOk, setIncompleteOk] = useState(false);
  // The chain's answer about the recipient, for the address it was asked about.
  const [chain, setChain] = useState<{ for: string; c: RecipientCheck | null | "loading" }>({ for: "", c: null });
  useEffect(() => {
    setChain({ for: "", c: null });
    setIncompleteOk(false);
    if (verdict.level !== "ok") return;
    let live = true;
    const addr = recipient;
    setChain({ for: addr, c: "loading" });
    const t = setTimeout(() => {
      rpc<RecipientCheck>("checkRecipient", { id: account.id, to: addr })
        .then((c) => { if (live) setChain({ for: addr, c }); })
        .catch(() => { if (live) setChain({ for: addr, c: { kind: "unknown" } }); });
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [to]);
  const check = chain.for === recipient ? chain.c : verdict.level === "ok" ? "loading" : null;
  const checked = verdict.level !== "ok" || (check !== "loading" && check !== null);
  const chainBlock = check && check !== "loading" && check.kind === "token" ? tokenBlock(check) : null;

  // Amount first, then recipient, then the review (quote).
  const [step, setStep] = useState<"amount" | "to">("amount");
  const over = !!(bal && amountWei !== null && amountWei > BigInt(bal));
  const amountProblem = !amount.trim() ? "Enter an amount" : !parsed.ok ? "Check the amount" : amountWei === 0n ? "Enter an amount" : over ? `Not enough ${symbol}` : null;
  const next = () => {
    setErr(null);
    if (decState === "failed") return setErr("This token's decimals could not be read from its contract, so it cannot be sent from here.");
    if (!parsed.ok) return setErr(parsed.error);
    if (!amountWei || amountWei <= 0n) return setErr("Enter an amount.");
    if (over) return setErr(`Amount is more than your balance (${formatUnits(bal!, decimals)} ${symbol}).`);
    setStep("to");
  };
  const max = async () => {
    setErr(null);
    setMaxNote("Checking the fee…");
    try {
      const m = await rpc<{ max: string; balance: string; feeReserve: string }>("maxSendable", { id: account.id, token });
      if (BigInt(m.max) <= 0n) { setMaxNote(null); return setErr(token === "STRK" ? "Not enough STRK to cover the network fee." : "Nothing to send."); }
      setAmount(formatUnits(m.max, decimals, decimals).replace(/,/g, ""));
      setMaxNote(BigInt(m.feeReserve) > 0n ? `Leaves about ${formatUnits(m.feeReserve, 18, 4)} STRK for the fee limit.` : null);
    } catch (e) { setMaxNote(null); setErr(errMsg(e)); }
  };
  const review = async () => {
    setErr(null);
    if (verdict.level === "block") return setErr(verdict.text);
    if (chainBlock) return setErr(chainBlock);
    if (!checked) return setErr("Still checking the address. One moment.");
    if (!isAddress(recipient)) return setErr("Enter a valid Starknet address.");
    if (incomplete && !incompleteOk) return setErr("This address looks incomplete. Paste the full address, or confirm it below.");
    if (!amountWei || amountWei <= 0n) return setErr("Enter an amount.");
    if (over) return setErr(`Amount is more than your balance (${formatUnits(bal!, decimals)} ${symbol}).`);
    if (signingGate(account).kind === "hold-upgrading") { setHoldReview(true); setErr(null); return; }
    setReviewing(true);
    try {
      if (quote) rpc("drop", { prepId: quote.prepId }).catch(() => {});
      setQuote(await rpc("prepareSend", { id: account.id, token, to: recipient, amountWei: amountWei.toString(), decimals }));
      setStale(false);
      setHoldReview(false);
    } catch (e) {
      const m = errMsg(e);
      setQuote(null);
      if (/still finishing/i.test(m)) { setHoldReview(true); setErr(null); return; }
      setErr(m);
    } finally { setReviewing(false); }
  };
  const sign = async (ecdsaOnly = false) => {
    if (!quote || sending) return;
    setSending(true); setErr(null);
    try {
      // Asked once more right before signing (the background refuses token contracts too).
      const c = await rpc<RecipientCheck>("checkRecipient", { id: account.id, to: recipient }).catch(() => null);
      if (c?.kind === "token") { rpc("drop", { prepId: quote.prepId }).catch(() => {}); setQuote(null); return setErr(tokenBlock(c)); }
      const hash = await rpc<string>("send", { prepId: quote.prepId, ...(ecdsaOnly ? { ecdsaOnly: true } : {}) });
      setTx({ hash, at: Date.now() });
    } catch (e) {
      const m = errMsg(e);
      if (upgradedDuringReview(m)) {
        rpc("drop", { prepId: quote.prepId }).catch(() => {});
        setQuote(null); setStale(false); setErr(JUST_UPGRADED);
        onRefresh?.();
        return;
      }
      setErr(m); setStale(true);
    }
    finally { setSending(false); }
  };
  const edit = () => { if (sending) return; if (quote) rpc("drop", { prepId: quote.prepId }).catch(() => {}); setQuote(null); setErr(null); setStale(false); setHoldReview(false); };
  const upgradeFirst = () => { if (quote) rpc("drop", { prepId: quote.prepId }).catch(() => {}); onUpgrade?.(); };
  const backOne = () => {
    if (tx) return onBack();
    if (sending) return;
    if (picking) return setPicking(false);
    if (quote || holdReview) return edit();
    if (step === "to") { setErr(null); return setStep("amount"); }
    onBack();
  };
  const pick = (t: string) => { setToken(t); setErr(null); setMaxNote(null); setPicking(false); };

  const known = check && check !== "loading" ? !!check.known : recent.some((r) => { try { return BigInt(r.address) === BigInt(recipient); } catch { return false; } });
  const total = quote && token === "STRK" && amountWei ? amountWei + BigInt(quote.overallFee) : null;
  const choices: Choice[] = [
    { token: "STRK", symbol: "STRK", decimals: 18, balance: account.balancesCachedAt ? undefined : account.balances?.STRK },
    { token: "ETH", symbol: "ETH", decimals: 18, balance: account.balancesCachedAt ? undefined : account.balances?.ETH },
    ...others.filter((t) => { try { return BigInt(t.balance) > 0n || t.token === token; } catch { return false; } })
      .map((t) => ({ token: t.token, symbol: t.symbol, logo: t.logo, balance: t.raw ? undefined : t.balance, decimals: t.decimals })),
  ];
  const current = choices.find((c) => c.token === token) ?? choices[0]!;

  if (picking) {
    return (
      <main>
        <Header title="Choose a token" onBack={backOne} />
        <ul class="assets" aria-label="Tokens to send">
          {choices.map((c) => (
            <li key={c.token}>
              <button type="button" class={`asset asset--pick${c.token === token ? " is-on" : ""}`} onClick={() => pick(c.token)} aria-pressed={c.token === token}>
                <TokenMark token={c.token} symbol={c.symbol} logo={c.logo} size={32} />
                <span class="asset__name">{c.symbol}</span>
                <span class="asset__value"><b class="num">{c.balance !== undefined ? formatUnits(c.balance, c.decimals, 6) : ""}</b></span>
              </button>
            </li>
          ))}
        </ul>
      </main>
    );
  }

  return (
    <main>
      <Header title="Send" onBack={backOne} />
      {!tx && <Steps total={3} at={quote || holdReview ? 3 : step === "to" ? 2 : 1} />}
      {tx ? (
        <SendResult account={account} tx={tx} hybrid={hybrid} what={<><b class="num">{shownAmount} {symbol}</b> to <code title={padAddress(recipient)}>{shortAddr(padAddress(recipient))}</code></>} onDone={onBack} />
      ) : quote || holdReview ? (
        <section class="stack">
          {quote && (
            <>
              <div class="summary">
                <span class="summary__token"><TokenMark token={token} symbol={symbol} logo={other?.logo} size={40} /></span>
                <b class="summary__amount num">{shownAmount} <span>{symbol}</span></b>
                {usd && <span class="summary__usd num">≈ {usd}</span>}
                <dl class="summary__rows">
                  <dt>To</dt><dd><span class={`badge${known ? "" : " badge--warn"}`}>{known ? "Sent before" : "New address"}</span></dd>
                  <dt>From</dt><dd>{account.label} · <code>{shortAddr(padAddress(account.address))}</code></dd>
                  <dt>Network</dt><dd>Starknet {NETWORK_LABEL}</dd>
                  {total !== null && <><dt>Total with fee</dt><dd class="num">about {formatUnits(total, 18, 6)} STRK{prices?.STRK ? <small class="summary__sub"> ≈ {usdText(total, 18, prices.STRK)}</small> : null}</dd></>}
                </dl>
              </div>
              <div class="review-to">
                <span class="label">Check the whole address</span>
                <AddressGroups address={recipient} />
              </div>
              {verdict.level === "warn" && <p class="notice notice--warn small"><Icon name="alert" size={14} /><span>{verdict.text}</span></p>}
              {check && check !== "loading" && (check.kind === "undeployed" || check.kind === "contract") && <RecipientNote check={check} />}
              <FeeBox quote={quote} strkUsd={prices?.STRK} />
            </>
          )}
          <Err msg={err} />
          {holdReview || gate.kind === "hold-upgrading" ? (
            <p class="notice notice--warn small"><Icon name="alert" size={14} /><span>{HOLD_SEND}</span></p>
          ) : stale ? (
            <Btn keepLabel onClick={review}>{reviewing ? "Checking the account and estimating the fee…" : "Review again"}</Btn>
          ) : gate.kind === "ecdsa-warn" ? (
            <SigningChoice verb="send" ecdsaLabel={ecdsaOnlyLabel("send")} busy={sending} onUpgrade={onUpgrade ? upgradeFirst : undefined} onEcdsa={() => sign(true)} />
          ) : (
            <Btn keepLabel disabled={sending} onClick={() => sign(false)}>{sending ? "Sending…" : "Sign with ECDSA + Falcon and send"}</Btn>
          )}
          <Btn kind="ghost" disabled={sending} onClick={edit}>Edit</Btn>
        </section>
      ) : step === "amount" ? (
        <form class="stack" onSubmit={(e) => { e.preventDefault(); }}>
          {choices.length <= 3 ? (
            <div class="segmented" role="radiogroup" aria-label="Token">
              {choices.map((c) => (
                <label key={c.token}><input type="radio" name="token" value={c.token} checked={token === c.token} onChange={() => pick(c.token)} />
                  {c.token === "STRK" || c.token === "ETH" ? <TokenIcon sym={c.token} size={20} /> : <TokenLogo t={c} size={20} />}<span class="segmented__sym">{c.symbol}</span></label>
              ))}
            </div>
          ) : (
            <div class="send-token">
              <button type="button" class="tok-btn" onClick={() => setPicking(true)} aria-label={`Sending ${current.symbol}. Change token`}>
                <TokenMark token={current.token} symbol={current.symbol} logo={current.logo} size={24} />
                <span class="tok-btn__sym">{current.symbol}</span>
                <Icon name="chevron" size={14} />
              </button>
            </div>
          )}
          <Field label="Amount" hint={decState === "loading" ? "Reading this token's decimals from its contract…" : bal ? `Balance: ${formatUnits(bal, decimals)} ${symbol}` : undefined}>
            <input class={`amount-input num${amount.trim() && !parsed.ok ? " input--bad" : ""}`} inputMode="decimal" placeholder="0.0" autoFocus value={amount} disabled={decState === "loading" || decState === "failed"}
              onInput={(e) => { setAmount((e.target as HTMLInputElement).value); setMaxNote(null); setErr(null); }} aria-invalid={!!amount.trim() && !parsed.ok} />
          </Field>
          {amount.trim() && !parsed.ok && <p class="hint hint--bad center-text" role="status">{parsed.error}</p>}
          <div class="amount-aux">
            <span class="num amount-aux__usd">{usd ? `≈ ${usd}` : price === undefined ? "" : " "}</span>
            <Btn kind="ghost" keepLabel disabled={decState === "loading" || decState === "failed"} onClick={max}>Max</Btn>
          </div>
          {maxNote && <p class="hint center-text">{maxNote}</p>}
          {decState === "failed" && <p class="notice notice--warn small"><Icon name="alert" size={14} /><span>This token's decimals could not be read from its contract, so the wallet cannot tell how much an amount is. It cannot be sent from here.</span></p>}
          <More summary="Send a different token">
            <OtherToken accountId={account.id} onAdded={(row) => { setOthers((list) => list.some((t) => t.token === row.token) ? list : [...list, row]); pick(row.token); }} onErr={setErr} />
          </More>
          <Err msg={err} />
          <Btn type="submit" disabled={!!amountProblem || decState === "loading" || decState === "failed"} onClick={next}>{amountProblem ?? "Next"}</Btn>
        </form>
      ) : (
        <form class="stack" onSubmit={(e) => { e.preventDefault(); }}>
          <p class="lede">Sending <b class="num">{shownAmount} {symbol}</b>{usd && <> (≈ {usd})</>} on Starknet {NETWORK_LABEL}.</p>
          <Field label="To">
            <input class={`input--mono${verdict.level === "block" || chainBlock ? " input--bad" : ""}`} spellcheck={false} autoFocus autoComplete="off" placeholder="0x…" value={to}
              onInput={(e) => { setTo((e.target as HTMLInputElement).value.trim()); setErr(null); }} aria-invalid={verdict.level === "block" || !!chainBlock} />
          </Field>
          {verdict.level === "empty" && <p class="hint">Paste the recipient's Starknet address. For an exchange, use its Starknet deposit address.</p>}
          {verdict.level === "block" && <div class="error" role="alert"><Icon name="alert" size={16} /><div class="error__body">{verdict.text}</div></div>}
          {chainBlock && <div class="error" role="alert"><Icon name="alert" size={16} /><div class="error__body">{chainBlock}</div></div>}
          {verdict.level === "warn" && <p class="notice notice--warn small"><Icon name="alert" size={14} /><span>{verdict.text}</span></p>}
          {incomplete && !chainBlock && (
            <div class="notice notice--warn small stack tight" role="alert">
              <span><b>This address looks incomplete.</b> Starknet addresses are usually 64 hex digits; this one has {BigInt(recipient).toString(16).length}. Paste the full address from the recipient.</span>
              <label class="check"><input type="checkbox" checked={incompleteOk} onChange={(e) => setIncompleteOk((e.target as HTMLInputElement).checked)} />I checked it with the recipient: this is the full address</label>
            </div>
          )}
          {verdict.level === "ok" && <RecipientNote check={check} />}
          {recent.length > 0 && !recipient && (
            <section class="recents" aria-label="Recent recipients">
              <h2>Recent</h2>
              <ul>
                {recent.map((r) => (
                  <li key={r.address}>
                    <button type="button" class="recent-row" onClick={() => setTo(r.address)}>
                      <SkyDot seed={r.address} size={28} />
                      <span class="recent-row__main"><code>{shortAddr(padAddress(r.address))}</code><small>{r.count > 1 ? `${r.count} sends · ` : ""}{ago(r.at)}</small></span>
                      <Icon name="chevron" size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <Err msg={err} />
          <Btn keepLabel type="submit" disabled={verdict.level === "block" || !!chainBlock || verdict.level === "empty" || !checked || (incomplete && !incompleteOk) || reviewing} onClick={review}>
            {reviewing ? "Checking the account and estimating the fee…" : verdict.level === "ok" && !checked ? "Checking address…" : "Review"}
          </Btn>
        </form>
      )}
    </main>
  );
}

/**
 * After sending: follows this one transaction until it lands. A hash no node knows after a few
 * minutes was dropped (the same rule as the history); when following stops while it is still
 * pending, the screen says so and points to Voyager instead of spinning on.
 */
function SendResult({ account, tx, hybrid, what, onDone }: { account: AccountView; tx: { hash: string; at: number }; hybrid: boolean; what: ComponentChildren; onDone: () => void }) {
  const [st, setSt] = useState<{ state: SendState; unconfirmed?: boolean }>({ state: "pending" });
  const [gaveUp, setGaveUp] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = () => rpc<{ hash: string; state: SendState; unconfirmed?: boolean }[]>("pendingStatus", { id: account.id, hash: tx.hash })
      .then((list) => { if (live && list[0]) setSt(list[0]); return list[0]; })
      .catch(() => undefined)
      .then((s) => {
        if (!live) return;
        setNow(Date.now());
        const open = !s || s.state === "pending" || s.state === "unknown";
        const age = Date.now() - tx.at;
        if (s?.state === "unknown" && age > DROPPED_AFTER_MS) return; // dropped: nothing more to follow
        if (open && age < FOLLOW_MS) timer = setTimeout(poll, 4_000);
        else if (open) setGaveUp(true);
      });
    timer = setTimeout(poll, 2_000);
    return () => { live = false; clearTimeout(timer); };
  }, [tx.hash]);
  const dropped = st.state === "unknown" && now - tx.at > DROPPED_AFTER_MS;
  const bad = st.state === "reverted" || st.state === "rejected" || dropped;
  const title = st.state === "succeeded" ? "Sent" : st.state === "reverted" ? "Transfer failed" : st.state === "rejected" || dropped ? "Not sent" : st.unconfirmed && st.state === "unknown" ? "Checking" : "Sent to the network";
  return (
    <section class="result">
      <span class={`result__icon${bad ? " result__icon--bad" : st.state === "succeeded" ? "" : " result__icon--wait"}`}><Icon name={bad ? "alert" : "check"} size={28} /></span>
      <h2 class="result__title">{title}</h2>
      <p class="muted">{what}, signed with {hybrid ? "ECDSA + Falcon-512" : "your ECDSA key only"}.</p>
      <p class={`tx-state${bad ? " tx-state--bad" : ""}`} role="status">
        {st.state === "succeeded" ? <><Icon name="check" size={14} />Confirmed on Starknet</>
          : st.state === "reverted" ? <><Icon name="alert" size={14} />It reverted: nothing was transferred, only the network fee was paid. Voyager shows the reason.</>
            : st.state === "rejected" ? <><Icon name="alert" size={14} />The network did not accept it. Nothing was sent and no fee was charged.</>
              : dropped ? <><Icon name="alert" size={14} />The network did not pick it up. Nothing was sent. You can send again.</>
                : gaveUp ? <><Icon name="info" size={14} />Still not confirmed. Check its status on Voyager before sending again.</>
                  : st.unconfirmed ? <><span class="spinner spinner--xs" aria-hidden="true" />We couldn't confirm the network got it. Checking… Do not send again yet.</>
                    : <><span class="spinner spinner--xs" aria-hidden="true" />Waiting for it to land. You can close this window.</>}
      </p>
      <span class="addr-cell"><code title={tx.hash}>{shortAddr(tx.hash)}</code><Copy text={tx.hash} bare what="transaction hash" /></span>
      <a class="btn ghost" href={EXPLORER_TX + tx.hash} target="_blank" rel="noreferrer">View on Voyager<Icon name="external" size={14} /></a>
      <Btn onClick={onDone}>Done</Btn>
    </section>
  );
}

/** How long the result screen follows a transaction before pointing to Voyager. */
const FOLLOW_MS = 4 * 60_000;

function OtherToken({ accountId, onAdded, onErr }: { accountId: string; onAdded: (row: TokenBalance) => void; onErr: (e: string | null) => void }) {
  const [address, setAddress] = useState("");
  const add = async () => {
    onErr(null);
    if (!isAddress(address)) return onErr("Enter a Starknet token contract address.");
    try { onAdded(await rpc<TokenBalance>("addToken", { id: accountId, address: address.trim() })); setAddress(""); }
    catch (e) { onErr(errMsg(e)); }
  };
  return (
    <div class="stack">
      <Field label="Token contract" hint="The wallet reads the symbol and decimals from the contract, then you can send it.">
        <input class="input--mono" spellcheck={false} placeholder="0x…" value={address} onInput={(e) => setAddress((e.target as HTMLInputElement).value)} />
      </Field>
      <Btn kind="ghost" disabled={!isAddress(address)} onClick={add}>Add and select</Btn>
    </div>
  );
}

export function Receive({ account, onBack }: { account: AccountView; onBack: () => void }) {
  // Padded to 0x + 64 hex digits: what exchanges and explorers show, so the user can compare.
  const address = padAddress(account.address);
  return (
    <main>
      <Header title="Receive" onBack={onBack} />
      <section class="stack receive">
        <div class="receive__plate">
          <AddressQr value={address} />
          <div class="receive__who"><SkyDot seed={account.address} size={20} /><strong>{account.label}</strong><span class="badge">Starknet {NETWORK_LABEL}</span></div>
        </div>
        <AddressGroups address={address} />
        <Copy text={address} label="Copy address" />
        <p class="notice"><Icon name="info" size={16} /><span>Only send tokens on <b>Starknet {NETWORK_LABEL}</b> to this address. When you withdraw from an exchange, choose the Starknet network. Tokens sent from Ethereum or another network directly do not arrive here.</span></p>
        {account.status === "undeployed" && <p class="hint center-text">This account is not deployed yet. It can still receive tokens; STRK sent here also pays for deploying it.</p>}
      </section>
    </main>
  );
}

// ---------------------------------------------------------------- post-upgrade test transfer

interface TestStatus { state: "none" | "pending" | "succeeded" | "failed"; hash?: string; reason?: string }

/**
 * The last step of an upgrade: a tiny transfer to the account itself, signed with ECDSA + Falcon,
 * which proves both keys sign on chain. It is reviewed like any send, sent once, and followed until
 * it lands; a retry never sends a second one while the first can still land.
 */
export function TestTransfer({ account, onDone }: { account: AccountView; onDone: () => void }) {
  const [st, setSt] = useState<TestStatus | null>(null);
  const [quote, setQuote] = useState<(FeeQuote & { amount: string; to: string }) | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const done = useRef(false);
  const finish = () => { if (!done.current) { done.current = true; onDone(); } };
  const check = () => rpc<TestStatus>("testTransferStatus", { id: account.id }).then((s) => { setSt(s); if (s.state === "succeeded") finish(); return s; });
  useEffect(() => { check().catch((e) => setErr(errMsg(e))); }, [account.id]);
  useEffect(() => {
    if (st?.state !== "pending" || sending) return;
    const t = setInterval(() => { check().catch(() => {}); }, 4_000);
    return () => clearInterval(t);
  }, [st?.state, sending]);

  const review = async () => {
    setErr(null);
    try { setQuote(await rpc("prepareTestTransfer", { id: account.id })); }
    catch (e) { setErr(errMsg(e)); check().catch(() => {}); }
  };
  const send = async () => {
    if (!quote || sending) return;
    setSending(true); setErr(null);
    try {
      await rpc<string>("runTestTransfer", { id: account.id, prepId: quote.prepId });
      setQuote(null);
      setSt({ state: "succeeded" });
      finish();
    } catch (e) {
      setErr(errMsg(e));
      setQuote(null);
      await check().catch(() => {});
    } finally { setSending(false); }
  };

  if (!st) return <div class="center"><span class="spinner" /></div>;
  if (st.state === "succeeded") return null;
  if (st.state === "pending" || sending) {
    return (
      <div class="test-tx stack tight" role="status">
        <p class="tx-state"><span class="spinner spinner--xs" aria-hidden="true" />Test transfer sent. Waiting for it to land; this takes a few seconds to a minute.</p>
        {st.hash && <a class="history__all" href={EXPLORER_TX + st.hash} target="_blank" rel="noreferrer">View on Voyager<Icon name="external" size={12} /></a>}
        <Err msg={err} />
      </div>
    );
  }
  return (
    <div class="test-tx stack tight">
      {st.state === "failed" && <p class="notice notice--warn small"><Icon name="alert" size={14} /><span>The last test transfer did not go through{st.reason ? ` (${st.reason})` : ""}. You can send a new one.</span></p>}
      {!quote ? (
        <Btn kind="ghost" onClick={review}>Review test transfer</Btn>
      ) : (
        <>
          <div class="summary summary--small">
            <b class="summary__amount num">1 <span>fri</span></b>
            <span class="summary__usd num">= 0.000000000000000001 STRK</span>
            <dl class="summary__rows">
              <dt>What it does</dt><dd>Sends 1 fri, the smallest STRK unit</dd>
              <dt>From and to</dt><dd>{account.label} itself · <code>{shortAddr(account.address)}</code></dd>
              <dt>Signed with</dt><dd>ECDSA + Falcon-512</dd>
              <dt>Why</dt><dd>Proves both keys sign on chain</dd>
            </dl>
          </div>
          <FeeBox quote={quote} />
          <Btn disabled={sending} onClick={send}>Send test transfer</Btn>
          <Btn kind="ghost" disabled={sending} onClick={() => { rpc("drop", { prepId: quote.prepId }).catch(() => {}); setQuote(null); }}>Not now</Btn>
        </>
      )}
      <Err msg={err} />
    </div>
  );
}
