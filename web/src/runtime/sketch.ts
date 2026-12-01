// The fit of a sketch and its closing rule, as pure functions of points on the screen. Points are flat arrays of x, y pairs in px.
// A sketch is a uniform cubic B-spline. An open one is clamped at both ends. A closed one is periodic, and lists each control point once here.

/** The degree of the spline of a sketch. */
export const DEGREE = 3;
/** The largest distance in px that a fitted spline may have from the samples of its stroke. */
export const TOLERANCE = 4;
/** The largest number of control points of a fitted spline. */
export const MAX_CONTROL_POINTS = 128;
/** The least distance in px between two samples that are kept. */
export const SPACING = 2;
/** The length in px below which a stroke is never closed. */
export const MIN_CLOSED_LENGTH = 64;
/** The largest number of samples to which the closing rule is applied in a frame of a stroke that is still drawn. */
export const LIVE_SAMPLES = 1000;

const MIN_CONTROL_POINTS = DEGREE + 1;
/** The search for the number of control points tests every number up to this one, and hence finds the fewest that fit. */
const ONE_AT_A_TIME = 64;
const END_WEIGHT = 1e3;
/** The number of segments of the first quarter of a stroke in each run whose bounds the closing rule tests before the segments. */
const RUN = 32;
const SMOOTHING = 1e-4;

/** A spline that was fitted to the samples of a stroke. */
export interface Fit {
  /** The control points, as flat x, y pairs. */
  points: Float64Array;
  /** The parameter of each sample in the domain of the spline. */
  params: Float64Array;
  /** The largest distance in px of a sample from the point of the spline at its parameter. */
  error: number;
}

/** A stroke that the closing rule closes. */
export interface Closure {
  /** Whether the stroke crosses itself or ends near its start. */
  how: 'crossing' | 'gap';
  /**
   * The samples of the closed stroke. After a crossing they start at the crossing, and the tails are left out. A stroke that ends near
   * its start is cut at the point of its last quarter that is nearest to the start, which ends the samples.
   */
  samples: Float64Array;
  /** The distance in px from the end of the stroke to its start. A stroke that ends near its start is measured after its cut, and a crossing before it. */
  gap: number;
  /** The closing radius of the whole stroke in px. */
  radius: number;
}

const spanCount = (count: number, closed: boolean): number => (closed ? count : count - DEGREE);
const domainStart = (closed: boolean): number => (closed ? DEGREE : 0);
const knot = (i: number, count: number, closed: boolean): number => (closed ? i : Math.min(Math.max(i - DEGREE, 0), count - DEGREE));

/**
 * The knots of a spline of `count` control points. A closed spline repeats its first three control points at its end,
 * hence it has three knots more. The domain runs from the knot at the index of the degree to the knot at the number of control points.
 */
export function knots(count: number, closed: boolean): Float64Array {
  const out = new Float64Array(count + DEGREE + 1 + (closed ? DEGREE : 0));
  for (let i = 0; i < out.length; i++) out[i] = knot(i, count, closed);
  return out;
}

const N = new Float64Array(DEGREE + 1);
const left = new Float64Array(DEGREE + 1);
const right = new Float64Array(DEGREE + 1);

/** Writes into `N` the four basis functions that are not zero at `u`, and returns the index of the first control point that they weigh. */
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

/** The length along the samples up to each of them, over the whole length. The chord that closes a closed stroke is counted. */
function chordFractions(samples: ArrayLike<number>, closed: boolean): Float64Array {
  const m = samples.length >> 1;
  const t = new Float64Array(m);
  for (let i = 1; i < m; i++) t[i] = t[i - 1] + Math.hypot(samples[2 * i] - samples[2 * i - 2], samples[2 * i + 1] - samples[2 * i - 1]);
  const total = t[m - 1] + (closed ? Math.hypot(samples[0] - samples[2 * m - 2], samples[1] - samples[2 * m - 1]) : 0);
  for (let i = 0; i < m; i++) t[i] = total > 0 ? t[i] / total : i / (closed ? m : Math.max(1, m - 1));
  return t;
}

/** Solves `A x = b` for the two columns `bx` and `by` in place, by Gaussian elimination with partial pivoting. `A` has `n` rows. */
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

/**
 * The least-squares fit of `count` control points to samples at the chord fractions `t`. The ends of an open stroke are weighted
 * so that the spline ends at them. A light penalty on the second differences of the control points keeps spans with few samples well posed.
 * The error is measured as `deviation` does it with `limit`.
 */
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

/** Fits a spline of `count` control points to the samples of a stroke. Each sample has a chord-length parameter. */
export function fitSpline(samples: ArrayLike<number>, closed: boolean, count: number): Fit {
  return fitAt(samples, chordFractions(samples, closed), closed, count);
}

/**
 * The first number from `from` to `most` that passes, of the numbers that are tested. Every number is tested up to `ONE_AT_A_TIME`, since a
 * fit with one control point more may be further from its stroke. Above it each step is as long as the range that was tested, and the
 * search then halves the range between the last number that fails and the first that passes. It hence may skip a number that passes there,
 * and a search from 4 to 128 tests 7 numbers at most above 64. It returns `most` when no tested number passes.
 */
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

/**
 * Fits a spline to the samples of a stroke, with the first number of control points from `from` on that keeps it within the tolerance, as
 * `fewest` finds it. A spline has four control points at least. It has at most two more than the stroke has samples, which is the number
 * of control points of the cubic spline through every sample with a knot at each, up to the largest number.
 */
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
  // a fit that fails was measured up to its first sample beyond the tolerance
  if (fit.error > TOLERANCE) fit.error = deviation(fit.points, closed, samples, fit.params);
  return fit;
}

/**
 * The largest distance of a sample from the point of a spline at the parameter of the sample. The samples are measured in their order, up
 * to the first that is further than `limit`.
 */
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

/** `perSpan` points on each knot span of a spline, from its start on. The end of an open spline is added. A closed one is sampled once around. */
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

/** Writes at `at` in `out` the blossom of the knot span `k` at the three arguments. The blossom at the ends of the span gives its Bézier points. */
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

/** The curve of a spline as cubic Bézier segments, one per knot span. The start point comes first, then three points per segment. */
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

/** The radius in px around the start of a stroke of the length `length` within which its end closes it. */
export function closingRadius(length: number): number {
  return Math.max(16, 0.08 * length);
}

/** The distance in px from the end of a stroke to its start, and the closing radius of the stroke. */
export function ends(samples: ArrayLike<number>): { gap: number; radius: number } {
  const n = samples.length;
  let length = 0;
  for (let i = 2; i < n; i += 2) length += Math.hypot(samples[i]! - samples[i - 2]!, samples[i + 1]! - samples[i - 1]!);
  return { gap: Math.hypot(samples[n - 2]! - samples[0]!, samples[n - 1]! - samples[1]!), radius: closingRadius(length) };
}

/**
 * Applies the closing rule to the samples of a stroke, and returns null for a stroke that stays open. A stroke is closed where its
 * last quarter first crosses its first quarter, and both tails are cut at the crossing. Otherwise it is closed when it ends within the
 * closing radius of its start, and its tail is cut at the point of its last quarter that is nearest to the start, so that a stroke
 * which runs on beside its start is not doubled there. The quarters are measured along the stroke.
 */
export function closure(samples: ArrayLike<number>): Closure | null {
  const m = samples.length >> 1;
  if (m < 3) return null;
  const s = new Float64Array(m);
  for (let i = 1; i < m; i++) s[i] = s[i - 1] + Math.hypot(samples[2 * i] - samples[2 * i - 2], samples[2 * i + 1] - samples[2 * i - 1]);
  const length = s[m - 1];
  if (length < MIN_CLOSED_LENGTH) return null;
  const from = (i: number): number => Math.hypot(samples[2 * i] - samples[0], samples[2 * i + 1] - samples[1]);
  const radius = closingRadius(length);
  // The segment i runs from the sample i to the sample i + 1. Head segments start in the first quarter, and tail segments end in the last.
  let head = 0;
  while (head + 1 < m - 1 && s[head + 1] < length / 4) head++;
  let tail = m - 2;
  while (tail > 0 && s[tail] > (3 * length) / 4) tail--;
  // the bounds of each run of head segments, as x0, x1, y0, and y1, spare a tail segment the tests against the segments of runs that it does not reach
  const bounds = new Float64Array(4 * (Math.floor(head / RUN) + 1));
  for (let r = 0; r < bounds.length; r += 4) {
    bounds.set([Infinity, -Infinity, Infinity, -Infinity], r);
    for (let i = (r / 4) * RUN; i <= Math.min((r / 4) * RUN + RUN, head + 1); i++) {
      bounds[r] = Math.min(bounds[r], samples[2 * i]);
      bounds[r + 1] = Math.max(bounds[r + 1], samples[2 * i]);
      bounds[r + 2] = Math.min(bounds[r + 2], samples[2 * i + 1]);
      bounds[r + 3] = Math.max(bounds[r + 3], samples[2 * i + 1]);
    }
  }
  for (let j = Math.max(tail, 2); j < m - 1; j++) {
    const qx = samples[2 * j];
    const qy = samples[2 * j + 1];
    const wx = samples[2 * j + 2] - qx;
    const wy = samples[2 * j + 3] - qy;
    const [x0, x1, y0, y1] = [Math.min(qx, qx + wx), Math.max(qx, qx + wx), Math.min(qy, qy + wy), Math.max(qy, qy + wy)];
    let first = Infinity;
    let at = -1;
    let along = 0;
    for (let i = 0; i <= Math.min(head, j - 2); i++) {
      const r = (4 * i) / RUN;
      if (i % RUN === 0 && (x1 < bounds[r] || x0 > bounds[r + 1] || y1 < bounds[r + 2] || y0 > bounds[r + 3])) {
        i += RUN - 1;
        continue;
      }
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
  // the point at the fraction `at` of the segment `cut` is the nearest to the start, and the earliest along the stroke of points as near
  let cut = m - 2;
  let at = 1;
  let gap = from(m - 1);
  for (let j = m - 2; j >= tail; j--) {
    const qx = samples[2 * j];
    const qy = samples[2 * j + 1];
    const wx = samples[2 * j + 2] - qx;
    const wy = samples[2 * j + 3] - qy;
    if (wx === 0 && wy === 0) continue;
    const t0 = j === tail ? ((3 * length) / 4 - s[j]) / (s[j + 1] - s[j]) : 0;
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

/** Keeps the first point and every point that is at least 2 px from the last one kept. The last point is kept when the first would be alone. */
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

/**
 * At most `most` of the samples of a stroke, namely every k-th sample from the first on, for the least k that leaves few enough, and the
 * last sample. A stroke of `most` samples or fewer is returned as it is.
 */
export function subsample(samples: ArrayLike<number>, most: number): ArrayLike<number> {
  const m = samples.length >> 1;
  const step = Math.ceil((m - 1) / (most - 1));
  if (step <= 1) return samples;
  const out: number[] = [];
  for (let i = 0; i < m - 1; i += step) out.push(samples[2 * i], samples[2 * i + 1]);
  out.push(samples[2 * m - 2], samples[2 * m - 1]);
  return out;
}
