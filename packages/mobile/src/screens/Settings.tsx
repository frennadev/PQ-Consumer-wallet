import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as LocalAuthentication from "expo-local-authentication";
import { COPY } from "../copy";
import { LOCK_CHOICES, minutesLabel } from "../lock";
import { createVault } from "../chain/vault";
import { armRecovery, closeVault, nextKeyIndex, recoveryStep, rotateVaultKeys, stageVaultKey } from "../chain/vault-admin";
import { revokeSite } from "../storage/prefs";
import { secureStore } from "../storage/secure";
import { useSession } from "../state/session";
import { colors, dockPad, radius } from "../theme";
import { ErrorText, Field, GroupCard, PrimaryButton, Row } from "../ui/primitives";
import {
  BookIcon,
  ClockIcon,
  FingerprintIcon,
  GlobeIcon,
  KeyIcon,
  LockIcon,
  NetworkIcon,
  PencilIcon,
  PhoneIcon,
  RelayIcon,
  ShieldIcon,
  TrashIcon,
} from "../ui/icons";
import { AnimatedBottomSheet } from "../ui/motion";
import { seekerMwaStatusLabel, seekerSeedVaultStatusLabel } from "../seeker";
import { captureAndroidBuild } from "../seeker/runtime";

export function Settings({ onBook }: { onBook: () => void }) {
  const session = useSession();
  const [password, setPassword] = useState("");
  const [words, setWords] = useState("");
  const [secret, setSecret] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<null | "recovery" | "key" | "rename" | "remove" | "lock" | "vault" | "mwa" | "seed">(null);
  const [name, setName] = useState(session.wallet?.name ?? "");
  const [delay, setDelay] = useState("150");
  const [note, setNote] = useState("");

  const close = () => {
    setSheet(null);
    setPassword("");
    setWords("");
    setSecret("");
    setError("");
  };

  const wallet = session.wallet;
  const next = wallet ? nextKeyIndex(wallet) : 1;
  const insets = useSafeAreaInsets();

  return (
    <View style={styles.wrap}>
      <Text style={styles.title}>{COPY.settings}</Text>
      <ScrollView contentContainerStyle={{ paddingBottom: dockPad + insets.bottom }}>
        <Text style={styles.group}>NETWORK</Text>
        <GroupCard>
          <Row
            icon={<NetworkIcon />}
            title="Solana network"
            subtitle={session.meta.cluster === "mainnet-beta" ? "Mainnet" : "Devnet"}
            onPress={() => session.changeCluster(session.meta.cluster === "mainnet-beta" ? "devnet" : "mainnet-beta")}
          />
          <Row icon={<RelayIcon />} title="Relayer" subtitle={COPY.relayerReady} last />
        </GroupCard>

        <Text style={styles.group}>SECURITY AND POST-QUANTUM VAULT</Text>
        <GroupCard>
          <Row
            icon={<ShieldIcon />}
            title={wallet?.kind === "imported" ? COPY.schemeImported : COPY.schemeVault}
            subtitle={session.overview?.exists ? "Hybrid vault is ready. Every spend uses both keys." : COPY.vaultSetupHint}
          />
          {wallet?.kind === "vault" && session.overview?.exists ? (
            <Row icon={<ShieldIcon />} title="Vault keys" subtitle={`Signing key ${wallet.signingIndex}`} onPress={() => setSheet("vault")} />
          ) : null}
          <Row icon={<KeyIcon />} title={COPY.exportWords} subtitle={COPY.securityRecoveryLede} onPress={() => setSheet("recovery")} />
          <Row icon={<KeyIcon />} title={COPY.exportKey} subtitle="Shown after you enter your password" onPress={() => setSheet("key")} />
          <Row icon={<ClockIcon />} title={COPY.autoLock} subtitle={`${COPY.autoLockLede} · ${minutesLabel(session.meta.autoLockMinutes)}`} onPress={() => setSheet("lock")} />
          <Row
            icon={<FingerprintIcon />}
            title={COPY.biometric}
            subtitle={session.meta.biometric ? "On" : COPY.biometricLede}
            last
            onPress={async () => {
              setError("");
              try {
                const hardware = await LocalAuthentication.hasHardwareAsync();
                const enrolled = hardware && (await LocalAuthentication.isEnrolledAsync());
                if (!enrolled) throw new Error("This phone has no fingerprint or face unlock. Use the password.");
                if (!session.meta.biometric) {
                  setSheet("key");
                  setError("Enter the password, then turn biometric unlock on from the private key sheet.");
                  return;
                }
                await session.setBiometric(false, password || "");
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              }
            }}
          />
        </GroupCard>
        {wallet?.kind === "vault" && !session.overview?.exists ? (
          <View style={{ marginTop: 10 }}>
            <PrimaryButton
              label={busy ? COPY.vaultCreating : COPY.createVault}
              disabled={busy}
              onPress={async () => {
                setBusy(true);
                setError("");
                try {
                  const keys = session.vaultKeys();
                  if (!keys) throw new Error("Unlock the wallet first.");
                  await createVault(keys);
                  await session.refresh();
                } catch (err) {
                  setError(err instanceof Error ? err.message : String(err));
                } finally {
                  setBusy(false);
                }
              }}
            />
          </View>
        ) : null}

        <Text style={styles.group}>SOLANA SEEKER</Text>
        <GroupCard>
          <Row
            icon={<PhoneIcon />}
            title={COPY.seekerMwa}
            subtitle={seekerMwaStatusLabel()}
            onPress={() => {
              captureAndroidBuild();
              setSheet("mwa");
            }}
          />
          <Row
            icon={<PhoneIcon />}
            title={COPY.seekerSeed}
            subtitle={seekerSeedVaultStatusLabel()}
            last
            onPress={() => {
              captureAndroidBuild();
              setSheet("seed");
            }}
          />
        </GroupCard>

        <Text style={styles.group}>WALLET</Text>
        <GroupCard>
          <Row
            icon={<ShieldIcon />}
            title={COPY.hideSpam}
            subtitle={session.meta.hideSpamTokens !== false ? COPY.hideSpamLede : "Showing every token, including dust."}
            onPress={() => session.setHideSpamTokens(!(session.meta.hideSpamTokens !== false))}
          />
          <Row icon={<PencilIcon />} title={COPY.renameWallet} subtitle={wallet?.name} onPress={() => { setName(wallet?.name ?? ""); setSheet("rename"); }} />
          <Row icon={<BookIcon />} title={COPY.addressBook} subtitle={`${session.book.length} saved`} onPress={onBook} />
          <Row icon={<GlobeIcon />} title={COPY.connectedSites} subtitle={session.sites.length ? `${session.sites.length} sites` : COPY.noSites} />
          {session.sites.map((site) => (
            <Pressable
              key={site.origin}
              onPress={async () => {
                await revokeSite(secureStore, site.origin);
                await session.reloadPrefs();
              }}
              style={styles.site}
            >
              <Text style={styles.siteText}>{site.origin.replace(/^https?:\/\//, "")}</Text>
              <Text style={styles.siteDrop}>Disconnect</Text>
            </Pressable>
          ))}
          <Row icon={<LockIcon />} title={COPY.lock} subtitle={COPY.lockLede} onPress={() => session.lock()} />
          <Row icon={<TrashIcon />} title={COPY.removeWallet} subtitle={COPY.removeWalletLede} onPress={() => setSheet("remove")} last danger />
        </GroupCard>
        <ErrorText>{sheet ? "" : error}</ErrorText>
        {note ? <Text style={styles.note}>{note}</Text> : null}
        <Text style={styles.footer}>{COPY.versionFooter("Android")}</Text>
      </ScrollView>

      <AnimatedBottomSheet visible={sheet != null} onClose={close}>
        <ScrollView style={styles.sheetScroll} contentContainerStyle={[styles.sheetBody, { paddingBottom: 8 + insets.bottom }]} keyboardShouldPersistTaps="handled">
          {sheet === "recovery" || sheet === "key" ? (
            <>
              <Text style={styles.sheetTitle}>{sheet === "recovery" ? COPY.exportWords : COPY.exportKey}</Text>
              <Field secureTextEntry value={password} onChangeText={setPassword} placeholder="Password" />
              <ErrorText>{error}</ErrorText>
              <PrimaryButton
                label={sheet === "recovery" ? "Reveal recovery words" : "Reveal private key"}
                onPress={async () => {
                  setError("");
                  try {
                    if (sheet === "recovery") setWords(await session.revealWords(password));
                    else setSecret(await session.revealPrivateKey(password));
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  }
                }}
              />
              {words ? <Text style={styles.words}>{words}</Text> : null}
              {secret ? <Text style={styles.words}>{secret}</Text> : null}
              {sheet === "key" ? (
                <PrimaryButton
                  label={session.meta.biometric ? "Turn biometric unlock off" : "Turn biometric unlock on"}
                  onPress={async () => {
                    try {
                      await session.setBiometric(!session.meta.biometric, password);
                      close();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : String(err));
                    }
                  }}
                />
              ) : null}
            </>
          ) : null}
          {sheet === "rename" ? (
            <>
              <Text style={styles.sheetTitle}>{COPY.renameWallet}</Text>
              <Field value={name} onChangeText={setName} placeholder="Wallet name" maxLength={40} />
              <ErrorText>{error}</ErrorText>
              <PrimaryButton
                label="Save name"
                onPress={async () => {
                  try {
                    if (!wallet) return;
                    await session.renameWallet(wallet.id, name);
                    close();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  }
                }}
              />
            </>
          ) : null}
          {sheet === "remove" ? (
            <>
              <Text style={styles.sheetTitle}>{COPY.removeWallet}</Text>
              <Text style={styles.sheetLede}>{COPY.removeWalletLede}</Text>
              <Field secureTextEntry value={password} onChangeText={setPassword} placeholder="Password" />
              <ErrorText>{error}</ErrorText>
              <PrimaryButton
                label="Remove"
                onPress={async () => {
                  try {
                    if (!wallet) return;
                    await session.removeWallet(wallet.id, password);
                    close();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  }
                }}
              />
            </>
          ) : null}
          {sheet === "lock" ? (
            <>
              <Text style={styles.sheetTitle}>{COPY.autoLock}</Text>
              <Text style={styles.sheetLede}>{COPY.autoLockLede}</Text>
              {LOCK_CHOICES.map((minutes) => {
                const on = session.meta.autoLockMinutes === minutes;
                return (
                  <Pressable
                    key={minutes}
                    onPress={async () => {
                      await session.setAutoLockMinutes(minutes);
                      close();
                    }}
                    style={[styles.lockRow, on && styles.lockOn]}
                  >
                    <Text style={[styles.lockText, on && styles.lockTextOn]}>{minutesLabel(minutes)}</Text>
                  </Pressable>
                );
              })}
            </>
          ) : null}
          {sheet === "mwa" ? (
            <>
              <Text style={styles.sheetTitle}>{COPY.seekerMwa}</Text>
              <Text style={styles.sheetLede}>{seekerMwaStatusLabel()}</Text>
              <Text style={styles.sheetLede}>{COPY.seekerMwaLede}</Text>
            </>
          ) : null}
          {sheet === "seed" ? (
            <>
              <Text style={styles.sheetTitle}>{COPY.seekerSeed}</Text>
              <Text style={styles.sheetLede}>{seekerSeedVaultStatusLabel()}</Text>
              <Text style={styles.sheetLede}>{COPY.seekerSeedLede}</Text>
            </>
          ) : null}
          {sheet === "vault" && wallet?.kind === "vault" ? (
            <>
              <Text style={styles.sheetTitle}>Vault keys</Text>
              <Text style={styles.sheetLede}>The new Falcon key is staged first. Both signatures then install it. The vault address does not change.</Text>
              <ErrorText>{error}</ErrorText>
              <PrimaryButton
                label="Stage new keys"
                onPress={async () => {
                  setError("");
                  try {
                    const keys = session.vaultKeys();
                    if (!keys) throw new Error("Unlock the wallet first.");
                    const wordsNow = await session.walletMnemonic();
                    const staged = await stageVaultKey(wordsNow, keys, "rotate", next);
                    await session.updateVaultRecord({ pending: { role: "rotate", index: staged.index, hash: staged.hash } });
                    setNote(`Staged key ${staged.index}.`);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  }
                }}
              />
              <View style={{ height: 8 }} />
              <PrimaryButton
                label="Rotate now"
                onPress={async () => {
                  try {
                    const keys = session.vaultKeys();
                    if (!keys || !wallet.pending) throw new Error("stage a new key first");
                    const done = await rotateVaultKeys(keys, wallet.pending);
                    await session.updateVaultRecord({ signingIndex: done.signingIndex, pending: undefined });
                    setNote("Rotated.");
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  }
                }}
              />
              <Text style={styles.sheetLede}>Stage a backup key, arm it, then start and finish after the delay.</Text>
              <TextInput value={delay} onChangeText={setDelay} keyboardType="number-pad" style={styles.delay} />
              <PrimaryButton
                label="Stage recovery key"
                onPress={async () => {
                  try {
                    const keys = session.vaultKeys();
                    if (!keys) throw new Error("Unlock the wallet first.");
                    const staged = await stageVaultKey(await session.walletMnemonic(), keys, "recover", next);
                    await session.updateVaultRecord({ pending: { role: "recover", index: staged.index, hash: staged.hash } });
                    setNote("Recovery key staged.");
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  }
                }}
              />
              <View style={{ height: 8 }} />
              <PrimaryButton
                label="Arm recovery"
                onPress={async () => {
                  try {
                    const keys = session.vaultKeys();
                    if (!keys) throw new Error("Unlock the wallet first.");
                    const armed = await armRecovery(keys, wallet.pending, Number(delay) || 0);
                    await session.updateVaultRecord({ recoveryIndex: armed.recoveryIndex, pending: undefined });
                    setNote("Recovery armed.");
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  }
                }}
              />
              <View style={{ height: 8 }} />
              <PrimaryButton
                label="Start recovery"
                onPress={async () => {
                  try {
                    const keys = session.vaultKeys();
                    if (!keys) throw new Error("Unlock the wallet first.");
                    await recoveryStep(await session.walletMnemonic(), keys, wallet.recoveryIndex, "start");
                    setNote("Recovery started.");
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  }
                }}
              />
              <View style={{ height: 8 }} />
              <PrimaryButton
                label="Finish recovery"
                onPress={async () => {
                  try {
                    const keys = session.vaultKeys();
                    if (!keys || wallet.recoveryIndex == null) throw new Error("arm recovery first");
                    const done = await recoveryStep(await session.walletMnemonic(), keys, wallet.recoveryIndex, "finish");
                    if (done.signingIndex != null) await session.updateVaultRecord({ signingIndex: done.signingIndex, recoveryIndex: undefined });
                    setNote("Recovery finished.");
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  }
                }}
              />
              <View style={{ height: 8 }} />
              <PrimaryButton
                label="Cancel recovery"
                onPress={async () => {
                  try {
                    const keys = session.vaultKeys();
                    if (!keys) throw new Error("Unlock the wallet first.");
                    await recoveryStep(await session.walletMnemonic(), keys, wallet.recoveryIndex, "cancel");
                    setNote("Recovery cancelled.");
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  }
                }}
              />
              <View style={{ height: 8 }} />
              <PrimaryButton
                label="Close vault"
                onPress={async () => {
                  try {
                    const keys = session.vaultKeys();
                    if (!keys) throw new Error("Unlock the wallet first.");
                    await closeVault(keys);
                    await session.refresh();
                    setNote("Vault closed.");
                  } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                  }
                }}
              />
            </>
          ) : null}
          <Pressable onPress={close}>
            <Text style={styles.close}>Close</Text>
          </Pressable>
        </ScrollView>
      </AnimatedBottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground, padding: 16, paddingTop: 18 },
  title: { color: colors.text, fontSize: 22, fontWeight: "700", marginBottom: 8 },
  group: { color: colors.subtle, fontSize: 11, letterSpacing: 1.1, marginTop: 18, marginBottom: 8 },
  words: { color: colors.text, fontFamily: "monospace", marginTop: 12, lineHeight: 22 },
  footer: { color: colors.muted, textAlign: "center", marginTop: 28, lineHeight: 20 },
  note: { color: colors.success, marginTop: 8 },
  site: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.line },
  siteText: { color: colors.text },
  siteDrop: { color: colors.danger, fontWeight: "700" },
  sheetScroll: { maxHeight: 520 },
  sheetBody: { paddingBottom: 8 },
  sheetTitle: { color: colors.text, fontSize: 18, fontWeight: "700", marginBottom: 6 },
  sheetLede: { color: colors.muted, fontSize: 13, marginBottom: 12, marginTop: 8 },
  close: { color: colors.focus, textAlign: "center", marginTop: 14, fontWeight: "700" },
  lockRow: { paddingVertical: 14, paddingHorizontal: 12, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, marginBottom: 8, backgroundColor: colors.raised },
  lockOn: { borderColor: colors.violetLine, backgroundColor: colors.violetSoft },
  lockText: { color: colors.text, fontWeight: "700" },
  lockTextOn: { color: colors.focus },
  delay: { height: 44, borderRadius: 8, borderWidth: 1, borderColor: colors.lineStrong, color: colors.text, paddingHorizontal: 12, marginBottom: 8 },
});
