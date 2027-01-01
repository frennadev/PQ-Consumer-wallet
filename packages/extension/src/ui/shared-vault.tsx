// Shared vault panel in Settings: set one up, join somebody else's, and propose, approve and run
// what it does. It always works on an explicit vault address, because a member usually joins a
// vault they do not own. Rules and transactions are in shared/shared-vault.ts.
import { useEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { rpc } from "./rpc.js";
import { AddressQr, Btn, Copy, Err, Field, More, Skeleton, Steps } from "./components.js";
import { Icon } from "./icons.js";
import type { SolanaPreview } from "./multichain.js";
import { shortAddr } from "../shared/format.js";
import { formatToken } from "../shared/solana-ux.js";
import { SOLANA_CLUSTERS } from "../shared/solana-net.js";
import { parseMemberCode, parseSharedInvite } from "../shared/solana-vault.js";
import {
  SHARED_SETUP, memberName, setupInvites, sharedSetup, timeLeftText,
  type SharedMembership, type SharedProposalView, type SharedSetupEvent, type SharedStepKind, type SharedToken, type SharedVaultView,
} from "../shared/shared-vault.js";

interface VaultList { memberCode: string; ed: string; falconHash: string; own: string; joined: SharedMembership[] }
/** Opens the review screen. `done` runs when the person leaves it after sending. */
export type OpenReview = (preview: SolanaPreview, label: string, done?: () => void) => void;

const REFRESH_MS = 8_000;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const tokenName = (mint: string) => (Object.values(SOLANA_CLUSTERS).some((net) => net.usdc === mint) ? "USDC" : shortAddr(mint));

export function SharedVaultPanel({ accountId, index, onReview, onShared }: {
  accountId: string; index: number; onReview: OpenReview; onShared: (own: boolean) => void;
}) {
  const [list, setList] = useState<VaultList | null>(null);
  const [vault, setVault] = useState("");
  const [view, setView] = useState<SharedVaultView | null>(null);
  const [mode, setMode] = useState<"vault" | "join">("vault");
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const shown = useRef("");
  const refresh = () => setTick((n) => n + 1);

  useEffect(() => {
    let live = true;
    rpc<VaultList>("solanaSharedVaults", { accountId, index }).then((next) => {
      if (!live) return;
      setList(next);
      setVault((have) => (have && (have === next.own || next.joined.some((row) => row.vault === have)) ? have : next.own));
    }).catch((e) => { if (live) setErr(errMsg(e)); });
    return () => { live = false; };
  }, [accountId, index, tick]);

  useEffect(() => {
    if (!vault) return;
    let live = true;
    if (shown.current !== vault) { shown.current = vault; setView(null); }
    const load = () => rpc<SharedVaultView>("solanaSharedState", { accountId, index, vault }).then((next) => {
      if (!live) return;
      setView(next);
      setErr(null);
      if (vault === list?.own) onShared(next.shared);
    }).catch((e) => { if (live) setErr(errMsg(e)); });
    void load();
    const timer = setInterval(load, REFRESH_MS);
    return () => { live = false; clearInterval(timer); };
  }, [vault, tick, list?.own]);

  const prepare = async (step: SharedStepKind, label: string, done?: () => void) => {
    setErr(null);
    try {
      const preview = await rpc<SolanaPreview>("solanaPrepareShared", { accountId, index, step: { vault, ...step } });
      onReview(preview, label, () => { done?.(); refresh(); });
    } catch (e) { setErr(errMsg(e)); }
  };

  if (!list) return <div class="set-panel">{err ? <Err msg={err} /> : <Skeleton w="100%" />}</div>;
  const own = vault === list.own;
  return (
    <div class="set-panel shared">
      {(list.joined.length > 0 || mode === "join") && (
        <div class="segmented shared__pick" role="radiogroup" aria-label="Vault">
          {[{ vault: list.own, label: "My vault" }, ...list.joined.map((row) => ({ vault: row.vault, label: shortAddr(row.vault) }))].map((row) => (
            <label key={row.vault}><input type="radio" name="shared-vault" checked={mode === "vault" && vault === row.vault} onChange={() => { setVault(row.vault); setMode("vault"); setErr(null); }} />{row.label}</label>
          ))}
          {mode === "join" && <label><input type="radio" name="shared-vault" checked onChange={() => undefined} />Join</label>}
        </div>
      )}
      {mode === "join" ? (
        <Join code={list} onPrepare={(step, label, joined) => prepare(step, label, () => { setMode("vault"); setVault(joined); })} onErr={setErr} />
      ) : !view ? (!err && <Skeleton w="100%" />) : view.shared && view.signerIndex != null && view.joined ? (
        <SharedVault key={view.vault} view={view} onPrepare={prepare} onErr={setErr} />
      ) : own ? (
        <Setup view={view} you={list.ed} accountId={accountId} index={index} onErr={setErr} onReview={(preview, label) => onReview(preview, label, refresh)} />
      ) : (
        <p class="muted small">{view.signerIndex != null ? "Your invite is still open. Paste it again under Join a shared vault to accept it." : "This wallet is not a member of this vault any more."}</p>
      )}
      {mode === "vault" && !own && (
        <Btn kind="ghost" onClick={async () => { await rpc("solanaForgetShared", { accountId, vault }).catch((e) => setErr(errMsg(e))); setVault(list.own); refresh(); }}>Hide this vault from my list</Btn>
      )}
      <Err msg={err} />
      {mode === "vault" && <Btn kind="ghost" onClick={() => { setErr(null); setMode("join"); }}>Join a shared vault</Btn>}
    </div>
  );
}

/** A line to hand to somebody: copy it, or let them scan it. */
function Shareable({ text, what, children }: { text: string; what: string; children?: ComponentChildren }) {
  const [qr, setQr] = useState(false);
  return (
    <div class="shared-code">
      {children}
      <code class="shared-code__text">{text}</code>
      <div class="shared-actions">
        <Copy text={text} label={`Copy ${what}`} />
        <Btn kind="ghost" small onClick={() => setQr(!qr)}>{qr ? "Hide QR code" : "Show QR code"}</Btn>
      </div>
      {qr && <AddressQr value={text} label={`QR code of this ${what}`} />}
    </div>
  );
}

function Join({ code, onPrepare, onErr }: { code: VaultList; onPrepare: (step: SharedStepKind, label: string, vault: string) => Promise<void>; onErr: (msg: string | null) => void }) {
  const [text, setText] = useState("");
  return (
    <>
      <Shareable text={code.memberCode} what="member code">
        <strong>1. Send the owner your member code</strong>
        <p class="muted small">It tells them which keys are yours. It is safe to share and cannot move money.</p>
      </Shareable>
      <More summary="Check my key fingerprint">
        <p class="muted small">Read this to the owner on a call if you want to be sure nobody swapped the code.</p>
        <code class="shared-code__text">{code.falconHash}</code>
      </More>
      <div class="shared-code">
        <strong>2. Paste the invite they send back</strong>
        <Field label="Invite">
          <textarea rows={4} spellcheck={false} autoComplete="off" placeholder="pq-shared-vault:1:…" value={text} onInput={(e) => { setText((e.target as HTMLTextAreaElement).value); onErr(null); }} />
        </Field>
        <Btn disabled={!text.trim()} onClick={async () => {
          try {
            const invite = parseSharedInvite(text);
            await onPrepare({ kind: "accept", vault: invite.vault, signerIndex: invite.memberIndex, ed: invite.ed, falconHash: invite.falconHash }, "Join vault", invite.vault);
          } catch (e) { onErr(errMsg(e)); }
        }}>Accept invite</Btn>
      </div>
    </>
  );
}

function Setup({ view, you, accountId, index, onErr, onReview }: {
  view: SharedVaultView; you: string; accountId: string; index: number; onErr: (msg: string | null) => void; onReview: (preview: SolanaPreview, label: string) => void;
}) {
  const [state, setState] = useState(SHARED_SETUP);
  const send = (event: SharedSetupEvent) => { onErr(null); setState((have) => sharedSetup(have, event)); };
  if (!view.exists) return <p class="muted small">Create your vault on the home screen before you share it. You can join someone else's vault without one.</p>;
  if (state.step === "closed") {
    return (
      <>
        <p class="muted small">Let up to five people look after this vault. Money moves only when enough of them approve. The address stays the same.</p>
        <Btn onClick={() => send({ type: "open" })}>Share this vault</Btn>
      </>
    );
  }
  const at = state.step === "members" ? 1 : state.step === "threshold" ? 2 : 3;
  const people = state.step === "members" ? [] : setupInvites(state);
  return (
    <>
      <Steps at={at} total={3} />
      {state.step === "members" && (
        <>
          <p class="muted small">Ask each person for their member code. They find it in their own app under Shared vault, Join a shared vault.</p>
          {state.rows.map((row, i) => (
            <div class="shared-code" key={row.key}>
              <Field label={`Member ${i + 1}`}>
                <textarea rows={3} spellcheck={false} autoComplete="off" placeholder="pq-shared-member:1:…" value={row.code} onInput={(e) => send({ type: "code", key: row.key, code: (e.target as HTMLTextAreaElement).value })} />
              </Field>
              {state.rows.length > 1 && <Btn kind="ghost" small onClick={() => send({ type: "remove", key: row.key })}>{`Remove member ${i + 1}`}</Btn>}
            </div>
          ))}
          {state.rows.length < 4 && <Btn kind="ghost" icon="plus" onClick={() => send({ type: "add" })}>Add another member</Btn>}
        </>
      )}
      {state.step === "threshold" && (
        <Field label="Approvals needed" hint={`From 1 to ${people.length + 1}. You count as one.`}>
          <input inputMode="numeric" value={state.threshold} onInput={(e) => send({ type: "threshold", value: (e.target as HTMLInputElement).value })} />
        </Field>
      )}
      {state.step === "review" && (
        <>
          <ul class="shared-members">
            <li><span><strong>You</strong><small>Owner</small></span></li>
            {people.map((row, i) => <li key={row.ed}><span><strong>{`Member ${i + 1}`}</strong><small title={row.ed}>{shortAddr(row.ed)}</small></span></li>)}
          </ul>
          <p class="notice small"><Icon name="info" size={14} /><span>{`Each move will need ${state.threshold} of ${people.length + 1} approvals.`}</span></p>
          {Number(state.threshold) > 1 && (
            <p class="notice notice--warn small"><Icon name="alert" size={14} /><span>{`Nothing can leave this vault until ${state.threshold} members have joined, and an invite cannot be taken back. Check every code with its owner first.`}</span></p>
          )}
        </>
      )}
      <Err msg={state.error} />
      {state.step === "review"
        ? <Btn onClick={async () => {
          onErr(null);
          try { onReview(await rpc<SolanaPreview>("solanaEnableShared", { accountId, index, threshold: Number(state.threshold), invites: people }), "Share vault"); } catch (e) { onErr(errMsg(e)); }
        }}>Review and share</Btn>
        : <Btn onClick={() => send({ type: "next", you })}>Next</Btn>}
      <Btn kind="ghost" onClick={() => send({ type: "back" })}>{state.step === "members" ? "Cancel" : "Back"}</Btn>
    </>
  );
}

type Prepare = (step: SharedStepKind, label: string, done?: () => void) => Promise<void>;

function SharedVault({ view, onPrepare, onErr }: { view: SharedVaultView; onPrepare: Prepare; onErr: (msg: string | null) => void }) {
  const [tab, setTab] = useState<"proposals" | "send" | "members">("proposals");
  const joined = view.members.filter((member) => member.active).length;
  const me = view.members.find((member) => member.you);
  return (
    <>
      <div class="shared-head">
        <strong class="num">{formatToken(BigInt(view.sol), 9, 6)} SOL</strong>
        <small>{`${view.threshold} of ${view.members.length} members approve each move. You are ${me?.index === 0 ? "the owner" : `member ${me?.index}`}.`}</small>
        <span class="addr-cell"><code title={view.vault}>{shortAddr(view.vault)}</code><Copy text={view.vault} bare what="vault address" /></span>
      </div>
      {joined < view.threshold && (
        <p class="notice notice--warn small"><Icon name="alert" size={14} /><span>{`${joined} of ${view.threshold} needed members have joined. Nothing can leave the vault until the rest do. Their invites are under Members.`}</span></p>
      )}
      {view.recoveryPending && (
        <div class="shared-code" role="alert">
          <strong>Someone started a recovery</strong>
          <p class="muted small">{view.recoverySlotsLeft > 0 ? `The backup key can take over soon: ${timeLeftText(view.recoverySlotsLeft)}.` : "The backup key can take over now."} If nobody here did this, stop it.</p>
          <Btn kind="danger" onClick={() => onPrepare({ kind: "cancelRecovery" }, "Propose")}>Propose to stop the recovery</Btn>
        </div>
      )}
      <div class="segmented" role="radiogroup" aria-label="Shared vault">
        {([["proposals", view.proposals.length ? `Open (${view.proposals.length})` : "Open"], ["send", "Send"], ["members", "Members"]] as const).map(([id, label]) => (
          <label key={id}><input type="radio" name="shared-tab" checked={tab === id} onChange={() => { setTab(id); onErr(null); }} />{label}</label>
        ))}
      </div>
      {tab === "proposals" && (view.proposals.length
        ? view.proposals.map((row) => <Proposal key={row.id} row={row} owner={view.scheme === "mldsa" && view.signerIndex === 0} onPrepare={onPrepare} />)
        : <p class="muted small">Nothing is waiting for approval.</p>)}
      {tab === "send" && <SendForm view={view} onPrepare={(step, done) => onPrepare(step, "Propose", () => { done(); setTab("proposals"); })} />}
      {tab === "members" && <Members view={view} onPrepare={(step, done) => onPrepare(step, "Propose", () => { done?.(); setTab("proposals"); })} onErr={onErr} />}
    </>
  );
}

function Proposal({ row, owner, onPrepare }: { row: SharedProposalView; owner?: boolean; onPrepare: Prepare }) {
  const over = row.expired || row.stale;
  return (
    <article class="shared-code" aria-label={`Proposal ${row.id}`}>
      <div class="shared-row"><strong>{row.title}</strong><span class={`badge${over ? " badge--bad" : row.ready ? "" : " badge--pending"}`}>{row.stale ? "Cannot run" : timeLeftText(row.slotsLeft)}</span></div>
      <section class="preview">
        {row.lines.map((line) => <div class="preview__row" key={line.label}><span>{line.label}</span><b title={line.value}>{line.value.length > 30 && !line.value.includes(" ") ? shortAddr(line.value) : line.value}</b></div>)}
        <div class="preview__row"><span>Approved by</span><b>{row.approvedBy.join(", ") || "Nobody yet"}</b></div>
        <div class="preview__row"><span>Approvals</span><b class="num">{`${row.approvals} of ${row.threshold}`}</b></div>
      </section>
      {row.stale && <p class="muted small">A member was removed after this was proposed. Propose it again.</p>}
      {row.ready && <Btn onClick={() => onPrepare({ kind: "execute", proposalId: row.id }, "Execute")}>Execute</Btn>}
      {!over && !row.ready && !row.youApproved && !owner && <Btn onClick={() => onPrepare({ kind: "approve", proposalId: row.id }, "Approve")}>Approve</Btn>}
      {!over && !row.ready && row.youApproved && <p class="muted small">You approved this. Waiting for the others.</p>}
      {owner && !over && !row.youApproved && <p class="muted small">The owner already approved by proposing. Another member needs to approve this.</p>}
      {(!owner || over) && <Btn kind="ghost" onClick={() => onPrepare({ kind: "cancel", proposalId: row.id }, over ? "Clear" : "Cancel proposal")}>{over ? "Clear this proposal" : "Cancel proposal"}</Btn>}
    </article>
  );
}

function SendForm({ view, onPrepare }: { view: SharedVaultView; onPrepare: (step: SharedStepKind, done: () => void) => Promise<void> }) {
  const [token, setToken] = useState("SOL");
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const held: SharedToken | undefined = view.tokens.find((row) => row.mint === token);
  const most = held ? `${formatToken(BigInt(held.amount), held.decimals, held.decimals)} in the vault` : `Up to ${formatToken(BigInt(view.maxSend), 9, 9)} SOL in one proposal`;
  return (
    <>
      <Field label="Token">
        <select value={token} onChange={(e) => { setToken((e.target as HTMLSelectElement).value); setAmount(""); }}>
          <option value="SOL">SOL</option>
          {[...new Map(view.tokens.map((row) => [row.mint, row])).values()].map((row) => <option key={row.mint} value={row.mint}>{tokenName(row.mint)}</option>)}
        </select>
      </Field>
      <Field label="To" hint={held ? "A wallet that already holds this token" : undefined}>
        <input spellcheck={false} autoComplete="off" placeholder="Solana address" value={to} onInput={(e) => setTo((e.target as HTMLInputElement).value)} />
      </Field>
      <Field label="Amount" hint={most}>
        <input inputMode="decimal" autoComplete="off" placeholder="0" value={amount} onInput={(e) => setAmount((e.target as HTMLInputElement).value)} />
      </Field>
      <p class="muted small">The others have about a minute and a half to approve, so check they are ready first.</p>
      <Btn disabled={!to.trim() || !amount.trim()} onClick={() => onPrepare(
        held ? { kind: "createToken", to: to.trim(), token: held.mint, amount: amount.trim() } : { kind: "createSol", to: to.trim(), amount: amount.trim() },
        () => { setTo(""); setAmount(""); },
      )}>Review proposal</Btn>
    </>
  );
}

function Members({ view, onPrepare, onErr }: { view: SharedVaultView; onPrepare: (step: SharedStepKind, done?: () => void) => Promise<void>; onErr: (msg: string | null) => void }) {
  const [code, setCode] = useState("");
  const [threshold, setThreshold] = useState(String(view.threshold));
  const active = view.members.filter((member) => member.active).length;
  return (
    <>
      <ul class="shared-members">
        {view.members.map((member) => (
          <li key={member.index}>
            <div class="shared-row">
              <span><strong>{memberName(member)}</strong><small title={member.ed}>{shortAddr(member.ed)}</small></span>
              {member.active
                ? (!member.you && view.scheme !== "mldsa" && active - 1 >= view.threshold ? <Btn kind="ghost" small onClick={() => onPrepare({ kind: "removeMember", ed: member.ed })}>{`Remove ${memberName(member).toLowerCase()}`}</Btn> : <span class="badge">Joined</span>)
                : <span class="badge badge--pending">Invited</span>}
            </div>
            {member.invite && <Shareable text={member.invite} what="invite"><p class="muted small">Send this to them. It only works with their wallet.</p></Shareable>}
          </li>
        ))}
      </ul>
      {view.scheme !== "mldsa" && view.members.length < 5 && (
        <More summary="Invite someone">
          <Field label="Their member code">
            <textarea rows={3} spellcheck={false} autoComplete="off" placeholder="pq-shared-member:1:…" value={code} onInput={(e) => { setCode((e.target as HTMLTextAreaElement).value); onErr(null); }} />
          </Field>
          <Btn kind="ghost" disabled={!code.trim()} onClick={async () => {
            try { await onPrepare({ kind: "inviteMember", ...parseMemberCode(code) }, () => setCode("")); } catch (e) { onErr(errMsg(e)); }
          }}>Propose this member</Btn>
        </More>
      )}
      {active > 1 && (
        <More summary="Change approvals needed">
          <Field label="Approvals needed" hint={`From 1 to ${active}. Only members who joined count.`}>
            <input inputMode="numeric" value={threshold} onInput={(e) => setThreshold((e.target as HTMLInputElement).value)} />
          </Field>
          <Btn kind="ghost" disabled={!/^\d+$/.test(threshold.trim()) || Number(threshold) === view.threshold} onClick={() => onPrepare({ kind: "setThreshold", threshold: Number(threshold) })}>Propose this change</Btn>
        </More>
      )}
    </>
  );
}
