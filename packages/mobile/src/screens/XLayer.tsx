import { useEffect, useState } from "react";
import { View } from "react-native";
import { formatXlayerPrice, formatXlayerValue, holdingUsd } from "../../../extension/src/shared/xlayer-format";
import { formatToken } from "../../../extension/src/shared/solana-ux";
import { loadXLayer, quoteXLayer, sendXLayer, swapXLayer, xlayerAddressFromMnemonic, type XLayerCoin, type XLayerPhoneQuote } from "../chain/xlayer-phone";
import { useSession } from "../state/session";
import { colors } from "../theme";
import { Button, Field, Notice } from "../ui/primitives";
import { T } from "../ui/text";
import { SheetScroll } from "../ui/overlay";

function amountText(raw: string, decimals: number): string {
  try { return formatToken(BigInt(raw || "0"), decimals); } catch { return "—"; }
}

export function XLayerHome({ onSend, onReceive, onSwap }: { onSend: () => void; onReceive: () => void; onSwap: () => void }) {
  const session = useSession();
  const [coins, setCoins] = useState<XLayerCoin[] | null>(null);
  const [address, setAddress] = useState("");
  const [hidden, setHidden] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    if (session.wallet?.kind === "imported") { setError("This imported wallet has no X Layer account."); return; }
    void session.walletMnemonic().then((words) => loadXLayer(words, session.meta.hideSpamTokens !== false)).then((row) => {
      if (!live) return;
      setAddress(row.address);
      setCoins(row.coins);
      setHidden(row.hidden);
    }).catch((e) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [session.wallet?.id, session.meta.hideSpamTokens]);
  const total = (coins ?? []).reduce((sum, coin) => sum + (holdingUsd(coin.balance, coin.decimals, coin.usd) ?? 0), 0);
  return (
    <View style={{ gap: 14 }}>
      <T v="label" c={colors.muted}>X Layer</T>
      <T v="balance">{coins ? formatXlayerValue(total) ?? "$0.00" : "—"}</T>
      {address ? <T v="small">{address}</T> : null}
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button style={{ flex: 1 }} label="Send" onPress={onSend} />
        <Button style={{ flex: 1 }} kind="secondary" label="Receive" onPress={onReceive} />
        <Button style={{ flex: 1 }} kind="secondary" label="Swap" onPress={onSwap} />
      </View>
      {error ? <Notice>{error}</Notice> : null}
      {(coins ?? []).map((coin) => (
        <View key={coin.address} style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 10 }}>
          <View>
            <T v="row">{coin.symbol}</T>
            <T v="small">{coin.usd ? formatXlayerPrice(coin.usd) : "No price"}</T>
          </View>
          <View style={{ alignItems: "flex-end" }}>
            <T v="row">{amountText(coin.balance, coin.decimals)}</T>
            <T v="small">{formatXlayerValue(holdingUsd(coin.balance, coin.decimals, coin.usd)) ?? ""}</T>
          </View>
        </View>
      ))}
      {hidden > 0 ? <T v="small">Hidden · unverified ({hidden}). Often spam.</T> : null}
    </View>
  );
}

export function XLayerReceive() {
  const session = useSession();
  const [address, setAddress] = useState("");
  useEffect(() => {
    if (session.wallet?.kind === "imported") return;
    void session.walletMnemonic().then((words) => setAddress(xlayerAddressFromMnemonic(words))).catch(() => undefined);
  }, [session.wallet?.id]);
  return (
    <View style={{ gap: 12 }}>
      <T v="headline">Receive on X Layer</T>
      <T v="small">Only send coins on X Layer to this address.</T>
      <T v="row">{address || "—"}</T>
    </View>
  );
}

export function XLayerSend({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const [coins, setCoins] = useState<XLayerCoin[]>([]);
  const [token, setToken] = useState(coins[0]?.address ?? "");
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [error, setError] = useState("");
  const [hash, setHash] = useState("");
  useEffect(() => {
    void session.walletMnemonic().then((words) => loadXLayer(words, false)).then((row) => {
      setCoins(row.coins);
      setToken(row.coins[0]?.address ?? "");
    }).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [session.wallet?.id]);
  const selected = coins.find((coin) => coin.address === token) ?? coins[0];
  return (
    <SheetScroll>
      <View style={{ gap: 12 }}>
        <T v="headline">Send</T>
        {coins.map((coin) => (
          <Button key={coin.address} kind={selected?.address === coin.address ? "primary" : "secondary"} label={`${coin.symbol} · ${amountText(coin.balance, coin.decimals)}`} onPress={() => setToken(coin.address)} />
        ))}
        <Field value={to} onChangeText={setTo} placeholder="0x address" />
        <Field value={amount} onChangeText={setAmount} placeholder="Amount" />
        {error ? <Notice>{error}</Notice> : null}
        {hash ? <T v="small">{hash}</T> : null}
        <Button label="Send" onPress={() => {
          if (!selected) return;
          const raw = parseAmount(amount, selected.decimals);
          void session.walletMnemonic().then((words) => sendXLayer(words, selected.native ? "OKB" : selected.address, to, raw)).then(setHash).catch((e) => setError(e instanceof Error ? e.message : String(e)));
        }} />
        <Button kind="ghost" label="Close" onPress={onClose} />
      </View>
    </SheetScroll>
  );
}

export function XLayerSwap({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const [coins, setCoins] = useState<XLayerCoin[]>([]);
  const [pay, setPay] = useState("");
  const [receive, setReceive] = useState("");
  const [query, setQuery] = useState("");
  const [amount, setAmount] = useState("");
  const [slip, setSlip] = useState(50);
  const [quote, setQuote] = useState<XLayerPhoneQuote | null>(null);
  const [error, setError] = useState("");
  const [hash, setHash] = useState("");
  useEffect(() => {
    void session.walletMnemonic().then((words) => loadXLayer(words, false)).then((row) => {
      setCoins(row.coins);
      setPay(row.coins[0]?.address ?? "");
    }).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [session.wallet?.id]);
  const payCoin = coins.find((coin) => coin.address === pay) ?? coins[0];
  const receiveCoin = coins.find((coin) => coin.address.toLowerCase() === receive.toLowerCase());
  const lookUp = async () => {
    const text = query.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(text)) { setError("Paste an X Layer coin contract."); return; }
    setReceive(text);
    setError("");
  };
  const refreshQuote = async () => {
    if (!payCoin || !receive || !amount) return;
    setError("");
    try {
      const words = await session.walletMnemonic();
      const row = await quoteXLayer(words, payCoin.native ? "OKB" : payCoin.address, receive, parseAmount(amount, payCoin.decimals), slip);
      setQuote(row);
      if (row.suggestedSlippageBps > slip) setSlip(row.suggestedSlippageBps);
    } catch (e) { setQuote(null); setError(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <SheetScroll>
      <View style={{ gap: 12 }}>
        <T v="headline">Swap</T>
        <T v="small">You pay {payCoin ? `${payCoin.symbol} · ${amountText(payCoin.balance, payCoin.decimals)}` : ""}</T>
        {coins.filter((coin) => coin.balance !== "0" || coin.native).map((coin) => (
          <Button key={coin.address} kind={pay === coin.address ? "primary" : "secondary"} label={coin.symbol} onPress={() => setPay(coin.address)} />
        ))}
        <Field value={amount} onChangeText={setAmount} placeholder="Amount" />
        <T v="small">You receive {receiveCoin?.symbol ?? (receive ? "Coin" : "")}</T>
        {coins.map((coin) => (
          <Button key={`r-${coin.address}`} kind={receive.toLowerCase() === coin.address.toLowerCase() ? "primary" : "secondary"} label={coin.symbol} onPress={() => setReceive(coin.address)} />
        ))}
        <Field value={query} onChangeText={setQuery} placeholder="Search or paste contract" />
        <Button kind="secondary" label="Use this coin" onPress={() => void lookUp()} />
        <View style={{ flexDirection: "row", gap: 8 }}>
          {[50, 100, 300, 500].map((bps) => <Button key={bps} kind={slip === bps ? "primary" : "secondary"} label={`${bps / 100}%`} onPress={() => setSlip(bps)} />)}
        </View>
        <Button kind="secondary" label="Get quote" onPress={() => void refreshQuote()} />
        {quote ? <T v="row">{amountText(quote.amountOut, quote.tokenOutDecimals)} {quote.tokenOutSymbol}</T> : null}
        {quote ? <T v="small">Minimum {amountText(quote.minOut, quote.tokenOutDecimals)} · Impact {quote.priceImpactPct}% · {quote.venue}</T> : null}
        {(quote?.warnings ?? []).map((warning) => <Notice key={warning.text}>{warning.text}</Notice>)}
        {error ? <Notice>{error}</Notice> : null}
        {hash ? <T v="small">{hash}</T> : null}
        <Button disabled={!quote || quote.sellable === false} label={quote?.needsApprove ? "Approve" : "Swap"} onPress={() => {
          if (!payCoin || !quote) return;
          void session.walletMnemonic().then((words) => swapXLayer(words, payCoin.native ? "OKB" : payCoin.address, receive, parseAmount(amount, payCoin.decimals), slip, quote)).then((row) => {
            setHash(row.hash);
            if (row.approved) setQuote({ ...quote, needsApprove: false });
          }).catch((e) => setError(e instanceof Error ? e.message : String(e)));
        }} />
        <Button kind="ghost" label="Close" onPress={onClose} />
      </View>
    </SheetScroll>
  );
}

function parseAmount(amount: string, decimals: number): string {
  const text = amount.trim();
  if (!/^\d+(\.\d+)?$/.test(text)) throw new Error("Enter a number like 1.5");
  const [w, f = ""] = text.split(".");
  if (f.length > decimals) throw new Error(`Use at most ${decimals} decimal places.`);
  return (BigInt(w!) * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0")).toString();
}
