// Bridge Starknet and Solana in one screen. Quotes come from Hyperlane and Layerswap.
// The review shows the route fee, the amount received, and the estimated time. Nothing is signed
// until Confirm. This wallet adds no fee of its own.
import { useEffect, useMemo, useState } from "preact/hooks";
import { rpc } from "./rpc.js";
import { Btn, Err, FeeBox, Header } from "./components.js";
import { Icon } from "./icons.js";
import { assetsOn, bridgeFeeText, defaultDestination, formatTokenAmount, type BridgeQuote } from "../shared/bridge.js";
import type { AccountView, FeeQuote } from "../shared/types.js";
import { EXPLORER_TX } from "../shared/types.js";
import { formatUnits, shortAddr } from "../shared/format.js";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Prepared {
  quote: BridgeQuote;
  chain: "starknet" | "solana";
  starknet?: FeeQuote;
  solana?: { holdId: string; preview: { lines?: { label: string; value: string }[]; simulation?: string } };
  tracker: string;
  swapId?: string;
}

function hyperlaneGasNote(quote: BridgeQuote): string | null {
  if (quote.route !== "hyperlane") return null;
  if (quote.from.chain === "starknet") {
    return "Hyperlane gas is paid in STRK so the transfer can land on Solana. Starknet to Solana is currently about 10–11 STRK, plus the Starknet network fee.";
  }
  return "Hyperlane gas is paid in SOL so the transfer can land on Starknet, plus this account's Solana network fee.";
}

function starknetTotalFee(quote: BridgeQuote, fee: FeeQuote | undefined): string | null {
  if (!fee || quote.from.chain !== "starknet") return null;
  if (quote.route === "hyperlane" && (quote.gasSymbol ?? quote.feeSymbol) === "STRK") {
    try {
      const gas = BigInt(quote.gasFee ?? quote.feeAmount);
      const network = BigInt(fee.overallFee);
      return `${formatUnits((gas + network).toString(), 18, 6)} STRK`;
    } catch {
      return null;
    }
  }
  return null;
}

export function Bridge({
  account, solanaAddress, solanaImported = false, initialFrom, onBack, onRefresh,
}: {
  account: AccountView | null;
  solanaAddress: string;
  solanaImported?: boolean;
  initialFrom?: string;
  onBack: () => void;
  onRefresh?: () => void;
}) {
  const startFrom = initialFrom && assetsOn(initialFrom.startsWith("sol") ? "solana" : "starknet").some((a) => a.id === initialFrom)
    ? initialFrom
    : solanaAddress && !account ? "sol-sol" : "sn-usdc";
  const [fromId, setFromId] = useState(startFrom);
  const from = useMemo(() => [...assetsOn("starknet"), ...assetsOn("solana")].find((a) => a.id === fromId) ?? assetsOn("solana")[0], [fromId]);
  const [toId, setToId] = useState(defaultDestination(from).id);
  const to = useMemo(() => [...assetsOn("starknet"), ...assetsOn("solana")].find((a) => a.id === toId) ?? defaultDestination(from), [toId, from]);
  const [amount, setAmount] = useState("");
  const [quotes, setQuotes] = useState<BridgeQuote[]>([]);
  const [quoteId, setQuoteId] = useState<string | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteErr, setQuoteErr] = useState<string | null>(null);
  const [stage, setStage] = useState<"form" | "review" | "sent">("form");
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  const [status, setStatus] = useState("Waiting for the bridge");
  const [tracker, setTracker] = useState("");
  const visibleQuotes = quotes.filter((q) => !(q.route === "hyperlane" && q.from.chain === "solana" && !solanaImported));
  const chosen = visibleQuotes.find((q) => q.id === quoteId) ?? visibleQuotes[0] ?? null;

  useEffect(() => {
    setToId(defaultDestination(from).id);
  }, [from.id]);

  useEffect(() => {
    if (stage !== "form") return;
    const text = amount.trim();
    if (!text) { setQuotes([]); setQuoteErr(null); return; }
    let live = true;
    const timer = setTimeout(() => {
      setQuoting(true);
      rpc<{ quotes: BridgeQuote[] }>("bridgeQuote", {
        fromId: from.id,
        toId: to.id,
        amount: text,
        starknetAddress: account?.address ?? "",
        solanaAddress,
      }).then((row) => {
        if (!live) return;
        setQuotes(row.quotes);
        setQuoteId(row.quotes[0]?.id ?? null);
        setQuoteErr(null);
      }).catch((e) => {
        if (!live) return;
        setQuotes([]);
        setQuoteErr(errMsg(e));
      }).finally(() => { if (live) setQuoting(false); });
    }, 400);
    return () => { live = false; clearTimeout(timer); };
  }, [amount, from.id, to.id, stage, account?.address, solanaAddress]);

  useEffect(() => {
    if (stage !== "sent" || !prepared) return;
    let live = true;
    let n = 0;
    const poll = () => {
      rpc<{ status: string; tracker: string; detail: string }>("bridgeStatus", { id: prepared.starknet?.prepId || prepared.solana?.holdId || "", hash: tx ?? "" })
        .then((row) => {
          if (!live) return;
          setStatus(row.detail || row.status);
          if (row.tracker) setTracker(row.tracker);
          if (row.status !== "completed" && row.status !== "failed" && row.detail !== "Delivered" && ++n < 40) timer = setTimeout(poll, 4000);
        })
        .catch(() => { if (live && ++n < 40) timer = setTimeout(poll, 4000); });
    };
    let timer = setTimeout(poll, 1500);
    return () => { live = false; clearTimeout(timer); };
  }, [stage, prepared, tx]);

  const flip = () => {
    const nextFrom = to;
    setFromId(nextFrom.id);
    setToId(from.id);
    setAmount("");
    setQuotes([]);
  };

  const review = async () => {
    if (!chosen) return;
    setPreparing(true);
    setErr(null);
    try {
      const row = await rpc<Prepared>("bridgePrepare", {
        quoteId: chosen.id,
        accountId: account?.id ?? "",
        index: account?.keyIndex ?? 0,
        starknetAddress: account?.address ?? "",
        solanaAddress,
      });
      setPrepared(row);
      setTracker(row.tracker);
      setStage("review");
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setPreparing(false);
    }
  };

  const confirm = async () => {
    if (!prepared) return;
    setSending(true);
    setErr(null);
    try {
      if (prepared.chain === "starknet" && prepared.starknet?.prepId) {
        const hash = await rpc<string>("send", { prepId: prepared.starknet.prepId });
        setTx(hash);
      } else if (prepared.solana?.holdId) {
        const hash = await rpc<string>("bridgeSendSolana", { holdId: prepared.solana.holdId });
        setTx(hash);
      } else {
        throw new Error("Review this bridge again.");
      }
      setStage("sent");
      onRefresh?.();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setSending(false);
    }
  };

  if (stage === "sent" && prepared) {
    const q = prepared.quote;
    return (
      <main>
        <Header title="Bridge" onBack={onBack} />
        <section class="result">
          <span class="result__icon"><Icon name="check" size={28} /></span>
          <h2 class="result__title">{status === "Delivered" ? "Delivered" : "Bridge sent"}</h2>
          <p class="muted"><b class="num">{formatTokenAmount(q.amountIn, q.from.decimals)} {q.from.symbol}</b> to {q.to.symbol} on {q.to.chain === "solana" ? "Solana" : "Starknet"}</p>
          <p class="tx-state" role="status"><span class="spinner spinner--xs" aria-hidden="true" />{status}</p>
          {tx && q.from.chain === "starknet" && <a class="btn ghost" href={EXPLORER_TX + tx} target="_blank" rel="noreferrer">View on Voyager<Icon name="external" size={14} /></a>}
          {tx && q.from.chain === "solana" && <a class="btn ghost" href={`https://solscan.io/tx/${tx}`} target="_blank" rel="noreferrer">View on Solscan<Icon name="external" size={14} /></a>}
          {tracker && <a class="btn ghost" href={tracker} target="_blank" rel="noreferrer">Track this bridge<Icon name="external" size={14} /></a>}
          <Btn onClick={onBack}>Done</Btn>
        </section>
      </main>
    );
  }

  if (stage === "review" && prepared) {
    const q = prepared.quote;
    return (
      <main>
        <Header title="Review bridge" onBack={() => { setStage("form"); setPrepared(null); }} />
        <section class="stack">
          <div class="swap-review">
            <div class="swap-review__row">
              <span class="label">You pay</span>
              <span class="swap-review__amt"><b class="num">{formatTokenAmount(q.amountIn, q.from.decimals)}</b> {q.from.symbol} on {q.from.chain === "solana" ? "Solana" : "Starknet"}</span>
            </div>
            <span class="swap-review__arrow" aria-hidden="true"><Icon name="chevron" size={16} /></span>
            <div class="swap-review__row">
              <span class="label">You receive</span>
              <span class="swap-review__amt"><b class="num">{formatTokenAmount(q.amountOut, q.to.decimals)}</b> {q.to.symbol} on {q.to.chain === "solana" ? "Solana" : "Starknet"}</span>
              <small class="muted">At least <span class="num">{formatTokenAmount(q.minAmountOut, q.to.decimals)} {q.to.symbol}</span></small>
            </div>
          </div>
          <dl class="swap-details">
            <dt>Route</dt><dd>{q.routeLabel}</dd>
            <dt>{q.route === "hyperlane" ? "Hyperlane gas" : "Route fee"}</dt><dd class="num">{bridgeFeeText(q)}</dd>
            {prepared.starknet && <><dt>Starknet network fee</dt><dd class="num">about {formatUnits(prepared.starknet.overallFee)} STRK</dd></>}
            {starknetTotalFee(q, prepared.starknet) && <><dt>Total STRK before signing</dt><dd class="num">{starknetTotalFee(q, prepared.starknet)}</dd></>}
            <dt>Estimated time</dt><dd>{q.etaLabel}</dd>
            <dt>To</dt><dd><code>{shortAddr(q.to.chain === "solana" ? solanaAddress : (account?.address ?? ""))}</code></dd>
          </dl>
          {hyperlaneGasNote(q) && <p class="notice"><Icon name="info" size={16} /><span>{hyperlaneGasNote(q)}</span></p>}
          {prepared.starknet && <FeeBox quote={prepared.starknet} />}
          {prepared.solana?.preview?.lines?.map((line) => (
            <div class="preview__row" key={line.label}><span>{line.label}</span><b>{line.value}</b></div>
          ))}
          {prepared.solana?.preview?.simulation && <p class="muted small">{prepared.solana.preview.simulation}</p>}
          <Err msg={err} />
          <Btn keepLabel disabled={sending} onClick={() => confirm()}>{sending ? "Sending…" : "Confirm bridge"}</Btn>
          <p class="hint center-text">Signed on this device. Check the full fee above before you confirm. This wallet adds no fee of its own.</p>
        </section>
      </main>
    );
  }

  const fromChoices = assetsOn(from.chain);
  const toChoices = assetsOn(from.chain === "starknet" ? "solana" : "starknet");
  return (
    <main>
      <Header title="Bridge" onBack={onBack} />
      <section class="stack swap">
        <div class="swap-cards">
          <div class="swap-card">
            <div class="swap-card__top"><span class="label">From {from.chain === "solana" ? "Solana" : "Starknet"}</span></div>
            <div class="swap-card__main">
              <input class="swap-input num" inputMode="decimal" autoComplete="off" placeholder="0" aria-label="Amount to bridge" value={amount} onInput={(e) => setAmount((e.target as HTMLInputElement).value)} />
              <label class="tok-btn">
                <span class="sr-only">Token to send</span>
                <select aria-label="Token to send" value={from.id} onChange={(e) => setFromId((e.target as HTMLSelectElement).value)}>
                  {fromChoices.map((row) => <option key={row.id} value={row.id}>{row.symbol}</option>)}
                </select>
              </label>
            </div>
          </div>
          <button type="button" class="swap-flip" onClick={flip} aria-label="Switch direction"><Icon name="swap" size={16} /></button>
          <div class="swap-card swap-card--out">
            <div class="swap-card__top"><span class="label">To {to.chain === "solana" ? "Solana" : "Starknet"}</span></div>
            <div class="swap-card__main">
              <output class="swap-input swap-input--out num">{chosen ? formatTokenAmount(chosen.amountOut, chosen.to.decimals) : quoting ? "…" : "0"}</output>
              <label class="tok-btn">
                <select aria-label="Token to receive" value={to.id} onChange={(e) => setToId((e.target as HTMLSelectElement).value)}>
                  {toChoices.map((row) => <option key={row.id} value={row.id}>{row.symbol}</option>)}
                </select>
              </label>
            </div>
          </div>
        </div>
        <p class="muted small">Arrives at your own {to.chain === "solana" ? "Solana" : "Starknet"} account{to.chain === "solana" && solanaAddress ? ` · ${shortAddr(solanaAddress)}` : account?.address ? ` · ${shortAddr(account.address)}` : ""}.</p>
        {visibleQuotes.length > 0 && (
          <div class="bridge-routes" role="list">
            {visibleQuotes.map((q, i) => (
              <button type="button" key={q.id} class={`bridge-route${q.id === chosen?.id ? " is-on" : ""}`} onClick={() => setQuoteId(q.id)}>
                <span><b>{q.routeLabel}</b>{i === 0 ? " · best quote" : ""}</span>
                <span class="num">{formatTokenAmount(q.amountOut, q.to.decimals)} {q.to.symbol}</span>
                <small class="muted">{q.etaLabel} · {q.route === "hyperlane" ? "gas" : "fee"} {bridgeFeeText(q)}</small>
              </button>
            ))}
          </div>
        )}
        {chosen?.route === "hyperlane" && chosen.from.chain === "starknet" && (
          <p class="muted small">Hyperlane gas for Starknet to Solana is currently about 10–11 STRK. The review shows that gas and the Starknet network fee before you sign.</p>
        )}
        <Err msg={quoteErr || err} />
        <Btn disabled={!chosen || preparing} onClick={() => review()}>{preparing ? "Preparing…" : "Review bridge"}</Btn>
      </section>
    </main>
  );
}

export function bridgeFromSymbol(chain: "starknet" | "solana", symbol: string): string | undefined {
  return assetsOn(chain).find((row) => row.symbol.toUpperCase() === symbol.toUpperCase())?.id;
}
