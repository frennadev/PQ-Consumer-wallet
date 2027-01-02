// Edgenet home: ML-DSA-44 address, faucet, and a native v2 SOL transfer.
// Mainnet vault screens stay in multichain.tsx.
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { AddressQr, Btn, Copy, Err, Header, SkyDot, StatusChip, TokenLogo, TokenMark, fmtUsd } from "./components.js";
import { Icon } from "./icons.js";
import { rpc } from "./rpc.js";
import { formatUnits, shortAddr } from "../shared/format.js";
import { totalCaption, type ChainPhase, type PortfolioAsset } from "../shared/portfolio.js";
import type { SolanaCluster } from "../shared/solana-net.js";
import type { AccountView, PublicState } from "../shared/types.js";
import type { ChainView } from "./multichain.js";
import { PortfolioHero } from "./portfolio-view.js";
import { useHomePortfolio } from "./use-portfolio.js";
import { PopupTabs } from "./activity-feed.js";

function solText(lamports: string): string {
  const n = Number(lamports);
  if (!Number.isFinite(n)) return "0";
  return (n / 1e9).toLocaleString("en-US", { maximumFractionDigits: 4 });
}

export function SolanaNetToggle({ cluster, onPick }: { cluster: SolanaCluster | undefined; onPick: (next: "mainnet-beta" | "edgenet" | "vector") => void }) {
  const edgenet = cluster === "edgenet";
  const vector = cluster === "vector";
  return (
    <div class="chain-switch" role="group" aria-label="Solana network">
      <button type="button" aria-pressed={!edgenet && !vector && cluster !== "devnet"} onClick={() => { if (edgenet || vector || cluster === "devnet") onPick("mainnet-beta"); }}>Mainnet</button>
      <button type="button" aria-pressed={edgenet} onClick={() => { if (!edgenet) onPick("edgenet"); }}>Edgenet</button>
      <button type="button" aria-pressed={vector} onClick={() => { if (!vector) onPick("vector"); }}>Vector</button>
    </div>
  );
}

interface Overview {
  clusterLabel: string;
  address: string;
  classicAddress?: string;
  sol: string;
  classicSol?: string;
  error?: string;
}

interface HistoryRow {
  id: string;
  title: string;
  detail: string;
  status: "confirmed" | "failed";
  href: string;
}

interface Preview {
  address: string;
  to: string;
  amount: string;
  bytes: number;
  size: string;
  scheme: string;
  fee: string;
  holdId: string;
}

interface Sent {
  id: string;
  bytes: number;
  size: string;
  href: string;
  scheme: string;
}

interface MigratePreview {
  from: string;
  to: string;
  amount: string;
  tokens: { mint: string; amount: string; decimals: number; program: string }[];
  creates: number;
  bytes: number;
  size: string;
  scheme: string;
  fee: string;
  feePayer: string;
  holdId: string;
}

export function EdgenetHome({
  state, selected, view, onView, go, onActivity, reload, refresh = 0, onRefresh, accountPanel,
}: {
  state: PublicState;
  selected: AccountView | null;
  view: ChainView;
  onView: (v: ChainView) => void;
  go: (name: "settings" | "add") => void;
  onActivity?: () => void;
  reload: (b?: boolean) => Promise<void>;
  refresh?: number;
  onRefresh?: () => void;
  /** Starknet deploy / upgrade cards. Edgenet SOL is never folded into their dollar total. */
  accountPanel?: ComponentChildren;
}) {
  const index = selected?.keyIndex ?? 0;
  const [overview, setOverview] = useState<Overview | null>(null);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [airdropErr, setAirdropErr] = useState<string | null>(null);
  const [airdropNote, setAirdropNote] = useState<string | null>(null);
  const [airdropHref, setAirdropHref] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [tray, setTray] = useState(false);
  const [sending, setSending] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const [migrating, setMigrating] = useState(false);
  const switchNet = async (next: "mainnet-beta" | "edgenet" | "vector") => {
    await rpc("setSettings", { settings: { solanaCluster: next } });
    await reload();
  };

  useEffect(() => {
    let live = true;
    setRefreshing(true);
    rpc<Overview>("edgenetOverview", { index }).then((row) => { if (live) setOverview(row); }).catch((e) => {
      if (live) setErr(e instanceof Error ? e.message : String(e));
    }).finally(() => { if (live) setRefreshing(false); });
    rpc<HistoryRow[]>("edgenetHistory", { index }).then((rows) => { if (live) setHistory(rows); }).catch(() => {});
    return () => { live = false; };
  }, [index, refresh]);

  const solanaPhase: ChainPhase = overview ? "ready" : err ? "error" : "loading";
  const portfolio = useHomePortfolio({
    account: selected,
    solanaNetwork: "testnet",
    solanaPhase,
    lamports: overview?.sol ?? "0",
    tokens: [],
    refresh,
    filter: view,
  });

  if (sending && overview) {
    return <EdgenetSend index={index} from={overview.address} balance={overview.sol} onBack={() => setSending(false)} onDone={() => { setSending(false); setAirdropNote(null); setAirdropHref(null); onRefresh?.(); }} />;
  }
  if (receiving && overview) {
    return <EdgenetReceive address={overview.address} label={selected?.label ?? "Account"} onBack={() => setReceiving(false)} />;
  }
  if (migrating && overview) {
    return <EdgenetMigrate index={index} onBack={() => setMigrating(false)} onDone={() => { setMigrating(false); onRefresh?.(); }} />;
  }

  const amount = overview ? solText(overview.sol) : "";
  const rowText = (asset: PortfolioAsset) => asset.chain === "solana" ? solText(asset.raw) : (() => { try { return formatUnits(asset.raw, asset.decimals, asset.symbol === "ETH" ? 6 : 4); } catch { return "—"; } })();
  const request = async () => {
    setRequesting(true);
    setAirdropErr(null);
    setAirdropNote(null);
    setAirdropHref(null);
    try {
      const row = await rpc<{ signature: string; href: string }>("edgenetAirdrop", { index });
      setAirdropNote("1 SOL requested.");
      setAirdropHref(row.href);
      onRefresh?.();
    } catch (e) {
      setAirdropErr(e instanceof Error ? e.message : String(e));
    } finally {
      setRequesting(false);
    }
  };

  return (
    <main class="home solana-home">
      <header class="topbar">
        {selected ? (
          <button class="acct-pill" aria-haspopup="dialog" aria-expanded={tray} onClick={() => setTray(true)}>
            <SkyDot seed={selected.address} />
            <span class="acct-pill__name">{selected.label}</span>
            <Icon name="chevron" size={14} />
          </button>
        ) : <span />}
        <div class="hdr-right">
          <button class="icon-btn icon-btn--round" title="Refresh" aria-label="Refresh" disabled={refreshing} onClick={() => onRefresh?.()}>{refreshing ? <span class="spinner spinner--xs" aria-hidden="true" /> : <Icon name="rotate" />}</button>
          <button class="icon-btn icon-btn--round" title="Settings" aria-label="Settings" onClick={() => go("settings")}><Icon name="settings" /></button>
          <button class="icon-btn icon-btn--round" title="Lock" aria-label="Lock" onClick={async () => { await rpc("lock"); reload(false); }}><Icon name="lock" /></button>
        </div>
      </header>
      {onActivity && <PopupTabs tab="home" onHome={() => {}} onActivity={onActivity} />}
      <SolanaNetToggle cluster="edgenet" onPick={(next) => { void switchNet(next); }} />
      <PortfolioHero
        seed={overview?.address || "edgenet"}
        totals={portfolio.totals}
        filter={view}
        onFilter={onView}
        status={selected ? <StatusChip a={selected} /> : null}
        caption={totalCaption(portfolio.totals)}
        testnetHero={{ amount: overview ? amount : "—", unit: "SOL", label: "Edgenet · Testnet" }}
        address={overview?.address ? (
          <span class="sky__addr">
            <code>{shortAddr(overview.address)}</code>
            <Copy text={overview.address} bare />
          </span>
        ) : null}
      />
      {accountPanel}
      <p class="notice"><Icon name="info" size={16} /><span>Edgenet SOL is testnet only. It is separate from your mainnet vault and cannot be used on Solana Mainnet.</span></p>
      {portfolio.assets.length > 0 && (
        <ul class="assets" aria-label="Assets">
          {portfolio.assets.map((asset) => (
            <li class="asset" key={asset.id}>
              <span class="asset__mark">
                {asset.symbol === "STRK" || asset.symbol === "ETH" ? <TokenMark token={asset.symbol} symbol={asset.symbol} size={36} /> : <TokenLogo t={{ symbol: asset.symbol }} size={36} />}
                <span class="asset__chain"><Icon name={asset.chain === "solana" ? "chainSolana" : "chainStarknet"} size={10} /></span>
              </span>
              <span class="asset__name">
                <span class="asset__title"><span class="asset__sym">{asset.symbol}</span><span class="badge badge--tiny chain-badge">{asset.chain === "solana" ? "Solana" : "Starknet"}</span></span>
                <small>{asset.chain === "solana" ? "Edgenet · testnet" : asset.symbol === "STRK" ? "Pays network fees" : asset.symbol === "ETH" ? "Ether on Starknet" : "Starknet"}</small>
              </span>
              <span class="asset__value"><b class="num">{rowText(asset)}</b>{asset.usd != null && asset.usd > 0 ? <small class="num">{fmtUsd(asset.usd)}</small> : null}</span>
            </li>
          ))}
        </ul>
      )}
      <nav class="tiles tiles--4" aria-label="Actions">
        <button type="button" class="tile tile--primary" disabled={requesting || !overview} onClick={() => { void request(); }}>
          <span class="tile__icon">{requesting ? <span class="spinner spinner--xs" aria-hidden="true" /> : <Icon name="receive" size={20} />}</span>
          <span class="tile__text"><span class="tile__label">{requesting ? "Requesting…" : "Request 1 SOL"}</span></span>
        </button>
        <button type="button" class="tile" disabled={!overview} onClick={() => setSending(true)}>
          <span class="tile__icon"><Icon name="send" size={20} /></span>
          <span class="tile__text"><span class="tile__label">Send</span></span>
        </button>
        <button type="button" class="tile" disabled={!overview} onClick={() => setReceiving(true)}>
          <span class="tile__icon"><Icon name="receive" size={20} /></span>
          <span class="tile__text"><span class="tile__label">Receive</span></span>
        </button>
        <button type="button" class="tile" onClick={() => onActivity?.()}>
          <span class="tile__icon"><Icon name="history" size={20} /></span>
          <span class="tile__text"><span class="tile__label">Activity</span></span>
        </button>
      </nav>
      <section class="stack" aria-label="Migrate wallet">
        <p class="muted small">Move Edgenet SOL and tokens from this account's Ed25519 address to the ML-DSA-44 address in one transaction.</p>
        {overview?.classicAddress && <p class="muted small">Ed25519 <code>{shortAddr(overview.classicAddress)}</code>{overview.classicSol ? ` · ${solText(overview.classicSol)} SOL` : ""}</p>}
        <Btn disabled={!overview} onClick={() => setMigrating(true)}>Migrate wallet to ML-DSA-44</Btn>
      </section>
      {airdropNote && <p class="muted small" role="status">{airdropNote} {airdropHref && <a class="link" href={airdropHref} target="_blank" rel="noreferrer">View on Explorer</a>}</p>}
      <Err msg={airdropErr} />
      {overview?.error && <div class="warn small">{overview.error}</div>}
      <Err msg={err} />
      <section aria-label="Recent activity">
        <span class="label">Recent</span>
        {history.length === 0 ? <p class="muted small">Recent Edgenet transactions for this address show up here.</p> : (
          <ul class="assets">
            {history.map((row) => (
              <li class="asset" key={row.id}>
                <span class="asset__name"><span>{row.title}</span><small>{row.detail}</small></span>
                <span class="asset__value"><a class="link" href={row.href} target="_blank" rel="noreferrer">Explorer</a></span>
              </li>
            ))}
          </ul>
        )}
      </section>
      {tray && selected && (
        <div class="tray" onClick={() => setTray(false)}>
          <div class="tray__sheet" role="dialog" aria-modal="true" aria-label="Accounts" onClick={(e) => e.stopPropagation()}>
            <div class="tray__head">
              <h2>Accounts</h2>
              <button class="icon-btn" aria-label="Close" onClick={() => setTray(false)}><Icon name="x" /></button>
            </div>
            <ul class="tray__list">
              {state.accounts.map((a) => (
                <li key={a.id}>
                  <button class={`acct-row${a.id === selected.id ? " is-on" : ""}`} onClick={async () => {
                    setTray(false);
                    if (a.id !== selected.id) { await rpc("select", { id: a.id }); reload(); }
                  }}>
                    <SkyDot seed={a.address} size={32} />
                    <span class="acct-row__name">{a.label}<small>Starknet <code>{shortAddr(a.address)}</code></small></span>
                    {a.id === selected.id && <Icon name="check" size={16} />}
                  </button>
                </li>
              ))}
            </ul>
            <Btn kind="ghost" icon="plus" onClick={() => { setTray(false); go("add"); }}>Add account</Btn>
          </div>
        </div>
      )}
    </main>
  );
}

function EdgenetReceive({ address, label, onBack }: { address: string; label: string; onBack: () => void }) {
  const groups = address.match(/.{1,4}/g) ?? [address];
  return (
    <main>
      <Header title="Receive" onBack={onBack} />
      <section class="stack receive">
        <div class="receive__plate">
          <AddressQr value={address} />
          <div class="receive__who"><strong>{label}</strong><span class="badge badge--warn">Edgenet · Testnet</span></div>
        </div>
        <code class="addr-full" aria-label={address}>{groups.map((group, i) => <span key={i}>{group}</span>)}</code>
        <Copy text={address} label="Copy address" />
        <p class="notice"><Icon name="info" size={16} /><span>Only send Edgenet SOL to this address. Mainnet SOL sent here does not arrive.</span></p>
      </section>
    </main>
  );
}

function EdgenetSend({ index, from, balance, onBack, onDone }: { index: number; from: string; balance: string; onBack: () => void; onDone: () => void }) {
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [sent, setSent] = useState<Sent | null>(null);
  const [status, setStatus] = useState<"pending" | "confirmed" | "failed" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!sent) return;
    let live = true;
    let tries = 0;
    const tick = async () => {
      try {
        const row = await rpc<{ status: "pending" | "confirmed" | "failed" }>("solanaStatus", { signature: sent.id });
        if (!live) return;
        setStatus(row.status);
        if (row.status !== "pending") return;
      } catch {
        if (live) setStatus("pending");
      }
      if (live && ++tries < 30) setTimeout(tick, 2000);
    };
    setStatus("pending");
    void tick();
    return () => { live = false; };
  }, [sent?.id]);

  const review = async () => {
    setBusy(true);
    setErr(null);
    try {
      setPreview(await rpc<Preview>("edgenetPrepare", { index, to: to.trim(), sol: amount.trim() }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    const failed = status === "failed";
    return (
      <main>
        <Header title="Sent" onBack={onDone} />
        <section class="result">
          <span class={`result__icon${failed ? " result__icon--bad" : status === "confirmed" ? "" : " result__icon--wait"}`}><Icon name={failed ? "alert" : "check"} size={28} /></span>
          <h2 class="result__title">{failed ? "Failed" : status === "confirmed" ? "Confirmed" : "Submitted"}</h2>
          <p class="tx-state" role="status">
            {status === "confirmed" ? "Confirmed on Edgenet." : failed ? "Edgenet rejected this transaction." : "Waiting for Edgenet."}
          </p>
          <div class="preview preview--plain">
            <div class="preview__row"><span>Signature</span><b>{sent.scheme}</b></div>
            <div class="preview__row"><span>Size</span><b>{sent.size}</b></div>
          </div>
          <span class="addr-cell"><code title={sent.id}>{shortAddr(sent.id)}</code><Copy text={sent.id} bare what="transaction" /></span>
          <a class="btn ghost" href={sent.href} target="_blank" rel="noreferrer">View on Explorer<Icon name="external" size={14} /></a>
          <Btn onClick={onDone}>Done</Btn>
        </section>
      </main>
    );
  }

  if (preview) {
    return (
      <main>
        <Header title="Review" onBack={() => { rpc("edgenetDrop", { holdId: preview.holdId }); setPreview(null); }} right={<span class="badge badge--warn">Edgenet · Testnet</span>} />
        <div class="summary summary--small">
          <b class="summary__amount num">−{preview.amount}</b>
          <span class="summary__usd">Send test SOL</span>
        </div>
        <section class="preview preview--plain">
          <div class="preview__row"><span>To</span><b><code title={preview.to}>{shortAddr(preview.to)}</code></b></div>
          <div class="preview__row"><span>From</span><b><code title={preview.address}>{shortAddr(preview.address)}</code></b></div>
          <div class="preview__row"><span>Signature</span><b>{preview.scheme}</b></div>
          <div class="preview__row"><span>Size</span><b>{preview.size}</b></div>
          <div class="preview__row"><span>Network fee</span><b>{preview.fee}</b></div>
        </section>
        <p class="muted small">This address pays the fee in Edgenet SOL. {preview.bytes.toLocaleString("en-US")} bytes.</p>
        <Err msg={err} />
        <div class="preview-actions">
          <Btn kind="ghost" onClick={() => { rpc("edgenetDrop", { holdId: preview.holdId }); setPreview(null); }}>Reject</Btn>
          <Btn disabled={busy} onClick={async () => {
            setBusy(true);
            setErr(null);
            try { setSent(await rpc<Sent>("edgenetSend", { holdId: preview.holdId })); }
            catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
            finally { setBusy(false); }
          }}>{busy ? "Signing…" : "Sign with ML-DSA-44"}</Btn>
        </div>
      </main>
    );
  }

  return (
    <main>
      <Header title="Send" onBack={onBack} right={<span class="badge badge--warn">Edgenet · Testnet</span>} />
      <section class="stack">
        <label class="label" for="edge-amount">Amount</label>
        <input id="edge-amount" class="field" inputMode="decimal" value={amount} placeholder="0" onInput={(e) => setAmount((e.target as HTMLInputElement).value)} />
        <p class="muted small">Balance {solText(balance)} SOL</p>
        <label class="label" for="edge-to">To</label>
        <input id="edge-to" class="field input--mono" value={to} placeholder="Address" spellcheck={false} onInput={(e) => setTo((e.target as HTMLInputElement).value)} />
        <Err msg={err} />
        <Btn disabled={busy || !amount.trim() || !to.trim()} onClick={() => { void review(); }}>{busy ? "Preparing…" : "Review"}</Btn>
        <p class="muted small">From <code>{shortAddr(from)}</code></p>
      </section>
    </main>
  );
}

function tokenText(amount: string, decimals: number): string {
  try {
    const raw = BigInt(amount);
    const scale = 10n ** BigInt(Math.max(0, decimals));
    const whole = raw / scale;
    const frac = (raw % scale).toString().padStart(Math.max(0, decimals), "0").replace(/0+$/, "");
    return frac ? `${whole.toString()}.${frac}` : whole.toString();
  } catch {
    return amount;
  }
}

function EdgenetMigrate({ index, onBack, onDone }: { index: number; onBack: () => void; onDone: () => void }) {
  const [preview, setPreview] = useState<MigratePreview | null>(null);
  const [sent, setSent] = useState<Sent | null>(null);
  const [status, setStatus] = useState<"pending" | "confirmed" | "failed" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setBusy(true);
    rpc<MigratePreview>("edgenetMigratePrepare", { index }).then((row) => { if (live) setPreview(row); }).catch((e) => {
      if (live) setErr(e instanceof Error ? e.message : String(e));
    }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [index]);

  useEffect(() => {
    if (!sent) return;
    let live = true;
    let tries = 0;
    const tick = async () => {
      try {
        const row = await rpc<{ status: "pending" | "confirmed" | "failed" }>("solanaStatus", { signature: sent.id });
        if (!live) return;
        setStatus(row.status);
        if (row.status !== "pending") return;
      } catch {
        if (live) setStatus("pending");
      }
      if (live && ++tries < 30) setTimeout(tick, 2000);
    };
    setStatus("pending");
    void tick();
    return () => { live = false; };
  }, [sent?.id]);

  if (sent) {
    const failed = status === "failed";
    return (
      <main>
        <Header title="Migrated" onBack={onDone} />
        <section class="result">
          <span class={`result__icon${failed ? " result__icon--bad" : status === "confirmed" ? "" : " result__icon--wait"}`}><Icon name={failed ? "alert" : "check"} size={28} /></span>
          <h2 class="result__title">{failed ? "Failed" : status === "confirmed" ? "Confirmed" : "Submitted"}</h2>
          <p class="tx-state" role="status">
            {status === "confirmed" ? "Confirmed on Edgenet." : failed ? "Edgenet rejected this transaction." : "Waiting for Edgenet."}
          </p>
          <div class="preview">
            <div class="preview__row"><span>Signature</span><b>{sent.scheme}</b></div>
            <div class="preview__row"><span>Size</span><b>{sent.size}</b></div>
          </div>
          <span class="addr-cell"><code title={sent.id}>{shortAddr(sent.id)}</code><Copy text={sent.id} bare what="transaction" /></span>
          <a class="btn ghost" href={sent.href} target="_blank" rel="noreferrer">View on Explorer<Icon name="external" size={14} /></a>
          <Btn onClick={onDone}>Done</Btn>
        </section>
      </main>
    );
  }

  return (
    <main>
      <Header title="Migrate" onBack={() => { if (preview) rpc("edgenetDrop", { holdId: preview.holdId }); onBack(); }} right={<span class="badge badge--warn">Edgenet · Testnet</span>} />
      {!preview && !err && <p class="muted small">Preparing the migration…</p>}
      {preview && (
        <>
          <div class="summary summary--small">
            <b class="summary__amount num">{preview.amount}</b>
            <span class="summary__usd">Move to ML-DSA-44</span>
          </div>
          <section class="preview">
            <div class="preview__row"><span>From Ed25519</span><b><code title={preview.from}>{shortAddr(preview.from)}</code></b></div>
            <div class="preview__row"><span>To ML-DSA-44</span><b><code title={preview.to}>{shortAddr(preview.to)}</code></b></div>
            <div class="preview__row"><span>Fee payer</span><b><code title={preview.feePayer}>{shortAddr(preview.feePayer)}</code></b></div>
            <div class="preview__row"><span>Tokens</span><b>{preview.tokens.length ? `${preview.tokens.length}` : "None"}</b></div>
            {preview.tokens.map((token) => (
              <div class="preview__row" key={token.mint}><span>{shortAddr(token.mint)}</span><b>{tokenText(token.amount, token.decimals)}</b></div>
            ))}
            <div class="preview__row"><span>New token accounts</span><b>{preview.creates}</b></div>
            <div class="preview__row"><span>Signature</span><b>{preview.scheme}</b></div>
            <div class="preview__row"><span>Size</span><b>{preview.size}</b></div>
            <div class="preview__row"><span>Network fee</span><b>{preview.fee}</b></div>
          </section>
          <p class="muted small">This transaction is {preview.bytes.toLocaleString("en-US")} bytes. Recipient token accounts are created for the off-curve ML-DSA-44 owner.</p>
        </>
      )}
      <Err msg={err} />
      <div class="preview-actions">
        <Btn kind="ghost" onClick={() => { if (preview) rpc("edgenetDrop", { holdId: preview.holdId }); onBack(); }}>Reject</Btn>
        <Btn disabled={busy || !preview} onClick={async () => {
          if (!preview) return;
          setBusy(true);
          setErr(null);
          try { setSent(await rpc<Sent>("edgenetMigrateSend", { holdId: preview.holdId })); }
          catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
          finally { setBusy(false); }
        }}>{busy ? "Signing…" : "Sign and migrate"}</Btn>
      </div>
    </main>
  );
}
