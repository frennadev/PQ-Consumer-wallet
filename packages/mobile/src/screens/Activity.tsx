import { memo, useState } from "react";
import { Linking, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSharedValue } from "react-native-reanimated";
import { activityAmount, activityKind, activityParty, activityUsd, groupActivityByDate, type ActivityItem, type ActivityKind } from "../chain/activity";
import { explorerFor, infoOf } from "../chain/networks";
import { COPY } from "../copy";
import { useSession } from "../state/session";
import { colors, dockPad, gutter } from "../theme";
import { Art } from "../ui/glass";
import { Icon, type IconName } from "../ui/icons";
import { Bone, Press, Rise, Segments } from "../ui/motion";
import { Pager } from "../ui/Pager";
import { Button } from "../ui/primitives";
import { Line } from "../ui/SignPreview";
import { T } from "../ui/text";
import { useCopy } from "../ui/toast";

const LOOK: Record<ActivityKind, { icon: IconName; name: string; color: string; bg: string }> = {
  received: { icon: "receive", name: "Received", color: colors.success, bg: colors.successSoft },
  sent: { icon: "send", name: "Sent", color: colors.text, bg: colors.raised },
  swapped: { icon: "swap", name: "Swapped", color: colors.text, bg: colors.raised },
  vault: { icon: "shieldCheck", name: "Vault", color: colors.focus, bg: colors.violetSoft },
  failed: { icon: "alert", name: "Failed", color: colors.danger, bg: colors.dangerSoft },
};
/** The reader calls anything it cannot place a vault transaction. On an account without a vault that is just an app at work. */
function lookOf(row: ActivityItem, vault: boolean) {
  const kind = activityKind(row);
  if (kind === "vault" && row.title === "Quantum protection on") return { ...LOOK.vault, name: "Protected" };
  return kind === "vault" && (!vault || row.network) ? { icon: "plug" as IconName, name: "App", color: colors.text, bg: colors.raised } : LOOK[kind];
}
const nameOf = (row: ActivityItem, vault: boolean) => (row.title === "Vault transaction" && !vault ? "App transaction" : row.title);
const clock = (time: number | null) => (time == null ? "" : new Date(time).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }));
const FILTERS = [{ id: "all", label: "All" }, { id: "received", label: "In" }, { id: "sent", label: "Out" }, { id: "swapped", label: "Swaps" }] as const;
type Filter = (typeof FILTERS)[number]["id"];

export const ActivityRow = memo(function ActivityRow({ row, prices, hidden, last, vault = false, onPress }: { row: ActivityItem; vault?: boolean; prices: Record<string, number>; hidden?: boolean; last?: boolean; onPress: () => void }) {
  const kind = activityKind(row);
  const look = lookOf(row, vault);
  const amount = activityAmount(row);
  const plain = amount === row.title;
  const usd = activityUsd(row, prices);
  const party = activityParty(row);
  const sub = kind === "received" ? `From ${party}` : kind === "sent" ? `To ${party}` : [/\w{20,}/.test(row.detail) ? "" : row.detail, row.pending ? "On its way" : clock(row.time)].filter(Boolean).join("  ") || party;
  return (
    <Press onPress={onPress} scale={0.985} label={`${row.title}. ${sub}`} style={{ minHeight: 72, flexDirection: "row", alignItems: "center", gap: 14, borderBottomWidth: last ? 0 : 1, borderBottomColor: colors.line }}>
      <View style={{ width: 44, height: 44, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: look.bg }}><Icon name={look.icon} size={21} color={look.color} />{row.network ? <View style={{ position: "absolute", right: -4, bottom: -4, width: 19, height: 19, borderRadius: 6.5, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.lineStrong, alignItems: "center", justifyContent: "center" }}><Icon name={infoOf(row.network).icon} size={12} color={colors.text} /></View> : null}</View>
      <View style={{ flex: 1, gap: 3 }}><T v="row" numberOfLines={1}>{plain ? nameOf(row, vault) : look.name}</T><T v="small" numberOfLines={1}>{sub}</T></View>
      {plain ? null : (
        <View style={{ alignItems: "flex-end", gap: 3 }}>
          <T v="row" c={kind === "received" ? colors.success : undefined} style={{ fontVariant: ["tabular-nums"] }}>{hidden ? "••••" : amount}</T>
          {usd && !hidden ? <T v="small">{usd}</T> : null}
        </View>
      )}
    </Press>
  );
});

export function Activity({ onReceive, onRow }: { onReceive: () => void; onRow: (row: ActivityItem) => void }) {
  const insets = useSafeAreaInsets();
  const [index, setIndex] = useState(0);
  const at = useSharedValue(0);
  return (
    <View style={{ flex: 1, paddingTop: insets.top + 10 }}>
      <View style={{ paddingHorizontal: gutter, gap: 14, paddingBottom: 12 }}>
        <T v="display" accessibilityRole="header">{COPY.activity}</T>
        <Segments items={FILTERS} value={FILTERS[index]!.id} onChange={(id) => setIndex(FILTERS.findIndex((item) => item.id === id))} follow={at} />
      </View>
      <Pager count={FILTERS.length} index={index} onIndex={setIndex} at={at} render={(i) => <ActivityList filter={FILTERS[i]!.id} onReceive={onReceive} onRow={onRow} />} />
    </View>
  );
}

function ActivityList({ filter, onReceive, onRow }: { filter: Filter; onReceive: () => void; onRow: (row: ActivityItem) => void }) {
  const session = useSession();
  const insets = useSafeAreaInsets();
  const rows = session.activity?.filter((row) => filter === "all" || activityKind(row) === filter) ?? null;
  return (
    <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: gutter, paddingBottom: dockPad + insets.bottom, flexGrow: 1 }}>
      {rows == null ? [0, 1, 2, 3, 4].map((i) => <View key={i} style={{ height: 72, flexDirection: "row", alignItems: "center", gap: 14 }}><Bone w={44} h={44} r={14} /><View style={{ gap: 9, flex: 1 }}><Bone w="42%" /><Bone w="26%" h={11} /></View><Bone w={72} /></View>) : null}
      {rows && !rows.length ? (
        <View style={{ flex: 1, justifyContent: "center", gap: 12, paddingBottom: 30 }}>
          <Art name="empty" size={150} />
          <T v="headline" center>{session.error ? "Can’t load this right now" : filter === "all" ? COPY.emptyActivityTitle : "Nothing here yet"}</T>
          {session.error ? <Button kind="secondary" style={{ alignSelf: "center", paddingHorizontal: 30, marginTop: 8 }} icon="rotate" label="Try again" onPress={() => void session.refresh()} /> : <><T v="body" center>{filter === "sent" ? "What you send shows up here." : filter === "swapped" ? "Your swaps show up here." : "Your first coin shows up here."}</T>
          {filter === "all" || filter === "received" ? <Button style={{ alignSelf: "center", paddingHorizontal: 30, marginTop: 8 }} icon="receive" label={COPY.receive} onPress={onReceive} /> : null}</>}
        </View>
      ) : null}
      {rows ? groupActivityByDate(rows).map((group, i) => (
        <Rise key={group.label} index={i} style={{ marginTop: i ? 22 : 8 }}>
          <T v="label" c={colors.muted} accessibilityRole="header" style={{ marginBottom: 2 }}>{group.label}</T>
          {group.rows.map((row, n) => <ActivityRow key={row.signature} row={row} prices={session.prices} hidden={session.meta.hideBalance} vault={session.wallet?.kind === "vault"} last={n === group.rows.length - 1} onPress={() => onRow(row)} />)}
        </Rise>
      )) : null}
    </ScrollView>
  );
}

export function ActivityDetail({ row }: { row: ActivityItem }) {
  const session = useSession();
  const copy = useCopy();
  const vault = session.wallet?.kind === "vault";
  const look = lookOf(row, vault);
  const amount = activityAmount(row) === row.title ? nameOf(row, vault) : activityAmount(row);
  const usd = activityUsd(row, session.prices);
  const party = row.detail.match(/^(To|From)\s+(\S+)/);
  return (
    <View style={{ gap: 18 }}>
      <View style={{ alignItems: "center", gap: 10, paddingVertical: 10 }}>
        <View style={{ width: 68, height: 68, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: look.bg }}><Icon name={look.icon} size={31} color={look.color} /></View>
        <T v="result" center adjustsFontSizeToFit numberOfLines={2}>{amount}</T>
        {usd ? <T v="row" c={colors.muted}>{usd}</T> : null}
      </View>
      <View>
        <Line label="Status" value={row.status === "failed" ? "Failed" : row.pending ? "On its way" : "Done"} tone={row.status === "failed" ? colors.danger : row.pending ? undefined : colors.success} />
        <Line label="Network" value={infoOf(row.network ?? "solana").label} />
        {row.time != null ? <Line label="When" value={new Date(row.time).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} /> : null}
        {party ? <Line label={party[1]!} value={activityParty(row)} /> : row.detail && !/\w{20,}/.test(row.detail) ? <Line label="Details" value={row.detail} /> : null}
      </View>
      <View style={{ gap: 10 }}>
        <Button icon="external" label="View on the explorer" onPress={() => void Linking.openURL(explorerFor(row.network ?? "solana", "tx", row.signature))} />
        <Button kind="secondary" icon="copy" label="Copy transaction ID" onPress={() => copy(row.signature)} />
      </View>
    </View>
  );
}
