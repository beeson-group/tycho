import { builtIn } from './backdrops.ts';
import { typesetLabels } from './drawn-text.ts';
import { colormapColor, fileOf, fitView, load, mix, shadeOf, trajectoriesFor } from './trajectories.ts';
import type { Colormap, Dot, TrajectoryData } from './trajectories.ts';

export type Member = { s: Float64Array; path: number[]; times: number[]; t: number };
export type Tone = 'orange' | 'violet' | 'text' | 'hero' | 'line';
export type Trajectory = { pts: Float64Array; times: Float32Array; T: number; tone?: Tone; color?: string | [string, string]; alpha?: number; ink?: { pair: number; at: number; shade?: boolean; map?: Colormap }; craft?: boolean; weight?: number; head?: number; glow?: boolean; fade?: number };
const FADE_BANDS = 12;

const alphaOf = (s: Trajectory): number => s.alpha ?? (s.tone === 'orange' || s.tone === 'violet' ? 0.42 : s.tone === 'text' ? 0.8 : s.tone === 'line' ? 0.36 : 1);
const widthOf = (s: Trajectory): number => (s.tone === 'hero' ? 2.2 : s.tone === 'text' ? 1.3 : 1) * (s.weight ?? 1);

const colorOf = (s: Trajectory): string => (s.color ? `color ${JSON.stringify(s.color)}` : s.ink ? `ink ${JSON.stringify(s.ink)}` : s.tone === 'orange' || s.tone === 'hero' ? 'accent' : s.tone === 'violet' ? 'violet' : s.tone === 'text' || s.tone === 'line' ? 'text' : 'stroke');

function bandsOf(s: Trajectory): Uint32Array | null {
  const n = s.times.length, fadeAt = s.times[0] + (s.fade ?? Infinity), span = s.T - fadeAt;
  if (!(span > 0)) return null;
  const out = new Uint32Array(FADE_BANDS);
  let a = 0;
  while (a < n - 1 && s.times[a + 1] <= fadeAt) a++;
  out[0] = a;
  for (let b = 1; b < FADE_BANDS; b++) {
    const until = fadeAt + (b * span) / FADE_BANDS;
    while (a < n - 1 && s.times[a + 1] <= until) a++;
    out[b] = a;
  }
  return out;
}

export const MU = 0.01215058560962404;
const NEAR = 0.15;
const DURATION = 12;
const LOOP = 9;
const HEADS: Record<string, number> = { full: 2.2, small: 0.55, none: 0 };
const PALETTE = 8;
const TOLERANCE = 0.1;
const GLOW_SIGMA = 3;
const GLOW_RADII = [1.4, 3, 4.8, 7];

export function accel(s: Float64Array, a: Float64Array): number {
  const x = s[0], y = s[1], z = s[2];
  const dx1 = x + MU, dx2 = x - 1 + MU;
  const r1 = Math.sqrt(dx1 * dx1 + y * y + z * z), r2 = Math.sqrt(dx2 * dx2 + y * y + z * z);
  const k1 = (1 - MU) / (r1 * r1 * r1), k2 = MU / (r2 * r2 * r2);
  a[0] = s[3]; a[1] = s[4]; a[2] = s[5];
  a[3] = 2 * s[4] + x - k1 * dx1 - k2 * dx2;
  a[4] = -2 * s[3] + y - k1 * y - k2 * y;
  a[5] = -k1 * z - k2 * z;
  return r2 < r1 ? r2 : r1 * 0.4;
}

const K1 = new Float64Array(6), K2 = new Float64Array(6), K3 = new Float64Array(6), K4 = new Float64Array(6);
const MID = new Float64Array(6);
export function step(s: Float64Array, h: number): number {
  const near = accel(s, K1);
  const dt = h * Math.min(1, near / NEAR);
  for (let i = 0; i < 6; i++) MID[i] = s[i] + 0.5 * dt * K1[i];
  accel(MID, K2);
  for (let i = 0; i < 6; i++) MID[i] = s[i] + 0.5 * dt * K2[i];
  accel(MID, K3);
  for (let i = 0; i < 6; i++) MID[i] = s[i] + dt * K3[i];
  accel(MID, K4);
  for (let i = 0; i < 6; i++) s[i] += (dt / 6) * (K1[i] + 2 * K2[i] + 2 * K3[i] + K4[i]);
  return dt;
}

export function toCrossing(s0: Float64Array, h: number, tmin: number, tmax: number, path?: number[], times?: number[], count = 1, axis = 1): { s: Float64Array; t: number; hit: boolean } {
  const s = Float64Array.from(s0);
  let t = 0;
  const record = () => {
    if (path) path.push(s[0], s[1], s[2]);
    if (times) times.push(t);
  };
  record();
  let prev = s[axis], left = count;
  for (let n = 0; n < 100000; n++) {
    t += step(s, h);
    if (t > tmin && (s[axis] === 0 || s[axis] > 0 !== prev > 0) && --left === 0) {
      const dtc = -s[axis] / s[axis + 3];
      const a = new Float64Array(6);
      accel(s, a);
      for (let i = 0; i < 6; i++) s[i] += dtc * a[i];
      t += dtc;
      record();
      return { s, t, hit: true };
    }
    prev = s[axis];
    record();
    if (t > tmax) return { s, t, hit: false };
  }
  return { s, t, hit: false };
}

export function propagate(s0: Float64Array, h: number, tmax: number, path: number[], times: number[], stop?: (s: Float64Array) => boolean, t0 = 0): Float64Array {
  const s = Float64Array.from(s0);
  let t = 0;
  path.push(s[0], s[1], s[2]);
  times.push(t0);
  while (t < tmax) {
    t += step(s, h);
    path.push(s[0], s[1], s[2]);
    times.push(t0 + t);
    if (stop && stop(s)) break;
  }
  return s;
}

export function correct(s0: Float64Array, free: number[], target: number[], h: number, tmin: number, tmax: number, iters: number, count = 1, axis = 1): Member | null {
  const s = Float64Array.from(s0);
  let path: number[] = [], times: number[] = [];
  for (let it = 0; it < iters; it++) {
    path = []; times = [];
    const base = toCrossing(s, h, tmin, tmax, path, times, count, axis);
    if (!base.hit) return null;
    const f = target.map((i) => base.s[i]);
    if (f.every((v) => Math.abs(v) < 1e-6)) return { s, path, times, t: base.t };
    const J: number[][] = [];
    for (let j = 0; j < free.length; j++) {
      const d = 1e-6;
      const sp = Float64Array.from(s);
      sp[free[j]] += d;
      const r = toCrossing(sp, h, tmin, tmax, undefined, undefined, count, axis);
      if (!r.hit) return null;
      J.push(target.map((i, k) => (r.s[i] - f[k]) / d));
    }
    const dx: number[] = [];
    if (free.length === 1) dx.push(f[0] / J[0][0]);
    else {
      const a = J[0][0], b = J[1][0], c = J[0][1], d = J[1][1], det = a * d - b * c;
      dx.push((d * f[0] - b * f[1]) / det, (-c * f[0] + a * f[1]) / det);
    }
    if (!dx.every((v) => Math.abs(v) < 0.1)) return null;
    for (let j = 0; j < free.length; j++) s[free[j]] -= dx[j];
  }
  path = []; times = [];
  const r = toCrossing(s, h, tmin, tmax, path, times, count, axis);
  return r.hit ? { s, path, times, t: r.t } : null;
}

export function family(guess: (v: number) => Float64Array, p: number, values: number[], free: number[], target: number[], h: number, tmin: (v: number) => number, tmax: (v: number) => number, skip: number, count = 1, axis = 1): Member[] {
  const out: Member[] = [];
  let prev: Member | null = null, prev2: Member | null = null;
  const accept = (r: Member | null) => (r && (!prev || Math.abs(r.t - prev.t) < prev.t / 3) ? r : null);
  for (const v of values) {
    let r: Member | null = null;
    if (prev && prev2) {
      const s0 = Float64Array.from(prev.s);
      s0[p] = v;
      for (const i of free) s0[i] = prev.s[i] + ((prev.s[i] - prev2.s[i]) / (prev.s[p] - prev2.s[p])) * (v - prev.s[p]);
      r = accept(correct(s0, free, target, h, tmin(v), tmax(v), 6, count, axis));
    }
    if (!r) r = accept(correct(guess(v), free, target, h, tmin(v), tmax(v), 8, count, axis));
    if (!r) break;
    out.push(r);
    prev2 = prev;
    prev = r;
  }
  return out.slice(skip);
}

export function ramp(a: number, b: number, factor: number): number[] {
  const out: number[] = [];
  for (let x = a; x < b; x *= factor) out.push(x);
  return out;
}

export function lagrange(n: 1 | 2 | 3, mu = MU): number {
  let x = n === 1 ? 1 - mu - Math.cbrt(mu / 3) : n === 2 ? 1 - mu + Math.cbrt(mu / 3) : -1 - (5 * mu) / 12;
  for (let i = 0; i < 30; i++) {
    const d1 = x + mu, d2 = x - 1 + mu;
    const f = x - ((1 - mu) * Math.sign(d1)) / (d1 * d1) - (mu * Math.sign(d2)) / (d2 * d2);
    const df = 1 + (2 * (1 - mu)) / Math.abs(d1 * d1 * d1) + (2 * mu) / Math.abs(d2 * d2 * d2);
    x -= f / df;
  }
  return x;
}

export function lyapunovFamily(n: 1 | 2, amplitudes: number[], h: number, start = 0.003): Member[] {
  const xL = lagrange(n);
  const d1 = Math.abs(xL + MU), d2 = Math.abs(xL - 1 + MU);
  const c2 = (1 - MU) / (d1 * d1 * d1) + MU / (d2 * d2 * d2);
  const w2 = (2 - c2 + Math.sqrt(9 * c2 * c2 - 8 * c2)) / 2;
  const guess = (x0: number) => {
    const s = new Float64Array(6);
    s[0] = x0;
    s[4] = ((xL - x0) * (w2 + 1 + 2 * c2)) / 2;
    return s;
  };
  const sign = n === 1 ? -1 : 1;
  const lead = ramp(start, amplitudes[0], 1.2);
  const values = lead.concat(amplitudes).map((A) => xL + sign * A);
  return family(guess, 0, values, [4], [3], h, () => 0.3, () => 6, lead.length);
}

export function closed(m: Member): Trajectory {
  const n = m.times.length, T = m.t, N = 2 * n - 1;
  const pts = new Float64Array(2 * N), tt = new Float32Array(N);
  for (let i = 0; i < n; i++) {
    pts[2 * i] = m.path[3 * i]; pts[2 * i + 1] = m.path[3 * i + 1]; tt[i] = m.times[i];
  }
  let k = n;
  for (let i = n - 2; i >= 0; i--, k++) {
    pts[2 * k] = m.path[3 * i]; pts[2 * k + 1] = -m.path[3 * i + 1]; tt[k] = 2 * T - m.times[i];
  }
  return { pts, times: tt, T: 2 * T };
}

export function open(path: number[], times: number[]): Trajectory {
  const n = times.length, pts = new Float64Array(2 * n);
  for (let i = 0; i < n; i++) {
    pts[2 * i] = path[3 * i]; pts[2 * i + 1] = path[3 * i + 1];
  }
  return { pts, times: Float32Array.from(times), T: times[n - 1] };
}

export type Path = { px: Float32Array; keep: Uint32Array; ctl: Float32Array | null };

type Pen = Pick<CanvasRenderingContext2D, 'moveTo' | 'lineTo' | 'bezierCurveTo'>;

const curved = (ctl: Float32Array | null, j: number): ctl is Float32Array => ctl !== null && !Number.isNaN(ctl[4 * j]);

export function pathOf(px: Float32Array, tolerance = TOLERANCE): Path {
  const n = px.length / 2;
  const closed = n > 3 && Math.hypot(px[0] - px[2 * n - 2], px[1] - px[2 * n - 1]) < 0.5;
  const mark = new Uint8Array(n);
  mark[0] = mark[n - 1] = 1;
  let ctl: Float32Array | null = null;
  for (let j = 0; j < n - 1; j++) {
    const x1 = px[2 * j], y1 = px[2 * j + 1], x2 = px[2 * j + 2], y2 = px[2 * j + 3];
    let x0 = 2 * x1 - x2, y0 = 2 * y1 - y2, x3 = 2 * x2 - x1, y3 = 2 * y2 - y1;
    if (j > 0) { x0 = px[2 * j - 2]; y0 = px[2 * j - 1]; } else if (closed) { x0 = px[2 * n - 4]; y0 = px[2 * n - 3]; }
    if (j < n - 2) { x3 = px[2 * j + 4]; y3 = px[2 * j + 5]; } else if (closed) { x3 = px[2]; y3 = px[3]; }
    const d1 = Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2), d2 = Math.sqrt((x2 - x1) ** 2 + (y2 - y1) ** 2), d3 = Math.sqrt((x3 - x2) ** 2 + (y3 - y2) ** 2);
    if (!(d1 > 1e-6 && d2 > 1e-6 && d3 > 1e-6)) continue;
    const s1 = Math.sqrt(d1), s2 = Math.sqrt(d2), s3 = Math.sqrt(d3);
    const a = 2 * d1 + 3 * s1 * s2 + d2, b = 3 * s1 * (s1 + s2);
    const e = 2 * d3 + 3 * s3 * s2 + d2, g = 3 * s3 * (s3 + s2);
    const c1x = (d1 * x2 - d2 * x0 + a * x1) / b, c1y = (d1 * y2 - d2 * y0 + a * y1) / b;
    const c2x = (d3 * x1 - d2 * x3 + e * x2) / g, c2y = (d3 * y1 - d2 * y3 + e * y2) / g;
    const off = Math.max(Math.abs((c1x - x1) * (y2 - y1) - (c1y - y1) * (x2 - x1)), Math.abs((c2x - x1) * (y2 - y1) - (c2y - y1) * (x2 - x1))) / d2;
    if (0.75 * off <= tolerance) continue;
    if (!ctl) ctl = new Float32Array(4 * (n - 1)).fill(NaN);
    ctl.set([c1x, c1y, c2x, c2y], 4 * j);
    mark[j] = mark[j + 1] = 1;
  }
  const stack: number[] = [];
  for (let a = 0, b = 1; b < n; b++) {
    if (!mark[b]) continue;
    if (b > a + 1) stack.push(a, b);
    a = b;
  }
  const t2 = tolerance * tolerance;
  while (stack.length) {
    const b = stack.pop() as number, a = stack.pop() as number;
    const ax = px[2 * a], ay = px[2 * a + 1], dx = px[2 * b] - ax, dy = px[2 * b + 1] - ay, L = dx * dx + dy * dy;
    let worst = t2, at = -1;
    for (let k = a + 1; k < b; k++) {
      const qx = px[2 * k] - ax, qy = px[2 * k + 1] - ay;
      const u = L > 0 ? Math.min(1, Math.max(0, (qx * dx + qy * dy) / L)) : 0;
      const d = (qx - u * dx) ** 2 + (qy - u * dy) ** 2;
      if (d > worst) { worst = d; at = k; }
    }
    if (at < 0) continue;
    mark[at] = 1;
    if (at > a + 1) stack.push(a, at);
    if (b > at + 1) stack.push(at, b);
  }
  let count = 0;
  for (let k = 0; k < n; k++) count += mark[k];
  const keep = new Uint32Array(count);
  for (let k = 0, m = 0; k < n; k++) if (mark[k]) keep[m++] = k;
  return { px, keep, ctl };
}

export function pointOn(path: Path, j: number, f: number): [number, number] {
  const p = path.px, n = p.length / 2;
  if (j >= n - 1) return [p[2 * n - 2], p[2 * n - 1]];
  const x1 = p[2 * j], y1 = p[2 * j + 1], x2 = p[2 * j + 2], y2 = p[2 * j + 3];
  if (!curved(path.ctl, j)) return [x1 + f * (x2 - x1), y1 + f * (y2 - y1)];
  const c = path.ctl, k = 4 * j, g = 1 - f;
  const w0 = g * g * g, w1 = 3 * g * g * f, w2 = 3 * g * f * f, w3 = f * f * f;
  return [w0 * x1 + w1 * c[k] + w2 * c[k + 2] + w3 * x2, w0 * y1 + w1 * c[k + 1] + w2 * c[k + 3] + w3 * y2];
}

export function trace(pen: Pen, path: Path, j: number, f: number, from = 0): void {
  const { px: p, keep, ctl } = path, n = p.length / 2;
  pen.moveTo(p[2 * from], p[2 * from + 1]);
  let last = from, lo = 0, hi = keep.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keep[mid] <= from) lo = mid + 1;
    else hi = mid;
  }
  for (let k = lo; k < keep.length && keep[k] <= j; k++) {
    const v = keep[k];
    if (v === last + 1 && curved(ctl, last)) pen.bezierCurveTo(ctl[4 * last], ctl[4 * last + 1], ctl[4 * last + 2], ctl[4 * last + 3], p[2 * v], p[2 * v + 1]);
    else pen.lineTo(p[2 * v], p[2 * v + 1]);
    last = v;
  }
  if (j >= n - 1 || !(f > 0)) return;
  if (last === j && curved(ctl, j)) {
    const x1 = p[2 * j], y1 = p[2 * j + 1], k = 4 * j;
    const ax = x1 + f * (ctl[k] - x1), ay = y1 + f * (ctl[k + 1] - y1);
    const mx = ctl[k] + f * (ctl[k + 2] - ctl[k]), my = ctl[k + 1] + f * (ctl[k + 3] - ctl[k + 1]);
    const [ex, ey] = pointOn(path, j, f);
    pen.bezierCurveTo(ax, ay, ax + f * (mx - ax), ay + f * (my - ay), ex, ey);
  } else {
    const [x, y] = pointOn(path, j, f);
    pen.lineTo(x, y);
  }
}

export const POINTS = {
  L1: (): [number, number] => [lagrange(1), 0],
  L2: (): [number, number] => [lagrange(2), 0],
  moon: (): [number, number] => [1 - MU, 0],
  earth: (): [number, number] => [-MU, 0],
};
type Point = keyof typeof POINTS;
const isPoint = (v: string | undefined): v is Point => v !== undefined && v in POINTS;

export function labelPoint(at: string | undefined): [number, number] | null {
  if (isPoint(at)) return POINTS[at]();
  const xy = (at ?? '').trim().split(/\s+/).map(Number);
  return xy.length === 2 && xy.every(Number.isFinite) ? [xy[0], xy[1]] : null;
}

type Colors = { stroke: string; body: string; accent: string; violet: string; text: string; light: boolean };

const CACHE = new WeakMap<HTMLElement, Orbits>();
let themeEpoch = 0;
let activeGL: Orbits | null = null;
let rgbaCanvas: HTMLCanvasElement | null = null;
let rgbaCtx: CanvasRenderingContext2D | null = null;
const rgbaCache = new Map<string, [number, number, number, number]>();

if (typeof document !== 'undefined') {
  document.addEventListener('beeson:theme', () => {
    themeEpoch++;
  });
}

function cssRgba(css: string): [number, number, number, number] {
  const cached = rgbaCache.get(css);
  if (cached) return cached;
  if (!rgbaCanvas) {
    rgbaCanvas = document.createElement('canvas');
    rgbaCanvas.width = 1;
    rgbaCanvas.height = 1;
    rgbaCtx = rgbaCanvas.getContext('2d', { willReadFrequently: true });
  }
  let out: [number, number, number, number] = [0, 0, 0, 0];
  if (rgbaCtx && css) {
    rgbaCtx.clearRect(0, 0, 1, 1);
    rgbaCtx.fillStyle = 'rgba(0, 0, 0, 0)';
    rgbaCtx.fillStyle = css;
    rgbaCtx.fillRect(0, 0, 1, 1);
    const d = rgbaCtx.getImageData(0, 0, 1, 1).data;
    out = [d[0], d[1], d[2], d[3]];
  }
  rgbaCache.set(css, out);
  return out;
}

const ORBITS_VERT = `
attribute vec2 a_p0;
attribute vec2 a_p1;
attribute vec2 a_corner;
attribute vec2 a_miter;
attribute vec2 a_time;
attribute vec4 a_style;
attribute vec2 a_fade;
uniform vec2 u_res;
uniform float u_now;
uniform float u_lw;
uniform float u_pass;
uniform float u_loopFrac;
uniform float u_loopBack;
uniform float u_glowOnly;
uniform vec4 u_pointer;
varying vec4 v_seg;
varying vec4 v_geom;
varying vec4 v_misc;
varying float v_lw;
void main() {
  float rawHw = a_style.x;
  float loopEligible = rawHw < 0.0 ? 1.0 : 0.0;
  float hw = abs(rawHw);
  float rawKind = a_style.w;
  float caps = floor(rawKind * 0.25);
  float kind = rawKind - caps * 4.0;
  float isGlow = kind > 0.5 && kind < 1.5 ? 1.0 : 0.0;
  float isCircle = kind > 1.5 ? 1.0 : 0.0;
  float colorIdx = a_style.y;
  float alpha = a_style.z;
  if (u_pass > 0.5) {
    if (loopEligible < 0.5 || isCircle > 0.5 || a_time.y <= u_loopFrac - u_loopBack || a_time.x > u_loopFrac) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    float tailT = clamp(1.0 - (u_loopFrac - a_time.y) / u_loopBack, 0.0, 1.0);
    alpha = 0.85 * tailT * tailT;
    hw = 0.7 * u_lw;
    colorIdx = 2.0;
    isGlow = 0.0;
  } else if (u_glowOnly > 0.5) {
    if (isCircle > 0.5 || u_now <= a_time.x) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    alpha = u_pointer.w;
    hw = 0.5 * u_lw;
    colorIdx = 2.0;
    isGlow = 0.0;
  } else if (isCircle < 0.5 && u_now <= a_time.x) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float pad = hw + 1.0 + isGlow * 7.5 * u_lw;
  vec2 pos;
  vec2 p0 = a_p0;
  vec2 p1 = a_p1;
  float fadeMul = 1.0;
  float outCaps = caps;
  if (isCircle > 0.5) {
    pos = a_p0 + a_corner * pad;
    v_geom = vec4(a_corner * pad, hw, 2.0);
  } else {
    float tEnd = u_pass > 0.5 ? u_loopFrac : u_now;
    float dt = a_time.y - a_time.x;
    float f = dt > 0.0 ? clamp((tEnd - a_time.x) / dt, 0.0, 1.0) : 1.0;
    float clipped = tEnd < a_time.y ? 1.0 : 0.0;
    p1 = mix(a_p0, a_p1, f);
    float isStartCap = mod(caps, 2.0);
    float isEndCap = floor(caps * 0.5) > 0.5 || clipped > 0.5 ? 1.0 : 0.0;
    if (u_pass > 0.5 && a_time.x < u_loopFrac - u_loopBack) isStartCap = 1.0;
    vec2 d = p1 - p0;
    float len = length(d);
    vec2 dir = len > 1e-5 ? d / len : vec2(1.0, 0.0);
    vec2 norm = vec2(-dir.y, dir.x);
    float atEnd = a_corner.x;
    float side = a_corner.y;
    if (isGlow > 0.5) {
      float ext = atEnd > 0.5 ? pad : -pad;
      pos = (atEnd > 0.5 ? p1 : p0) + dir * ext + norm * (side * pad);
    } else {
      vec2 miter = atEnd > 0.5 && clipped > 0.5 ? norm : a_miter;
      if (dot(miter, miter) < 1e-5) miter = norm;
      float ext = 0.0;
      if (atEnd < 0.5 && isStartCap > 0.5) ext = -pad;
      if (atEnd > 0.5 && isEndCap > 0.5) ext = pad;
      pos = (atEnd > 0.5 ? p1 : p0) + dir * ext + miter * (side * pad);
    }
    outCaps = isStartCap + isEndCap * 2.0;
    if (u_pass < 0.5 && u_glowOnly < 0.5 && a_fade.y > 0.0) {
      float tm = mix(a_time.x, a_time.y, atEnd * f);
      float u = clamp((tm - a_fade.x) / a_fade.y, 0.0, 1.0);
      fadeMul = (1.0 - u) * (1.0 - u);
    }
    v_geom = vec4(pos, hw, isGlow);
  }
  v_seg = vec4(p0, p1);
  v_misc = vec4(alpha * fadeMul, colorIdx, outCaps, (2.0 * hw) / max(u_lw, 1e-5));
  v_lw = u_lw;
  vec2 ndc = (pos / u_res) * 2.0 - 1.0;
  gl_Position = vec4(ndc.x, -ndc.y, 0.0, 1.0);
}`;

const ORBITS_FRAG = `
precision highp float;
uniform sampler2D u_colors;
uniform float u_texW;
uniform vec2 u_res;
uniform float u_pass;
uniform float u_glowOnly;
uniform vec4 u_pointer;
varying vec4 v_seg;
varying vec4 v_geom;
varying vec4 v_misc;
varying float v_lw;
float halfPlane(float s, float a, float b) {
  vec4 x = max(s + 0.5 * vec4(a + b, a - b, b - a, -a - b), 0.0);
  x *= x;
  return (x.x - x.y - x.z + x.w) / (2.0 * a * b);
}
float cover(float d, float hw, vec2 dir) {
  vec2 n = max(abs(dir), 0.02);
  return halfPlane(hw - d, n.x, n.y) - halfPlane(-hw - d, n.x, n.y);
}
void main() {
  vec2 fragPx = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
  if (u_glowOnly > 0.5 && length(fragPx - u_pointer.xy) > u_pointer.z) discard;
  float hw = v_geom.z;
  float kind = v_geom.w;
  float alpha = v_misc.x;
  float a = 0.0;
  if (kind > 1.5) {
    float d = length(v_geom.xy);
    a = alpha * (1.0 - smoothstep(hw - 0.5, hw + 0.5, d));
  } else {
    vec2 p0 = v_seg.xy;
    vec2 p1 = v_seg.zw;
    vec2 seg = p1 - p0;
    float segLen = length(seg);
    vec2 dir = segLen > 1e-5 ? seg / segLen : vec2(1.0, 0.0);
    vec2 rel = fragPx - p0;
    float proj = dot(rel, dir);
    float perp = abs(dot(rel, vec2(-dir.y, dir.x)));
    float isStartCap = mod(v_misc.z, 2.0);
    float isEndCap = floor(v_misc.z * 0.5);
    if (u_pass > 0.5) {
      float t = clamp(proj, 0.0, segLen);
      float d = length(fragPx - (p0 + dir * t));
      a = alpha * cover(d, hw, dir);
    } else if (kind > 0.5) {
      float tSeg = clamp(proj, 0.0, segLen);
      float dSeg = length(fragPx - (p0 + dir * tSeg));
      bool atOpenEnd = (isStartCap > 0.5 && proj < 0.0) || (isEndCap > 0.5 && proj > segLen);
      float coreMask = 1.0;
      if (isStartCap > 0.5 && proj < 0.0) coreMask = 1.0 - smoothstep(0.0, 1.0, -proj);
      if (isEndCap > 0.5 && proj > segLen) coreMask = min(coreMask, 1.0 - smoothstep(0.0, 1.0, proj - segLen));
      float dCore = atOpenEnd ? perp : dSeg;
      float coreA = alpha * coreMask * cover(dCore, hw, dir);
      float e = max(0.0, (dSeg - hw) / max(v_lw, 1e-5));
      float peak = min(1.0, v_misc.w / 7.5198848);
      float haloEdge = 1.0 - smoothstep(6.0, 7.5, e);
      float glowA = alpha * peak * exp(-(e * e) / 18.0) * haloEdge;
      a = coreA + glowA * (1.0 - coreA);
    } else {
      float tSeg = clamp(proj, 0.0, segLen);
      float dSeg = length(fragPx - (p0 + dir * tSeg));
      bool atOpenEnd = (isStartCap > 0.5 && proj < 0.0) || (isEndCap > 0.5 && proj > segLen);
      float capMask = 1.0;
      if (isStartCap > 0.5 && proj < 0.0) capMask = 1.0 - smoothstep(0.0, 1.0, -proj);
      if (isEndCap > 0.5 && proj > segLen) capMask = min(capMask, 1.0 - smoothstep(0.0, 1.0, proj - segLen));
      float dCore = atOpenEnd ? perp : dSeg;
      a = alpha * capMask * cover(dCore, hw, dir);
    }
  }
  if (a <= 0.001) discard;
  vec4 col = texture2D(u_colors, vec2((v_misc.y + 0.5) / u_texW, 0.5));
  float outA = clamp(col.a * a, 0.0, 1.0);
  gl_FragColor = vec4(col.rgb * outA, outA);
}`;

const BLIT_VERT = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = 0.5 * a_pos + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const BLIT_FRAG = `
precision mediump float;
uniform sampler2D u_tex;
varying vec2 v_uv;
void main() {
  gl_FragColor = texture2D(u_tex, v_uv);
}`;

const STRIDE_FLOATS = 16;

type GLRun = { start: number; count: number; glow: boolean };

type GLState = {
  gl: WebGLRenderingContext | WebGL2RenderingContext;
  maxBlend: number;
  maxTexSize: number;
  program: WebGLProgram;
  staticBuf: WebGLBuffer;
  headBuf: WebGLBuffer;
  tex: WebGLTexture;
  runs: GLRun[];
  glowFbo: WebGLFramebuffer | null;
  glowTex: WebGLTexture | null;
  glowW: number;
  glowH: number;
  blitProgram: WebGLProgram | null;
  blitBuf: WebGLBuffer | null;
  blitTexLoc: WebGLUniformLocation | null;
  blitPosLoc: number;
  staticVerts: number;
  headCapFloats: number;
  texW: number;
  builtFor: string;
  paletteKey: string;
  loc: {
    p0: number;
    p1: number;
    corner: number;
    miter: number;
    time: number;
    style: number;
    fade: number;
    res: WebGLUniformLocation | null;
    now: WebGLUniformLocation | null;
    lw: WebGLUniformLocation | null;
    pass: WebGLUniformLocation | null;
    loopFrac: WebGLUniformLocation | null;
    loopBack: WebGLUniformLocation | null;
    glowOnly: WebGLUniformLocation | null;
    pointer: WebGLUniformLocation | null;
    colors: WebGLUniformLocation | null;
    texW: WebGLUniformLocation | null;
  };
};

function compileShader(gl: WebGLRenderingContext | WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

function writeQuadVert(
  buf: Float32Array,
  off: number,
  p0x: number,
  p0y: number,
  p1x: number,
  p1y: number,
  cx: number,
  cy: number,
  mx: number,
  my: number,
  t0: number,
  t1: number,
  hw: number,
  colorIdx: number,
  alpha: number,
  kind: number,
  fadeStart: number,
  fadeSpan: number,
): number {
  buf[off] = p0x;
  buf[off + 1] = p0y;
  buf[off + 2] = p1x;
  buf[off + 3] = p1y;
  buf[off + 4] = cx;
  buf[off + 5] = cy;
  buf[off + 6] = mx;
  buf[off + 7] = my;
  buf[off + 8] = t0;
  buf[off + 9] = t1;
  buf[off + 10] = hw;
  buf[off + 11] = colorIdx;
  buf[off + 12] = alpha;
  buf[off + 13] = kind;
  buf[off + 14] = fadeStart;
  buf[off + 15] = fadeSpan;
  return off + STRIDE_FLOATS;
}

function pushCircle(buf: Float32Array, off: number, x: number, y: number, r: number, colorIdx: number, alpha: number): number {
  const corners: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
  for (const [cx, cy] of corners) off = writeQuadVert(buf, off, x, y, x, y, cx, cy, 0, 0, 0, 0, r, colorIdx, alpha, 2, 0, 0);
  return off;
}

function pushSeg(
  buf: Float32Array,
  off: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  m0x: number,
  m0y: number,
  m1x: number,
  m1y: number,
  t0: number,
  t1: number,
  hw: number,
  colorIdx: number,
  alpha: number,
  kind: number,
  fadeStart: number,
  fadeSpan: number,
): number {
  const corners: [number, number][] = [[0, -1], [1, -1], [1, 1], [0, -1], [1, 1], [0, 1]];
  for (const [s, side] of corners) {
    off = writeQuadVert(buf, off, x0, y0, x1, y1, s, side, s < 0.5 ? m0x : m1x, s < 0.5 ? m0y : m1y, t0, t1, hw, colorIdx, alpha, kind, fadeStart, fadeSpan);
  }
  return off;
}

export class Orbits {
  readonly el: HTMLElement;
  private trajectories: Trajectory[];
  private cx: number;
  private cy: number;
  private half: number;
  private loop: boolean;
  private base: HTMLCanvasElement;
  private head: HTMLCanvasElement;
  private labels: HTMLElement[];
  private Tmax: number;
  private idx: number[];
  private t0: number | null = null;
  private raf = 0;
  private finished = false;
  private W = 0;
  private H = 0;
  private boxW = 0;
  private boxH = 0;
  private scale = 1;
  private lw = 1;
  private paths: Path[] = [];
  private pathsFor = '';
  private pointer: { x: number; y: number; r: number } | null = null;
  private dots: Dot[] | null;
  private fitted: boolean;
  private fittedFor = '';
  private loaded: boolean;
  private pending = false;
  private headSize: number;
  private givenDuration: number;
  private clockInSeconds: boolean;
  private stagger: number;
  private everyHead: boolean;
  private inks: string[] = [];
  private ghosted: { base: HTMLCanvasElement; head: HTMLCanvasElement; trail: HTMLCanvasElement | null; above: HTMLCanvasElement | null; c: Colors; inks: string[] } | null = null;
  private lead = 0;
  private cached = 0;
  private doneAbove = 0;
  private upTo: number[] = [];
  private bands: (Uint32Array | null)[] = [];
  private trail: HTMLCanvasElement | null = null;
  private above: HTMLCanvasElement | null = null;
  private glState: GLState | null = null;
  private headData: Float32Array = new Float32Array(0);
  private headDirty: [number, number, number, number] | null = null;
  private cachedColors: Colors | null = null;
  private cachedColorsMode = '';
  private cachedColorsEpoch = -1;
  private cachedInksMode = '';
  private cachedInksEpoch = -1;
  private paletteVer = 0;
  readonly ready: Promise<void>;
  fileTrajectories: TrajectoryData[] | null = null;

  private static drop(canvas: HTMLCanvasElement | null): null {
    if (canvas) { canvas.width = 0; canvas.height = 0; }
    return null;
  }

  static of(el: HTMLElement): Orbits | undefined {
    return CACHE.get(el);
  }

  static reduced(): boolean {
    if (typeof window === 'undefined') return true;
    const q = location.search;
    return matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.hasAttribute('data-still') || /[?&]still\b/.test(q) || /print-pdf/.test(q);
  }

  constructor(el: HTMLElement) {
    this.el = el;
    const path = fileOf(el), file = path !== null;
    this.trajectories = file ? [] : builtIn(el.dataset.backdrop ?? '');
    this.dots = file ? [] : null;
    this.loaded = !file;
    this.fitted = file && el.dataset.half === undefined;
    this.headSize = HEADS[el.dataset.heads ?? 'full'] ?? HEADS.full;
    this.everyHead = el.dataset.heads !== undefined;
    const given = Number(el.dataset.duration);
    this.givenDuration = given > 0 ? given : 0;
    this.clockInSeconds = file && el.dataset.trajectories === undefined;
    this.stagger = Math.max(0, Number(el.dataset.stagger) || 0);
    this.cx = +(el.dataset.cx ?? 0);
    this.cy = +(el.dataset.cy ?? 0);
    this.half = +(el.dataset.half ?? 0.5);
    this.loop = el.hasAttribute('data-loop');
    for (const old of el.querySelectorAll(':scope > canvas.orbits-base, :scope > canvas.orbits-head')) old.remove();
    this.base = document.createElement('canvas');
    this.head = document.createElement('canvas');
    this.base.className = 'orbits-base';
    this.head.className = 'orbits-head';
    for (const c of [this.base, this.head]) c.setAttribute('aria-hidden', 'true');
    el.prepend(this.head);
    el.prepend(this.base);
    this.labels = [...el.querySelectorAll<HTMLElement>('.label')];
    typesetLabels(this.labels);
    this.Tmax = Math.max(...this.trajectories.map((s) => s.T));
    this.idx = this.trajectories.map(() => 0);
    this.order();
    CACHE.set(el, this);
    this.fit();
    this.ready = file
      ? Promise.all([trajectoriesFor(el), load(path ?? '')]).then(([{ trajectories, dots }, f]) => {
          this.fileTrajectories = f?.families ?? null;
          this.install(trajectories, dots);
        })
      : Promise.resolve();
  }

  private install(trajectories: Trajectory[], dots: Dot[]): void {
    this.trajectories = trajectories;
    this.dots = dots;
    this.Tmax = Math.max(...trajectories.map((s) => s.T));
    this.idx = trajectories.map(() => 0);
    this.order();
    this.loaded = true;
    this.fittedFor = '';
    this.pathsFor = '';
    this.W = 0;
    this.cachedColors = null;
    this.cachedInksEpoch = -1;
    if (this.glState) this.glState.builtFor = '';
    this.fit();
    if (this.pending) {
      this.pending = false;
      this.start();
    }
  }

  private order(): void {
    const pooled = (s: Trajectory) => !s.glow && alphaOf(s) <= 0.5 && widthOf(s) <= 1;
    const seconds = (i: number, t: number) => (t / this.Tmax) * this.duration + i * this.stagger;
    let lead = 0;
    while (lead < this.trajectories.length && !pooled(this.trajectories[lead])) lead++;
    const ends = new Map<string, number>();
    let k = lead;
    for (; k < this.trajectories.length; k++) {
      const s = this.trajectories[k], color = colorOf(s), begin = seconds(k, s.times[0]);
      if (!pooled(s)) break;
      ends.set(color, Math.max(ends.get(color) ?? -Infinity, seconds(k, s.times[s.times.length - 1])));
    }
    if (k === lead) lead = k = 0;
    this.lead = lead;
    this.cached = k;
    this.doneAbove = k;
    this.upTo = this.trajectories.map(() => 0);
    this.bands = this.trajectories.map(bandsOf);
    this.trail = Orbits.drop(this.trail);
    this.above = Orbits.drop(this.above);
  }

  private lastKept(i: number, j: number): number {
    const keep = this.paths[i].keep;
    let lo = 0, hi = keep.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (keep[mid] <= j) lo = mid;
      else hi = mid - 1;
    }
    return keep[lo];
  }

  get duration(): number {
    return this.givenDuration || (this.clockInSeconds && this.loaded && this.Tmax > 0 ? this.Tmax : DURATION);
  }

  get view(): { cx: number; cy: number; half: number } {
    return { cx: this.cx, cy: this.cy, half: this.half };
  }

  get fitsItself(): boolean {
    return fileOf(this.el) !== null;
  }

  get fittedToDrawing(): boolean {
    return this.fitted;
  }

  setWindow(view: { cx: number; cy: number; half: number } | null): void {
    if (view) {
      this.fitted = false;
      ({ cx: this.cx, cy: this.cy, half: this.half } = view);
    } else {
      this.fitted = fileOf(this.el) !== null;
      this.fittedFor = '';
    }
    this.fit();
  }

  get extent(): { x0: number; x1: number; y0: number; y1: number } | null {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const { pts } of this.trajectories) {
      for (let i = 0; i + 1 < pts.length; i += 2) {
        if (pts[i] < x0) x0 = pts[i];
        if (pts[i] > x1) x1 = pts[i];
        if (pts[i + 1] < y0) y0 = pts[i + 1];
        if (pts[i + 1] > y1) y1 = pts[i + 1];
      }
    }
    return x0 <= x1 ? { x0, x1, y0, y1 } : null;
  }

  get done(): boolean {
    return this.finished || this.loop;
  }

  get tracing(): boolean {
    return this.raf !== 0;
  }

  get canvases(): HTMLCanvasElement[] {
    return [this.base, this.head];
  }

  ghost(into: HTMLElement, origin: { left: number; top: number }): void {
    this.unghost();
    if (!this.W) return;
    const r = this.el.getBoundingClientRect();
    const c = this.colors();
    const inks = [...this.inks];
    if (this.glState) {
      const base = document.createElement('canvas');
      base.width = this.W;
      base.height = this.H;
      Object.assign(base.style, { position: 'absolute', left: `${r.left - origin.left}px`, top: `${r.top - origin.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      this.renderGL(performance.now(), c);
      base.getContext('2d')?.drawImage(this.base, 0, 0);
      into.append(base);
      const dummyHead = document.createElement('canvas');
      this.ghosted = { base, head: dummyHead, trail: null, above: null, c, inks };
      return;
    }
    const [base, head] = this.canvases.map((from) => {
      const to = document.createElement('canvas');
      to.width = this.W;
      to.height = this.H;
      Object.assign(to.style, { position: 'absolute', left: `${r.left - origin.left}px`, top: `${r.top - origin.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      to.getContext('2d')?.drawImage(from, 0, 0);
      into.append(to);
      return to;
    });
    const copy = (src: HTMLCanvasElement | null) => {
      if (!src) return null;
      const to = document.createElement('canvas');
      to.width = this.W;
      to.height = this.H;
      to.getContext('2d')?.drawImage(src, 0, 0);
      return to;
    };
    this.ghosted = { base, head, trail: copy(this.trail), above: copy(this.above), c, inks };
  }

  unghost(): void {
    if (!this.ghosted) return;
    this.ghosted.base.remove();
    this.ghosted.head.remove();
    Orbits.drop(this.ghosted.base);
    Orbits.drop(this.ghosted.head);
    Orbits.drop(this.ghosted.trail);
    Orbits.drop(this.ghosted.above);
    this.ghosted = null;
  }

  private colors(): Colors {
    const mode = this.el.ownerDocument.documentElement.dataset.theme ?? '';
    if (this.cachedColors && this.cachedColorsMode === mode && this.cachedColorsEpoch === themeEpoch) return this.cachedColors;
    const cs = getComputedStyle(this.el);
    this.cachedColors = {
      stroke: cs.getPropertyValue('--stroke').trim(),
      body: cs.getPropertyValue('--body').trim(),
      accent: cs.getPropertyValue('--accent').trim(),
      violet: cs.getPropertyValue('--violet').trim(),
      text: cs.getPropertyValue('--text').trim(),
      light: mode === 'light',
    };
    this.cachedColorsMode = mode;
    this.cachedColorsEpoch = themeEpoch;
    this.paletteVer++;
    return this.cachedColors;
  }

  private resolveInks(c: Colors, ctx?: CanvasRenderingContext2D | null): void {
    const mode = this.el.ownerDocument.documentElement.dataset.theme ?? '';
    if (this.cachedInksMode === mode && this.cachedInksEpoch === themeEpoch) return;
    this.cachedInksMode = mode;
    this.cachedInksEpoch = themeEpoch;
    this.paletteVer++;
    if (!this.trajectories.some((s) => s.ink)) { this.inks = []; return; }
    const cs = getComputedStyle(this.el);
    const scratch = ctx ?? (rgbaCanvas ? rgbaCtx : (rgbaCanvas = document.createElement('canvas'), rgbaCanvas.width = 1, rgbaCanvas.height = 1, rgbaCtx = rgbaCanvas.getContext('2d', { willReadFrequently: true })));
    const color = (name: string) => {
      const value = cs.getPropertyValue(name).trim();
      if (!value) return '';
      if (!scratch) return value;
      scratch.fillStyle = '#000000';
      scratch.fillStyle = value;
      return String(scratch.fillStyle);
    };
    const palette = Array.from({ length: PALETTE }, (_, i) => color(`--trajectory-${i + 1}`));
    const bg = color('--bg') || undefined;
    this.inks = this.trajectories.map((s) => {
      if (!s.ink) return '';
      if (s.ink.map) return colormapColor(s.ink.map, s.ink.at, bg);
      const k = (2 * s.ink.pair) % PALETTE;
      return (s.ink.shade ? shadeOf(palette[k], s.ink.at, bg) : mix(palette[k], palette[k + 1], s.ink.at)) ?? c.stroke;
    });
  }

  private paint(ctx: CanvasRenderingContext2D, c: Colors): void {
    this.resolveInks(c, ctx);
  }

  private X(x: number): number {
    return (x - this.cx) * this.scale + this.W / 2;
  }

  private Y(y: number): number {
    return -(y - this.cy) * this.scale + this.H / 2;
  }

  fit(): void {
    const r = this.el.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    const w = this.el.offsetWidth, h = this.el.offsetHeight;
    if (r.width === 0 || r.height === 0 || w === 0 || h === 0) return;
    this.unghost();
    const targetW = Math.max(1, Math.round(r.width * dpr));
    const targetH = Math.max(1, Math.round(r.height * dpr));
    if (
      this.W > 0 &&
      w === this.boxW &&
      h === this.boxH &&
      this.pathsFor === [this.W, this.H, this.cx, this.cy, this.half].join() &&
      targetW <= this.W * 1.35 &&
      targetW >= this.W * 0.5 &&
      targetH <= this.H * 1.35 &&
      targetH >= this.H * 0.5
    ) {
      return;
    }
    this.boxW = w;
    this.boxH = h;
    if (this.fitted && this.trajectories.length) {
      const section = this.el.closest('section');
      const box = { left: this.el.offsetLeft, top: this.el.offsetTop, width: w, height: h };
      const slide = { width: section?.offsetWidth || w, height: section?.offsetHeight || h };
      const key = [box.left, box.top, w, h, slide.width, slide.height].join();
      if (key !== this.fittedFor) {
        const view = fitView(this.trajectories, box, slide);
        if (view) ({ cx: this.cx, cy: this.cy, half: this.half } = view);
        this.fittedFor = key;
      }
    }
    this.W = Math.max(1, Math.round(r.width * dpr));
    this.H = Math.max(1, Math.round(r.height * dpr));
    this.base.width = this.W;
    this.base.height = this.H;
    if (this.glState) {
      this.head.width = 0;
      this.head.height = 0;
      this.head.style.display = 'none';
    } else {
      this.head.width = this.W;
      this.head.height = this.H;
      this.headDirty = null;
    }
    this.cachedColors = null;
    this.cachedInksEpoch = -1;
    this.scale = this.H / 2 / this.half;
    this.lw = Math.max(1, 0.7 * dpr * (r.height / h));
    const key = [this.W, this.H, this.cx, this.cy, this.half].join();
    if (key !== this.pathsFor) {
      this.paths = this.trajectories.map((s) => {
        const n = s.times.length, out = new Float32Array(2 * n);
        for (let i = 0; i < n; i++) { out[2 * i] = this.X(s.pts[2 * i]); out[2 * i + 1] = this.Y(s.pts[2 * i + 1]); }
        return pathOf(out);
      });
      this.pathsFor = key;
      this.upTo = this.upTo.map((j, i) => this.lastKept(i, j));
    }
    const k = h / 2 / this.half;
    for (const lab of this.labels) {
      const point = labelPoint(lab.dataset.at);
      if (!point) continue;
      const [x, y] = point;
      lab.style.left = `${w / 2 + (x - this.cx) * k + (+(lab.dataset.dx ?? 0) || 0)}px`;
      lab.style.top = `${h / 2 - (y - this.cy) * k + (+(lab.dataset.dy ?? 0) || 0)}px`;
    }
    this.pointer = null;
    if (this.glState) this.buildGLBuffers();
    this.redraw();
  }

  private bodies(ctx: CanvasRenderingContext2D, c: Colors): void {
    const shown = (name: string) => this.labels.some((l) => l.dataset.at === name);
    ctx.fillStyle = c.body;
    if (this.dots) {
      for (const d of this.dots) {
        const X = this.X(d.x), Y = this.Y(d.y);
        if (X < -10 || X > this.W + 10 || Y < -10 || Y > this.H + 10) continue;
        ctx.beginPath(); ctx.arc(X, Y, (2.2 + 2.8 * Math.cbrt(d.mass ?? 0.1)) * this.lw, 0, 2 * Math.PI); ctx.fill();
      }
      return;
    }
    for (const name of ['moon', 'earth'] as const) {
      if (name === 'earth' && !shown(name)) continue;
      const [x, y] = POINTS[name]();
      const X = this.X(x), Y = this.Y(y);
      if (X < -10 || X > this.W + 10 || Y < -10 || Y > this.H + 10) continue;
      ctx.beginPath(); ctx.arc(X, Y, (name === 'moon' ? 2.6 : 5) * this.lw, 0, 2 * Math.PI); ctx.fill();
    }
    for (const name of ['L1', 'L2'] as const) {
      if (!shown(name)) continue;
      const [x, y] = POINTS[name]();
      ctx.beginPath(); ctx.arc(this.X(x), this.Y(y), 1.6 * this.lw, 0, 2 * Math.PI); ctx.fill();
    }
  }

  private pen(ctx: CanvasRenderingContext2D, c: Colors, i: number, inks = this.inks): void {
    const s = this.trajectories[i], tone = s.tone;
    ctx.strokeStyle = s.color ? (typeof s.color === 'string' ? s.color : s.color[c.light ? 1 : 0]) : s.ink ? inks[i] : tone === 'orange' || tone === 'hero' ? c.accent : tone === 'violet' ? c.violet : tone === 'text' || tone === 'line' ? c.text : c.stroke;
    ctx.globalAlpha = alphaOf(s);
    ctx.lineWidth = widthOf(s) * this.lw;
    ctx.lineJoin = 'round';
  }

  private strokeGlow(ctx: CanvasRenderingContext2D, outline: Path2D, w: number, alpha: number): void {
    if (!(w > 0)) return;
    const peak = Math.min(1, w / (GLOW_SIGMA * Math.sqrt(2 * Math.PI)));
    let cum = 0;
    ctx.lineCap = 'round';
    for (let k = GLOW_RADII.length - 1; k >= 0; k--) {
      const mid = ((k > 0 ? GLOW_RADII[k - 1] : 0) + GLOW_RADII[k]) / 2;
      const want = alpha * peak * Math.exp(-(mid * mid) / (2 * GLOW_SIGMA * GLOW_SIGMA));
      const step = cum < 1 ? (want - cum) / (1 - cum) : 0;
      if (step > 0.002) {
        ctx.globalAlpha = step;
        ctx.lineWidth = (w + 2 * GLOW_RADII[k]) * this.lw;
        ctx.stroke(outline);
        cum = 1 - (1 - cum) * (1 - step);
      }
    }
    ctx.globalAlpha = alpha;
    ctx.lineWidth = w * this.lw;
    ctx.lineCap = 'butt';
    ctx.stroke(outline);
  }

  private stroke(ctx: CanvasRenderingContext2D, i: number, j: number, f: number, from = 0): void {
    const s = this.trajectories[i], path = this.paths[i], ends = this.bands[i];
    const part = (a: number, b: number, g: number) => {
      if (b < from || (b === from && !(g > 0))) return;
      if (s.glow) {
        const outline = new Path2D();
        trace(outline, path, b, g, Math.max(a, from));
        this.strokeGlow(ctx, outline, widthOf(s), ctx.globalAlpha);
        return;
      }
      ctx.beginPath();
      trace(ctx, path, b, g, Math.max(a, from));
      ctx.stroke();
    };
    let a = ends ? Math.min(ends[0], j) : j;
    if (!ends || a === j) return part(0, j, f);
    if (a > 0) part(0, a, 0);
    const base = ctx.globalAlpha;
    for (let b = 0; b < FADE_BANDS && a < j; b++) {
      const c = b === FADE_BANDS - 1 ? j : Math.min(ends[b + 1], j);
      if (c > a) {
        ctx.globalAlpha = base * (1 - (b + 0.5) / FADE_BANDS) ** 2;
        part(a, c, c === j ? f : 0);
      }
      a = c;
    }
    ctx.globalAlpha = base;
  }

  private drawn(i: number): number {
    return this.done ? this.trajectories[i].times.length - 1 : this.idx[i];
  }

  private get midTrace(): boolean {
    return !this.loop && this.t0 !== null && !this.finished;
  }

  private fraction(i: number, j: number, tau: number): number {
    const t = this.trajectories[i].times, dt = t[j + 1] - t[j];
    return dt > 0 ? Math.min(1, Math.max(0, (tau - t[j]) / dt)) : 1;
  }

  redraw(): void {
    if (!this.W) return;
    const c = this.colors(), now = performance.now();
    if (this.glState) {
      this.renderGL(now, c);
      if (this.ghosted) this.renderGhostGL(now);
      return;
    }
    const ctx = this.base.getContext('2d');
    if (!ctx) return;
    this.paint(ctx, c);
    this.trail = Orbits.drop(this.trail);
    this.above = Orbits.drop(this.above);
    this.above = this.midTrace ? this.paintAbove(null, c, this.inks, this.cached, this.doneAbove) : null;
    this.draw(ctx, c, now, this.inks, this.midTrace ? this.trailOf(c) : null, this.above);
    this.paintHead(now, c);
  }

  private draw(ctx: CanvasRenderingContext2D, c: Colors, now: number, inks = this.inks, trail: HTMLCanvasElement | null = null, above: HTMLCanvasElement | null = null): void {
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, this.W, this.H);
    const under = !!trail && !this.lead;
    if (under) ctx.drawImage(trail, 0, 0);
    else this.bodies(ctx, c);
    const tracing = this.midTrace;
    const paint = (i: number, from: number) => {
      const s = this.trajectories[i], n = s.times.length, j = this.drawn(i);
      if (from > 0 && from >= n - 1) return;
      if (j < n - 1) {
        const tau = this.clock(i, now);
        if (!tracing || !(tau > s.times[0])) return;
        this.pen(ctx, c, i, inks);
        this.stroke(ctx, i, j, this.fraction(i, j, tau), from);
        return;
      }
      this.pen(ctx, c, i, inks);
      this.stroke(ctx, i, n - 1, 0, from);
    };
    for (let i = 0; i < this.lead; i++) paint(i, 0);
    if (trail && !under) {
      ctx.globalAlpha = 1;
      ctx.drawImage(trail, 0, 0);
    }
    for (let i = this.lead; i < this.cached; i++) paint(i, trail ? this.upTo[i] : 0);
    if (above) {
      ctx.globalAlpha = 1;
      ctx.drawImage(above, 0, 0);
    }
    for (let i = above ? this.doneAbove : this.cached; i < this.trajectories.length; i++) paint(i, 0);
    ctx.globalAlpha = 1;
  }

  private trailOf(c: Colors): HTMLCanvasElement | null {
    if (this.cached <= this.lead) return null;
    if (!this.trail) {
      const trail = document.createElement('canvas');
      trail.width = this.W;
      trail.height = this.H;
      const ctx = trail.getContext('2d');
      if (!ctx) return Orbits.drop(trail);
      if (!this.lead) this.bodies(ctx, c);
      for (let i = this.lead; i < this.cached; i++) {
        if (!this.upTo[i]) continue;
        this.pen(ctx, c, i);
        this.stroke(ctx, i, this.upTo[i], 0);
      }
      ctx.globalAlpha = 1;
      this.trail = trail;
    }
    return this.trail;
  }

  private paintAbove(canvas: HTMLCanvasElement | null, c: Colors, inks: string[], from: number, to: number): HTMLCanvasElement | null {
    if (to <= this.cached) return null;
    const out = canvas ?? document.createElement('canvas');
    if (!canvas) {
      out.width = this.W;
      out.height = this.H;
    }
    const ctx = out.getContext('2d');
    if (!ctx) return canvas ? canvas : Orbits.drop(out);
    for (let i = canvas ? from : this.cached; i < to; i++) {
      this.pen(ctx, c, i, inks);
      this.stroke(ctx, i, this.trajectories[i].times.length - 1, 0);
    }
    ctx.globalAlpha = 1;
    return out;
  }

  private extend(c: Colors): void {
    const ghost = this.ghosted;
    const ctx = this.trailOf(c)?.getContext('2d'), gtx = ghost?.trail?.getContext('2d');
    if (ctx) {
      for (let i = this.lead; i < this.cached; i++) {
        const to = this.lastKept(i, this.idx[i]), from = this.upTo[i];
        if (to <= from) continue;
        this.pen(ctx, c, i);
        this.stroke(ctx, i, to, 0, from);
        if (ghost && gtx) {
          this.pen(gtx, ghost.c, i, ghost.inks);
          this.stroke(gtx, i, to, 0, from);
        }
        this.upTo[i] = to;
      }
      for (const t of [ctx, gtx]) if (t) t.globalAlpha = 1;
    }
    let next = this.doneAbove;
    while (next < this.trajectories.length && this.idx[next] >= this.trajectories[next].times.length - 1) next++;
    if (next <= this.doneAbove) return;
    const from = this.doneAbove;
    this.doneAbove = next;
    this.above = this.paintAbove(this.above, c, this.inks, from, next);
    if (ghost) ghost.above = this.paintAbove(ghost.above, ghost.c, ghost.inks, from, next);
  }

  private enterGL(): boolean {
    if (this.loop) return false;
    if (this.glState) return true;
    if (!this.W || !this.H) return false;
    if (activeGL && activeGL !== this) activeGL.exitGL(true);
    const glCanvas = document.createElement('canvas');
    glCanvas.className = 'orbits-base';
    glCanvas.setAttribute('aria-hidden', 'true');
    glCanvas.width = this.W;
    glCanvas.height = this.H;
    const attrs: WebGLContextAttributes = { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true };
    const gl2 = glCanvas.getContext('webgl2', attrs);
    const gl: WebGLRenderingContext | WebGL2RenderingContext | null = gl2 ?? glCanvas.getContext('webgl', attrs);
    if (!gl) return false;
    const maxBlend = gl2 ? gl2.MAX : gl.getExtension('EXT_blend_minmax')?.MAX_EXT ?? null;
    if (maxBlend === null) {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return false;
    }
    const maxTexSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 0;
    if (this.W > maxTexSize || this.H > maxTexSize) {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return false;
    }
    const vs = compileShader(gl, gl.VERTEX_SHADER, ORBITS_VERT);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, ORBITS_FRAG);
    const program = gl.createProgram();
    if (!vs || !fs || !program) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      if (program) gl.deleteProgram(program);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return false;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return false;
    }
    const staticBuf = gl.createBuffer(), headBuf = gl.createBuffer(), tex = gl.createTexture();
    if (!staticBuf || !headBuf || !tex) {
      if (staticBuf) gl.deleteBuffer(staticBuf);
      if (headBuf) gl.deleteBuffer(headBuf);
      if (tex) gl.deleteTexture(tex);
      gl.deleteProgram(program);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return false;
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const state: GLState = {
      gl,
      maxBlend,
      maxTexSize,
      program,
      staticBuf,
      headBuf,
      tex,
      runs: [],
      glowFbo: null,
      glowTex: null,
      glowW: 0,
      glowH: 0,
      blitProgram: null,
      blitBuf: null,
      blitTexLoc: null,
      blitPosLoc: -1,
      staticVerts: 0,
      headCapFloats: 0,
      texW: 1,
      builtFor: '',
      paletteKey: '',
      loc: {
        p0: gl.getAttribLocation(program, 'a_p0'),
        p1: gl.getAttribLocation(program, 'a_p1'),
        corner: gl.getAttribLocation(program, 'a_corner'),
        miter: gl.getAttribLocation(program, 'a_miter'),
        time: gl.getAttribLocation(program, 'a_time'),
        style: gl.getAttribLocation(program, 'a_style'),
        fade: gl.getAttribLocation(program, 'a_fade'),
        res: gl.getUniformLocation(program, 'u_res'),
        now: gl.getUniformLocation(program, 'u_now'),
        lw: gl.getUniformLocation(program, 'u_lw'),
        pass: gl.getUniformLocation(program, 'u_pass'),
        loopFrac: gl.getUniformLocation(program, 'u_loopFrac'),
        loopBack: gl.getUniformLocation(program, 'u_loopBack'),
        glowOnly: gl.getUniformLocation(program, 'u_glowOnly'),
        pointer: gl.getUniformLocation(program, 'u_pointer'),
        colors: gl.getUniformLocation(program, 'u_colors'),
        texW: gl.getUniformLocation(program, 'u_texW'),
      },
    };
    this.trail = Orbits.drop(this.trail);
    this.above = Orbits.drop(this.above);
    this.base.replaceWith(glCanvas);
    this.base = glCanvas;
    this.head.style.display = 'none';
    this.head.width = 0;
    this.head.height = 0;
    this.headDirty = null;
    this.glState = state;
    activeGL = this;
    glCanvas.addEventListener('webglcontextlost', (ev) => {
      ev.preventDefault();
      if (this.glState === state) this.exitGL(true);
    }, { once: true });
    this.buildGLBuffers();
    return true;
  }

  private exitGL(repaint: boolean): void {
    const st = this.glState;
    if (!st) return;
    this.glState = null;
    if (activeGL === this) activeGL = null;
    const glCanvas = this.base;
    const next = document.createElement('canvas');
    next.className = 'orbits-base';
    next.setAttribute('aria-hidden', 'true');
    if (this.W && this.H) {
      next.width = this.W;
      next.height = this.H;
    }
    if (st.glowFbo) st.gl.deleteFramebuffer(st.glowFbo);
    if (st.glowTex) st.gl.deleteTexture(st.glowTex);
    if (st.blitBuf) st.gl.deleteBuffer(st.blitBuf);
    if (st.blitProgram) st.gl.deleteProgram(st.blitProgram);
    st.gl.deleteBuffer(st.staticBuf);
    st.gl.deleteBuffer(st.headBuf);
    st.gl.deleteTexture(st.tex);
    st.gl.deleteProgram(st.program);
    st.gl.getExtension('WEBGL_lose_context')?.loseContext();
    glCanvas.width = 0;
    glCanvas.height = 0;
    glCanvas.replaceWith(next);
    this.base = next;
    this.head.style.display = '';
    if (this.W && this.H) {
      this.head.width = this.W;
      this.head.height = this.H;
    }
    this.headDirty = null;
    if (repaint && this.W && this.H) this.redraw();
  }

  private buildGLBuffers(): void {
    const st = this.glState;
    if (!st || !this.W || !this.H) return;
    const key = `${this.W},${this.H},${this.cx},${this.cy},${this.half},${this.lw},${this.loop},${this.stagger},${this.duration},${this.trajectories.length},${this.dots?.length ?? -1}`;
    if (st.builtFor === key) return;
    st.builtFor = key;
    st.paletteKey = '';
    let bodyCount = 0;
    if (this.dots) {
      for (const d of this.dots) {
        const X = this.X(d.x), Y = this.Y(d.y);
        if (X >= -10 && X <= this.W + 10 && Y >= -10 && Y <= this.H + 10) bodyCount++;
      }
    } else {
      const shown = (name: string) => this.labels.some((l) => l.dataset.at === name);
      for (const name of ['moon', 'earth'] as const) {
        if (name === 'earth' && !shown(name)) continue;
        const [x, y] = POINTS[name]();
        const X = this.X(x), Y = this.Y(y);
        if (X >= -10 && X <= this.W + 10 && Y >= -10 && Y <= this.H + 10) bodyCount++;
      }
      for (const name of ['L1', 'L2'] as const) if (shown(name)) bodyCount++;
    }
    let segCount = 0;
    for (let i = 0; i < this.trajectories.length; i++) segCount += Math.max(0, (this.paths[i]?.keep.length ?? 0) - 1);
    const totalVerts = 6 * (bodyCount + segCount);
    const data = new Float32Array(totalVerts * STRIDE_FLOATS);
    let off = 0;
    if (this.dots) {
      for (const d of this.dots) {
        const X = this.X(d.x), Y = this.Y(d.y);
        if (X < -10 || X > this.W + 10 || Y < -10 || Y > this.H + 10) continue;
        off = pushCircle(data, off, X, Y, (2.2 + 2.8 * Math.cbrt(d.mass ?? 0.1)) * this.lw, 1, 1);
      }
    } else {
      const shown = (name: string) => this.labels.some((l) => l.dataset.at === name);
      for (const name of ['moon', 'earth'] as const) {
        if (name === 'earth' && !shown(name)) continue;
        const [x, y] = POINTS[name]();
        const X = this.X(x), Y = this.Y(y);
        if (X < -10 || X > this.W + 10 || Y < -10 || Y > this.H + 10) continue;
        off = pushCircle(data, off, X, Y, (name === 'moon' ? 2.6 : 5) * this.lw, 1, 1);
      }
      for (const name of ['L1', 'L2'] as const) {
        if (!shown(name)) continue;
        const [x, y] = POINTS[name]();
        off = pushCircle(data, off, this.X(x), this.Y(y), 1.6 * this.lw, 1, 1);
      }
    }
    const runs: GLRun[] = [];
    const bodyVerts = off / STRIDE_FLOATS;
    if (bodyVerts > 0) runs.push({ start: 0, count: bodyVerts, glow: false });
    const loopCount = this.dots === null ? Math.min(1, this.trajectories.length) : this.trajectories.length;
    const dur = this.duration, tmax = this.Tmax || 1, stag = this.stagger;
    for (let i = 0; i < this.trajectories.length; i++) {
      const s = this.trajectories[i], path = this.paths[i];
      if (!path || path.keep.length < 2) continue;
      const keep = path.keep, p = path.px, m = keep.length, segs = m - 1;
      const nx = new Float32Array(segs), ny = new Float32Array(segs);
      for (let k = 0; k < segs; k++) {
        const a = keep[k], b = keep[k + 1];
        const dx = p[2 * b] - p[2 * a], dy = p[2 * b + 1] - p[2 * a + 1];
        const l = Math.hypot(dx, dy) || 1;
        nx[k] = -dy / l;
        ny[k] = dx / l;
      }
      const mx = new Float32Array(m), my = new Float32Array(m);
      mx[0] = nx[0];
      my[0] = ny[0];
      mx[m - 1] = nx[segs - 1];
      my[m - 1] = ny[segs - 1];
      for (let k = 1; k < m - 1; k++) {
        const sx = nx[k - 1] + nx[k], sy = ny[k - 1] + ny[k];
        const sl = Math.hypot(sx, sy);
        if (sl < 1e-4) {
          mx[k] = nx[k];
          my[k] = ny[k];
        } else {
          const ux = sx / sl, uy = sy / sl, d = ux * nx[k] + uy * ny[k];
          if (d < 0.67) {
            mx[k] = 0;
            my[k] = 0;
          } else {
            mx[k] = ux / d;
            my[k] = uy / d;
          }
        }
      }
      const segStart = off / STRIDE_FLOATS;
      const baseHw = 0.5 * widthOf(s) * this.lw;
      const hw = this.loop && i < loopCount ? -baseHw : baseHw;
      const alpha = alphaOf(s);
      const baseKind = s.glow ? 1 : 0;
      const colorIdx = 5 + i;
      const fadeAt = s.times[0] + (s.fade ?? Infinity);
      const fadeSpanRaw = s.T - fadeAt;
      const fadeStart = !this.loop && fadeSpanRaw > 0 ? (fadeAt / tmax) * dur + i * stag : 1e9;
      const fadeSpan = !this.loop && fadeSpanRaw > 0 ? (fadeSpanRaw / tmax) * dur : 0;
      for (let k = 0; k < segs; k++) {
        const a = keep[k], b = keep[k + 1];
        const t0 = this.loop ? s.times[a] / (s.T || 1) : (s.times[a] / tmax) * dur + i * stag;
        const t1 = this.loop ? s.times[b] / (s.T || 1) : (s.times[b] / tmax) * dur + i * stag;
        const caps = (k === 0 ? 1 : 0) + (k === segs - 1 ? 2 : 0);
        const m0x = mx[k] || nx[k], m0y = my[k] || ny[k];
        const m1x = mx[k + 1] || nx[k], m1y = my[k + 1] || ny[k];
        off = pushSeg(data, off, p[2 * a], p[2 * a + 1], p[2 * b], p[2 * b + 1], m0x, m0y, m1x, m1y, t0, t1, hw, colorIdx, alpha, baseKind + caps * 4, fadeStart, fadeSpan);
      }
      const segVerts = off / STRIDE_FLOATS - segStart;
      if (segVerts > 0) {
        const prev = runs[runs.length - 1];
        if (!s.glow && prev && !prev.glow) prev.count += segVerts;
        else runs.push({ start: segStart, count: segVerts, glow: !!s.glow });
      }
    }
    st.runs = runs;
    st.staticVerts = off / STRIDE_FLOATS;
    const gl = st.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, st.staticBuf);
    gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, off), gl.STATIC_DRAW);
  }

  private uploadPalette(st: GLState, c: Colors, inks: string[], key: string): void {
    if (st.paletteKey === key) return;
    st.paletteKey = key;
    const texW = Math.max(8, 5 + this.trajectories.length);
    const bytes = new Uint8Array(texW * 4);
    const put = (slot: number, css: string) => {
      const rgba = cssRgba(css);
      bytes[slot * 4] = rgba[0];
      bytes[slot * 4 + 1] = rgba[1];
      bytes[slot * 4 + 2] = rgba[2];
      bytes[slot * 4 + 3] = rgba[3];
    };
    put(0, c.stroke);
    put(1, c.body);
    put(2, c.accent);
    put(3, c.violet);
    put(4, c.text);
    for (let i = 0; i < this.trajectories.length; i++) {
      const s = this.trajectories[i], tone = s.tone;
      const css = s.color ? (typeof s.color === 'string' ? s.color : s.color[c.light ? 1 : 0]) : s.ink ? (inks[i] || c.stroke) : tone === 'orange' || tone === 'hero' ? c.accent : tone === 'violet' ? c.violet : tone === 'text' || tone === 'line' ? c.text : c.stroke;
      put(5 + i, css);
    }
    st.texW = texW;
    const gl = st.gl;
    gl.bindTexture(gl.TEXTURE_2D, st.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, texW, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
  }

  private bindAttribs(gl: WebGLRenderingContext | WebGL2RenderingContext, loc: GLState['loc']): void {
    const stride = STRIDE_FLOATS * 4;
    gl.enableVertexAttribArray(loc.p0);
    gl.vertexAttribPointer(loc.p0, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(loc.p1);
    gl.vertexAttribPointer(loc.p1, 2, gl.FLOAT, false, stride, 8);
    gl.enableVertexAttribArray(loc.corner);
    gl.vertexAttribPointer(loc.corner, 2, gl.FLOAT, false, stride, 16);
    gl.enableVertexAttribArray(loc.miter);
    gl.vertexAttribPointer(loc.miter, 2, gl.FLOAT, false, stride, 24);
    gl.enableVertexAttribArray(loc.time);
    gl.vertexAttribPointer(loc.time, 2, gl.FLOAT, false, stride, 32);
    gl.enableVertexAttribArray(loc.style);
    gl.vertexAttribPointer(loc.style, 4, gl.FLOAT, false, stride, 40);
    gl.enableVertexAttribArray(loc.fade);
    gl.vertexAttribPointer(loc.fade, 2, gl.FLOAT, false, stride, 56);
  }

  private renderGhostGL(now: number): void {
    const g = this.ghosted;
    if (!g || !this.glState) return;
    this.renderGLWith(this.glState, now, g.c, g.inks, `ghost-${g.c.light ? 1 : 0}-${g.c.accent}-${g.c.stroke}`);
    const gtx = g.base.getContext('2d');
    if (gtx) {
      gtx.clearRect(0, 0, this.W, this.H);
      gtx.drawImage(this.base, 0, 0);
    }
    this.renderGL(now);
  }

  private renderGL(now: number, c: Colors = this.colors()): void {
    const st = this.glState;
    if (!st) return;
    this.resolveInks(c);
    this.renderGLWith(st, now, c, this.inks, `live-${this.paletteVer}`);
  }

  private ensureGlowTarget(st: GLState): boolean {
    if (this.W > st.maxTexSize || this.H > st.maxTexSize) {
      this.exitGL(true);
      return false;
    }
    const gl = st.gl;
    if (!st.blitProgram) {
      const bvs = compileShader(gl, gl.VERTEX_SHADER, BLIT_VERT);
      const bfs = compileShader(gl, gl.FRAGMENT_SHADER, BLIT_FRAG);
      const bp = gl.createProgram();
      const buf = gl.createBuffer();
      if (!bvs || !bfs || !bp || !buf) {
        if (bvs) gl.deleteShader(bvs);
        if (bfs) gl.deleteShader(bfs);
        if (bp) gl.deleteProgram(bp);
        if (buf) gl.deleteBuffer(buf);
        this.exitGL(true);
        return false;
      }
      gl.attachShader(bp, bvs);
      gl.attachShader(bp, bfs);
      gl.linkProgram(bp);
      gl.deleteShader(bvs);
      gl.deleteShader(bfs);
      if (!gl.getProgramParameter(bp, gl.LINK_STATUS)) {
        gl.deleteProgram(bp);
        gl.deleteBuffer(buf);
        this.exitGL(true);
        return false;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      st.blitProgram = bp;
      st.blitBuf = buf;
      st.blitTexLoc = gl.getUniformLocation(bp, 'u_tex');
      st.blitPosLoc = gl.getAttribLocation(bp, 'a_pos');
    }
    if (st.glowFbo && st.glowTex && st.glowW === this.W && st.glowH === this.H) return true;
    if (!st.glowFbo) st.glowFbo = gl.createFramebuffer();
    if (!st.glowTex) st.glowTex = gl.createTexture();
    if (!st.glowFbo || !st.glowTex) {
      this.exitGL(true);
      return false;
    }
    gl.bindTexture(gl.TEXTURE_2D, st.glowTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.W, this.H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, st.glowFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, st.glowTex, 0);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!complete) {
      this.exitGL(true);
      return false;
    }
    st.glowW = this.W;
    st.glowH = this.H;
    return true;
  }

  private renderGLWith(st: GLState, now: number, c: Colors, inks: string[], paletteKey: string): void {
    const gl = st.gl;
    if (gl.isContextLost()) return;
    if (this.W > st.maxTexSize || this.H > st.maxTexSize) {
      this.exitGL(true);
      return;
    }
    const hasGlow = st.runs.some((r) => r.glow);
    if (hasGlow && !this.ensureGlowTarget(st)) return;
    this.uploadPalette(st, c, inks, paletteKey);
    const loc = st.loc;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.W, this.H);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(st.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, st.tex);
    gl.uniform1i(loc.colors, 0);
    gl.uniform1f(loc.texW, st.texW);
    gl.uniform2f(loc.res, this.W, this.H);
    const elapsed = this.loop || this.finished ? 1e9 : this.t0 !== null ? (now - this.t0) / 1000 : 0;
    gl.uniform1f(loc.now, elapsed);
    gl.uniform1f(loc.lw, this.lw);
    const loopFrac = this.loop ? (this.raf && this.t0 !== null ? (((now - this.t0) / 1000) % LOOP) / LOOP : this.finished ? 0.37 : 0) : 0;
    gl.uniform1f(loc.loopFrac, loopFrac);
    gl.uniform1f(loc.loopBack, 0.1);
    gl.uniform1f(loc.pass, 0);
    gl.uniform1f(loc.glowOnly, 0);
    const ptr = this.pointer;
    gl.uniform4f(loc.pointer, ptr ? ptr.x : 0, ptr ? ptr.y : 0, ptr ? ptr.r : 0, ptr ? 0.35 : 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, st.staticBuf);
    this.bindAttribs(gl, loc);
    if (st.staticVerts > 0) {
      let boundMain = true;
      for (const run of st.runs) {
        if (!run.glow) {
          if (!boundMain) {
            gl.useProgram(st.program);
            gl.bindTexture(gl.TEXTURE_2D, st.tex);
            gl.bindBuffer(gl.ARRAY_BUFFER, st.staticBuf);
            this.bindAttribs(gl, loc);
            boundMain = true;
          }
          gl.drawArrays(gl.TRIANGLES, run.start, run.count);
        } else {
          if (!boundMain) {
            gl.useProgram(st.program);
            gl.bindTexture(gl.TEXTURE_2D, st.tex);
            gl.bindBuffer(gl.ARRAY_BUFFER, st.staticBuf);
            this.bindAttribs(gl, loc);
          }
          gl.bindFramebuffer(gl.FRAMEBUFFER, st.glowFbo);
          gl.viewport(0, 0, this.W, this.H);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.blendEquation(st.maxBlend);
          gl.blendFunc(gl.ONE, gl.ONE);
          gl.drawArrays(gl.TRIANGLES, run.start, run.count);
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.viewport(0, 0, this.W, this.H);
          gl.blendEquation(gl.FUNC_ADD);
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          gl.useProgram(st.blitProgram!);
          gl.bindTexture(gl.TEXTURE_2D, st.glowTex);
          gl.uniform1i(st.blitTexLoc, 0);
          gl.bindBuffer(gl.ARRAY_BUFFER, st.blitBuf!);
          gl.enableVertexAttribArray(st.blitPosLoc);
          gl.vertexAttribPointer(st.blitPosLoc, 2, gl.FLOAT, false, 0, 0);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          gl.disableVertexAttribArray(st.blitPosLoc);
          boundMain = false;
        }
      }
      if (!boundMain) {
        gl.useProgram(st.program);
        gl.bindTexture(gl.TEXTURE_2D, st.tex);
        gl.bindBuffer(gl.ARRAY_BUFFER, st.staticBuf);
        this.bindAttribs(gl, loc);
      }
    }
    if (this.loop && st.staticVerts > 0) {
      gl.uniform1f(loc.pass, 1);
      gl.drawArrays(gl.TRIANGLES, 0, st.staticVerts);
      gl.uniform1f(loc.pass, 0);
    }
    if (ptr && st.staticVerts > 0) {
      gl.uniform1f(loc.glowOnly, 1);
      gl.drawArrays(gl.TRIANGLES, 0, st.staticVerts);
      gl.uniform1f(loc.glowOnly, 0);
    }
    let headFloats = 0;
    if (this.loop) {
      const count = this.dots === null ? Math.min(1, this.trajectories.length) : this.trajectories.length;
      const need = count * 6 * STRIDE_FLOATS;
      if (this.headData.length < need) this.headData = new Float32Array(Math.max(need, 256 * STRIDE_FLOATS));
      for (let i = 0; i < count && this.paths[i]; i++) {
        const s = this.trajectories[i], n = s.times.length, tau = loopFrac * s.T;
        let j = 0;
        while (j < n - 1 && s.times[j + 1] <= tau) j++;
        const [X, Y] = this.at(i, j, tau);
        headFloats = pushCircle(this.headData, headFloats, X, Y, 3 * this.lw, 2, 1);
      }
    } else if (!this.finished && this.t0 !== null && this.headed) {
      const need = this.trajectories.length * 6 * STRIDE_FLOATS;
      if (this.headData.length < need) this.headData = new Float32Array(Math.max(need, 256 * STRIDE_FLOATS));
      for (let i = 0; i < this.trajectories.length; i++) {
        const s = this.trajectories[i], j = this.idx[i], tau = this.clock(i, now), size = this.headOf(i);
        if (!size || j >= s.times.length - 1 || tau < s.times[0]) continue;
        const [X, Y] = this.at(i, j, tau);
        headFloats = pushCircle(this.headData, headFloats, X, Y, size * this.lw, 2, 1);
      }
    }
    if (headFloats > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, st.headBuf);
      if (headFloats > st.headCapFloats) {
        st.headCapFloats = this.headData.length;
        gl.bufferData(gl.ARRAY_BUFFER, this.headData, gl.DYNAMIC_DRAW);
      } else {
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.headData.subarray(0, headFloats));
      }
      this.bindAttribs(gl, loc);
      gl.drawArrays(gl.TRIANGLES, 0, headFloats / STRIDE_FLOATS);
    }
  }

  flushFrame(): void {
    if (this.glState && this.W && this.H) this.renderGL(performance.now());
  }

  readHeadPixels(): number {
    if (!this.W || !this.H) return 0;
    if (!this.glState) {
      const ctx = this.head.getContext('2d');
      if (!ctx || !this.head.width || !this.head.height) return 0;
      const data = ctx.getImageData(0, 0, this.head.width, this.head.height).data;
      let n = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i]) n++;
      return n;
    }
    const gl = this.glState.gl;
    if (gl.isContextLost()) return 0;
    const now = performance.now();
    this.renderGL(now);
    const hasAt = (x: number, y: number, r: number): number => {
      const pad = Math.max(2, Math.ceil(r + 2));
      const x0 = Math.max(0, Math.floor(x - pad)), y0 = Math.max(0, Math.floor(this.H - y - pad));
      const x1 = Math.min(this.W, Math.ceil(x + pad)), y1 = Math.min(this.H, Math.ceil(this.H - y + pad));
      if (x1 <= x0 || y1 <= y0) return 0;
      const buf = new Uint8Array((x1 - x0) * (y1 - y0) * 4);
      gl.readPixels(x0, y0, x1 - x0, y1 - y0, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      let n = 0;
      for (let k = 3; k < buf.length; k += 4) if (buf[k] > 0) n++;
      return n;
    };
    const st = this.glState;
    let total = 0;
    if (!this.finished && this.t0 !== null && this.headed) {
      const need = this.trajectories.length * 6 * STRIDE_FLOATS;
      if (this.headData.length < need) this.headData = new Float32Array(Math.max(need, 256 * STRIDE_FLOATS));
      const boxes: [number, number, number][] = [];
      let headFloats = 0;
      for (let i = 0; i < this.trajectories.length; i++) {
        const s = this.trajectories[i], j = this.idx[i], tau = this.clock(i, now), size = this.headOf(i);
        if (!size || j >= s.times.length - 1 || tau < s.times[0]) continue;
        const [X, Y] = this.at(i, j, tau);
        const r = size * this.lw;
        headFloats = pushCircle(this.headData, headFloats, X, Y, r, 2, 1);
        boxes.push([X, Y, r]);
      }
      if (headFloats > 0) {
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.bindBuffer(gl.ARRAY_BUFFER, st.headBuf);
        if (headFloats > st.headCapFloats) {
          st.headCapFloats = this.headData.length;
          gl.bufferData(gl.ARRAY_BUFFER, this.headData, gl.DYNAMIC_DRAW);
        } else {
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.headData.subarray(0, headFloats));
        }
        this.bindAttribs(gl, st.loc);
        gl.drawArrays(gl.TRIANGLES, 0, headFloats / STRIDE_FLOATS);
        for (const [X, Y, r] of boxes) total += hasAt(X, Y, r);
        this.renderGL(now);
      }
    }
    return total;
  }

  liveHeadPainted(): boolean {
    return this.readHeadPixels() > 0;
  }

  reset(): void {
    this.unghost();
    this.stop();
    this.pending = false;
    this.t0 = null;
    this.finished = false;
    this.idx = this.trajectories.map(() => 0);
    this.upTo = this.trajectories.map(() => 0);
    this.doneAbove = this.cached;
    this.exitGL(false);
    this.redraw();
  }

  start(force = false): void {
    if (!force && Orbits.reduced()) { this.complete(); return; }
    if (!this.loaded) { this.pending = true; return; }
    if (this.raf || (this.finished && !this.loop)) return;
    this.t0 = performance.now();
    this.doneAbove = this.cached;
    this.trail = Orbits.drop(this.trail);
    this.above = Orbits.drop(this.above);
    let frames = 0;
    const tick = (now: number) => {
      if (!force && ++frames === 2) this.enterGL();
      this.frame(now);
      this.raf = !this.finished || this.loop ? requestAnimationFrame(tick) : 0;
    };
    this.raf = requestAnimationFrame(tick);
  }

  complete(): void {
    this.unghost();
    this.stop();
    this.pending = false;
    this.finished = true;
    this.t0 = null;
    this.exitGL(false);
    this.redraw();
  }

  destroy(): void {
    this.unghost();
    this.stop();
    this.pending = false;
    this.exitGL(false);
    this.trail = Orbits.drop(this.trail);
    this.above = Orbits.drop(this.above);
    this.base.remove();
    this.head.remove();
    CACHE.delete(this.el);
  }

  glow(clientX: number | null, clientY = 0, r = 20): void {
    if (clientX === null || !this.W) this.pointer = null;
    else {
      const b = this.el.getBoundingClientRect();
      if (!b.width || !this.el.offsetWidth) return;
      this.pointer = { x: ((clientX - b.left) / b.width) * this.W, y: ((clientY - b.top) / b.height) * this.H, r: (r * this.W) / this.el.offsetWidth };
    }
    if (!this.raf) this.paintHead(performance.now());
  }

  private stop(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private markHeadDirty(x0: number, y0: number, x1: number, y1: number): void {
    if (!this.headDirty) this.headDirty = [x0, y0, x1, y1];
    else {
      if (x0 < this.headDirty[0]) this.headDirty[0] = x0;
      if (y0 < this.headDirty[1]) this.headDirty[1] = y0;
      if (x1 > this.headDirty[2]) this.headDirty[2] = x1;
      if (y1 > this.headDirty[3]) this.headDirty[3] = y1;
    }
  }

  private paintHead(now: number, c: Colors = this.colors()): void {
    if (!this.W) return;
    if (this.glState) {
      this.renderGL(now, c);
      return;
    }
    this.headOn(this.head, now, c, true);
    if (this.ghosted) this.headOn(this.ghosted.head, now, this.ghosted.c, false);
  }

  private headOn(canvas: HTMLCanvasElement, now: number, c: Colors, trackDirty: boolean): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (trackDirty && this.headDirty) {
      const [x0, y0, x1, y1] = this.headDirty;
      const cx0 = Math.max(0, Math.floor(x0)), cy0 = Math.max(0, Math.floor(y0));
      const cx1 = Math.min(this.W, Math.ceil(x1)), cy1 = Math.min(this.H, Math.ceil(y1));
      if (cx1 > cx0 && cy1 > cy0) ctx.clearRect(cx0, cy0, cx1 - cx0, cy1 - cy0);
      this.headDirty = null;
    } else if (!trackDirty) {
      ctx.clearRect(0, 0, this.W, this.H);
    }
    if (this.loop) this.loopHead(ctx, c, now, trackDirty);
    else if (this.raf && this.t0 !== null && !this.finished) this.heads(ctx, c, now, trackDirty);
    if (this.pointer) this.glowing(ctx, c, trackDirty);
  }

  private loopHead(ctx: CanvasRenderingContext2D, c: Colors, now: number, trackDirty: boolean): void {
    const count = this.dots === null ? Math.min(1, this.trajectories.length) : this.trajectories.length;
    for (let i = 0; i < count && this.paths[i]; i++) {
      const s = this.trajectories[i], p = this.paths[i].px, n = s.times.length;
      const tau = this.raf && this.t0 !== null ? ((((now - this.t0) / 1000) % LOOP) / LOOP) * s.T : this.finished ? 0.37 * s.T : 0;
      let j = 0;
      while (j < n - 1 && s.times[j + 1] <= tau) j++;
      const back = 0.1 * s.T;
      ctx.lineWidth = this.lw * 1.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = c.accent;
      const pad = Math.ceil(this.lw * 1.4 + 2);
      for (let k = j; k > 0 && s.times[k] > tau - back; k--) {
        const a = 1 - (tau - s.times[k]) / back;
        ctx.globalAlpha = 0.85 * a * a;
        const x0 = p[2 * (k - 1)], y0 = p[2 * (k - 1) + 1], x1 = p[2 * k], y1 = p[2 * k + 1];
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
        if (trackDirty) this.markHeadDirty(Math.min(x0, x1) - pad, Math.min(y0, y1) - pad, Math.max(x0, x1) + pad, Math.max(y0, y1) + pad);
      }
      ctx.globalAlpha = 1;
      const [X, Y] = this.at(i, j, tau), r = 3 * this.lw;
      ctx.fillStyle = c.accent; ctx.beginPath(); ctx.arc(X, Y, r, 0, 2 * Math.PI); ctx.fill();
      if (trackDirty) this.markHeadDirty(X - r - 2, Y - r - 2, X + r + 2, Y + r + 2);
    }
  }

  private clock(i: number, now: number): number {
    return (((now - (this.t0 ?? now)) / 1000 - i * this.stagger) / this.duration) * this.Tmax;
  }

  private headOf(i: number): number {
    const s = this.trajectories[i];
    return s.head ?? (this.everyHead || s.craft ? this.headSize : 0);
  }

  get headed(): boolean {
    return this.trajectories.some((_, i) => this.headOf(i) > 0);
  }

  get span(): number {
    if (!(this.Tmax > 0)) return this.duration;
    return Math.max(...this.trajectories.map((s, i) => (s.times[s.times.length - 1] / this.Tmax) * this.duration + i * this.stagger));
  }

  get period(): number {
    return this.loop ? LOOP : 0;
  }

  get headAfter(): number {
    if (!(this.Tmax > 0)) return 0;
    const first = Math.min(...this.trajectories.map((s, i) => (this.headOf(i) > 0 ? (s.times[0] / this.Tmax) * this.duration + i * this.stagger : Infinity)));
    return Number.isFinite(first) ? first : 0;
  }

  private heads(ctx: CanvasRenderingContext2D, c: Colors, now: number, trackDirty: boolean): void {
    if (!this.headed) return;
    ctx.fillStyle = c.accent;
    this.trajectories.forEach((s, i) => {
      const j = this.idx[i], tau = this.clock(i, now), size = this.headOf(i);
      if (!size || j >= s.times.length - 1 || tau < s.times[0]) return;
      const [X, Y] = this.at(i, j, tau), r = size * this.lw;
      ctx.beginPath(); ctx.arc(X, Y, r, 0, 2 * Math.PI); ctx.fill();
      if (trackDirty) this.markHeadDirty(X - r - 2, Y - r - 2, X + r + 2, Y + r + 2);
    });
  }

  private glowing(ctx: CanvasRenderingContext2D, c: Colors, trackDirty: boolean): void {
    const g = this.pointer;
    if (!g) return;
    const reach = g.r + this.lw;
    if (trackDirty) this.markHeadDirty(g.x - reach - 2, g.y - reach - 2, g.x + reach + 2, g.y + reach + 2);
    ctx.save();
    ctx.beginPath();
    ctx.arc(g.x, g.y, g.r, 0, 2 * Math.PI);
    ctx.clip();
    ctx.strokeStyle = c.accent; ctx.globalAlpha = 0.35; ctx.lineWidth = this.lw; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.beginPath();
    this.trajectories.forEach((_, i) => {
      const { px: p, ctl } = this.paths[i], last = this.drawn(i);
      let pen = false;
      for (let j = 1; j <= last; j++) {
        const bent = curved(ctl, j - 1);
        let lx = Math.min(p[2 * j - 2], p[2 * j]), hx = Math.max(p[2 * j - 2], p[2 * j]);
        let ly = Math.min(p[2 * j - 1], p[2 * j + 1]), hy = Math.max(p[2 * j - 1], p[2 * j + 1]);
        if (bent) {
          lx = Math.min(lx, ctl[4 * j - 4], ctl[4 * j - 2]); hx = Math.max(hx, ctl[4 * j - 4], ctl[4 * j - 2]);
          ly = Math.min(ly, ctl[4 * j - 3], ctl[4 * j - 1]); hy = Math.max(hy, ctl[4 * j - 3], ctl[4 * j - 1]);
        }
        if (lx > g.x + reach || hx < g.x - reach || ly > g.y + reach || hy < g.y - reach) {
          pen = false;
          continue;
        }
        if (!pen) ctx.moveTo(p[2 * j - 2], p[2 * j - 1]);
        if (bent) ctx.bezierCurveTo(ctl[4 * j - 4], ctl[4 * j - 3], ctl[4 * j - 2], ctl[4 * j - 1], p[2 * j], p[2 * j + 1]);
        else ctx.lineTo(p[2 * j], p[2 * j + 1]);
        pen = true;
      }
    });
    ctx.stroke();
    ctx.restore();
  }

  private at(i: number, j: number, tau: number): [number, number] {
    return pointOn(this.paths[i], j, j < this.trajectories[i].times.length - 1 ? this.fraction(i, j, tau) : 0);
  }

  private frame(now: number): void {
    if (this.loop || !this.W) { this.paintHead(now); return; }
    let flying = 0;
    this.trajectories.forEach((s, i) => {
      const n = s.times.length, tau = this.clock(i, now);
      let j = this.idx[i];
      while (j < n - 1 && s.times[j + 1] <= tau) j++;
      this.idx[i] = j;
      if (j < n - 1) flying++;
    });
    if (flying === 0) this.finished = true;
    if (this.glState) {
      if (this.finished) {
        this.exitGL(true);
        return;
      }
      if (this.ghosted) this.renderGhostGL(now);
      else this.renderGL(now);
      return;
    }
    const ctx = this.base.getContext('2d');
    if (!ctx) return;
    const c = this.colors(), ghost = this.ghosted, gtx = ghost?.base.getContext('2d');
    if (this.finished) {
      this.trail = Orbits.drop(this.trail);
      this.above = Orbits.drop(this.above);
      if (ghost) {
        ghost.trail = Orbits.drop(ghost.trail);
        ghost.above = Orbits.drop(ghost.above);
      }
    } else this.extend(c);
    this.draw(ctx, c, now, this.inks, this.trail, this.above);
    if (ghost && gtx) this.draw(gtx, ghost.c, now, ghost.inks, this.trail && ghost.trail, this.above && ghost.above);
    this.paintHead(now, c);
  }
}

