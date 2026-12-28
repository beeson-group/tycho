import { fail } from '../errors.js';
import type { Camera, Clock, Opacity, Size } from '../scene.js';

export const REVOLUTION_SECONDS = 8;

export const EASES: readonly string[] = ['linear', 'smooth', 'in', 'out', 'in-out', 'hold', 'through'];

export type Keyframe = readonly unknown[];

export function loopSeconds(clock: Pick<Clock, 'seconds' | 'revolutions'> & Partial<Clock>): number {
  return clock.seconds ?? REVOLUTION_SECONDS * (clock.revolutions ?? 1);
}

export function timeAt(clock: Pick<Clock, 'seconds' | 'revolutions'> & Partial<Clock>, q: number): number {
  return q * loopSeconds(clock);
}

export function ease(name: unknown, x: number): number {
  switch (name ?? 'linear') {
    case 'linear':
      return x;
    case 'smooth':
    case 'through':
      return x * x * (3 - 2 * x);
    case 'in':
      return x * x * x;
    case 'out': {
      const y = 1 - x;
      return 1 - y * y * y;
    }
    case 'in-out': {
      if (x < 0.5) return 4 * x * x * x;
      const y = 2 - 2 * x;
      return 1 - (y * y * y) / 2;
    }
    case 'hold':
      return 0;
    default:
      return fail('ease', `the ease ${JSON.stringify(name)} is not one of ${EASES.join(', ')}`);
  }
}

export function checkKeyframes(keys: unknown, what: string, values: (v: unknown) => boolean = (v) => typeof v === 'number' && Number.isFinite(v)): Keyframe[] {
  if (!Array.isArray(keys) || keys.length === 0) fail('keyframes', `${what} has keyframes ${JSON.stringify(keys)}, not a list of at least one keyframe`);
  let last = -Infinity;
  for (const k of keys as unknown[]) {
    if (!Array.isArray(k) || k.length < 2 || k.length > 3) fail('keyframes', `${what} has a keyframe ${JSON.stringify(k)}, not [t, v] or [t, v, ease]`);
    const t = k[0] as unknown;
    if (typeof t !== 'number' || !Number.isFinite(t)) fail('keyframes', `${what} has a keyframe at ${JSON.stringify(t)}, not a finite time`);
    if (t < last) fail('keyframes', `${what} has keyframes whose times decrease, from ${last} to ${t}`);
    last = t;
    if (!values(k[1])) fail('keyframes', `${what} has a keyframe whose value is ${JSON.stringify(k[1])}`);
    if (k.length === 3 && (typeof k[2] !== 'string' || !EASES.includes(k[2])))
      fail('ease', `${what} has a keyframe whose ease is ${JSON.stringify(k[2])}, not one of ${EASES.join(', ')}`);
  }
  return keys as Keyframe[];
}

export interface Segment {
  i: number;
  e: number | null;
  x: number;
}

export function segmentAt(times: (i: number) => number, count: number, s: number, easeOf: (i: number) => unknown): Segment {
  let i = -1;
  let lo = 0;
  let hi = count - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (times(mid) <= s) {
      i = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (i < 0) return { i: 0, e: null, x: 0 };
  if (i === count - 1) return { i, e: null, x: 0 };
  const x = (s - times(i)) / (times(i + 1) - times(i));
  return { i, e: ease(easeOf(i + 1), x), x };
}

function slopeThrough(times: (i: number) => number, count: number, easeOf: (i: number) => unknown, value: (i: number) => number, j: number): number {
  if (j <= 0 || j >= count - 1 || easeOf(j) !== 'through' || easeOf(j + 1) !== 'through') return 0;
  const before = times(j) - times(j - 1);
  const after = times(j + 1) - times(j);
  if (before <= 0 || after <= 0) return 0;
  const a = (value(j) - value(j - 1)) / before;
  const b = (value(j + 1) - value(j)) / after;
  if (a * b <= 0) return 0;
  const [wa, wb] = [2 * after + before, after + 2 * before];
  return (wa + wb) / (wa / a + wb / b);
}

export function blendAt(times: (i: number) => number, count: number, easeOf: (i: number) => unknown, value: (i: number) => number, at: Segment): number {
  const { i, e, x } = at;
  const a = value(i);
  if (e === null) return a;
  const b = value(i + 1);
  if (easeOf(i + 1) !== 'through') return a + e * (b - a);
  const h = times(i + 1) - times(i);
  const slope = (j: number) => h * slopeThrough(times, count, easeOf, value, j);
  const y = 1 - x;
  return a + e * (b - a) + x * y * (y * slope(i) - x * slope(i + 1));
}

export function keyframesValue(keys: readonly Keyframe[], s: number): number {
  const time = (j: number) => keys[j]![0] as number;
  const easeOf = (j: number) => keys[j]![2];
  return blendAt(time, keys.length, easeOf, (j) => keys[j]![1] as number, segmentAt(time, keys.length, s, easeOf));
}

export function numberAt(value: number | { keyframes: unknown } | undefined, s: number, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value === 'number') return value;
  return keyframesValue(value.keyframes as Keyframe[], s);
}

export function opacityAt(value: Opacity | undefined, s: number, fallback = 1): number {
  return Math.min(1, Math.max(0, numberAt(value, s, fallback)));
}

export function sizeAt(value: Size | undefined, s: number, fallback: number): number {
  return Math.max(0, numberAt(value, s, fallback));
}

export function checkKeyframed(value: unknown, what: string, ok: (v: unknown) => boolean, rule = 'panel'): void {
  if (value === undefined) return;
  if (typeof value === 'number') {
    if (!ok(value)) fail(rule, `${what} is ${value}`);
    return;
  }
  if (value === null || typeof value !== 'object' || !('keyframes' in value)) fail(rule, `${what} is ${JSON.stringify(value)}, not a number or {keyframes}`);
  checkKeyframes((value as { keyframes: unknown }).keyframes, what, ok);
}

export const isOpacity = (v: unknown): boolean => typeof v === 'number' && v >= 0 && v <= 1;
export const isShare = (v: unknown): boolean => typeof v === 'number' && v >= 0 && v <= 1;
export const isPositive = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v > 0;

const angleClocks = new WeakMap<Clock, (q: number) => number>();

export function readAngle(clock: Clock, angle: (q: number) => number): Clock {
  angleClocks.set(clock, angle);
  return clock;
}

export function wraps(clock: Clock): boolean {
  return angleClocks.has(clock);
}

export function clockValue(clock: Clock, q: number): number {
  const angle = angleClocks.get(clock);
  if (angle !== undefined) return angle(q);
  if (clock.keyframes !== undefined) {
    if (clock.range !== undefined) fail('clock-keyframes', 'the clock has both a range and keyframes');
    return keyframesValue(clock.keyframes as Keyframe[], timeAt(clock, q));
  }
  if (clock.range === undefined) fail('clock-mode', 'the clock is in epoch mode but does not have a range of two numbers or keyframes');
  const [a, b] = clock.range;
  return a + q * (b - a);
}

export function planeAxes(cam: { plane?: 'xy' | 'xz' | 'yz' }): [number, number] {
  return cam.plane === 'xz' ? [0, 2] : cam.plane === 'yz' ? [1, 2] : [0, 1];
}

export type CameraKeyframe = NonNullable<Extract<Camera, { kind: '2d' }>['keyframes']>[number];

export interface CameraWindow {
  center: [number, number];
  width: number;
  height: number | null;
}

export function cameraWindow(keys: readonly CameraKeyframe[], s: number, center: (i: number) => [number, number] | null): CameraWindow | null {
  const time = (j: number) => keys[j]!.at;
  const easeOf = (j: number) => keys[j]!.ease;
  const at = segmentAt(time, keys.length, s, easeOf);
  const { i, e } = at;
  const a = keys[i]!;
  const ca = center(i);
  if (ca === null) return null;
  if (e === null) return { center: ca, width: a.width, height: a.height ?? null };
  const b = keys[i + 1]!;
  const cb = center(i + 1);
  if (cb === null) return null;
  const geo = (value: (k: CameraKeyframe) => number) => Math.exp(blendAt(time, keys.length, easeOf, (j) => Math.log(value(keys[j]!)), at));
  const near = [i - 1, i, i + 1, i + 2].map((j) => (j === i ? ca : j === i + 1 ? cb : easeOf(i + 1) === 'through' && keys[j] !== undefined ? center(j) : null));
  const along = (axis: 0 | 1) => blendAt(time, keys.length, easeOf, (j) => (near[j - i + 1] ?? (j < i ? ca : cb))[axis], at);
  return {
    center: [along(0), along(1)],
    width: geo((k) => k.width),
    height: a.height !== undefined && b.height !== undefined ? geo((k) => k.height ?? k.width) : null,
  };
}

export function checkCameraKeyframes(keys: unknown, free: boolean, what: string): void {
  if (!Array.isArray(keys) || keys.length === 0)
    fail('camera-keyframes', `${what} has keyframes ${JSON.stringify(keys)}, not a list of at least one camera keyframe`);
  let last = -Infinity;
  let heights = 0;
  for (const k of keys as CameraKeyframe[]) {
    if (k === null || typeof k !== 'object') fail('camera-keyframes', `${what} has a keyframe ${JSON.stringify(k)}, not an object`);
    if (typeof k.at !== 'number' || !Number.isFinite(k.at)) fail('camera-keyframes', `${what} has a keyframe at ${JSON.stringify(k.at)}, not a finite time`);
    if (k.at < last) fail('camera-keyframes', `${what} has keyframes whose times decrease, from ${last} to ${k.at}`);
    last = k.at;
    if (!isPositive(k.width)) fail('camera-keyframes', `${what} has a keyframe of width ${JSON.stringify(k.width)}, not a positive number`);
    if (k.height !== undefined) {
      if (!free) fail('camera-keyframes', `${what} has a keyframe with a height, which only a camera of free aspect takes`);
      if (!isPositive(k.height)) fail('camera-keyframes', `${what} has a keyframe of height ${JSON.stringify(k.height)}, not a positive number`);
      heights++;
    }
    for (const v of [k.center, k.offset]) {
      if (v !== undefined && !(Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number' && Number.isFinite(x))))
        fail('camera-keyframes', `${what} has a keyframe whose center or offset is ${JSON.stringify(v)}, not two finite numbers`);
    }
    if (k.follow === undefined && k.center === undefined) fail('camera-keyframes', `${what} has a keyframe with neither a center nor follow targets`);
    if (k.follow !== undefined) {
      if (!Array.isArray(k.follow) || k.follow.length === 0) fail('camera-keyframes', `${what} has a keyframe whose follow is not a list of targets`);
      for (const t of k.follow) {
        if (t === null || typeof t !== 'object' || !Number.isInteger(t.layer) || t.layer < 0 || !Number.isInteger(t.member) || t.member < 0)
          fail('camera-keyframes', `${what} has a follow target ${JSON.stringify(t)}, not {layer, member} of two nonnegative integers`);
      }
    }
    if (k.ease !== undefined) ease(k.ease, 0);
  }
  if (heights !== 0 && heights !== keys.length) fail('camera-keyframes', `${what} gives a height in some keys but not in all`);
}

export type CameraKeyframe3d = NonNullable<Extract<Camera, { kind: '3d' }>['keyframes']>[number];

export interface CameraView {
  center: [number, number, number];
  width: number;
  height: number;
  azimuth: number;
  elevation: number;
  stretch: number;
}

const portraitKeys = new WeakMap<readonly CameraKeyframe3d[], CameraKeyframe3d[]>();

function keysOfShape(keys: readonly CameraKeyframe3d[], portrait: boolean): readonly CameraKeyframe3d[] {
  if (!portrait || keys.every((k) => k.portrait === undefined)) return keys;
  let own = portraitKeys.get(keys);
  if (own === undefined) portraitKeys.set(keys, (own = keys.map(({ portrait: p, ...k }) => ({ ...k, ...p }) as CameraKeyframe3d)));
  return own;
}

export type FollowTarget = NonNullable<CameraKeyframe3d['follow']>;

export function cameraView(
  all: readonly CameraKeyframe3d[],
  s: number,
  target: (of: FollowTarget) => readonly [number, number, number] | null = () => null,
  portrait = false,
): CameraView {
  const keys = keysOfShape(all, portrait);
  const time = (j: number) => keys[j]!.at;
  const easeOf = (j: number) => keys[j]!.ease;
  const at = segmentAt(time, keys.length, s, easeOf);
  const { i, e } = at;
  const value = (of: (k: CameraKeyframe3d) => number) => blendAt(time, keys.length, easeOf, (j) => of(keys[j]!), at);
  const width = Math.exp(value((k) => Math.log(k.width)));
  const center = (k: CameraKeyframe3d): [number, number, number] => {
    const p = k.follow === undefined ? null : target(k.follow);
    const [x, y, z] = k.center ?? [0, 0, 0];
    return p === null ? [x!, y!, z!] : [p[0] + x!, p[1] + y!, p[2] + z!];
  };
  const a = keys[i]!;
  const b = e === null ? a : keys[i + 1]!;
  const ca = center(a);
  const cb = b === a ? ca : center(b);
  const passing = e !== null && b.ease === 'through';
  const near = passing ? [keys[i - 1], a, b, keys[i + 2]].map((k) => (k === a ? ca : k === b ? cb : k === undefined ? null : center(k))) : [];
  const zoomed = (a.follow !== undefined || b.follow !== undefined) && Math.abs(Math.log(b.width / a.width)) > 1e-6;
  const w = zoomed ? (width - a.width) / (b.width - a.width) : (e ?? 0);
  const along = (axis: 0 | 1 | 2) => (passing ? blendAt(time, keys.length, easeOf, (j) => near[j - i + 1]![axis], at) : (1 - w) * ca[axis] + w * cb[axis]);
  const height = keys.some((k) => k.height !== undefined) ? Math.exp(value((k) => Math.log(k.height ?? k.width * 1e-3))) : 0;
  return {
    center: [along(0), along(1), along(2)],
    width,
    height,
    azimuth: value((k) => k.azimuth),
    elevation: value((k) => k.elevation),
    stretch: value((k) => k.stretch ?? 1),
  };
}

function checkView3d(k: CameraKeyframe3d, what: string): void {
  const rule = 'camera-keyframes-3d';
  const number = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v);
  if (!isPositive(k.width)) fail(rule, `${what} has a keyframe of width ${JSON.stringify(k.width)}, not a positive number`);
  if (k.height !== undefined && !isPositive(k.height)) fail(rule, `${what} has a keyframe of height ${JSON.stringify(k.height)}, not a positive number`);
  if (k.stretch !== undefined && !(number(k.stretch) && k.stretch >= 0))
    fail(rule, `${what} has a keyframe of stretch ${JSON.stringify(k.stretch)}, not a nonnegative number`);
  if (k.follow === undefined && k.center === undefined) fail(rule, `${what} has a keyframe with neither a center nor a follow target`);
  if (k.center !== undefined && (!Array.isArray(k.center) || k.center.length !== 3 || !k.center.every(number)))
    fail(rule, `${what} has a keyframe whose center is ${JSON.stringify(k.center)}, not three finite numbers`);
  const t = k.follow as Record<string, unknown> | null | undefined;
  const index = (v: unknown): boolean => Number.isInteger(v) && (v as number) >= 0;
  if (t !== undefined && (t === null || typeof t !== 'object' || !(typeof t.body === 'string' || (index(t.layer) && index(t.member)))))
    fail(rule, `${what} has a follow target ${JSON.stringify(t)}, not {body} or {layer, member}`);
  if (!number(k.azimuth)) fail(rule, `${what} has a keyframe whose azimuth is ${JSON.stringify(k.azimuth)}, not a finite number of degrees`);
  if (!number(k.elevation) || Math.abs(k.elevation) > 90)
    fail(rule, `${what} has a keyframe whose elevation is ${JSON.stringify(k.elevation)}, not a number of degrees in [-90, 90]`);
}

export function checkCameraKeyframes3d(keys: unknown, what: string): void {
  const rule = 'camera-keyframes-3d';
  if (!Array.isArray(keys) || keys.length === 0) fail(rule, `${what} has keyframes ${JSON.stringify(keys)}, not a list of at least one camera keyframe`);
  const number = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v);
  let last = -Infinity;
  for (const k of keys as CameraKeyframe3d[]) {
    if (k === null || typeof k !== 'object') fail(rule, `${what} has a keyframe ${JSON.stringify(k)}, not an object`);
    if (!number(k.at)) fail(rule, `${what} has a keyframe at ${JSON.stringify(k.at)}, not a finite time`);
    if (k.at < last) fail(rule, `${what} has keyframes whose times decrease, from ${last} to ${k.at}`);
    last = k.at;
    checkView3d(k, what);
    if (k.portrait !== undefined) {
      if (k.portrait === null || typeof k.portrait !== 'object')
        fail(rule, `${what} has a keyframe whose portrait is ${JSON.stringify(k.portrait)}, not an object`);
      checkView3d({ ...k, ...k.portrait }, `${what}, for a panel higher than wide,`);
    }
    if (k.ease !== undefined) ease(k.ease, 0);
  }
}
