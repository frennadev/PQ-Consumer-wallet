import { memo, useEffect, useMemo, type ReactNode } from "react";
import { Keyboard, Pressable, View, type AccessibilityRole, type AccessibilityState, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import Animated, {
  Easing,
  FadeIn,
  FadeInDown,
  LinearTransition,
  ReduceMotion,
  cancelAnimation,
  useReducedMotion,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors, radius, type, type TypeRole } from "../theme";
import { haptic } from "./haptics";

/**
 * An entrance, exit or layout animation, or none when the phone has animations turned off. Reanimated is meant to
 * skip to the end by itself, but a fade can then stay at its first frame and leave the screen black.
 */
// The setting is fixed when the app starts and this reads no React state, so it is safe outside a component.
const still = useReducedMotion();
export function moves<T>(animation: T): T | undefined {
  return still ? undefined : animation;
}

/** Everything here runs on the UI thread, so it stays smooth while Falcon keys are being worked out in JS. */
export const spring = {
  press: { damping: 26, stiffness: 520, mass: 0.6 },
  snap: { damping: 24, stiffness: 300, mass: 0.8 },
  sheet: { damping: 34, stiffness: 330, mass: 0.9, overshootClamping: false },
  soft: { damping: 20, stiffness: 140, mass: 0.9 },
} as const;
export const ease = Easing.bezier(0.16, 1, 0.3, 1);

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export function Press({
  children, onPress, onLongPress, disabled, style, label, role = "button", state, scale = 0.97, quiet, hitSlop,
}: {
  children: ReactNode;
  onPress?: () => void;
  onLongPress?: () => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  label?: string;
  role?: AccessibilityRole;
  state?: AccessibilityState;
  scale?: number;
  quiet?: boolean;
  hitSlop?: number;
}) {
  const down = useSharedValue(0);
  const anim = useAnimatedStyle(() => ({ transform: [{ scale: interpolate(down.value, [0, 1], [1, scale]) }], opacity: interpolate(down.value, [0, 1], [1, 0.86]) }));
  return (
    <AnimatedPressable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled || (!onPress && !onLongPress)}
      onPressIn={() => {
        down.value = withTiming(1, { duration: 70 });
        if (!quiet) haptic.press();
      }}
      onPressOut={() => {
        down.value = withSpring(0, spring.press);
      }}
      hitSlop={hitSlop}
      accessibilityRole={onPress ? role : undefined}
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, ...state }}
      style={[style, anim]}
    >
      {children}
    </AnimatedPressable>
  );
}

/** Content arriving on a screen. Only the first few steps stagger; a long list never waits on itself. */
export function Rise({ children, index = 0, style }: { children: ReactNode; index?: number; style?: StyleProp<ViewStyle> }) {
  const entering = useMemo(() => FadeInDown.duration(380).delay(Math.min(index, 7) * 38).easing(ease).withInitialValues({ opacity: 0, transform: [{ translateY: 16 }] }).reduceMotion(ReduceMotion.System), [index]);
  return <Animated.View entering={moves(entering)} style={style}>{children}</Animated.View>;
}

/** A placeholder that breathes in place of a value still on its way. */
export function Bone({ w, h = 14, r = 7, style }: { w: number | `${number}%`; h?: number; r?: number; style?: StyleProp<ViewStyle> }) {
  const t = useSharedValue(0.45);
  useEffect(() => {
    t.value = withRepeat(withTiming(1, { duration: 820, easing: Easing.inOut(Easing.sin) }), -1, true);
    return () => cancelAnimation(t);
  }, [t]);
  const anim = useAnimatedStyle(() => ({ opacity: t.value }));
  return <Animated.View accessibilityElementsHidden style={[{ width: w, height: h, borderRadius: r, backgroundColor: colors.raisedHover }, style, anim]} />;
}

const Glyph = memo(function Glyph({ ch, order, style, up }: { ch: string; order: number; style: TextStyle; up: boolean }) {
  const y = (style.lineHeight ?? 40) * 0.42;
  const enter = useMemo(() => () => {
    "worklet";
    const wait = order * 18;
    return {
      initialValues: { opacity: 0, transform: [{ translateY: up ? y : -y }, { scale: 0.9 }] },
      animations: {
        opacity: withDelay(wait, withTiming(1, { duration: 160 })),
        transform: [{ translateY: withDelay(wait, withSpring(0, { damping: 19, stiffness: 260, mass: 0.7 })) }, { scale: withDelay(wait, withSpring(1, { damping: 19, stiffness: 260, mass: 0.7 })) }],
      },
    };
  }, [order, up, y]);
  const exit = useMemo(() => () => {
    "worklet";
    return {
      initialValues: { opacity: 1, transform: [{ translateY: 0 }] },
      animations: { opacity: withTiming(0, { duration: 110 }), transform: [{ translateY: withTiming(up ? -y * 0.7 : y * 0.7, { duration: 130 }) }] },
    };
  }, [up, y]);
  return <Animated.Text maxFontSizeMultiplier={1} entering={moves(enter)} exiting={moves(exit)} style={style}>{ch}</Animated.Text>;
});

/**
 * Money that moves: each character that changes rolls into place, the rest glide to make room.
 * `align="end"` keys from the right, so a balance going from $999 to $1,000 rolls like a counter;
 * `align="start"` keys from the left, for an amount being typed.
 */
export function Figure({ text, v = "balance", dimFrom, color, align = "end", up = true, center, label }: { text: string; v?: TypeRole; dimFrom?: number; color?: string; align?: "start" | "end"; up?: boolean; center?: boolean; label?: string }) {
  const chars = Array.from(text);
  const layout = useMemo(() => LinearTransition.springify().damping(24).stiffness(300).mass(0.7), []);
  return (
    <View accessible accessibilityLabel={label ?? text} style={{ flexDirection: "row", justifyContent: center ? "center" : "flex-start" }}>
      {chars.map((ch, i) => (
        <Animated.View key={align === "end" ? `r${chars.length - i}` : `l${i}`} layout={moves(layout)}>
          <Glyph key={ch} ch={ch} order={align === "end" ? Math.min(i, 8) : 0} up={up} style={{ ...(type[v] as TextStyle), color: dimFrom != null && i >= dimFrom ? colors.subtle : color ?? colors.text }} />
        </Animated.View>
      ))}
    </View>
  );
}

/** One child at a time; the new one fades up as the old one leaves. */
export function Swapper({ id, children, style }: { id: string; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <Animated.View key={id} entering={moves(FadeIn.duration(200))} style={style}>{children}</Animated.View>;
}

/** A row of choices with one highlight that glides between them. */
export function Segments<K extends string>({ items, value, onChange, compact, follow }: { items: readonly { id: K; label: string }[]; value: K; onChange: (next: K) => void; compact?: boolean; /** A pager's position: the thumb moves with the page under the finger. */ follow?: SharedValue<number> }) {
  const w = useSharedValue(0);
  const own = useSharedValue(Math.max(0, items.findIndex((item) => item.id === value)));
  const at = follow ?? own;
  useEffect(() => {
    if (!follow) own.value = withSpring(Math.max(0, items.findIndex((item) => item.id === value)), spring.snap);
  }, [follow, own, items, value]);
  const n = items.length;
  const thumb = useAnimatedStyle(() => ({ width: w.value / n, transform: [{ translateX: (w.value / n) * at.value }] }));
  const h = compact ? 40 : 48;
  return (
    <View accessibilityRole="tablist" style={{ height: h, borderRadius: radius.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, padding: 3 }}>
      <View style={{ flex: 1, flexDirection: "row" }} onLayout={(e) => { w.value = e.nativeEvent.layout.width; }}>
        <Animated.View style={[{ position: "absolute", top: 0, bottom: 0, left: 0, borderRadius: radius.md - 3, backgroundColor: colors.raisedHover }, thumb]} />
        {items.map((item) => (
          <Press key={item.id} role="tab" state={{ selected: item.id === value }} onPress={() => onChange(item.id)} hitSlop={4} style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
            <Animated.Text maxFontSizeMultiplier={1.2} numberOfLines={1} style={[type.label, { color: item.id === value ? colors.text : colors.muted }]}>{item.label}</Animated.Text>
          </Press>
        ))}
      </View>
    </View>
  );
}

/** Keyboard height as a shared value: edge-to-edge windows do not resize, so sheets lift themselves. Android reports it without the system bar. */
export function useKeyboard() {
  const height = useSharedValue(0);
  const { bottom } = useSafeAreaInsets();
  useEffect(() => {
    const show = Keyboard.addListener("keyboardDidShow", (e) => {
      height.value = withTiming(e.endCoordinates.height + bottom, { duration: 220, easing: ease });
    });
    const hide = Keyboard.addListener("keyboardDidHide", () => {
      height.value = withTiming(0, { duration: 200, easing: ease });
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, [height, bottom]);
  return height;
}

/** A picture that makes room when the keyboard comes up. `to` is how much of its height it keeps; `lift` tucks it up under the space above. */
export function Shy({ height, to = 0, lift = 0, children }: { height: number; to?: number; lift?: number; children: ReactNode }) {
  const keyboard = useKeyboard();
  const box = useAnimatedStyle(() => {
    const k = interpolate(keyboard.value, [0, 280], [1, to], "clamp");
    return { height: height * k, marginTop: -lift * k, opacity: to ? 1 : k, transform: [{ scale: k }], transformOrigin: "top center" };
  });
  return <Animated.View style={[{ alignItems: "center" }, box]}>{children}</Animated.View>;
}
