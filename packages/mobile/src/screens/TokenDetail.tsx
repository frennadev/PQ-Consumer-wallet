import { useEffect, useRef, useState } from "react";
import { Animated, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { COPY } from "../copy";
import { formatUsd, shortAddress } from "../amount";
import { explorerAddress } from "../chain/config";
import { tokenChartSeries, tokenMarket, type ChartPoint, type ChartRange, type TokenMarket } from "../chain/token-meta";
import { closeTokenAccount } from "../chain/close-token";
import { canCloseTokenAccount, formatToken } from "../../../extension/src/shared/solana-ux";
import { WSOL } from "../../../extension/src/shared/solana-net";
import { change24hFor, formatChangePct, formatCompactUsd, usdPriceFor } from "../price";
import { useSession } from "../state/session";
import { colors, radius } from "../theme";
import { TokenMark } from "../ui/TokenMark";
import { ErrorText } from "../ui/primitives";
import { BackIcon, CopyIcon, ExternalIcon, ReceiveIcon, SendIcon, SwapIcon } from "../ui/icons";
import { FadeSlideIn, ShimmerBar, SpringPressable } from "../ui/motion";
import { PriceChart } from "../ui/PriceChart";
import type { TokenRow } from "../chain/tokens";

const RANGES: ChartRange[] = ["1H", "1D", "1W", "1M", "1Y"];

export function TokenDetail({
  token,
  onClose,
  onSend,
  onSwap,
  onReceive,
}: {
  token: TokenRow;
  onClose: () => void;
  onSend: () => void;
  onSwap: () => void;
  onReceive: () => void;
}) {
  const session = useSession();
  const mint = token.mint === "SOL" ? WSOL : token.mint;
  const [range, setRange] = useState<ChartRange>("1D");
  const [chart, setChart] = useState<ChartPoint[] | null>(null);
  const [market, setMarket] = useState<TokenMarket | null>(null);
  const [scrub, setScrub] = useState<ChartPoint | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pill = useRef(new Animated.Value(1)).current;
  const livePrice = usdPriceFor(token.mint, session.prices) ?? market?.price ?? null;
  const shownPrice = scrub?.p ?? livePrice;
  const change = change24hFor(token.mint, session.changes) ?? market?.change24h ?? null;
  const usd = livePrice == null ? null : formatUsd((Number(token.amount) / 10 ** token.decimals) * livePrice);
  const canClose =
    session.wallet?.kind === "vault" &&
    canCloseTokenAccount({ chain: "solana", mint, native: token.mint === "SOL", amount: BigInt(token.amount || "0") });
  const address = token.mint === "SOL" ? session.wallet?.address ?? mint : token.mint;

  useEffect(() => {
    let live = true;
    setChart(null);
    tokenChartSeries(mint, range)
      .then((rows) => {
        if (live) setChart(rows);
      })
      .catch(() => {
        if (live) setChart([]);
      });
    return () => {
      live = false;
    };
  }, [mint, range]);

  useEffect(() => {
    let live = true;
    tokenMarket(mint)
      .then((row) => {
        if (live) setMarket(row);
      })
      .catch(() => {
        if (live) setMarket({ price: null, change24h: null, marketCap: null, volume24h: null, high24h: null, low24h: null, liquidity: null });
      });
    return () => {
      live = false;
    };
  }, [mint]);

  useEffect(() => {
    Animated.spring(pill, { toValue: RANGES.indexOf(range), useNativeDriver: true, damping: 16, stiffness: 180 }).start();
  }, [range, pill]);

  const copyAddress = async () => {
    await Clipboard.setStringAsync(token.mint === "SOL" ? address : token.mint);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  const highLow = market?.high24h != null || market?.low24h != null;
  const stats = [
    { label: COPY.marketCap, value: formatCompactUsd(market?.marketCap) },
    { label: COPY.volume24h, value: formatCompactUsd(market?.volume24h) },
    highLow
      ? { label: COPY.high24h, value: market?.high24h == null ? "—" : formatUsd(market.high24h) }
      : { label: COPY.liquidity, value: formatCompactUsd(market?.liquidity) },
    highLow
      ? { label: COPY.low24h, value: market?.low24h == null ? "—" : formatUsd(market.low24h) }
      : { label: COPY.low24h, value: "—" },
  ];

  return (
    <View style={styles.wrap}>
      <View style={styles.top}>
        <SpringPressable onPress={onClose} style={styles.iconBtn}>
          <BackIcon />
        </SpringPressable>
        <View style={styles.ident}>
          <TokenMark symbol={token.symbol} mint={mint} logo={session.logos[token.mint]} size={32} />
          <View>
            <Text style={styles.name}>{token.name}</Text>
            <Text style={styles.symbol}>{token.symbol}</Text>
          </View>
        </View>
        <View style={styles.topActions}>
          <SpringPressable onPress={() => Linking.openURL(explorerAddress(address))} style={styles.iconBtn}>
            <ExternalIcon />
          </SpringPressable>
          <SpringPressable onPress={copyAddress} style={styles.iconBtn}>
            <CopyIcon />
          </SpringPressable>
        </View>
      </View>

      <ScrollView contentContainerStyle={{ paddingBottom: 28 }}>
        <FadeSlideIn>
          <Text style={styles.price}>{shownPrice == null ? "—" : formatUsd(shownPrice)}</Text>
          <View style={styles.priceMeta}>
            {change != null ? (
              <View style={[styles.chg, change >= 0 ? styles.chgUp : styles.chgDown]}>
                <Text style={[styles.chgText, { color: change >= 0 ? colors.success : colors.coral }]}>{formatChangePct(change)}</Text>
              </View>
            ) : market == null ? (
              <ShimmerBar width={64} height={18} />
            ) : (
              <Text style={styles.muted}>—</Text>
            )}
            <Text style={styles.muted}>
              {scrub ? new Date(scrub.t).toLocaleString() : COPY.change24h}
            </Text>
          </View>
        </FadeSlideIn>

        <FadeSlideIn index={1}>
          <View style={styles.rangeWrap}>
            <Animated.View
              style={[
                styles.rangePill,
                {
                  transform: [
                    {
                      translateX: pill.interpolate({
                        inputRange: [0, 1, 2, 3, 4],
                        outputRange: [0, 56, 112, 168, 224],
                      }),
                    },
                  ],
                },
              ]}
            />
            {RANGES.map((item) => (
              <Pressable key={item} onPress={() => setRange(item)} style={styles.rangeBtn}>
                <Text style={[styles.rangeText, range === item && styles.rangeOn]}>{item}</Text>
              </Pressable>
            ))}
          </View>
          <PriceChart points={chart} loading={chart == null} onScrub={setScrub} />
        </FadeSlideIn>

        <FadeSlideIn index={2}>
          <View style={styles.actions}>
            <SpringPressable onPress={onSend} style={[styles.action, styles.actionPrimary]}>
              <SendIcon size={16} color={colors.primaryText} />
              <Text style={styles.actionPrimaryText}>{COPY.send}</Text>
            </SpringPressable>
            <SpringPressable onPress={onSwap} style={styles.action}>
              <SwapIcon size={16} />
              <Text style={styles.actionText}>{COPY.swap}</Text>
            </SpringPressable>
            <SpringPressable onPress={onReceive} style={styles.action}>
              <ReceiveIcon size={16} />
              <Text style={styles.actionText}>{COPY.receive}</Text>
            </SpringPressable>
          </View>
        </FadeSlideIn>

        <FadeSlideIn index={3}>
          <View style={styles.card}>
            <Text style={styles.cardLabel}>{COPY.yourPosition}</Text>
            <Text style={styles.posAmt}>
              {formatToken(BigInt(token.amount || "0"), token.decimals)} {token.symbol}
            </Text>
            <Text style={styles.muted}>{usd ?? "—"}</Text>
          </View>
        </FadeSlideIn>

        <FadeSlideIn index={4}>
          <View style={styles.grid}>
            {stats.map((stat) => (
              <View key={stat.label} style={styles.stat}>
                <Text style={styles.cardLabel}>{stat.label}</Text>
                {market == null ? <ShimmerBar width="70%" height={12} /> : <Text style={styles.statValue}>{stat.value}</Text>}
              </View>
            ))}
          </View>
        </FadeSlideIn>

        {token.mint !== "SOL" ? (
          <FadeSlideIn index={5}>
            <SpringPressable onPress={copyAddress} style={styles.addrCard}>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardLabel}>{COPY.tokenAddress}</Text>
                <Text style={styles.addr}>{shortAddress(token.mint)}</Text>
              </View>
              {copied ? (
                <View style={styles.copied}>
                  <Text style={styles.copiedText}>{COPY.copied}</Text>
                </View>
              ) : (
                <CopyIcon />
              )}
            </SpringPressable>
          </FadeSlideIn>
        ) : null}

        {canClose ? (
          <SpringPressable
            disabled={busy}
            onPress={async () => {
              setBusy(true);
              setError("");
              try {
                const keys = session.vaultKeys();
                if (!keys) throw new Error("Unlock the wallet first.");
                await closeTokenAccount(keys, mint);
                await session.refresh();
                onClose();
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              } finally {
                setBusy(false);
              }
            }}
            style={styles.closeAcct}
          >
            <Text style={styles.closeAcctText}>{mint === WSOL ? "Close wrapped SOL" : "Close token account"}</Text>
          </SpringPressable>
        ) : null}
        <ErrorText>{error}</ErrorText>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground, padding: 16, paddingTop: 18 },
  top: { flexDirection: "row", alignItems: "center", marginBottom: 16, gap: 10 },
  ident: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10 },
  name: { color: colors.text, fontWeight: "700", fontSize: 16 },
  symbol: { color: colors.muted, fontSize: 12, marginTop: 1 },
  topActions: { flexDirection: "row", gap: 8 },
  iconBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.glass, borderWidth: 1, borderColor: colors.line, alignItems: "center", justifyContent: "center" },
  price: { color: colors.text, fontSize: 36, fontWeight: "700", letterSpacing: -1, fontVariant: ["tabular-nums"] },
  priceMeta: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 6, marginBottom: 12 },
  muted: { color: colors.muted, fontSize: 12 },
  chg: { borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 3 },
  chgUp: { backgroundColor: colors.successSoft },
  chgDown: { backgroundColor: colors.dangerSoft },
  chgText: { fontSize: 12, fontWeight: "700" },
  rangeWrap: { flexDirection: "row", backgroundColor: colors.raised, borderRadius: radius.pill, padding: 4, marginBottom: 8, width: 280, alignSelf: "center" },
  rangePill: { position: "absolute", top: 4, left: 4, width: 52, height: 28, borderRadius: radius.pill, backgroundColor: colors.violetSoft, borderWidth: 1, borderColor: colors.violetLine },
  rangeBtn: { width: 56, height: 28, alignItems: "center", justifyContent: "center" },
  rangeText: { color: colors.muted, fontWeight: "700", fontSize: 12 },
  rangeOn: { color: colors.focus },
  actions: { flexDirection: "row", gap: 8, marginTop: 12, marginBottom: 14 },
  action: { flex: 1, height: 44, borderRadius: radius.pill, backgroundColor: colors.glass, borderWidth: 1, borderColor: colors.lineStrong, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 6 },
  actionPrimary: { backgroundColor: colors.primaryBg, borderColor: colors.primaryBg },
  actionText: { color: colors.text, fontWeight: "700" },
  actionPrimaryText: { color: colors.primaryText, fontWeight: "700" },
  card: { backgroundColor: colors.glass, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, padding: 14, marginBottom: 10 },
  cardLabel: { color: colors.subtle, fontSize: 11, letterSpacing: 0.6, fontWeight: "700", marginBottom: 6 },
  posAmt: { color: colors.text, fontSize: 22, fontWeight: "700", fontVariant: ["tabular-nums"] },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 10 },
  stat: { width: "48%", flexGrow: 1, backgroundColor: colors.glass, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, padding: 12, minHeight: 72 },
  statValue: { color: colors.text, fontWeight: "700", fontVariant: ["tabular-nums"] },
  addrCard: { flexDirection: "row", alignItems: "center", backgroundColor: colors.glass, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, padding: 14, marginBottom: 10 },
  addr: { color: colors.text, fontFamily: "monospace", marginTop: 2 },
  copied: { backgroundColor: colors.violetSoft, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 5, borderWidth: 1, borderColor: colors.violetLine },
  copiedText: { color: colors.focus, fontWeight: "700", fontSize: 12 },
  closeAcct: { marginTop: 8, height: 44, borderRadius: radius.md, borderWidth: 1, borderColor: colors.lineStrong, alignItems: "center", justifyContent: "center" },
  closeAcctText: { color: colors.text, fontWeight: "700" },
});
