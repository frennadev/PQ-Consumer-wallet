// Add any ERC-20 by address, and swap one token for another. Both screens talk to the
// background over the same RPC as the rest of the popup; signing stays there.
import { useEffect, useMemo, useState } from "preact/hooks";
import { rpc } from "./rpc.js";
import { Btn, Err, FeeBox, Field, Header, TokenIcon, TokenLogo } from "./components.js";
import { Icon } from "./icons.js";
import { IMPACT_WARN_BPS } from "../background/swap.js";
import { formatUnits, isAddress, parseUnits, shortAddr } from "../shared/format.js";
import type { FoundToken } from "../background/discover.js";
import { isFeatured } from "../shared/featured.js";
import type { AccountView, FeeQuote, TokenBalance, TokenInfo } from "../shared/types.js";
import { EXPLORER_CONTRACT, EXPLORER_TX } from "../shared/types.js";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const SLIPPAGE_PRESETS = [0.005, 0.01, 0.03];
const pct = (slippage: number) => `${(slippage * 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
const impactText = (bps: number) => {
  const n = bps / 100;
  return `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
};
const feeText = (bps: number) => `${(bps / 100).toFixed(2)}%`;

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

export function AddToken({ account, onBack }: { account: AccountView; onBack: () => void }) {
  const [address, setAddress] = useState("");
  const [found, setFound] = useState<TokenBalance | null>(null);
  const [saved, setSaved] = useState<TokenInfo[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = () => { rpc<TokenInfo[]>("customTokens", { id: account.id }).then(setSaved).catch(() => {}); };
  useEffect(() => { load(); }, [account.id]);

  const lookup = async () => {
    setErr(null); setNote(null); setFound(null);
    try { setFound(await rpc<TokenBalance>("lookupToken", { id: account.id, address: address.trim() })); }
    catch (e) { setErr(errMsg(e)); }
  };
  const add = async () => {
    setErr(null);
    try {
      const row = await rpc<TokenBalance>("addToken", { id: account.id, address: address.trim() });
      setNote(`${row.symbol} added. It stays in the list even at a zero balance.`);
      setFound(row);
      load();
    } catch (e) { setErr(errMsg(e)); }
  };

  return (
    <main>
      <Header title="Add a token" onBack={onBack} />
      <section class="stack">
        <p class="lede">Any Starknet token. The wallet reads its name, symbol and decimals from the contract, then its balance.</p>
        <Field label="Token contract address">
          <input class="input--mono" spellcheck={false} placeholder="0x…" value={address} onInput={(e) => { setAddress((e.target as HTMLInputElement).value); setFound(null); setNote(null); }} />
        </Field>
        <Btn disabled={!isAddress(address)} onClick={lookup}>Look up</Btn>
        {found && (
          <div class="summary">
            <b class="summary__amount num">{formatUnits(found.balance, found.decimals, 4)} <span>{found.symbol}</span></b>
            <dl class="summary__rows">
              <dt>Name</dt><dd>{found.name || found.symbol}</dd>
              <dt>Decimals</dt><dd class="num">{found.decimals}</dd>
            </dl>
          </div>
        )}
        {found?.builtin && <p class="notice">{found.symbol} is already listed on the home screen.</p>}
        {found && !found.builtin && <Btn onClick={add}>Add {found.symbol}</Btn>}
        {note && <div class="set-note" role="status">{note}</div>}
        <Err msg={err} />
      </section>
      {saved.length > 0 && (
        <section class="stack">
          <h2>Added tokens</h2>
          <ul class="assets" aria-label="Added tokens">
            {saved.map((t) => (
              <li class="asset" key={t.token}>
                <span class="asset__name">{t.symbol}<small>{t.name || t.token.slice(0, 10)}</small></span>
                <button type="button" class="set-pill" onClick={async () => { try { await rpc("removeToken", { id: account.id, token: t.token }); setNote(null); load(); } catch (e) { setErr(errMsg(e)); } }}>Remove</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

function TokenChoices({ tokens, value, onChange, label }: { tokens: { id: string; symbol: string; icon?: "STRK" | "ETH" }[]; value: string; onChange: (id: string) => void; label: string }) {
  return (
    <div class="segmented" role="radiogroup" aria-label={label}>
      {tokens.map((t) => (
        <label key={t.id}>
          <input type="radio" name={label} value={t.id} checked={value === t.id} onChange={() => onChange(t.id)} />
          {t.icon && <TokenIcon sym={t.icon} size={18} />}
          {t.symbol}
        </label>
      ))}
    </div>
  );
}

/**
 * Search tokens by name or symbol (AVNU's list) or paste a contract address. The chosen token is
 * read again from its contract before it is used, so the list only helps find it.
 */
function TokenFinder({ account, onPick, onClose }: { account: AccountView; onPick: (row: TokenBalance, verified: boolean) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<"popular" | "community">("popular");
  const [rows, setRows] = useState<FoundToken[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const text = q.trim();
  const byAddress = isAddress(text);

  useEffect(() => {
    if (byAddress) { setRows([]); setErr(null); return; }
    let live = true;
    setErr(null); setRows(null);
    const t = setTimeout(() => {
      rpc<FoundToken[]>("findTokens", { query: text, kind })
        .then((r) => { if (live) setRows(r); })
        .catch((e) => { if (live) { setRows([]); setErr(errMsg(e)); } });
    }, text ? 300 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [text, kind, byAddress]);

  const pick = async (address: string, verified: boolean, logo?: string) => {
    setErr(null); setBusy(address);
    try {
      const row = await rpc<TokenBalance>("lookupToken", { id: account.id, address });
      onPick(logo && !row.logo ? { ...row, logo } : row, row.builtin || isFeatured(row.token) ? true : verified);
    } catch (e) { setErr(errMsg(e)); }
    finally { setBusy(null); }
  };

  return (
    <main>
      <Header title="Find a token" onBack={onClose} />
      <section class="stack">
        <input type="search" autoFocus spellcheck={false} autoComplete="off" placeholder="Name, symbol or 0x contract address" aria-label="Search tokens" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
        {!text && (
          <div class="segmented" role="radiogroup" aria-label="Token list">
            <label><input type="radio" name="token-list" checked={kind === "popular"} onChange={() => setKind("popular")} />Popular</label>
            <label><input type="radio" name="token-list" checked={kind === "community"} onChange={() => setKind("community")} />Community &amp; memes</label>
          </div>
        )}
        {byAddress && (
          <ul class="assets" aria-label="Token by address">
            <li class="asset">
              <button type="button" class="asset__pick" disabled={!!busy} onClick={() => pick(text, false)}>
                <span class="effect__glyph asset__glyph" aria-hidden="true">#</span>
                <span class="asset__name">{busy ? "Reading the contract…" : "Use this contract"}<small>{shortAddr(text)}</small></span>
              </button>
            </li>
          </ul>
        )}
        {!byAddress && rows === null && <p class="muted" role="status">Searching…</p>}
        {!byAddress && rows?.length === 0 && !err && <p class="muted" role="status">No tokens found. Paste the token's contract address instead.</p>}
        {!byAddress && rows && rows.length > 0 && (
          <ul class="assets" aria-label="Tokens">
            {rows.map((t) => (
              <li class="asset" key={t.token}>
                <button type="button" class="asset__pick" disabled={!!busy} onClick={() => pick(t.token, t.verified, t.logo)}>
                  <TokenLogo t={t} />
                  <span class="asset__name">{busy === t.token ? "Reading the contract…" : t.symbol}<small>{t.name} · {shortAddr(t.token)}</small></span>
                  {t.featured ? <span class="badge badge--ours">AetherBase</span> : t.verified ? <span class="badge">Verified</span> : <span class="badge badge--warn">Unverified</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
        <p class="hint">From AVNU's public token list; only your search text is sent. Anyone can create a token with any name, so check the contract address.</p>
        <Err msg={err} />
      </section>
    </main>
  );
}

export function Swap({ account, onBack }: { account: AccountView; onBack: () => void }) {
  const [others, setOthers] = useState<TokenBalance[]>([]);
  const [sell, setSell] = useState("STRK");
  const [buy, setBuy] = useState("ETH");
  const [buyExtra, setBuyExtra] = useState<TokenBalance | null>(null);
  const [picking, setPicking] = useState(false);
  const [buyVerified, setBuyVerified] = useState<boolean>(true);
  const [unverifiedOk, setUnverifiedOk] = useState(false);
  const [amount, setAmount] = useState("");
  const [slippage, setSlippage] = useState(0.01);
  const [customPct, setCustomPct] = useState("");
  const [quote, setQuote] = useState<SwapView | null>(null);
  const [prepared, setPrepared] = useState<FeeQuote | null>(null);
  const [impactOk, setImpactOk] = useState(false);
  const [tx, setTx] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    rpc<TokenBalance[]>("otherTokens", { id: account.id }).then(setOthers).catch(() => {});
  }, [account.id]);

  const choices = useMemo(() => {
    const rows: { id: string; symbol: string; decimals: number; balance?: string; icon?: "STRK" | "ETH" }[] = [
      { id: "STRK", symbol: "STRK", decimals: 18, balance: account.balances?.STRK, icon: "STRK" },
      { id: "ETH", symbol: "ETH", decimals: 18, balance: account.balances?.ETH, icon: "ETH" },
    ];
    for (const t of others) {
      if (t.builtin) continue;
      if (!rows.some((r) => r.id === t.token)) rows.push({ id: t.token, symbol: t.symbol, decimals: t.decimals, balance: t.balance });
    }
    if (buyExtra && !rows.some((r) => r.id === buyExtra.token)) {
      rows.push({ id: buyExtra.token, symbol: buyExtra.symbol, decimals: buyExtra.decimals, balance: buyExtra.balance });
    }
    return rows;
  }, [account.balances, others, buyExtra]);

  const sellRow = choices.find((c) => c.id === sell) ?? choices[0];
  const buyRow = choices.find((c) => c.id === buy);
  const pickedUnverified = !!buyExtra && buyRow?.id === buyExtra.token && !buyVerified;
  const clearQuote = () => { setQuote(null); setPrepared(null); setImpactOk(false); setTx(null); };

  const useSlippage = (n: number) => { setSlippage(n); setCustomPct(""); clearQuote(); };
  const amountWei = useMemo(() => { try { return parseUnits(amount, sellRow?.decimals ?? 18); } catch { return null; } }, [amount, sellRow?.decimals]);

  const getQuote = async () => {
    setErr(null); setPrepared(null); setTx(null); setImpactOk(false);
    if (!sellRow || !buyRow) return setErr("Choose a token to buy.");
    if (sellRow.id === buyRow.id) return setErr("Choose two different tokens.");
    if (pickedUnverified && !unverifiedOk) return setErr("Confirm you checked the token's contract address.");
    if (!amountWei || amountWei <= 0n) return setErr("Enter an amount.");
    if (sellRow.balance && amountWei > BigInt(sellRow.balance)) return setErr("Amount is more than the balance.");
    try {
      setQuote(await rpc<SwapView>("quoteSwap", {
        id: account.id, sellToken: sellRow.id, buyToken: buyRow.id, sellAmountWei: amountWei.toString(), slippage,
      }));
    } catch (e) { setQuote(null); setErr(errMsg(e)); }
  };

  const review = async () => {
    if (!quote) return;
    setErr(null);
    try { setPrepared(await rpc<FeeQuote>("prepareSwap", { id: account.id, quoteId: quote.quoteId, slippage: quote.slippage })); }
    catch (e) { setErr(errMsg(e)); }
  };

  const steep = quote?.priceImpactBps != null && quote.priceImpactBps <= IMPACT_WARN_BPS;
  const routes = quote?.routes.filter((r) => r.name).map((r) => `${r.name} ${Math.round(r.percent * 100)}%`).join(" · ");

  if (picking) {
    return (
      <TokenFinder
        account={account}
        onClose={() => setPicking(false)}
        onPick={(row, verified) => {
          const id = row.builtin ? row.symbol : row.token;
          if (!row.builtin) setBuyExtra(row);
          setBuyVerified(verified);
          setUnverifiedOk(false);
          if (id === sell) setSell(id === "STRK" ? "ETH" : "STRK");
          setBuy(id);
          clearQuote();
          setPicking(false);
        }}
      />
    );
  }

  return (
    <main>
      <Header title="Swap" onBack={() => { if (prepared) rpc("drop", { prepId: prepared.prepId }); onBack(); }} />
      {tx ? (
        <section class="result">
          <span class="result__icon"><Icon name="check" size={28} /></span>
          <h2 class="result__title">Swap sent</h2>
          <p class="muted">Signed with ECDSA + Falcon-512. The tokens move once the network accepts it.</p>
          <a class="btn ghost" href={EXPLORER_TX + tx} target="_blank" rel="noreferrer">View on Voyager<Icon name="external" size={14} /></a>
          <Btn onClick={onBack}>Done</Btn>
        </section>
      ) : (
        <section class="stack">
          <div class="field">
            <span class="label">You sell</span>
            <TokenChoices label="Sell token" tokens={choices.filter((c) => c.balance === undefined || BigInt(c.balance) > 0n || c.id === sell)} value={sell} onChange={(id) => { setSell(id); if (id === buy) setBuy(id === "STRK" ? "ETH" : "STRK"); clearQuote(); }} />
            {sellRow?.balance && <span class="hint">Balance: {formatUnits(sellRow.balance, sellRow.decimals, 4)} {sellRow.symbol}</span>}
          </div>
          <Field label="Amount">
            <input class="amount-input num" inputMode="decimal" placeholder="0.0" value={amount} onInput={(e) => { setAmount((e.target as HTMLInputElement).value); clearQuote(); }} />
          </Field>
          <div class="field">
            <span class="label">You buy</span>
            <TokenChoices label="Buy token" tokens={choices.filter((c) => c.id !== sell)} value={buy} onChange={(id) => { setBuy(id); clearQuote(); }} />
          </div>
          <Btn kind="ghost" onClick={() => { setErr(null); setPicking(true); }}>Find a token</Btn>
          {buyExtra && buyRow?.id === buyExtra.token && (
            <ul class="assets" aria-label="Token to buy">
              <li class="asset">
                <TokenLogo t={buyExtra} />
                <span class="asset__name">{buyExtra.symbol}<small>{buyExtra.name || buyExtra.symbol} · <a href={EXPLORER_CONTRACT + buyExtra.token} target="_blank" rel="noreferrer">{shortAddr(buyExtra.token)}</a></small></span>
                {isFeatured(buyExtra.token) ? <span class="badge badge--ours">AetherBase</span> : buyVerified ? <span class="badge">Verified</span> : <span class="badge badge--warn">Unverified</span>}
              </li>
            </ul>
          )}
          {pickedUnverified && (
            <>
              <p class="notice notice--warn">AVNU has not verified this token. Anyone can create a token called {buyExtra!.symbol}. Make sure {shortAddr(buyExtra!.token)} is the contract the project itself lists.</p>
              <label class="check"><input type="checkbox" checked={unverifiedOk} onChange={(e) => { setUnverifiedOk((e.target as HTMLInputElement).checked); setErr(null); }} /> I checked the contract address</label>
            </>
          )}
          <div class="field">
            <span class="label">Slippage</span>
            <div class="segmented" role="radiogroup" aria-label="Slippage">
              {SLIPPAGE_PRESETS.map((s) => (
                <label key={s}><input type="radio" name="slippage" checked={slippage === s && customPct === ""} onChange={() => useSlippage(s)} />{pct(s)}</label>
              ))}
            </div>
            <input class="num" inputMode="decimal" placeholder="Custom %" aria-label="Custom slippage percent" value={customPct} onInput={(e) => {
              const v = (e.target as HTMLInputElement).value;
              setCustomPct(v);
              const n = Number(v);
              if (Number.isFinite(n) && n > 0) { setSlippage(n / 100); clearQuote(); }
            }} />
            <span class="hint">The least you accept is the quote minus this. 1% is the default.</span>
          </div>
          {!quote && <Btn disabled={pickedUnverified && !unverifiedOk} onClick={getQuote}>Get quote</Btn>}
          {quote && !prepared && (
            <div class="summary">
              <b class="summary__amount num">{formatUnits(quote.buyAmount, quote.buyDecimals, 4)} <span>{quote.buySymbol}</span></b>
              <dl class="summary__rows">
                <dt>You sell</dt><dd class="num">{formatUnits(quote.sellAmount, quote.sellDecimals, 4)} {quote.sellSymbol}</dd>
                <dt>Minimum received</dt><dd class="num">{formatUnits(quote.minReceived, quote.buyDecimals, 4)} {quote.buySymbol}</dd>
                <dt>Price impact</dt><dd class="num">{quote.priceImpactBps == null ? "Not quoted" : impactText(quote.priceImpactBps)}</dd>
                <dt>Aggregator fee</dt><dd class="num">{feeText(quote.avnuFeeBps)}</dd>
                <dt>Slippage</dt><dd class="num">{pct(quote.slippage)}</dd>
                {routes && <><dt>Route</dt><dd>{routes}</dd></>}
              </dl>
            </div>
          )}
          {quote && !prepared && steep && (
            <label class="check"><input type="checkbox" checked={impactOk} onChange={(e) => setImpactOk((e.target as HTMLInputElement).checked)} /> Price impact is worse than 5%. I still want this quote</label>
          )}
          {quote && !prepared && (
            <>
              <p class="hint">Quotes go stale within a few seconds. Refresh if this sits. Nothing is sent until you sign.</p>
              <Btn disabled={steep && !impactOk} onClick={review}>Review swap</Btn>
              <Btn kind="ghost" onClick={getQuote}>Refresh quote</Btn>
            </>
          )}
          {prepared && quote && (
            <>
              <p class="lede">Selling <b class="num">{formatUnits(quote.sellAmount, quote.sellDecimals, 4)} {quote.sellSymbol}</b> for at least <b class="num">{formatUnits(quote.minReceived, quote.buyDecimals, 4)} {quote.buySymbol}</b>. Approval and the swap are one transaction when an approval is needed.</p>
              <FeeBox quote={prepared} />
              <Btn onClick={async () => { try { setTx(await rpc<string>("send", { prepId: prepared.prepId })); } catch (e) { setErr(errMsg(e)); } }}>Sign with ECDSA + Falcon and swap</Btn>
              <Btn kind="ghost" onClick={() => { rpc("drop", { prepId: prepared.prepId }); setPrepared(null); }}>Back to quote</Btn>
            </>
          )}
          <Err msg={err} />
        </section>
      )}
    </main>
  );
}
