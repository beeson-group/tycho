export const DEGREE = 3;
export const TOLERANCE = 4;
export const MAX_CONTROL_POINTS = 128;
export const SPACING = 2;
export const MIN_CLOSED_LENGTH = 64;
export const LIVE_SAMPLES = 1000;

const MIN_CONTROL_POINTS = DEGREE + 1;
const ONE_AT_A_TIME = 64;
const END_WEIGHT = 1e3;
const SMOOTHING = 1e-4;

export interface Fit {
  points: Float64Array;
  params: Float64Array;
  error: number;
}

export interface Closure {
  how: 'crossing' | 'gap';
  samples: Float64Array;
  gap: number;
  radius: number;
}

const spanCount = (count: number, closed: boolean): number => (closed ? count : count - DEGREE);
const domainStart = (closed: boolean): number => (closed ? DEGREE : 0);
const knot = (i: number, count: number, closed: boolean): number => (closed ? i : Math.min(Math.max(i - DEGREE, 0), count - DEGREE));

export function knots(count: number, closed: boolean): Float64Array {
  const out = new Float64Array(count + DEGREE + 1 + (closed ? DEGREE : 0));
  for (let i = 0; i < out.length; i++) out[i] = knot(i, count, closed);
  return out;
}

const N = new Float64Array(DEGREE + 1);
const left = new Float64Array(DEGREE + 1);
const right = new Float64Array(DEGREE + 1);

function basis(u: number, count: number, closed: boolean): number {
  const k = Math.min(Math.max(Math.floor(u - domainStart(closed)), 0), spanCount(count, closed) - 1);
  const span = k + DEGREE;
  N[0] = 1;
  for (let j = 1; j <= DEGREE; j++) {
    left[j] = u - knot(span + 1 - j, count, closed);
    right[j] = knot(span + j, count, closed) - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const t = N[r] / (right[r + 1] + left[j - r]);
      N[r] = saved + right[r + 1] * t;
      saved = left[j - r] * t;
    }
    N[j] = saved;
  }
  return k;
}

function chordFractions(samples: ArrayLike<number>, closed: boolean): Float64Array {
  const m = samples.length >> 1;
  const t = new Float64Array(m);
  for (let i = 1; i < m; i++) t[i] = t[i - 1] + Math.hypot(samples[2 * i] - samples[2 * i - 2], samples[2 * i + 1] - samples[2 * i - 1]);
  const total = t[m - 1] + (closed ? Math.hypot(samples[0] - samples[2 * m - 2], samples[1] - samples[2 * m - 1]) : 0);
  for (let i = 0; i < m; i++) t[i] = total > 0 ? t[i] / total : i / (closed ? m : Math.max(1, m - 1));
  return t;
}

function solve(A: Float64Array, bx: Float64Array, by: Float64Array, n: number): void {
  for (let k = 0; k < n; k++) {
    let pivot = k;
    for (let i = k + 1; i < n; i++) if (Math.abs(A[i * n + k]) > Math.abs(A[pivot * n + k])) pivot = i;
    if (pivot !== k) {
      for (let j = k; j < n; j++) [A[k * n + j], A[pivot * n + j]] = [A[pivot * n + j], A[k * n + j]];
      [bx[k], bx[pivot]] = [bx[pivot], bx[k]];
      [by[k], by[pivot]] = [by[pivot], by[k]];
    }
    const d = A[k * n + k] || 1e-12;
    for (let i = k + 1; i < n; i++) {
      const f = A[i * n + k] / d;
      if (f === 0) continue;
      for (let j = k; j < n; j++) A[i * n + j] -= f * A[k * n + j];
      bx[i] -= f * bx[k];
      by[i] -= f * by[k];
    }
  }
  for (let k = n - 1; k >= 0; k--) {
    let sx = bx[k];
    let sy = by[k];
    for (let i = k + 1; i < n; i++) {
      sx -= A[k * n + i] * bx[i];
      sy -= A[k * n + i] * by[i];
    }
    const d = A[k * n + k] || 1e-12;
    bx[k] = sx / d;
    by[k] = sy / d;
  }
}

function fitAt(samples: ArrayLike<number>, t: Float64Array, closed: boolean, count: number, limit?: number): Fit {
  const m = t.length;
  const n = count;
  const spans = spanCount(n, closed);
  const u0 = domainStart(closed);
  const A = new Float64Array(n * n);
  const bx = new Float64Array(n);
  const by = new Float64Array(n);
  const params = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    const u = u0 + t[i] * spans;
    params[i] = u;
    const k = basis(u, n, closed);
    const w = !closed && (i === 0 || i === m - 1) ? END_WEIGHT : 1;
    for (let a = 0; a <= DEGREE; a++) {
      const row = (k + a) % n;
      const wa = w * N[a];
      bx[row] += wa * samples[2 * i];
      by[row] += wa * samples[2 * i + 1];
      for (let b = 0; b <= DEGREE; b++) A[row * n + ((k + b) % n)] += wa * N[b];
    }
  }
  const lam = (SMOOTHING * m) / n;
  const rows = closed ? n : n - 2;
  const c = [1, -2, 1];
  for (let r = 0; r < rows; r++) {
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) A[((r + a) % n) * n + ((r + b) % n)] += lam * c[a]! * c[b]!;
  }
  solve(A, bx, by, n);
  const points = new Float64Array(2 * n);
  for (let i = 0; i < n; i++) {
    points[2 * i] = bx[i];
    points[2 * i + 1] = by[i];
  }
  return { points, params, error: deviation(points, closed, samples, params, limit) };
}

export function fitSpline(samples: ArrayLike<number>, closed: boolean, count: number): Fit {
  return fitAt(samples, chordFractions(samples, closed), closed, count);
}

export function fewest(from: number, most: number, passes: (n: number) => boolean): number {
  let lo = from - 1;
  let hi = lo;
  let ok = false;
  while (!ok && hi < most) {
    lo = hi;
    hi = Math.min(lo + (lo < ONE_AT_A_TIME ? 1 : Math.max(1, lo - from + 1)), most);
    ok = passes(hi);
  }
  if (!ok) return most;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (passes(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

export function fitStroke(samples: ArrayLike<number>, closed: boolean, from = MIN_CONTROL_POINTS): Fit {
  const most = Math.max(MIN_CONTROL_POINTS, Math.min(MAX_CONTROL_POINTS, (samples.length >> 1) + DEGREE - 1));
  const t = chordFractions(samples, closed);
  const fits = new Map<number, Fit>();
  const count = fewest(Math.min(Math.max(from, MIN_CONTROL_POINTS), most), most, (n) => {
    const fit = fitAt(samples, t, closed, n, TOLERANCE);
    fits.set(n, fit);
    return fit.error <= TOLERANCE;
  });
  const fit = fits.get(count)!;
  if (fit.error > TOLERANCE) fit.error = deviation(fit.points, closed, samples, fit.params);
  return fit;
}

export function deviation(points: ArrayLike<number>, closed: boolean, samples: ArrayLike<number>, params: ArrayLike<number>, limit = Infinity): number {
  const n = points.length >> 1;
  let worst = 0;
  for (let i = 0; i < params.length && worst <= limit; i++) {
    const k = basis(params[i], n, closed);
    let x = 0;
    let y = 0;
    for (let a = 0; a <= DEGREE; a++) {
      const p = 2 * ((k + a) % n);
      x += N[a] * points[p];
      y += N[a] * points[p + 1];
    }
    worst = Math.max(worst, Math.hypot(x - samples[2 * i], y - samples[2 * i + 1]));
  }
  return worst;
}

export function samplePoints(points: ArrayLike<number>, closed: boolean, perSpan: number): Float64Array {
  const n = points.length >> 1;
  const spans = spanCount(n, closed);
  const total = spans * perSpan + (closed ? 0 : 1);
  const out = new Float64Array(2 * total);
  for (let i = 0; i < total; i++) {
    const k = basis(domainStart(closed) + i / perSpan, n, closed);
    for (let a = 0; a <= DEGREE; a++) {
      const p = 2 * ((k + a) % n);
      out[2 * i] += N[a] * points[p];
      out[2 * i + 1] += N[a] * points[p + 1];
    }
  }
  return out;
}

const d = new Float64Array(2 * (DEGREE + 1));

function blossom(points: ArrayLike<number>, n: number, closed: boolean, k: number, args: readonly number[], out: Float64Array, at: number): void {
  for (let j = 0; j <= DEGREE; j++) {
    d[2 * j] = points[2 * ((k + j) % n)];
    d[2 * j + 1] = points[2 * ((k + j) % n) + 1];
  }
  for (let r = 1; r <= DEGREE; r++) {
    for (let j = DEGREE; j >= r; j--) {
      const lo = knot(k + j, n, closed);
      const alpha = (args[r - 1]! - lo) / (knot(k + j + DEGREE + 1 - r, n, closed) - lo);
      d[2 * j] = (1 - alpha) * d[2 * j - 2] + alpha * d[2 * j];
      d[2 * j + 1] = (1 - alpha) * d[2 * j - 1] + alpha * d[2 * j + 1];
    }
  }
  out[at] = d[2 * DEGREE];
  out[at + 1] = d[2 * DEGREE + 1];
}

export function beziers(points: ArrayLike<number>, closed: boolean): Float64Array {
  const n = points.length >> 1;
  const spans = spanCount(n, closed);
  const out = new Float64Array(2 + 6 * spans);
  for (let k = 0; k < spans; k++) {
    const a = knot(k + DEGREE, n, closed);
    const b = knot(k + DEGREE + 1, n, closed);
    if (k === 0) blossom(points, n, closed, k, [a, a, a], out, 0);
    blossom(points, n, closed, k, [a, a, b], out, 6 * k + 2);
    blossom(points, n, closed, k, [a, b, b], out, 6 * k + 4);
    blossom(points, n, closed, k, [b, b, b], out, 6 * k + 6);
  }
  return out;
}

export function closingRadius(length: number): number {
  return Math.max(16, 0.08 * length);
}

export function ends(samples: ArrayLike<number>): { gap: number; radius: number } {
  const n = samples.length;
  let length = 0;
  for (let i = 2; i < n; i += 2) length += Math.hypot(samples[i]! - samples[i - 2]!, samples[i + 1]! - samples[i - 1]!);
  return { gap: Math.hypot(samples[n - 2]! - samples[0]!, samples[n - 1]! - samples[1]!), radius: closingRadius(length) };
}

export function closure(samples: ArrayLike<number>): Closure | null {
  const m = samples.length >> 1;
  if (m < 3) return null;
  const s = new Float64Array(m);
  for (let i = 1; i < m; i++) s[i] = s[i - 1] + Math.hypot(samples[2 * i] - samples[2 * i - 2], samples[2 * i + 1] - samples[2 * i - 1]);
  const length = s[m - 1];
  if (length < MIN_CLOSED_LENGTH) return null;
  const from = (i: number): number => Math.hypot(samples[2 * i] - samples[0], samples[2 * i + 1] - samples[1]);
  const radius = closingRadius(length);
  let lastHeadSegment = 0;
  while (lastHeadSegment + 1 < m - 1 && s[lastHeadSegment + 1] < length / 4) lastHeadSegment++;
  let firstTailSegment = m - 2;
  while (firstTailSegment > 0 && s[firstTailSegment] > (3 * length) / 4) firstTailSegment--;
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (let i = 0; i <= lastHeadSegment + 1; i++) {
    x0 = Math.min(x0, samples[2 * i]);
    x1 = Math.max(x1, samples[2 * i]);
    y0 = Math.min(y0, samples[2 * i + 1]);
    y1 = Math.max(y1, samples[2 * i + 1]);
  }
  for (let j = Math.max(firstTailSegment, 2); j < m - 1; j++) {
    const qx = samples[2 * j];
    const qy = samples[2 * j + 1];
    const wx = samples[2 * j + 2] - qx;
    const wy = samples[2 * j + 3] - qy;
    if (Math.max(qx, qx + wx) < x0 || Math.min(qx, qx + wx) > x1 || Math.max(qy, qy + wy) < y0 || Math.min(qy, qy + wy) > y1) continue;
    let first = Infinity;
    let at = -1;
    let along = 0;
    for (let i = 0; i <= Math.min(lastHeadSegment, j - 2); i++) {
      const px = samples[2 * i];
      const py = samples[2 * i + 1];
      const rx = samples[2 * i + 2] - px;
      const ry = samples[2 * i + 3] - py;
      const cross = rx * wy - ry * wx;
      if (cross === 0) continue;
      const t = ((qx - px) * wy - (qy - py) * wx) / cross;
      const v = ((qx - px) * ry - (qy - py) * rx) / cross;
      if (t < 0 || t > 1 || v < 0 || v > 1 || v >= first) continue;
      if (s[i] + t * (s[i + 1] - s[i]) > length / 4 || s[j] + v * (s[j + 1] - s[j]) < (3 * length) / 4) continue;
      first = v;
      at = i;
      along = t;
    }
    if (at < 0) continue;
    const out = new Float64Array(2 * (j - at + 1));
    out[0] = samples[2 * at] + along * (samples[2 * at + 2] - samples[2 * at]);
    out[1] = samples[2 * at + 1] + along * (samples[2 * at + 3] - samples[2 * at + 1]);
    for (let i = at + 1; i <= j; i++) {
      out[2 * (i - at)] = samples[2 * i];
      out[2 * (i - at) + 1] = samples[2 * i + 1];
    }
    return { how: 'crossing', samples: out, gap: from(m - 1), radius };
  }
  if (from(m - 1) > radius) return null;
  let cut = m - 2;
  let at = 1;
  let gap = from(m - 1);
  for (let j = m - 2; j >= firstTailSegment; j--) {
    const qx = samples[2 * j];
    const qy = samples[2 * j + 1];
    const wx = samples[2 * j + 2] - qx;
    const wy = samples[2 * j + 3] - qy;
    if (wx === 0 && wy === 0) continue;
    const t0 = j === firstTailSegment ? ((3 * length) / 4 - s[j]) / (s[j + 1] - s[j]) : 0;
    const t = Math.min(1, Math.max(t0, ((samples[0] - qx) * wx + (samples[1] - qy) * wy) / (wx * wx + wy * wy)));
    const d = Math.hypot(qx + t * wx - samples[0], qy + t * wy - samples[1]);
    if (d > gap) continue;
    cut = j;
    at = t;
    gap = d;
  }
  if (at === 1) {
    cut++;
    at = 0;
  }
  const out = new Float64Array(2 * cut + (at > 0 ? 4 : 2));
  for (let k = 0; k < 2 * cut + 2; k++) out[k] = samples[k];
  if (at > 0) {
    out[2 * cut + 2] = samples[2 * cut] + at * (samples[2 * cut + 2] - samples[2 * cut]);
    out[2 * cut + 3] = samples[2 * cut + 1] + at * (samples[2 * cut + 3] - samples[2 * cut + 1]);
  }
  return { how: 'gap', samples: out, gap, radius };
}

export function thin(points: ArrayLike<number>): Float64Array {
  const m = points.length >> 1;
  const out: number[] = [];
  for (let i = 0; i < m; i++) {
    const x = points[2 * i];
    const y = points[2 * i + 1];
    if (i > 0 && Math.hypot(x - out[out.length - 2]!, y - out[out.length - 1]!) < SPACING) continue;
    out.push(x, y);
  }
  if (out.length === 2 && m > 1) out.push(points[2 * m - 2], points[2 * m - 1]);
  return Float64Array.from(out);
}

export function subsample(samples: ArrayLike<number>, most: number): ArrayLike<number> {
  const m = samples.length >> 1;
  const step = Math.ceil((m - 1) / (most - 1));
  if (step <= 1) return samples;
  const out = new Float64Array(2 * Math.ceil((m - 1) / step) + 2);
  for (let k = 0; k < out.length; k += 2) {
    const i = Math.min(k * step, 2 * m - 2);
    out[k] = samples[i];
    out[k + 1] = samples[i + 1];
  }
  return out;
}
