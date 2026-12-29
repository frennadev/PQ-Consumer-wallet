import { StyleSheet, Text, View } from "react-native";
import { colors, radius } from "../theme";
import { SpringPressable } from "./motion";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "back"] as const;

export function Keypad({ onKey }: { onKey: (key: string) => void }) {
  return (
    <View style={styles.grid}>
      {KEYS.map((key) => (
        <SpringPressable key={key} onPress={() => onKey(key)} style={styles.key}>
          <Text style={styles.label}>{key === "back" ? "⌫" : key}</Text>
        </SpringPressable>
      ))}
    </View>
  );
}

export function PercentRow({ onPick }: { onPick: (pct: number) => void }) {
  return (
    <View style={styles.pcts}>
      {[25, 50, 75, 100].map((pct) => (
        <SpringPressable key={pct} onPress={() => onPick(pct)} style={styles.pct}>
          <Text style={styles.pctText}>{pct === 100 ? "Max" : `${pct}%`}</Text>
        </SpringPressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap" },
  key: { width: "33.33%", height: 56, alignItems: "center", justifyContent: "center" },
  label: { color: colors.text, fontSize: 26, fontWeight: "500" },
  pcts: { flexDirection: "row", gap: 8, marginBottom: 8 },
  pct: {
    flex: 1,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: colors.raised,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: "center",
    justifyContent: "center",
  },
  pctText: { color: colors.text, fontSize: 13, fontWeight: "700" },
});
