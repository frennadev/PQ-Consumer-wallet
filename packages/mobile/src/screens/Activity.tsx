import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { COPY } from "../copy";
import { explorerTx } from "../chain/config";
import { useSession } from "../state/session";
import { colors, dockPad } from "../theme";

export function Activity() {
  const session = useSession();
  return (
    <View style={styles.wrap}>
      <Text style={styles.title}>{COPY.activity}</Text>
      <ScrollView contentContainerStyle={{ paddingBottom: dockPad }}>
        {session.activity.length === 0 ? <Text style={styles.empty}>{COPY.emptyActivity}</Text> : null}
        {session.activity.map((row) => (
          <Pressable key={row.signature} onPress={() => Linking.openURL(explorerTx(row.signature))} style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.rowTitle}>{row.title}</Text>
              <Text style={styles.sub}>{row.detail}</Text>
              <Text style={styles.sub}>{row.time ? new Date(row.time).toLocaleString() : `Slot ${row.slot}`}</Text>
            </View>
            <Text style={[styles.status, row.status === "failed" && styles.fail]}>{row.status}</Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground, padding: 16, paddingTop: 18 },
  title: { color: colors.text, fontSize: 22, fontWeight: "700", marginBottom: 12 },
  empty: { color: colors.muted },
  row: { flexDirection: "row", paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.line, gap: 10 },
  rowTitle: { color: colors.text, fontWeight: "700" },
  sub: { color: colors.muted, fontSize: 12, marginTop: 2 },
  status: { color: colors.success, fontWeight: "700", textTransform: "capitalize" },
  fail: { color: colors.danger },
});
