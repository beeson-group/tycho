import { fail } from '../errors.js';
import { INDEX_CHANNEL, type Clock, type LayerClock } from '../scene.js';
import type { TypedArray } from '../container.js';
import type { SetData } from './sets.js';
import { checkKeyframes, clockValue, loopSeconds, readAngle, wraps } from './timeline.js';

export function progress(frameCount: number, frameIndex: number): number {
  if (!Number.isInteger(frameIndex)) fail('clock', `the frame index ${String(frameIndex)} is not an integer`);
  if (!Number.isInteger(frameCount) || frameCount < 1) fail('clock', `the clock has frame_count ${String(frameCount)}, not a count of at least one`);
  const i = ((frameIndex % frameCount) + frameCount) % frameCount;
  return i / frameCount;
}

export class TrajectoryClock {
  readonly m: number;
  readonly lagrange: boolean;
  readonly periodic: boolean;
  private readonly c0: number;
  private readonly c1: number;
  private readonly u: Float64Array | null;
  private readonly values: TypedArray | null;
  private readonly start: number;
  private readonly step: number;

  constructor(set: SetData, trajectory: number, channel: string) {
    const m = set.count(trajectory);
    this.m = m;
    this.lagrange = set.lagrange;
    this.periodic = set.periodic;
    this.start = set.start(trajectory);
    const uniform = set.uniform(channel);
    if (uniform === null && set.lagrange)
      fail('lagrange-8', `trajectory set ${set.id} is read through 8 samples, and its clock channel ${channel} is not uniform`);
    if (uniform !== null) {
      this.u = null;
      this.values = null;
      this.step = uniform.step;
      this.c0 = uniform.start;
      this.c1 = uniform.start + (m - 1) * uniform.step;
      return;
    }
    const c = set.channel(channel, 'clock-channel-carried');
    this.values = c;
    this.step = 0;
    const s = this.start;
    this.c0 = c[s]!;
    this.c1 = c[s + m - 1]!;
    const sign = Math.sign(c[s + 1]! - c[s]!);
    for (let i = 0; i < m; i++) {
      if (!Number.isFinite(c[s + i]!) || (i > 0 && !((c[s + i]! - c[s + i - 1]!) * sign > 0))) {
        fail(
          'monotone-clock-channel',
          `clock channel ${channel} of trajectory set ${set.id} is not both finite and strictly monotone along trajectory ${trajectory}`,
        );
      }
    }
    if (!Number.isFinite(this.c1 - this.c0))
      fail('monotone-clock-channel', `clock channel ${channel} of trajectory set ${set.id} has an infinite span along trajectory ${trajectory}`);
    const u = new Float64Array(m);
    for (let i = 0; i < m; i++) u[i] = (c[s + i]! - this.c0) / (this.c1 - this.c0);
    this.u = u;
  }

  valueAt(i: number): number {
    return this.values === null ? this.c0 + i * this.step : this.values[this.start + i]!;
  }

  at(i: number): number {
    return this.u === null ? i / (this.m - 1) : this.u[i]!;
  }

  reading(clock: Clock, q: number): number {
    if (clock.mode === 'fraction') return q;
    const u = this.fraction(clockValue(clock, q));
    return this.periodic && wraps(clock) ? u - Math.floor(u) : u;
  }

  rate(k: number): number {
    const c = this.values;
    return c === null ? this.step : c[this.start + k + 1]! - c[this.start + k]!;
  }

  fraction(value: number): number {
    return (value - this.c0) / (this.c1 - this.c0);
  }

  locate(u: number): { k: number; w: number } {
    const k = this.segment(u, 0);
    return { k, w: this.weight(u, k) };
  }

  segment(u: number, hint: number): number {
    const x = this.u;
    const last = this.m - 2;
    if (x === null) return Math.min(Math.max(Math.floor(u * (last + 1)), 0), last);
    let lo = Math.min(hint, last);
    let hi = lo + 1;
    if (x[lo]! <= u) {
      for (let step = 1; hi <= last && x[hi]! <= u; step *= 2) ((lo = hi), (hi = Math.min(lo + step, last + 1)));
      return this.search(x, u, lo, hi - 1);
    }
    hi = lo;
    for (let step = 1; lo > 0 && !(x[lo]! <= u); step *= 2) ((hi = lo), (lo = Math.max(lo - step, 0)));
    return this.search(x, u, lo, hi - 1);
  }

  weight(u: number, k: number): number {
    if (this.u === null) return u * (this.m - 1) - k;
    return (u - this.u[k]!) / (this.u[k + 1]! - this.u[k]!);
  }

  value(k: number, w: number): number {
    const c = this.values;
    if (c === null) return this.c0 + (k + w) * this.step;
    return (1 - w) * c[this.start + k]! + w * c[this.start + k + 1]!;
  }

  private search(x: Float64Array, u: number, lo: number, hi: number): number {
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (x[mid]! <= u) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
}

export function clockRevolutions(clock: Clock): number {
  if (clock.revolutions === undefined) return 1;
  if (clock.mode === 'epoch') fail('revolutions', 'the clock is in epoch mode but has revolutions');
  if (!Number.isInteger(clock.revolutions) || clock.revolutions < 1)
    fail('revolutions', `the clock has revolutions ${String(clock.revolutions)}, not an integer of at least one`);
  return clock.revolutions;
}

export function revolutionOf(loopReading: number, revolutions: number): { revolution: number; u: number } {
  const revolution = Math.min(Math.floor(loopReading), revolutions - 1);
  return { revolution, u: loopReading - revolution };
}

export function bound(u: number, before: 'clamp' | 'hidden' = 'clamp', after: 'clamp' | 'hidden' = 'clamp'): number | null {
  if (u < 0) return before === 'hidden' ? null : 0;
  if (u > 1) return after === 'hidden' ? null : 1;
  return u;
}

const layerClocks = new WeakMap<object, Clock>();

export interface AngleSource {
  angleAt(id: string, channel: string, value: number): number;
  pairFrame(id: string, rule?: string): { readonly span: [number, number]; readonly at: number | undefined; readonly id: string };
}

interface Angled {
  clock: Clock;
  scene: Clock;
  frames: AngleSource;
  channel: string;
}

const angleClocks = new WeakMap<object, Angled>();

function angleClock(scene: Clock, own: LayerClock, frames: AngleSource | undefined, channel: string): Clock {
  if (own.range !== undefined || own.keyframes !== undefined)
    fail('layer-clock', `the clock of a layer on channel ${own.channel} reads pair frame ${own.frame} and also has a range or keyframes`);
  if (own.since !== undefined && !(typeof own.since === 'number' && Number.isFinite(own.since)))
    fail('pair-angle', `the clock of a layer on channel ${own.channel} has since ${JSON.stringify(own.since)}, not a finite number`);
  const built = angleClocks.get(own);
  if (built !== undefined && built.scene === scene && built.frames === frames && built.channel === channel) return built.clock;
  const clock: Clock = { mode: 'epoch', channels: [own.channel], frame_count: scene.frame_count, seconds: loopSeconds(scene) };
  if (frames === undefined) return clock;
  const pair = frames.pairFrame(own.frame!, 'layer-clock');
  if (pair.at !== undefined) fail('layer-clock', `the clock of a layer on channel ${own.channel} reads pair frame ${pair.id}, which is frozen`);
  let zero: number | undefined;
  const id = pair.id;
  readAngle(clock, (q) => {
    if (zero === undefined) {
      const [a, b] = pair.span;
      const since = own.since ?? a;
      if (!(since >= a && since <= b))
        fail('pair-angle', `the clock of a layer on channel ${own.channel} counts from ${since}, outside the span [${a}, ${b}] of pair frame ${id}`);
      zero = own.since === undefined ? 0 : frames.angleAt(id, scene.channels[0]!, since);
    }
    return frames.angleAt(id, channel, clockValue(scene, q)) - zero;
  });
  angleClocks.set(own, { clock, scene, frames, channel });
  return clock;
}

export function layerClock(scene: Clock, own: LayerClock, frames?: AngleSource, channel?: string): Clock {
  if (own !== null && typeof own === 'object' && own.frame !== undefined) return angleClock(scene, own, frames, channel ?? scene.channels[0]!);
  const built = own !== null && typeof own === 'object' ? layerClocks.get(own) : undefined;
  if (built !== undefined && built.frame_count === scene.frame_count && built.seconds === loopSeconds(scene)) return built;
  if (own === null || typeof own !== 'object' || typeof own.channel !== 'string')
    fail('layer-clock', `a layer's clock is ${JSON.stringify(own)}, not {channel, range} or {channel, keyframes}`);
  const hasRange = own.range !== undefined;
  const hasKeyframes = own.keyframes !== undefined;
  if (hasRange === hasKeyframes)
    fail('layer-clock', `the clock of a layer on channel ${own.channel} has ${hasRange ? 'both a range and keyframes' : 'neither a range nor keyframes'}`);
  if (hasRange && !(Array.isArray(own.range) && own.range.length === 2 && own.range.every((x) => typeof x === 'number' && Number.isFinite(x))))
    fail('layer-clock', `the clock of a layer on channel ${own.channel} has range ${JSON.stringify(own.range)}, not two finite numbers`);
  if (hasKeyframes) checkKeyframes(own.keyframes, `the clock of a layer on channel ${own.channel}`);
  const clock: Clock = { mode: 'epoch', channels: [own.channel], frame_count: scene.frame_count, seconds: loopSeconds(scene) };
  if (hasRange) clock.range = [own.range![0], own.range![1]];
  else clock.keyframes = own.keyframes;
  layerClocks.set(own, clock);
  return clock;
}
