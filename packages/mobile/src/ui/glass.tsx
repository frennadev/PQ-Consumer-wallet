import { useEffect } from "react";
import { Image, View, type ImageSourcePropType, type StyleProp, type ViewStyle } from "react-native";
import Svg, { Circle, Defs, RadialGradient, Stop } from "react-native-svg";
import Animated, { Easing, SensorType, ZoomIn, cancelAnimation, interpolate, useAnimatedSensor, useAnimatedStyle, useDerivedValue, useReducedMotion, useSharedValue, withDelay, withRepeat, withSpring, withTiming, type SharedValue, type Value3D } from "react-native-reanimated";
import discClear from "../../assets/art/disc-clear.webp";
import discViolet from "../../assets/art/disc-violet.webp";
import sent from "../../assets/art/sent.webp";
import received from "../../assets/art/received.webp";
import swapped from "../../assets/art/swap.webp";
import connect from "../../assets/art/connect.webp";
import empty from "../../assets/art/empty.webp";
import words from "../../assets/art/words.webp";
import vaultBox from "../../assets/art/vault-box.webp";
import vaultCrystal from "../../assets/art/vault-crystal.webp";
import { ease, moves } from "./motion";

export const art = { discClear, discViolet, sent, received, swapped, connect, empty, words, vaultBox, vaultCrystal } as Record<string, ImageSourcePropType>;

export type Lights = "none" | "one" | "two";
const RATIO = 570 / 511;

/**
 * The two keys, as glass. Clear is the usual key, violet the quantum-safe one; both lit means protected.
 * `part` (0..1) pulls them apart, `busy` lets them breathe, `tilt` lets them drift as the phone moves.
 */
export function DiscPair({ size = 120, lights = "two", part, busy, tilt, style }: { size?: number; lights?: Lights; part?: SharedValue<number>; busy?: boolean; tilt?: boolean; style?: StyleProp<ViewStyle> }) {
  const still = useReducedMotion();
  return tilt && !still ? <Tilted size={size} lights={lights} part={part} busy={busy} style={style} /> : <Discs size={size} lights={lights} part={part} busy={busy} style={style} />;
}

function Tilted(props: { size: number; lights: Lights; part?: SharedValue<number>; busy?: boolean; style?: StyleProp<ViewStyle> }) {
  const gravity = useAnimatedSensor(SensorType.GRAVITY, { interval: 32 });
  return <Discs {...props} gx={gravity.sensor} />;
}

function Discs({ size, lights, part, busy, gx, style }: { size: number; lights: Lights; part?: SharedValue<number>; busy?: boolean; gx?: SharedValue<Value3D>; style?: StyleProp<ViewStyle> }) {
  const breath = useSharedValue(0);
  const join = useSharedValue(lights === "two" ? 1 : 0);
  useEffect(() => {
    if (busy) breath.value = withRepeat(withTiming(1, { duration: 900, easing: Easing.inOut(Easing.quad) }), -1, true);
    else {
      cancelAnimation(breath);
      breath.value = withTiming(0, { duration: 260 });
    }
  }, [busy, breath]);
  useEffect(() => {
    join.value = withSpring(lights === "two" ? 1 : 0, { damping: 18, stiffness: 90 });
  }, [lights, join]);
  const w = size * 0.62;
  // Rounded, so a phone lying still asks for no new frames.
  const tilt = useDerivedValue(() => (gx ? Math.round(Math.max(-1, Math.min(1, gx.value.x / 5)) * 40) / 40 : 0));
  const left = useAnimatedStyle(() => {
    const apart = (part?.value ?? 0) * 0.34 + breath.value * 0.1;
    const lean = tilt.value;
    return { opacity: lights === "none" ? 0.3 : 1, transform: [{ translateX: -apart * size + lean * size * 0.02 }, { rotate: `${-apart * 16}deg` }] };
  });
  const right = useAnimatedStyle(() => {
    const apart = (part?.value ?? 0) * 0.34 + breath.value * 0.1;
    const lean = tilt.value;
    return { opacity: interpolate(join.value, [0, 1], [0.22, 1]), transform: [{ translateX: apart * size + lean * size * 0.055 }, { rotate: `${apart * 16}deg` }] };
  });
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[{ width: size, height: w * RATIO }, style]}>
      <Animated.Image source={art.discClear} fadeDuration={0} style={[{ position: "absolute", left: 0, width: w, height: w * RATIO }, left]} />
      <Animated.Image source={art.discViolet} fadeDuration={0} style={[{ position: "absolute", right: 0, width: w, height: w * RATIO }, right]} />
    </View>
  );
}

/** A glass picture that ends a flow. */
export function Art({ name, size = 220, style }: { name: keyof typeof art; size?: number; style?: StyleProp<ViewStyle> }) {
  return (
    <Animated.View entering={moves(ZoomIn.springify().damping(17).stiffness(120).withInitialValues({ transform: [{ scale: 0.82 }] }))} style={[{ width: size, height: size, alignSelf: "center" }, style]}>
      <Image source={art[name]} fadeDuration={0} resizeMode="contain" style={{ width: size, height: size }} />
    </Animated.View>
  );
}

/** The violet crystal lowering into its glass box: shown while a password is chosen. */
export function VaultArt({ size = 170 }: { size?: number }) {
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withDelay(180, withTiming(1, { duration: 900, easing: ease }));
  }, [t]);
  const crystal = useAnimatedStyle(() => ({ opacity: t.value, transform: [{ translateY: interpolate(t.value, [0, 1], [-size * 0.34, 0]) }] }));
  return (
    <View style={{ width: size, height: size, alignSelf: "center", alignItems: "center", justifyContent: "center" }}>
      <Animated.Image source={art.vaultCrystal} fadeDuration={0} resizeMode="contain" style={[{ position: "absolute", height: size * 0.56, width: size * 0.3 }, crystal]} />
      <Image source={art.vaultBox} fadeDuration={0} resizeMode="contain" style={{ width: size, height: size, opacity: 0.88 }} />
    </View>
  );
}

const GLOWS = ["#9b7bff", "#7c8cff", "#c4b3ff", "#6fa8ff"];

/** The extension's account bead: one address, one glass bead, the same colours in both apps. */
export function Bead({ seed, size = 36 }: { seed: string; size?: number }) {
  let h = 0x811c9dc5;
  const key = seed.toLowerCase();
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193) >>> 0;
  const bits = (shift: number, n: number) => (h >>> shift) % n;
  const c1 = bits(0, 4);
  const c2 = (c1 + 1 + bits(2, 3)) % 4;
  const id = `b${h}`;
  return (
    <Svg width={size} height={size} viewBox="0 0 40 40">
      <Defs>
        <RadialGradient id={`${id}a`} cx={`${16 + bits(5, 32)}%`} cy={`${16 + bits(10, 32)}%`} r="62%"><Stop offset="0" stopColor={GLOWS[c1]} stopOpacity="0.95" /><Stop offset="1" stopColor={GLOWS[c1]} stopOpacity="0" /></RadialGradient>
        <RadialGradient id={`${id}b`} cx={`${52 + bits(15, 32)}%`} cy={`${52 + bits(20, 32)}%`} r="55%"><Stop offset="0" stopColor={GLOWS[c2]} stopOpacity="0.7" /><Stop offset="1" stopColor={GLOWS[c2]} stopOpacity="0" /></RadialGradient>
      </Defs>
      <Circle cx="20" cy="20" r="19.5" fill="#22242c" />
      <Circle cx="20" cy="20" r="19.5" fill={`url(#${id}b)`} />
      <Circle cx="20" cy="20" r="19.5" fill={`url(#${id}a)`} />
      <Circle cx="20" cy="20" r="19" fill="none" stroke="#ffffff" strokeOpacity="0.22" />
    </Svg>
  );
}
