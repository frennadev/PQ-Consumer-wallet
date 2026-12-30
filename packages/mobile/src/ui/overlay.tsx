import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BackHandler, StyleSheet, View, useWindowDimensions, type ScrollViewProps } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GestureDetector, useNativeGesture, usePanGesture, type PanGesture } from "react-native-gesture-handler";
import Animated, { interpolate, useAnimatedReaction, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, withSpring, withTiming, type SharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { colors, gutter, radius } from "../theme";
import { Icon } from "./icons";
import { Press, ease, spring, useKeyboard } from "./motion";
import { T } from "./text";

/*
 * Overlays live in the app's own view tree, not in RN Modals. That is what lets a sheet follow the finger,
 * push the scene behind it back, and keep the idle timer hearing touches.
 */
interface Host { set: (id: number, node: ReactNode) => void; drop: (id: number) => void; depth: SharedValue<number>; fulls: { n: number } }
const HostContext = createContext<Host | null>(null);
let nextId = 1;

export function useHost(): Host {
  const host = useContext(HostContext);
  if (!host) throw new Error("Overlay host missing");
  return host;
}

/** Holds the scene and everything above it. `depth` (0..1) is how far a full sheet has pushed the scene back. */
export function OverlayRoot({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<{ id: number; node: ReactNode }[]>([]);
  const depth = useSharedValue(0);
  const host = useMemo<Host>(() => ({
    depth,
    fulls: { n: 0 },
    set: (id, node) => setItems((cur) => {
      const at = cur.findIndex((item) => item.id === id);
      if (at < 0) return [...cur, { id, node }];
      if (cur[at]!.node === node) return cur;
      const next = cur.slice();
      next[at] = { id, node };
      return next;
    }),
    drop: (id) => setItems((cur) => cur.filter((item) => item.id !== id)),
  }), [depth]);
  const scene = useAnimatedStyle(() => ({
    borderRadius: interpolate(depth.value, [0, 1], [0, radius.sheet]),
    opacity: interpolate(depth.value, [0, 1], [1, 0.5]),
    transform: [{ scale: interpolate(depth.value, [0, 1], [1, 0.93]) }],
  }));
  return (
    <HostContext.Provider value={host}>
      <View style={{ flex: 1, backgroundColor: "#050608" }}>
        <Animated.View style={[{ flex: 1, overflow: "hidden", backgroundColor: colors.ground }, scene]}>{children}</Animated.View>
        {items.map((item) => <View key={item.id} pointerEvents="box-none" style={StyleSheet.absoluteFill}>{item.node}</View>)}
      </View>
    </HostContext.Provider>
  );
}

export function Portal({ children }: { children: ReactNode }) {
  const host = useHost();
  const [id] = useState(() => nextId++);
  useLayoutEffect(() => { host.set(id, children); });
  useEffect(() => () => host.drop(id), [host, id]);
  return null;
}

/** System back closes the newest open layer first. */
export function useBack(active: boolean, onBack: () => void) {
  const fn = useRef(onBack);
  fn.current = onBack;
  useEffect(() => {
    if (!active) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      fn.current();
      return true;
    });
    return () => sub.remove();
  }, [active]);
}

const SheetContext = createContext<{ pan: PanGesture; scrollY: SharedValue<number>; full: boolean; locked: boolean; close: () => void; lock: (on: boolean) => void } | null>(null);

/** Header for a sheet, or for one step inside it. */
export function SheetHead({ title, onBack, right }: { title?: string; onBack?: () => void; right?: ReactNode }) {
  const sheet = useContext(SheetContext);
  const back = onBack ?? sheet?.close;
  return (
    <View style={styles.head}>
      <Press label={onBack ? "Back" : "Close"} disabled={sheet?.locked} onPress={back} style={styles.headBtn}>
        <Icon name={onBack ? "back" : sheet?.full ? "chevron" : "x"} size={22} color={colors.soft} />
      </Press>
      <T v="title" center numberOfLines={1} style={{ flex: 1 }} accessibilityRole="header">{title}</T>
      <View style={{ minWidth: 48, alignItems: "flex-end" }}>{right}</View>
    </View>
  );
}

/** Holds the sheet still while money is moving. */
export function useSheetLock(on: boolean) {
  const lock = useContext(SheetContext)?.lock;
  useEffect(() => {
    lock?.(on);
    return () => lock?.(false);
  }, [lock, on]);
}

/** The grip and title: a drag that starts here always moves the sheet. */
const HEAD = 72;

/**
 * A sheet you can throw away. `full` fills the screen and sets the scene behind it back; otherwise it is as
 * tall as its content. Drag its head, or anywhere while its list is at the top, to dismiss.
 */
export function Sheet({ visible, onClose, onBack, title, right, full, locked, children }: {
  visible: boolean;
  onClose: () => void;
  /** Inner step to return to. Shows a back arrow and takes the system back press. */
  onBack?: () => void;
  title?: string;
  right?: ReactNode;
  full?: boolean;
  /** While money is moving the sheet stays put. */
  locked?: boolean;
  children: ReactNode;
}) {
  const [mounted, setMounted] = useState(visible);
  const kept = useRef<ReactNode>(null);
  if (visible) kept.current = children;
  useEffect(() => { if (visible) setMounted(true); }, [visible]);
  if (!mounted && !visible) return null;
  return (
    <Portal>
      <SheetBody visible={visible} onClose={onClose} onBack={onBack} title={title} right={right} full={full} locked={locked} onGone={() => setMounted(false)}>{visible ? children : kept.current}</SheetBody>
    </Portal>
  );
}

function SheetBody({ visible, onClose, onBack, title, right, full, locked: held, onGone, children }: { visible: boolean; onClose: () => void; onBack?: () => void; title?: string; right?: ReactNode; full?: boolean; locked?: boolean; onGone: () => void; children: ReactNode }) {
  const { height: H } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { depth, fulls } = useHost();
  const [inner, setInner] = useState(false);
  const locked = held || inner;
  // Only the lowest full sheet moves the scene; ones stacked on it leave it where it is.
  const [leads, setLeads] = useState(false);
  const keyboard = useKeyboard();
  const tall = H - insets.top - 10;
  const y = useSharedValue(H);
  const size = useSharedValue(full ? tall : H * 0.5);
  const scrollY = useSharedValue(0);
  const base = useSharedValue(0);
  // What this drag may do: move the sheet by its head, move it from the top of a list, or only scroll.
  const mode = useSharedValue<"head" | "top" | "scroll">("top");
  const gone = useRef(onGone);
  gone.current = onGone;
  const finish = () => gone.current();

  useEffect(() => {
    if (visible) y.value = withSpring(0, spring.sheet);
    else y.value = withTiming(H, { duration: 260, easing: ease }, (done) => { if (done) scheduleOnRN(finish); });
  }, [visible, H, y]);

  useAnimatedReaction(() => y.value, (now) => {
    if (leads) depth.value = Math.max(0, Math.min(1, 1 - now / size.value));
  });
  useLayoutEffect(() => {
    if (!full) return;
    const first = fulls.n === 0;
    fulls.n += 1;
    setLeads(first);
    return () => {
      fulls.n -= 1;
      if (first) depth.value = withTiming(0, { duration: 120 });
    };
  }, [depth, full, fulls]);
  useBack(visible, () => { if (!locked) (onBack ?? onClose)(); });

  const pan = usePanGesture({
    enabled: visible && !locked,
    activeOffsetY: 12,
    failOffsetX: [-18, 18],
    onBegin: (e) => { mode.value = e.y < HEAD ? "head" : scrollY.value > 1 ? "scroll" : "top"; },
    onActivate: () => { base.value = 0; },
    onUpdate: (e) => {
      // A swipe back up a long list must not run on and close the sheet.
      if (mode.value === "scroll") return;
      if (mode.value === "top" && scrollY.value > 1) { base.value = e.translationY; y.value = 0; }
      else y.value = Math.max(0, e.translationY - base.value);
    },
    onDeactivate: (e) => {
      if (y.value > size.value * 0.28 || (y.value > 24 && e.velocityY > 900)) scheduleOnRN(onClose);
      else y.value = withSpring(0, { ...spring.sheet, velocity: e.velocityY });
    },
  });

  const sheet = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }] }));
  const scrim = useAnimatedStyle(() => ({ opacity: interpolate(y.value, [0, size.value], [1, 0], "clamp") }));
  const pad = useAnimatedStyle(() => ({ paddingBottom: Math.max(insets.bottom + 14, keyboard.value + 14) }));
  const shut = useRef(onClose);
  shut.current = onClose;
  const [close] = useState(() => () => shut.current());
  const context = useMemo(() => ({ pan, scrollY, full: !!full, locked: !!locked, close, lock: setInner }), [pan, scrollY, full, locked, close]);

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents={visible ? "auto" : "none"} accessibilityViewIsModal>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }, scrim]}>
        <Press quiet label="Close" scale={1} disabled={locked} onPress={onClose} style={StyleSheet.absoluteFill}><View /></Press>
      </Animated.View>
      <GestureDetector gesture={pan}>
        <Animated.View
          onLayout={(e) => { size.value = e.nativeEvent.layout.height; }}
          style={[styles.sheet, full ? { height: tall } : { maxHeight: tall }, pad, sheet]}
        >
          <View style={styles.grip} />
          <SheetContext.Provider value={context}>
            {title != null || onBack ? <SheetHead title={title} onBack={onBack} right={right} /> : null}
            <View style={[{ paddingHorizontal: gutter }, full ? { flex: 1 } : { flexShrink: 1 }]}>{children}</View>
          </SheetContext.Provider>
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

/** A list inside a sheet: it scrolls, and once it is at its top the next drag down moves the sheet. */
export function SheetScroll({ children, contentContainerStyle, style, ...rest }: ScrollViewProps) {
  const sheet = useContext(SheetContext);
  const fallback = useSharedValue(0);
  const scrollY = sheet?.scrollY ?? fallback;
  const native = useNativeGesture({ simultaneousWith: sheet?.pan });
  const onScroll = useAnimatedScrollHandler((e) => { scrollY.value = e.contentOffset.y; });
  useEffect(() => () => { scrollY.value = 0; }, [scrollY]);
  return (
    <GestureDetector gesture={native}>
      <Animated.ScrollView overScrollMode="never" bounces={false} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} onScroll={onScroll} scrollEventThrottle={16} style={[{ marginHorizontal: -gutter }, style]} contentContainerStyle={[{ paddingHorizontal: gutter }, contentContainerStyle]} {...rest}>
        {children}
      </Animated.ScrollView>
    </GestureDetector>
  );
}

/** A screen that opens as a growing circle from the button that asked for it. */
export function Reveal({ visible, origin, onClose, children }: { visible: boolean; origin: { x: number; y: number }; onClose: () => void; children: ReactNode }) {
  const { width: W, height: H } = useWindowDimensions();
  const [mounted, setMounted] = useState(visible);
  const t = useSharedValue(0);
  const R = Math.hypot(Math.max(origin.x, W - origin.x), Math.max(origin.y, H - origin.y)) + 8;
  useEffect(() => {
    if (visible) { setMounted(true); t.value = withTiming(1, { duration: 520, easing: ease }); }
    else t.value = withTiming(0, { duration: 300, easing: ease }, (done) => { if (done) scheduleOnRN(setMounted, false); });
  }, [visible, t]);
  useBack(visible, onClose);
  // One full-size circle, scaled; the content inside is scaled back so it stands still. Transforms only.
  const circle = useAnimatedStyle(() => ({ opacity: t.value < 0.004 ? 0 : 1, transform: [{ scale: Math.max(0.03, t.value) }] }));
  const inner = useAnimatedStyle(() => ({ transform: [{ scale: 1 / Math.max(0.03, t.value) }] }));
  if (!mounted && !visible) return null;
  return (
    <Portal>
      <Animated.View pointerEvents={visible ? "auto" : "none"} style={[{ position: "absolute", left: origin.x - R, top: origin.y - R, width: R * 2, height: R * 2, borderRadius: R, overflow: "hidden", backgroundColor: colors.ground }, circle]}>
        <Animated.View style={[{ position: "absolute", left: 0, top: 0, width: R * 2, height: R * 2 }, inner]}>
          <View style={{ position: "absolute", left: R - origin.x, top: R - origin.y, width: W, height: H }}>{children}</View>
        </Animated.View>
      </Animated.View>
    </Portal>
  );
}

const styles = StyleSheet.create({
  sheet: { position: "absolute", left: 0, right: 0, bottom: 0, backgroundColor: colors.surface, borderTopLeftRadius: radius.sheet, borderTopRightRadius: radius.sheet, borderWidth: 1, borderBottomWidth: 0, borderColor: colors.line, overflow: "hidden" },
  grip: { alignSelf: "center", width: 40, height: 4, borderRadius: 2, backgroundColor: colors.lineStrong, marginTop: 10, marginBottom: 6 },
  head: { flexDirection: "row", alignItems: "center", marginHorizontal: 8, minHeight: 52, marginBottom: 6 },
  headBtn: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
});
