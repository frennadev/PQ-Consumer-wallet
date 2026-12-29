import { useEffect, useMemo, useState } from "react";
import { Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import * as Clipboard from "expo-clipboard";
import { CameraView, useCameraPermissions } from "expo-camera";
import { COPY } from "../copy";
import { applyKey, percentOf, shortAddress } from "../amount";
import { prepareImportedSend } from "../chain/imported";
import { prepareVaultSend } from "../chain/vault";
import { checkRecipient, resolveRecipient } from "../chain/recipient";
import { holdAndPreview, submitHeld, type PreparedSpend } from "../chain/submit";
import { useSession } from "../state/session";
import { colors, radius } from "../theme";
import { Keypad, PercentRow } from "../ui/Keypad";
import { ErrorText, PrimaryButton } from "../ui/primitives";
import { ScanIcon } from "../ui/icons";
import { SignPreviewCard } from "../ui/SignPreview";
import { TokenMark } from "../ui/TokenMark";
import { formatToken, parseDecimal, sendGate } from "../../../extension/src/shared/solana-ux";

function friendlyBlock(block: string | null): string | null {
  if (!block) return null;
  if (block.toLowerCase().includes("mint")) return "This is a token address, not a wallet. A send here would not reach a wallet.";
  return block;
}

export function Send({ onClose, initialMint }: { onClose: () => void; initialMint?: string }) {
  const session = useSession();
  const tokens = session.overview?.tokens ?? [];
  const [mint, setMint] = useState(initialMint ?? tokens[0]?.mint ?? "SOL");
  const token = tokens.find((row) => row.mint === mint) ?? tokens[0];
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [scan, setScan] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const [done, setDone] = useState("");
  const [prepared, setPrepared] = useState<PreparedSpend | null>(null);
  const [resolved, setResolved] = useState<string | null>(null);
  const [domainMissing, setDomainMissing] = useState(false);
  const [check, setCheck] = useState<Awaited<ReturnType<typeof checkRecipient>> | null>(null);
  const [picker, setPicker] = useState(false);

  const balance = BigInt(token?.amount || "0");
  const decimals = token?.decimals ?? 9;
  const feeNote = session.wallet?.kind === "vault"
    ? `${COPY.networkFeeRelayer}. ${session.holder?.remainingLine ?? session.holder?.statusLine ?? "Standard tier. 20 sponsored transactions a day."}`
    : COPY.networkFeeSelf;

  const maxRaw = useMemo(() => {
    if (session.wallet?.kind === "imported" && mint === "SOL") return balance > 5000n ? balance - 5000n : 0n;
    return balance;
  }, [balance, mint, session.wallet?.kind]);

  useEffect(() => {
    let live = true;
    const handle = setTimeout(() => {
      resolveRecipient(to).then(async (next) => {
        if (!live) return;
        setResolved(next.address);
        setDomainMissing(next.domainMissing);
        setError(next.error ?? "");
        if (next.address) setCheck(await checkRecipient(next.address, mint));
        else setCheck(null);
      });
    }, 300);
    return () => {
      live = false;
      clearTimeout(handle);
    };
  }, [to, mint]);

  const rawAmount = parseDecimal(amount || "0", decimals);
  const gate = sendGate({
    raw: to,
    resolved,
    domainMissing,
    self: session.wallet?.address ?? "",
    check,
    recents: session.recents.map((row) => row.address),
    amount: rawAmount,
    amountInvalid: !!amount && rawAmount == null,
    spendable: maxRaw,
    symbol: token?.symbol ?? "SOL",
    sol: mint === "SOL",
    decimals,
  });

  const openReview = async () => {
    setError("");
    if (!gate.address) {
      setError(friendlyBlock(gate.block) || "Enter a recipient address.");
      return;
    }
    if (gate.block) {
      setError(friendlyBlock(gate.block) || "");
      return;
    }
    setBusy(true);
    try {
      if (session.wallet?.kind === "vault") {
        const keys = session.vaultKeys();
        if (!keys) throw new Error("Unlock the wallet first.");
        if (!session.overview?.exists) throw new Error("Set up the hybrid vault before sending.");
        const preparedSend = await prepareVaultSend(keys, gate.address, amount, mint);
        setPrepared(await holdAndPreview({ bytes: preparedSend.bytes, owner: keys.address, imported: false, preview: preparedSend.preview }));
      } else {
        const secret = session.importedSecret();
        if (!secret || !session.wallet) throw new Error("Unlock the wallet first.");
        const preparedSend = await prepareImportedSend(secret, session.wallet.address, gate.address, amount, mint);
        setPrepared(await holdAndPreview({ bytes: preparedSend.bytes, owner: session.wallet.address, imported: true, preview: preparedSend.preview }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!prepared || !gate.address) return;
    setBusy(true);
    setError("");
    try {
      const signature = await submitHeld(prepared.holdId, session.vaultKeys(), session.importedSecret());
      await session.rememberSend(gate.address);
      setDone(signature);
      await session.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const openScan = async () => {
    if (!permission?.granted) await requestPermission();
    setScan(true);
  };

  const suggestions = [...session.book, ...session.recents.map((row) => ({ address: row.address, label: "Recent" }))];
  const insets = useSafeAreaInsets();

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
    <KeyboardAvoidingView style={styles.wrap} behavior={Platform.OS === "ios" ? "padding" : "height"} keyboardVerticalOffset={8}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={[styles.scroll, { paddingBottom: 16 + insets.bottom }]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
      <View style={styles.top}>
        <Pressable onPress={onClose}><Text style={styles.close}>✕</Text></Pressable>
        <Text style={styles.title}>Send {token?.symbol ?? "SOL"}</Text>
        <Pressable onPress={async () => setTo(await Clipboard.getStringAsync())}><Text style={styles.paste}>{COPY.paste}</Text></Pressable>
      </View>

      <View style={styles.recipient}>
        <TextInput
          value={to}
          onChangeText={(value) => {
            setTo(value);
            setPrepared(null);
          }}
          placeholder={COPY.recipientHint}
          placeholderTextColor={colors.subtle}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="done"
          blurOnSubmit
          onSubmitEditing={() => Keyboard.dismiss()}
          style={styles.recipientInput}
        />
        <Pressable onPress={openScan} style={styles.scanBtn} accessibilityLabel={COPY.scanQr}>
          <ScanIcon />
        </Pressable>
      </View>
      {suggestions.length && !prepared ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ maxHeight: 40, marginBottom: 8 }}>
          {suggestions.slice(0, 8).map((row) => (
            <Pressable key={`${row.label}-${row.address}`} onPress={() => setTo(row.address)} style={styles.chip}>
              <Text style={styles.chipText}>{row.label || shortAddress(row.address)}</Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      <Pressable onPress={() => setPicker(true)} style={styles.tokenPill}>
        <TokenMark symbol={token?.symbol ?? "SOL"} mint={mint === "SOL" ? undefined : mint} logo={session.logos[mint]} size={22} />
        <Text style={styles.tokenPillText}>
          {token?.symbol ?? "SOL"} · {formatToken(balance, decimals)} available
        </Text>
      </Pressable>

      <Text style={styles.amount}>{amount || "0"}</Text>
      <Text style={styles.fee}>{feeNote}</Text>
      {gate.warns.map((warn) => (
        <Text key={warn} style={styles.warn}>{warn}</Text>
      ))}
      <ErrorText>{error}</ErrorText>
      {done ? <Text style={styles.done}>Sent. {done.slice(0, 8)}…</Text> : null}
      {prepared && !done ? (
        <ScrollView style={{ maxHeight: 220 }}>
          {prepared.preview.lines.map((line) => (
            <Text key={line.label} style={styles.reviewLine}>{line.label}: {line.value}</Text>
          ))}
          <SignPreviewCard preview={prepared.signPreview} loading={false} />
          <Pressable onPress={() => setPrepared(null)}>
            <Text style={styles.cancel}>{COPY.cancel}</Text>
          </Pressable>
        </ScrollView>
      ) : null}

      <PercentRow onPick={(pct) => { Keyboard.dismiss(); setAmount(percentOf(maxRaw, pct, decimals)); }} />
      <Keypad onKey={(key) => { Keyboard.dismiss(); setAmount((cur) => applyKey(cur, key, decimals)); }} />
      <PrimaryButton
        label={busy ? "Working…" : done ? "Close" : prepared ? COPY.confirm : COPY.review}
        disabled={busy || (!done && !prepared && !!gate.block)}
        onPress={() => {
          Keyboard.dismiss();
          if (done) onClose();
          else if (prepared) void submit();
          else void openReview();
        }}
      />
      </ScrollView>

      <Modal visible={scan} animationType="slide" onRequestClose={() => setScan(false)}>
        <View style={{ flex: 1, backgroundColor: colors.ground }}>
          <CameraView
            style={{ flex: 1 }}
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onBarcodeScanned={({ data }) => {
              setTo(data.replace(/^solana:/, "").split("?")[0] ?? data);
              setScan(false);
            }}
          />
          <Pressable onPress={() => setScan(false)} style={styles.scanClose}>
            <Text style={styles.close}>Close scanner</Text>
          </Pressable>
        </View>
      </Modal>
      <Modal visible={picker} animationType="slide" transparent onRequestClose={() => setPicker(false)}>
        <View style={styles.scrim}>
          <View style={styles.sheet}>
            <Text style={styles.title}>Choose a token</Text>
            {tokens.map((row) => (
              <Pressable key={row.mint} onPress={() => { setMint(row.mint); setPicker(false); setPrepared(null); }} style={styles.pick}>
                <TokenMark symbol={row.symbol} mint={row.mint === "SOL" ? undefined : row.mint} logo={session.logos[row.mint]} size={28} />
                <Text style={styles.pickText}>{row.symbol}</Text>
              </Pressable>
            ))}
            <Pressable onPress={() => setPicker(false)}><Text style={styles.cancel}>Close</Text></Pressable>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.ground },
  wrap: { flex: 1, backgroundColor: colors.ground },
  scroll: { flexGrow: 1, padding: 16, paddingTop: 18 },
  top: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 16 },
  close: { color: colors.text, fontSize: 20 },
  paste: { color: colors.focus, fontWeight: "700" },
  title: { color: colors.text, fontSize: 16, fontWeight: "700" },
  recipient: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    paddingLeft: 14,
    marginBottom: 10,
  },
  recipientInput: { flex: 1, height: 48, color: colors.text, fontSize: 15 },
  scanBtn: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  chip: { borderRadius: radius.md, borderWidth: 1, borderColor: colors.lineStrong, paddingHorizontal: 10, paddingVertical: 6, marginRight: 8 },
  chipText: { color: colors.soft, fontSize: 12, fontWeight: "700" },
  tokenPill: {
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.raised,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 8,
  },
  tokenPillText: { color: colors.soft, fontWeight: "700", fontSize: 13 },
  amount: { color: colors.text, fontSize: 52, fontWeight: "700", textAlign: "center", letterSpacing: -1.4, marginTop: 8 },
  fee: { color: colors.soft, textAlign: "center", marginVertical: 10, fontSize: 13 },
  warn: { color: colors.warning, textAlign: "center", fontSize: 12, marginBottom: 4 },
  done: { color: colors.success, textAlign: "center", marginBottom: 8 },
  reviewLine: { color: colors.soft, fontSize: 13, marginBottom: 4 },
  cancel: { color: colors.focus, fontWeight: "700", marginTop: 8, textAlign: "center" },
  scanClose: { padding: 20, alignItems: "center" },
  scrim: { flex: 1, backgroundColor: colors.trayScrim, justifyContent: "flex-end" },
  sheet: { backgroundColor: colors.surface, padding: 16, borderTopLeftRadius: 16, borderTopRightRadius: 16, maxHeight: "70%" },
  pick: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.line },
  pickText: { color: colors.text, fontWeight: "700" },
});
