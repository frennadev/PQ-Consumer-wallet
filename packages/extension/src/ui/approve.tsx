// Approval window for dapp requests: connect, invoke, sign typed data.
import { Fragment, render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { LOCKED_EVENT, rpc } from "./rpc.js";
import { Addr, Btn, CallsList, Err, FeeBox, Field, Header, LightBars, More, SiteIcon, Skeleton, SkyDot, TokenEffects, lightsOf, statusText } from "./components.js";
import { Icon } from "./icons.js";
import type { ApprovalRequest, FeeQuote, PublicState } from "../shared/types.js";
import { shortAddr } from "../shared/format.js";
import { shortString } from "starknet";
import { NETWORK_LABEL, distinctProviders } from "../shared/network.js";
import { callsNeedCare } from "../shared/calls.js";

const id = location.hash.slice(1);
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function App() {
  const [req, setReq] = useState<ApprovalRequest | null | undefined>(undefined);
  const [state, setState] = useState<PublicState | null>(null);
  const [quote, setQuote] = useState<FeeQuote | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pw, setPw] = useState("");

  const load = async () => {
    const s = await rpc<PublicState>("state", { balances: false });
    setState(s);
    const r = await rpc<ApprovalRequest | null>("getApproval", { id });
    setReq(r);
    if (s.unlocked && r?.kind === "invoke") {
      try { setQuote(await rpc<FeeQuote>("approvalQuote", { id })); } catch (e) { setErr(errMsg(e)); }
    }
  };
  useEffect(() => { load().catch((e) => setErr(errMsg(e))); }, []);
  // Auto-lock while the window is open: show the unlock form again; unlocking reloads the request.
  useEffect(() => {
    const on = () => setState((s) => (s ? { ...s, unlocked: false } : s));
    window.addEventListener(LOCKED_EVENT, on);
    return () => window.removeEventListener(LOCKED_EVENT, on);
  }, []);
  // Keep the service worker, and this request waiting in it, alive while the window is open.
  useEffect(() => { const t = setInterval(() => { rpc("ping").catch(() => {}); }, 20_000); return () => clearInterval(t); }, []);

  if (req === undefined || !state) return <main class="center"><span class="spinner" /></main>;
  if (req === null) return <main><Header title="Request" /><p>This request is no longer pending.</p></main>;

  const reject = () => rpc("approvalReject", { id, prepId: quote?.prepId }).finally(() => window.close());
  // `extra`: a connect names the account the window showed (the wallet refuses if that changed).
  const approve = async (extra: Record<string, unknown> = {}) => {
    try { await rpc("approvalConfirm", { id, prepId: quote?.prepId, ...extra }); window.close(); }
    catch (e) {
      setErr(errMsg(e));
      // That quote is used up (the background forgot it): the request stays open with a fresh
      // review, so pressing the button again never resends an old one.
      if (req.kind === "invoke" && errMsg(e) !== "locked") {
        setQuote(null);
        rpc<FeeQuote>("approvalQuote", { id }).then(setQuote).catch((e2) => setErr(errMsg(e2)));
      }
    }
  };

  if (!state.unlocked) {
    return (
      <main>
        <Header title="Unlock to continue" right={<NetworkBadge />} />
        <Origin origin={req.origin} />
        <p class="muted small">This site is asking the wallet for something. Unlock to see the request.</p>
        <form class="stack" onSubmit={(e) => { e.preventDefault(); }}>
          <Field label="Password"><input type="password" autoFocus value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} /></Field>
          <Err msg={err} />
          <Btn type="submit" onClick={async () => { try { await rpc("unlock", { password: pw }); setErr(null); await load(); } catch (e) { setErr(errMsg(e)); } }}>Unlock</Btn>
          <Btn kind="ghost" onClick={reject}>Reject</Btn>
        </form>
      </main>
    );
  }

  // The account that will sign: the one the request is bound to (connect: the one selected now).
  const selected = state.accounts.find((a) => a.id === ("accountId" in req && req.accountId ? req.accountId : state.selectedId));
  const hybrid = selected?.status === "hybrid";
  const canSign = hybrid || selected?.status === "classical";

  return (
    <main class="approval">
      <Header title={req.kind === "connect" ? "Connect" : req.kind === "invoke" ? "Approve transaction" : "Sign message"} right={<NetworkBadge />} />
      <Origin origin={req.origin} />
      {selected && (
        <div class="signer">
          <SkyDot seed={selected.address} size={28} />
          <span class="signer__name">{selected.label}<small><code>{shortAddr(selected.address)}</code></small></span>
          <span class="signer__status"><LightBars lights={lightsOf(selected)} />{statusText(selected)}</span>
        </div>
      )}
      {req.kind === "connect" && (
        <section class="stack">
          {canSign ? (
            <>
              <p class="lede">Share <b>{selected!.label}</b> with this site? It can see your address and ask for signatures. Every transaction still needs your approval here.</p>
              {hybrid && <div class="muted small">Hybrid signatures are 62 felts (ECDSA + Falcon-512). Sites that expect a 2-felt signature or check the ECDSA key themselves may not work.</div>}
              {selected!.cannotSign && <div class="warn small">{selected!.cannotSign}</div>}
            </>
          ) : (
            <div class="error">Deploy this account in the wallet first, or select another one.</div>
          )}
          <div class="action-bar">
            <Btn kind="ghost" onClick={reject}>Reject</Btn>
            <Btn disabled={!canSign} onClick={() => approve({ accountId: selected!.id })}>Connect</Btn>
          </div>
        </section>
      )}
      {req.kind === "invoke" && (
        <section class="stack">
          <ProvidersWarning urls={state.settings.rpcUrls} />
          {quote?.effectsUnknown && (
            <div class="warn small" role="alert"><b>Could not simulate what this does to your tokens.</b> Check every call below carefully before you sign.</div>
          )}
          {quote && <TokenEffects quote={quote} />}
          <CallsList calls={req.calls} tokens={quote?.tokens} review />
          {quote ? <FeeBox quote={quote} /> : !err && <div class="fee fee--loading"><span class="muted small">Estimating the fee…</span><Skeleton w="40%" /></div>}
          <Err msg={err} />
          <InvokeActions needsCare={!!quote && (!!quote.effectsUnknown || callsNeedCare(req.calls, quote.tokens ?? {}))} ready={!!quote} onReject={reject} onSign={() => approve()} />
        </section>
      )}
      {req.kind === "signTypedData" && (
        <section class="stack">
          <ProvidersWarning urls={state.settings.rpcUrls} />
          <TypedDataHead data={req.typedData as any} />
          <TypedMessage data={req.typedData as any} />
          <More summary="Full message (domain, types, raw JSON)">
            <TypedDomain data={req.typedData as any} />
            <TypedTypes data={req.typedData as any} />
            <pre class="typed">{JSON.stringify(req.typedData, null, 2)}</pre>
          </More>
          <Err msg={err} />
          <div class="action-bar">
            <Btn kind="ghost" onClick={reject}>Reject</Btn>
            <Btn onClick={() => approve()}>Sign</Btn>
          </div>
        </section>
      )}
    </main>
  );
}

/** What is being signed, in plain terms: the app named in the data, the message type and the network. */
function TypedDataHead({ data }: { data: any }) {
  const d = data?.domain ?? {};
  let chain = d.chainId === undefined ? "not stated" : String(d.chainId);
  try { if (/^0x/i.test(chain)) chain = shortString.decodeShortString(chain); } catch { /* keep as given */ }
  return (
    <dl class="summary__rows typed-head">
      <dt>App named in the message</dt><dd><b>{String(d.name ?? "not stated")}</b>{d.version !== undefined && <small> v{String(d.version)}</small>}</dd>
      <dt>Message type</dt><dd><code>{String(data?.primaryType ?? "?")}</code></dd>
      <dt>Network</dt><dd>{chain}</dd>
      {d.revision !== undefined && <><dt>Revision</dt><dd>{String(d.revision)}</dd></>}
    </dl>
  );
}

/** Which network this wallet build signs for (a mainnet and a Sepolia build can be installed together). */
function NetworkBadge() {
  return <span class={`badge net-badge net-badge--${NETWORK_LABEL.toLowerCase()}`} title={`This wallet signs on Starknet ${NETWORK_LABEL}`}>{NETWORK_LABEL}</span>;
}

/** Fewer than two different RPC providers: the on-chain checks before signing rest on one provider's word. */
function ProvidersWarning({ urls }: { urls: string[] }) {
  if (distinctProviders(urls) >= 2) return null;
  return <div class="warn small">Only one RPC provider is set up, so the account checks before signing trust a single provider. Add a second provider in Settings.</div>;
}

/** Sign and Reject. A transaction that could not be simulated or grants a dangerous permission needs a tick first. */
function InvokeActions({ needsCare, ready, onReject, onSign }: { needsCare: boolean; ready: boolean; onReject: () => unknown; onSign: () => unknown }) {
  const [ok, setOk] = useState(false);
  return (
    <>
      {needsCare && (
        <label class="care-check">
          <input type="checkbox" checked={ok} onChange={(e) => setOk((e.target as HTMLInputElement).checked)} />
          <span>I checked the calls above and trust this site with them.</span>
        </label>
      )}
      <div class="action-bar">
        <Btn kind="ghost" onClick={onReject}>Reject</Btn>
        <Btn kind={needsCare ? "danger" : "primary"} disabled={!ready || (needsCare && !ok)} onClick={onSign}>Sign and send</Btn>
      </div>
    </>
  );
}

const HEX_ADDR = /^0x[0-9a-f]{40,64}$/i;
const TIME_FIELD = /time|deadline|expir|until|after|before|valid/i;

/** One typed-data value for people: addresses shortened, u256 {low, high} as a number, timestamps as dates. */
function TypedValue({ name, v, type }: { name: string; v: unknown; type?: string }) {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o);
    if (keys.length === 2 && "low" in o && "high" in o) {
      try { return <span class="num">{(BigInt(o.low as any) + (BigInt(o.high as any) << 128n)).toLocaleString("en-US")}</span>; } catch { /* shown raw below */ }
    }
    return <dl class="typed-rows typed-rows--nested">{keys.map((k) => <Row key={k} name={k} v={o[k]} />)}</dl>;
  }
  if (Array.isArray(v)) {
    if (!v.length) return <span class="muted">(empty)</span>;
    return <ol class="typed-list" start={0}>{v.map((x, i) => <li key={i}><TypedValue name={name} v={x} /></li>)}</ol>;
  }
  const s = String(v);
  if ((type === "ContractAddress" || HEX_ADDR.test(s)) && /^0x[0-9a-f]+$/i.test(s)) return <Addr a={s} />;
  if (TIME_FIELD.test(name) && /^(0x[0-9a-f]+|\d+)$/i.test(s)) {
    try {
      const n = Number(BigInt(s));
      const ms = n > 1e12 ? n : n * 1000;
      if (n > 1e9 && n < 1e14) return <span><span class="num">{s}</span> <small class="muted">({new Date(ms).toLocaleString()})</small></span>;
    } catch { /* not a number */ }
  }
  return <span class="typed-text">{s}</span>;
}

function Row({ name, v, type }: { name: string; v: unknown; type?: string }) {
  return (<><dt>{name}</dt><dd><TypedValue name={name} v={v} type={type} /></dd></>);
}

/** The message being signed, field by field. */
function TypedMessage({ data }: { data: any }) {
  const msg = data?.message;
  if (!msg || typeof msg !== "object") return <pre class="typed">{JSON.stringify(msg ?? data, null, 2)}</pre>;
  const fields: { name: string; type: string }[] = Array.isArray(data?.types?.[data?.primaryType]) ? data.types[data.primaryType] : [];
  const typeOf = (k: string) => fields.find((f) => f?.name === k)?.type;
  return <dl class="typed-rows">{Object.keys(msg).map((k) => <Row key={k} name={k} v={msg[k]} type={typeOf(k)} />)}</dl>;
}

/** Every domain field, as signed. */
function TypedDomain({ data }: { data: any }) {
  const d = data?.domain ?? {};
  return (
    <section class="stack tight">
      <h3 class="typed-sub">Domain</h3>
      <dl class="typed-rows">{Object.keys(d).map((k) => <Row key={k} name={k} v={d[k]} />)}</dl>
    </section>
  );
}

/** The type definitions the signature commits to. */
function TypedTypes({ data }: { data: any }) {
  const types = data?.types ?? {};
  return (
    <section class="stack tight">
      <h3 class="typed-sub">Types</h3>
      <dl class="typed-rows">
        {Object.keys(types).map((t) => (
          <Fragment key={t}><dt><code>{t}</code></dt><dd>{Array.isArray(types[t]) ? types[t].map((f: any, i: number) => <div key={i}><code>{String(f?.name)}: {String(f?.type)}{f?.contains ? ` (${f.contains})` : ""}</code></div>) : <code>{JSON.stringify(types[t])}</code>}</dd></Fragment>
        ))}
      </dl>
    </section>
  );
}

/** Who is asking: the site's icon (or first letter) and, above all, its host name. */
function Origin({ origin }: { origin: string }) {
  let host = origin;
  try { host = new URL(origin).host; } catch { /* show as given */ }
  return (
    <div class="origin">
      <SiteIcon origin={origin} />
      <div><b>{host}</b><span class="origin__full">{origin}</span></div>
      <Icon name="plug" size={16} />
    </div>
  );
}

render(<App />, document.getElementById("app")!);
