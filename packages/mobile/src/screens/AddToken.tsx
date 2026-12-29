import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { COPY } from "../copy";
import { lookupMint } from "../chain/token-meta";
import { saveCustomToken } from "../storage/prefs";
import { secureStore } from "../storage/secure";
import { useSession } from "../state/session";
import { colors } from "../theme";
import { ErrorText, Field, PrimaryButton } from "../ui/primitives";

export function AddToken({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  return (
    <View style={styles.wrap}>
      <Pressable onPress={onClose}><Text style={styles.close}>✕</Text></Pressable>
      <Text style={styles.title}>{COPY.addToken}</Text>
      <Text style={styles.lede}>Paste the token address. It is added to this wallet after the account is read.</Text>
      <Field value={value} onChangeText={setValue} placeholder={COPY.tokenAddress} autoCapitalize="none" />
      <ErrorText>{error}</ErrorText>
      <PrimaryButton
        label={busy ? "Adding…" : COPY.addToken}
        disabled={busy}
        onPress={async () => {
          setBusy(true);
          setError("");
          try {
            if (!session.wallet) throw new Error("Unlock the wallet first.");
            const token = await lookupMint(value.trim());
            await saveCustomToken(secureStore, {
              walletId: session.wallet.id,
              mint: token.mint,
              symbol: token.symbol,
              name: token.name,
              decimals: token.decimals,
              logo: token.logo,
            });
            await session.refresh();
            onClose();
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          } finally {
            setBusy(false);
          }
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground, padding: 16, paddingTop: 18 },
  close: { color: colors.text, fontSize: 20 },
  title: { color: colors.text, fontSize: 20, fontWeight: "700", marginTop: 12, marginBottom: 8 },
  lede: { color: colors.muted, marginBottom: 12 },
});
