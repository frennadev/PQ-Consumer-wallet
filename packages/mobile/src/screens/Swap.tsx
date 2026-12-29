import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { COPY } from "../copy";
import { applyKey, percentOf } from "../amount";
import { WSOL } from "../../../extension/src/shared/solana-net";
import { formatToken, parseDecimal, popularMints } from "../../../extension/src/shared/solana-ux";
import { decimalsFor, symbolFor } from "../chain/tokens";
import { feePreviewLine, jupiterQuote, swapFromVault, type SwapQuote } from "../chain/vault";
import { swapFromImported } from "../chain/imported";
import { clusterMeta } from "../chain/config";
import { useSession } from "../state/session";
import { colors, radius } from "../theme";
import { Keypad, PercentRow } from "../ui/Keypad";
import { ErrorText, PrimaryButton } from "../ui/primitives";

export function Swap({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const tokens = session.overview?.tokens ?? [];
  const popular = popularMints(clusterMeta().usdc);
  const [pay, setPay] = useState("SOL");
  const [receive, setReceive] = useState(clusterMeta().usdc);
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState<SwapQuote | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState<"pay" | "receive" | null>(null);
  const payToken = tokens.find((row) => row.mint === pay) ?? { mint: pay, amount: "0", decimals: pay === "SOL" ? 9 : 6, symbol: pay === "SOL" ? "SOL" : "token" };
  const receiveDecimals = receive === "SOL" || receive === WSOL ? 9 : popular.find((row) => row.mint === receive)?.decimals ?? tokens.find((row) => row.mint === receive)?.decimals ?? decimalsFor(receive);
  const receiveSymbol = receive === "SOL" || receive === WSOL ? "SOL" : popular.find((row) => row.mint === receive)?.symbol ?? tokens.find((row) => row.mint === receive)?.symbol ?? symbolFor(receive);

  useEffect(() => {
    const rawPay = pay === "SOL" ? WSOL : pay;
    const rawReceive = receive === "SOL" ? WSOL : receive;
    if (!amount || Number(amount) <= 0) {
      setQuote(null);
      return;
    }
    const handle = setTimeout(() => {
      const decimals = pay === "SOL" ? 9 : payToken.decimals;
      const raw = parseDecimal(amount, decimals);
      if (raw == null || raw <= 0n) {
        setQuote(null);
        return;
      }
      jupiterQuote(session.vaultKeys(), rawPay, rawReceive, raw.toString())
        .then(setQuote)
        .catch((err) => setError(err instanceof Error ? err.message : String(err)));
    }, 450);
    return () => clearTimeout(handle);
  }, [amount, pay, receive, payToken.decimals, session]);

  const flip = () => {
    setPay(receive === clusterMeta().usdc ? receive : receive === "SOL" ? "SOL" : receive);
    setReceive(pay === "SOL" ? "SOL" : pay);
    setAmount("");
    setQuote(null);
  };

  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      if (session.wallet?.kind === "vault") {
        const keys = session.vaultKeys();
        if (!keys) throw new Error("Unlock the wallet first.");
        await swapFromVault(keys, amount, pay, receive);
      } else {
        const secret = session.importedSecret();
        if (!secret || !session.wallet) throw new Error("Unlock the wallet first.");
        await swapFromImported(secret, session.wallet.address, amount, pay, receive);
      }
      await session.refresh();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const fee = feePreviewLine(quote);

  return (
    <View style={styles.wrap}>
      <View style={styles.top}>
        <Pressable onPress={onClose}><Text style={styles.close}>✕</Text></Pressable>
        <Text style={styles.title}>{COPY.swap}</Text>
        <View style={{ width: 20 }} />
      </View>
      <Pressable onPress={() => setPicker("pay")} style={styles.card}>
        <Text style={styles.kicker}>{COPY.sell}</Text>
        <Text style={styles.big}>{amount || "0"}</Text>
        <Text style={styles.token}>{pay === "SOL" ? "SOL" : payToken.symbol} ▾</Text>
        <Text style={styles.bal}>Balance {formatToken(BigInt(payToken.amount || "0"), payToken.decimals)}</Text>
      </Pressable>
      <Pressable onPress={flip} style={styles.flip}><Text style={styles.flipText}>⇅</Text></Pressable>
      <Pressable onPress={() => setPicker("receive")} style={styles.card}>
        <Text style={styles.kicker}>{COPY.buy}</Text>
        <Text style={styles.big}>{quote ? formatToken(BigInt(quote.outAmount), receiveDecimals) : "0"}</Text>
        <Text style={styles.token}>{receiveSymbol} ▾</Text>
      </Pressable>
      {fee ? <Text style={styles.fee}>{fee.label}: {fee.value}</Text> : null}
      {session.holder ? <Text style={styles.fee}>{session.holder.statusLine}</Text> : null}
      <ErrorText>{error}</ErrorText>
      <PercentRow onPick={(pct) => setAmount(percentOf(BigInt(payToken.amount || "0"), pct, payToken.decimals))} />
      <Keypad onKey={(key) => setAmount((cur) => applyKey(cur, key, payToken.decimals))} />
      <PrimaryButton label={busy ? "Swapping…" : COPY.swap} disabled={busy || !quote} onPress={submit} />

      {picker ? (
        <View style={styles.sheet}>
          <Text style={styles.title}>Choose a token</Text>
          {[{ mint: "SOL", symbol: "SOL" }, ...popular.filter((row) => row.mint !== "SOL"), ...tokens.filter((row) => row.mint !== "SOL")].map((row) => (
            <Pressable
              key={`${picker}-${row.mint}-${row.symbol}`}
              onPress={() => {
                if (picker === "pay") setPay(row.mint);
                else setReceive(row.mint);
                setPicker(null);
              }}
              style={styles.pick}
            >
              <Text style={styles.token}>{row.symbol}</Text>
            </Pressable>
          ))}
          <Pressable onPress={() => setPicker(null)}><Text style={styles.close}>Close</Text></Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground, padding: 16 },
  top: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 12 },
  close: { color: colors.text, fontSize: 18 },
  title: { color: colors.text, fontWeight: "700", fontSize: 16 },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, padding: 16 },
  kicker: { color: colors.subtle, fontSize: 12, fontWeight: "700" },
  big: { color: colors.text, fontSize: 36, fontWeight: "700", marginTop: 6 },
  token: { color: colors.text, fontWeight: "700", marginTop: 6 },
  bal: { color: colors.muted, marginTop: 4, fontSize: 12 },
  flip: { alignSelf: "center", width: 40, height: 40, borderRadius: 20, backgroundColor: colors.raised, alignItems: "center", justifyContent: "center", marginVertical: -8, zIndex: 2, borderWidth: 1, borderColor: colors.lineStrong },
  flipText: { color: colors.text, fontSize: 18 },
  fee: { color: colors.soft, textAlign: "center", marginTop: 8, fontSize: 13 },
  sheet: { ...StyleSheet.absoluteFill, backgroundColor: colors.ground, padding: 16, paddingTop: 28 },
  pick: { paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.line },
});
