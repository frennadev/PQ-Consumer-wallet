import { useEffect, useState } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GestureDetector, useNativeGesture, usePanGesture } from "react-native-gesture-handler";
import Animated, { interpolate, useAnimatedScrollHandler, useAnimatedStyle, useDerivedValue, useSharedValue, withSpring } from "react-native-reanimated";
import { formatToken } from "../../../extension/src/shared/solana-ux";
import { scheduleOnRN } from "react-native-worklets";
import { WSOL } from "../../../extension/src/shared/solana-net";
import { formatUsd, formatUsdParts, shortAddress } from "../amount";
import { portfolioDelta } from "../chain/overview";
import { visiblePortfolioTokens } from "../chain/spam";
import type { TokenRow } from "../chain/tokens";
import type { ActivityItem } from "../chain/activity";
import { NETWORKS, infoOf, kindsOf, networkOf, type Network } from "../chain/networks";
import { COPY, HOLDER_COPY } from "../copy";
import { formatChangePct, usdPriceFor } from "../price";
import { useSession } from "../state/session";
import { colors, dockPad, gutter, radius } from "../theme";
import { Bead, DiscPair, type Lights } from "../ui/glass";
import { haptic } from "../ui/haptics";
import { Icon, type IconName } from "../ui/icons";
import { CoinRow } from "../ui/money";
import { Bone, Figure, Press, Rise, spring } from "../ui/motion";
import { Button, Card, ChipRow, Delta, IconButton, Notice, Section } from "../ui/primitives";
import { T } from "../ui/text";
import { ActivityRow } from "./Activity";

const BAR = 60;
const PULL = 92;
/** By name, because that is what the row of choices shows. */
const VIEWS = ["All", ...NETWORKS.map((row) => row.label)];
const VIEW_ICONS: Record<string, IconName> = Object.fromEntries(NETWORKS.map((row) => [row.label, row.icon]));

export interface HomeActions {
  onSend: (mint?: string) => void;
  onReceive: (network?: Network) => void;
  onSwap: (pay?: string) => void;
  onScan: () => void;
  onWallets: () => void;
  onSettings: () => void;
  onSearch: (at: { x: number; y: number }) => void;
  onToken: (token: TokenRow) => void;
  onProtect: () => void;
  onSetup: () => void;
  onAether: () => void;
  onAddToken: () => void;
  onActivity: () => void;
  onActivityRow: (row: ActivityItem) => void;
  onStarknet: () => void;
}

export function Home(go: HomeActions) {
  const session = useSession();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { wallet, overview } = session;
  const hidden = session.meta.hideBalance;
  const imported = wallet?.kind === "imported";
  const ready = !imported && !!overview?.exists;
  const needsVault = !imported && overview != null && !overview.exists;
  const loading = overview == null && !session.error;
  const lights: Lights = imported ? "one" : ready ? "two" : overview == null ? "two" : "one";
  const status = imported ? "Standard" : ready ? "Quantum-safe" : overview == null ? (loading ? "Checking" : "Not connected") : "Not protected yet";

  const sol: TokenRow = { mint: "SOL", amount: overview?.sol || "0", decimals: 9, symbol: "SOL", name: "Solana" };
  const [view, setView] = useState<Network | "all">("all");
  const many = session.networks.length > 1;
  const shown = many && view !== "all" ? view : null;
  const onSolana = overview?.tokens?.length ? (overview.tokens.some((token) => token.mint === "SOL") ? overview.tokens : [sol, ...overview.tokens]) : [sol];
  const beside = session.coins.filter((token) => networkOf(token.mint) !== "solana");
  const everything = [...onSolana, ...beside];
  const worth = (token: TokenRow) => (Number(token.amount) / 10 ** token.decimals) * (usdPriceFor(token.mint, session.prices) ?? 0);
  // Together, the coins you have come first. Each network keeps its own coin in the list even when empty, so all of them are in sight.
  const held = shown ? everything.filter((token) => networkOf(token.mint) === shown)
    : many ? [...everything.filter((token) => networkOf(token.mint) === "solana" || infoOf(networkOf(token.mint)).coin === token.mint || !/^0*$/.test(token.amount) || session.customTokens.some((row) => row.mint === token.mint))].sort((a, b) => worth(b) - worth(a)) : onSolana;
  /** With one network chosen, Send and Swap start there: from its most valuable coin, or its own when there is none. */
  const from = shown ? held.filter((token) => !/^0*$/.test(token.amount)).sort((a, b) => worth(b) - worth(a))[0]?.mint ?? infoOf(shown).coin : undefined;
  const waiting = session.networks.filter((id) => id !== "solana" && session.sides[id].coins == null && !session.sides[id].error);
  const lost = session.networks.filter((id) => id !== "solana" && session.sides[id].error && (!shown || shown === id));
  const listing = shown && shown !== "solana" ? waiting.includes(shown) : loading;
  const stage = session.sides.starknet.stage;
  const starknetHeld = beside.some((token) => networkOf(token.mint) === "starknet" && !/^0*$/.test(token.amount));
  const askStarknet = many && !!stage && stage !== "safe" && stage !== "blocked" && (shown === "starknet" || stage === "repair" || (!shown && starknetHeld));
  const hideSpam = session.meta.hideSpamTokens !== false;
  const tokens = visiblePortfolioTokens(held, session.prices, hideSpam);
  const spam = held.length - visiblePortfolioTokens(held, session.prices, true).length;
  const delta = overview ? portfolioDelta({ tokens: everything }, session.prices, session.changes) : null;
  // Never show a zero we do not know to be true: wait for prices, then fall back to the coin itself.
  const empty = overview != null && !waiting.length && !lost.length && everything.every((token) => /^0*$/.test(token.amount));
  const pending = loading || (waiting.length > 0 && !(session.usd! > 0)) || (overview != null && session.usd == null && !empty && !session.quoted);
  const parts = session.usd != null || empty ? formatUsdParts(session.usd ?? 0) : { whole: overview ? formatToken(BigInt(sol.amount), 9) : "—", frac: overview ? " SOL" : "" };
  const total = `${parts.whole}${parts.frac}`;

  const [refreshing, setRefreshing] = useState(false);
  const y = useSharedValue(0);
  const pull = useSharedValue(0);
  const armed = useSharedValue(false);
  const holding = useSharedValue(false);
  const tick = () => haptic.tick();
  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([session.refresh(), new Promise((resolve) => setTimeout(resolve, 700))]);
    setRefreshing(false);
    holding.value = false;
    pull.value = withSpring(0, spring.snap);
    haptic.confirm();
  };
  const pan = usePanGesture({
    activeOffsetY: 10,
    failOffsetX: [-16, 16],
    onUpdate: (e) => {
      if (holding.value || y.value > 1) return;
      // The further it goes the heavier it gets.
      pull.value = Math.max(0, 150 * (1 - Math.exp(-Math.max(0, e.translationY) / 190)));
      const now = pull.value > PULL * 0.78;
      if (now !== armed.value) { armed.value = now; if (now) scheduleOnRN(tick); }
    },
    onFinalize: () => {
      if (holding.value) return;
      if (armed.value) { armed.value = false; holding.value = true; pull.value = withSpring(46, spring.snap); scheduleOnRN(refresh); }
      else pull.value = withSpring(0, spring.snap);
    },
  });
  const native = useNativeGesture({ simultaneousWith: pan });
  const onScroll = useAnimatedScrollHandler((e) => { y.value = e.contentOffset.y; });
  const part = useDerivedValue(() => Math.min(1.1, pull.value / PULL));
  const body = useAnimatedStyle(() => ({ transform: [{ translateY: pull.value * 0.62 }] }));
  const hero = useAnimatedStyle(() => ({ opacity: interpolate(y.value, [40, 190], [1, 0], "clamp"), transform: [{ translateY: interpolate(y.value, [0, 220], [0, 54], "clamp") }, { scale: interpolate(y.value, [0, 220], [1, 0.94], "clamp") }] }));
  const discs = useAnimatedStyle(() => ({ transform: [{ translateY: y.value * 0.22 }, { scale: 1 + pull.value / 620 }] }));
  const bar = useAnimatedStyle(() => ({ opacity: interpolate(y.value, [60, 130], [0, 1], "clamp") }));
  const line1 = useAnimatedStyle(() => ({ opacity: interpolate(y.value, [120, 160], [1, 0], "clamp"), transform: [{ translateY: interpolate(y.value, [120, 175], [0, -10], "clamp") }] }));
  const line2 = useAnimatedStyle(() => ({ opacity: interpolate(y.value, [140, 185], [0, 1], "clamp"), transform: [{ translateY: interpolate(y.value, [130, 185], [10, 0], "clamp") }] }));
  const recent = session.activity?.slice(0, 3) ?? [];
  const discSize = Math.min(236, width * 0.52);

  return (
    <View style={{ flex: 1 }}>
      <GestureDetector gesture={pan}>
        <View style={{ flex: 1 }}>
          <GestureDetector gesture={native}>
            <Animated.ScrollView overScrollMode="never" bounces={false} showsVerticalScrollIndicator={false} scrollEventThrottle={16} onScroll={onScroll} contentContainerStyle={{ paddingTop: insets.top + BAR, paddingBottom: dockPad + insets.bottom }}>
              <Animated.View style={[{ paddingHorizontal: gutter }, body]}>
                <Animated.View style={[{ height: 262, justifyContent: "flex-end", paddingBottom: 22 }, hero]}>
                  <Animated.View style={[{ position: "absolute", right: -26, top: 0 }, discs]}><DiscPair size={discSize} lights={lights} part={part} busy={refreshing} tilt /></Animated.View>
                  <Press quiet onPress={imported ? go.onProtect : needsVault ? go.onSetup : undefined} label={status} style={{ position: "absolute", left: 0, top: 22, flexDirection: "row", alignItems: "center", gap: 7, height: 38 }}>
                    <Icon name={ready ? "shieldCheck" : "shield"} size={19} color={ready ? colors.focus : colors.muted} />
                    <T v="label" c={ready ? colors.focus : colors.soft}>{status}</T>
                  </Press>
                  <Press quiet scale={1} label={hidden ? COPY.showBalance : COPY.hideBalance} onPress={() => void session.setHideBalance(!hidden)} style={{ flexDirection: "row", alignItems: "center", gap: 8, height: 40, alignSelf: "flex-start" }}>
                    <T v="label" c={colors.muted}>{COPY.totalBalance}</T>
                    <Icon name={hidden ? "eyeOff" : "eye"} size={18} color={colors.muted} />
                  </Press>
                  <View style={{ height: 62, justifyContent: "center" }}>
                    {pending ? <Bone w={210} h={42} r={12} />
                      : <Figure key={wallet?.id} text={hidden ? "$••••" : total} v={total.length > 11 ? "display" : "balance"} dimFrom={hidden ? undefined : parts.whole.length} label={hidden ? "Balance hidden" : total} />}
                  </View>
                  <View style={{ height: 24, marginTop: 4, flexDirection: "row", alignItems: "center", gap: 8 }}>
                    {pending ? <Bone w={120} /> : delta && !hidden && (session.usd ?? 0) > 0 ? <><Delta pct={delta.pct} text={`${delta.usd >= 0 ? "+" : "−"}${Math.abs(delta.usd) < 1 ? `$${Math.abs(delta.usd).toFixed(2)}` : formatUsd(Math.abs(delta.usd))} (${formatChangePct(delta.pct)})`} /><T v="small">today</T></> : null}
                  </View>
                </Animated.View>

                <Rise index={1} style={{ flexDirection: "row", gap: 10 }}>
                  <Tile icon="send" label={COPY.send} onPress={() => go.onSend(from)} primary />
                  <Tile icon="receive" label={COPY.receive} onPress={() => go.onReceive(shown ?? undefined)} />
                  <Tile icon="swap" label={COPY.swap} onPress={() => go.onSwap(from)} />
                  <Tile icon="scan" label="Scan" onPress={go.onScan} />
                </Rise>

                {session.error ? <View style={{ marginTop: 16, gap: 10 }}><Notice>{session.error}</Notice><Button kind="secondary" icon="rotate" label="Try again" onPress={() => void session.refresh()} /></View> : null}

                {(needsVault && (!shown || shown === "solana")) || imported ? (
                  <Rise index={2} style={{ marginTop: 16 }}>
                    <Card style={{ padding: 20, gap: 16 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                        <View style={{ flex: 1, gap: 6 }}>
                          <T v="headline" maxFontSizeMultiplier={1.15}>{imported ? "Make this money quantum-safe" : "Turn on quantum protection"}</T>
                          <T v="body">{imported ? "Move it into a vault with two keys." : "Two keys instead of one. Free."}</T>
                        </View>
                        <DiscPair size={width < 380 ? 72 : 96} lights="two" />
                      </View>
                      <Button label={imported ? "Move to a vault" : COPY.createVault} onPress={imported ? go.onProtect : go.onSetup} />
                    </Card>
                  </Rise>
                ) : null}

                {many ? <Rise index={2} style={{ marginTop: 12, marginHorizontal: -gutter }}><ChipRow items={VIEWS} icons={VIEW_ICONS} value={shown ? infoOf(shown).label : VIEWS[0]!} onChange={(label) => setView(NETWORKS.find((row) => row.label === label)?.id ?? "all")} /></Rise> : null}

                {lost.length ? <View style={{ marginTop: 14 }}><Notice tone="warning">{`Can’t reach ${lost.map((id) => infoOf(id).label).join(" or ")} right now. Your coins there are safe, but may be missing from the total.`}</Notice></View> : null}

                {askStarknet ? (
                  <Rise index={2} style={{ marginTop: 16 }}>
                    <Card style={{ padding: 20, gap: 16 }}>
                      <View style={{ gap: 6 }}>
                        <T v="headline" maxFontSizeMultiplier={1.15}>{stage === "off" ? "Switch on Starknet" : "Make Starknet quantum-safe"}</T>
                        <T v="body">{stage === "off" ? "One small fee, once. Then you can send and swap here." : stage === "repair" ? "Its new key is not in place yet. Finish this now." : "Right now one key guards your money there."}</T>
                      </View>
                      <Button kind={needsVault && !shown ? "secondary" : "primary"} label={stage === "off" ? "Switch on" : stage === "repair" ? "Finish now" : "Add the second key"} onPress={go.onStarknet} />
                    </Card>
                  </Rise>
                ) : null}

                {listing || overview || shown ? (
                  <Rise index={3} style={{ marginTop: many ? 8 : 26 }}>
                    <Section title="Your coins" right={<IconButton filled={false} icon="plus" label={COPY.addToken} onPress={go.onAddToken} />}>
                      {listing ? [0, 1, 2].map((i) => <View key={i} style={{ height: 74, flexDirection: "row", alignItems: "center", gap: 14 }}><Bone w={44} h={44} r={22} /><View style={{ flex: 1, gap: 9 }}><Bone w="40%" /><Bone w="24%" h={11} /></View><Bone w={66} /></View>) : tokens.map((token, i) => <CoinRow key={token.mint} token={token} prices={session.prices} changes={session.changes} logo={session.logos[token.mint] || session.logos[token.mint === "SOL" ? WSOL : token.mint]} hidden={hidden} chain={many && !shown} last={i === tokens.length - 1 && !spam} onPress={() => go.onToken(token)} />)}
                      {spam > 0 ? (
                        <Press onPress={() => void session.setHideSpamTokens(!hideSpam)} style={{ minHeight: 52, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 }}>
                          <Icon name={hideSpam ? "eye" : "eyeOff"} size={17} color={colors.muted} />
                          <T v="label" c={colors.muted}>{hideSpam ? `Show ${spam} hidden` : "Hide spam and dust"}</T>
                        </Press>
                      ) : null}
                    </Section>
                  </Rise>
                ) : null}

                {!imported && (!shown || shown === "solana") ? (
                  <Rise index={4} style={{ marginTop: 18 }}>
                    <Press onPress={go.onAether} label={`${HOLDER_COPY.yourTier}. ${session.holder?.tierShort ?? "Standard"}. ${HOLDER_COPY.swapInto}`} scale={0.985} style={{ flexDirection: "row", alignItems: "center", gap: 14, padding: 18, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line }}>
                      <View style={{ flex: 1, gap: 3 }}>
                        <T v="title">{HOLDER_COPY.symbol} {HOLDER_COPY.perksTitle.toLowerCase()}</T>
                        <T v="small">{session.holder ? session.holder.tierShort : "Hold it to pay lower fees"}</T>
                      </View>
                      <T v="label">Get {HOLDER_COPY.symbol}</T>
                      <Icon name="chevronRight" size={18} color={colors.subtle} />
                    </Press>
                  </Rise>
                ) : null}

                {recent.length ? (
                  <Rise index={5} style={{ marginTop: 26 }}>
                    <Section title="Recent" right={<Press onPress={go.onActivity} style={{ height: 48, justifyContent: "center", paddingHorizontal: 6 }}><T v="label" c={colors.muted}>See all</T></Press>}>
                      {recent.map((row, i) => <ActivityRow key={row.signature} row={row} prices={session.prices} hidden={hidden} vault={!imported} last={i === recent.length - 1} onPress={() => go.onActivityRow(row)} />)}
                    </Section>
                  </Rise>
                ) : null}
              </Animated.View>
            </Animated.ScrollView>
          </GestureDetector>
        </View>
      </GestureDetector>

      <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, top: 0, paddingTop: insets.top, height: insets.top + BAR }}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: colors.ground, borderBottomWidth: 1, borderBottomColor: colors.line }, bar]} />
        <View style={{ flex: 1, flexDirection: "row", alignItems: "center", paddingLeft: gutter - 6, paddingRight: gutter - 8, gap: 2 }}>
          <Press onPress={go.onWallets} label={`${wallet?.name}. Change wallet`} style={{ flexDirection: "row", alignItems: "center", gap: 11, height: 52, paddingHorizontal: 6, flexShrink: 1 }}>
            <Bead seed={wallet?.address ?? ""} size={38} />
            <View style={{ flexShrink: 1 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}><T v="row" numberOfLines={1} maxFontSizeMultiplier={1.15} style={{ flexShrink: 1 }}>{wallet?.name}</T><Icon name="chevron" size={15} color={colors.muted} /></View>
              <View style={{ height: 18, minWidth: many ? 170 : 110 }}>
                <Animated.View style={[{ position: "absolute" }, line1]}><T v="small" maxFontSizeMultiplier={1.1}>{many ? kindsOf(session.networks) : shortAddress(wallet?.address ?? "")}</T></Animated.View>
                <Animated.View style={[{ position: "absolute" }, line2]}><T v="small" maxFontSizeMultiplier={1.1} c={colors.text}>{hidden ? "••••" : pending ? "" : total}</T></Animated.View>
              </View>
            </View>
          </Press>
          <View style={{ flex: 1 }} />
          <IconButton filled={false} icon="search" label="Search" onPress={() => go.onSearch({ x: width - gutter - 66, y: insets.top + BAR / 2 })} />
          <IconButton filled={false} icon="settings" label={COPY.settings} onPress={go.onSettings} />
        </View>
      </View>
    </View>
  );
}

function Tile({ icon, label, onPress, primary }: { icon: IconName; label: string; onPress: () => void; primary?: boolean }) {
  const ink = primary ? colors.primaryText : colors.text;
  return (
    <Press onPress={onPress} label={label} scale={0.94} style={{ flex: 1, height: 88, borderRadius: radius.lg, alignItems: "center", justifyContent: "center", gap: 9, backgroundColor: primary ? colors.primaryBg : colors.surface, borderWidth: 1, borderColor: primary ? colors.primaryBg : colors.line }}>
      <Icon name={icon} size={24} weight={2.1} color={ink} />
      <T v="label" c={ink} maxFontSizeMultiplier={1.15} numberOfLines={1}>{label}</T>
    </Press>
  );
}
