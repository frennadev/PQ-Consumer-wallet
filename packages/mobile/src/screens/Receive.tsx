import { useState } from "react";
import { Pressable, Share, StyleSheet, Text, View } from "react-native";
import QRCode from "react-native-qrcode-svg";
import * as Clipboard from "expo-clipboard";
import { COPY } from "../copy";
import { shortAddress } from "../amount";
import { useSession } from "../state/session";
import { colors, radius } from "../theme";

export function Receive({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const address = session.wallet?.address ?? "";
  const [copied, setCopied] = useState(false);

  return (
    <View style={styles.wrap}>
      <Pressable onPress={onClose} style={styles.closeBtn}>
        <Text style={styles.close}>✕</Text>
      </Pressable>
      <Text style={styles.title}>{COPY.receive}</Text>
      <Text style={styles.name}>{session.wallet?.name}</Text>
      <View style={styles.qr}>
        {address ? <QRCode value={address} size={220} backgroundColor="#ffffff" color="#111216" /> : null}
      </View>
      <Text style={styles.addr}>{shortAddress(address)}</Text>
      <Text style={styles.full}>{address}</Text>
      <View style={styles.spacer} />
      <View style={styles.actions}>
        <Pressable
          onPress={async () => {
            await Clipboard.setStringAsync(address);
            setCopied(true);
          }}
          style={[styles.btn, styles.btnPrimary]}
        >
          <Text style={styles.btnPrimaryText}>{copied ? COPY.copied : "Copy"}</Text>
        </Pressable>
        <Pressable onPress={() => Share.share({ message: address })} style={[styles.btn, styles.btnGhost]}>
          <Text style={styles.btnGhostText}>{COPY.share}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground, padding: 20, paddingTop: 24 },
  closeBtn: { alignSelf: "flex-start" },
  close: { color: colors.text, fontSize: 20 },
  title: { color: colors.text, fontSize: 22, fontWeight: "700", marginTop: 12, textAlign: "center" },
  name: { color: colors.muted, marginTop: 6, marginBottom: 20, textAlign: "center" },
  qr: {
    alignSelf: "center",
    backgroundColor: "#ffffff",
    padding: 22,
    borderRadius: radius.xl,
  },
  addr: { color: colors.text, fontSize: 18, fontWeight: "700", marginTop: 16, textAlign: "center" },
  full: { color: colors.subtle, fontFamily: "monospace", fontSize: 11, marginVertical: 10, textAlign: "center" },
  spacer: { flex: 1 },
  actions: { flexDirection: "row", gap: 10, paddingBottom: 12 },
  btn: { flex: 1, height: 48, borderRadius: radius.md, alignItems: "center", justifyContent: "center" },
  btnPrimary: { backgroundColor: colors.primaryBg },
  btnPrimaryText: { color: colors.primaryText, fontWeight: "700" },
  btnGhost: { borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.surface },
  btnGhostText: { color: colors.text, fontWeight: "700" },
});
