import type { DataStore } from '../container.js';
import { fail } from '../errors.js';
import { bound, clockRevolutions, revolutionOf, TrajectoryClock } from '../evaluate/clock.js';
import { Frames } from '../evaluate/frames.js';
import { LAGRANGE_POINTS, lagrangeWindow } from '../evaluate/lagrange.js';
import { clocked, HEAD_POINTS, hasHead, headPoints, point, vertexPosition, type Vertex } from '../evaluate/layers.js';
import type { Vec3 } from '../evaluate/types.js';
import { SetCache, type SetData } from '../evaluate/sets.js';
import type { Clock, Scene, TrajectoriesLayer } from '../scene.js';
import { INDEX_CHANNEL } from '../scene.js';

type Box6 = [number, number, number, number, number, number];

export function vertexRevolution(v: Vertex): number {
  return (v.revolution ?? 0) - (v.shifted ? 1 : 0);
}

const BLOCK_SAMPLES = 16384;

interface RevolutionStore {
  buf: Float64Array;
  done: Uint8Array;
  all: boolean;
}

export class TrajectoryGeometry {
  readonly set: SetData;
  readonly frame: string;
  readonly revolutions: number;
  readonly top: number;
  readonly invariant: boolean;
  private readonly frames: Frames;
  private readonly stores = new Map<number, RevolutionStore>();
  private box: Box6 | null = null;
  private readonly weights = new Float64Array(LAGRANGE_POINTS);

  constructor(set: SetData, frame: string, frames: Frames, revolutions = 1) {
    this.set = set;
    this.frame = frame;
    this.frames = frames;
    this.revolutions = set.periodic ? revolutions : 1;
    this.top = this.revolutions - 1;
    this.invariant = frames.requirements(set.def.frame, frame).channels.size === 0;
  }

  private storeRevolution(j: number): number {
    return this.invariant ? 0 : j;
  }

  revolutionKey(j: number): string {
    return this.invariant ? (j < this.top ? 'joined' : 'top') : String(j);
  }

  private store(j: number): RevolutionStore {
    const k = this.storeRevolution(j);
    let s = this.stores.get(k);
    if (s === undefined) {
      s = { buf: new Float64Array(3 * this.set.samples), done: new Uint8Array(this.set.trajectories), all: false };
      this.stores.set(k, s);
    }
    return s;
  }

  ensure(t: number, revolution: number | boolean): Float64Array {
    const j = revolutionNumber(revolution);
    const st = this.store(j);
    if (st.done[t] === 0) this.convert(st, t, t + 1, j);
    return st.buf;
  }

  private convert(st: RevolutionStore, first: number, end: number, j: number): void {
    const { set } = this;
    this.frames.trajectoriesInto(set, first, end, this.storeRevolution(j), this.frame, st.buf.subarray(3 * set.start(first), 3 * set.start(end)));
    st.done.fill(1, first, end);
  }

  revolutionPositions(j: number): Float64Array {
    const st = this.store(j);
    if (!st.all) {
      const { set } = this;
      for (let first = 0, end = 0; first < set.trajectories; first = end) {
        while (end < set.trajectories && (end === first || set.start(end + 1) - set.start(first) <= BLOCK_SAMPLES)) end++;
        this.convert(st, first, end, j);
      }
      st.all = true;
    }
    return st.buf;
  }

  get positions(): Float64Array {
    return this.revolutionPositions(0);
  }

  get shifted(): Float64Array | null {
    return this.set.periodic ? this.revolutionPositions(-1) : null;
  }

  trajectory(t: number, revolution: number | boolean): Float64Array {
    const buf = this.ensure(t, revolution);
    const s = this.set.start(t);
    return buf.subarray(3 * s, 3 * (s + this.set.count(t)));
  }

  gpuSample(t: number, revolution: number, i: number, out: { [i: number]: number }, o = 0): void {
    const joint = i === this.set.count(t) - 1 && revolution < this.top;
    const buf = this.ensure(t, joint ? revolution + 1 : revolution);
    const a = 3 * (this.set.start(t) + (joint ? 0 : i));
    out[o] = buf[a]!;
    out[o + 1] = buf[a + 1]!;
    out[o + 2] = buf[a + 2]!;
  }

  bounds(t?: number): Box6 {
    if (t === undefined && this.box !== null) return this.box;
    const b: Box6 = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let j = 0; j <= (this.invariant ? 0 : this.top); j++) {
      const p = t === undefined ? this.revolutionPositions(j) : this.trajectory(t, j);
      for (let i = 0; i < p.length; i += 3) {
        for (let c = 0; c < 3; c++) {
          const v = p[i + c]!;
          if (v < b[c]!) b[c] = v;
          if (v > b[c + 3]!) b[c + 3] = v;
        }
      }
    }
    if (t === undefined) this.box = b;
    return b;
  }

  vertex(t: number, v: Vertex, out: { [i: number]: number }, o = 0): void {
    const buf = this.ensure(t, vertexRevolution(v));
    const s = this.set.start(t);
    if ('sample' in v) {
      const a = 3 * (s + v.sample);
      out[o] = buf[a]!;
      out[o + 1] = buf[a + 1]!;
      out[o + 2] = buf[a + 2]!;
      return;
    }
    if (this.set.lagrange) {
      lagrangeInto(buf, s + lagrangeWindow(v.k, v.w, this.set.count(t), this.weights), this.weights, out, o);
      return;
    }
    const a = 3 * (s + v.k);
    const w = v.w;
    for (let c = 0; c < 3; c++) out[o + c] = (1 - w) * buf[a + c]! + w * buf[a + 3 + c]!;
  }
}

const revolutionNumber = (revolution: number | boolean): number => (revolution === true ? -1 : revolution === false ? 0 : revolution);

export class TrajectoryReadings {
  readonly channel: string;
  readonly clocks: TrajectoryClock[];
  readonly u: Float64Array;

  constructor(set: SetData, channel: string) {
    this.channel = channel;
    this.clocks = [];
    this.u = new Float64Array(set.samples);
    for (let t = 0; t < set.trajectories; t++) {
      const tc = new TrajectoryClock(set, t, channel);
      const s = set.start(t);
      for (let i = 0; i < tc.m; i++) this.u[s + i] = tc.at(i);
      this.clocks.push(tc);
    }
  }
}

function lagrangeInto(buf: Float64Array, first: number, weights: Float64Array, out: { [i: number]: number }, o: number): void {
  let x = 0;
  let y = 0;
  let z = 0;
  for (let j = 0; j < LAGRANGE_POINTS; j++) {
    const a = 3 * (first + j);
    const l = weights[j]!;
    x += l * buf[a]!;
    y += l * buf[a + 1]!;
    z += l * buf[a + 2]!;
  }
  out[o] = x;
  out[o + 1] = y;
  out[o + 2] = z;
}

export class GeometryCache {
  readonly scene: Scene;
  readonly sets: SetCache;
  readonly frames: Frames;
  private readonly geometries = new Map<string, TrajectoryGeometry>();
  private readonly readingsBy = new Map<string, TrajectoryReadings>();
  private readonly bodyTrails = new Map<string, BodyTrailTable>();

  readonly data: DataStore;

  constructor(scene: Scene, data: DataStore) {
    this.scene = scene;
    this.data = data;
    this.sets = new SetCache(scene, data);
    this.frames = new Frames(scene, this.sets);
  }

  release(): void {
    this.geometries.clear();
    this.readingsBy.clear();
    this.bodyTrails.clear();
  }

  shareColumns(): void {
    const sets = [...this.geometries.values()].filter((g) => !g.invariant).map((g) => g.set);
    this.frames.share(sets.filter((set, i) => sets.indexOf(set) !== i));
  }

  dropColumns(): void {
    this.frames.share([]);
  }

  bytes(name: string): Uint8Array {
    if (!this.data.has(name)) fail('body', `the data container does not contain array ${JSON.stringify(name)}`);
    const v = this.data.array(name);
    if (v.dtype !== 'uint8') fail('body', `array ${name} contains ${v.dtype}, not the uint8 bytes of an image`);
    return v.data as Uint8Array;
  }

  geometry(setId: string, frame: string): TrajectoryGeometry {
    const key = `${setId}\0${frame}`;
    let g = this.geometries.get(key);
    if (!g) {
      g = new TrajectoryGeometry(this.sets.get(setId), frame, this.frames, clockRevolutions(this.scene.clock));
      this.geometries.set(key, g);
    }
    return g;
  }

  hasChannel(setId: string, channel: string): boolean {
    return channel === INDEX_CHANNEL || this.sets.get(setId).hasChannel(channel);
  }

  readings(setId: string, channel: string): TrajectoryReadings {
    const key = `${setId}\0${channel}`;
    let r = this.readingsBy.get(key);
    if (!r) {
      r = new TrajectoryReadings(this.sets.get(setId), channel);
      this.readingsBy.set(key, r);
    }
    return r;
  }

  bodyTrail(bodyId: string, display: string, setId: string, trajectory: number): BodyTrailTable {
    const key = `${bodyId}\0${display}\0${setId}\0${trajectory}`;
    let t = this.bodyTrails.get(key);
    if (!t) {
      t = new BodyTrailTable(this.frames, bodyId, display, this.sets.get(setId), trajectory);
      this.bodyTrails.set(key, t);
    }
    return t;
  }
}

export function channelAtReading(set: SetData, tc: TrajectoryClock, trajectory: number, channel: string, clock: Clock, q: number, hold = false): number {
  const revolutions = clockRevolutions(clock);
  const at = revolutionOf(revolutions * bound(tc.reading(clock, q))!, revolutions);
  const { k, w } = tc.locate(at.u);
  if (hold) return set.channelAt(channel, trajectory, w >= 1 ? k + 1 : k, false, at.revolution);
  return (1 - w) * set.channelAt(channel, trajectory, k, false, at.revolution) + w * set.channelAt(channel, trajectory, k + 1, false, at.revolution);
}

const identity = (x: number): number => x;

const FAR = 1 << 20;

export const EMPTY_RANGE: readonly [number, number, number, number] = [FAR, 0, -FAR, 0];

export const fullRange = (top: number): [number, number, number, number] => [0, -1, top, 2];

export interface LoopSpan {
  range: [number, number, number, number];
  revolutions: [number, number] | null;
  pieces: [Vertex, Vertex][];
}

function search(tc: TrajectoryClock, x: number, orEqual: boolean, round: (x: number) => number): number {
  let lo = 0;
  let hi = tc.m;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const r = round(tc.at(mid));
    if (r > x || (orEqual && r === x)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export function segmentShown(range: readonly [number, number, number, number], revolution: number, ui: number, uj: number): boolean {
  return (revolution > range[0] || (revolution === range[0] && range[1] < ui)) && (revolution < range[2] || (revolution === range[2] && uj < range[3]));
}

export function loopSpan(tc: TrajectoryClock, ua: number, ub: number, revolutions: number, round: (x: number) => number = identity): LoopSpan {
  const plain = sampleSpan(tc, ua, ub, revolutions, round);
  if (!tc.lagrange || ua === ub) return plain;
  const a = revolutionOf(ua, revolutions);
  const b = revolutionOf(ub, revolutions);
  const lo = a.revolution === b.revolution ? a.u : 0;
  const extra = headPoints(tc, lo, b.u, b.revolution);
  if (extra.length === 0) return plain;
  const cut = sampleSpan(tc, ua, b.revolution + tc.at(extra[0]!.k + 1), revolutions, round);
  const tail = cut.pieces.length === 2;
  const from = tail ? cut.pieces[1]![0] : cut.pieces[0]![0];
  const chain: Vertex[] = [from];
  const after = tail && 'sample' in from ? from.sample + 1 : 0;
  let e = 0;
  for (let i = after; i < tc.m; i++) {
    const ui = tc.at(i);
    if (ui <= lo) continue;
    if (ui >= b.u) break;
    while (e < extra.length && extra[e]!.k < i) chain.push(extra[e++]!);
    chain.push({ sample: i, shifted: false, revolution: b.revolution });
  }
  while (e < extra.length) chain.push(extra[e++]!);
  chain.push(point(tc, b.u, false, b.revolution));
  const pieces: [Vertex, Vertex][] = tail ? [cut.pieces[0]!] : [];
  for (let j = 0; j + 1 < chain.length; j++) pieces.push([chain[j]!, chain[j + 1]!]);
  return { range: cut.range, revolutions: cut.revolutions, pieces };
}

function sampleSpan(tc: TrajectoryClock, ua: number, ub: number, revolutions: number, round: (x: number) => number): LoopSpan {
  if (ua === ub) return { range: [...EMPTY_RANGE], revolutions: null, pieces: [] };
  const top = revolutions - 1;
  const a = revolutionOf(ua, revolutions);
  const b = revolutionOf(ub, revolutions);
  const start = point(tc, a.u, false, a.revolution);
  const end = point(tc, b.u, false, b.revolution);
  const jA = a.revolution;
  const uA = round(a.u);
  let jB = b.revolution;
  let uB = round(b.u);
  if (uB === 0) (jB--, (uB = 1));
  const range: [number, number, number, number] = [jA, uA, jB, uB];
  const r = (i: number) => round(tc.at(i));
  const last = (j: number) => (j < top ? tc.m - 2 : tc.m - 1);
  const upper = (j: number, x: number) => j < jB || (j === jB && x < uB);
  const lower = (j: number, x: number) => j > jA || (j === jA && uA < x);
  const i0 = search(tc, uA, false, round);
  let first: [number, number] | null = i0 <= last(jA) ? [jA, i0] : jA < top ? [jA + 1, 0] : null;
  if (first !== null && !upper(first[0], r(first[1]))) first = null;
  const i1 = Math.min(search(tc, uB, true, round) - 1, last(jB));
  let final: [number, number] | null = i1 >= 0 ? [jB, i1] : null;
  if (final !== null && !lower(final[0], r(final[1]))) final = null;
  if (first === null || final === null || first[0] > final[0] || (first[0] === final[0] && first[1] > final[1])) {
    return { range, revolutions: null, pieces: [[start, end]] };
  }
  const pieces: [Vertex, Vertex][] = [
    [start, { sample: first[1], shifted: false, revolution: first[0] }],
    [{ sample: final[1], shifted: false, revolution: final[0] }, end],
  ];
  const same = first[0] === final[0] && first[1] === final[1];
  return { range, revolutions: same ? null : [first[0], final[1] === 0 ? final[0] - 1 : final[0]], pieces };
}

export interface Reveal extends LoopSpan {
  hidden: boolean;
  reading: number | null;
  loop: number | null;
  head: Vertex | null;
}

export interface RevealSpec {
  reveal: 'none' | 'grow' | 'trail';
  fraction: number;
  before?: 'clamp' | 'hidden';
  after?: 'clamp' | 'hidden';
  head: boolean;
  periodic: boolean;
  revolutions: number;
}

export function needsReading(layer: TrajectoriesLayer, clock: Clock): boolean {
  return (layer.reveal ?? 'none') !== 'none' || hasHead(layer) || (clock.mode === 'epoch' && (layer.before === 'hidden' || layer.after === 'hidden'));
}

export function revealSpec(layer: TrajectoriesLayer, periodic: boolean, revolutions = 1): RevealSpec {
  return {
    reveal: layer.reveal ?? 'none',
    fraction: layer.trail?.fraction ?? 1,
    before: layer.before,
    after: layer.after,
    head: hasHead(layer),
    periodic,
    revolutions: periodic ? revolutions : 1,
  };
}

export function revealTrajectory(tc: TrajectoryClock | null, clock: Clock, q: number, spec: RevealSpec, round: (x: number) => number = identity): Reveal {
  const n = spec.revolutions;
  const full = { range: fullRange(n - 1), revolutions: [0, n - 1] as [number, number], pieces: [] };
  if (tc === null) return { hidden: false, reading: null, loop: null, head: null, ...full };
  const u = bound(tc.reading(clock, q), spec.before, spec.after);
  if (u === null) return { hidden: true, reading: null, loop: null, head: null, range: [...EMPTY_RANGE], revolutions: null, pieces: [] };
  const U = n * u;
  const at = revolutionOf(U, n);
  const head = spec.head ? point(tc, at.u, false, at.revolution) : null;
  if (spec.reveal === 'none') return { hidden: false, reading: u, loop: U, head, ...full };
  let tail = spec.reveal === 'grow' ? 0 : U - n * spec.fraction;
  if (tail < 0 && !spec.periodic) tail = 0;
  return { hidden: false, reading: u, loop: U, head, ...loopSpan(tc, tail, U, n, round) };
}

export function segmentCount(set: SetData): number {
  return set.samples - set.trajectories;
}

export function firstSegment(set: SetData, t: number): number {
  return set.start(t) - t;
}

function eachSegment(set: SetData, f: (j: number, s: number) => void): void {
  let j = 0;
  for (let t = 0; t < set.trajectories; t++) {
    const s = set.start(t);
    const m = set.count(t);
    for (let i = 0; i + 1 < m; i++) f(j++, s + i);
  }
}

export function pairs(set: SetData, values: ArrayLike<number>, k: number, out: Float32Array = new Float32Array(2 * k * segmentCount(set))): Float32Array {
  eachSegment(set, (j, s) => {
    for (let c = 0; c < k; c++) {
      out[2 * k * j + c] = values[k * s + c]!;
      out[2 * k * j + k + c] = values[k * (s + 1) + c]!;
    }
  });
  return out;
}

export function slicePairs(values: ArrayLike<number>, k: number, s: number, m: number): Float32Array {
  const out = new Float32Array(2 * k * (m - 1));
  for (let i = 0; i + 1 < m; i++) {
    for (let c = 0; c < k; c++) {
      out[2 * k * i + c] = values[k * (s + i) + c]!;
      out[2 * k * i + k + c] = values[k * (s + i + 1) + c]!;
    }
  }
  return out;
}

function writeTrajectoryPairs(g: TrajectoryGeometry, t: number, revolution: number, out: Float32Array, j: number): void {
  const m = g.set.count(t);
  const own = g.ensure(t, revolution);
  const first = 3 * g.set.start(t);
  for (let a = first, o = 6 * j; a < first + 3 * (m - 1); a += 3, o += 6) {
    out[o] = own[a]!;
    out[o + 1] = own[a + 1]!;
    out[o + 2] = own[a + 2]!;
    out[o + 3] = own[a + 3]!;
    out[o + 4] = own[a + 4]!;
    out[o + 5] = own[a + 5]!;
  }
  if (m > 1 && revolution < g.top) g.gpuSample(t, revolution, m - 1, out, 6 * (j + m - 2) + 3);
}

export function revolutionPairs(g: TrajectoryGeometry, revolution: number): Float32Array {
  const out = new Float32Array(6 * segmentCount(g.set));
  g.revolutionPositions(revolution);
  if (revolution < g.top) g.revolutionPositions(revolution + 1);
  for (let t = 0; t < g.set.trajectories; t++) writeTrajectoryPairs(g, t, revolution, out, firstSegment(g.set, t));
  return out;
}

export function trajectoryRevolutionPairs(g: TrajectoryGeometry, t: number, revolution: number): Float32Array {
  const out = new Float32Array(6 * (g.set.count(t) - 1));
  writeTrajectoryPairs(g, t, revolution, out, 0);
  return out;
}

export function vertexReading(tc: TrajectoryClock, v: Vertex): number {
  const u = 'sample' in v ? tc.at(v.sample) : (1 - v.w) * tc.at(v.k) + v.w * tc.at(v.k + 1);
  return u + vertexRevolution(v);
}

export function pairReadings(set: SetData, u: Float64Array): Float32Array {
  const out = new Float32Array(4 * segmentCount(set));
  eachSegment(set, (j, s) => {
    out[4 * j] = out[4 * j + 2] = u[s]!;
    out[4 * j + 1] = out[4 * j + 3] = u[s + 1]!;
  });
  return out;
}

export function readingPairs(u: ArrayLike<number>, s: number, m: number): Float32Array {
  const out = new Float32Array(4 * (m - 1));
  for (let i = 0; i + 1 < m; i++) {
    out[4 * i] = out[4 * i + 2] = u[s + i]!;
    out[4 * i + 1] = out[4 * i + 3] = u[s + i + 1]!;
  }
  return out;
}

export function pairTrajectories(set: SetData): Float32Array {
  const out = new Float32Array(2 * segmentCount(set));
  let j = 0;
  for (let t = 0; t < set.trajectories; t++) for (let i = 0; i + 1 < set.count(t); i++, j++) out[2 * j] = out[2 * j + 1] = t;
  return out;
}

export class BodyTrailTable {
  readonly m: number;
  readonly invariant: boolean;
  private readonly revolutions = new Map<number, Float64Array>();
  private readonly weights = new Float64Array(LAGRANGE_POINTS);

  constructor(
    private readonly frames: Frames,
    private readonly body: string,
    private readonly display: string,
    private readonly set: SetData,
    private readonly trajectory: number,
  ) {
    this.m = set.count(trajectory);
    this.invariant = frames.bodyRequirements(body, display).channels.size === 0;
  }

  revolution(j: number): Float64Array {
    const k = this.invariant ? 0 : j;
    let buf = this.revolutions.get(k);
    if (buf === undefined) {
      buf = this.frames.bodyPositions(this.body, this.display, this.set, this.trajectory, k);
      this.revolutions.set(k, buf);
    }
    return buf;
  }

  vertex(v: Vertex, out: { [i: number]: number }, o = 0): void {
    if ('sample' in v) {
      const buf = this.revolution(vertexRevolution(v));
      const a = 3 * v.sample;
      out[o] = buf[a]!;
      out[o + 1] = buf[a + 1]!;
      out[o + 2] = buf[a + 2]!;
      return;
    }
    if (this.set.lagrange && v.clock === undefined) {
      const buf = this.revolution(vertexRevolution(v));
      lagrangeInto(buf, lagrangeWindow(v.k, v.w, this.m, this.weights), this.weights, out, o);
      return;
    }
    const { frames, body, display, set, trajectory } = this;
    const p = vertexPosition(v, set, trajectory, (ctx) => frames.bodyPosition(body, display, ctx));
    out[o] = p[0];
    out[o + 1] = p[1];
    out[o + 2] = p[2];
  }

  axes(v: Vertex, radius: number): [Vec3, Vec3, Vec3] {
    const { frames, body, display, set, trajectory } = this;
    const p = vertexPosition(v, set, trajectory, (ctx) => frames.bodyPosition(body, display, ctx));
    const axis = (j: number): Vec3 => {
      const q = vertexPosition(v, set, trajectory, (ctx) => frames.bodyPosition(body, display, ctx, j, radius));
      return [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
    };
    return [axis(0), axis(1), axis(2)];
  }

  polyline(tc: TrajectoryClock, channel: string, ua: number, ub: number, revolutions: number, out: Float32Array): number {
    let n = 0;
    const put = (v: Vertex) => {
      this.vertex(clocked(tc, channel, v), out, 3 * n);
      n++;
    };
    const a = revolutionOf(ua, revolutions);
    if (ua === ub) {
      put(point(tc, a.u, false, a.revolution));
      return n;
    }
    const b = revolutionOf(ub, revolutions);
    const copy = (j: number, i0: number, i1: number) => {
      if (i1 > i0) {
        const buf = this.revolution(j);
        for (let a = 3 * i0, b = 3 * n; a < 3 * i1; a++, b++) out[b] = buf[a]!;
        n += i1 - i0;
      }
    };
    const run = (j: number, lo: number, hi: number) => copy(j, search(tc, lo, false, identity), search(tc, hi, true, identity));
    const toHead = (lo: number) => {
      let i = search(tc, lo, false, identity);
      const i1 = search(tc, b.u, true, identity);
      for (const v of headPoints(tc, lo, b.u, b.revolution)) {
        const k = Math.min(v.k + 1, i1);
        copy(b.revolution, i, k);
        i = Math.max(i, k);
        put(v);
      }
      copy(b.revolution, i, i1);
    };
    if (a.revolution === b.revolution) {
      put(point(tc, a.u, false, a.revolution));
      toHead(a.u);
      put(point(tc, b.u, false, b.revolution));
      return n;
    }
    put(point(tc, a.u, false, a.revolution));
    run(a.revolution, a.u, 1);
    for (let j = a.revolution + 1; j < b.revolution; j++) {
      put(point(tc, 0, false, j));
      run(j, 0, 1);
    }
    put(point(tc, 0, false, b.revolution));
    if (b.u === 0) return n;
    toHead(0);
    put(point(tc, b.u, false, b.revolution));
    return n;
  }
}

export function trailCapacity(m: number, revolutions: number, fraction: number): number {
  return (Math.ceil(revolutions * fraction) + 2) * (m + 1) + 2 + HEAD_POINTS;
}
