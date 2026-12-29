import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { COPY } from "../copy";
import { seedFromMnemonic, vaultKeysFromSeed } from "../crypto/keys";
import { ensureVaultReady, moveText, reviewProtectMove, stepProtectMove, type ProtectReview } from "../chain/protect";
import { useSession } from "../state/session";
import { colors } from "../theme";
import { ErrorText, PrimaryButton } from "../ui/primitives";

export function Protect({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const [review, setReview] = useState<ProtectReview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const vaultWallet = session.meta.wallets.find((row) => row.kind === "vault");

  useEffect(() => {
    if (!session.wallet || session.wallet.kind !== "imported") return;
    if (!vaultWallet) {
      setError("Create a post-quantum wallet first, then move these funds into it.");
      return;
    }
    reviewProtectMove(session.wallet.address, vaultWallet.address)
      .then(setReview)
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, [session.wallet, vaultWallet]);

  const run = async () => {
    if (!session.wallet || !vaultWallet) return;
    setBusy(true);
    setError("");
    try {
      const words = await session.mnemonicFor(vaultWallet.id).catch(() => null);
      if (!words) throw new Error("Unlock the vault wallet to receive these funds.");
      const keys = vaultKeysFromSeed(seedFromMnemonic(words), vaultWallet.identityIndex, vaultWallet.signingIndex);
      try {
        await ensureVaultReady(keys);
        const secret = session.importedSecret();
        if (!secret) throw new Error("Unlock the wallet first.");
        for (let i = 0; i < 12; i++) {
          const step = await stepProtectMove(secret, session.wallet.address, vaultWallet.address);
          if (step.done) break;
        }
        setDone(true);
        await session.refresh();
      } finally {
        keys.edSecret.fill(0);
        keys.signSecret.fill(0);
        keys.falconSecret.fill(0);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.wrap}>
      <Pressable onPress={onClose}><Text style={styles.close}>✕</Text></Pressable>
      <Text style={styles.title}>{COPY.moveToVault}</Text>
      <Text style={styles.lede}>These balances move from this imported account to a vault address. The vault address is not the same as this account.</Text>
      <ScrollView>
        {review?.empty ? <Text style={styles.lede}>This account has no SOL or token balance to move.</Text> : null}
        {review?.moves.map((row) => (
          <View key={row.mint} style={styles.row}>
            <Text style={styles.symbol}>{row.symbol}</Text>
            <Text style={styles.amount}>{moveText(row)}</Text>
          </View>
        ))}
        {review ? <Text style={styles.lede}>Network fee: paid by Aetherbase</Text> : null}
        {done ? <Text style={styles.ok}>The funds now sit at the vault address. This imported account is still in the wallet.</Text> : null}
        <ErrorText>{error}</ErrorText>
      </ScrollView>
      <PrimaryButton label={busy ? "Moving…" : done ? "Done" : "Move to the vault"} disabled={busy || !!review?.empty} onPress={done ? onClose : run} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground, padding: 16, paddingTop: 18 },
  close: { color: colors.text, fontSize: 20 },
  title: { color: colors.text, fontSize: 20, fontWeight: "700", marginTop: 12 },
  lede: { color: colors.muted, marginTop: 8, lineHeight: 18 },
  row: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.line },
  symbol: { color: colors.text, fontWeight: "700" },
  amount: { color: colors.text },
  ok: { color: colors.success, marginTop: 12 },
});
