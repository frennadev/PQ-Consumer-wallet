import { useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Animated, { FadeInDown, useAnimatedStyle, useSharedValue, withSequence, withTiming } from "react-native-reanimated";
import { useEffect, type ReactNode } from "react";
import { infoOf, networkOf } from "../chain/networks";
import { WSOL } from "../../../extension/src/shared/solana-net";
import { formatToken } from "../../../extension/src/shared/solana-ux";
import { formatUsd } from "../amount";
import { change24hFor, formatChangePct, usdPriceFor } from "../price";
import { colors, radius } from "../theme";
import { Icon } from "./icons";
import { Figure, Press, moves } from "./motion";
import { Delta } from "./primitives";
import { T } from "./text";
import { TokenMark } from "./TokenMark";

/** Keys as tall as the phone allows, never under 46. */
export function useKeyHeight(reserve = 560) {
  const { height } = useWindowDimensions();
  const short = useShort();
  return short ? 42 : Math.round(Math.max(46, Math.min(64, (height - reserve) / 4)));
}

/** A phone too short for boxes, slider and keypad together. The slider gives way to a Max button. */
export function useShort() {
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  return height - insets.top - insets.bottom < 660;
}

export function MaxButton({ onPress }: { onPress: () => void }) {
  return <Press label="Use the most you can" onPress={onPress} style={{ height: 40, paddingHorizontal: 14, borderRadius: radius.md, backgroundColor: colors.raised, justifyContent: "center" }}><T v="label">Max</T></Press>;
}

/** A typed amount that shrinks a step at a time instead of clipping, and shakes when it is refused. */
export function BigAmount({ text, prefix = "", suffix, wrong }: { text: string; prefix?: string; suffix?: string; wrong?: boolean }) {
  const { width } = useWindowDimensions();
  const x = useSharedValue(0);
  const shown = `${prefix}${text || "0"}`;
  const n = shown.length + (suffix ? suffix.length * 0.6 : 0);
  const room = width - 56;
  const v = n * 38 < room ? "amount" : n * 31 < room ? "balance" : n * 20 < room ? "figure" : "headline";
  useEffect(() => {
    if (wrong) x.value = withSequence(withTiming(-7, { duration: 50 }), withTiming(6, { duration: 60 }), withTiming(-4, { duration: 60 }), withTiming(0, { duration: 70 }));
  }, [wrong, x]);
  const shake = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  const color = wrong ? colors.danger : text ? colors.text : colors.subtle;
  return (
    <Animated.View style={[{ height: 76, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 }, shake]}>
      <Figure text={shown} v={v} align="start" color={color} label={`${shown} ${suffix ?? ""}`} />
      {suffix ? <T v="headline" c={colors.subtle} maxFontSizeMultiplier={1}>{suffix}</T> : null}
    </Animated.View>
  );
}

/** The token being used, as a button that opens the list. */
export function TokenButton({ symbol, mint, logo, onPress, note, wide }: { symbol: string; mint: string; logo?: string; onPress: () => void; note?: string; wide?: boolean }) {
  return (
    <Press onPress={onPress} label={`${symbol}. Change token`} style={{ flexDirection: "row", alignItems: "center", gap: 10, height: wide ? 60 : 48, paddingLeft: wide ? 12 : 8, paddingRight: 14, borderRadius: wide ? radius.lg : radius.md, backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.line, alignSelf: wide ? "stretch" : "flex-start" }}>
      <TokenMark symbol={symbol} mint={mint === "SOL" ? WSOL : mint} logo={logo} size={wide ? 38 : 32} />
      <View style={wide ? { flex: 1 } : null}>
        <T v="row" numberOfLines={1}>{symbol}</T>
        {note ? <T v="small" numberOfLines={1}>{note}</T> : null}
      </View>
      <Icon name="chevron" size={17} color={colors.muted} />
    </Press>
  );
}

export interface CoinLike { mint: string; symbol: string; name?: string; decimals: number; amount?: string; logo?: string }

/** A coin in a list. What it is worth comes first; how many comes second. */
export function CoinRow({ token, prices, changes, logo, hidden, onPress, right, last, action, chain }: { token: CoinLike; chain?: boolean; prices: Record<string, number>; changes?: Record<string, number>; logo?: string; hidden?: boolean; onPress: () => void; right?: ReactNode; last?: boolean; action?: string }) {
  const price = usdPriceFor(token.mint, prices);
  const change = changes ? change24hFor(token.mint, changes) : null;
  const held = token.amount != null;
  const raw = BigInt(token.amount || "0");
  const worth = price == null ? null : (Number(raw) / 10 ** token.decimals) * price;
  const count = `${formatToken(raw, token.decimals)} ${token.symbol}`;
  return (
    <Press onPress={onPress} scale={0.985} label={`${action ?? ""}${token.name ?? token.symbol}${networkOf(token.mint) === "solana" ? "" : ` on ${infoOf(networkOf(token.mint)).label}`}. ${hidden || !held ? "" : `${worth == null ? "" : formatUsd(worth)}, ${count}`}`} style={{ minHeight: 74, flexDirection: "row", alignItems: "center", gap: 14, borderBottomWidth: last ? 0 : 1, borderBottomColor: colors.line }}>
      <TokenMark symbol={token.symbol} mint={token.mint === "SOL" ? WSOL : token.mint} logo={token.logo ?? logo} size={44} chain={chain} />
      <View style={{ flex: 1, gap: 3 }}>
        <T v="row" numberOfLines={1}>{token.name || token.symbol}</T>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <T v="small" numberOfLines={1} style={{ flexShrink: 1, fontVariant: ["tabular-nums"] }}>{price != null ? formatUsd(price) : token.symbol}</T>
          <Delta pct={change} text={formatChangePct(change)} />
        </View>
      </View>
      {right ?? (held ? (
        <View style={{ alignItems: "flex-end", gap: 3, maxWidth: "46%" }}>
          <T v="row" numberOfLines={1} style={{ fontVariant: ["tabular-nums"] }}>{hidden ? "••••" : worth == null ? formatToken(raw, token.decimals) : formatUsd(worth)}</T>
          <T v="small" numberOfLines={1} style={{ fontVariant: ["tabular-nums"] }}>{hidden ? token.symbol : worth == null ? token.symbol : count}</T>
        </View>
      ) : null)}
    </Press>
  );
}

/** End of a flow: a glass picture, what happened, and one way on. */
export function Finish({ art, title, note, children }: { art: ReactNode; title: string; note?: string; children: ReactNode }) {
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 10 }}>
        {art}
        <Animated.View entering={moves(FadeInDown.delay(180).duration(360))} style={{ alignItems: "center", gap: 8, marginTop: 14 }}>
          <T v="display" center accessibilityLiveRegion="polite">{title}</T>
          {note ? <T v="body" center style={{ maxWidth: 320 }}>{note}</T> : null}
        </Animated.View>
      </View>
      <View style={{ gap: 10 }}>{children}</View>
    </View>
  );
}
