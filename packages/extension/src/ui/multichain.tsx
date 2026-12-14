// Solana home, the chain switcher, and the transaction preview. Starknet's own
// home stays in popup.tsx. Colours and the logo are the existing ones.
import { useEffect, useState } from "preact/hooks";
import { AddressQr, Brand, Btn, Copy, Err, ErrDetails, Header, More, Sky, SkyDot, TokenLogo, TokenMark } from "./components.js";
import { Icon, type IconName } from "./icons.js";
import { rpc } from "./rpc.js";
import { friendlyError } from "../shared/errors.js";
import { shortAddr } from "../shared/format.js";
import type { AccountView, PublicState } from "../shared/types.js";
import { SOLANA_CLUSTERS, WSOL, type SolanaCluster } from "../shared/solana-net.js";
import { VAULT_RENT } from "../shared/solana-vault.js";
import { aetherFeeLine, formatAmount } from "../shared/solana-swap.js";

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

const CHAINS: [ChainView, string, IconName][] = [
  ["all", "All", "chainAll"],
  ["solana", "Solana", "chainSolana"],
  ["starknet", "Starknet", "chainStarknet"],
];

export function ChainSwitcher({ view, onChange }: { view: ChainView; onChange: (v: ChainView) => void }) {
  return (
    <div class="chain-switch" role="tablist" aria-label="Network">
      {CHAINS.map(([id, label, icon]) => (
        <button type="button" role="tab" aria-selected={view === id} key={id} onClick={() => onChange(id)}>
          <Icon name={icon} size={15} />
          {label}
        </button>
      ))}
    </div>
  );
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
}

interface Quote {
  inAmount: string;
  outAmount: string;
  aetherFee?: { amount: string; mint: string; decimals: number; symbol: string } | null;
}

function AssetLine({ symbol, note, amount, chain }: { symbol: string; note: string; amount: string; chain?: IconName }) {
  return (
    <li class="asset">
      <span class="asset__mark">
        {symbol === "STRK" ? <TokenMark token="STRK" symbol="STRK" size={36} /> : <TokenLogo t={{ symbol }} size={36} />}
        {chain && <span class="asset__chain"><Icon name={chain} size={10} /></span>}
      </span>
      <span class="asset__name"><span>{symbol}</span><small>{note}</small></span>
      <span class="asset__value"><b class="num">{amount}</b></span>
    </li>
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

export function SolanaHome({
  state, selected, view, onView, go, reload, refresh = 0, onRefresh,
}: {
  state: PublicState;
  selected: AccountView | null;
  view: ChainView;
  onView: (v: ChainView) => void;
  go: (name: "sol-send" | "sol-swap" | "settings" | "add") => void;
  reload: (b?: boolean) => Promise<void>;
  /** Bumped on popup open, unlock, and after a relay, so a stale overview is fetched again. */
  refresh?: number;
  onRefresh?: () => void;
}) {
  const [overview, setOverview] = useState<SolanaOverview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [preview, setPreview] = useState<SolanaPreview | null>(null);
  const [receiving, setReceiving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [tray, setTray] = useState(false);
  const addresses = useSolanaAddresses(state.accounts, tray);
  const index = selected?.keyIndex ?? 0;
  useEffect(() => {
    let live = true;
    setRefreshing(true);
    rpc<SolanaOverview>("solanaOverview", { index, accountId: selected?.id ?? "" }).then((o) => { if (live) setOverview(o); }).catch((e) => { if (live) setErr(e instanceof Error ? e.message : String(e)); }).finally(() => { if (live) setRefreshing(false); });
    return () => { live = false; };
  }, [index, selected?.id, state.settings.solanaCluster, refresh]);

  const strk = selected?.balances?.STRK;
  const strkText = strk ? (Number(strk) / 1e18).toLocaleString("en-US", { maximumFractionDigits: 4 }) : "0";
  const cluster = overview?.clusterLabel ?? "Mainnet";
  const create = async () => {
    setCreating(true);
    setErr(null);
    try { setPreview(await rpc("solanaCreate", { index, accountId: selected?.id ?? "" })); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setCreating(false); }
  };
  if (receiving && overview?.address) {
    return <SolanaReceive address={overview.address} label={selected?.label ?? "Vault"} cluster={cluster} onBack={() => setReceiving(false)} />;
  }
  if (preview) {
    return (
      <TxPreview
        preview={preview}
        confirmLabel="Sign with Ed25519"
        onBack={() => setPreview(null)}
        onDone={() => { setPreview(null); onRefresh?.(); }}
        onSend={() => rpc("solanaSend", { holdId: preview.holdId })}
      />
    );
  }
  const showSol = view !== "starknet";
  const showStrk = view === "all";
  const solAmount = overview?.error ? "—" : solText(overview?.sol ?? "0");
  const rows = (showSol ? 1 + (overview?.tokens.length ?? 0) : 0) + (showStrk && selected ? 1 : 0);
  return (
    <main class="home solana-home">
      <header class="topbar">
        {selected ? (
          <button class="acct-pill" aria-haspopup="dialog" aria-expanded={tray} onClick={() => setTray(true)}>
            <SkyDot seed={selected.address} />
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
      <ChainSwitcher view={view} onChange={onView} />
      {tray && selected && (
        <div class="tray" onClick={() => setTray(false)}>
          <div class="tray__sheet" role="dialog" aria-modal="true" aria-label="Accounts" onClick={(e) => e.stopPropagation()}>
            <div class="tray__head">
              <h2>Accounts</h2>
              <button class="icon-btn" aria-label="Close" onClick={() => setTray(false)}><Icon name="x" /></button>
            </div>
            <ul class="tray__list">
              {state.accounts.map((a) => {
                const solana = addresses[a.id] || (a.id === selected.id ? overview?.address : "") || "";
                return (
                <li key={a.id}>
                  <button class={`acct-row${a.id === selected.id ? " is-on" : ""}`} aria-current={a.id === selected.id || undefined} onClick={async () => {
                    setTray(false);
                    if (a.id !== selected.id) { await rpc("select", { id: a.id }); reload(); }
                  }}>
                    <SkyDot seed={a.address} size={32} />
                    <span class="acct-row__name">{a.label}<small>
                      {solana ? <>Solana <code>{shortAddr(solana)}</code> · </> : null}
                      Starknet <code>{shortAddr(a.address)}</code>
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
      <Sky seed={overview?.address || "solana"} lights="two">
        <span class="sky__chain">
          <b>{view === "all" ? "All networks" : view === "solana" ? "Solana" : "Starknet"}</b>
          <span class="sky__chain-note">{view === "solana" ? `${cluster} · primary` : cluster}</span>
        </span>
        <div class="sky__balance">
          <b class="num">{solAmount}</b>
          <span>SOL</span>
        </div>
        {view === "all" && (
          <div class="sky__split">
            <span class="sky__split-item"><Icon name="chainSolana" size={12} /><b>{solAmount}</b><span>SOL</span></span>
            <span class="sky__split-item"><Icon name="chainStarknet" size={12} /><b>{strkText}</b><span>STRK</span></span>
          </div>
        )}
        {overview?.address && (
          <span class="sky__addr">
            <code>{shortAddr(overview.address)}</code>
            <Copy text={overview.address} bare />
          </span>
        )}
      </Sky>
      {overview && !overview.exists && !overview.error && <p class="muted small">This vault is not on chain yet. Creating it asks the relayer to pay the rent. Both keys are required before anything can leave it.</p>}
      {overview && !overview.exists && <Btn disabled={creating} onClick={create}>Create vault</Btn>}
      {overview && (
        <nav class="tiles" aria-label="Actions">
          <button type="button" class="tile tile--primary" onClick={() => go("sol-send")}>
            <span class="tile__icon"><Icon name="send" size={20} /></span>
            <span class="tile__text"><span class="tile__label">Send</span></span>
          </button>
          <button type="button" class="tile" onClick={() => go("sol-swap")}>
            <span class="tile__icon"><Icon name="swap" size={20} /></span>
            <span class="tile__text"><span class="tile__label">Swap</span></span>
          </button>
          <button type="button" class="tile" onClick={() => setReceiving(true)}>
            <span class="tile__icon"><Icon name="receive" size={20} /></span>
            <span class="tile__text"><span class="tile__label">Receive</span></span>
          </button>
        </nav>
      )}
      {rows > 0 && (
        <ul class="assets" aria-label="Assets">
          {showSol && <AssetLine symbol="SOL" note="Solana" amount={solAmount} chain="chainSolana" />}
          {showSol && overview?.tokens.map((t) => (
            <AssetLine key={t.mint} symbol={t.symbol} note={shortAddr(t.mint)} amount={tokenText(t.amount, t.decimals)} chain="chainSolana" />
          ))}
          {showStrk && selected && <AssetLine symbol="STRK" note="Starknet" amount={strkText} chain="chainStarknet" />}
        </ul>
      )}
      {overview?.error && overview.error !== "locked" && <div class="warn small">{friendlyError(overview.error).text}</div>}
      <Err msg={err} />
    </main>
  );
}

const HIDDEN_LINES = new Set(["Action", "Amount", "You pay", "You receive", "To"]);

export function TxPreview({ preview, onSend, onBack, onDone, confirmLabel = "Sign with Ed25519 + Falcon" }: { preview: SolanaPreview; onSend: () => Promise<string>; onBack: () => void; onDone?: () => void; confirmLabel?: string }) {
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const amount = preview.lines.find((line) => line.label === "Amount" || line.label === "You pay");
  const to = preview.lines.find((line) => line.label === "To");
  const rest = preview.lines.filter((line) => !HIDDEN_LINES.has(line.label));
  const swap = preview.lines.some((line) => line.label === "You receive");
  const creating = preview.lines.some((line) => line.value === "Create the hybrid vault");
  const summary = creating ? "Create the hybrid vault" : swap ? "Swap through the vault" : "Send SOL from the vault";
  const sim = preview.simulation ?? "";
  const simKind = sim.startsWith("Simulation succeeded") ? "ok" : sim.startsWith("Simulation:") ? "bad" : "unknown";
  const simFriendly = sim ? friendlyError(sim) : null;
  const simText = simKind === "ok" ? "Simulation succeeded" : simFriendly?.text || "This cannot be sent yet.";
  const reject = () => { if (preview.holdId) rpc("solanaDrop", { holdId: preview.holdId }); onBack(); };
  const finish = () => (onDone ?? onBack)();
  const solscan = (sig: string) => preview.cluster === "Devnet" ? `https://solscan.io/tx/${sig}?cluster=devnet` : `https://solscan.io/tx/${sig}`;
  return (
    <main>
      <Header title="Review" onBack={reject} right={<span class="preview__cluster">Solana {preview.cluster}</span>} />
      {amount && (
        <div class="summary summary--small">
          <b class="summary__amount num">−{amount.value.replace(/^-/, "")}</b>
          <span class="summary__usd">{summary}</span>
        </div>
      )}
      {!amount && <div class="summary summary--small"><span class="summary__usd">{summary}</span></div>}
      <div class={`sim sim--${simKind}`}>
        <Icon name={simKind === "ok" ? "simOk" : simKind === "bad" ? "simFailed" : "simUnknown"} size={16} />
        <span>
          {simText}
          {simKind === "bad" && simFriendly?.details && <ErrDetails raw={simFriendly.details} />}
        </span>
      </div>
      <section class="preview">
        {to && <div class="preview__row"><span>To</span><b><code title={to.value}>{shortAddr(to.value)}</code></b></div>}
        <div class="preview__row"><span>From vault</span><b><code title={preview.address}>{shortAddr(preview.address)}</code></b></div>
        <div class="preview__row"><span>Fee payer</span><b>{preview.feePayer}</b></div>
        <div class="preview__row"><span>Nonce</span><b>{preview.nonce}</b></div>
        {rest.map((line) => (
          <div class="preview__row" key={line.label}><span>{line.label}</span><b>{line.value}</b></div>
        ))}
        <div class="preview__sigs">
          {preview.signatures.map((name) => <span key={name}>{name}</span>)}
        </div>
      </section>
      <Err msg={err} />
      {done && (
        <>
          <p class="ok-line">Sent</p>
          <div class="preview__row"><span>Signature</span><b><code>{done}</code> <Copy text={done} bare /></b></div>
          <a class="btn ghost" href={solscan(done)} target="_blank" rel="noreferrer">View on Solscan<Icon name="external" size={14} /></a>
        </>
      )}
      <div class="preview-actions">
        {done ? <Btn onClick={finish}>Done</Btn> : (
          <>
            <Btn kind="ghost" onClick={reject}>Reject</Btn>
            <Btn disabled={!preview.holdId} onClick={async () => {
              try { setDone(await onSend()); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
            }}>{confirmLabel}</Btn>
          </>
        )}
      </div>
    </main>
  );
}

function FieldError({ msg }: { msg: string | null }) {
  if (!msg) return null;
  const f = friendlyError(msg);
  return <p class="field-error" role="alert"><Icon name="alert" size={14} /><span>{f.text}{f.details && <ErrDetails raw={f.details} />}</span></p>;
}

export function SolanaSend({ index, accountId = "", onBack, onRefresh }: { index: number; accountId?: string; onBack: () => void; onRefresh?: () => void }) {
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [overview, setOverview] = useState<SolanaOverview | null>(null);
  const [preview, setPreview] = useState<SolanaPreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    let live = true;
    rpc<SolanaOverview>("solanaOverview", { index, accountId }).then((o) => { if (live) setOverview(o); }).catch(() => {});
    return () => { live = false; };
  }, [index, accountId]);
  if (preview) {
    return <TxPreview preview={preview} onBack={() => setPreview(null)} onDone={() => { onRefresh?.(); onBack(); }} onSend={() => rpc("solanaSend", { holdId: preview.holdId })} />;
  }
  const field = err && /address|amount/i.test(err) ? err : null;
  const screen = err && !field ? err : null;
  const missing = overview?.exists === false && !overview.error;
  const balance = overview?.error ? "—" : overview?.exists ? solText(overview.sol) : "0";
  const max = () => {
    if (!overview) return;
    const bal = BigInt(overview.sol || "0");
    const spendable = bal > BigInt(VAULT_RENT) ? bal - BigInt(VAULT_RENT) : 0n;
    setAmount(formatAmount(spendable.toString(), 9));
  };
  const create = async () => {
    setCreating(true); setErr(null);
    try { setPreview(await rpc("solanaCreate", { index, accountId })); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setCreating(false); }
  };
  return (
    <main>
      <Header title="Send SOL" onBack={onBack} />
      <p class="muted small">Leaves the vault only when both Ed25519 and Falcon-512 sign. There is no Ed25519-only send.</p>
      {missing && <p class="notice" role="status"><Icon name="info" size={16} /><span>This vault is not on chain yet. Create it first.</span></p>}
      <div class="sol-amount">
        <div class="sol-amount__top"><span class="label">Amount</span><button type="button" class="btn btn--ghost" onClick={max}>Max</button></div>
        <input id="sol-amt" inputMode="decimal" value={amount} onInput={(e) => setAmount((e.target as HTMLInputElement).value)} placeholder="0" />
        <span class="muted small">Balance: {balance} SOL</span>
      </div>
      <label class="label" for="sol-to">To</label>
      <input id="sol-to" class={`field input--mono${field && /address/i.test(field) ? " input--bad" : ""}`} value={to} onInput={(e) => setTo((e.target as HTMLInputElement).value)} placeholder="Solana address" spellcheck={false} autoCapitalize="off" />
      <FieldError msg={field} />
      <Err msg={screen} />
      {missing ? (
        <Btn disabled={creating} onClick={create}>Create vault</Btn>
      ) : (
        <Btn onClick={async () => {
          setErr(null);
          try { setPreview(await rpc("solanaPrepare", { index, accountId, to: to.trim(), sol: amount })); }
          catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
        }}>Review</Btn>
      )}
    </main>
  );
}

export function SolanaSwap({ index, accountId = "", onBack, onRefresh }: { index: number; accountId?: string; onBack: () => void; onRefresh?: () => void }) {
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [preview, setPreview] = useState<SolanaPreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const usdc = SOLANA_CLUSTERS["mainnet-beta"].usdc;
  if (preview) {
    return <TxPreview preview={preview} onBack={() => setPreview(null)} onDone={() => { onRefresh?.(); onBack(); }} onSend={() => rpc("solanaSend", { holdId: preview.holdId })} />;
  }
  const quoted = quote && Number(quote.inAmount) > 0;
  const rate = quoted ? (Number(quote.outAmount) / 1e6) / (Number(quote.inAmount) / 1e9) : 0;
  const fee = quote?.aetherFee ? aetherFeeLine(quote.aetherFee.amount, quote.aetherFee.decimals, quote.aetherFee.symbol) : null;
  return (
    <main>
      <Header title="Swap" onBack={onBack} />
      <div class="sol-amount">
        <span class="label">SOL to USDC</span>
        <input id="sol-swap" inputMode="decimal" value={amount} onInput={(e) => { setAmount((e.target as HTMLInputElement).value); setQuote(null); }} placeholder="0" />
      </div>
      {quoted && (
        <section class="sol-quote">
          <div class="preview__row"><span>You pay</span><b>{formatAmount(quote.inAmount, 9)} SOL</b></div>
          <div class="preview__row sol-quote__receive"><span>You receive</span><b>{formatAmount(quote.outAmount, 6)} USDC</b></div>
          {fee && <div class="preview__row"><span>{fee.label}</span><b>{fee.value}</b></div>}
          <p class="sol-rate">{`1 SOL ≈ ${rate.toLocaleString("en-US", { maximumFractionDigits: 4 })} USDC`}</p>
        </section>
      )}
      <More summary="Details">
        <p class="muted small">Both Ed25519 and Falcon-512 sign. A route with more than 8 instructions or 32 accounts in one instruction does not fit.</p>
      </More>
      <Err msg={err} />
      {quoted ? (
        <>
          <Btn onClick={async () => {
            setErr(null);
            try { setPreview(await rpc("solanaPrepareSwap", { index, accountId, sol: amount })); }
            catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
          }}>Review</Btn>
          <Btn kind="ghost" onClick={() => quoteNow()}>Get quote</Btn>
        </>
      ) : (
        <Btn disabled={!amount} onClick={() => quoteNow()}>Get quote</Btn>
      )}
    </main>
  );

  async function quoteNow() {
    setErr(null);
    try {
      const lamports = Math.round(Number(amount) * 1e9);
      setQuote(await rpc("jupiterQuote", { inputMint: WSOL, outputMint: usdc, amount: String(lamports) }));
    } catch (e) { setQuote(null); setErr(e instanceof Error ? e.message : String(e)); }
  }
}

function SolanaReceive({ address, label, cluster, onBack }: { address: string; label: string; cluster: string; onBack: () => void }) {
  const groups = address.match(/.{1,4}/g) ?? [address];
  return (
    <main>
      <Header title="Receive" onBack={onBack} />
      <section class="stack receive">
        <div class="receive__plate">
          <AddressQr value={address} />
          <div class="receive__who"><strong>{label}</strong><span class="badge">Solana {cluster}</span></div>
        </div>
        <code class="addr-full" aria-label={address}>{groups.map((group, i) => <span key={i}>{group}</span>)}</code>
        <Copy text={address} label="Copy address" />
        <p class="notice"><Icon name="info" size={16} /><span>Only send tokens on <b>Solana {cluster}</b> to this address. Tokens sent from another network do not arrive here.</span></p>
      </section>
    </main>
  );
}

export function clusterLabel(cluster: SolanaCluster | undefined): string {
  return SOLANA_CLUSTERS[cluster === "devnet" ? "devnet" : "mainnet-beta"].label;
}
