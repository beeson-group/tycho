import { fail } from '../errors.js';
import type { DataStore } from '../container.js';
import {
  INDEX_CHANNEL,
  type ArrowLayer,
  type BodyLayer,
  type Clock,
  type LabelLayer,
  type InsetBoxLayer,
  type MorphCoord,
  type MorphLayer,
  type Panel,
  type Points2dValue,
  type PointsLayer,
  type StarsLayer,
  type SurfaceLayer,
  type TrajectoriesLayer,
} from '../scene.js';
import { bound, clockRevolutions, revolutionOf, layerClock, TrajectoryClock } from './clock.js';
import { ZETA_MAX_TERMS, conformalExp, evalRationalS, evalRationalZ, impulseInvariantZ, mapHeight, zeta } from './complex.js';
import { LAGRANGE_POINTS, lagrangeWindow } from './lagrange.js';
import { scalarValue, type ClockAt, type Context, type Frames, type Track } from './frames.js';
import type { PanelScope } from './resolve.js';
import { inputDef, inputValue, members, insetBoxTarget, shownCamera } from './resolve.js';
import { checkKeyframed, clockValue, isOpacity, numberAt, opacityAt, timeAt } from './timeline.js';
import type { SetData } from './sets.js';
import type {
  ArrowLayerResult,
  ArrowMemberResult,
  BodyLayerResult,
  LabelLayerResult,
  MemberResult,
  InsetBoxLayerResult,
  MorphLayerResult,
  MorphLineResult,
  MorphRegionResult,
  PointsLayerResult,
  StarsLayerResult,
  SurfaceLayerResult,
  TrajectoriesLayerResult,
  Vec3,
} from './types.js';

export type Vertex = { sample: number; shifted: boolean; revolution?: number } | BlendVertex;
export type BlendVertex = { k: number; w: number; shifted: boolean; revolution?: number; clock?: ClockAt };

export function point(tc: TrajectoryClock, u: number, shifted: boolean, revolution = 0): BlendVertex {
  const { k, w } = tc.locate(u);
  return { k, w, shifted, revolution };
}

export const HEAD_POINTS = 17;

export function headPoints(tc: TrajectoryClock, ua: number, ub: number, revolution = 0): BlendVertex[] {
  const out: BlendVertex[] = [];
  if (!tc.lagrange) return out;
  const xa = ua * (tc.m - 1);
  const xb = ub * (tc.m - 1);
  for (let j = 0; j < HEAD_POINTS; j++) {
    const x = xb - 2 ** -j;
    if (x <= xa || Number.isInteger(x)) continue;
    const k = Math.floor(x);
    out.push({ k, w: x - k, shifted: false, revolution });
  }
  return out;
}

export function polyline(tc: TrajectoryClock, ua: number, ub: number, revolution = 0, toHead = true): Vertex[] {
  if (ua === ub) return [point(tc, ua, false, revolution)];
  const out: Vertex[] = [point(tc, ua, false, revolution)];
  const extra = toHead ? headPoints(tc, ua, ub, revolution) : [];
  let e = 0;
  for (let i = 0; i < tc.m; i++) {
    while (e < extra.length && extra[e]!.k < i) out.push(extra[e++]!);
    const ui = tc.at(i);
    if (ua < ui && ui < ub) out.push({ sample: i, shifted: false, revolution });
  }
  while (e < extra.length) out.push(extra[e++]!);
  out.push(point(tc, ub, false, revolution));
  return out;
}

export function loopPolyline(tc: TrajectoryClock, ua: number, ub: number, revolutions: number): Vertex[] {
  const a = revolutionOf(ua, revolutions);
  const b = revolutionOf(ub, revolutions);
  if (a.revolution === b.revolution) return polyline(tc, a.u, b.u, a.revolution);
  const out = polyline(tc, a.u, 1, a.revolution, false).slice(0, -1);
  for (let j = a.revolution + 1; j < b.revolution; j++) out.push(...polyline(tc, 0, 1, j, false).slice(0, -1));
  out.push(...polyline(tc, 0, b.u, b.revolution));
  return out;
}

export function whole(m: number, revolutions: number, periodic: boolean): Vertex[] {
  const n = periodic ? revolutions : 1;
  const out: Vertex[] = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < (j === n - 1 ? m : m - 1); i++) out.push({ sample: i, shifted: false, revolution: j });
  return out;
}

export function trail(tc: TrajectoryClock, loopReading: number, revolutions: number, fraction: number, periodic: boolean): Vertex[] {
  let tail = loopReading - revolutions * fraction;
  if (tail < 0 && !periodic) tail = 0;
  return loopPolyline(tc, tail, loopReading, revolutions);
}

export function hasHead(layer: TrajectoriesLayer): boolean {
  return layer.head === true || (typeof layer.head === 'object' && layer.head !== null);
}

const lagrangeWeights = new Float64Array(LAGRANGE_POINTS);

export function vertexPosition(v: Vertex, set: SetData, trajectory: number, f: (ctx: Context) => Vec3): Vec3 {
  const revolution = v.revolution ?? 0;
  if ('sample' in v) return f({ set, trajectory, sample: v.sample, shifted: v.shifted, revolution });
  if (set.lagrange) {
    if (v.clock !== undefined) return f({ set, trajectory, sample: v.k, w: v.w, shifted: v.shifted, revolution, clock: v.clock });
    const first = lagrangeWindow(v.k, v.w, set.count(trajectory), lagrangeWeights);
    const ctx: Context = { set, trajectory, sample: first, shifted: v.shifted, revolution };
    let x = 0;
    let y = 0;
    let z = 0;
    for (let j = 0; j < LAGRANGE_POINTS; j++) {
      ctx.sample = first + j;
      const p = f(ctx);
      const l = lagrangeWeights[j]!;
      x += l * p[0];
      y += l * p[1];
      z += l * p[2];
    }
    return [x, y, z];
  }
  const a = f({ set, trajectory, sample: v.k, shifted: v.shifted, revolution, clock: v.clock });
  const b = f({ set, trajectory, sample: v.k + 1, shifted: v.shifted, revolution, clock: v.clock });
  const w = v.w;
  return [(1 - w) * a[0] + w * b[0], (1 - w) * a[1] + w * b[1], (1 - w) * a[2] + w * b[2]];
}

export interface LayerEnv {
  scope: PanelScope;
  frames: Frames;
  clock: Clock;
  channel: string;
  q: number;
  display: string;
  base?: LayerEnv;
}

export function layerEnv(env: LayerEnv, layer: { clock?: TrajectoriesLayer['clock'] }): LayerEnv {
  if (layer.clock === undefined) return env;
  const base = env.base ?? env;
  const clock = layerClock(base.clock, layer.clock, base.frames, base.channel);
  return { ...base, clock, channel: clock.channels[0]!, base };
}

export type Reference = { set: SetData; trajectory: number } | null;

export function referencePoint(
  env: LayerEnv,
  reference: NonNullable<Reference>,
  tc?: TrajectoryClock,
): { tc: TrajectoryClock; loopReading: number; at: BlendVertex } {
  env = env.base ?? env;
  tc ??= new TrajectoryClock(reference.set, reference.trajectory, env.channel);
  const revolutions = clockRevolutions(env.clock);
  const loopReading = revolutions * bound(tc.reading(env.clock, env.q))!;
  const revolution = revolutionOf(loopReading, revolutions);
  const at = point(tc, revolution.u, false, revolution.revolution);
  if (env.clock.mode === 'epoch') at.clock = { channel: env.channel, value: clockValue(env.clock, env.q) };
  return { tc, loopReading, at };
}

export function clocked(tc: TrajectoryClock, channel: string, v: Vertex): Vertex {
  return 'sample' in v ? v : { ...v, clock: { channel, value: tc.value(v.k, v.w) } };
}

export function referenceContexts(reference: NonNullable<Reference>, at: BlendVertex): { a: Context; b: Context; w: number } {
  const revolution = at.revolution ?? 0;
  const { set, trajectory } = reference;
  const clock = at.clock;
  return {
    a: { set, trajectory, sample: at.k, shifted: false, revolution, clock },
    b: { set, trajectory, sample: at.k + 1, shifted: false, revolution, clock },
    w: at.w,
  };
}

export function trajectoriesLayer(env: LayerEnv, layer: TrajectoriesLayer, set: SetData | null, reference: Reference = null): TrajectoriesLayerResult {
  if (set === null) return { kind: 'trajectories', set: null, members: [] };
  const reveal = layer.reveal ?? 'none';
  if (!['none', 'grow', 'trail'].includes(reveal)) fail('panel', `a trajectories layer's reveal is ${JSON.stringify(reveal)}, not none, grow, or trail`);
  for (const key of ['before', 'after'] as const) {
    if (layer[key] !== undefined && layer[key] !== 'clamp' && layer[key] !== 'hidden')
      fail('before-after', `a trajectories layer's ${key} is ${JSON.stringify(layer[key])}, not clamp or hidden`);
  }
  if (reveal === 'trail') layerTrailFraction(layer, env);
  const context = layer.read_from ?? 'own';
  if (context !== 'own' && context !== 'reference') fail('read-from', `a trajectories layer's read_from is ${JSON.stringify(context)}, not own or reference`);
  const revolutions = clockRevolutions(env.clock);
  const from = set.def.frame;
  let f = (ctx: Context): Vec3 => env.frames.transform(set.position(ctx.trajectory, ctx.sample), from, env.display, ctx);
  const blended = context === 'reference' && reference !== null ? referenceContexts(reference, referencePoint(env, reference).at) : null;
  if (blended !== null) {
    const { a, b, w } = blended;
    f = (ctx: Context): Vec3 => {
      const p = set.position(ctx.trajectory, ctx.sample);
      const pa = env.frames.transform(p, from, env.display, a);
      const pb = env.frames.transform(p, from, env.display, b);
      return [(1 - w) * pa[0] + w * pb[0], (1 - w) * pa[1] + w * pb[1], (1 - w) * pa[2] + w * pb[2]];
    };
  }
  const head = hasHead(layer);
  const needsReading = reveal !== 'none' || head || (env.clock.mode === 'epoch' && (layer.before === 'hidden' || layer.after === 'hidden'));
  if (needsReading && revolutions > 1 && !set.periodic)
    fail('revolutions', `a reading is taken on trajectory set ${set.id}, which is not periodic, and the clock has ${revolutions} revolutions`);
  const out: MemberResult[] = [];
  for (const t of members(env.scope, layer.members, set)) {
    const vertices: Vertex[] = [];
    let u: number | null = null;
    let tc: TrajectoryClock | null = null;
    if (needsReading) {
      tc = new TrajectoryClock(set, t, env.channel);
      u = bound(tc.reading(env.clock, env.q), layer.before, layer.after);
    }
    const hidden = (needsReading && u === null) || (context === 'reference' && blended === null);
    const loopReading = revolutions * (u ?? 0);
    if (!hidden) {
      if (reveal === 'none') vertices.push(...whole(set.count(t), revolutions, set.periodic));
      else if (reveal === 'grow') vertices.push(...loopPolyline(tc!, 0, loopReading, revolutions));
      else vertices.push(...trail(tc!, loopReading, revolutions, layerTrailFraction(layer, env), set.periodic));
    }
    const m: MemberResult = { index: t, line: vertices.map((v) => vertexPosition(v, set, t, f)) };
    if (head) {
      const at = revolutionOf(loopReading, revolutions);
      m.head = hidden ? null : vertexPosition(point(tc!, at.u, false, at.revolution), set, t, f);
    }
    out.push(m);
  }
  return { kind: 'trajectories', set: set.id, members: out };
}

export function arrowParts(layer: ArrowLayer): { vector: string[]; scale: ArrowLayer['scale'] & {} } {
  const vector = layer.vector as unknown;
  if (!Array.isArray(vector) || vector.length < 2 || vector.length > 3 || !vector.every((c) => typeof c === 'string'))
    fail('arrow', `an arrow layer's vector is ${JSON.stringify(vector)}, not two or three channel names`);
  if (vector.includes(INDEX_CHANNEL)) fail('arrow', `${INDEX_CHANNEL} is not allowed in the vector of an arrow layer`);
  const scale = layer.scale ?? 1;
  if (typeof scale === 'object' && scale !== null && 'channel' in scale)
    fail('arrow', 'the scale of an arrow layer takes a number or an attribute, not a channel');
  return { vector: vector as string[], scale };
}

export function arrowLayer(env: LayerEnv, layer: ArrowLayer, set: SetData | null, clocks?: (t: number) => TrajectoryClock): ArrowLayerResult {
  const { vector, scale } = arrowParts(layer);
  for (const key of ['before', 'after'] as const) {
    if (layer[key] !== undefined && layer[key] !== 'clamp' && layer[key] !== 'hidden')
      fail('before-after', `an arrow layer's ${key} is ${JSON.stringify(layer[key])}, not clamp or hidden`);
  }
  if (set === null) return { kind: 'arrow', set: null, members: [] };
  for (const name of vector)
    if (!set.hasChannel(name)) fail('arrow', `trajectory set ${set.id} lacks channel ${JSON.stringify(name)} of an arrow layer's vector`);
  const revolutions = clockRevolutions(env.clock);
  if (revolutions > 1 && !set.periodic)
    fail('revolutions', `a reading is taken on trajectory set ${set.id}, which is not periodic, and the clock has ${revolutions} revolutions`);
  const from = set.def.frame;
  const channels = vector.map((name) => set.channel(name));
  const out: ArrowMemberResult[] = [];
  for (const t of members(env.scope, layer.members, set)) {
    const tc = clocks ? clocks(t) : new TrajectoryClock(set, t, env.channel);
    const u = bound(tc.reading(env.clock, env.q), layer.before, layer.after);
    if (u === null) {
      out.push({ index: t, base: null, tip: null });
      continue;
    }
    const s = scalarValue(scale, { set, trajectory: t, sample: 0, shifted: false, revolution: 0 });
    const first = set.start(t);
    const base = (ctx: Context): Vec3 => env.frames.transform(set.position(ctx.trajectory, ctx.sample), from, env.display, ctx);
    const tip = (ctx: Context): Vec3 => {
      const p = set.position(ctx.trajectory, ctx.sample);
      for (let j = 0; j < channels.length; j++) p[j]! += s * channels[j]![first + ctx.sample]!;
      return env.frames.transform(p, from, env.display, ctx);
    };
    const at = revolutionOf(revolutions * u, revolutions);
    const v = point(tc, at.u, false, at.revolution);
    out.push({ index: t, base: vertexPosition(v, set, t, base), tip: vertexPosition(v, set, t, tip) });
  }
  return { kind: 'arrow', set: set.id, members: out };
}

export function checkInsetBoxPanel(
  scene: { panels: Record<string, { kind?: string; camera?: { kind: string } } | undefined> },
  host: string,
  layer: InsetBoxLayer,
): void {
  const panel = layer.panel as unknown;
  if (typeof panel !== 'string' || !Object.hasOwn(scene.panels, panel))
    fail('inset-box', `an inset_box layer names ${JSON.stringify(panel)}, which is not a declared panel`);
  if (panel === host) fail('inset-box', `an inset_box layer of panel ${host} names its own panel`);
  if (scene.panels[panel]!.kind !== undefined) fail('inset-box', `an inset_box layer names panel ${panel}, which is a parameter panel`);
  if ((scene.panels[panel]!.camera?.kind ?? '2d') !== '2d') fail('inset-box', `an inset_box layer names panel ${panel}, whose camera is not a 2d camera`);
}

export function insetBoxLayer(env: LayerEnv, layer: InsetBoxLayer, reference: Reference): InsetBoxLayerResult {
  checkInsetBoxPanel(env.scope.scene, env.scope.panel.panel, layer);
  const result: InsetBoxLayerResult = { kind: 'inset_box', panel: layer.panel, shown_panel: null, frame: null, origin: null, axes: null };
  const target = insetBoxTarget(env.scope, layer.panel);
  if (target === null) return result;
  result.shown_panel = target.shown;
  result.frame = target.frame;
  if (reference === null) return result;
  const { a, b, w } = referenceContexts(reference, referencePoint(env, reference).at);
  const image = (p: Vec3): Vec3 => {
    const pa = env.frames.transform(p, target.frame, env.display, a);
    const pb = env.frames.transform(p, target.frame, env.display, b);
    return [(1 - w) * pa[0] + w * pb[0], (1 - w) * pa[1] + w * pb[1], (1 - w) * pa[2] + w * pb[2]];
  };
  const o = image([0, 0, 0]);
  const axis = (e: Vec3): Vec3 => {
    const p = image(e);
    return [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
  };
  result.origin = o;
  result.axes = [axis([1, 0, 0]), axis([0, 1, 0]), axis([0, 0, 1])];
  return result;
}

function layerTrailFraction(layer: TrajectoriesLayer | BodyLayer, env: LayerEnv): number {
  if (layer.trail === undefined) fail('panel', 'a layer displays a trail but lacks a trail fraction');
  const f = numberAt(layer.trail.fraction, timeAt(env.clock, env.q), 1);
  if (typeof f !== 'number' || !(f > 0 && f <= 1)) fail('panel', `the trail fraction ${String(f)} is not in (0, 1]`);
  return f;
}

export const TRACK_TRAIL_POINTS = 65;

export function trackFraction(env: LayerEnv, track: Track): number | null {
  const body = env.scope.scene.bodies![track.body]!;
  return bound(track.clock.reading(env.clock, env.q), body.before, body.after);
}

export function trailTail(env: LayerEnv, track: Track, u: number, fraction: number): number {
  return Math.max(0, u - fraction, Math.min(track.clock.reading(env.clock, 0), u));
}

export function trackTrail(
  env: LayerEnv,
  track: Track,
  u: number,
  fraction: number,
  scratch: Vec3,
  put: (p: Vec3, i: number) => void,
  origins?: ClockAt,
): void {
  const tail = trailTail(env, track, u, fraction);
  for (let i = 0; i < TRACK_TRAIL_POINTS; i++)
    put(env.frames.trackPosition(track, env.display, tail + ((u - tail) * i) / (TRACK_TRAIL_POINTS - 1), scratch, -1, 0, origins), i);
}

export function trailOrigins(env: LayerEnv, layer: BodyLayer, track: Track | null): ClockAt | undefined {
  const origins = layer.trail_origins ?? 'vertex';
  if (origins !== 'vertex' && origins !== 'clock') fail('trail-origins', `a body layer's trail_origins is ${JSON.stringify(origins)}, not vertex or clock`);
  if (origins === 'vertex') return undefined;
  if (track === null) fail('trail-origins', `a body layer displays body ${layer.body} with trail_origins clock, and the body does not have a trajectory`);
  return { channel: env.channel, value: clockValue(env.clock, env.q) };
}

export function trackAxes(env: LayerEnv, track: Track, u: number, p: Vec3, radius: number): [Vec3, Vec3, Vec3] {
  const axis = (j: number): Vec3 => {
    const q = env.frames.trackPosition(track, env.display, u, [0, 0, 0], j, radius);
    return [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
  };
  return [axis(0), axis(1), axis(2)];
}

export function sphereLight(env: LayerEnv, body: string): string | null {
  const { scene, panel } = env.scope;
  const light = scene.light;
  if (light === undefined || light === body) return null;
  return shownCamera(scene.panels[panel.panel] as Panel, panel) === '3d' ? light : null;
}

export function towardLight(p: Vec3, out: Vec3): Vec3 | null {
  out[0] -= p[0];
  out[1] -= p[1];
  out[2] -= p[2];
  const n = Math.hypot(out[0], out[1], out[2]);
  if (!(n > 0)) return null;
  out[0] /= n;
  out[1] /= n;
  out[2] /= n;
  return out;
}

export function bodyLayer(env: LayerEnv, layer: BodyLayer, reference: Reference): BodyLayerResult {
  const result: BodyLayerResult = { kind: 'body', body: layer.body, position: null };
  const radius = layer.true_size === true ? env.frames.bodyRadius(layer.body) : undefined;
  if (layer.true_size === true && radius === undefined) fail('true-size', `a true_size layer displays body ${layer.body}, which does not have a radius`);
  if (radius !== undefined) result.axes = null;
  const track = env.frames.track(layer.body, env.channel);
  const origins = trailOrigins(env, layer, track);
  if (track !== null) {
    const u = trackFraction(env, track);
    const fraction = layer.trail === undefined ? undefined : layerTrailFraction(layer, env);
    if (fraction !== undefined) result.trail = [];
    if (u === null) return result;
    const p = env.frames.trackPosition(track, env.display, u);
    result.position = p;
    if (radius !== undefined) {
      result.axes = trackAxes(env, track, u, p, radius);
      const light = sphereLight(env, layer.body);
      if (env.scope.scene.light !== undefined)
        result.light = light === null ? null : towardLight(p, env.frames.bodyOnTrack(light, env.display, track, u, [0, 0, 0]));
    }
    if (fraction !== undefined) trackTrail(env, track, u, fraction, [0, 0, 0], (q) => result.trail!.push([q[0], q[1], q[2]]), origins);
    return result;
  }
  if (reference === null) {
    if (layer.trail !== undefined) result.trail = [];
    return result;
  }
  const { set, trajectory } = reference;
  const revolutions = clockRevolutions(env.clock);
  const { tc, loopReading, at } = referencePoint(env, reference);
  const f = (ctx: Context): Vec3 => env.frames.bodyPosition(layer.body, env.display, ctx);
  const p = vertexPosition(at, set, trajectory, f);
  result.position = p;
  if (radius !== undefined) {
    const axis = (j: number): Vec3 => {
      const q = vertexPosition(at, set, trajectory, (ctx) => env.frames.bodyPosition(layer.body, env.display, ctx, j, radius));
      return [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
    };
    result.axes = [axis(0), axis(1), axis(2)];
    const light = sphereLight(env, layer.body);
    if (env.scope.scene.light !== undefined)
      result.light =
        light === null
          ? null
          : towardLight(
              p,
              vertexPosition(at, set, trajectory, (ctx) => env.frames.bodyPosition(light, env.display, ctx)),
            );
  }
  if (layer.trail !== undefined) {
    result.trail = trail(tc, loopReading, revolutions, layerTrailFraction(layer, env), set.periodic).map((v) =>
      vertexPosition(clocked(tc, env.channel, v), set, trajectory, f),
    );
  }
  return result;
}

export function lightPosition(env: LayerEnv, reference: Reference): Vec3 | null {
  const light = env.scope.scene.light;
  if (light === undefined) return null;
  const track = env.frames.track(light, env.channel);
  if (track !== null) {
    const u = trackFraction(env, track);
    return u === null ? null : env.frames.trackPosition(track, env.display, u);
  }
  if (reference === null) return null;
  const { at } = referencePoint(env, reference);
  return vertexPosition(at, reference.set, reference.trajectory, (ctx) => env.frames.bodyPosition(light, env.display, ctx));
}

function sampleTransform(env: LayerEnv, layer: TrajectoriesLayer, set: SetData, reference: Reference): { f: (ctx: Context) => Vec3; hidden: boolean } {
  const from = set.def.frame;
  const own = (ctx: Context): Vec3 => env.frames.transform(set.position(ctx.trajectory, ctx.sample), from, env.display, ctx);
  if ((layer.read_from ?? 'own') !== 'reference') return { f: own, hidden: false };
  if (reference === null) return { f: own, hidden: true };
  const { a, b, w } = referenceContexts(reference, referencePoint(env, reference).at);
  return {
    hidden: false,
    f: (ctx: Context): Vec3 => {
      const p = set.position(ctx.trajectory, ctx.sample);
      const pa = env.frames.transform(p, from, env.display, a);
      const pb = env.frames.transform(p, from, env.display, b);
      return [(1 - w) * pa[0] + w * pb[0], (1 - w) * pa[1] + w * pb[1], (1 - w) * pa[2] + w * pb[2]];
    },
  };
}

function checkMember(set: SetData, k: number, rule: string, what: string): void {
  if (!Number.isInteger(k) || k < 0 || k >= set.trajectories)
    fail(rule, `${what} names member ${String(k)}, which is not a trajectory of trajectory set ${set.id} of ${set.trajectories}`);
}

export function memberPoint(env: LayerEnv, set: SetData, k: number, f: (ctx: Context) => Vec3): Vec3 {
  const revolutions = clockRevolutions(env.clock);
  if (revolutions > 1 && !set.periodic)
    fail('revolutions', `a reading is taken on trajectory set ${set.id}, which is not periodic, and the clock has ${revolutions} revolutions`);
  const tc = new TrajectoryClock(set, k, env.channel);
  const at = revolutionOf(revolutions * bound(tc.reading(env.clock, env.q))!, revolutions);
  return vertexPosition(point(tc, at.u, false, at.revolution), set, k, f);
}

export function targetPoint(env: LayerEnv, layer: TrajectoriesLayer, set: SetData | null, k: number, reference: Reference): Vec3 | null {
  if (set === null) return null;
  checkMember(set, k, 'camera-keyframes', 'a camera keyframe');
  const lenv = layerEnv(env, layer);
  const { f, hidden } = sampleTransform(lenv, layer, set, reference);
  if (hidden) return null;
  return memberPoint(lenv, set, k, f);
}

export function labelLayer(env: LayerEnv, layer: LabelLayer, set: SetData | null, reference: Reference): LabelLayerResult {
  const at = layer.at as unknown as Record<string, unknown>;
  if (at === null || typeof at !== 'object') fail('label', `a label's anchor is ${JSON.stringify(at)}, not an object`);
  if ('screen' in at) return { kind: 'label', position: null };
  if ('point' in at) {
    const p = at.point as unknown;
    if (!Array.isArray(p) || p.length !== 3 || !p.every((x) => typeof x === 'number' && Number.isFinite(x)))
      fail('label', `a label's point is ${JSON.stringify(p)}, not three finite numbers`);
    const v: Vec3 = [p[0], p[1], p[2]];
    if (at.frame === undefined) return { kind: 'label', position: v };
    if (reference === null) return { kind: 'label', position: null };
    const { a, b, w } = referenceContexts(reference, referencePoint(env, reference).at);
    const pa = env.frames.transform(v, at.frame as string, env.display, a);
    const pb = env.frames.transform(v, at.frame as string, env.display, b);
    return { kind: 'label', position: [(1 - w) * pa[0] + w * pb[0], (1 - w) * pa[1] + w * pb[1], (1 - w) * pa[2] + w * pb[2]] };
  }
  if (!('sets' in at) || !('member' in at)) fail('label', `a label's anchor is ${JSON.stringify(at)}, not a point, a member, or a place on the screen`);
  if (set === null) return { kind: 'label', position: null };
  const k = at.member as number;
  checkMember(set, k, 'label', 'a label');
  const lenv = layerEnv(env, layer);
  const from = set.def.frame;
  const f = (ctx: Context): Vec3 => lenv.frames.transform(set.position(ctx.trajectory, ctx.sample), from, lenv.display, ctx);
  return { kind: 'label', position: memberPoint(lenv, set, k, f) };
}

export function pointsLayer(env: LayerEnv, layer: PointsLayer, set: SetData | null): PointsLayerResult {
  const reveal = layer.reveal ?? 'none';
  if (reveal !== 'none' && reveal !== 'grow') fail('points', `a points layer's reveal is ${JSON.stringify(reveal)}, not none or grow`);
  for (const key of ['before', 'after'] as const) {
    if (layer[key] !== undefined && layer[key] !== 'clamp' && layer[key] !== 'hidden')
      fail('before-after', `a points layer's ${key} is ${JSON.stringify(layer[key])}, not clamp or hidden`);
  }
  if (set === null) return { kind: 'points', set: null, members: [] };
  const lenv = layerEnv(env, layer);
  const hides = lenv.clock.mode === 'epoch' && (layer.before === 'hidden' || layer.after === 'hidden');
  const reads = reveal === 'grow' || hides;
  const revolutions = clockRevolutions(lenv.clock);
  if (reads && revolutions > 1 && !set.periodic)
    fail('revolutions', `a reading is taken on trajectory set ${set.id}, which is not periodic, and the clock has ${revolutions} revolutions`);
  const from = set.def.frame;
  const out: PointsLayerResult['members'] = [];
  for (const t of members(env.scope, layer.members, set)) {
    const m = set.count(t);
    let last = m - 1;
    if (reads) {
      const tc = new TrajectoryClock(set, t, lenv.channel);
      const u = tc.reading(lenv.clock, lenv.q);
      if (bound(u, layer.before, layer.after) === null) last = -1;
      else if (reveal === 'grow') {
        last = -1;
        while (last + 1 < m && tc.at(last + 1) <= u) last++;
      }
    }
    const points: Vec3[] = [];
    for (let i = 0; i <= last; i++)
      points.push(lenv.frames.transform(set.position(t, i), from, lenv.display, { set, trajectory: t, sample: i, shifted: false, revolution: 0 }));
    out.push({ index: t, points });
  }
  return { kind: 'points', set: set.id, members: out };
}

export function resolveNumber(scope: PanelScope, spec: number | { input: string }, rule: string, positive: boolean, what: string): number {
  let val: unknown;
  if (typeof spec === 'number') val = spec;
  else {
    const def = inputDef(scope.scene, spec.input);
    if (def === undefined || def.kind !== 'number') fail(rule, `${what} names ${JSON.stringify(spec.input)}, which is not a number input`);
    val = inputValue(scope, spec.input);
  }
  if (typeof val !== 'number' || !Number.isFinite(val)) fail(rule, `${what} is ${String(val)}, not finite`);
  if (positive && val <= 0) fail(rule, `${what} is ${val}, not positive`);
  return val;
}

export function resolvePoints2d(scope: PanelScope, spec: { input: string }, rule: string, minCount: number, maxCount: number, what: string): Points2dValue {
  const def = inputDef(scope.scene, spec.input);
  if (def === undefined || def.kind !== 'points_2d') fail(rule, `${what} names ${JSON.stringify(spec.input)}, which is not a points_2d input`);
  const val = inputValue(scope, spec.input);
  if (!Array.isArray(val) || val.length < minCount || val.length > maxCount) {
    fail(rule, `${what} has ${Array.isArray(val) ? val.length : 'non-list'} points, outside [${minCount}, ${maxCount}]`);
  }
  return val as Points2dValue;
}

export function resolveMorphCoord(coord: MorphCoord, period: number): number {
  if (typeof coord === 'number') {
    if (!Number.isFinite(coord)) fail('morph', `a morph coordinate is ${String(coord)}, not finite`);
    return coord;
  }
  if (Number.isNaN(period)) fail('morph', 'a Nyquist multiple needs the period of a conformal_exp morph');
  if (!Number.isFinite(coord.nyquist)) fail('morph', `a morph Nyquist multiple is ${String(coord.nyquist)}, not finite`);
  return (coord.nyquist * Math.PI) / period;
}

export function morphPeriod(env: LayerEnv, layer: MorphLayer): number {
  if (layer.map === 'zeta') {
    const terms = layer.terms;
    if (typeof terms !== 'number' || !Number.isInteger(terms) || terms < 1 || terms > ZETA_MAX_TERMS || layer.period !== undefined) {
      fail('morph', `a zeta morph has terms ${JSON.stringify(terms)}, not an integer from 1 to ${ZETA_MAX_TERMS}, or a period`);
    }
    return Number.NaN;
  }
  if (layer.map !== 'conformal_exp') fail('morph', `a morph layer's map is ${JSON.stringify(layer.map)}, not conformal_exp or zeta`);
  if (layer.terms !== undefined || layer.period === undefined) fail('morph', 'a conformal_exp morph has terms or lacks a period');
  return resolveNumber(env.scope, layer.period, 'morph', true, 'a morph period');
}

export function morphImage(layer: MorphLayer, alpha: number, period: number, u: number, v: number): [number, number] {
  if (layer.map !== 'zeta') return conformalExp(u, v, alpha, period);
  const z = zeta(u, v, layer.terms!);
  if (z === null)
    fail(
      'morph',
      `a sample of a zeta morph is at s = ${u} + j ${v}, where the sum has no value, i.e. at or near a pole of the sum, where 1 - 2^(1 - s) is 0, where the sum or M(s) is not finite, or where M(s) is above 1e12`,
    );
  return [(1.0 - alpha) * u + alpha * z[0], (1.0 - alpha) * v + alpha * z[1]];
}

export function morphLayer(env: LayerEnv, layer: MorphLayer): MorphLayerResult {
  const period = morphPeriod(env, layer);
  checkKeyframed(layer.alpha, "a morph layer's alpha", isOpacity, 'morph');
  const s = timeAt(env.clock, env.q);
  const alpha = opacityAt(layer.alpha, s, 0);
  const build = (item: MorphLayer['items'][number]): MorphLineResult | MorphRegionResult => {
    if (item.kind === 'line') {
      const samples = item.samples ?? 64;
      if (!Number.isInteger(samples) || samples < 2) fail('morph', `a morph line's samples is ${String(samples)}, not an integer >= 2`);
      const u0 = resolveMorphCoord(item.from[0], period);
      const v0 = resolveMorphCoord(item.from[1], period);
      const u1 = resolveMorphCoord(item.to[0], period);
      const v1 = resolveMorphCoord(item.to[1], period);
      const points: Vec3[] = [];
      for (let i = 0; i < samples; i++) {
        const t = i / (samples - 1);
        const [x, y] = morphImage(layer, alpha, period, u0 + t * (u1 - u0), v0 + t * (v1 - v0));
        points.push([x, y, 0]);
      }
      return { kind: 'line', points };
    }
    if (item.kind === 'region') {
      const grid = item.samples ?? [24, 24];
      const [nu, nv] = grid;
      if (!Number.isInteger(nu) || nu < 1 || !Number.isInteger(nv) || nv < 1) {
        fail('morph', `a morph region's samples are ${JSON.stringify(grid)}, not positive integers`);
      }
      const u0 = resolveMorphCoord(item.u[0], period);
      const u1 = resolveMorphCoord(item.u[1], period);
      const v0 = resolveMorphCoord(item.v[0], period);
      const v1 = resolveMorphCoord(item.v[1], period);
      const points: Vec3[] = [];
      for (let j = 0; j <= nv; j++) {
        const v = v0 + (j / nv) * (v1 - v0);
        for (let i = 0; i <= nu; i++) {
          const u = u0 + (i / nu) * (u1 - u0);
          const [x, y] = morphImage(layer, alpha, period, u, v);
          points.push([x, y, 0]);
        }
      }
      return { kind: 'region', grid: [nu, nv], points };
    }
    return fail('morph', `a morph item has unknown kind ${JSON.stringify((item as { kind: unknown }).kind)}`);
  };
  const items: (MorphLineResult | MorphRegionResult)[] = [];
  for (const item of layer.items) {
    let hidden = false;
    if (item.visible !== undefined) {
      const def = inputDef(env.scope.scene, item.visible.input);
      if (def === undefined || def.kind !== 'toggle') fail('visible', `a morph item's visible names ${item.visible.input}, which is not a toggle`);
      hidden = inputValue(env.scope, item.visible.input) === false;
    }
    if (hidden && layer.map !== 'zeta') continue;
    const built = build(item);
    if (!hidden) items.push(built);
  }
  return { kind: 'morph', alpha, items };
}

export const SURFACE_RESOLUTION: readonly [number, number] = [64, 64];

export const STAR_COLUMNS = 5;

export function starRows(layer: StarsLayer, data: DataStore): Float32Array | Float64Array {
  if (typeof layer.array !== 'string' || !data.has(layer.array))
    fail('stars', `a stars layer names array ${JSON.stringify(layer.array)}, which the data container lacks`);
  const arr = data.array(layer.array);
  if (arr.dtype !== 'float32' && arr.dtype !== 'float64') fail('stars', `stars array ${layer.array} has dtype ${arr.dtype}, not float32 or float64`);
  if (arr.shape.length !== 2 || arr.shape[0]! < 1 || arr.shape[1] !== STAR_COLUMNS)
    fail('stars', `stars array ${layer.array} has shape (${arr.shape.join(', ')}), not (n, ${STAR_COLUMNS}) with n at least 1`);
  const rows = arr.data as Float32Array | Float64Array;
  for (let i = 0; i < rows.length; i += STAR_COLUMNS) {
    for (let j = 0; j < STAR_COLUMNS; j++)
      if (!Number.isFinite(rows[i + j])) fail('stars', `row ${i / STAR_COLUMNS} of stars array ${layer.array} contains ${rows[i + j]}, which is not finite`);
    if (rows[i] === 0 && rows[i + 1] === 0 && rows[i + 2] === 0)
      fail('stars', `row ${i / STAR_COLUMNS} of stars array ${layer.array} has a direction of length zero`);
  }
  return rows;
}

export function starAxes(env: LayerEnv, layer: StarsLayer, reference: Reference, tc?: TrajectoryClock): [Vec3, Vec3, Vec3] | null {
  const { scene, panel } = env.scope;
  if (shownCamera(scene.panels[panel.panel] as Panel, panel) !== '3d') return null;
  const axes: [Vec3, Vec3, Vec3] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  if (layer.frame === env.display) return axes;
  if (reference === null) return null;
  const { a, w } = referenceContexts(reference, referencePoint(env, reference, tc).at);
  const ctx: Context = { ...a, w };
  for (const q of axes) env.frames.turnInto(q, layer.frame, env.display, ctx);
  return axes;
}

export function starsLayer(env: LayerEnv, layer: StarsLayer, data: DataStore, reference: Reference): StarsLayerResult {
  if (!env.frames.tree.has(layer.frame)) fail('stars', `a stars layer is in frame ${JSON.stringify(layer.frame)}, which is not declared`);
  const rows = starRows(layer, data);
  const axes = starAxes(env, layer, reference);
  if (axes === null) return { kind: 'stars', directions: null };
  const [x, y, z] = axes;
  const directions: Vec3[] = [];
  for (let i = 0; i < rows.length; i += STAR_COLUMNS) {
    const n = Math.hypot(rows[i]!, rows[i + 1]!, rows[i + 2]!);
    const [a, b, c] = [rows[i]! / n, rows[i + 1]! / n, rows[i + 2]! / n];
    directions.push([a * x[0] + b * y[0] + c * z[0], a * x[1] + b * y[1] + c * z[1], a * x[2] + b * y[2] + c * z[2]]);
  }
  return { kind: 'stars', directions };
}

export function surfaceLayer(env: LayerEnv, layer: SurfaceLayer, data: DataStore): SurfaceLayerResult {
  const s = timeAt(env.clock, env.q);
  let scaleMode: 'linear' | 'log' = 'linear';
  if (layer.scale !== undefined) {
    const rawScale = typeof layer.scale === 'string' ? layer.scale : inputValue(env.scope, layer.scale.input);
    if (rawScale !== 'linear' && rawScale !== 'log') fail('surface', `a surface's scale is ${JSON.stringify(rawScale)}, not linear or log`);
    scaleMode = rawScale;
  }
  const clampSpec = layer.clamp;
  if (clampSpec !== undefined) {
    if (!(Number.isFinite(clampSpec.max) && clampSpec.max > 0 && Number.isFinite(clampSpec.softness) && clampSpec.softness > 0)) {
      fail('surface', `a surface's clamp ${JSON.stringify(clampSpec)} does not have positive max and softness`);
    }
  }
  const heightScale = layer.height_scale ?? 1.0;
  if (!Number.isFinite(heightScale) || heightScale <= 0) fail('surface', `a surface's height_scale is ${String(heightScale)}, not positive`);
  checkKeyframed(layer.grow, "a surface layer's grow", isOpacity, 'surface');
  const grow = opacityAt(layer.grow, s, 1);
  const src = layer.source;
  if (src.kind === 'grid') {
    if (!data.has(src.array)) fail('surface', `a surface grid names array ${JSON.stringify(src.array)}, which the data container lacks`);
    const arr = data.array(src.array);
    if (arr.dtype !== 'float32' && arr.dtype !== 'float64') fail('surface', `surface grid ${src.array} has dtype ${arr.dtype}, not float32 or float64`);
    if (arr.shape.length !== 2 || arr.shape[0]! < 2 || arr.shape[1]! < 2) {
      fail('surface', `surface grid ${src.array} has shape (${arr.shape.join(', ')}), not 2d with at least 2x2 samples`);
    }
    if (!(
      Number.isFinite(src.x[0]) &&
      Number.isFinite(src.x[1]) &&
      src.x[0] < src.x[1] &&
      Number.isFinite(src.y[0]) &&
      Number.isFinite(src.y[1]) &&
      src.y[0] < src.y[1]
    )) {
      fail('surface', `a surface grid domain x=${JSON.stringify(src.x)}, y=${JSON.stringify(src.y)} is invalid`);
    }
    const [ny, nx] = [arr.shape[0]!, arr.shape[1]!];
    const heights: number[] = Array.from({ length: ny * nx });
    const hasCustom = scaleMode === 'log' || clampSpec !== undefined;
    for (let k = 0; k < ny * nx; k++) {
      const val = arr.data[k]!;
      heights[k] = hasCustom ? mapHeight(scaleMode === 'log' ? Math.max(0, val) : val, scaleMode, clampSpec, heightScale, grow) : val * heightScale * grow;
    }
    return { kind: 'surface', source: 'grid', grid: [nx, ny], heights };
  }
  if (src.kind !== 'rational_s' && src.kind !== 'rational_z') {
    fail('surface', `a surface source has unknown kind ${JSON.stringify((src as { kind: unknown }).kind)}`);
  }
  const poles = resolvePoints2d(env.scope, src.poles, 'surface', 1, 6, 'a rational surface poles');
  const zeros = src.zeros !== undefined ? resolvePoints2d(env.scope, src.zeros, 'surface', 0, 5, 'a rational surface zeros') : [];
  if (zeros.length > poles.length) {
    fail('surface', `a rational surface has ${zeros.length} zeros and ${poles.length} poles, which is improper`);
  }
  const gain = src.gain !== undefined ? resolveNumber(env.scope, src.gain, 'surface', false, 'a rational surface gain') : 1.0;
  if (src.kind === 'rational_z' && src.period === undefined) fail('surface', 'rational_z surface requires period');
  const period = src.period !== undefined ? resolveNumber(env.scope, src.period, 'surface', true, 'a rational surface period') : 1.0;
  if (!(
    Number.isFinite(src.x[0]) &&
    Number.isFinite(src.x[1]) &&
    src.x[0] < src.x[1] &&
    Number.isFinite(src.y[0]) &&
    Number.isFinite(src.y[1]) &&
    src.y[0] < src.y[1]
  )) {
    fail('surface', `a rational surface domain x=${JSON.stringify(src.x)}, y=${JSON.stringify(src.y)} is invalid`);
  }
  const [nx, ny] = src.resolution ?? SURFACE_RESOLUTION;
  if (!Number.isInteger(nx) || nx < 2 || !Number.isInteger(ny) || ny < 2) {
    fail('surface', `a rational surface resolution ${JSON.stringify([nx, ny])} is not integers >= 2`);
  }
  const [x0, x1] = src.x;
  const [y0, y1] = src.y;
  const heights: number[] = Array.from({ length: ny * nx });
  if (src.kind === 'rational_s') {
    const sigmaMax = Math.max(...poles.map((p) => p[0]));
    for (let j = 0; j < ny; j++) {
      const y = y0 + (j / (ny - 1)) * (y1 - y0);
      for (let i = 0; i < nx; i++) {
        const x = x0 + (i / (nx - 1)) * (x1 - x0);
        const mag = evalRationalS(poles, zeros, gain, x, y);
        heights[j * nx + i] = mapHeight(mag, scaleMode, clampSpec, heightScale, grow);
      }
    }
    return { kind: 'surface', source: 'rational_s', sigma_max: sigmaMax, converges: sigmaMax < -1e-9, grid: [nx, ny], heights };
  }
  const zRes = impulseInvariantZ(poles, zeros, gain, period);
  for (let j = 0; j < ny; j++) {
    const y = y0 + (j / (ny - 1)) * (y1 - y0);
    for (let i = 0; i < nx; i++) {
      const x = x0 + (i / (nx - 1)) * (x1 - x0);
      const mag = evalRationalZ(zRes.z_poles, zRes.z_num, x, y);
      heights[j * nx + i] = mapHeight(mag, scaleMode, clampSpec, heightScale, grow);
    }
  }
  return {
    kind: 'surface',
    source: 'rational_z',
    sigma_max: zRes.sigma_max,
    r_max: zRes.r_max,
    converges: zRes.converges,
    z_poles: zRes.z_poles,
    z_num: zRes.z_num,
    z_den: zRes.z_den,
    grid: [nx, ny],
    heights,
  };
}
