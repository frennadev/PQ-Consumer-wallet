import { useState } from "react";
import { View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { classifyRecipient } from "../../../extension/src/shared/solana-ux";
import { shortAddress } from "../amount";
import { addressNetwork, infoOf } from "../chain/networks";
import { COPY } from "../copy";
import { useSession } from "../state/session";
import { removeAddressBook, saveAddressBook } from "../storage/prefs";
import { secureStore } from "../storage/secure";
import { colors } from "../theme";
import { Bead } from "../ui/glass";
import { Icon } from "../ui/icons";
import { Press } from "../ui/motion";
import { Sheet, SheetScroll } from "../ui/overlay";
import { Button, Chip, Field, Notice, Row } from "../ui/primitives";
import { T } from "../ui/text";

export function AddressBook() {
  const session = useSession();
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState("");
  const [address, setAddress] = useState("");
  const [error, setError] = useState("");
  const save = async () => {
    setError("");
    try {
      if (!session.wallet) throw new Error("Unlock the wallet first.");
      if (!label.trim() || !address.trim()) throw new Error("Enter a name and an address.");
      if (!addressNetwork(address) && classifyRecipient(address.trim()).kind === "invalid") throw new Error("That is not an address. Check it was copied in full.");
      await saveAddressBook(secureStore, { walletId: session.wallet.id, address: address.trim(), label: label.trim() });
      setLabel("");
      setAddress("");
      setAdding(false);
      await session.reloadPrefs();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  return (
    <View style={{ flex: 1 }}>
      <SheetScroll style={{ flex: 1 }}>
        {!session.book.length ? <View style={{ alignItems: "center", gap: 12, paddingVertical: 70 }}><Icon name="book" size={36} color={colors.subtle} /><T v="headline">No saved people yet</T><T v="body" center>Save an address once, then just tap a name to send.</T></View> : null}
        {session.book.map((row, i) => (
          <Row key={row.address} title={row.label} sub={`${infoOf(addressNetwork(row.address) ?? "solana").label} · ${shortAddress(row.address)}`} lead={<Bead seed={row.address} size={44} />} last={i === session.book.length - 1} right={
            <Press label={`Remove ${row.label}`} onPress={async () => { if (!session.wallet) return; await removeAddressBook(secureStore, session.wallet.id, row.address); await session.reloadPrefs(); }} style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}><Icon name="trash" size={19} color={colors.muted} /></Press>
          } />
        ))}
      </SheetScroll>
      <Button icon="plus" label="Add a person" onPress={() => setAdding(true)} />
      <Sheet visible={adding} onClose={() => setAdding(false)} title="Add a person">
        <View style={{ gap: 12 }}>
          <Field value={label} onChangeText={setLabel} placeholder="Name" maxLength={30} />
          <Field value={address} onChangeText={setAddress} placeholder="Address" autoCapitalize="none" autoCorrect={false} mono={!!address} actions={address ? null : <Chip label={COPY.paste} onPress={async () => setAddress((await Clipboard.getStringAsync()).trim())} />} />
          <Notice>{error}</Notice>
          <Button label="Save" disabled={!label.trim() || !address.trim()} onPress={() => void save()} />
        </View>
      </Sheet>
    </View>
  );
}
