import { useEffect, useRef, useState } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { BlendMode, Canvas, FilterMode, MipmapMode, PaintStyle, Picture, Skia, StrokeCap, createPicture, useImage, type SkPaint, type SkPicture } from "@shopify/react-native-skia";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { useFrameCallback, useReducedMotion, useSharedValue } from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import cubeBase from "../../assets/art/cube-base.webp";
import cubeLit from "../../assets/art/cube-lit.webp";
import { colors } from "../theme";
import { haptic } from "./haptics";
import { Icon } from "./icons";
import { T } from "./text";

/*
 * The extension's glass lattice (packages/extension/src/ui/lattice.tsx) on Skia, stepped entirely on the UI thread.
 * 64 glass cubes. Tap and lightning strikes where you touched; hold to charge a harder strike; drag and they part.
 * `gather` (0..1) makes it a lock: loose cubes orbit and fly home as it rises. `shatter` knocks it apart.
 */
interface Cube {
  hx: number; hy: number; x: number; y: number; vx: number; vy: number; r: number; vr: number; lit: number; free: number;
  depth: number; float: boolean; phase: number; outer: boolean; rank: number; oa: number; or: number; od: number; joined: boolean;
  at: number; ix: number; iy: number; ir: number; il: number; ifree: number;
}
interface Bolt { pts: number[]; born: number; life: number; power: number }
interface Sim { cubes: Cube[]; bolts: Bolt[]; shake: number; last: number; touch: { x: number; y: number; at: number; moved: boolean } | null; nextAuto: number; paint: SkPaint | null; glow: SkPaint | null; line: SkPaint | null }

const N = 4;
const GAP = 1.24;
const FLOATERS = [[3, 0], [2, 0], [3, 1]];
const FULL_CHARGE = 1400;

function build(): Cube[] {
  const c = (N - 1) / 2;
  const out: Cube[] = [];
  for (let k = 0; k < N; k++) for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const fi = FLOATERS.findIndex(([a, b]) => a === i && b === j);
    const float = k === N - 1 && fi >= 0;
    const kk = float ? k + 0.85 + fi * 0.45 : k;
    const ii = float ? i + 0.35 + fi * 0.15 : i;
    const jj = float ? j - 0.25 : j;
    const hx = (ii - jj) * 0.866 * GAP;
    const hy = (ii - c + (jj - c)) * 0.5 * GAP - (kk - c) * GAP;
    out.push({
      hx, hy, x: hx, y: hy, vx: 0, vy: 0, r: 0, vr: 0, lit: 0, free: 0, depth: i + j + k + (float ? 3 : 0), float, phase: fi * 1.7,
      outer: float || i === N - 1 || j === N - 1 || k === N - 1, rank: 0, oa: Math.random() * Math.PI * 2, or: 2.6 + Math.random() * 2.8, od: Math.random() < 0.5 ? -1 : 1, joined: true,
      at: 0, ix: 0, iy: 0, ir: 0, il: 0, ifree: 0,
    });
  }
  out.sort((a, b) => a.depth - b.depth);
  out.map((_, n) => n).sort(() => Math.random() - 0.5).forEach((n, rank) => { out[n]!.rank = rank; });
  return out;
}

function boundsOf(cubes: Cube[]) {
  const xs = cubes.map((c) => c.hx);
  const ys = cubes.map((c) => c.hy);
  const x0 = Math.min(...xs) - 0.866, x1 = Math.max(...xs) + 0.866, y0 = Math.min(...ys) - 1, y1 = Math.max(...ys) + 1;
  return { w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
}

/** A jagged bolt as a flat [x, y, x, y…] line. */
function boltPath(ax: number, ay: number, bx: number, by: number, rough: number, passes: number): number[] {
  "worklet";
  let pts = [ax, ay, bx, by];
  let amp = rough;
  for (let pass = 0; pass < passes; pass++) {
    const next = [pts[0]!, pts[1]!];
    for (let n = 2; n < pts.length; n += 2) {
      const x0 = pts[n - 2]!, y0 = pts[n - 1]!, x1 = pts[n]!, y1 = pts[n + 1]!;
      const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy) || 1, off = (Math.random() - 0.5) * amp;
      next.push((x0 + x1) / 2 - (dy / len) * off, (y0 + y1) / 2 + (dx / len) * off, x1, y1);
    }
    pts = next;
    amp *= 0.55;
  }
  return pts;
}

function strikeAt(sim: Sim, target: Cube, power: number, now: number, s: number, ox: number, oy: number, W: number) {
  "worklet";
  const px = ox + target.x * s, py = oy + target.y * s;
  const count = 1 + (power > 0.55 ? 1 : 0) + (power > 0.85 ? 1 : 0);
  for (let n = 0; n < count; n++) {
    const sx = px + (Math.random() - 0.5) * W * 0.8 + (n - (count - 1) / 2) * W * 0.25;
    const main = boltPath(sx, -40, px, py, Math.hypot(px - sx, py) * 0.28, 6);
    sim.bolts.push({ pts: main, born: now + n * 55, life: 240 + power * 220, power });
    const mid = 2 * Math.floor(main.length / 4);
    sim.bolts.push({ pts: boltPath(main[mid]!, main[mid + 1]!, main[mid]! + (Math.random() - 0.5) * s * 3, main[mid + 1]! + Math.random() * s * 2, s * 0.6, 4), born: now + n * 55, life: 200, power: 0.05 });
  }
  sim.shake = 3 + power * 9;
  const R = 2 + power * 7;
  for (const c of sim.cubes) {
    const dx = c.hx - target.hx, dy = c.hy - target.hy, d = Math.hypot(dx, dy);
    if (c === target) {
      const f = 0.1 + power * 0.26;
      c.at = now; c.ix = (Math.random() - 0.5) * f; c.iy = f * 0.8; c.ir = (Math.random() - 0.5) * (0.1 + power * 0.25); c.il = 1; c.ifree = now + 260 + power * 900;
      continue;
    }
    if (d > R) continue;
    const fall = Math.pow(1 - d / R, 1.2), f = fall * (0.03 + power * 0.21);
    c.at = now + d * 38; c.ix = (dx / (d || 1)) * f; c.iy = (dy / (d || 1)) * f - f * 0.25; c.ir = (Math.random() - 0.5) * f * 1.6;
    c.il = fall * (0.3 + power * 0.45); c.ifree = c.at + 160 + power * 760 + Math.random() * (220 + power * 520);
  }
}

export function Lattice({ size, gather, shatter = 0, strike = 0, auto = true, onStrike, style }: { size: { width: number; height: number }; gather?: number; shatter?: number; strike?: number; auto?: boolean; onStrike?: () => void; style?: StyleProp<ViewStyle> }) {
  const { width: W, height: H } = size;
  const still = useReducedMotion();
  const base = useImage(cubeBase);
  const lit = useImage(cubeLit);
  const [start] = useState(() => { const cubes = build(); return { cubes, box: boundsOf(cubes) }; });
  const box = start.box;
  const s = Math.min((W * 0.8) / box.w, (H * 0.8) / box.h);
  const ox = W / 2 - box.cx * s;
  const oy = H / 2 - box.cy * s;
  const total = start.cubes.length;
  const locking = gather != null;
  const goal = useSharedValue(gather ?? 1);
  const sim = useSharedValue<Sim>({ cubes: start.cubes, bolts: [], shake: 0, last: 0, touch: null, nextAuto: 0, paint: null, glow: null, line: null });
  const [blank] = useState<SkPicture>(() => createPicture(() => undefined));
  const picture = useSharedValue<SkPicture>(blank);
  const struck = useRef(onStrike);
  struck.current = onStrike;
  const told = () => { haptic.confirm(); struck.current?.(); };

  useEffect(() => { goal.value = gather ?? 1; }, [gather, goal]);

  useFrameCallback(({ timestamp: now }) => {
    if (!base || !lit) return;
    const S = sim.value;
    if (now - S.last < 15) return;
    if (!S.paint) {
      S.paint = Skia.Paint();
      S.glow = Skia.Paint();
      S.glow.setBlendMode(BlendMode.Plus);
      S.line = Skia.Paint();
      S.line.setStyle(PaintStyle.Stroke);
      S.line.setStrokeCap(StrokeCap.Round);
      S.line.setBlendMode(BlendMode.Plus);
      S.line.setAntiAlias(true);
      S.nextAuto = now + 2200;
      if (locking) for (const c of S.cubes) { c.joined = false; c.x = box.cx + Math.cos(c.oa) * c.or; c.y = box.cy + Math.sin(c.oa) * c.or * 0.62; }
    }
    S.last = now;
    const held = Math.round(goal.value * total);
    const touch = S.touch;
    const q = touch && !touch.moved ? Math.min(1, (now - touch.at) / FULL_CHARGE) : 0;
    if (!still) {
      if (auto && !locking && !touch && now > S.nextAuto) {
        const solid = S.cubes.filter((c) => !c.float && c.outer);
        strikeAt(S, solid[Math.floor(Math.random() * solid.length)]!, 0.3 + Math.random() * 0.35, now, s, ox, oy, W);
        S.nextAuto = now + 6500;
      }
      for (const c of S.cubes) {
        if (c.at && now >= c.at) { c.vx += c.ix; c.vy += c.iy; c.vr += c.ir; c.lit = Math.max(c.lit, c.il); c.free = Math.max(c.free, c.ifree); c.at = 0; }
        let hx = c.hx, hy = c.hy;
        if (c.float) hy += Math.sin(now / 1400 + c.phase) * 0.09;
        if (locking) {
          const home = c.rank < held;
          if (home && !c.joined) { c.joined = true; c.lit = 1; c.free = 0; }
          if (!home) { c.joined = false; const a = c.oa + (now / 5200) * c.od; hx = box.cx + Math.cos(a) * c.or; hy = box.cy + Math.sin(a) * c.or * 0.62 + Math.sin(now / 900 + c.oa) * 0.12; }
        }
        if (touch && touch.moved) {
          const dx = ox + c.x * s - touch.x, dy = oy + c.y * s - touch.y, d = Math.hypot(dx, dy), R = s * 3.4;
          if (d < R && d > 0.01) { const f = Math.pow(1 - d / R, 2) * 1.5; hx += (dx / d) * f; hy += (dy / d) * f; }
        }
        const drifting = now < c.free;
        const k = drifting ? 0.003 : 0.09 * Math.min(1, 0.12 + (now - c.free) / 650);
        const damp = drifting ? 0.95 : 0.8;
        c.vx = (c.vx + (hx - c.x) * k) * damp; c.vy = (c.vy + (hy - c.y) * k) * damp;
        c.x += c.vx; c.y += c.vy;
        c.vr = (c.vr - c.r * (drifting ? 0.004 : 0.1)) * (drifting ? 0.97 : 0.82); c.r += c.vr;
        c.lit *= 0.965;
      }
      S.shake *= 0.86;
    } else if (locking) for (const c of S.cubes) { c.joined = c.rank < held; c.x = c.hx; c.y = c.hy; }

    const src = Skia.XYWHRect(0, 0, base.width(), base.height());
    const cw = s * 1.732, ch = s * 2;
    const dst = Skia.XYWHRect(-cw / 2, -ch / 2, cw, ch);
    const line = S.line!, paint = S.paint, glow = S.glow!;
    picture.value = createPicture((g) => {
      if (S.shake > 0.2) g.translate((Math.random() - 0.5) * S.shake, (Math.random() - 0.5) * S.shake);
      for (const c of S.cubes) {
        const px = ox + c.x * s, py = oy + c.y * s;
        let jx = 0, jy = 0;
        if (q > 0 && touch) { const d = Math.hypot(px - touch.x, py - touch.y), R = s * (1.5 + q * 4); if (d < R) { const a = (1 - d / R) * q * 0.07 * s; jx = (Math.random() - 0.5) * a; jy = (Math.random() - 0.5) * a; } }
        g.save();
        g.translate(px + jx, py + jy);
        if (c.r) g.rotate((c.r * 180) / Math.PI, 0, 0);
        paint.setAlphaf(!c.joined ? (still ? 0.16 : 0.6) : c.outer ? 0.94 : 0.22);
        g.drawImageRectOptions(base, src, dst, FilterMode.Linear, MipmapMode.None, paint);
        if (c.lit > 0.02) { glow.setAlphaf(Math.min(1, c.lit)); g.drawImageRectOptions(lit, src, dst, FilterMode.Linear, MipmapMode.None, glow); }
        g.restore();
      }
      for (let n = S.bolts.length - 1; n >= 0; n--) {
        const b = S.bolts[n]!, age = (now - b.born) / b.life;
        if (age < 0) continue;
        if (age >= 1) { S.bolts.splice(n, 1); continue; }
        const a = Math.pow(1 - age, 1.4) * (Math.random() < 0.12 ? 0.55 : 1);
        const path = Skia.PathBuilder.Make();
        path.moveTo(b.pts[0]!, b.pts[1]!);
        for (let i = 2; i < b.pts.length; i += 2) path.lineTo(b.pts[i]!, b.pts[i + 1]!);
        const shape = path.detach();
        line.setColor(Skia.Color("rgb(130,140,255)")); line.setAlphaf(a * 0.4); line.setStrokeWidth(8 + b.power * 12); g.drawPath(shape, line);
        line.setColor(Skia.Color("rgb(246,247,255)")); line.setAlphaf(a); line.setStrokeWidth(1.6 + b.power * 2.4); g.drawPath(shape, line);
      }
    }, { width: W, height: H });
  });

  useEffect(() => {
    if (!strike) return;
    scheduleOnUI(() => {
      "worklet";
      const S = sim.value;
      const solid = S.cubes.filter((c) => !c.float && c.outer);
      strikeAt(S, solid[Math.floor(Math.random() * solid.length)]!, 0.75, S.last, s, ox, oy, W);
    });
  }, [strike]);
  useEffect(() => {
    if (!shatter) return;
    scheduleOnUI(() => {
      "worklet";
      const S = sim.value;
      S.shake = 12;
      for (const c of S.cubes) { const dx = c.x - box.cx, dy = c.y - box.cy, d = Math.hypot(dx, dy) || 1; c.vx += (dx / d) * 0.35; c.vy += (dy / d) * 0.35; c.vr += (Math.random() - 0.5) * 0.4; }
    });
  }, [shatter]);

  const gesture = usePanGesture({
    minDistance: 0,
    enabled: !locking && !still,
    onBegin: (e) => { sim.value.touch = { x: e.x, y: e.y, at: sim.value.last, moved: false }; },
    onUpdate: (e) => {
      const touch = sim.value.touch;
      if (!touch) return;
      if (Math.hypot(e.translationX, e.translationY) > 12) touch.moved = true;
      touch.x = e.x; touch.y = e.y;
    },
    onFinalize: (e) => {
      const S = sim.value, touch = S.touch;
      S.touch = null;
      S.nextAuto = S.last + 6500;
      if (!touch || touch.moved) return;
      let best = S.cubes[0]!, near = Infinity;
      for (const c of S.cubes) { const d = Math.hypot(ox + c.x * s - e.x, oy + c.y * s - e.y) - c.depth * 0.6; if (d < near) { near = d; best = c; } }
      strikeAt(S, best, 0.14 + Math.min(1, (S.last - touch.at) / FULL_CHARGE) * 0.86, S.last, s, ox, oy, W);
      scheduleOnRN(told);
    },
  });

  return (
    <GestureDetector gesture={gesture}>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[{ width: W, height: H }, style]}>
        <Canvas style={{ width: W, height: H }}><Picture picture={picture} /></Canvas>
      </View>
    </GestureDetector>
  );
}

/** The two signatures. They light in order: yours, then the quantum-safe one. */
export function Signatures({ phase, single }: { phase: 0 | 1 | 2; single?: boolean }) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "center", gap: 8 }}>
      {(single ? ["Your key"] : ["Your key", "Quantum key"]).map((name, i) => {
        const on = phase > i;
        return (
          <View key={name} style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 34, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: on && i ? colors.violetLine : on ? colors.lineStrong : colors.line }}>
            <Icon name="check" size={14} weight={2.6} color={on ? (i ? colors.focus : colors.text) : colors.lineStrong} />
            <T v="small" c={on ? (i ? colors.focus : colors.text) : colors.subtle}>{name}</T>
          </View>
        );
      })}
    </View>
  );
}
