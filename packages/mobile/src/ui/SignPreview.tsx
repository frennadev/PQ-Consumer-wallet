import { View } from "react-native";
import { NO_BALANCE_CHANGES, type SignPreviewJson } from "../../../extension/src/shared/solana-preview";
import { colors, radius } from "../theme";
import { Icon } from "./icons";
import { Bone, Press } from "./motion";
import { Notice } from "./primitives";
import { T } from "./text";

export function Line({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 16, paddingVertical: 9 }}>
      <T v="small" style={{ fontSize: 14 }}>{label}</T>
      <T v="label" c={tone} style={{ flex: 1, textAlign: "right", fontSize: 14, fontVariant: ["tabular-nums"] }}>{value}</T>
    </View>
  );
}

/** What the simulated transaction does, in plain words. Same content as the extension's preview. */
export function SignPreviewCard({ preview, loading, swapFee, extra }: { preview: SignPreviewJson | null; loading: boolean; swapFee?: { label: string; value: string } | null; extra?: { label: string; value: string }[] }) {
  const box = { backgroundColor: colors.raised, borderRadius: radius.md, paddingHorizontal: 16, paddingVertical: 7 } as const;
  if (loading || !preview) return <View style={[box, { gap: 14, paddingVertical: 18 }]}><Bone w="70%" /><Bone w="48%" /></View>;
  return (
    <View style={{ gap: 10 }}>
      {preview.warnings.map((warning) => <Notice key={`${warning.code}:${warning.text}`} tone={warning.level === "danger" ? "danger" : "warning"}>{warning.text}</Notice>)}
      <View style={box}>
        {preview.changes.map((change) => <Line key={`${change.mint}:${change.direction}`} label={change.direction === "out" ? "You send" : "You receive"} value={`${change.direction === "out" ? "−" : "+"}${change.text}`} tone={change.direction === "out" ? undefined : colors.success} />)}
        {preview.status === "ok" && preview.changes.length === 0 ? <T v="small" style={{ paddingVertical: 9 }}>{NO_BALANCE_CHANGES}</T> : null}
        {extra?.map((row) => <Line key={row.label} {...row} />)}
        {swapFee ? <Line {...swapFee} /> : null}
        {preview.feeText ? <Line label={preview.feeLamports === "0" ? "Network fee" : "Estimated network fee"} value={preview.feeText} /> : null}
        {preview.feeNote ? <T v="small" c={colors.subtle} style={{ paddingBottom: 9 }}>{preview.feeNote}</T> : null}
        {preview.expiry ? <Line label="Sign within" value={preview.expiry.label.replace(/^~(\d+)s blockhash expiry$/, "about $1 seconds")} /> : null}
        {preview.decoded?.map((row, index) => (
          <View key={`${row.program}:${row.title}:${index}`} style={{ paddingVertical: 9, gap: 2 }}>
            <T v="label">{row.title}{row.complete === false ? " · Not fully decoded" : ""}</T>
            <T v="small" c={row.complete === false ? colors.danger : undefined}>{row.detail}</T>
          </View>
        ))}
      </View>
    </View>
  );
}

/** Required confirmation when the shared preview marks a high-severity warning. */
export function CareAck({ checked, onChange }: { checked: boolean; onChange: (next: boolean) => void }) {
  return (
    <Press
      label="Confirm warning"
      onPress={() => onChange(!checked)}
      style={{ flexDirection: "row", gap: 12, alignItems: "flex-start", padding: 12, borderRadius: radius.md, backgroundColor: colors.dangerSoft }}
    >
      <View style={{ width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: colors.danger, alignItems: "center", justifyContent: "center", backgroundColor: checked ? colors.danger : "transparent" }}>
        {checked ? <Icon name="check" size={14} color={colors.ground} /> : null}
      </View>
      <T v="small" style={{ flex: 1, fontSize: 14, lineHeight: 20 }}>I have read this warning and still want to approve.</T>
    </Press>
  );
}
