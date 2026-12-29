import { useEffect, useRef, useState } from "react";
import { Animated, Image, Share, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import QRCode from "react-native-qrcode-svg";
import * as Clipboard from "expo-clipboard";
import { COPY } from "../copy";
import { useSession } from "../state/session";
import { colors, radius } from "../theme";
import { CheckIcon, CopyIcon, ShareIcon } from "../ui/icons";
import { SpringPressable } from "../ui/motion";
import mark from "../../assets/brand/mark.png";

export function Receive({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const address = session.wallet?.address ?? "";
  const [copied, setCopied] = useState(false);
  const insets = useSafeAreaInsets();
  const pop = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (!copied) return;
    pop.setValue(0.92);
    Animated.spring(pop, { toValue: 1, useNativeDriver: true, damping: 12, stiffness: 180 }).start();
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied, pop]);

  return (
    <View style={[styles.wrap, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 16 }]}>
      <SpringPressable onPress={onClose} style={styles.closeBtn}>
        <Text style={styles.close}>✕</Text>
      </SpringPressable>
      <Text style={styles.title}>{COPY.receive}</Text>
      <Text style={styles.name}>{session.wallet?.name}</Text>
      <View style={styles.glow}>
        <View style={styles.qrCard}>
          {address ? <QRCode value={address} size={212} backgroundColor="#ffffff" color="#111216" /> : null}
          <View style={styles.emblem}>
            <Image source={mark} style={styles.emblemImg} />
          </View>
        </View>
      </View>
      <Text style={styles.full}>{address}</Text>
      <View style={styles.spacer} />
      <View style={styles.actions}>
        <SpringPressable
          onPress={async () => {
            if (!address) return;
            await Clipboard.setStringAsync(address);
            setCopied(true);
          }}
          style={[styles.btn, copied ? styles.btnCopied : styles.btnPrimary]}
        >
          <Animated.View style={[styles.btnInner, { transform: [{ scale: pop }] }]}>
            {copied ? <CheckIcon color={colors.success} /> : <CopyIcon color={colors.primaryText} />}
            <Text style={copied ? styles.btnCopiedText : styles.btnPrimaryText}>{copied ? COPY.copiedBang : COPY.copyAddress}</Text>
          </Animated.View>
        </SpringPressable>
        <SpringPressable
          onPress={() => {
            if (!address) return;
            void Share.share({ message: address, title: COPY.receive });
          }}
          style={[styles.btn, styles.btnGhost]}
        >
          <View style={styles.btnInner}>
            <ShareIcon />
            <Text style={styles.btnGhostText}>{COPY.share}</Text>
          </View>
        </SpringPressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.ground, paddingHorizontal: 20 },
  closeBtn: { alignSelf: "flex-start", width: 36, height: 36, borderRadius: 18, backgroundColor: colors.glass, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.line },
  close: { color: colors.text, fontSize: 16 },
  title: { color: colors.text, fontSize: 22, fontWeight: "700", marginTop: 16, textAlign: "center" },
  name: { color: colors.muted, marginTop: 6, marginBottom: 22, textAlign: "center" },
  glow: {
    alignSelf: "center",
    padding: 8,
    borderRadius: 28,
    backgroundColor: "rgba(139,124,255,0.10)",
    borderWidth: 1,
    borderColor: colors.violetLine,
    shadowColor: colors.amethyst,
    shadowOpacity: 0.35,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
  qrCard: {
    backgroundColor: "#ffffff",
    padding: 20,
    borderRadius: radius.xl,
    alignItems: "center",
    justifyContent: "center",
  },
  emblem: {
    position: "absolute",
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: "#ffffff",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: "#ffffff",
  },
  emblemImg: { width: 28, height: 28, borderRadius: 8 },
  full: { color: colors.soft, fontFamily: "monospace", fontSize: 12, marginTop: 18, textAlign: "center", lineHeight: 18, paddingHorizontal: 8 },
  spacer: { flex: 1 },
  actions: { flexDirection: "row", gap: 10 },
  btn: { flex: 1, height: 48, borderRadius: radius.md, alignItems: "center", justifyContent: "center" },
  btnInner: { flexDirection: "row", alignItems: "center", gap: 8 },
  btnPrimary: { backgroundColor: colors.primaryBg },
  btnPrimaryText: { color: colors.primaryText, fontWeight: "700" },
  btnCopied: { backgroundColor: colors.successSoft, borderWidth: 1, borderColor: "rgba(134,232,189,0.45)" },
  btnCopiedText: { color: colors.success, fontWeight: "700" },
  btnGhost: { borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.surface },
  btnGhostText: { color: colors.text, fontWeight: "700" },
});
