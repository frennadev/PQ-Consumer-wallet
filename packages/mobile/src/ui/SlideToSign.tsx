import { useEffect, useState } from "react";
import { Image, StyleSheet, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { Easing, cancelAnimation, interpolate, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { colors, radius, type } from "../theme";
import { art } from "./glass";
import { haptic } from "./haptics";
import { spring } from "./motion";

const H = 72;
const PAD = 7;
const W_DISC = 52;
const H_DISC = 58;

/**
 * Money moves when your key meets the quantum key: the clear disc is the thumb, the violet one waits at the end.
 * An imported account has one key, so its track ends in an empty seat instead.
 */
export function SlideToSign({ label, busyLabel, onSign, busy, disabled, single }: { label: string; busyLabel: string; onSign: () => void; busy: boolean; disabled?: boolean; single?: boolean }) {
  const [width, setWidth] = useState(0);
  const x = useSharedValue(0);
  const start = useSharedValue(0);
  const breath = useSharedValue(0);
  const nudge = useSharedValue(0);
  const end = Math.max(1, width - PAD * 2 - W_DISC - (single ? 0 : W_DISC * 0.42));

  useEffect(() => {
    nudge.value = withDelay(700, withRepeat(withSequence(withTiming(1, { duration: 420, easing: Easing.out(Easing.quad) }), withSpring(0, { damping: 9, stiffness: 160 }), withDelay(3200, withTiming(0, { duration: 1 }))), -1));
    return () => cancelAnimation(nudge);
  }, [nudge]);
  useEffect(() => {
    if (busy) breath.value = withRepeat(withTiming(1, { duration: 760, easing: Easing.inOut(Easing.quad) }), -1, true);
    else {
      cancelAnimation(breath);
      breath.value = withTiming(0);
      x.value = withSpring(0, spring.snap);
    }
  }, [busy, breath, x]);

  const done = () => { haptic.confirm(); onSign(); };
  const pan = usePanGesture({
    enabled: !busy && !disabled && width > 0,
    activeOffsetX: 4,
    failOffsetY: [-24, 24],
    onActivate: () => { cancelAnimation(nudge); nudge.value = 0; start.value = x.value; },
    onUpdate: (e) => { x.value = Math.max(0, Math.min(end, start.value + e.translationX)); },
    onDeactivate: (e) => {
      if (x.value > end * 0.86) { x.value = withSpring(end, { ...spring.snap, velocity: e.velocityX }); scheduleOnRN(done); }
      else x.value = withSpring(0, spring.snap);
    },
  });

  const thumb = useAnimatedStyle(() => ({ transform: [{ translateX: x.value + nudge.value * 10 - breath.value * 6 }, { scale: 1 + breath.value * 0.04 }] }));
  const seat = useAnimatedStyle(() => ({ opacity: interpolate(x.value / end, [0, 0.55, 1], [0.38, 0.55, 1]), transform: [{ translateX: breath.value * 6 }, { scale: 1 + breath.value * 0.04 }] }));
  const text = useAnimatedStyle(() => ({ opacity: interpolate(x.value / end, [0, 0.5], [1, 0], "clamp") }));
  const fill = useAnimatedStyle(() => ({ width: x.value + W_DISC + PAD * 2, opacity: interpolate(x.value / end, [0, 0.1], [0, 1], "clamp") }));
  const working = useAnimatedStyle(() => ({ opacity: interpolate(breath.value, [0, 1], [0.7, 1]) }));

  return (
    <GestureDetector gesture={pan}>
      <View
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        accessible
        accessibilityRole="button"
        accessibilityLabel={busy ? busyLabel : label}
        accessibilityState={{ disabled: !!disabled, busy }}
        accessibilityActions={[{ name: "activate", label }]}
        onAccessibilityAction={() => { if (!busy && !disabled) done(); }}
        style={[styles.track, disabled && { opacity: 0.45 }]}
      >
        <Animated.View style={[styles.fill, fill]} />
        <View style={styles.center} pointerEvents="none">
          {busy ? <Animated.Text maxFontSizeMultiplier={1.2} style={[type.button, working]}>{busyLabel}</Animated.Text> : <Animated.Text maxFontSizeMultiplier={1.2} style={[type.button, { color: colors.soft }, text]}>{label}</Animated.Text>}
        </View>
        {single ? <Animated.View style={[styles.seat, styles.empty, seat]} /> : <Animated.View style={[styles.seat, seat]}><Image source={art.discViolet} fadeDuration={0} style={styles.disc} /></Animated.View>}
        <Animated.View style={[{ position: "absolute", left: PAD, top: PAD - 1 }, thumb]}><Image source={art.discClear} fadeDuration={0} style={styles.disc} /></Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  track: { height: H, borderRadius: radius.lg, backgroundColor: colors.ground, borderWidth: 1, borderColor: colors.lineStrong, overflow: "hidden" },
  fill: { position: "absolute", left: 0, top: 0, bottom: 0, backgroundColor: colors.raisedHover, borderRadius: radius.lg },
  center: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  seat: { position: "absolute", right: PAD, top: PAD - 1, width: W_DISC, height: H_DISC },
  empty: { borderRadius: 29, borderWidth: 1.5, borderColor: colors.lineStrong, borderStyle: "dashed" },
  disc: { width: W_DISC, height: H_DISC },
});
