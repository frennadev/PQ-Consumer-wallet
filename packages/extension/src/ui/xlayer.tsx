// X Layer home actions, send, receive, and swap. Glass Lattice classes match Solana.
import { useEffect, useRef, useState } from "preact/hooks";
import { AddressQr, Btn, Copy, Err, Header, Skeleton, TokenLogo } from "./components.js";
import { Icon } from "./icons.js";
import { rpc } from "./rpc.js";
import { formatUnits, shortAddr } from "../shared/format.js";
import { displayedSwapFee } from "../shared/solana-swap.js";
import { HOLDER_COPY } from "../../../relayer/src/tiers.js";
import { OKB_NATIVE, OKB_SYMBOL, XLAYER_KNOWN_TOKENS, XLAYER_USE_TESTNET, xlayerExplorerTx } from "../shared/xlayer-net.js";
import { formatXlayerPrice, formatXlayerValue, holdingUsd } from "../shared/xlayer-format.js";
import type { SwapQuote } from "../shared/xlayer-swap.js";

export interface XLayerHolding {
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  balance: string;
  native?: boolean;
  verified?: boolean;
  watched?: boolean;
  usd?: number;
  change24h?: number;
}
export interface XLayerPqStatus {
  factory: string;
  factoryReady: boolean;
  eoa: string;
  account: string;
  active: boolean;
  nonce: string;
  publicKey: string;
  relayer: boolean;
}
export interface XLayerOverview {
  chainId: number;
  label: string;
  address: string;
  eoa?: string;
  okb: string;
  tokens: XLayerHolding[];
  hidden: XLayerHolding[];
  error?: string;
  pq?: XLayerPqStatus;
}
export interface XLayerPreview {
  holdId: string;
  chain: string;
  address: string;
  lines: { label: string; value: string }[];
  feeOkb: string;
}

function amountText(raw: string, decimals: number): string {
  try { return formatUnits(raw, decimals, Math.min(decimals, 6)); } catch { return "—"; }
}

export function XLayerPreviewCard({ preview, onBack, onDone, onRefresh }: {
  preview: XLayerPreview;
  onBack: () => void;
  onDone: () => void;
  onRefresh?: () => void;
}) {
  const [err, setErr] = useState<string | null>(null);
  const [hash, setHash] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    setBusy(true); setErr(null);
    try {
      const sent = await rpc<string>("xlayerSend", { holdId: preview.holdId });
      setHash(sent);
      onRefresh?.();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  if (hash) {
    return (
      <main>
        <Header title="Sent" onBack={onDone} />
        <section class="result">
          <h2 class="result__title">Submitted</h2>
          <p class="muted small">Waiting for X Layer.</p>
          <span class="addr-cell"><code title={hash}>{shortAddr(hash)}</code><Copy text={hash} bare /></span>
          <a class="btn ghost" href={xlayerExplorerTx(hash)} target="_blank" rel="noreferrer">View on explorer<Icon name="external" size={14} /></a>
          <Btn onClick={onDone}>Done</Btn>
        </section>
      </main>
    );
  }
  return (
    <main class="review-screen">
      <Header title="Review" onBack={() => { rpc("xlayerDrop", { holdId: preview.holdId }); onBack(); }} right={<span class="preview__cluster">X Layer</span>} />
      <section class="preview">
        {preview.lines.map((line) => (
          <div class="preview__row" key={line.label}><span>{line.label}</span><b>{line.value}</b></div>
        ))}
      </section>
      <p class="muted small">{preview.lines.some((line) => line.label === "Signing" && line.value === "ML-DSA-65") ? "This call is authorized with ML-DSA-65 and checked by X Layer." : "This X Layer account signs with its usual key. Network fees are paid in OKB."}</p>
      <Err msg={err} />
      <div class="action-bar">
        <Btn kind="ghost" onClick={() => { rpc("xlayerDrop", { holdId: preview.holdId }); onBack(); }}>Cancel</Btn>
        <Btn disabled={busy} onClick={confirm}>Confirm</Btn>
      </div>
    </main>
  );
}

export function XLayerReceive({ address, onBack }: { address: string; onBack: () => void }) {
  return (
    <main>
      <Header title="Receive" onBack={onBack} />
      <section class="stack receive">
        <div class="receive__plate">
          <AddressQr value={address} />
          <div class="receive__who"><strong>X Layer</strong><span class="badge">OKB</span></div>
        </div>
        <code class="addr-full" aria-label={address}>{address}</code>
        <Copy text={address} label="Copy address" />
        <p class="notice"><Icon name="info" size={16} /><span>Only send tokens on <b>X Layer</b> to this address.</span></p>
      </section>
    </main>
  );
}

export function XLayerSend({ index, accountId, initialToken = OKB_NATIVE, onBack, onRefresh }: {
  index: number; accountId: string; initialToken?: string; onBack: () => void; onRefresh?: () => void;
}) {
  const [overview, setOverview] = useState<XLayerOverview | null>(null);
  const [token, setToken] = useState(initialToken);
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [preview, setPreview] = useState<XLayerPreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    rpc<XLayerOverview>("xlayerOverview", { index, accountId }).then(setOverview).catch((e) => setErr(e instanceof Error ? e.message : String(e)));
  }, [index, accountId]);
  const selected = overview?.tokens.find((row) => row.address.toLowerCase() === token.toLowerCase()) ?? overview?.tokens[0];
  const review = async () => {
    if (!selected) return;
    setErr(null);
    try {
      const raw = parseUnitsSafe(amount, selected.decimals);
      setPreview(await rpc<XLayerPreview>("xlayerPrepareSend", { index, accountId, token: selected.native ? "OKB" : selected.address, to, amountRaw: raw }));
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  if (preview) return <XLayerPreviewCard preview={preview} onBack={() => setPreview(null)} onDone={onBack} onRefresh={onRefresh} />;
  return (
    <main>
      <Header title="Send" onBack={onBack} />
      <section class="stack">
        <label class="label" for="xl-token">Token</label>
        <select id="xl-token" class="field" value={selected?.address ?? OKB_NATIVE} onChange={(e) => setToken((e.target as HTMLSelectElement).value)}>
          {(overview?.tokens ?? []).map((row) => <option key={row.address} value={row.address}>{row.symbol} · {amountText(row.balance, row.decimals)}</option>)}
        </select>
        <label class="label" for="xl-to">To</label>
        <input id="xl-to" class="field input--mono" value={to} onInput={(e) => setTo((e.target as HTMLInputElement).value)} placeholder="0x…" />
        <label class="label" for="xl-amt">Amount</label>
        <input id="xl-amt" class="field" inputMode="decimal" value={amount} onInput={(e) => setAmount((e.target as HTMLInputElement).value)} />
        <Err msg={err} />
        <Btn disabled={!overview || !to || !amount} onClick={review}>Review</Btn>
      </section>
    </main>
  );
}

function parseUnitsSafe(amount: string, decimals: number): string {
  const text = amount.trim();
  if (!/^\d+(\.\d+)?$/.test(text)) throw new Error("Enter a number like 1.5");
  const [w, f = ""] = text.split(".");
  if (f.length > decimals) throw new Error(`Use at most ${decimals} decimal places.`);
  return (BigInt(w) * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0")).toString();
}

export function XLayerSwap({ index, accountId, onBack, onRefresh }: { index: number; accountId: string; onBack: () => void; onRefresh?: () => void }) {
  const [overview, setOverview] = useState<XLayerOverview | null>(null);
  const [pay, setPay] = useState(OKB_NATIVE);
  const [receive, setReceive] = useState("");
  const [amount, setAmount] = useState("");
  const [slip, setSlip] = useState(50);
  const [slipTouched, setSlipTouched] = useState(false);
  const [quote, setQuote] = useState<SwapQuote | null>(null);
  const [preview, setPreview] = useState<XLayerPreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [trending, setTrending] = useState<{ address: string; symbol: string; name: string }[]>([]);
  const [picking, setPicking] = useState<"pay" | "receive" | null>(null);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ address: string; symbol: string; name: string; decimals: number }[]>([]);
  const [picked, setPicked] = useState<Record<string, { symbol: string; decimals: number; name: string }>>({});
  const gen = useRef(0);
  useEffect(() => {
    rpc<XLayerOverview>("xlayerOverview", { index, accountId }).then(setOverview).catch(() => {});
    rpc<{ address: string; symbol: string; name: string }[]>("xlayerTrending").then(setTrending).catch(() => {});
  }, [index, accountId]);
  useEffect(() => {
    const needle = query.trim();
    if (!picking || needle.length < 2) { setFound([]); return; }
    const timer = setTimeout(() => {
      rpc<{ address: string; symbol: string; name: string; decimals: number }[]>("xlayerSearch", { query: needle }).then(setFound).catch(() => setFound([]));
    }, 220);
    return () => clearTimeout(timer);
  }, [query, picking]);
  const metaOf = (address: string) => {
    const held = overview?.tokens.find((row) => row.address.toLowerCase() === address.toLowerCase());
    if (held) return held;
    const known = XLAYER_KNOWN_TOKENS.find((row) => row.address.toLowerCase() === address.toLowerCase());
    if (known) return { ...known, balance: "0" };
    const extra = picked[address.toLowerCase()];
    if (extra) return { address, ...extra, balance: "0" };
    return { address, symbol: address === OKB_NATIVE || !address ? "OKB" : "Token", name: "Token", decimals: 18, balance: "0", native: !address || address === OKB_NATIVE };
  };
  const payToken = metaOf(pay || OKB_NATIVE);
  const receiveToken = receive ? metaOf(receive) : null;
  const receiveDecimals = quote?.tokenOutDecimals ?? receiveToken?.decimals ?? 18;
  useEffect(() => {
    setQuote(null);
    if (!payToken || !receive || !amount) return;
    let raw: string;
    try { raw = parseUnitsSafe(amount, payToken.decimals); } catch { return; }
    const id = ++gen.current;
    const timer = setTimeout(() => {
      setQuoting(true); setErr(null);
      rpc<SwapQuote>("xlayerQuote", { accountId, index, tokenIn: payToken.native ? "OKB" : payToken.address, tokenOut: receive === OKB_NATIVE ? "OKB" : receive, amountRaw: raw, slippageBps: slip })
        .then((row) => {
          if (id !== gen.current) return;
          setQuote(row);
          if (!slipTouched && row.suggestedSlippageBps && row.suggestedSlippageBps !== slip) setSlip(row.suggestedSlippageBps);
        })
        .catch((e) => { if (id === gen.current) setErr(e instanceof Error ? e.message : String(e)); })
        .finally(() => { if (id === gen.current) setQuoting(false); });
    }, 400);
    return () => clearTimeout(timer);
  }, [amount, pay, receive, slip, payToken?.decimals, accountId, index]);
  const review = async () => {
    if (!quote || !payToken) return;
    setErr(null);
    try {
      const raw = parseUnitsSafe(amount, payToken.decimals);
      setPreview(await rpc<XLayerPreview>("xlayerPrepareSwap", { index, accountId, tokenIn: payToken.native ? "OKB" : payToken.address, tokenOut: receive === OKB_NATIVE ? "OKB" : receive, amountRaw: raw, slippageBps: slip, quote }));
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  if (preview) {
    return <XLayerPreviewCard preview={preview} onBack={() => setPreview(null)} onDone={() => {
      if (quote?.needsApprove) { setPreview(null); setQuote({ ...quote, needsApprove: false }); onRefresh?.(); }
      else { onRefresh?.(); onBack(); }
    }} onRefresh={onRefresh} />;
  }
  const fee = quote ? displayedSwapFee(quote.actionsFree, quote.actionsFree ? null : { amount: quote.feeAmount, decimals: payToken?.decimals ?? 18, symbol: payToken?.symbol ?? OKB_SYMBOL, bps: quote.feeBps }) : null;
  const impact = Number(quote?.priceImpactPct ?? 0);
  return (
    <main class="swap-screen">
      <Header title="Swap" onBack={onBack} />
      <div class="swap-scroll">
        <div class="swp">
          <section class="swp__card">
            <div class="swp__top"><label class="swp__label" for="xl-swap">You pay</label><span class="swp__bal">{payToken ? `Balance ${amountText(payToken.balance, payToken.decimals)}` : <Skeleton w="6ch" />}</span></div>
            <div class="swp__row">
              <input id="xl-swap" class="swp__amount" inputMode="decimal" value={amount} onInput={(e) => setAmount((e.target as HTMLInputElement).value)} placeholder="0" />
              <button type="button" class="field" onClick={() => { setQuery(""); setPicking("pay"); }}>{payToken.symbol}</button>
            </div>
            {payToken.usd ? <p class="muted small">{formatXlayerPrice(payToken.usd)} · {formatXlayerValue(holdingUsd(payToken.balance, payToken.decimals, payToken.usd)) ?? ""}</p> : null}
          </section>
          <section class="swp__card swp__card--get">
            <div class="swp__top"><span class="swp__label">You receive</span><span class="swp__bal">{quoting ? "Updating…" : ""}</span></div>
            <div class="swp__row">
              <output class="swp__amount swp__amount--out">{quote ? amountText(quote.amountOut, receiveDecimals) : "0"}</output>
              <button type="button" class="swp__pick" onClick={() => { setQuery(""); setPicking("receive"); }}>
                <TokenLogo t={{ symbol: receiveToken?.symbol ?? "Token" }} size={22} />
                <span>{receiveToken?.symbol ?? "Choose"}</span>
              </button>
            </div>
            {receiveToken?.usd ? <p class="muted small">{formatXlayerPrice(receiveToken.usd)}</p> : null}
          </section>
        </div>
        {picking && (
          <section class="stack">
            <label class="label" for="xl-search">Search name or paste contract</label>
            <input id="xl-search" class="field" value={query} onInput={(e) => setQuery((e.target as HTMLInputElement).value)} placeholder="Search token or paste address" />
            <ul class="assets">
              {(overview?.tokens ?? []).filter((row) => !query.trim() || row.symbol.toLowerCase().includes(query.trim().toLowerCase()) || row.name.toLowerCase().includes(query.trim().toLowerCase())).map((row) => (
                <li class="asset" key={row.address}>
                  <button type="button" class="asset__name" onClick={() => {
                    setPicked((have) => ({ ...have, [row.address.toLowerCase()]: { symbol: row.symbol, decimals: row.decimals, name: row.name } }));
                    if (picking === "pay") setPay(row.address); else setReceive(row.address);
                    setPicking(null);
                  }}><span>{row.symbol}</span><small>{amountText(row.balance, row.decimals)}{row.usd ? ` · ${formatXlayerPrice(row.usd)}` : ""}</small></button>
                </li>
              ))}
              {[...XLAYER_KNOWN_TOKENS, ...trending, ...found].filter((row, i, all) => all.findIndex((item) => item.address.toLowerCase() === row.address.toLowerCase()) === i).filter((row) => !query.trim() || row.symbol.toLowerCase().includes(query.trim().toLowerCase()) || row.name.toLowerCase().includes(query.trim().toLowerCase()) || row.address.toLowerCase() === query.trim().toLowerCase()).slice(0, 12).map((row) => (
                <li class="asset" key={`p-${row.address}`}>
                  <button type="button" class="asset__name" onClick={() => {
                    const decimals = "decimals" in row && typeof row.decimals === "number" ? row.decimals : 18;
                    setPicked((have) => ({ ...have, [row.address.toLowerCase()]: { symbol: row.symbol, decimals, name: row.name } }));
                    if (picking === "pay") setPay(row.address); else setReceive(row.address);
                    setPicking(null);
                  }}><span>{row.symbol}</span><small>{row.name}</small></button>
                </li>
              ))}
            </ul>
            <Btn kind="ghost" onClick={() => setPicking(null)}>Close</Btn>
          </section>
        )}
        {quote && (
          <section class="sol-quote swp__facts">
            <div class="preview__row"><span>Minimum received</span><b>{amountText(quote.minOut, receiveDecimals)}</b></div>
            <div class="preview__row"><span>Price impact</span><b class={impact >= 5 ? "swp__warn" : ""}>{quote.priceImpactPct}%</b></div>
            {fee && <div class="preview__row"><span>{fee.label}</span><b>{fee.value}</b></div>}
            <div class="preview__row"><span>Venue</span><b>{quote.venue}</b></div>
            {quote.holderTier && !quote.actionsFree && <div class="preview__row"><span>{HOLDER_COPY.yourTier}</span><b>{quote.holderTier}</b></div>}
            {quote.needsApprove && <p class="muted small">This token needs an approval before the swap. You review the approval first.</p>}
          </section>
        )}
        {(quote?.warnings ?? []).map((warning) => (
          <p class="notice notice--warn" role="status" key={warning.text}><Icon name="alert" size={16} /><span>{warning.text}</span></p>
        ))}
        <label class="label">Slippage</label>
        <div class="segmented" role="radiogroup" aria-label="Slippage">
          {[50, 100, 300, 500].map((bps) => (
            <label key={bps} class={slip === bps ? "is-on" : ""}>
              <input type="radio" name="xl-slip" checked={slip === bps} onChange={() => { setSlipTouched(true); setSlip(bps); }} />
              {bps / 100}%
            </label>
          ))}
        </div>
        <Err msg={err} />
      </div>
      <div class="swap-dock swap-dock--one">
        <Btn disabled={!quote || quoting || quote.sellable === false} onClick={review}>{quote?.needsApprove ? "Review approval" : "Review swap"}</Btn>
      </div>
    </main>
  );
}

export function xlayerHoldings(overview: XLayerOverview | null): XLayerHolding[] {
  return overview?.tokens ?? [];
}

export function XLayerUpgrade({ index, accountId, onBack, onRefresh }: {
  index: number; accountId: string; onBack: () => void; onRefresh?: () => void;
}) {
  const [status, setStatus] = useState<XLayerPqStatus | null>(null);
  const [preview, setPreview] = useState<{ holdId: string; account: string; eoa: string; feeOkb: string; lines: { label: string; value: string }[] } | null>(null);
  const [hash, setHash] = useState<string | null>(null);
  const [moveHash, setMoveHash] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    rpc<XLayerPqStatus>("xlayerPqStatus", { index }).then(setStatus).catch((e) => setErr(e instanceof Error ? e.message : String(e)));
  }, [index]);
  const review = async () => {
    setErr(null);
    try { setPreview(await rpc("xlayerPrepareUpgrade", { index, accountId })); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };
  const confirm = async () => {
    if (!preview) return;
    setBusy(true); setErr(null);
    try {
      const result = await rpc<{ hash: string; moveHash?: string }>("xlayerUpgrade", { holdId: preview.holdId });
      setHash(result.hash);
      setMoveHash(result.moveHash ?? null);
      onRefresh?.();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  if (hash) {
    return (
      <main>
        <Header title="Post-quantum" onBack={onBack} />
        <section class="result">
          <h2 class="result__title">Account created</h2>
          <p class="muted small">X Layer checks ML-DSA-65 signatures for this account. The explorer tags those transactions.</p>
          {hash && <a class="btn ghost" href={xlayerExplorerTx(hash)} target="_blank" rel="noreferrer">View upgrade on explorer<Icon name="external" size={14} /></a>}
          {moveHash && <a class="btn ghost" href={xlayerExplorerTx(moveHash)} target="_blank" rel="noreferrer">View the fund move<Icon name="external" size={14} /></a>}
          <Btn onClick={onBack}>Done</Btn>
        </section>
      </main>
    );
  }
  if (preview) {
    return (
      <main class="review-screen">
        <Header title="Review upgrade" onBack={() => { rpc("xlayerDropUpgrade", { holdId: preview.holdId }); setPreview(null); }} right={<span class="preview__cluster">X Layer</span>} />
        <section class="preview">
          {preview.lines.map((line) => (
            <div class="preview__row" key={line.label}><span>{line.label}</span><b>{line.value}</b></div>
          ))}
        </section>
        <p class="muted small">Funds move to a new address that only accepts ML-DSA-65 signatures. The current address keeps a small OKB reserve so it can submit those transactions and pay gas. A later relayer can pay gas instead. This feature is coming in our next Chrome Web Store update.</p>
        <Err msg={err} />
        <div class="action-bar">
          <Btn kind="ghost" onClick={() => { rpc("xlayerDropUpgrade", { holdId: preview.holdId }); setPreview(null); }}>Cancel</Btn>
          <Btn disabled={busy} onClick={confirm}>Upgrade now</Btn>
        </div>
      </main>
    );
  }
  return (
    <main>
      <Header title="Upgrade to post-quantum" onBack={onBack} />
      <section class="stack">
        <p>X Layer can check ML-DSA-65 signatures. This upgrade creates a new account controlled by an ML-DSA-65 key from your recovery words, then moves your OKB onto it.</p>
        <p class="muted small">The current address stays controlled by its usual key until an approved wallet contract retires that key. This wallet creates a new ML-DSA-65 account instead.</p>
        {XLAYER_USE_TESTNET && <p class="notice"><Icon name="info" size={16} /><span>This build talks to X Layer testnet.</span></p>}
        {status && !status.factoryReady && <p class="notice notice--warn"><Icon name="alert" size={16} /><span>The factory is not deployed on this network yet. The mainnet deploy is prepared and has not been sent.</span></p>}
        {status?.active && <p class="notice"><Icon name="info" size={16} /><span>This account is already post-quantum. <span class="badge">Post-quantum</span></span></p>}
        <Err msg={err} />
        <Btn disabled={!status?.factoryReady || !!status?.active} onClick={review}>Review upgrade</Btn>
      </section>
    </main>
  );
}
