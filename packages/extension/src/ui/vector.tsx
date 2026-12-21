// Opt-in Blueshift Vector prototype. Devnet only, beside the Falcon vault and Edgenet.
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Btn, Copy, Err, SkyDot } from "./components.js";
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
        testnetHero={{ amount: overview ? solText(overview.systemLamports) : "—", unit: "SOL", label: "Prototype · Devnet" }}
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

      <section class="stack">
        <h2>1. Create and fund</h2>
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
        <h2>2. Test transfer</h2>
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

      <section class="stack vector-rotate">
        <h2>3. Rotate the key</h2>
        <p class="small muted">One transaction, signed by the current Ed25519 key, swaps the verifier to ML-DSA-44. The Vector address and the system address stay the same. The new key does not sign this step. The fee payer covers the extra rent, about 0.16 SOL, because the ML-DSA-44 account is larger.</p>
        <Btn disabled={!readyEd} onClick={() => run(async () => {
          const row = await rpc<Migration>("vectorMigrate", { index });
          setMigration(row);
          setReceipt(row);
          setNote("Verifier is now ML-DSA-44.");
        })}>Rotate key to ML-DSA-44</Btn>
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
      </section>

      <Btn kind="ghost" onClick={() => onActivity?.()}>Activity</Btn>
      {note && <p class="ok-line" role="status">{note}</p>}
      {receipt && <p class="small"><a href={receipt.href} target="_blank" rel="noreferrer">View transaction on Solana Explorer</a></p>}
      <Err msg={err} />
    </main>
  );
}
