import { useEffect, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { COPY } from "../copy";
import { applyKey, formatUsd, percentOf } from "../amount";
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
import { saveCustomToken } from "../storage/prefs";
import { secureStore } from "../storage/secure";
import { useSession } from "../state/session";
import { colors, radius } from "../theme";
import { Keypad, PercentRow } from "../ui/Keypad";
import { ErrorText, Field, PrimaryButton } from "../ui/primitives";
import { SignPreviewCard } from "../ui/SignPreview";
import { TokenMark } from "../ui/TokenMark";

function usdEstimate(amount: string, decimals: number, mint: string, prices: Record<string, number>): string {
  const key = mint === "SOL" || mint === WSOL ? WSOL : mint;
  const price = prices[key];
  const raw = parseDecimal(amount || "0", decimals);
  if (price == null || raw == null) return formatUsd(0);
  return formatUsd((Number(raw) / 10 ** decimals) * price);
}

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
  const quoteSeq = useRef(0);
  const keysRef = useRef(session.vaultKeys);
  keysRef.current = session.vaultKeys;
  const insets = useSafeAreaInsets();
  const payToken = tokens.find((row) => row.mint === pay) ?? { mint: pay, amount: "0", decimals: pay === "SOL" ? 9 : 6, symbol: pay === "SOL" ? "SOL" : symbolFor(pay) };
  const receiveDecimals = receive === "SOL" || receive === WSOL ? 9 : popular.find((row) => row.mint === receive)?.decimals ?? tokens.find((row) => row.mint === receive)?.decimals ?? decimalsFor(receive);
  const receiveSymbol = receive === "SOL" || receive === WSOL ? "SOL" : popular.find((row) => row.mint === receive)?.symbol ?? tokens.find((row) => row.mint === receive)?.symbol ?? symbolFor(receive);
  const paySymbol = pay === "SOL" ? "SOL" : payToken.symbol;
  const receiveAmount = quote?.outAmount ? formatToken(BigInt(quote.outAmount), receiveDecimals) : quoting ? "…" : "0";
  const impact = quote?.priceImpactPct == null ? null : Number(quote.priceImpactPct);
  const impactLevel = impact == null ? "unknown" : priceImpactLevel(impact);
  const fresh = quoteFresh(quotedAt, Date.now());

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

  const flip = () => {
    setPay(receive === "SOL" ? "SOL" : receive);
    setReceive(pay === "SOL" ? "SOL" : pay);
    setAmount("");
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

  return (
    <SafeAreaView style={styles.wrap} edges={["top", "bottom"]}>
      <View style={styles.top}>
        <Pressable onPress={onClose}><Text style={styles.close}>✕</Text></Pressable>
        <Text style={styles.title}>{COPY.swap}</Text>
        <Pressable onPress={() => setSlipOpen(true)}><Text style={styles.slip}>{slippage / 100}%</Text></Pressable>
      </View>
      <Pressable onPress={() => setPicker("pay")} style={styles.card}>
        <Text style={styles.kicker}>{COPY.sell}</Text>
        <View style={styles.cardRow}>
          <Text style={styles.big}>{amount || "0"}</Text>
          <View style={styles.tokenChip}>
            <TokenMark symbol={paySymbol} mint={pay === "SOL" ? WSOL : pay} logo={session.logos[pay]} size={28} />
            <Text style={styles.token}>{paySymbol} ▾</Text>
          </View>
        </View>
        <Text style={styles.usd}>{usdEstimate(amount || "0", pay === "SOL" ? 9 : payToken.decimals, pay, session.prices)}</Text>
        <Text style={styles.bal}>Balance {formatToken(BigInt(payToken.amount || "0"), payToken.decimals)}</Text>
      </Pressable>
      <Pressable onPress={flip} style={styles.flip}><Text style={styles.flipText}>⇅</Text></Pressable>
      <Pressable onPress={() => setPicker("receive")} style={styles.card}>
        <Text style={styles.kicker}>{COPY.buy}</Text>
        <View style={styles.cardRow}>
          <Text style={styles.big}>{receiveAmount}</Text>
          <View style={styles.tokenChip}>
            <TokenMark symbol={receiveSymbol} mint={receive === "SOL" ? WSOL : receive} logo={session.logos[receive]} size={28} />
            <Text style={styles.token}>{receiveSymbol} ▾</Text>
          </View>
        </View>
        <Text style={styles.usd}>{usdEstimate(receiveAmount, receiveDecimals, receive, session.prices)}</Text>
      </Pressable>
      {fee ? <Text style={styles.fee}>{fee.label}: {fee.value}</Text> : null}
      {impact != null ? <Text style={[styles.fee, impactLevel !== "ok" && styles.warn]}>Price impact {formatImpact(impact)}</Text> : null}
      {minReceived ? <Text style={styles.fee}>Minimum received {minReceived} {receiveSymbol}</Text> : null}
      {quoting ? <Text style={styles.fee}>{COPY.quoting}</Text> : null}
      {quote ? <Text style={styles.fee}>{routeLabel(quote.routePlan as { swapInfo?: { label?: string } }[])}</Text> : null}
      {!fresh && quote ? <Text style={styles.warn}>Quote expired. Review refreshes it.</Text> : null}
      {unverified ? <Text style={styles.warn}>{COPY.unverified}</Text> : null}
      {session.holder ? <Text style={styles.fee}>{session.holder.statusLine}</Text> : null}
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

      <Modal visible={!!picker} animationType="slide" onRequestClose={() => setPicker(null)}>
        <SafeAreaView style={styles.sheet} edges={["top", "bottom"]}>
          <Text style={styles.title}>Choose a token</Text>
          <Field value={query} onChangeText={setQuery} placeholder={COPY.searchToken} autoCapitalize="none" />
          <ScrollView>
            {choices.map((row) => (
              <Pressable key={`${picker}-${row.mint}-${row.symbol}`} onPress={() => pick(row)} style={styles.pick}>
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
              </Pressable>
            ))}
          </ScrollView>
          <Pressable onPress={() => setPicker(null)}><Text style={styles.close}>Close</Text></Pressable>
        </SafeAreaView>
      </Modal>
      <Modal visible={slipOpen} animationType="slide" transparent onRequestClose={() => setSlipOpen(false)}>
        <View style={styles.scrim}>
          <View style={styles.slipSheet}>
            <Text style={styles.title}>{COPY.slippage}</Text>
            <View style={styles.slipRow}>
              {SLIPS.map((bps) => (
                <Pressable key={bps} onPress={() => { setSlippage(bps); setCustomSlip(""); }} style={[styles.slipBtn, slippage === bps && styles.slipOn]}>
                  <Text style={styles.token}>{bps / 100}%</Text>
                </Pressable>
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
            <Pressable onPress={() => setSlipOpen(false)}><Text style={styles.close}>Close</Text></Pressable>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

export { QUOTE_TTL_MS };

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground, padding: 16 },
  top: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 12 },
  close: { color: colors.text, fontSize: 18, textAlign: "center", marginTop: 10 },
  title: { color: colors.text, fontWeight: "700", fontSize: 16 },
  slip: { color: colors.focus, fontWeight: "700" },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, padding: 16 },
  cardRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 12, marginTop: 6 },
  kicker: { color: colors.subtle, fontSize: 12, fontWeight: "700" },
  big: { color: colors.text, fontSize: 36, fontWeight: "700", flex: 1 },
  tokenChip: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: colors.raised, borderRadius: radius.md, paddingHorizontal: 10, paddingVertical: 8 },
  token: { color: colors.text, fontWeight: "700" },
  usd: { color: colors.muted, marginTop: 6, fontSize: 13 },
  bal: { color: colors.muted, marginTop: 4, fontSize: 12 },
  flip: { alignSelf: "center", width: 40, height: 40, borderRadius: 20, backgroundColor: colors.raised, alignItems: "center", justifyContent: "center", marginVertical: -8, zIndex: 2, borderWidth: 1, borderColor: colors.lineStrong },
  flipText: { color: colors.text, fontSize: 18 },
  fee: { color: colors.soft, textAlign: "center", marginTop: 8, fontSize: 13 },
  warn: { color: colors.warning, textAlign: "center", marginTop: 6, fontSize: 12 },
  spacer: { flex: 1 },
  sheet: { flex: 1, backgroundColor: colors.ground, padding: 16, paddingTop: 28 },
  pick: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.line },
  scrim: { flex: 1, backgroundColor: colors.trayScrim, justifyContent: "flex-end" },
  slipSheet: { backgroundColor: colors.surface, padding: 16, borderTopLeftRadius: 16, borderTopRightRadius: 16 },
  slipRow: { flexDirection: "row", gap: 8, marginVertical: 12 },
  slipBtn: { flex: 1, height: 40, borderRadius: 8, borderWidth: 1, borderColor: colors.lineStrong, alignItems: "center", justifyContent: "center" },
  slipOn: { borderColor: colors.violetLine, backgroundColor: colors.violetSoft },
  custom: { height: 48, borderRadius: 8, borderWidth: 1, borderColor: colors.lineStrong, color: colors.text, paddingHorizontal: 12, marginBottom: 12 },
});
