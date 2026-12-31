import { useCallback, useEffect, useMemo, useState } from "react";
import { Linking, View } from "react-native";
import { useFonts } from "expo-font";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { FadeIn, useSharedValue } from "react-native-reanimated";
import { moves } from "./src/ui/motion";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { ChainActivity } from "../extension/src/shared/solana-history";
import { WSOL } from "../extension/src/shared/solana-net";
import { AETHER_MINT } from "../relayer/src/tiers";
import { marketRowToToken, type MarketToken } from "./src/chain/market";
import type { TokenRow } from "./src/chain/tokens";
import { COPY } from "./src/copy";
import { Activity, ActivityDetail } from "./src/screens/Activity";
import { AddToken } from "./src/screens/AddToken";
import { Explore } from "./src/screens/Explore";
import { Home } from "./src/screens/Home";
import { Market } from "./src/screens/Market";
import { Onboarding } from "./src/screens/Onboarding";
import { Protect } from "./src/screens/Protect";
import { Receive } from "./src/screens/Receive";
import { Search } from "./src/screens/Search";
import { Send } from "./src/screens/Send";
import { Settings } from "./src/screens/Settings";
import { Swap } from "./src/screens/Swap";
import { Bridge } from "./src/screens/Bridge";
import { XLayerHome, XLayerReceive, XLayerSend, XLayerSwap } from "./src/screens/XLayer";
import { TokenDetail } from "./src/screens/TokenDetail";
import { Wallets } from "./src/screens/Wallets";
import { approveMwaRequest, handleMwaDeepLink, peekMwaRequest, rejectMwaRequest, subscribeMwa } from "./src/seeker";
import { captureAndroidBuild } from "./src/seeker/runtime";
import { SessionProvider, useSession } from "./src/state/session";
import { colors } from "./src/theme";
import { Dock, OrbMenu, type DockTab } from "./src/ui/Dock";
import { Art } from "./src/ui/glass";
import { OverlayRoot, Reveal, Sheet, useBack } from "./src/ui/overlay";
import { Pager } from "./src/ui/Pager";
import { Button } from "./src/ui/primitives";
import { Scanner } from "./src/ui/Scanner";
import { T } from "./src/ui/text";
import { ToastRoot } from "./src/ui/toast";
import { VaultSetup } from "./src/ui/VaultSetup";

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

type Tab = "home" | "market" | "explore" | "activity";
const TABS: DockTab<Tab>[] = [
  { id: "home", label: "Home", icon: "home" },
  { id: "market", label: COPY.market, icon: "market" },
  { id: "explore", label: COPY.explore, icon: "explore" },
  { id: "activity", label: COPY.activity, icon: "activity" },
];

/** Every sheet that can be open, with what it was opened with. They stack, so closing one returns to the last. */
interface Open {
  send?: { mint?: string; to?: string };
  receive?: true;
  swap?: { pay?: string; receive?: string };
  bridge?: true;
  wallets?: { start?: "create" };
  token?: TokenRow & { logo?: string; price?: number | null; change?: number | null };
  protect?: true;
  setup?: true;
  addToken?: true;
  settings?: true;
  scan?: true;
  activity?: ChainActivity;
  xlayer?: true;
  xlayerSend?: true;
  xlayerReceive?: true;
  xlayerSwap?: true;
}

function Main() {
  const session = useSession();
  const [tab, setTab] = useState<Tab>("home");
  const at = useSharedValue(0);
  const [on, setOn] = useState<Open>({});
  const [orb, setOrb] = useState(false);
  const [search, setSearch] = useState(false);
  const [origin, setOrigin] = useState({ x: 0, y: 0 });
  const [browsing, setBrowsing] = useState(false);
  const [site, setSite] = useState<{ url: string; title?: string; n: number }>();
  const spread = useSharedValue(0);

  const open = useCallback(<K extends keyof Open>(key: K, value: Open[K]) => setOn((cur) => ({ ...cur, [key]: value })), []);
  const shut = useCallback((...keys: (keyof Open)[]) => setOn((cur) => { const next = { ...cur }; keys.forEach((key) => delete next[key]); return next; }), []);
  const go = setTab;
  // System back on another tab returns home before it leaves the app. The browser takes back presses itself.
  useBack(tab !== "home" && !browsing, () => setTab("home"));

  const needsVault = session.wallet?.kind === "vault" && session.overview != null && !session.overview.exists;
  const send = (value: NonNullable<Open["send"]> = {}) => open(needsVault ? "setup" : "send", (needsVault ? true : value) as never);
  const swap = (value: NonNullable<Open["swap"]> = {}) => open(needsVault ? "setup" : "swap", (needsVault ? true : value) as never);
  const bridge = () => open(needsVault ? "setup" : "bridge", (needsVault ? true : true) as never);
  const openToken = useCallback((row: TokenRow) => open("token", row), [open]);
  const openMarket = useCallback((row: MarketToken) => open("token", { ...marketRowToToken(row), mint: row.mint === WSOL ? "SOL" : row.mint, logo: row.logo, price: row.price, change: row.change24h }), [open]);
  const openActivity = useCallback((row: ChainActivity) => open("activity", row), [open]);
  const openSite = (url: string, title?: string) => { setSearch(false); go("explore"); setSite((cur) => ({ url, title, n: (cur?.n ?? 0) + 1 })); };

  const actions = useMemo(() => [
    { id: "scan", label: "Scan", icon: "scan" as const, onPress: () => open("scan", true) },
    { id: "swap", label: COPY.swap, icon: "swap" as const, onPress: () => swap() },
    { id: "bridge", label: COPY.bridge, icon: "chainAll" as const, onPress: () => bridge() },
    { id: "receive", label: COPY.receive, icon: "receive" as const, onPress: () => open("receive", true) },
    { id: "send", label: COPY.send, icon: "send" as const, onPress: () => send() },
  ], [needsVault]);

  const token = on.token;
  const screens: Record<Tab, () => React.ReactNode> = {
    home: () => <Home
      onSend={() => send()} onReceive={() => open("receive", true)} onSwap={() => swap()} onScan={() => open("scan", true)}
      onWallets={() => open("wallets", {})} onSettings={() => open("settings", true)} onSearch={(at) => { setOrigin(at); setSearch(true); }}
      onToken={openToken} onProtect={() => open("protect", true)} onSetup={() => open("setup", true)} onAether={() => swap({ receive: AETHER_MINT })}
      onAddToken={() => open("addToken", true)} onActivity={() => go("activity")} onActivityRow={openActivity} onXLayer={() => open("xlayer", true)} />,
    market: () => <Market onToken={openMarket} />,
    explore: () => <Explore visible={tab === "explore"} request={site} onBrowserChange={setBrowsing} />,
    activity: () => <Activity onReceive={() => open("receive", true)} onRow={openActivity} />,
  };

  return (
    <Animated.View entering={moves(FadeIn.duration(320))} style={{ flex: 1 }}>
      <Pager count={TABS.length} index={TABS.findIndex((item) => item.id === tab)} onIndex={(i) => go(TABS[i]!.id)} at={at} grip={18} enabled={!(browsing && tab === "explore")} render={(i) => screens[TABS[i]!.id]()} />
      {browsing && tab === "explore" ? null : <Dock tabs={TABS} value={tab} at={at} onChange={go} open={spread} onOrb={setOrb} />}
      <OrbMenu visible={orb} open={spread} actions={actions} onClose={() => setOrb(false)} />

      <Reveal visible={search} origin={origin} onClose={() => setSearch(false)}><Search onClose={() => setSearch(false)} onToken={openToken} onMarket={openMarket} onApp={openSite} /></Reveal>
      <Sheet full visible={!!on.settings} onClose={() => shut("settings")} title={COPY.settings}><Settings onSetup={() => open("setup", true)} /></Sheet>
      <Sheet full visible={!!token} onClose={() => shut("token")}>
        {token ? <TokenDetail token={token} onClose={() => shut("token")} onReceive={() => open("receive", true)} onSend={() => send({ mint: token.mint })}
          onSwap={() => {
            const held = session.overview?.tokens?.some((row) => row.mint === token.mint && row.amount !== "0");
            swap(held || token.mint === "SOL" ? { pay: token.mint } : { pay: "SOL", receive: token.mint });
          }} /> : null}
      </Sheet>
      <Sheet full visible={!!on.protect} onClose={() => shut("protect")} title=""><Protect onClose={() => shut("protect")} onCreate={() => { shut("protect"); open("wallets", { start: "create" }); }} /></Sheet>
      <Sheet full visible={!!on.swap} onClose={() => shut("swap")}><Swap onClose={() => shut("swap")} onReceive={() => open("receive", true)} onBridge={() => { shut("swap"); bridge(); }} initialPay={on.swap?.pay} initialReceive={on.swap?.receive} /></Sheet>
      <Sheet full visible={!!on.bridge} onClose={() => shut("bridge")}><Bridge onClose={() => shut("bridge")} onReceive={() => open("receive", true)} /></Sheet>
      <Sheet full visible={!!on.send} onClose={() => shut("send")}><Send onClose={() => shut("send")} onReceive={() => open("receive", true)} initialMint={on.send?.mint} initialTo={on.send?.to} /></Sheet>
      <Sheet visible={!!on.setup} onClose={() => shut("setup")} title=""><VaultSetup onClose={() => shut("setup")} /></Sheet>
      <Sheet visible={!!on.receive} onClose={() => shut("receive")} title={COPY.receive}><Receive /></Sheet>
      <Sheet visible={!!on.wallets} onClose={() => shut("wallets")}><Wallets start={on.wallets?.start} onClose={() => shut("wallets")} /></Sheet>
      <Sheet visible={!!on.addToken} onClose={() => shut("addToken")} title={COPY.addToken}><AddToken onClose={() => shut("addToken")} /></Sheet>
      <Sheet visible={!!on.activity} onClose={() => shut("activity")} title="">{on.activity ? <ActivityDetail row={on.activity} /> : null}</Sheet>
      <Sheet full visible={!!on.xlayer} onClose={() => shut("xlayer")} title="X Layer">
        <XLayerHome onSend={() => open("xlayerSend", true)} onReceive={() => open("xlayerReceive", true)} onSwap={() => open("xlayerSwap", true)} />
      </Sheet>
      <Sheet full visible={!!on.xlayerSend} onClose={() => shut("xlayerSend")}><XLayerSend onClose={() => shut("xlayerSend")} /></Sheet>
      <Sheet visible={!!on.xlayerReceive} onClose={() => shut("xlayerReceive")} title="Receive"><XLayerReceive /></Sheet>
      <Sheet full visible={!!on.xlayerSwap} onClose={() => shut("xlayerSwap")}><XLayerSwap onClose={() => shut("xlayerSwap")} /></Sheet>
      <Scanner visible={!!on.scan} onClose={() => shut("scan")} onCode={(to) => { shut("scan"); send({ to }); }} />
      <Connect />
    </Animated.View>
  );
}

/** Another app on the phone asking to connect. */
function Connect() {
  const session = useSession();
  const [visible, setVisible] = useState(() => !!peekMwaRequest());
  useEffect(() => subscribeMwa(() => setVisible(!!peekMwaRequest())), []);
  const reject = () => { rejectMwaRequest(); setVisible(false); };
  return (
    <Sheet visible={visible} onClose={reject} title="">
      <View style={{ gap: 14 }}>
        <Art name="connect" size={150} />
        <T v="display" center>Connect to this app?</T>
        <T v="body" center>It can see your address and ask you to sign. It can never move money on its own.</T>
        <Button label={COPY.mwaApprove} onPress={() => { if (session.wallet) approveMwaRequest([session.wallet.address]); setVisible(false); }} />
        <Button kind="ghost" label={COPY.reject} onPress={reject} />
      </View>
    </Sheet>
  );
}

function Shell() {
  const session = useSession();
  useEffect(() => {
    captureAndroidBuild();
    const sub = Linking.addEventListener("url", ({ url }) => { handleMwaDeepLink(url); });
    void Linking.getInitialURL().then((url) => { if (url) handleMwaDeepLink(url); });
    return () => sub.remove();
  }, []);
  useEffect(() => { if (session.ready) void SplashScreen.hideAsync().catch(() => undefined); }, [session.ready]);
  if (!session.ready) return <View style={{ flex: 1, backgroundColor: colors.ground }} />;
  return (
    <View style={{ flex: 1 }} onTouchStart={session.touch}>
      <ToastRoot><OverlayRoot>{session.pendingBackup || session.locked || !session.wallet ? <Onboarding /> : <Main />}</OverlayRoot></ToastRoot>
    </View>
  );
}

export default function App() {
  const [loaded, failed] = useFonts({
    MonaWide: require("./assets/fonts/MonaWide.ttf"),
    MonaTitle: require("./assets/fonts/MonaTitle.ttf"),
    ManropeMedium: require("./assets/fonts/ManropeMedium.ttf"),
    ManropeSemi: require("./assets/fonts/ManropeSemi.ttf"),
    ManropeBold: require("./assets/fonts/ManropeBold.ttf"),
    PlexMono: require("./assets/fonts/PlexMono.ttf"),
  });
  if (!loaded && !failed) return null;
  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.ground }}>
      <SafeAreaProvider>
        <StatusBar style="light" />
        <SessionProvider><Shell /></SessionProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
