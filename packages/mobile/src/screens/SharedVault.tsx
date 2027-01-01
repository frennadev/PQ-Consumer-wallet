import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Share, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { SOLANA_CLUSTERS } from "../../../extension/src/shared/solana-net";
import { formatToken } from "../../../extension/src/shared/solana-ux";
import {
  SHARED_SETUP, memberName, setupInvites, sharedSetup, timeLeftText,
  type SharedProposalView, type SharedSetupEvent, type SharedStepKind, type SharedVaultView,
} from "../../../extension/src/shared/shared-vault";
import { shortAddress } from "../amount";
import {
  joinedHere, myMemberCode, parseMemberCode, parseSharedInvite, prepareSharedProposalStep, prepareSharedSetup, sharedVaultState, waitForShared, withMembership,
  type PreparedSharedStep, type SharedWallet,
} from "../chain/shared-vault";
import { COPY } from "../copy";
import { useSession } from "../state/session";
import { colors, radius } from "../theme";
import { haptic } from "../ui/haptics";
import { Bone } from "../ui/motion";
import { Sheet, SheetScroll, useSheetLock } from "../ui/overlay";
import { Button, Chip, ChipRow, Field, Notice, Steps } from "../ui/primitives";
import { QrCard } from "../ui/QrCard";
import { Scanner } from "../ui/Scanner";
import { Line } from "../ui/SignPreview";
import { SlideToSign } from "../ui/SlideToSign";
import { T } from "../ui/text";
import { useCopy, useToast } from "../ui/toast";

const REFRESH_MS = 8_000;
const card = { backgroundColor: colors.raised, borderRadius: radius.lg, padding: 18, gap: 12 } as const;
const saidBy = (error: unknown) => (error instanceof Error ? error.message : String(error));
const coinName = (address: string) => (Object.values(SOLANA_CLUSTERS).some((net) => net.usdc === address) ? "USDC" : shortAddress(address));
const readable = (value: string) => (value.length > 30 && !value.includes(" ") ? shortAddress(value) : value);

interface Job { step: PreparedSharedStep; label: string; said: string; done?: () => void }
type Prepare = (step: SharedStepKind, label: string, said: string, done?: () => void) => Promise<void>;

/** Share your vault, join somebody else's, and propose, approve and run what a shared vault does. */
export function SharedVault() {
  const session = useSession();
  const toast = useToast();
  const own = session.wallet?.address ?? "";
  const [vault, setVault] = useState(own);
  const [read, setRead] = useState<SharedVaultView | null>(null);
  const [readError, setReadError] = useState("");
  // A slow answer about the vault chosen before must not show under this one.
  const view = read?.vault === vault ? read : null;
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState("");
  const [job, setJob] = useState<Job | null>(null);
  const [busy, setBusy] = useState(false);
  useSheetLock(busy);

  const joined = joinedHere(session.wallet?.sharedVaults);
  const asWallet = (): SharedWallet => {
    const keys = session.vaultKeys();
    if (!keys) throw new Error("Unlock the wallet first.");
    return { keys, joined: session.wallet?.sharedVaults, mnemonic: session.walletMnemonic };
  };
  const load = useCallback(async () => {
    try { setRead(await sharedVaultState(asWallet(), vault)); setReadError(""); } catch (err) { setReadError(saidBy(err)); }
  }, [vault, session.wallet]);
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    setReadError("");
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const review = async (make: (wallet: SharedWallet) => Promise<PreparedSharedStep>, label: string, said: string, done?: () => void) => {
    setError("");
    try { setJob({ step: await make(asWallet()), label, said, done }); } catch (err) { haptic.reject(); setError(saidBy(err)); }
  };
  const prepare: Prepare = (step, label, said, done) => review((wallet) => prepareSharedProposalStep(wallet, { vault, ...step }), label, said, done);
  const send = async () => {
    if (!job) return;
    setBusy(true);
    setError("");
    try {
      // Falcon signing holds the thread, so let the busy state draw first.
      await new Promise((resolve) => setTimeout(resolve, 60));
      const signature = await job.step.send();
      if (job.step.membership) await session.updateVaultRecord({ sharedVaults: withMembership(session.wallet?.sharedVaults, job.step.membership) });
      setJob(null);
      job.done?.();
      await waitForShared(signature);
      toast(job.said);
      await latest.current();
    } catch (err) { haptic.reject(); setError(saidBy(err)); } finally { setBusy(false); }
  };

  const mine = vault === own;
  return (
    <>
      <SheetScroll style={{ flex: 1 }} contentContainerStyle={{ gap: 14, paddingBottom: 24 }}>
        {joined.length && !joining ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {[{ vault: own, label: "My vault" }, ...joined.map((row) => ({ vault: row.vault, label: shortAddress(row.vault) }))].map((row) => <Chip key={row.vault} label={row.label} on={row.vault === vault} style={{ height: 48 }} onPress={() => { setError(""); setVault(row.vault); }} />)}
        </View> : null}
        {job ? null : <Notice>{error || readError}</Notice>}
        {joining ? <Join wallet={asWallet} onError={setError} onBack={() => { setError(""); setJoining(false); }} onPrepare={(step) => prepare(step, "Slide to join", "You joined the vault", () => { setVault(step.vault); setJoining(false); })} />
          : !view ? (readError ? null : <View style={card}><Bone w="60%" /><Bone w="40%" /></View>)
            : view.shared && view.joined ? <Members view={view} busy={busy} onPrepare={prepare} onError={setError} />
              : mine ? <Setup view={view} you={() => myMemberCode(asWallet().keys).ed} onError={setError} onReview={(threshold, invites) => review((wallet) => prepareSharedSetup(wallet, threshold, invites), COPY.sharedVaultCreate, "Vault shared")} />
                : <T v="body">{view.signerIndex == null ? COPY.sharedVaultNotMember : COPY.sharedVaultInviteOpen}</T>}
        {joining ? null : <Button kind="secondary" icon="plus" label={COPY.sharedVaultJoin} disabled={busy} onPress={() => { setError(""); setJoining(true); }} />}
        {!joining && !mine ? <Button kind="ghost" label={COPY.sharedVaultForget} disabled={busy} onPress={() => { void session.updateVaultRecord({ sharedVaults: (session.wallet?.sharedVaults ?? []).filter((row) => row.vault !== vault) }); setVault(own); }} /> : null}
      </SheetScroll>

      <Sheet visible={!!job} onClose={() => { setJob(null); setError(""); }} title={COPY.review} locked={busy}>
        {job ? <View style={{ gap: 14 }}>
          <View style={{ ...card, gap: 0, paddingVertical: 8 }}>
            {job.step.lines.map((line) => <Line key={line.label} label={line.label} value={line.label === "To" || line.label === "Member" ? line.value : readable(line.value)} />)}
            <Line label="Vault" value={shortAddress(job.step.vault)} />
          </View>
          {job.step.signed ? null : <T v="small">{COPY.sharedVaultUnsigned}</T>}
          <Notice>{error}</Notice>
          {job.step.signed
            ? <SlideToSign label={job.label} busyLabel="Sending" busy={busy} onSign={() => void send()} />
            : <Button label={job.label} busy={busy} onPress={() => void send()} />}
        </View> : null}
      </Sheet>
    </>
  );
}

/** A line to hand to somebody: share it, copy it, or let them scan it. */
function HandOver({ text, said, children }: { text: string; said: string; children?: ReactNode }) {
  const copy = useCopy();
  const [qr, setQr] = useState(false);
  return (
    <View style={{ gap: 12 }}>
      {children}
      <T v="mono" c={colors.muted} selectable numberOfLines={3}>{text}</T>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Chip icon="share" label={COPY.share} style={{ flex: 1, height: 48 }} onPress={() => void Share.share({ message: text })} />
        <Chip icon="copy" label="Copy" style={{ flex: 1, height: 48 }} onPress={() => copy(text, said)} />
        <Chip icon="scan" label={qr ? "Hide" : "Code"} style={{ flex: 1, height: 48 }} onPress={() => setQr(!qr)} />
      </View>
      {qr ? <QrCard value={text} size={240} /> : null}
    </View>
  );
}

/** A field for a code somebody sent: type it, paste it or scan it. */
function CodeField({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (text: string) => void; placeholder: string }) {
  const [scan, setScan] = useState(false);
  return (
    <View style={{ gap: 10 }}>
      <Field label={label} tall mono value={value} onChangeText={onChange} placeholder={placeholder} autoCapitalize="none" autoCorrect={false} spellCheck={false} />
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Chip icon="copy" label={COPY.paste} style={{ flex: 1, height: 48 }} onPress={async () => onChange((await Clipboard.getStringAsync()).trim())} />
        <Chip icon="scan" label="Scan" style={{ flex: 1, height: 48 }} onPress={() => setScan(true)} />
      </View>
      <Scanner raw visible={scan} onClose={() => setScan(false)} onCode={(text) => { onChange(text); setScan(false); }} />
    </View>
  );
}

function Join({ wallet, onPrepare, onError, onBack }: { wallet: () => SharedWallet; onPrepare: (step: Extract<SharedStepKind, { kind: "accept" }>) => Promise<void>; onError: (text: string) => void; onBack: () => void }) {
  const [text, setText] = useState("");
  const [finger, setFinger] = useState(false);
  const me = useMemo(() => { try { return myMemberCode(wallet().keys); } catch { return null; } }, []);
  return (
    <>
      {me ? <View style={card}>
        <HandOver text={me.code} said="Member code copied">
          <T v="headline">{COPY.sharedVaultMyCode}</T>
          <T v="body">{COPY.sharedVaultMyCodeLede}</T>
        </HandOver>
        {finger ? <><T v="small">{COPY.sharedVaultFingerprintLede}</T><T v="mono" selectable>{me.falconHash}</T></> : <Button kind="ghost" label={COPY.sharedVaultFingerprint} onPress={() => setFinger(true)} />}
      </View> : null}
      <View style={card}>
        <T v="headline">{COPY.sharedVaultPasteInvite}</T>
        <CodeField label="Invite" placeholder="pq-shared-vault:1:…" value={text} onChange={(next) => { setText(next); onError(""); }} />
        <Button label={COPY.sharedVaultAccept} disabled={!text.trim()} onPress={() => {
          try {
            const invite = parseSharedInvite(text);
            void onPrepare({ kind: "accept", vault: invite.vault, signerIndex: invite.memberIndex, ed: invite.ed, falconHash: invite.falconHash });
          } catch (err) { haptic.reject(); onError(saidBy(err)); }
        }} />
      </View>
      <Button kind="ghost" label="Back" onPress={onBack} />
    </>
  );
}

function Setup({ view, you, onError, onReview }: { view: SharedVaultView; you: () => string; onError: (text: string) => void; onReview: (threshold: number, invites: ReturnType<typeof setupInvites>) => Promise<void> }) {
  const [state, setState] = useState(SHARED_SETUP);
  const send = (event: SharedSetupEvent) => { onError(""); setState((have) => sharedSetup(have, event)); };
  if (!view.exists) return <T v="body">{COPY.sharedVaultNeedsVault}</T>;
  if (state.step === "closed") return <View style={card}><T v="body">{COPY.sharedVaultLede}</T><Button label={COPY.sharedVaultSetup} onPress={() => send({ type: "open" })} /></View>;
  const people = state.step === "members" ? [] : setupInvites(state);
  return (
    <View style={card}>
      <Steps at={state.step === "members" ? 1 : state.step === "threshold" ? 2 : 3} total={3} />
      {state.step === "members" ? <>
        <T v="body">{COPY.sharedVaultMembersLede}</T>
        {state.rows.map((row, i) => (
          <View key={row.key} style={{ gap: 8 }}>
            <CodeField label={`${COPY.sharedVaultMemberLabel} ${i + 1}`} placeholder="pq-shared-member:1:…" value={row.code} onChange={(code) => send({ type: "code", key: row.key, code })} />
            {state.rows.length > 1 ? <Button kind="ghost" label={`${COPY.sharedVaultRemoveMember} member ${i + 1}`} onPress={() => send({ type: "remove", key: row.key })} /> : null}
          </View>
        ))}
        {state.rows.length < 4 ? <Button kind="ghost" icon="plus" label={COPY.sharedVaultAddMember} onPress={() => send({ type: "add" })} /> : null}
      </> : state.step === "threshold" ? <>
        <T v="body">{COPY.sharedVaultThresholdLede}</T>
        <Field label={COPY.sharedVaultThresholdTitle} value={state.threshold} onChangeText={(value) => send({ type: "threshold", value })} keyboardType="number-pad" />
        <T v="small">{`From 1 to ${people.length + 1}.`}</T>
      </> : <>
        <Line label="You" value="Owner" />
        {people.map((row, i) => <Line key={row.ed} label={`${COPY.sharedVaultMemberLabel} ${i + 1}`} value={shortAddress(row.ed)} />)}
        <Line label={COPY.sharedVaultThresholdTitle} value={`${state.threshold} of ${people.length + 1}`} />
        {Number(state.threshold) > 1 ? <Notice tone="warning">{`Nothing can leave this vault until ${state.threshold} members have joined, and an invite cannot be taken back. Check every code with its owner first.`}</Notice> : null}
      </>}
      <Notice>{state.error}</Notice>
      {state.step === "review"
        ? <Button label={COPY.review} onPress={() => void onReview(Number(state.threshold), people)} />
        : <Button label={COPY.continue} onPress={() => { try { send({ type: "next", you: you() }); } catch (err) { onError(saidBy(err)); } }} />}
      <Button kind="ghost" label={state.step === "members" ? COPY.cancel : "Back"} onPress={() => send({ type: "back" })} />
    </View>
  );
}

const TABS = ["Open", "Send", "Members"] as const;

function Members({ view, busy, onPrepare, onError }: { view: SharedVaultView; busy: boolean; onPrepare: Prepare; onError: (text: string) => void }) {
  const [tab, setTab] = useState<(typeof TABS)[number]>("Open");
  const active = view.members.filter((member) => member.active).length;
  const propose = (step: SharedStepKind, done?: () => void) => onPrepare(step, "Slide to propose", "Proposed", () => { done?.(); setTab("Open"); });
  return (
    <>
      <View style={card}>
        <T v="figure">{`${formatToken(BigInt(view.sol), 9, 6)} SOL`}</T>
        <T v="small">{`${view.threshold} of ${view.members.length} members approve each move. You are ${view.signerIndex === 0 ? "the owner" : `member ${view.signerIndex}`}.`}</T>
      </View>
      {active < view.threshold ? <Notice tone="warning">{`${active} of ${view.threshold} needed members have joined. Nothing can leave the vault until the rest do. Their invites are under Members.`}</Notice> : null}
      {view.recoveryPending ? <View style={card}>
        <T v="headline">{COPY.sharedVaultRecoveryTitle}</T>
        <T v="body">{COPY.sharedVaultRecoveryLede}</T>
        <T v="small">{view.recoverySlotsLeft > 0 ? timeLeftText(view.recoverySlotsLeft) : "The backup key can take over now."}</T>
        <Button kind="danger" label={COPY.sharedVaultStopRecovery} disabled={busy} onPress={() => void propose({ kind: "cancelRecovery" })} />
      </View> : null}
      <ChipRow items={TABS} value={tab} onChange={(next) => { onError(""); setTab(next); }} />
      {tab === "Open" ? (view.proposals.length ? view.proposals.map((row) => <Proposal key={row.id} row={row} busy={busy} owner={view.scheme === "mldsa" && view.signerIndex === 0} onPrepare={onPrepare} />) : <T v="body" center style={{ paddingVertical: 18 }}>{COPY.sharedVaultNoProposals}</T>) : null}
      {tab === "Send" ? <SendForm view={view} busy={busy} onPropose={propose} /> : null}
      {tab === "Members" ? <People view={view} active={active} busy={busy} onPropose={propose} onError={onError} /> : null}
    </>
  );
}

function Proposal({ row, busy, owner, onPrepare }: { row: SharedProposalView; busy: boolean; owner?: boolean; onPrepare: Prepare }) {
  const over = row.expired || row.stale;
  return (
    <View style={card}>
      <View style={{ gap: 2 }}>
        <T v="title">{row.title}</T>
        <T v="small" c={over ? colors.danger : undefined}>{row.stale ? "Cannot run" : timeLeftText(row.slotsLeft)}</T>
      </View>
      <View>
        {row.lines.map((line) => <Line key={line.label} label={line.label} value={readable(line.value)} />)}
        <Line label="Approved by" value={row.approvedBy.join(", ") || "Nobody yet"} />
        <Line label="Approvals" value={`${row.approvals} of ${row.threshold}`} />
      </View>
      {row.stale ? <T v="small">{COPY.sharedVaultStale}</T> : null}
      {row.ready ? <Button label={COPY.sharedVaultExecute} disabled={busy} onPress={() => void onPrepare({ kind: "execute", proposalId: row.id }, COPY.sharedVaultExecute, "Done")} /> : null}
      {!over && !row.ready ? (row.youApproved ? <T v="small">{COPY.sharedVaultApproved}</T> : owner ? <T v="small">The owner already approved by proposing. Another member needs to approve this.</T> : <Button label={COPY.sharedVaultApprove} disabled={busy} onPress={() => void onPrepare({ kind: "approve", proposalId: row.id }, "Slide to approve", "Approved")} />) : null}
      {(!owner || over) ? <Button kind="ghost" label={over ? COPY.sharedVaultClear : COPY.sharedVaultCancel} disabled={busy} onPress={() => void onPrepare({ kind: "cancel", proposalId: row.id }, over ? COPY.sharedVaultClear : "Slide to cancel it", over ? "Cleared" : "Proposal cancelled")} /> : null}
    </View>
  );
}

type Propose = (step: SharedStepKind, done?: () => void) => Promise<void>;

function SendForm({ view, busy, onPropose }: { view: SharedVaultView; busy: boolean; onPropose: Propose }) {
  const [coin, setCoin] = useState("SOL");
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const coins = [...new Map(view.tokens.map((row) => [row.mint, row])).values()];
  const held = coins.find((row) => row.mint === coin);
  return (
    <View style={card}>
      {coins.length ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {["SOL", ...coins.map((row) => row.mint)].map((id) => <Chip key={id} label={id === "SOL" ? id : coinName(id)} on={held ? id === coin : id === "SOL"} style={{ height: 48 }} onPress={() => { setCoin(id); setAmount(""); }} />)}
      </View> : null}
      <Field label="To" value={to} onChangeText={setTo} placeholder="Solana address" mono={to.length > 20} autoCapitalize="none" autoCorrect={false} spellCheck={false} actions={<Chip label={COPY.paste} onPress={async () => setTo((await Clipboard.getStringAsync()).trim())} />} />
      <Field label="Amount" value={amount} onChangeText={setAmount} placeholder="0" keyboardType="decimal-pad" />
      <T v="small">{held ? `${formatToken(BigInt(held.amount), held.decimals, held.decimals)} in the vault. ${COPY.sharedVaultCoinHint}` : `Up to ${formatToken(BigInt(view.maxSend), 9, 9)} SOL in one proposal.`}</T>
      <T v="small">{COPY.sharedVaultSendLede}</T>
      <Button label={COPY.review} disabled={busy || !to.trim() || !amount.trim()} onPress={() => void onPropose(
        held ? { kind: "createToken", to: to.trim(), token: held.mint, amount: amount.trim() } : { kind: "createSol", to: to.trim(), amount: amount.trim() },
        () => { setTo(""); setAmount(""); },
      )} />
    </View>
  );
}

function People({ view, active, busy, onPropose, onError }: { view: SharedVaultView; active: number; busy: boolean; onPropose: Propose; onError: (text: string) => void }) {
  const [code, setCode] = useState("");
  const [open, setOpen] = useState<"invite" | "threshold" | null>(null);
  const [threshold, setThreshold] = useState(String(view.threshold));
  return (
    <>
      {view.members.map((member) => (
        <View key={member.index} style={card}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <View style={{ gap: 2 }}><T v="row">{memberName(member)}</T><T v="small">{shortAddress(member.ed)}</T></View>
            {member.active && !member.you && view.scheme !== "mldsa" && active - 1 >= view.threshold
              ? <Chip label={COPY.sharedVaultRemoveMember} onPress={() => { if (!busy) void onPropose({ kind: "removeMember", ed: member.ed }); }} />
              : <T v="label" c={colors.muted}>{member.active ? "Joined" : "Invited"}</T>}
          </View>
          {member.invite ? <HandOver text={member.invite} said="Invite copied"><T v="small">{COPY.sharedVaultInviteLede}</T></HandOver> : null}
        </View>
      ))}
      {view.scheme !== "mldsa" && view.members.length < 5 ? (open === "invite" ? <View style={card}>
        <CodeField label="Their member code" placeholder="pq-shared-member:1:…" value={code} onChange={(next) => { setCode(next); onError(""); }} />
        <Button label={COPY.review} disabled={busy || !code.trim()} onPress={() => {
          try { void onPropose({ kind: "inviteMember", ...parseMemberCode(code) }, () => { setCode(""); setOpen(null); }); } catch (err) { haptic.reject(); onError(saidBy(err)); }
        }} />
      </View> : <Button kind="secondary" label={COPY.sharedVaultInvite} onPress={() => setOpen("invite")} />) : null}
      {active > 1 ? (open === "threshold" ? <View style={card}>
        <Field label={COPY.sharedVaultThresholdTitle} value={threshold} onChangeText={setThreshold} keyboardType="number-pad" />
        <T v="small">{`From 1 to ${active}. Only members who joined count.`}</T>
        <Button label={COPY.review} disabled={busy || !/^\d+$/.test(threshold.trim()) || Number(threshold) === view.threshold} onPress={() => void onPropose({ kind: "setThreshold", threshold: Number(threshold) }, () => setOpen(null))} />
      </View> : <Button kind="secondary" label={COPY.sharedVaultChangeThreshold} onPress={() => setOpen("threshold")} />) : null}
    </>
  );
}
