import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { COPY } from "../copy";
import { shortAddress } from "../amount";
import { removeAddressBook, saveAddressBook } from "../storage/prefs";
import { secureStore } from "../storage/secure";
import { useSession } from "../state/session";
import { colors } from "../theme";
import { ErrorText, Field, PrimaryButton } from "../ui/primitives";

export function AddressBook({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const [label, setLabel] = useState("");
  const [address, setAddress] = useState("");
  const [error, setError] = useState("");

  return (
    <View style={styles.wrap}>
      <Pressable onPress={onClose}><Text style={styles.close}>✕</Text></Pressable>
      <Text style={styles.title}>{COPY.addressBook}</Text>
      <Field value={label} onChangeText={setLabel} placeholder="Name" />
      <Field value={address} onChangeText={setAddress} placeholder="Solana address" autoCapitalize="none" />
      <ErrorText>{error}</ErrorText>
      <PrimaryButton
        label="Save"
        onPress={async () => {
          setError("");
          try {
            if (!session.wallet) throw new Error("Unlock the wallet first.");
            if (!label.trim() || !address.trim()) throw new Error("Enter a name and an address.");
            await saveAddressBook(secureStore, { walletId: session.wallet.id, address: address.trim(), label: label.trim() });
            setLabel("");
            setAddress("");
            await session.reloadPrefs();
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          }
        }}
      />
      <ScrollView style={{ marginTop: 16 }}>
        {session.book.map((row) => (
          <View key={row.address} style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{row.label}</Text>
              <Text style={styles.addr}>{shortAddress(row.address)}</Text>
            </View>
            <Pressable
              onPress={async () => {
                if (!session.wallet) return;
                await removeAddressBook(secureStore, session.wallet.id, row.address);
                await session.reloadPrefs();
              }}
            >
              <Text style={styles.remove}>Remove</Text>
            </Pressable>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground, padding: 16, paddingTop: 18 },
  close: { color: colors.text, fontSize: 20 },
  title: { color: colors.text, fontSize: 20, fontWeight: "700", marginVertical: 12 },
  row: { flexDirection: "row", alignItems: "center", paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.line },
  name: { color: colors.text, fontWeight: "700" },
  addr: { color: colors.muted, fontFamily: "monospace", marginTop: 2 },
  remove: { color: colors.danger, fontWeight: "700" },
});
