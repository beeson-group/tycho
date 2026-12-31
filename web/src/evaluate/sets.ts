import type { DataStore, TypedArray } from '../container.js';
import { fail } from '../errors.js';
import { INDEX_CHANNEL, INDEX_PARAMETER, type Scene, type TrajectorySet } from '../scene.js';
import { LAGRANGE_POINTS, lagrangeRates, lagrangeWindow } from './lagrange.js';
import type { Vec3 } from './types.js';

export interface Uniform {
  start: number;
  step: number;
}

function sampleOf(c: TypedArray, s: number, m: number, i: number, periods: number): number {
  const v = c[s + i]!;
  return periods === 0 ? v : v + periods * (c[s + m - 1]! - c[s]!);
}

export class SetData {
  readonly id: string;
  readonly def: TrajectorySet;
  readonly trajectories: number;
  readonly samples: number;
  readonly dim: 2 | 3;
  private readonly data: DataStore;
  private readonly offsets: TypedArray;
  private readonly positions: TypedArray;
  private readonly channels = new Map<string, TypedArray>();
  private readonly uniforms = new Map<string, Uniform>([[INDEX_CHANNEL, { start: 0, step: 1 }]]);
  private readonly parameters = new Map<string, TypedArray>();
  private readonly weights = new Float64Array(LAGRANGE_POINTS);
  private readonly rates = new Float64Array(LAGRANGE_POINTS);
  readonly lagrange: boolean;

  constructor(id: string, def: TrajectorySet, data: DataStore) {
    this.id = id;
    this.def = def;
    this.data = data;
    this.trajectories = def.trajectories;
    const offsets = data.array(def.offsets);
    if (offsets.dtype !== 'uint32' || offsets.shape.length !== 1 || offsets.shape[0] !== def.trajectories + 1) {
      fail(
        'trajectory-set',
        `trajectory set ${id}: offsets array ${def.offsets} is ${offsets.dtype} of shape (${offsets.shape.join(', ')}), not uint32 of shape (${def.trajectories + 1},)`,
      );
    }
    this.offsets = offsets.data;
    if (this.offsets[0] !== 0) fail('trajectory-set', `trajectory set ${id}: offsets[0] is ${this.offsets[0]}, not 0`);
    for (let t = 0; t < def.trajectories; t++) {
      const n = this.offsets[t + 1]! - this.offsets[t]!;
      if (n < 2) fail('two-samples', `trajectory set ${id}: the sample count of trajectory ${t} is ${n}, fewer than two`);
    }
    this.samples = this.offsets[def.trajectories]!;
    const positions = data.array(def.positions);
    const [rows, cols] = positions.shape;
    if (positions.shape.length !== 2 || rows !== this.samples || (cols !== 2 && cols !== 3)) {
      fail(
        'trajectory-set',
        `trajectory set ${id}: positions array ${def.positions} has shape (${positions.shape.join(', ')}), not (${this.samples}, 2) or (${this.samples}, 3)`,
      );
    }
    this.positions = positions.data;
    this.dim = cols;
    for (const [name, c] of Object.entries(def.channels ?? {})) {
      const u = c as { array?: unknown; start?: unknown; step?: unknown };
      const uniform = u.start !== undefined || u.step !== undefined;
      if (uniform === (u.array !== undefined) || (uniform && !(Number.isFinite(u.start) && Number.isFinite(u.step) && u.step !== 0)))
        fail('uniform-channel', `channel ${name} of trajectory set ${id} has neither an array nor a finite start and a finite step that is not zero`);
      if (uniform) this.uniforms.set(name, c as Uniform);
    }
    const interpolation = def.interpolation ?? 'linear';
    if (interpolation !== 'linear' && interpolation !== 'lagrange-8')
      fail('lagrange-8', `trajectory set ${id} has interpolation ${JSON.stringify(interpolation)}, not linear or lagrange-8`);
    this.lagrange = interpolation === 'lagrange-8';
    if (this.lagrange) {
      if (this.periodic) fail('lagrange-8', `trajectory set ${id} is read through 8 samples and is periodic`);
      for (let t = 0; t < def.trajectories; t++)
        if (this.count(t) < LAGRANGE_POINTS)
          fail('lagrange-8', `trajectory set ${id} is read through 8 samples, and trajectory ${t} has ${this.count(t)} samples, fewer than 8`);
    }
  }

  get periodic(): boolean {
    return this.def.periodic === true;
  }

  start(t: number): number {
    return this.offsets[t]!;
  }

  count(t: number): number {
    return this.offsets[t + 1]! - this.offsets[t]!;
  }

  position(t: number, i: number): Vec3 {
    const row = (this.offsets[t]! + i) * this.dim;
    const p = this.positions;
    return [p[row]!, p[row + 1]!, this.dim === 3 ? p[row + 2]! : 0];
  }

  positionsInto(first: number, end: number, out: Float64Array): void {
    const own = this.positions.subarray(this.start(first) * this.dim, this.start(end) * this.dim);
    if (this.dim === 3) return out.set(own);
    for (let a = 0, b = 0; b < own.length; a += 3, b += 2) {
      out[a] = own[b]!;
      out[a + 1] = own[b + 1]!;
      out[a + 2] = 0;
    }
  }

  blend(t: number, k: number, w: number, out: Vec3): Vec3 {
    if (this.lagrange) {
      const first = lagrangeWindow(k, w, this.count(t), this.weights);
      const p = this.positions;
      const dim = this.dim;
      let x = 0;
      let y = 0;
      let z = 0;
      for (let j = 0; j < LAGRANGE_POINTS; j++) {
        const a = (this.offsets[t]! + first + j) * dim;
        const l = this.weights[j]!;
        x += l * p[a]!;
        y += l * p[a + 1]!;
        if (dim === 3) z += l * p[a + 2]!;
      }
      out[0] = x;
      out[1] = y;
      out[2] = z;
      return out;
    }
    const a = (this.offsets[t]! + k) * this.dim;
    const b = a + this.dim;
    const p = this.positions;
    out[0] = (1 - w) * p[a]! + w * p[b]!;
    out[1] = (1 - w) * p[a + 1]! + w * p[b + 1]!;
    out[2] = this.dim === 3 ? (1 - w) * p[a + 2]! + w * p[b + 2]! : 0;
    return out;
  }

  blendRate(t: number, k: number, w: number, out: Vec3, rate: Vec3): void {
    const p = this.positions;
    const dim = this.dim;
    if (this.lagrange) {
      const first = lagrangeRates(k, w, this.count(t), this.weights, this.rates);
      let x = 0;
      let y = 0;
      let z = 0;
      let dx = 0;
      let dy = 0;
      let dz = 0;
      for (let j = 0; j < LAGRANGE_POINTS; j++) {
        const a = (this.offsets[t]! + first + j) * dim;
        const l = this.weights[j]!;
        const d = this.rates[j]!;
        x += l * p[a]!;
        y += l * p[a + 1]!;
        dx += d * p[a]!;
        dy += d * p[a + 1]!;
        if (dim === 3) {
          z += l * p[a + 2]!;
          dz += d * p[a + 2]!;
        }
      }
      out[0] = x;
      out[1] = y;
      out[2] = z;
      rate[0] = dx;
      rate[1] = dy;
      rate[2] = dz;
      return;
    }
    const a = (this.offsets[t]! + k) * dim;
    const b = a + dim;
    out[0] = (1 - w) * p[a]! + w * p[b]!;
    out[1] = (1 - w) * p[a + 1]! + w * p[b + 1]!;
    out[2] = dim === 3 ? (1 - w) * p[a + 2]! + w * p[b + 2]! : 0;
    rate[0] = p[b]! - p[a]!;
    rate[1] = p[b + 1]! - p[a + 1]!;
    rate[2] = dim === 3 ? p[b + 2]! - p[a + 2]! : 0;
  }

  hasChannel(name: string): boolean {
    return name === INDEX_CHANNEL || Object.hasOwn(this.def.channels ?? {}, name);
  }

  uniform(name: string): Uniform | null {
    return this.uniforms.get(name) ?? null;
  }

  channel(name: string, rule = 'transform-channels'): TypedArray {
    const cached = this.channels.get(name);
    if (cached) return cached;
    const def = this.def.channels?.[name];
    if (def === undefined || !Object.hasOwn(this.def.channels ?? {}, name)) {
      fail(rule, `trajectory set ${this.id} lacks channel ${JSON.stringify(name)}`);
    }
    if (!('array' in def)) {
      const values = new Float64Array(this.samples);
      for (let t = 0; t < this.trajectories; t++) for (let i = 0, s = this.offsets[t]!; i < this.count(t); i++) values[s + i] = def.start + i * def.step;
      this.channels.set(name, values);
      return values;
    }
    const v = this.data.array(def.array);
    if (v.shape.length !== 1 || v.shape[0] !== this.samples) {
      fail('trajectory-set', `trajectory set ${this.id}: channel ${name} has shape (${v.shape.join(', ')}), not (${this.samples},)`);
    }
    this.channels.set(name, v.data);
    return v.data;
  }

  channelAt(name: string, t: number, i: number, shifted: boolean, revolution = 0): number {
    const m = this.count(t);
    const periods = revolution - (shifted ? 1 : 0);
    if (name === INDEX_CHANNEL) return periods === 0 ? i : i + periods * (m - 1);
    const u = this.uniform(name);
    if (u !== null) return u.start + (i + periods * (m - 1)) * u.step;
    return sampleOf(this.channel(name), this.offsets[t]!, m, i, periods);
  }

  channelColumn(name: string, first: number, end: number, revolution: number): Float64Array {
    const from = this.start(first);
    const out = new Float64Array(this.start(end) - from);
    const c = this.lagrange || this.uniform(name) !== null ? null : this.channel(name);
    for (let t = first; t < end; t++) {
      const m = this.count(t);
      const s = this.start(t);
      for (let i = 0; i < m; i++) out[s - from + i] = c === null ? this.channelBetween(name, t, i, 0, false, revolution) : sampleOf(c, s, m, i, revolution);
    }
    return out;
  }

  channelBetween(name: string, t: number, k: number, w: number, shifted: boolean, revolution = 0): number {
    const u = this.uniform(name);
    if (u !== null) return u.start + (k + w + (revolution - (shifted ? 1 : 0)) * (this.count(t) - 1)) * u.step;
    if (!this.lagrange) {
      const a = this.channelAt(name, t, k, shifted, revolution);
      return w === 0 ? a : (1 - w) * a + w * this.channelAt(name, t, k + 1, shifted, revolution);
    }
    const first = lagrangeWindow(k, w, this.count(t), this.weights);
    let v = 0;
    for (let j = 0; j < LAGRANGE_POINTS; j++) v += this.weights[j]! * this.channelAt(name, t, first + j, shifted, revolution);
    return v;
  }

  channelRate(name: string, t: number, k: number, w: number): number {
    const u = this.uniform(name);
    if (u !== null) return u.step;
    if (!this.lagrange) return this.channelAt(name, t, k + 1, false) - this.channelAt(name, t, k, false);
    const first = lagrangeRates(k, w, this.count(t), this.weights, this.rates);
    let v = 0;
    for (let j = 0; j < LAGRANGE_POINTS; j++) v += this.rates[j]! * this.channelAt(name, t, first + j, false);
    return v;
  }

  hasParameter(name: string): boolean {
    return name === INDEX_PARAMETER || Object.hasOwn(this.def.parameters ?? {}, name);
  }

  parameter(name: string, rule = 'input'): TypedArray {
    const cached = this.parameters.get(name);
    if (cached) return cached;
    if (name === INDEX_PARAMETER) {
      const index = Float64Array.from({ length: this.trajectories }, (_, t) => t);
      this.parameters.set(name, index);
      return index;
    }
    const def = this.def.parameters?.[name];
    if (def === undefined || !Object.hasOwn(this.def.parameters ?? {}, name)) {
      fail(rule, `trajectory set ${this.id} lacks parameter ${JSON.stringify(name)}`);
    }
    const v = this.data.array(def.array);
    if (v.shape.length !== 1 || v.shape[0] !== this.trajectories) {
      fail('trajectory-set', `trajectory set ${this.id}: parameter ${name} has shape (${v.shape.join(', ')}), not (${this.trajectories},)`);
    }
    this.parameters.set(name, v.data);
    return v.data;
  }

  hasAttr(name: string): boolean {
    return Object.hasOwn(this.def.attrs ?? {}, name);
  }

  attr(name: string): number {
    const v = this.def.attrs?.[name];
    if (v === undefined || !this.hasAttr(name)) fail('transform-channels', `trajectory set ${this.id} lacks attribute ${JSON.stringify(name)}`);
    return v;
  }
}

export class SetCache {
  private readonly scene: Scene;
  readonly data: DataStore;
  private readonly sets = new Map<string, SetData>();

  constructor(scene: Scene, data: DataStore) {
    this.scene = scene;
    this.data = data;
  }

  get(id: string): SetData {
    let s = this.sets.get(id);
    if (!s) {
      const def = this.scene.trajectory_sets[id];
      if (def === undefined || !Object.hasOwn(this.scene.trajectory_sets, id)) fail('trajectory-set', `trajectory set ${JSON.stringify(id)} is not declared`);
      s = new SetData(id, def, this.data);
      this.sets.set(id, s);
    }
    return s;
  }
}
