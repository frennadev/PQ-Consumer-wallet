import { useState } from "react";
import { Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { COPY } from "../copy";
import { createVault } from "../chain/vault";
import { seekerMwaStatus, seekerSeedVaultStatus } from "../seeker";
import { useSession } from "../state/session";
import { colors } from "../theme";
import { ErrorText, Field, PrimaryButton, Row } from "../ui/primitives";

export function Settings() {
  const session = useSession();
  const [password, setPassword] = useState("");
  const [words, setWords] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  return (
    <View style={styles.wrap}>
      <Text style={styles.title}>{COPY.settings}</Text>
      <ScrollView contentContainerStyle={{ paddingBottom: 120 }}>
        <Text style={styles.group}>NETWORK</Text>
        <Row
          icon="N"
          title="Solana network"
          subtitle={session.meta.cluster}
          onPress={() => session.changeCluster(session.meta.cluster === "mainnet-beta" ? "devnet" : "mainnet-beta")}
        />
        <Row icon="R" title="Relayer" subtitle={session.meta.relayerUrl} />

        <Text style={styles.group}>SECURITY AND POST-QUANTUM VAULT</Text>
        <Row
          icon="Q"
          title={session.wallet?.kind === "imported" ? COPY.schemeImported : COPY.schemeVault}
          subtitle={session.overview?.exists ? "Vault is on chain. Every spend needs Ed25519 and Falcon-512." : "Create the hybrid vault so spends can be sponsored."}
        />
        {session.wallet?.kind === "vault" && !session.overview?.exists ? (
          <PrimaryButton
            label={busy ? "Creating…" : COPY.createVault}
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
        <Field secureTextEntry value={password} onChangeText={setPassword} placeholder="Password to reveal words" />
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

        <Text style={styles.group}>SOLANA SEEKER</Text>
        <Row icon="M" title={COPY.seekerMwa} subtitle={`${seekerMwaStatus()} · ${COPY.seekerPending}`} />
        <Row icon="S" title={COPY.seekerSeed} subtitle={`${seekerSeedVaultStatus()} · ${COPY.seekerPending}`} />

        <Text style={styles.group}>WALLET</Text>
        <Row icon="L" title="Lock" subtitle="Wipe unlocked keys from memory" onPress={() => session.lock()} />
        <ErrorText>{error}</ErrorText>
        <Text style={styles.footer}>{COPY.versionFooter(`Android ${Platform.Version}`)}</Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground, padding: 16, paddingTop: 18 },
  title: { color: colors.text, fontSize: 22, fontWeight: "700", marginBottom: 8 },
  group: { color: colors.subtle, fontSize: 11, letterSpacing: 1.1, marginTop: 18, marginBottom: 4 },
  words: { color: colors.text, fontFamily: "monospace", marginTop: 12, lineHeight: 22 },
  footer: { color: colors.muted, textAlign: "center", marginTop: 28, lineHeight: 20 },
});
