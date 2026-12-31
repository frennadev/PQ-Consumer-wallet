import { useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { Canvas, Circle, Group, LinearGradient, Path, Skia, vec } from "@shopify/react-native-skia";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { FadeIn, useAnimatedReaction, useAnimatedStyle, useDerivedValue, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import type { ChartPoint } from "../chain/token-meta";
import { formatUsd } from "../amount";
import { COPY } from "../copy";
import { colors } from "../theme";
import { haptic } from "./haptics";
import { Bone, ease, moves } from "./motion";
import { T } from "./text";

const N = 90;
const H = 200;
const TOP = 22;
const LOW = 26;

/** Same number of points for every range, so one range can melt into the next. */
export function resample(points: ChartPoint[], n = N): number[] {
  if (points.length < 2) return [];
  const prices = points.map((row) => row.p);
  const min = Math.min(...prices), span = Math.max(...prices) - min;
  return Array.from({ length: n }, (_, i) => {
    const at = (i / (n - 1)) * (prices.length - 1), lo = Math.floor(at), hi = Math.min(prices.length - 1, lo + 1);
    const p = prices[lo]! + (prices[hi]! - prices[lo]!) * (at - lo);
    return span > 0 ? (p - min) / span : 0.5;
  });
}

export function PriceChart({ points, loading, onScrub }: { points: ChartPoint[] | null; loading: boolean; onScrub: (point: ChartPoint | null) => void }) {
  const [width, setWidth] = useState(0);
  const flat = useMemo(() => Array.from({ length: N }, () => 0.5), []);
  const from = useSharedValue<number[]>(flat);
  const to = useSharedValue<number[]>(flat);
  const t = useSharedValue(1);
  const finger = useSharedValue(-1);
  const shown = useSharedValue(0);
  const latest = useRef({ points, onScrub });
  latest.current = { points, onScrub };

  useEffect(() => {
    if (!points || points.length < 2) return;
    const f = from.value, g = to.value, k = t.value;
    from.value = f.map((v, i) => v + (g[i]! - v) * k);
    to.value = resample(points);
    t.value = 0;
    t.value = withTiming(1, { duration: 620, easing: ease });
    shown.value = withTiming(1, { duration: 300 });
  }, [points, from, to, t, shown]);

  // Read the shared values here, not in a helper: Reanimated only follows the ones it sees in the worklet itself.
  const ys = useDerivedValue(() => {
    const a = from.value, b = to.value, k = t.value;
    return a.map((v, i) => TOP + (1 - (v + (b[i]! - v) * k)) * (H - TOP - LOW));
  });
  const line = useDerivedValue(() => {
    const b = Skia.PathBuilder.Make();
    const dx = Math.max(1, width - 10) / (N - 1);
    const y = ys.value;
    b.moveTo(0, y[0]!);
    for (let i = 1; i < N; i++) { const x0 = (i - 1) * dx, x1 = i * dx, y0 = y[i - 1]!, y1 = y[i]!; b.cubicTo((x0 + x1) / 2, y0, (x0 + x1) / 2, y1, x1, y1); }
    return b.detach();
  });
  const area = useDerivedValue(() => {
    const b = Skia.PathBuilder.Make();
    b.addPath(line.value);
    b.lineTo(Math.max(1, width - 10), H);
    b.lineTo(0, H);
    b.close();
    return b.detach();
  });
  const at = useDerivedValue(() => (finger.value < 0 ? N - 1 : Math.round(Math.max(0, Math.min(1, finger.value / Math.max(1, width - 10))) * (N - 1))));
  const cx = useDerivedValue(() => at.value * (Math.max(1, width - 10) / (N - 1)));
  const cy = useDerivedValue(() => ys.value[at.value]!);
  const rule = useDerivedValue(() => { const b = Skia.PathBuilder.Make(); b.moveTo(cx.value, 4); b.lineTo(cx.value, H - 4); return b.detach(); });
  const ruleOn = useDerivedValue(() => (finger.value < 0 ? 0 : 0.5));
  const rest = useDerivedValue(() => (finger.value < 0 ? 0 : 0.62));
  const clip = useDerivedValue(() => Skia.XYWHRect(cx.value, 0, Math.max(0, width - cx.value), H));

  const report = (index: number) => {
    const series = latest.current.points;
    if (index < 0 || !series?.length) return latest.current.onScrub(null);
    haptic.tick();
    latest.current.onScrub(series[Math.round((index / (N - 1)) * (series.length - 1))] ?? null);
  };
  useAnimatedReaction(() => (finger.value < 0 ? -1 : at.value), (now, before) => { if (before != null && now !== before) scheduleOnRN(report, now); });
  const pan = usePanGesture({
    activeOffsetX: [-6, 6],
    failOffsetY: [-14, 14],
    onActivate: (e) => { finger.value = Math.max(0, e.x); },
    onUpdate: (e) => { finger.value = Math.max(0, e.x); },
    onFinalize: () => { finger.value = -1; },
  });
  const fade = useAnimatedStyle(() => ({ opacity: shown.value * (loading ? 0.4 : 1) }));
  const prices = points?.map((row) => row.p) ?? [];
  const top = prices.length > 1 ? formatUsd(Math.max(...prices)) : "";
  const low = prices.length > 1 ? formatUsd(Math.min(...prices)) : "";
  const none = !loading && (!points || points.length < 2);

  return (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={{ height: H }}>
      {none ? <Animated.View entering={moves(FadeIn)} style={{ flex: 1, alignItems: "center", justifyContent: "center" }}><T v="small">{COPY.chartUnavailable}</T></Animated.View> : null}
      {!points && loading ? <View style={{ flex: 1, justifyContent: "center" }}><Bone w="100%" h={3} /></View> : null}
      {width > 0 && !none ? (
        <GestureDetector gesture={pan}>
          <Animated.View accessible accessibilityLabel={prices.length ? `Price chart. Low ${formatUsd(Math.min(...prices))}, high ${formatUsd(Math.max(...prices))}` : "Price chart"} style={[{ position: "absolute", left: 0, top: 0, width, height: H }, fade]}>
            <Canvas style={{ width, height: H }}>
              <Path path={area}><LinearGradient start={vec(0, TOP)} end={vec(0, H)} colors={["rgba(242,243,245,0.16)", "rgba(242,243,245,0)"]} /></Path>
              <Path path={line} style="stroke" strokeWidth={2.4} strokeJoin="round" strokeCap="round" color={colors.text} />
              <Group clip={clip} opacity={rest}><Path path={area} color={colors.ground} /><Path path={line} style="stroke" strokeWidth={4} color={colors.ground} /></Group>
              <Path path={rule} style="stroke" strokeWidth={1} color={colors.muted} opacity={ruleOn} />
              <Circle cx={cx} cy={cy} r={9} color="rgba(242,243,245,0.2)" />
              <Circle cx={cx} cy={cy} r={4.5} color="#ffffff" />
            </Canvas>
          </Animated.View>
        </GestureDetector>
      ) : null}
      {prices.length > 1 ? (
        <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, justifyContent: "space-between" }}>
          <T v="small" c={colors.subtle}>{top}</T>
          <T v="small" c={colors.subtle}>{low === top ? "" : low}</T>
        </View>
      ) : null}
    </View>
  );
}
