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
  clock?: ClockAt;
}

export interface ClockAt {
  channel: string;
  value: number;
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

function rotate(q: Vec3, axis: 'x' | 'y' | 'z', angle: number, transpose: boolean): void {
  const c = Math.cos(angle);
  const s = transpose ? -Math.sin(angle) : Math.sin(angle);
  const x = q[0];
  const y = q[1];
  const z = q[2];
  if (axis === 'z') {
    q[0] = c * x - s * y;
    q[1] = s * x + c * y;
  } else if (axis === 'x') {
    q[1] = c * y - s * z;
    q[2] = s * y + c * z;
  } else {
    q[0] = c * x + s * z;
    q[2] = -s * x + c * z;
  }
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
  child: string;
  parent: string;
  origin: Scalar[] | { body: string } | undefined;
  rotation: Frame['rotation'];
  scale: Scalar | undefined;
  at?: { known: Known; route: Route };
}

interface Route {
  up: Edge[];
  down: Edge[];
}

type Body = NonNullable<NonNullable<Scene['bodies']>[string]>;

export interface Track {
  readonly body: string;
  readonly frame: string;
  readonly set: SetData;
  readonly trajectory: number;
  readonly clock: TrajectoryClock;
  readonly context: Context;
  busy: boolean;
}

interface Known {
  id: string;
  body: Body;
  frame: string;
  tracks: Map<string, Track> | null;
}

export class Frames {
  readonly tree: FrameTree;
  private readonly scene: Scene;
  private readonly sets: SetCache | undefined;
  private readonly active = new Set<string>();
  private readonly edges = new Map<string, Edge>();
  private readonly routes = new Map<string, Map<string, Route>>();
  private readonly bodies = new Map<string, Known>();
  private readonly clocks = new Map<string, TrajectoryClock>();
  private readonly timeChannel: { channel: string };
  private readonly origins: Vec3[] = [];
  private depth = 0;

  constructor(scene: Scene, sets?: SetCache) {
    this.scene = scene;
    this.sets = sets;
    this.timeChannel = { channel: scene.clock.channels[0]! };
    this.tree = new FrameTree(scene.frames);
    for (const id of Object.keys(scene.frames)) this.requirements(id, this.tree.root);
  }

  private known(bodyId: string): Known {
    const known = this.bodies.get(bodyId);
    if (known !== undefined) return known;
    const bodies = this.scene.bodies ?? {};
    if (!Object.hasOwn(bodies, bodyId)) fail('body', `body ${JSON.stringify(bodyId)} is not declared`);
    const body = bodies[bodyId]!;
    const hasPosition = body.position !== undefined;
    if (hasPosition === (body.trajectory !== undefined))
      fail('body', `body ${bodyId} has ${hasPosition ? 'both a position and a trajectory' : 'neither a position nor a trajectory'}`);
    let frame = body.frame;
    if (body.trajectory === undefined) {
      point(body.position, `the position of body ${bodyId}`);
      if (body.before !== undefined || body.after !== undefined) fail('body-trajectory', `body ${bodyId} has a before or an after but not a trajectory`);
    } else {
      const set = this.trackSet(bodyId, body.trajectory);
      frame ??= set.frame;
    }
    if (frame === undefined || !Object.hasOwn(this.scene.frames, frame))
      fail('body', `body ${bodyId} is in frame ${JSON.stringify(frame)}, which is not declared`);
    const found: Known = { id: bodyId, body, frame, tracks: body.trajectory === undefined ? null : new Map() };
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
    return this.trackOf(this.known(bodyId), channel);
  }

  private trackOf(known: Known, channel: string): Track | null {
    if (known.tracks === null) return null;
    let t = known.tracks.get(channel);
    if (t === undefined) {
      const bodyId = known.id;
      if (this.sets === undefined) fail('body-trajectory', `body ${bodyId} has a trajectory, and its data is not loaded`);
      const { set: id, member } = known.body.trajectory!;
      const set = this.sets.get(id);
      const context: Context = { set, trajectory: member, sample: 0, shifted: false, w: 0 };
      const key = `${id}\u0000${member}\u0000${channel}`;
      let clock = this.clocks.get(key);
      if (clock === undefined) this.clocks.set(key, (clock = new TrajectoryClock(set, member, channel)));
      t = { body: bodyId, frame: known.frame, set, trajectory: member, clock, context, busy: false };
      known.tracks.set(channel, t);
    }
    return t;
  }

  trackPosition(track: Track, frame: string, u: number, out: Vec3 = [0, 0, 0], axis = -1, offset = 0): Vec3 {
    return this.trackAlong(track, this.route(track.frame, frame), u, out, axis, offset);
  }

  private trackAlong(track: Track, route: Route, u: number, out: Vec3, axis: number, offset: number): Vec3 {
    const busy = track.busy;
    const ctx = busy ? { ...track.context } : track.context;
    const k = track.clock.segment(u, ctx.sample);
    const w = track.clock.weight(u, k);
    ctx.sample = k;
    ctx.w = w;
    track.set.blend(track.trajectory, k, w, out);
    if (axis >= 0) out[axis]! += offset;
    track.busy = true;
    try {
      this.along(out, route, ctx);
    } finally {
      track.busy = busy;
    }
    return out;
  }

  bodyOnTrack(bodyId: string, frame: string, track: Track, u: number, out: Vec3): Vec3 {
    const busy = track.busy;
    const ctx = busy ? { ...track.context } : track.context;
    ctx.sample = track.clock.segment(u, ctx.sample);
    ctx.w = track.clock.weight(u, ctx.sample);
    track.busy = true;
    try {
      return this.bodyPositionInto(bodyId, frame, ctx, out);
    } finally {
      track.busy = busy;
    }
  }

  private edgeOf(child: string): Edge {
    let e = this.edges.get(child);
    if (e === undefined) {
      const f = this.tree.frame(child);
      const origin = Array.isArray(f.origin) ? point(f.origin, `the origin of frame ${child}`, true) : f.origin;
      e = { child, parent: f.parent!, origin, rotation: f.rotation, scale: f.scale };
      this.edges.set(child, e);
    }
    return e;
  }

  transform(p: Vec3, from: string, to: string, ctx: Context): Vec3 {
    const q: Vec3 = [p[0], p[1], p[2]];
    this.transformInto(q, from, to, ctx);
    return q;
  }

  private route(from: string, to: string): Route {
    let byTarget = this.routes.get(from);
    let r = byTarget?.get(to);
    if (r === undefined) {
      const { up, down } = this.tree.path(from, to);
      r = { up: up.map((c) => this.edgeOf(c)), down: down.map((c) => this.edgeOf(c)) };
      if (byTarget === undefined) this.routes.set(from, (byTarget = new Map()));
      byTarget.set(to, r);
    }
    return r;
  }

  transformInto(q: Vec3, from: string, to: string, ctx: Context): void {
    this.along(q, this.route(from, to), ctx);
  }

  private along(q: Vec3, { up, down }: Route, ctx: Context): void {
    for (let i = 0; i < up.length; i++) this.edge(up[i]!, q, ctx, true);
    for (let i = 0; i < down.length; i++) this.edge(down[i]!, q, ctx, false);
  }

  turnInto(q: Vec3, from: string, to: string, ctx: Context): void {
    const { up, down } = this.route(from, to);
    for (const f of up) if (f.rotation !== undefined) rotate(q, f.rotation.axis, scalarValue(f.rotation.angle, ctx), true);
    for (const f of down) if (f.rotation !== undefined) rotate(q, f.rotation.axis, scalarValue(f.rotation.angle, ctx), false);
  }

  turnRequirements(from: string, to: string): Requirements {
    const req: Requirements = { channels: new Set(), attrs: new Set() };
    const { up, down } = this.route(from, to);
    for (const f of [...up, ...down]) scalarNeeds(f.rotation?.angle, req);
    return req;
  }

  bodyRadius(bodyId: string): number | undefined {
    return this.body(bodyId).radius;
  }

  bodyPosition(bodyId: string, frame: string, ctx: Context, axis = -1, offset = 0): Vec3 {
    return this.bodyPositionInto(bodyId, frame, ctx, [0, 0, 0], axis, offset);
  }

  bodyPositionInto(bodyId: string, frame: string, ctx: Context, out: Vec3, axis = -1, offset = 0): Vec3 {
    const known = this.known(bodyId);
    return this.place(known, this.route(known.frame, frame), ctx, out, axis, offset);
  }

  private place(known: Known, route: Route, ctx: Context, out: Vec3, axis = -1, offset = 0): Vec3 {
    if (known.tracks !== null) {
      const at = ctx.clock;
      const track = this.trackOf(known, at === undefined ? this.timeChannel.channel : at.channel)!;
      const value = at === undefined ? scalarValue(this.timeChannel, ctx) : at.value;
      return this.trackAlong(track, route, bound(track.clock.fraction(value))!, out, axis, offset);
    }
    const position = known.body.position!;
    out[0] = scalarValue(position[0]!, ctx);
    out[1] = scalarValue(position[1]!, ctx);
    out[2] = scalarValue(position[2]!, ctx);
    if (axis >= 0) out[axis]! += offset;
    this.along(out, route, ctx);
    return out;
  }

  private edge(f: Edge, q: Vec3, ctx: Context, inverse: boolean): void {
    let o0 = 0;
    let o1 = 0;
    let o2 = 0;
    if (Array.isArray(f.origin)) {
      o0 = scalarValue(f.origin[0]!, ctx);
      o1 = scalarValue(f.origin[1]!, ctx);
      o2 = scalarValue(f.origin[2]!, ctx);
    } else if (f.origin !== undefined) {
      const o = (this.origins[this.depth] ??= [0, 0, 0]);
      this.depth++;
      let at = f.at;
      if (at === undefined) {
        const known = this.known(f.origin.body);
        at = f.at = { known, route: this.route(known.frame, f.parent) };
      }
      try {
        this.place(at.known, at.route, ctx, o);
      } finally {
        this.depth--;
      }
      o0 = o[0];
      o1 = o[1];
      o2 = o[2];
    }
    const scale = f.scale === undefined ? 1 : scalarValue(f.scale, ctx);
    if (scale === 0) fail('origin', `the scale of frame ${f.child} is zero`);
    const rot = f.rotation;
    const angle = rot === undefined ? 0 : scalarValue(rot.angle, ctx);
    if (!inverse) {
      q[0] = q[0] - o0;
      q[1] = q[1] - o1;
      q[2] = q[2] - o2;
      if (rot !== undefined) rotate(q, rot.axis, angle, false);
      q[0] = scale * q[0];
      q[1] = scale * q[1];
      q[2] = scale * q[2];
      return;
    }
    q[0] = q[0] / scale;
    q[1] = q[1] / scale;
    q[2] = q[2] / scale;
    if (rot !== undefined) rotate(q, rot.axis, angle, true);
    q[0] = o0 + q[0];
    q[1] = o1 + q[1];
    q[2] = o2 + q[2];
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
