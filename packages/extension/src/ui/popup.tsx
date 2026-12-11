import { render, type ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { rpc } from "./rpc.js";
import { AddressGroups, AddressQr, Brand, Btn, CallsList, Copy, CopySecret, Err, ErrDetails, FeeBox, Field, Header, LightBars, More, SiteIcon, Skeleton, Sky, SkyDot, StatusChip, TokenIcon, TokenLogo, lightsOf, statusText } from "./components.js";
import { Icon, type IconName } from "./icons.js";
import { friendlyError } from "../shared/errors.js";
import { formatUnits, isAddress, parseUnits, shortAddr } from "../shared/format.js";
import type { AccountView, FeeQuote, HistoryItem, HistoryPage, MigrationProgress, PublicState, TokenBalance } from "../shared/types.js";
import { EXPLORER_CONTRACT, EXPLORER_TX, FAUCET_URL, IS_MAINNET, MIGRATION_STEPS, NETWORK_LABEL } from "../shared/types.js";
import { AddToken } from "./tokens.js";
import { Swap } from "./swap.js";
import { Stake } from "./stake.js";

type Screen =
  | { name: "home" } | { name: "add" } | { name: "add-token" } | { name: "tokens" } | { name: "migrate" } | { name: "send" } | { name: "swap" } | { name: "stake" } | { name: "receive" } | { name: "settings" } | { name: "history" };

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function App() {
  const [state, setState] = useState<PublicState | null>(null);
  const [screen, setScreen] = useState<Screen>({ name: "home" });
  const [loadErr, setLoadErr] = useState<string | null>(null);

  // Every state request takes a ticket; a reply is used only if no newer request started since.
  // Without this, a balance fetch still in flight when you press Lock lands afterwards and
  // puts the unlocked home screen back.
  const seq = useRef(0);
  const reload = async (balances = true) => {
    const ticket = ++seq.current;
    try {
      const s = await rpc<PublicState>("state", { balances: false });
      if (ticket !== seq.current) return;
      setState(s);
      if (balances && s.unlocked && s.accounts.length) {
        const full = await rpc<PublicState>("state", { balances: true });
        if (ticket === seq.current) setState(full);
      }
    } catch (e) { if (ticket === seq.current) setLoadErr(errMsg(e)); }
  };
  useEffect(() => { reload(); }, []);
  // Keep balances current while the home screen is open (the web preview page stays open for
  // hours; the extension popup is reopened often): every 15 s while visible, and on return.
  const onHome = screen.name === "home" && !!state?.unlocked;
  useEffect(() => {
    if (!onHome) return;
    // One call with balances, so the numbers update in place instead of blanking first.
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      const ticket = ++seq.current;
      rpc<PublicState>("state", { balances: true }).then((s) => { if (ticket === seq.current) setState(s); }).catch(() => {});
    };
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
  const go = (name: Screen["name"]) => { document.body.dataset.dir = "fwd"; setScreen({ name } as Screen); };
  const back = () => { document.body.dataset.dir = "back"; setScreen({ name: "home" }); reload(); };

  switch (screen.name) {
    case "add": return <AddAccount onBack={back} />;
    case "add-token": return selected ? <AddToken account={selected} onBack={back} /> : null;
    case "tokens": return selected ? <TokenList account={selected} onBack={back} onAdd={() => go("add-token")} /> : null;
    case "migrate": return selected ? <Migrate account={selected} onBack={back} /> : null;
    case "swap": return selected ? <Swap account={selected} onBack={back} /> : null;
    case "stake": return selected ? <Stake account={selected} onBack={back} /> : null;
    case "send": return selected ? <Send account={selected} onBack={back} /> : null;
    case "receive": return selected ? <Receive account={selected} onBack={back} /> : null;
    case "history": return selected ? <History account={selected} onBack={back} /> : null;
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
    <main class={mode === "welcome" ? "night" : undefined}>
      {mode === "welcome" ? (
        <>
          <div class="night__sky" aria-hidden="true"><Sky seed="aetherbase" lights="two" /></div>
          <header class="night__head">
            <Brand word={false} size={56} />
            <h1 class="night__title">Aether<span>Base</span></h1>
            <p class="night__tag">Your account, upgraded.</p>
          </header>
          <p class="night__lede">Keep your Starknet account and add a second light to it: every transaction then needs <b>both</b> its ECDSA signature and a Falcon-512 signature. Same address, same funds.</p>
        </>
      ) : (
        <Header title={mode === "create" ? "Your recovery words" : mode === "quiz" ? "Confirm your words" : mode === "restore" ? "Restore with words" : "Set a password"} onBack={() => { setErr(null); setMode(mode === "quiz" ? "create" : mode === "password" ? (create ? "quiz" : "restore") : "welcome"); }} />
      )}
      {mode !== "welcome" && <Steps total={create ? 3 : 2} at={mode === "create" ? 1 : mode === "quiz" ? 2 : mode === "restore" ? 1 : create ? 3 : 2} />}
      {mode === "welcome" && (
        <section class="stack welcome__actions">
          <Btn onClick={() => setMode("restore")}>I have recovery words</Btn>
          <span class="hint center-text">From Ready (Argent X), Braavos or another Starknet wallet.</span>
          <Btn kind="ghost" onClick={startCreate}>Create a new vault account</Btn>
        </section>
      )}
      {mode === "create" && (
        <section class="stack">
          <p class="lede">These 24 words restore <b>both</b> keys. Write them down on paper. Anyone with them controls the account.</p>
          <ol class="words">{words.split(" ").map((w, i) => <li key={i}><span>{i + 1}</span>{w}</li>)}</ol>
          <CopySecret text={words} />
          <label class="check"><input type="checkbox" checked={saved} onChange={(e) => setSaved((e.target as HTMLInputElement).checked)} /> I wrote these words down</label>
          <Btn disabled={!saved} onClick={startQuiz}>Continue</Btn>
        </section>
      )}
      {mode === "quiz" && (
        <section class="stack">
          <p class="muted">Type these words from your written copy.</p>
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
        </section>
      )}
      {mode === "password" && (
        <section class="stack">
          <p class="muted">Set a password to lock this extension. It encrypts your words on this device only.</p>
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
  const [show, setShow] = useState(false);
  const submit = async () => {
    if (!pw) return;
    try { await rpc("unlock", { password: pw }); onDone(); } catch (e) { setErr(errMsg(e)); }
  };
  return (
    <main class="night">
      <div class="night__sky" aria-hidden="true"><Sky seed="aetherbase" lights="two" /></div>
      <header class="night__head">
        <Brand word={false} size={56} />
        <h1 class="night__title">Welcome back</h1>
        <p class="night__tag">Enter your password to unlock AetherBase.</p>
      </header>
      <form class="lock__form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <label class="lock__pw">
          <span class="sr-only">Password</span>
          <input type={show ? "text" : "password"} autoFocus placeholder="Password" autoComplete="current-password" value={pw} onInput={(e) => { setPw((e.target as HTMLInputElement).value); setErr(null); }} />
          <button type="button" class="lock__eye" aria-label={show ? "Hide password" : "Show password"} aria-pressed={show} onClick={() => setShow(!show)}>{show ? "Hide" : "Show"}</button>
        </label>
        <Err msg={err} />
        <Btn type="submit" disabled={!pw} onClick={submit}>Unlock</Btn>
        {!confirmReset ? (
          <button type="button" class="link-btn lock__forgot" onClick={() => setConfirmReset(true)}>Forgot password? Restore from words</button>
        ) : (
          <div class="warn">
            This removes the wallet from this browser. You need your recovery words to restore it. Your accounts on chain are not affected.
            <Btn kind="danger" onClick={async () => { await rpc("reset"); onDone(); }}>Remove and restore</Btn>
          </div>
        )}
      </form>
    </main>
  );
}

// ---------------------------------------------------------------- home

/** Step counter for short flows ("2 of 3"), with a bar that fills as you go. */
function Steps({ at, total }: { at: number; total: number }) {
  return (
    <div class="steps-bar" role="progressbar" aria-valuemin={1} aria-valuemax={total} aria-valuenow={at} aria-label={`Step ${at} of ${total}`}>
      {Array.from({ length: total }, (_, i) => <span key={i} class={i < at ? "on" : undefined} />)}
      <em>{at}/{total}</em>
    </div>
  );
}

function Home({ state, selected, go, reload }: { state: PublicState; selected: AccountView | null; go: (n: Screen["name"]) => void; reload: (b?: boolean) => Promise<void> }) {
  const { rows: others, cached: othersCached } = useOtherTokens(selected);
  const prices = useCorePrices(selected && !selected.balancesCachedAt ? selected : null);
  const total = selected ? totalUsd(selected, prices, others) : null;
  const [err, setErr] = useState<string | null>(null);
  const [migration, setMigration] = useState<MigrationProgress | null>(null);
  const [tray, setTray] = useState(false);
  useEffect(() => { rpc<MigrationProgress | null>("migrationProgress").then(setMigration).catch(() => {}); }, []);
  // With no accounts listed (right after restoring from words, typically), look for the vault
  // accounts these words created without being asked. Add/Create stay hidden while it runs:
  // creating index 0 before the scan lists a deployed index-0 account would duplicate it.
  const [scan, setScan] = useState<"idle" | "running" | "failed">("idle");
  const discover = async () => {
    setScan("running"); setErr(null);
    try { const found = await rpc<unknown[]>("discover"); setScan("idle"); if (found.length) await reload(); }
    catch (e) { setScan("failed"); setErr(errMsg(e)); }
  };
  useEffect(() => { if (!selected) discover(); }, []);
  const hybrid = selected?.status === "hybrid";

  return (
    <main class="home">
      <header class="topbar">
        {selected ? (
          <button class="acct-pill" aria-haspopup="dialog" aria-expanded={tray} onClick={() => setTray(true)}>
            <SkyDot seed={selected.address} />
            <span class="acct-pill__name">{selected.label}</span>
            <Icon name="chevron" size={14} />
          </button>
        ) : <Brand />}
        <div class="hdr-right">
          <button class="icon-btn icon-btn--round" title="Settings" aria-label="Settings" onClick={() => go("settings")}><Icon name="settings" /></button>
          <button class="icon-btn icon-btn--round" title="Lock" aria-label="Lock" onClick={async () => { await rpc("lock"); reload(false); }}><Icon name="lock" /></button>
        </div>
      </header>
      {tray && selected && (
        <AccountTray
          state={state}
          selected={selected}
          onClose={() => setTray(false)}
          onPick={async (id) => { setTray(false); if (id !== selected.id) { await rpc("select", { id }); reload(); } }}
          onAdd={() => { setTray(false); go("add"); }}
        />
      )}
      {selected && <SiteBar connections={state.connections} />}
      {!selected && (
        <section class="stack">
          {scan === "running" ? (
            <>
              <Sky seed="empty" lights="none" size="short">
                <h1 class="sky__title">Looking for your accounts</h1>
                <p class="sky__text">Checking which vault accounts these recovery words created.</p>
              </Sky>
              <p class="scan-status" role="status"><span class="spinner" aria-hidden="true" />This takes a few seconds</p>
            </>
          ) : (
            <>
              <Sky seed="empty" lights="none" size="short">
                <h1 class="sky__title">No accounts yet</h1>
                <p class="sky__text">Add the account you want to protect, or create a new vault account.</p>
              </Sky>
              <Btn onClick={() => go("add")}>Add an existing account</Btn>
              {scan === "failed" && <Btn kind="ghost" onClick={discover}>Look for my accounts again</Btn>}
              <Btn kind="ghost" onClick={async () => { await rpc("createAccount"); reload(); }}>Create a new vault account</Btn>
            </>
          )}
          <Err msg={err} />
        </section>
      )}
      {selected?.emergency && (
        <section class="alert-card" role="alert">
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
        <Sky seed={selected.address} lights={lightsOf(selected)}>
          <StatusChip a={selected} />
          <div class="sky__balance">
            {prices === null || selected.status === "undeployed" ? (
              <>
                <b class="num" key={selected.balances?.STRK}>{selected.balances ? formatUnits(selected.balances.STRK, 18, 4) : <Skeleton w="5ch" />}</b>
                <span>STRK</span>
              </>
            ) : (
              <b class="num" key={total ?? "-"} title="Total value of this account's tokens that have a price">{total !== null ? fmtUsd(total) : <Skeleton w="5ch" />}</b>
            )}
          </div>
          {(selected.balancesCachedAt || othersCached) && <span class="updating" role="status"><span class="spinner spinner--xs" aria-hidden="true" />Updating</span>}
          <span class="sky__addr">
            <a href={EXPLORER_CONTRACT + selected.address} target="_blank" rel="noreferrer" title="Open in explorer"><code>{shortAddr(selected.address)}</code></a>
            <Copy text={selected.address} bare />
          </span>
        </Sky>
      )}
      {selected && (
        <Tiles account={selected} go={go} onErr={setErr} reload={reload} />
      )}
      {selected?.problems?.map((p, i) => <div key={i} class="warn small">{p}</div>)}
      {selected && migration && migration.accountId === selected.id && (migration.error || migration.step < MIGRATION_STEPS.length) && (
        <div class="warn small">
          Last upgrade stopped at “{MIGRATION_STEPS[Math.min(migration.step, MIGRATION_STEPS.length - 1)]}”{migration.error ? `: ${friendlyError(migration.error).text}` : "."}
          {migration.error && friendlyError(migration.error).details && <ErrDetails raw={migration.error} />}
          {migration.txHash && <> <a href={EXPLORER_TX + migration.txHash} target="_blank" rel="noreferrer">View tx</a>.</>}
        </div>
      )}
      {selected && selected.status === "undeployed" && (
        <section class="next">
          <div class="next__head"><span class="next__icon"><Icon name="key" /></span><div><strong>Activate this account</strong><p>Fund it and deploy it. Then use it right away; the quantum upgrade is optional.</p></div></div>
          <Activate account={selected} onDone={() => reload()} />
        </section>
      )}
      {selected?.cannotSign && !selected.emergency && <div class="warn small" role="status">{selected.cannotSign}</div>}
      {selected && selected.status === "classical" && !selected.emergency && (
        <section class="next next--optional" aria-label="Optional upgrade">
          <div class="next__head"><span class="next__icon"><LightBars lights="pending" /></span><div><strong>Protect this account against quantum computers <span class="badge next__tag">Optional</span></strong><p>Add a Falcon-512 signature next to ECDSA. Same address, same funds. You can keep using the account as it is.</p></div></div>
          <Btn kind="ghost" onClick={() => go("migrate")}>Upgrade to hybrid</Btn>
        </section>
      )}
      {selected && selected.status === "hybrid" && !selected.verified && (
        <section class="next">
          <div class="next__head"><span class="next__icon"><Icon name="shieldCheck" /></span><div><strong>One last step</strong><p>The upgrade is on chain and your funds are safe. The wallet still has to prove both keys sign, with a tiny test transfer to yourself. If it fails, a network provider was busy: wait a minute and try again, or add your own RPC in Settings.</p></div></div>
          <Btn kind="ghost" onClick={async () => { try { await rpc("resumeVerification", { id: selected.id }); setErr(null); reload(); } catch (e) { setErr(errMsg(e)); } }}>Run the test transfer</Btn>
        </section>
      )}
      {selected && <Err msg={err} />}
      {selected && selected.status !== "undeployed" && (
        <ul class="assets" aria-label="Assets">
          <li class="asset"><TokenIcon sym="STRK" /><span class="asset__name">Starknet Token<small>Pays network fees</small></span><span class="asset__value"><b class="num">{selected.balances ? formatUnits(selected.balances.STRK, 18, 4) : <Skeleton />}</b>{selected.balances && usdOf(selected.balances.STRK, 18, prices?.STRK) && <small>{usdOf(selected.balances.STRK, 18, prices?.STRK)}</small>}</span></li>
          <li class="asset"><TokenIcon sym="ETH" /><span class="asset__name">Ether<small>Ether on Starknet</small></span><span class="asset__value"><b class="num">{selected.balances ? formatUnits(selected.balances.ETH, 18, 6) : <Skeleton />}</b>{selected.balances && usdOf(selected.balances.ETH, 18, prices?.ETH) && <small>{usdOf(selected.balances.ETH, 18, prices?.ETH)}</small>}</span></li>
          <OtherTokens rows={others} />
        </ul>
      )}
      {selected && selected.status !== "undeployed" && (
        <Btn kind="ghost" onClick={() => go("tokens")}>Token list</Btn>
      )}
      {selected && selected.status !== "undeployed" && (
        <Btn kind="ghost" onClick={() => go("add-token")}>Add a token</Btn>
      )}
      {selected && selected.status !== "undeployed" && <RecentActivity account={selected} onAll={() => go("history")} />}
    </main>
  );
}

/** "≈ $1,234.56" for a token amount, or null without a price. */
function usdOf(amount: string, decimals: number, price?: number): string | null {
  if (!price) return null;
  const v = (Number(BigInt(amount)) / 10 ** decimals) * price;
  if (!Number.isFinite(v)) return null;
  if (v > 0 && v < 0.01) return "< $0.01";
  return "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** USD price per whole STRK / ETH from the on-chain oracle (mainnet). undefined = loading, null = unavailable. */
function useCorePrices(tick: unknown) {
  const [p, setP] = useState<{ STRK: number; ETH: number } | null | undefined>(IS_MAINNET ? undefined : null);
  useEffect(() => {
    if (!IS_MAINNET) return;
    let live = true;
    rpc<Record<"STRK" | "ETH", { price: string; decimals: number }> | null>("usdPrices")
      .then((r) => { if (live) setP(r ? { STRK: Number(r.STRK.price) / 10 ** r.STRK.decimals, ETH: Number(r.ETH.price) / 10 ** r.ETH.decimals } : null); })
      .catch(() => { if (live) setP(null); }); // no old price shown as current
    return () => { live = false; };
  }, [tick]);
  return p;
}

/**
 * Tokens besides STRK and ETH, re-read on every fresh balance refresh. Shows the short-lived cache
 * first (marked `cached`) until the first fresh read lands. rows null until something is known.
 */
function useOtherTokens(account: AccountView | null) {
  const [shown, setShown] = useState<{ id: string; at: number; rows: TokenBalance[]; cached?: boolean } | null>(null);
  const tick = !account || account.balancesCachedAt ? null : account;
  useEffect(() => {
    if (!account || account.status === "undeployed") return;
    rpc<{ rows: TokenBalance[]; at: number } | null>("otherTokens", { id: account.id, cached: true })
      .then((c) => { if (c) setShown((s) => (s && s.id === account.id ? s : { id: account.id, at: c.at, rows: c.rows, cached: true })); })
      .catch(() => {});
  }, [account?.id]);
  useEffect(() => {
    if (!account || account.status === "undeployed") return;
    let live = true;
    rpc<TokenBalance[]>("otherTokens", { id: account.id })
      .then((rows) => { if (live) setShown({ id: account.id, at: Date.now(), rows }); })
      // A failed read keeps the last rows only while they are recent.
      .catch(() => { if (live) setShown((s) => (s && Date.now() - s.at < 45_000 ? s : null)); });
    return () => { live = false; };
  }, [account?.id, tick]);
  // Never another account's tokens.
  const mine = account && shown && shown.id === account.id ? shown : null;
  return { rows: mine?.rows ?? null, cached: !!mine?.cached };
}

/** Sum of everything the account holds that has a price, in USD; null while any part is loading. */
function totalUsd(a: AccountView, prices: { STRK: number; ETH: number } | null | undefined, others: TokenBalance[] | null): number | null {
  if (!prices || !a.balances || !others) return null;
  const units = (v: string, d: number) => Number(BigInt(v)) / 10 ** d;
  let t = units(a.balances.STRK, 18) * prices.STRK + units(a.balances.ETH, 18) * prices.ETH;
  for (const o of others) if (o.usd) t += units(o.balance, o.decimals) * o.usd;
  return Number.isFinite(t) ? t : null;
}

const fmtUsd = (v: number) => "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });


/** Second line under a token's symbol. */
function tokenNote(t: TokenBalance, detail: boolean): ComponentChildren {
  if (t.watched && BigInt(t.balance) === 0n) return "Added · no balance yet";
  const bits: string[] = [];
  if (t.name && t.name !== t.symbol) bits.push(t.name);
  if (t.raw) bits.push("raw units");
  if (t.verified === false) bits.push("Unverified");
  const text = bits.join(" · ");
  const addr = t.token.startsWith("0x")
    ? <a href={EXPLORER_CONTRACT + t.token} target="_blank" rel="noreferrer">{shortAddr(t.token)}</a>
    : null;
  if (detail) return text && addr ? <>{text}<br />{addr}</> : (text || addr);
  if (text) return text;
  return addr;
}

function AssetRow({ t, detail = false }: { t: TokenBalance; detail?: boolean }) {
  const usd = t.raw ? null : usdOf(t.balance, t.decimals, t.usd);
  const amount = t.raw ? formatUnits(t.balance, 0, 0) : formatUnits(t.balance, t.decimals, 4);
  return (
    <li class="asset">
      <TokenLogo t={t} />
      <span class="asset__name">{t.symbol}<small>{tokenNote(t, detail)}</small></span>
      <span class="asset__value"><b class="num">{amount}</b>{usd && <small>{usd}</small>}</span>
    </li>
  );
}

/** Rows for tokens besides STRK and ETH. */
function OtherTokens({ rows }: { rows: TokenBalance[] | null }) {
  return <>{(rows ?? []).map((t) => <AssetRow key={t.token} t={t} />)}</>;
}

/** Every token the account holds, with the contract address. STRK and ETH are included. */
function TokenList({ account, onBack, onAdd }: { account: AccountView; onBack: () => void; onAdd: () => void }) {
  const { rows } = useOtherTokens(account);
  const strk: TokenBalance | null = account.balances ? { token: "STRK", symbol: "STRK", name: "Starknet Token", decimals: 18, balance: account.balances.STRK } : null;
  const eth: TokenBalance | null = account.balances ? { token: "ETH", symbol: "ETH", name: "Ether", decimals: 18, balance: account.balances.ETH } : null;
  return (
    <main>
      <Header title="Tokens" onBack={onBack} />
      <p class="token-list__lead">Every token this account holds. A zero balance stays only for a token you added. Unverified tokens can be spam.</p>
      <ul class="assets" aria-label="All tokens">
        {strk && <AssetRow t={strk} detail />}
        {eth && <AssetRow t={eth} detail />}
        {rows === null && <li class="asset"><span class="asset__name">Loading<small>Reading holdings</small></span></li>}
        {(rows ?? []).map((t) => <AssetRow key={t.token} t={t} detail />)}
      </ul>
      {!rows?.length && rows !== null && <p class="small">No other tokens yet. STRK and ETH are listed above.</p>}
      <Btn kind="ghost" onClick={onAdd}>Add a token</Btn>
    </main>
  );
}

/** One action card. Cards share the row equally, whatever their number. */
/** Whether the site in the current tab is connected to this wallet, with a quick way out. */
function SiteBar({ connections }: { connections: string[] }) {
  const [origin, setOrigin] = useState<string | null>(null);
  const [allowed, setAllowed] = useState(false);
  const [linked, setLinked] = useState(false);
  useEffect(() => {
    // activeTab: opening the popup lets it read the current tab's address (nothing else).
    if (!chrome.tabs?.query) return;
    chrome.tabs.query({ active: true, currentWindow: true }).then(async ([tab]) => {
      try {
        const u = new URL(tab?.url ?? "");
        if (u.protocol !== "https:" && u.protocol !== "http:") return;
        setOrigin(u.origin);
        setAllowed(connections.includes(u.origin));
        // Ask the page itself whether it is using the wallet right now (no answer: it is not).
        const r = tab?.id !== undefined ? await chrome.tabs.sendMessage(tab.id, { kind: "linked?" }).catch(() => null) : null;
        setLinked(!!r?.linked);
      } catch { /* not a web page */ }
    }).catch(() => {});
  }, [connections]);
  if (!origin) return null;
  const host = origin.replace(/^https?:\/\//, "");
  const on = allowed && linked;
  const revoke = async () => { await rpc("disconnect", { origin }); setAllowed(false); setLinked(false); };
  return (
    <div class={`site-bar${on ? " site-bar--on" : ""}`} role="status">
      <span class="site-bar__dot" aria-hidden="true" />
      <span class="site-bar__text">{on ? <>Connected to <strong>{host}</strong></> : <>Not connected to <strong>{host}</strong></>}</span>
      {on && <button type="button" class="set-pill" onClick={revoke}>Disconnect</button>}
      {allowed && !linked && <button type="button" class="set-pill" title="This site may reconnect without asking. Remove that permission." onClick={revoke}>Revoke access</button>}
    </div>
  );
}

function Tile(props: { icon: IconName; label: string; hint?: string; primary?: boolean; disabled?: boolean; onClick?: () => unknown | Promise<unknown>; href?: string }) {
  const [busy, setBusy] = useState(false);
  const body = (
    <>
      <span class="tile__icon">{busy ? <span class="spinner" aria-label="working" /> : <Icon name={props.icon} size={20} />}</span>
      <span class="tile__text"><span class="tile__label">{props.label}</span>{props.hint && <span class="tile__hint">{props.hint}</span>}</span>
    </>
  );
  const cls = `tile${props.primary ? " tile--primary" : ""}`;
  if (props.href) return <a class={cls} href={props.href} target="_blank" rel="noreferrer">{body}</a>;
  return (
    <button class={cls} disabled={props.disabled || busy} aria-busy={busy || undefined} onClick={async () => {
      if (!props.onClick) return;
      setBusy(true);
      try { await props.onClick(); } finally { setBusy(false); }
    }}>{body}</button>
  );
}

/** The actions for this account, its next step first: deploy, upgrade or register keys, then the everyday ones. */
function Tiles({ account: a, go, onErr, reload }: { account: AccountView; go: (n: Screen["name"]) => void; onErr: (e: string | null) => void; reload: (b?: boolean) => Promise<void> }) {
  const tiles: preact.JSX.Element[] = [];
  if (a.status === "undeployed") {
    const funded = !!a.balances && !a.balancesCachedAt && BigInt(a.balances.STRK) > 0n;
    tiles.push(<Tile key="deploy" icon="key" label="Deploy" hint={funded ? "Activate it now" : "Add STRK first"} primary={funded} disabled={!funded}
      onClick={async () => { try { onErr(null); await rpc("activate", { id: a.id }); await reload(); } catch (e) { onErr(errMsg(e)); } }} />);
    tiles.push(<Tile key="receive" icon="receive" label="Receive" hint={funded ? "Your address" : "Add funds"} primary={!funded} onClick={() => go("receive")} />);
    if (FAUCET_URL && !funded) tiles.push(<Tile key="faucet" icon="external" label="Faucet" hint="Free test STRK" href={FAUCET_URL} />);
  } else {
    // Classic and hybrid accounts both send and swap; the upgrade is an optional card below.
    // Not while keys must be registered (C3), nor for an account this wallet cannot sign for.
    if (a.emergency) tiles.push(<Tile key="register" icon="shield" label="Register keys" primary onClick={() => go("migrate")} />);
    else if (!a.cannotSign) {
      tiles.push(<Tile key="send" icon="send" label="Send" primary onClick={() => go("send")} />);
      tiles.push(<Tile key="swap" icon="swap" label="Swap" onClick={() => go("swap")} />);
      if (IS_MAINNET) tiles.push(<Tile key="stake" icon="stake" label="Stake" onClick={() => go("stake")} />);
    }
    tiles.push(<Tile key="receive" icon="receive" label="Receive" onClick={() => go("receive")} />);
    tiles.push(<Tile key="history" icon="history" label="History" onClick={() => go("history")} />);
  }
  return <nav class={`tiles tiles--${tiles.length}`} aria-label="Actions">{tiles}</nav>;
}

// ---------------------------------------------------------------- history

const DAY = 86_400;
function dayLabel(t: number) {
  const d = new Date(t * 1000);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const start = today.getTime() / 1000;
  if (t >= start) return "Today";
  if (t >= start - DAY) return "Yesterday";
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}
const clock = (t: number) => new Date(t * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

function itemTitle(i: HistoryItem) {
  if (i.kind === "send") return "Sent";
  if (i.kind === "receive") return "Received";
  return i.label ?? "Contract call";
}
function itemIcon(i: HistoryItem): IconName {
  if (i.kind === "send") return "send";
  if (i.kind === "receive") return "receive";
  const l = i.label ?? "";
  if (l.startsWith("Approved")) return "plug";
  if (/upgrade|classical|Registered/i.test(l)) return "shield";
  if (/Rotated|Deployed/.test(l)) return "key";
  return "activity";
}

/** One history line; opens the transaction on Voyager. */
function HistoryRow({ i }: { i: HistoryItem }) {
  const sign = i.kind === "send" ? "−" : i.kind === "receive" ? "+" : "";
  const who = i.counterparty ? `${i.kind === "send" ? "To" : "From"} ${shortAddr(i.counterparty)}` : i.fee ? `Fee ${formatUnits(i.fee, 18, 4)} STRK` : "";
  return (
    <li>
      <a class="tx" href={EXPLORER_TX + i.hash} target="_blank" rel="noreferrer" title="Open in Voyager">
        <span class={`tx__icon tx__icon--${i.kind}`}><Icon name={itemIcon(i)} size={18} />{i.token && <TokenIcon sym={i.token} size={16} />}</span>
        <span class="tx__main">
          <span class="tx__title">{itemTitle(i)}{i.pending && <span class="badge">Pending</span>}</span>
          <small>{[who, i.time ? clock(i.time) : null].filter(Boolean).join(" · ")}</small>
        </span>
        {i.amount && i.token && <b class={`num tx__amount tx__amount--${i.kind}`}>{sign}{formatUnits(i.amount, 18, 4)} <span>{i.token}</span></b>}
      </a>
    </li>
  );
}

function RowsSkeleton({ n }: { n: number }) {
  return <>{Array.from({ length: n }, (_, k) => <li key={k} class="tx tx--ghost"><span class="tx__icon" /><span class="tx__main"><Skeleton w="40%" /><Skeleton w="60%" /></span></li>)}</>;
}

/** The last few lines on the home screen. */
function RecentActivity({ account, onAll }: { account: AccountView; onAll: () => void }) {
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setPage(null); setFailed(false);
    let fresh = false, shown = false;
    rpc<HistoryPage>("history", { id: account.id, count: 3, cached: true }).then((p) => { if (live && !fresh && p.items.length) { shown = true; setPage(p); } }).catch(() => {});
    // If the fresh read fails, keep what was already shown rather than hiding the list.
    rpc<HistoryPage>("history", { id: account.id, count: 3 }).then((p) => { fresh = true; if (live) setPage(p); }).catch(() => { if (live && !shown) setFailed(true); });
    return () => { live = false; };
  }, [account.id]);
  if (failed) return null;
  return (
    <section class="recent" aria-label="Recent activity">
      <div class="recent__head"><h2>Recent activity</h2><button class="link-btn" onClick={onAll}>See all</button></div>
      <ul class="txs">
        {!page ? <RowsSkeleton n={2} /> : page.items.length ? page.items.slice(0, 3).map((i) => <HistoryRow key={i.hash} i={i} />) : <li class="txs__empty">No transactions yet.</li>}
      </ul>
    </section>
  );
}

function History({ account, onBack }: { account: AccountView; onBack: () => void }) {
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [count, setCount] = useState(25);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const load = async (n: number, older: boolean) => {
    setLoading(true); setErr(null);
    try { setPage(await rpc<HistoryPage>("history", { id: account.id, count: n, older })); setCount(n); }
    catch (e) { setErr(errMsg(e)); }
    finally { setLoading(false); }
  };
  useEffect(() => {
    // What the wallet remembers first (instant), then only the new blocks; "Load older" reaches further back.
    let live = true;
    rpc<HistoryPage>("history", { id: account.id, count: 25, cached: true }).then((p) => { if (live && p.items.length) setPage((cur) => cur ?? p); }).catch(() => {});
    load(25, false).finally(() => { live = false; });
    return () => { live = false; };
  }, [account.id]);
  const groups: { day: string; items: HistoryItem[] }[] = [];
  for (const i of page?.items ?? []) {
    const day = i.pending ? "Pending" : i.time ? dayLabel(i.time) : "Earlier";
    const g = groups[groups.length - 1];
    if (g && g.day === day) g.items.push(i); else groups.push({ day, items: [i] });
  }
  return (
    <main>
      <Header title="History" onBack={onBack} />
      {!page && !err && <ul class="txs"><RowsSkeleton n={5} /></ul>}
      {page && !page.items.length && !loading && (
        <div class="empty">
          <span class="empty__icon"><Icon name="history" size={22} /></span>
          <strong>No transactions found yet</strong>
          <p>STRK and ETH you send or receive, and everything this account signs, shows up here.</p>
        </div>
      )}
      {groups.map((g) => (
        <section key={g.day} class="txs-day" aria-label={g.day}>
          <h2>{g.day}</h2>
          <ul class="txs">{g.items.map((i) => <HistoryRow key={i.hash} i={i} />)}</ul>
        </section>
      ))}
      <Err msg={err} />
      {page?.more && (
        <button class="btn ghost" disabled={loading} onClick={() => load(count + 25, true)}>
          {loading ? <><span class="spinner" aria-label="working" />Looking further back…</> : "Load older"}
        </button>
      )}
      {page && <a class="history__all" href={EXPLORER_CONTRACT + account.address} target="_blank" rel="noreferrer">Full history on Voyager<Icon name="external" size={12} /></a>}
      <p class="hint center-text">Shows STRK and ETH, and every transaction this account sent. Other tokens are on Voyager.</p>
    </main>
  );
}

/** Account switcher, as a tray that rises from the bottom over the home screen. */
function AccountTray({ state, selected, onClose, onPick, onAdd }: { state: PublicState; selected: AccountView; onClose: () => void; onPick: (id: string) => void; onAdd: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    (document.querySelector(".tray__sheet") as HTMLElement | null)?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div class="tray" onClick={onClose}>
      <div class="tray__sheet" role="dialog" aria-modal="true" aria-label="Accounts" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <div class="tray__head">
          <h2>Accounts</h2>
          <button class="icon-btn" aria-label="Close" onClick={onClose}><Icon name="x" /></button>
        </div>
        <ul class="tray__list">
          {state.accounts.map((a) => (
            <li key={a.id}>
              <button class={`acct-row${a.id === selected.id ? " is-on" : ""}`} aria-current={a.id === selected.id || undefined} onClick={() => onPick(a.id)}>
                <SkyDot seed={a.address} size={32} />
                <span class="acct-row__name">{a.label}<small><code>{shortAddr(a.address)}</code> · {statusText(a)}</small></span>
                {a.id === selected.id && <Icon name="check" size={16} />}
              </button>
            </li>
          ))}
        </ul>
        <Btn kind="ghost" icon="plus" onClick={onAdd}>Add account</Btn>
      </div>
    </div>
  );
}

function Activate({ account, onDone }: { account: AccountView; onDone: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  // Deploying spends STRK: show the fee and ask first.
  const [quote, setQuote] = useState<{ likely: string; max: string; balance: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const funded = account.balances && !account.balancesCachedAt && BigInt(account.balances.STRK) > 0n;
  if (quote) {
    const short = BigInt(quote.balance) < BigInt(quote.max);
    return (
      <div class="stack tight">
        <div class="fee">
          <div class="fee__head"><span>Deploy fee</span><strong class="num">about {formatUnits(quote.likely)} STRK</strong></div>
          <p class="fee__note">At most {formatUnits(quote.max)} STRK. Your balance: {formatUnits(quote.balance)} STRK. This puts the account on chain. The upgrade to hybrid is optional, later, with its own fee.</p>
        </div>
        {short && <div class="error">Your balance is below the fee limit, so the network would refuse it. Add a little more STRK first.</div>}
        <Btn disabled={short} onClick={async () => { try { await rpc("activate", { id: account.id }); setQuote(null); onDone(); } catch (e) { setErr(errMsg(e)); } }}>Confirm deploy</Btn>
        <Btn kind="ghost" onClick={() => { setQuote(null); setErr(null); }}>Cancel</Btn>
        <Err msg={err} />
      </div>
    );
  }
  return (
    <div class="stack tight">
      <p class="small muted">It exists only as an address until it is deployed. Send it {IS_MAINNET ? "" : "Sepolia "}STRK for gas: {IS_MAINNET ? "deploying costs a few cents and the upgrade a few STRK at mainnet prices" : "about 5 STRK covers deploy, upgrade and the first transfers"}.</p>
      <Btn disabled={!funded || busy} onClick={async () => { setBusy(true); try { setErr(null); setQuote(await rpc("estimateDeploy", { id: account.id })); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } }}>
        {funded ? "Deploy account" : "Waiting for STRK…"}
      </Btn>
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
            {result.cannotSign && <div class="warn small">This wallet cannot sign for it: {result.cannotSign}.</div>}
            {result.account.status === "classical" && !result.cannotSign && <div class="small muted">Ready to use as it is (ECDSA). The quantum upgrade is optional.</div>}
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
      <Sky seed={account.address} lights={done ? "two" : progress ? "pending" : rescue ? "broken" : "one"} fresh={!!done} size="short">
        <p class="sky__title">{done ? "Two lights" : rescue ? "Finish the second light" : "Add the second light"}</p>
        <p class="sky__text">{done ? "ECDSA + Falcon-512 now sign every transaction." : `${account.label} · same address, same funds`}</p>
      </Sky>
      {!info && !err && <div class="center"><span class="spinner" /></div>}
      {info && (
        <section class="stack">
          {rescue && <div class="error">{account.emergency} This sends only the key registration (<code>migrate</code>), signed with your ECDSA key.</div>}
          <p class="lede">{rescue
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
            <More summary="What changes">
              <dl class="fee__rows">
                <dt>Account type now</dt><dd>{info.kind}{info.version ? ` ${info.version}` : ""}</dd>
                <dt>Gas per transfer</dt><dd>about 20× a plain one</dd>
              </dl>
              <p class="fee__note">Also not available after the upgrade (yet): session keys, paymasters / gasless transactions, and dapps that check a 2-felt signature or allowlist wallet class hashes. Gas is paid {IS_MAINNET ? "in real STRK" : "at Sepolia prices, in cents"}.</p>
            </More>
          )}
          {!blocked && !rescue && (
            <label class="check"><input type="checkbox" checked={understand} onChange={(e) => setUnderstand((e.target as HTMLInputElement).checked)} /> {IS_MAINNET ? "I understand this changes how my account signs, and that anyone with my recovery words controls it" : "I understand this is Sepolia testnet: tokens have no value"}</label>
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
          {done && <div class="ok-box"><span><b>{rescue ? "Keys registered and verified." : "Upgraded and verified."}</b> ECDSA-only signatures are now rejected for this account.</span><Btn onClick={onBack}>Done</Btn></div>}
        </section>
      )}
      <Err msg={err} />
    </main>
  );
}

// ---------------------------------------------------------------- send / receive

function OtherToken({ accountId, onAdded, onErr }: { accountId: string; onAdded: (row: TokenBalance) => void; onErr: (e: string | null) => void }) {
  const [address, setAddress] = useState("");
  const add = async () => {
    onErr(null);
    if (!isAddress(address)) return onErr("Enter a Starknet token contract address.");
    try { onAdded(await rpc<TokenBalance>("addToken", { id: accountId, address: address.trim() })); setAddress(""); }
    catch (e) { onErr(errMsg(e)); }
  };
  return (
    <div class="stack">
      <Field label="Token contract" hint="The wallet reads the symbol and decimals from the contract, then you can send it.">
        <input class="input--mono" spellcheck={false} placeholder="0x…" value={address} onInput={(e) => setAddress((e.target as HTMLInputElement).value)} />
      </Field>
      <Btn kind="ghost" disabled={!isAddress(address)} onClick={add}>Add and select</Btn>
    </div>
  );
}

function Send({ account, onBack }: { account: AccountView; onBack: () => void }) {
  // "STRK", "ETH", or the address of another token this account holds (fresh read below).
  const [token, setToken] = useState<string>("STRK");
  const [others, setOthers] = useState<TokenBalance[]>([]);
  useEffect(() => { rpc<TokenBalance[]>("otherTokens", { id: account.id }).then(setOthers).catch(() => {}); }, [account.id]);
  const other = others.find((t) => t.token === token);
  const decimals = other ? other.decimals : 18;
  const symbol = other ? other.symbol : token;
  const hybrid = account.status === "hybrid";
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState<FeeQuote | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // Remembered balances only paint the home screen; sending always works from a fresh read.
  const bal = other ? other.balance : token === "STRK" || token === "ETH" ? (account.balancesCachedAt ? undefined : account.balances?.[token]) : undefined;
  const amountWei = useMemo(() => { try { return parseUnits(amount, decimals); } catch { return null; } }, [amount, decimals]);

  // Amount first, then recipient, then the signed review (quote). Checks are the same as before,
  // each run at the step where its input is entered.
  const [step, setStep] = useState<"amount" | "to">("amount");
  const next = () => {
    setErr(null);
    if (!amountWei || amountWei <= 0n) return setErr("Enter an amount.");
    if (bal && amountWei > BigInt(bal)) return setErr("Amount is more than the balance.");
    setStep("to");
  };
  const review = async () => {
    setErr(null);
    if (!isAddress(to)) return setErr("Enter a valid Starknet address.");
    if (!amountWei || amountWei <= 0n) return setErr("Enter an amount.");
    if (bal && amountWei > BigInt(bal)) return setErr("Amount is more than the balance.");
    try { setQuote(await rpc("prepareSend", { id: account.id, token, to: to.trim(), amountWei: amountWei.toString() })); } catch (e) { setErr(errMsg(e)); }
  };
  const edit = () => { if (quote) rpc("drop", { prepId: quote.prepId }); setQuote(null); setErr(null); };
  const backOne = () => {
    if (tx) return onBack();
    if (quote) return edit();
    if (step === "to") { setErr(null); return setStep("amount"); }
    onBack();
  };

  return (
    <main>
      <Header title="Send" onBack={backOne} />
      {!tx && <Steps total={3} at={quote ? 3 : step === "to" ? 2 : 1} />}
      {tx ? (
        <section class="result">
          <span class="result__icon"><Icon name="check" size={28} /></span>
          <h2 class="result__title">Sent</h2>
          <p class="muted"><b class="num">{amount} {symbol}</b> to <code>{shortAddr(to.trim())}</code>, signed with {hybrid ? "ECDSA + Falcon-512" : "your ECDSA key"}.</p>
          <a class="btn ghost" href={EXPLORER_TX + tx} target="_blank" rel="noreferrer">View on Voyager<Icon name="external" size={14} /></a>
          <Btn onClick={onBack}>Done</Btn>
        </section>
      ) : quote ? (
        <section class="stack">
          <div class="summary">
            <b class="summary__amount num">{amount} <span>{symbol}</span></b>
            <dl class="summary__rows">
              <dt>You send to</dt><dd><code title={to.trim()}>{shortAddr(to.trim())}</code></dd>
              <dt>From</dt><dd>{account.label} · <code>{shortAddr(account.address)}</code></dd>
            </dl>
          </div>
          <FeeBox quote={quote} />
          <Err msg={err} />
          <Btn onClick={async () => { try { setTx(await rpc("send", { prepId: quote.prepId })); } catch (e) { setErr(errMsg(e)); } }}>{hybrid ? "Sign with ECDSA + Falcon and send" : "Sign with ECDSA and send"}</Btn>
          <Btn kind="ghost" onClick={edit}>Edit</Btn>
        </section>
      ) : step === "amount" ? (
        <form class="stack" onSubmit={(e) => { e.preventDefault(); }}>
          <div class="segmented" role="radiogroup" aria-label="Token">
            {(["STRK", "ETH"] as const).map((t) => (
              <label key={t}><input type="radio" name="token" value={t} checked={token === t} onChange={() => { setToken(t); setErr(null); }} /><TokenIcon sym={t} size={20} />{t}</label>
            ))}
            {others.filter((t) => { try { return BigInt(t.balance) > 0n || t.token === token; } catch { return false; } }).map((t) => (
              <label key={t.token}><input type="radio" name="token" value={t.token} checked={token === t.token} onChange={() => { setToken(t.token); setErr(null); }} /><TokenLogo t={t} size={20} />{t.symbol}</label>
            ))}
          </div>
          <Field label="Amount" hint={bal ? `Balance: ${formatUnits(bal, decimals)} ${symbol}` : undefined}>
            <input class="amount-input num" inputMode="decimal" placeholder="0.0" autoFocus value={amount} onInput={(e) => setAmount((e.target as HTMLInputElement).value)} />
          </Field>
          <More summary="Send a different token">
            <OtherToken accountId={account.id} onAdded={(row) => { setOthers((list) => list.some((t) => t.token === row.token) ? list : [...list, row]); setToken(row.token); setErr(null); }} onErr={setErr} />
          </More>
          <Err msg={err} />
          <Btn type="submit" onClick={next}>Next</Btn>
        </form>
      ) : (
        <form class="stack" onSubmit={(e) => { e.preventDefault(); }}>
          <p class="lede">Sending <b class="num">{amount} {symbol}</b> on Starknet {NETWORK_LABEL}.</p>
          <Field label="To"><input class="input--mono" spellcheck={false} autoFocus placeholder="0x…" value={to} onInput={(e) => setTo((e.target as HTMLInputElement).value)} /></Field>
          <Err msg={err} />
          <Btn type="submit" onClick={review}>Review</Btn>
        </form>
      )}
    </main>
  );
}

function Receive({ account, onBack }: { account: AccountView; onBack: () => void }) {
  return (
    <main>
      <Header title="Receive" onBack={onBack} />
      <section class="stack receive">
        <div class="receive__plate">
          <AddressQr value={account.address} />
          <div class="receive__who"><SkyDot seed={account.address} size={20} /><strong>{account.label}</strong><span class="badge">Starknet {NETWORK_LABEL}</span></div>
        </div>
        <AddressGroups address={account.address} />
        <Copy text={account.address} label="Copy address" />
        <p class="notice"><Icon name="info" size={16} /><span>Send only Starknet <b>{NETWORK_LABEL}</b> assets to this address.</span></p>
      </section>
    </main>
  );
}

// ---------------------------------------------------------------- settings

const LOCK_CHOICES = [1, 5, 15, 30, 60, 120, 240];
const minutes = (m: number) => (m < 60 ? `${m} min` : m === 60 ? "1 hour" : `${m / 60} hours`);

/** One settings row: icon, title and description, with a control or a chevron at the end. */
/** Name the selected account, or take it off this wallet's list (it stays on chain). */
function AccountSettings({ account, onChanged }: { account: AccountView; onChanged: () => void }) {
  const [open, setOpen] = useState<"rename" | "remove" | null>(null);
  const [name, setName] = useState(account.label);
  const [err, setErr] = useState<string | null>(null);
  const toggle = (k: "rename" | "remove") => { setErr(null); setOpen(open === k ? null : k); };
  return (
    <section class="set-section">
      <h2>This account</h2>
      <div class="set-list">
        <SetRow icon="key" title="Name" sub={account.label} open={open === "rename"} onClick={() => toggle("rename")} />
        {open === "rename" && (
          <div class="set-panel">
            <form class="set-inline" onSubmit={(e) => e.preventDefault()}>
              <label class="sr-only" for="set-name">Account name</label>
              <input id="set-name" maxLength={40} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
              <Btn type="submit" disabled={!name.trim() || name.trim() === account.label} onClick={async () => { try { await rpc("rename", { id: account.id, label: name.trim() }); setOpen(null); onChanged(); } catch (e) { setErr(errMsg(e)); } }}>Save name</Btn>
            </form>
          </div>
        )}
        <SetRow icon="alert" title="Remove from this wallet" sub="It stays on chain; add it again from your words" danger open={open === "remove"} onClick={() => toggle("remove")} />
        {open === "remove" && (
          <div class="set-panel">
            <p class="small muted">{account.label} (<code>{shortAddr(account.address)}</code>) leaves this wallet's list. Its funds stay at its address; you can add it again with the same recovery words.</p>
            <Btn kind="danger" onClick={async () => { try { await rpc("removeAccount", { id: account.id }); setOpen(null); onChanged(); } catch (e) { setErr(errMsg(e)); } }}>Remove {account.label}</Btn>
          </div>
        )}
      </div>
      <Err msg={err} />
    </section>
  );
}

function SetRow(props: { icon: IconName; title: string; sub?: ComponentChildren; end?: ComponentChildren; open?: boolean; danger?: boolean; label?: string; onClick?: () => unknown }) {
  const body = (
    <>
      <span class="set-row__icon"><Icon name={props.icon} size={16} /></span>
      <span class="set-row__text"><strong>{props.title}</strong>{props.sub && <small>{props.sub}</small>}</span>
      {props.end ?? (props.onClick && <span class={`set-row__chev${props.open ? " is-open" : ""}`}><Icon name="chevron" size={16} /></span>)}
    </>
  );
  const cls = `set-row${props.danger ? " set-row--danger" : ""}`;
  if (!props.onClick) return <div class={cls}>{body}</div>;
  return <button type="button" class={cls} aria-expanded={props.open} aria-label={props.label} onClick={props.onClick}>{body}</button>;
}

function Settings({ state, selected, onBack, onReset }: { state: PublicState; selected: AccountView | null; onBack: () => void; onReset: () => void }) {
  const [autoLock, setAutoLock] = useState(state.settings.autoLockMinutes);
  const [rpcs, setRpcs] = useState(state.settings.rpcUrls.join("\n"));
  const [saved, setSaved] = useState(state.settings.rpcUrls);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pw, setPw] = useState("");
  const [words, setWords] = useState<string | null>(null);
  const [rot, setRot] = useState<(FeeQuote & { nextIndex: number }) | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [connections, setConnections] = useState(state.connections);
  const [rolledBack, setRolledBack] = useState<{ label: string; tx: string } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const toggle = (k: string) => { setErr(null); setOpen(open === k ? null : k); };
  const save = async (settings: { autoLockMinutes?: number; rpcUrls?: string[] }, note: string) => {
    try { await rpc("setSettings", { settings }); setErr(null); setMsg(note); return true; } catch (e) { setErr(errMsg(e)); return false; }
  };
  const lockChoices = LOCK_CHOICES.includes(autoLock) ? LOCK_CHOICES : [...LOCK_CHOICES, autoLock].sort((x, y) => x - y);
  const hybrid = selected?.status === "hybrid" ? selected : null;

  return (
    <main class="settings">
      <Header title="Settings" onBack={() => { setWords(null); onBack(); }} />
      {rolledBack && (
        <section class="ok-box">
          <span>{rolledBack.label} is a classical account again (ECDSA only). <a href={EXPLORER_TX + rolledBack.tx} target="_blank" rel="noreferrer">View tx</a></span>
          <span>You can upgrade it again from the home screen.</span>
        </section>
      )}
      {msg && <div class="set-note" role="status"><Icon name="check" size={14} /><span>{msg}</span></div>}
      <Err msg={err} />

      <section class="set-section">
        <h2>Security</h2>
        <div class="set-list">
          <SetRow icon="lock" title="Auto-lock" sub="Locks after this long idle" end={
            <select class="set-select" aria-label="Auto-lock after" value={String(autoLock)} onChange={async (e) => {
              const m = Number((e.target as HTMLSelectElement).value);
              if (await save({ autoLockMinutes: m }, `Auto-lock set to ${minutes(m)}.`)) setAutoLock(m);
            }}>{lockChoices.map((m) => <option key={m} value={m}>{minutes(m)}</option>)}</select>
          } />
          <SetRow icon="key" title="Recovery words" sub="Shown after you enter your password" open={open === "words"} onClick={() => { setWords(null); toggle("words"); }} />
          {open === "words" && (
            <div class="set-panel">
              {words ? (
                <>
                  <ol class="words">{words.split(" ").map((w, i) => <li key={i}><span>{i + 1}</span>{w}</li>)}</ol>
                  <Btn kind="ghost" onClick={() => setWords(null)}>Hide</Btn>
                </>
              ) : (
                <form class="set-inline" onSubmit={(e) => e.preventDefault()}>
                  <label class="sr-only" for="set-pw">Password</label>
                  <input id="set-pw" type="password" placeholder="Password" autoComplete="current-password" value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} />
                  <Btn type="submit" disabled={!pw} onClick={async () => { try { setWords(await rpc("revealWords", { password: pw })); setPw(""); setErr(null); } catch (e) { setErr(errMsg(e)); } }}>Show recovery words</Btn>
                </form>
              )}
            </div>
          )}
        </div>
      </section>

      {selected && <AccountSettings key={selected.id} account={selected} onChanged={onReset} />}

      {hybrid && (
        <section class="set-section">
          <h2>{hybrid.label}</h2>
          <div class="set-list">
            <SetRow icon="rotate" title="Rotate keys" sub={`New ECDSA + Falcon pair · key ${hybrid.keyIndex} → ${hybrid.keyIndex + 1}`} label={`Review rotation for ${hybrid.label}`} open={open === "rotate"}
              onClick={async () => {
                if (open === "rotate") { if (rot) rpc("drop", { prepId: rot.prepId }); setRot(null); return toggle("rotate"); }
                toggle("rotate");
                try { setRot(await rpc("prepareRotation", { id: hybrid.id })); } catch (e) { setErr(errMsg(e)); }
              }} />
            {open === "rotate" && (
              <div class="set-panel">
                <p class="small muted">Moves {hybrid.label} to a new key pair from the same words. The account checks a proof by the new pair first, so a bad key reverts instead of locking you out.</p>
                {!rot ? <div class="center"><span class="spinner" /></div> : (
                  <>
                    <CallsList calls={rot.calls} />
                    <FeeBox quote={rot} />
                    <Btn onClick={async () => { try { const h = await rpc("runRotation", { id: hybrid.id, prepId: rot.prepId, nextIndex: rot.nextIndex }); setMsg(`Rotated: ${h}`); setRot(null); setOpen(null); } catch (e) { setErr(errMsg(e)); } }}>Rotate now</Btn>
                  </>
                )}
              </div>
            )}
            <ReturnToClassical account={hybrid} open={open === "classical"} onToggle={() => toggle("classical")} onDone={(tx) => { setRolledBack({ label: hybrid.label, tx }); setOpen(null); onReset(); }} />
          </div>
        </section>
      )}

      <section class="set-section">
        <h2>Connected sites</h2>
        <div class="set-list">
          {connections.length === 0 && <SetRow icon="plug" title="No connected sites" sub="Sites you connect to appear here" />}
          {connections.map((o) => {
            const host = o.replace(/^https?:\/\//, "");
            return (
              <div class="set-row" key={o}>
                <SiteIcon origin={o} class="set-row__icon set-row__icon--site" size={18} />
                <span class="set-row__text"><strong>{host}</strong></span>
                <button type="button" class="set-pill" onClick={async () => { await rpc("disconnect", { origin: o }); setConnections(connections.filter((x) => x !== o)); }}>Disconnect</button>
              </div>
            );
          })}
        </div>
      </section>

      <section class="set-section">
        <h2>Network</h2>
        <div class="set-list">
          <SetRow icon="plug" title="RPC endpoints" sub={`Starknet ${NETWORK_LABEL} · ${saved.length} ${saved.length === 1 ? "endpoint" : "endpoints"}`} open={open === "rpc"} onClick={() => toggle("rpc")} />
          {open === "rpc" && (
            <div class="set-panel">
              <label class="sr-only" for="set-rpc">{NETWORK_LABEL} RPC URLs, one per line</label>
              <textarea id="set-rpc" rows={4} spellcheck={false} value={rpcs} onInput={(e) => setRpcs((e.target as HTMLTextAreaElement).value)} />
              <span class="hint">One https URL per line. The first that answers is used.</span>
              <Btn onClick={async () => { const urls = rpcs.split("\n"); if (await save({ rpcUrls: urls }, "RPC endpoints saved.")) setSaved(urls.map((u) => u.trim()).filter((u) => /^https:\/\//.test(u))); }}>Save endpoints</Btn>
            </div>
          )}
        </div>
      </section>

      <section class="set-section">
        <div class="set-list">
          <SetRow icon="alert" title="Remove wallet from this browser" sub="Your accounts stay on chain" danger open={open === "reset"} onClick={() => { setConfirmReset(false); toggle("reset"); }} />
          {open === "reset" && (
            <div class="set-panel">
              <p class="small muted">Only continue if your recovery words are written down. Without them you cannot get these accounts back.</p>
              {!confirmReset
                ? <Btn kind="danger" onClick={() => setConfirmReset(true)}>Remove wallet</Btn>
                : <Btn kind="danger" onClick={async () => { await rpc("reset"); onReset(); }}>Remove now</Btn>}
            </div>
          )}
        </div>
      </section>
    </main>
  );
}

/** Gate 7 / decision D10: one hybrid-signed transaction back to a plain OpenZeppelin account. */
function ReturnToClassical({ account, open, onToggle, onDone }: { account: AccountView; open: boolean; onToggle: () => void; onDone: (txHash: string) => void }) {
  const [understand, setUnderstand] = useState(false);
  const [pw, setPw] = useState("");
  const [quote, setQuote] = useState<FeeQuote | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      <SetRow icon="shield" title="Return to classical" sub="Remove Falcon from this account" open={open} onClick={onToggle} />
      {open && (
        <div class="set-panel">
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
        </div>
      )}
    </>
  );
}

render(<App />, document.getElementById("app")!);
