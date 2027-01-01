import { useEffect, useMemo, useState } from "react";
import { Linking, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { formatToken, parseDecimal, sendGate } from "../../../extension/src/shared/solana-ux";
import { applyKey, formatUsd, percentOf, shareOf, shortAddress, tokensForUsd } from "../amount";
import { isNetworkSpend } from "../chain/network-holds";
import { addressFits, addressKind, bare, coinFor, explorerFor, infoOf, isGasCoin, networkOf, plainError, type Network } from "../chain/networks";
import { checkSideRecipient, prepareSideSend, sideRoom } from "../chain/side";
import { prepareImportedSend } from "../chain/imported";
import { checkRecipient, resolveRecipient } from "../chain/recipient";
import { holdAndPreview, submitHeld, type PreparedSpend } from "../chain/submit";
import { prepareVaultSend } from "../chain/vault";
import { COPY } from "../copy";
import { usdPriceFor } from "../price";
import { useSession } from "../state/session";
import { colors, radius } from "../theme";
import { Art, Bead } from "../ui/glass";
import { haptic } from "../ui/haptics";
import { Icon } from "../ui/icons";
import { Keypad, ShareSlider } from "../ui/Keypad";
import { BigAmount, CoinRow, Finish, TokenButton, MaxButton, useKeyHeight, useShort } from "../ui/money";
import { Press, Swapper } from "../ui/motion";
import { Sheet, SheetHead, SheetScroll, useBack, useSheetLock } from "../ui/overlay";
import { AddressGroups, Button, Chip, Field, Notice, Row } from "../ui/primitives";
import { Scanner } from "../ui/Scanner";
import { CareAck, SignPreviewCard } from "../ui/SignPreview";
import { SlideToSign } from "../ui/SlideToSign";
import { T } from "../ui/text";
import { TokenMark } from "../ui/TokenMark";

function friendlyBlock(block: string | null): string | null {
  if (!block) return null;
  if (block.toLowerCase().includes("mint")) return "This is a coin address, not a wallet. A send here would not reach a wallet.";
  return block;
}

type Step = "amount" | "to" | "review" | "done";
/** The answer for one exact text. A changed address has no answer until it has been looked up itself. */
interface Looked { to: string; mint: string; address: string | null; missing: boolean; error: string; check: Awaited<ReturnType<typeof checkRecipient>> | null; /** Set by the other networks, which check and warn in one go. */ warns?: string[] }

export function Send({ onClose, initialMint, initialTo = "", onReceive }: { onClose: () => void; initialMint?: string; initialTo?: string; onReceive: (network?: Network) => void }) {
  const session = useSession();
  const worthOf = (row: { mint: string; amount: string; decimals: number }) => (Number(row.amount) / 10 ** row.decimals) * (usdPriceFor(row.mint, session.prices) ?? 0);
  const tokens = [...session.coins].sort((a, b) => worthOf(b) - worthOf(a));
  const imported = session.wallet?.kind === "imported";
  const [step, setStep] = useState<Step>("amount");
  const [mint, setMint] = useState(() => initialMint ?? (initialTo ? coinFor(initialTo, tokens) : tokens.find((row) => row.amount !== "0")?.mint ?? tokens[0]?.mint ?? "SOL"));
  const token = tokens.find((row) => row.mint === mint) ?? { mint, amount: "0", decimals: networkOf(mint) === "solana" ? 9 : 18, symbol: mint === infoOf(networkOf(mint)).coin ? infoOf(networkOf(mint)).gas : shortAddress(bare(mint)), name: "" };
  const network = networkOf(mint);
  const side = network === "solana" ? null : network;
  const walletId = session.wallet?.id ?? "";
  const [typed, setTyped] = useState("");
  const [inUsd, setInUsd] = useState(false);
  const [to, setTo] = useState(initialTo);
  const [looked, setLooked] = useState<Looked | null>(null);
  const [prepared, setPrepared] = useState<PreparedSpend | null>(null);
  const [signAck, setSignAck] = useState(false);
  const [signature, setSignature] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [scan, setScan] = useState(false);
  const [picker, setPicker] = useState(false);
  const keyHeight = useKeyHeight(610);
  const short = useShort();

  const { decimals, symbol } = token;
  const balance = BigInt(token.amount || "0");
  const [room, setRoom] = useState<{ key: string; max: bigint } | null>(null);
  const roomKey = `${mint}:${token.amount}`;
  // Until the fee is known the whole balance is offered; the review checks it again before anything is signed.
  const maxRaw = side ? (room?.key === roomKey ? room.max : balance) : imported && mint === "SOL" ? (balance > 5000n ? balance - 5000n : 0n) : balance;
  const price = usdPriceFor(mint, session.prices);
  const amount = inUsd ? tokensForUsd(typed, price, decimals) : typed;
  const raw = parseDecimal(amount || "0", decimals);
  const over = raw != null && raw > maxRaw;
  const worth = raw == null || price == null ? null : (Number(raw) / 10 ** decimals) * price;

  useSheetLock(busy);
  const back = step === "review" ? () => { setPrepared(null); setSignAck(false); setError(""); setStep("to"); } : step === "to" ? () => { setError(""); setStep("amount"); } : undefined;
  useBack(!!back && !busy, () => back?.());

  useEffect(() => {
    let live = true;
    const text = to.trim();
    if (!text) { setLooked(null); return; }
    const timer = setTimeout(async () => {
      try {
        if (side) {
          const next = await checkSideRecipient(side, walletId, session.sides[side].address, text);
          if (live) setLooked({ to: text, mint, address: next.address, missing: false, error: next.block, check: null, warns: next.warns });
          return;
        }
        const next = await resolveRecipient(text);
        let check: Looked["check"] = null;
        let failed = next.error ?? "";
        if (next.address) check = await checkRecipient(next.address, mint).catch(() => { failed = "Could not check this address. Try again."; return null; });
        if (live) setLooked({ to: text, mint, address: next.address, missing: next.domainMissing, error: failed, check });
      } catch (err) {
        if (live) setLooked({ to: text, mint, address: null, missing: false, error: side ? plainError(err, side) : err instanceof Error ? err.message : String(err), check: null });
      }
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [to, mint]);

  useEffect(() => {
    if (!side || !isGasCoin(mint) || balance === 0n) return;
    let live = true;
    void sideRoom(walletId, token).then((max) => { if (live) setRoom({ key: roomKey, max }); }).catch(() => undefined);
    return () => { live = false; };
  }, [roomKey, side, walletId]);

  const answer = looked && looked.to === to.trim() && looked.mint === mint ? looked : null;
  const gate = side ? { address: answer?.address ?? null, block: null, warns: answer?.warns ?? [] } : sendGate({
    raw: to,
    resolved: answer?.address ?? null,
    domainMissing: answer?.missing ?? false,
    self: session.wallet?.address ?? "",
    check: answer?.check ?? null,
    recents: session.recents.map((row) => row.address),
    amount: raw,
    amountInvalid: !!amount && raw == null,
    spendable: maxRaw,
    symbol,
    sol: mint === "SOL",
    decimals,
  });
  // Every vault address is off the curve by design, so for the user's own wallets that is expected, not a warning.
  const mine = session.meta.wallets.some((row) => row.address === gate.address);
  const warns = gate.warns.filter((warn) => !(mine && warn.includes("curve"))).map((warn) => (warn.includes("curve") ? "This may belong to an app, not a person. Check it before sending." : warn));
  const wrongPlace = !side && addressKind(to) ? `This is not a Solana address. To send there, pick a coin on ${addressKind(to) === "EVM" ? "Ethereum, Base or X Layer" : "Starknet"}.` : null;
  const blocked = wrongPlace ?? friendlyBlock(gate.block);
  const ready = !!gate.address && !blocked && !!(side ? answer : answer?.check);

  const review = async () => {
    if (!gate.address || !ready) return;
    setBusy(true);
    setError("");
    try {
      if (side) {
        if (!raw) throw new Error("Enter an amount.");
        await new Promise((resolve) => setTimeout(resolve, 60));
        setPrepared(await prepareSideSend(walletId, token, gate.address, raw));
      } else if (!imported) {
        const keys = session.vaultKeys();
        if (!keys) throw new Error("Unlock the wallet first.");
        if (!session.overview?.exists) throw new Error("Set up the hybrid vault before sending.");
        const made = await prepareVaultSend(keys, gate.address, amount, mint);
        setPrepared(await holdAndPreview({ bytes: made.bytes, owner: keys.address, imported: false, preview: made.preview }));
      } else {
        const secret = session.importedSecret();
        if (!secret || !session.wallet) throw new Error("Unlock the wallet first.");
        const made = await prepareImportedSend(secret, session.wallet.address, gate.address, amount, mint);
        setPrepared(await holdAndPreview({ bytes: made.bytes, owner: session.wallet.address, imported: true, preview: made.preview }));
      }
      setSignAck(false);
      setStep("review");
    } catch (err) {
      haptic.reject();
      setError(side ? plainError(err, side, true) : err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!prepared || !gate.address) return;
    if (prepared.signPreview?.needsAck && !signAck) {
      setError("Confirm you have read the warning before approving.");
      return;
    }
    const address = gate.address;
    setBusy(true);
    setError("");
    try {
      await new Promise((resolve) => setTimeout(resolve, 60));
      setSignature(isNetworkSpend(prepared) ? await prepared.send() : await submitHeld(prepared.holdId, session.vaultKeys(), session.importedSecret()));
      setStep("done");
      haptic.confirm();
      void session.rememberSend(address).catch(() => undefined);
      void session.refresh();
    } catch (err) {
      haptic.reject();
      setError(side ? plainError(err, side) : err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const people = useMemo(() => {
    const seen = new Set([session.wallet?.address]);
    const rows: { address: string; name: string; kind: string }[] = [];
    const add = (address: string, name: string, kind: string) => { if (addressFits(address, network) && !seen.has(address)) { seen.add(address); rows.push({ address, name, kind }); } };
    session.book.forEach((row) => add(row.address, row.label, "Saved"));
    session.meta.wallets.forEach((row) => add(row.address, row.name, "Your wallet"));
    session.recents.forEach((row) => add(row.address, shortAddress(row.address), "Recent"));
    return rows.slice(0, 12);
  }, [session.book, session.meta.wallets, session.recents, session.wallet?.address, network]);
  const name = people.find((row) => row.address === gate.address)?.name;

  if (step === "done") {
    return (
      <Finish art={<Art name="sent" size={240} />} title="Sent" note={`${amount} ${symbol} is on its way to ${name ?? shortAddress(gate.address ?? "")}.`}>
        <Button label="Done" onPress={onClose} />
        <Button kind="ghost" icon="external" label="View transaction" onPress={() => void Linking.openURL(explorerFor(network, "tx", signature))} />
      </Finish>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <View style={{ marginHorizontal: -20 }}><SheetHead title={step === "review" ? "Check and sign" : step === "to" ? "Who gets it?" : COPY.send} onBack={back} /></View>
      {step === "amount" ? (
        <Swapper id="amount" style={{ flex: 1 }}>
          <TokenButton wide symbol={symbol} mint={mint} logo={session.logos[mint]} note={`${formatToken(balance, decimals)} available`} onPress={() => setPicker(true)} />
          <View style={{ flex: 1, minHeight: 116, alignItems: "center", justifyContent: "center" }}>
            <BigAmount text={typed} prefix={inUsd ? "$" : ""} suffix={inUsd ? undefined : symbol} wrong={over} />
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {price != null ? (
              <Press label={inUsd ? `Type in ${symbol}` : "Type in dollars"} onPress={() => { setTyped(inUsd ? amount : worth ? worth.toFixed(2) : ""); setInUsd(!inUsd); }} style={{ flexDirection: "row", alignItems: "center", gap: 7, height: 44, paddingHorizontal: 14 }}>
                <T v="row" c={colors.muted}>{inUsd ? `${amount || "0"} ${symbol}` : formatUsd(worth ?? 0)}</T>
                <Icon name="swap" size={16} color={colors.muted} />
              </Press>
            ) : null}
              {short && maxRaw > 0n ? <MaxButton onPress={() => { setInUsd(false); setTyped(percentOf(maxRaw, 100, decimals)); }} /> : null}
            </View>
          </View>
          {short ? null : <ShareSlider percent={shareOf(raw, maxRaw)} onChange={(pct) => { setInUsd(false); setTyped(pct ? percentOf(maxRaw, pct, decimals) : ""); }} />}
          <View style={{ height: 8 }} />
          <Keypad height={keyHeight} onKey={(key) => setTyped((cur) => applyKey(cur, key, inUsd ? 2 : decimals))} onClear={() => setTyped("")} />
          {maxRaw <= 0n
            ? <Button style={{ marginTop: 14 }} icon="receive" label={`Add ${symbol} first`} onPress={() => onReceive(network)} />
            : <Button style={{ marginTop: 14 }} label={over ? `Not enough ${symbol}` : COPY.continue} disabled={!raw || over} onPress={() => setStep("to")} />}
        </Swapper>
      ) : null}

      {step === "to" ? (
        <Swapper id="to" style={{ flex: 1 }}>
          <Field value={to} onChangeText={(text) => { setTo(text); setError(""); }} placeholder={side ? `${infoOf(network).label} address` : COPY.recipientHint} autoFocus={!to && !people.length} autoCapitalize="none" autoCorrect={false} spellCheck={false} mono={to.length > 20} editable={!busy} actions={
            to ? <Press label="Clear" onPress={() => setTo("")} style={{ width: 46, height: 46, alignItems: "center", justifyContent: "center" }}><Icon name="x" size={18} color={colors.muted} /></Press> : null
          } />
          <View style={{ flexDirection: "row", gap: 10, marginTop: 10 }}>
            <Chip icon="copy" label={COPY.paste} style={{ flex: 1, height: 48 }} onPress={async () => setTo((await Clipboard.getStringAsync()).trim())} />
            <Chip icon="scan" label="Scan" style={{ flex: 1, height: 48 }} onPress={() => setScan(true)} />
          </View>
          <SheetScroll style={{ flex: 1, marginTop: 14 }} contentContainerStyle={{ gap: 10, paddingBottom: 16 }}>
            {to.trim() && !answer && !blocked ? <T v="small">Checking the address…</T> : null}
            {ready && gate.address !== to.trim() ? <View style={{ padding: 16, borderRadius: radius.md, backgroundColor: colors.raised }}><AddressGroups address={gate.address!} /></View> : null}
            {to.trim() ? <Notice>{blocked || error || answer?.error}</Notice> : null}
            {ready && infoOf(network).kind === "EVM" ? <T v="small">{`This goes out on ${infoOf(network).label}. Sending to an exchange? It must take ${symbol} on ${infoOf(network).label}.`}</T> : null}
            {to.trim() && !blocked ? warns.map((warn) => <Notice key={warn} tone="warning">{warn}</Notice>) : null}
            {!to.trim() && people.length ? <View>{people.map((row, i) => <Row key={row.address} title={row.name} sub={row.kind === "Recent" ? row.kind : `${row.kind} · ${shortAddress(row.address)}`} lead={<Bead seed={row.address} size={42} />} last={i === people.length - 1} onPress={() => setTo(row.address)} />)}</View> : null}
          </SheetScroll>
          <Button label={busy ? "Getting it ready" : COPY.review} busy={busy} disabled={!ready} onPress={() => void review()} />
        </Swapper>
      ) : null}

      {step === "review" && prepared ? (
        <Swapper id="review" style={{ flex: 1 }}>
          <SheetScroll style={{ flex: 1 }} contentContainerStyle={{ gap: 14, paddingBottom: 18 }}>
            <View style={{ alignItems: "center", paddingVertical: 12, gap: 6 }}>
              <TokenMark symbol={symbol} mint={mint} logo={session.logos[mint]} size={58} />
              <BigAmount text={amount} suffix={symbol} />
              {worth != null ? <T v="row" c={colors.muted}>{formatUsd(worth)}</T> : null}
            </View>
            <View style={{ padding: 18, borderRadius: radius.lg, backgroundColor: colors.raised, gap: 10 }}>
              <T v="label" c={colors.muted}>{`To ${name ?? "this address"}${session.networks.length > 1 ? ` on ${infoOf(network).label}` : ""}`}</T>
              <AddressGroups address={gate.address ?? ""} />
            </View>
            {warns.map((warn) => <Notice key={warn} tone="warning">{warn}</Notice>)}
            <SignPreviewCard preview={prepared.signPreview} loading={false} extra={prepared.preview.lines.filter((line) => line.label === "Balance after")} />
            {prepared.signPreview?.needsAck ? <CareAck checked={signAck} onChange={setSignAck} /> : null}
            <Notice>{error}</Notice>
          </SheetScroll>
          <SlideToSign label="Slide to send" busyLabel="Sending" busy={busy} disabled={!!prepared.signPreview?.needsAck && !signAck} single={isNetworkSpend(prepared) ? prepared.single : imported} onSign={() => void submit()} />
        </Swapper>
      ) : null}

      <Scanner visible={scan} onClose={() => setScan(false)} onCode={(text) => { setTo(text); setScan(false); }} />
      <Sheet visible={picker} onClose={() => setPicker(false)} title="Choose a coin">
        <SheetScroll style={{ maxHeight: 520 }}>
          {tokens.filter((row) => networkOf(row.mint) === "solana" || row.amount !== "0").map((row, i, all) => <CoinRow key={row.mint} token={row} chain={session.networks.length > 1} prices={session.prices} logo={session.logos[row.mint]} last={i === all.length - 1} onPress={() => { setMint(row.mint); setTyped(""); setInUsd(false); setPicker(false); }} />)}
        </SheetScroll>
      </Sheet>
    </View>
  );
}
