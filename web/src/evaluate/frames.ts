import { fail } from '../errors.js';
import { INDEX_CHANNEL, type ConstantScalar, type Frame, type Scalar, type Scene, type TrajectorySet } from '../scene.js';
import { bound, TrajectoryClock } from './clock.js';
import type { SetCache, SetData } from './sets.js';
import type { Vec3 } from './types.js';

export interface Context {
  set: SetData;
  trajectory: number;
  sample: number;
  shifted: boolean;
  revolution?: number;
  w?: number;
}

export function scalarValue(s: Scalar | ConstantScalar, ctx: Context): number {
  if (typeof s === 'number') {
    if (!Number.isFinite(s)) fail('finite-number', `a scalar is ${s}, not finite`);
    return s;
  }
  if (s === null || typeof s !== 'object') fail('context-number', `${JSON.stringify(s)} is not a scalar`);
  if ('attr' in s) return (s.factor ?? 1) * ctx.set.attr(s.attr) + (s.offset ?? 0);
  if (s.channel === INDEX_CHANNEL) fail('context-number', `${INDEX_CHANNEL} is not allowed in a frame edge`);
  const a = ctx.set.channelAt(s.channel, ctx.trajectory, ctx.sample, ctx.shifted, ctx.revolution ?? 0);
  const w = ctx.w ?? 0;
  return w === 0 ? a : (1 - w) * a + w * ctx.set.channelAt(s.channel, ctx.trajectory, ctx.sample + 1, ctx.shifted, ctx.revolution ?? 0);
}

function point(p: unknown, what: string, channels = false): Scalar[] {
  if (!Array.isArray(p) || p.length !== 3) fail('origin', `${what} is three scalars, not ${JSON.stringify(p)}`);
  if (!channels)
    for (const s of p) if (s !== null && typeof s === 'object' && 'channel' in s) fail('origin', `${what} takes a number or an attribute, not a channel`);
  return p as Scalar[];
}

function rotate(p: Vec3, axis: 'x' | 'y' | 'z', angle: number, transpose: boolean): Vec3 {
  const c = Math.cos(angle);
  const s = transpose ? -Math.sin(angle) : Math.sin(angle);
  const [x, y, z] = p;
  if (axis === 'z') return [c * x - s * y, s * x + c * y, z];
  if (axis === 'x') return [x, c * y - s * z, s * y + c * z];
  return [c * x + s * z, y, -s * x + c * z];
}

export class FrameTree {
  private readonly frames: Record<string, Frame | undefined>;
  private readonly depth = new Map<string, number>();
  private readonly paths = new Map<string, Map<string, { up: readonly string[]; down: readonly string[] }>>();
  readonly root: string;

  constructor(frames: Record<string, Frame | undefined>) {
    this.frames = frames;
    const ids = Object.keys(frames);
    const roots = ids.filter((id) => frames[id]!.parent === undefined);
    if (roots.length !== 1) fail('frame', `the frames have ${roots.length} roots, not one: ${JSON.stringify(roots)}`);
    this.root = roots[0]!;
    const root = frames[this.root]!;
    if (root.origin !== undefined || root.rotation !== undefined || root.scale !== undefined) {
      fail('frame', `the root frame ${this.root} has an origin, a rotation, or a scale`);
    }
    for (const id of ids) {
      const s = frames[id]!.scale;
      if (s === 0 || (s !== undefined && typeof s === 'object' && 'attr' in s && (s.factor ?? 1) === 0 && (s.offset ?? 0) === 0)) {
        fail('origin', `the scale of frame ${id} is zero`);
      }
    }
    for (const id of ids) {
      let d = 0;
      for (let f: string | undefined = id; f !== this.root; d++) {
        const parent: string | undefined = frames[f!]!.parent;
        if (parent === undefined || !Object.hasOwn(frames, parent)) fail('frame', `the parent ${parent} of frame ${f} is not declared`);
        if (d > ids.length) fail('frame', `the parents of frame ${id} form a cycle`);
        f = parent;
      }
      this.depth.set(id, d);
    }
  }

  has(id: string): boolean {
    return this.depth.has(id);
  }

  frame(id: string): Frame {
    if (!this.has(id)) fail('frame', `frame ${JSON.stringify(id)} is not declared`);
    return this.frames[id]!;
  }

  inSubtree(id: string, ancestor: string): boolean {
    for (let f: string | undefined = id; f !== undefined; f = this.frames[f]!.parent) if (f === ancestor) return true;
    return false;
  }

  path(a: string, b: string): { up: readonly string[]; down: readonly string[] } {
    let from = this.paths.get(a);
    const known = from?.get(b);
    if (known !== undefined) return known;
    this.frame(a);
    this.frame(b);
    const up: string[] = [];
    const down: string[] = [];
    let x = a;
    let y = b;
    while (this.depth.get(x)! > this.depth.get(y)!) (up.push(x), (x = this.frames[x]!.parent!));
    while (this.depth.get(y)! > this.depth.get(x)!) (down.push(y), (y = this.frames[y]!.parent!));
    while (x !== y) {
      up.push(x);
      down.push(y);
      x = this.frames[x]!.parent!;
      y = this.frames[y]!.parent!;
    }
    const found = { up, down: down.reverse() };
    if (from === undefined) this.paths.set(a, (from = new Map()));
    from.set(b, found);
    return found;
  }
}

export interface Requirements {
  channels: Set<string>;
  attrs: Set<string>;
}

const scalarNeeds = (s: Scalar | ConstantScalar | undefined, req: Requirements): void => {
  if (s === undefined || typeof s === 'number') return;
  if ('attr' in s) req.attrs.add(s.attr);
  else req.channels.add(s.channel);
};

interface Edge {
  parent: string;
  origin: Scalar[] | { body: string } | undefined;
  rotation: Frame['rotation'];
  scale: Scalar | undefined;
}

type Body = NonNullable<NonNullable<Scene['bodies']>[string]>;

export interface Track {
  set: SetData;
  trajectory: number;
  clock: TrajectoryClock;
}

export class Frames {
  readonly tree: FrameTree;
  private readonly scene: Scene;
  private readonly sets: SetCache | undefined;
  private readonly active = new Set<string>();
  private readonly edges = new Map<string, Edge>();
  private readonly bodies = new Map<string, { body: Body; frame: string }>();
  private readonly tracks = new Map<string, Track>();
  private readonly timeChannel: { channel: string };

  constructor(scene: Scene, sets?: SetCache) {
    this.scene = scene;
    this.sets = sets;
    this.timeChannel = { channel: scene.clock.channels[0]! };
    this.tree = new FrameTree(scene.frames);
    for (const id of Object.keys(scene.frames)) this.requirements(id, this.tree.root);
  }

  private known(bodyId: string): { body: Body; frame: string } {
    const known = this.bodies.get(bodyId);
    if (known !== undefined) return known;
    const bodies = this.scene.bodies ?? {};
    if (!Object.hasOwn(bodies, bodyId)) fail('body', `body ${JSON.stringify(bodyId)} is not declared`);
    const body = bodies[bodyId]!;
    const hasPosition = body.position !== undefined;
    if (hasPosition === (body.trajectory !== undefined))
      fail('body', `body ${bodyId} has ${hasPosition ? 'both a position and a trajectory' : 'neither a position nor a trajectory'}`);
    let frame = body.frame;
    if (body.trajectory === undefined) point(body.position, `the position of body ${bodyId}`);
    else {
      const set = this.trackSet(bodyId, body.trajectory);
      frame ??= set.frame;
    }
    if (frame === undefined || !Object.hasOwn(this.scene.frames, frame))
      fail('body', `body ${bodyId} is in frame ${JSON.stringify(frame)}, which is not declared`);
    const found = { body, frame };
    this.bodies.set(bodyId, found);
    return found;
  }

  private trackSet(bodyId: string, trajectory: NonNullable<Body['trajectory']>): TrajectorySet {
    const { clock } = this.scene;
    if (clock.mode !== 'epoch') fail('body-trajectory', `body ${bodyId} has a trajectory, and the clock is not in epoch mode`);
    if (clock.channels[0] === INDEX_CHANNEL) fail('body-trajectory', `body ${bodyId} has a trajectory, and the first clock channel is ${INDEX_CHANNEL}`);
    const sets = this.scene.trajectory_sets;
    if (!Object.hasOwn(sets, trajectory.set))
      fail('body-trajectory', `body ${bodyId} moves along trajectory set ${JSON.stringify(trajectory.set)}, which is not declared`);
    const set = sets[trajectory.set]!;
    if (!Number.isInteger(trajectory.member) || trajectory.member < 0 || trajectory.member >= set.trajectories)
      fail('body-trajectory', `body ${bodyId} moves along member ${String(trajectory.member)}, which is not a trajectory of trajectory set ${trajectory.set}`);
    const missing = clock.channels.filter((c) => c !== INDEX_CHANNEL && !Object.hasOwn(set.channels ?? {}, c));
    if (missing.length > 0)
      fail('body-trajectory', `body ${bodyId} moves along trajectory set ${trajectory.set}, which lacks clock channels ${missing.join(', ')}`);
    return set;
  }

  private body(bodyId: string): Body {
    return this.known(bodyId).body;
  }

  bodyFrame(bodyId: string): string {
    return this.known(bodyId).frame;
  }

  hidable(bodyId: string): boolean {
    const body = this.body(bodyId);
    return body.before === 'hidden' || body.after === 'hidden';
  }

  track(bodyId: string, channel: string): Track | null {
    const trajectory = this.body(bodyId).trajectory;
    if (trajectory === undefined) return null;
    const key = `${bodyId}\0${channel}`;
    let t = this.tracks.get(key);
    if (t === undefined) {
      if (this.sets === undefined) fail('body-trajectory', `body ${bodyId} has a trajectory, and its data is not loaded`);
      const set = this.sets.get(trajectory.set);
      t = { set, trajectory: trajectory.member, clock: new TrajectoryClock(set, trajectory.member, channel) };
      this.tracks.set(key, t);
    }
    return t;
  }

  trackPosition(bodyId: string, frame: string, track: Track, u: number, axis = -1, offset = 0): Vec3 {
    const { set, trajectory } = track;
    const { k, w } = track.clock.locate(u);
    const a = set.position(trajectory, k);
    const b = set.position(trajectory, k + 1);
    const p: Vec3 = [(1 - w) * a[0] + w * b[0], (1 - w) * a[1] + w * b[1], (1 - w) * a[2] + w * b[2]];
    if (axis >= 0) p[axis]! += offset;
    return this.transform(p, this.bodyFrame(bodyId), frame, { set, trajectory, sample: k, shifted: false, w });
  }

  private edgeOf(child: string): Edge {
    let e = this.edges.get(child);
    if (e === undefined) {
      const f = this.tree.frame(child);
      const origin = Array.isArray(f.origin) ? point(f.origin, `the origin of frame ${child}`, true) : f.origin;
      e = { parent: f.parent!, origin, rotation: f.rotation, scale: f.scale };
      this.edges.set(child, e);
    }
    return e;
  }

  transform(p: Vec3, from: string, to: string, ctx: Context): Vec3 {
    const { up, down } = this.tree.path(from, to);
    let q = p;
    for (const child of up) q = this.edge(child, q, ctx, true);
    for (const child of down) q = this.edge(child, q, ctx, false);
    return q;
  }

  bodyRadius(bodyId: string): number | undefined {
    return this.body(bodyId).radius;
  }

  bodyPosition(bodyId: string, frame: string, ctx: Context, axis = -1, offset = 0): Vec3 {
    const body = this.body(bodyId);
    const track = this.track(bodyId, this.timeChannel.channel);
    if (track !== null) return this.trackPosition(bodyId, frame, track, bound(track.clock.fraction(scalarValue(this.timeChannel, ctx)))!, axis, offset);
    const p = body.position!.map((s) => scalarValue(s, ctx)) as Vec3;
    if (axis >= 0) p[axis]! += offset;
    return this.transform(p, this.bodyFrame(bodyId), frame, ctx);
  }

  private edge(child: string, p: Vec3, ctx: Context, inverse: boolean): Vec3 {
    const f = this.edgeOf(child);
    let o: Vec3 = [0, 0, 0];
    if (Array.isArray(f.origin)) o = [scalarValue(f.origin[0]!, ctx), scalarValue(f.origin[1]!, ctx), scalarValue(f.origin[2]!, ctx)];
    else if (f.origin !== undefined) {
      if (this.active.has(child)) fail('body-origin-cycle', `the origin of frame ${child} depends on itself`);
      this.active.add(child);
      try {
        o = this.bodyPosition(f.origin.body, f.parent, ctx);
      } finally {
        this.active.delete(child);
      }
    }
    const scale = f.scale === undefined ? 1 : scalarValue(f.scale, ctx);
    if (scale === 0) fail('origin', `the scale of frame ${child} is zero`);
    const rot = f.rotation;
    const angle = rot === undefined ? 0 : scalarValue(rot.angle, ctx);
    if (!inverse) {
      let d: Vec3 = [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
      if (rot !== undefined) d = rotate(d, rot.axis, angle, false);
      return [scale * d[0], scale * d[1], scale * d[2]];
    }
    let d: Vec3 = [p[0] / scale, p[1] / scale, p[2] / scale];
    if (rot !== undefined) d = rotate(d, rot.axis, angle, true);
    return [o[0] + d[0], o[1] + d[1], o[2] + d[2]];
  }

  requirements(from: string, to: string, req: Requirements = { channels: new Set(), attrs: new Set() }): Requirements {
    const { up, down } = this.tree.path(from, to);
    for (const child of [...up, ...down]) {
      if (this.active.has(child)) fail('body-origin-cycle', `the origin of frame ${child} depends on itself`);
      this.active.add(child);
      try {
        const f = this.tree.frame(child);
        if (Array.isArray(f.origin)) point(f.origin, `the origin of frame ${child}`, true).forEach((s) => scalarNeeds(s, req));
        else if (f.origin !== undefined) {
          if (this.hidable(f.origin.body)) fail('body-context', `frame ${child} has its origin at body ${f.origin.body}, which can be hidden`);
          this.bodyRequirements(f.origin.body, f.parent!, req);
        }
        scalarNeeds(f.rotation?.angle, req);
        scalarNeeds(f.scale, req);
      } finally {
        this.active.delete(child);
      }
    }
    return req;
  }

  bodyRequirements(bodyId: string, frame: string, req: Requirements = { channels: new Set(), attrs: new Set() }): Requirements {
    const body = this.body(bodyId);
    if (body.trajectory === undefined) {
      body.position!.forEach((s) => scalarNeeds(s, req));
      return this.requirements(this.bodyFrame(bodyId), frame, req);
    }
    const own = this.requirements(this.bodyFrame(bodyId), frame);
    const set = this.scene.trajectory_sets[body.trajectory.set]!;
    const lacks = [
      ...[...own.channels].filter((c) => c !== INDEX_CHANNEL && !Object.hasOwn(set.channels ?? {}, c)).map((c) => `channel ${c}`),
      ...[...own.attrs].filter((a) => !Object.hasOwn(set.attrs ?? {}, a)).map((a) => `attribute ${a}`),
    ];
    if (lacks.length > 0) fail('transform-channels', `trajectory set ${body.trajectory.set} lacks ${lacks.join(', ')} for body ${bodyId} in frame ${frame}`);
    req.channels.add(this.timeChannel.channel);
    return req;
  }
}
