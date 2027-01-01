import { useEffect, useRef } from "react";
import { Linking, StyleSheet, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import { addressFromCode } from "../amount";
import { colors, radius } from "../theme";
import { haptic } from "./haptics";
import { Icon } from "./icons";
import { Sheet } from "./overlay";
import { Button } from "./primitives";
import { T } from "./text";

const FRAME = 248;

export function Scanner({ visible, onClose, onCode, raw }: { visible: boolean; onClose: () => void; onCode: (text: string) => void; /** Hand over the code as it is, for codes that are not an address. */ raw?: boolean }) {
  return <Sheet visible={visible} onClose={onClose} title="Scan a code" full><Lens onCode={onCode} raw={raw} /></Sheet>;
}

function Lens({ onCode, raw }: { onCode: (text: string) => void; raw?: boolean }) {
  const [permission, ask] = useCameraPermissions();
  const seen = useRef(false);
  const line = useSharedValue(0);
  useEffect(() => { if (permission && !permission.granted && permission.canAskAgain) void ask(); }, [permission?.status]);
  useEffect(() => { line.value = withRepeat(withTiming(1, { duration: 1700, easing: Easing.inOut(Easing.quad) }), -1, true); }, [line]);
  const sweep = useAnimatedStyle(() => ({ transform: [{ translateY: line.value * (FRAME - 28) }] }));
  if (!permission?.granted) {
    return (
      <View style={{ flex: 1, justifyContent: "center", gap: 18, paddingHorizontal: 12 }}>
        <View style={{ alignSelf: "center" }}><Icon name="scan" size={48} color={colors.muted} /></View>
        <T v="headline" center>Turn on the camera to scan</T>
        <Button label={permission?.canAskAgain === false ? "Open phone settings" : "Allow camera"} onPress={() => { if (permission?.canAskAgain === false) void Linking.openSettings(); else void ask(); }} />
      </View>
    );
  }
  return (
    <View style={{ flex: 1, borderRadius: radius.xl, overflow: "hidden", backgroundColor: "#000" }}>
      <CameraView style={StyleSheet.absoluteFill} barcodeScannerSettings={{ barcodeTypes: ["qr"] }} onBarcodeScanned={({ data }) => {
        if (seen.current) return;
        seen.current = true;
        haptic.confirm();
        onCode(raw ? data.trim() : addressFromCode(data));
      }} />
      <View pointerEvents="none" style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 24 }}>
        <View style={{ width: FRAME, height: FRAME, borderRadius: 32, borderWidth: 3, borderColor: "#ffffff", padding: 12 }}>
          <Animated.View style={[{ height: 3, borderRadius: 2, backgroundColor: colors.focus }, sweep]} />
        </View>
        <View style={{ backgroundColor: colors.scrim, borderRadius: radius.md, paddingHorizontal: 16, paddingVertical: 9 }}><T v="label">{raw ? "Point at the code" : "Point at a wallet code"}</T></View>
      </View>
    </View>
  );
}
