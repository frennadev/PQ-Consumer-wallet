import { render } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import { rpc } from "./rpc.js";
import { Btn, CallsList, ClaimBanner, Copy, CopySecret, Err, ErrDetails, FeeBox, Field, Header } from "./components.js";
import { friendlyError } from "../shared/errors.js";
import { formatUnits, isAddress, parseUnits, shortAddr } from "../shared/format.js";
import type { AccountView, FeeQuote, MigrationProgress, PublicState } from "../shared/types.js";
import { EXPLORER_CONTRACT, EXPLORER_TX, FAUCET_URL, IS_MAINNET, MIGRATION_STEPS, NETWORK_LABEL } from "../shared/types.js";

type Screen =
  | { name: "home" } | { name: "add" } | { name: "migrate" } | { name: "send" } | { name: "receive" } | { name: "settings" };

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function App() {
  const [state, setState] = useState<PublicState | null>(null);
  const [screen, setScreen] = useState<Screen>({ name: "home" });
  const [loadErr, setLoadErr] = useState<string | null>(null);

  const reload = async (balances = true) => {
    try {
      const s = await rpc<PublicState>("state", { balances: false });
      setState(s);
      if (balances && s.unlocked && s.accounts.length) setState(await rpc<PublicState>("state", { balances: true }));
    } catch (e) { setLoadErr(errMsg(e)); }
  };
  useEffect(() => { reload(); }, []);
  // Keep balances current while the home screen is open (the web preview page stays open for
  // hours; the extension popup is reopened often): every 15 s while visible, and on return.
  const onHome = screen.name === "home" && !!state?.unlocked;
  useEffect(() => {
    if (!onHome) return;
    // One call with balances, so the numbers update in place instead of blanking first.
    const tick = () => { if (document.visibilityState === "visible") rpc<PublicState>("state", { balances: true }).then(setState).catch(() => {}); };
    const t = setInterval(tick, 15_000);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", tick); window.removeEventListener("focus", tick); };
  }, [onHome]);

  if (loadErr) return <main><Err msg={loadErr} /></main>;
  if (!state) return <main class="center"><span class="spinner" /></main>;
  if (!state.initialized) return <Onboarding onDone={() => reload()} />;
  if (!state.unlocked) return <Unlock onDone={() => reload()} />;

  const selected = state.accounts.find((a) => a.id === state.selectedId) ?? state.accounts[0] ?? null;
  const go = (name: Screen["name"]) => setScreen({ name } as Screen);
  const back = () => { setScreen({ name: "home" }); reload(); };

  switch (screen.name) {
    case "add": return <AddAccount onBack={back} />;
    case "migrate": return selected ? <Migrate account={selected} onBack={back} /> : null;
    case "send": return selected ? <Send account={selected} onBack={back} /> : null;
    case "receive": return selected ? <Receive account={selected} onBack={back} /> : null;
    case "settings": return <Settings state={state} selected={selected} onBack={back} onReset={() => reload()} />;
    default: return <Home state={state} selected={selected} go={go} reload={reload} />;
  }
}

// ---------------------------------------------------------------- onboarding

function Onboarding({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<"welcome" | "create" | "quiz" | "restore" | "password">("welcome");
  const [words, setWords] = useState("");
  const [create, setCreate] = useState(false);
  const [saved, setSaved] = useState(false);
  const [quiz, setQuiz] = useState<{ i: number; v: string }[]>([]);
  const [pw, setPw] = useState(""); const [pw2, setPw2] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const startCreate = async () => {
    setWords(await rpc<string>("generateWords"));
    setCreate(true);
    setMode("create");
  };
  const startQuiz = () => {
    const picks = new Set<number>();
    while (picks.size < 3) picks.add(crypto.getRandomValues(new Uint32Array(1))[0] % 24);
    setQuiz([...picks].sort((a, b) => a - b).map((i) => ({ i, v: "" })));
    setMode("quiz");
  };
  const checkQuiz = () => {
    const list = words.split(" ");
    if (quiz.every((q) => q.v.trim().toLowerCase() === list[q.i])) { setErr(null); setMode("password"); }
    else setErr("Those words do not match. Check your written copy.");
  };
  const finish = async () => {
    if (pw.length < 8) return setErr("Use at least 8 characters.");
    if (pw !== pw2) return setErr("Passwords do not match.");
    try {
      await rpc("initVault", { words, password: pw, createAccount: create });
      onDone();
    } catch (e) { setErr(errMsg(e)); }
  };

  return (
    <main>
      <Header title="PQ Vault" />
      <ClaimBanner />
      {mode === "welcome" && (
        <section class="stack">
          <p>Upgrade a Starknet account in place so every transaction needs <b>both</b> its ECDSA signature and a Falcon-512 signature. Same address, same funds.</p>
          <Btn onClick={() => setMode("restore")}>I have recovery words (Ready, Argent X, Braavos…)</Btn>
          <Btn kind="ghost" onClick={startCreate}>Create a new vault account</Btn>
        </section>
      )}
      {mode === "create" && (
        <section class="stack">
          <p>These 24 words restore <b>both</b> keys. Write them down on paper. Anyone with them controls the account.</p>
          <ol class="words">{words.split(" ").map((w, i) => <li key={i}><span>{i + 1}</span>{w}</li>)}</ol>
          <CopySecret text={words} />
          <label class="check"><input type="checkbox" checked={saved} onChange={(e) => setSaved((e.target as HTMLInputElement).checked)} /> I wrote these words down</label>
          <Btn disabled={!saved} onClick={startQuiz}>Continue</Btn>
        </section>
      )}
      {mode === "quiz" && (
        <section class="stack">
          <p>Confirm your copy:</p>
          {quiz.map((q, k) => (
            <Field key={q.i} label={`Word #${q.i + 1}`}>
              <input autocomplete="off" value={q.v} onInput={(e) => setQuiz(quiz.map((x, j) => (j === k ? { ...x, v: (e.target as HTMLInputElement).value } : x)))} />
            </Field>
          ))}
          <Err msg={err} />
          <Btn onClick={checkQuiz}>Check</Btn>
        </section>
      )}
      {mode === "restore" && (
        <section class="stack">
          <Field label="Recovery words" hint="12 or 24 words from your existing wallet. They never leave this extension.">
            <textarea rows={4} autocomplete="off" spellcheck={false} value={words} onInput={(e) => setWords((e.target as HTMLTextAreaElement).value)} />
          </Field>
          <Err msg={err} />
          <Btn onClick={() => { setErr(null); setCreate(false); setMode("password"); }} disabled={words.trim().split(/\s+/).length < 12}>Continue</Btn>
          <Btn kind="ghost" onClick={() => setMode("welcome")}>Back</Btn>
        </section>
      )}
      {mode === "password" && (
        <section class="stack">
          <p>Set a password to lock this extension. It encrypts your words on this device only.</p>
          <Field label="Password"><input type="password" value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} /></Field>
          <Field label="Repeat password"><input type="password" value={pw2} onInput={(e) => setPw2((e.target as HTMLInputElement).value)} /></Field>
          <Err msg={err} />
          <Btn onClick={finish}>Create wallet</Btn>
        </section>
      )}
    </main>
  );
}

function Unlock({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const submit = async () => {
    try { await rpc("unlock", { password: pw }); onDone(); } catch (e) { setErr(errMsg(e)); }
  };
  return (
    <main>
      <Header title="Unlock" />
      <ClaimBanner />
      <form class="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Field label="Password"><input type="password" autoFocus value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} /></Field>
        <Err msg={err} />
        <Btn type="submit" onClick={submit}>Unlock</Btn>
      </form>
      <div class="stack spaced">
        {!confirmReset ? (
          <button class="link" onClick={() => setConfirmReset(true)}>Forgot password? Restore from words</button>
        ) : (
          <div class="warn">
            This removes the wallet from this browser. You need your recovery words to restore it. Your accounts on chain are not affected.
            <Btn kind="danger" onClick={async () => { await rpc("reset"); onDone(); }}>Remove and restore</Btn>
          </div>
        )}
      </div>
    </main>
  );
}

// ---------------------------------------------------------------- home

function StatusBadge({ a }: { a: AccountView }) {
  if (a.status === "hybrid") return <span class={`badge ${a.verified ? "ok" : "warn"}`}>{a.verified ? "Hybrid · verified" : "Hybrid · checks pending"}</span>;
  if (a.emergency) return <span class="badge fail">Keys not registered</span>;
  if (a.status === "classical") return <span class="badge warn">Classical · ECDSA only</span>;
  return <span class="badge muted">Not deployed</span>;
}

function Home({ state, selected, go, reload }: { state: PublicState; selected: AccountView | null; go: (n: Screen["name"]) => void; reload: (b?: boolean) => Promise<void> }) {
  const [err, setErr] = useState<string | null>(null);
  const [migration, setMigration] = useState<MigrationProgress | null>(null);
  useEffect(() => { rpc<MigrationProgress | null>("migrationProgress").then(setMigration).catch(() => {}); }, []);

  const right = (
    <>
      <button class="icon" title="Settings" aria-label="Settings" onClick={() => go("settings")}>⚙</button>
      <button class="icon" title="Lock" aria-label="Lock" onClick={async () => { await rpc("lock"); reload(false); }}>🔒</button>
    </>
  );

  return (
    <main>
      <Header title="PQ Vault" right={right} />
      <ClaimBanner />
      {state.accounts.length > 0 && (
        <div class="acct-select">
          <select value={selected?.id} onChange={async (e) => { await rpc("select", { id: (e.target as HTMLSelectElement).value }); reload(); }}>
            {state.accounts.map((a) => <option key={a.id} value={a.id}>{a.label} · {shortAddr(a.address)}</option>)}
          </select>
          <button class="btn ghost small" onClick={() => go("add")}>+ Add</button>
        </div>
      )}
      {!selected && (
        <section class="stack">
          <p>No accounts yet. Add the account you want to protect, or find accounts this wallet created earlier.</p>
          <Btn onClick={() => go("add")}>Add an existing account</Btn>
          <Btn kind="ghost" onClick={async () => { try { const r = await rpc<any[]>("discover"); if (!r.length) setErr("No accounts created by this wallet were found for these words."); reload(); } catch (e) { setErr(errMsg(e)); } }}>Find accounts created by this wallet</Btn>
          <Btn kind="ghost" onClick={async () => { await rpc("createAccount"); reload(); }}>Create a new vault account</Btn>
          <Err msg={err} />
        </section>
      )}
      {selected?.emergency && (
        <section class="error stack">
          <b>{selected.emergency}</b>
          <Btn kind="danger" onClick={() => go("migrate")}>Register my keys now</Btn>
        </section>
      )}
      {selected?.verifierRevoked && (
        <section class="warn stack">
          <b>{selected.verifierRevoked}</b>
          <Btn kind="ghost" onClick={() => go("settings")}>See options</Btn>
        </section>
      )}
      {selected && (
        <section class="card">
          <div class="row">
            <strong>{selected.label}</strong>
            <StatusBadge a={selected} />
          </div>
          <div class="row addr">
            <a href={EXPLORER_CONTRACT + selected.address} target="_blank" rel="noreferrer"><code>{shortAddr(selected.address)}</code></a>
            <Copy text={selected.address} />
          </div>
          <div class="balances">
            <div><span class="muted small">STRK</span><b>{selected.balances ? formatUnits(selected.balances.STRK, 18, 4) : "…"}</b></div>
            <div><span class="muted small">ETH</span><b>{selected.balances ? formatUnits(selected.balances.ETH, 18, 6) : "…"}</b></div>
          </div>
          {selected.problems?.map((p, i) => <div key={i} class="warn small">{p}</div>)}
        </section>
      )}
      {selected && migration && migration.accountId === selected.id && (migration.error || migration.step < MIGRATION_STEPS.length) && (
        <div class="warn small">
          Last upgrade stopped at “{MIGRATION_STEPS[Math.min(migration.step, MIGRATION_STEPS.length - 1)]}”{migration.error ? `: ${friendlyError(migration.error).text}` : "."}
          {migration.error && friendlyError(migration.error).details && <ErrDetails raw={migration.error} />}
          {migration.txHash && <> <a href={EXPLORER_TX + migration.txHash} target="_blank" rel="noreferrer">View tx</a>.</>}
        </div>
      )}
      {selected && (
        <section class="actions">
          {selected.status === "undeployed" && <Activate account={selected} onDone={() => reload()} />}
          {selected.status === "classical" && !selected.emergency && <Btn onClick={() => go("migrate")}>Upgrade to hybrid (ECDSA + Falcon-512)</Btn>}
          {selected.status === "hybrid" && !selected.verified && (
            <Btn kind="ghost" onClick={async () => { try { await rpc("resumeVerification", { id: selected.id }); setErr(null); reload(); } catch (e) { setErr(errMsg(e)); } }}>Finish post-upgrade checks</Btn>
          )}
          {selected.status === "hybrid" && (
            <div class="grid2">
              <Btn onClick={() => go("send")}>Send</Btn>
              <Btn kind="ghost" onClick={() => go("receive")}>Receive</Btn>
            </div>
          )}
          <Err msg={err} />
        </section>
      )}
    </main>
  );
}

function Activate({ account, onDone }: { account: AccountView; onDone: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const funded = account.balances && BigInt(account.balances.STRK) > 0n;
  return (
    <div class="stack">
      <p class="small">This new account exists only as an address until it is deployed. Send it {IS_MAINNET ? "" : "Sepolia "}STRK for gas ({IS_MAINNET ? "the upgrade alone costs several STRK at mainnet prices" : "about 5 STRK covers deploy, upgrade and the first transfers"}), then activate it.</p>
      {FAUCET_URL && <a class="btn ghost" href={FAUCET_URL} target="_blank" rel="noreferrer">Open the Sepolia faucet</a>}
      <Btn disabled={!funded} onClick={async () => { try { await rpc("activate", { id: account.id }); onDone(); } catch (e) { setErr(errMsg(e)); } }}>
        {funded ? "Deploy account" : "Waiting for STRK…"}
      </Btn>
      <span class="muted small">After deploying, the next step upgrades it to hybrid.</span>
      <Err msg={err} />
    </div>
  );
}

// ---------------------------------------------------------------- add account

const PROFILES = [
  { v: "argentx", label: "Ready / Argent X (also Xverse, OKX: unconfirmed)" },
  { v: "braavos", label: "Braavos (derivation unconfirmed)" },
  { v: "pq", label: "OpenZeppelin / created by this wallet" },
];

function AddAccount({ onBack }: { onBack: () => void }) {
  const [address, setAddress] = useState("");
  const [profile, setProfile] = useState("argentx");
  const [label, setLabel] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<any>(null);
  return (
    <main>
      <Header title="Add account" onBack={onBack} />
      <section class="stack">
        <Field label="Account address"><input spellcheck={false} placeholder="0x…" value={address} onInput={(e) => setAddress((e.target as HTMLInputElement).value)} /></Field>
        <Field label="Which wallet created it?" hint="Decides how the existing key is derived from your words. The wallet checks the result against the chain.">
          <select value={profile} onChange={(e) => setProfile((e.target as HTMLSelectElement).value)}>
            {PROFILES.map((p) => <option key={p.v} value={p.v}>{p.label}</option>)}
          </select>
        </Field>
        <Field label="Name (optional)"><input value={label} maxLength={40} onInput={(e) => setLabel((e.target as HTMLInputElement).value)} /></Field>
        <Err msg={err} />
        {result ? (
          <div class="ok-box">
            Added <b>{result.account.label}</b>: {result.info.kind}{result.info.version ? ` ${result.info.version}` : ""}.
            {result.info.kind !== "pq-hybrid" && !result.info.migratable && <div class="warn small">Cannot be upgraded today: {result.info.reason}</div>}
            {result.info.kind !== "pq-hybrid" && !result.info.currentEcdsaKey && <div class="warn small">This class does not expose its key, so the words could not be checked yet. The upgrade transaction will fail harmlessly if they are wrong.</div>}
            <Btn onClick={onBack}>Done</Btn>
          </div>
        ) : (
          <Btn disabled={!isAddress(address)} onClick={async () => {
            try { setErr(null); setResult(await rpc("importAccount", { address: address.trim(), profile, label: label.trim() })); } catch (e) { setErr(errMsg(e)); }
          }}>Check and add</Btn>
        )}
      </section>
    </main>
  );
}

// ---------------------------------------------------------------- migration

function Migrate({ account, onBack }: { account: AccountView; onBack: () => void }) {
  const [info, setInfo] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [acceptDrops, setAcceptDrops] = useState(false);
  const [understand, setUnderstand] = useState(false);
  const [quote, setQuote] = useState<(FeeQuote & { info: any }) | null>(null);
  const [progress, setProgress] = useState<MigrationProgress | null>(null);
  const [running, setRunning] = useState(false);

  useEffect(() => { rpc("inspect", { id: account.id }).then(setInfo).catch((e) => setErr(errMsg(e))); }, []);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => rpc<MigrationProgress>("migrationProgress").then(setProgress).catch(() => {}), 1500);
    return () => clearInterval(t);
  }, [running]);

  // Bootstrap-exposed account: the class is already replaced, only `migrate` is sent (threat model C3).
  const rescue = !!account.emergency;
  const blocked = info && !rescue && (!info.migratable || info.needs.length > 0);
  useEffect(() => { if (rescue) setUnderstand(true); }, [rescue]);
  const done = progress && progress.step >= MIGRATION_STEPS.length && !progress.error;

  return (
    <main>
      <Header title={rescue ? "Register your keys" : "Upgrade to hybrid"} onBack={running ? undefined : () => { if (quote) rpc("drop", { prepId: quote.prepId }); onBack(); }} />
      <ClaimBanner />
      {!info && !err && <div class="center"><span class="spinner" /></div>}
      {info && (
        <section class="stack">
          <div class="row"><span>Account type</span><b>{info.kind}{info.version ? ` ${info.version}` : ""}</b></div>
          {rescue && <div class="error">{account.emergency} This sends only the key registration (<code>migrate</code>), signed with your ECDSA key.</div>}
          <p class="small">{rescue
            ? <>Once your keys are registered, every transaction from <code>{shortAddr(account.address)}</code> needs your ECDSA signature <b>and</b> a Falcon-512 signature from the same words, and nobody else can register keys. Address and balances stay where they are.</>
            : <>After the upgrade, every transaction from <code>{shortAddr(account.address)}</code> needs your current ECDSA signature <b>and</b> a Falcon-512 signature from the same words. Address, balances and positions stay where they are.</>}</p>
          {blocked && <div class="error">This account cannot be upgraded by this wallet: {info.needs.length ? `it needs a ${info.needs.join(", ")}, and the guardian would be removed. Remove the guardian in your current wallet first.` : info.reason}</div>}
          {!blocked && !rescue && info.drops.length > 0 && (
            <div class="warn">
              <b>You will lose these protections:</b>
              <ul>{info.drops.map((d: string) => <li key={d}>{d}</li>)}</ul>
              <label class="check"><input type="checkbox" checked={acceptDrops} onChange={(e) => setAcceptDrops((e.target as HTMLInputElement).checked)} /> I understand they will be removed</label>
            </div>
          )}
          {!blocked && !rescue && (
            <div class="muted small">
              Also not available after the upgrade (yet): session keys, paymasters / gasless transactions, and dapps that check a 2-felt signature or allowlist wallet class hashes.
              Gas: a hybrid transfer costs roughly 20× a plain one {IS_MAINNET ? "(paid in real STRK)" : "(cents on Sepolia prices)"}.
            </div>
          )}
          {!blocked && !rescue && (
            <label class="check"><input type="checkbox" checked={understand} onChange={(e) => setUnderstand((e.target as HTMLInputElement).checked)} /> {IS_MAINNET ? "I understand this is experimental, unaudited software and I can lose the funds in this account" : "I understand this is experimental, unaudited software for Sepolia testnet"}</label>
          )}
          {!blocked && !quote && (
            <Btn disabled={!understand || (!rescue && info.drops.length > 0 && !acceptDrops)} onClick={async () => {
              try { setErr(null); setQuote(await rpc("prepareMigration", { id: account.id, acceptDroppedProtections: acceptDrops })); } catch (e) { setErr(errMsg(e)); }
            }}>{rescue ? "Review key registration" : "Review upgrade"}</Btn>
          )}
          {quote && !progress && (
            <>
              <CallsList calls={quote.calls} />
              <FeeBox quote={quote} />
              <span class="muted small">{rescue
                ? "Registers your ECDSA and Falcon keys on the already-upgraded account. If the key proof fails, it reverts."
                : "Upgrade and key registration go in one transaction. If the Falcon key proof fails, everything reverts and your account stays as it is."}</span>
              <Btn onClick={async () => {
                setRunning(true);
                setProgress({ accountId: account.id, step: 1 });
                try { setProgress(await rpc("runMigration", { id: account.id, prepId: quote.prepId })); }
                catch (e) { setErr(errMsg(e)); setProgress(await rpc("migrationProgress")); }
                finally { setRunning(false); }
              }}>{rescue ? "Register keys now" : "Upgrade now"}</Btn>
            </>
          )}
          {progress && (
            <ol class="steps">
              <li class="done">{MIGRATION_STEPS[0]}</li>
              {MIGRATION_STEPS.slice(1).map((s, i) => {
                const idx = i + 1;
                const cls = progress.step > idx ? "done" : progress.step === idx ? (progress.error ? "fail" : "active") : "";
                return <li key={s} class={cls}>{s}{idx === 1 && progress.txHash && <> · <a href={EXPLORER_TX + progress.txHash} target="_blank" rel="noreferrer">tx</a></>}{idx === 3 && progress.testTxHash && <> · <a href={EXPLORER_TX + progress.testTxHash} target="_blank" rel="noreferrer">tx</a></>}</li>;
              })}
            </ol>
          )}
          {done && <div class="ok-box">{rescue ? "Keys registered and verified." : "Upgraded and verified."} ECDSA-only signatures are now rejected for this account.<Btn onClick={onBack}>Done</Btn></div>}
        </section>
      )}
      <Err msg={err} />
    </main>
  );
}

// ---------------------------------------------------------------- send / receive

function Send({ account, onBack }: { account: AccountView; onBack: () => void }) {
  const [token, setToken] = useState<"STRK" | "ETH">("STRK");
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState<FeeQuote | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const bal = account.balances?.[token];
  const amountWei = useMemo(() => { try { return parseUnits(amount); } catch { return null; } }, [amount]);

  const review = async () => {
    setErr(null);
    if (!isAddress(to)) return setErr("Enter a valid Starknet address.");
    if (!amountWei || amountWei <= 0n) return setErr("Enter an amount.");
    if (bal && amountWei > BigInt(bal)) return setErr("Amount is more than the balance.");
    try { setQuote(await rpc("prepareSend", { id: account.id, token, to: to.trim(), amountWei: amountWei.toString() })); } catch (e) { setErr(errMsg(e)); }
  };

  return (
    <main>
      <Header title="Send" onBack={() => { if (quote && !tx) rpc("drop", { prepId: quote.prepId }); onBack(); }} />
      {tx ? (
        <section class="ok-box">Sent. <a href={EXPLORER_TX + tx} target="_blank" rel="noreferrer">View on Voyager</a><Btn onClick={onBack}>Done</Btn></section>
      ) : !quote ? (
        <section class="stack">
          <Field label="Token">
            <select value={token} onChange={(e) => setToken((e.target as HTMLSelectElement).value as any)}><option>STRK</option><option>ETH</option></select>
          </Field>
          <Field label="To"><input spellcheck={false} placeholder="0x…" value={to} onInput={(e) => setTo((e.target as HTMLInputElement).value)} /></Field>
          <Field label="Amount" hint={bal ? `Balance: ${formatUnits(bal)} ${token}` : undefined}>
            <input inputMode="decimal" placeholder="0.0" value={amount} onInput={(e) => setAmount((e.target as HTMLInputElement).value)} />
          </Field>
          <Err msg={err} />
          <Btn onClick={review}>Review</Btn>
        </section>
      ) : (
        <section class="stack">
          <div class="row"><span>Send</span><b>{amount} {token}</b></div>
          <div class="row"><span>To</span><code>{shortAddr(to.trim())}</code></div>
          <FeeBox quote={quote} />
          <Err msg={err} />
          <Btn onClick={async () => { try { setTx(await rpc("send", { prepId: quote.prepId })); } catch (e) { setErr(errMsg(e)); } }}>Sign with ECDSA + Falcon and send</Btn>
          <Btn kind="ghost" onClick={() => { rpc("drop", { prepId: quote.prepId }); setQuote(null); }}>Edit</Btn>
        </section>
      )}
    </main>
  );
}

function Receive({ account, onBack }: { account: AccountView; onBack: () => void }) {
  return (
    <main>
      <Header title="Receive" onBack={onBack} />
      <section class="stack">
        <p class="small">Send only Starknet <b>{NETWORK_LABEL}</b> assets to this address.</p>
        <code class="addr-full">{account.address}</code>
        <Copy text={account.address} label="Copy address" />
      </section>
    </main>
  );
}

// ---------------------------------------------------------------- settings

function Settings({ state, selected, onBack, onReset }: { state: PublicState; selected: AccountView | null; onBack: () => void; onReset: () => void }) {
  const [autoLock, setAutoLock] = useState(String(state.settings.autoLockMinutes));
  const [rpcs, setRpcs] = useState(state.settings.rpcUrls.join("\n"));
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pw, setPw] = useState("");
  const [words, setWords] = useState<string | null>(null);
  const [rot, setRot] = useState<(FeeQuote & { nextIndex: number }) | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [connections, setConnections] = useState(state.connections);
  const [rolledBack, setRolledBack] = useState<{ label: string; tx: string } | null>(null);

  return (
    <main>
      <Header title="Settings" onBack={() => { setWords(null); onBack(); }} />
      {rolledBack && (
        <section class="ok-box">
          <span>{rolledBack.label} is a classical account again (ECDSA only). <a href={EXPLORER_TX + rolledBack.tx} target="_blank" rel="noreferrer">View tx</a></span>
          <span>You can upgrade it again from the home screen.</span>
        </section>
      )}
      <section class="stack">
        <h2>Security</h2>
        <Field label="Auto-lock after (minutes)"><input type="number" min={1} max={240} value={autoLock} onInput={(e) => setAutoLock((e.target as HTMLInputElement).value)} /></Field>
        <Field label={`${NETWORK_LABEL} RPC URLs (one per line, tried in order)`}><textarea rows={3} spellcheck={false} value={rpcs} onInput={(e) => setRpcs((e.target as HTMLTextAreaElement).value)} /></Field>
        <Btn onClick={async () => { try { await rpc("setSettings", { settings: { autoLockMinutes: Number(autoLock), rpcUrls: rpcs.split("\n") } }); setMsg("Saved."); setErr(null); } catch (e) { setErr(errMsg(e)); } }}>Save</Btn>
        {msg && <div class="muted small">{msg}</div>}
      </section>

      <section class="stack">
        <h2>Recovery words</h2>
        {words ? (
          <>
            <ol class="words">{words.split(" ").map((w, i) => <li key={i}><span>{i + 1}</span>{w}</li>)}</ol>
            <Btn kind="ghost" onClick={() => setWords(null)}>Hide</Btn>
          </>
        ) : (
          <>
            <Field label="Password"><input type="password" value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} /></Field>
            <Btn kind="ghost" onClick={async () => { try { setWords(await rpc("revealWords", { password: pw })); setPw(""); } catch (e) { setErr(errMsg(e)); } }}>Show recovery words</Btn>
          </>
        )}
      </section>

      {selected?.status === "hybrid" && (
        <section class="stack">
          <h2>Rotate keys</h2>
          <p class="small muted">Moves {selected.label} to a new ECDSA + Falcon key pair from the same words (index {selected.keyIndex} → {selected.keyIndex + 1}). The account checks a proof by the new pair, so a bad key reverts instead of locking you out.</p>
          {!rot ? (
            <Btn kind="ghost" onClick={async () => { try { setRot(await rpc("prepareRotation", { id: selected.id })); } catch (e) { setErr(errMsg(e)); } }}>Review rotation</Btn>
          ) : (
            <>
              <CallsList calls={rot.calls} />
              <FeeBox quote={rot} />
              <Btn onClick={async () => { try { const h = await rpc("runRotation", { id: selected.id, prepId: rot.prepId, nextIndex: rot.nextIndex }); setMsg(`Rotated: ${h}`); setRot(null); } catch (e) { setErr(errMsg(e)); } }}>Rotate now</Btn>
            </>
          )}
        </section>
      )}

      {selected?.status === "hybrid" && (
        <ReturnToClassical account={selected} onDone={(tx) => { setRolledBack({ label: selected.label, tx }); onReset(); }} />
      )}

      <section class="stack">
        <h2>Connected sites</h2>
        {connections.length === 0 && <span class="muted small">None</span>}
        {connections.map((o) => (
          <div class="row" key={o}><code>{o}</code><button class="btn ghost small" onClick={async () => { await rpc("disconnect", { origin: o }); setConnections(connections.filter((x) => x !== o)); }}>Disconnect</button></div>
        ))}
      </section>

      <section class="stack">
        <h2>Danger zone</h2>
        {!confirmReset ? (
          <Btn kind="danger" onClick={() => setConfirmReset(true)}>Remove wallet from this browser</Btn>
        ) : (
          <div class="warn">Only continue if your recovery words are written down. <Btn kind="danger" onClick={async () => { await rpc("reset"); onReset(); }}>Remove now</Btn></div>
        )}
      </section>
      <Err msg={err} />
    </main>
  );
}

/** Gate 7 / decision D10: one hybrid-signed transaction back to a plain OpenZeppelin account. */
function ReturnToClassical({ account, onDone }: { account: AccountView; onDone: (txHash: string) => void }) {
  const [open, setOpen] = useState(false);
  const [understand, setUnderstand] = useState(false);
  const [pw, setPw] = useState("");
  const [quote, setQuote] = useState<FeeQuote | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <section class="stack">
      <h2>Return to a classical account</h2>
      {!open ? (
        <Btn kind="ghost" onClick={() => setOpen(true)}>Remove Falcon from this account…</Btn>
      ) : (
        <>
          <div class="warn small">
            <span>Afterwards <b>your ECDSA signature alone</b> controls {account.label}, as before the upgrade: it is <b>not quantum-safe</b>.
            Same address and funds. Use this to leave, or if a flaw is found in the Falcon verifier and no fixed verifier is available.</span>
            <span>One transaction, signed with ECDSA + Falcon; if any step fails, nothing changes. You can upgrade again later.</span>
          </div>
          <label class="check"><input type="checkbox" checked={understand} onChange={(e) => setUnderstand((e.target as HTMLInputElement).checked)} /> I understand this account will no longer be quantum-safe</label>
          {!quote && (
            <>
              <Field label="Password"><input type="password" value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} /></Field>
              <Btn kind="ghost" disabled={!understand || !pw} onClick={async () => {
                try { setErr(null); setQuote(await rpc("prepareRollback", { id: account.id, password: pw })); setPw(""); } catch (e) { setErr(errMsg(e)); }
              }}>Review return to classical</Btn>
            </>
          )}
          {quote && (
            <>
              <CallsList calls={quote.calls} />
              <FeeBox quote={quote} />
              <Btn kind="danger" disabled={busy || !understand} onClick={async () => {
                setBusy(true);
                try { onDone(await rpc<string>("runRollback", { id: account.id, prepId: quote.prepId })); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
              }}>{busy ? "Returning to classical…" : "Return to classical now"}</Btn>
              <Btn kind="ghost" onClick={() => { rpc("drop", { prepId: quote.prepId }); setQuote(null); }}>Cancel</Btn>
            </>
          )}
          <Err msg={err} />
        </>
      )}
    </section>
  );
}

render(<App />, document.getElementById("app")!);
