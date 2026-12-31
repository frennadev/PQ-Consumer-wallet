import { useEffect, useState } from "react";
import { View } from "react-native";
import { assetsOn, defaultDestination, formatTokenAmount, type BridgeQuote } from "../../../extension/src/shared/bridge";
import { quoteExpired } from "../../../extension/src/shared/bridge-deposit";
import { bridgeStatus } from "../../../extension/src/shared/bridge-quote";
import { applyKey, percentOf, shareOf } from "../amount";
import { bridgeFeeLabel, prepareMobileBridge, quoteBridge, requireStarknetDestination, sendMobileBridge, VAULT_HYPERLANE_SOL, type PreparedBridge } from "../chain/bridge";
import { holdAndPreview, submitHeld, type PreparedSpend } from "../chain/submit";
import { COPY } from "../copy";
import { useSession } from "../state/session";
import { colors, radius } from "../theme";
import { Keypad, ShareSlider } from "../ui/Keypad";
import { Finish, useKeyHeight, useShort } from "../ui/money";
import { Art } from "../ui/glass";
import { Bone, Figure, Press, Swapper } from "../ui/motion";
import { SheetHead, SheetScroll, useBack } from "../ui/overlay";
import { Button, Chip, Field, Notice } from "../ui/primitives";
import { Line, SignPreviewCard } from "../ui/SignPreview";
import { SlideToSign } from "../ui/SlideToSign";
import { T } from "../ui/text";

const SOLANA = assetsOn("solana");

export function Bridge({ onClose, onReceive }: { onClose: () => void; onReceive: () => void }) {
  const session = useSession();
  const imported = session.wallet?.kind === "imported";
  const tokens = session.overview?.tokens ?? [];
  const [fromId, setFromId] = useState("sol-usdc");
  const from = SOLANA.find((row) => row.id === fromId) ?? SOLANA[1]!;
  const [toId, setToId] = useState(defaultDestination(from).id);
  const to = assetsOn("starknet").find((row) => row.id === toId) ?? defaultDestination(from);
  const [amount, setAmount] = useState("");
  const [dest, setDest] = useState(session.starknetAddress ?? "");
  const [quotes, setQuotes] = useState<BridgeQuote[]>([]);
  const [quoteId, setQuoteId] = useState<string | null>(null);
  const [quotedAt, setQuotedAt] = useState(0);
  const [quoting, setQuoting] = useState(false);
  const [quoteErr, setQuoteErr] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [prepared, setPrepared] = useState<(PreparedBridge & { spend: PreparedSpend }) | null>(null);
  const [done, setDone] = useState(false);
  const [tx, setTx] = useState("");
  const [status, setStatus] = useState("Waiting for the bridge");
  const keyHeight = useKeyHeight(690);
  const short = useShort();
  const chosen = quotes.find((q) => q.id === quoteId) ?? quotes[0] ?? null;
  const held = tokens.find((row) => (from.native ? row.mint === "SOL" : row.mint === from.address));
  const balance = BigInt(from.native ? session.overview?.sol || "0" : held?.amount || "0");

  useEffect(() => {
    if (session.starknetAddress && !dest) setDest(session.starknetAddress);
  }, [session.starknetAddress, dest]);

  useEffect(() => {
    setToId(defaultDestination(from).id);
  }, [from.id]);

  useEffect(() => {
    const text = amount.trim();
    if (!text || prepared || done) return;
    let live = true;
    const timer = setTimeout(() => {
      let starknetAddress = "";
      try { starknetAddress = dest.trim() ? requireStarknetDestination(dest) : ""; } catch (e) {
        if (!live) return;
        setQuotes([]);
        setQuoteErr(e instanceof Error ? e.message : String(e));
        return;
      }
      if (!starknetAddress) {
        setQuotes([]);
        setQuoteErr("Enter the Starknet address that should receive this.");
        return;
      }
      setQuoting(true);
      quoteBridge({
        fromId: from.id,
        toId: to.id,
        amount: text,
        starknetAddress,
        solanaAddress: session.wallet?.address ?? "",
      }).then((row) => {
        if (!live) return;
        const usable = !imported ? row.quotes.filter((quote) => quote.route !== "hyperlane") : row.quotes;
        if (!usable.length) {
          setQuotes([]);
          setQuoteErr(row.quotes.some((quote) => quote.route === "hyperlane") ? VAULT_HYPERLANE_SOL : "No bridge route is available for that pair right now.");
          return;
        }
        setQuotes(usable);
        setQuoteId(usable[0]?.id ?? null);
        setQuotedAt(Date.now());
        setQuoteErr("");
      }).catch((e) => {
        if (!live) return;
        setQuotes([]);
        setQuoteErr(e instanceof Error ? e.message : String(e));
      }).finally(() => { if (live) setQuoting(false); });
    }, 400);
    return () => { live = false; clearTimeout(timer); };
  }, [amount, from.id, to.id, dest, prepared, done, session.wallet?.address]);

  useEffect(() => {
    if (!done || !prepared) return;
    let live = true;
    let n = 0;
    let timer: ReturnType<typeof setTimeout>;
    const poll = () => {
      bridgeStatus({ id: prepared.quote.id, hash: tx }).then((row) => {
        if (!live) return;
        setStatus(row.detail || row.status);
        if (row.status !== "completed" && row.detail !== "Delivered" && ++n < 40) timer = setTimeout(poll, 4000);
      }).catch(() => { if (live && ++n < 40) timer = setTimeout(poll, 4000); });
    };
    timer = setTimeout(poll, 1500);
    return () => { live = false; clearTimeout(timer); };
  }, [done, prepared, tx]);

  const review = async () => {
    if (!chosen) return;
    if (quoteExpired(quotedAt)) {
      setError("This quote expired. Get a new one.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const starknetAddress = requireStarknetDestination(dest);
      const row = await prepareMobileBridge({
        quoteId: chosen.id,
        solanaAddress: session.wallet?.address ?? "",
        starknetAddress,
        imported: !!imported,
        keys: session.vaultKeys(),
        importedSecret: session.importedSecret(),
      });
      const spend = await holdAndPreview({ bytes: row.bytes, owner: row.owner, imported: row.imported, preview: row.holdPreview });
      setPrepared({ ...row, spend });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (!prepared) return;
    setBusy(true);
    setError("");
    try {
      const hash = await submitHeld(prepared.spend.holdId, session.vaultKeys(), session.importedSecret());
      await sendMobileBridge(prepared.quote.id, hash);
      setTx(hash);
      setDone(true);
      void session.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const back = () => {
    if (prepared && !done) { setPrepared(null); return; }
    onClose();
  };
  useBack(true, back);

  if (done && prepared) {
    const q = prepared.quote;
    return (
      <View style={{ flex: 1 }}>
        <View style={{ marginHorizontal: -20 }}><SheetHead title={COPY.bridge} onBack={onClose} /></View>
        <Finish art={<Art name="sent" size={240} />} title={status === "Delivered" ? "Delivered" : "Bridge sent"} note={`${formatTokenAmount(q.amountIn, q.from.decimals)} ${q.from.symbol} to ${q.to.symbol} on Starknet.`}>
          <T v="body" center>{status}</T>
          <Button label="Done" onPress={onClose} />
        </Finish>
      </View>
    );
  }

  if (prepared) {
    const q = prepared.quote;
    return (
      <View style={{ flex: 1 }}>
        <View style={{ marginHorizontal: -20 }}><SheetHead title="Check and sign" onBack={back} /></View>
        <Swapper id="review" style={{ flex: 1 }}>
          <SheetScroll style={{ flex: 1 }} contentContainerStyle={{ gap: 12, paddingBottom: 18 }}>
            <View style={{ backgroundColor: colors.raised, borderRadius: radius.md, paddingHorizontal: 16, paddingVertical: 7 }}>
              <Line label="You pay" value={`${formatTokenAmount(q.amountIn, q.from.decimals)} ${q.from.symbol} on Solana`} />
              <Line label="You receive" value={`${formatTokenAmount(q.amountOut, q.to.decimals)} ${q.to.symbol} on Starknet`} />
              <Line label="At least" value={`${formatTokenAmount(q.minAmountOut, q.to.decimals)} ${q.to.symbol}`} />
              <Line label="Route" value={q.routeLabel} />
              <Line label="Route fee" value={bridgeFeeLabel(q)} />
              <Line label="Estimated time" value={q.etaLabel} />
              <Line label="To" value={prepared.destAddress} />
            </View>
            <SignPreviewCard preview={prepared.spend.signPreview} loading={false} extra={prepared.holdPreview.lines} />
            <Notice>{error}</Notice>
          </SheetScroll>
          <SlideToSign label="Slide to bridge" busyLabel="Sending" busy={busy} single={!!imported} onSign={() => void confirm()} />
        </Swapper>
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <View style={{ marginHorizontal: -20 }}><SheetHead title={COPY.bridge} onBack={onClose} /></View>
      <Swapper id="edit" style={{ flex: 1 }}>
        <SheetScroll style={{ flex: 1 }} contentContainerStyle={{ gap: 12, paddingBottom: 8 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {SOLANA.map((row) => <Chip key={row.id} label={row.symbol} on={from.id === row.id} onPress={() => { setFromId(row.id); setAmount(""); }} />)}
          </View>
          <View style={{ backgroundColor: colors.ground, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.line, padding: 16, gap: 8 }}>
            <T v="label" c={colors.muted}>You pay on Solana</T>
            <Figure text={amount || "0"} v={amount.length > 10 ? "headline" : "figure"} align="start" color={amount ? colors.text : colors.subtle} />
            <T v="small">{formatTokenAmount(balance, from.decimals)} {from.symbol} available</T>
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {assetsOn("starknet").map((row) => <Chip key={row.id} label={row.symbol} on={to.id === row.id} onPress={() => setToId(row.id)} />)}
          </View>
          <Field
            label="Starknet address"
            value={dest}
            onChangeText={setDest}
            placeholder={session.starknetAddress ? "Your Starknet address" : "Paste a Starknet address"}
            autoCapitalize="none"
            autoCorrect={false}
            mono
          />
          {session.starknetAddress ? (
            <Press label="Use your Starknet address" onPress={() => setDest(session.starknetAddress!)}>
              <T v="small" c={colors.muted}>Your Starknet address is the same as in the Chrome extension.</T>
            </Press>
          ) : (
            <T v="small" c={colors.muted}>This wallet has no recovery words, so paste the Starknet address that should receive the coins.</T>
          )}
          {quoting ? <Bone w={160} /> : null}
          {chosen ? (
            <View style={{ backgroundColor: colors.raised, borderRadius: radius.md, paddingHorizontal: 16, paddingVertical: 7 }}>
              <Line label="You receive" value={`${formatTokenAmount(chosen.amountOut, chosen.to.decimals)} ${chosen.to.symbol}`} />
              <Line label="Route" value={chosen.routeLabel} />
              <Line label="Route fee" value={bridgeFeeLabel(chosen)} />
              <Line label="Estimated time" value={chosen.etaLabel} />
            </View>
          ) : null}
          {quotes.length > 1 ? quotes.map((q) => (
            <Press key={q.id} label={q.routeLabel} onPress={() => setQuoteId(q.id)} style={{ padding: 14, borderRadius: radius.md, backgroundColor: q.id === chosen?.id ? colors.raisedHover : colors.raised }}>
              <T v="label">{q.routeLabel} · {formatTokenAmount(q.amountOut, q.to.decimals)} {q.to.symbol}</T>
              <T v="small">{bridgeFeeLabel(q)}</T>
            </Press>
          )) : null}
          <Notice>{quoteErr || error}</Notice>
          <T v="small" c={colors.muted}>Sending from Starknet stays in the Chrome extension. This phone can receive on the same Starknet address.</T>
        </SheetScroll>
        {short ? null : <ShareSlider percent={shareOf(parseAmount(amount, from.decimals), balance)} onChange={(pct) => setAmount(pct ? percentOf(balance, pct, from.decimals) : "")} />}
        <View style={{ height: 8 }} />
        <View>
          <Keypad height={keyHeight} onKey={(key) => setAmount((cur) => applyKey(cur, key, from.decimals))} onClear={() => setAmount("")} />
        </View>
        {balance <= 0n
          ? <Button style={{ marginTop: 14 }} icon="receive" label={`Add ${from.symbol} first`} onPress={onReceive} />
          : <Button style={{ marginTop: 14 }} busy={busy} label={busy ? "Getting it ready" : quoting && !chosen ? "Getting a quote" : "Review bridge"} disabled={!chosen || quoting} onPress={() => void review()} />}
      </Swapper>
    </View>
  );
}

function parseAmount(text: string, decimals: number): bigint | null {
  try {
    if (!text.trim()) return 0n;
    const [w, f = ""] = text.trim().split(".");
    if (!/^\d+$/.test(w || "0") || (f && !/^\d+$/.test(f))) return null;
    return BigInt(w || "0") * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
  } catch {
    return null;
  }
}

export { quoteExpired };
