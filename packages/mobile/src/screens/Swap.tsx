import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { WSOL } from "../../../extension/src/shared/solana-net";
import { DEFAULT_SLIPPAGE_BPS, QUOTE_TTL_MS, formatImpact, formatToken, parseDecimal, popularMints, priceImpactLevel, quoteFresh, routeLabel, slippageBpsOf } from "../../../extension/src/shared/solana-ux";
import { applyKey, flipSwapAmount, percentOf, swapRoom, shareOf } from "../amount";
import { clusterMeta } from "../chain/config";
import { prepareImportedSwap } from "../chain/imported";
import { pricesFor } from "../chain/overview";
import { holdAndPreview, submitHeld, type PreparedSpend } from "../chain/submit";
import { lookupMint, searchSolanaTokens, type TokenHit } from "../chain/token-meta";
import { decimalsFor, symbolFor } from "../chain/tokens";
import { feePreviewLine, jupiterQuote, prepareVaultSwap, type SwapQuote } from "../chain/vault";
import { COPY } from "../copy";
import { formatUsdApprox, priceKey } from "../price";
import { useSession } from "../state/session";
import { saveCustomToken } from "../storage/prefs";
import { secureStore } from "../storage/secure";
import { colors, radius } from "../theme";
import { Art } from "../ui/glass";
import { haptic } from "../ui/haptics";
import { Icon } from "../ui/icons";
import { Keypad, ShareSlider } from "../ui/Keypad";
import { CoinRow, Finish, TokenButton, MaxButton, useKeyHeight, useShort } from "../ui/money";
import { Bone, Figure, Press, Swapper, spring } from "../ui/motion";
import { Sheet, SheetHead, SheetScroll, useBack, useSheetLock } from "../ui/overlay";
import { Button, Chip, Field, Notice } from "../ui/primitives";
import { Line, SignPreviewCard } from "../ui/SignPreview";
import { SlideToSign } from "../ui/SlideToSign";
import { T } from "../ui/text";

const SLIPS = [10, 50, 100];

export function Swap({ onClose, onReceive, onBridge, initialPay, initialReceive }: { onClose: () => void; onReceive: () => void; onBridge?: () => void; initialPay?: string; initialReceive?: string }) {
  const session = useSession();
  const imported = session.wallet?.kind === "imported";
  const tokens = session.overview?.tokens ?? [];
  const popular = popularMints(clusterMeta().usdc);
  const [pay, setPay] = useState(initialPay ?? "SOL");
  const [receive, setReceive] = useState(initialReceive ?? (initialPay && initialPay !== "SOL" ? "SOL" : clusterMeta().usdc));
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState<SwapQuote | null>(null);
  const [quotedAt, setQuotedAt] = useState(0);
  const [stale, setStale] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState<"pay" | "receive" | null>(null);
  const [slippage, setSlippage] = useState(DEFAULT_SLIPPAGE_BPS);
  const [customSlip, setCustomSlip] = useState("");
  const [slipOpen, setSlipOpen] = useState(false);
  const [prepared, setPrepared] = useState<PreparedSpend | null>(null);
  const [done, setDone] = useState(false);
  const [unverified, setUnverified] = useState(false);
  const [quoting, setQuoting] = useState(false);
  const [extraPrices, setExtraPrices] = useState<Record<string, number>>({});
  const quoteSeq = useRef(0);
  const keysRef = useRef(session.vaultKeys);
  keysRef.current = session.vaultKeys;
  const keyHeight = useKeyHeight(690);
  const short = useShort();
  const turns = useSharedValue(0);
  const spin = useAnimatedStyle(() => ({ transform: [{ rotate: `${turns.value * 180}deg` }] }));

  const infoOf = (mint: string) => {
    const sol = mint === "SOL" || mint === WSOL;
    const held = tokens.find((row) => row.mint === mint);
    const known = popular.find((row) => row.mint === mint) ?? session.customTokens.find((row) => row.mint === mint);
    return {
      mint,
      amount: held?.amount ?? "0",
      decimals: sol ? 9 : held?.decimals ?? known?.decimals ?? decimalsFor(mint),
      symbol: sol ? "SOL" : held?.symbol ?? known?.symbol ?? symbolFor(mint),
    };
  };
  const from = infoOf(pay);
  const into = infoOf(receive);
  const balance = BigInt(from.amount || "0");
  const raw = parseDecimal(amount || "0", from.decimals);
  const room = swapRoom(balance, imported && pay === "SOL");
  const over = raw != null && raw > room;
  const out = quote?.outAmount ? formatToken(BigInt(quote.outAmount), into.decimals) : "";
  const impact = quote?.priceImpactPct == null ? null : Number(quote.priceImpactPct);
  const impactLevel = impact == null ? "unknown" : priceImpactLevel(impact);
  const prices = { ...session.prices, ...extraPrices };
  const fee = feePreviewLine(quote);
  const minReceived = quote?.otherAmountThreshold ? `${formatToken(BigInt(quote.otherAmountThreshold), into.decimals)} ${into.symbol}` : "—";

  useSheetLock(busy);
  const back = prepared && !done ? () => { setPrepared(null); setError(""); } : undefined;
  useBack(!!back && !busy, () => back?.());

  useEffect(() => {
    let live = true;
    pricesFor([priceKey(pay), priceKey(receive)]).then((next) => { if (live) setExtraPrices((cur) => ({ ...cur, ...next })); }).catch(() => undefined);
    return () => { live = false; };
  }, [pay, receive]);

  useEffect(() => {
    setPrepared(null);
    const seq = ++quoteSeq.current;
    setError("");
    const units = parseDecimal(amount || "0", from.decimals);
    if (units == null || units <= 0n || priceKey(pay) === priceKey(receive)) {
      setQuote(null);
      setQuoting(false);
      return;
    }
    setQuoting(true);
    const timer = setTimeout(() => {
      jupiterQuote(keysRef.current(), pay === "SOL" ? WSOL : pay, receive === "SOL" ? WSOL : receive, units.toString(), slippage)
        .then((next) => {
          if (seq !== quoteSeq.current) return;
          if (!next?.outAmount || next.outAmount === "0") throw new Error(COPY.quoteFailed);
          setQuote(next);
          setQuotedAt(Date.now());
        })
        .catch((err) => {
          if (seq !== quoteSeq.current) return;
          setQuote(null);
          setError((err instanceof Error ? err.message : String(err)) || COPY.quoteFailed);
        })
        .finally(() => { if (seq === quoteSeq.current) setQuoting(false); });
    }, 450);
    return () => clearTimeout(timer);
  }, [amount, pay, receive, from.decimals, slippage, stale]);

  // A price on screen is never old: it is fetched again just before it would expire, until review opens.
  useEffect(() => {
    if (!quotedAt || prepared || busy || done) return;
    const timer = setTimeout(() => setStale((n) => n + 1), Math.max(0, quotedAt + QUOTE_TTL_MS - 2_000 - Date.now()));
    return () => clearTimeout(timer);
  }, [quotedAt, prepared, busy, done]);

  const flip = () => {
    turns.value = withSpring(Math.round(turns.value) + 1, spring.snap);
    haptic.confirm();
    setAmount(flipSwapAmount(amount, quote?.outAmount, into.decimals));
    setPay(receive);
    setReceive(pay);
    setQuote(null);
    setUnverified(false);
  };

  const review = async () => {
    setBusy(true);
    setError("");
    try {
      if (!quoteFresh(quotedAt, Date.now())) throw new Error("The price moved past your slippage. Refresh the quote and try again.");
      if (!imported) {
        const keys = session.vaultKeys();
        if (!keys) throw new Error("Unlock the wallet first.");
        const made = await prepareVaultSwap(keys, amount, pay, receive, slippage);
        setPrepared(await holdAndPreview({ bytes: made.bytes, owner: keys.address, imported: false, preview: made.preview }));
        setQuote(made.quote);
      } else {
        const secret = session.importedSecret();
        if (!secret || !session.wallet) throw new Error("Unlock the wallet first.");
        const made = await prepareImportedSwap(secret, session.wallet.address, amount, pay, receive, slippage);
        setPrepared(await holdAndPreview({ bytes: made.bytes, owner: session.wallet.address, imported: true, preview: made.preview }));
        setQuote(made.quote);
      }
    } catch (err) {
      haptic.reject();
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!prepared) return;
    setBusy(true);
    setError("");
    try {
      await submitHeld(prepared.holdId, session.vaultKeys(), session.importedSecret());
      setDone(true);
      haptic.confirm();
      void session.refresh();
    } catch (err) {
      haptic.reject();
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const pick = async (row: TokenHit) => {
    const side = picker;
    setPicker(null);
    // Choosing the coin already on the other side means "the other way round".
    if (side === "pay") { if (priceKey(row.mint) === priceKey(receive)) setReceive(pay); setPay(row.mint); setAmount(""); }
    else { if (priceKey(row.mint) === priceKey(pay)) { setPay(receive); setAmount(""); } setReceive(row.mint); }
    const known = row.mint === "SOL" || popular.some((item) => item.mint === row.mint) || tokens.some((item) => item.mint === row.mint);
    setUnverified(!known);
    if (!session.wallet || known) return;
    const token = row.name ? row : await lookupMint(row.mint).catch(() => null);
    if (!token) return;
    await saveCustomToken(secureStore, { walletId: session.wallet.id, mint: token.mint, symbol: token.symbol, name: token.name, decimals: token.decimals, logo: token.logo });
    await session.reloadPrefs();
  };

  if (done) {
    return (
      <Finish art={<Art name="swapped" size={240} />} title="Swapped" note={`${amount} ${from.symbol} for about ${out} ${into.symbol}.`}>
        <Button label="Done" onPress={onClose} />
      </Finish>
    );
  }

  const details = quote ? (
    <View style={{ backgroundColor: colors.raised, borderRadius: radius.md, paddingHorizontal: 16, paddingVertical: 7 }}>
      <Line label="You get at least" value={minReceived} />
      <Line label="Price impact" value={impact == null ? "—" : formatImpact(impact)} tone={impactLevel === "ok" || impactLevel === "unknown" ? undefined : colors.warning} />
      <Line label="Aetherbase fee" value={fee ? fee.value : session.holder?.tierShort ?? "—"} />
      <Line label="Route" value={routeLabel(quote.routePlan as { swapInfo?: { label?: string } }[])} />
    </View>
  ) : null;

  return (
    <View style={{ flex: 1 }}>
      <View style={{ marginHorizontal: -20 }}><SheetHead title={prepared ? "Check and sign" : COPY.swap} onBack={back} right={prepared ? null : <View style={{ flexDirection: "row", alignItems: "center" }}>{onBridge ? <Chip label={COPY.bridge} onPress={onBridge} style={{ marginRight: 8 }} /> : null}<Chip label={`${slippage / 100}%`} icon="filter" onPress={() => setSlipOpen(true)} style={{ marginRight: 8 }} /></View>} /></View>
      {prepared ? (
        <Swapper id="review" style={{ flex: 1 }}>
          <SheetScroll style={{ flex: 1 }} contentContainerStyle={{ gap: 12, paddingBottom: 18 }}>
            <Leg label={COPY.sell} amount={amount} symbol={from.symbol} usd={formatUsdApprox(amount, from.decimals, pay, prices)} />
            <Leg label={COPY.buy} amount={out} symbol={into.symbol} usd={formatUsdApprox(out || "0", into.decimals, receive, prices)} />
            {unverified ? <Notice tone="warning">{COPY.unverified}</Notice> : null}
            {impactLevel !== "ok" && impactLevel !== "unknown" ? <Notice tone="warning">{`This swap moves the price by ${formatImpact(impact ?? 0)}.`}</Notice> : null}
            {details}
            <SignPreviewCard preview={prepared.signPreview} loading={false} />
            <Notice>{error}</Notice>
          </SheetScroll>
          <SlideToSign label="Slide to swap" busyLabel="Swapping" busy={busy} single={imported} onSign={() => void submit()} />
        </Swapper>
      ) : (
        <Swapper id="edit" style={{ flex: 1 }}>
          <View>
            <Panel short={short} label={COPY.sell} note={`${formatToken(balance, from.decimals)} available`} usd={formatUsdApprox(amount || "0", from.decimals, pay, prices)}
              value={<Figure text={amount || "0"} v={amount.length > 10 ? "headline" : "figure"} align="start" color={over ? colors.danger : amount ? colors.text : colors.subtle} />}
              token={<>{short && room > 0n ? <MaxButton onPress={() => setAmount(percentOf(room, 100, from.decimals))} /> : null}<TokenButton symbol={from.symbol} mint={pay} logo={session.logos[pay]} onPress={() => setPicker("pay")} /></>} />
            <View style={{ height: 8 }} />
            <Panel short={short} label={COPY.buy} usd={quoting || !out ? "" : formatUsdApprox(out, into.decimals, receive, prices)}
              value={quoting && !quote ? <View style={{ height: 38, justifyContent: "center" }}><Bone w={120} h={24} /></View> : <Figure text={out || "0"} v={out.length > 10 ? "headline" : "figure"} color={out ? colors.text : colors.subtle} />}
              token={<TokenButton symbol={into.symbol} mint={receive} logo={session.logos[receive]} onPress={() => setPicker("receive")} />} />
            <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center" }}>
              <Press label="Switch the two coins" onPress={flip} scale={0.88} style={{ width: 50, height: 50, borderRadius: 17, backgroundColor: colors.primaryBg, borderWidth: 4, borderColor: colors.surface, alignItems: "center", justifyContent: "center" }}>
                <Animated.View style={spin}><View style={{ transform: [{ rotate: "90deg" }] }}><Icon name="swap" size={21} weight={2.3} color={colors.primaryText} /></View></Animated.View>
              </Press>
            </View>
          </View>
          <SheetScroll style={{ flex: 1, marginTop: 10 }} contentContainerStyle={{ gap: 10, paddingBottom: 8 }}>
            {short ? null : <Notice>{error}</Notice>}
            {unverified ? <Notice tone="warning">{COPY.unverified}</Notice> : null}
            {quote ? <View style={{ paddingHorizontal: 4 }}><Line label="You get at least" value={minReceived} />{impactLevel !== "ok" && impactLevel !== "unknown" ? <Line label="Price impact" value={formatImpact(impact ?? 0)} tone={colors.warning} /> : null}</View> : null}
          </SheetScroll>
          {short ? null : <ShareSlider percent={shareOf(raw, room)} onChange={(pct) => setAmount(pct ? percentOf(room, pct, from.decimals) : "")} />}
          <View style={{ height: 8 }} />
          <View>
            <Keypad height={keyHeight} onKey={(key) => setAmount((cur) => applyKey(cur, key, from.decimals))} onClear={() => setAmount("")} />
            {short && error ? <Press label={`${error} Tap to close`} onPress={() => setError("")} style={{ position: "absolute", left: 0, right: 0, top: 0, borderRadius: radius.md, backgroundColor: colors.surface }}><Notice>{error}</Notice></Press> : null}
          </View>
          {room <= 0n
            ? <Button style={{ marginTop: 14 }} icon="receive" label={`Add ${from.symbol} first`} onPress={onReceive} />
            : <Button style={{ marginTop: 14 }} busy={busy} label={busy ? "Getting it ready" : over ? `Not enough ${from.symbol}` : quoting && !quote ? "Finding the best price" : COPY.reviewSwap} disabled={!raw || over || quoting || !quote} onPress={() => void review()} />}
        </Swapper>
      )}

      <Sheet visible={!!picker} onClose={() => setPicker(null)} title={picker === "pay" ? COPY.sell : COPY.buy} full>
        <TokenPicker side={picker ?? "receive"} onPick={(row) => void pick(row)} />
      </Sheet>
      <Sheet visible={slipOpen} onClose={() => setSlipOpen(false)} title={COPY.slippage}>
        <T v="body" center style={{ marginBottom: 18 }}>If the price moves more than this, the swap is cancelled.</T>
        <View style={{ flexDirection: "row", gap: 10, marginBottom: 12 }}>
          {SLIPS.map((bps) => <Chip key={bps} label={`${bps / 100}%`} on={!customSlip && slippage === bps} style={{ flex: 1, height: 56 }} onPress={() => { setSlippage(bps); setCustomSlip(""); setSlipOpen(false); }} />)}
        </View>
        <Field value={customSlip} onChangeText={setCustomSlip} placeholder="Custom, 0.01 to 5" keyboardType="decimal-pad" />
        <Button style={{ marginTop: 12 }} label="Save" disabled={!(Number(customSlip) > 0)} onPress={() => { setSlippage(slippageBpsOf(Math.round(Number(customSlip) * 100))); setSlipOpen(false); }} />
      </Sheet>
    </View>
  );
}

function Panel({ short, label, note, value, usd, token }: { short?: boolean; label: string; note?: string; value: React.ReactNode; usd: string; token: React.ReactNode }) {
  return (
    <View style={{ backgroundColor: colors.ground, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, paddingHorizontal: 16, paddingVertical: short ? 10 : 16, height: short ? 96 : 126, justifyContent: "space-between" }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}><T v="label" c={colors.muted}>{label}</T>{note ? <T v="small">{note}</T> : null}</View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View style={{ flex: 1, overflow: "hidden" }}>{value}{short ? null : <T v="small" numberOfLines={1} style={{ minHeight: 18 }}>{usd === "—" ? "" : usd}</T>}</View>
        {token}
      </View>
    </View>
  );
}

function Leg({ label, amount, symbol, usd }: { label: string; amount: string; symbol: string; usd: string }) {
  return (
    <View style={{ backgroundColor: colors.ground, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, padding: 18, gap: 4 }}>
      <T v="label" c={colors.muted}>{label}</T>
      <T v="result" adjustsFontSizeToFit numberOfLines={1}>{amount} {symbol}</T>
      {usd !== "—" ? <T v="small">{usd}</T> : null}
    </View>
  );
}

function TokenPicker({ side, onPick }: { side: "pay" | "receive"; onPick: (row: TokenHit) => void }) {
  const session = useSession();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<TokenHit[] | null>(null);
  const needle = query.trim();
  useEffect(() => {
    setHits(null);
    if (!needle) return;
    let live = true;
    const timer = setTimeout(() => { void searchSolanaTokens(needle).then((rows) => { if (live) setHits(rows); }); }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [needle]);
  const held = session.overview?.tokens ?? [];
  const base: (TokenHit & { amount?: string })[] = [
    ...held,
    ...(side === "pay" ? [] : [{ mint: "SOL", symbol: "SOL", name: "Solana", decimals: 9 }, ...popularMints(clusterMeta().usdc).map((row) => ({ ...row, name: (row as { name?: string }).name ?? row.symbol })), ...session.customTokens]),
  ];
  const seen = new Set<string>();
  const rows: (TokenHit & { amount?: string })[] = (needle ? hits ?? [] : base).filter((row) => { const key = priceKey(row.mint); if (seen.has(key)) return false; seen.add(key); return true; });
  return (
    <View style={{ flex: 1 }}>
      <Field value={query} onChangeText={setQuery} placeholder={COPY.searchToken} autoCapitalize="none" autoCorrect={false} actions={<View style={{ paddingRight: 10 }}><Icon name="search" size={20} color={colors.muted} /></View>} />
      <SheetScroll style={{ flex: 1, marginTop: 8 }} contentContainerStyle={{ paddingBottom: 24 }}>
        {needle && !hits ? [0, 1, 2, 3].map((i) => <View key={i} style={{ height: 74, flexDirection: "row", gap: 14, alignItems: "center" }}><Bone w={44} h={44} r={22} /><Bone w="44%" /></View>) : null}
        {needle && hits && !rows.length ? <T v="body" center style={{ paddingVertical: 40 }}>{COPY.marketEmpty}</T> : null}
        {rows.map((row, i) => <CoinRow key={row.mint} token={row} prices={session.prices} logo={session.logos[row.mint]} last={i === rows.length - 1} onPress={() => onPick(row)} />)}
      </SheetScroll>
    </View>
  );
}

export { QUOTE_TTL_MS };
