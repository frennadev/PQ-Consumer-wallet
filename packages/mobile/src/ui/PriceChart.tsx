import { useMemo, useRef, useState } from "react";
import { PanResponder, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Defs, Line, LinearGradient, Path, Stop } from "react-native-svg";
import { colors } from "../theme";
import type { ChartPoint } from "../chain/token-meta";
import { formatUsd } from "../amount";
import { ShimmerBar } from "./motion";
import { COPY } from "../copy";

const H = 168;
const PAD_Y = 16;

function pathFor(points: { x: number; y: number }[], close: boolean, width: number): string {
  if (!points.length) return "";
  const line = points.map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`).join(" ");
  if (!close) return line;
  return `${line} L${width.toFixed(1)} ${H} L0 ${H} Z`;
}

export function PriceChart({
  points,
  loading,
  onScrub,
}: {
  points: ChartPoint[] | null;
  loading: boolean;
  onScrub: (point: ChartPoint | null) => void;
}) {
  const [width, setWidth] = useState(320);
  const [scrub, setScrub] = useState<number | null>(null);
  const widthRef = useRef(320);
  const pointsRef = useRef(points);
  const onScrubRef = useRef(onScrub);
  pointsRef.current = points;
  onScrubRef.current = onScrub;

  const mapped = useMemo(() => {
    if (!points || points.length < 2) return null;
    const min = Math.min(...points.map((row) => row.p));
    const max = Math.max(...points.map((row) => row.p));
    const span = max - min || 1;
    const coords = points.map((row, i) => ({
      x: (i / (points.length - 1)) * width,
      y: PAD_Y + (1 - (row.p - min) / span) * (H - PAD_Y * 2),
      row,
    }));
    return { min, max, coords };
  }, [points, width]);

  const pick = (x: number) => {
    const series = pointsRef.current;
    if (!series?.length) return;
    const ratio = Math.max(0, Math.min(1, x / Math.max(widthRef.current, 1)));
    const index = Math.round(ratio * (series.length - 1));
    setScrub(index);
    onScrubRef.current(series[index] ?? null);
  };

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (evt) => pick(evt.nativeEvent.locationX),
      onPanResponderMove: (evt) => pick(evt.nativeEvent.locationX),
      onPanResponderRelease: () => {
        setScrub(null);
        onScrubRef.current(null);
      },
      onPanResponderTerminate: () => {
        setScrub(null);
        onScrubRef.current(null);
      },
    }),
  ).current;

  if (loading || points == null) {
    return (
      <View style={styles.wrap}>
        <ShimmerBar height={14} />
        <View style={{ height: 10 }} />
        <ShimmerBar height={H - 24} />
      </View>
    );
  }
  if (!mapped) {
    return (
      <View style={[styles.wrap, styles.empty]}>
        <Text style={styles.note}>{COPY.chartUnavailable}</Text>
      </View>
    );
  }

  const active = scrub != null ? mapped.coords[scrub] : null;

  return (
    <View
      style={styles.wrap}
      onLayout={(e) => {
        const next = Math.max(240, Math.round(e.nativeEvent.layout.width));
        widthRef.current = next;
        setWidth(next);
      }}
      {...pan.panHandlers}
    >
      <Text style={styles.max}>{formatUsd(mapped.max)}</Text>
      <Svg width={width} height={H}>
        <Defs>
          <LinearGradient id="area" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#8B7CFF" stopOpacity="0.38" />
            <Stop offset="1" stopColor="#8B7CFF" stopOpacity="0.02" />
          </LinearGradient>
        </Defs>
        <Path d={pathFor(mapped.coords, true, width)} fill="url(#area)" />
        <Path d={pathFor(mapped.coords, false, width)} stroke="#A78BFA" strokeWidth="2.2" fill="none" />
        {active ? (
          <>
            <Line x1={active.x} y1={8} x2={active.x} y2={H - 4} stroke="#C4B3FF" strokeWidth="1" />
            <Circle cx={active.x} cy={active.y} r="7" fill="rgba(139,124,255,0.28)" />
            <Circle cx={active.x} cy={active.y} r="3.4" fill="#F2F3F5" />
          </>
        ) : null}
      </Svg>
      <Text style={styles.min}>{formatUsd(mapped.min)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { minHeight: H + 28, justifyContent: "center" },
  empty: { alignItems: "center" },
  note: { color: colors.muted, fontSize: 13 },
  max: { color: colors.subtle, fontSize: 11, marginBottom: 4 },
  min: { color: colors.subtle, fontSize: 11, marginTop: 4, alignSelf: "flex-end" },
});
