import { memo, useEffect } from "react";
import { StyleSheet, View } from "react-native";
import { GestureDetector, usePanGesture, useTapGesture, useExclusiveGestures } from "react-native-gesture-handler";
import Animated, { interpolateColor, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { colors, radius } from "../theme";
import { haptic } from "./haptics";
import { Icon } from "./icons";
import { Press, spring } from "./motion";
import { T } from "./text";

const ROWS = [["1", "2", "3"], ["4", "5", "6"], ["7", "8", "9"], [".", "0", "back"]] as const;

/** Big keys, always in the same place. Hold delete to clear. */
export const Keypad = memo(function Keypad({ onKey, onClear, height = 60 }: { onKey: (key: string) => void; onClear?: () => void; height?: number }) {
  return (
    <View style={{ gap: 6 }}>
      {ROWS.map((row) => (
        <View key={row[0]} style={{ flexDirection: "row", gap: 6 }}>
          {row.map((key) => (
            <Press key={key} label={key === "back" ? "Delete" : key === "." ? "Decimal point" : key} onPress={() => onKey(key)} onLongPress={key === "back" ? onClear : undefined} scale={0.93} style={[styles.key, { height }]}>
              {key === "back" ? <Icon name="backspace" size={24} color={colors.soft} /> : <T v="key" maxFontSizeMultiplier={1}>{key}</T>}
            </Press>
          ))}
        </View>
      ))}
    </View>
  );
});

const STOPS = [0, 25, 50, 75, 100];

/** Drag for a share of the balance, or tap a stop. It ticks at each quarter so the thumb can stop there by feel. */
export function ShareSlider({ percent, onChange }: { percent: number; onChange: (percent: number) => void }) {
  const w = useSharedValue(1);
  const at = useSharedValue(percent);
  const last = useSharedValue(percent);
  const held = useSharedValue(0);
  useEffect(() => { if (!held.value) at.value = withSpring(percent, spring.snap); }, [at, held, percent]);
  const tick = () => haptic.tick();
  const put = (px: number) => {
    "worklet";
    let next = Math.round(Math.max(0, Math.min(1, px / w.value)) * 100);
    for (const stop of STOPS) if (Math.abs(next - stop) <= 2) next = stop;
    if (next === last.value) return;
    if (STOPS.includes(next)) scheduleOnRN(tick);
    last.value = next;
    scheduleOnRN(onChange, next);
  };
  const pan = usePanGesture({
    activeOffsetX: [-4, 4],
    onActivate: (e) => { held.value = withTiming(1, { duration: 120 }); at.value = Math.max(0, Math.min(100, (e.x / w.value) * 100)); put(e.x); },
    onUpdate: (e) => { at.value = Math.max(0, Math.min(100, (e.x / w.value) * 100)); put(e.x); },
    onFinalize: () => { held.value = withTiming(0, { duration: 160 }); at.value = withSpring(last.value, spring.snap); },
  });
  const tap = useTapGesture({
    onDeactivate: (e) => {
      const stop = STOPS.reduce((a, b) => (Math.abs(b - (e.x / w.value) * 100) < Math.abs(a - (e.x / w.value) * 100) ? b : a));
      last.value = stop;
      scheduleOnRN(tick);
      scheduleOnRN(onChange, stop);
    },
  });
  const gesture = useExclusiveGestures(pan, tap);
  const thumb = useAnimatedStyle(() => ({ transform: [{ translateX: (at.value / 100) * w.value - 14 }, { scale: 1 + held.value * 0.18 }] }));
  const fill = useAnimatedStyle(() => ({ width: (at.value / 100) * w.value }));
  return (
    <GestureDetector gesture={gesture}>
      <View
        accessible accessibilityRole="adjustable" accessibilityLabel="Share of balance" accessibilityValue={{ min: 0, max: 100, now: percent, text: `${percent}%` }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(e) => onChange(Math.max(0, Math.min(100, percent + (e.nativeEvent.actionName === "increment" ? 25 : -25))))}
        style={{ height: 58, justifyContent: "flex-start" }}
      >
        <View onLayout={(e) => { w.value = Math.max(1, e.nativeEvent.layout.width); }} style={{ height: 34, marginHorizontal: 14, justifyContent: "center" }}>
          <View style={styles.rail} />
          <Animated.View style={[styles.rail, { position: "absolute", left: 0, backgroundColor: colors.text }, fill]} />
          {STOPS.map((stop) => <Stop key={stop} stop={stop} at={at} />)}
          <Animated.View style={[styles.thumb, thumb]} />
        </View>
        <View style={{ flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 2 }}>
          {STOPS.map((stop) => <T key={stop} v="small" center maxFontSizeMultiplier={1.1} c={percent === stop && percent > 0 ? colors.text : colors.subtle} style={{ width: 40 }}>{stop === 100 ? "Max" : `${stop}%`}</T>)}
        </View>
      </View>
    </GestureDetector>
  );
}

function Stop({ stop, at }: { stop: number; at: { value: number } }) {
  const dot = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(Math.max(0, Math.min(1, at.value - stop + 1)), [0, 1], [colors.lineStrong, colors.text]) }));
  return <Animated.View style={[{ position: "absolute", left: `${stop}%`, marginLeft: -4, width: 8, height: 8, borderRadius: 4 }, dot]} />;
}

const styles = StyleSheet.create({
  key: { flex: 1, borderRadius: radius.md, alignItems: "center", justifyContent: "center", backgroundColor: colors.raised },
  rail: { height: 4, borderRadius: 2, backgroundColor: colors.raisedHover, width: "100%" },
  thumb: { position: "absolute", left: 0, width: 28, height: 28, borderRadius: 14, backgroundColor: colors.text, borderWidth: 6, borderColor: colors.text, elevation: 4 },
});
