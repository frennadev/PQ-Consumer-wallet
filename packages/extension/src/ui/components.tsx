import { friendlyError } from "../shared/errors.js";
import { IS_MAINNET } from "../shared/network.js";
import { useEffect, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import type { FeeQuote } from "../shared/types.js";
import { formatUnits } from "../shared/format.js";
import { Icon, type IconName } from "./icons.js";

/** Product mark and two-tone wordmark (AetherBase). */
export function Brand({ word = true, size = 24 }: { word?: boolean; size?: number }) {
  return (
    <span class="brand">
      <img class="mark-glyph" src="brand/mark.png" width={size} height={size} alt="" aria-hidden="true" />
      {word && <span class="brand__word">Aether<span>Base</span></span>}
    </span>
  );
}

/** Spec D13 wording: authorization only. Shown on every screen as one line; the full scope opens below it. */
export function ClaimBanner() {
  return (
    <details class={`claim${IS_MAINNET ? " claim--risk" : ""}`}>
      <summary>
        <Icon name={IS_MAINNET ? "alert" : "info"} size={14} />
        <span class="claim__line">{IS_MAINNET ? "Experimental · mainnet · unaudited · real funds at risk" : "Experimental · Sepolia testnet only · not audited"}</span>
        <Icon name="chevron" size={14} />
      </summary>
      <p>Protects how your account authorizes transactions (ECDSA + Falcon-512). Does not cover bridges, Ethereum settlement or other wallets.</p>
    </details>
  );
}

export function Err({ msg }: { msg: string | null }) {
  if (!msg) return null;
  const f = friendlyError(msg);
  return (
    <div class="error" role="alert">
      <Icon name="info" size={16} />
      <div class="error__body">
        {f.text}
        {f.details && <ErrDetails raw={f.details} />}
      </div>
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

export function Btn(props: { onClick?: () => unknown | Promise<unknown>; children: ComponentChildren; kind?: "primary" | "ghost" | "danger"; disabled?: boolean; type?: "button" | "submit"; icon?: IconName }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type={props.type ?? "button"}
      class={`btn ${props.kind ?? "primary"}`}
      disabled={props.disabled || busy}
      aria-busy={busy || undefined}
      onClick={async () => {
        if (!props.onClick) return;
        setBusy(true);
        try { await props.onClick(); } finally { setBusy(false); }
      }}
    >
      {busy ? <span class="spinner" aria-label="working" /> : <>{props.icon && <Icon name={props.icon} />}{props.children}</>}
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
      <div class="fee__head"><span>Estimated fee</span><strong class="num">{formatUnits(quote.overallFee)} STRK</strong></div>
      <dl class="fee__rows">
        <dt>Fee limit (most you can be charged)</dt><dd class="num">{formatUnits(quote.maxFee)} STRK</dd>
        <dt>of which priority tip, at most</dt><dd class="num">{formatUnits(quote.tipFee)} STRK</dd>
        <dt>Your STRK balance</dt><dd class="num">{formatUnits(quote.balance)} STRK</dd>
      </dl>
      <p class="fee__note">You pay the actual fee, usually close to the estimate. The network only accepts the transaction if your balance covers the fee limit. Estimated with the Falcon check included; hybrid signature: 62 felts.</p>
    </div>
  );
}

export function CallsList({ calls }: { calls: FeeQuote["calls"] }) {
  return (
    <ol class="calls">
      {calls.map((c, i) => (
        <li key={i}>
          <code>{c.entrypoint}</code>
          <span class="calls__meta">on <code title={c.contractAddress}>{c.contractAddress.slice(0, 10)}…{c.contractAddress.slice(-6)}</code> · {c.calldata.length} args</span>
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
    <div class="stack tight">
      <button class="btn ghost small" type="button" onClick={copy}><Icon name={done ? "check" : "copy"} size={14} />{done ? "Copied" : label}</button>
      {done && <p class="hint">Paste them somewhere safe now. The clipboard is cleared in 60 seconds.</p>}
    </div>
  );
}

export function Copy({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button class={`btn ghost small${done ? " is-done" : ""}`} type="button" onClick={async () => { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1200); }}>
      <Icon name={done ? "check" : "copy"} size={14} />
      {done ? "Copied" : label}
    </button>
  );
}

export function Header({ title, onBack, right }: { title: string; onBack?: () => void; right?: ComponentChildren }) {
  return (
    <header class="hdr">
      {onBack ? <button class="icon-btn" onClick={onBack} aria-label="Back"><Icon name="back" /></button> : <Brand word={false} />}
      <h1>{title}</h1>
      <div class="hdr-right">{right}</div>
    </header>
  );
}

/** Loading placeholder for a value that is on its way (balances, quotes). */
export function Skeleton({ w = "6ch" }: { w?: string }) {
  return <span class="skeleton" style={{ width: w }} aria-label="Loading" />;
}

/** QR code of a Starknet address, drawn locally as SVG. */
export function AddressQr({ value }: { value: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    import("qrcode").then((q) => q.toString(value, { type: "svg", margin: 0, errorCorrectionLevel: "M", color: { dark: "#0b0c0e", light: "#00000000" } })).then((s) => { if (live) setSvg(s); }).catch(() => {});
    return () => { live = false; };
  }, [value]);
  return <div class="qr" role="img" aria-label="QR code of this address">{svg ? <div class="qr__code" dangerouslySetInnerHTML={{ __html: svg }} /> : <Skeleton w="100%" />}</div>;
}

/** Address split into groups of four for reading aloud and comparing. */
export function AddressGroups({ address }: { address: string }) {
  const hex = address.replace(/^0x/, "");
  const groups = hex.match(/.{1,4}/g) ?? [];
  return <code class="addr-full" aria-label={address}><span class="addr-full__pre">0x</span>{groups.map((g, i) => <span key={i}>{g}</span>)}</code>;
}
