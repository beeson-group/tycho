import { ACCENT, mixHex, type Theme } from './colors.js';
import { rgba } from './paint.js';
import type { PanelAreaRenderer, PanelPlane } from './renderer.js';
import { beziers, closure, DEGREE, deviation, ends, fitStroke, knots, LIVE_SAMPLES, samplePoints, SPACING, subsample, thin } from './sketch.js';

/** What a press on a panel of a 2d camera does: it moves the camera, draws a sketch, or draws a pull. */
export type BoardMode = 'off' | 'sketch' | 'pull';

/** How the ends of a closed sketch were joined. */
export interface SketchJoin {
  /**
   * `crossing` and `gap` are the two cases of the closing rule. `button` is a call of `closeSketch`. `forced` is a call of `addSketch`
   * with `closed: true` for points whose ends the closing rule did not join.
   */
  how: 'crossing' | 'gap' | 'button' | 'forced';
  /** The distance in px from the end of the stroke to its start, at the scale at which the sketch was closed. */
  gap: number;
  /** The closing radius of the stroke in px. */
  radius: number;
}

/** The options of `addSketch`. */
export interface SketchOptions {
  /** True closes the sketch, and false leaves it open. Without it, the closing rule decides. */
  closed?: boolean;
  /** The px per unit of the display frame at which the points are fitted and joined, as one number or as two for across and up the panel. */
  pixelsPerUnit?: number | [number, number];
  /**
   * True takes the points as the control points of the sketch, four or more, without a fit and without the closing rule. The sketch is then
   * open unless `closed` is true, and `pixelsPerUnit` is ignored.
   */
  controlPoints?: boolean;
}

/** A sketch as the page reads it, i.e. a uniform cubic B-spline in the display frame of its panel. */
export interface Sketch {
  /** A positive integer that no other sketch of the viewer has. */
  id: number;
  closed: boolean;
  degree: number;
  /** x, y, and z of each control point. A closed sketch lists each control point once. */
  controlPoints: Float64Array;
  /**
   * For an open sketch of n control points, the n + 4 knots of a clamped uniform spline. For a closed sketch, the n + 7 knots from 0 to
   * n + 6 of the spline whose control points are followed by the first three again, which runs once around from the knot 3 to n + 3.
   */
  knots: Float64Array;
}

/** The detail of the event `tycho-sketch`. */
export interface SketchDetail {
  panel: string;
  change: 'add' | 'edit' | 'remove' | 'clear' | 'undo';
  /** True during a drag, and false on release and after a call. */
  live: boolean;
  /** The sketch that changed, or null when all sketches of the panel were removed. */
  sketch: Sketch | null;
  /** How the sketch was closed, or null for an open sketch and when all sketches were removed. */
  join: SketchJoin | null;
  /** The largest distance in px between the stroke and the spline, at the scale of the panel. */
  error: number;
}

/** The detail of the event `tycho-pull`. */
export interface PullDetail {
  panel: string;
  phase: 'start' | 'move' | 'end' | 'cancel';
  /** x, y, and z of the origin in the display frame of the panel. */
  origin: [number, number, number];
  /** From the origin to the pointer, in the display frame. */
  vector: [number, number, number];
  /** The id of the display frame. */
  frame: string;
  /** `mouse`, `touch`, or `pen`. */
  pointerType: string;
  /** The px per unit of the display frame, across and up the panel. */
  pixelsPerUnit: [number, number];
}

/** The part of the display plane that a panel of a 2d camera shows, and the rectangle of its drawing in CSS px from the top left corner of the viewer. */
export interface PanelView {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface BoardHost {
  renderer(): PanelAreaRenderer | null;
  panels(): string[];
  shown(pid: string): { declared: string; axes: [number, number] | null } | null;
  inert(): boolean;
  invalidate(): void;
  emit(type: 'tycho-sketch' | 'tycho-pull', detail: SketchDetail | PullDetail): void;
}

interface Stored {
  id: number;
  closed: boolean;
  join: SketchJoin | null;
  points: Float64Array;
  stroke: ArrayLike<number>;
  params: Float64Array;
  error: number;
}

interface PanelBoard {
  declared: string;
  readonly axes: [number, number];
  mode: BoardMode;
  sketches: Stored[];
  active: number | null;
}

interface Held {
  pid: string;
  board: PanelBoard;
  pointer: number;
  pointerType: string;
  client: [number, number];
  plane: PanelPlane;
  dirty: boolean;
}

interface Stroke extends Held {
  kind: 'stroke';
  sketch: Stored;
  samples: number[];
  x: number;
  y: number;
  ring: number | null;
}

interface Drag extends Held {
  kind: 'drag';
  sketch: Stored;
  index: number;
  grab: [number, number];
  from: [number, number];
  at: [number, number];
  before: Float64Array;
  moved: boolean;
  sent: boolean;
}

interface Pull extends Held {
  kind: 'pull';
  origin: [number, number];
  at: [number, number];
}

const CONTROL_POINT_REACH_PX = { mouse: 12, coarse: 22 } as const;
const DRAG_SLACK_PX = 4;
const SAMPLES_PER_SPAN_ON_CLOSE = 8;
const ACTIVE_SKETCH_PREFERENCE_PX = 2;

interface Mapping {
  view: Pick<PanelPlane['view'], 'x0' | 'x1' | 'y0' | 'y1'>;
  rect: PanelPlane['rect'];
}

const atScale = (sx: number, sy: number): Mapping => ({ view: { x0: 0, x1: 1, y0: 0, y1: 1 }, rect: { x: 0, y: 0, w: sx, h: sy } });

function pixels(p: Mapping, pairs: ArrayLike<number>): Float64Array {
  const sx = p.rect.w / (p.view.x1 - p.view.x0);
  const sy = p.rect.h / (p.view.y1 - p.view.y0);
  const out = new Float64Array(pairs.length);
  for (let i = 0; i < pairs.length; i += 2) {
    out[i] = p.rect.x + (pairs[i]! - p.view.x0) * sx;
    out[i + 1] = p.rect.y + (p.view.y1 - pairs[i + 1]!) * sy;
  }
  return out;
}

function planar(p: Mapping, px: ArrayLike<number>): Float64Array {
  const sx = (p.view.x1 - p.view.x0) / p.rect.w;
  const sy = (p.view.y1 - p.view.y0) / p.rect.h;
  const out = new Float64Array(px.length);
  for (let i = 0; i < px.length; i += 2) {
    out[i] = p.view.x0 + (px[i]! - p.rect.x) * sx;
    out[i + 1] = p.view.y1 - (px[i + 1]! - p.rect.y) * sy;
  }
  return out;
}

export class Board {
  private readonly host: BoardHost;
  private readonly boards = new Map<string, PanelBoard>();
  private readonly bodies = new Map<string, HTMLElement>();
  private root: HTMLElement | null = null;
  private gesture: Stroke | Drag | Pull | null = null;
  private nextId = 1;
  private waiting: (() => void)[] | null = null;

  constructor(host: BoardHost) {
    this.host = host;
  }

  listen(root: HTMLElement): void {
    this.root = root;
    root.addEventListener('pointerdown', (ev) => this.down(ev));
    root.addEventListener('pointermove', (ev) => this.move(ev));
    root.addEventListener('pointerup', (ev) => this.up(ev));
    root.addEventListener('pointercancel', (ev) => {
      if (ev.pointerId === this.gesture?.pointer) this.cancel();
    });
  }

  attach(pid: string, body: HTMLElement): void {
    this.bodies.set(pid, body);
    const b = this.boards.get(pid);
    if (b !== undefined) this.apply(pid, b);
  }

  detach(pid: string): void {
    this.bodies.delete(pid);
    if (this.gesture?.pid !== pid) return;
    try {
      this.root?.setPointerCapture(this.gesture.pointer);
    } catch {}
  }

  keep(): void {
    this.batch(() => {
      for (const [pid, b] of this.boards) {
        const shown = this.host.shown(pid);
        if (shown !== null && shown.declared === b.declared && shown.axes?.[0] === b.axes[0] && shown.axes[1] === b.axes[1]) continue;
        this.boards.delete(pid);
        this.host.renderer()?.setBoard(pid, false);
        this.bodies.get(pid)?.classList.remove('board');
        if (this.gesture?.pid === pid) this.cancel();
        if (b.sketches.length > 0) this.sketchEvent(pid, 'clear', false, null, b);
      }
    });
  }

  batch<T>(change: () => T): T {
    if (this.waiting !== null) return change();
    const waiting: (() => void)[] = (this.waiting = []);
    try {
      return change();
    } finally {
      for (let i = 0; i < waiting.length; i++) waiting[i]!();
      this.waiting = null;
    }
  }

  private send(type: 'tycho-sketch' | 'tycho-pull', detail: SketchDetail | PullDetail): void {
    if (this.waiting === null) this.host.emit(type, detail);
    else this.waiting.push(() => this.host.emit(type, detail));
  }

  private axes(pid: string): [number, number] {
    const shown = this.host.shown(pid);
    if (shown === null) throw new RangeError(`the viewer does not show a panel "${pid}"`);
    if (shown.axes === null) throw new RangeError(`the panel "${pid}" has a 3d camera, and a board needs a 2d camera`);
    return shown.axes;
  }

  private board(pid: string): PanelBoard {
    let b = this.boards.get(pid);
    if (b === undefined) {
      b = { declared: this.host.shown(pid)!.declared, axes: this.axes(pid), mode: 'off', sketches: [], active: null };
      this.boards.set(pid, b);
    }
    return b;
  }

  private shows(g: Held): PanelPlane {
    g.plane = this.host.renderer()?.plane(g.pid) ?? g.plane;
    return g.plane;
  }

  private scale(pid: string): PanelPlane {
    const p = this.host.renderer()?.plane(pid) ?? null;
    if (p === null) throw new Error(`the panel "${pid}" has not been drawn yet, hence a sketch cannot be fitted at its scale`);
    return p;
  }

  private apply(pid: string, b: PanelBoard): void {
    const on = b.mode !== 'off' && !this.host.inert();
    this.host.renderer()?.setBoard(pid, on);
    this.bodies.get(pid)?.classList.toggle('board', on);
  }

  mode(pid: string): BoardMode {
    return this.host.inert() ? 'off' : (this.boards.get(pid)?.mode ?? 'off');
  }

  setMode(pid: string, mode: BoardMode): void {
    this.axes(pid);
    if (mode !== 'off' && mode !== 'sketch' && mode !== 'pull') throw new RangeError(`a board mode is "off", "sketch", or "pull", and not "${String(mode)}"`);
    const b = this.board(pid);
    if (b.mode === mode) return;
    this.batch(() => {
      if (this.gesture?.pid === pid) this.cancel();
      b.mode = mode;
      this.apply(pid, b);
    });
    this.host.invalidate();
  }

  get sketches(): Record<string, Sketch[]> {
    const out: Record<string, Sketch[]> = {};
    for (const pid of this.host.panels()) {
      const axes = this.host.shown(pid)?.axes ?? null;
      if (axes !== null) out[pid] = (this.boards.get(pid)?.sketches ?? []).map((s) => publish(axes, s));
    }
    return out;
  }

  add(pid: string, points: ArrayLike<number>, options: SketchOptions = {}): Sketch {
    const axes = this.axes(pid);
    const { closed, pixelsPerUnit: given, controlPoints: taken = false } = options;
    const scale = typeof given === 'number' ? [given, given] : given;
    if (!taken && scale !== undefined && !(Array.isArray(scale) && scale.length === 2 && scale.every((k) => Number.isFinite(k) && k > 0))) {
      throw new RangeError('the px per unit of a sketch are one positive number, or two for across and up the panel');
    }
    const least = taken ? DEGREE + 1 : 2;
    if (points.length < 3 * least || points.length % 3 !== 0) {
      throw new RangeError(`the ${taken ? 'control points' : 'points'} of a sketch are x, y, and z of ${taken ? 'four' : 'two'} points or more`);
    }
    if (!Array.from(points).every((v) => Number.isFinite(v))) throw new RangeError('the points of a sketch are finite numbers');
    const pairs = new Float64Array((points.length / 3) * 2);
    for (let i = 0; i < points.length / 3; i++) {
      pairs[2 * i] = points[3 * i + axes[0]]!;
      pairs[2 * i + 1] = points[3 * i + axes[1]]!;
    }
    let s: Stored;
    if (taken) {
      s = { id: this.nextId++, closed: closed === true, join: closed === true ? { how: 'forced', gap: 0, radius: 0 } : null, ...EMPTY, points: pairs };
    } else {
      const p = scale === undefined ? this.scale(pid) : atScale(scale[0]!, scale[1]!);
      const px = thin(pixels(p, pairs));
      const rule = closed === false ? null : closure(px);
      const join = rule !== null ? { how: rule.how, gap: rule.gap, radius: rule.radius } : closed === true ? { how: 'forced' as const, ...ends(px) } : null;
      s = { id: this.nextId++, closed: join !== null, join, ...EMPTY };
      refit(s, p, rule?.samples ?? px);
      if (!Number.isFinite(s.error) || !s.points.every((v) => Number.isFinite(v))) {
        throw new RangeError('the fit of a sketch at this scale does not give control points in finite numbers');
      }
    }
    const b = this.board(pid);
    b.sketches.push(s);
    b.active = s.id;
    this.host.invalidate();
    this.sketchEvent(pid, 'add', false, s);
    return publish(axes, s);
  }

  close(pid: string, id: number): Sketch {
    const axes = this.axes(pid);
    const s = this.boards.get(pid)?.sketches.find((x) => x.id === id);
    if (s === undefined) throw new RangeError(`the panel "${pid}" does not have a sketch ${id}`);
    if (s.closed) return publish(axes, s);
    const p = this.scale(pid);
    this.batch(() => {
      this.cancelDrag(pid);
      const px = samplePoints(pixels(p, s.points), false, SAMPLES_PER_SPAN_ON_CLOSE);
      s.closed = true;
      s.join = { how: 'button', ...ends(px) };
      refit(s, p, px);
      this.sketchEvent(pid, 'edit', false, s);
    });
    this.host.invalidate();
    return publish(axes, s);
  }

  undo(pid: string): void {
    this.axes(pid);
    const b = this.boards.get(pid);
    if (b === undefined || b.sketches.length === 0) return;
    this.batch(() => {
      this.cancelDrag(pid);
      const active = b.sketches.findIndex((x) => x.id === b.active);
      const [s] = b.sketches.splice(active < 0 ? b.sketches.length - 1 : active, 1);
      b.active = b.sketches[b.sketches.length - 1]?.id ?? null;
      this.sketchEvent(pid, 'undo', false, s!);
    });
    this.host.invalidate();
  }

  clear(pid: string): void {
    this.axes(pid);
    const b = this.boards.get(pid);
    if (b === undefined || b.sketches.length === 0) return;
    this.batch(() => {
      this.cancelDrag(pid);
      b.sketches = [];
      b.active = null;
      this.sketchEvent(pid, 'clear', false, null);
    });
    this.host.invalidate();
  }

  setPullOrigin(pid: string, point: ArrayLike<number>): void {
    const axes = this.axes(pid);
    if (point.length !== 3 || !Array.from(point).every((v) => Number.isFinite(v))) throw new RangeError('the origin of a pull is x, y, and z of one point');
    const origin: [number, number] = [point[axes[0]]!, point[axes[1]]!];
    const g = this.gesture;
    if (g === null || g.kind !== 'pull' || g.pid !== pid) return;
    g.origin = origin;
    this.host.invalidate();
  }

  view(pid: string): PanelPlane | null {
    const shown = this.host.shown(pid);
    if (shown === null) throw new RangeError(`the viewer does not show a panel "${pid}"`);
    return shown.axes === null ? null : (this.host.renderer()?.plane(pid) ?? null);
  }

  private where(ev: PointerEvent): [number, number] {
    const root = this.root!;
    const r = root.getBoundingClientRect();
    const k = r.width > 0 ? root.offsetWidth / r.width : 1;
    return [(ev.clientX - r.left) * k, (ev.clientY - r.top) * k];
  }

  private down(ev: PointerEvent): void {
    const g = this.gesture;
    if (g !== null) {
      const other = ev.pointerId !== g.pointer;
      if (other && g.pointerType === 'touch' && ev.pointerType === 'touch') this.handOver(g);
      this.cancel();
      if (other) return;
    }
    if (ev.button !== 0 || !ev.isPrimary || this.host.inert()) return;
    const body = (ev.target as Element | null)?.closest?.('.pbody') ?? null;
    const pid = (body?.parentElement as HTMLElement | null | undefined)?.dataset.id;
    const b = pid === undefined ? undefined : this.boards.get(pid);
    if (pid === undefined || b === undefined || b.mode === 'off') return;
    const p = this.host.renderer()?.plane(pid) ?? null;
    if (p === null) return;
    const [x, y] = this.where(ev);
    if (x < p.rect.x || x > p.rect.x + p.rect.w || y < p.rect.y || y > p.rect.y + p.rect.h) return;
    const held = {
      pid,
      board: b,
      pointer: ev.pointerId,
      pointerType: ev.pointerType,
      client: [ev.clientX, ev.clientY] as [number, number],
      plane: p,
      dirty: false,
    };
    const [a, c] = planar(p, [x, y]);
    if (b.mode === 'pull') {
      this.gesture = { kind: 'pull', ...held, origin: [a!, c!], at: [a!, c!] };
      this.host.invalidate();
      this.pullEvent(this.gesture, 'start');
      return;
    }
    const reach = ev.pointerType === 'mouse' ? CONTROL_POINT_REACH_PX.mouse : CONTROL_POINT_REACH_PX.coarse;
    let hit: { sketch: Stored; index: number; px: number; py: number } | null = null;
    let nearest = Infinity;
    for (const s of b.sketches) {
      const px = pixels(p, s.points);
      for (let i = 0; i < px.length; i += 2) {
        const d = Math.hypot(px[i]! - x, px[i + 1]! - y);
        const rank = d - (s.id === b.active ? ACTIVE_SKETCH_PREFERENCE_PX : 0);
        if (d > reach || rank >= nearest) continue;
        nearest = rank;
        hit = { sketch: s, index: i / 2, px: px[i]!, py: px[i + 1]! };
      }
    }
    if (hit !== null) {
      b.active = hit.sketch.id;
      this.gesture = {
        kind: 'drag',
        ...held,
        sketch: hit.sketch,
        index: hit.index,
        grab: [hit.px - x, hit.py - y],
        from: [x, y],
        at: [x, y],
        before: hit.sketch.points.slice(),
        moved: false,
        sent: false,
      };
    } else {
      const sketch: Stored = { id: this.nextId++, closed: false, join: null, ...EMPTY };
      this.gesture = { kind: 'stroke', ...held, sketch, samples: [a!, c!], x, y, ring: null };
    }
    this.host.invalidate();
  }

  private move(ev: PointerEvent): void {
    const g = this.gesture;
    if (g === null || ev.pointerId !== g.pointer) return;
    g.client = [ev.clientX, ev.clientY];
    const p = this.shows(g);
    if (g.kind === 'stroke') {
      const coalesced = ev.getCoalescedEvents?.() ?? [];
      for (const e of coalesced.length > 0 ? coalesced : [ev]) this.sample(g, p, e);
    } else {
      const [x, y] = this.where(ev);
      if (g.kind === 'drag') {
        g.at = [x, y];
        if (!g.moved && Math.hypot(x - g.from[0], y - g.from[1]) < DRAG_SLACK_PX) return;
        g.moved = true;
      } else {
        const [a, c] = planar(p, [x, y]);
        g.at = [a!, c!];
      }
      g.dirty = true;
    }
    if (g.dirty) this.host.invalidate();
  }

  private sample(g: Stroke, p: PanelPlane, ev: PointerEvent): void {
    const [x, y] = this.where(ev);
    if (Math.hypot(x - g.x, y - g.y) < SPACING) return;
    const [a, c] = planar(p, [x, y]);
    g.samples.push(a!, c!);
    g.x = x;
    g.y = y;
    g.dirty = true;
  }

  private up(ev: PointerEvent): void {
    const g = this.gesture;
    if (g === null || ev.pointerId !== g.pointer) return;
    this.move(ev);
    const p = this.shows(g);
    this.gesture = null;
    this.host.invalidate();
    if (g.kind === 'pull') {
      this.pullEvent(g, 'end');
      return;
    }
    if (g.kind === 'drag') {
      if (!g.moved) return;
      this.place(g, p);
      this.sketchEvent(g.pid, 'edit', false, g.sketch, g.board);
      return;
    }
    if (g.samples.length < 6) {
      this.discard(g, p);
      return;
    }
    const s = g.sketch;
    const px = pixels(p, g.samples);
    const rule = closure(px);
    s.closed = rule !== null;
    s.join = rule === null ? null : { how: rule.how, gap: rule.gap, radius: rule.radius };
    refit(s, p, rule?.samples ?? px);
    g.board.sketches.push(s);
    g.board.active = s.id;
    this.sketchEvent(g.pid, 'add', false, s, g.board);
  }

  flush(): void {
    const g = this.gesture;
    if (g === null || !g.dirty) return;
    g.dirty = false;
    const p = this.shows(g);
    if (g.kind === 'pull') {
      this.pullEvent(g, 'move');
    } else if (g.kind === 'drag') {
      this.place(g, p);
      g.sent = true;
      this.sketchEvent(g.pid, 'edit', true, g.sketch, g.board);
    } else if (g.samples.length >= 6) {
      const px = pixels(p, g.samples);
      refit(g.sketch, p, px, g.sketch.points.length / 2);
      g.sketch.stroke = g.samples;
      g.ring = closure(subsample(px, LIVE_SAMPLES)) === null ? null : ends(px).radius;
      this.sketchEvent(g.pid, 'add', true, g.sketch, g.board);
    }
  }

  private place(g: Drag, p: PanelPlane): void {
    const s = g.sketch;
    const [a, c] = planar(p, [g.at[0] + g.grab[0], g.at[1] + g.grab[1]]);
    s.points[2 * g.index] = a!;
    s.points[2 * g.index + 1] = c!;
    s.error = deviation(pixels(p, s.points), s.closed, pixels(p, s.stroke), s.params);
  }

  private discard(g: Stroke, p: PanelPlane): void {
    const s = g.sketch;
    if (s.points.length === 0) {
      const px = pixels(p, g.samples);
      refit(s, p, px.length === 2 ? [px[0]!, px[1]!, px[0]!, px[1]!] : px);
    }
    this.sketchEvent(g.pid, 'remove', false, s, g.board);
  }

  private handOver(g: Held): void {
    const { pointer: pointerId, pointerType, client } = g;
    const press = { pointerId, pointerType, isPrimary: true, clientX: client[0], clientY: client[1], button: 0, buttons: 1 };
    const body = this.bodies.get(g.pid);
    try {
      body?.setPointerCapture(pointerId);
    } catch {
      return;
    }
    body?.dispatchEvent(new PointerEvent('pointerdown', press));
  }

  cancel(): void {
    const g = this.gesture;
    if (g === null) return;
    this.gesture = null;
    this.host.invalidate();
    if (g.kind === 'pull') {
      this.pullEvent(g, 'cancel');
    } else if (g.kind === 'stroke') {
      this.discard(g, g.plane);
    } else if (g.moved) {
      g.sketch.points.set(g.before);
      const p = g.plane;
      g.sketch.error = deviation(pixels(p, g.sketch.points), g.sketch.closed, pixels(p, g.sketch.stroke), g.sketch.params);
      if (g.sent) this.sketchEvent(g.pid, 'edit', false, g.sketch, g.board);
    }
  }

  private cancelDrag(pid: string): void {
    if (this.gesture?.kind === 'drag' && this.gesture.pid === pid) this.cancel();
  }

  private sketchEvent(pid: string, change: SketchDetail['change'], live: boolean, s: Stored | null, b = this.boards.get(pid)): void {
    if (b === undefined) return;
    const sketch = s === null ? null : publish(b.axes, s);
    const join = s === null || s.join === null ? null : { ...s.join };
    this.send('tycho-sketch', { panel: pid, change, live, sketch, join, error: s?.error ?? 0 });
  }

  private pullEvent(g: Pull, phase: PullDetail['phase']): void {
    const axes = g.board.axes;
    const p = g.plane;
    const lift = (a: number, c: number): [number, number, number] => {
      const out: [number, number, number] = [0, 0, 0];
      out[axes[0]] = a;
      out[axes[1]] = c;
      return out;
    };
    this.send('tycho-pull', {
      panel: g.pid,
      phase,
      origin: lift(g.origin[0], g.origin[1]),
      vector: lift(g.at[0] - g.origin[0], g.at[1] - g.origin[1]),
      frame: p.frame,
      pointerType: g.pointerType,
      pixelsPerUnit: [p.rect.w / (p.view.x1 - p.view.x0), p.rect.h / (p.view.y1 - p.view.y0)],
    });
  }

  paint(g: CanvasRenderingContext2D, theme: Theme): void {
    if (this.host.inert()) return;
    const muted = mixHex(theme.foreground, theme.background, 0.45);
    const color = theme.sketch ?? ACCENT.accent;
    for (const [pid, b] of this.boards) {
      if (b.mode === 'off') continue;
      const p = this.host.renderer()?.plane(pid) ?? null;
      if (p === null) continue;
      const gesture = this.gesture?.pid === pid ? this.gesture : null;
      g.save();
      g.beginPath();
      g.rect(p.rect.x, p.rect.y, p.rect.w, p.rect.h);
      g.clip();
      g.lineJoin = 'round';
      g.lineCap = 'round';
      if (b.mode === 'sketch') {
        const drawn = gesture?.kind === 'stroke' ? gesture : null;
        const active = drawn === null ? b.active : drawn.sketch.id;
        for (const s of b.sketches) if (s.id !== active) paintSketch(g, p, s, mixHex(color, theme.background, 0.3), false, theme, muted);
        for (const s of drawn === null ? b.sketches : [drawn.sketch]) if (s.id === active) paintSketch(g, p, s, color, true, theme, muted);
        if (drawn !== null && drawn.ring !== null) {
          const [x, y] = pixels(p, drawn.samples.slice(0, 2));
          g.beginPath();
          g.arc(x!, y!, drawn.ring, 0, 2 * Math.PI);
          g.strokeStyle = rgba(color, 0.8);
          g.lineWidth = 2;
          g.stroke();
        }
      } else if (gesture?.kind === 'pull') {
        const [x0, y0, x1, y1] = pixels(p, [...gesture.origin, ...gesture.at]);
        const line = (color: string, width: number): void => {
          g.beginPath();
          g.moveTo(x0!, y0!);
          g.lineTo(x1!, y1!);
          g.strokeStyle = color;
          g.lineWidth = width;
          g.stroke();
        };
        line(rgba(theme.background, 0.7), 5);
        line(color, 2.5);
        g.beginPath();
        g.arc(x0!, y0!, 3.5, 0, 2 * Math.PI);
        g.fillStyle = color;
        g.fill();
        g.beginPath();
        g.arc(x1!, y1!, 7, 0, 2 * Math.PI);
        g.fillStyle = rgba(theme.background, 0.7);
        g.fill();
        g.strokeStyle = color;
        g.lineWidth = 2;
        g.stroke();
      }
      g.restore();
    }
  }
}

const EMPTY = { points: new Float64Array(0), stroke: new Float64Array(0), params: new Float64Array(0), error: 0 };

function refit(s: Stored, p: Mapping, px: ArrayLike<number>, from?: number): void {
  const fit = fitStroke(px, s.closed, from);
  s.points = planar(p, fit.points);
  s.stroke = planar(p, px);
  s.params = fit.params;
  s.error = fit.error;
}

function publish(axes: [number, number], s: Stored): Sketch {
  const n = s.points.length / 2;
  const controlPoints = new Float64Array(3 * n);
  for (let i = 0; i < n; i++) {
    controlPoints[3 * i + axes[0]] = s.points[2 * i]!;
    controlPoints[3 * i + axes[1]] = s.points[2 * i + 1]!;
  }
  return { id: s.id, closed: s.closed, degree: DEGREE, controlPoints, knots: n > DEGREE ? knots(n, s.closed) : new Float64Array(0) };
}

function paintSketch(g: CanvasRenderingContext2D, p: PanelPlane, s: Stored, color: string, active: boolean, theme: Theme, muted: string): void {
  const px = pixels(p, s.points);
  if (px.length < 2 * (DEGREE + 1)) return;
  const b = beziers(px, s.closed);
  const width = active ? 2.75 : 2;
  g.beginPath();
  g.moveTo(px[0]!, px[1]!);
  for (let i = 2; i < px.length; i += 2) g.lineTo(px[i]!, px[i + 1]!);
  if (s.closed) g.closePath();
  g.setLineDash([3, 4]);
  g.strokeStyle = muted;
  g.lineWidth = 1;
  g.stroke();
  g.setLineDash([]);
  g.beginPath();
  g.moveTo(b[0]!, b[1]!);
  for (let i = 2; i < b.length; i += 6) g.bezierCurveTo(b[i]!, b[i + 1]!, b[i + 2]!, b[i + 3]!, b[i + 4]!, b[i + 5]!);
  if (s.closed) g.closePath();
  g.strokeStyle = rgba(theme.background, 0.7);
  g.lineWidth = width + 2.5;
  g.stroke();
  g.strokeStyle = color;
  g.lineWidth = width;
  g.stroke();
  for (let i = 0; i < px.length; i += 2) {
    g.beginPath();
    g.arc(px[i]!, px[i + 1]!, active ? 5.5 : 4, 0, 2 * Math.PI);
    g.fillStyle = i === 0 && !s.closed ? color : theme.background;
    g.fill();
    g.strokeStyle = active ? theme.foreground : muted;
    g.lineWidth = 1.5;
    g.stroke();
  }
}
