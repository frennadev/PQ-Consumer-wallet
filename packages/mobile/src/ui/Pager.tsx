import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { ScrollView, View, useWindowDimensions, type ScrollViewInstance, type ScrollViewProps } from "react-native";
import { GestureDetector, useNativeGesture, usePanGesture, type PanGesture } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, type SharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { haptic } from "./haptics";
import { spring } from "./motion";

const NEVER = 100_000;
/** The swipes of every pager around this point. */
const Swipes = createContext<PanGesture[]>([]);

/**
 * Full-width pages that follow the finger. `at` is where the track is, in pages, so a tab bar can move with it.
 *
 * Pagers nest: one stops listening in a direction it has no page for, and the pager around it takes that swipe.
 * `grip` is how far a finger travels before it counts; the outer pager needs the larger one so the inner wins.
 */
export function Pager({ count, index, onIndex, at, render, enabled = true, grip = 12, fit }: {
  count: number;
  index: number;
  onIndex: (index: number) => void;
  at: SharedValue<number>;
  render: (index: number, active: boolean) => ReactNode;
  enabled?: boolean;
  grip?: number;
  /** As tall as its pages, for use inside a scrolling screen. Otherwise it fills the space it is given. */
  fit?: boolean;
}) {
  const { width: W } = useWindowDimensions();
  const base = useSharedValue(index);
  const goal = useRef(index);
  // The page on screen, then its neighbours once the screen has settled, so a swipe never uncovers a blank page.
  const [warm, setWarm] = useState(false);
  const seen = useRef(new Set<number>());
  seen.current.add(index);
  if (warm) { seen.current.add(index - 1); seen.current.add(index + 1); }
  useEffect(() => {
    const timer = setTimeout(() => setWarm(true), 700);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (goal.current === index) return;
    // Next door slides. Further than that goes straight there rather than rushing past every page between.
    const near = Math.abs(goal.current - index) === 1;
    goal.current = index;
    at.value = near ? withSpring(index, spring.sheet) : index;
  }, [at, index]);

  const land = (next: number) => {
    if (goal.current === next) return;
    goal.current = next;
    haptic.tick();
    onIndex(next);
  };
  const pan = usePanGesture({
    enabled,
    activeOffsetX: [index >= count - 1 ? -NEVER : -grip, index <= 0 ? NEVER : grip],
    failOffsetY: [-12, 12],
    onActivate: () => { base.value = at.value; },
    onUpdate: (e) => { at.value = Math.max(0, Math.min(count - 1, base.value - e.translationX / W)); },
    onDeactivate: (e) => {
      const from = Math.round(base.value);
      // Something else took the touch: go back to where it started.
      if (e.canceled) { at.value = withSpring(from, spring.sheet); return; }
      // A third of the way, or a flick, turns one page.
      const moved = at.value - from - (e.velocityX / W) * 0.18;
      const next = Math.max(0, Math.min(count - 1, from + (Math.abs(moved) > 0.3 ? Math.sign(moved) : 0)));
      at.value = withSpring(next, { ...spring.sheet, velocity: -e.velocityX / W });
      scheduleOnRN(land, next);
    },
  });
  const around = useContext(Swipes);
  const swipes = useMemo(() => [...around, pan], [around, pan]);
  const track = useAnimatedStyle(() => ({ transform: [{ translateX: -at.value * W }] }));

  return (
    <Swipes.Provider value={swipes}>
    <GestureDetector gesture={pan}>
      <View style={[{ overflow: "hidden" }, !fit && { flex: 1 }]}>
        <Animated.View style={[{ flexDirection: "row", width: W * count, alignItems: fit ? "flex-start" : "stretch" }, !fit && { flex: 1 }, track]}>
          {Array.from({ length: count }, (_, i) => (
            <View key={i} style={{ width: W }} accessibilityElementsHidden={i !== index} importantForAccessibility={i === index ? "auto" : "no-hide-descendants"}>
              {seen.current.has(i) ? render(i, i === index) : null}
            </View>
          ))}
        </Animated.View>
      </View>
    </GestureDetector>
    </Swipes.Provider>
  );
}

/** A row that scrolls sideways inside a pager. A drag that starts on it moves the row, never the page. */
export function SideScroll({ children, scroller, ...rest }: Omit<ScrollViewProps, "ref"> & { scroller?: RefObject<ScrollViewInstance | null> }) {
  const native = useNativeGesture({ block: useContext(Swipes) });
  return (
    <GestureDetector gesture={native}>
      <ScrollView ref={scroller} horizontal showsHorizontalScrollIndicator={false} {...rest}>{children}</ScrollView>
    </GestureDetector>
  );
}
