// Vector mode on Devnet: same-address upgrade from Ed25519 to ML-DSA-44.
// Mainnet home stays on the Falcon vault until mainnet Vector is live and audited.
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Btn, Copy, Err, Header, SkyDot } from "./components.js";
import { Icon } from "./icons.js";
import { SolanaNetToggle } from "./edgenet.js";
import { rpc } from "./rpc.js";
import { formatUnits, shortAddr } from "../shared/format.js";
import { totalCaption, type ChainPhase } from "../shared/portfolio.js";
import type { AccountView, PublicState } from "../shared/types.js";
import type { ChainView } from "./multichain.js";
import { PortfolioHero } from "./portfolio-view.js";
import { useHomePortfolio } from "./use-portfolio.js";
import { VECTOR_PROTOTYPE_LABEL, vectorExplorerAddress } from "../shared/vector-mode.js";
import { PopupTabs } from "./activity-feed.js";
import { SolanaSignCard } from "./sign-preview.js";
import type { SignPreviewJson } from "../shared/solana-preview.js";

interface ProgramPresence { id: string; deployed: boolean }

interface Overview {
  label: string;
  vectorAddress: string;
  systemAddress: string;
  feePayer: string;
  vectorLamports: string;
  systemLamports: string;
  feePayerLamports: string;
  verifier: "Ed25519" | "ML-DSA-44" | "other" | "uninitialized";
  initialized: boolean;
  programs: { vector: ProgramPresence; ed25519: ProgramPresence; mldsa44: ProgramPresence };
  error?: string;
}

interface Receipt { signature: string; href: string; verifier?: string }

interface Migration {
  signature: string;
  href: string;
  address: string;
  systemAddress: string;
  systemLamportsBefore: string;
  systemLamportsAfter: string;
  vectorLamportsBefore: string;
  vectorLamportsAfter: string;
  verifier: string;
}

interface MigratePreview {
  holdId: string;
  addressBefore: string;
  addressAfter: string;
  systemAddressBefore: string;
  systemAddressAfter: string;
  verifierBefore: "Ed25519";
  verifierAfter: "ML-DSA-44";
  sameAddress: true;
  sameSystemAddress: true;
  feePayer: string;
  preview: SignPreviewJson;
}

function solText(lamports: string): string {
  try { return formatUnits(lamports || "0", 9, 4); }
  catch { return "0"; }
}

function Fact({ label, value, href }: { label: string; value: string; href?: string }) {
  return (
    <div class="vector-fact">
      <span>{label}</span>
      <b>
        <code title={value}>{shortAddr(value)}</code>
        <Copy text={value} bare />
        {href && <a href={href} target="_blank" rel="noreferrer">Explorer</a>}
      </b>
    </div>
  );
}

function SameAddressCard({ preview }: { preview: MigratePreview }) {
  return (
    <section class="vector-same" aria-label="Same address guarantee">
      <div class="vector-same__row"><span>Address before</span><b><code title={preview.addressBefore}>{shortAddr(preview.addressBefore)}</code></b></div>
      <div class="vector-same__row"><span>Address after</span><b><code title={preview.addressAfter}>{shortAddr(preview.addressAfter)}</code></b></div>
      <div class="vector-same__row"><span>Verifier before</span><b>{preview.verifierBefore}</b></div>
      <div class="vector-same__row"><span>Verifier after</span><b>{preview.verifierAfter}</b></div>
      <p class="small muted">The Solana address and balances stay the same. Only the verifier changes from Ed25519 to ML-DSA-44.</p>
    </section>
  );
}

function VectorUpgrade({
  index, onBack, onDone,
}: {
  index: number;
  onBack: () => void;
  onDone: (row: Migration) => void;
}) {
  const [preview, setPreview] = useState<MigratePreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ack, setAck] = useState(false);

  useEffect(() => {
    let live = true;
    setBusy(true);
    rpc<MigratePreview>("vectorMigratePrepare", { index }).then((row) => { if (live) setPreview(row); }).catch((e) => {
      if (live) setErr(e instanceof Error ? e.message : String(e));
    }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [index]);

  const drop = () => { if (preview?.holdId) rpc("vectorMigrateDrop", { holdId: preview.holdId }).catch(() => {}); };

  return (
    <main class="home solana-home vector-home">
      <Header title="Upgrade to ML-DSA-44" onBack={() => { drop(); onBack(); }} right={<span class="badge badge--warn">Vector · Devnet</span>} />
      {!preview && !err && <p class="muted small">Preparing the upgrade...</p>}
      {preview && (
        <>
          <div class="summary summary--small">
            <b class="summary__amount">Same address</b>
            <span class="summary__usd">Ed25519 to ML-DSA-44</span>
          </div>
          <SameAddressCard preview={preview} />
          <SolanaSignCard preview={preview.preview} loading={false} />
          {preview.preview.needsAck && (
            <label class="care-check">
              <input type="checkbox" checked={ack} onChange={(e) => setAck((e.target as HTMLInputElement).checked)} />
              <span>I have read this warning and still want to approve.</span>
            </label>
          )}
        </>
      )}
      <Err msg={err} />
      <div class="preview-actions">
        <Btn kind="ghost" onClick={() => { drop(); onBack(); }}>Reject</Btn>
        <Btn disabled={busy || !preview || (!!preview.preview.needsAck && !ack)} onClick={async () => {
          if (!preview) return;
          setBusy(true);
          setErr(null);
          try { onDone(await rpc<Migration>("vectorMigrateSend", { holdId: preview.holdId })); }
          catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
          finally { setBusy(false); }
        }}>{busy ? "Signing..." : "Sign and upgrade"}</Btn>
      </div>
    </main>
  );
}

export function VectorHome({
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
  accountPanel?: ComponentChildren;
}) {
  const index = selected?.keyIndex ?? 0;
  const [overview, setOverview] = useState<Overview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [migration, setMigration] = useState<Migration | null>(null);
  const [tray, setTray] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [amount, setAmount] = useState("0.001");
  const [to, setTo] = useState("");
  const [fund, setFund] = useState("0.05");

  const load = () => {
    let live = true;
    setRefreshing(true);
    rpc<Overview>("vectorOverview", { index }).then((row) => {
      if (!live) return;
      setOverview(row);
      setTo((current) => current || row.feePayer);
      if (row.error) setErr(row.error);
    }).catch((e) => { if (live) setErr(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (live) setRefreshing(false); });
    return () => { live = false; };
  };

  useEffect(() => load(), [index, refresh]);

  const solanaPhase: ChainPhase = overview ? (overview.error ? "error" : "ready") : err ? "error" : "loading";
  const portfolio = useHomePortfolio({
    account: selected,
    solanaNetwork: "testnet",
    solanaPhase,
    lamports: overview?.systemLamports ?? "0",
    tokens: [],
    refresh,
    filter: view,
  });

  const run = async (work: () => Promise<void>) => {
    setErr(null);
    setNote(null);
    try { await work(); onRefresh?.(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  };

  const verifier = overview?.verifier ?? "uninitialized";
  const readyEd = overview?.initialized && verifier === "Ed25519";
  const readyMl = overview?.initialized && verifier === "ML-DSA-44";
  const programLive = overview?.programs.vector.deployed === true;

  if (upgrading) {
    return (
      <VectorUpgrade
        index={index}
        onBack={() => setUpgrading(false)}
        onDone={(row) => {
          setUpgrading(false);
          setMigration(row);
          setReceipt(row);
          setNote("Verifier is now ML-DSA-44. The address did not change.");
          onRefresh?.();
        }}
      />
    );
  }

  return (
    <main class="home solana-home vector-home">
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
      <SolanaNetToggle cluster="vector" onPick={async (next) => { await rpc("setSettings", { settings: { solanaCluster: next } }); await reload(); }} />
      <p class="vector-kicker">{VECTOR_PROTOTYPE_LABEL}</p>
      {tray && selected && (
        <div class="tray" onClick={() => setTray(false)}>
          <div class="tray__sheet" role="dialog" aria-modal="true" aria-label="Accounts" onClick={(e) => e.stopPropagation()}>
            <div class="tray__head">
              <h2>Accounts</h2>
              <button class="icon-btn" aria-label="Close" onClick={() => setTray(false)}><Icon name="x" /></button>
            </div>
            <p class="small muted">Vector uses its own Devnet addresses. Switching back to Mainnet restores the Falcon-512 vault.</p>
            <Btn kind="ghost" onClick={() => { setTray(false); go("add"); }}>Add account</Btn>
          </div>
        </div>
      )}
      <PortfolioHero
        seed={overview?.vectorAddress || "vector"}
        totals={portfolio.totals}
        filter={view}
        onFilter={onView}
        caption={totalCaption(portfolio.totals)}
        testnetHero={{ amount: overview ? solText(overview.systemLamports) : "0", unit: "SOL", label: "Vector · Devnet" }}
        address={overview ? (
          <span class="sky__addr">
            <code>{shortAddr(overview.systemAddress)}</code>
            <Copy text={overview.systemAddress} bare />
          </span>
        ) : null}
      />
      {accountPanel}
      <p class="notice"><Icon name="info" size={16} /><span>These verifiers are in audit. This mode uses Solana Devnet only, so mainnet funds are not involved. Devnet SOL stays out of the mainnet total.</span></p>
      {overview && (
        <p class="small muted vector-programs">
          {overview.programs.ed25519.deployed ? "Ed25519 verifier is on Devnet." : "Ed25519 verifier was not found on Devnet."}
          {" "}
          {overview.programs.mldsa44.deployed ? "ML-DSA-44 verifier is on Devnet." : "ML-DSA-44 verifier was not found on Devnet."}
          {" "}
          {programLive ? "Vector program is on Devnet." : "Vector program is not on Devnet yet, so initialize cannot land until it is deployed."}
        </p>
      )}

      <section class="vector-card">
        <div class="vector-card__head">
          <h2>Vector account</h2>
          <span class={`badge ${verifier === "ML-DSA-44" ? "badge--ours" : "badge--warn"}`}>
            {verifier === "uninitialized" ? "Not initialized" : verifier === "Ed25519" ? "Ed25519" : verifier === "ML-DSA-44" ? "ML-DSA-44" : verifier}
          </span>
        </div>
        {overview && (
          <div class="vector-facts">
            <Fact label="Vector address" value={overview.vectorAddress} href={vectorExplorerAddress(overview.vectorAddress)} />
            <Fact label="System address" value={overview.systemAddress} href={vectorExplorerAddress(overview.systemAddress)} />
            <Fact label="Fee payer" value={overview.feePayer} href={vectorExplorerAddress(overview.feePayer)} />
            <p class="small muted">The fee payer is a separate Ed25519 key. It pays Devnet fees and rent. It is not the Vector address, and it is not the mainnet vault key.</p>
            <p class="vector-balances">
              <span>System SOL <b class="num">{solText(overview.systemLamports)}</b></span>
              <span>Account <b class="num">{solText(overview.vectorLamports)}</b></span>
              <span>Fee payer <b class="num">{solText(overview.feePayerLamports)}</b></span>
            </p>
          </div>
        )}
      </section>

      {readyEd && (
        <section class="vector-upgrade" aria-label="Upgrade to ML-DSA-44">
          <h2>Upgrade to ML-DSA-44</h2>
          <p class="small muted">One tap keeps this Solana address and its balances. The verifier changes from Ed25519 to ML-DSA-44.</p>
          <Btn onClick={() => { setErr(null); setUpgrading(true); }}>Upgrade to ML-DSA-44</Btn>
        </section>
      )}
      {readyMl && (
        <p class="ok-line" role="status">This Vector account already uses ML-DSA-44. The address is unchanged.</p>
      )}

      <section class="stack">
        <h2>Create and fund</h2>
        <Btn kind="ghost" onClick={() => run(async () => {
          const row = await rpc<Receipt>("vectorAirdrop", { index });
          setReceipt(row);
          setNote("1 SOL requested for the fee payer.");
        })}>Devnet airdrop</Btn>
        <Btn disabled={!overview || overview.initialized} onClick={() => run(async () => {
          const row = await rpc<Receipt>("vectorInitialize", { index });
          setReceipt(row);
          setNote("Vector account initialized. The active verifier is Ed25519.");
        })}>Initialize on Devnet</Btn>
        <label class="label" for="vector-fund">SOL from the fee payer to the system address</label>
        <input id="vector-fund" class="field" inputMode="decimal" value={fund} onInput={(e) => setFund((e.target as HTMLInputElement).value)} />
        <Btn kind="ghost" onClick={() => run(async () => {
          const row = await rpc<Receipt>("vectorFund", { index, sol: fund.trim() });
          setReceipt(row);
          setNote("Moved Devnet SOL onto the Vector system address. The fee payer paid the fee.");
        })}>Fund Vector address</Btn>
      </section>

      <section class="stack">
        <h2>Test transfer</h2>
        <label class="label" for="vector-to">To</label>
        <input id="vector-to" class="field input--mono" spellcheck={false} value={to} onInput={(e) => setTo((e.target as HTMLInputElement).value)} />
        <label class="label" for="vector-amount">Amount (SOL)</label>
        <input id="vector-amount" class="field" inputMode="decimal" value={amount} onInput={(e) => setAmount((e.target as HTMLInputElement).value)} />
        <Btn disabled={!readyEd && !readyMl} onClick={() => run(async () => {
          const row = await rpc<Receipt>("vectorTransfer", { index, to: to.trim(), sol: amount.trim() });
          setReceipt(row);
          setNote(row.verifier === "ML-DSA-44"
            ? "Sent with ML-DSA-44. The transaction asked for 600,000 compute units."
            : "Sent with the Ed25519 verifier.");
        })}>{readyMl ? "Send test SOL with ML-DSA-44" : "Send test SOL with Ed25519"}</Btn>
      </section>

      {migration && (
        <div class="ok-box" role="status">
          <span>Same Vector address <code>{shortAddr(migration.address)}</code>.</span>
          <span>Same system address <code>{shortAddr(migration.systemAddress)}</code>.</span>
          <span>System SOL before {solText(migration.systemLamportsBefore)}, after {solText(migration.systemLamportsAfter)}. {migration.systemLamportsBefore === migration.systemLamportsAfter ? "That balance did not change." : "That balance changed."}</span>
          <span>Vector account lamports before {solText(migration.vectorLamportsBefore)}, after {solText(migration.vectorLamportsAfter)}. The fee payer added the rent for the ML-DSA-44 key into this account.</span>
          <span>Active verifier: {migration.verifier}.</span>
          <a href={migration.href} target="_blank" rel="noreferrer">View migrate on Solana Explorer</a>
        </div>
      )}

      <Btn kind="ghost" onClick={() => onActivity?.()}>Activity</Btn>
      {note && <p class="ok-line" role="status">{note}</p>}
      {receipt && <p class="small"><a href={receipt.href} target="_blank" rel="noreferrer">View transaction on Solana Explorer</a></p>}
      <Err msg={err} />
    </main>
  );
}
