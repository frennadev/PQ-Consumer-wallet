import { Linking, ScrollView, StyleSheet, Text, View } from "react-native";
import { COPY } from "../copy";
import { explorerTx } from "../chain/config";
import {
  activityAmount,
  activityKind,
  activityParty,
  activityUsd,
  groupActivityByDate,
  type ActivityKind,
} from "../chain/activity";
import { useSession } from "../state/session";
import { colors, dockPad, radius } from "../theme";
import { ExploreIcon, ReceiveIcon, SendIcon, ShieldIcon, SwapIcon } from "../ui/icons";
import { FadeSlideIn, SpringPressable } from "../ui/motion";

function KindBadge({ kind }: { kind: ActivityKind }) {
  const tone =
    kind === "sent" || kind === "failed"
      ? { bg: colors.dangerSoft, fg: colors.coral }
      : kind === "received"
        ? { bg: colors.successSoft, fg: colors.success }
        : kind === "swapped"
          ? { bg: colors.violetSoft, fg: colors.violet }
          : { bg: "rgba(167,139,250,0.16)", fg: colors.amethystSoft };
  return (
    <View style={[styles.badge, { backgroundColor: tone.bg }]}>
      {kind === "sent" || kind === "failed" ? <SendIcon size={16} color={tone.fg} /> : null}
      {kind === "received" ? <ReceiveIcon size={16} color={tone.fg} /> : null}
      {kind === "swapped" ? <SwapIcon size={16} color={tone.fg} /> : null}
      {kind === "vault" ? <ShieldIcon size={16} color={tone.fg} /> : null}
    </View>
  );
}

export function Activity({ onReceive, onExplore }: { onReceive: () => void; onExplore: () => void }) {
  const session = useSession();
  const groups = groupActivityByDate(session.activity);

  return (
    <View style={styles.wrap}>
      <Text style={styles.title}>{COPY.activity}</Text>
      <ScrollView contentContainerStyle={{ paddingBottom: dockPad }}>
        {session.activity.length === 0 ? (
          <FadeSlideIn>
            <View style={styles.empty}>
              <View style={styles.emptyIcon}>
                <SwapIcon size={22} color={colors.amethystSoft} />
              </View>
              <Text style={styles.emptyTitle}>{COPY.emptyActivityTitle}</Text>
              <Text style={styles.emptyLede}>{COPY.emptyActivityLede}</Text>
              <View style={styles.emptyActions}>
                <SpringPressable onPress={onReceive} style={styles.pillPrimary}>
                  <Text style={styles.pillPrimaryText}>{COPY.receiveSol}</Text>
                </SpringPressable>
                <SpringPressable onPress={onExplore} style={styles.pillGhost}>
                  <ExploreIcon size={14} color={colors.text} />
                  <Text style={styles.pillGhostText}>{COPY.exploreDapps}</Text>
                </SpringPressable>
              </View>
            </View>
          </FadeSlideIn>
        ) : null}
        {groups.map((group, groupIndex) => (
          <FadeSlideIn key={group.label} index={groupIndex}>
            <Text style={styles.section}>{group.label}</Text>
            <View style={styles.card}>
              {group.rows.map((row, index) => {
                const kind = activityKind(row);
                const usd = activityUsd(row, session.prices);
                return (
                  <SpringPressable
                    key={row.signature}
                    onPress={() => Linking.openURL(explorerTx(row.signature))}
                    style={[styles.row, index === group.rows.length - 1 && styles.rowLast]}
                  >
                    <KindBadge kind={kind} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.rowTitle}>{row.title}</Text>
                      <Text style={styles.sub}>{activityParty(row)}</Text>
                    </View>
                    <View style={{ alignItems: "flex-end" }}>
                      <Text style={[styles.amount, kind === "received" && styles.amountIn, kind === "sent" && styles.amountOut]}>
                        {activityAmount(row)}
                      </Text>
                      {usd ? <Text style={styles.sub}>{usd}</Text> : <Text style={[styles.status, row.status === "failed" && styles.fail]}>{row.status}</Text>}
                    </View>
                  </SpringPressable>
                );
              })}
            </View>
          </FadeSlideIn>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground, padding: 16, paddingTop: 18 },
  title: { color: colors.text, fontSize: 22, fontWeight: "700", marginBottom: 12 },
  section: { color: colors.subtle, fontSize: 11, letterSpacing: 1.1, fontWeight: "700", marginBottom: 8, marginTop: 6 },
  card: {
    backgroundColor: colors.glass,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: 12,
    marginBottom: 10,
  },
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.line },
  rowLast: { borderBottomWidth: 0 },
  badge: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  rowTitle: { color: colors.text, fontWeight: "700" },
  sub: { color: colors.muted, fontSize: 12, marginTop: 2 },
  amount: { color: colors.text, fontWeight: "700", fontVariant: ["tabular-nums"] },
  amountIn: { color: colors.success },
  amountOut: { color: colors.coral },
  status: { color: colors.success, fontWeight: "700", textTransform: "capitalize", fontSize: 12, marginTop: 2 },
  fail: { color: colors.danger },
  empty: {
    marginTop: 24,
    backgroundColor: colors.glass,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.violetLine,
    padding: 22,
    alignItems: "center",
  },
  emptyIcon: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: colors.violetSoft,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  emptyTitle: { color: colors.text, fontSize: 18, fontWeight: "700" },
  emptyLede: { color: colors.muted, textAlign: "center", marginTop: 6, lineHeight: 18 },
  emptyActions: { flexDirection: "row", gap: 8, marginTop: 16 },
  pillPrimary: { backgroundColor: colors.primaryBg, borderRadius: radius.pill, paddingHorizontal: 14, height: 40, alignItems: "center", justifyContent: "center" },
  pillPrimaryText: { color: colors.primaryText, fontWeight: "700" },
  pillGhost: {
    flexDirection: "row",
    gap: 6,
    borderRadius: radius.pill,
    paddingHorizontal: 14,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.surface,
  },
  pillGhostText: { color: colors.text, fontWeight: "700" },
});
