import { friendlyError } from "../shared/errors.js";
import { IS_MAINNET } from "../shared/network.js";
import { useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import type { FeeQuote } from "../shared/types.js";
import { formatUnits } from "../shared/format.js";

/** Spec D13 wording: authorization only. Shown on every screen. */
export function ClaimBanner() {
  return (
    <div class="banner">
      <strong>{IS_MAINNET ? "Experimental · Starknet mainnet · not audited · real funds at risk." : "Experimental · Sepolia testnet only · not audited."}</strong> Protects how your account authorizes transactions
      (ECDSA + Falcon-512). Does not cover bridges, Ethereum settlement or other wallets.
    </div>
  );
}

export function Err({ msg }: { msg: string | null }) {
  if (!msg) return null;
  const f = friendlyError(msg);
  return (
    <div class="error" role="alert">
      {f.text}
      {f.details && <ErrDetails raw={f.details} />}
    </div>
  );
}

/** The raw technical message, collapsed, for support and bug reports. */
export function ErrDetails({ raw }: { raw: string }) {
  return (
    <details class="err-details">
      <summary>Details</summary>
      <pre>{raw.length > 4000 ? raw.slice(0, 4000) + "…" : raw}</pre>
    </details>
  );
}

export function Btn(props: { onClick?: () => unknown | Promise<unknown>; children: ComponentChildren; kind?: "primary" | "ghost" | "danger"; disabled?: boolean; type?: "button" | "submit" }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type={props.type ?? "button"}
      class={`btn ${props.kind ?? "primary"}`}
      disabled={props.disabled || busy}
      onClick={async () => {
        if (!props.onClick) return;
        setBusy(true);
        try { await props.onClick(); } finally { setBusy(false); }
      }}
    >
      {busy ? <span class="spinner" aria-label="working" /> : props.children}
    </button>
  );
}

export function Field(props: { label: string; children: ComponentChildren; hint?: string }) {
  return (
    <label class="field">
      <span class="label">{props.label}</span>
      {props.children}
      {props.hint && <span class="hint">{props.hint}</span>}
    </label>
  );
}

export function FeeBox({ quote }: { quote: FeeQuote }) {
  return (
    <div class="fee">
      <div class="row"><span>Estimated fee</span><strong>{formatUnits(quote.overallFee)} STRK</strong></div>
      <div class="row"><span>Fee limit (most you can be charged)</span><span>{formatUnits(quote.maxFee)} STRK</span></div>
      <div class="row muted small"><span>of which priority tip, at most</span><span>{formatUnits(quote.tipFee)} STRK</span></div>
      <div class="row muted small"><span>Your STRK balance</span><span>{formatUnits(quote.balance)} STRK</span></div>
      <div class="muted small">You pay the actual fee, usually close to the estimate. The network only accepts the transaction if your balance covers the fee limit. Estimated with the Falcon check included; hybrid signature: 62 felts.</div>
    </div>
  );
}

export function CallsList({ calls }: { calls: FeeQuote["calls"] }) {
  return (
    <ol class="calls">
      {calls.map((c, i) => (
        <li key={i}>
          <code>{c.entrypoint}</code> on <code title={c.contractAddress}>{c.contractAddress.slice(0, 10)}…{c.contractAddress.slice(-6)}</code>
          <span class="muted small"> · {c.calldata.length} args</span>
        </li>
      ))}
    </ol>
  );
}

/** Copies a secret (recovery words) and clears the clipboard again after 60 seconds. */
export function CopySecret({ text, label = "Copy words" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setDone(true);
    setTimeout(() => { navigator.clipboard.writeText("").catch(() => {}); setDone(false); }, 60_000);
  };
  return (
    <div class="stack">
      <button class="btn ghost small" type="button" onClick={copy}>{done ? "Copied" : label}</button>
      {done && <p class="small">Paste them somewhere safe now. The clipboard is cleared in 60 seconds.</p>}
    </div>
  );
}

export function Copy({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button class="btn ghost small" type="button" onClick={async () => { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1200); }}>
      {done ? "Copied" : label}
    </button>
  );
}

export function Header({ title, onBack, right }: { title: string; onBack?: () => void; right?: ComponentChildren }) {
  return (
    <header class="hdr">
      {onBack ? <button class="icon" onClick={onBack} aria-label="Back">←</button> : <span class="logo" aria-hidden>◈</span>}
      <h1>{title}</h1>
      <div class="hdr-right">{right}</div>
    </header>
  );
}
