// Approval window for dapp requests: connect, invoke, sign typed data.
import { Fragment, render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { LOCKED_EVENT, rpc } from "./rpc.js";
import { Addr, Btn, CallsList, Err, FeeBox, Field, GlassArt, Header, LightBars, More, SigningChoice, SiteIcon, Skeleton, SkyDot, TokenEffects, lightsOf, statusText } from "./components.js";
import { CONNECT_CLASSICAL, HOLD_APPROVE, REGISTER_FIRST, ecdsaOnlyLabel, signingGate, upgradedDuringReview } from "../shared/signing-policy.js";
import { Icon } from "./icons.js";
import type { ApprovalRequest, FeeQuote, PublicState } from "../shared/types.js";
import { isImportedAccount } from "../shared/types.js";
import { NOT_POST_QUANTUM } from "../shared/solana-import.js";
import { shortAddr } from "../shared/format.js";
import { friendlyError } from "../shared/errors.js";
import { shortString } from "starknet";
import { NETWORK_LABEL, distinctProviders } from "../shared/network.js";
import { callsNeedCare } from "../shared/calls.js";
import { unavailablePreview, type SignPreviewJson } from "../shared/solana-preview.js";
import { SolanaSignCard } from "./sign-preview.js";

const id = location.hash.slice(1);
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function App() {
  const [req, setReq] = useState<ApprovalRequest | null | undefined>(undefined);
  const [state, setState] = useState<PublicState | null>(null);
  const [quote, setQuote] = useState<FeeQuote | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pw, setPw] = useState("");
  const [vaultLookup, setVaultLookup] = useState("");
  const [signPreview, setSignPreview] = useState<SignPreviewJson | null>(null);
  const [signReady, setSignReady] = useState(false);
  const [signAck, setSignAck] = useState(false);

  const load = async () => {
    const s = await rpc<PublicState>("state", { balances: false });
    setState(s);
    const r = await rpc<ApprovalRequest | null>("getApproval", { id });
    setReq(r);
    if (s.unlocked && r?.kind === "invoke") {
      const acc = s.accounts.find((a) => a.id === r.accountId);
      const g = acc ? signingGate(acc) : null;
      // A hold or a missing key registration is not quoted: there is nothing to sign.
      if (!g || g.kind === "hybrid" || g.kind === "ecdsa-warn") {
        try { setQuote(await rpc<FeeQuote>("approvalQuote", { id })); } catch (e) { setErr(errMsg(e)); }
      }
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
  useEffect(() => {
    if (!state?.unlocked || req?.kind !== "solanaTx") return;
    let live = true;
    setSignPreview(null);
    setSignReady(false);
    setSignAck(false);
    rpc<SignPreviewJson>("solanaTxPreview", { id: req.id })
      .then((row) => { if (live) setSignPreview(row); })
      .catch(() => { if (live) setSignPreview(unavailablePreview()); })
      .finally(() => { if (live) setSignReady(true); });
    return () => { live = false; };
  }, [req, state?.unlocked]);
  useEffect(() => {
    if (!state?.unlocked || !req) return;
    if (req.kind !== "solanaConnect" && req.kind !== "solanaMessage" && req.kind !== "solanaTx") return;
    const acc = state.accounts.find((a) => a.id === req.accountId);
    if (!acc) return;
    let live = true;
    rpc<{ address?: string }>("solanaOverview", { index: acc.keyIndex, accountId: acc.id })
      .then((row) => { if (live && row.address) setVaultLookup(row.address); })
      .catch(() => {});
    return () => { live = false; };
  }, [state?.unlocked, req, state?.accounts]);

  if (req === undefined || !state) return <main class="center"><span class="spinner" /></main>;
  if (req === null) return <main><Header title="Request" /><p>This request is no longer pending.</p></main>;

  const reject = () => rpc("approvalReject", { id, prepId: quote?.prepId }).finally(() => window.close());
  // `extra`: a connect names the account the window showed (the wallet refuses if that changed).
  const approve = async (extra: Record<string, unknown> = {}) => {
    try { await rpc("approvalConfirm", { id, prepId: quote?.prepId, ...extra }); window.close(); }
    catch (e) {
      const m = errMsg(e);
      setErr(m);
      // The account was upgraded while this window was open: re-read it and quote again as hybrid.
      if (upgradedDuringReview(m)) { setQuote(null); load().catch((e2) => setErr(errMsg(e2))); return; }
      // That quote is used up (the background forgot it): the request stays open with a fresh
      // review, so pressing the button again never resends an old one.
      if (req.kind === "invoke" && m !== "locked") {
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
  const gate = selected ? signingGate(selected) : null;
  const canSign = hybrid || selected?.status === "classical";
  const upgradeFirst = async () => {
    try { await rpc("approvalReject", { id, prepId: quote?.prepId }); } catch { /* the dapp is refused either way once this window closes */ }
    const url = chrome.runtime.getURL("popup.html#upgrade");
    try { await chrome.windows.create({ url, type: "popup", width: 400, height: 660, focused: true }); }
    catch { window.open(url, "_blank", "noopener"); }
    window.close();
  };
  const blocked = gate?.kind === "hold-upgrading" || gate?.kind === "register-keys";
  const solanaKind = req.kind === "solanaConnect" || req.kind === "solanaMessage" || req.kind === "solanaTx";
  const xlayerKind = req.kind === "xlayerConnect" || req.kind === "xlayerMessage" || req.kind === "xlayerTx";
  const imported = isImportedAccount(selected);
  const vault = (solanaKind && "vault" in req ? req.vault || "" : "") || vaultLookup;

  return (
    <main class="approval">
      <Header title={req.kind === "connect" || req.kind === "solanaConnect" || req.kind === "xlayerConnect" ? "Connect" : req.kind === "invoke" ? "Approve transaction" : req.kind === "solanaTx" || req.kind === "xlayerTx" ? "Review" : "Sign message"} right={<NetworkBadge />} />
      <Origin origin={req.origin} />
      {selected && !solanaKind && !xlayerKind && (
        <div class="signer">
          <SkyDot seed={selected.address} size={28} />
          <span class="signer__name">{selected.label}<small><code>{shortAddr(selected.address)}</code></small></span>
          <span class="signer__status"><LightBars lights={lightsOf(selected)} />{statusText(selected)}</span>
        </div>
      )}
      {solanaKind && (
        <div class="signer">
          <span class="signer__name">{imported ? "Solana account" : "Solana vault"}<small><code title={vault}>{vault ? shortAddr(vault) : "Address unavailable"}</code></small></span>
          <span class="signer__status">{imported ? NOT_POST_QUANTUM : "Solana"}</span>
        </div>
      )}
      {solanaKind && vault && <code class="addr-full" aria-label={vault}>{vault}</code>}
      {xlayerKind && "address" in req && (
        <div class="signer">
          <span class="signer__name">X Layer<small><code title={req.address}>{shortAddr(req.address)}</code></small></span>
          <span class="signer__status">X Layer</span>
        </div>
      )}
      {(req.kind === "connect" || req.kind === "solanaConnect" || req.kind === "xlayerConnect") && <GlassArt name="connect" class="approval__art" />}
      {req.kind === "xlayerConnect" && (
        <section class="stack">
          <p class="lede">Let this site see your X Layer address? It can ask you to approve transactions. Nothing moves until you confirm it here.</p>
          <div class="action-bar">
            <Btn kind="ghost" onClick={reject}>Reject</Btn>
            <Btn onClick={() => approve({ accountId: selected?.id })}>Connect</Btn>
          </div>
        </section>
      )}
      {req.kind === "xlayerMessage" && (
        <section class="stack">
          <p class="lede">This site asks you to sign a message. It does not move funds by itself.</p>
          <code class="addr-full">{req.message}</code>
          <div class="action-bar">
            <Btn kind="ghost" onClick={reject}>Reject</Btn>
            <Btn onClick={() => approve()}>Sign</Btn>
          </div>
        </section>
      )}
      {req.kind === "xlayerTx" && (
        <section class="stack">
          <section class="preview">
            {req.lines.map((line) => <div class="preview__row" key={line.label}><span>{line.label}</span><b>{line.value}</b></div>)}
          </section>
          <div class="action-bar">
            <Btn kind="ghost" onClick={reject}>Reject</Btn>
            <Btn onClick={() => approve()}>Confirm</Btn>
          </div>
        </section>
      )}
      {req.kind === "connect" && (
        <section class="stack">
          {canSign ? (
            <>
              <p class="lede">Share <b>{selected!.label}</b> with this site? It can see your address and ask for signatures. Every transaction still needs your approval here.</p>
              {gate?.kind === "ecdsa-warn" && <p class="muted small">{CONNECT_CLASSICAL}</p>}
              {hybrid && <More summary="Will this site work?"><p class="muted small">Hybrid signatures are 62 felts (ECDSA + Falcon-512). Sites that expect a 2-felt signature or check the ECDSA key themselves may not work.</p></More>}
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
          {blocked ? (
            <BlockedNotice kind={gate!.kind === "register-keys" ? "register-keys" : "hold-upgrading"} onReject={reject} />
          ) : (
            <InvokeActions
              needsCare={!!quote && (!!quote.effectsUnknown || callsNeedCare(req.calls, quote.tokens ?? {}))}
              ready={!!quote}
              onReject={reject}
              onSign={() => approve(gate?.kind === "ecdsa-warn" ? { ecdsaOnly: true } : {})}
              choice={gate?.kind === "ecdsa-warn" ? { onUpgrade: upgradeFirst, ecdsaLabel: ecdsaOnlyLabel("approve") } : undefined}
            />
          )}
        </section>
      )}
      {req.kind === "solanaConnect" && (
        <section class="stack">
          <p class="lede">{imported ? `Let this site see this Solana address? It can ask you to approve things. This account is ${NOT_POST_QUANTUM}` : "Let this site see your Solana vault address? It can ask you to approve things, but it can never move money without both of your keys signing here."}</p>
          <div class="action-bar">
            <Btn kind="ghost" onClick={reject}>Reject</Btn>
            <Btn onClick={() => approve({ accountId: selected?.id })}>Connect</Btn>
          </div>
        </section>
      )}
      {req.kind === "solanaMessage" && (
        <section class="stack">
          <p class="lede">{imported ? `This site wants a signature on a message. It is not a transaction and it cannot move funds. ${NOT_POST_QUANTUM}` : "This site wants a signature on a message. It is not a transaction and it cannot move funds."}</p>
          <pre class="typed">{req.message}</pre>
          <Err msg={err} />
          <div class="action-bar">
            <Btn kind="ghost" onClick={reject}>Reject</Btn>
            <Btn onClick={() => approve()}>Sign</Btn>
          </div>
        </section>
      )}
      {req.kind === "solanaTx" && (
        <section class="stack">
          <SolanaSignCard preview={signPreview} loading={!signReady} swapFee={req.lines?.find((line) => line.label.startsWith("Aetherbase fee"))} />
          <div class={`sim sim--${req.holdId ? "ok" : "unknown"}`}><Icon name={req.holdId ? "simOk" : "simUnknown"} size={16} /><span>{req.holdId ? (imported ? `${NOT_POST_QUANTUM} This account pays the network fee.` : "Both signatures. The relayer pays the fee.") : friendlyError(req.note).text}</span></div>
          {req.lines?.length ? (
            <More summary="Wallet details">
              {req.lines.map((line) => (
                <div class="preview__row" key={line.label}><span>{line.label}</span><b>{line.value}</b></div>
              ))}
            </More>
          ) : req.holdId && <pre class="typed">{req.note}</pre>}
          {signPreview?.needsAck && (
            <label class="care-check">
              <input type="checkbox" checked={signAck} onChange={(e) => setSignAck((e.target as HTMLInputElement).checked)} />
              <span>I have read this warning and still want to approve.</span>
            </label>
          )}
          <div class="action-bar">
            <Btn kind="ghost" onClick={reject}>Reject</Btn>
            {req.holdId && (
              <Btn kind={signPreview?.needsAck ? "danger" : "primary"} disabled={!signReady || (!!signPreview?.needsAck && !signAck)} onClick={() => approve()}>
                {req.send === false ? "Sign" : "Sign and send"}
              </Btn>
            )}
          </div>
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
          {blocked ? (
            <BlockedNotice kind={gate!.kind === "register-keys" ? "register-keys" : "hold-upgrading"} onReject={reject} />
          ) : gate?.kind === "ecdsa-warn" ? (
            <SigningChoice verb="sign" ecdsaLabel={ecdsaOnlyLabel("sign")} onUpgrade={upgradeFirst} onEcdsa={() => approve({ ecdsaOnly: true })} onReject={reject} />
          ) : (
            <div class="action-bar">
              <Btn kind="ghost" onClick={reject}>Reject</Btn>
              <Btn onClick={() => approve()}>Sign</Btn>
            </div>
          )}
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
  return <div class="warn small">Only one RPC provider is set up, so the account checks before signing trust a single provider. You can add a second provider in Settings.</div>;
}

/** An upgrade in flight, or keys not registered: one line and Reject. Nothing is signed. */
function BlockedNotice({ kind, onReject }: { kind: "hold-upgrading" | "register-keys"; onReject: () => unknown }) {
  return (
    <>
      <p class="notice notice--warn small"><Icon name="alert" size={14} /><span>{kind === "register-keys" ? REGISTER_FIRST : HOLD_APPROVE}</span></p>
      <div class="action-bar"><Btn kind="ghost" onClick={onReject}>Reject</Btn></div>
    </>
  );
}

/** Sign and Reject. A transaction that could not be simulated or grants a dangerous permission needs a tick first. */
function InvokeActions({ needsCare, ready, onReject, onSign, choice }: {
  needsCare: boolean; ready: boolean; onReject: () => unknown; onSign: () => unknown;
  choice?: { onUpgrade: () => void; ecdsaLabel: string };
}) {
  const [ok, setOk] = useState(false);
  const blocked = !ready || (needsCare && !ok);
  const tick = needsCare && (
    <label class="care-check">
      <input type="checkbox" checked={ok} onChange={(e) => setOk((e.target as HTMLInputElement).checked)} />
      <span>I checked the calls above and trust this site with them.</span>
    </label>
  );
  if (choice) {
    return (
      <SigningChoice verb="approve" ecdsaLabel={choice.ecdsaLabel} ecdsaDisabled={blocked} onUpgrade={choice.onUpgrade} onEcdsa={() => { void onSign(); }} onReject={onReject}>
        {tick}
      </SigningChoice>
    );
  }
  return (
    <>
      {tick}
      <div class="action-bar">
        <Btn kind="ghost" onClick={onReject}>Reject</Btn>
        <Btn kind={needsCare ? "danger" : "primary"} disabled={blocked} onClick={onSign}>Sign and send</Btn>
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
