import { useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { COPY } from "../copy";
import { createVault } from "../chain/vault";
import { useSession } from "../state/session";
import { colors, radius } from "../theme";
import { ErrorText, Field, PrimaryButton, Row } from "../ui/primitives";
import { KeyIcon, LockIcon, NetworkIcon, PhoneIcon, RelayIcon, ShieldIcon } from "../ui/icons";

export function Settings() {
  const session = useSession();
  const [password, setPassword] = useState("");
  const [words, setWords] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [recovery, setRecovery] = useState(false);

  const closeRecovery = () => {
    setRecovery(false);
    setPassword("");
    setWords("");
    setError("");
  };

  return (
    <View style={styles.wrap}>
      <Text style={styles.title}>{COPY.settings}</Text>
      <ScrollView contentContainerStyle={{ paddingBottom: 120 }}>
        <Text style={styles.group}>NETWORK</Text>
        <Row
          icon={<NetworkIcon />}
          title="Solana network"
          subtitle={session.meta.cluster === "mainnet-beta" ? "Mainnet" : "Devnet"}
          onPress={() => session.changeCluster(session.meta.cluster === "mainnet-beta" ? "devnet" : "mainnet-beta")}
        />
        <Row icon={<RelayIcon />} title="Relayer" subtitle={COPY.relayerReady} />

        <Text style={styles.group}>SECURITY AND POST-QUANTUM VAULT</Text>
        <Row
          icon={<ShieldIcon />}
          title={session.wallet?.kind === "imported" ? COPY.schemeImported : COPY.schemeVault}
          subtitle={session.overview?.exists ? "Hybrid vault is ready. Every spend uses both keys." : COPY.vaultSetupHint}
        />
        {session.wallet?.kind === "vault" && !session.overview?.exists ? (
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
        ) : null}
        <Row icon={<KeyIcon />} title={COPY.securityRecovery} subtitle={COPY.securityRecoveryLede} onPress={() => setRecovery(true)} />

        <Text style={styles.group}>SOLANA SEEKER</Text>
        <Row icon={<PhoneIcon />} title={COPY.seekerMwa} subtitle={COPY.seekerPending} />
        <Row icon={<PhoneIcon />} title={COPY.seekerSeed} subtitle={COPY.seekerPending} />

        <Text style={styles.group}>WALLET</Text>
        <Row icon={<LockIcon />} title="Lock" subtitle="Wipe unlocked keys from memory" onPress={() => session.lock()} />
        <ErrorText>{recovery ? "" : error}</ErrorText>
        <Text style={styles.footer}>{COPY.versionFooter("Android")}</Text>
      </ScrollView>

      <Modal visible={recovery} animationType="slide" transparent onRequestClose={closeRecovery}>
        <View style={styles.scrim}>
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle}>{COPY.securityRecovery}</Text>
            <Text style={styles.sheetLede}>{COPY.securityRecoveryLede}</Text>
            <Field secureTextEntry value={password} onChangeText={setPassword} placeholder="Password" />
            <ErrorText>{error}</ErrorText>
            <PrimaryButton
              label="Reveal recovery words"
              onPress={async () => {
                setError("");
                try {
                  setWords(await session.revealWords(password));
                } catch (err) {
                  setError(err instanceof Error ? err.message : String(err));
                }
              }}
            />
            {words ? <Text style={styles.words}>{words}</Text> : null}
            <Pressable onPress={closeRecovery}>
              <Text style={styles.close}>Close</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground, padding: 16, paddingTop: 18 },
  title: { color: colors.text, fontSize: 22, fontWeight: "700", marginBottom: 8 },
  group: { color: colors.subtle, fontSize: 11, letterSpacing: 1.1, marginTop: 18, marginBottom: 4 },
  words: { color: colors.text, fontFamily: "monospace", marginTop: 12, lineHeight: 22 },
  footer: { color: colors.muted, textAlign: "center", marginTop: 28, lineHeight: 20 },
  scrim: { flex: 1, backgroundColor: colors.trayScrim, justifyContent: "flex-end" },
  sheet: { backgroundColor: colors.surface, padding: 18, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl },
  sheetTitle: { color: colors.text, fontSize: 18, fontWeight: "700", marginBottom: 6 },
  sheetLede: { color: colors.muted, fontSize: 13, marginBottom: 12 },
  close: { color: colors.focus, textAlign: "center", marginTop: 14, fontWeight: "700" },
});
