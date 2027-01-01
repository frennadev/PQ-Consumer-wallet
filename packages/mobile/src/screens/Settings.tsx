import { useEffect, useState } from "react";
import { View } from "react-native";
import * as LocalAuthentication from "expo-local-authentication";
import { armRecovery, closeVault, nextKeyIndex, recoveryStep, rotateVaultKeys, stageVaultKey } from "../chain/vault-admin";
import {
  enableSharedVault,
  falconInviteFingerprint,
  listSharedProposals,
  prepareSharedProposalStep,
  type SharedVaultSnapshot,
} from "../chain/shared-vault";
import { NETWORKS, infoOf, listOut } from "../chain/networks";
import { COPY } from "../copy";
import { LOCK_CHOICES, minutesLabel } from "../lock";
import { usePreventScreenCapture as useNoScreenshots } from "expo-screen-capture";
import { useSession } from "../state/session";
import { revokeSite } from "../storage/prefs";
import { secureStore } from "../storage/secure";
import { colors, radius } from "../theme";
import { haptic } from "../ui/haptics";
import { Icon } from "../ui/icons";
import { Rise } from "../ui/motion";
import { Sheet, SheetScroll, useSheetLock } from "../ui/overlay";
import { Button, Chip, Field, Notice, PasswordField, Row, Section, Toggle } from "../ui/primitives";
import { SiteMark } from "../ui/SiteMark";
import { SlideToSign } from "../ui/SlideToSign";
import { T } from "../ui/text";
import { useCopySecret, useToast } from "../ui/toast";
import { AddressBook } from "./AddressBook";

type Panel = "words" | "key" | "finger" | "rename" | "remove" | "lock" | "vault" | "sites" | "book" | "network";
const TITLES: Record<Panel, string> = {
  words: COPY.exportWords, key: COPY.exportKey, finger: "Fingerprint unlock", rename: "Rename wallet", remove: "Remove wallet", lock: COPY.autoLock,
  vault: "Vault keys", sites: COPY.connectedSites, book: COPY.addressBook, network: "Network",
};
const boxed = { backgroundColor: colors.raised, borderRadius: radius.lg, paddingHorizontal: 16 } as const;

export function Settings({ onSetup, onStarknet }: { onSetup: () => void; onStarknet: () => void }) {
  const session = useSession();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [note, setNote] = useState("");
  const { wallet, meta } = session;
  const vault = wallet?.kind === "vault";
  const stage = session.sides.starknet.stage;
  const hideSpam = meta.hideSpamTokens !== false;
  const close = () => setPanel(null);

  const finger = async () => {
    setNote("");
    if (!meta.biometric) {
      const ok = (await LocalAuthentication.hasHardwareAsync()) && (await LocalAuthentication.isEnrolledAsync());
      if (!ok) { setNote("Add a fingerprint or face in your phone's settings first."); return; }
    }
    setPanel("finger");
  };

  return (
    <View style={{ flex: 1 }}>
      <SheetScroll style={{ flex: 1 }} contentContainerStyle={{ gap: 26, paddingBottom: 20 }}>
        <Rise><Section title="Safety"><View style={boxed}>
          {vault && session.overview ? <Row icon={session.overview.exists ? "shieldCheck" : "shield"} title={session.overview.exists ? "Vault keys" : "Turn on quantum protection"} sub={session.overview.exists ? "Change or back up your keys" : "Two keys instead of one"} onPress={session.overview.exists ? () => setPanel("vault") : onSetup} /> : null}
          {stage && stage !== "blocked" ? <Row icon={stage === "safe" ? "shieldCheck" : "shield"} title="Starknet" sub={stage === "safe" ? "Needs both keys" : stage === "off" ? "Not switched on yet" : "Turn on quantum protection"} chevron={stage !== "safe"} onPress={stage === "safe" ? undefined : onStarknet} /> : null}
          <Row icon="fingerprint" title="Fingerprint unlock" right={<Toggle on={meta.biometric} />} onPress={() => void finger()} />
          <Row icon="clock" title={COPY.autoLock} sub={`After ${minutesLabel(meta.autoLockMinutes)}`} onPress={() => setPanel("lock")} />
          <Row icon="book" title={COPY.exportWords} onPress={() => setPanel("words")} />
          <Row icon="key" title={COPY.exportKey} sub={vault ? "For Solana only" : undefined} onPress={() => setPanel("key")} last />
        </View>{note ? <View style={{ marginTop: 10 }}><Notice tone="warning">{note}</Notice></View> : null}</Section></Rise>
        <Rise index={1}><Section title="Wallet"><View style={boxed}>
          <Row icon="pencil" title="Name" sub={wallet?.name} onPress={() => setPanel("rename")} />
          <Row icon="wallet" title={COPY.addressBook} sub={session.book.length ? `${session.book.length} saved` : undefined} onPress={() => setPanel("book")} />
          <Row icon="plug" title={COPY.connectedSites} sub={session.sites.length ? `${session.sites.length} connected` : undefined} onPress={() => setPanel("sites")} />
          <Row icon="filter" title="Hide spam coins" right={<Toggle on={hideSpam} />} onPress={() => void session.setHideSpamTokens(!hideSpam)} last />
        </View></Section></Rise>
        <Rise index={2}><Section title="Network"><View style={boxed}>
          <Row icon="globe" title="Network" sub={meta.cluster === "mainnet-beta" ? listOut(session.networks.map((id) => infoOf(id).label)) : "Solana test network"} onPress={() => setPanel("network")} last={meta.cluster !== "devnet"} />
          {meta.cluster === "devnet" ? <Row icon="shield" title="Extra-strong signatures (test network)" sub="Off unless you turn this on. New vaults can use a second signature style." right={<Toggle on={meta.mldsaHybridVaults === true} />} onPress={() => void session.setMldsaHybridVaults(!(meta.mldsaHybridVaults === true))} last /> : null}
        </View></Section></Rise>
        <Rise index={3} style={{ gap: 10 }}>
          <Button kind="secondary" icon="lock" label="Lock now" onPress={() => session.lock()} />
          <Button kind="danger" icon="trash" label={COPY.removeWallet} onPress={() => setPanel("remove")} />
          <T v="small" center c={colors.subtle} style={{ marginTop: 10 }}>{COPY.versionFooter("Android")}</T>
        </Rise>
      </SheetScroll>

      <Sheet visible={!!panel} onClose={close} title={panel ? TITLES[panel] : ""} full={panel === "book" || panel === "vault"}>
        {panel === "book" ? <AddressBook /> : null}
        {panel === "vault" ? <VaultKeys /> : null}
        {panel === "words" || panel === "key" ? <Secret kind={panel} /> : null}
        {panel === "finger" ? <Ask label={meta.biometric ? "Turn off" : "Turn on"} run={(pass) => session.setBiometric(!meta.biometric, pass)} onDone={close} /> : null}
        {panel === "remove" ? <Ask danger label={COPY.removeWallet} lede={`${wallet?.name} leaves this phone. You need its recovery words or key to get it back.`} run={async (pass) => { if (wallet) await session.removeWallet(wallet.id, pass); }} onDone={close} /> : null}
        {panel === "rename" ? <Rename onDone={close} /> : null}
        {panel === "lock" ? LOCK_CHOICES.map((minutes, i) => <Row key={minutes} title={minutesLabel(minutes)} last={i === LOCK_CHOICES.length - 1} right={meta.autoLockMinutes === minutes ? <Icon name="check" size={20} weight={2.6} color={colors.text} /> : <View />} onPress={() => { void session.setAutoLockMinutes(minutes); close(); }} />) : null}
        {panel === "network" ? <View>{([["mainnet-beta", "Real networks", vault ? listOut(NETWORKS.map((row) => row.label)) : "Solana"], ["devnet", "Solana test network", "Practice coins with no value"]] as const).map(([id, title, sub], i) => <Row key={id} title={title} sub={sub} last={i === 1} right={meta.cluster === id ? <Icon name="check" size={20} weight={2.6} color={colors.text} /> : <View />} onPress={() => { if (meta.cluster !== id) void session.changeCluster(id); close(); }} />)}<T v="small" style={{ marginTop: 14 }}>{COPY.relayerReady}</T></View> : null}
        {panel === "sites" ? (session.sites.length ? session.sites.map((site, i) => <Row key={site.origin} lead={<SiteMark url={site.origin} name={site.origin.replace(/^https?:\/\//, "")} size={44} />} title={site.origin.replace(/^https?:\/\//, "")} last={i === session.sites.length - 1} right={<Chip label={COPY.disconnect} onPress={() => void revokeSite(secureStore, site.origin).then(session.reloadPrefs)} />} />) : <T v="body" center style={{ paddingVertical: 26 }}>{COPY.noSites}</T>) : null}
      </Sheet>
    </View>
  );
}

function Ask({ label, lede, danger, run, onDone }: { label: string; lede?: string; danger?: boolean; run: (password: string) => Promise<void>; onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    setError("");
    try { await run(password); haptic.confirm(); onDone(); } catch (err) { haptic.reject(); setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); }
  };
  return (
    <View style={{ gap: 12 }}>
      {lede ? <T v="body">{lede}</T> : null}
      <PasswordField autoFocus value={password} onChangeText={(text) => { setPassword(text); setError(""); }} placeholder="Your password" onSubmitEditing={() => { if (password) void go(); }} />
      <Notice>{error}</Notice>
      <Button kind={danger ? "danger" : "primary"} label={label} busy={busy} disabled={!password} onPress={() => void go()} />
    </View>
  );
}

function Secret({ kind }: { kind: "words" | "key" }) {
  useNoScreenshots(`secret-${kind}`);
  const session = useSession();
  const copy = useCopySecret();
  const [shown, setShown] = useState("");
  if (!shown) {
    return <Ask label="Show it" lede={kind === "words" ? "Anyone who sees these words can take your money. Check nobody is watching." : "Anyone who sees this key can take your money. Check nobody is watching."} run={async (pass) => setShown(kind === "words" ? await session.revealWords(pass) : await session.revealPrivateKey(pass))} onDone={() => undefined} />;
  }
  return (
    <View style={{ gap: 12 }}>
      {kind === "words" ? (
        <SheetScroll style={{ maxHeight: 440 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {shown.split(" ").map((word, i) => <View key={i} style={{ width: "31%", flexGrow: 1, flexDirection: "row", gap: 8, alignItems: "center", height: 44, paddingHorizontal: 10, borderRadius: 10, backgroundColor: colors.raised }}><T v="small" c={colors.subtle} maxFontSizeMultiplier={1}>{i + 1}</T><T v="mono" c={colors.text} maxFontSizeMultiplier={1.1} numberOfLines={1}>{word}</T></View>)}
          </View>
        </SheetScroll>
      ) : <T v="mono" c={colors.text} style={{ backgroundColor: colors.raised, borderRadius: radius.md, overflow: "hidden", padding: 18, lineHeight: 24 }}>{shown}</T>}
      <Button kind="secondary" icon="copy" label="Copy" onPress={() => copy(shown)} />
    </View>
  );
}

function Rename({ onDone }: { onDone: () => void }) {
  const session = useSession();
  const [name, setName] = useState(session.wallet?.name ?? "");
  return (
    <View style={{ gap: 12 }}>
      <Field autoFocus value={name} onChangeText={setName} placeholder="Wallet name" maxLength={40} />
      <Button label="Save" disabled={!name.trim()} onPress={() => { if (session.wallet) void session.renameWallet(session.wallet.id, name).then(onDone); }} />
    </View>
  );
}

const DELAYS = [{ slots: 150, label: "1 minute" }, { slots: 9_000, label: "1 hour" }, { slots: 216_000, label: "1 day" }];

type InviteRow = { key: number; ed: string; hash: string };

function SharedVaultPanel({ busy, setBusy, setError, toast }: {
  busy: string;
  setBusy: (v: string) => void;
  setError: (v: string) => void;
  toast: (msg: string) => void;
}) {
  const session = useSession();
  const [state, setState] = useState<SharedVaultSnapshot | null>(null);
  const [wizard, setWizard] = useState<0 | 1 | 2 | 3>(0);
  const [rows, setRows] = useState<InviteRow[]>([{ key: 1, ed: "", hash: "" }]);
  const [threshold, setThreshold] = useState("2");
  const [myHash, setMyHash] = useState("");
  const nextKey = () => rows.reduce((n, r) => Math.max(n, r.key), 0) + 1;
  const refresh = () => {
    const keys = session.vaultKeys();
    if (!keys) return;
    void listSharedProposals(keys).then(setState).catch((err) => setError(err instanceof Error ? err.message : String(err)));
  };
  const validInvites = () => rows.filter((r) => r.ed.trim() && r.hash.trim().length === 64);
  const memberCount = () => 1 + validInvites().length;
  const runShared = (tag: string, said: string, fn: () => Promise<void>) => {
    setBusy(tag);
    setError("");
    void fn()
      .then(() => { toast(said); refresh(); })
      .catch((err) => { haptic.reject(); setError(err instanceof Error ? err.message : String(err)); })
      .finally(() => setBusy(""));
  };
  const off = (tag: string) => !!busy && busy !== tag;
  useEffect(() => { refresh(); }, [session.wallet?.id]);

  return (
  <>
    {state?.recoveryPending ? (
      <Notice>{COPY.sharedVaultRecoveryWarning}{state.recoveryReadySlot ? ` (slot ${state.recoveryReadySlot})` : ""}</Notice>
    ) : null}
    {!state?.shared && (wizard === 0 ? (
      <Button kind="secondary" label={COPY.sharedVaultSetup} disabled={!!busy} onPress={() => setWizard(1)} />
    ) : wizard === 1 ? (
      <>
        <T v="body">{COPY.sharedVaultMembersLede}</T>
        {rows.map((row, i) => (
          <View key={row.key} style={{ gap: 10, marginTop: 8 }}>
            <T v="label">{COPY.sharedVaultMemberLabel} {i + 1}</T>
            <Field label={COPY.sharedVaultEdLabel} value={row.ed} onChangeText={(ed) => setRows((all) => all.map((r) => r.key === row.key ? { ...r, ed } : r))} autoCapitalize="none" autoCorrect={false} />
            <Field label={COPY.sharedVaultHashLabel} value={row.hash} onChangeText={(hash) => setRows((all) => all.map((r) => r.key === row.key ? { ...r, hash } : r))} autoCapitalize="none" autoCorrect={false} mono />
            {rows.length > 1 ? <Button kind="ghost" label={COPY.sharedVaultRemoveMember} disabled={!!busy} onPress={() => setRows((all) => all.filter((r) => r.key !== row.key))} /> : null}
          </View>
        ))}
        {rows.length < 4 ? <Button kind="ghost" label={COPY.sharedVaultAddMember} disabled={!!busy} onPress={() => setRows((all) => [...all, { key: nextKey(), ed: "", hash: "" }])} /> : null}
        <Button kind="ghost" label={COPY.sharedVaultUseMyFingerprint} disabled={!!busy} onPress={() => {
          const keys = session.vaultKeys();
          if (!keys) return;
          void falconInviteFingerprint(keys).then((hash) => {
            setMyHash(hash);
            setRows((all) => all.map((r, i) => i === 0 ? { ...r, hash } : r));
          }).catch((err) => setError(err instanceof Error ? err.message : String(err)));
        }} />
        {myHash ? <T v="caption">{COPY.sharedVaultInviteHash}: {myHash}</T> : null}
        <Button label="Next" disabled={!!busy} onPress={() => {
          const filled = rows.filter((r) => r.ed.trim() || r.hash.trim());
          for (const row of filled) {
            if (!row.ed.trim() || row.hash.trim().length !== 64) {
              setError("Each member needs an address and a 64-character fingerprint.");
              return;
            }
          }
          setError("");
          const count = 1 + filled.filter((r) => r.ed.trim()).length;
          setThreshold(String(Math.min(Math.max(1, Number(threshold) || 2), count)));
          setWizard(2);
        }} />
        <Button kind="ghost" label={COPY.cancel} disabled={!!busy} onPress={() => setWizard(0)} />
      </>
    ) : wizard === 2 ? (
      <>
        <T v="body">{COPY.sharedVaultThresholdLede}</T>
        <Field label={COPY.sharedVaultThresholdTitle} value={threshold} onChangeText={setThreshold} inputMode="numeric" keyboardType="number-pad" />
        <T v="caption">Between 1 and {memberCount()}.</T>
        <Button label="Next" disabled={!!busy} onPress={() => {
          const thr = Number(threshold);
          const max = memberCount();
          if (!Number.isFinite(thr) || thr < 1 || thr > max) {
            setError(`Pick a number from 1 to ${max}.`);
            return;
          }
          setWizard(3);
        }} />
        <Button kind="ghost" label="Back" disabled={!!busy} onPress={() => setWizard(1)} />
      </>
    ) : (
      <>
        <T v="body">{COPY.sharedVaultReviewLede}</T>
        <T v="caption">{COPY.sharedVaultReviewOwner}</T>
        {validInvites().map((row, i) => <T key={row.key} v="caption">{COPY.sharedVaultMemberLabel} {i + 1}: {row.ed.trim()}</T>)}
        <T v="caption">{COPY.sharedVaultReviewThreshold}: {threshold} of {memberCount()}</T>
        <T v="caption">{COPY.sharedVaultReviewNote}</T>
        <SlideToSign
          label={COPY.sharedVaultCreate}
          busyLabel="Creating"
          busy={busy === "shared-create"}
          onSign={() => {
            const keys = session.vaultKeys();
            if (!keys) { setError("Unlock the wallet first."); return Promise.resolve(false); }
            return new Promise<boolean>((resolve) => {
              setBusy("shared-create");
              setError("");
              void enableSharedVault(keys, Number(threshold), validInvites().map((r) => ({ ed: r.ed.trim(), falconHash: r.hash.trim() })))
                .then(() => { toast("Shared vault created"); setWizard(0); refresh(); resolve(true); })
                .catch((err) => { haptic.reject(); setError(err instanceof Error ? err.message : String(err)); resolve(false); })
                .finally(() => setBusy(""));
            });
          }}
        />
        <Button kind="ghost" label="Back" disabled={!!busy} onPress={() => setWizard(2)} />
      </>
    ))}
    <Button kind="ghost" label={COPY.sharedVaultRefresh} disabled={!!busy} onPress={refresh} />
    {state ? (
      <>
        <T v="label">{COPY.sharedVaultProposalsTitle}</T>
        {state.proposals.length === 0 ? <T v="body">{COPY.sharedVaultNoProposals}</T> : state.proposals.map((p) => (
          <View key={p.id} style={{ gap: 8, marginTop: 6 }}>
            {p.lines.map((line) => <T key={line.label} v="caption">{line.label}: {line.value}</T>)}
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <Button kind="secondary" label={COPY.sharedVaultApprove} busy={busy === `approve-${p.id}`} disabled={off(`approve-${p.id}`)} onPress={() => {
                const keys = session.vaultKeys();
                if (!keys) return;
                runShared(`approve-${p.id}`, "Proposal approved", () => prepareSharedProposalStep(keys, { kind: "approve", proposalId: p.id }).then(() => {}));
              }} />
              <Button kind="ghost" label={COPY.sharedVaultCancel} busy={busy === `cancel-${p.id}`} disabled={off(`cancel-${p.id}`)} onPress={() => {
                const keys = session.vaultKeys();
                if (!keys) return;
                runShared(`cancel-${p.id}`, "Proposal cancelled", () => prepareSharedProposalStep(keys, { kind: "cancel", proposalId: p.id }).then(() => {}));
              }} />
            </View>
          </View>
        ))}
      </>
    ) : null}
  </>
  );
}

/** Two jobs, change keys and backup key. Each shows only the step that can be done now. */
function VaultKeys() {
  const session = useSession();
  const toast = useToast();
  const wallet = session.wallet;
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [slots, setSlots] = useState(DELAYS[2]!.slots);
  const [closing, setClosing] = useState(false);
  useSheetLock(!!busy);
  if (!wallet) return null;
  const { pending, recoveryIndex } = wallet;
  const run = async (tag: string, said: string, fn: (keys: NonNullable<ReturnType<typeof session.vaultKeys>>) => Promise<unknown>) => {
    setBusy(tag);
    setError("");
    try {
      const keys = session.vaultKeys();
      if (!keys) throw new Error("Unlock the wallet first.");
      await new Promise((resolve) => setTimeout(resolve, 60));
      await fn(keys);
      toast(said);
      return true;
    } catch (err) {
      haptic.reject();
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy("");
    }
  };
  const stage = (role: "rotate" | "recover") => run(`stage-${role}`, "New key ready", async (keys) => {
    const staged = await stageVaultKey(await session.walletMnemonic(), keys, role, nextKeyIndex(wallet));
    await session.updateVaultRecord({ pending: { role, index: staged.index, hash: staged.hash } });
  });
  const step = (kind: "start" | "finish" | "cancel", said: string) => run(kind, said, async (keys) => {
    const done = await recoveryStep(await session.walletMnemonic(), keys, recoveryIndex, kind);
    if (kind === "finish" && done.signingIndex != null) await session.updateVaultRecord({ signingIndex: done.signingIndex, recoveryIndex: undefined });
  });
  const off = (tag: string) => !!busy && busy !== tag;

  return (
    <>
      <SheetScroll style={{ flex: 1 }} contentContainerStyle={{ gap: 14, paddingBottom: 20 }}>
        <Notice>{error}</Notice>
        <View style={{ ...boxed, padding: 20, gap: 14 }}>
          <T v="headline">Change your keys</T>
          <T v="body">{pending?.role === "rotate" ? "The new key is ready. Switch to it now." : "Get a fresh key. Your address stays the same."}</T>
          {pending?.role === "rotate"
            ? <Button label="Switch to the new key" busy={busy === "rotate"} disabled={off("rotate")} onPress={() => void run("rotate", "Keys changed", async (keys) => { const done = await rotateVaultKeys(keys, pending); await session.updateVaultRecord({ signingIndex: done.signingIndex, pending: undefined }); })} />
            : <Button label="Prepare a new key" busy={busy === "stage-rotate"} disabled={off("stage-rotate")} onPress={() => void stage("rotate")} />}
        </View>
        <View style={{ ...boxed, padding: 20, gap: 14 }}>
          <T v="headline">{COPY.sharedVaultTitle}</T>
          <T v="body">{COPY.sharedVaultLede}</T>
          <SharedVaultPanel busy={busy} setBusy={setBusy} setError={setError} toast={toast} />
        </View>
        <View style={{ ...boxed, padding: 20, gap: 14 }}>
          <T v="headline">Backup key</T>
          {recoveryIndex != null ? (
            <>
              <T v="body">Your backup key is on. If your main key is lost, start recovery, wait, then finish.</T>
              <Button kind="secondary" label="Start recovery" busy={busy === "start"} disabled={off("start")} onPress={() => void step("start", "Recovery started")} />
              <Button kind="secondary" label="Finish recovery" busy={busy === "finish"} disabled={off("finish")} onPress={() => void step("finish", "Recovery finished")} />
              <Button kind="ghost" label="Cancel recovery" busy={busy === "cancel"} disabled={off("cancel")} onPress={() => void step("cancel", "Recovery cancelled")} />
            </>
          ) : pending?.role === "recover" ? (
            <>
              <T v="body">How long must a recovery wait? You can cancel it during that time.</T>
              <View style={{ flexDirection: "row", gap: 8 }}>{DELAYS.map((row) => <Chip key={row.slots} label={row.label} on={slots === row.slots} style={{ flex: 1, height: 48, paddingHorizontal: 4 }} onPress={() => setSlots(row.slots)} />)}</View>
              <Button label="Turn on the backup key" busy={busy === "arm"} disabled={off("arm")} onPress={() => void run("arm", "Backup key on", async (keys) => { const armed = await armRecovery(keys, pending, slots); await session.updateVaultRecord({ recoveryIndex: armed.recoveryIndex, pending: undefined }); })} />
            </>
          ) : (
            <>
              <T v="body">A spare key that can take over if the main one is lost.</T>
              <Button kind="secondary" label="Prepare a backup key" busy={busy === "stage-recover"} disabled={off("stage-recover")} onPress={() => void stage("recover")} />
            </>
          )}
        </View>
        <Button kind="danger" label="Close the vault" disabled={!!busy} onPress={() => setClosing(true)} />
      </SheetScroll>
      <Sheet visible={closing} onClose={() => setClosing(false)} title="Close the vault?" locked={busy === "close"}>
        <T v="body" center style={{ marginBottom: 18 }}>This turns quantum protection off for this wallet.</T>
        <Notice>{error}</Notice>
        <View style={{ marginTop: 14 }}><SlideToSign label="Slide to close" busyLabel="Closing" busy={busy === "close"} onSign={() => void run("close", "Vault closed", async (keys) => { await closeVault(keys); void session.refresh(); }).then((ok) => { if (ok) setClosing(false); })} /></View>
      </Sheet>
    </>
  );
}
