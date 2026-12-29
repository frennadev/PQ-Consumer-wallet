import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Animated,
  Easing,
  Modal,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg";
import { colors, radius } from "../theme";

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export function LatticeHeroBackdrop({ height = 220 }: { height?: number }) {
  const breath = useRef(new Animated.Value(0.28)).current;
  const drift = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const glow = Animated.loop(
      Animated.sequence([
        Animated.timing(breath, { toValue: 0.62, duration: 2800, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(breath, { toValue: 0.28, duration: 2800, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ]),
    );
    const mesh = Animated.loop(
      Animated.sequence([
        Animated.timing(drift, { toValue: 1, duration: 9000, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(drift, { toValue: 0, duration: 9000, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      ]),
    );
    glow.start();
    mesh.start();
    return () => {
      glow.stop();
      mesh.stop();
    };
  }, [breath, drift]);

  const shift = drift.interpolate({ inputRange: [0, 1], outputRange: [0, 8] });

  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { overflow: "hidden" }]}>
      <Svg width="100%" height={height} viewBox="0 0 360 220" preserveAspectRatio="xMidYMid slice">
        <Defs>
          <LinearGradient id="obsidian" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor="#12131c" />
            <Stop offset="1" stopColor="#0C0D13" />
          </LinearGradient>
          <LinearGradient id="amethystWash" x1="0.1" y1="0" x2="0.9" y2="1">
            <Stop offset="0" stopColor="#8B7CFF" stopOpacity="0.22" />
            <Stop offset="1" stopColor="#A78BFA" stopOpacity="0.04" />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="360" height="220" fill="url(#obsidian)" />
        <Rect x="0" y="0" width="360" height="220" fill="url(#amethystWash)" />
        {Array.from({ length: 9 }, (_, i) => (
          <Path
            key={`d-${i}`}
            d={`M${-40 + i * 48} 0 L${40 + i * 48} 220`}
            stroke="rgba(167,139,250,0.10)"
            strokeWidth="1"
          />
        ))}
        {Array.from({ length: 6 }, (_, i) => (
          <Path
            key={`h-${i}`}
            d={`M0 ${18 + i * 36} H360`}
            stroke="rgba(139,124,255,0.07)"
            strokeWidth="1"
          />
        ))}
        <Path d="M48 168 92 92 148 148 204 64 268 132 328 78" stroke="rgba(167,139,250,0.28)" strokeWidth="1.2" fill="none" />
        <Path d="M36 86 108 42 176 98 244 36 318 90" stroke="rgba(139,124,255,0.22)" strokeWidth="1.1" fill="none" />
        <Path d="M92 92 176 98 204 64 268 132Z" stroke="rgba(196,179,255,0.18)" strokeWidth="1" fill="rgba(139,124,255,0.04)" />
        <Circle cx="92" cy="92" r="2.4" fill="#A78BFA" opacity="0.7" />
        <Circle cx="204" cy="64" r="2.6" fill="#8B7CFF" opacity="0.8" />
        <Circle cx="268" cy="132" r="2.2" fill="#A78BFA" opacity="0.65" />
        <Circle cx="148" cy="148" r="2" fill="#C4B3FF" opacity="0.55" />
      </Svg>
      <Animated.View
        style={{
          position: "absolute",
          right: -30,
          top: -40,
          width: 180,
          height: 180,
          borderRadius: 90,
          backgroundColor: colors.amethyst,
          opacity: breath,
          transform: [{ translateX: shift }],
        }}
      />
      <Animated.View
        style={{
          position: "absolute",
          left: -50,
          bottom: -60,
          width: 160,
          height: 160,
          borderRadius: 80,
          backgroundColor: colors.amethystSoft,
          opacity: breath.interpolate({ inputRange: [0.28, 0.62], outputRange: [0.08, 0.18] }),
        }}
      />
    </View>
  );
}

export function SpringPressable({
  children,
  onPress,
  onLongPress,
  disabled,
  style,
  accessibilityLabel,
}: {
  children: ReactNode;
  onPress?: () => void;
  onLongPress?: () => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}) {
  const scale = useRef(new Animated.Value(1)).current;
  const pressIn = () => {
    Animated.spring(scale, { toValue: 0.965, useNativeDriver: true, speed: 48, bounciness: 0 }).start();
  };
  const pressOut = () => {
    Animated.spring(scale, { toValue: 1, useNativeDriver: true, speed: 18, bounciness: 10 }).start();
  };
  return (
    <AnimatedPressable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      onPressIn={pressIn}
      onPressOut={pressOut}
      accessibilityLabel={accessibilityLabel}
      style={[style, { transform: [{ scale }] }, disabled ? { opacity: 0.55 } : null]}
    >
      {children}
    </AnimatedPressable>
  );
}

export function AnimatedBottomSheet({
  visible,
  onClose,
  children,
  padded = true,
}: {
  visible: boolean;
  onClose: () => void;
  children: ReactNode;
  padded?: boolean;
}) {
  const [mounted, setMounted] = useState(visible);
  const fade = useRef(new Animated.Value(0)).current;
  const slide = useRef(new Animated.Value(56)).current;

  useEffect(() => {
    if (visible) {
      setMounted(true);
      fade.setValue(0);
      slide.setValue(56);
      Animated.parallel([
        Animated.timing(fade, { toValue: 1, duration: 180, easing: Easing.out(Easing.quad), useNativeDriver: true }),
        Animated.spring(slide, { toValue: 0, useNativeDriver: true, damping: 18, stiffness: 190, mass: 0.86 }),
      ]).start();
      return;
    }
    if (!mounted) return;
    Animated.parallel([
      Animated.timing(fade, { toValue: 0, duration: 150, easing: Easing.in(Easing.quad), useNativeDriver: true }),
      Animated.timing(slide, { toValue: 56, duration: 150, easing: Easing.in(Easing.quad), useNativeDriver: true }),
    ]).start(({ finished }) => {
      if (finished) setMounted(false);
    });
  }, [visible, mounted, fade, slide]);

  if (!mounted) return null;

  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose}>
      <View style={styles.sheetRoot}>
        <Animated.View style={[styles.scrim, { opacity: fade }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        </Animated.View>
        <Animated.View style={[styles.sheet, padded && styles.sheetPad, { transform: [{ translateY: slide }] }]}>
          <View style={styles.handle} />
          {children}
        </Animated.View>
      </View>
    </Modal>
  );
}

export function ShimmerBar({ width = "100%", height = 12 }: { width?: number | `${number}%` | "100%"; height?: number }) {
  const slide = useRef(new Animated.Value(-1)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(slide, { toValue: 1, duration: 1200, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    );
    loop.start();
    return () => loop.stop();
  }, [slide]);
  const translateX = slide.interpolate({ inputRange: [-1, 1], outputRange: [-80, 220] });
  return (
    <View style={[styles.shimmerTrack, { width, height, borderRadius: height / 2 }]}>
      <Animated.View style={[styles.shimmerGlow, { transform: [{ translateX }] }]} />
    </View>
  );
}

export function FadeSlideIn({
  children,
  index = 0,
  delay = 0,
  style,
}: {
  children: ReactNode;
  index?: number;
  delay?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    t.setValue(0);
    Animated.timing(t, {
      toValue: 1,
      duration: 200,
      delay: delay + index * 46,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [t, index, delay]);
  return (
    <Animated.View
      style={[
        style,
        {
          opacity: t,
          transform: [{ translateY: t.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

export function PrivacyMask({ hidden, children, masked }: { hidden: boolean; children: ReactNode; masked: ReactNode }) {
  const t = useRef(new Animated.Value(hidden ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(t, { toValue: hidden ? 1 : 0, duration: 180, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
  }, [hidden, t]);
  return (
    <View>
      <Animated.View style={{ opacity: t.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }) }}>{children}</Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: t, justifyContent: "center" }]}>{masked}</Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  sheetRoot: { flex: 1, justifyContent: "flex-end" },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: colors.trayScrim },
  sheet: {
    backgroundColor: colors.glassStrong,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.violetLine,
    maxHeight: "88%",
  },
  sheetPad: { paddingHorizontal: 18, paddingTop: 10, paddingBottom: 18 },
  handle: {
    alignSelf: "center",
    width: 42,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.lineStrong,
    marginBottom: 12,
  },
  shimmerTrack: {
    backgroundColor: "rgba(139,124,255,0.10)",
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "rgba(167,139,250,0.16)",
  },
  shimmerGlow: {
    width: 72,
    height: "100%",
    backgroundColor: "rgba(167,139,250,0.38)",
    borderRadius: 99,
  },
});
