import { useEffect, useRef, useState } from "react";
import { Animated, Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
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
import { Explore } from "./src/screens/Explore";
import { TokenDetail } from "./src/screens/TokenDetail";
import { Protect } from "./src/screens/Protect";
import { AddToken } from "./src/screens/AddToken";
import { AddressBook } from "./src/screens/AddressBook";
import { COPY } from "./src/copy";
import { colors, radius } from "./src/theme";
import { shortAddress } from "./src/amount";
import { ActivityIcon, ExploreIcon, PortfolioIcon, SettingsIcon } from "./src/ui/icons";
import { AnimatedBottomSheet, LatticeHeroBackdrop, SpringPressable } from "./src/ui/motion";
import type { TokenRow } from "./src/chain/tokens";

type Tab = "portfolio" | "activity" | "explore" | "settings";
type Sheet = "send" | "receive" | "swap" | "wallets" | "token" | "protect" | "add-token" | "book" | null;

const TABS = [
  ["portfolio", COPY.portfolio, PortfolioIcon],
  ["activity", COPY.activity, ActivityIcon],
  ["explore", COPY.explore, ExploreIcon],
  ["settings", COPY.settings, SettingsIcon],
] as const;

function NavDock({ tab, onTab }: { tab: Tab; onTab: (next: Tab) => void }) {
  const [width, setWidth] = useState(0);
  const slide = useRef(new Animated.Value(0)).current;
  const index = TABS.findIndex(([id]) => id === tab);
  const inner = Math.max(0, width - 12);
  const slot = inner / TABS.length;

  useEffect(() => {
    Animated.spring(slide, { toValue: index * slot, useNativeDriver: true, damping: 18, stiffness: 190, mass: 0.8 }).start();
  }, [index, slot, slide]);

  return (
    <View
      style={styles.nav}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
    >
      {slot > 0 ? (
        <Animated.View style={[styles.navPill, { width: slot, transform: [{ translateX: slide }] }]} />
      ) : null}
      {TABS.map(([id, label, Icon]) => (
        <SpringPressable key={id} onPress={() => onTab(id)} style={styles.navItem}>
          <Icon color={tab === id ? colors.text : colors.muted} size={18} />
          <Text style={[styles.navText, tab === id && styles.navTextOn]}>{label}</Text>
        </SpringPressable>
      ))}
    </View>
  );
}

function Shell() {
  const session = useSession();
  const [tab, setTab] = useState<Tab>("portfolio");
  const [sheet, setSheet] = useState<Sheet>(null);
  const [token, setToken] = useState<TokenRow | null>(null);
  const [sendMint, setSendMint] = useState<string | undefined>();
  const [swapPay, setSwapPay] = useState<string | undefined>();

  if (!session.ready) {
    return (
      <View style={styles.boot}>
        <LatticeHeroBackdrop height={280} />
        <Text style={styles.bootText}>Aetherbase</Text>
      </View>
    );
  }
  if (session.pendingBackup || session.locked || !session.wallet) {
    return <Onboarding />;
  }

  return (
    <SafeAreaView style={styles.safe} onTouchStart={() => session.touch()}>
      {tab === "portfolio" ? (
        <Home
          onSend={() => {
            setSendMint(undefined);
            setSheet("send");
          }}
          onReceive={() => setSheet("receive")}
          onSwap={() => {
            setSwapPay(undefined);
            setSheet("swap");
          }}
          onWallets={() => setSheet("wallets")}
          onToken={(row) => {
            setToken(row);
            setSheet("token");
          }}
          onProtect={() => setSheet("protect")}
          onAddToken={() => setSheet("add-token")}
        />
      ) : null}
      {tab === "activity" ? <Activity /> : null}
      {tab === "explore" ? <Explore /> : null}
      {tab === "settings" ? <Settings onBook={() => setSheet("book")} /> : null}

      <NavDock tab={tab} onTab={setTab} />

      <Modal visible={sheet === "send"} animationType="slide" onRequestClose={() => setSheet(null)}>
        <Send onClose={() => setSheet(null)} initialMint={sendMint} />
      </Modal>
      <Modal visible={sheet === "receive"} animationType="slide" onRequestClose={() => setSheet(null)}>
        <Receive onClose={() => setSheet(null)} />
      </Modal>
      <Modal visible={sheet === "swap"} animationType="slide" onRequestClose={() => setSheet(null)}>
        <Swap onClose={() => setSheet(null)} initialPay={swapPay} />
      </Modal>
      <Modal visible={sheet === "token" && !!token} animationType="slide" onRequestClose={() => setSheet(null)}>
        {token ? (
          <TokenDetail
            token={token}
            onClose={() => setSheet(null)}
            onSend={() => {
              setSendMint(token.mint);
              setSheet("send");
            }}
            onSwap={() => {
              setSwapPay(token.mint === "SOL" ? "SOL" : token.mint);
              setSheet("swap");
            }}
            onReceive={() => setSheet("receive")}
          />
        ) : null}
      </Modal>
      <Modal visible={sheet === "protect"} animationType="slide" onRequestClose={() => setSheet(null)}>
        <Protect onClose={() => setSheet(null)} />
      </Modal>
      <Modal visible={sheet === "add-token"} animationType="slide" onRequestClose={() => setSheet(null)}>
        <AddToken onClose={() => setSheet(null)} />
      </Modal>
      <Modal visible={sheet === "book"} animationType="slide" onRequestClose={() => setSheet(null)}>
        <AddressBook onClose={() => setSheet(null)} />
      </Modal>
      <WalletSheet visible={sheet === "wallets"} onClose={() => setSheet(null)} />
    </SafeAreaView>
  );
}

function WalletSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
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
    <AnimatedBottomSheet
      visible={visible}
      onClose={() => {
        setMode("list");
        onClose();
      }}
    >
      <Text style={styles.sheetTitle}>Wallets</Text>
      {mode === "list" ? (
        <>
          {session.meta.wallets.map((wallet) => (
            <SpringPressable
              key={wallet.id}
              onPress={async () => {
                await session.selectWallet(wallet.id);
                onClose();
              }}
              style={styles.walletRow}
            >
              <Text style={styles.walletName}>{wallet.name}</Text>
              <Text style={styles.walletAddr}>{shortAddress(wallet.address)}</Text>
            </SpringPressable>
          ))}
          <SpringPressable onPress={() => setMode("create")} style={styles.walletRow}>
            <Text style={styles.walletName}>{COPY.createWallet}</Text>
          </SpringPressable>
          <SpringPressable onPress={() => setMode("import")} style={styles.walletRow}>
            <Text style={styles.walletName}>{COPY.importWallet}</Text>
          </SpringPressable>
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
    </AnimatedBottomSheet>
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
    left: 16,
    right: 16,
    bottom: 18,
    height: 68,
    borderRadius: radius.pill,
    backgroundColor: "rgba(20,21,28,0.86)",
    borderWidth: 1,
    borderColor: "rgba(167,139,250,0.28)",
    flexDirection: "row",
    padding: 6,
    overflow: "hidden",
  },
  navPill: {
    position: "absolute",
    top: 6,
    left: 6,
    bottom: 6,
    borderRadius: radius.pill,
    backgroundColor: "rgba(139,124,255,0.18)",
    borderWidth: 1,
    borderColor: colors.violetLine,
  },
  navItem: { flex: 1, borderRadius: radius.pill, alignItems: "center", justifyContent: "center", gap: 2 },
  navText: { color: colors.muted, fontWeight: "700", fontSize: 11 },
  navTextOn: { color: colors.text },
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
