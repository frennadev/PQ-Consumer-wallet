import { useEffect, useMemo, useRef, useState } from "react";
import { Animated, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { COPY } from "../copy";
import { formatUsd } from "../amount";
import { loadMarket, MARKET_CATEGORIES, searchMarket, type MarketCategory, type MarketToken } from "../chain/market";
import { formatChangePct, formatCompactUsd } from "../price";
import { colors, dockPad, radius } from "../theme";
import { TokenMark } from "../ui/TokenMark";
import { FadeSlideIn, LatticeHeroBackdrop, ShimmerBar, SpringPressable } from "../ui/motion";

export function Market({ onToken }: { onToken: (token: MarketToken) => void }) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<MarketCategory>("Trending");
  const [rows, setRows] = useState<MarketToken[] | null>(null);
  const [error, setError] = useState("");
  const slide = useRef(new Animated.Value(0)).current;
  const [pillWidth, setPillWidth] = useState(0);
  const index = MARKET_CATEGORIES.indexOf(category);
  const slot = pillWidth > 0 ? (pillWidth - 8) / MARKET_CATEGORIES.length : 0;

  useEffect(() => {
    Animated.spring(slide, { toValue: index * slot, useNativeDriver: true, damping: 16, stiffness: 180 }).start();
  }, [index, slide, slot]);

  useEffect(() => {
    let live = true;
    const needle = query.trim();
    setRows(null);
    setError("");
    const timer = setTimeout(() => {
      const run = needle ? searchMarket(needle) : loadMarket(category);
      run
        .then((next) => {
          if (live) setRows(next);
        })
        .catch(() => {
          if (live) {
            setRows([]);
            setError(COPY.marketUnavailable);
          }
        });
    }, needle ? 220 : 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [category, query]);

  const shown = useMemo(() => rows ?? [], [rows]);

  return (
    <View style={styles.wrap}>
      <View style={styles.head}>
        <LatticeHeroBackdrop height={120} />
        <Text style={styles.title}>{COPY.market}</Text>
        <View style={styles.search}>
          <TextInput
            value={query}
            onChangeText={setQuery}
            autoCapitalize="none"
            placeholder={COPY.marketSearch}
            placeholderTextColor={colors.subtle}
            style={styles.searchInput}
          />
        </View>
        <View style={styles.pills} onLayout={(e) => setPillWidth(e.nativeEvent.layout.width)}>
          {slot > 0 ? (
            <Animated.View style={[styles.pillSlide, { width: slot, transform: [{ translateX: slide }] }]} />
          ) : null}
          {MARKET_CATEGORIES.map((item) => (
            <SpringPressable key={item} onPress={() => setCategory(item)} style={styles.pill}>
              <Text style={[styles.pillText, category === item && styles.pillOn]} numberOfLines={1}>
                {item}
              </Text>
            </SpringPressable>
          ))}
        </View>
      </View>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: dockPad }}>
        {rows == null
          ? [0, 1, 2, 3, 4, 5].map((key) => (
              <View key={key} style={styles.row}>
                <ShimmerBar width={36} height={36} />
                <View style={{ flex: 1, gap: 8 }}>
                  <ShimmerBar width="48%" height={12} />
                  <ShimmerBar width="28%" height={10} />
                </View>
                <ShimmerBar width={64} height={12} />
              </View>
            ))
          : null}
        {rows && !shown.length ? <Text style={styles.empty}>{error || COPY.marketEmpty}</Text> : null}
        {shown.map((token, rowIndex) => {
          const change = token.change24h;
          return (
            <FadeSlideIn key={token.mint} index={rowIndex}>
              <SpringPressable onPress={() => onToken(token)} style={styles.row}>
                <TokenMark symbol={token.symbol} mint={token.mint === "SOL" ? undefined : token.mint} logo={token.logo} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.name} numberOfLines={1}>
                    {token.name}
                  </Text>
                  <Text style={styles.meta} numberOfLines={1}>
                    {token.symbol}
                    {token.volume24h != null ? ` · ${formatCompactUsd(token.volume24h)}` : ""}
                    {token.marketCap != null ? ` · ${formatCompactUsd(token.marketCap)}` : ""}
                  </Text>
                </View>
                <View style={{ alignItems: "flex-end", gap: 4 }}>
                  <Text style={styles.price}>{token.price == null ? "—" : formatUsd(token.price)}</Text>
                  {change != null ? (
                    <View style={[styles.chg, change >= 0 ? styles.chgUp : styles.chgDown]}>
                      <Text style={[styles.chgText, { color: change >= 0 ? colors.success : colors.coral }]}>{formatChangePct(change)}</Text>
                    </View>
                  ) : (
                    <Text style={styles.meta}>—</Text>
                  )}
                </View>
              </SpringPressable>
            </FadeSlideIn>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground },
  head: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, overflow: "hidden" },
  title: { color: colors.text, fontSize: 22, fontWeight: "700", marginBottom: 12 },
  search: { backgroundColor: colors.glass, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, paddingHorizontal: 12, height: 46, justifyContent: "center" },
  searchInput: { color: colors.text, fontSize: 14 },
  pills: { flexDirection: "row", marginTop: 12, backgroundColor: colors.raised, borderRadius: radius.pill, padding: 4 },
  pillSlide: { position: "absolute", top: 4, left: 4, height: 30, borderRadius: radius.pill, backgroundColor: colors.violetSoft, borderWidth: 1, borderColor: colors.violetLine },
  pill: { flex: 1, height: 30, alignItems: "center", justifyContent: "center" },
  pillText: { color: colors.muted, fontWeight: "700", fontSize: 12 },
  pillOn: { color: colors.focus },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 12,
    marginBottom: 8,
    backgroundColor: colors.glass,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
  },
  name: { color: colors.text, fontWeight: "700" },
  meta: { color: colors.muted, fontSize: 12, marginTop: 3 },
  price: { color: colors.text, fontWeight: "700", fontVariant: ["tabular-nums"] },
  chg: { borderRadius: radius.pill, paddingHorizontal: 6, paddingVertical: 2 },
  chgUp: { backgroundColor: colors.successSoft },
  chgDown: { backgroundColor: colors.dangerSoft },
  chgText: { fontSize: 11, fontWeight: "700" },
  empty: { color: colors.muted, textAlign: "center", marginTop: 24 },
});
