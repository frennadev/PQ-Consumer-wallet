import { useEffect, useState } from "react";
import { Image, StyleSheet, View, useWindowDimensions } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { interpolate, useAnimatedReaction, useAnimatedStyle, useDerivedValue, useSharedValue, withSpring, withTiming, type SharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { colors } from "../theme";
import { art } from "./glass";
import { haptic } from "./haptics";
import { Icon, type IconName } from "./icons";
import { Press, ease, spring } from "./motion";
import { Portal, useBack, useHost } from "./overlay";
import { T } from "./text";

const BAR = 68;
const ORB = 68;
const EDGE = 14;

export interface DockTab<K extends string> { id: K; label: string; icon: IconName }

/** Four places and one thing to do. The highlight stretches as it travels, like a drop pulled along glass. */
export function Dock<K extends string>({ tabs, value, at, onChange, onOrb, open }: { /** The pager's position. */ at: SharedValue<number>; tabs: readonly DockTab<K>[]; value: K; onChange: (id: K) => void; onOrb: (open: boolean) => void; open: SharedValue<number> }) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const slot = (width - EDGE * 2 - ORB - 10 - 12) / tabs.length;
  const mark = useSharedValue(at.value);
  // It moves with the page under the finger. A tap on a far tab goes straight there, so then it glides on its own.
  useAnimatedReaction(() => at.value, (now) => {
    mark.value = Math.abs(now - mark.value) > 0.9 ? withSpring(now, { damping: 26, stiffness: 320, mass: 0.8 }) : now;
  });
  const drop = useAnimatedStyle(() => {
    const stretch = Math.abs(Math.sin(mark.value * Math.PI)) * 0.3;
    return { width: slot * (1 + stretch), transform: [{ translateX: (mark.value - stretch / 2) * slot }] };
  });
  return (
    <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom: 0 }}>
      <LinearGradient pointerEvents="none" colors={["rgba(11,12,14,0)", "rgba(11,12,14,0.92)", colors.ground]} locations={[0, 0.55, 1]} style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: BAR + insets.bottom + 56 }} />
      <View style={{ flexDirection: "row", gap: 10, marginHorizontal: EDGE, marginBottom: Math.max(insets.bottom, 12) + 4 }}>
        <View accessibilityRole="tablist" style={styles.bar}>
          <Animated.View style={[styles.drop, drop]} />
          {tabs.map((tab) => {
            const on = tab.id === value;
            return (
              <Press key={tab.id} role="tab" state={{ selected: on }} label={tab.label} scale={0.92} onPress={() => onChange(tab.id)} style={styles.tab}>
                <Icon name={tab.icon} size={22} weight={on ? 2.2 : 1.9} color={on ? colors.text : colors.subtle} />
                <T v="nav" maxFontSizeMultiplier={1.1} c={on ? colors.text : colors.subtle}>{tab.label}</T>
              </Press>
            );
          })}
        </View>
        <Orb open={open} onOrb={onOrb} />
      </View>
    </View>
  );
}

function Orb({ open, onOrb }: { open: SharedValue<number>; onOrb: (open: boolean) => void }) {
  const spin = useAnimatedStyle(() => ({ transform: [{ rotate: `${open.value * 45}deg` }] }));
  const glass = useAnimatedStyle(() => ({ transform: [{ scale: 1 + open.value * 0.06 }] }));
  return (
    <Press label="Send, receive, swap, bridge or scan" scale={0.9} onPress={() => onOrb(open.value < 0.5)} style={styles.orb}>
      <Animated.View style={[StyleSheet.absoluteFill, { alignItems: "center", justifyContent: "center" }, glass]}><Image source={art.discViolet} fadeDuration={0} resizeMode="contain" style={{ width: ORB, height: ORB }} /></Animated.View>
      <Animated.View style={spin}><Icon name="plus" size={26} weight={2.4} color="#ffffff" /></Animated.View>
    </Press>
  );
}

export interface OrbAction { id: string; label: string; icon: IconName; onPress: () => void }

/** Rises from the orb. Tap an action, or drag along them and let go on one. */
export function OrbMenu({ visible, actions, open, onClose }: { visible: boolean; actions: OrbAction[]; open: SharedValue<number>; onClose: () => void }) {
  const [mounted, setMounted] = useState(false);
  const insets = useSafeAreaInsets();
  const { depth } = useHost();
  const hot = useSharedValue(-1);
  const STEP = 74;
  useEffect(() => {
    if (visible) setMounted(true);
    open.value = visible ? withSpring(1, spring.snap) : withTiming(0, { duration: 200, easing: ease }, (done) => { if (done) scheduleOnRN(setMounted, false); });
  }, [open, visible]);
  useAnimatedReaction(() => open.value, (v) => { depth.value = Math.max(0, Math.min(1, v)) * 0.6; });
  useBack(visible, onClose);
  const pick = (i: number) => { const action = actions[i]; if (action) { haptic.confirm(); onClose(); action.onPress(); } };
  const tick = () => haptic.tick();
  const bottom = Math.max(insets.bottom, 12) + 4;
  const pan = usePanGesture({
    minDistance: 6,
    onUpdate: (e) => {
      // y inside the column: the last action sits just above the orb.
      const next = Math.max(-1, Math.min(actions.length - 1, Math.floor(e.y / STEP)));
      if (next !== hot.value) { hot.value = next; if (next >= 0) scheduleOnRN(tick); }
    },
    onDeactivate: () => { if (hot.value >= 0) scheduleOnRN(pick, hot.value); hot.value = -1; },
    onFinalize: () => { hot.value = -1; },
  });
  const scrim = useAnimatedStyle(() => ({ opacity: Math.min(1, open.value) }));
  if (!mounted && !visible) return null;
  return (
    <Portal>
      <View style={StyleSheet.absoluteFill} pointerEvents={visible ? "auto" : "none"} accessibilityViewIsModal>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: "rgba(5,6,8,0.84)" }, scrim]}>
          <Press quiet label="Close menu" scale={1} onPress={onClose} style={StyleSheet.absoluteFill}><View /></Press>
        </Animated.View>
        <GestureDetector gesture={pan}>
          <View style={{ position: "absolute", right: EDGE, bottom: bottom + ORB + 12 }}>
            {actions.map((action, i) => <OrbRow key={action.id} action={action} from={actions.length - i} step={STEP} open={open} hot={hot} index={i} onPress={() => pick(i)} />)}
          </View>
        </GestureDetector>
        <View style={{ position: "absolute", right: EDGE, bottom }}><Orb open={open} onOrb={onClose} /></View>
      </View>
    </Portal>
  );
}

function OrbRow({ action, from, step, open, hot, index, onPress }: { action: OrbAction; from: number; step: number; open: SharedValue<number>; hot: SharedValue<number>; index: number; onPress: () => void }) {
  const lit = useDerivedValue(() => withTiming(hot.value === index ? 1 : 0, { duration: 110 }));
  const row = useAnimatedStyle(() => ({
    opacity: interpolate(open.value, [0.15 * from * 0.4, 1], [0, 1], "clamp"),
    transform: [{ translateY: interpolate(open.value, [0, 1], [from * step * 0.55, 0]) }, { scale: interpolate(open.value, [0, 1], [0.7, 1]) + lit.value * 0.04 }],
  }));
  return (
    <Animated.View style={[{ height: step, justifyContent: "center", transformOrigin: "right center" }, row]}>
      <Press label={action.label} onPress={onPress} style={styles.action}>
        <T v="headline">{action.label}</T>
        <View style={styles.actionIcon}><Icon name={action.icon} size={24} color={colors.primaryText} /></View>
      </Press>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  bar: { flex: 1, height: BAR, borderRadius: 24, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, padding: 5, flexDirection: "row" },
  drop: { position: "absolute", left: 5, top: 5, bottom: 5, borderRadius: 19, backgroundColor: colors.raisedHover },
  tab: { flex: 1, alignItems: "center", justifyContent: "center", gap: 4 },
  orb: { width: ORB, height: ORB, alignItems: "center", justifyContent: "center" },
  action: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 16, height: 64, paddingLeft: 40 },
  actionIcon: { width: 60, height: 60, borderRadius: 20, marginRight: 4, backgroundColor: colors.primaryBg, alignItems: "center", justifyContent: "center" },
});
