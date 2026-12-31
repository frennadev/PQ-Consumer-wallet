import { useEffect, useMemo } from "react";
import { Image, View } from "react-native";
import { Canvas, Group, LinearGradient, Path, Rect, Skia, vec } from "@shopify/react-native-skia";
import { Easing, useDerivedValue, useReducedMotion, useSharedValue, withDelay, withTiming } from "react-native-reanimated";
import disc from "../../assets/art/disc-clear.webp";
import mark from "../../assets/brand/mark.png";
import { colors } from "../theme";
import { Bone } from "./motion";
import { qrShape } from "./qr-shape";

const PAD = 20;
const RIM = 9;

/**
 * An address as a poured-glass code. Dark on light and never tinted, because that is what every camera can read.
 * Light crosses it once when it appears; after that it draws no frames.
 */
export function QrCard({ value, size }: { value: string; size: number }) {
  const still = useReducedMotion();
  const light = useSharedValue(0);
  const paths = useMemo(() => {
    if (!value) return null;
    const shape = qrShape(value);
    return { n: shape.n, hole: shape.hole, eyes: Skia.Path.MakeFromSVGString(shape.eyes), body: Skia.Path.MakeFromSVGString(shape.body), pupils: Skia.Path.MakeFromSVGString(shape.pupils) };
  }, [value]);
  useEffect(() => {
    if (!value || still) return;
    light.value = 0;
    light.value = withDelay(420, withTiming(1, { duration: 1250, easing: Easing.bezier(0.45, 0, 0.2, 1) }));
  }, [value, still]);

  const card = size + PAD * 2;
  const start = useDerivedValue(() => vec(-card * 0.7 + light.value * card * 2.1, 0));
  const end = useDerivedValue(() => vec(-card * 0.2 + light.value * card * 2.1, card * 0.32));
  const tile = paths ? (paths.hole / paths.n) * size - 5 : 0;
  const art = size * 0.52;

  return (
    <View style={{ alignSelf: "center" }}>
      {/* The discs show at the sides only: the page around this cuts off anything above or below it. */}
      <Image source={disc} style={{ position: "absolute", width: art, height: art, left: -art * 0.24, top: art * 0.1, opacity: 0.55 }} resizeMode="contain" />
      <Image source={disc} style={{ position: "absolute", width: art, height: art, right: -art * 0.24, bottom: art * 0.1, opacity: 0.4 }} resizeMode="contain" />
      <View style={{ padding: RIM, borderRadius: 40, backgroundColor: "rgba(214,217,228,0.16)", borderWidth: 1, borderColor: "rgba(242,243,245,0.26)" }}>
        <View accessible accessibilityRole="image" accessibilityLabel="QR code of this address" style={{ width: card, height: card, borderRadius: 31, overflow: "hidden", backgroundColor: "#ffffff", alignItems: "center", justifyContent: "center" }}>
          {paths?.body && paths.eyes && paths.pupils ? (
            <>
              <Canvas style={{ position: "absolute", width: card, height: card }}>
                <Rect x={0} y={0} width={card} height={card}><LinearGradient start={vec(0, 0)} end={vec(card, card)} colors={["#ffffff", "#f4f5f8", "#e3e5ec"]} /></Rect>
                <Group transform={[{ translateX: PAD }, { translateY: PAD }, { scale: size / paths.n }]}>
                  <Path path={paths.body}><LinearGradient start={vec(0, 0)} end={vec(paths.n, paths.n)} colors={["#0b0c0e", "#2b2e37", "#121318"]} /></Path>
                  <Path path={paths.eyes} fillType="evenOdd" color="#0b0c0e" />
                  <Path path={paths.pupils} color="#2b2e37" />
                </Group>
                <Rect x={0} y={0} width={card} height={card}><LinearGradient start={start} end={end} colors={["rgba(255,255,255,0)", "rgba(255,255,255,0.62)", "rgba(255,255,255,0)"]} /></Rect>
              </Canvas>
              <View style={{ width: tile, height: tile, borderRadius: tile * 0.3, backgroundColor: colors.ground, borderWidth: 1, borderColor: colors.lineStrong, alignItems: "center", justifyContent: "center" }}>
                <Image source={mark} style={{ width: tile * 0.68, height: tile * 0.68 }} resizeMode="contain" />
              </View>
            </>
          ) : <Bone w={size} h={size} r={20} />}
        </View>
      </View>
    </View>
  );
}
