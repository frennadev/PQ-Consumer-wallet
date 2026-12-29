import { useMemo, useState } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { COPY } from "../copy";
import { applyKey, percentOf } from "../amount";
import { sendFromImported } from "../chain/imported";
import { sendFromVault } from "../chain/vault";
import { useSession } from "../state/session";
import { colors } from "../theme";
import { Keypad, PercentRow } from "../ui/Keypad";
import { ErrorText, Field, PrimaryButton } from "../ui/primitives";
import { formatToken } from "../../../extension/src/shared/solana-ux";

export function Send({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const tokens = session.overview?.tokens ?? [];
  const [mint, setMint] = useState(tokens[0]?.mint ?? "SOL");
  const token = tokens.find((row) => row.mint === mint) ?? tokens[0];
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [scan, setScan] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const [done, setDone] = useState("");
  const [review, setReview] = useState(false);

  const balance = BigInt(token?.amount || "0");
  const decimals = token?.decimals ?? 9;
  const feeNote = session.wallet?.kind === "vault"
    ? `${COPY.networkFeeRelayer}. ${session.holder?.remainingLine ?? session.holder?.statusLine ?? "Standard tier. 20 sponsored transactions a day."}`
    : COPY.networkFeeSelf;

  const maxRaw = useMemo(() => {
    if (session.wallet?.kind === "imported" && mint === "SOL") return balance > 5000n ? balance - 5000n : 0n;
    return balance;
  }, [balance, mint, session.wallet?.kind]);

  const openReview = () => {
    setError("");
    if (!to.trim()) {
      setError("Enter a recipient address.");
      return;
    }
    if (!amount || Number(amount) <= 0) {
      setError("Enter an amount.");
      return;
    }
    setReview(true);
  };

  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      if (session.wallet?.kind === "vault") {
        const keys = session.vaultKeys();
        if (!keys) throw new Error("Unlock the wallet first.");
        if (!session.overview?.exists) throw new Error("Create the hybrid vault before sending.");
        const result = await sendFromVault(keys, to, amount, mint);
        setDone(result.signature);
      } else {
        const secret = session.importedSecret();
        if (!secret || !session.wallet) throw new Error("Unlock the wallet first.");
        const result = await sendFromImported(secret, session.wallet.address, to, amount, mint);
        setDone(result.signature);
      }
      await session.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.wrap}>
      <View style={styles.top}>
        <Pressable onPress={onClose}><Text style={styles.close}>✕</Text></Pressable>
        <Text style={styles.title}>Send {token?.symbol ?? "SOL"}</Text>
        <Pressable onPress={() => setMint(tokens[(tokens.findIndex((row) => row.mint === mint) + 1) % Math.max(tokens.length, 1)]?.mint ?? "SOL")}>
          <Text style={styles.tokenPick}>{token?.symbol ?? "SOL"}</Text>
        </Pressable>
      </View>
      <Field value={to} onChangeText={setTo} placeholder={COPY.recipientHint} autoCapitalize="none" />
      <Pressable
        onPress={async () => {
          if (!permission?.granted) await requestPermission();
          setScan(true);
        }}
      >
        <Text style={styles.scan}>{COPY.scanQr}</Text>
      </Pressable>
      <Text style={styles.amount}>{amount || "0"}</Text>
      <Text style={styles.fiat}>{token ? `${formatToken(balance, decimals)} ${token.symbol}` : ""}</Text>
      <Text style={styles.fee}>{feeNote}</Text>
      <ErrorText>{error}</ErrorText>
      {done ? <Text style={styles.done}>Sent. {done.slice(0, 8)}…</Text> : null}
      <PercentRow onPick={(pct) => setAmount(percentOf(maxRaw, pct, decimals))} />
      <Keypad onKey={(key) => setAmount((cur) => applyKey(cur, key, decimals))} />
      <PrimaryButton
        label={busy ? "Sending…" : done ? "Close" : review ? COPY.confirm : COPY.review}
        disabled={busy}
        onPress={done ? onClose : review ? submit : openReview}
      />
      {review && !done ? (
        <View style={styles.review}>
          <Text style={styles.reviewLine}>To {to.trim()}</Text>
          <Text style={styles.reviewLine}>
            {amount} {token?.symbol ?? "SOL"}
          </Text>
          <Text style={styles.reviewLine}>{feeNote}</Text>
          <Text style={styles.reviewLine}>
            {session.wallet?.kind === "vault" ? "Ed25519 + Falcon-512" : COPY.schemeImported}
          </Text>
          <Pressable onPress={() => setReview(false)}>
            <Text style={styles.scan}>{COPY.cancel}</Text>
          </Pressable>
        </View>
      ) : null}

      <Modal visible={scan} animationType="slide">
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
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground, padding: 16, paddingTop: 18 },
  top: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 16 },
  close: { color: colors.text, fontSize: 20 },
  title: { color: colors.text, fontSize: 16, fontWeight: "700" },
  tokenPick: { color: colors.focus, fontWeight: "700" },
  scan: { color: colors.violet, fontWeight: "700", marginBottom: 12 },
  amount: { color: colors.text, fontSize: 52, fontWeight: "700", textAlign: "center", letterSpacing: -1.4 },
  fiat: { color: colors.muted, textAlign: "center", marginTop: 4 },
  fee: { color: colors.soft, textAlign: "center", marginVertical: 10, fontSize: 13 },
  done: { color: colors.success, textAlign: "center", marginBottom: 8 },
  review: { backgroundColor: colors.surface, borderRadius: 14, borderWidth: 1, borderColor: colors.line, padding: 12, marginBottom: 10 },
  reviewLine: { color: colors.soft, fontSize: 13, marginBottom: 4 },
  scanClose: { padding: 20, alignItems: "center" },
});
