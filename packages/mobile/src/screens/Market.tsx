import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { FlatList, View } from "react-native";
import { useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WSOL } from "../../../extension/src/shared/solana-net";
import { formatUsd } from "../amount";
import { MARKET_CATEGORIES, loadMarket, searchMarket, type MarketCategory, type MarketToken } from "../chain/market";
import { marketQuotes } from "../chain/overview";
import { infoOf, networkOf, type SideNetwork } from "../chain/networks";
import { SIDE } from "../chain/side";
import { sideList } from "../chain/side-market";
import { COPY } from "../copy";
import { formatChangePct, formatCompactUsd } from "../price";
import { useSession } from "../state/session";
import { useWatch } from "../state/watch";
import type { WatchedToken } from "../storage/watch";
import { colors, dockPad, gutter, radius } from "../theme";
import { haptic } from "../ui/haptics";
import { Icon } from "../ui/icons";
import { Bone, Press, Rise } from "../ui/motion";
import { Pager, SideScroll } from "../ui/Pager";
import { Button, ChipRow, Delta, Field } from "../ui/primitives";
import { T } from "../ui/text";
import { TokenMark } from "../ui/TokenMark";

type Tab = MarketCategory | "Saved" | "Ethereum" | "Base" | "X Layer" | "Starknet";
const SIDES: Partial<Record<Tab, SideNetwork>> = { Ethereum: "ethereum", Base: "base", "X Layer": "xlayer", Starknet: "starknet" };
/** Every list but these is Solana's. They come second, where they are seen without scrolling. */
const tabsFor = (networks: readonly string[]): Tab[] => [MARKET_CATEGORIES[0]!, ...(Object.keys(SIDES) as Tab[]).filter((tab) => networks.includes(SIDES[tab]!)), ...MARKET_CATEGORIES.slice(1), "Saved"];
/** One network's list, asked for once a minute at most: saved coins and search read it too. */
const lists = new Map<SideNetwork, { at: number; rows: Promise<MarketToken[]> }>();
function listOf(network: SideNetwork): Promise<MarketToken[]> {
  const last = lists.get(network);
  if (last && Date.now() - last.at < 60_000) return last.rows;
  const rows = sideList(network);
  lists.set(network, { at: Date.now(), rows });
  rows.catch(() => lists.delete(network));
  return rows;
}
/** Below this a coin can multiply in a day on a few trades. Those are not put on the front shelf. */
const SHELF_CAP = 5_000_000;
/** Past this in a day it is a coin that has just appeared, or one being pushed. Not something to put on a shelf. */
const SHELF_JUMP = 500;
/** Last answer per list, so going back to one shows it at once while a fresh copy loads. */
const kept = new Map<Tab, { rows: MarketToken[]; at: number }>();
const FRESH_MS = 20_000;

export const MarketRow = memo(function MarketRow({ token, on, onPress, onStar }: { token: MarketToken; on: boolean; onPress: (token: MarketToken) => void; onStar: (token: MarketToken) => void }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderBottomColor: colors.line }}>
      <Press onPress={() => onPress(token)} scale={0.985} label={`${token.name}, ${token.price == null ? "no price" : formatUsd(token.price)}, ${formatChangePct(token.change24h)}`} style={{ flex: 1, minHeight: 74, flexDirection: "row", alignItems: "center", gap: 14 }}>
        <TokenMark symbol={token.symbol} mint={token.mint} logo={token.logo} size={44} />
        <View style={{ flex: 1, gap: 3 }}>
          <T v="row" numberOfLines={1}>{token.name}</T>
          <T v="small" numberOfLines={1}>{token.symbol}{networkOf(token.mint) !== "solana" ? ` on ${infoOf(networkOf(token.mint)).label}` : ""}{token.marketCap != null ? `  ${formatCompactUsd(token.marketCap)}` : ""}</T>
        </View>
        <View style={{ alignItems: "flex-end", gap: 3 }}>
          <T v="row" style={{ fontVariant: ["tabular-nums"] }}>{token.price == null ? "—" : formatUsd(token.price)}</T>
          <Delta pct={token.change24h} text={formatChangePct(token.change24h)} />
        </View>
      </Press>
      <Press label={on ? `Remove ${token.symbol} from saved` : `Save ${token.symbol}`} state={{ selected: on }} scale={0.8} onPress={() => onStar(token)} style={{ width: 48, height: 60, marginRight: -12, alignItems: "center", justifyContent: "center" }}>
        <Icon name="star" size={20} solid={on} color={on ? colors.text : colors.lineStrong} />
      </Press>
    </View>
  );
});

export function Market({ onToken }: { onToken: (token: MarketToken) => void }) {
  const insets = useSafeAreaInsets();
  const { networks } = useSession();
  const TABS = useMemo(() => tabsFor(networks), [networks.join()]);
  const { watched, has, toggle } = useWatch();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const at = useSharedValue(0);
  const needle = query.trim();
  const star = useCallback((token: MarketToken) => { haptic.confirm(); toggle(token); }, [toggle]);
  const shared = { watched, has, onToken, onStar: star };

  return (
    <View style={{ flex: 1, paddingTop: insets.top + 10 }}>
      <View style={{ paddingHorizontal: gutter, gap: 14 }}>
        <T v="display" accessibilityRole="header">{COPY.market}</T>
        <Field value={query} onChangeText={setQuery} placeholder="Search any coin" autoCapitalize="none" autoCorrect={false} returnKeyType="search" actions={
          <Press label={query ? "Clear" : "Search"} onPress={query ? () => setQuery("") : undefined} style={{ width: 46, height: 46, alignItems: "center", justifyContent: "center" }}><Icon name={query ? "x" : "search"} size={20} color={colors.muted} /></Press>
        } />
      </View>
      {needle ? <View style={{ height: 10 }} /> : <ChipRow items={TABS} value={TABS[Math.min(index, TABS.length - 1)]!} onChange={(tab) => setIndex(TABS.indexOf(tab))} icons={{ Saved: "star" }} />}
      {needle ? <MarketList {...shared} tab="Trending" needle={needle} active /> : (
        <Pager count={TABS.length} index={index} onIndex={setIndex} at={at} render={(i, active) => <MarketList {...shared} tab={TABS[i]!} needle="" active={active} />} />
      )}
    </View>
  );
}

/** Prices for saved coins, wherever they live. A network that does not answer leaves its coins without one. */
async function quotesFor(rows: WatchedToken[]): Promise<{ prices: Record<string, number>; changes: Record<string, number> }> {
  const sides = [...new Set(rows.map((row) => networkOf(row.mint)))].filter((id): id is SideNetwork => id !== "solana");
  const [solana, ...others] = await Promise.all([rows.length ? marketQuotes(rows.map((row) => row.mint)) : { prices: {}, changes: {} }, ...sides.map((id) => listOf(id).catch(() => []))]);
  const out = { prices: { ...solana.prices }, changes: { ...solana.changes } };
  for (const row of others.flat()) {
    if (row.price != null) out.prices[row.mint] = row.price;
    if (row.change24h != null) out.changes[row.mint] = row.change24h;
  }
  return out;
}

/** The other networks' lists are short and vetted, so their matches come first. */
async function searchAll(needle: string, networks: readonly string[]): Promise<MarketToken[]> {
  const sides = SIDE.filter((id) => networks.includes(id));
  const text = needle.toLowerCase();
  const [solana, ...others] = await Promise.all([searchMarket(needle), ...sides.map((id) => listOf(id).catch(() => []))]);
  return [...others.flat().filter((row) => row.symbol.toLowerCase().startsWith(text) || row.name.toLowerCase().includes(text)), ...solana];
}

function MarketList({ tab, needle, active, watched, has, onToken, onStar }: { tab: Tab; needle: string; active: boolean; watched: WatchedToken[]; has: (mint: string) => boolean; onToken: (token: MarketToken) => void; onStar: (token: MarketToken) => void }) {
  const insets = useSafeAreaInsets();
  const session = useSession();
  const [rows, setRows] = useState<MarketToken[] | null>(() => (needle ? null : kept.get(tab)?.rows ?? null));
  const [error, setError] = useState("");
  const [tries, setTries] = useState(0);
  const saved = tab === "Saved" && !needle;

  useEffect(() => {
    let live = true;
    const last = needle ? undefined : kept.get(tab);
    setRows(saved ? last?.rows.filter((row) => has(row.mint)) ?? null : last?.rows ?? null);
    setError("");
    // A page waiting off screen loads once. On screen it refreshes, unless it only just did.
    if (last && !tries && (!active || (!saved && Date.now() - last.at < FRESH_MS))) return;
    const timer = setTimeout(() => {
      const side = SIDES[tab];
      const run: Promise<MarketToken[]> = needle ? searchAll(needle, session.networks) : side ? listOf(side) : tab === "Saved"
        ? quotesFor(watched).then((q: { prices: Record<string, number>; changes: Record<string, number> }) => watched.map((row) => ({ ...row, price: q.prices[row.mint] ?? session.prices[row.mint] ?? null, change24h: q.changes[row.mint] ?? session.changes[row.mint] ?? null, volume24h: null, marketCap: null })))
        : loadMarket(tab as MarketCategory);
      run.then((next) => { if (live) { setRows(next); if (!needle && next.length) kept.set(tab, { rows: next, at: Date.now() }); } })
        .catch(() => { if (live) { setRows((cur) => cur ?? []); setError(COPY.marketUnavailable); } });
    }, needle ? 220 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [tab, needle, tries, active, saved ? watched : null]);

  const movers = tab === "Trending" && !needle && rows ? rows.filter((row) => row.change24h != null && row.change24h <= SHELF_JUMP && row.mint !== WSOL && (row.marketCap ?? 0) >= SHELF_CAP).sort((a, b) => (b.change24h ?? 0) - (a.change24h ?? 0)).slice(0, 6) : [];

  return (
    <FlatList
      data={rows ?? []}
      keyExtractor={(row) => row.mint}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      showsVerticalScrollIndicator={false}
      initialNumToRender={9}
      contentContainerStyle={{ paddingHorizontal: gutter, paddingBottom: dockPad + insets.bottom, flexGrow: 1 }}
      renderItem={({ item, index }) => index < 9 ? <Rise index={index}><MarketRow token={item} on={has(item.mint)} onPress={onToken} onStar={onStar} /></Rise> : <MarketRow token={item} on={has(item.mint)} onPress={onToken} onStar={onStar} />}
      ListHeaderComponent={movers.length > 2 ? (
        <View style={{ marginHorizontal: -gutter, marginBottom: 8 }}>
          <T v="headline" style={{ paddingHorizontal: gutter, marginBottom: 12 }}>Biggest moves today</T>
          <SideScroll contentContainerStyle={{ gap: 10, paddingHorizontal: gutter }}>
            {movers.map((row) => (
              <Press key={row.mint} onPress={() => onToken(row)} label={`${row.name}, ${formatChangePct(row.change24h)}`} style={{ width: 142, padding: 16, gap: 14, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 9 }}><TokenMark symbol={row.symbol} mint={row.mint} logo={row.logo} size={30} /><T v="label" numberOfLines={1} style={{ flex: 1 }}>{row.symbol}</T></View>
                <T v="headline" numberOfLines={1} adjustsFontSizeToFit c={(row.change24h ?? 0) >= 0 ? colors.success : colors.danger}>{formatChangePct(row.change24h)}</T>
              </Press>
            ))}
          </SideScroll>
          <T v="headline" style={{ paddingHorizontal: gutter, marginTop: 24 }}>Trending</T>
        </View>
      ) : undefined}
      ListEmptyComponent={rows == null ? (
        <View>{[0, 1, 2, 3, 4, 5, 6].map((i) => <View key={i} style={{ height: 74, flexDirection: "row", alignItems: "center", gap: 14 }}><Bone w={44} h={44} r={22} /><View style={{ flex: 1, gap: 9 }}><Bone w="46%" /><Bone w="24%" h={11} /></View><Bone w={70} /></View>)}</View>
      ) : (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12, paddingBottom: 60 }}>
          <Icon name={saved ? "star" : "search"} size={34} color={colors.subtle} />
          <T v="headline" center>{error ? "Can't reach the market" : saved ? "No saved coins" : "No coin found"}</T>
          <T v="body" center>{error ? "Check your connection." : saved ? "Tap the star on any coin to keep it here." : "Try its name or paste its address."}</T>
          {error ? <Button kind="secondary" icon="rotate" label="Try again" onPress={() => setTries((n) => n + 1)} /> : null}
        </View>
      )}
    />
  );
}
