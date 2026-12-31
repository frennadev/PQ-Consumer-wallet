import { useState } from "react";
import { View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { COPY } from "../copy";
import { addressFits, addressKind, infoOf, networkOf } from "../chain/networks";
import { SIDE, findCoin } from "../chain/side";
import { lookupMint, type TokenHit } from "../chain/token-meta";
import { saveCustomToken } from "../storage/prefs";
import { secureStore } from "../storage/secure";
import { useSession } from "../state/session";
import { Button, Chip, Field, Notice } from "../ui/primitives";
import { CoinRow } from "../ui/money";
import { T } from "../ui/text";
import { useToast } from "../ui/toast";
import { colors } from "../theme";

export function AddToken({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const toast = useToast();
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  /** The same address can be a coin on more than one network. Only then is there something to ask. */
  const [choices, setChoices] = useState<TokenHit[]>([]);
  const save = async (token: TokenHit) => {
    if (!session.wallet) throw new Error("Unlock the wallet first.");
    await saveCustomToken(secureStore, { walletId: session.wallet.id, mint: token.mint, symbol: token.symbol, name: token.name, decimals: token.decimals, logo: token.logo });
    toast(`${token.symbol} added`);
    onClose();
    void session.refresh();
  };
  const add = async () => {
    setBusy(true);
    setError("");
    try {
      if (!session.wallet) throw new Error("Unlock the wallet first.");
      if (!addressKind(value)) return await save(await lookupMint(value.trim()));
      const places = SIDE.filter((id) => session.networks.includes(id) && addressFits(value, id));
      if (!places.length) throw new Error("This wallet only holds Solana coins.");
      const found = await findCoin(places, session.wallet.id, value);
      if (found.length === 1) await save(found[0]!);
      else setChoices(found);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: 12 }}>
      <Field value={value} onChangeText={(text) => { setValue(text); setError(""); setChoices([]); }} placeholder={COPY.tokenAddress} autoCapitalize="none" autoCorrect={false} mono={!!value} actions={value ? null : <Chip label={COPY.paste} onPress={async () => { setChoices([]); setValue((await Clipboard.getStringAsync()).trim()); }} />} />
      <Notice>{error}</Notice>
      {choices.length ? (
        <View>
          <T v="title" style={{ paddingVertical: 8 }}>Which one?</T>
          {choices.map((coin, i) => <CoinRow key={coin.mint} token={coin} logo={session.logos[coin.mint]} prices={session.prices} chain right={<T v="label" c={colors.muted}>{infoOf(networkOf(coin.mint)).label}</T>} last={i === choices.length - 1} onPress={() => void save(coin).catch((err) => setError(err instanceof Error ? err.message : String(err)))} />)}
        </View>
      ) : <Button label={busy ? "Adding" : COPY.addToken} busy={busy} disabled={!value.trim()} onPress={() => void add()} />}
    </View>
  );
}
