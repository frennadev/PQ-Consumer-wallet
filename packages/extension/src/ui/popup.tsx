import { render, type ComponentChildren } from "preact";
import { validateMnemonic } from "@scure/bip39";
import { wordlist as english } from "@scure/bip39/wordlists/english";
import { useEffect, useRef, useState } from "preact/hooks";
import { LOCKED_EVENT, rpc } from "./rpc.js";
import { Brand, Btn, CallsList, Copy, CopySecret, Err, ErrDetails, FeeBox, Field, GlassArt, Header, LightBars, More, SiteIcon, Skeleton, Sky, SkyDot, StatusChip, Steps, TokenIcon, TokenMark, VaultArt, fmtUsd, lightsOf, statusText, usdText } from "./components.js";
import { Icon, type IconName } from "./icons.js";
import { Lattice } from "./lattice.js";
import { friendlyError } from "../shared/errors.js";
import { formatUnits, isAddress, shortAddr } from "../shared/format.js";
import { padAddress } from "../shared/input.js";
import type { AccountView, FeeQuote, MigrationProgress, PublicState, TokenBalance } from "../shared/types.js";
import { isImportedAccount } from "../shared/types.js";
import { DEFAULT_SETTINGS, EXPLORER_CONTRACT, EXPLORER_TX, FAUCET_URL, IS_MAINNET, MIGRATION_STEPS, NETWORK_LABEL, WALLET_NAME } from "../shared/types.js";
import { reviewRpcLines } from "../shared/rpc-urls.js";
import { distinctProviders } from "../shared/network.js";
import { AddToken } from "./tokens.js";
import { Swap } from "./swap.js";
import { Bridge } from "./bridge.js";
import { Stake } from "./stake.js";
import { History, RecentActivity } from "./activity.js";
import { ActivityScreen, PopupTabs } from "./activity-feed.js";
import { Receive, Send, TestTransfer } from "./send.js";
import { ChainSwitcher, SolanaHome, SolanaSend, SolanaSwap, TokenPage, TxPreview, useSolanaAddresses, type ChainView, type SolanaPreview } from "./multichain.js";
import { configuredRelayerUrl } from "../shared/solana-net.js";
import { PROTECT_HASH } from "../shared/site.js";
import { CORE_TOKENS } from "../shared/tokens.js";
import { ImportSolanaAccount } from "./import-solana.js";

type Screen =
  | { name: "home" } | { name: "add" } | { name: "add-token" } | { name: "tokens" } | { name: "migrate" } | { name: "send"; token?: string } | { name: "swap" } | { name: "bridge"; from?: string } | { name: "stake" } | { name: "receive" } | { name: "settings" } | { name: "history" } | { name: "activity" }
  | { name: "sol-send" } | { name: "sol-swap" };

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function App() {
  const [state, setState] = useState<PublicState | null>(null);
  // #upgrade is how "Upgrade first" on a dapp request opens this page on the upgrade screen.
  const [screen, setScreen] = useState<Screen>(location.hash === "#upgrade" ? { name: "migrate" } : { name: "home" });
  const [loadErr, setLoadErr] = useState<string | null>(null);
  // Auto-lock while a screen was open: Unlock goes over it, and the screen (with what was typed)
  // stays mounted underneath until the password is back.
  const [relocked, setRelocked] = useState(false);
  const [chainView, setChainView] = useState<ChainView>("all");
  // #protect is how the website's exposure checker opens this page: Solana, on the move-a-wallet screen.
  const [openProtect, setOpenProtect] = useState(location.hash === PROTECT_HASH);
  const [solTick, setSolTick] = useState(0);
  const bumpSol = () => setSolTick((n) => n + 1);
  useEffect(() => {
    const on = () => setRelocked(true);
    window.addEventListener(LOCKED_EVENT, on);
    return () => window.removeEventListener(LOCKED_EVENT, on);
  }, []);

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
        if (ticket === seq.current) setState((prev) => keepBalances(full, prev ?? s));
      }
    } catch (e) { if (ticket === seq.current) setLoadErr(errMsg(e)); }
  };
  // The previous state, to keep the last balances on screen when a refresh cannot reach the network.
  const keepBalances = (next: PublicState, prev: PublicState | null): PublicState => {
    if (!prev) return next;
    return { ...next, accounts: next.accounts.map((a) => {
      if (a.balances || !a.balancesError) return a;
      const old = prev.accounts.find((o) => o.id === a.id && o.address === a.address);
      return old?.balances ? { ...a, balances: old.balances, balancesCachedAt: old.balancesCachedAt ?? Date.now() } : a;
    }) };
  };
  useEffect(() => { reload(); }, []);
  // A full lock unmounts the home. Auto-lock keeps it mounted, and reopening the popup
  // can too, so the overview is fetched again on unlock and whenever the popup is shown.
  useEffect(() => { if (state?.unlocked) bumpSol(); }, [state?.unlocked]);
  // Return SOL and empty token accounts a swap left on the signing key. Best-effort:
  // an older relayer refuses it, and the next swap still sweeps those accounts.
  useEffect(() => {
    if (!state?.unlocked) return;
    const acc = state.accounts.find((a) => a.id === state.selectedId) ?? state.accounts[0];
    if (!acc) return;
    let live = true;
    const run = () => {
      rpc<{ swept: boolean }>("solanaRecover", { index: acc.keyIndex, accountId: acc.id })
        .then((r) => { if (live && r?.swept) bumpSol(); })
        .catch(() => {});
    };
    run();
    const onShow = () => { if (document.visibilityState === "visible") run(); };
    document.addEventListener("visibilitychange", onShow);
    return () => { live = false; document.removeEventListener("visibilitychange", onShow); };
  }, [state?.unlocked, state?.selectedId]);
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === "visible") bumpSol(); };
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("focus", onShow);
    return () => { document.removeEventListener("visibilitychange", onShow); window.removeEventListener("focus", onShow); };
  }, []);
  useEffect(() => {
    if (!state?.unlocked) return;
    rpc<{ chain?: ChainView } | null>("suggestedChain").then((s) => {
      if (location.hash === PROTECT_HASH) return;
      if (s?.chain === "solana" || s?.chain === "starknet" || s?.chain === "xlayer") setChainView(s.chain);
    }).catch(() => {});
  }, [state?.unlocked]);
  // Keep balances current while the home screen is open (the web preview page stays open for
  // hours; the extension popup is reopened often): every 15 s while visible, and on return.
  const onHome = screen.name === "home" && !!state?.unlocked;
  useEffect(() => {
    if (!onHome) return;
    // One call with balances, so the numbers update in place instead of blanking first.
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      const ticket = ++seq.current;
      rpc<PublicState>("state", { balances: true }).then((s) => { if (ticket === seq.current) setState((prev) => keepBalances(s, prev)); }).catch(() => {});
    };
    const t = setInterval(tick, 15_000);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", tick); window.removeEventListener("focus", tick); };
  }, [onHome]);

  if (loadErr && !state) {
    return (
      <main>
        <Header title={WALLET_NAME} />
        <Err msg={loadErr} />
        <Btn onClick={() => { setLoadErr(null); return reload(); }}>Try again</Btn>
        <Btn kind="ghost" onClick={async () => { await rpc("lock").catch(() => {}); setLoadErr(null); await reload(false); }}>Lock the wallet</Btn>
      </main>
    );
  }
  if (!state) return <main class="center"><span class="spinner" /></main>;
  if (!state.initialized) return <Onboarding onDone={() => reload()} />;
  if (!state.unlocked && !relocked) return <Unlock onDone={() => reload()} imported={state.accounts.some(isImportedAccount)} />;

  const selected = state.accounts.find((a) => a.id === state.selectedId) ?? state.accounts[0] ?? null;
  const go = (name: Screen["name"]) => { document.body.dataset.dir = "fwd"; setScreen({ name } as Screen); };
  const back = () => { document.body.dataset.dir = "back"; setScreen({ name: "home" }); reload(); };
  const body = screenFor();
  return (
    <>
      <div style={{ display: relocked ? "none" : "contents" }} aria-hidden={relocked || undefined}>{body}</div>
      {relocked && <Unlock kept imported={state.accounts.some(isImportedAccount)} onDone={() => { setRelocked(false); reload(false); }} />}
    </>
  );

  function screenFor() {
  if (!state) return null;
  switch (screen.name) {
    case "add": return <AddAccount onBack={back} hasWords={state.hasWords !== false} />;
    // Reached from Manage tokens, so Back returns there.
    case "add-token": return selected ? <AddToken account={selected} onBack={() => { document.body.dataset.dir = "back"; setScreen({ name: "tokens" }); }} /> : null;
    case "tokens": return selected ? <TokenList account={selected} onBack={back} onAdd={() => go("add-token")} /> : null;
    case "migrate": return selected ? <Migrate account={selected} onBack={back} /> : null;
    case "swap": return selected ? <Swap account={selected} onBack={back} onUpgrade={() => go("migrate")} onRefresh={() => reload()} /> : null;
    case "bridge": return <BridgeScreen account={selected} initialFrom={screen.name === "bridge" ? screen.from : undefined} onBack={back} onRefresh={() => { reload(); bumpSol(); }} />;
    case "stake": return selected ? <Stake account={selected} onBack={back} onUpgrade={() => go("migrate")} onRefresh={() => reload()} /> : null;
    case "send": return selected ? <Send account={selected} token={screen.token} onBack={back} onUpgrade={() => go("migrate")} onRefresh={() => reload()} /> : null;
    case "receive": return selected ? <Receive account={selected} onBack={back} /> : null;
    case "history": return selected ? <History account={selected} onBack={back} /> : null;
    case "activity": return <ActivityScreen accountId={selected?.id ?? ""} index={selected?.keyIndex ?? 0} onBack={back} solanaOnly={isImportedAccount(selected)} />;
    case "sol-send": return <SolanaSend index={selected?.keyIndex ?? 0} accountId={selected?.id ?? ""} onBack={back} onRefresh={bumpSol} />;
    case "sol-swap": return <SolanaSwap index={selected?.keyIndex ?? 0} accountId={selected?.id ?? ""} onBack={back} onRefresh={bumpSol} />;
    case "settings": return <Settings state={state} selected={selected} onBack={back} onReset={() => reload()} onRefresh={bumpSol} />;
    default: return !selected
      ? <Home state={state} selected={selected} go={go} reload={reload} onView={setChainView} />
      : <SolanaHome state={state} selected={selected} view={isImportedAccount(selected) ? "solana" : chainView} onView={setChainView} go={go} onActivity={() => go("activity")} onBridge={(from) => { document.body.dataset.dir = "fwd"; setScreen({ name: "bridge", from }); }} onStarknet={(action, token) => { document.body.dataset.dir = "fwd"; if (action === "send") setScreen({ name: "send", token }); else if (action === "swap") setScreen({ name: "swap" }); else setScreen({ name: "receive" }); }} onStarknetScreen={(name) => go(name)} reload={reload} refresh={solTick} onRefresh={bumpSol} startImport={openProtect} onImportClosed={() => { setOpenProtect(false); if (location.hash === PROTECT_HASH) history.replaceState(null, "", location.pathname); }} accountPanel={isImportedAccount(selected) ? null : <StarknetAccountPanel state={state} selected={selected} go={go} reload={reload} view={chainView} />} />;
  }
  }
}

function BridgeScreen({ account, initialFrom, onBack, onRefresh }: { account: AccountView | null; initialFrom?: string; onBack: () => void; onRefresh?: () => void }) {
  const [solanaAddress, setSolanaAddress] = useState("");
  useEffect(() => {
    if (!account) return;
    rpc<{ address?: string }>("solanaOverview", { index: account.keyIndex, accountId: account.id })
      .then((row) => setSolanaAddress(row.address ?? ""))
      .catch(() => setSolanaAddress(""));
  }, [account?.id, account?.keyIndex]);
  return <Bridge account={account && !isImportedAccount(account) ? account : account} solanaAddress={solanaAddress || account?.solanaAddress || ""} solanaImported={isImportedAccount(account)} initialFrom={initialFrom} onBack={onBack} onRefresh={onRefresh} />;
}

// ---------------------------------------------------------------- onboarding

const WORD_COUNTS = [12, 15, 18, 21, 24];
const WORDS = new Set(english);

/**
 * Live feedback on typed recovery words, checked here against the BIP-39 list and checksum:
 * nothing is logged, stored or sent. Names a wrong word by its position, never by its text.
 */
function wordsCheck(text: string): { count: string; problem: string | null; ok: boolean } {
  const list = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const n = list.length;
  const target = n <= 12 ? 12 : 24;
  const count = n === 0 ? "0 of 12 or 24 words" : WORD_COUNTS.includes(n) ? `${n} words` : `${n} of ${target} words`;
  // The last word may still be being typed: only call it wrong once no list word starts with it.
  const typing = !/\s$/.test(text);
  const bad = list.findIndex((w, i) => !WORDS.has(w) && !(typing && i === n - 1 && english.some((x) => x.startsWith(w))));
  if (bad >= 0) return { count, problem: `Word ${bad + 1} is not a recovery word. Check its spelling.`, ok: false };
  if (n > 24) return { count, problem: `${n} words: a recovery phrase has 12 or 24.`, ok: false };
  if (!WORD_COUNTS.includes(n) || list.some((w) => !WORDS.has(w))) return { count, problem: null, ok: false };
  if (!validateMnemonic(list.join(" "), english)) return { count, problem: `${n} words, but they do not fit together. Check the order and spelling.`, ok: false };
  return { count, problem: null, ok: true };
}

function Onboarding({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<"welcome" | "create" | "quiz" | "restore" | "password" | "solana">("welcome");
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

  const strength = pwStrength(pw);
  if (mode === "solana") return <ImportSolanaAccount fromWelcome onDone={onDone} onBack={() => setMode("welcome")} />;
  return (
    <main class={mode === "welcome" ? "welcome" : "onboard"}>
      {mode === "welcome" ? (
        <>
          <div class="welcome__bar"><Brand size={20} /></div>
          <div class="welcome__art"><Lattice hint={false} /></div>
          <header class="welcome__head">
            <h1 class="display">Safe from<em>tomorrow.</em></h1>
            <p class="welcome__lede">A wallet that signs with two keys, so even a quantum computer can't get in.</p>
          </header>
        </>
      ) : (
        <Header title={mode === "create" ? "Your recovery words" : mode === "quiz" ? "Check your copy" : mode === "restore" ? "Restore with words" : "Set a password"} onBack={() => { setErr(null); setMode(mode === "quiz" ? "create" : mode === "password" ? (create ? "quiz" : "restore") : "welcome"); }} />
      )}
      {mode !== "welcome" && <Steps total={create ? 3 : 2} at={mode === "create" ? 1 : mode === "quiz" ? 2 : mode === "restore" ? 1 : create ? 3 : 2} />}
      {mode === "welcome" && (
        <section class="stack welcome__actions">
          <div class="welcome__pair">
            <Btn onClick={startCreate}>Create wallet</Btn>
            <Btn kind="ghost" onClick={() => setMode("restore")}>Import wallet</Btn>
          </div>
          <Btn kind="ghost" onClick={() => setMode("solana")}>Import Solana wallet</Btn>
          <p class="fine">Experimental · start with small amounts</p>
        </section>
      )}
      {mode === "create" && (
        <section class="stack words-screen">
          {/* The words come first: all 24 fit on the first screen, no scrolling. */}
          <h2 class="words-screen__title">Write these words <em>on paper.</em></h2>
          <p class="words-screen__warn"><Icon name="shield" size={14} /><span>Your <b>only way back in</b>. Never share them or type them into a website.</span></p>
          <ol class="words words--tight">{words.split(" ").map((w, i) => <li key={i} style={{ "--i": i }}><span>{i + 1}</span>{w}</li>)}</ol>
          <CopySecret text={words} />
          <label class="check"><input type="checkbox" checked={saved} onChange={(e) => setSaved((e.target as HTMLInputElement).checked)} /> I wrote these words down</label>
          <Btn disabled={!saved} onClick={startQuiz}>Continue</Btn>
        </section>
      )}
      {mode === "quiz" && (
        <section class="stack">
          <p class="lede">Let's make sure your paper copy is right. Type these words from it.</p>
          {quiz.map((q, k) => (
            <Field key={q.i} label={`Word #${q.i + 1}`}>
              <input autocomplete="off" autoCapitalize="off" spellcheck={false} value={q.v} onInput={(e) => setQuiz(quiz.map((x, j) => (j === k ? { ...x, v: (e.target as HTMLInputElement).value } : x)))} />
            </Field>
          ))}
          <Err msg={err} />
          <Btn onClick={checkQuiz} disabled={quiz.some((q) => !q.v.trim())}>Check my words</Btn>
        </section>
      )}
      {mode === "restore" && (() => {
        const w = wordsCheck(words);
        return (
          <section class="stack">
            <p class="lede">Type or paste the recovery words from your other wallet, in order, with a space between each.</p>
            <Field label="Recovery words" hint="12 or 24 words. They are checked here and never leave this extension.">
              <textarea rows={4} autocomplete="off" spellcheck={false} value={words} aria-describedby="words-count" onInput={(e) => setWords((e.target as HTMLTextAreaElement).value)} />
            </Field>
            <p id="words-count" class={`words-count${w.problem ? " words-count--bad" : w.ok ? " words-count--ok" : ""}`} role="status">
              {w.ok && <Icon name="check" size={13} />}{w.problem ?? w.count}
            </p>
            <Err msg={err} />
            <Btn onClick={() => { setErr(null); setCreate(false); setMode("password"); }} disabled={!w.ok}>Continue</Btn>
          </section>
        );
      })()}
      {mode === "password" && (
        <section class="stack">
          <VaultArt />
          <p class="lede">You'll type this each time you open AetherBase. It locks the wallet on this computer only: it can't bring back your words, so keep those on paper too.</p>
          <Field label="Password"><input type="password" autocomplete="new-password" value={pw} onInput={(e) => { setPw((e.target as HTMLInputElement).value); setErr(null); }} /></Field>
          {pw && (
            <p class="pw-meter" role="status">
              <span class="pw-meter__bar"><i style={{ "--w": `${strength.pct}%`, "--v": strength.color }} /></span>{strength.label}
            </p>
          )}
          <Field label="Repeat password"><input type="password" autocomplete="new-password" value={pw2} onInput={(e) => { setPw2((e.target as HTMLInputElement).value); setErr(null); }} /></Field>
          <Err msg={err} />
          <Btn onClick={finish}>Create wallet</Btn>
        </section>
      )}
    </main>
  );
}

/** A rough guide to a password's strength, for the meter under the field. It blocks nothing:
 *  the only rule is 8 characters, checked on Create. */
function pwStrength(pw: string): { pct: number; label: string; color: string } {
  if (pw.length < 8) return { pct: Math.max(8, pw.length * 6), label: `${8 - pw.length} more character${8 - pw.length === 1 ? "" : "s"}`, color: "var(--danger)" };
  let score = 1;
  if (pw.length >= 12) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) score++;
  return score >= 4 ? { pct: 100, label: "Strong", color: "var(--violet)" }
    : score >= 2 ? { pct: 66, label: "Good", color: "var(--text)" }
    : { pct: 40, label: "OK. Longer is stronger", color: "var(--warning)" };
}

function Unlock({ onDone, kept, imported = false }: { onDone: () => void; kept?: boolean; imported?: boolean }) {
  const [pw, setPw] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [show, setShow] = useState(false);
  // The lock is the glass box itself: it waits in pieces, each character pulls more cubes home,
  // the right password locks the last ones in with a strike; a wrong one knocks it apart again.
  const [opening, setOpening] = useState(false);
  const [strike, setStrike] = useState(0);
  const [shatter, setShatter] = useState(0);
  const [failed, setFailed] = useState(false);
  const gather = opening ? 1 : failed ? 0 : Math.min(0.86, pw.length * 0.09);
  const submit = async () => {
    if (!pw || opening) return;
    try {
      await rpc("unlock", { password: pw });
      setOpening(true);
      setStrike((n) => n + 1);
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      window.setTimeout(onDone, calm ? 0 : 750);
    } catch (e) {
      setErr(errMsg(e));
      setFailed(true);
      setShatter((n) => n + 1);
    }
  };
  return (
    <main class={`unlock${opening ? " is-opening" : ""}`}>
      <div class="unlock__art"><Lattice auto={false} hint={false} gather={gather} strike={strike} shatter={shatter} /></div>
      <header class="unlock__head">
        <h1 class="display">{kept ? <>Locked<em>for safety.</em></> : <>Welcome<em>back.</em></>}</h1>
        <p>{kept ? "It locked itself while you were away. Your password puts it back together; nothing you entered is lost." : "Type your password to put it back together."}</p>
      </header>
      <form class="lock__form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <label class="lock__pw">
          <span class="sr-only">Password</span>
          <input type={show ? "text" : "password"} autoFocus placeholder="Password" autoComplete="current-password" value={pw} onInput={(e) => { setPw((e.target as HTMLInputElement).value); setErr(null); setFailed(false); }} />
          <button type="button" class="lock__eye" aria-label={show ? "Hide password" : "Show password"} aria-pressed={show} onClick={() => setShow(!show)}>{show ? "Hide" : "Show"}</button>
        </label>
        <Err msg={err} />
        <Btn type="submit" disabled={!pw} onClick={submit}>Unlock</Btn>
        {!confirmReset ? (
          <button type="button" class="link-btn lock__forgot" onClick={() => setConfirmReset(true)}>Forgot password? Restore from words</button>
        ) : (
          <div class="warn">
            {imported
              ? "This removes the wallet from this browser. You need your recovery words, or the imported key if this wallet has no words, to restore it. Your accounts on chain are not affected."
              : "This removes the wallet from this browser. You need your recovery words to restore it. Your accounts on chain are not affected."}
            <Btn kind="danger" onClick={async () => { await rpc("reset"); onDone(); }}>Remove and restore</Btn>
          </div>
        )}
      </form>
    </main>
  );
}

// ---------------------------------------------------------------- home

/** Starknet account work that stays on the homepage: deploy, upgrade, and a failed balance read. */
function StarknetAccountPanel({ state, selected, go, reload, view = "all" }: { state: PublicState; selected: AccountView; go: (n: Screen["name"]) => void; reload: (b?: boolean) => Promise<void>; view?: ChainView }) {
  const [migration, setMigration] = useState<MigrationProgress | null>(null);
  useEffect(() => { rpc<MigrationProgress | null>("migrationProgress").then(setMigration).catch(() => {}); }, [selected.id]);
  return (
    <>
      <SiteBar connections={state.connections} />
      {/* On the Starknet view the panel above already says this; elsewhere, one line for the Starknet account. */}
      {view !== "starknet" && (
        <div class="net-status" role="status"><Icon name="chainStarknet" size={15} /><span>Starknet account</span><StatusChip a={selected} /></div>
      )}
      {selected.emergency && (
        <section class="alert-card" role="alert">
          <b>{selected.emergency}</b>
          <Btn kind="danger" onClick={() => go("migrate")}>Register my keys now</Btn>
        </section>
      )}
      {selected.verifierRevoked && (
        <section class="warn stack">
          <b>{selected.verifierRevoked}</b>
          <Btn kind="ghost" onClick={() => go("settings")}>See options</Btn>
        </section>
      )}
      {selected.balancesError && (
        <section class="notice notice--warn small offline" role="status">
          <Icon name="alert" size={14} />
          <span class="offline__body">
            <span>{selected.balances ? `Couldn't reach Starknet. Showing the last balances this wallet read; they may be out of date.` : "Couldn't reach Starknet, so balances and account checks are not shown yet."}</span>
            <span class="offline__actions"><button type="button" class="link-btn" onClick={() => reload()}>Retry</button><ErrDetails raw={selected.balancesError} /></span>
          </span>
        </section>
      )}
      {selected.problems?.map((p, i) => { const t = problemText(p); return <div key={i} class="warn small">{t.text}{t.details && <ErrDetails raw={t.details} />}</div>; })}
      {migration && migration.accountId === selected.id && (migration.error || migration.step < MIGRATION_STEPS.length - 1) && (
        <div class="warn small">
          Last upgrade stopped at “{MIGRATION_STEPS[Math.min(migration.step, MIGRATION_STEPS.length - 1)]}”{migration.error ? `: ${friendlyError(migration.error).text}` : "."}
          {migration.error && friendlyError(migration.error).details && <ErrDetails raw={migration.error} />}
          {migration.txHash && <> <a href={EXPLORER_TX + migration.txHash} target="_blank" rel="noreferrer">View tx</a>.</>}
        </div>
      )}
      {selected.status === "undeployed" && (
        <section class="next">
          <div class="next__head"><span class="next__icon"><Icon name="key" /></span><div><strong>Activate your Starknet account</strong><p>It needs a little STRK to go on chain. Then you can use it right away; the quantum upgrade is optional.</p></div></div>
          <Activate account={selected} onDone={() => reload()} />
        </section>
      )}
      {selected.cannotSign && !selected.emergency && <div class="warn small" role="status">{selected.cannotSign}</div>}
      {selected.status === "classical" && !selected.emergency && (
        <section class="next next--optional" aria-label="Optional upgrade">
          <div class="next__head"><span class="next__icon"><LightBars lights="pending" /></span><div><strong>Protect this account against quantum computers <span class="badge next__tag">Optional</span></strong><p>Add a quantum-safe key (Falcon-512) next to your usual one (ECDSA). Same address, same funds. You can keep using the account as it is.</p></div></div>
          <Btn kind="ghost" onClick={() => go("migrate")}>Upgrade to hybrid</Btn>
        </section>
      )}
      {selected.status === "hybrid" && !selected.verified && !selected.emergency && (
        <section class="next">
          <div class="next__head"><span class="next__icon"><Icon name="shieldCheck" /></span><div><strong>One last step</strong><p>The upgrade is on chain and your funds are safe. To prove both keys work, send a tiny test transfer to yourself: 1 fri of STRK plus the network fee. You review it first.</p></div></div>
          <TestTransfer key={selected.id} account={selected} onDone={() => reload()} />
        </section>
      )}
    </>
  );
}

function Home({ state, selected, go, reload, onView }: { state: PublicState; selected: AccountView | null; go: (n: Screen["name"]) => void; reload: (b?: boolean) => Promise<void>; onView: (v: ChainView) => void }) {
  const { rows: others, cached: othersCached } = useOtherTokens(selected);
  const prices = useCorePrices(selected && !selected.balancesCachedAt ? selected : null);
  const total = selected ? totalUsd(selected, prices, others) : null;
  const [err, setErr] = useState<string | null>(null);
  const [migration, setMigration] = useState<MigrationProgress | null>(null);
  const [tray, setTray] = useState(false);
  const [held, setHeld] = useState<{ id: string; symbol: string; address: string; raw: string; decimals: number; balance: string; usd: string | null } | null>(null);
  const [heldAction, setHeldAction] = useState<null | "send" | "swap" | "receive">(null);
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
  const openCore = (sym: "STRK" | "ETH", balance: string | undefined, frac: number) => {
    const v = balance ? bigUnits(balance, 18, frac) : null;
    setHeldAction(null);
    setHeld({ id: sym, symbol: sym, address: CORE_TOKENS[sym], raw: balance ?? "0", decimals: 18, balance: v?.text ?? "—", usd: balance ? usdText(balance, 18, prices?.[sym]) : null });
  };
  if (selected && held && heldAction === "send") return <Send account={selected} token={held.id} onBack={() => setHeldAction(null)} onUpgrade={() => go("migrate")} onRefresh={() => reload()} />;
  if (selected && held && heldAction === "swap") return <Swap account={selected} onBack={() => setHeldAction(null)} onUpgrade={() => go("migrate")} onRefresh={() => reload()} />;
  if (selected && held && heldAction === "receive") return <Receive account={selected} onBack={() => setHeldAction(null)} />;
  if (selected && held) {
    return (
      <TokenPage
        symbol={held.symbol}
        chain="starknet"
        balance={held.balance}
        raw={held.raw}
        decimals={held.decimals}
        usd={held.usd}
        address={held.address}
        addressLabel="Contract"
        explorerHref={EXPLORER_CONTRACT + held.address}
        explorerName="Voyager"
        accountId={selected.id}
        onBack={() => setHeld(null)}
        onSend={() => setHeldAction("send")}
        onSwap={() => setHeldAction("swap")}
        onReceive={() => setHeldAction("receive")}
      />
    );
  }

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
      <PopupTabs tab="home" onHome={() => {}} onActivity={() => go("activity")} />
      <ChainSwitcher view="starknet" onChange={onView} />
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
              <div class="setup__head setup__head--center">
                <GlassArt name="empty" class="empty__art" />
                <h1 class="display">Looking for<em>your accounts.</em></h1>
                <p class="muted">Checking which accounts belong to your recovery words.</p>
              </div>
              <p class="scan-status" role="status"><span class="spinner" aria-hidden="true" />This takes a few seconds</p>
            </>
          ) : (
            <>
              <div class="setup__head setup__head--center">
                <GlassArt name="empty" class="empty__art" />
                <h1 class="display">No accounts<em>yet.</em></h1>
                <p class="muted">Bring in an account you already use, or make a fresh one. Both get the same two-key protection.</p>
              </div>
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
            {prices === null || selected.status === "undeployed" ? (() => {
              const strk = selected.balances ? bigUnits(selected.balances.STRK, 18, 4) : null;
              return (
                <>
                  <b class={`num${headSize(strk?.text)}`} key={selected.balances?.STRK} title={strk?.full}>{strk ? strk.text : selected.balancesError ? "—" : <Skeleton w="5ch" />}</b>
                  <span>STRK</span>
                </>
              );
            })() : (() => {
              const t = total !== null ? headUsd(total) : null;
              return <b class={`num${headSize(t ?? undefined)}`} key={total ?? "-"} title={total !== null ? `${fmtUsd(total)}: total value of this account's verified tokens that have a price` : undefined}>{t ?? (selected.balancesError && !selected.balances ? "—" : <Skeleton w="5ch" />)}</b>;
            })()}
          </div>
          {selected.balancesError
            ? <span class="updating updating--stale" role="status"><Icon name="alert" size={12} />{selected.balances ? `As of ${agoText(selected.balancesCachedAt)}` : "Not checked"}</span>
            : (selected.balancesCachedAt || othersCached) && <span class="updating" role="status"><span class="spinner spinner--xs" aria-hidden="true" />Updating</span>}
          <span class="sky__addr">
            <a href={EXPLORER_CONTRACT + padAddress(selected.address)} target="_blank" rel="noreferrer" title="Open in explorer"><code>{shortAddr(padAddress(selected.address))}</code></a>
            <Copy text={padAddress(selected.address)} bare />
          </span>
        </Sky>
      )}
      {selected && (
        <Tiles account={selected} go={go} />
      )}
      {selected?.balancesError && (
        <section class="notice notice--warn small offline" role="status">
          <Icon name="alert" size={14} />
          <span class="offline__body">
            <span>{selected.balances ? "Couldn't reach Starknet. Showing the last balances this wallet read; they may be out of date." : "Couldn't reach Starknet, so balances and account checks are not shown yet."}</span>
            <span class="offline__actions"><button type="button" class="link-btn" onClick={() => reload()}>Retry</button><ErrDetails raw={selected.balancesError} /></span>
          </span>
        </section>
      )}
      {selected?.problems?.map((p, i) => { const t = problemText(p); return <div key={i} class="warn small">{t.text}{t.details && <ErrDetails raw={t.details} />}</div>; })}
      {selected && migration && migration.accountId === selected.id && (migration.error || migration.step < MIGRATION_STEPS.length - 1) && (
        <div class="warn small">
          Last upgrade stopped at “{MIGRATION_STEPS[Math.min(migration.step, MIGRATION_STEPS.length - 1)]}”{migration.error ? `: ${friendlyError(migration.error).text}` : "."}
          {migration.error && friendlyError(migration.error).details && <ErrDetails raw={migration.error} />}
          {migration.txHash && <> <a href={EXPLORER_TX + migration.txHash} target="_blank" rel="noreferrer">View tx</a>.</>}
        </div>
      )}
      {selected && selected.status === "undeployed" && (
        <section class="next">
          <div class="next__head"><span class="next__icon"><Icon name="key" /></span><div><strong>Activate your Starknet account</strong><p>It needs a little STRK to go on chain. Then you can use it right away; the quantum upgrade is optional.</p></div></div>
          <Activate account={selected} onDone={() => reload()} />
        </section>
      )}
      {selected?.cannotSign && !selected.emergency && <div class="warn small" role="status">{selected.cannotSign}</div>}
      {selected && selected.status === "classical" && !selected.emergency && (
        <section class="next next--optional" aria-label="Optional upgrade">
          <div class="next__head"><span class="next__icon"><LightBars lights="pending" /></span><div><strong>Protect this account against quantum computers <span class="badge next__tag">Optional</span></strong><p>Add a quantum-safe key (Falcon-512) next to your usual one (ECDSA). Same address, same funds. You can keep using the account as it is.</p></div></div>
          <Btn kind="ghost" onClick={() => go("migrate")}>Upgrade to hybrid</Btn>
        </section>
      )}
      {selected && selected.status === "hybrid" && !selected.verified && !selected.emergency && (
        <section class="next">
          <div class="next__head"><span class="next__icon"><Icon name="shieldCheck" /></span><div><strong>One last step</strong><p>The upgrade is on chain and your funds are safe. To prove both keys work, send a tiny test transfer to yourself: 1 fri of STRK plus the network fee. You review it first.</p></div></div>
          <TestTransfer key={selected.id} account={selected} onDone={() => reload()} />
        </section>
      )}
      {selected && <Err msg={err} />}
      {selected && selected.status !== "undeployed" && (
        <ul class={`assets${selected.balancesError ? " assets--stale" : ""}`} aria-label="Assets">
          <CoreRow sym="STRK" name="Starknet Token" note="Pays network fees" balance={selected.balances?.STRK} frac={4} price={prices?.STRK} failed={!!selected.balancesError} onOpen={() => openCore("STRK", selected.balances?.STRK, 4)} />
          <CoreRow sym="ETH" name="Ether" note="Ether on Starknet" balance={selected.balances?.ETH} frac={6} price={prices?.ETH} failed={!!selected.balancesError} onOpen={() => openCore("ETH", selected.balances?.ETH, 6)} />
          <OtherTokens rows={others} onOpen={(t) => {
            const amount = t.raw ? { text: formatUnits(t.balance, 0, 0) } : bigUnits(t.balance, t.decimals, 4);
            setHeldAction(null);
            setHeld({ id: t.token, symbol: t.symbol, address: t.token, raw: t.balance, decimals: t.decimals, balance: amount.text, usd: usdText(t.balance, t.decimals, priceOf(t)) });
          }} />
          <li class="assets__foot"><button type="button" class="assets__manage" onClick={() => go("tokens")}>Manage tokens<Icon name="chevron" size={14} /></button></li>
        </ul>
      )}
      {selected && selected.status !== "undeployed" && <RecentActivity account={selected} onAll={() => go("activity")} />}
    </main>
  );
}

/** "5 min ago" for a cached balance's time. */
function agoText(at?: number): string {
  if (!at) return "earlier";
  const m = Math.round((Date.now() - at) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 36 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

/** An account problem from the background in plain words; the technical text behind Details. */
function problemText(p: string): { text: string; details: string | null } {
  if (/unpinned class|is not a pinned class/i.test(p)) return { text: "This account runs contract code this wallet does not recognize, so it will not sign for it. Your funds are not moved.", details: p };
  if (/differs from the key derived from the words|not registered/i.test(p)) return { text: "The keys stored on this account are not the keys from your recovery words, so this wallet will not sign for it.", details: p };
  return friendlyError(p);
}

const COMPACT = { notation: "compact", maximumFractionDigits: 2 } as const;

/** A token amount for a narrow column: from a billion up in short form ("123.46T"), with the full figure for a title. */
function bigUnits(amount: string, decimals: number, frac: number): { text: string; full: string } {
  const full = formatUnits(amount, decimals, frac);
  let whole = 0n;
  try { whole = BigInt(amount) / 10n ** BigInt(decimals); } catch { /* shown as formatted */ }
  if (whole < 1_000_000_000n) return { text: full, full };
  return { text: Number(full.replace(/,/g, "")).toLocaleString("en-US", COMPACT), full };
}

/** The headline total: two decimals, short form from a billion up. */
function headUsd(v: number): string {
  return v >= 1e9 ? "$" + v.toLocaleString("en-US", COMPACT) : fmtUsd(v);
}

/** The headline steps down as the number grows, so it always fits the sky. */
function headSize(text?: string): string {
  const n = text?.length ?? 0;
  return n > 13 ? " is-xs" : n > 10 ? " is-sm" : "";
}

/** The STRK or ETH line on home. */
function CoreRow({ sym, name, note, balance, frac, price, failed, onOpen }: { sym: "STRK" | "ETH"; name: string; note: string; balance?: string; frac: number; price?: number; failed: boolean; onOpen: () => void }) {
  const v = balance ? bigUnits(balance, 18, frac) : null;
  const usd = balance ? usdText(balance, 18, price) : null;
  return (
    <li>
      <button type="button" class="asset asset--btn" onClick={onOpen}>
        <TokenIcon sym={sym} />
        <span class="asset__name"><span>{name}</span><small>{note}</small></span>
        <span class="asset__value"><b class="num" title={v?.full}>{v ? v.text : failed ? "—" : <Skeleton />}</b>{usd && <small class="num">{usd}</small>}</span>
      </button>
    </li>
  );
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

/** A price shown for this token: never for one the index marks unverified (spam sets its own). */
const priceOf = (t: TokenBalance) => (t.raw || t.verified === false ? undefined : t.usd);

/** Sum of everything the account holds that has a price, in USD; null while any part is loading.
 *  Unverified tokens are left out: their "price" is whatever the spammer made it. */
function totalUsd(a: AccountView, prices: { STRK: number; ETH: number } | null | undefined, others: TokenBalance[] | null): number | null {
  if (!prices || !a.balances || !others) return null;
  const units = (v: string, d: number) => Number(BigInt(v)) / 10 ** d;
  let t = units(a.balances.STRK, 18) * prices.STRK + units(a.balances.ETH, 18) * prices.ETH;
  for (const o of others) { const p = priceOf(o); if (p) t += units(o.balance, o.decimals) * p; }
  return Number.isFinite(t) ? t : null;
}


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
  return shortAddr(t.token);
}

function AssetRow({ t, detail = false, onOpen }: { t: TokenBalance; detail?: boolean; onOpen?: () => void }) {
  const usd = usdText(t.balance, t.decimals, priceOf(t));
  const amount = t.raw ? { text: formatUnits(t.balance, 0, 0), full: formatUnits(t.balance, 0, 0) } : bigUnits(t.balance, t.decimals, 4);
  const body = (
    <>
      <TokenMark token={t.token} symbol={t.symbol} logo={t.logo} />
      <span class="asset__name"><span title={t.symbol}>{t.symbol}</span><small>{tokenNote(t, detail)}</small></span>
      <span class="asset__value"><b class="num" title={amount.full}>{amount.text}</b>{usd && <small class="num">{usd}</small>}</span>
    </>
  );
  if (!onOpen) return <li class="asset">{body}</li>;
  return <li><button type="button" class="asset asset--btn" onClick={onOpen}>{body}</button></li>;
}

/** Rows for tokens besides STRK and ETH. Tokens the index calls unverified (mostly airdropped spam)
 *  fold into one row; a token you added yourself always shows. */
function OtherTokens({ rows, onOpen }: { rows: TokenBalance[] | null; onOpen: (t: TokenBalance) => void }) {
  const [open, setOpen] = useState(false);
  const all = rows ?? [];
  const hidden = all.filter((t) => t.verified === false && !t.watched);
  const shown = all.filter((t) => !hidden.includes(t));
  return (
    <>
      {shown.map((t) => <AssetRow key={t.token} t={t} onOpen={() => onOpen(t)} />)}
      {hidden.length > 0 && (
        <li class="assets__fold">
          <button type="button" class="assets__fold-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
            <span>Hidden · unverified ({hidden.length})<small>Often spam. Not counted in the total.</small></span>
            <Icon name="chevron" size={14} />
          </button>
        </li>
      )}
      {open && hidden.map((t) => <AssetRow key={t.token} t={t} onOpen={() => onOpen(t)} />)}
    </>
  );
}

/** Every token the account holds, with the contract address. STRK and ETH are included. */
function TokenList({ account, onBack, onAdd }: { account: AccountView; onBack: () => void; onAdd: () => void }) {
  const { rows } = useOtherTokens(account);
  const prices = useCorePrices(account.balancesCachedAt ? null : account);
  const strk: TokenBalance | null = account.balances ? { token: "STRK", symbol: "STRK", name: "Starknet Token", decimals: 18, balance: account.balances.STRK, usd: prices?.STRK } : null;
  const eth: TokenBalance | null = account.balances ? { token: "ETH", symbol: "ETH", name: "Ether", decimals: 18, balance: account.balances.ETH, usd: prices?.ETH } : null;
  return (
    <main>
      <Header title="Manage tokens" onBack={onBack} />
      <p class="token-list__lead">Every token this account holds. A zero balance stays only for a token you added. Unverified tokens can be spam.</p>
      <ul class="assets" aria-label="All tokens">
        {strk && <AssetRow t={strk} detail />}
        {eth && <AssetRow t={eth} detail />}
        {rows === null && <li class="asset"><span class="asset__name">Loading<small>Reading holdings</small></span></li>}
        {(rows ?? []).map((t) => <AssetRow key={t.token} t={t} detail />)}
      </ul>
      {!rows?.length && rows !== null && <p class="token-list__lead">No other tokens yet. STRK and ETH are listed above.</p>}
      <Btn kind="ghost" icon="plus" onClick={onAdd}>Add a token</Btn>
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
function Tiles({ account: a, go }: { account: AccountView; go: (n: Screen["name"]) => void }) {
  const tiles: preact.JSX.Element[] = [];
  if (a.status === "undeployed") {
    const funded = !!a.balances && !a.balancesCachedAt && BigInt(a.balances.STRK) > 0n;
    // Deploying has one place: the "Activate this account" card below, which shows the fee first.
    tiles.push(<Tile key="receive" icon="receive" label="Receive" hint={funded ? "Your address" : "Add STRK to deploy"} primary={!funded} onClick={() => go("receive")} />);
    if (FAUCET_URL && !funded) tiles.push(<Tile key="faucet" icon="external" label="Faucet" hint="Free test STRK" href={FAUCET_URL} />);
  } else {
    // Classic and hybrid accounts both send and swap; the upgrade is an optional card below.
    // Not while keys must be registered (C3), nor for an account this wallet cannot sign for.
    if (a.emergency) tiles.push(<Tile key="register" icon="shield" label="Register keys" primary onClick={() => go("migrate")} />);
    else if (!a.cannotSign) {
      tiles.push(<Tile key="send" icon="send" label="Send" primary onClick={() => go("send")} />);
      tiles.push(<Tile key="swap" icon="swap" label="Swap" onClick={() => go("swap")} />);
      tiles.push(<Tile key="bridge" icon="bridge" label="Bridge" onClick={() => go("bridge")} />);
      if (IS_MAINNET) tiles.push(<Tile key="stake" icon="stake" label="Stake" onClick={() => go("stake")} />);
    }
    tiles.push(<Tile key="receive" icon="receive" label="Receive" onClick={() => go("receive")} />);
    tiles.push(<Tile key="activity" icon="history" label="Activity" onClick={() => go("activity")} />);
  }
  return <nav class={`tiles tiles--${tiles.length}`} aria-label="Actions">{tiles}</nav>;
}

/** Account switcher, as a tray that rises from the bottom over the home screen. */
function AccountTray({ state, selected, onClose, onPick, onAdd }: { state: PublicState; selected: AccountView; onClose: () => void; onPick: (id: string) => void; onAdd: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    (document.querySelector(".tray__sheet") as HTMLElement | null)?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  const addresses = useSolanaAddresses(state.accounts, true);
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
                <span class="acct-row__name">{a.label}<small>
                  {addresses[a.id] ? <>Solana <code>{shortAddr(addresses[a.id])}</code> · </> : null}
                  Starknet <code>{shortAddr(a.address)}</code> · {statusText(a)}
                </small></span>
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
  const [sponsored, setSponsored] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    rpc<boolean>("paymasterAvailable").then((ok) => { if (live) setSponsored(ok); }).catch(() => { if (live) setSponsored(false); });
    return () => { live = false; };
  }, [account.id]);
  const funded = account.balances && !account.balancesCachedAt && BigInt(account.balances.STRK) > 0n;
  const estimate = async () => { setBusy(true); try { setErr(null); setQuote(await rpc("estimateDeploy", { id: account.id })); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } };
  const box = useRef<HTMLDivElement>(null);
  if (quote) {
    const short = BigInt(quote.balance) < BigInt(quote.max);
    return (
      <div class="stack tight" ref={box}>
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
    <div class="stack tight" ref={box}>
      <Btn disabled={!funded || busy} onClick={estimate}>
        {funded ? "Deploy account" : "Waiting for STRK…"}
      </Btn>
      {sponsored ? (
        <Btn kind="ghost" disabled={busy} onClick={async () => { setBusy(true); try { setErr(null); await rpc("activateSponsored", { id: account.id }); onDone(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } }}>Deploy without STRK</Btn>
      ) : sponsored === false ? (
        <p class="small muted">Sponsored deploy is not available right now. You can still deploy with STRK.</p>
      ) : null}
      <More summary="How does this work?">
        <p class="small muted">The account exists only as an address until it is deployed. Send it {IS_MAINNET ? "" : "Sepolia "}STRK for gas: {IS_MAINNET ? "deploying costs a few cents and the upgrade a few STRK at mainnet prices" : "about 5 STRK covers deploy, upgrade and the first transfers"}. Use Receive to see its address.</p>
        <p class="small muted">Deploy without STRK is offered only when sponsoring is available. You can always deploy with STRK.</p>
      </More>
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

function AddAccount({ onBack, hasWords }: { onBack: () => void; hasWords: boolean }) {
  const [address, setAddress] = useState("");
  const [profile, setProfile] = useState("argentx");
  const [label, setLabel] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<any>(null);
  const [createErr, setCreateErr] = useState<string | null>(null);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [solana, setSolana] = useState(false);
  if (solana) return <ImportSolanaAccount fromWelcome={false} onDone={onBack} onBack={() => setSolana(false)} />;
  return (
    <main>
      <Header title="Add account" onBack={onBack} />
      <section class="stack">
        {hasWords ? (
          <>
            <h2>New account</h2>
            <p class="small muted">Another account from these recovery words. It starts not deployed: add STRK to deploy it. The upgrade to hybrid is optional. You can rename it in Settings.</p>
            <Btn onClick={async () => {
              try { setCreateErr(null); await rpc("createAccount"); onBack(); }
              catch (e) { setCreateErr(errMsg(e)); }
            }}>Create new account</Btn>
            <Btn kind="ghost" onClick={async () => {
              try {
                setCreateErr(null); setScanNote(null);
                const found = await rpc<{ id: string }[]>("discover");
                if (found[0]) { await rpc("select", { id: found[0].id }); onBack(); }
                else setScanNote("No other account from these words is on chain yet. If you created one and never sent it funds, Create new account brings back that same address.");
              } catch (e) { setCreateErr(errMsg(e)); }
            }}>Find more accounts</Btn>
            {scanNote && <p class="small muted">{scanNote}</p>}
            <Err msg={createErr} />
          </>
        ) : (
          <p class="small muted">This wallet has no recovery words. Import another Solana wallet, or move funds into a vault to create words first.</p>
        )}
        <h2 class="add-split">Import a Solana wallet</h2>
        <p class="small muted">Keep an existing Solana address. The account is Ed25519. Not post-quantum.</p>
        <Btn kind="ghost" onClick={() => setSolana(true)}>Import Solana wallet</Btn>
        {hasWords && <>
        <h2 class="add-split">Import an existing account</h2>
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
        </>}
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
  const [sponsored, setSponsored] = useState<boolean | null>(null);

  useEffect(() => { rpc("inspect", { id: account.id }).then(setInfo).catch((e) => setErr(errMsg(e))); }, []);
  useEffect(() => {
    let live = true;
    rpc<boolean>("paymasterAvailable").then((ok) => { if (live) setSponsored(ok); }).catch(() => { if (live) setSponsored(false); });
    return () => { live = false; };
  }, [account.id]);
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
        <p class="sky__title">{done ? "Both keys are on" : rescue ? "Finish adding your quantum key" : "Add your quantum key"}</p>
        <p class="sky__text">{done ? "Your usual key and your quantum-safe key now sign every payment." : `${account.label} · same address, same money`}</p>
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
              {!rescue && sponsored && <Btn kind="ghost" onClick={async () => { try { setErr(null); setProgress(await rpc("upgradeSponsored", { id: account.id })); } catch (e) { setErr(errMsg(e)); } }}>Upgrade without STRK</Btn>}
              {!rescue && sponsored === false && <p class="small muted">Sponsored upgrade is not available right now. You can still upgrade with STRK.</p>}
            </>
          )}
          {progress && (
            <ol class="steps">
              <li class="done">{MIGRATION_STEPS[0]}</li>
              {MIGRATION_STEPS.slice(1).map((s, i) => {
                const idx = i + 1;
                const waiting = idx === MIGRATION_STEPS.length - 1 && !running; // the test transfer waits for the user
                const cls = progress.step > idx ? "done" : progress.step === idx ? (progress.error ? "fail" : waiting ? "next" : "active") : "";
                return <li key={s} class={cls}>{s}{idx === 1 && progress.txHash && <> · <a href={EXPLORER_TX + progress.txHash} target="_blank" rel="noreferrer">tx</a></>}{idx === 3 && progress.testTxHash && <> · <a href={EXPLORER_TX + progress.testTxHash} target="_blank" rel="noreferrer">tx</a></>}</li>;
              })}
            </ol>
          )}
          {progress && progress.step === MIGRATION_STEPS.length - 1 && !progress.error && !running && (
            <div class="stack tight">
              <p class="lede">{rescue ? "Keys registered and read back from chain." : "Upgrade landed and your keys were read back from chain."} Last step: a tiny test transfer to yourself, signed with both keys, proves they sign for this account.</p>
              <TestTransfer account={account} onDone={() => { rpc<MigrationProgress | null>("migrationProgress").then((p) => setProgress(p && p.accountId === account.id ? p : { ...progress, step: MIGRATION_STEPS.length })).catch(() => setProgress({ ...progress, step: MIGRATION_STEPS.length })); }} />
            </div>
          )}
          {done && <div class="ok-box"><span><b>{rescue ? "Keys registered and verified." : "Upgraded and verified."}</b> ECDSA-only signatures are now rejected for this account.</span><Btn onClick={onBack}>Done</Btn></div>}
        </section>
      )}
      <Err msg={err} />
    </main>
  );
}

// ---------------------------------------------------------------- send / receive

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
        <SetRow icon="info" title="Name" sub={account.label} open={open === "rename"} onClick={() => toggle("rename")} />
        {open === "rename" && (
          <div class="set-panel">
            <form class="set-inline" onSubmit={(e) => e.preventDefault()}>
              <label class="sr-only" for="set-name">Account name</label>
              <input id="set-name" maxLength={40} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
              <Btn type="submit" disabled={!name.trim() || name.trim() === account.label} onClick={async () => { try { await rpc("rename", { id: account.id, label: name.trim() }); setOpen(null); onChanged(); } catch (e) { setErr(errMsg(e)); } }}>Save name</Btn>
            </form>
          </div>
        )}
        <SetRow icon="alert" title="Remove from this wallet" sub={isImportedAccount(account) ? "Deletes the stored key. Keep your own backup." : "It stays on chain; add it again from your words"} danger open={open === "remove"} onClick={() => toggle("remove")} />
        {open === "remove" && (
          <div class="set-panel">
            {isImportedAccount(account) ? (
              <>
                <p class="small muted">{account.label} leaves this wallet. The stored key is deleted. You need your own backup of the private key or recovery words. Funds stay at the original address.</p>
                <RemoveImported accountId={account.id} label={account.label} onDone={() => { setOpen(null); onChanged(); }} onErr={setErr} />
              </>
            ) : (
              <>
                <p class="small muted">{account.label} (<code>{shortAddr(account.address)}</code>) leaves this wallet's list. Its funds stay at its address; you can add it again with the same recovery words.</p>
                <Btn kind="danger" onClick={async () => { try { await rpc("removeAccount", { id: account.id }); setOpen(null); onChanged(); } catch (e) { setErr(errMsg(e)); } }}>Remove {account.label}</Btn>
              </>
            )}
          </div>
        )}
      </div>
      <Err msg={err} />
    </section>
  );
}

function RemoveImported({ accountId, label, onDone, onErr }: { accountId: string; label: string; onDone: () => void; onErr: (msg: string) => void }) {
  const [pw, setPw] = useState("");
  return (
    <form class="set-inline" onSubmit={(e) => e.preventDefault()}>
      <label class="sr-only" for="rm-pw">Password</label>
      <input id="rm-pw" type="password" placeholder="Password" autoComplete="current-password" value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} />
      <Btn kind="danger" disabled={!pw} onClick={async () => { try { await rpc("removeAccount", { id: accountId, password: pw }); onDone(); } catch (e) { onErr(errMsg(e)); } }}>Remove {label}</Btn>
    </form>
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

type SharedInviteRow = { key: number; ed: string; falconHash: string };

function SolanaVaultKeys({ accountId, index, onRefresh }: { accountId: string; index: number; onRefresh: () => void }) {
  const [keys, setKeys] = useState<{ signingIndex: number; recoveryIndex: number | null; pending: { role: string; index: number } | null; nextIndex: number; address: string } | null>(null);
  const [onChain, setOnChain] = useState<boolean | null>(null);
  const [shared, setShared] = useState<{ shared: boolean; recoveryPending: boolean; recoveryReadySlot: string | null; proposals: { id: string; threshold: number; approvedBy: string[]; lines: { label: string; value: string }[] }[] } | null>(null);
  const [open, setOpen] = useState<"rotate" | "recover" | "close" | "shared" | null>(null);
  const [sharedWizard, setSharedWizard] = useState<0 | 1 | 2 | 3>(0);
  const [sharedThreshold, setSharedThreshold] = useState("2");
  const [inviteRows, setInviteRows] = useState<SharedInviteRow[]>([{ key: 1, ed: "", falconHash: "" }]);
  const nextInviteKey = () => inviteRows.reduce((n, row) => Math.max(n, row.key), 0) + 1;
  const [delay, setDelay] = useState("150");
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [job, setJob] = useState<{ preview: SolanaPreview; label: string; remember?: { kind: string; role?: string; index?: number; hash?: string } } | null>(null);
  const load = () => rpc<NonNullable<typeof keys>>("solanaKeyState", { accountId, index }).then(setKeys).catch((e) => setErr(errMsg(e)));
  useEffect(() => { load(); }, [accountId, index]);
  useEffect(() => {
    let live = true;
    rpc<{ exists: boolean }>("solanaOverview", { accountId, index }).then((o) => { if (live) setOnChain(o.exists); }).catch(() => { if (live) setOnChain(false); });
    rpc<NonNullable<typeof shared>>("solanaSharedState", { accountId, index }).then((s) => { if (live) setShared(s); }).catch(() => { if (live) setShared({ shared: false, recoveryPending: false, recoveryReadySlot: null, proposals: [] }); });
    return () => { live = false; };
  }, [accountId, index]);
  if (onChain !== true) {
    return (
      <section class="set-section">
        <h2>Solana vault</h2>
        {onChain === false && <p class="muted small">Create the vault on the home screen before rotating keys, setting up recovery, or closing it.</p>}
      </section>
    );
  }
  if (job) {
    return <TxPreview preview={job.preview} confirmLabel={job.label} onBack={() => { if (job.preview.holdId) rpc("solanaDrop", { holdId: job.preview.holdId }); setJob(null); }} onDone={() => { setJob(null); onRefresh(); }} onSend={async () => {
      const sig = await rpc<string>("solanaSend", { holdId: job.preview.holdId });
      if (job.remember) await rpc("solanaRememberKey", { accountId, index, step: job.remember });
      setNote("Sent.");
      await load();
      return sig;
    }} />;
  }
  const stage = async (role: "rotate" | "recover", keyIndex: number) => {
    setErr(null);
    const preview = await rpc<SolanaPreview & { hash?: string; index?: number }>("solanaPrepareKey", { accountId, index, step: { kind: "stage", role, index: keyIndex } });
    setJob({
      preview,
      label: "Sign with Ed25519",
      remember: preview.hash != null && preview.index != null ? { kind: "stage", role, index: preview.index, hash: preview.hash } : undefined,
    });
  };
  const commit = async (step: { kind: string; delaySlots?: number }, label: string, remember?: { kind: string }) => {
    setErr(null);
    const preview = await rpc<SolanaPreview>("solanaPrepareKey", { accountId, index, step });
    setJob({ preview, label, remember });
  };
  return (
    <section class="set-section">
      <h2>Solana vault</h2>
      <div class="set-list">
        <SetRow icon="rotate" title="Rotate keys" sub={keys ? `key ${keys.signingIndex} → ${keys.nextIndex}` : "Ed25519 + Falcon"} open={open === "rotate"} onClick={() => setOpen(open === "rotate" ? null : "rotate")} />
        {open === "rotate" && (
          <div class="set-panel">
            <p class="muted small">The new Falcon key is staged first. Both signatures then install it. The vault address does not change.</p>
            <Err msg={err} />
            {note && <div class="set-note" role="status"><Icon name="check" size={14} /><span>{note}</span></div>}
            <Btn onClick={() => stage("rotate", keys?.nextIndex ?? index + 1).catch((e) => setErr(errMsg(e)))}>Stage new keys</Btn>
            <Btn kind="ghost" disabled={!keys?.pending || keys.pending.role !== "rotate"} onClick={() => commit({ kind: "rotate" }, "Sign with Ed25519 + Falcon", { kind: "rotate" }).catch((e) => setErr(errMsg(e)))}>Rotate now</Btn>
          </div>
        )}
        <SetRow icon="shield" title="Recovery" sub={keys?.recoveryIndex != null ? `backup key ${keys.recoveryIndex}` : "A backup key, after a delay"} open={open === "recover"} onClick={() => setOpen(open === "recover" ? null : "recover")} />
        {open === "recover" && (
          <div class="set-panel">
            <p class="muted small">Stage a backup key, arm it, then start and finish after the delay. Cancel clears a start that has not finished.</p>
            <label class="label" for="sol-delay">Delay in slots</label>
            <input id="sol-delay" class="field" inputMode="numeric" value={delay} onInput={(e) => setDelay((e.target as HTMLInputElement).value)} />
            <Err msg={err} />
            <Btn onClick={() => stage("recover", keys?.nextIndex ?? index + 1).catch((e) => setErr(errMsg(e)))}>Stage recovery key</Btn>
            <Btn kind="ghost" disabled={!keys?.pending || keys.pending.role !== "recover"} onClick={() => commit({ kind: "setRecovery", delaySlots: Number(delay) || 0 }, "Sign with Ed25519 + Falcon", { kind: "setRecovery" }).catch((e) => setErr(errMsg(e)))}>Arm recovery</Btn>
            <Btn kind="ghost" disabled={keys?.recoveryIndex == null} onClick={() => commit({ kind: "startRecovery" }, "Sign with Ed25519 + Falcon").catch((e) => setErr(errMsg(e)))}>Start recovery</Btn>
            <Btn kind="ghost" disabled={keys?.recoveryIndex == null} onClick={() => commit({ kind: "finishRecovery" }, "Sign with Ed25519 + Falcon", { kind: "finish" }).catch((e) => setErr(errMsg(e)))}>Finish recovery</Btn>
            <Btn kind="ghost" onClick={() => commit({ kind: "cancelRecovery" }, "Sign with Ed25519 + Falcon").catch((e) => setErr(errMsg(e)))}>Cancel recovery</Btn>
          </div>
        )}
        <SetRow icon="users" title="Shared vault" sub={shared?.shared ? "Members approve spends together" : "Add members who must co-sign"} open={open === "shared"} onClick={() => setOpen(open === "shared" ? null : "shared")} />
        {open === "shared" && (
          <div class="set-panel">
            <p class="muted small">A shared vault needs several members to approve each move. You stay on the same vault address.</p>
            {shared?.recoveryPending && (
              <div class="set-note" role="alert">
                <span>Recovery is in progress{shared.recoveryReadySlot ? ` (ready after slot ${shared.recoveryReadySlot})` : ""}. Members can still cancel it with a shared proposal until the delay ends.</span>
              </div>
            )}
            {!shared?.shared && (sharedWizard === 0 ? (
              <Btn onClick={() => { setErr(null); setSharedWizard(1); }}>Set up shared vault</Btn>
            ) : sharedWizard === 1 ? (
              <>
                <p class="muted small">You count as member 0. Add up to four more people with their everyday Solana address and quantum-key fingerprint.</p>
                {inviteRows.map((row, i) => (
                  <div key={row.key} class="set-panel" style={{ marginTop: 8 }}>
                    <p class="label">Member {i + 1}</p>
                    <label class="label" for={`invite-ed-${row.key}`}>Everyday key</label>
                    <input id={`invite-ed-${row.key}`} class="field" value={row.ed} onInput={(e) => setInviteRows((rows) => rows.map((r) => r.key === row.key ? { ...r, ed: (e.target as HTMLInputElement).value } : r))} placeholder="Their Solana address" />
                    <label class="label" for={`invite-hash-${row.key}`}>Quantum-key fingerprint</label>
                    <input id={`invite-hash-${row.key}`} class="field" value={row.falconHash} onInput={(e) => setInviteRows((rows) => rows.map((r) => r.key === row.key ? { ...r, falconHash: (e.target as HTMLInputElement).value } : r))} placeholder="64 hex characters" />
                    {inviteRows.length > 1 && (
                      <Btn kind="ghost" onClick={() => setInviteRows((rows) => rows.filter((r) => r.key !== row.key))}>Remove</Btn>
                    )}
                  </div>
                ))}
                {inviteRows.length < 4 && (
                  <Btn kind="ghost" onClick={() => setInviteRows((rows) => [...rows, { key: nextInviteKey(), ed: "", falconHash: "" }])}>Add another member</Btn>
                )}
                <Btn kind="ghost" onClick={() => rpc<string>("solanaFalconInviteHash", { index }).then((hash) => setInviteRows((rows) => rows.map((r, i) => i === 0 ? { ...r, falconHash: hash } : r))).catch((e) => setErr(errMsg(e)))}>Fill member 1 fingerprint from this device</Btn>
                <Btn onClick={() => {
                  setErr(null);
                  const filled = inviteRows.filter((r) => r.ed.trim() || r.falconHash.trim());
                  for (const row of filled) {
                    if (!row.ed.trim() || row.falconHash.trim().length !== 64) {
                      setErr("Each member needs an address and a 64-character fingerprint.");
                      return;
                    }
                  }
                  const members = 1 + filled.length;
                  const thr = Math.min(Math.max(1, Number(sharedThreshold) || 2), members);
                  setSharedThreshold(String(thr));
                  setSharedWizard(2);
                }}>Next: approvals needed</Btn>
                <Btn kind="ghost" onClick={() => setSharedWizard(0)}>Cancel</Btn>
              </>
            ) : sharedWizard === 2 ? (
              <>
                <p class="muted small">How many members (including you) must approve each spend?</p>
                <label class="label" for="shared-threshold">Approvals needed</label>
                <input
                  id="shared-threshold"
                  class="field"
                  inputMode="numeric"
                  value={sharedThreshold}
                  onInput={(e) => setSharedThreshold((e.target as HTMLInputElement).value)}
                />
                <p class="muted small">{`Between 1 and ${1 + inviteRows.filter((r) => r.ed.trim() && r.falconHash.trim().length === 64).length} for this group.`}</p>
                <Btn onClick={() => {
                  const members = 1 + inviteRows.filter((r) => r.ed.trim() && r.falconHash.trim().length === 64).length;
                  const thr = Number(sharedThreshold);
                  if (!Number.isFinite(thr) || thr < 1 || thr > members) {
                    setErr(`Pick a number from 1 to ${members}.`);
                    return;
                  }
                  setErr(null);
                  setSharedWizard(3);
                }}>Next: review</Btn>
                <Btn kind="ghost" onClick={() => setSharedWizard(1)}>Back</Btn>
              </>
            ) : (
              <>
                <p class="muted small">Check the group before you turn shared mode on.</p>
                <div class="set-note">
                  <div class="small"><strong>You</strong> (member 0, the owner)</div>
                  {inviteRows.filter((r) => r.ed.trim()).map((row, i) => (
                    <div key={row.key} class="small"><strong>{`Member ${i + 1}`}</strong>: {row.ed.trim()}</div>
                  ))}
                  <div class="small"><strong>Approvals needed</strong>: {sharedThreshold} of {1 + inviteRows.filter((r) => r.ed.trim()).length}</div>
                  <p class="muted small">After this, every spend needs that many signatures on a proposal. Invited members join with their keys.</p>
                </div>
                <Btn onClick={() => {
                  const invites = inviteRows
                    .filter((r) => r.ed.trim())
                    .map((r) => ({ ed: r.ed.trim(), falconHash: r.falconHash.trim() }));
                  const preview = rpc<SolanaPreview>("solanaEnableShared", {
                    accountId,
                    index,
                    threshold: Number(sharedThreshold) || 2,
                    invites,
                  });
                  preview.then((p) => setJob({ preview: p, label: "Sign with both keys" })).catch((e) => setErr(errMsg(e)));
                }}>Create shared vault</Btn>
                <Btn kind="ghost" onClick={() => setSharedWizard(2)}>Back</Btn>
              </>
            ))}
            {(shared?.proposals ?? []).map((p) => (
              <div class="set-note" key={p.id}>
                {p.lines.map((line) => <div key={line.label} class="small"><strong>{line.label}:</strong> {line.value}</div>)}
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                  <Btn kind="ghost" onClick={() => rpc<SolanaPreview>("solanaPrepareShared", { accountId, index, step: { kind: "approve", proposalId: p.id } }).then((preview) => setJob({ preview, label: "Approve this move" })).catch((e) => setErr(errMsg(e)))}>Approve</Btn>
                  <Btn kind="ghost" onClick={() => rpc<SolanaPreview>("solanaPrepareShared", { accountId, index, step: { kind: "cancel", proposalId: p.id } }).then((preview) => setJob({ preview, label: "Cancel proposal" })).catch((e) => setErr(errMsg(e)))}>Cancel</Btn>
                </div>
              </div>
            ))}
            <Err msg={err} />
          </div>
        )}
        <SetRow icon="x" title="Close vault" sub="Returns the rent to whoever paid it" danger open={open === "close"} onClick={() => setOpen(open === "close" ? null : "close")} />
        {open === "close" && (
          <div class="set-panel">
            <p class="muted small">Withdraw every token and the SOL above rent first. Closing then returns the vault rent to the account that paid it.</p>
            <Err msg={err} />
            <Btn kind="danger" onClick={() => commit({ kind: "close" }, "Sign with Ed25519 + Falcon").catch((e) => setErr(errMsg(e)))}>Close vault</Btn>
          </div>
        )}
      </div>
    </section>
  );
}

function Settings({ state, selected, onBack, onReset, onRefresh }: { state: PublicState; selected: AccountView | null; onBack: () => void; onReset: () => void; onRefresh: () => void }) {
  const [autoLock, setAutoLock] = useState(state.settings.autoLockMinutes);
  const [rpcs, setRpcs] = useState(state.settings.rpcUrls.join("\n"));
  const [saved, setSaved] = useState(state.settings.rpcUrls);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [rpcNote, setRpcNote] = useState<string | null>(null);
  const [rpcErr, setRpcErr] = useState<string | null>(null);
  const [pw, setPw] = useState("");
  const [words, setWords] = useState<string | null>(null);
  const [rot, setRot] = useState<(FeeQuote & { nextIndex: number }) | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [connections, setConnections] = useState(state.connections);
  const [rolledBack, setRolledBack] = useState<{ label: string; tx: string } | null>(null);
  const [accountUpdated, setAccountUpdated] = useState<{ label: string; tx: string } | null>(null);
  const [showEnableFreeTx, setShowEnableFreeTx] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [solanaCluster, setSolanaCluster] = useState(state.settings.solanaCluster === "devnet" || state.settings.solanaCluster === "edgenet" || state.settings.solanaCluster === "vector" ? state.settings.solanaCluster : "mainnet-beta");
  const [mldsaHybridVaults, setMldsaHybridVaults] = useState(state.settings.mldsaHybridVaults === true);
  const [relayerUrl, setRelayerUrl] = useState(state.settings.relayerUrl ?? "");
  const toggle = (k: string) => { setErr(null); setOpen(open === k ? null : k); };
  const save = async (settings: { autoLockMinutes?: number; rpcUrls?: string[]; solanaCluster?: "mainnet-beta" | "devnet" | "edgenet" | "vector"; relayerUrl?: string; mldsaHybridVaults?: boolean }, note: string) => {
    try { await rpc("setSettings", { settings }); setErr(null); setMsg(note); return true; } catch (e) { setErr(errMsg(e)); return false; }
  };
  const lockChoices = LOCK_CHOICES.includes(autoLock) ? LOCK_CHOICES : [...LOCK_CHOICES, autoLock].sort((x, y) => x - y);
  const hybrid = selected?.status === "hybrid" ? selected : null;
  useEffect(() => {
    if (!hybrid) { setShowEnableFreeTx(false); return; }
    let live = true;
    rpc<boolean>("upgradeToV2Available", { id: hybrid.id })
      .then((ok) => { if (live) setShowEnableFreeTx(ok); })
      .catch(() => { if (live) setShowEnableFreeTx(false); });
    return () => { live = false; };
  }, [hybrid?.id]);

  return (
    <main class="settings">
      <Header title="Settings" onBack={() => { setWords(null); onBack(); }} />
      {rolledBack && (
        <section class="ok-box">
          <span>{rolledBack.label} is a classical account again (ECDSA only). <a href={EXPLORER_TX + rolledBack.tx} target="_blank" rel="noreferrer">View tx</a></span>
          <span>You can upgrade it again from the home screen.</span>
        </section>
      )}
      {accountUpdated && (
        <section class="ok-box">
          <span>Account updated. <a href={EXPLORER_TX + accountUpdated.tx} target="_blank" rel="noreferrer">View tx</a></span>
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
          <SetRow icon="key" title="Recovery words" sub={state.hasWords === false ? "This wallet has no recovery words" : "Shown after you enter your password"} open={open === "words"} onClick={() => { setWords(null); toggle("words"); }} />
          {open === "words" && (
            <div class="set-panel">
              {state.hasWords === false ? (
                <p class="small muted">This wallet was started from an imported key. Keep your own backup of that key. Recovery words are created only if you move funds into a vault.</p>
              ) : words ? (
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
            <SetRow icon="rotate" title="Rotate keys" sub={`New ECDSA + Falcon pair · key ${hybrid.keyIndex}${rot ? ` → ${rot.nextIndex}` : ""}`} label={`Review rotation for ${hybrid.label}`} open={open === "rotate"}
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
            {showEnableFreeTx && (
              <EnableFreeTransactions account={hybrid} open={open === "freeTx"} onToggle={() => toggle("freeTx")} onDone={(tx) => { setAccountUpdated({ label: hybrid.label, tx }); setOpen(null); onReset(); }} />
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
                <span class="set-row__text"><strong>{host}</strong><small>{state.connectionChains?.[o] === "solana" ? "Solana vault" : "Starknet"}</small></span>
                <button type="button" class="set-pill" onClick={async () => { await rpc("disconnect", { origin: o }); setConnections(connections.filter((x) => x !== o)); }}>Disconnect</button>
              </div>
            );
          })}
        </div>
      </section>

      <section class="set-section">
        <h2>Network</h2>
        <div class="set-list">
          <SetRow icon="chainSolana" title="Solana" sub={solanaCluster === "vector" ? "Prototype · Devnet (Verifiers in audit)" : solanaCluster === "edgenet" ? "Edgenet · Testnet" : solanaCluster === "devnet" ? "Devnet · for testing" : "Mainnet"} open={open === "solana"} onClick={() => toggle("solana")} />
          {open === "solana" && (
            <div class="set-panel">
              <label class="label" for="set-solana">Cluster</label>
              <select id="set-solana" class="set-select" value={solanaCluster} onChange={async (e) => {
                const raw = (e.target as HTMLSelectElement).value;
                const next = raw === "devnet" || raw === "edgenet" || raw === "vector" ? raw : "mainnet-beta";
                const note = next === "vector" ? "Solana set to the Vector prototype on Devnet." : next === "edgenet" ? "Solana set to Edgenet." : next === "devnet" ? "Solana set to Devnet." : "Solana set to Mainnet.";
                if (await save({ solanaCluster: next }, note)) setSolanaCluster(next);
              }}>
                <option value="mainnet-beta">Mainnet</option>
                <option value="edgenet">Edgenet · Testnet</option>
                <option value="devnet">Devnet</option>
                <option value="vector">Vector · Prototype (Devnet)</option>
              </select>
              {solanaCluster === "devnet" && (
                <label class="set-inline">
                  <input type="checkbox" checked={mldsaHybridVaults} onChange={async (e) => {
                    const on = (e.target as HTMLInputElement).checked;
                    if (await save({ mldsaHybridVaults: on }, on ? "Extra-strong signatures are on for the test network." : "Extra-strong signatures are off.")) setMldsaHybridVaults(on);
                  }} />
                  <span>Extra-strong signatures (test network)</span>
                </label>
              )}
              {solanaCluster !== "devnet" && mldsaHybridVaults && (
                <p class="small muted">Extra-strong signatures stay off on this network. Switch to the test network to use them.</p>
              )}
              <label class="label" for="set-relayer">Relayer</label>
              <input id="set-relayer" class="field" spellcheck={false} placeholder={configuredRelayerUrl() || "https://…"} value={relayerUrl} onInput={(e) => setRelayerUrl((e.target as HTMLInputElement).value)} />
              <span class="hint">{configuredRelayerUrl() ? "Leave this empty to use the built-in relayer, the aether-relayer service. It cannot move funds out of the vault." : "Leave this empty until a relayer is running. It cannot move funds out of the vault."}</span>
              <Btn onClick={async () => { if (await save({ relayerUrl }, relayerUrl.trim() ? "Relayer saved." : (configuredRelayerUrl() ? "Using the built-in relayer." : "Relayer cleared."))) setRelayerUrl(relayerUrl.trim()); }}>Save relayer</Btn>
            </div>
          )}
          <SetRow icon="settings" title="RPC endpoints" sub={`Starknet ${NETWORK_LABEL} · ${saved.length} ${saved.length === 1 ? "endpoint" : "endpoints"}`} open={open === "rpc"} onClick={() => toggle("rpc")} />
          {open === "rpc" && (
            <div class="set-panel">
              <label class="sr-only" for="set-rpc">{NETWORK_LABEL} RPC URLs, one per line</label>
              <textarea id="set-rpc" rows={4} spellcheck={false} value={rpcs} onInput={(e) => setRpcs((e.target as HTMLTextAreaElement).value)} />
              <span class="hint">One https URL per line. The first that answers is used. http is kept only for a node on this computer.</span>
              {distinctProviders(saved) < 2 && <div class="warn small">Optional: add a second provider (another company's RPC URL). With only one, the checks before every signature trust that single provider.</div>}
              {rpcErr && <Err msg={rpcErr} />}
              {rpcNote && <div class="set-note" role="status"><Icon name="check" size={14} /><span>{rpcNote}</span></div>}
              <Btn onClick={async () => {
                const reviewed = reviewRpcLines(rpcs.split("\n"));
                const leftOut = reviewed.rejected.map((r) => `${r.line} (${r.why})`).join("; ");
                try {
                  const s = await rpc<{ rpcUrls: string[] }>("setSettings", { settings: { rpcUrls: reviewed.urls } });
                  setRpcErr(null); setSaved(s.rpcUrls); setRpcs(s.rpcUrls.join("\n"));
                  setRpcNote(leftOut ? `RPC endpoints saved. Left out: ${leftOut}.` : "RPC endpoints saved.");
                } catch (e) { setRpcNote(null); setRpcErr(leftOut ? `${errMsg(e)} Left out: ${leftOut}.` : errMsg(e)); }
              }}>Save endpoints</Btn>
              <Btn kind="ghost" onClick={async () => {
                try {
                  const s = await rpc<{ rpcUrls: string[] }>("setSettings", { settings: { rpcUrls: DEFAULT_SETTINGS.rpcUrls } });
                  setRpcErr(null); setSaved(s.rpcUrls); setRpcs(s.rpcUrls.join("\n"));
                  setRpcNote("RPC endpoints reset to the built-in list.");
                } catch (e) { setRpcNote(null); setRpcErr(errMsg(e)); }
              }}>Reset to defaults</Btn>
            </div>
          )}
        </div>
      </section>

      {selected && !isImportedAccount(selected) && <SolanaVaultKeys accountId={selected.id} index={selected.keyIndex} onRefresh={onRefresh} />}
      {selected && isImportedAccount(selected) && (
        <section class="set-section">
          <h2>Imported account</h2>
          <p class="muted small">Ed25519. Not post-quantum. This account has no Starknet side.</p>
        </section>
      )}

      <section class="set-section">
        <div class="set-list">
          <SetRow icon="alert" title="Remove wallet from this browser" sub="Your accounts stay on chain" danger open={open === "reset"} onClick={() => { setConfirmReset(false); toggle("reset"); }} />
          {open === "reset" && (
            <div class="set-panel">
              <p class="small muted">{state.hasWords === false
                ? "Only continue if you still have the imported key or words. This wallet has no recovery words of its own."
                : state.accounts.some(isImportedAccount)
                  ? "Only continue if your recovery words and any imported key are backed up. Without them you cannot get these accounts back."
                  : "Only continue if your recovery words are written down. Without them you cannot get these accounts back."}</p>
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

/** One-time paid update so Aetherbase can cover network fees on later transfers. Gated by showEnableFreeTx. */
function EnableFreeTransactions({ account, open, onToggle, onDone }: { account: AccountView; open: boolean; onToggle: () => void; onDone: (txHash: string) => void }) {
  const [quote, setQuote] = useState<FeeQuote | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      <SetRow icon="shield" title="Enable free transactions" sub="One-time account update" open={open} onClick={onToggle} />
      {open && (
        <div class="set-panel">
          <p class="small muted">Updates your account so Aetherbase can cover network fees on future transfers. Same address and keys. You pay the network fee once for this update.</p>
          {!quote && (
            <Btn kind="ghost" onClick={async () => {
              try { setErr(null); setQuote(await rpc("prepareUpgradeToV2", { id: account.id })); } catch (e) { setErr(errMsg(e)); }
            }}>Review update</Btn>
          )}
          {quote && (
            <>
              <CallsList calls={quote.calls} />
              <FeeBox quote={quote} />
              <Btn disabled={busy} onClick={async () => {
                setBusy(true);
                try { onDone(await rpc<string>("runUpgradeToV2", { id: account.id, prepId: quote.prepId })); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
              }}>{busy ? "Updating…" : "Update account now"}</Btn>
              <Btn kind="ghost" onClick={() => { rpc("drop", { prepId: quote.prepId }); setQuote(null); }}>Cancel</Btn>
            </>
          )}
          <Err msg={err} />
        </div>
      )}
    </>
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
