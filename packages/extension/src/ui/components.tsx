import { friendlyError } from "../shared/errors.js";
import { ECDSA_WARNING, UPGRADE_FIRST, type TxVerb } from "../shared/signing-policy.js";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import type { AccountView, FeeQuote } from "../shared/types.js";
import { formatUnits, shortAddr } from "../shared/format.js";
import { addrKey, decodeCall, knownContract, type CallTokens, type DecodedCall } from "../shared/calls.js";
import { padAddress } from "../shared/input.js";
import { bundledTokenLogo } from "../shared/solana-ux.js";
import { CORE_TOKENS } from "../shared/tokens.js";
import { Icon, type IconName } from "./icons.js";
import { rpc } from "./rpc.js";

/** Product mark and two-tone wordmark (AetherBase). */
export function Brand({ word = true, size = 24 }: { word?: boolean; size?: number }) {
  return (
    <span class="brand">
      <img class="mark-glyph" src="brand/mark.png" width={size} height={size} alt="" aria-hidden="true" />
      {word && <span class="brand__word">Aether<span>Base</span></span>}
    </span>
  );
}

// ---------------------------------------------------------------- the sky (signature move)

/**
 * How many lights an account's sky shows. One ribbon per signature the account requires:
 * none = not deployed, one = ECDSA only, two = ECDSA + Falcon verified,
 * pending = Falcon registered but checks still running, broken = keys not registered (emergency).
 */
export type Lights = "none" | "one" | "two" | "pending" | "broken";

export function lightsOf(a: AccountView): Lights {
  if (a.emergency) return "broken";
  if (a.status === "hybrid") return a.verified ? "two" : "pending";
  if (a.status === "classical") return "one";
  return "none";
}

/** Each account owns its own night: a hue pair picked from its address, stable across sessions. */
const NIGHTS: [string, string][] = [
  ["#0E1738", "#17224D"],
  ["#0A1C31", "#103452"],
  ["#160F34", "#26194E"],
  ["#0F1530", "#1E2547"],
  ["#0B1A2B", "#15304A"],
];
export function nightOf(seed: string): [string, string] {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return NIGHTS[h % NIGHTS.length];
}

const RIBBON_A = "M-20 120 C 60 40, 140 150, 220 70 S 340 60, 380 20";
const RIBBON_B = "M-20 150 C 80 90, 150 170, 240 110 S 330 80, 380 70";
const STARS: [number, number, number][] = [[30, 22, 0.9], [92, 48, 0.6], [168, 18, 0.8], [244, 36, 0.5], [318, 14, 0.9], [286, 64, 0.6], [56, 84, 0.5], [206, 52, 0.7]];

let skyUid = 0;

/** A patch of polar night sky. Its ribbons say how the account signs; children sit on top. */
export function Sky({ seed, lights, fresh, size = "full", layout, children }: { seed: string; lights: Lights; fresh?: boolean; size?: "full" | "short"; layout?: "portfolio"; children?: ComponentChildren }) {
  const id = useMemo(() => `sky${++skyUid}`, []);
  const [a, b] = nightOf(seed);
  const second = lights === "two" || lights === "pending" || lights === "broken";
  return (
    <div class={`sky sky--${lights} sky--${size}${layout === "portfolio" ? " sky--portfolio" : ""}${fresh ? " sky--fresh" : ""}`} style={{ "--night-a": a, "--night-b": b }}>
      <svg class="sky__art" viewBox="0 0 356 212" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id={`${id}a`} x1="0" x2="1">
            <stop offset="0" stop-color="#5CF2B0" stop-opacity="0" />
            <stop offset=".35" stop-color="#5CF2B0" stop-opacity=".55" />
            <stop offset="1" stop-color="#5CF2B0" stop-opacity=".06" />
          </linearGradient>
          <linearGradient id={`${id}b`} x1="0" x2="1">
            <stop offset="0" stop-color={lights === "broken" ? "#FF6FB5" : "#9B7BFF"} stop-opacity=".1" />
            <stop offset=".6" stop-color={lights === "broken" ? "#FF6FB5" : "#9B7BFF"} stop-opacity=".58" />
            <stop offset="1" stop-color="#FF6FB5" stop-opacity=".1" />
          </linearGradient>
          <filter id={`${id}f`} x="-20%" y="-60%" width="140%" height="220%"><feGaussianBlur stdDeviation="6" /></filter>
        </defs>
        <g class="sky__stars">{STARS.map(([x, y, o], i) => <circle key={i} cx={x} cy={y} r="0.9" fill="#EAF0FF" opacity={o * 0.55} />)}</g>
        {lights !== "none" && (
          <g class="ribbon ribbon--a">
            <path class="ribbon__glow" d={RIBBON_A} stroke={`url(#${id}a)`} stroke-width="34" fill="none" filter={`url(#${id}f)`} />
            <path class="ribbon__line" d={RIBBON_A} pathLength={1} stroke="#BFF8E0" stroke-opacity=".3" stroke-width="1.2" fill="none" />
          </g>
        )}
        {second && (
          <g class="ribbon ribbon--b">
            <path class="ribbon__glow" d={RIBBON_B} stroke={`url(#${id}b)`} stroke-width="26" fill="none" filter={`url(#${id}f)`} />
            <path class="ribbon__line" d={RIBBON_B} pathLength={1} stroke={lights === "broken" ? "#FFC2DE" : "#D9CCFF"} stroke-opacity=".32" stroke-width="1.2" fill="none" />
          </g>
        )}
      </svg>
      <div class="sky__body">{children}</div>
    </div>
  );
}

/** The same status as two tiny bars, for chips and account lists. */
export function LightBars({ lights }: { lights: Lights }) {
  return (
    <span class={`bars bars--${lights}`} aria-hidden="true"><i /><i /></span>
  );
}

/** Plain-language status line for an account; the only place these words appear on home. */
export function statusText(a: AccountView): string {
  // Emergency first: an upgraded class without registered keys is not "almost done".
  if (a.emergency) return "Keys not registered";
  if (a.status === "hybrid") return a.verified ? "Hybrid · ECDSA + Falcon" : "Hybrid · finish checks";
  if (a.status === "classical") return "Classic · ECDSA";
  return "Not deployed";
}

export function StatusChip({ a }: { a: AccountView }) {
  const l = lightsOf(a);
  return <span class={`chip chip--${l}`}><LightBars lights={l} />{statusText(a)}</span>;
}

/** Aurora colours a dot's two glows are drawn from (green, violet, rose, amber). */
const GLOWS = ["92 242 176", "155 123 255", "255 111 181", "255 184 107"];

/** A round swatch of an account's night, used as its avatar. Where its two glows sit and which
 *  aurora colours they take come from the address, so accounts, recipients and validators differ. */
export function SkyDot({ seed, size = 24 }: { seed: string; size?: number }) {
  const [a, b] = nightOf(seed);
  // The same address in any spelling (padded, upper case) gets the same dot.
  let key = seed.toLowerCase();
  try { if (/^0x[0-9a-f]+$/.test(key)) key = "0x" + BigInt(key).toString(16); } catch { /* as given */ }
  let h = 0x811c9dc5; // FNV-1a
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193) >>> 0;
  const bits = (shift: number, n: number) => (h >>> shift) % n;
  const c1 = bits(0, 4);
  const c2 = (c1 + 1 + bits(2, 3)) % 4;
  const st = {
    "--night-a": a, "--night-b": b,
    "--g1": GLOWS[c1], "--g2": GLOWS[c2],
    "--g1x": `${16 + bits(5, 32)}%`, "--g1y": `${16 + bits(10, 32)}%`,
    "--g2x": `${52 + bits(15, 32)}%`, "--g2y": `${52 + bits(20, 32)}%`,
    width: `${size}px`, height: `${size}px`,
  };
  return <span class="sky-dot" style={st} aria-hidden="true" />;
}

/** A token's logo. Uses a passed URL, else the bundled SOL/USDC/USDT art, else the first letter. */
export function TokenLogo({ t, size = 36 }: { t: { symbol: string; logo?: string | undefined }; size?: number }) {
  const [bad, setBad] = useState(false);
  const src = !bad ? (t.logo || bundledTokenLogo(t.symbol)) : undefined;
  const st = { width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.42)}px` };
  if (src) return <img class="asset__logo" style={st} src={src} alt="" width={size} height={size} referrerpolicy="no-referrer" loading="lazy" onError={() => setBad(true)} />;
  return <span class="effect__glyph asset__glyph" style={st} aria-hidden="true">{t.symbol.charAt(0)}</span>;
}

export function TokenIcon({ sym, size = 36 }: { sym: "STRK" | "ETH"; size?: number }) {
  const s = sym.toLowerCase();
  return (
    <span class={`token token--${s}`} style={{ width: `${size}px`, height: `${size}px` }} aria-hidden="true">
      <img src={`tokens/${s}.png`} alt="" width={size} height={size} />
    </span>
  );
}

// ---------------------------------------------------------------- notices

export function Err({ msg }: { msg: string | null }) {
  // Errors sit right above the button they are about; bring a new one into view.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (msg) ref.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }); }, [msg]);
  if (!msg) return null;
  const f = friendlyError(msg);
  return (
    <div class="error" role="alert" ref={ref}>
      <Icon name="alert" size={16} />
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

/** Technical detail kept one tap away. */
export function More({ summary = "Details", children }: { summary?: string; children: ComponentChildren }) {
  return (
    <details class="more">
      <summary><span>{summary}</span><Icon name="chevron" size={14} /></summary>
      <div class="more__body">{children}</div>
    </details>
  );
}

// ---------------------------------------------------------------- controls

export function Btn(props: { onClick?: () => unknown | Promise<unknown>; children: ComponentChildren; kind?: "primary" | "ghost" | "danger"; disabled?: boolean; type?: "button" | "submit"; icon?: IconName; small?: boolean; keepLabel?: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type={props.type ?? "button"}
      class={`btn ${props.kind ?? "primary"}${props.small ? " small" : ""}${props.keepLabel ? " keep-label" : ""}`}
      disabled={props.disabled || busy}
      aria-busy={busy || undefined}
      onClick={async () => {
        if (!props.onClick) return;
        setBusy(true);
        try { await props.onClick(); } finally { setBusy(false); }
      }}
    >
      {busy ? <><span class="spinner" aria-label="working" />{props.keepLabel ? props.children : null}</> : <>{props.icon && <Icon name={props.icon} />}{props.children}</>}
    </button>
  );
}

/**
 * Pre-upgrade choice: a warning, "Upgrade first", then a smaller ECDSA-only button.
 * Hybrid and every other gate render nothing from here. `onReject` is the approval window,
 * where Reject sits beside Upgrade first and the tick (children) still gates only the ECDSA button.
 */
export function SigningChoice(props: {
  verb: TxVerb;
  ecdsaLabel: string;
  busy?: boolean;
  ecdsaDisabled?: boolean;
  onUpgrade?: () => void;
  onEcdsa: () => void | Promise<void>;
  onReject?: () => void;
  children?: ComponentChildren;
}) {
  const upgrade = props.onUpgrade ? <Btn onClick={props.onUpgrade}>{UPGRADE_FIRST}</Btn> : null;
  const ecdsa = <Btn kind="ghost" small keepLabel disabled={props.busy || props.ecdsaDisabled} onClick={props.onEcdsa}>{props.ecdsaLabel}</Btn>;
  return (
    <>
      <p class="notice notice--warn small"><Icon name="alert" size={14} /><span>{ECDSA_WARNING[props.verb]}</span></p>
      {props.children}
      {props.onReject ? (
        <>
          <div class="action-bar">
            <Btn kind="ghost" onClick={props.onReject}>Reject</Btn>
            {upgrade}
          </div>
          {ecdsa}
        </>
      ) : (
        <>
          {upgrade}
          {ecdsa}
        </>
      )}
    </>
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

/** The network fee of a quote; with `strkUsd` (USD per STRK) its value in dollars too. */
export function FeeBox({ quote, strkUsd }: { quote: FeeQuote; strkUsd?: number | null }) {
  const usd = strkUsd ? usdText(quote.overallFee, 18, strkUsd) : null;
  return (
    <div class="fee">
      <div class="fee__head"><span>Network fee</span><span class="fee__amt"><strong class="num">about {formatUnits(quote.overallFee)} STRK</strong>{usd && <small class="num">≈ {usd}</small>}</span></div>
      <More>
        <dl class="fee__rows">
          <dt>Fee limit (most you can be charged)</dt><dd class="num">{formatUnits(quote.maxFee)} STRK</dd>
          <dt>of which priority tip, at most</dt><dd class="num">{formatUnits(quote.tipFee)} STRK</dd>
          <dt>Your STRK balance</dt><dd class="num">{formatUnits(quote.balance)} STRK</dd>
        </dl>
        <p class="fee__note">You pay the actual fee, usually close to the estimate and never above the limit. The network only accepts the transaction if your balance covers the fee limit. Estimated with the signature check included.</p>
      </More>
    </div>
  );
}

/** An address as people check it: a known contract's name, else the short form; the full one on hover. */
export function Addr({ a }: { a: string }) {
  const name = knownContract(a);
  let full = a;
  let short = a;
  try { const h = BigInt(a).toString(16); full = "0x" + h.padStart(64, "0"); short = shortAddr("0x" + h); } catch { /* as given */ }
  return name ? <span class="addr-known" title={full}>{name} <code>{short}</code></span> : <code title={full}>{short}</code>;
}

const amountText = (v: bigint, t?: { symbol: string; decimals: number } | null) =>
  t ? `${formatUnits(v, t.decimals, 6)} ${t.symbol}` : `${v.toString()} (raw units: token not recognised)`;

/** One decoded call in words: who gets what, which permission it grants. */
function CallSummary({ d }: { d: DecodedCall }) {
  switch (d.kind) {
    case "transfer":
      return <p class="calls__what">Sends <b class="num">{amountText(d.amount, d.token)}</b> to <Addr a={d.to} /></p>;
    case "transferFrom":
      return d.token
        ? <p class="calls__what">Moves <b class="num">{amountText(d.value, d.token)}</b> from <Addr a={d.from} /> to <Addr a={d.to} /></p>
        : <p class="calls__what">Moves item <b class="num">#{d.value.toString()}</b> (or {d.value.toString()} raw units) from <Addr a={d.from} /> to <Addr a={d.to} /></p>;
    case "approve":
      return d.unlimited
        ? <p class="calls__what calls__what--warn"><Icon name="alert" size={14} /> <span>Unlimited approval: <Addr a={d.spender} /> can take all your {d.token.symbol}</span></p>
        : <p class="calls__what">{d.increase ? "Raises the allowance of" : "Allows"} <Addr a={d.spender} /> to spend <b class="num">{amountText(d.amount, d.token)}</b></p>;
    case "approveUnknown":
      return (
        <div class="calls__danger" role="alert">
          <b><Icon name="alert" size={14} /> Approval on a contract that is not a known token</b>
          <span>Lets <Addr a={d.spender} /> take item <b class="num">#{d.value.toString()}</b> if this is an NFT collection{d.checked ? "" : ", or an amount of an unknown token"}. Only continue if you trust this site.</span>
        </div>
      );
    case "danger":
      return (
        <div class="calls__danger" role="alert">
          <b><Icon name="alert" size={14} /> Dangerous permission</b>
          <span>{d.why}</span>
          {d.target && <span>To: <Addr a={d.target} /></span>}
        </div>
      );
    default:
      return null;
  }
}

/**
 * The calls of a transaction. `review` (dapp approvals) decodes transfers and approvals, flags
 * dangerous permissions, and shows each call's raw calldata one tap away. `tokens` comes from the quote.
 */
export function CallsList({ calls, tokens, review = false }: { calls: FeeQuote["calls"]; tokens?: CallTokens; review?: boolean }) {
  return (
    <ol class="calls">
      {calls.map((c, i) => {
        const d = review ? decodeCall(c, tokens ?? {}) : null;
        const tok = tokens?.[addrKey(c.contractAddress)];
        return (
          <li key={i} class={d && (d.kind === "danger" || d.kind === "approveUnknown") ? "calls__item--danger" : undefined}>
            <code>{c.entrypoint}</code>
            <span class="calls__meta">on {tok ? <b>{tok.symbol}</b> : null} <Addr a={c.contractAddress} /> · {c.calldata.length} args</span>
            {d && <CallSummary d={d} />}
            {review && (
              <details class="calls__raw">
                <summary>Raw calldata</summary>
                {c.calldata.length ? <ol start={0}>{c.calldata.map((x, j) => <li key={j}><code>{x}</code></li>)}</ol> : <p class="muted small">No arguments.</p>}
              </details>
            )}
          </li>
        );
      })}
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

/** Copy button; `bare` renders the round icon-only version used on the sky. `what` names it for screen readers. */
export function Copy({ text, label = "Copy", bare, what = "address" }: { text: string; label?: string; bare?: boolean; what?: string }) {
  const [done, setDone] = useState(false);
  const copy = async (e?: Event) => { e?.stopPropagation(); await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1200); };
  if (bare) {
    return (
      <button class={`copy-bare${done ? " is-done" : ""}`} type="button" aria-label={done ? "Copied" : `Copy ${what}`} title={`Copy ${what}`} onClick={copy}>
        <Icon name={done ? "check" : "copy"} size={13} />
      </button>
    );
  }
  return (
    <button class={`btn ghost small${done ? " is-done" : ""}`} type="button" onClick={copy}>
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

/** Address split into groups of four for reading aloud and comparing, padded to 64 hex digits
 *  (the form other wallets and explorers show), so the groups line up with theirs. */
export function AddressGroups({ address }: { address: string }) {
  const hex = padAddress(address).replace(/^0x/, "");
  const groups = hex.match(/.{1,4}/g) ?? [];
  return <code class="addr-full" aria-label={padAddress(address)}><span class="addr-full__pre">0x</span>{groups.map((g, i) => <span key={i}>{g}</span>)}</code>;
}

/** A site's icon from Chrome's own favicon cache (the "favicon" permission: no request goes to the
 *  site), or its first letter when Chrome has none. The host name next to it stays the thing to
 *  check: a site chooses its own icon and can copy another's. */
export function SiteIcon({ origin, class: cls = "origin__glyph", size = 24 }: { origin: string; class?: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  let host = origin;
  try { host = new URL(origin).host; } catch { /* show as given */ }
  const letter = host.replace(/^(www|app)\./, "").charAt(0).toUpperCase();
  const src = typeof chrome !== "undefined" && chrome.runtime?.getURL
    ? `${chrome.runtime.getURL("/_favicon/")}?pageUrl=${encodeURIComponent(origin)}&size=${size * 2}`
    : null;
  return (
    <span class={cls} aria-hidden="true">
      {src && !failed ? <img src={src} width={size} height={size} alt="" onError={() => setFailed(true)} /> : letter}
    </span>
  );
}

/** "You send / You receive / Allows": the token effects of a transaction, from its simulation. */
export function TokenEffects({ quote }: { quote: FeeQuote }) {
  const [usd, setUsd] = useState<Record<string, { price: string; decimals: number }> | null>(null);
  useEffect(() => { rpc<Record<string, { price: string; decimals: number }> | null>("usdPrices").then(setUsd).catch(() => {}); }, []);
  const changes = quote.changes ?? [];
  const allowances = quote.allowances ?? [];
  if (!changes.length && !allowances.length) return null;
  const dollars = (symbol: string, amount: bigint, decimals: number, perToken?: number) => {
    if (perToken) {
      const v = (Number(amount) / 10 ** decimals) * perToken;
      if (!Number.isFinite(v)) return null;
      return `≈ ${fmtUsd(v)}`;
    }
    const p = usd?.[symbol];
    if (!p) return null;
    const cents = (amount * BigInt(p.price) * 100n) / 10n ** BigInt(decimals + p.decimals);
    if (cents === 0n && amount > 0n) return "≈ < $0.01";
    return `≈ $${dollarsText(cents)}`;
  };
  // Built-in by address, never by symbol: a token can call itself "STRK" and must not get the real
  // STRK icon or price.
  const known = (c: { token: string; symbol: string }) => {
    if (c.symbol !== "STRK" && c.symbol !== "ETH") return false;
    try { return BigInt(c.token) === BigInt(CORE_TOKENS[c.symbol]); } catch { return false; }
  };
  return (
    <section class="effects" aria-label="Token changes">
      {changes.map((c) => {
        const v = BigInt(c.amount);
        const abs = v < 0n ? -v : v;
        const core = known(c);
        const d = core || c.usd ? dollars(c.symbol, abs, c.decimals, c.usd) : null;
        return (
          <div class={`effect ${v < 0n ? "effect--out" : "effect--in"}`} key={c.token}>
            {core ? <TokenIcon sym={c.symbol as "STRK" | "ETH"} size={28} /> : c.logo ? <img class="effect__logo" src={c.logo} alt="" width={28} height={28} referrerpolicy="no-referrer" /> : <span class="effect__glyph" aria-hidden="true">{c.symbol.charAt(0)}</span>}
            <span class="effect__label">{v < 0n ? "You send" : "You receive"}</span>
            <span class="effect__amount"><b class="num">{v < 0n ? "−" : "+"}{formatUnits(abs, c.decimals, 6)} {c.symbol}</b>{d && <small>{d}</small>}</span>
          </div>
        );
      })}
      {allowances.map((a) => a.unlimited ? (
        <div class="effect effect--allow effect--unlimited" key={a.token + a.spender} role="alert">
          <span class="effect__glyph effect__glyph--warn" aria-hidden="true"><Icon name="alert" size={15} /></span>
          <span class="effect__label"><b>Unlimited approval:</b> <Addr a={a.spender} /> can take all your {a.symbol}</span>
          <span class="effect__amount"><b class="num">All {a.symbol}</b></span>
        </div>
      ) : (
        <div class="effect effect--allow" key={a.token + a.spender}>
          <span class="effect__glyph" aria-hidden="true"><Icon name="key" size={14} /></span>
          <span class="effect__label">Allows <Addr a={a.spender} /> to spend</span>
          <span class="effect__amount"><b class="num">{formatUnits(a.amount, a.decimals, 6)} {a.symbol}</b></span>
        </div>
      ))}
      <p class="effects__note">Estimated from a simulation. Final amounts can differ if prices move.</p>
    </section>
  );
}

/** Whole cents as "1,234.56" (always two decimals). */
export function dollarsText(cents: bigint): string {
  const whole = cents / 100n;
  return `${whole.toLocaleString("en-US")}.${(cents % 100n).toString().padStart(2, "0")}`;
}

/** Step counter for short flows ("2 of 3"), with a bar that fills as you go. */
export function Steps({ at, total }: { at: number; total: number }) {
  return (
    <div class="steps-bar" role="progressbar" aria-valuemin={1} aria-valuemax={total} aria-valuenow={at} aria-label={`Step ${at} of ${total}`}>
      {Array.from({ length: total }, (_, i) => <span key={i} class={i < at ? "on" : undefined} />)}
      <em>{at}/{total}</em>
    </div>
  );
}

/** The one dollar format: "$1,234.56" (always two decimals), "< $0.01" for dust above zero. */
export function fmtUsd(v: number): string {
  const a = Math.abs(v);
  if (a > 0 && a < 0.01) return "< $0.01";
  return (v < 0 ? "−$" : "$") + a.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** "$1,234.56" for a token amount (base units), "< $0.01" for dust, or null without a price. */
export function usdText(amount: string | bigint, decimals: number, price?: number): string | null {
  if (!price) return null;
  let v: number;
  try { v = (Number(BigInt(amount)) / 10 ** decimals) * price; } catch { return null; }
  if (!Number.isFinite(v)) return null;
  return fmtUsd(Math.abs(v));
}

/** A token's picture: bundled STRK/ETH/SOL/USDC/USDT art, else its logo or first letter. */
export function TokenMark({ token, symbol, logo, size = 36 }: { token?: string; symbol?: string; logo?: string; size?: number }) {
  if (token === "STRK" || token === "ETH") return <TokenIcon sym={token} size={size} />;
  return <TokenLogo t={{ symbol: symbol ?? "?", logo }} size={size} />;
}
