// Approval window for dapp requests: connect, invoke, sign typed data.
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { LOCKED_EVENT, rpc } from "./rpc.js";
import { Btn, CallsList, Err, FeeBox, Field, Header, LightBars, SiteIcon, Skeleton, SkyDot, TokenEffects, lightsOf, statusText } from "./components.js";
import { Icon } from "./icons.js";
import type { ApprovalRequest, FeeQuote, PublicState } from "../shared/types.js";
import { shortAddr } from "../shared/format.js";
import { shortString } from "starknet";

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
  const approve = async () => {
    try { await rpc("approvalConfirm", { id, prepId: quote?.prepId }); window.close(); }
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
        <Header title="Unlock to continue" />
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
      <Header title={req.kind === "connect" ? "Connect" : req.kind === "invoke" ? "Approve transaction" : "Sign message"} />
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
            <Btn disabled={!canSign} onClick={approve}>Connect</Btn>
          </div>
        </section>
      )}
      {req.kind === "invoke" && (
        <section class="stack">
          {quote && <TokenEffects quote={quote} />}
          <CallsList calls={req.calls} />
          {quote ? <FeeBox quote={quote} /> : !err && <div class="fee fee--loading"><span class="muted small">Estimating the fee…</span><Skeleton w="40%" /></div>}
          <Err msg={err} />
          <div class="action-bar">
            <Btn kind="ghost" onClick={reject}>Reject</Btn>
            <Btn disabled={!quote} onClick={approve}>Sign and send</Btn>
          </div>
        </section>
      )}
      {req.kind === "signTypedData" && (
        <section class="stack">
          <TypedDataHead data={req.typedData as any} />
          <pre class="typed">{JSON.stringify((req.typedData as any)?.message ?? req.typedData, null, 2)}</pre>
          <Err msg={err} />
          <div class="action-bar">
            <Btn kind="ghost" onClick={reject}>Reject</Btn>
            <Btn onClick={approve}>Sign</Btn>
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
    </dl>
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
