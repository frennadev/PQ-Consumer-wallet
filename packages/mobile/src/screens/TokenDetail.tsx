import { useEffect, useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Svg, { Polyline } from "react-native-svg";
import * as Clipboard from "expo-clipboard";
import { COPY } from "../copy";
import { formatUsd, shortAddress } from "../amount";
import { explorerAddress } from "../chain/config";
import { tokenChart } from "../chain/token-meta";
import { closeTokenAccount } from "../chain/close-token";
import { canCloseTokenAccount, formatToken } from "../../../extension/src/shared/solana-ux";
import { WSOL } from "../../../extension/src/shared/solana-net";
import { useSession } from "../state/session";
import { colors, radius } from "../theme";
import { TokenMark } from "../ui/TokenMark";
import { ErrorText, PrimaryButton } from "../ui/primitives";
import type { TokenRow } from "../chain/tokens";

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
  const [chart, setChart] = useState<number[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const price = session.prices[mint];
  const usd = price == null ? null : formatUsd((Number(token.amount) / 10 ** token.decimals) * price);
  const canClose =
    session.wallet?.kind === "vault" &&
    canCloseTokenAccount({ chain: "solana", mint, native: token.mint === "SOL", amount: BigInt(token.amount || "0") });

  useEffect(() => {
    let live = true;
    setChart(null);
    tokenChart(mint)
      .then((rows) => {
        if (live) setChart(rows);
      })
      .catch(() => {
        if (live) setChart([]);
      });
    return () => {
      live = false;
    };
  }, [mint]);

  const points =
    chart && chart.length > 1
      ? chart
          .map((n, i) => {
            const min = Math.min(...chart);
            const max = Math.max(...chart);
            const x = (i / (chart.length - 1)) * 320;
            const y = max === min ? 28 : 48 - ((n - min) / (max - min)) * 36;
            return `${x.toFixed(1)},${y.toFixed(1)}`;
          })
          .join(" ")
      : "";

  return (
    <View style={styles.wrap}>
      <Pressable onPress={onClose}>
        <Text style={styles.close}>✕</Text>
      </Pressable>
      <View style={styles.head}>
        <TokenMark symbol={token.symbol} mint={mint} logo={session.logos[token.mint]} size={48} />
        <Text style={styles.amount}>
          {formatToken(BigInt(token.amount || "0"), token.decimals)} {token.symbol}
        </Text>
        {usd ? <Text style={styles.usd}>{usd}</Text> : null}
      </View>
      <View style={styles.chart}>
        {points ? (
          <Svg width="100%" height={56} viewBox="0 0 320 56">
            <Polyline fill="none" stroke={colors.violet} strokeWidth="2" points={points} />
          </Svg>
        ) : (
          <Text style={styles.chartNote}>{chart == null ? COPY.chartLoading : COPY.chartUnavailable}</Text>
        )}
      </View>
      <ScrollView>
        {token.mint !== "SOL" ? (
          <Pressable onPress={() => Clipboard.setStringAsync(token.mint)} style={styles.row}>
            <Text style={styles.label}>{COPY.tokenAddress}</Text>
            <Text style={styles.value}>{shortAddress(token.mint)}</Text>
          </Pressable>
        ) : null}
        <Pressable onPress={() => Linking.openURL(explorerAddress(token.mint === "SOL" ? session.wallet?.address ?? mint : mint))} style={styles.row}>
          <Text style={styles.label}>Explorer</Text>
          <Text style={styles.link}>View on Solana Explorer</Text>
        </Pressable>
        <View style={styles.actions}>
          <PrimaryButton label={COPY.send} onPress={onSend} />
          <View style={{ height: 8 }} />
          <PrimaryButton label={COPY.swap} onPress={onSwap} />
          <View style={{ height: 8 }} />
          <PrimaryButton label={COPY.receive} onPress={onReceive} />
        </View>
        {canClose ? (
          <Pressable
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
          </Pressable>
        ) : null}
        <ErrorText>{error}</ErrorText>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground, padding: 16, paddingTop: 18 },
  close: { color: colors.text, fontSize: 20 },
  head: { alignItems: "center", marginVertical: 16, gap: 8 },
  amount: { color: colors.text, fontSize: 28, fontWeight: "700" },
  usd: { color: colors.muted },
  chart: { minHeight: 56, justifyContent: "center", marginBottom: 8 },
  chartNote: { color: colors.muted, textAlign: "center", fontSize: 13 },
  row: { paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.line },
  label: { color: colors.muted, fontSize: 12 },
  value: { color: colors.text, fontFamily: "monospace", marginTop: 4 },
  link: { color: colors.focus, marginTop: 4, fontWeight: "700" },
  actions: { marginTop: 16 },
  closeAcct: { marginTop: 16, height: 44, borderRadius: radius.md, borderWidth: 1, borderColor: colors.lineStrong, alignItems: "center", justifyContent: "center" },
  closeAcctText: { color: colors.text, fontWeight: "700" },
});
