import { fail } from '../errors.js';
import type { ConstantScalar, Frame, Scalar } from '../scene.js';
import type { TrajectoryClock } from './clock.js';
import type { SetData } from './sets.js';
import type { Vec3 } from './types.js';

export type Axis = 'x' | 'y' | 'z';

const TURNED: Record<Axis, readonly [number, number]> = { x: [1, 2], y: [2, 0], z: [0, 1] };

export interface Turn {
  cos: Float64Array;
  sin: Float64Array;
}

export function rotateColumns(q: Float64Array, axis: Axis, { cos, sin }: Turn, transpose: boolean): void {
  const [u, v] = TURNED[axis];
  const sign = transpose ? -1 : 1;
  for (let i = 0, a = 0; i < cos.length; i++, a += 3) {
    const c = cos[i]!;
    const s = sign * sin[i]!;
    const x = q[a + u]!;
    const y = q[a + v]!;
    q[a + u] = c * x - s * y;
    q[a + v] = s * x + c * y;
  }
}

export function rotate(q: Vec3, axis: Axis, angle: number, transpose: boolean): void {
  const [u, v] = TURNED[axis];
  const c = Math.cos(angle);
  const s = transpose ? -Math.sin(angle) : Math.sin(angle);
  const x = q[u]!;
  const y = q[v]!;
  q[u] = c * x - s * y;
  q[v] = s * x + c * y;
}

function turnRate(v: Vec3, p: Vec3, axis: Axis, rate: number): void {
  if (rate === 0) return;
  if (axis === 'z') {
    v[0] -= rate * p[1];
    v[1] += rate * p[0];
  } else if (axis === 'x') {
    v[1] -= rate * p[2];
    v[2] += rate * p[1];
  } else {
    v[0] += rate * p[2];
    v[2] -= rate * p[0];
  }
}

export interface MotionEdge {
  readonly child: string;
  readonly parent: string;
  readonly origin: Scalar[] | { body: string } | undefined;
  readonly rotation: Frame['rotation'];
  readonly scale: Scalar | undefined;
  readonly pair?: PairFrame;
}

export interface MotionTrack {
  readonly set: SetData;
  readonly trajectory: number;
  readonly clock: TrajectoryClock;
}

export interface MotionHost {
  readonly time: string;
  motionTrack(bodyId: string): MotionTrack;
  motionRoute(bodyId: string, frame: string): { readonly up: readonly MotionEdge[]; readonly down: readonly MotionEdge[] };
}

interface Read {
  set: SetData;
  trajectory: number;
  k: number;
  w: number;
  inv: number;
}

interface Level {
  p: Vec3;
  v: Vec3;
  read: Read;
}

export class Kinematics {
  readonly host: MotionHost;
  private readonly levels: Level[] = [];
  private rate = 0;

  constructor(host: MotionHost) {
    this.host = host;
  }

  private level(depth: number): Level {
    let l = this.levels[depth];
    if (l === undefined) {
      if (depth > 64) fail('body-origin-cycle', 'the origins at bodies of a pair frame depend on themselves');
      l = { p: [0, 0, 0], v: [0, 0, 0], read: { set: undefined as unknown as SetData, trajectory: 0, k: 0, w: 0, inv: 0 } };
      this.levels[depth] = l;
    }
    return l;
  }

  span(bodyId: string): [number, number] {
    const { clock } = this.host.motionTrack(bodyId);
    const a = clock.valueAt(0);
    const b = clock.valueAt(clock.m - 1);
    return a < b ? [a, b] : [b, a];
  }

  knots(bodyId: string): Float64Array {
    const { clock } = this.host.motionTrack(bodyId);
    const out = new Float64Array(clock.m);
    for (let i = 0; i < clock.m; i++) out[i] = clock.valueAt(i);
    return out.sort();
  }

  motion(bodyId: string, frame: string, t: number, p: Vec3, v: Vec3 | null, depth = 0): void {
    const track = this.host.motionTrack(bodyId);
    const clock = track.clock;
    const raw = clock.fraction(t);
    const u = raw < 0 ? 0 : raw > 1 ? 1 : raw;
    const read = this.level(depth).read;
    read.set = track.set;
    read.trajectory = track.trajectory;
    read.k = clock.segment(u, read.k);
    read.w = clock.weight(u, read.k);
    read.inv = v !== null && raw === u ? 1 / clock.rate(read.k) : 0;
    if (v === null) track.set.blend(track.trajectory, read.k, read.w, p);
    else {
      track.set.blendRate(track.trajectory, read.k, read.w, p, v);
      v[0] *= read.inv;
      v[1] *= read.inv;
      v[2] *= read.inv;
    }
    const time = clock.value(read.k, read.w);
    const { up, down } = this.host.motionRoute(bodyId, frame);
    for (let i = 0; i < up.length; i++) this.edge(bodyId, up[i]!, p, v, read, time, depth, true);
    for (let i = 0; i < down.length; i++) this.edge(bodyId, down[i]!, p, v, read, time, depth, false);
  }

  private scalar(s: Scalar | ConstantScalar, read: Read): number {
    if (typeof s === 'number') {
      this.rate = 0;
      return s;
    }
    if ('attr' in s) {
      this.rate = 0;
      return (s.factor ?? 1) * read.set.attr(s.attr) + (s.offset ?? 0);
    }
    this.rate = read.inv === 0 ? 0 : read.set.channelRate(s.channel, read.trajectory, read.k, read.w) * read.inv;
    return read.set.channelBetween(s.channel, read.trajectory, read.k, read.w, false, 0);
  }

  private edge(bodyId: string, e: MotionEdge, p: Vec3, v: Vec3 | null, read: Read, time: number, depth: number, inverse: boolean): void {
    if (e.pair !== undefined) fail('pair-frame', `the path of body ${bodyId} to a pair frame passes through pair frame ${e.child}`);
    let o0 = 0;
    let o1 = 0;
    let o2 = 0;
    let d0 = 0;
    let d1 = 0;
    let d2 = 0;
    if (Array.isArray(e.origin)) {
      o0 = this.scalar(e.origin[0]!, read);
      d0 = this.rate;
      o1 = this.scalar(e.origin[1]!, read);
      d1 = this.rate;
      o2 = this.scalar(e.origin[2]!, read);
      d2 = this.rate;
    } else if (e.origin !== undefined) {
      const l = this.level(depth + 1);
      this.motion(e.origin.body, e.parent, time, l.p, v === null ? null : l.v, depth + 1);
      o0 = l.p[0];
      o1 = l.p[1];
      o2 = l.p[2];
      if (v !== null) {
        d0 = l.v[0];
        d1 = l.v[1];
        d2 = l.v[2];
      }
    }
    let s = 1;
    let ds = 0;
    if (e.scale !== undefined) {
      s = this.scalar(e.scale, read);
      ds = this.rate;
      if (s === 0) fail('origin', `the scale of frame ${e.child} is zero`);
    }
    const rot = e.rotation;
    let angle = 0;
    let da = 0;
    if (rot !== undefined) {
      angle = this.scalar(rot.angle, read);
      da = this.rate;
    }
    if (inverse) {
      p[0] /= s;
      p[1] /= s;
      p[2] /= s;
      if (v !== null) {
        v[0] = (v[0] - p[0] * ds) / s;
        v[1] = (v[1] - p[1] * ds) / s;
        v[2] = (v[2] - p[2] * ds) / s;
      }
      if (rot !== undefined) {
        rotate(p, rot.axis, angle, true);
        if (v !== null) {
          rotate(v, rot.axis, angle, true);
          turnRate(v, p, rot.axis, -da);
        }
      }
      p[0] += o0;
      p[1] += o1;
      p[2] += o2;
      if (v !== null) {
        v[0] += d0;
        v[1] += d1;
        v[2] += d2;
      }
      return;
    }
    p[0] -= o0;
    p[1] -= o1;
    p[2] -= o2;
    if (v !== null) {
      v[0] -= d0;
      v[1] -= d1;
      v[2] -= d2;
    }
    if (rot !== undefined) {
      rotate(p, rot.axis, angle, false);
      if (v !== null) {
        rotate(v, rot.axis, angle, false);
        turnRate(v, p, rot.axis, da);
      }
    }
    if (v !== null) {
      v[0] = s * v[0] + ds * p[0];
      v[1] = s * v[1] + ds * p[1];
      v[2] = s * v[2] + ds * p[2];
    }
    p[0] *= s;
    p[1] *= s;
    p[2] *= s;
  }
}

const between = (a: Vec3, b: Vec3): number => {
  const cx = a[1] * b[2] - a[2] * b[1];
  const cy = a[2] * b[0] - a[0] * b[2];
  const cz = a[0] * b[1] - a[1] * b[0];
  return Math.atan2(Math.sqrt(cx * cx + cy * cy + cz * cz), a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
};

export class PairFrame {
  readonly id: string;
  readonly parent: string;
  readonly primary: string;
  readonly secondary: string;
  readonly mu: number;
  readonly at: number | undefined;
  readonly origin: Vec3 = [0, 0, 0];
  readonly rows = new Float64Array(9);
  scale = 1;
  private readonly kinematics: Kinematics;
  private readonly r: Vec3 = [0, 0, 0];
  private readonly pp: Vec3 = [0, 0, 0];
  private readonly pv: Vec3 = [0, 0, 0];
  private readonly sp: Vec3 = [0, 0, 0];
  private readonly sv: Vec3 = [0, 0, 0];
  private readonly rk: Vec3 = [0, 0, 0];
  private spanOf: [number, number] | null = null;
  private last = NaN;
  private frozen = false;
  private knots: Float64Array | null = null;
  private theta: Float64Array | null = null;
  private knot = -1;
  private hint = 0;

  constructor(kinematics: Kinematics, id: string, parent: string, pair: NonNullable<Frame['pair']>) {
    this.kinematics = kinematics;
    this.id = id;
    this.parent = parent;
    this.primary = pair.primary;
    this.secondary = pair.secondary;
    this.mu = pair.mu ?? 0;
    this.at = pair.at;
  }

  get span(): [number, number] {
    if (this.spanOf === null) {
      const [a0, b0] = this.kinematics.span(this.primary);
      const [a1, b1] = this.kinematics.span(this.secondary);
      const a = Math.max(a0, a1);
      const b = Math.min(b0, b1);
      if (!(a < b)) fail('pair-frame', `the trajectories of bodies ${this.primary} and ${this.secondary} of pair frame ${this.id} do not overlap`);
      this.spanOf = [a, b];
      if (this.at !== undefined && !(this.at >= a && this.at <= b))
        fail('pair-frozen', `pair frame ${this.id} is frozen at ${this.at}, outside the span [${a}, ${b}] of its pair`);
    }
    return this.spanOf;
  }

  private clamp(t: number): number {
    const [a, b] = this.span;
    return t < a ? a : t > b ? b : t;
  }

  evaluate(t: number): void {
    if (t === this.last) return;
    if (this.at !== undefined) {
      if (!this.frozen) {
        this.axes(this.clamp(this.at));
        this.frozen = true;
      }
      this.kinematics.motion(this.primary, this.parent, this.clamp(t), this.origin, null);
      this.last = t;
      return;
    }
    this.axes(this.clamp(t));
    const { origin, pp, r, mu } = this;
    origin[0] = pp[0] + mu * r[0];
    origin[1] = pp[1] + mu * r[1];
    origin[2] = pp[2] + mu * r[2];
    this.last = t;
  }

  private axes(t: number): void {
    const { pp, pv, sp, sv, r, rows } = this;
    this.kinematics.motion(this.primary, this.parent, t, pp, pv);
    this.kinematics.motion(this.secondary, this.parent, t, sp, sv);
    r[0] = sp[0] - pp[0];
    r[1] = sp[1] - pp[1];
    r[2] = sp[2] - pp[2];
    const v0 = sv[0] - pv[0];
    const v1 = sv[1] - pv[1];
    const v2 = sv[2] - pv[2];
    const n0 = r[1] * v2 - r[2] * v1;
    const n1 = r[2] * v0 - r[0] * v2;
    const n2 = r[0] * v1 - r[1] * v0;
    const d = Math.hypot(r[0], r[1], r[2]);
    const h = Math.hypot(n0, n1, n2);
    if (!(d > 0 && h > 0 && Number.isFinite(d * h)))
      fail(
        'pair-frame',
        `in pair frame ${this.id} at ${t}, the position or the velocity of ${this.secondary} relative to ${this.primary} gives r = 0 or r × v = 0`,
      );
    rows[0] = r[0] / d;
    rows[1] = r[1] / d;
    rows[2] = r[2] / d;
    rows[6] = n0 / h;
    rows[7] = n1 / h;
    rows[8] = n2 / h;
    rows[3] = rows[7] * rows[2] - rows[8] * rows[1];
    rows[4] = rows[8] * rows[0] - rows[6] * rows[2];
    rows[5] = rows[6] * rows[1] - rows[7] * rows[0];
    this.scale = 1 / d;
  }

  apply(q: Vec3, inverse: boolean): void {
    const m = this.rows;
    const o = this.origin;
    const s = this.scale;
    if (inverse) {
      const x = q[0] / s;
      const y = q[1] / s;
      const z = q[2] / s;
      q[0] = o[0] + m[0] * x + m[3] * y + m[6] * z;
      q[1] = o[1] + m[1] * x + m[4] * y + m[7] * z;
      q[2] = o[2] + m[2] * x + m[5] * y + m[8] * z;
      return;
    }
    const x = q[0] - o[0];
    const y = q[1] - o[1];
    const z = q[2] - o[2];
    q[0] = s * (m[0] * x + m[1] * y + m[2] * z);
    q[1] = s * (m[3] * x + m[4] * y + m[5] * z);
    q[2] = s * (m[6] * x + m[7] * y + m[8] * z);
  }

  turn(q: Vec3, inverse: boolean): void {
    const m = this.rows;
    const x = q[0];
    const y = q[1];
    const z = q[2];
    if (inverse) {
      q[0] = m[0] * x + m[3] * y + m[6] * z;
      q[1] = m[1] * x + m[4] * y + m[7] * z;
      q[2] = m[2] * x + m[5] * y + m[8] * z;
      return;
    }
    q[0] = m[0] * x + m[1] * y + m[2] * z;
    q[1] = m[3] * x + m[4] * y + m[5] * z;
    q[2] = m[6] * x + m[7] * y + m[8] * z;
  }

  private relative(t: number, out: Vec3): void {
    this.kinematics.motion(this.primary, this.parent, t, this.pp, null);
    this.kinematics.motion(this.secondary, this.parent, t, out, null);
    out[0] -= this.pp[0];
    out[1] -= this.pp[1];
    out[2] -= this.pp[2];
  }

  private prepare(): void {
    const [a, b] = this.span;
    const all = this.kinematics.knots(this.secondary);
    let n = 2;
    for (const x of all) if (x > a && x < b) n++;
    const knots = new Float64Array(n);
    knots[0] = a;
    knots[n - 1] = b;
    let i = 1;
    for (const x of all) if (x > a && x < b) knots[i++] = x;
    const theta = new Float64Array(n);
    const prev = this.rk;
    const next = this.r;
    this.relative(a, prev);
    for (let j = 1; j < n; j++) {
      this.relative(knots[j]!, next);
      theta[j] = theta[j - 1]! + between(prev, next);
      prev[0] = next[0];
      prev[1] = next[1];
      prev[2] = next[2];
    }
    this.knots = knots;
    this.theta = theta;
    this.knot = -1;
    this.last = NaN;
  }

  angle(t: number): number {
    if (this.at !== undefined) fail('pair-angle', `pair frame ${this.id} is frozen and does not have an angle`);
    if (this.knots === null) this.prepare();
    const knots = this.knots!;
    const tc = this.clamp(t);
    const last = knots.length - 2;
    let k = Math.min(this.hint, last);
    if (!(knots[k]! <= tc && tc <= knots[k + 1]!)) {
      let lo = 0;
      let hi = last;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (knots[mid]! <= tc) lo = mid;
        else hi = mid - 1;
      }
      k = lo;
    }
    this.hint = k;
    if (k !== this.knot) {
      this.relative(knots[k]!, this.rk);
      this.knot = k;
      this.last = NaN;
    }
    this.evaluate(t);
    return this.theta![k]! + between(this.rk, this.r);
  }
}
