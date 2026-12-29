import { Pressable, Share, StyleSheet, Text, View } from "react-native";
import QRCode from "react-native-qrcode-svg";
import * as Clipboard from "expo-clipboard";
import { COPY } from "../copy";
import { shortAddress } from "../amount";
import { useSession } from "../state/session";
import { colors, radius } from "../theme";
import { PrimaryButton } from "../ui/primitives";

export function Receive({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const address = session.wallet?.address ?? "";
  return (
    <View style={styles.wrap}>
      <Pressable onPress={onClose}><Text style={styles.close}>✕</Text></Pressable>
      <Text style={styles.title}>{COPY.receive}</Text>
      <Text style={styles.name}>{session.wallet?.name}</Text>
      <View style={styles.qr}>
        {address ? <QRCode value={address} size={220} backgroundColor={colors.surface} color={colors.text} /> : null}
      </View>
      <Text style={styles.addr}>{shortAddress(address)}</Text>
      <Text style={styles.full}>{address}</Text>
      <PrimaryButton label={COPY.copyAddress} onPress={() => Clipboard.setStringAsync(address)} />
      <Pressable onPress={() => Share.share({ message: address })} style={styles.share}>
        <Text style={styles.shareText}>{COPY.share}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground, padding: 20, paddingTop: 24, alignItems: "center" },
  close: { color: colors.text, fontSize: 20, alignSelf: "flex-start" },
  title: { color: colors.text, fontSize: 22, fontWeight: "700", marginTop: 12 },
  name: { color: colors.muted, marginTop: 6, marginBottom: 20 },
  qr: { backgroundColor: colors.surface, padding: 18, borderRadius: radius.xl, borderWidth: 1, borderColor: colors.line },
  addr: { color: colors.text, fontSize: 18, fontWeight: "700", marginTop: 16 },
  full: { color: colors.subtle, fontFamily: "monospace", fontSize: 11, marginVertical: 10, textAlign: "center" },
  share: { marginTop: 12, height: 48, alignItems: "center", justifyContent: "center" },
  shareText: { color: colors.text, fontWeight: "700" },
});
