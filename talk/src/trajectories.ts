import { assetFile, themeFile } from './files.ts';
import { FILED } from './backdrop-files.ts';
import type { Trajectory, Tone } from './orbits.ts';

export type TrajectoryData = {
  points: [number, number][];
  t?: number[];
  theta?: number[];
  craft?: boolean;
  tone?: Tone;
  color?: string | [string, string];
  alpha?: number;
  weight?: number;
  head?: number;
  start?: number;
  fade?: number;
  glow?: boolean;
  [key: string]: unknown;
};
export type TrajectoryFile = { families: TrajectoryData[]; bodies: Record<string, unknown>[] };
export type Dot = { x: number; y: number; mass?: number };
export type View = { cx: number; cy: number; half: number };
export type Box = { left: number; top: number; width: number; height: number };
export type Placed = Box & { slide: { width: number; height: number }; scale: number };

export const FILL = 0.93;
const MARGIN = 40;
const INK_ALPHA = 0.6;

const isPair = (p: unknown): p is [number, number] =>
  Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isColorString = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const isColor = (v: unknown): v is string | [string, string] =>
  isColorString(v) || (Array.isArray(v) && v.length === 2 && v.every(isColorString));
const TONES = ['orange', 'violet', 'text'];

export function parse(data: unknown): TrajectoryFile {
  const fileTrajectories = isObject(data) ? data.families : undefined;
  if (!Array.isArray(fileTrajectories)) throw new Error('it does not have a list "families"');
  fileTrajectories.forEach((r: unknown, i) => {
    if (!isObject(r) || !Array.isArray(r.points) || r.points.length < 2 || !r.points.every(isPair)) {
      throw new Error(`its trajectory ${i} does not have a list "points" of at least two [x, y] pairs`);
    }
    for (const key of ['t', 'theta']) {
      const clock = r[key];
      if (
        clock !== undefined &&
        (!Array.isArray(clock) || clock.length !== r.points.length || !clock.every(Number.isFinite))
      ) {
        throw new Error(`the list "${key}" of its trajectory ${i} does not have one number per point`);
      }
    }
    if (r.tone !== undefined && !TONES.includes(r.tone as string)) {
      throw new Error(`the "tone" of its trajectory ${i} is not orange, violet, or text`);
    }
    if (r.color !== undefined && !isColor(r.color)) {
      throw new Error(`the "color" of its trajectory ${i} is not a CSS color or a pair of them for the dark and the light mode`);
    }
    if (r.alpha !== undefined && !(typeof r.alpha === 'number' && r.alpha > 0 && r.alpha <= 1)) {
      throw new Error(`the "alpha" of its trajectory ${i} is not a number above 0 and up to 1`);
    }
    for (const key of ['weight', 'head', 'start', 'fade']) {
      const v = r[key];
      if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && v >= 0)) {
        throw new Error(`the "${key}" of its trajectory ${i} is not a number of zero or more`);
      }
    }
    if (r.glow !== undefined && typeof r.glow !== 'boolean') {
      throw new Error(`the "glow" of its trajectory ${i} is not true or false`);
    }
  });
  const bodies = isObject(data) && Array.isArray(data.bodies) ? data.bodies.filter(isObject) : [];
  return { families: fileTrajectories as TrajectoryData[], bodies };
}

const TERM = /^\s*([^=<>\s]+)\s*(<=|>=|=|<|>)\s*(.*?)\s*$/;

export function select(fileTrajectories: TrajectoryData[], spec: string | undefined): TrajectoryData[] {
  if (!spec?.trim()) return fileTrajectories;
  const groups = spec.split(';').map(group);
  return fileTrajectories.filter((r) => groups.some((tests) => tests.every((test) => test(r))));
}

function group(spec: string): ((r: TrajectoryData) => boolean)[] {
  return spec.split(',').map((term): ((r: TrajectoryData) => boolean) => {
    const m = TERM.exec(term);
    if (!m || m[3] === '') throw new Error(`"${term.trim()}" is not a term key=value, key<number, or key>number`);
    const [, key, op, value] = m;
    if (op === '=') {
      const values = value.split('|').map((v) => v.trim());
      return (r) => values.includes(String(r[key]));
    }
    const v = Number(value);
    if (!Number.isFinite(v)) throw new Error(`"${value}" in "${term.trim()}" is not a number`);
    return (r) => {
      const x = r[key];
      if (typeof x !== 'number') return false;
      return op === '<' ? x < v : op === '<=' ? x <= v : op === '>' ? x > v : x >= v;
    };
  });
}

export function trajectoriesOf(file: TrajectoryFile, chosen: TrajectoryData[], color?: string, ramp?: string, shade?: string, map?: Colormap): Trajectory[] {
  if (map) shade = undefined;
  const along = shade ?? ramp;
  const order = color ? [...new Set(file.families.map((r) => String(r[color])))] : [];
  const pairOf = (r: TrajectoryData) => (color ? order.indexOf(String(r[color])) : 0);
  const range = new Map<number, [number, number]>();
  if (along) {
    for (const r of chosen) {
      const v = r[along];
      if (typeof v !== 'number') continue;
      const [lo, hi] = range.get(pairOf(r)) ?? [v, v];
      range.set(pairOf(r), [Math.min(lo, v), Math.max(hi, v)]);
    }
  }
  return chosen.map((r) => {
    const n = r.points.length,
      pts = new Float64Array(2 * n),
      times = new Float32Array(n);
    const clock = r.t ?? r.theta;
    let length = 0;
    for (let i = 0; i < n; i++) {
      pts[2 * i] = r.points[i][0];
      pts[2 * i + 1] = r.points[i][1];
      if (i > 0 && !clock) length += Math.hypot(pts[2 * i] - pts[2 * i - 2], pts[2 * i + 1] - pts[2 * i - 1]);
      times[i] = (clock ? clock[i] - clock[0] : length) + (r.start ?? 0);
    }
    const trajectory: Trajectory = { pts, times, T: times[n - 1] };
    if (r.craft === true) trajectory.craft = true;
    if (color || along || map) {
      const pair = pairOf(r),
        [lo, hi] = range.get(pair) ?? [0, 0],
        v = along ? r[along] : undefined;
      trajectory.ink = { pair, at: typeof v === 'number' && hi > lo ? (v - lo) / (hi - lo) : 0 };
      if (shade) trajectory.ink.shade = true;
      if (map) trajectory.ink.map = map;
      trajectory.alpha = map ? MAP_ALPHA : INK_ALPHA;
    }
    if (r.tone) trajectory.tone = r.tone;
    if (r.color !== undefined) trajectory.color = r.color;
    if (r.alpha !== undefined) trajectory.alpha = r.alpha;
    if (r.weight !== undefined) trajectory.weight = r.weight;
    if (r.head !== undefined) trajectory.head = r.head;
    if (r.fade !== undefined) trajectory.fade = r.fade;
    if (r.glow) trajectory.glow = true;
    return trajectory;
  });
}

const SAME = 1e-4;

export function bodiesOf(file: TrajectoryFile, chosen: TrajectoryData[]): Dot[] {
  const apart = (a: Dot, b: Dot) => Math.hypot(a.x - b.x, a.y - b.y) > SAME;
  let first: Map<string, Dot> | null = null;
  for (const r of chosen) {
    const own = new Map<string, Dot>();
    for (const body of file.bodies) {
      const keys = Object.entries(body).filter(([, v]) => ['number', 'string', 'boolean'].includes(typeof v));
      if (!keys.every(([k, v]) => !(k in r) || r[k] === v)) continue;
      const at = r.frame === undefined ? body : body[String(r.frame)];
      if (!isObject(at)) continue;
      const mu = typeof body.mu === 'number' ? body.mu : typeof r.mu === 'number' ? r.mu : undefined;
      for (const [name, p] of Object.entries(at)) {
        if (!isPair(p)) continue;
        const dot = { x: p[0], y: p[1], mass: mu === undefined ? undefined : name === 'm1' ? 1 - mu : name === 'm2' ? mu : undefined };
        const was = own.get(name);
        if (was && apart(was, dot)) return [];
        own.set(name, dot);
      }
    }
    const seen: Map<string, Dot> = first ?? own;
    if (own.size !== seen.size || [...own].some(([name, d]) => !seen.has(name) || apart(seen.get(name) as Dot, d))) return [];
    first = seen;
  }
  return first ? [...first.values()] : [];
}

type CachedView = { len: number; firstX: number; firstY: number; lastX: number; lastY: number; view: View };
const viewCache = new WeakMap<Trajectory[], Map<string, CachedView>>();

function medianOf3(a: number, b: number, c: number): number {
  return a < b ? (b < c ? b : a < c ? c : a) : a < c ? a : b < c ? c : b;
}

function weightedQuantile(v: Float64Array, order: Int32Array, ws: Float64Array, target: number): number {
  let lo = 0;
  let hi = order.length - 1;
  let prefix = 0;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const pv = medianOf3(v[order[lo]], v[order[mid]], v[order[hi]]);
    let lt = lo;
    let i = lo;
    let gt = hi;
    let wLt = 0;
    let wEq = 0;
    while (i <= gt) {
      const idx = order[i];
      const val = v[idx];
      if (val < pv) {
        wLt += ws[idx];
        order[i] = order[lt];
        order[lt] = idx;
        lt++;
        i++;
      } else if (val > pv) {
        order[i] = order[gt];
        order[gt] = idx;
        gt--;
      } else {
        wEq += ws[idx];
        i++;
      }
    }
    if (prefix + wLt >= target) {
      hi = lt - 1;
    } else if (prefix + wLt + wEq >= target) {
      return pv;
    } else {
      prefix += wLt + wEq;
      lo = gt + 1;
    }
  }
  return v[order[lo >= order.length ? order.length - 1 : lo < 0 ? 0 : lo]];
}

export function fitView(trajectories: Trajectory[], box: Box, slide: { width: number; height: number }): View | null {
  if (!(box.width > 0) || !(box.height > 0)) return null;
  let segCount = 0;
  for (const s of trajectories) {
    const n = s.pts.length / 2;
    if (n > 1) segCount += n - 1;
  }
  if (!segCount) return null;
  const firstPts = trajectories[0].pts;
  const lastPts = trajectories[trajectories.length - 1].pts;
  const firstX = firstPts[0];
  const firstY = firstPts[1];
  const lastX = lastPts[lastPts.length - 2];
  const lastY = lastPts[lastPts.length - 1];
  const cacheKey = `${box.left},${box.top},${box.width},${box.height},${slide.width},${slide.height}`;
  let byKey = viewCache.get(trajectories);
  const hit = byKey?.get(cacheKey);
  if (hit && hit.len === trajectories.length && hit.firstX === firstX && hit.firstY === firstY && hit.lastX === lastX && hit.lastY === lastY) {
    return { cx: hit.view.cx, cy: hit.view.cy, half: hit.view.half };
  }
  const xs = new Float64Array(segCount);
  const ys = new Float64Array(segCount);
  const ws = new Float64Array(segCount);
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  let k = 0;
  let total = 0;
  for (const s of trajectories) {
    const p = s.pts;
    const n = p.length / 2;
    if (n < 1) continue;
    const start = k;
    let length = 0;
    let px = p[0];
    let py = p[1];
    if (px < x0) x0 = px;
    if (px > x1) x1 = px;
    if (py < y0) y0 = py;
    if (py > y1) y1 = py;
    for (let i = 1; i < n; i++) {
      const nx = p[2 * i];
      const ny = p[2 * i + 1];
      if (nx < x0) x0 = nx;
      if (nx > x1) x1 = nx;
      if (ny < y0) y0 = ny;
      if (ny > y1) y1 = ny;
      const d = Math.hypot(nx - px, ny - py);
      length += d;
      xs[k] = (nx + px) / 2;
      ys[k] = (ny + py) / 2;
      ws[k] = d;
      k++;
      px = nx;
      py = ny;
    }
    if (length > 0) {
      for (let i = start; i < k; i++) {
        const w = ws[i] / length;
        ws[i] = w;
        total += w;
      }
    } else if (k > start) {
      const w = 1 / (n - 1);
      for (let i = start; i < k; i++) {
        ws[i] = w;
        total += w;
      }
    }
  }
  const order = new Int32Array(segCount);
  for (let i = 0; i < segCount; i++) order[i] = i;
  const lo = (1 - FILL) / 2;
  const hi = 1 - lo;
  const qx0 = weightedQuantile(xs, order, ws, lo * total);
  const qx1 = weightedQuantile(xs, order, ws, hi * total);
  const qy0 = weightedQuantile(ys, order, ws, lo * total);
  const qy1 = weightedQuantile(ys, order, ws, hi * total);
  let cx = (qx0 + qx1) / 2;
  let cy = (qy0 + qy1) / 2;
  const aspect = box.width / box.height;
  const dists = new Float64Array(segCount);
  for (let i = 0; i < segCount; i++) {
    const dx = Math.abs(xs[i] - cx) / aspect;
    const dy = Math.abs(ys[i] - cy);
    dists[i] = dx > dy ? dx : dy;
    order[i] = i;
  }
  let half = Math.max(weightedQuantile(dists, order, ws, FILL * total), 1e-9);
  const inner = {
    left: box.left > 0.5,
    right: box.left + box.width < slide.width - 0.5,
    top: box.top > 0.5,
    bottom: box.top + box.height < slide.height - 0.5,
  };
  const g = (2 * MARGIN) / box.height;
  const need = (span: number, sides: number, width: number) => span / Math.max(width - sides * g, 1e-9);
  half = Math.max(
    half,
    need((inner.right ? x1 : qx1) - (inner.left ? x0 : qx0), +inner.left + +inner.right, 2 * aspect),
    need((inner.top ? y1 : qy1) - (inner.bottom ? y0 : qy0), +inner.top + +inner.bottom, 2),
  );
  const m = half * g;
  const w = half * aspect;
  const clamp = (v: number, low: number, high: number) => Math.min(Math.max(v, low), high);
  cx = clamp(cx, inner.right ? x1 + m - w : -Infinity, inner.left ? x0 - m + w : Infinity);
  cy = clamp(cy, inner.top ? y1 + m - half : -Infinity, inner.bottom ? y0 - m + half : Infinity);
  const view = { cx, cy, half };
  if (!byKey) {
    byKey = new Map();
    viewCache.set(trajectories, byKey);
  }
  byKey.set(cacheKey, { len: trajectories.length, firstX, firstY, lastX, lastY, view });
  return { cx, cy, half };
}

export function mix(from: string, to: string, at: number): string | null {
  const a = rgbOf(from),
    b = rgbOf(to);
  if (!a || !b) return null;
  const [L1, C1, h1] = lch(a),
    [L2, C2, h2] = lch(b);
  let dh = h2 - h1;
  if (dh > Math.PI) dh -= 2 * Math.PI;
  if (dh < -Math.PI) dh += 2 * Math.PI;
  const L = L1 + (L2 - L1) * at,
    C = C1 + (C2 - C1) * at,
    h = h1 + dh * at;
  return hex(rgbFromLab([L, C * Math.cos(h), C * Math.sin(h)]));
}

const SHADES = 0.16;
export const CONTRAST = 2.5;

function contrastOver(c: [number, number, number], bg: [number, number, number], alpha = INK_ALPHA): number {
  const luminance = ([R, G, B]: number[]) => 0.2126 * linear(R) + 0.7152 * linear(G) + 0.0722 * linear(B);
  const a = luminance(c.map((v, i) => alpha * v + (1 - alpha) * bg[i])),
    b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export function shadeOf(color: string, at: number, bg?: string): string | null {
  const c = rgbOf(color);
  if (!c) return null;
  const [L, C, h] = lch(c);
  const shade = (l: number) => hex(rgbFromLab([l, C * Math.cos(h), C * Math.sin(h)]));
  let light = Math.min(0.95, L + SHADES),
    dark = Math.max(0.2, L - SHADES);
  const back = bg ? rgbOf(bg) : null;
  if (back) {
    const below = lch(back)[0] < L,
      near = below ? dark : light,
      far = below ? 0.95 : 0.2;
    const keeps = (l: number) => contrastOver(rgbOf(shade(l)) as [number, number, number], back) >= CONTRAST;
    if (!keeps(near) && keeps(far)) {
      let a = near,
        b = far;
      for (let i = 0; i < 30; i++) {
        const m = (a + b) / 2;
        if (keeps(m)) b = m;
        else a = m;
      }
      if (below) [dark, light] = [b, Math.min(0.95, light + b - near)];
      else [light, dark] = [b, Math.max(0.2, dark + b - near)];
    }
  }
  return shade(light + (dark - light) * at);
}

export const COLORMAPS = {
  viridis: {
    stops: ['#440154', '#48186a', '#472d7b', '#424086', '#3b528b', '#33638d', '#2c728e', '#26818e', '#21908c', '#1f9f88', '#28ae80', '#3ebc74', '#5dc963', '#82d34c', '#abdc32', '#d5e21a', '#fde725'],
    ends: [0, 0.85],
  },
  plasma: {
    stops: ['#0d0887', '#310596', '#4c02a1', '#6600a7', '#7e03a8', '#9511a2', '#a92396', '#bb3587', '#cb4778', '#d9596a', '#e66c5c', '#f07f4f', '#f89441', '#fdab33', '#fdc328', '#f9dd25', '#f0f921'],
    ends: [0, 0.85],
  },
  magma: {
    stops: ['#000004', '#0a0822', '#1d1147', '#36106b', '#51127c', '#6a1c81', '#832681', '#9c2e7f', '#b73779', '#d0416f', '#e75263', '#f56b5c', '#fc8961', '#fea772', '#fec488', '#fde2a3', '#fcfdbf'],
    ends: [0, 0.85],
  },
  Blues_r: {
    stops: ['#08306b', '#084084', '#08519c', '#1461a9', '#2171b5', '#3282be', '#4292c6', '#56a0ce', '#6baed6', '#84bcdb', '#9ecae1', '#b2d2e8', '#c6dbef', '#d2e3f3', '#deebf7', '#eaf3fb', '#f7fbff'],
    ends: [0, 0.683],
  },
} as const;
export type ColormapName = keyof typeof COLORMAPS;
export type Colormap = { name: ColormapName; lo: number; hi: number };

export const MAP_CONTRAST = 3;
export const MAP_ALPHA = 1;

export function colormapOf(spec: string): Colormap {
  const [name, ...ends] = spec.trim().split(/\s+/);
  if (!Object.prototype.hasOwnProperty.call(COLORMAPS, name)) throw new Error(`"${name}" is not viridis, plasma, magma, or Blues_r`);
  const map = COLORMAPS[name as ColormapName];
  if (!ends.length) return { name: name as ColormapName, lo: map.ends[0], hi: map.ends[1] };
  const [lo, hi] = ends.map(Number);
  if (ends.length !== 2 || !(lo >= 0 && lo < hi && hi <= 1)) {
    throw new Error(`"${ends.join(' ')}" is not a lower and an upper end with 0 <= lower < upper <= 1`);
  }
  return { name: name as ColormapName, lo, hi };
}

export function colormapAt(name: ColormapName, x: number): string {
  const stops = COLORMAPS[name].stops,
    n = stops.length - 1;
  const u = Math.min(Math.max(x, 0), 1) * n,
    k = Math.min(Math.floor(u), n - 1);
  const a = rgbOf(stops[k]) as [number, number, number],
    b = rgbOf(stops[k + 1]) as [number, number, number];
  return hex(a.map((v, i) => v + (b[i] - v) * (u - k)) as [number, number, number]);
}

export function colormapEnds(map: Colormap, bg?: string, least = MAP_CONTRAST): [number, number] {
  const back = bg ? rgbOf(bg) : null;
  if (!back) return [map.lo, map.hi];
  const keeps = (x: number) => contrastOver(rgbOf(colormapAt(map.name, x)) as [number, number, number], back, 1) >= least;
  const round = (x: number) => Math.round(x * 1e9) / 1e9;
  let lo = map.lo,
    hi = map.hi;
  for (let k = 1; !keeps(lo) && lo < hi; k++) lo = round(map.lo + k / 100);
  for (let k = 1; !keeps(hi) && hi > lo; k++) hi = round(map.hi - k / 100);
  return [Math.min(lo, hi), hi];
}

export function colormapColor(map: Colormap, at: number, bg?: string): string {
  const [lo, hi] = colormapEnds(map, bg);
  return colormapAt(map.name, lo + (hi - lo) * at);
}

function rgbOf(color: string): [number, number, number] | null {
  const c = color.trim();
  let m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c);
  if (m) return [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255];
  m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(c);
  if (m) return [parseInt(m[1], 16) / 15, parseInt(m[2], 16) / 15, parseInt(m[3], 16) / 15];
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(c);
  if (m) return [+m[1] / 255, +m[2] / 255, +m[3] / 255];
  return null;
}

const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

function lch([R, G, B]: [number, number, number]): [number, number, number] {
  const r = linear(R),
    g = linear(G),
    b = linear(B);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const Bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, Bb), Math.atan2(Bb, A)];
}

function rgbFromLab([L, A, B]: [number, number, number]): [number, number, number] {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    gamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    gamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    gamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

const hex = (c: [number, number, number]) =>
  `#${c
    .map((v) =>
      Math.round(Math.min(1, Math.max(0, v)) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;

const given = new Map<string, unknown>();
const files = new Map<string, Promise<TrajectoryFile | null>>();

export const HOME = typeof document === 'undefined' ? '' : ((document.currentScript as HTMLScriptElement | null)?.src ?? '');
export const builtInFile = (name: string): string => themeFile(`backdrops/${name}.js`);

export function fileOf(el: HTMLElement): string | null {
  if (el.dataset.trajectories !== undefined) return el.dataset.trajectories;
  const name = el.dataset.backdrop ?? '';
  return FILED.includes(name) ? builtInFile(name) : null;
}

export function register(data: unknown): void {
  const script = document.currentScript;
  if (script instanceof HTMLScriptElement && script.src) given.set(script.src, data);
}

function read(url: string, path: string): Promise<unknown> {
  const src = assetFile(url);
  if (src === url && !/^(data|blob):/.test(url) && !/\.js$/i.test(new URL(url).pathname)) {
    if (location.protocol === 'file:') {
      return Promise.reject(
        new Error(
          `a JSON file cannot be read in a talk opened from the disk. Wrap it in Beeson.trajectories( and ); and name the .js file in data-trajectories`,
        ),
      );
    }
    return fetch(url).then((r) => {
      if (!r.ok) throw new Error(`it was answered with HTTP ${r.status}`);
      return r.json();
    });
  }
  if (given.has(src)) return Promise.resolve(given.get(src));
  const cold = (window as { __slidesCold?: { late: string[]; done: Promise<void> } }).__slidesCold;
  if (cold?.late.includes(src)) return cold.done.then(() => given.get(src));
  return new Promise((done, fail) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = () =>
      given.has(src) ? done(given.get(src)) : fail(new Error(`${path} does not call Beeson.trajectories`));
    script.onerror = () => fail(new Error('it was not found'));
    document.head.append(script);
  });
}

export function load(path: string): Promise<TrajectoryFile | null> {
  const url = new URL(path, document.baseURI).href;
  let out = files.get(url);
  if (!out) {
    out = read(url, path)
      .then(parse)
      .catch((error: Error) => {
        console.warn(`beeson: the backdrop file ${path} is not displayed, since ${error.message}`);
        return null;
      });
    files.set(url, out);
  }
  return out;
}

function colormapFor(el: HTMLElement): Colormap | undefined {
  const spec = el.dataset.trajectoriesColormap;
  if (!spec?.trim()) return undefined;
  let map: Colormap;
  try {
    map = colormapOf(spec);
  } catch (error) {
    console.warn(`beeson: data-trajectories-colormap="${spec}" is not used, since ${(error as Error).message}. The trajectories are colored from the palette`);
    return undefined;
  }
  if (el.dataset.trajectoriesShade)
    console.warn(`beeson: data-trajectories-shade="${el.dataset.trajectoriesShade}" is ignored, since data-trajectories-colormap is given`);
  return map;
}

export async function trajectoriesFor(el: HTMLElement): Promise<{ trajectories: Trajectory[]; dots: Dot[] }> {
  const path = fileOf(el) ?? '';
  const file = await load(path);
  if (!file) return { trajectories: [], dots: [] };
  try {
    const chosen = select(file.families, el.dataset.trajectoriesSelect);
    if (!chosen.length)
      console.warn(`beeson: data-trajectories-select="${el.dataset.trajectoriesSelect}" does not match a trajectory of ${path}`);
    return {
      trajectories: trajectoriesOf(
        file,
        chosen,
        el.dataset.trajectoriesColor || undefined,
        el.dataset.trajectoriesRamp || undefined,
        el.dataset.trajectoriesShade || undefined,
        colormapFor(el),
      ),
      dots: bodiesOf(file, chosen),
    };
  } catch (error) {
    console.warn(`beeson: the backdrop of ${path} is not displayed, since ${(error as Error).message}`);
    return { trajectories: [], dots: [] };
  }
}
