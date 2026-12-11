// Send, receive, and the post-upgrade test transfer. Every signing action here shows what it does
// first, then signs once: the button is busy while it runs, and the background sends a reviewed
// transaction only once whatever the popup does.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { rpc } from "./rpc.js";
import { AddressGroups, AddressQr, Btn, Copy, Err, FeeBox, Field, Header, More, SkyDot, Steps, TokenIcon, TokenLogo, TokenMark, usdText } from "./components.js";
import { Icon } from "./icons.js";
import { formatUnits, isAddress, parseUnits, shortAddr } from "../shared/format.js";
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
  return null;
}

export function Send({ account, onBack }: { account: AccountView; onBack: () => void }) {
  const hybrid = account.status === "hybrid";
  // "STRK", "ETH", or the address of another token this account holds (fresh read below).
  const [token, setToken] = useState<string>("STRK");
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
  const decimals = other ? other.decimals : 18;
  const symbol = other ? other.symbol : token;
  const price = other ? other.usd : token === "STRK" || token === "ETH" ? prices?.[token] : undefined;
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [maxNote, setMaxNote] = useState<string | null>(null);
  const [quote, setQuote] = useState<FeeQuote | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  const [txState, setTxState] = useState<"pending" | "succeeded" | "reverted" | "rejected" | "unknown">("pending");
  const [err, setErr] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // Remembered balances only paint the home screen; sending always works from a fresh read.
  const bal = other ? other.balance : token === "STRK" || token === "ETH" ? (account.balancesCachedAt ? undefined : account.balances?.[token]) : undefined;
  const amountWei = useMemo(() => { try { return parseUnits(amount, decimals); } catch { return null; } }, [amount, decimals]);
  const usd = amountWei ? usdText(amountWei, decimals, price) : null;

  const tokenContracts = useMemo(() => [
    ...Object.entries(CORE_TOKENS).map(([s, a]) => ({ symbol: s, address: a })),
    ...others.map((t) => ({ symbol: t.symbol, address: t.token })),
  ], [others]);
  const verdict = checkAddressInput(to, account.address, tokenContracts);
  const [chain, setChain] = useState<RecipientCheck | null | "loading">(null);
  useEffect(() => {
    setChain(null);
    if (verdict.level !== "ok" && verdict.level !== "warn") return;
    if (verdict.level === "warn") return;
    let live = true;
    const t = setTimeout(() => {
      setChain("loading");
      rpc<RecipientCheck>("checkRecipient", { id: account.id, to: to.trim() }).then((c) => { if (live) setChain(c); }).catch(() => { if (live) setChain(null); });
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [to]);
  const chainBlock = chain && chain !== "loading" && chain.kind === "token"
    ? `This is ${chain.symbol ? `the ${chain.symbol}` : "a"} token contract, not a wallet. Tokens sent to it are lost.`
    : null;

  // Amount first, then recipient, then the review (quote).
  const [step, setStep] = useState<"amount" | "to">("amount");
  const next = () => {
    setErr(null);
    if (!amountWei || amountWei <= 0n) return setErr("Enter an amount.");
    if (bal && amountWei > BigInt(bal)) return setErr("Amount is more than the balance.");
    setStep("to");
  };
  const max = async () => {
    setErr(null); setMaxNote(null);
    try {
      const m = await rpc<{ max: string; balance: string; feeReserve: string }>("maxSendable", { id: account.id, token });
      if (BigInt(m.max) <= 0n) return setErr(token === "STRK" ? "Not enough STRK to cover the network fee." : "Nothing to send.");
      setAmount(formatUnits(m.max, decimals, decimals).replace(/,/g, ""));
      if (BigInt(m.feeReserve) > 0n) setMaxNote(`Leaves about ${formatUnits(m.feeReserve, 18, 4)} STRK for the network fee.`);
    } catch (e) { setErr(errMsg(e)); }
  };
  const review = async () => {
    setErr(null);
    if (verdict.level === "block") return setErr(verdict.text);
    if (chainBlock) return setErr(chainBlock);
    if (!isAddress(to)) return setErr("Enter a valid Starknet address.");
    if (!amountWei || amountWei <= 0n) return setErr("Enter an amount.");
    if (bal && amountWei > BigInt(bal)) return setErr("Amount is more than the balance.");
    try { setQuote(await rpc("prepareSend", { id: account.id, token, to: to.trim(), amountWei: amountWei.toString() })); } catch (e) { setErr(errMsg(e)); }
  };
  const sign = async () => {
    if (!quote || sending) return;
    setSending(true); setErr(null);
    try { setTx(await rpc<string>("send", { prepId: quote.prepId })); }
    catch (e) { setErr(errMsg(e)); }
    finally { setSending(false); }
  };
  const edit = () => { if (sending) return; if (quote) rpc("drop", { prepId: quote.prepId }); setQuote(null); setErr(null); };
  const backOne = () => {
    if (tx) return onBack();
    if (sending) return;
    if (quote) return edit();
    if (step === "to") { setErr(null); return setStep("amount"); }
    onBack();
  };

  // After sending: follow the transaction until it lands.
  useEffect(() => {
    if (!tx) return;
    let live = true, n = 0;
    const poll = () => rpc<{ hash: string; state: typeof txState }[]>("pendingStatus", { id: account.id }).then((list) => {
      const mine = list.find((x) => { try { return BigInt(x.hash) === BigInt(tx); } catch { return false; } });
      if (!live) return;
      if (mine) setTxState(mine.state);
      if ((!mine || mine.state === "pending" || mine.state === "unknown") && ++n < 60) timer = setTimeout(poll, 4_000);
    }).catch(() => { if (live && ++n < 60) timer = setTimeout(poll, 4_000); });
    let timer = setTimeout(poll, 2_500);
    return () => { live = false; clearTimeout(timer); };
  }, [tx]);

  const recipient = to.trim();
  const known = recent.some((r) => { try { return BigInt(r.address) === BigInt(recipient); } catch { return false; } });
  const total = quote && token === "STRK" && amountWei ? amountWei + BigInt(quote.overallFee) : null;

  return (
    <main>
      <Header title="Send" onBack={backOne} />
      {!tx && <Steps total={3} at={quote ? 3 : step === "to" ? 2 : 1} />}
      {tx ? (
        <section class="result">
          <span class="result__icon"><Icon name={txState === "reverted" || txState === "rejected" ? "alert" : "check"} size={28} /></span>
          <h2 class="result__title">{txState === "succeeded" ? "Sent" : txState === "reverted" || txState === "rejected" ? "Not sent" : "Sent to the network"}</h2>
          <p class="muted"><b class="num">{amount} {symbol}</b> to <code>{shortAddr(recipient)}</code>, signed with {hybrid ? "ECDSA + Falcon-512" : "your ECDSA key"}.</p>
          <p class="tx-state" role="status">
            {txState === "succeeded" ? <><Icon name="check" size={14} />Confirmed on Starknet</>
              : txState === "reverted" ? <><Icon name="alert" size={14} />It reverted: only the fee was paid. See Voyager for the reason.</>
                : txState === "rejected" ? <><Icon name="alert" size={14} />The network did not accept it. Nothing was paid.</>
                  : <><span class="spinner spinner--xs" aria-hidden="true" />Waiting for it to land. You can close this window.</>}
          </p>
          <span class="addr-cell"><code title={tx}>{shortAddr(tx)}</code><Copy text={tx} bare what="transaction hash" /></span>
          <a class="btn ghost" href={EXPLORER_TX + tx} target="_blank" rel="noreferrer">View on Voyager<Icon name="external" size={14} /></a>
          <Btn onClick={onBack}>Done</Btn>
        </section>
      ) : quote ? (
        <section class="stack">
          <div class="summary">
            <span class="summary__token"><TokenMark token={token} symbol={symbol} logo={other?.logo} size={40} /></span>
            <b class="summary__amount num">{amount} <span>{symbol}</span></b>
            {usd && <span class="summary__usd num">≈ {usd}</span>}
            <dl class="summary__rows">
              <dt>To</dt><dd><code title={recipient}>{shortAddr(recipient)}</code> <span class={`badge${known ? "" : " badge--warn"}`}>{known ? "Sent before" : "New address"}</span></dd>
              <dt>From</dt><dd>{account.label} · <code>{shortAddr(account.address)}</code></dd>
              <dt>Network</dt><dd>Starknet {NETWORK_LABEL}</dd>
              {total !== null && <><dt>Total with fee</dt><dd class="num">about {formatUnits(total, 18, 6)} STRK</dd></>}
            </dl>
          </div>
          {verdict.level === "warn" && <p class="notice notice--warn small"><Icon name="alert" size={14} /><span>{verdict.text}</span></p>}
          {chain && chain !== "loading" && chain.kind === "undeployed" && <RecipientNote check={chain} />}
          <FeeBox quote={quote} />
          <Err msg={err} />
          <Btn disabled={sending} onClick={sign}>{hybrid ? "Sign with ECDSA + Falcon and send" : "Sign with ECDSA and send"}</Btn>
          <Btn kind="ghost" disabled={sending} onClick={edit}>Edit</Btn>
        </section>
      ) : step === "amount" ? (
        <form class="stack" onSubmit={(e) => { e.preventDefault(); }}>
          <div class="segmented" role="radiogroup" aria-label="Token">
            {(["STRK", "ETH"] as const).map((t) => (
              <label key={t}><input type="radio" name="token" value={t} checked={token === t} onChange={() => { setToken(t); setErr(null); setMaxNote(null); }} /><TokenIcon sym={t} size={20} />{t}</label>
            ))}
            {others.filter((t) => { try { return BigInt(t.balance) > 0n || t.token === token; } catch { return false; } }).map((t) => (
              <label key={t.token}><input type="radio" name="token" value={t.token} checked={token === t.token} onChange={() => { setToken(t.token); setErr(null); setMaxNote(null); }} /><TokenLogo t={t} size={20} />{t.symbol}</label>
            ))}
          </div>
          <Field label="Amount" hint={bal ? `Balance: ${formatUnits(bal, decimals)} ${symbol}` : undefined}>
            <input class="amount-input num" inputMode="decimal" placeholder="0.0" autoFocus value={amount} onInput={(e) => { setAmount((e.target as HTMLInputElement).value.replace(",", ".")); setMaxNote(null); }} />
          </Field>
          <div class="amount-aux">
            <span class="num amount-aux__usd">{usd ? `≈ ${usd}` : price === undefined ? "" : " "}</span>
            <Btn kind="ghost" onClick={max}>Max</Btn>
          </div>
          {maxNote && <p class="hint center-text">{maxNote}</p>}
          <More summary="Send a different token">
            <OtherToken accountId={account.id} onAdded={(row) => { setOthers((list) => list.some((t) => t.token === row.token) ? list : [...list, row]); setToken(row.token); setErr(null); }} onErr={setErr} />
          </More>
          <Err msg={err} />
          <Btn type="submit" onClick={next}>Next</Btn>
        </form>
      ) : (
        <form class="stack" onSubmit={(e) => { e.preventDefault(); }}>
          <p class="lede">Sending <b class="num">{amount} {symbol}</b>{usd && <> (≈ {usd})</>} on Starknet {NETWORK_LABEL}.</p>
          <Field label="To">
            <input class={`input--mono${verdict.level === "block" || chainBlock ? " input--bad" : ""}`} spellcheck={false} autoFocus autoComplete="off" placeholder="0x…" value={to}
              onInput={(e) => { setTo((e.target as HTMLInputElement).value.trim()); setErr(null); }} aria-invalid={verdict.level === "block" || !!chainBlock} />
          </Field>
          {verdict.level === "empty" && <p class="hint">Paste the recipient's Starknet address. For an exchange, use its Starknet deposit address.</p>}
          {verdict.level === "block" && <div class="error" role="alert"><Icon name="alert" size={16} /><div class="error__body">{verdict.text}</div></div>}
          {chainBlock && <div class="error" role="alert"><Icon name="alert" size={16} /><div class="error__body">{chainBlock}</div></div>}
          {verdict.level === "warn" && <p class="notice notice--warn small"><Icon name="alert" size={14} /><span>{verdict.text}</span></p>}
          {verdict.level === "ok" && <RecipientNote check={chain} />}
          {recent.length > 0 && !recipient && (
            <section class="recents" aria-label="Recent recipients">
              <h2>Recent</h2>
              <ul>
                {recent.map((r) => (
                  <li key={r.address}>
                    <button type="button" class="recent-row" onClick={() => setTo(r.address)}>
                      <SkyDot seed={r.address} size={28} />
                      <span class="recent-row__main"><code>{shortAddr(r.address)}</code><small>{r.count > 1 ? `${r.count} sends · ` : ""}{ago(r.at)}</small></span>
                      <Icon name="chevron" size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <Err msg={err} />
          <Btn type="submit" disabled={verdict.level === "block" || !!chainBlock || verdict.level === "empty"} onClick={review}>Review</Btn>
        </form>
      )}
    </main>
  );
}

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
  return (
    <main>
      <Header title="Receive" onBack={onBack} />
      <section class="stack receive">
        <div class="receive__plate">
          <AddressQr value={account.address} />
          <div class="receive__who"><SkyDot seed={account.address} size={20} /><strong>{account.label}</strong><span class="badge">Starknet {NETWORK_LABEL}</span></div>
        </div>
        <AddressGroups address={account.address} />
        <Copy text={account.address} label="Copy address" />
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
