import { useEffect, useState } from "react";
import { Linking, View } from "react-native";
import { WSOL } from "../../../extension/src/shared/solana-net";
import { canCloseTokenAccount, formatToken } from "../../../extension/src/shared/solana-ux";
import { formatUsd, shortAddress } from "../amount";
import { closeTokenAccount } from "../chain/close-token";
import { bare, explorerFor, infoOf, networkOf } from "../chain/networks";
import { sideChart, sideMarket } from "../chain/side-market";
import { starknetContract } from "../chain/starknet";
import { tokenChartSeries, tokenMarket, type ChartPoint, type ChartRange, type TokenMarket } from "../chain/token-meta";
import type { TokenRow } from "../chain/tokens";
import { COPY } from "../copy";
import { change24hFor, formatChangePct, formatCompactUsd, usdPriceFor } from "../price";
import { useSession } from "../state/session";
import { useWatch } from "../state/watch";
import { colors, radius } from "../theme";
import { haptic } from "../ui/haptics";
import { Icon } from "../ui/icons";
import { Bone, Press, Segments } from "../ui/motion";
import { Sheet, SheetHead, SheetScroll } from "../ui/overlay";
import { PriceChart } from "../ui/PriceChart";
import { Button, Delta, IconButton, Notice, Row } from "../ui/primitives";
import { Line } from "../ui/SignPreview";
import { T } from "../ui/text";
import { useCopy } from "../ui/toast";
import { TokenMark } from "../ui/TokenMark";

const RANGES = (["1H", "1D", "1W", "1M", "1Y"] as ChartRange[]).map((id) => ({ id, label: id }));
const NONE: TokenMarket = { price: null, change24h: null, marketCap: null, volume24h: null, high24h: null, low24h: null, liquidity: null };

export function TokenDetail({ token, onClose, onSend, onSwap, onReceive }: { token: TokenRow & { logo?: string; price?: number | null; change?: number | null }; onClose: () => void; onSend: () => void; onSwap: () => void; onReceive: () => void }) {
  const session = useSession();
  const copy = useCopy();
  const watch = useWatch();
  const mint = token.mint === "SOL" ? WSOL : token.mint;
  const network = networkOf(mint);
  const side = network !== "solana";
  const address = network === "starknet" ? starknetContract(mint) : bare(mint);
  const [range, setRange] = useState<ChartRange>("1D");
  const [chart, setChart] = useState<{ range: ChartRange; rows: ChartPoint[] } | null>(null);
  const [market, setMarket] = useState<TokenMarket | null>(null);
  const [scrub, setScrub] = useState<ChartPoint | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const held = session.coins.find((row) => row.mint === token.mint || (mint === WSOL && row.mint === "SOL"));
  const raw = BigInt(held?.amount ?? token.amount ?? "0");
  const live = usdPriceFor(token.mint, session.prices) ?? market?.price ?? token.price ?? null;
  const price = scrub?.p ?? live;
  const first = chart?.rows[0]?.p;
  // The change follows the range on screen, and the finger while it is on the chart.
  const change = first && price != null && chart?.range === range ? ((price - first) / first) * 100 : range === "1D" ? change24hFor(token.mint, session.changes) ?? market?.change24h ?? token.change ?? null : null;
  const canClose = !side && session.wallet?.kind === "vault" && !!held && canCloseTokenAccount({ chain: "solana", mint, native: token.mint === "SOL", amount: raw });
  const on = watch.has(mint);

  useEffect(() => {
    let alive = true;
    (side ? sideChart : tokenChartSeries)(mint, range).then((rows) => { if (alive) setChart({ range, rows }); }).catch(() => { if (alive) setChart({ range, rows: [] }); });
    return () => { alive = false; };
  }, [mint, range]);
  useEffect(() => {
    let alive = true;
    (side ? sideMarket : tokenMarket)(mint).then((row) => { if (alive) setMarket(row); }).catch(() => { if (alive) setMarket(NONE); });
    return () => { alive = false; };
  }, [mint]);

  const close = async () => {
    setBusy(true);
    setError("");
    try {
      const keys = session.vaultKeys();
      if (!keys) throw new Error("Unlock the wallet first.");
      await closeTokenAccount(keys, mint);
      setAsking(false);
      onClose();
      void session.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const stats: [string, string][] = [
    ["Market cap", formatCompactUsd(market?.marketCap)],
    ["Traded today", formatCompactUsd(market?.volume24h)],
    ["Highest today", market?.high24h == null ? "—" : formatUsd(market.high24h)],
    ["Lowest today", market?.low24h == null ? "—" : formatUsd(market.low24h)],
    ["Liquidity", formatCompactUsd(market?.liquidity)],
  ];
  const known = stats.filter(([, value]) => value !== "—");

  return (
    <View style={{ flex: 1 }}>
      <View style={{ marginHorizontal: -20 }}>
        <SheetHead title={token.name || token.symbol} right={<IconButton filled={false} icon="star" solid={on} color={on ? colors.text : colors.muted} label={on ? "Remove from saved" : "Save this coin"} onPress={() => { haptic.confirm(); watch.toggle({ ...token, mint }); }} />} />
      </View>
      <SheetScroll style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 20 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 14, minHeight: 74 }}>
          <View style={{ flex: 1, gap: 4 }}>
            <T v="display" numberOfLines={1} adjustsFontSizeToFit style={{ fontVariant: ["tabular-nums"] }}>{price == null ? "—" : formatUsd(price)}</T>
            <View style={{ flexDirection: "row", gap: 8, minHeight: 18 }}>
              <Delta pct={change} text={formatChangePct(change)} />
              <T v="small">{scrub ? new Date(scrub.t).toLocaleString("en-US", range === "1H" || range === "1D" ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", hour: "numeric" }) : { "1H": "past hour", "1D": "today", "1W": "past week", "1M": "past month", "1Y": "past year" }[range]}</T>
            </View>
          </View>
          <TokenMark symbol={token.symbol} mint={mint} logo={token.logo ?? session.logos[token.mint]} size={54} />
        </View>
        <View style={{ marginTop: 14, marginBottom: 14 }}><PriceChart points={chart?.rows ?? null} loading={chart?.range !== range} onScrub={setScrub} /></View>
        <Segments compact items={RANGES} value={range} onChange={(next) => { setScrub(null); setRange(next); }} />

        <View style={{ marginTop: 18, padding: 18, borderRadius: radius.lg, backgroundColor: colors.raised, flexDirection: "row", alignItems: "center" }}>
          <View style={{ flex: 1, gap: 3 }}>
            <T v="label" c={colors.muted}>You have</T>
            <T v="headline" numberOfLines={1}>{session.meta.hideBalance ? "••••" : `${formatToken(raw, token.decimals)} ${token.symbol}`}</T>
          </View>
          <T v="row" c={colors.soft}>{session.meta.hideBalance || live == null ? "" : formatUsd((Number(raw) / 10 ** token.decimals) * live)}</T>
        </View>

        <View style={{ marginTop: 14 }}>
          {market == null ? <View style={{ gap: 22, paddingVertical: 14 }}><Bone w="100%" /><Bone w="100%" /></View> : known.map(([label, value]) => <Line key={label} label={label} value={value} />)}
        </View>
        {side ? <Line label="Network" value={infoOf(network).label} /> : null}
        {token.mint !== "SOL" && mint !== "xlayer:okb" ? <Row title="Coin address" sub={shortAddress(address)} icon="copy" chevron={false} onPress={() => copy(address, "Address copied")} /> : null}
        <Row title="See it on the explorer" icon="external" last={!canClose} onPress={() => void Linking.openURL(side ? (mint === "xlayer:okb" ? explorerFor(network, "address", session.sides.xlayer.address) : explorerFor(network, "coin", address)) : explorerFor("solana", "coin", token.mint === "SOL" ? session.wallet?.address ?? mint : mint))} />
        {canClose ? <Row title={mint === WSOL ? "Close wrapped SOL" : "Close empty account"} icon="trash" last onPress={() => setAsking(true)} /> : null}
      </SheetScroll>
      <View style={{ flexDirection: "row", gap: 10, paddingTop: 12 }}>
        {raw > 0n ? <Button style={{ flex: 1 }} label={COPY.send} icon="send" onPress={onSend} /> : null}
        <Button style={{ flex: 1 }} kind={raw > 0n ? "secondary" : "primary"} label={raw > 0n ? COPY.swap : `Get ${token.symbol}`} icon="swap" onPress={onSwap} />
        <Press label={COPY.receive} onPress={onReceive} style={{ width: 56, height: 56, borderRadius: radius.md, backgroundColor: colors.raised, alignItems: "center", justifyContent: "center" }}><Icon name="receive" size={22} color={colors.text} /></Press>
      </View>
      <Sheet visible={asking} onClose={() => setAsking(false)} title="Close this account?" locked={busy}>
        <T v="body" center style={{ marginBottom: 18 }}>{mint === WSOL ? "The wrapped SOL goes back to normal SOL." : "It is empty. You can receive this coin again later."}</T>
        <Notice>{error}</Notice>
        <Button style={{ marginTop: 12 }} busy={busy} label={busy ? "Closing" : "Close account"} onPress={() => void close()} />
      </Sheet>
    </View>
  );
}
