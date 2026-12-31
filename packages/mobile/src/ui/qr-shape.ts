/** Turns text into the outlines of a QR code whose squares melt into each other. One unit is one square. */
import QRCode from "qrcode";

export interface QrShape { n: number; body: string; eyes: string; pupils: string; hole: number }

/** The gap for the mark, as a share of the code. Level Q can lose a quarter of its squares; this takes about 4%. */
const HOLE = 0.2;
const EYE = 7;
const SOFT = 0.5;
const INNER = 0.32;

const box = (x: number, y: number, s: number, r: number) =>
  `M${x + r} ${y}h${s - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${s - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${2 * r - s}a${r} ${r} 0 0 1 ${-r} ${-r}v${2 * r - s}a${r} ${r} 0 0 1 ${r} ${-r}z`;

export function qrShape(value: string): QrShape {
  const { size: n, data } = QRCode.create(value, { errorCorrectionLevel: "Q" }).modules;
  // Odd, like the code itself, so the gap sits exactly in the middle of whole squares.
  const hole = Math.round((n * HOLE - 1) / 2) * 2 + 1;
  const from = (n - hole) / 2;
  const inEye = (x: number, y: number) => (y < EYE && (x < EYE || x >= n - EYE)) || (y >= n - EYE && x < EYE);
  const inHole = (x: number, y: number) => x >= from && x < from + hole && y >= from && y < from + hole;
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < n && y < n && !inEye(x, y) && !inHole(x, y) && !!data[y * n + x];

  let body = "";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const [up, right, down, left] = [on(x, y - 1), on(x + 1, y), on(x, y + 1), on(x - 1, y)];
    if (on(x, y)) {
      // A corner is round only where nothing touches it on either side.
      const [a, b, c, d] = [up || left, up || right, down || right, down || left].map((touch) => (touch ? 0 : SOFT)) as [number, number, number, number];
      body += `M${x + a} ${y}H${x + 1 - b}${b ? `a${b} ${b} 0 0 1 ${b} ${b}` : ""}V${y + 1 - c}${c ? `a${c} ${c} 0 0 1 ${-c} ${c}` : ""}H${x + d}${d ? `a${d} ${d} 0 0 1 ${-d} ${-d}` : ""}V${y + a}${a ? `a${a} ${a} 0 0 1 ${a} ${-a}` : ""}z`;
    } else if (!inEye(x, y) && !inHole(x, y)) {
      // The inside of a bend is filled a little, so the squares read as one poured shape.
      const r = INNER;
      if (up && left && on(x - 1, y - 1)) body += `M${x} ${y}h${r}a${r} ${r} 0 0 0 ${-r} ${r}z`;
      if (up && right && on(x + 1, y - 1)) body += `M${x + 1} ${y}v${r}a${r} ${r} 0 0 0 ${-r} ${-r}z`;
      if (down && right && on(x + 1, y + 1)) body += `M${x + 1} ${y + 1}h${-r}a${r} ${r} 0 0 0 ${r} ${-r}z`;
      if (down && left && on(x - 1, y + 1)) body += `M${x} ${y + 1}v${-r}a${r} ${r} 0 0 0 ${r} ${r}z`;
    }
  }
  const corners = [[0, 0], [n - EYE, 0], [0, n - EYE]] as const;
  return {
    n, body, hole,
    eyes: corners.map(([x, y]) => box(x, y, 7, 2.3) + box(x + 1, y + 1, 5, 1.45)).join(""),
    pupils: corners.map(([x, y]) => box(x + 2, y + 2, 3, 1.05)).join(""),
  };
}
