import { useState } from "react";
import { View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { COPY } from "../copy";
import { addressNetwork, plainError } from "../chain/networks";
import { lookupSide } from "../chain/side";
import { lookupMint } from "../chain/token-meta";
import { saveCustomToken } from "../storage/prefs";
import { secureStore } from "../storage/secure";
import { useSession } from "../state/session";
import { Button, Chip, Field, Notice } from "../ui/primitives";
import { useToast } from "../ui/toast";

export function AddToken({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const toast = useToast();
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    setError("");
    try {
      if (!session.wallet) throw new Error("Unlock the wallet first.");
      const side = addressNetwork(value);
      if (side && !session.networks.includes(side)) throw new Error("This wallet only holds Solana coins.");
      const token = side ? await lookupSide(side, session.wallet.id, value.trim()).catch((err) => { throw new Error(plainError(err, side)); }) : await lookupMint(value.trim());
      await saveCustomToken(secureStore, { walletId: session.wallet.id, mint: token.mint, symbol: token.symbol, name: token.name, decimals: token.decimals, logo: token.logo });
      toast(`${token.symbol} added`);
      onClose();
      void session.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: 12 }}>
      <Field value={value} onChangeText={(text) => { setValue(text); setError(""); }} placeholder={COPY.tokenAddress} autoCapitalize="none" autoCorrect={false} mono={!!value} actions={value ? null : <Chip label={COPY.paste} onPress={async () => setValue((await Clipboard.getStringAsync()).trim())} />} />
      <Notice>{error}</Notice>
      <Button label={busy ? "Adding" : COPY.addToken} busy={busy} disabled={!value.trim()} onPress={() => void add()} />
    </View>
  );
}
