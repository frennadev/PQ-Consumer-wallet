import { StyleSheet, Text, View } from "react-native";
import { NO_BALANCE_CHANGES, type SignPreviewJson } from "../../../extension/src/shared/solana-preview";
import { colors, radius } from "../theme";

export function SignPreviewCard({
  preview,
  loading,
  swapFee,
}: {
  preview: SignPreviewJson | null;
  loading: boolean;
  swapFee?: { label: string; value: string } | null;
}) {
  if (loading || !preview) {
    return (
      <View style={styles.card}>
        <Text style={styles.muted}>Simulating…</Text>
      </View>
    );
  }
  const quiet = preview.status === "ok" && preview.changes.length === 0;
  return (
    <View>
      {preview.warnings.map((warning) => (
        <View key={`${warning.code}:${warning.text}`} style={[styles.banner, warning.level === "danger" ? styles.danger : styles.warn]}>
          <Text style={styles.bannerText}>{warning.text}</Text>
        </View>
      ))}
      <View style={styles.card}>
        {preview.changes.map((change) => (
          <View key={`${change.mint}:${change.direction}`} style={styles.row}>
            <Text style={styles.label}>{change.direction === "out" ? "You send" : "You receive"}</Text>
            <Text style={styles.value}>
              {change.direction === "out" ? "−" : "+"}
              {change.text}
            </Text>
          </View>
        ))}
        {quiet ? <Text style={styles.muted}>{NO_BALANCE_CHANGES}</Text> : null}
        {swapFee ? (
          <View style={styles.row}>
            <Text style={styles.label}>{swapFee.label}</Text>
            <Text style={styles.value}>{swapFee.value}</Text>
          </View>
        ) : null}
        {preview.feeText ? (
          <View style={styles.row}>
            <Text style={styles.label}>{preview.feeLamports === "0" ? "Network fee" : "Estimated network fee"}</Text>
            <Text style={styles.value}>{preview.feeText}</Text>
          </View>
        ) : null}
        {preview.feeNote ? <Text style={styles.note}>{preview.feeNote}</Text> : null}
        {preview.expiry ? (
          <View style={styles.row}>
            <Text style={styles.label}>Expires</Text>
            <Text style={styles.value}>{preview.expiry.label}</Text>
          </View>
        ) : null}
        {preview.decoded?.map((row, index) => (
          <View key={`${row.program}:${row.title}:${index}`} style={{ marginTop: 8 }}>
            <Text style={styles.value}>{row.title}</Text>
            <Text style={styles.muted}>{row.detail}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, padding: 14, marginTop: 8 },
  row: { flexDirection: "row", justifyContent: "space-between", gap: 12, marginBottom: 8 },
  label: { color: colors.muted, fontSize: 13, flex: 1 },
  value: { color: colors.text, fontWeight: "700", fontSize: 13 },
  muted: { color: colors.muted, fontSize: 13 },
  note: { color: colors.subtle, fontSize: 12, marginTop: 4 },
  banner: { borderRadius: radius.md, padding: 10, marginBottom: 8 },
  warn: { backgroundColor: colors.warningSoft },
  danger: { backgroundColor: colors.dangerSoft },
  bannerText: { color: colors.text, fontSize: 13 },
});
