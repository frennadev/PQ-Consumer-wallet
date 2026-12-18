// Solana Edgenet home. Mainnet vault screens stay in multichain.tsx. Transfers
// here are native ML-DSA-44 transactions and pay their own test SOL fee.
import { useEffect, useState } from "preact/hooks";
import { ChainSwitcher, SolanaNetworkToggle, type ChainView } from "./multichain.js";
import { AddressQr, Btn, Copy, Err, Header, Sky, SkyDot } from "./components.js";
import { Icon } from "./icons.js";
import { rpc } from "./rpc.js";
import { friendlyError } from "../shared/errors.js";
import { shortAddr } from "../shared/format.js";
import { edgenetExplorerAddress, formatLamports } from "../shared/solana-net.js";
import type { AccountView, PublicState } from "../shared/types.js";

interface EdgenetAccount {
  address: string;
  sol: string;
  clusterLabel: string;
}

interface EdgenetPreview {
  holdId: string;
  address: string;
  to: string;
  amount: string;
  fee: string;
  bytes: number;
  sizeLabel: string;
  scheme: string;
  cluster: string;
}

interface EdgenetSent {
  signature: string;
  bytes: number;
  sizeLabel: string;
  explorer: string;
}

interface HistoryRow {
  signature: string;
  status: "confirmed" | "failed";
  title: string;
  detail: string;
  explorer: string;
}

const SCHEME = "ML-DSA-44 (Native v2)";

export function EdgenetHome({
  state, selected, view, onView, go, reload, refresh = 0, onRefresh,
}: {
  state: PublicState;
  selected: AccountView | null;
  view: ChainView;
  onView: (v: ChainView) => void;
  go: (name: "settings" | "add") => void;
  reload: (b?: boolean) => Promise<void>;
  refresh?: number;
  onRefresh?: () => void;
}) {
  const [account, setAccount] = useState<EdgenetAccount | null>(null);
  const [rows, setRows] = useState<HistoryRow[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [tray, setTray] = useState(false);
  const [screen, setScreen] = useState<"home" | "send" | "receive">("home");
  const index = selected?.keyIndex ?? 0;
  const accountId = selected?.id ?? "";

  const load = () => {
    if (!state.unlocked) return;
    setRefreshing(true);
    rpc<EdgenetAccount>("edgenetAccount", { accountId, index })
      .then((row) => { setAccount(row); setErr(null); })
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setRefreshing(false));
    rpc<HistoryRow[]>("edgenetHistory", { accountId, index }).then(setRows).catch(() => {});
  };

  useEffect(() => { load(); }, [accountId, index, refresh, state.unlocked]);

  if (screen === "send" && account) {
    return <EdgenetSend account={account} accountId={accountId} index={index} onBack={() => { setScreen("home"); load(); }} onRefresh={onRefresh} />;
  }
  if (screen === "receive" && account) {
    return <EdgenetReceive address={account.address} label={selected?.label ?? "Account"} onBack={() => setScreen("home")} />;
  }

  const solText = account ? formatLamports(BigInt(account.sol || "0")) : "";
  const strk = selected?.balances?.STRK;
  const strkText = strk ? (Number(strk) / 1e18).toLocaleString("en-US", { maximumFractionDigits: 4 }) : "0";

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
          <button class="icon-btn icon-btn--round" title="Refresh" aria-label="Refresh" disabled={refreshing} onClick={() => { onRefresh?.(); load(); }}>{refreshing ? <span class="spinner spinner--xs" aria-hidden="true" /> : <Icon name="rotate" />}</button>
          <button class="icon-btn icon-btn--round" title="Settings" aria-label="Settings" onClick={() => go("settings")}><Icon name="settings" /></button>
          <button class="icon-btn icon-btn--round" title="Lock" aria-label="Lock" onClick={async () => { await rpc("lock"); reload(false); }}><Icon name="lock" /></button>
        </div>
      </header>
      <ChainSwitcher view={view} onChange={onView} />
      <SolanaNetworkToggle cluster={state.settings.solanaCluster} reload={reload} />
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
                  <button class={`acct-row${a.id === selected.id ? " is-on" : ""}`} aria-current={a.id === selected.id || undefined} onClick={async () => {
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
      <Sky seed={account?.address || selected?.address || "edgenet"} lights="one">
        <span class="sky__chain">
          <b>Solana</b>
          <span class="badge badge--warn">Edgenet · Testnet</span>
        </span>
        <div class="sky__balance">
          <b class="num">{account ? solText : <span class="skeleton" style={{ width: "5ch" }} />}</b>
          <span>SOL</span>
        </div>
        {account?.address && (
          <span class="sky__addr">
            <code>{shortAddr(account.address)}</code>
            <Copy text={account.address} bare />
          </span>
        )}
      </Sky>
      <p class="notice"><Icon name="info" size={16} /><span>Test SOL on Solana Edgenet. It is separate from Mainnet SOL.</span></p>
      <Faucet accountId={accountId} index={index} disabled={!account} onDone={() => { onRefresh?.(); load(); }} />
      {account && (
        <nav class="tiles tiles--2" aria-label="Actions">
          <button type="button" class="tile tile--primary" onClick={() => setScreen("send")}>
            <span class="tile__icon"><Icon name="send" size={20} /></span>
            <span class="tile__text"><span class="tile__label">Send</span></span>
          </button>
          <button type="button" class="tile" onClick={() => setScreen("receive")}>
            <span class="tile__icon"><Icon name="receive" size={20} /></span>
            <span class="tile__text"><span class="tile__label">Receive</span></span>
          </button>
        </nav>
      )}
      {view === "all" && selected && <p class="muted small">Starknet {strkText} STRK on this account.</p>}
      <section aria-label="Recent activity">
        <span class="label">Recent</span>
        {rows.length === 0 ? <p class="muted small">Edgenet transactions for this address show up here.</p> : (
          <ul class="assets">
            {rows.map((row) => (
              <li class="asset" key={row.signature}>
                <span class="asset__name"><span>{row.title}</span><small>{row.detail}</small></span>
                <span class="asset__value"><a class="link" href={row.explorer} target="_blank" rel="noreferrer">Explorer</a></span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <Err msg={err ? friendlyError(err).text : null} />
    </main>
  );
}

function Faucet({ accountId, index, disabled, onDone }: { accountId: string; index: number; disabled: boolean; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  return (
    <section class="stack" aria-label="Faucet">
      <button class="btn" type="button" disabled={disabled || busy} onClick={async () => {
        setBusy(true);
        setErr(null);
        setNote(null);
        try {
          const row = await rpc<{ signature: string; explorer: string }>("edgenetAirdrop", { accountId, index });
          setNote("Requested 1 SOL. It shows in the balance once Edgenet confirms it.");
          setLink(row.explorer);
          onDone();
        } catch (e) {
          setErr(friendlyError(e instanceof Error ? e.message : String(e)).text);
        } finally {
          setBusy(false);
        }
      }}>
        {busy ? <><span class="spinner" aria-hidden="true" />Requesting test SOL</> : "Request 1 SOL"}
      </button>
      {note && <p class="muted small">{note}</p>}
      {link && <a class="link" href={link} target="_blank" rel="noreferrer">View request on Solana Explorer</a>}
      <Err msg={err} />
    </section>
  );
}

function EdgenetSend({
  account, accountId, index, onBack, onRefresh,
}: {
  account: EdgenetAccount;
  accountId: string;
  index: number;
  onBack: () => void;
  onRefresh?: () => void;
}) {
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [preview, setPreview] = useState<EdgenetPreview | null>(null);
  const [done, setDone] = useState<EdgenetSent | null>(null);
  const [status, setStatus] = useState<"pending" | "confirmed" | "failed" | null>(null);
  const balance = formatLamports(BigInt(account.sol || "0"));

  useEffect(() => {
    if (!done) return;
    let live = true;
    let tries = 0;
    const tick = async () => {
      try {
        const row = await rpc<{ status: "pending" | "confirmed" | "failed" }>("edgenetStatus", { signature: done.signature });
        if (!live) return;
        setStatus(row.status);
        if (row.status === "confirmed") onRefresh?.();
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

  if (done) {
    const failed = status === "failed";
    return (
      <main>
        <Header title="Sent" onBack={onBack} />
        <section class="result">
          <span class={`result__icon${failed ? " result__icon--bad" : status === "confirmed" ? "" : " result__icon--wait"}`}><Icon name={failed ? "alert" : "check"} size={28} /></span>
          <h2 class="result__title">{failed ? "Failed" : status === "confirmed" ? "Confirmed" : "Submitted"}</h2>
          <p class={`tx-state${failed ? " tx-state--bad" : ""}`} role="status">
            {status === "confirmed" ? "Confirmed on Solana Edgenet." : failed ? "Edgenet rejected this transaction." : "Waiting for Edgenet."}
          </p>
          <section class="preview preview--plain">
            <div class="preview__row"><span>Signature</span><b>{SCHEME}</b></div>
            <div class="preview__row"><span>Size</span><b>{done.sizeLabel}</b></div>
            <div class="preview__row"><span>Transaction</span><b><code title={done.signature}>{shortAddr(done.signature)}</code></b></div>
          </section>
          <a class="btn ghost" href={done.explorer} target="_blank" rel="noreferrer">View on Solana Explorer<Icon name="external" size={14} /></a>
          <Btn onClick={onBack}>Done</Btn>
        </section>
      </main>
    );
  }

  if (preview) {
    return (
      <main>
        <Header title="Review" onBack={() => { if (preview.holdId) rpc("edgenetDrop", { holdId: preview.holdId }); setPreview(null); }} right={<span class="preview__cluster">Edgenet · Testnet</span>} />
        <div class="summary summary--small">
          <b class="summary__amount num">−{preview.amount} SOL</b>
          <span class="summary__usd">Send test SOL</span>
        </div>
        <section class="preview preview--plain">
          <div class="preview__row"><span>To</span><b><code title={preview.to}>{shortAddr(preview.to)}</code></b></div>
          <div class="preview__row"><span>From</span><b><code title={preview.address}>{shortAddr(preview.address)}</code></b></div>
          <div class="preview__row"><span>Network fee</span><b>{preview.fee} SOL</b></div>
          <div class="preview__row"><span>Signature</span><b>{preview.scheme}</b></div>
          <div class="preview__row"><span>Size</span><b>{preview.sizeLabel}</b></div>
          <div class="preview__row"><span>Explorer</span><b><a class="link" href={edgenetExplorerAddress(preview.address)} target="_blank" rel="noreferrer">View address</a></b></div>
        </section>
        <p class="muted small">This address pays the fee in test SOL. Mainnet is not involved.</p>
        <Err msg={err} />
        <div class="preview-actions">
          <Btn kind="ghost" onClick={() => { if (preview.holdId) rpc("edgenetDrop", { holdId: preview.holdId }); setPreview(null); }}>Reject</Btn>
          <Btn onClick={async () => {
            setErr(null);
            try { setDone(await rpc<EdgenetSent>("edgenetSend", { holdId: preview.holdId })); }
            catch (e) { setErr(friendlyError(e instanceof Error ? e.message : String(e)).text); }
          }}>Sign and send</Btn>
        </div>
      </main>
    );
  }

  return (
    <main>
      <Header title="Send" onBack={onBack} />
      <section class="stack">
        <p class="muted small">From <code>{shortAddr(account.address)}</code> · {balance} SOL on Edgenet</p>
        <label class="label" for="edgenet-to">To</label>
        <input id="edgenet-to" class="field input--mono" value={to} spellcheck={false} autoCapitalize="off" onInput={(e) => setTo((e.target as HTMLInputElement).value)} />
        <label class="label" for="edgenet-amount">Amount</label>
        <input id="edgenet-amount" class="field" inputMode="decimal" value={amount} onInput={(e) => setAmount((e.target as HTMLInputElement).value)} />
        <Err msg={err} />
        <Btn disabled={!to.trim() || !amount.trim()} onClick={async () => {
          setErr(null);
          try { setPreview(await rpc<EdgenetPreview>("edgenetPrepare", { accountId, index, to, sol: amount })); }
          catch (e) { setErr(friendlyError(e instanceof Error ? e.message : String(e)).text); }
        }}>Review</Btn>
      </section>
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
        <p class="notice"><Icon name="info" size={16} /><span>Only send SOL on <b>Solana Edgenet</b> to this address. Mainnet SOL does not arrive here.</span></p>
        <a class="link" href={edgenetExplorerAddress(address)} target="_blank" rel="noreferrer">View address on Solana Explorer</a>
      </section>
    </main>
  );
}
