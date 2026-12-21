/* The glass lattice, ported from the AetherBase site (src/features/public/lattice.tsx) to Preact.
   64 real glass-cube sprites (art/cube.webp, true isometric, alpha) on a canvas, tinted a cool blue.
   - Move the pointer over it: nearby cubes part around the cursor.
   - Tap: lightning comes down from above and strikes where you tapped.
   - Press and hold to charge; a longer hold strikes harder, a full charge scatters the box.
     Scattered cubes drift, then reassemble on their own, one after another.
   - Press on a cube and move: you drag it instead; let go and it springs home.
   A strike is "signing": the "Your key" chip lights first, then "Quantum key".
   `auto` plays a medium strike now and then while idle; `strike` (a counter) strikes on each change,
   so a confirm button can play it. Reduced motion: a static lattice; a tap still lights both chips.
   `gather` (0..1, optional) turns it into a lock: cubes not yet gathered orbit loose around the box and
   fly home, lighting up, as the value rises (the unlock screen feeds it the password length);
   `shatter` (a counter) knocks the box apart, for a wrong password. */

import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';

type Cube = {
  i: number; j: number; k: number; depth: number;
  hx: number; hy: number;          // home, in lattice units (multiplied by s at draw time)
  x: number; y: number; vx: number; vy: number;
  r: number; vr: number;           // roll while moving
  lit: number;                      // 0..1 strike light
  free: number;                     // until this time the cube drifts freely, then it reassembles
  jx: number; jy: number;          // charge tremble, lattice units
  float: boolean; phase: number;
  outer: boolean;                   // on a visible face; inner cubes draw faintly so the glass doesn't turn milky
  pending?: { at: number; ix: number; iy: number; vr: number; lit: number; free: number };
  rank: number;                     // gather order (random): cubes below gather * count sit home
  oa: number; or: number; od: number; // orbit while scattered: angle, radius (lattice units), direction
  joined: boolean;
};

const N = 4;
const GAP = 1.24;
const FLOATERS: [number, number][] = [[3, 0], [2, 0], [3, 1]]; // top-layer cells that hang above, top-right like the render
const SPRITE_W = 200, SPRITE_H = 231;     // cube.webp, true isometric: H / W = 2 / sqrt(3)
const FULL_CHARGE_MS = 1400;
const DRAG_START_PX = 8;

function buildCubes(): Cube[] {
  const c = (N - 1) / 2;
  const out: Cube[] = [];
  for (let k = 0; k < N; k++) for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const fi = FLOATERS.findIndex(([a, b]) => a === i && b === j);
    const float = k === N - 1 && fi >= 0;
    const kk = float ? k + 0.85 + fi * 0.45 : k;
    const ii = float ? i + 0.35 + fi * 0.15 : i;
    const jj = float ? j - 0.25 : j;
    const hx = (ii - jj) * 0.866 * GAP;
    const hy = ((ii - c) + (jj - c)) * 0.5 * GAP - (kk - c) * GAP;
    out.push({
      i, j, k, depth: i + j + k + (float ? 3 : 0), hx, hy, x: hx, y: hy, vx: 0, vy: 0, r: 0, vr: 0, lit: 0, free: 0, jx: 0, jy: 0,
      float, phase: fi * 1.7, outer: float || i === N - 1 || j === N - 1 || k === N - 1,
      rank: 0, oa: Math.random() * Math.PI * 2, or: 2.4 + Math.random() * 2.6, od: Math.random() < 0.5 ? -1 : 1, joined: true,
    });
  }
  return out.sort((a, b) => a.depth - b.depth);
}

/** Bounding box of the lattice at rest, in lattice units (sprite half-size included). */
function bounds(cubes: Cube[]) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const c of cubes) { x0 = Math.min(x0, c.hx - 0.866); x1 = Math.max(x1, c.hx + 0.866); y0 = Math.min(y0, c.hy - 1); y1 = Math.max(y1, c.hy + 1); }
  return { x0, x1, y0, y1, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
}

/** Jagged bolt from a to b, as a polyline (midpoint displacement). */
function bolt(ax: number, ay: number, bx: number, by: number, rough: number, passes = 6): [number, number][] {
  let pts: [number, number][] = [[ax, ay], [bx, by]];
  let amp = rough;
  for (let pass = 0; pass < passes; pass++) {
    const next: [number, number][] = [pts[0]];
    for (let n = 1; n < pts.length; n++) {
      const [x0, y0] = pts[n - 1], [x1, y1] = pts[n];
      const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy) || 1;
      const off = (Math.random() - 0.5) * amp;
      next.push([(x0 + x1) / 2 - (dy / len) * off, (y0 + y1) / 2 + (dx / len) * off], pts[n]);
    }
    pts = next; amp *= 0.55;
  }
  return pts;
}

export function Lattice({ children, auto = true, strike: strikeKey = 0, hint = true, gather, shatter = 0, class: cls = '' }: { children?: ComponentChildren; auto?: boolean; strike?: number; hint?: boolean; gather?: number; shatter?: number; class?: string }) {
  const gatherRef = useRef<number | null>(gather ?? null);
  gatherRef.current = gather ?? null;
  const shatterRef = useRef<(() => void) | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [phase, setPhase] = useState<'idle' | 'first' | 'both'>('idle');
  const [ready, setReady] = useState(false);
  const strikeRef = useRef<((power: number) => void) | null>(null);

  useEffect(() => {
    const el = wrap.current, cv = canvas.current;
    if (!el || !cv) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let alive = true; // a torn-down instance (React remounts in dev) must never draw again

    const cubes = buildCubes();
    const box = bounds(cubes);
    [...cubes].sort(() => Math.random() - 0.5).forEach((c, n) => { c.rank = n; });
    const orbit = (c: Cube, now: number) => {
      const a = c.oa + (now / 5200) * c.od;
      return { x: box.cx + Math.cos(a) * c.or, y: box.cy + Math.sin(a) * c.or * 0.62 + Math.sin(now / 900 + c.oa) * 0.12 };
    };
    if (gatherRef.current != null && !reduce) {
      const now0 = performance.now(), held = Math.round(gatherRef.current * cubes.length);
      for (const c of cubes) if (c.rank >= held) { const o = orbit(c, now0); c.x = o.x; c.y = o.y; c.joined = false; }
    }
    const sprite = new Image();
    sprite.src = 'art/cube.webp';
    let base: HTMLCanvasElement | null = null, tinted: HTMLCanvasElement | null = null;

    // Geometry: the canvas overhangs the wrapper (room for scattered cubes and the bolt's approach);
    // the lattice is centred on its own bounding box inside the wrapper, a little above the middle.
    let W = 0, H = 0, dpr = 1, s = 40, ox = 0, oy = 0;
    const layout = () => {
      const r = el.getBoundingClientRect(), c = cv.getBoundingClientRect();
      dpr = Math.min(2, window.devicePixelRatio || 1);
      W = c.width; H = c.height;
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
      s = Math.min((r.width * 0.86) / box.w, (r.height * 0.74) / box.h);
      ox = r.left - c.left + r.width * 0.5 - box.cx * s;
      oy = r.top - c.top + r.height * 0.43 - box.cy * s;
    };
    layout();
    const ro = new ResizeObserver(() => { layout(); if (reduce) draw(performance.now()); });
    ro.observe(el);

    let pointer: { x: number; y: number } | null = null;
    let press: { x: number; y: number; at: number; cube: Cube | null; id: number } | null = null;
    let grabbed: Cube | null = null, grabDX = 0, grabDY = 0, lastPX = 0;
    let lastInteract = 0, shake = 0;
    const bolts: { pts: [number, number][]; branch: [number, number][][]; born: number; life: number; power: number }[] = [];
    const timers: number[] = [];

    const screen = (c: Cube) => ({ x: ox + c.x * s, y: oy + c.y * s });
    const hit = (px: number, py: number) => {
      for (let n = cubes.length - 1; n >= 0; n--) {
        const p = screen(cubes[n]);
        if (Math.hypot(px - p.x, py - p.y) < s * 0.82) return cubes[n];
      }
      return null;
    };
    const nearest = (px: number, py: number) => {
      let best = cubes[0], bd = Infinity;
      for (const c of cubes) { const p = screen(c); const d = Math.hypot(px - p.x, py - p.y) - c.depth * 0.6; if (d < bd) { bd = d; best = c; } }
      return best;
    };
    const charge = (now: number) => (press && !grabbed ? Math.min(1, (now - press.at) / FULL_CHARGE_MS) : 0);

    /** Lightning from above into `target`. power 0..1: a light knock up to scattering the whole box. */
    const strike = (target: Cube, power: number) => {
      const now = performance.now();
      timers.forEach(clearTimeout); timers.length = 0;
      setPhase('first');
      timers.push(window.setTimeout(() => setPhase('both'), reduce ? 0 : 320), window.setTimeout(() => setPhase('idle'), 2400 + power * 1200));
      if (reduce) return;

      const p = screen(target);
      const count = 1 + (power > 0.55 ? 1 : 0) + (power > 0.85 ? 1 : 0);
      for (let n = 0; n < count; n++) {
        const sx = p.x + (Math.random() - 0.5) * W * 0.9 + (n - (count - 1) / 2) * W * 0.25;
        const main = bolt(sx, -12, p.x + (Math.random() - 0.5) * s * 0.3, p.y, Math.hypot(p.x - sx, p.y) * 0.28);
        const branch = [0.3, 0.55, 0.75].slice(0, 1 + Math.round(power * 2)).map((f) => {
          const [bx, by] = main[Math.floor(main.length * f)];
          return bolt(bx, by, bx + (Math.random() - 0.5) * s * 2.4, by + Math.random() * s * 1.8, s * 0.6, 4);
        });
        bolts.push({ pts: main, branch, born: now + n * 55, life: 240 + power * 220, power });
      }
      shake = 3 + power * 9;

      // Impact: the struck cube is driven down and out; a wave spreads through the lattice, wider
      // and stronger with charge. Each cube drifts free for a while, then reassembles in turn.
      const R = 2 + power * 7;
      for (const c of cubes) {
        const dx = c.hx - target.hx, dy = c.hy - target.hy, d = Math.hypot(dx, dy);
        if (c !== target && d > R) continue;
        const delay = d * 38;
        if (c === target) {
          const a = Math.random() * Math.PI * 2;
          const f = 0.1 + power * 0.26;
          c.pending = { at: now, ix: Math.cos(a) * f * 0.6, iy: f * 0.8, vr: (Math.random() - 0.5) * (0.1 + power * 0.25), lit: 1, free: now + 260 + power * 900 };
          continue;
        }
        const fall = (1 - d / R) ** 1.2;
        const f = fall * (0.03 + power * 0.21);
        c.pending = {
          at: now + delay, ix: (dx / (d || 1)) * f, iy: (dy / (d || 1)) * f - f * 0.25,
          vr: (Math.random() - 0.5) * f * 1.6, lit: fall * (0.3 + power * 0.45),
          free: now + delay + 160 + power * 760 + Math.random() * (220 + power * 520),
        };
      }
    };

    // Pointer: press = start charging; move far enough while pressing a cube = drag instead.
    const local = (e: PointerEvent) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const onMove = (e: PointerEvent) => {
      const p = local(e);
      pointer = p; lastInteract = performance.now();
      if (press && !grabbed && press.cube && Math.hypot(p.x - press.x, p.y - press.y) > DRAG_START_PX) {
        grabbed = press.cube;
        const sp = screen(grabbed); grabDX = press.x - sp.x; grabDY = press.y - sp.y;
      }
      if (grabbed) {
        const nx = (p.x - grabDX - ox) / s, ny = (p.y - grabDY - oy) / s;
        grabbed.vx = (nx - grabbed.x) * 0.5; grabbed.vy = (ny - grabbed.y) * 0.5;
        grabbed.vr += (p.x - lastPX) * 0.004;
        grabbed.x = nx; grabbed.y = ny;
      }
      lastPX = p.x;
      kick();
    };
    const onDown = (e: PointerEvent) => {
      const p = local(e);
      lastInteract = performance.now(); lastPX = p.x;
      press = { x: p.x, y: p.y, at: lastInteract, cube: hit(p.x, p.y), id: e.pointerId };
      cv.setPointerCapture(e.pointerId);
      kick();
    };
    const onUp = (e: PointerEvent) => {
      if (!press) return;
      const p = local(e);
      const wasDrag = !!grabbed;
      const power = 0.12 + charge(performance.now()) * 0.88;
      const target = press.cube ?? nearest(p.x, p.y);
      press = null; grabbed = null;
      if (cv.hasPointerCapture(e.pointerId)) cv.releasePointerCapture(e.pointerId);
      if (!wasDrag && e.type === 'pointerup') strike(target, power);
      kick();
    };
    const onLeave = () => { pointer = null; };
    cv.addEventListener('pointermove', onMove);
    cv.addEventListener('pointerdown', onDown);
    cv.addEventListener('pointerup', onUp);
    cv.addEventListener('pointercancel', onUp);
    cv.addEventListener('pointerleave', onLeave);

    function tint(fill: string) {
      const t = document.createElement('canvas');
      t.width = SPRITE_W; t.height = SPRITE_H;
      const g = t.getContext('2d')!;
      g.drawImage(sprite, 0, 0, SPRITE_W, SPRITE_H);
      g.globalCompositeOperation = 'source-atop';
      g.fillStyle = fill;
      g.fillRect(0, 0, SPRITE_W, SPRITE_H);
      return t;
    }

    function step(now: number) {
      const q = charge(now);
      for (const c of cubes) {
        if (c.pending && now >= c.pending.at) {
          c.vx += c.pending.ix; c.vy += c.pending.iy; c.vr += c.pending.vr;
          c.lit = Math.max(c.lit, c.pending.lit); c.free = Math.max(c.free, c.pending.free); c.pending = undefined;
        }
        let hx = c.hx, hy = c.hy;
        if (c.float) hy += Math.sin(now / 1400 + c.phase) * 0.09;
        const gth = gatherRef.current;
        if (gth != null) {
          const home = c.rank < Math.round(gth * cubes.length);
          if (home && !c.joined) { c.joined = true; c.lit = 1; c.free = 0; }
          if (!home) { c.joined = false; const o = orbit(c, now); hx = o.x; hy = o.y; }
        } else c.joined = true;
        // Cubes part around the pointer (not while charging: then they tremble instead).
        if (pointer && !grabbed && !press) {
          const p = screen(c), dx = p.x - pointer.x, dy = p.y - pointer.y, d = Math.hypot(dx, dy), R = s * 3.2;
          if (d < R && d > 0.01) { const f = (1 - d / R) ** 2 * 1.1; hx += (dx / d) * f; hy += (dy / d) * f; }
        }
        if (c !== grabbed) {
          const drifting = now < c.free;
          // While drifting the spring is almost off; afterwards it ramps back so cubes settle in turn.
          const k = drifting ? 0.003 : 0.09 * Math.min(1, 0.12 + (now - c.free) / 650);
          const damp = drifting ? 0.95 : 0.8;
          c.vx += (hx - c.x) * k; c.vy += (hy - c.y) * k;
          c.vx *= damp; c.vy *= damp;
          c.x += c.vx; c.y += c.vy;
          c.vr += -c.r * (drifting ? 0.004 : 0.1); c.vr *= drifting ? 0.97 : 0.82; c.r += c.vr;
        }
        c.lit *= 0.965;
        // Charging: cubes near the press tremble, more as the charge builds.
        c.jx = 0; c.jy = 0;
        if (q > 0 && press) {
          const p = screen(c), d = Math.hypot(p.x - press.x, p.y - press.y), R = s * (1.5 + q * 4);
          if (d < R) { const a = (1 - d / R) * q * 0.07; c.jx = (Math.random() - 0.5) * a; c.jy = (Math.random() - 0.5) * a; }
        }
      }
      shake *= 0.86;
    }

    function draw(now: number) {
      const g = ctx!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      if (!sprite.complete || !sprite.naturalWidth) return;
      if (!base) base = tint('rgba(120,150,255,0.24)');
      if (!tinted) tinted = tint('rgba(140,135,255,0.92)');
      if (shake > 0.2) g.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
      const cw = s * 1.732, ch = s * 2;

      const order = grabbed ? [...cubes.filter((c) => c !== grabbed), grabbed] : cubes;
      for (const c of order) {
        const p = screen(c);
        g.save();
        g.translate(p.x + c.jx * s, p.y + c.jy * s);
        if (c.r) g.rotate(c.r);
        g.globalAlpha = !c.joined ? 0.62 : c.outer || c === grabbed ? 0.94 : 0.22;
        g.drawImage(base, -cw / 2, -ch / 2, cw, ch);
        if (c.lit > 0.02) {
          g.globalCompositeOperation = 'lighter';
          g.globalAlpha = Math.min(1, c.lit) * 0.7;
          g.drawImage(tinted, -cw / 2, -ch / 2, cw, ch);
        }
        g.restore();
      }

      g.globalCompositeOperation = 'lighter';
      g.lineCap = 'round'; g.lineJoin = 'round';
      const line = (pts: [number, number][], w: number, col: string) => {
        g.strokeStyle = col; g.lineWidth = w; g.beginPath();
        pts.forEach(([x, y], q) => (q ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke();
      };

      // Charge: energy gathering at the press point, with crackles that grow with the charge.
      const q = charge(now);
      if (press && q > 0.04) {
        const rad = 10 + q * 58 + Math.sin(now / 45) * 2 * q;
        const glow = g.createRadialGradient(press.x, press.y, 0, press.x, press.y, rad);
        glow.addColorStop(0, `rgba(245,247,255,${0.35 + 0.55 * q})`); glow.addColorStop(0.18, `rgba(170,180,255,${0.25 + 0.45 * q})`);
        glow.addColorStop(0.5, `rgba(120,135,255,${0.2 * q})`); glow.addColorStop(1, 'rgba(110,125,255,0)');
        g.fillStyle = glow; g.globalAlpha = 1;
        g.beginPath(); g.arc(press.x, press.y, rad, 0, Math.PI * 2); g.fill();
        // Crackles reach further and multiply as the charge builds; a full charge also draws in a ring.
        const arcs = 2 + Math.floor(q * 6);
        for (let n = 0; n < arcs; n++) {
          const a = Math.random() * Math.PI * 2, len = rad * (0.7 + Math.random() * 1.1);
          g.globalAlpha = 0.45 + q * 0.5;
          line(bolt(press.x, press.y, press.x + Math.cos(a) * len, press.y + Math.sin(a) * len, len * 0.4, 3), 1 + q * 0.8, 'rgb(220,226,255)');
        }
        if (q > 0.6) {
          g.globalAlpha = (q - 0.6) * 1.6;
          g.strokeStyle = 'rgb(170,180,255)'; g.lineWidth = 1.2;
          g.beginPath(); g.arc(press.x, press.y, rad * (1.25 - (now % 500) / 2000), 0, Math.PI * 2); g.stroke();
        }
      }

      // Lightning: bright for a moment, then gone.
      for (let n = bolts.length - 1; n >= 0; n--) {
        const b = bolts[n], age = (now - b.born) / b.life;
        if (age < 0) continue;
        if (age >= 1) { bolts.splice(n, 1); continue; }
        const a = (1 - age) ** 1.4 * (Math.random() < 0.12 ? 0.55 : 1); // a little flicker
        g.globalAlpha = a * 0.4; line(b.pts, 8 + b.power * 12, 'rgb(130,140,255)');
        g.globalAlpha = a; line(b.pts, 1.6 + b.power * 2.4, 'rgb(246,247,255)');
        g.globalAlpha = a * 0.7; b.branch.forEach((br) => line(br, 1 + b.power * 0.6, 'rgb(205,212,255)'));
      }
      g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    }

    strikeRef.current = (power: number) => {
      const solid = cubes.filter((c) => !c.float && c.outer);
      strike(solid[Math.floor(Math.random() * solid.length)], power);
      kick();
    };
    shatterRef.current = () => {
      shake = 12;
      for (const c of cubes) {
        const dx = c.x - box.cx, dy = c.y - box.cy, d = Math.hypot(dx, dy) || 1;
        c.vx += (dx / d) * 0.35; c.vy += (dy / d) * 0.35; c.vr += (Math.random() - 0.5) * 0.4;
      }
      kick();
    };
    let raf = 0, visible = true;
    const loop = (now: number) => { if (!alive) return; step(now); draw(now); raf = visible ? requestAnimationFrame(loop) : 0; };
    function kick() { if (alive && !raf && visible && !reduce) raf = requestAnimationFrame(loop); }

    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) kick(); });
    io.observe(el);

    sprite.onload = () => { if (!alive) return; setReady(true); if (reduce) draw(performance.now()); else kick(); };
    if (sprite.complete && sprite.naturalWidth) sprite.onload(new Event('load'));

    // Idle demo: a medium strike now and then while nobody is interacting.
    const autoTimer = reduce || !auto ? 0 : window.setInterval(() => {
      if (!visible || press || performance.now() - lastInteract < 5000) return;
      const solid = cubes.filter((c) => !c.float && c.outer);
      strike(solid[Math.floor(Math.random() * solid.length)], 0.3 + Math.random() * 0.35);
    }, 6500);

    return () => {
      alive = false; sprite.onload = null; strikeRef.current = null; shatterRef.current = null;
      cancelAnimationFrame(raf); clearInterval(autoTimer); timers.forEach(clearTimeout);
      ro.disconnect(); io.disconnect();
      cv.removeEventListener('pointermove', onMove); cv.removeEventListener('pointerdown', onDown);
      cv.removeEventListener('pointerup', onUp); cv.removeEventListener('pointercancel', onUp); cv.removeEventListener('pointerleave', onLeave);
    };
  }, []);

  // A confirm button bumps `strike`: play one firm strike, the chips light in order.
  useEffect(() => { if (strikeKey) strikeRef.current?.(0.7); }, [strikeKey]);
  useEffect(() => { if (shatter) shatterRef.current?.(); }, [shatter]);

  return (
    <div ref={wrap} class={`lattice${ready ? ' is-ready' : ''}${cls ? ' ' + cls : ''}`} data-phase={phase}>
      <canvas ref={canvas} class="lattice__canvas" aria-hidden="true" />
      <div class="lattice__foot">
        {children}
        {hint && (
          <p class="lattice__hint" aria-hidden="true">
            <span class="lattice__hint-mouse">Click the glass to try a signature</span>
            <span class="lattice__hint-touch">Tap the glass to try a signature</span>
          </p>
        )}
      </div>
    </div>
  );
}

/** The two signatures as chips under the lattice; they light as a strike lands. */
export function SigChips({ first = 'Your key', second = 'Quantum key' }: { first?: string; second?: string | null }) {
  return (
    <ul class="sigs" aria-label="Signatures (illustration)">
      <li><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg><span>{first}</span></li>
      {second && <li class="is-pq"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg><span>{second}</span></li>}
    </ul>
  );
}
