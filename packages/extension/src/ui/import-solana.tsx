// Import an existing Solana wallet and keep its address. The secret is sent to the
// background once, then cleared from this page. Nothing here logs the key.
import { useState } from "preact/hooks";
import { Btn, Copy, Err, Field, Header } from "./components.js";
import { friendlyError } from "../shared/errors.js";
import { rpc } from "./rpc.js";
import { shortAddr } from "../shared/format.js";
import { NOT_POST_QUANTUM } from "../shared/solana-import.js";

type Choice = { kind: "phantom" | "solflare"; index: number; path: string; address: string; label: string };

export function ImportSolanaAccount({
  fromWelcome, onDone, onBack,
}: {
  fromWelcome: boolean;
  onDone: () => void;
  onBack: () => void;
}) {
  const [mode, setMode] = useState<"pick" | "key" | "words" | "choose" | "confirm" | "password">("pick");
  const [privateKey, setPrivateKey] = useState("");
  const [words, setWords] = useState("");
  const [choices, setChoices] = useState<Choice[]>([]);
  const [picked, setPicked] = useState<Choice | null>(null);
  const [address, setAddress] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const lookKey = async () => {
    setBusy(true); setErr(null);
    try {
      const row = await rpc<{ address: string }>("importPreviewKey", { privateKey });
      setAddress(row.address);
      setMode("confirm");
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const lookWords = async () => {
    setBusy(true); setErr(null);
    try {
      const row = await rpc<{ choices: Choice[] }>("importPreviewWords", { mnemonic: words });
      setChoices(row.choices);
      setPicked(row.choices[0] ?? null);
      setMode("choose");
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const save = async () => {
    if (fromWelcome) {
      if (pw.length < 8) return setErr("Use at least 8 characters.");
      if (pw !== pw2) return setErr("Passwords do not match.");
    } else if (!pw) return setErr("Enter your password.");
    setBusy(true); setErr(null);
    try {
      await rpc("importSave", {
        password: pw,
        privateKey: picked ? "" : privateKey,
        mnemonic: picked ? words : "",
        kind: picked?.kind ?? "phantom",
        index: picked?.index ?? 0,
        fromWelcome,
      });
      setPrivateKey("");
      setWords("");
      setPw("");
      setPw2("");
      onDone();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const back = () => {
    setErr(null);
    if (mode === "pick") onBack();
    else if (mode === "confirm" && picked) setMode("choose");
    else if (mode === "password") setMode("confirm");
    else setMode("pick");
  };

  return (
    <main class={fromWelcome ? "onboard" : undefined}>
      <Header title="Import Solana wallet" onBack={back} />
      {mode === "pick" && (
        <section class="stack">
          <p class="lede">Keep using a wallet you already have. The address stays the same. This account is {NOT_POST_QUANTUM}</p>
          <Btn onClick={() => setMode("words")}>Use recovery words</Btn>
          <Btn kind="ghost" onClick={() => setMode("key")}>Use a private key</Btn>
        </section>
      )}
      {mode === "key" && (
        <section class="stack">
          <p class="lede">Paste a base58 private key, a 32-byte seed, or a JSON byte array. The key is stored encrypted with your password.</p>
          <Field label="Private key">
            <input class="input--mono" type="password" autocomplete="off" value={privateKey} onInput={(e) => setPrivateKey((e.target as HTMLInputElement).value)} />
          </Field>
          <Err msg={err} />
          <Btn disabled={busy || !privateKey.trim()} onClick={lookKey}>Show address</Btn>
        </section>
      )}
      {mode === "words" && (
        <section class="stack">
          <p class="lede">Type or paste 12 or 24 recovery words. The next screen lists the Phantom and Solflare addresses those words create.</p>
          <Field label="Recovery words">
            <textarea rows={4} autocomplete="off" spellcheck={false} value={words} onInput={(e) => setWords((e.target as HTMLTextAreaElement).value)} />
          </Field>
          <Err msg={err} />
          <Btn disabled={busy || !words.trim()} onClick={lookWords}>Show addresses</Btn>
        </section>
      )}
      {mode === "choose" && (
        <section class="stack">
          <p class="lede">Pick the address you already use. Phantom and Solflare derive different accounts from the same words.</p>
          <ul class="assets">
            {choices.map((row) => (
              <li key={`${row.kind}-${row.index}`}>
                <button type="button" class={`acct-row${picked?.address === row.address ? " is-on" : ""}`} onClick={() => setPicked(row)}>
                  <span class="acct-row__name">{row.label}<small><code>{shortAddr(row.address)}</code> · {row.path}</small></span>
                </button>
              </li>
            ))}
          </ul>
          <Err msg={err} />
          <Btn disabled={!picked} onClick={() => { if (picked) { setAddress(picked.address); setMode("confirm"); } }}>Continue</Btn>
        </section>
      )}
      {mode === "confirm" && (
        <section class="stack">
          <p class="lede">Check this address before saving. It is the account this wallet will use.</p>
          <code class="addr-full" aria-label={address}>{address}</code>
          <Copy text={address} />
          <p class="muted small">{NOT_POST_QUANTUM}</p>
          <Err msg={err} />
          <Btn onClick={() => { setErr(null); setMode("password"); }}>This is my address</Btn>
        </section>
      )}
      {mode === "password" && (
        <section class="stack">
          {fromWelcome ? (
            <>
              <p class="lede">{picked ? "Set a password for this wallet. You will type it each time you open AetherBase. The words you typed stay as this wallet's backup." : "Set a password for this wallet. You will type it each time you open AetherBase. Keep your own backup of the key. This wallet does not create recovery words for a key import."}</p>
              <Field label="Password"><input type="password" autocomplete="new-password" value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} /></Field>
              <Field label="Repeat password"><input type="password" autocomplete="new-password" value={pw2} onInput={(e) => setPw2((e.target as HTMLInputElement).value)} /></Field>
            </>
          ) : (
            <>
              <p class="lede">Enter your wallet password to store this key encrypted with the rest of the wallet.</p>
              <Field label="Password"><input type="password" autocomplete="current-password" value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} /></Field>
            </>
          )}
          <Err msg={err} />
          <Btn disabled={busy} onClick={save}>Save account</Btn>
        </section>
      )}
    </main>
  );
}

export function MoveImportedToVault({
  accountId, hasWords, vaultAccounts, onDone, onBack,
}: {
  accountId: string;
  hasWords: boolean;
  vaultAccounts: { id: string; label: string; keyIndex: number }[];
  onDone: () => void;
  onBack: () => void;
}) {
  const [phase, setPhase] = useState<"start" | "words" | "quiz" | "password" | "vault" | "create" | "review" | "moving" | "done" | "empty">(hasWords ? "start" : "start");
  const [words, setWords] = useState("");
  const [saved, setSaved] = useState(false);
  const [quiz, setQuiz] = useState<{ i: number; v: string }[]>([]);
  const [pw, setPw] = useState("");
  const [vaultId, setVaultId] = useState(vaultAccounts[0]?.id ?? "");
  const [vaultIndex, setVaultIndex] = useState(vaultAccounts[0]?.keyIndex ?? 0);
  const [review, setReview] = useState<{ from: string; vault: string; moves: { symbol: string; mint: string; amount: string; decimals: number }[]; batches: number; empty: boolean; relayer: boolean } | null>(null);
  const [createPreview, setCreatePreview] = useState<{ holdId: string; address: string; simulation?: string; feePayer: string; lines: { label: string; value: string }[] } | null>(null);
  const [sigs, setSigs] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const beginWords = async () => {
    setBusy(true); setErr(null);
    try {
      setWords(await rpc<string>("generateWords"));
      setPhase("words");
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const startQuiz = () => {
    const picks = new Set<number>();
    while (picks.size < 3) picks.add(crypto.getRandomValues(new Uint32Array(1))[0] % 24);
    setQuiz([...picks].sort((a, b) => a - b).map((i) => ({ i, v: "" })));
    setPhase("quiz");
  };
  const checkQuiz = () => {
    const list = words.split(" ");
    if (quiz.every((q) => q.v.trim().toLowerCase() === list[q.i])) { setErr(null); setPhase("password"); }
    else setErr("Those words do not match. Check your written copy.");
  };
  const attach = async () => {
    if (!pw) return setErr("Enter your password.");
    setBusy(true); setErr(null);
    try {
      await rpc("attachWords", { words, password: pw });
      setPhase("vault");
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const makeAccount = async () => {
    setBusy(true); setErr(null);
    try {
      const acc = await rpc<{ id: string; keyIndex: number }>("createAccount");
      setVaultId(acc.id);
      setVaultIndex(acc.keyIndex);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const openMove = async (id: string, index: number) => {
    const armed = await rpc<{ from: string; vault: string; vaultReady: boolean }>("importMoveArm", { accountId, vaultAccountId: id });
    if (!armed.vaultReady) throw new Error("The vault is not on chain yet. Create it first, then move the funds.");
    const row = await rpc<NonNullable<typeof review>>("solanaProtectReview", { accountId: id, index });
    setReview(row);
    setPhase(row.empty ? "empty" : "review");
  };
  const ensureVault = async () => {
    setBusy(true); setErr(null);
    try {
      const picked = await rpc<{ id: string; keyIndex: number; exists: boolean } | null>("pickMoveVault");
      const id = picked?.id || vaultId;
      const index = picked?.keyIndex ?? vaultIndex;
      if (!id) throw new Error("Create a vault account first. Then you can put this vault on chain.");
      setVaultId(id);
      setVaultIndex(index);
      if (picked?.exists) {
        await openMove(id, index);
        return;
      }
      const overview = await rpc<{ exists: boolean; address: string }>("solanaOverview", { accountId: id, index });
      if (overview.exists) {
        await openMove(id, index);
        return;
      }
      setPhase("create");
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const reviewCreate = async () => {
    setBusy(true); setErr(null);
    try {
      if (!vaultId) throw new Error("Create a vault account first. Then you can put this vault on chain.");
      // Scheme follows the Devnet extra-strong setting (pure ML-DSA) or LEGACY Falcon.
      const preview = await rpc<NonNullable<typeof createPreview>>("solanaCreate", { accountId: vaultId, index: vaultIndex });
      setCreatePreview(preview);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const confirmCreate = async () => {
    if (!createPreview?.holdId) {
      setErr(createPreview?.simulation || "This vault cannot be created yet. Review the reason above and try again.");
      return;
    }
    setBusy(true); setErr(null);
    try {
      await rpc("solanaSend", { holdId: createPreview.holdId });
      for (let i = 0; i < 20; i++) {
        const overview = await rpc<{ exists: boolean }>("solanaOverview", { accountId: vaultId, index: vaultIndex });
        if (overview.exists) {
          await openMove(vaultId, vaultIndex);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      throw new Error("The vault was sent, but it is not on chain yet. Wait a moment and continue.");
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const run = async () => {
    setPhase("moving");
    setErr(null);
    const collected = [...sigs];
    try {
      for (let guard = 0; guard < 40; guard++) {
        const row = await rpc<{ signature?: string; done?: boolean; error?: string }>("solanaProtectStep", { accountId: vaultId, index: vaultIndex });
        if (row.signature) collected.push(row.signature);
        setSigs(collected.slice());
        if (row.error) { setErr(row.error); setPhase("review"); return; }
        if (row.done) { setPhase("done"); return; }
      }
      throw new Error("This move is taking too many transactions. Try again.");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setPhase("review");
    }
  };

  if (phase === "done") {
    return (
      <main>
        <Header title="Moved" onBack={onDone} />
        <section class="result">
          <h2 class="result__title">In the vault</h2>
          <p class="muted small">The funds now sit at the vault address. This imported account is still in the wallet.</p>
          {sigs.map((sig) => <a key={sig} class="btn ghost" href={`https://solscan.io/tx/${sig}`} target="_blank" rel="noreferrer">View on Solscan</a>)}
          <Btn onClick={onDone}>Done</Btn>
        </section>
      </main>
    );
  }
  if (phase === "empty") {
    return (
      <main>
        <Header title="Move to a post-quantum vault" onBack={onBack} />
        <section class="stack">
          <p class="lede">This account has no SOL or token balance to move.</p>
          <Btn onClick={onBack}>Done</Btn>
        </section>
      </main>
    );
  }
  if (phase === "moving") {
    return (
      <main>
        <Header title="Move to a post-quantum vault" />
        <section class="stack">
          <p class="lede">Moving funds into the vault.</p>
          <span class="spinner" aria-label="Moving funds" />
        </section>
      </main>
    );
  }
  if (phase === "review" && review) {
    return (
      <main>
        <Header title="Review" onBack={() => setPhase("start")} />
        <section class="stack">
          <p class="lede">These balances move from this imported account to a new vault address. The vault address is not the same as this account.</p>
          <p class="muted small">From <code>{review.from}</code></p>
          <p class="muted small">Vault <code>{review.vault}</code> <Copy text={review.vault} bare /></p>
          <ul class="assets">
            {review.moves.map((row) => (
              <li class="asset" key={row.mint}><span class="asset__name">{row.symbol}</span><b>{row.amount}</b></li>
            ))}
          </ul>
          {review.relayer ? <p>Network fee: paid by Aetherbase</p> : <p class="muted small">No relayer is set, so this cannot be sent.</p>}
          <Err msg={err} />
          <Btn disabled={!review.relayer} onClick={run}>Move to the vault</Btn>
        </section>
      </main>
    );
  }
  if (phase === "words") {
    return (
      <main>
        <Header title="Recovery words" onBack={() => setPhase("start")} />
        <section class="stack">
          <p class="lede">A vault account comes from recovery words. Write these down. They are new words for the vault, not the imported key.</p>
          <ol class="words words--tight">{words.split(" ").map((w, i) => <li key={i}><span>{i + 1}</span>{w}</li>)}</ol>
          <label class="check"><input type="checkbox" checked={saved} onChange={(e) => setSaved((e.target as HTMLInputElement).checked)} /> I wrote these words down</label>
          <Btn disabled={!saved} onClick={startQuiz}>Continue</Btn>
        </section>
      </main>
    );
  }
  if (phase === "quiz") {
    return (
      <main>
        <Header title="Check your copy" onBack={() => setPhase("words")} />
        <section class="stack">
          {quiz.map((q, k) => (
            <Field key={q.i} label={`Word #${q.i + 1}`}>
              <input autocomplete="off" value={q.v} onInput={(e) => setQuiz(quiz.map((x, j) => (j === k ? { ...x, v: (e.target as HTMLInputElement).value } : x)))} />
            </Field>
          ))}
          <Err msg={err} />
          <Btn onClick={checkQuiz}>Check my words</Btn>
        </section>
      </main>
    );
  }
  if (phase === "password") {
    return (
      <main>
        <Header title="Confirm" onBack={() => setPhase("quiz")} />
        <section class="stack">
          <p class="lede">Enter your password to add these recovery words to the wallet. The imported key stays.</p>
          <Field label="Password"><input type="password" value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} /></Field>
          <Err msg={err} />
          <Btn disabled={busy} onClick={attach}>Save words</Btn>
        </section>
      </main>
    );
  }
  if (phase === "create") {
    const sim = createPreview?.simulation ?? "";
    const simBad = !!sim && !sim.startsWith("Simulation succeeded");
    return (
      <main>
        <Header title="Create vault" onBack={() => { setCreatePreview(null); setPhase("vault"); setErr(null); }} />
        <section class="stack">
          <p class="lede">This puts your vault on Solana. The relayer pays the rent. Review it here before anything is sent.</p>
          {createPreview && (
            <>
              <p class="muted small">Vault <code>{createPreview.address}</code></p>
              {createPreview.lines.filter((line) => line.label === "Rent" || line.label === "Scheme").map((line) => (
                <p key={line.label} class="muted small">{line.label}: {line.value}</p>
              ))}
              {simBad
                ? <div class="error" role="alert">{friendlyError(sim).text}</div>
                : <p class="muted small">{sim || "Review the vault, then confirm."}</p>}
              {!createPreview.holdId && simBad && <p class="muted small">Nothing was sent. Try again later, or go back.</p>}
            </>
          )}
          <Err msg={err} />
          {!createPreview ? (
            <Btn disabled={busy} onClick={reviewCreate}>Review vault creation</Btn>
          ) : (
            <Btn disabled={busy || !createPreview.holdId} onClick={confirmCreate}>Create vault</Btn>
          )}
        </section>
      </main>
    );
  }
  if (phase === "vault") {
    const hasAccount = !!(vaultId || vaultAccounts.length);
    return (
      <main>
        <Header title="Move to a post-quantum vault" onBack={onBack} />
        <section class="stack">
          <p class="lede">The vault is a new address. Funds leave this imported account and arrive there. An existing vault is reused when it is already on chain.</p>
          {!hasAccount && <p class="notice">This wallet has no vault account yet. Create one first. Nothing is created until you confirm.</p>}
          <Err msg={err} />
          {!hasAccount
            ? <Btn disabled={busy} onClick={makeAccount}>Create vault account</Btn>
            : <Btn disabled={busy} onClick={ensureVault}>Continue</Btn>}
        </section>
      </main>
    );
  }
  return (
    <main>
      <Header title="Move to a post-quantum vault" onBack={onBack} />
      <section class="stack">
        <p class="lede">This moves the balance into a vault at a new address. The imported account stays at its current address. You do not need to paste the key again.</p>
        <p class="muted small">{NOT_POST_QUANTUM}</p>
        {!hasWords && <p class="notice">This wallet has no recovery words yet. The next step creates words for the vault. Write them down.</p>}
        <Err msg={err} />
        {!hasWords ? <Btn disabled={busy} onClick={beginWords}>Create vault words</Btn> : <Btn disabled={busy} onClick={() => setPhase("vault")}>Continue</Btn>}
      </section>
    </main>
  );
}
