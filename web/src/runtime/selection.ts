export interface SelectionBox {
  x: number;
  y: number;
  halfWidth: number;
  halfHeight: number;
  angle: number;
}

export interface SelectionReach {
  corner: number;
  rotation: number;
  leastHalfSide: number;
}

export type SelectionHit = { zone: 'inside' } | { zone: 'corner' | 'rotation'; corner: number };

const CORNER_SIGNS = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
] as const;
const FLAT_RATIO = 1e-9;

export function selectionBox(points: ArrayLike<number>, selected: ArrayLike<number>, angle = 0): SelectionBox | null {
  if (selected.length === 0) return null;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  let a0 = Infinity;
  let a1 = -Infinity;
  let b0 = Infinity;
  let b1 = -Infinity;
  for (let k = 0; k < selected.length; k++) {
    const x = points[2 * selected[k]!]!;
    const y = points[2 * selected[k]! + 1]!;
    const a = x * c + y * s;
    const b = y * c - x * s;
    a0 = Math.min(a0, a);
    a1 = Math.max(a1, a);
    b0 = Math.min(b0, b);
    b1 = Math.max(b1, b);
  }
  const a = (a0 + a1) / 2;
  const b = (b0 + b1) / 2;
  return { x: a * c - b * s, y: a * s + b * c, halfWidth: (a1 - a0) / 2, halfHeight: (b1 - b0) / 2, angle };
}

export function selectionCorners(box: SelectionBox, leastHalfSide = 0): Float64Array {
  const c = Math.cos(box.angle);
  const s = Math.sin(box.angle);
  const w = Math.max(box.halfWidth, leastHalfSide);
  const h = Math.max(box.halfHeight, leastHalfSide);
  const out = new Float64Array(8);
  CORNER_SIGNS.forEach(([sx, sy], k) => {
    out[2 * k] = box.x + sx * w * c - sy * h * s;
    out[2 * k + 1] = box.y + sx * w * s + sy * h * c;
  });
  return out;
}

export function hitSelectionBox(box: SelectionBox, x: number, y: number, reach: SelectionReach): SelectionHit | null {
  const c = Math.cos(box.angle);
  const s = Math.sin(box.angle);
  const a = (x - box.x) * c + (y - box.y) * s;
  const b = (y - box.y) * c - (x - box.x) * s;
  const w = Math.max(box.halfWidth, reach.leastHalfSide);
  const h = Math.max(box.halfHeight, reach.leastHalfSide);
  let corner = 0;
  let nearest = Infinity;
  CORNER_SIGNS.forEach(([sx, sy], k) => {
    const d = Math.hypot(a - sx * w, b - sy * h);
    if (d >= nearest) return;
    nearest = d;
    corner = k;
  });
  if (nearest <= reach.corner) return { zone: 'corner', corner };
  if (Math.abs(a) <= w && Math.abs(b) <= h) return { zone: 'inside' };
  return nearest <= reach.rotation ? { zone: 'rotation', corner } : null;
}

export function moveSelection(points: ArrayLike<number>, selected: ArrayLike<number>, dx: number, dy: number): Float64Array {
  const out = Float64Array.from(points);
  for (let k = 0; k < selected.length; k++) {
    out[2 * selected[k]!] += dx;
    out[2 * selected[k]! + 1] += dy;
  }
  return out;
}

export function turnOfSelection(box: SelectionBox, fromX: number, fromY: number, toX: number, toY: number): number {
  if ((fromX === box.x && fromY === box.y) || (toX === box.x && toY === box.y)) return 0;
  const turn = Math.atan2(toY - box.y, toX - box.x) - Math.atan2(fromY - box.y, fromX - box.x);
  return turn > Math.PI ? turn - 2 * Math.PI : turn <= -Math.PI ? turn + 2 * Math.PI : turn;
}

export function rotateSelection(points: ArrayLike<number>, selected: ArrayLike<number>, box: SelectionBox, turn: number): Float64Array {
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  const out = Float64Array.from(points);
  for (let k = 0; k < selected.length; k++) {
    const i = 2 * selected[k]!;
    const x = out[i] - box.x;
    const y = out[i + 1] - box.y;
    out[i] = box.x + x * c - y * s;
    out[i + 1] = box.y + x * s + y * c;
  }
  return out;
}

export function scaleSelection(
  points: ArrayLike<number>,
  selected: ArrayLike<number>,
  box: SelectionBox,
  corner: number,
  dx: number,
  dy: number,
  keepProportions = false,
): Float64Array {
  const c = Math.cos(box.angle);
  const s = Math.sin(box.angle);
  const [sx, sy] = CORNER_SIGNS[corner]!;
  const flat = FLAT_RATIO * Math.max(box.halfWidth, box.halfHeight);
  const w = box.halfWidth > flat ? 2 * box.halfWidth : 0;
  const h = box.halfHeight > flat ? 2 * box.halfHeight : 0;
  const da = sx * (dx * c + dy * s);
  const db = sy * (dy * c - dx * s);
  let fa = w > 0 ? (w + da) / w : 1;
  let fb = h > 0 ? (h + db) / h : 1;
  if (keepProportions) fa = fb = w + h > 0 ? 1 + (da * w + db * h) / (w * w + h * h) : 1;
  const anchorA = -sx * box.halfWidth;
  const anchorB = -sy * box.halfHeight;
  const out = Float64Array.from(points);
  for (let k = 0; k < selected.length; k++) {
    const i = 2 * selected[k]!;
    const x = out[i] - box.x;
    const y = out[i + 1] - box.y;
    const a = anchorA + (x * c + y * s - anchorA) * fa;
    const b = anchorB + (y * c - x * s - anchorB) * fb;
    out[i] = box.x + a * c - b * s;
    out[i + 1] = box.y + a * s + b * c;
  }
  return out;
}
