import { useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { searchMarket, type MarketToken } from "../chain/market";
import type { TokenRow } from "../chain/tokens";
import { domainOf, filterDapps, normalizeDappUrl } from "../dapp/catalog";
import { useSession } from "../state/session";
import { useWatch } from "../state/watch";
import { colors, gutter } from "../theme";
import { CoinRow } from "../ui/money";
import { Bone, Press } from "../ui/motion";
import { Field, Row, Section } from "../ui/primitives";
import { Icon } from "../ui/icons";
import { T } from "../ui/text";
import { SiteMark } from "../ui/SiteMark";
import { MarketRow } from "./Market";

/** One box for everything: your coins, any coin, any app. */
export function Search({ onClose, onToken, onMarket, onApp }: { onClose: () => void; onToken: (row: TokenRow) => void; onMarket: (row: MarketToken) => void; onApp: (url: string, title?: string) => void }) {
  const session = useSession();
  const insets = useSafeAreaInsets();
  const { has, toggle } = useWatch();
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<MarketToken[] | null>(null);
  const needle = query.trim();
  const low = needle.toLowerCase();
  useEffect(() => {
    setRows(null);
    if (!needle) return;
    let live = true;
    const timer = setTimeout(() => { void searchMarket(needle).then((next) => { if (live) setRows(next.slice(0, 12)); }).catch(() => { if (live) setRows([]); }); }, 220);
    return () => { live = false; clearTimeout(timer); };
  }, [needle]);
  const mine = (session.overview?.tokens ?? []).filter((row) => !low || row.symbol.toLowerCase().includes(low) || row.name.toLowerCase().includes(low)).slice(0, 5);
  const apps = filterDapps(needle, "All").slice(0, needle ? 4 : 5);
  const site = needle.includes(".") ? normalizeDappUrl(needle) : null;
  // An app you typed the name of comes before the many coins that share it.
  const named = !!needle && apps.some((app) => app.name.toLowerCase().startsWith(low));
  const appList = apps.length ? <Section title="Apps">{apps.map((app, i) => <Row key={app.url} lead={<SiteMark url={app.url} name={app.name} size={44} />} title={app.name} sub={app.blurb} last={i === apps.length - 1} onPress={() => onApp(app.url, app.name)} />)}</Section> : null;
  return (
    <View style={{ flex: 1, paddingTop: insets.top + 8 }}>
      <View style={{ paddingLeft: gutter, paddingRight: 8, flexDirection: "row", alignItems: "center", gap: 4 }}>
        <View style={{ flex: 1 }}><Field autoFocus value={query} onChangeText={setQuery} placeholder="Coins and apps" autoCapitalize="none" autoCorrect={false} returnKeyType="search" /></View>
        <Press label="Close search" onPress={onClose} style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}><Icon name="x" size={22} color={colors.soft} /></Press>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: gutter, paddingTop: 16, paddingBottom: insets.bottom + 40, gap: 24 }}>
        {site ? <Row icon="globe" title={`Open ${domainOf(site)}`} last onPress={() => onApp(site)} /> : null}
        {mine.length ? <Section title="Your coins">{mine.map((row, i) => <CoinRow key={row.mint} token={row} prices={session.prices} changes={session.changes} logo={session.logos[row.mint]} hidden={session.meta.hideBalance} last={i === mine.length - 1} onPress={() => onToken(row)} />)}</Section> : null}
        {named ? appList : null}
        {needle && !rows ? <Section title="All coins">{[0, 1, 2].map((i) => <View key={i} style={{ height: 74, flexDirection: "row", alignItems: "center", gap: 14 }}><Bone w={44} h={44} r={22} /><Bone w="46%" /></View>)}</Section> : null}
        {rows?.length ? <Section title="All coins">{rows.map((row) => <MarketRow key={row.mint} token={row} on={has(row.mint)} onPress={onMarket} onStar={toggle} />)}</Section> : null}
        {named ? null : appList}
        {needle && rows && !rows.length && !mine.length && !apps.length && !site ? <T v="body" center style={{ paddingVertical: 60 }}>Nothing found for “{needle}”.</T> : null}
      </ScrollView>
    </View>
  );
}
