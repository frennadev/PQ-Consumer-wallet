// Solana home, the chain switcher, and the transaction preview. Starknet's own
// home stays in popup.tsx. Colours and the logo are the existing ones.
import { useEffect, useState } from "preact/hooks";
import { Brand, Btn, Copy, Err, Header, Sky } from "./components.js";
import { Icon } from "./icons.js";
import { rpc } from "./rpc.js";
import { shortAddr } from "../shared/format.js";
import type { AccountView, PublicState } from "../shared/types.js";
import { SOLANA_CLUSTERS, WSOL, type SolanaCluster } from "../shared/solana-net.js";

export type ChainView = "all" | "solana" | "starknet";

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
}

export function ChainSwitcher({ view, onChange }: { view: ChainView; onChange: (v: ChainView) => void }) {
  const items: [ChainView, string][] = [["all", "All"], ["solana", "Solana"], ["starknet", "Starknet"]];
  return (
    <div class="chain-switch" role="tablist" aria-label="Network">
      {items.map(([id, label]) => (
        <button type="button" role="tab" aria-pressed={view === id} key={id} onClick={() => onChange(id)}>{label}</button>
      ))}
    </div>
  );
}

function solText(lamports: string): string {
  const n = Number(lamports);
  if (!Number.isFinite(n)) return "—";
  return (n / 1e9).toLocaleString("en-US", { maximumFractionDigits: 4 });
}

interface SolanaOverview {
  clusterLabel: string;
  address: string;
  exists: boolean;
  sol: string;
  tokens: { mint: string; amount: string; decimals: number; symbol: string }[];
  error?: string;
}

export function SolanaHome({
  state, selected, view, onView, go,
}: {
  state: PublicState;
  selected: AccountView | null;
  view: ChainView;
  onView: (v: ChainView) => void;
  go: (name: "sol-send" | "sol-swap" | "settings") => void;
}) {
  const [overview, setOverview] = useState<SolanaOverview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const index = selected?.keyIndex ?? 0;
  useEffect(() => {
    let live = true;
    rpc<SolanaOverview>("solanaOverview", { index, accountId: selected?.id ?? "" }).then((o) => { if (live) setOverview(o); }).catch((e) => { if (live) setErr(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [index, selected?.id, state.settings.solanaCluster]);

  const strk = selected?.balances?.STRK;
  return (
    <main class="home solana-home">
      <header class="topbar">
        <Brand />
        <div class="hdr-right">
          <button class="icon-btn icon-btn--round" title="Settings" aria-label="Settings" onClick={() => go("settings")}><Icon name="settings" /></button>
        </div>
      </header>
      <ChainSwitcher view={view} onChange={onView} />
      <Sky seed={overview?.address || "solana"} lights="two">
        <span class="muted small">{overview?.clusterLabel ?? "Solana"} · primary</span>
        <div class="sky__balance">
          <b class="num">{!overview ? "" : overview.error ? "—" : solText(overview.sol)}</b>
          {!overview && !err && <span class="spinner" />}
          <span>SOL</span>
        </div>
        {overview?.address && (
          <span class="sky__addr">
            <code>{shortAddr(overview.address)}</code>
            <Copy text={overview.address} bare />
          </span>
        )}
      </Sky>
      {overview && !overview.exists && !overview.error && <p class="muted small">This vault is not on chain yet. Creating it asks the relayer to pay the rent. Both keys are required before anything can leave it.</p>}
      {overview && !overview.exists && <Btn onClick={() => go("sol-send")}>Create vault</Btn>}
      {overview && (
        <nav class="tiles" aria-label="Actions">
          <button type="button" class="tile tile--primary" onClick={() => go("sol-send")}><Icon name="send" /><span>Send</span></button>
          <button type="button" class="tile" onClick={() => go("sol-swap")}><Icon name="swap" /><span>Swap</span></button>
          <button type="button" class="tile" onClick={() => navigator.clipboard?.writeText(overview.address)}><Icon name="receive" /><span>Receive</span></button>
        </nav>
      )}
      <ul class="assets" aria-label="Assets">
        {(view === "all" || view === "solana") && overview?.tokens.map((t) => (
          <li class="asset" key={t.mint}>
            <span><b>{t.symbol}</b><span class="muted small">{shortAddr(t.mint)}</span></span>
            <b class="num">{(Number(t.amount) / 10 ** t.decimals).toLocaleString("en-US", { maximumFractionDigits: t.decimals })}</b>
          </li>
        ))}
        {view === "all" && selected && (
          <li class="asset">
            <span><b>STRK</b><span class="muted small">Starknet</span></span>
            <b class="num">{strk ? (Number(strk) / 1e18).toLocaleString("en-US", { maximumFractionDigits: 4 }) : "—"}</b>
          </li>
        )}
      </ul>
      {overview?.error && overview.error !== "locked" && <div class="warn small">{overview.error}</div>}
      <Err msg={err} />
    </main>
  );
}

export function TxPreview({ preview, onSend, onBack, confirmLabel = "Sign with Ed25519 + Falcon" }: { preview: SolanaPreview; onSend: () => Promise<string>; onBack: () => void; confirmLabel?: string }) {
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  return (
    <main>
      <Header title="Review" onBack={onBack} />
      <section class="preview">
        <p class="preview__cluster">{preview.cluster}</p>
        {preview.lines.map((line) => (
          <div class="preview__row" key={line.label}><span>{line.label}</span><b>{line.value}</b></div>
        ))}
        <div class="preview__row"><span>Vault</span><b>{shortAddr(preview.address)}</b></div>
        <div class="preview__row"><span>Nonce</span><b>{preview.nonce}</b></div>
        <div class="preview__sigs">
          {preview.signatures.map((name) => <span key={name}>{name}</span>)}
        </div>
        <p class="muted small">{preview.feePayer}</p>
        {preview.simulation && <p class={preview.simulation.startsWith("Simulation succeeded") ? "ok-line" : "warn small"}>{preview.simulation}</p>}
      </section>
      <Err msg={err} />
      {done && <p class="ok-line">Sent {shortAddr(done)}</p>}
      <Btn disabled={!preview.holdId || !!done} onClick={async () => {
        try { setDone(await onSend()); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
      }}>{confirmLabel}</Btn>
    </main>
  );
}

export function SolanaSend({ index, accountId = "", onBack }: { index: number; accountId?: string; onBack: () => void }) {
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [preview, setPreview] = useState<SolanaPreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  if (preview) {
    return <TxPreview preview={preview} onBack={() => { if (preview.holdId) rpc("solanaDrop", { holdId: preview.holdId }); setPreview(null); }} onSend={() => rpc("solanaSend", { holdId: preview.holdId })} />;
  }
  return (
    <main>
      <Header title="Send SOL" onBack={onBack} />
      <p class="muted small">Leaves the vault only when both Ed25519 and Falcon-512 sign. There is no Ed25519-only send.</p>
      <label class="label" for="sol-to">To</label>
      <input id="sol-to" class="field" value={to} onInput={(e) => setTo((e.target as HTMLInputElement).value)} spellcheck={false} />
      <label class="label" for="sol-amt">Amount</label>
      <input id="sol-amt" class="field" inputMode="decimal" value={amount} onInput={(e) => setAmount((e.target as HTMLInputElement).value)} />
      <Err msg={err} />
      <Btn onClick={async () => {
        setErr(null);
        try { setPreview(await rpc("solanaPrepare", { index, accountId, to: to.trim(), sol: amount })); }
        catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
      }}>Review</Btn>
      <Btn kind="ghost" disabled={creating} onClick={async () => {
        setCreating(true); setErr(null);
        try { setPreview(await rpc("solanaCreate", { index })); }
        catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
        finally { setCreating(false); }
      }}>Create vault</Btn>
    </main>
  );
}

export function SolanaSwap({ index, accountId = "", onBack }: { index: number; accountId?: string; onBack: () => void }) {
  const [amount, setAmount] = useState("0.1");
  const [quote, setQuote] = useState<{ inAmount: string; outAmount: string } | null>(null);
  const [preview, setPreview] = useState<SolanaPreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const usdc = SOLANA_CLUSTERS["mainnet-beta"].usdc;
  if (preview) {
    return <TxPreview preview={preview} onBack={() => { if (preview.holdId) rpc("solanaDrop", { holdId: preview.holdId }); setPreview(null); }} onSend={() => rpc("solanaSend", { holdId: preview.holdId })} />;
  }
  return (
    <main>
      <Header title="Swap" onBack={onBack} />
      <p class="muted small">SOL to USDC through the vault. Both Ed25519 and Falcon-512 sign. A route with more than 8 instructions or 32 accounts in one instruction does not fit.</p>
      <label class="label" for="sol-swap">SOL to USDC</label>
      <input id="sol-swap" class="field" value={amount} onInput={(e) => setAmount((e.target as HTMLInputElement).value)} />
      <Btn kind="ghost" onClick={async () => {
        setErr(null);
        try {
          const lamports = Math.round(Number(amount) * 1e9);
          setQuote(await rpc("jupiterQuote", { inputMint: WSOL, outputMint: usdc, amount: String(lamports) }));
        } catch (e) { setQuote(null); setErr(e instanceof Error ? e.message : String(e)); }
      }}>Get quote</Btn>
      {quote && (
        <section class="preview">
          <div class="preview__row"><span>You pay</span><b>{Number(quote.inAmount) / 1e9} SOL</b></div>
          <div class="preview__row"><span>You receive</span><b>{Number(quote.outAmount) / 1e6} USDC</b></div>
        </section>
      )}
      <Err msg={err} />
      <Btn onClick={async () => {
        setErr(null);
        try { setPreview(await rpc("solanaPrepareSwap", { index, accountId, sol: amount })); }
        catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
      }}>Review</Btn>
    </main>
  );
}

export function clusterLabel(cluster: SolanaCluster | undefined): string {
  return SOLANA_CLUSTERS[cluster === "devnet" ? "devnet" : "mainnet-beta"].label;
}
