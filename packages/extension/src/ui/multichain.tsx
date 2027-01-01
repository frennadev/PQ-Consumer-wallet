// Solana home, the chain switcher, and the transaction preview. Starknet's own
// home stays in popup.tsx. Colours and the logo are the existing ones.
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Lattice, SigChips } from "./lattice.js";
import { AddressQr, Brand, Btn, Copy, DiscPair, Err, ErrDetails, GlassArt, Header, LightBars, More, Skeleton, Sky, SkyDot, StatusChip, TokenLogo, TokenMark, fmtUsd, lightsOf, type Lights } from "./components.js";
import { Icon, type IconName } from "./icons.js";
import { rpc } from "./rpc.js";
import { friendlyError } from "../shared/errors.js";
import { formatUnits, shortAddr } from "../shared/format.js";
import { padAddress } from "../shared/input.js";
import { holdingUsdLabel, isZeroRaw, totalCaption, type ChainPhase, type PortfolioAsset, type PortfolioTotals } from "../shared/portfolio.js";
import { PortfolioHero } from "./portfolio-view.js";
import { useHomePortfolio } from "./use-portfolio.js";
import { RecentActivity } from "./activity.js";
import { SOLANA_CLUSTERS, WSOL, clusterEntersMainnetUsd, mldsaHybridCreateAllowed, solanaClusterOf, type SolanaCluster } from "../shared/solana-net.js";
import { EdgenetHome } from "./edgenet.js";
import { VectorHome } from "./vector.js";
import { nothingToMove } from "../shared/solana-protect.js";
import { displayedSwapFee } from "../shared/solana-swap.js";
import { AETHER_MINT, HOLDER_COPY, formatRaw, freeHoldText, freeStatusLine } from "../../../relayer/src/tiers.js";
import { SolanaSignCard } from "./sign-preview.js";
import type { SignPreviewJson } from "../shared/solana-preview.js";
import {
  DEFAULT_SLIPPAGE_BPS, QUOTE_TTL_MS, USDT_MINT, type MintChoice, type RecipientCheck, type SolanaActivity, type SwapPickerSide, type SwapPickerToken, activityTitle, bundledSymbolsIn, canCloseTokenAccount, canSwapToken, classifyRecipient, filterSwapPicker, formatImpact, formatToken, historyForToken, maxUsdText, parseDecimal, parseSwapTokenAddress, payMintChoices, priceImpactLevel, quoteFresh, receiveMintChoices, recentTokenSymbols, routeLabel, sendGate, solscanToken, swapFlowError, swapPickerCatalog, swapPickerChips, swapPickerHoldings, swapQuoteCopy, swapShortMessage, swapSideMint, swapTokenVerified, tokenActivity, usdText, usdToRaw,
} from "../shared/solana-ux.js";
import { EXPLORER_CONTRACT, EXPLORER_TX, IS_MAINNET, isImportedAccount, type AccountView, type HistoryItem, type PublicState } from "../shared/types.js";
import { NOT_POST_QUANTUM } from "../shared/solana-import.js";
import { MoveImportedToVault } from "./import-solana.js";
import { XLayerReceive, XLayerSend, XLayerSwap, XLayerUpgrade, type XLayerOverview } from "./xlayer.js";
import { bridgeFromSymbol } from "./bridge.js";
import { XLAYER_PQ_UI_ENABLED, xlayerExplorerAddress, xlayerExplorerToken } from "../shared/xlayer-net.js";
import { formatXlayerPrice } from "../shared/xlayer-format.js";

export type ChainView = "all" | "solana" | "starknet" | "xlayer";

export interface SolanaPreview {
  cluster: string;
  address: string;
  nonce: string;
  lines: { label: string; value: string }[];
  signatures: string[];
  feePayer: string;
  simulation?: string;
  relayer?: string;
  holdId: string;
  signPreview?: SignPreviewJson;
  actionsFree?: boolean;
  supplyKnown?: boolean;
  imported?: boolean;
}

const CHAINS: [ChainView, string, IconName][] = [
  ["all", "All", "chainAll"],
  ["solana", "Solana", "chainSolana"],
  ["starknet", "Starknet", "chainStarknet"],
  ["xlayer", "X Layer", "chainXLayer"],
];

export function ChainSwitcher({ view, onChange, solanaOnly = false }: { view: ChainView; onChange: (v: ChainView) => void; solanaOnly?: boolean }) {
  const rows = solanaOnly ? CHAINS.filter(([id]) => id === "solana") : CHAINS;
  return (
    <div class="chain-switch" role="tablist" aria-label="Network">
      {rows.map(([id, label, icon]) => (
        <button type="button" role="tab" aria-selected={view === id} key={id} onClick={() => onChange(id)}>
          <Icon name={icon} size={15} />
          {label}
        </button>
      ))}
    </div>
  );
}

/** Imported accounts are Solana only, so the total never mentions Starknet. */
function importedCaption(totals: PortfolioTotals): string | null {
  if (totals.solana.phase === "error") return "Solana couldn't be reached.";
  return totalCaption({
    ...totals,
    starknetUsd: null,
    partial: totals.solana.phase !== "ready" || (totals.solana.network === "mainnet" && totals.solana.prices !== "ready"),
    starknet: { ...totals.starknet, network: "mainnet", phase: "ready", prices: "ready", assets: [] },
  });
}

function solText(lamports: string): string {
  const n = Number(lamports);
  if (!Number.isFinite(n)) return "—";
  return (n / 1e9).toLocaleString("en-US", { maximumFractionDigits: 4 });
}

function tokenText(amount: string, decimals: number): string {
  const n = Number(amount) / 10 ** decimals;
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", { maximumFractionDigits: Math.min(decimals, 6) });
}

interface SolanaOverview {
  clusterLabel: string;
  address: string;
  exists: boolean;
  sol: string;
  tokens: { mint: string; amount: string; decimals: number; symbol: string }[];
  error?: string;
  unreadable?: boolean;
  imported?: boolean;
}

interface Quote {
  inAmount: string;
  outAmount: string;
  otherAmountThreshold?: string;
  priceImpactPct?: string;
  routePlan?: { swapInfo?: { label?: string } }[];
  holderTier?: string;
  actionsFree?: boolean;
  aetherFee?: { amount: string; mint: string; decimals: number; symbol: string; bps?: number } | null;
}

interface HolderCard {
  balance: string;
  supply?: string;
  tierShort: string;
  statusLine: string;
  nextLine: string;
  remainingLine: string | null;
  actionsFree?: boolean;
  supplyKnown?: boolean;
  error?: string;
}

function solscan(cluster: string, sig: string): string {
  return cluster === "Devnet" ? `https://solscan.io/tx/${sig}?cluster=devnet` : `https://solscan.io/tx/${sig}`;
}

function solscanAccount(cluster: string, address: string): string {
  return cluster === "Devnet" ? `https://solscan.io/account/${address}?cluster=devnet` : `https://solscan.io/account/${address}`;
}

const SLIPPAGE = [
  { bps: 10, label: "0.1%" },
  { bps: DEFAULT_SLIPPAGE_BPS, label: "0.5%" },
  { bps: 100, label: "1%" },
];

function TokenArt({ symbols, size }: { symbols: string[]; size: number }) {
  if (symbols.length === 0) return null;
  return (
    <span class="token-bits">
      {symbols.map((symbol) => <TokenLogo key={symbol} t={{ symbol }} size={size} />)}
    </span>
  );
}

function AssetLine({ symbol, note, amount, usd, chain, chainLabel, onOpen }: { symbol: string; note: string; amount: string; usd?: string | null; chain?: IconName; chainLabel?: string; onOpen?: () => void }) {
  return (
    <li>
      <button type="button" class="asset asset--btn" disabled={!onOpen} onClick={onOpen}>
        <span class="asset__mark">
          {symbol === "STRK" || symbol === "ETH" ? <TokenMark token={symbol} symbol={symbol} size={36} /> : <TokenLogo t={{ symbol }} size={36} />}
          {chain && <span class="asset__chain"><Icon name={chain} size={10} /></span>}
        </span>
        <span class="asset__name">
          <span class="asset__title"><span class="asset__sym">{symbol}</span>{chainLabel && <span class="badge badge--tiny chain-badge">{chainLabel}</span>}</span>
          <small>{note}</small>
        </span>
        <span class="asset__value"><b class="num">{amount}</b>{usd && <small class="num">{usd}</small>}</span>
      </button>
    </li>
  );
}

function holdingText(asset: PortfolioAsset): string {
  if (asset.chain === "solana" && asset.symbol === "SOL") return solText(asset.raw);
  if (asset.chain === "solana") return isZeroRaw(asset.raw) ? "0" : tokenText(asset.raw, asset.decimals);
  try { return formatUnits(asset.raw, asset.decimals, asset.symbol === "ETH" ? 6 : 4); } catch { return "—"; }
}

function assetNote(asset: PortfolioAsset, clusterLabel: string, testnet: boolean): string {
  if (asset.chain === "solana" && asset.symbol === "SOL") return testnet ? `${clusterLabel} · testnet` : "Solana";
  if (asset.chain === "solana") {
    if (asset.address === WSOL) return isZeroRaw(asset.raw) ? "Empty · close to unwrap" : "Close to unwrap into SOL";
    if (isZeroRaw(asset.raw)) return "Empty · close to reclaim rent";
    return shortAddr(asset.address);
  }
  if (asset.chain === "xlayer" && asset.symbol === "OKB") return asset.unitUsd ? `${formatXlayerPrice(asset.unitUsd)} · Pays network fees` : "Pays network fees";
  if (asset.chain === "xlayer") return asset.unitUsd ? `${formatXlayerPrice(asset.unitUsd)} · X Layer` : "X Layer";
  if (asset.symbol === "STRK") return "Pays network fees";
  if (asset.symbol === "ETH") return "Ether on Starknet";
  return asset.note && asset.note !== asset.symbol ? asset.note : "Starknet";
}

function PendingRow({ label, kind }: { label: string; kind: "loading" | "error" }) {
  return (
    <li class="asset">
      <span class="asset__name"><span>{label}</span><small>{kind === "loading" ? "Reading balances" : "Couldn't be reached"}</small></span>
      {kind === "loading" ? <span class="spinner spinner--xs" aria-label="Loading" /> : <Icon name="alert" size={14} />}
    </li>
  );
}

export interface TokenActivityLine {
  key: string;
  title: string;
  detail: string;
  href: string;
  link: string;
  symbols: string[];
}

function historyStatus(status: HistoryItem["status"]): string {
  if (status === "pending") return "Pending";
  if (status === "confirmed") return "Confirmed";
  if (status === "reverted") return "Reverted";
  return "Failed";
}

/** Starknet lines for one token, from the history this wallet already reads. */
export function useStarknetTokenLines(accountId: string | undefined, symbol: string, address: string): TokenActivityLine[] {
  const [items, setItems] = useState<HistoryItem[]>([]);
  useEffect(() => {
    if (!accountId) { setItems([]); return; }
    let live = true;
    const take = (page: { items: HistoryItem[] } | null) => {
      if (live && page?.items) setItems(historyForToken(page.items, symbol, address));
    };
    rpc<{ items: HistoryItem[] }>("history", { id: accountId, count: 25, cached: true }).then(take).catch(() => {});
    rpc<{ items: HistoryItem[] }>("history", { id: accountId, count: 25 }).then(take).catch(() => {});
    return () => { live = false; };
  }, [accountId, symbol, address]);
  return items.map((item) => ({
    key: item.hash,
    title: item.kind === "swap" ? `Swap ${item.symbol ?? symbol}` : item.kind === "receive" ? `Receive ${item.symbol ?? symbol}` : `Send ${item.symbol ?? symbol}`,
    detail: historyStatus(item.status),
    href: EXPLORER_TX + item.hash,
    link: "Voyager",
    symbols: [item.symbol ?? symbol],
  }));
}

/** One token: balance, mint or contract, and the actions that already exist. */
export function TokenPage({
  symbol, chain, balance, raw, decimals, usd: givenUsd, address, addressLabel, explorerHref, explorerName, activity, accountId, onBack, onSend, onSwap, onBridge, onReceive, onCloseAccount, notice,
}: {
  symbol: string;
  chain: "solana" | "starknet";
  balance: string;
  raw: string;
  decimals: number;
  usd?: string | null;
  address: string;
  addressLabel: string;
  explorerHref: string;
  explorerName: string;
  activity?: TokenActivityLine[];
  accountId?: string;
  onBack: () => void;
  onSend: () => void;
  onSwap?: () => void;
  onBridge?: () => void;
  onReceive: () => void;
  onCloseAccount?: () => void | Promise<void>;
  /** Shown on this page. The home screen's error is not visible while a token is open. */
  notice?: string | null;
}) {
  const swap = canSwapToken(chain, symbol);
  const priceMint = chain === "solana" ? (symbol === "SOL" ? WSOL : address) : "";
  const [price, setPrice] = useState<number | undefined>();
  const [chart, setChart] = useState<number[]>([]);
  useEffect(() => {
    if (!priceMint) return;
    let live = true;
    rpc<Record<string, number>>("solanaPrices", { mints: [priceMint] }).then((row) => { if (live) setPrice(row[priceMint]); }).catch(() => {});
    if (chain === "solana") rpc<number[]>("solanaChart", { mint: priceMint }).then((row) => { if (live) setChart(row); }).catch(() => {});
    return () => { live = false; };
  }, [priceMint, chain]);
  const fetched = useStarknetTokenLines(chain === "starknet" ? accountId : undefined, symbol, address);
  const lines = activity ?? fetched;
  let usd = givenUsd ?? null;
  if (chain === "solana" && raw && price) {
    try { usd = usdText(BigInt(raw), decimals, price); } catch { usd = null; }
  }
  return (
    <main>
      <Header title={symbol} onBack={onBack} />
      <div class="summary summary--small">
        <span class="summary__token"><TokenMark token={symbol} symbol={symbol} size={36} /></span>
        <b class="summary__amount num">{balance} {symbol}</b>
        {usd && <span class="summary__usd num">{usd}</span>}
      </div>
      {chart.length > 1 && (
        <svg class="spark" viewBox="0 0 120 36" role="img" aria-label="Price over the last day">
          <polyline fill="none" stroke="currentColor" strokeWidth="1.5" points={chart.map((n, i) => {
            const min = Math.min(...chart);
            const max = Math.max(...chart);
            const x = (i / (chart.length - 1)) * 120;
            const y = max === min ? 18 : 32 - ((n - min) / (max - min)) * 28;
            return `${x.toFixed(1)},${y.toFixed(1)}`;
          }).join(" ")} />
        </svg>
      )}
      <section class="preview">
        <div class="preview__row">
          <span>{addressLabel}</span>
          <span class="addr-cell"><code title={address}>{shortAddr(address)}</code><Copy text={address} bare what={addressLabel.toLowerCase()} /><a class="link" href={explorerHref} target="_blank" rel="noreferrer">View on {explorerName}<Icon name="external" size={14} /></a></span>
        </div>
      </section>
      <nav class={`tiles${swap ? "" : " tiles--2"}`} aria-label="Actions">
        <button type="button" class="tile tile--primary" onClick={onSend}>
          <span class="tile__icon"><Icon name="send" size={20} /></span>
          <span class="tile__text"><span class="tile__label">Send</span></span>
        </button>
        {swap && onSwap && (
          <button type="button" class="tile" onClick={onSwap}>
            <span class="tile__icon"><Icon name="swap" size={20} /></span>
            <span class="tile__text"><span class="tile__label">Swap</span></span>
          </button>
        )}
        {onBridge && (
          <button type="button" class="tile" onClick={onBridge}>
            <span class="tile__icon"><Icon name="bridge" size={20} /></span>
            <span class="tile__text"><span class="tile__label">Bridge</span></span>
          </button>
        )}
        <button type="button" class="tile" onClick={onReceive}>
          <span class="tile__icon"><Icon name="receive" size={20} /></span>
          <span class="tile__text"><span class="tile__label">Receive</span></span>
        </button>
      </nav>
      <Err msg={notice ?? null} />
      {onCloseAccount && (
        <>
          <p class="muted small">{address === WSOL ? "Closing this account unwraps the wrapped SOL into the vault." : "This token account is empty. Closing it returns its rent to the vault."}</p>
          <Btn kind="ghost" onClick={onCloseAccount}>{address === WSOL ? "Close wrapped SOL" : "Close token account"}</Btn>
        </>
      )}
      {!swap && <p class="muted small">Swaps aren't available for {symbol} yet.</p>}
      <section aria-label="Recent">
        <span class="label">Recent</span>
        {lines.length === 0 ? <p class="muted small">No {symbol} activity from this wallet yet.</p> : (
          <ul class="assets">
            {lines.map((item) => (
              <li class="asset" key={item.key}>
                <TokenArt symbols={item.symbols} size={item.symbols.length > 1 ? 28 : 36} />
                <span class="asset__name"><span>{item.title}</span><small>{item.detail}</small></span>
                <span class="asset__value"><a class="link" href={item.href} target="_blank" rel="noreferrer">{item.link}</a></span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

/** Solana vault addresses for the account sheet. Derived locally; no transaction. */
export function useSolanaAddresses(accounts: { id: string; keyIndex: number }[], active: boolean): Record<string, string> {
  const [map, setMap] = useState<Record<string, string>>({});
  const ids = accounts.map((a) => `${a.id}:${a.keyIndex}`).join("|");
  useEffect(() => {
    if (!active || !ids) return;
    let live = true;
    Promise.all(accounts.map(async (a) => {
      try {
        const row = await rpc<{ address: string }>("solanaKeyState", { accountId: a.id, index: a.keyIndex });
        return [a.id, row.address] as const;
      } catch {
        return [a.id, ""] as const;
      }
    })).then((rows) => { if (live) setMap(Object.fromEntries(rows)); });
    return () => { live = false; };
  }, [active, ids]);
  return map;
}

interface ProtectReview {
  from: string;
  vault: string;
  moves: { symbol: string; mint: string; amount: string; decimals: number }[];
  batches: number;
  empty: boolean;
  relayer: boolean;
}

interface ProtectStep {
  signature?: string;
  done: boolean;
  wiped: boolean;
  error?: string;
  remaining: number;
}

function moveText(row: { mint: string; amount: string; decimals: number }): string {
  return row.mint === "SOL" ? `${solText(row.amount)} SOL` : tokenText(row.amount, row.decimals);
}

function ImportSol({ index, accountId, cluster, onBack }: { index: number; accountId: string; cluster: string; onBack: () => void }) {
  const [words, setWords] = useState("");
  const [key, setKey] = useState("");
  const [preview, setPreview] = useState<{ address: string; explanation: string; sol: string; tokens: { mint: string; symbol: string; amount: string; decimals: number; nft: boolean }[]; batches: number } | null>(null);
  const [review, setReview] = useState<ProtectReview | null>(null);
  const [phase, setPhase] = useState<"form" | "review" | "moving" | "done" | "partial" | "empty">("form");
  const [stepN, setStepN] = useState(1);
  const [protectSigs, setProtectSigs] = useState<string[]>([]);
  const [sigs, setSigs] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const look = async () => {
    setBusy(true); setErr(null);
    try {
      const row = await rpc<{ address: string; explanation: string; sol: string; tokens: { mint: string; symbol: string; amount: string; decimals: number; nft: boolean }[]; batches: number }>("solanaImportPreview", { accountId, index, mnemonic: words, privateKey: key });
      setWords(""); setKey("");
      if (nothingToMove(row.sol, row.tokens)) {
        setPhase("empty");
        await rpc("solanaImportCancel");
        return;
      }
      setPreview(row);
    }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const notNow = async () => {
    setBusy(true);
    try {
      await rpc("solanaProtectDefer", { accountId, index, from: review?.from || preview?.address || "", vault: review?.vault || "" });
      onBack();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const openReview = async () => {
    setBusy(true); setErr(null);
    try {
      const row = await rpc<ProtectReview>("solanaProtectReview", { accountId, index });
      setReview(row);
      setPhase(row.empty ? "empty" : "review");
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const runProtect = async () => {
    setPhase("moving");
    setErr(null);
    const collected = [...protectSigs];
    let guard = 0;
    try {
      for (;;) {
        guard += 1;
        if (guard > 40) throw new Error("This move is taking too many transactions. Try again.");
        setStepN(collected.length + 1);
        const row = await rpc<ProtectStep>("solanaProtectStep", { accountId, index });
        if (row.signature) collected.push(row.signature);
        setProtectSigs(collected.slice());
        if (row.error) {
          setErr(row.error);
          setPhase(collected.length ? "partial" : "review");
          return;
        }
        if (row.done) {
          setPhase("done");
          return;
        }
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setPhase(collected.length ? "partial" : "review");
    }
  };
  if (sigs.length) {
    return (
      <main>
        <Header title="Moved" onBack={onBack} />
        <section class="result">
          <h2 class="result__title">In the vault</h2>
          <p class="muted small">The imported key was wiped from memory. It was never saved.</p>
          {sigs.map((sig) => <a key={sig} class="btn ghost" href={`https://solscan.io/tx/${sig}`} target="_blank" rel="noreferrer">View on Solscan</a>)}
          <Btn onClick={onBack}>Done</Btn>
        </section>
      </main>
    );
  }
  if (phase === "moving") {
    const total = review?.batches ?? stepN;
    return (
      <main>
        <Header title="Protect with post-quantum" />
        <section class="stack">
          <p class="lede">Moving funds. Transaction {stepN}{total > 1 ? ` of ${total}` : ""}.</p>
          <span class="spinner" aria-label="Moving funds" />
          {protectSigs.map((sig) => <a key={sig} class="btn ghost" href={solscan(cluster, sig)} target="_blank" rel="noreferrer">View on Solscan</a>)}
        </section>
      </main>
    );
  }
  if (phase === "done") {
    return (
      <main>
        <Header title="Protected" onBack={onBack} />
        <section class="result">
          <h2 class="result__title">In the vault</h2>
          <p class="muted small">The imported key was wiped from memory. It was never saved.</p>
          {protectSigs.map((sig) => <a key={sig} class="btn ghost" href={solscan(cluster, sig)} target="_blank" rel="noreferrer">View on Solscan</a>)}
          <Btn onClick={onBack}>Done</Btn>
        </section>
      </main>
    );
  }
  if (phase === "empty") {
    return (
      <main>
        <Header title="Protect with post-quantum" onBack={async () => { await rpc("solanaImportCancel"); onBack(); }} />
        <section class="stack">
          <h2 class="result__title">Nothing to move</h2>
          <p class="lede">This wallet has no SOL or token balance.</p>
          <Err msg={err} />
          <Btn onClick={async () => { await rpc("solanaImportCancel"); onBack(); }}>Done</Btn>
        </section>
      </main>
    );
  }
  if (phase === "partial") {
    return (
      <main>
        <Header title="Protect with post-quantum" />
        <section class="stack">
          <h2 class="result__title">{protectSigs.length ? "Some funds moved" : "Could not move the funds"}</h2>
          <Err msg={err} />
          {protectSigs.map((sig) => <a key={sig} class="btn ghost" href={solscan(cluster, sig)} target="_blank" rel="noreferrer">View on Solscan</a>)}
          <Btn disabled={busy} onClick={runProtect}>Try again</Btn>
          <Btn kind="ghost" disabled={busy} onClick={notNow}>Not now</Btn>
        </section>
      </main>
    );
  }
  if (phase === "review" && review) {
    return (
      <main>
        <Header title="Review" onBack={() => { setPhase("form"); setErr(null); }} />
        <section class="stack">
          <p class="lede">These balances move from <code>{shortAddr(review.from)}</code> into your vault. You sign the transfers.</p>
          <ul class="assets">
            {review.moves.map((row) => (
              <li class="asset" key={row.mint}>
                <span class="asset__name">{row.symbol}<small>{row.mint === "SOL" ? "Solana" : "Token"}</small></span>
                <b>{moveText(row)}</b>
              </li>
            ))}
          </ul>
          <p class="muted small">Vault <code>{shortAddr(review.vault)}</code> <Copy text={review.vault} bare /></p>
          {review.batches > 1 && <p class="muted small">This will take {review.batches} transactions.</p>}
          {review.relayer ? <p>Network fee: paid by Aetherbase</p> : <p class="muted small">No relayer is set, so this cannot be sent.</p>}
          <Err msg={err} />
          <Btn disabled={!review.relayer} onClick={runProtect}>Protect with post-quantum</Btn>
          <Btn kind="ghost" disabled={busy} onClick={notNow}>Not now</Btn>
        </section>
      </main>
    );
  }
  return (
    <main>
      <Header title="Move a wallet" onBack={async () => { await rpc("solanaImportCancel"); onBack(); }} />
      {!preview ? (
        <section class="stack">
          <p class="lede">Phantom and Solflare use an ordinary Ed25519 key. Paste the recovery words or the private key. It stays in memory for this move only, and it is never saved or written to a log.</p>
          <label class="label" for="import-words">Recovery words</label>
          <textarea id="import-words" class="field" value={words} onInput={(e) => setWords((e.target as HTMLTextAreaElement).value)} spellcheck={false} autoCapitalize="off" />
          <label class="label" for="import-key">Or private key</label>
          <input id="import-key" class="field input--mono" type="password" value={key} onInput={(e) => setKey((e.target as HTMLInputElement).value)} autoComplete="off" />
          <Err msg={err} />
          <Btn disabled={busy || (!words.trim() && !key.trim())} onClick={look}>Show funds</Btn>
        </section>
      ) : (
        <section class="stack">
          <p class="notice"><Icon name="alert" size={16} /><span>{preview.explanation}</span></p>
          <p class="muted small">From <code>{shortAddr(preview.address)}</code> · {preview.batches} transaction{preview.batches === 1 ? "" : "s"}</p>
          <p class="num">{(Number(preview.sol) / 1e9).toLocaleString("en-US", { maximumFractionDigits: 4 })} SOL</p>
          <ul class="assets">
            {preview.tokens.map((row) => <li class="asset" key={row.mint}><span class="asset__name">{row.symbol}<small>{row.nft ? "NFT" : "Token"}</small></span><b>{tokenText(row.amount, row.decimals)}</b></li>)}
          </ul>
          <Err msg={err} />
          <Btn disabled={busy} onClick={openReview}>Protect with post-quantum</Btn>
          <Btn kind="ghost" disabled={busy} onClick={notNow}>Not now</Btn>
          <Btn disabled={busy} onClick={async () => { setBusy(true); try { const row = await rpc<{ signatures: string[] }>("solanaImportRun", { accountId, index }); setSigs(row.signatures); await rpc("solanaProtectDismiss", { accountId }).catch(() => {}); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); } }}>Move into the vault</Btn>
        </section>
      )}
    </main>
  );
}

export function SolanaHome(props: {
  state: PublicState;
  selected: AccountView | null;
  view: ChainView;
  onView: (v: ChainView) => void;
  go: (name: "sol-send" | "sol-swap" | "settings" | "add") => void;
  onActivity?: () => void;
  onBridge?: (from?: string) => void;
  onStarknet?: (action: "send" | "swap" | "receive", token?: string) => void;
  onStarknetScreen?: (name: "send" | "swap" | "stake" | "receive" | "history" | "migrate" | "tokens" | "bridge") => void;
  /** Starknet account status: deploy, upgrade, and the test transfer. The balance above it stays combined. */
  accountPanel?: ComponentChildren;
  reload: (b?: boolean) => Promise<void>;
  refresh?: number;
  onRefresh?: () => void;
  startImport?: boolean;
  onImportClosed?: () => void;
}) {
  if (isImportedAccount(props.selected) && (props.state.settings.solanaCluster === "edgenet" || props.state.settings.solanaCluster === "vector")) {
    return (
      <main>
        <Header title="Imported account" />
        <section class="stack">
          <p class="lede">Imported accounts work on Solana mainnet. Switch back to Mainnet to use this account.</p>
          <p class="muted small">{NOT_POST_QUANTUM}</p>
          <Btn kind="ghost" onClick={() => props.go("settings")}>Networks and settings</Btn>
        </section>
      </main>
    );
  }
  if (props.state.settings.solanaCluster === "edgenet") {
    return <EdgenetHome state={props.state} selected={props.selected} view={props.view} onView={props.onView} go={props.go} onActivity={props.onActivity} reload={props.reload} refresh={props.refresh} onRefresh={props.onRefresh} accountPanel={props.accountPanel} />;
  }
  if (props.state.settings.solanaCluster === "vector") {
    return <VectorHome state={props.state} selected={props.selected} view={props.view} onView={props.onView} go={props.go} onActivity={props.onActivity} reload={props.reload} refresh={props.refresh} onRefresh={props.onRefresh} accountPanel={props.accountPanel} />;
  }
  return <SolanaVaultHome {...props} />;
}

function SolanaVaultHome({
  state, selected, view, onView, go, onActivity, onBridge, onStarknet, onStarknetScreen, accountPanel, reload, refresh = 0, onRefresh, startImport = false, onImportClosed,
}: {
  state: PublicState;
  selected: AccountView | null;
  view: ChainView;
  onView: (v: ChainView) => void;
  go: (name: "sol-send" | "sol-swap" | "settings" | "add") => void;
  onActivity?: () => void;
  onBridge?: (from?: string) => void;
  /** Starknet send, swap, or receive, used when the open token is on Starknet. */
  onStarknet?: (action: "send" | "swap" | "receive", token?: string) => void;
  onStarknetScreen?: (name: "send" | "swap" | "stake" | "receive" | "history" | "migrate" | "tokens" | "bridge") => void;
  accountPanel?: ComponentChildren;
  reload: (b?: boolean) => Promise<void>;
  /** Bumped on popup open, unlock, and after a relay, so a stale overview is fetched again. */
  refresh?: number;
  onRefresh?: () => void;
  /** Open on the move-a-wallet screen (the website's Protect button). */
  startImport?: boolean;
  onImportClosed?: () => void;
}) {
  const [overview, setOverview] = useState<SolanaOverview | null>(null);
  const [xlayer, setXlayer] = useState<XLayerOverview | null>(null);
  const [xlayerScreen, setXlayerScreen] = useState<"send" | "swap" | "receive" | "upgrade" | null>(null);
  const [activity, setActivity] = useState<SolanaActivity[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [preview, setPreview] = useState<SolanaPreview | null>(null);
  const [receiving, setReceiving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [tray, setTray] = useState(false);
  const [held, setHeld] = useState<{ id?: string; symbol: string; chain: "solana" | "starknet"; address: string; addressLabel: string; raw: string; decimals: number; balance: string; native?: boolean } | null>(null);
  const [closeErr, setCloseErr] = useState<string | null>(null);
  const [sendMint, setSendMint] = useState<string | null>(null);
  const [importing, setImporting] = useState(startImport);
  const [movingVault, setMovingVault] = useState(false);
  const imported = isImportedAccount(selected);
  /** A vault was just submitted from the move screen: look for it until it is on chain. */
  const [vaultSent, setVaultSent] = useState(false);
  const vaultOnChain = !!overview?.exists;
  useEffect(() => {
    if (!vaultSent || vaultOnChain) return;
    let tries = 0;
    const timer = setInterval(() => {
      if (++tries > 20) setVaultSent(false);
      else onRefresh?.();
    }, 3000);
    return () => clearInterval(timer);
  }, [vaultSent, vaultOnChain]);
  const closeImport = () => { setImporting(false); onImportClosed?.(); };
  const [chainRows, setChainRows] = useState<{ signature: string; title: string; detail: string; status: string }[]>([]);
  const [tokenSwap, setTokenSwap] = useState(false);
  const [aetherSwap, setAetherSwap] = useState(false);
  const [perks, setPerks] = useState(false);
  const [holder, setHolder] = useState<HolderCard | { error: string } | null>(null);
  const addresses = useSolanaAddresses(state.accounts, tray);
  const index = selected?.keyIndex ?? 0;
  useEffect(() => {
    let live = true;
    setRefreshing(true);
    if (!imported && selected?.id) {
      rpc<XLayerOverview>("xlayerOverview", { index, accountId: selected.id }).then((row) => { if (live) setXlayer(row); }).catch(() => { if (live) setXlayer({ chainId: 196, label: "X Layer", address: "", okb: "0", tokens: [], hidden: [], error: "Could not reach X Layer." }); });
    }
    rpc<SolanaOverview>("solanaOverview", { index, accountId: selected?.id ?? "" }).then((o) => {
      if (!live) return;
      if (o.unreadable) {
        setOverview((prev) => (prev?.exists ? prev : o));
        setErr(o.error ?? "Could not reach Solana. Try again.");
        return;
      }
      setOverview(o);
      if (o.error && !o.exists) setErr(o.error);
    }).catch((e) => { if (live) setErr(e instanceof Error ? e.message : String(e)); }).finally(() => { if (live) setRefreshing(false); });
    if (selected?.id) {
      rpc<SolanaActivity[]>("solanaActivity", { accountId: selected.id }).then((rows) => { if (live) setActivity(rows); }).catch(() => {});
      rpc<{ signature: string; title: string; detail: string; status: string }[]>("solanaHistory", { accountId: selected.id, index }).then((rows) => { if (live) setChainRows(rows); }).catch(() => {});
    }
    return () => { live = false; };
  }, [index, selected?.id, state.settings.solanaCluster, refresh]);
  useEffect(() => {
    if (view === "starknet") return;
    let live = true;
    rpc<HolderCard>("holderStatus").then((row) => { if (live) setHolder(row); }).catch(() => { if (live) setHolder({ error: HOLDER_COPY.unavailable }); });
    return () => { live = false; };
  }, [view, refresh]);
  useEffect(() => {
    const id = selected?.id;
    const waiting = activity.filter((row) => row.status === "pending").map((row) => row.signature);
    if (!id || waiting.length === 0) return;
    let live = true;
    const timer = setInterval(() => {
      rpc<SolanaActivity[]>("solanaActivity", { accountId: id }).then((rows) => {
        if (!live) return;
        const confirmed = rows.some((row) => waiting.includes(row.signature) && row.status === "confirmed");
        setActivity(rows);
        if (confirmed) onRefresh?.();
      }).catch(() => {});
    }, 2500);
    return () => { live = false; clearInterval(timer); };
  }, [activity, selected?.id]);

  const cluster = overview?.clusterLabel ?? "Mainnet";
  const extraStrong = mldsaHybridCreateAllowed(state.settings.mldsaHybridVaults, state.settings.solanaCluster);
  // Under the Devnet extra-strong flag, new vaults are pure ML-DSA only. Falcon create stays for legacy/mainnet.
  const create = async (scheme: "falcon" | "mldsa" = extraStrong ? "mldsa" : "falcon") => {
    setCreating(true);
    setErr(null);
    try { setPreview(await rpc("solanaCreate", { index, accountId: selected?.id ?? "", scheme })); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setCreating(false); }
  };
  const [reminder, setReminder] = useState<{ from: string; vault: string } | null>(null);
  useEffect(() => {
    const id = selected?.id;
    if (!id) { setReminder(null); return; }
    let live = true;
    rpc<{ from: string; vault: string } | null>("solanaProtectReminder", { accountId: id }).then((row) => { if (live) setReminder(row); }).catch(() => {});
    return () => { live = false; };
  }, [selected?.id, refresh, importing]);
  const solanaNetwork = clusterEntersMainnetUsd(solanaClusterOf(state.settings.solanaCluster)) ? "mainnet" : "testnet";
  const solanaPhase: ChainPhase = overview?.unreadable ? "error" : overview ? "ready" : err ? "error" : "loading";
  const portfolio = useHomePortfolio({
    account: selected,
    solanaNetwork,
    solanaPhase,
    lamports: overview?.sol ?? "0",
    tokens: overview?.tokens ?? [],
    refresh,
    filter: view,
    xlayer: imported ? null : { phase: !xlayer ? "loading" : xlayer.error && !xlayer.address ? "error" : "ready", okb: xlayer?.okb ?? "0", tokens: xlayer?.tokens ?? [] },
  });
  if (xlayerScreen === "send" && selected) return <XLayerSend index={index} accountId={selected.id} onBack={() => setXlayerScreen(null)} onRefresh={onRefresh} />;
  if (xlayerScreen === "swap" && selected) return <XLayerSwap index={index} accountId={selected.id} onBack={() => setXlayerScreen(null)} onRefresh={onRefresh} />;
  if (xlayerScreen === "receive" && xlayer?.address) return <XLayerReceive address={xlayer.address} onBack={() => setXlayerScreen(null)} />;
  if (XLAYER_PQ_UI_ENABLED && xlayerScreen === "upgrade" && selected) return <XLayerUpgrade index={index} accountId={selected.id} onBack={() => setXlayerScreen(null)} onRefresh={onRefresh} />;
  if (sendMint !== null) {
    return <SolanaSend index={index} accountId={selected?.id ?? ""} initialMint={sendMint} onBack={() => setSendMint(null)} onRefresh={onRefresh} />;
  }
  if (tokenSwap) {
    return <SolanaSwap index={index} accountId={selected?.id ?? ""} onBack={() => setTokenSwap(false)} onRefresh={onRefresh} />;
  }
  if (aetherSwap) {
    return <SolanaSwap index={index} accountId={selected?.id ?? ""} initialReceive={AETHER_MINT} onBack={() => setAetherSwap(false)} onRefresh={onRefresh} />;
  }
  if (perks) {
    return <HolderPerks holder={holder} onBack={() => setPerks(false)} onSwap={() => { setPerks(false); setAetherSwap(true); }} />;
  }
  if (receiving && overview?.address) {
    return <SolanaReceive address={overview.address} label={selected?.label ?? (imported ? "Imported wallet" : "Vault")} cluster={cluster} imported={imported} onBack={() => setReceiving(false)} />;
  }
  if (preview) {
    return (
      <TxPreview
        preview={preview}
        confirmLabel="Create vault"
        onBack={() => setPreview(null)}
        onDone={() => { setPreview(null); if (importing) setVaultSent(true); onRefresh?.(); }}
        onRefresh={onRefresh}
        onSend={() => rpc("solanaSend", { holdId: preview.holdId })}
      />
    );
  }
  // Funds can only move into a vault that exists, so a new wallet creates it here before any key is asked for.
  if (importing && overview?.exists) return <ImportSol index={index} accountId={selected?.id ?? ""} cluster={cluster} onBack={closeImport} />;
  if (importing) {
    const missing = !!overview && !overview.error && !overview.unreadable;
    return (
      <main>
        <Header title="Move a wallet" onBack={closeImport} />
        <section class="stack">
          {missing && !vaultSent ? (
            <>
              <h2 class="result__title">First, your vault</h2>
              <p class="lede">{extraStrong
                ? "Your funds move into a vault that needs the extra-strong signature. Create it once, then bring in your Phantom or Solflare wallet. You pay the vault rent; the relayer only pays the network fee."
                : "Your funds move into a vault that needs both of your vault keys. Create it once, then bring in your Phantom or Solflare wallet. The relayer pays the rent."}</p>
              <Err msg={err} />
              <Btn disabled={creating} onClick={create}>Create vault</Btn>
            </>
          ) : (
            <>
              <Err msg={err} />
              {err ? <Btn onClick={() => { setErr(null); onRefresh?.(); }}>Try again</Btn> : (
                <>
                  <p class="lede">{vaultSent ? "Creating your vault." : "Reading your vault."}</p>
                  <span class="spinner" aria-label={vaultSent ? "Creating your vault" : "Reading your vault"} />
                </>
              )}
            </>
          )}
        </section>
      </main>
    );
  }
  if (movingVault && selected) {
    return (
      <MoveImportedToVault
        accountId={selected.id}
        hasWords={state.hasWords !== false}
        vaultAccounts={state.accounts.filter((row) => !isImportedAccount(row)).map((row) => ({ id: row.id, label: row.label, keyIndex: row.keyIndex }))}
        onDone={() => { setMovingVault(false); onRefresh?.(); reload(); }}
        onBack={() => setMovingVault(false)}
      />
    );
  }
  if (held && overview) {
    const swap = canSwapToken(held.chain, held.symbol);
    const lines = held.chain === "solana"
      ? tokenActivity(activity, held.symbol).map((item) => ({
        key: item.signature,
        title: activityTitle(item.kind, item.amount),
        detail: `${item.status === "pending" ? "Pending" : item.status === "failed" ? "Failed" : "Confirmed"}${item.received ? ` · Received ${item.received}` : ""}${item.to ? ` · ${shortAddr(item.to)}` : ""}`,
        href: solscan(overview.clusterLabel, item.signature),
        link: "Solscan",
        symbols: recentTokenSymbols(item.kind, item.amount, item.symbol),
      }))
      : undefined;
    return (
      <TokenPage
        symbol={held.symbol}
        chain={held.chain}
        balance={held.balance}
        raw={held.raw}
        decimals={held.decimals}
        address={held.address}
        addressLabel={held.addressLabel}
        explorerHref={held.chain === "solana" ? solscanToken(overview.clusterLabel, held.address) : EXPLORER_CONTRACT + held.address}
        explorerName={held.chain === "solana" ? "Solscan" : "Voyager"}
        activity={lines}
        accountId={selected?.id}
        notice={closeErr}
        onBack={() => { setCloseErr(null); setHeld(null); }}
        onSend={() => {
          if (held.chain === "starknet") onStarknet?.("send", held.id ?? held.symbol);
          else setSendMint(held.symbol === "SOL" ? "SOL" : held.address);
        }}
        onSwap={swap ? () => { if (held.chain === "starknet") onStarknet?.("swap", held.symbol); else setTokenSwap(true); } : undefined}
        onBridge={bridgeFromSymbol(held.chain, held.symbol) ? () => onBridge?.(bridgeFromSymbol(held.chain, held.symbol)) : undefined}
        onReceive={() => { if (held.chain === "starknet") onStarknet?.("receive"); else setReceiving(true); }}
        onCloseAccount={!imported && canCloseTokenAccount({ chain: held.chain, mint: held.address, native: held.native, amount: BigInt(held.raw || "0") }) ? async () => {
          setCloseErr(null);
          try {
            const row = await rpc<SolanaPreview & { holdId: string }>("solanaCloseToken", { index, accountId: selected?.id ?? "", mint: held.address });
            if (!row?.lines || !row.signatures) throw new Error("The close could not be prepared.");
            setPreview(row);
          } catch (e) {
            setCloseErr(e instanceof Error ? e.message : String(e));
          }
        } : undefined}
      />
    );
  }
  const showSol = view !== "starknet" && view !== "xlayer";
  const solAmount = overview ? (overview.error || overview.unreadable ? "—" : solText(overview.sol)) : "";
  const openHolding = (asset: PortfolioAsset) => {
    if (asset.chain === "xlayer") { setXlayerScreen("send"); return; }
    if (asset.chain === "solana" && (!overview || overview.unreadable)) return;
    setHeld({
      id: asset.chain === "starknet" ? (asset.native ? asset.symbol : asset.address) : asset.symbol,
      symbol: asset.symbol,
      chain: asset.chain,
      address: asset.address,
      addressLabel: asset.chain === "solana" ? "Mint" : "Contract",
      raw: asset.raw,
      decimals: asset.decimals,
      balance: holdingText(asset),
      native: asset.native,
    });
  };
  const addr = view === "xlayer" ? xlayer?.address : view === "starknet" && selected ? padAddress(selected.address) : overview?.address;
  const vaultMissing = !imported && showSol && !!overview && !overview.exists && !overview.error && !overview.unreadable;
  const vaultReady = !imported && !!overview?.exists;
  const heroLights: Lights = imported ? "none" : view === "starknet" ? (selected ? lightsOf(selected) : "none") : vaultReady ? "two" : "none";
  const vaultChip = imported ? (
    <span class="chip chip--none" title={NOT_POST_QUANTUM}><LightBars lights="none" />{NOT_POST_QUANTUM}</span>
  ) : overview && !overview.unreadable ? (
    <span class={`chip chip--${vaultReady ? "two" : "none"}`} title={vaultReady ? "Ed25519 + Falcon-512 vault" : "No vault yet"}><LightBars lights={vaultReady ? "two" : "none"} />{vaultReady ? "Quantum-safe" : "Not protected"}</span>
  ) : null;
  const starknetCanMove = !!selected && selected.status !== "undeployed" && !selected.emergency && !selected.cannotSign;
  const starknetTileCount = selected
    ? (starknetCanMove ? 3 + (IS_MAINNET ? 1 : 0) : 0) + 1 + (selected.status !== "undeployed" ? 1 : 0)
    : 0;
  return (
    <main class="home solana-home">
      <header class="topbar">
        {selected ? (
          <button class="acct-pill" aria-haspopup="dialog" aria-expanded={tray} onClick={() => setTray(true)}>
            <SkyDot seed={selected.solanaAddress || selected.address} />
            <span class="acct-pill__name">{selected.label}</span>
            <Icon name="chevron" size={14} />
          </button>
        ) : <Brand />}
        <div class="hdr-right">
          <button class="icon-btn icon-btn--round" title="Refresh" aria-label="Refresh" disabled={refreshing} onClick={() => onRefresh?.()}>{refreshing ? <span class="spinner spinner--xs" aria-hidden="true" /> : <Icon name="rotate" />}</button>
          <button class="icon-btn icon-btn--round" title="Settings" aria-label="Settings" onClick={() => go("settings")}><Icon name="settings" /></button>
          <button class="icon-btn icon-btn--round" title="Lock" aria-label="Lock" onClick={async () => { await rpc("lock"); reload(false); }}><Icon name="lock" /></button>
        </div>
      </header>
      {tray && selected && (
        <div class="tray" onClick={() => setTray(false)}>
          <div class="tray__sheet" role="dialog" aria-modal="true" aria-label="Accounts" onClick={(e) => e.stopPropagation()}>
            <div class="tray__head">
              <h2>Accounts</h2>
              <button class="icon-btn" aria-label="Close" onClick={() => setTray(false)}><Icon name="x" /></button>
            </div>
            <ul class="tray__list">
              {state.accounts.map((a) => {
                const solana = a.solanaAddress || addresses[a.id] || (a.id === selected.id ? overview?.address : "") || "";
                return (
                <li key={a.id}>
                  <button class={`acct-row${a.id === selected.id ? " is-on" : ""}`} aria-current={a.id === selected.id || undefined} onClick={async () => {
                    setTray(false);
                    if (a.id !== selected.id) { await rpc("select", { id: a.id }); reload(); }
                  }}>
                    <SkyDot seed={a.solanaAddress || a.address} size={32} />
                    <span class="acct-row__name">{a.label}<small>
                      {isImportedAccount(a) ? <>Solana <code>{shortAddr(solana)}</code> · {NOT_POST_QUANTUM}</> : <>
                      {solana ? <>Solana <code>{shortAddr(solana)}</code> · </> : null}
                      Starknet <code>{shortAddr(a.address)}</code>
                      </>}
                    </small></span>
                    {a.id === selected.id && <Icon name="check" size={16} />}
                  </button>
                </li>
                );
              })}
            </ul>
            <Btn kind="ghost" icon="plus" onClick={() => { setTray(false); go("add"); }}>Add account</Btn>
          </div>
        </div>
      )}
      <PortfolioHero
        seed={overview?.address || selected?.address || "solana"}
        totals={portfolio.totals}
        filter={imported ? "solana" : view}
        onFilter={onView}
        solanaOnly={imported}
        lights={heroLights}
        status={view === "starknet" ? (selected ? <StatusChip a={selected} compact /> : null) : vaultChip}
        caption={imported ? importedCaption(portfolio.totals) : totalCaption(portfolio.totals)}
        testnetHero={solanaNetwork === "testnet" ? { amount: solAmount || "—", unit: "SOL", label: `${cluster} · testnet` } : null}
        address={addr ? (
          <span class="sky__addr">
            <a href={view === "xlayer" ? xlayerExplorerAddress(addr) : view === "starknet" ? EXPLORER_CONTRACT + addr : solscanAccount(cluster, addr)} target="_blank" rel="noreferrer" title="Open in explorer"><code>{shortAddr(addr)}</code></a>
            <Copy text={addr} bare />
          </span>
        ) : null}
      />
      {view === "xlayer" && xlayer && (
        <nav class="tiles tiles--4" aria-label="X Layer actions">
          <button type="button" class="tile tile--primary" onClick={() => setXlayerScreen("send")}>
            <span class="tile__icon"><Icon name="send" size={20} /></span>
            <span class="tile__text"><span class="tile__label">Send</span></span>
          </button>
          <button type="button" class="tile" onClick={() => setXlayerScreen("receive")}>
            <span class="tile__icon"><Icon name="receive" size={20} /></span>
            <span class="tile__text"><span class="tile__label">Receive</span></span>
          </button>
          <button type="button" class="tile" onClick={() => setXlayerScreen("swap")}>
            <span class="tile__icon"><Icon name="swap" size={20} /></span>
            <span class="tile__text"><span class="tile__label">Swap</span></span>
          </button>
          <button type="button" class="tile" onClick={() => onActivity?.()}>
            <span class="tile__icon"><Icon name="history" size={20} /></span>
            <span class="tile__text"><span class="tile__label">Activity</span></span>
          </button>
        </nav>
      )}
      {view === "xlayer" && xlayer?.hidden?.length ? <p class="muted small">Hidden · unverified ({xlayer.hidden.length}). Often spam. Not counted in the total.</p> : null}
      {XLAYER_PQ_UI_ENABLED && view === "xlayer" && xlayer?.pq?.active && (
        <p class="muted small"><span class="badge">Post-quantum</span> This account authorizes calls with ML-DSA-65. Network fees are paid in OKB.</p>
      )}
      {XLAYER_PQ_UI_ENABLED && view === "xlayer" && xlayer && !xlayer.pq?.active && (
        <section class="stack">
          <p class="muted small">This X Layer account uses its usual key. Network fees are paid in OKB.</p>
          <Btn kind="ghost" onClick={() => setXlayerScreen("upgrade")}>Upgrade to post-quantum</Btn>
        </section>
      )}
      {!XLAYER_PQ_UI_ENABLED && view === "xlayer" && xlayer && (
        <p class="muted small">Network fees are paid in OKB.</p>
      )}
      {showSol && overview && (
        <nav class="tiles tiles--5" aria-label="Actions">
          <button type="button" class="tile tile--primary" onClick={() => go("sol-send")}>
            <span class="tile__icon"><Icon name="send" size={20} /></span>
            <span class="tile__text"><span class="tile__label">Send</span></span>
          </button>
          <button type="button" class="tile" onClick={() => setReceiving(true)}>
            <span class="tile__icon"><Icon name="receive" size={20} /></span>
            <span class="tile__text"><span class="tile__label">Receive</span></span>
          </button>
          <button type="button" class="tile" onClick={() => go("sol-swap")}>
            <span class="tile__icon"><Icon name="swap" size={20} /></span>
            <span class="tile__text"><span class="tile__label">Swap</span></span>
          </button>
          <button type="button" class="tile" onClick={() => onBridge?.("sol-sol")}>
            <span class="tile__icon"><Icon name="bridge" size={20} /></span>
            <span class="tile__text"><span class="tile__label">Bridge</span></span>
          </button>
          <button type="button" class="tile" onClick={() => onActivity?.()}>
            <span class="tile__icon"><Icon name="history" size={20} /></span>
            <span class="tile__text"><span class="tile__label">Activity</span></span>
          </button>
        </nav>
      )}
      {imported && showSol && (
        <section class="next" aria-label="Imported account">
          <p class="notice"><Icon name="alert" size={16} /><span>{NOT_POST_QUANTUM} This account pays its own Solana fees.</span></p>
          <Btn onClick={() => setMovingVault(true)}>Move to a post-quantum vault</Btn>
        </section>
      )}
      {vaultMissing && (
        <section class="next setup" aria-label="Quantum protection">
          <div class="setup__head">
            <div>
              <strong>Turn on quantum protection</strong>
              <p>Your Solana money goes into a vault that needs both your keys to move. Set it up once; you see the cost before you confirm.</p>
            </div>
            <DiscPair lights="two" class="setup__art" />
          </div>
          <Btn disabled={creating} onClick={() => create()}>Create vault</Btn>
          <More summary="How does this work?">
            <p class="small muted">{extraStrong
              ? "Extra-strong signatures (test network) create a vault that needs only that signature to move funds. You pay the network rent up front; it comes back if you close the vault. The relayer only pays the network fee."
              : "Creating the vault asks the relayer to pay the rent. Both of your vault keys are required before anything can leave it."}</p>
            <p class="small muted">{extraStrong
              ? "Turn the setting off, or switch networks, to create a legacy vault instead."
              : "New vaults use Falcon-512."}</p>
          </More>
        </section>
      )}
      {showSol && reminder && !imported && (
        <section class="next" aria-label="Unprotected wallet">
          <p class="notice"><Icon name="alert" size={16} /><span>An imported wallet{reminder.from ? <> (<code>{shortAddr(reminder.from)}</code>)</> : null} is still an ordinary key, not protected yet.</span></p>
          <Btn onClick={() => setImporting(true)}>Protect with post-quantum</Btn>
          <Btn kind="ghost" onClick={async () => { await rpc("solanaProtectDismiss", { accountId: selected?.id ?? "" }); setReminder(null); }}>Dismiss</Btn>
        </section>
      )}
      {view === "starknet" && selected && (
        <nav class={`tiles tiles--${starknetTileCount}`} aria-label="Starknet actions">
          {starknetCanMove && (
            <button type="button" class="tile tile--primary" onClick={() => onStarknetScreen?.("send")}>
              <span class="tile__icon"><Icon name="send" size={20} /></span>
              <span class="tile__text"><span class="tile__label">Send</span></span>
            </button>
          )}
          {starknetCanMove && (
            <button type="button" class="tile" onClick={() => onStarknetScreen?.("swap")}>
              <span class="tile__icon"><Icon name="swap" size={20} /></span>
              <span class="tile__text"><span class="tile__label">Swap</span></span>
            </button>
          )}
          {starknetCanMove && (
            <button type="button" class="tile" onClick={() => onBridge?.("sn-usdc")}>
              <span class="tile__icon"><Icon name="bridge" size={20} /></span>
              <span class="tile__text"><span class="tile__label">Bridge</span></span>
            </button>
          )}
          {IS_MAINNET && starknetCanMove && (
            <button type="button" class="tile" onClick={() => onStarknetScreen?.("stake")}>
              <span class="tile__icon"><Icon name="stake" size={20} /></span>
              <span class="tile__text"><span class="tile__label">Stake</span></span>
            </button>
          )}
          <button type="button" class="tile" onClick={() => onStarknetScreen?.("receive")}>
            <span class="tile__icon"><Icon name="receive" size={20} /></span>
            <span class="tile__text"><span class="tile__label">Receive</span></span>
          </button>
          {selected.status !== "undeployed" && (
            <button type="button" class="tile" onClick={() => onActivity?.()}>
              <span class="tile__icon"><Icon name="history" size={20} /></span>
              <span class="tile__text"><span class="tile__label">Activity</span></span>
            </button>
          )}
        </nav>
      )}
      {view === "starknet" && accountPanel}
      <h2 class="list-title">Your coins</h2>
      <ul class="assets" aria-label="Assets">
        {(view !== "starknet" && portfolio.totals.solana.phase === "loading") && <PendingRow label="Solana" kind="loading" />}
        {(view !== "starknet" && portfolio.totals.solana.phase === "error") && <PendingRow label="Solana" kind="error" />}
        {(view !== "solana" && portfolio.totals.starknet.phase === "loading") && <PendingRow label="Starknet" kind="loading" />}
        {(view !== "solana" && portfolio.totals.starknet.phase === "error") && <PendingRow label="Starknet" kind="error" />}
        {portfolio.assets.map((asset) => (
          <AssetLine
            key={asset.id}
            symbol={asset.symbol}
            note={assetNote(asset, cluster, solanaNetwork === "testnet")}
            amount={holdingText(asset)}
            usd={asset.usd != null && asset.usd > 0 ? fmtUsd(asset.usd) : asset.chain === "solana" ? holdingUsdLabel(asset, portfolio.totals.solana) : null}
            chain={asset.chain === "solana" ? "chainSolana" : asset.chain === "xlayer" ? "chainXLayer" : "chainStarknet"}
            chainLabel={asset.chain === "solana" ? "Solana" : asset.chain === "xlayer" ? "X Layer" : "Starknet"}
            onOpen={() => openHolding(asset)}
          />
        ))}
        {view !== "solana" && selected && selected.status !== "undeployed" && (
          <li class="assets__foot"><button type="button" class="assets__manage" onClick={() => onStarknetScreen?.("tokens")}>Manage tokens<Icon name="chevron" size={14} /></button></li>
        )}
      </ul>
      {/* In the combined view the Starknet account card waits below the coins, so the first screen stays: balance, four actions, coins. */}
      {view === "all" && accountPanel}
      {showSol && overview && (
        <section class={`holder-card${holder && "actionsFree" in holder && holder.actionsFree ? " holder-card--free" : ""}`} aria-label={HOLDER_COPY.symbol}>
          <div class="holder-card__top">
            <b class="holder-card__balance">{holder && "balance" in holder && /^[0-9]+$/.test(holder.balance) ? `${formatRaw(BigInt(holder.balance))} ${HOLDER_COPY.symbol}` : HOLDER_COPY.symbol}</b>
            {holder && "tierShort" in holder && <span class="holder-card__tier">{holder.tierShort}</span>}
          </div>
          {holder && "error" in holder && holder.error && <p>{holder.error}</p>}
          {holder && "actionsFree" in holder && holder.actionsFree && <p>{freeStatusLine()}</p>}
          {holder && "statusLine" in holder && !("actionsFree" in holder && holder.actionsFree) && <p>{holder.statusLine}</p>}
          {holder && "nextLine" in holder && holder.nextLine && holder.nextLine !== ("statusLine" in holder ? holder.statusLine : "") && <p>{holder.nextLine}</p>}
          {holder && "remainingLine" in holder && holder.remainingLine && <p>{holder.remainingLine}</p>}
          <div class="holder-card__actions">
            <Btn kind="ghost" onClick={() => setPerks(true)}>{HOLDER_COPY.perksTitle}</Btn>
            <Btn onClick={() => setAetherSwap(true)}>{HOLDER_COPY.swapInto}</Btn>
          </div>
        </section>
      )}
      {view === "starknet" && selected && selected.status !== "undeployed" && <RecentActivity account={selected} onAll={() => onActivity?.()} />}
      {showSol && overview && (
        <section aria-label="Recent activity">
          <h2 class="list-title">Recent activity</h2>
          {activity.length === 0 && chainRows.length === 0 ? (
            <div class="empty empty--inline">
              <GlassArt name="empty" class="empty__art" />
              <p>Nothing yet. Money you send, receive or swap shows up here.</p>
            </div>
          ) : (
            <ul class="assets">
              {activity.slice(0, 5).map((item) => {
                const symbols = recentTokenSymbols(item.kind, item.amount, item.symbol);
                return (
                  <li class="asset" key={item.signature}>
                    <TokenArt symbols={symbols} size={symbols.length > 1 ? 28 : 36} />
                    <span class="asset__name">
                      <span>{activityTitle(item.kind, item.amount)}</span>
                      <small>{item.status === "pending" ? "Pending" : item.status === "failed" ? "Failed" : "Confirmed"}{item.received ? ` · Received ${item.received}` : ""}{item.to ? ` · ${shortAddr(item.to)}` : ""}</small>
                    </span>
                    <span class="asset__value"><a class="link" href={solscan(overview.clusterLabel, item.signature)} target="_blank" rel="noreferrer">Explorer</a></span>
                  </li>
                );
              })}
              {chainRows.filter((row) => !activity.some((item) => item.signature === row.signature)).slice(0, 8).map((row) => (
                <li class="asset" key={row.signature}>
                  <span class="asset__name"><span>{row.title}</span><small>{row.status === "confirmed" ? "Confirmed" : row.status === "failed" ? "Failed" : row.status} · {row.detail}</small></span>
                  <span class="asset__value"><a class="link" href={solscan(overview.clusterLabel, row.signature)} target="_blank" rel="noreferrer">Explorer</a></span>
                </li>
              ))}
            </ul>
          )}
          {overview.tokens.some((row) => row.decimals === 0) && (
            <div>
              <span class="label">NFTs</span>
              <ul class="assets">
                {overview.tokens.filter((row) => row.decimals === 0).map((row) => (
                  <li class="asset" key={row.mint}><span class="asset__name">{row.symbol}<small>{shortAddr(row.mint)}</small></span></li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
      {showSol && overview && (
        <section class="set-section" aria-label="More">
          <h2>More</h2>
          <div class="set-list">
            {!imported && (
            <button type="button" class="set-row" onClick={() => setImporting(true)}>
              <span class="set-row__icon"><Icon name="receive" /></span>
              <span class="set-row__text"><strong>Move from Phantom or Solflare</strong><small>Bring a wallet you already have into your vault</small></span>
              <span class="set-row__chev"><Icon name="chevronRight" size={16} /></span>
            </button>
            )}
            <button type="button" class="set-row" onClick={() => go("settings")}>
              <span class="set-row__icon"><Icon name="settings" /></span>
              <span class="set-row__text"><strong>Networks and settings</strong><small>Test networks, Vector, auto-lock, recovery words</small></span>
              <span class="set-row__chev"><Icon name="chevronRight" size={16} /></span>
            </button>
          </div>
        </section>
      )}
      {overview?.error && overview.error !== "locked" && <div class="warn small">{friendlyError(overview.error).text}</div>}
      <Err msg={err} />
    </main>
  );
}

const HIDDEN_LINES = new Set(["Action", "Amount", "You pay", "To"]);

/** Rows a beginner does not need to decide; still one tap away under Details. */
const TECH_LINES = new Set(["Scheme", "Signatures", "Nonce", "Program", "Accounts"]);

export function TxPreview({ preview, onSend, onBack, onDone, onRefresh, confirmLabel = "Confirm" }: { preview: SolanaPreview; onSend: () => Promise<string>; onBack: () => void; onDone?: () => void; onRefresh?: () => void; confirmLabel?: string }) {
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [status, setStatus] = useState<"pending" | "confirmed" | "failed" | null>(null);
  const [strike, setStrike] = useState(0);
  const [signing, setSigning] = useState(false);
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;
  const amount = preview.lines.find((line) => line.label === "Amount" || line.label === "You pay");
  const to = preview.lines.find((line) => line.label === "To");
  const rest = preview.lines.filter((line) => !HIDDEN_LINES.has(line.label));
  const swap = preview.lines.some((line) => line.label === "You receive");
  const creating = preview.lines.some((line) => /Create the vault/i.test(line.value));
  const actionLine = preview.lines.find((line) => line.label === "Action")?.value;
  const imported = !!preview.imported;
  const unsigned = preview.signatures.length === 0;
  const summary = creating ? (actionLine || "Create the vault") : swap ? (imported ? "Swap from this account" : "Swap through the vault") : (actionLine || (imported ? "Send from this account" : "Send SOL from the vault"));
  useEffect(() => {
    if (!done) { setStatus(null); return; }
    let live = true;
    let tries = 0;
    let told = false;
    const tick = async () => {
      try {
        const row = await rpc<{ status: "pending" | "confirmed" | "failed" }>("solanaStatus", { signature: done });
        if (!live) return;
        setStatus(row.status);
        if (row.status === "confirmed" && !told) { told = true; refreshRef.current?.(); }
        if (row.status !== "pending") return;
      } catch {
        if (live) setStatus("pending");
      }
      if (live && ++tries < 30) setTimeout(tick, 2000);
    };
    setStatus("pending");
    void tick();
    return () => { live = false; };
  }, [done]);
  const sim = preview.simulation ?? "";
  const simKind = sim.startsWith("Simulation succeeded") ? "ok" : sim.startsWith("Simulation:") ? "bad" : "unknown";
  const simFriendly = sim ? friendlyError(sim) : null;
  const simText = simKind === "ok" ? "Simulation succeeded" : simFriendly?.text || "This cannot be sent yet.";
  const reject = () => { if (preview.holdId) rpc("solanaDrop", { holdId: preview.holdId }); onBack(); };
  const finish = () => (onDone ?? onBack)();
  const art = bundledSymbolsIn(preview.lines.map((line) => line.value).join(" "));
  if (done) {
    const failed = status === "failed";
    const title = failed ? "Failed" : status === "confirmed" ? "Confirmed" : "Submitted";
    const venue = preview.lines.find((line) => line.label === "Venue")?.value;
    return (
      <main>
        <Header title="Sent" onBack={finish} />
        <section class="result">
          <span class={`result__icon${failed ? " result__icon--bad" : status === "confirmed" ? "" : " result__icon--wait"}`}><Icon name={failed ? "alert" : "check"} size={28} /></span>
          <h2 class="result__title">{title}</h2>
          <TokenArt symbols={art} size={28} />
          <p class={`tx-state${failed ? " tx-state--bad" : ""}`} role="status">
            {status === "confirmed" ? <><Icon name="check" size={14} />Confirmed on Solana</>
              : failed ? <><Icon name="alert" size={14} />The network rejected this transaction. {imported ? "This account did not change." : "The vault did not change."}</>
                : <><span class="spinner spinner--xs" aria-hidden="true" />Waiting for the network.</>}
          </p>
          {venue && <p class="muted small">Venue · {venue}</p>}
          <span class="addr-cell"><code title={done}>{shortAddr(done)}</code><Copy text={done} bare what="signature" /></span>
          <a class="btn ghost" href={solscan(preview.cluster, done)} target="_blank" rel="noreferrer">View on Solscan<Icon name="external" size={14} /></a>
          <Btn onClick={finish}>Done</Btn>
        </section>
      </main>
    );
  }
  return (
    <main class="review-screen">
      <Header title="Review" onBack={reject} right={<span class="preview__cluster">Solana {preview.cluster}</span>} />
      {amount && (
        <div class="summary summary--small">
          {art.length > 0 && <span class="summary__token"><TokenArt symbols={art} size={28} /></span>}
          <b class="summary__amount num">−{amount.value.replace(/^-/, "")}</b>
          <span class="summary__usd">{summary}</span>
        </div>
      )}
      {!amount && <div class="summary summary--small">{art.length > 0 && <span class="summary__token"><TokenArt symbols={art} size={28} /></span>}<span class="summary__usd">{summary}</span></div>}
      <div class={`sim sim--${simKind}`}>
        <Icon name={simKind === "ok" ? "simOk" : simKind === "bad" ? "simFailed" : "simUnknown"} size={16} />
        <span>
          {simText}
          {simKind === "bad" && simFriendly?.details && <ErrDetails raw={simFriendly.details} />}
        </span>
      </div>
      {preview.signPreview && (
        <SolanaSignCard
          preview={preview.signPreview}
          loading={false}
          swapFee={preview.lines.find((line) => line.label.startsWith("Aetherbase fee"))}
        />
      )}
      {preview.actionsFree && (
        <p class="notice" role="status"><Icon name="info" size={16} /><span>{freeStatusLine()} {preview.relayer ? HOLDER_COPY.relayerPays : HOLDER_COPY.chainFee}</span></p>
      )}
      {preview.actionsFree === false && preview.supplyKnown === false && (
        <p class="notice" role="status"><Icon name="info" size={16} /><span>{HOLDER_COPY.supplyFallback}</span></p>
      )}
      {unsigned ? <p class="muted small">This needs no signature from you. The members already approved it, or it can no longer run.</p> : (
        <div class="sign-stage">
          <Lattice class="lattice--sign" auto={false} hint={false} strike={strike}>
            <SigChips first="Your key" second={!imported && preview.signatures.length > 1 ? "Quantum key" : null} />
          </Lattice>
        </div>
      )}
      <section class="preview">
        {to && <div class="preview__row"><span>To</span><b><code title={to.value}>{shortAddr(to.value)}</code></b></div>}
        <div class="preview__row"><span>{imported ? "From" : "From vault"}</span><b><code title={preview.address}>{shortAddr(preview.address)}</code></b></div>
        {imported && <div class="preview__row"><span>Scheme</span><b>{NOT_POST_QUANTUM}</b></div>}
        {rest.filter((line) => !TECH_LINES.has(line.label)).map((line) => (
          <div class="preview__row" key={line.label}><span>{line.label}</span><b>{line.value}</b></div>
        ))}
      </section>
      <More summary="Details">
        <section class="preview">
          <div class="preview__row"><span>Fee payer</span><b>{preview.feePayer}</b></div>
          {preview.nonce && <div class="preview__row"><span>Nonce</span><b>{preview.nonce}</b></div>}
          {rest.filter((line) => TECH_LINES.has(line.label)).map((line) => (
            <div class="preview__row" key={line.label}><span>{line.label}</span><b>{line.value}</b></div>
          ))}
          <div class="preview__sigs">
            {preview.signatures.map((name) => <span key={name}>{name}</span>)}
          </div>
        </section>
      </More>
      <Err msg={err} />
      <div class="preview-actions">
        <Btn kind="ghost" onClick={reject} disabled={signing}>Reject</Btn>
        <Btn disabled={!preview.holdId || signing} onClick={async () => {
          setErr(null);
          setSigning(true);
          setStrike((n) => n + 1);
          try { setDone(await onSend()); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setSigning(false); }
        }}>{signing ? (unsigned ? "Sending…" : "Signing…") : <>{confirmLabel}<small>{unsigned ? "No signature needed" : preview.signatures.length > 1 ? "Signs with both of your keys" : "Signs with your usual key"}</small></>}</Btn>
      </div>
    </main>
  );
}

function FieldError({ msg }: { msg: string | null }) {
  if (!msg) return null;
  const f = friendlyError(msg);
  return <p class="field-error" role="alert"><Icon name="alert" size={14} /><span>{f.text}{f.details && <ErrDetails raw={f.details} />}</span></p>;
}

export function SolanaSend({ index, accountId = "", onBack, onRefresh, initialMint = "SOL" }: { index: number; accountId?: string; onBack: () => void; onRefresh?: () => void; initialMint?: string }) {
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [mint, setMint] = useState(initialMint);
  const [usd, setUsd] = useState(false);
  const [overview, setOverview] = useState<SolanaOverview | null>(null);
  const [preview, setPreview] = useState<SolanaPreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [prices, setPrices] = useState<Record<string, number>>({});
  const [recents, setRecents] = useState<{ address: string }[]>([]);
  const [check, setCheck] = useState<RecipientCheck | null>(null);
  const [resolved, setResolved] = useState<string | null>(null);
  const [domainMissing, setDomainMissing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [lookupErr, setLookupErr] = useState<string | null>(null);
  const [pasteHint, setPasteHint] = useState<string | null>(null);
  const [ask, setAsk] = useState(0);
  const [pinMax, setPinMax] = useState(false);
  useEffect(() => {
    let live = true;
    rpc<SolanaOverview>("solanaOverview", { index, accountId }).then((o) => { if (live) setOverview(o); }).catch(() => {});
    rpc<{ address: string }[]>("solanaRecents", { accountId }).then((rows) => { if (live) setRecents(rows); }).catch(() => {});
    return () => { live = false; };
  }, [index, accountId]);
  const assets = [
    { mint: "SOL", symbol: "SOL", amount: overview?.sol ?? "0", decimals: 9 },
    ...(overview?.tokens ?? []),
  ];
  const selected = assets.find((row) => row.mint === mint) ?? assets[0]!;
  const priceMint = selected.mint === "SOL" ? WSOL : selected.mint;
  const price = prices[priceMint];
  useEffect(() => {
    const mints = [WSOL, ...assets.filter((row) => row.mint !== "SOL").map((row) => row.mint)];
    rpc<Record<string, number>>("solanaPrices", { mints }).then(setPrices).catch(() => {});
  }, [overview?.tokens.map((row) => row.mint).join("|") ?? ""]);
  useEffect(() => {
    const parsed = classifyRecipient(to);
    setCheck(null);
    setResolved(null);
    setDomainMissing(false);
    setLookupErr(null);
    if (parsed.kind !== "address" && parsed.kind !== "domain") { setChecking(false); return; }
    let live = true;
    setChecking(true);
    const timer = setTimeout(async () => {
      try {
        let address = parsed.kind === "address" ? parsed.address : "";
        if (parsed.kind === "domain") {
          const row = await rpc<{ address: string; domain: string }>("solanaResolve", { name: to.trim() });
          address = row.address;
          if (live) setResolved(address);
        }
        const row = await rpc<RecipientCheck>("solanaInspect", { address, mint: selected.mint === "SOL" ? "" : selected.mint });
        if (live) setCheck(row);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        if (!live) return;
        if (/not registered/i.test(message)) setDomainMissing(true);
        else setLookupErr(message);
      } finally {
        if (live) setChecking(false);
      }
    }, 300);
    return () => { live = false; clearTimeout(timer); };
  }, [to, selected.mint, ask]);
  if (preview) {
    return <TxPreview preview={preview} onBack={() => setPreview(null)} onDone={() => { onRefresh?.(); onBack(); }} onRefresh={onRefresh} onSend={() => rpc("solanaSend", { holdId: preview.holdId })} />;
  }
  const sendingSol = selected.mint === "SOL";
  const cap = sendingSol ? BigInt(overview?.sol || "0") : BigInt(selected.amount || "0");
  const raw = pinMax ? cap : usd ? (price ? usdToRaw(amount, selected.decimals, price, cap) : null) : parseDecimal(amount, selected.decimals);
  const amountInvalid = amount.trim() !== "" && (usd ? parseDecimal(amount, 2) : parseDecimal(amount, selected.decimals)) == null;
  const spendable = cap;
  const gate = sendGate({
    raw: to,
    resolved,
    domainMissing,
    self: overview?.address ?? "",
    check,
    recents: recents.map((row) => row.address),
    amount: overview ? raw : null,
    amountInvalid,
    spendable,
    symbol: selected.symbol,
    sol: sendingSol,
    decimals: usd ? 2 : selected.decimals,
  });
  const parsed = classifyRecipient(to);
  const needsCheck = parsed.kind === "address" || parsed.kind === "domain";
  const missing = overview?.exists === false && !overview.error;
  const balance = overview ? formatToken(BigInt(selected.amount || "0"), selected.decimals) : null;
  const balanceUsd = overview && price ? usdText(BigInt(selected.amount || "0"), selected.decimals, price) : null;
  const equivalent = raw != null && price ? (usd ? `≈ ${formatToken(raw, selected.decimals)} ${selected.symbol}` : usdText(raw, selected.decimals, price)) : null;
  const reviewDisabled = missing || !overview || !amount.trim() || !gate.address || !!gate.block || checking || !!lookupErr || (usd && !price);
  const max = () => {
    if (!overview) return;
    setPinMax(true);
    if (usd && price) setAmount(maxUsdText(spendable, selected.decimals, price));
    else setAmount(formatToken(spendable, selected.decimals, selected.decimals));
  };
  const toggleUsd = () => {
    if (!price) return;
    if (pinMax) {
      setUsd(!usd);
      setAmount(!usd ? maxUsdText(spendable, selected.decimals, price) : formatToken(spendable, selected.decimals, selected.decimals));
      return;
    }
    if (!usd) {
      const token = parseDecimal(amount, selected.decimals);
      setAmount(token != null && token > 0n ? (Number(token) / 10 ** selected.decimals * price).toFixed(2) : "");
      setUsd(true);
    } else {
      const token = usdToRaw(amount, selected.decimals, price, spendable);
      setAmount(token != null && token > 0n ? formatToken(token, selected.decimals, selected.decimals) : "");
      setUsd(false);
    }
  };
  const create = async () => {
    setCreating(true); setErr(null);
    try { setPreview(await rpc("solanaCreate", { index, accountId })); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setCreating(false); }
  };
  const paste = async () => {
    try {
      setTo((await navigator.clipboard.readText()).trim());
      setPasteHint(null);
    } catch {
      setPasteHint("Paste with Ctrl+V");
    }
  };
  // No vault yet: one step on screen, not a form that cannot be used.
  if (missing) {
    return (
      <main>
        <Header title={sendingSol ? "Send SOL" : `Send ${selected.symbol}`} onBack={onBack} />
        <div class="setup__head setup__head--center">
          <DiscPair lights="none" class="empty__art" />
          <h1 class="display">Turn on protection<em>first.</em></h1>
          <p class="muted">Sending happens from your vault, and it is not set up yet. It takes one step, and you see the cost before you confirm.</p>
        </div>
        <Err msg={err} />
        <Btn disabled={creating} onClick={create}>Create vault</Btn>
      </main>
    );
  }
  if (overview?.error === "locked") {
    return (
      <main>
        <Header title={sendingSol ? "Send SOL" : `Send ${selected.symbol}`} onBack={onBack} />
        <Err msg="locked" />
      </main>
    );
  }
  return (
    <main>
      <Header title={sendingSol ? "Send SOL" : `Send ${selected.symbol}`} onBack={onBack} />
      {overview && <p class="muted small">{overview.imported ? `${NOT_POST_QUANTUM} This account pays its own network fee.` : "Your money leaves only when both of your keys sign, so a stolen everyday key alone cannot move it."}</p>}
      {missing && <p class="notice" role="status"><Icon name="info" size={16} /><span>This vault is not on chain yet. Create it first.</span></p>}
      {!overview ? (
        <div class="sol-picks" aria-hidden="true">
          <span class="chip-opt"><Skeleton w="4.2rem" /></span>
          <span class="chip-opt"><Skeleton w="4.2rem" /></span>
        </div>
      ) : assets.length > 1 && (
        <div class="sol-picks" role="listbox" aria-label="Token">
          {assets.map((row) => {
            const rowPrice = prices[row.mint === "SOL" ? WSOL : row.mint];
            const rowUsd = rowPrice ? usdText(BigInt(row.amount || "0"), row.decimals, rowPrice) : null;
            return (
              <button type="button" key={row.mint} class={`chip-opt${row.mint === selected.mint ? " is-on" : ""}`} aria-pressed={row.mint === selected.mint} onClick={() => { setPinMax(false); setMint(row.mint); setAmount(""); }}>
                <span class="chip-sym"><TokenLogo t={{ symbol: row.symbol }} size={18} />{row.symbol}</span>
                <small>{formatToken(BigInt(row.amount || "0"), row.decimals)}{rowUsd ? ` · ${rowUsd}` : ""}</small>
              </button>
            );
          })}
        </div>
      )}
      <div class="sol-amount">
        <div class="sol-amount__top">
          <span class="label">Amount</span>
          <span>
            {price ? <button type="button" class="btn btn--ghost" onClick={toggleUsd}>{usd ? selected.symbol : "USD"}</button> : null}
            <button type="button" class="btn btn--ghost" onClick={max}>Max</button>
          </span>
        </div>
        <input id="sol-amt" inputMode="decimal" value={amount} onInput={(e) => { setPinMax(false); setAmount((e.target as HTMLInputElement).value); }} placeholder="0" />
        <span class="muted small">Balance: {balance == null ? <Skeleton w="6ch" /> : <>{balance} {selected.symbol}{balanceUsd ? ` · ${balanceUsd}` : ""}</>}{equivalent ? ` · this amount ${equivalent}` : ""}</span>
      </div>
      <label class="label" for="sol-to">To</label>
      <div class="addr-line">
        <input id="sol-to" class={`field input--mono${gate.block ? " input--bad" : ""}`} value={to} onInput={(e) => setTo((e.target as HTMLInputElement).value)} placeholder="Address or name.sol" spellcheck={false} autoCapitalize="off" />
        <button type="button" class="btn btn--ghost" onClick={paste}>Paste</button>
      </div>
      {pasteHint && <p class="muted small">{pasteHint}</p>}
      {parsed.kind === "domain" && resolved && <p class="muted small">{parsed.domain}.sol resolves to <code>{shortAddr(resolved)}</code></p>}
      {checking && <p class="muted small">Checking this address…</p>}
      {gate.warns.map((text) => <p class="notice notice--warn" role="status" key={text}><Icon name="alert" size={16} /><span>{text}</span></p>)}
      {!to.trim() && recents.slice(0, 3).map((row) => (
        <button type="button" class="recent-row" key={row.address} onClick={() => setTo(row.address)}>
          <span class="recent-row__main"><code>{shortAddr(row.address)}</code><small>Recent</small></span>
        </button>
      ))}
      <FieldError msg={lookupErr ?? gate.block} />
      {lookupErr && <Btn kind="ghost" onClick={() => setAsk((n) => n + 1)}>Try again</Btn>}
      <Err msg={err} />
      {usd && amount.trim() && !price && <p class="muted small">Dollar prices are unavailable. Switch back to {selected.symbol}.</p>}
      {missing ? (
        <Btn disabled={creating} onClick={create}>Create vault</Btn>
      ) : (
        <Btn disabled={reviewDisabled} onClick={async () => {
          setErr(null);
          if (!gate.address || raw == null) return;
          try {
            setPreview(await rpc("solanaPrepare", {
              index, accountId, to: gate.address, sol: formatToken(raw, selected.decimals, selected.decimals), mint: selected.mint,
            }));
          } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
        }}>Review</Btn>
      )}
    </main>
  );
}

function HolderPerks({ holder, onBack, onSwap }: { holder: HolderCard | { error: string } | null; onBack: () => void; onSwap: () => void }) {
  const row = holder && "statusLine" in holder ? holder : null;
  const free = row?.actionsFree === true;
  const supplyKnown = row?.supplyKnown !== false && !!row?.supply && /^[0-9]+$/.test(row.supply);
  const actions = ["Send", "Vault", "Swap", "Starknet"] as const;
  return (
    <main>
      <Header title={HOLDER_COPY.perksTitle} onBack={onBack} />
      <section class={`holder-card${free ? " holder-card--free" : ""}`} aria-label={HOLDER_COPY.perksTitle}>
        <div class="holder-card__top">
          <b class="holder-card__balance">{row && /^[0-9]+$/.test(row.balance) ? `${formatRaw(BigInt(row.balance))} ${HOLDER_COPY.symbol}` : HOLDER_COPY.symbol}</b>
          {row && <span class="holder-card__tier">{row.tierShort}</span>}
        </div>
        {holder && "error" in holder && holder.error && <p>{holder.error}</p>}
        {free && <p>{freeStatusLine()}</p>}
        {row && !free && <p>{row.statusLine}</p>}
        {row && !free && row.nextLine && row.nextLine !== row.statusLine && <p>{row.nextLine}</p>}
        {supplyKnown && row?.supply && <p>{freeHoldText(BigInt(row.supply))}</p>}
        {!row && <p>{HOLDER_COPY.unavailable}</p>}
        {row?.supplyKnown === false && <p>{HOLDER_COPY.supplyFallback}</p>}
        <div class="preview">
          {actions.map((name) => (
            <div class="preview__row" key={name}>
              <span>{name}</span>
              <b>{free ? HOLDER_COPY.freeFee : "Aetherbase fee applies"}</b>
            </div>
          ))}
        </div>
        <p>{free ? HOLDER_COPY.relayerPays : HOLDER_COPY.chainFee} {HOLDER_COPY.starknetFee}</p>
        <Btn onClick={onSwap}>{HOLDER_COPY.swapInto}</Btn>
      </section>
    </main>
  );
}

function pickerUsdLabel(row: SwapPickerToken, prices: Record<string, number>): string | null {
  const key = row.mint === "SOL" || row.symbol === "SOL" ? WSOL : row.mint;
  const price = prices[key];
  if (price == null) return null;
  try { return usdText(BigInt(row.amount || "0"), row.decimals, price); }
  catch { return null; }
}

const UNVERIFIED_NOTE = "Unverified token, check the address before you swap.";

function UnverifiedMark({ side }: { side: SwapPickerSide }) {
  const [open, setOpen] = useState(false);
  return (
    <span class={`swp__unverified swp__unverified--${side}`}>
      <button type="button" class="swp__unverified-btn" aria-label={UNVERIFIED_NOTE} aria-expanded={open}
        onClick={() => setOpen(true)}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}>
        ⚠ Unverified
      </button>
      {open && <span class="swp__tip" role="tooltip">{UNVERIFIED_NOTE}</span>}
    </span>
  );
}

function SwapPickerRow({ row, prices, current, detail, verified, logo, onPick }: { row: SwapPickerToken; prices: Record<string, number>; current: string; detail: "mint" | "name"; verified: boolean; logo?: string; onPick: (mint: string) => void }) {
  const held = (() => { try { return BigInt(row.amount || "0") > 0n; } catch { return false; } })();
  const usd = pickerUsdLabel(row, prices);
  const selected = current === row.mint || (row.symbol === "SOL" && (current === "SOL" || current === WSOL));
  const subtitle = detail === "name" ? `${row.name} · ${row.mint === "SOL" || row.mint === WSOL ? "Solana" : shortAddr(row.mint)}` : row.mint === "SOL" || row.mint === WSOL ? row.name : shortAddr(row.mint);
  const showBalance = detail === "mint" || held;
  const mark = logo || (row.mint === AETHER_MINT ? "brand/mark.png" : undefined);
  return (
    <li class="asset">
      <button type="button" class={`asset__pick${selected ? " is-current" : ""}`} onClick={() => onPick(row.mint)}>
        <TokenLogo t={{ symbol: row.symbol, logo: mark }} size={36} />
        <span class="asset__name">{row.symbol}{verified ? null : <span class="swp__tag">Unverified</span>}<small>{subtitle}</small></span>
        {showBalance && (
          <span class="asset__value">
            <b class="num">{formatToken(BigInt(row.amount || "0"), row.decimals)}</b>
            {usd ? <small class="num">{usd}</small> : null}
          </span>
        )}
      </button>
    </li>
  );
}

async function readClipboardText(): Promise<string | null> {
  try { return (await navigator.clipboard.readText()).trim(); }
  catch { return null; }
}

function SolanaTokenPicker({
  side, current, chips, holdings, prices, usdc, accountId, onPick, onClose,
}: {
  side: SwapPickerSide;
  current: string;
  chips: { mint: string; symbol: string; name: string; decimals: number }[];
  holdings: SwapPickerToken[];
  prices: Record<string, number>;
  usdc: string;
  accountId: string;
  onPick: (row: { mint: string; symbol: string; decimals: number; name: string; logo?: string }) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [remote, setRemote] = useState<SwapPickerToken[]>([]);
  const [logos, setLogos] = useState<Record<string, string>>({});
  const [resolved, setResolved] = useState<SwapPickerToken | null>(null);
  const [looking, setLooking] = useState(false);
  const [searched, setSearched] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const catalog = swapPickerCatalog(holdings, chips);
  const parsed = parseSwapTokenAddress(query);
  const local = parsed.kind === "address" ? [] : filterSwapPicker(query, catalog);
  const results = (() => {
    const seen = new Set(local.map((row) => row.mint));
    const extra = remote.filter((row) => !seen.has(row.mint) && !(row.mint === WSOL && seen.has("SOL")));
    return [...local, ...extra];
  })();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } };
    document.addEventListener("keydown", onKey);
    searchRef.current?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  useEffect(() => {
    const id = ++seq.current;
    setResolved(null);
    setRemote([]);
    setSearched(false);
    if (parsed.kind === "empty") { setLooking(false); return; }
    if (parsed.kind !== "address") {
      const needle = query.trim();
      if (needle.length < 2) { setLooking(false); setSearched(true); return; }
      setLooking(true);
      const timer = window.setTimeout(() => {
        void rpc<{ mint: string; symbol: string; name: string; decimals: number; logo?: string }[]>("solanaTokenSearch", { query: needle }).then((rows) => {
          if (id !== seq.current) return;
          const next = (rows ?? []).map((row) => ({ mint: swapSideMint(side, row.mint === WSOL ? "SOL" : row.mint, WSOL), symbol: row.symbol, name: row.name, decimals: row.decimals, amount: "0", usd: null }));
          setRemote(next);
          setLogos((have) => {
            const copy = { ...have };
            for (const row of rows ?? []) if (row.logo) copy[row.mint] = row.logo;
            return copy;
          });
          setLooking(false);
          setSearched(true);
        }).catch(() => { if (id === seq.current) { setRemote([]); setLooking(false); setSearched(true); } });
      }, 220);
      return () => window.clearTimeout(timer);
    }
    const address = parsed.address;
    const known = catalog.find((row) => row.mint === address || (address === WSOL && (row.mint === "SOL" || row.mint === WSOL)) || (address === "SOL" && row.symbol === "SOL"));
    if (known) {
      setResolved(known);
      setLooking(false);
      setSearched(true);
      return;
    }
    setLooking(true);
    void rpc<MintChoice>("solanaAddMint", { accountId, mint: address }).then(async (row) => {
      if (id !== seq.current) return;
      let name = row.symbol;
      try {
        const hits = await rpc<{ mint: string; name: string; logo?: string }[]>("solanaTokenSearch", { query: address });
        const hit = hits.find((item) => item.mint === address);
        if (hit?.name) name = hit.name;
        if (hit?.logo) setLogos((have) => ({ ...have, [row.mint]: hit.logo! }));
      } catch { /* the symbol is enough */ }
      if (id !== seq.current) return;
      setResolved({ mint: swapSideMint(side, row.mint === WSOL ? "SOL" : row.mint, WSOL), symbol: row.symbol, name, decimals: row.decimals, amount: "0", usd: null });
      setLooking(false);
      setSearched(true);
    }).catch(() => {
      if (id !== seq.current) return;
      setResolved(null);
      setLooking(false);
      setSearched(true);
    });
  }, [query, side, accountId]);
  const pick = (row: SwapPickerToken) => onPick({ mint: row.mint, symbol: row.symbol, decimals: row.decimals, name: row.name, logo: logos[row.mint] });
  const searching = query.trim() !== "";
  const addressMiss = parsed.kind === "address" && searched && !looking && !resolved;
  const textMiss = parsed.kind !== "address" && searching && searched && !looking && results.length === 0;
  return (
    <div class="tray" onClick={onClose}>
      <div class="tray__sheet" role="dialog" aria-modal="true" aria-label="Select token" onClick={(e) => e.stopPropagation()}>
        <div class="swp__search">
          <input ref={searchRef} value={query} placeholder="Search token or paste address" spellcheck={false} autoCapitalize="off" autoComplete="off" aria-label="Search token or paste address"
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)} />
          {query && <button type="button" class="swp__clear" aria-label="Clear search" onClick={() => { setQuery(""); searchRef.current?.focus(); }}><Icon name="x" size={14} /></button>}
        </div>
        <div class="tray__head">
          <h2>Select token</h2>
          <button class="icon-btn" aria-label="Close" onClick={onClose}><Icon name="x" /></button>
        </div>
        {!searching && (
          <div class="swp__chips" role="list" aria-label="Quick picks">
            {chips.map((row) => {
              const selected = current === row.mint || (row.symbol === "SOL" && (current === "SOL" || current === WSOL));
              return (
                <button type="button" key={row.mint} class={`swp__chip${selected ? " is-on" : ""}`} onClick={() => pick({ ...row, amount: "0", usd: null })}>
                  <TokenLogo t={{ symbol: row.symbol, logo: row.symbol === "$AETHER" ? "brand/mark.png" : undefined }} size={18} />
                  {row.symbol}
                </button>
              );
            })}
          </div>
        )}
        {!searching && <h3 class="list-h">Your tokens</h3>}
        {!searching && (holdings.length > 0
          ? <ul class="assets" aria-label="Your tokens">{holdings.map((row) => <SwapPickerRow key={row.mint} row={row} prices={prices} current={current} detail="mint" verified={swapTokenVerified(row.mint, usdc)} logo={logos[row.mint]} onPick={(mint) => { const row = holdings.find((item) => item.mint === mint); if (row) pick(row); }} />)}</ul>
          : <p class="muted">No tokens with a balance yet.</p>)}
        {searching && resolved && (
          <ul class="assets" aria-label="Search results">
            <SwapPickerRow row={resolved} prices={prices} current={current} detail="name" verified={swapTokenVerified(resolved.mint, usdc)} logo={logos[resolved.mint]} onPick={() => pick(resolved)} />
          </ul>
        )}
        {searching && parsed.kind !== "address" && results.length > 0 && (
          <ul class="assets" aria-label="Search results">{results.map((row) => <SwapPickerRow key={row.mint} row={row} prices={prices} current={current} detail="name" verified={swapTokenVerified(row.mint, usdc)} logo={logos[row.mint] || logos[row.symbol === "SOL" ? WSOL : row.mint]} onPick={() => pick(row)} />)}</ul>
        )}
        {searching && looking && results.length === 0 && !resolved && <p class="muted small">Looking up token…</p>}
        {(addressMiss || textMiss) && <p class="swp__empty">No tokens found</p>}
      </div>
    </div>
  );
}

export function SolanaSwap({ index, accountId = "", onBack, onRefresh, initialPay, initialReceive }: { index: number; accountId?: string; onBack: () => void; onRefresh?: () => void; initialPay?: string; initialReceive?: string }) {
  const [amount, setAmount] = useState("");
  const [slip, setSlip] = useState(DEFAULT_SLIPPAGE_BPS);
  const [customSlip, setCustomSlip] = useState("");
  const [quote, setQuote] = useState<(Quote & { at: number }) | null>(null);
  const [preview, setPreview] = useState<SolanaPreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [overview, setOverview] = useState<SolanaOverview | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [now, setNow] = useState(Date.now());
  const gen = useRef(0);
  const usdc = SOLANA_CLUSTERS["mainnet-beta"].usdc;
  const [pay, setPay] = useState(initialPay || "SOL");
  const [receive, setReceive] = useState(initialReceive || usdc);
  const [added, setAdded] = useState<MintChoice[]>([]);
  const [picking, setPicking] = useState<SwapPickerSide | null>(null);
  const [prices, setPrices] = useState<Record<string, number>>({});
  useEffect(() => {
    let live = true;
    rpc<SolanaOverview>("solanaOverview", { index, accountId }).then((row) => { if (live) setOverview(row); }).catch(() => {});
    return () => { live = false; };
  }, [index, accountId]);
  useEffect(() => {
    const mints = [WSOL, usdc, USDT_MINT, AETHER_MINT, ...(overview?.tokens ?? []).filter((row) => row.mint !== "SOL").map((row) => row.mint)];
    let live = true;
    rpc<Record<string, number>>("solanaPrices", { mints }).then((row) => { if (live) setPrices(row ?? {}); }).catch(() => {});
    return () => { live = false; };
  }, [overview?.tokens.map((row) => row.mint).join("|") ?? "", usdc]);
  useEffect(() => {
    if (!quote) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [quote]);
  const choices = receiveMintChoices(usdc, WSOL, overview?.tokens ?? [], added);
  const payChoices = payMintChoices(usdc, overview?.tokens ?? [], added);
  const payToken = payChoices.find((row) => row.mint === pay)
    ?? (overview?.tokens.find((row) => row.mint === pay) ?? added.find((row) => row.mint === pay) ?? { mint: pay, decimals: 6, symbol: pay.slice(0, 4) });
  const receiveToken = choices.find((row) => row.mint === receive) ?? { mint: receive, symbol: receive.slice(0, 4), decimals: 6 };
  const raw = parseDecimal(amount, payToken.decimals);
  const payBalance = pay === "SOL"
    ? BigInt(overview?.sol || "0")
    : BigInt(overview?.tokens.find((row) => row.mint === pay)?.amount || "0");
  const short = !!overview && overview.error !== "locked" && raw != null && raw > payBalance;
  const badAmount = amount.trim() !== "" && raw == null;
  const quoteNow = async (units: bigint) => {
    const id = ++gen.current;
    setQuoting(true);
    setErr(null);
    try {
      const row = await rpc<Quote>("jupiterQuote", { inputMint: pay === "SOL" ? WSOL : pay, outputMint: receive, amount: units.toString(), slippageBps: slip });
      if (id === gen.current) {
        const at = Date.now();
        setNow(at);
        setQuote({ ...row, at });
      }
    } catch (e) {
      if (id !== gen.current) return;
      setErr(swapFlowError(e instanceof Error ? e.message : String(e)));
    } finally {
      if (id === gen.current) setQuoting(false);
    }
  };
  useEffect(() => {
    setQuote(null);
    if (raw == null || raw <= 0n || short) return;
    const units = raw;
    const timer = setTimeout(() => { void quoteNow(units); }, 400);
    return () => clearTimeout(timer);
  }, [amount, slip, short, pay, receive]);
  const refreshed = useRef<number | null>(null);
  useEffect(() => {
    if (!quote || short || raw == null || raw <= 0n) return;
    if (refreshed.current === quote.at) return;
    const units = raw;
    const wait = Math.max(0, quote.at + QUOTE_TTL_MS - Date.now());
    const timer = setTimeout(() => {
      refreshed.current = quote.at;
      void quoteNow(units);
    }, wait);
    return () => clearTimeout(timer);
  }, [quote?.at, short, raw]);
  if (preview) {
    return <TxPreview preview={preview} confirmLabel={preview.lines.some((line) => /Create the vault/i.test(line.value)) ? "Create vault" : "Confirm"} onBack={() => setPreview(null)} onDone={() => { onRefresh?.(); onBack(); }} onRefresh={onRefresh} onSend={() => rpc("solanaSend", { holdId: preview.holdId })} />;
  }
  const missing = overview?.exists === false && !overview.error;
  const create = async () => {
    setCreating(true); setErr(null);
    try { setPreview(await rpc("solanaCreate", { index, accountId })); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setCreating(false); }
  };
  if (overview?.error === "locked") {
    return (
      <main>
        <Header title="Swap" onBack={onBack} />
        <Err msg="locked" />
      </main>
    );
  }
  // No vault yet: one step on screen, not a form that cannot be used.
  if (missing) {
    return (
      <main>
        <Header title="Swap" onBack={onBack} />
        <div class="setup__head setup__head--center">
          <DiscPair lights="none" class="empty__art" />
          <h1 class="display">Turn on protection<em>first.</em></h1>
          <p class="muted">Swapping happens from your vault, and it is not set up yet. It takes one step, and you see the cost before you confirm.</p>
        </div>
        <Err msg={err} />
        <Btn disabled={creating} onClick={create}>Create vault</Btn>
      </main>
    );
  }
  const fresh = quote ? quoteFresh(quote.at, Math.max(now, quote.at)) : false;
  const left = quote ? Math.max(0, Math.ceil((QUOTE_TTL_MS - (now - quote.at)) / 1000)) : 0;
  const impact = Number(quote?.priceImpactPct);
  const level = priceImpactLevel(impact);
  const fee = displayedSwapFee(!!quote?.actionsFree, quote?.aetherFee);
  const customSlipErr = customSlip.trim() !== "" && (!/^\d+$/.test(customSlip.trim()) || Number(customSlip) < 1 || Number(customSlip) > 500)
    ? "Slippage must be a whole number from 1 to 500 bps."
    : null;
  const copy = quote ? swapQuoteCopy({
    paySymbol: payToken.symbol,
    payDecimals: payToken.decimals,
    receiveSymbol: receiveToken.symbol,
    receiveDecimals: receiveToken.decimals,
    inAmount: quote.inAmount,
    outAmount: quote.outAmount,
    minimum: quote.otherAmountThreshold ?? quote.outAmount,
  }) : null;
  const reviewQuote = async () => {
    if (!quote) return;
    setErr(null);
    try { setPreview(await rpc("solanaPrepareSwap", { index, accountId, sol: amount, slippageBps: slip, quote, inputMint: pay === "SOL" ? "SOL" : pay, outputMint: receive })); }
    catch (e) { setErr(swapFlowError(e instanceof Error ? e.message : String(e))); }
  };
  const payable = (mint: string) => mint === "SOL" || !!overview?.tokens.some((row) => row.mint === mint);
  const flipPay = receive === WSOL ? "SOL" : receive;
  const canFlip = payable(flipPay);
  const flip = () => {
    if (!canFlip) return;
    setReceive(pay === "SOL" ? WSOL : pay);
    setPay(flipPay);
    setAmount("");
  };
  const balanceText = overview ? formatToken(payBalance, payToken.decimals, payToken.decimals) : null;
  const action = !raw || raw <= 0n ? "Enter an amount"
    : short ? `Not enough ${payToken.symbol}`
      : quoting && !quote ? "Getting the best price…"
        : quote && !fresh ? "Price expired: refresh"
          : "Review swap";
  const ready = !!quote && fresh && !short && !quoting;
  const holdings = picking ? swapPickerHoldings({
    side: picking,
    sol: overview?.sol ?? "0",
    tokens: overview?.tokens ?? [],
    added,
    prices,
    usdc,
    wsol: WSOL,
  }) : [];
  const chips = picking ? swapPickerChips(picking, usdc, WSOL) : [];
  const closePicker = () => { setPicking(null); };
  const pickToken = (row: { mint: string; symbol: string; decimals: number }) => {
    const mint = row.mint === WSOL && picking === "pay" ? "SOL" : row.mint;
    setAdded((have) => have.some((item) => item.mint === row.mint || item.mint === mint) ? have : [...have, { mint: mint === "SOL" ? WSOL : mint, symbol: row.symbol, decimals: row.decimals }]);
    if (picking === "pay") setPay(swapSideMint("pay", mint, WSOL));
    else setReceive(swapSideMint("receive", mint === "SOL" ? WSOL : mint, WSOL));
    closePicker();
  };
  return (
    <main class="swap-screen">
      <Header title="Swap" onBack={onBack} />
      <div class="swap-scroll">
        <div class="swp">
          <section class="swp__card">
            <div class="swp__top">
              <label class="swp__label" for="sol-swap">You pay</label>
              <span class="swp__bal">
                {balanceText != null ? <>Balance {balanceText}</> : <Skeleton w="6ch" />}
                {overview && payBalance > 0n && <button type="button" class="swp__max" onClick={() => setAmount(formatToken(payBalance, payToken.decimals, payToken.decimals).replace(/,/g, ""))}>Max</button>}
              </span>
            </div>
            <div class="swp__row">
              <input id="sol-swap" class="swp__amount" inputMode="decimal" autoComplete="off" value={amount} onInput={(e) => setAmount((e.target as HTMLInputElement).value)} placeholder="0" />
              <span class="swp__pick">
                <button type="button" class="swp__token" aria-label="Token to pay with" aria-haspopup="dialog" aria-expanded={picking === "pay"} onClick={() => setPicking("pay")}>
                  <TokenLogo t={{ symbol: payToken.symbol, logo: pay === AETHER_MINT ? "brand/mark.png" : undefined }} size={22} />
                  <span>{payToken.symbol}</span>
                  <Icon name="chevron" size={14} />
                </button>
                {!swapTokenVerified(pay, usdc) && <UnverifiedMark side="pay" />}
              </span>
            </div>
          </section>
          <button type="button" class="swp__flip" aria-label="Swap the two tokens" disabled={!canFlip} onClick={flip}><Icon name="swap" size={16} /></button>
          <section class="swp__card swp__card--get">
            <div class="swp__top">
              <span class="swp__label">You receive</span>
              <span class="swp__bal">
                {quoting && <>Updating…</>}
              </span>
            </div>
            <div class="swp__row">
              <output class={`swp__amount swp__amount--out${copy && !short ? "" : " is-empty"}`}>{quoting && !quote ? <Skeleton w="5ch" /> : quote && !short ? formatToken(BigInt(quote.outAmount), receiveToken.decimals, receiveToken.decimals) : "0"}</output>
              <span class="swp__pick">
                <button type="button" class="swp__token" aria-label="Token to receive" aria-haspopup="dialog" aria-expanded={picking === "receive"} onClick={() => setPicking("receive")}>
                  <TokenLogo t={{ symbol: receiveToken.symbol, logo: receive === AETHER_MINT ? "brand/mark.png" : undefined }} size={22} />
                  <span>{receiveToken.symbol}</span>
                  <Icon name="chevron" size={14} />
                </button>
                {!swapTokenVerified(receive, usdc) && <UnverifiedMark side="receive" />}
              </span>
            </div>
          </section>
        </div>
        {short && <p class="field-error" role="alert"><Icon name="alert" size={14} /><span>{swapShortMessage(pay, payBalance, payToken.symbol)}</span></p>}
        {badAmount && <p class="field-error" role="alert"><Icon name="alert" size={14} /><span>{`Use at most ${payToken.decimals} decimal places.`}</span></p>}
        {quote && copy && !short && (
          <>
            <div class="swp__rate">
              <span>{quoting ? "Refreshing quote…" : fresh ? copy.rate : "This quote expired. Refresh it."}</span>
              <button type="button" class="swp__refresh" aria-label="Refresh quote" title="Refresh quote" disabled={quoting} onClick={() => { if (raw && raw > 0n) void quoteNow(raw); }}>
                <Icon name="rotate" size={13} /><span>{quoting ? "…" : fresh ? `${left}s` : "Refresh"}</span>
              </button>
            </div>
            <section class="sol-quote swp__facts">
              {copy.minimum && <div class="preview__row"><span>Minimum received</span><b class="with-logo"><TokenLogo t={{ symbol: receiveToken.symbol }} size={14} />{copy.minimum}</b></div>}
              <div class="preview__row"><span>Price impact</span><b class={level === "high" || level === "severe" ? "swp__warn" : ""}>{formatImpact(impact)}</b></div>
              {fee && <div class="preview__row"><span>{fee.label}</span><b>{fee.value}</b></div>}
              <div class="preview__row"><span>Venue</span><b>{routeLabel(quote.routePlan)}</b></div>
              {quote.holderTier && <div class="preview__row"><span>{HOLDER_COPY.yourTier}</span><b>{quote.holderTier}</b></div>}
              {quote.actionsFree && <p class="notice" role="status"><Icon name="info" size={16} /><span>{freeStatusLine()} {HOLDER_COPY.relayerPays}</span></p>}
            </section>
            {(level === "high" || level === "severe") && (
              <p class="notice notice--warn" role="status"><Icon name="alert" size={16} /><span>Price impact is {formatImpact(impact)}. The price moved a lot for this size. Swap less, or wait.</span></p>
            )}
          </>
        )}
        <Err msg={err} />
        {err && <Btn kind="ghost" onClick={() => { if (raw && raw > 0n && !short) void quoteNow(raw); }}>Try again</Btn>}
        <More summary="Advanced">
          <div class="swp__adv">
            <span class="swp__label">Max price slip</span>
            <div class="segmented swp__slip" role="radiogroup" aria-label="Slippage">
              {SLIPPAGE.map((row) => (
                <label key={row.bps} class={slip === row.bps ? "is-on" : ""}>
                  <input type="radio" name="slippage" checked={slip === row.bps} onChange={() => setSlip(row.bps)} />
                  {row.label}
                </label>
              ))}
            </div>
            <label class="swp__label" for="custom-slip">Custom slippage (bps)</label>
            <input id="custom-slip" class="field" inputMode="numeric" placeholder="50" value={customSlip} onInput={(e) => {
              const text = (e.target as HTMLInputElement).value;
              setCustomSlip(text);
              if (/^\d+$/.test(text.trim())) {
                const n = Number(text.trim());
                if (n >= 1 && n <= 500) setSlip(n);
              }
            }} />
            {customSlipErr && <p class="field-error" role="alert"><Icon name="alert" size={14} /><span>{customSlipErr}</span></p>}
            {overview && <p class="muted small">{overview.imported ? `${NOT_POST_QUANTUM} This account pays its own network fee.` : "Both of your keys (Ed25519 and Falcon-512) sign. A route with more than 8 instructions or 32 accounts in one instruction does not fit."}</p>}
          </div>
        </More>
      </div>
      <div class="swap-dock swap-dock--one">
        <Btn disabled={!ready} onClick={reviewQuote}>{action}</Btn>
      </div>
      {picking && (
        <SolanaTokenPicker
          side={picking}
          current={picking === "pay" ? pay : receive}
          chips={chips}
          holdings={holdings}
          prices={prices}
          usdc={usdc}
          accountId={accountId}
          onPick={pickToken}
          onClose={closePicker}
        />
      )}
    </main>
  );
}

function SolanaReceive({ address, label, cluster, imported = false, onBack }: { address: string; label: string; cluster: string; imported?: boolean; onBack: () => void }) {
  const groups = address.match(/.{1,4}/g) ?? [address];
  return (
    <main>
      <Header title="Receive" onBack={onBack} />
      <section class="stack receive">
        <div class="receive__plate">
          <AddressQr value={address} />
          <div class="receive__who"><strong>{label}</strong><span class="badge">Solana {cluster}</span>{imported && <span class="badge">{NOT_POST_QUANTUM}</span>}</div>
        </div>
        <code class="addr-full" aria-label={address}>{groups.map((group, i) => <span key={i}>{group}</span>)}</code>
        <Copy text={address} label="Copy address" />
        <p class="notice"><Icon name="info" size={16} /><span>Only send tokens on <b>Solana {cluster}</b> to this address. Tokens sent from another network do not arrive here.</span></p>
      </section>
    </main>
  );
}

export function clusterLabel(cluster: SolanaCluster | undefined): string {
  return SOLANA_CLUSTERS[solanaClusterOf(cluster)].label;
}
