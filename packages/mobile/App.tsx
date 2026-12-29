import { useState } from "react";
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { SessionProvider, useSession } from "./src/state/session";
import { Onboarding } from "./src/screens/Onboarding";
import { Home } from "./src/screens/Home";
import { Send } from "./src/screens/Send";
import { Receive } from "./src/screens/Receive";
import { Swap } from "./src/screens/Swap";
import { Activity } from "./src/screens/Activity";
import { Settings } from "./src/screens/Settings";
import { COPY } from "./src/copy";
import { colors, radius } from "./src/theme";
import { shortAddress } from "./src/amount";
import { ActivityIcon, PortfolioIcon, SettingsIcon } from "./src/ui/icons";

type Tab = "portfolio" | "activity" | "settings";
type Sheet = "send" | "receive" | "swap" | "wallets" | null;

function Shell() {
  const session = useSession();
  const [tab, setTab] = useState<Tab>("portfolio");
  const [sheet, setSheet] = useState<Sheet>(null);

  if (!session.ready) {
    return (
      <View style={styles.boot}>
        <Text style={styles.bootText}>Aetherbase</Text>
      </View>
    );
  }
  if (session.pendingBackup || session.locked || !session.wallet) {
    return <Onboarding />;
  }

  return (
    <SafeAreaView style={styles.safe}>
      {tab === "portfolio" ? (
        <Home onSend={() => setSheet("send")} onReceive={() => setSheet("receive")} onSwap={() => setSheet("swap")} onWallets={() => setSheet("wallets")} />
      ) : null}
      {tab === "activity" ? <Activity /> : null}
      {tab === "settings" ? <Settings /> : null}

      <View style={styles.nav}>
        {([
          ["portfolio", COPY.portfolio, PortfolioIcon],
          ["activity", COPY.activity, ActivityIcon],
          ["settings", COPY.settings, SettingsIcon],
        ] as const).map(([id, label, Icon]) => (
          <Pressable key={id} onPress={() => setTab(id)} style={[styles.navItem, tab === id && styles.navOn]}>
            <Icon color={tab === id ? colors.text : colors.muted} size={18} />
            <Text style={[styles.navText, tab === id && styles.navTextOn]}>{label}</Text>
          </Pressable>
        ))}
      </View>

      <Modal visible={sheet === "send"} animationType="slide" onRequestClose={() => setSheet(null)}><Send onClose={() => setSheet(null)} /></Modal>
      <Modal visible={sheet === "receive"} animationType="slide" onRequestClose={() => setSheet(null)}><Receive onClose={() => setSheet(null)} /></Modal>
      <Modal visible={sheet === "swap"} animationType="slide" onRequestClose={() => setSheet(null)}><Swap onClose={() => setSheet(null)} /></Modal>
      <Modal visible={sheet === "wallets"} animationType="slide" transparent onRequestClose={() => setSheet(null)}>
        <WalletSheet onClose={() => setSheet(null)} />
      </Modal>
    </SafeAreaView>
  );
}

function WalletSheet({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const [mode, setMode] = useState<"list" | "create" | "import">("list");
  const [password, setPassword] = useState("");
  const [importText, setImportText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.scrim}>
      <View style={styles.sheet}>
        <Text style={styles.sheetTitle}>Wallets</Text>
        {mode === "list" ? (
          <>
            {session.meta.wallets.map((wallet) => (
              <Pressable
                key={wallet.id}
                onPress={async () => {
                  await session.selectWallet(wallet.id);
                  onClose();
                }}
                style={styles.walletRow}
              >
                <Text style={styles.walletName}>{wallet.name}</Text>
                <Text style={styles.walletAddr}>{shortAddress(wallet.address)}</Text>
              </Pressable>
            ))}
            <Pressable onPress={() => setMode("create")} style={styles.walletRow}>
              <Text style={styles.walletName}>{COPY.createWallet}</Text>
            </Pressable>
            <Pressable onPress={() => setMode("import")} style={styles.walletRow}>
              <Text style={styles.walletName}>{COPY.importWallet}</Text>
            </Pressable>
          </>
        ) : (
          <>
            {mode === "import" ? (
              <TextInput
                value={importText}
                onChangeText={setImportText}
                placeholder="Recovery words or private key"
                placeholderTextColor={colors.muted}
                autoCapitalize="none"
                multiline
                style={styles.input}
              />
            ) : null}
            <TextInput
              value={password}
              onChangeText={setPassword}
              placeholder="Password"
              placeholderTextColor={colors.muted}
              secureTextEntry
              style={styles.input}
            />
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <Pressable
              disabled={busy}
              onPress={() =>
                run(async () => {
                  if (mode === "create") await session.addWallet(password);
                  else await session.importWallet(password, importText);
                })
              }
            >
              <Text style={styles.close}>{busy ? "Working…" : mode === "create" ? COPY.createWallet : COPY.importWallet}</Text>
            </Pressable>
          </>
        )}
        <Pressable onPress={onClose}><Text style={styles.close}>Close</Text></Pressable>
      </View>
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <SessionProvider>
        <Shell />
      </SessionProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.ground },
  boot: { flex: 1, backgroundColor: colors.ground, alignItems: "center", justifyContent: "center" },
  bootText: { color: colors.text, fontSize: 22, fontWeight: "700" },
  nav: {
    position: "absolute",
    left: 24,
    right: 24,
    bottom: 18,
    height: 64,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    flexDirection: "row",
    padding: 6,
  },
  navItem: { flex: 1, borderRadius: radius.md, alignItems: "center", justifyContent: "center", gap: 2 },
  navOn: { backgroundColor: colors.raised },
  navText: { color: colors.muted, fontWeight: "700", fontSize: 11 },
  navTextOn: { color: colors.text },
  scrim: { flex: 1, backgroundColor: colors.trayScrim, justifyContent: "flex-end" },
  sheet: { backgroundColor: colors.surface, padding: 18, borderTopLeftRadius: 16, borderTopRightRadius: 16 },
  sheetTitle: { color: colors.text, fontSize: 18, fontWeight: "700", marginBottom: 10 },
  walletRow: { paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.line },
  walletName: { color: colors.text, fontWeight: "700" },
  walletAddr: { color: colors.muted, fontFamily: "monospace", marginTop: 2 },
  close: { color: colors.focus, textAlign: "center", marginTop: 14, fontWeight: "700" },
  input: {
    height: 48,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    color: colors.text,
    paddingHorizontal: 12,
    marginBottom: 10,
  },
  error: { color: colors.danger, marginBottom: 8 },
});
