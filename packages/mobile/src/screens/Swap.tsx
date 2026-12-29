import { useEffect, useRef, useState } from "react";
import { Animated, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { COPY } from "../copy";
import { applyKey, flipSwapAmount, percentOf } from "../amount";
import { WSOL } from "../../../extension/src/shared/solana-net";
import {
  DEFAULT_SLIPPAGE_BPS,
  QUOTE_TTL_MS,
  formatImpact,
  formatToken,
  parseDecimal,
  popularMints,
  priceImpactLevel,
  quoteFresh,
  routeLabel,
  slippageBpsOf,
} from "../../../extension/src/shared/solana-ux";
import { decimalsFor, symbolFor } from "../chain/tokens";
import { feePreviewLine, jupiterQuote, prepareVaultSwap, type SwapQuote } from "../chain/vault";
import { prepareImportedSwap } from "../chain/imported";
import { lookupMint, searchSolanaTokens, type TokenHit } from "../chain/token-meta";
import { clusterMeta } from "../chain/config";
import { holdAndPreview, submitHeld, type PreparedSpend } from "../chain/submit";
import { pricesFor } from "../chain/overview";
import { saveCustomToken } from "../storage/prefs";
import { secureStore } from "../storage/secure";
import { formatUsdApprox, priceKey } from "../price";
import { useSession } from "../state/session";
import { colors, radius } from "../theme";
import { Keypad, PercentRow } from "../ui/Keypad";
import { ErrorText, Field, PrimaryButton } from "../ui/primitives";
import { SignPreviewCard } from "../ui/SignPreview";
import { TokenMark } from "../ui/TokenMark";
import { AnimatedBottomSheet, ShimmerBar, SpringPressable } from "../ui/motion";

const SLIPS = [10, 50, 100];

export function Swap({ onClose, initialPay, initialReceive }: { onClose: () => void; initialPay?: string; initialReceive?: string }) {
  const session = useSession();
  const tokens = session.overview?.tokens ?? [];
  const popular = popularMints(clusterMeta().usdc);
  const [pay, setPay] = useState(initialPay ?? "SOL");
  const [receive, setReceive] = useState(initialReceive ?? clusterMeta().usdc);
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState<SwapQuote | null>(null);
  const [quotedAt, setQuotedAt] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState<"pay" | "receive" | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<TokenHit[]>([]);
  const [slippage, setSlippage] = useState(DEFAULT_SLIPPAGE_BPS);
  const [customSlip, setCustomSlip] = useState("");
  const [slipOpen, setSlipOpen] = useState(false);
  const [prepared, setPrepared] = useState<PreparedSpend | null>(null);
  const [unverified, setUnverified] = useState(false);
  const [quoting, setQuoting] = useState(false);
  const [extraPrices, setExtraPrices] = useState<Record<string, number>>({});
  const quoteSeq = useRef(0);
  const keysRef = useRef(session.vaultKeys);
  keysRef.current = session.vaultKeys;
  const insets = useSafeAreaInsets();
  const flip = useRef(new Animated.Value(0)).current;
  const payToken = tokens.find((row) => row.mint === pay) ?? { mint: pay, amount: "0", decimals: pay === "SOL" ? 9 : 6, symbol: pay === "SOL" ? "SOL" : symbolFor(pay) };
  const receiveDecimals = receive === "SOL" || receive === WSOL ? 9 : popular.find((row) => row.mint === receive)?.decimals ?? tokens.find((row) => row.mint === receive)?.decimals ?? decimalsFor(receive);
  const receiveSymbol = receive === "SOL" || receive === WSOL ? "SOL" : popular.find((row) => row.mint === receive)?.symbol ?? tokens.find((row) => row.mint === receive)?.symbol ?? symbolFor(receive);
  const paySymbol = pay === "SOL" ? "SOL" : payToken.symbol;
  const receiveAmount = quote?.outAmount ? formatToken(BigInt(quote.outAmount), receiveDecimals) : quoting ? "…" : "0";
  const impact = quote?.priceImpactPct == null ? null : Number(quote.priceImpactPct);
  const impactLevel = impact == null ? "unknown" : priceImpactLevel(impact);
  const fresh = quoteFresh(quotedAt, Date.now());
  const prices = { ...session.prices, ...extraPrices };

  useEffect(() => {
    const ids = [priceKey(pay), priceKey(receive)];
    pricesFor(ids).then((next) => setExtraPrices((cur) => ({ ...cur, ...next }))).catch(() => undefined);
  }, [pay, receive]);

  useEffect(() => {
    const rawPay = pay === "SOL" ? WSOL : pay;
    const rawReceive = receive === "SOL" ? WSOL : receive;
    setPrepared(null);
    if (!amount || Number(amount) <= 0) {
      quoteSeq.current += 1;
      setQuote(null);
      setQuoting(false);
      setError("");
      return;
    }
    const seq = ++quoteSeq.current;
    setQuoting(true);
    setError("");
    const handle = setTimeout(() => {
      const decimals = pay === "SOL" ? 9 : payToken.decimals;
      const raw = parseDecimal(amount, decimals);
      if (raw == null || raw <= 0n) {
        if (seq === quoteSeq.current) {
          setQuote(null);
          setQuoting(false);
        }
        return;
      }
      jupiterQuote(keysRef.current(), rawPay, rawReceive, raw.toString(), slippage)
        .then((next) => {
          if (seq !== quoteSeq.current) return;
          if (!next?.outAmount || next.outAmount === "0") {
            setQuote(null);
            setError(COPY.quoteFailed);
            return;
          }
          setQuote(next);
          setQuotedAt(Date.now());
          setError("");
        })
        .catch((err) => {
          if (seq !== quoteSeq.current) return;
          setQuote(null);
          const message = err instanceof Error ? err.message : String(err);
          setError(message || COPY.quoteFailed);
        })
        .finally(() => {
          if (seq === quoteSeq.current) setQuoting(false);
        });
    }, 450);
    return () => clearTimeout(handle);
  }, [amount, pay, receive, payToken.decimals, slippage]);

  useEffect(() => {
    const handle = setTimeout(() => {
      if (!query.trim()) {
        setHits([]);
        return;
      }
      searchSolanaTokens(query).then(setHits);
    }, 250);
    return () => clearTimeout(handle);
  }, [query]);

  const flipTokens = () => {
    Animated.spring(flip, { toValue: 1, useNativeDriver: true, damping: 12, stiffness: 160 }).start(() => {
      flip.setValue(0);
    });
    const nextAmount = flipSwapAmount(amount, quote?.outAmount, receiveDecimals);
    setPay(receive === "SOL" ? "SOL" : receive);
    setReceive(pay === "SOL" ? "SOL" : pay);
    setAmount(nextAmount);
    setQuote(null);
  };

  const review = async () => {
    setBusy(true);
    setError("");
    try {
      if (!quoteFresh(quotedAt, Date.now())) throw new Error("The price moved past your slippage. Refresh the quote and try again.");
      if (session.wallet?.kind === "vault") {
        const keys = session.vaultKeys();
        if (!keys) throw new Error("Unlock the wallet first.");
        const preparedSwap = await prepareVaultSwap(keys, amount, pay, receive, slippage);
        setPrepared(await holdAndPreview({ bytes: preparedSwap.bytes, owner: keys.address, imported: false, preview: preparedSwap.preview }));
        setQuote(preparedSwap.quote);
      } else {
        const secret = session.importedSecret();
        if (!secret || !session.wallet) throw new Error("Unlock the wallet first.");
        const preparedSwap = await prepareImportedSwap(secret, session.wallet.address, amount, pay, receive, slippage);
        setPrepared(await holdAndPreview({ bytes: preparedSwap.bytes, owner: session.wallet.address, imported: true, preview: preparedSwap.preview }));
        setQuote(preparedSwap.quote);
      }
      setQuotedAt(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!prepared) return;
    setBusy(true);
    setError("");
    try {
      await submitHeld(prepared.holdId, session.vaultKeys(), session.importedSecret());
      await session.refresh();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const fee = feePreviewLine(quote);
  const minReceived = quote?.otherAmountThreshold ? formatToken(BigInt(quote.otherAmountThreshold), receiveDecimals) : null;
  const searching = query.trim().length > 0;
  const choices = searching
    ? hits
    : [
        { mint: "SOL", symbol: "SOL", name: "Solana", decimals: 9 },
        ...popular.filter((row) => row.mint !== "SOL"),
        ...tokens.filter((row) => row.mint !== "SOL"),
        ...session.customTokens,
      ];

  const pick = async (row: { mint: string; symbol: string; name?: string; decimals?: number; logo?: string }) => {
    if (picker === "pay") setPay(row.mint);
    else setReceive(row.mint);
    const known = popular.some((item) => item.mint === row.mint) || row.mint === "SOL" || tokens.some((item) => item.mint === row.mint);
    setUnverified(!known && row.mint !== "SOL");
    if (session.wallet && row.mint !== "SOL" && !known) {
      const looked = row.decimals != null && row.name ? { mint: row.mint, symbol: row.symbol, name: row.name, decimals: row.decimals, logo: row.logo } : await lookupMint(row.mint).catch(() => null);
      if (looked) {
        await saveCustomToken(secureStore, {
          walletId: session.wallet.id,
          mint: looked.mint,
          symbol: looked.symbol,
          name: looked.name,
          decimals: looked.decimals,
          logo: looked.logo,
        });
        await session.reloadPrefs();
      }
    }
    setPicker(null);
    setQuery("");
  };

  const rotate = flip.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "180deg"] });
  const receiveUsd = quoting || receiveAmount === "…" ? null : formatUsdApprox(receiveAmount, receiveDecimals, receive, prices);

  return (
    <SafeAreaView style={styles.wrap} edges={["top", "bottom"]}>
      <View style={styles.top}>
        <Pressable onPress={onClose}><Text style={styles.close}>✕</Text></Pressable>
        <Text style={styles.title}>{COPY.swap}</Text>
        <Pressable onPress={() => setSlipOpen(true)}><Text style={styles.slip}>{slippage / 100}%</Text></Pressable>
      </View>
      <SpringPressable onPress={() => setPicker("pay")} style={styles.card}>
        <Text style={styles.kicker}>{COPY.sell}</Text>
        <View style={styles.cardRow}>
          <Text style={styles.big}>{amount || "0"}</Text>
          <View style={styles.tokenChip}>
            <TokenMark symbol={paySymbol} mint={pay === "SOL" ? WSOL : pay} logo={session.logos[pay]} size={28} />
            <Text style={styles.token}>{paySymbol} ▾</Text>
          </View>
        </View>
        <Text style={styles.usd}>{formatUsdApprox(amount || "0", pay === "SOL" ? 9 : payToken.decimals, pay, prices)}</Text>
        <Text style={styles.bal}>Balance {formatToken(BigInt(payToken.amount || "0"), payToken.decimals)}</Text>
      </SpringPressable>
      <SpringPressable onPress={flipTokens} style={styles.flip}>
        <Animated.Text style={[styles.flipText, { transform: [{ rotate }] }]}>⇅</Animated.Text>
      </SpringPressable>
      <SpringPressable onPress={() => setPicker("receive")} style={styles.card}>
        <Text style={styles.kicker}>{COPY.buy}</Text>
        <View style={styles.cardRow}>
          <Text style={styles.big}>{receiveAmount}</Text>
          <View style={styles.tokenChip}>
            <TokenMark symbol={receiveSymbol} mint={receive === "SOL" ? WSOL : receive} logo={session.logos[receive]} size={28} />
            <Text style={styles.token}>{receiveSymbol} ▾</Text>
          </View>
        </View>
        {quoting ? <ShimmerBar width={88} height={12} /> : <Text style={styles.usd}>{receiveUsd}</Text>}
      </SpringPressable>

      {quoting ? (
        <View style={styles.quoteCard}>
          <ShimmerBar height={12} />
          <View style={{ height: 10 }} />
          <ShimmerBar width="72%" height={12} />
          <View style={{ height: 10 }} />
          <ShimmerBar width="54%" height={12} />
        </View>
      ) : quote ? (
        <View style={styles.quoteCard}>
          <View style={styles.quoteRow}>
            <Text style={styles.quoteLabel}>Route</Text>
            <View style={styles.routeBadge}><Text style={styles.routeText}>{routeLabel(quote.routePlan as { swapInfo?: { label?: string } }[])}</Text></View>
          </View>
          <View style={styles.quoteRow}>
            <Text style={styles.quoteLabel}>Price impact</Text>
            <Text style={[styles.quoteValue, impactLevel !== "ok" && styles.warn]}>{impact == null ? "—" : formatImpact(impact)}</Text>
          </View>
          <View style={styles.quoteRow}>
            <Text style={styles.quoteLabel}>Min received</Text>
            <Text style={styles.quoteValue}>{minReceived ? `${minReceived} ${receiveSymbol}` : "—"}</Text>
          </View>
          <View style={styles.quoteRow}>
            <Text style={styles.quoteLabel}>Fee tier</Text>
            <Text style={styles.quoteValue}>{fee ? fee.value : session.holder?.tierShort ?? "—"}</Text>
          </View>
        </View>
      ) : null}
      {!fresh && quote ? <Text style={styles.warn}>Quote expired. Review refreshes it.</Text> : null}
      {unverified ? <Text style={styles.warn}>{COPY.unverified}</Text> : null}
      {prepared ? (
        <ScrollView style={{ maxHeight: 180 }}>
          <SignPreviewCard preview={prepared.signPreview} loading={false} swapFee={fee} />
        </ScrollView>
      ) : null}
      <ErrorText>{error}</ErrorText>
      <View style={styles.spacer} />
      <PercentRow onPick={(pct) => setAmount(percentOf(BigInt(payToken.amount || "0"), pct, payToken.decimals))} />
      <Keypad onKey={(key) => setAmount((cur) => applyKey(cur, key, payToken.decimals))} />
      <View style={{ paddingBottom: Math.max(insets.bottom, 8) }}>
        <PrimaryButton
          label={busy ? "Working…" : prepared ? COPY.confirm : COPY.reviewSwap}
          disabled={busy || quoting || !quote}
          onPress={prepared ? submit : review}
        />
      </View>

      <AnimatedBottomSheet visible={!!picker} onClose={() => setPicker(null)}>
        <Text style={styles.title}>Choose a token</Text>
        <Field value={query} onChangeText={setQuery} placeholder={COPY.searchToken} autoCapitalize="none" />
        <ScrollView style={{ maxHeight: 360 }}>
          {choices.map((row) => (
            <SpringPressable key={`${picker}-${row.mint}-${row.symbol}`} onPress={() => pick(row)} style={styles.pick}>
              <TokenMark
                symbol={row.symbol}
                mint={row.mint === "SOL" ? WSOL : row.mint}
                logo={typeof (row as { logo?: string }).logo === "string" ? (row as { logo?: string }).logo : session.logos[row.mint]}
                size={28}
              />
              <View>
                <Text style={styles.token}>{row.symbol}</Text>
                {"name" in row && row.name ? <Text style={styles.usd}>{row.name}</Text> : null}
              </View>
            </SpringPressable>
          ))}
        </ScrollView>
      </AnimatedBottomSheet>
      <AnimatedBottomSheet visible={slipOpen} onClose={() => setSlipOpen(false)}>
        <Text style={styles.title}>{COPY.slippage}</Text>
        <View style={styles.slipRow}>
          {SLIPS.map((bps) => (
            <SpringPressable key={bps} onPress={() => { setSlippage(bps); setCustomSlip(""); }} style={[styles.slipBtn, slippage === bps && styles.slipOn]}>
              <Text style={styles.token}>{bps / 100}%</Text>
            </SpringPressable>
          ))}
        </View>
        <TextInput
          value={customSlip}
          onChangeText={setCustomSlip}
          placeholder="Custom, 0.01 to 5"
          placeholderTextColor={colors.subtle}
          keyboardType="decimal-pad"
          style={styles.custom}
        />
        <PrimaryButton
          label="Save"
          onPress={() => {
            const n = Math.round(Number(customSlip) * 100);
            setSlippage(customSlip ? slippageBpsOf(n) : slippage);
            setSlipOpen(false);
          }}
        />
      </AnimatedBottomSheet>
    </SafeAreaView>
  );
}

export { QUOTE_TTL_MS };

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground, padding: 16 },
  top: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 12 },
  close: { color: colors.text, fontSize: 18, textAlign: "center" },
  title: { color: colors.text, fontWeight: "700", fontSize: 16, marginBottom: 10 },
  slip: { color: colors.focus, fontWeight: "700" },
  card: { backgroundColor: colors.glass, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, padding: 16 },
  cardRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 12, marginTop: 6 },
  kicker: { color: colors.subtle, fontSize: 12, fontWeight: "700" },
  big: { color: colors.text, fontSize: 36, fontWeight: "700", flex: 1, fontVariant: ["tabular-nums"] },
  tokenChip: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: colors.raised, borderRadius: radius.md, paddingHorizontal: 10, paddingVertical: 8 },
  token: { color: colors.text, fontWeight: "700" },
  usd: { color: colors.muted, marginTop: 6, fontSize: 13 },
  bal: { color: colors.muted, marginTop: 4, fontSize: 12 },
  flip: { alignSelf: "center", width: 40, height: 40, borderRadius: 20, backgroundColor: colors.raised, alignItems: "center", justifyContent: "center", marginVertical: -8, zIndex: 2, borderWidth: 1, borderColor: colors.lineStrong },
  flipText: { color: colors.text, fontSize: 18 },
  quoteCard: { marginTop: 12, backgroundColor: colors.glass, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, padding: 14, gap: 10 },
  quoteRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 12 },
  quoteLabel: { color: colors.muted, fontSize: 13 },
  quoteValue: { color: colors.text, fontWeight: "700", fontVariant: ["tabular-nums"], flexShrink: 1, textAlign: "right" },
  routeBadge: { backgroundColor: colors.violetSoft, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 4, borderWidth: 1, borderColor: colors.violetLine, maxWidth: "70%" },
  routeText: { color: colors.focus, fontWeight: "700", fontSize: 12 },
  warn: { color: colors.warning, marginTop: 8, fontSize: 12 },
  spacer: { flex: 1 },
  pick: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.line },
  slipRow: { flexDirection: "row", gap: 8, marginVertical: 12 },
  slipBtn: { flex: 1, height: 40, borderRadius: 8, borderWidth: 1, borderColor: colors.lineStrong, alignItems: "center", justifyContent: "center" },
  slipOn: { borderColor: colors.violetLine, backgroundColor: colors.violetSoft },
  custom: { height: 48, borderRadius: 8, borderWidth: 1, borderColor: colors.lineStrong, color: colors.text, paddingHorizontal: 12, marginBottom: 12 },
});
