// The board of a viewer: sketches and pulls that are drawn with a pointer on the panels of a 2d camera, sent to the page as events,
// and painted over the panel area. The state of a board is kept by the key of its shown panel, outside of what a load builds again.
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

/** What the board asks of its viewer. */
export interface BoardHost {
  renderer(): PanelAreaRenderer | null;
  /** The keys of the shown panels. */
  panels(): string[];
  /** The declared panel that a key shows, with the indices of the two axes of its plane, which are null under a 3d camera. Null when no panel has the key. */
  shown(pid: string): { declared: string; axes: [number, number] | null } | null;
  /** Whether the viewer is a kiosk, on which the board does not draw and does not take the pointer. */
  inert(): boolean;
  invalidate(): void;
  emit(type: 'tycho-sketch' | 'tycho-pull', detail: SketchDetail | PullDetail): void;
}

/** A sketch as the board keeps it, along the right and up axes of the camera, in units of the display frame. */
interface Stored {
  id: number;
  closed: boolean;
  join: SketchJoin | null;
  /** The control points as flat pairs. A closed sketch lists each once. */
  points: Float64Array;
  /** The samples of the stroke as flat pairs, and the parameter of each on the spline. */
  stroke: ArrayLike<number>;
  params: Float64Array;
  error: number;
}

interface PanelBoard {
  declared: string;
  /** The axes of the plane in which the sketches and the gestures of the board are drawn. The board is dropped when its panel shows another plane. */
  readonly axes: [number, number];
  mode: BoardMode;
  sketches: Stored[];
  /** The id of the sketch that was pressed or drawn last. */
  active: number | null;
}

/** What every gesture keeps. */
interface Held {
  pid: string;
  /** The board on which the gesture is drawn. The events of the gesture are written along its axes, also once the board is dropped. */
  board: PanelBoard;
  pointer: number;
  /** `mouse`, `touch`, or `pen`. */
  pointerType: string;
  /** Where the pointer was last, in CSS px of the page. */
  client: [number, number];
  /** What the panel showed when it was last drawn during the gesture. */
  plane: PanelPlane;
  dirty: boolean;
}

interface Stroke extends Held {
  kind: 'stroke';
  sketch: Stored;
  /** The samples as flat pairs in the display frame. */
  samples: number[];
  /** The last kept sample on the screen. */
  x: number;
  y: number;
  /** The radius in px of the ring at the start while a release would close the stroke, or null. */
  ring: number | null;
}

interface Drag extends Held {
  kind: 'drag';
  sketch: Stored;
  index: number;
  /** From the pointer to the control point when it was pressed, in px. */
  grab: [number, number];
  /** Where the pointer was pressed, and where it is now, in px of the panel area. */
  from: [number, number];
  at: [number, number];
  /** The control points before the drag. */
  before: Float64Array;
  moved: boolean;
  sent: boolean;
}

interface Pull extends Held {
  kind: 'pull';
  /** The origin and the pointer, along the axes of the camera in the display frame. */
  origin: [number, number];
  at: [number, number];
}

/** The distance in px from a control point within which a press drags it, for a mouse and for a finger or a pen. */
const REACH = { mouse: 12, coarse: 22 } as const;
/** The distance in px that the pointer moves from a pressed control point before the control point follows it. */
const SLACK = 4;
/** The samples on each knot span of an open sketch that it is fitted to again when it is closed. */
const PER_SPAN = 8;

/** Where the display plane is in px, which a panel gives by what it shows, and a page by a scale. */
interface Mapping {
  view: Pick<PanelPlane['view'], 'x0' | 'x1' | 'y0' | 'y1'>;
  rect: PanelPlane['rect'];
}

/** The mapping in which one unit of the display plane is `sx` px across and `sy` px up. */
const atScale = (sx: number, sy: number): Mapping => ({ view: { x0: 0, x1: 1, y0: 0, y1: 1 }, rect: { x: 0, y: 0, w: sx, h: sy } });

/** Points of the display plane on the panel area, in CSS px. */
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

/** Points of the panel area on the display plane. */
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
  /** The events that wait until the change that caused them is done, or null when no such change is under way. */
  private waiting: (() => void)[] | null = null;

  constructor(host: BoardHost) {
    this.host = host;
  }

  /**
   * Listens for the pointer on the element that holds the panels. A press reaches it after the camera controls of its panel.
   * The controls capture the pointer of every press on the element of their panel, hence a gesture goes on outside of the panel area.
   */
  listen(root: HTMLElement): void {
    this.root = root;
    root.addEventListener('pointerdown', (ev) => this.down(ev));
    root.addEventListener('pointermove', (ev) => this.move(ev));
    root.addEventListener('pointerup', (ev) => this.up(ev));
    root.addEventListener('pointercancel', (ev) => {
      if (ev.pointerId === this.gesture?.pointer) this.cancel();
    });
  }

  // the panels of the viewer

  /** Takes the element of a panel that was made. */
  attach(pid: string, body: HTMLElement): void {
    this.bodies.set(pid, body);
    const b = this.boards.get(pid);
    if (b !== undefined) this.apply(pid, b);
  }

  /** Forgets the element of a panel that is removed. A gesture on it goes on, with its pointer captured by the element that holds the panels. */
  detach(pid: string): void {
    this.bodies.delete(pid);
    if (this.gesture?.pid !== pid) return;
    try {
      this.root?.setPointerCapture(this.gesture.pointer);
    } catch {
      // the pointer was released already
    }
  }

  /**
   * Drops the boards of the panels that are not shown anymore, that show another declared panel, or that have a 3d camera or another plane now.
   * The camera of a panel that stays shown gets the left mouse button and one finger back.
   * The page is then told that the gesture under way is canceled and that the sketches are gone. A listener may give a panel a new board
   * at once, hence every dropped board is gone by then.
   */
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

  /**
   * Makes a change that tells the page of events before it is done, and sends these events once it is done, in their order. A listener
   * then finds the state that the change left, and the change does not go on with a board that the listener replaced. The events of what
   * a listener changes in turn are sent after the ones that wait.
   */
  private batch<T>(change: () => T): T {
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

  /** The axes of the plane of a shown panel with a 2d camera. Any other panel is an error of the caller. */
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

  /** What the panel of a gesture shows. A panel that is gone, or that has not been drawn since a load, counts as showing what it showed last. */
  private shows(g: Held): PanelPlane {
    g.plane = this.host.renderer()?.plane(g.pid) ?? g.plane;
    return g.plane;
  }

  /** The plane of a panel at whose scale a sketch is fitted. A panel that has not been drawn does not have a scale yet. */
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

  // the interface of the viewer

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

  /** The sketches of every shown panel with a 2d camera, by the key of the panel. */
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
      // control points are kept as they are given, which does not need a scale, and a stroke that they would be measured against does not exist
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
      const px = samplePoints(pixels(p, s.points), false, PER_SPAN);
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

  /** What a shown panel shows, or null for a 3d camera and for a panel that has not been drawn yet. */
  view(pid: string): PanelPlane | null {
    const shown = this.host.shown(pid);
    if (shown === null) throw new RangeError(`the viewer does not show a panel "${pid}"`);
    return shown.axes === null ? null : (this.host.renderer()?.plane(pid) ?? null);
  }

  // the pointer

  /** Where a pointer is on the panel area, in CSS px of the viewer, also when the page scales the viewer. */
  private where(ev: PointerEvent): [number, number] {
    const root = this.root!;
    const r = root.getBoundingClientRect();
    const k = r.width > 0 ? root.offsetWidth / r.width : 1;
    return [(ev.clientX - r.left) * k, (ev.clientY - r.top) * k];
  }

  private down(ev: PointerEvent): void {
    const g = this.gesture;
    if (g !== null) {
      // a second finger ends the gesture, and the camera controls then have both fingers. a pen or a mouse ends the gesture as well, and
      // the finger is then not given to the controls, which pair a finger with another finger alone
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
    const reach = ev.pointerType === 'mouse' ? REACH.mouse : REACH.coarse;
    let hit: { sketch: Stored; index: number; px: number; py: number } | null = null;
    let nearest = Infinity;
    for (const s of b.sketches) {
      const px = pixels(p, s.points);
      for (let i = 0; i < px.length; i += 2) {
        const d = Math.hypot(px[i]! - x, px[i + 1]! - y);
        // of two control points within reach, the one of the active sketch is taken unless the other is clearly nearer
        const rank = d - (s.id === b.active ? 2 : 0);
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
        if (!g.moved && Math.hypot(x - g.from[0], y - g.from[1]) < SLACK) return;
        g.moved = true;
      } else {
        const [a, c] = planar(p, [x, y]);
        g.at = [a!, c!];
      }
      g.dirty = true;
    }
    if (g.dirty) this.host.invalidate();
  }

  /** Keeps the position of a pointer as a sample of a stroke when it is far enough from the last one kept. */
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

  /** Once per animation frame in which the pointer moved, fits the stroke again or moves the control point, and tells the page. */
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
      // a stroke grows by a few samples per frame, hence the search starts at the number of control points of the last fit, which passes in most frames
      refit(g.sketch, p, px, g.sketch.points.length / 2);
      g.sketch.stroke = g.samples;
      // the closing rule compares the two end quarters of a stroke segment by segment, hence a frame applies it to a bounded number of samples
      g.ring = closure(subsample(px, LIVE_SAMPLES)) === null ? null : ends(px).radius;
      this.sketchEvent(g.pid, 'add', true, g.sketch, g.board);
    }
  }

  /** Puts the dragged control point where the pointer holds it, and measures the spline against its stroke. */
  private place(g: Drag, p: PanelPlane): void {
    const s = g.sketch;
    const [a, c] = planar(p, [g.at[0] + g.grab[0], g.at[1] + g.grab[1]]);
    s.points[2 * g.index] = a!;
    s.points[2 * g.index + 1] = c!;
    s.error = deviation(pixels(p, s.points), s.closed, pixels(p, s.stroke), s.params);
  }

  /** Removes the stroke under way, and tells the page. A stroke without a fit yet is sent as the spline of its samples. */
  private discard(g: Stroke, p: PanelPlane): void {
    const s = g.sketch;
    if (s.points.length === 0) {
      const px = pixels(p, g.samples);
      refit(s, p, px.length === 2 ? [px[0]!, px[1]!, px[0]!, px[1]!] : px);
    }
    this.sketchEvent(g.pid, 'remove', false, s, g.board);
  }

  /**
   * Tells the camera controls of the panel of a gesture that its pointer is pressed. Controls that were made after the press, as by a load,
   * did not see it, and controls that saw it do not do anything with the event. The element of the panel captures the pointer first, since
   * the controls listen on this element alone for a pointer that the browser cancels. A pointer that was released already is not handed over.
   */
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

  /**
   * Ends the gesture under way without its result, as a second finger, a change of the mode, an error in place of the panels, and the
   * removal of the viewer from the page do.
   */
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

  /** Ends the drag of a control point on a panel whose sketches a call is about to change. */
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
    // the plane is read again before every phase but 'cancel', which is given on the panel where the pull was drawn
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

  // the drawing

  /**
   * Paints the sketches of the panels in the mode `sketch` and the band of a pull over the panel area, whose px are the units of `g`.
   * In the other modes, the sketches of a panel are kept and are not painted.
   */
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

/** Fits the spline of a sketch to samples in px at the scale of a panel, and keeps the samples as its stroke. */
function refit(s: Stored, p: Mapping, px: ArrayLike<number>, from?: number): void {
  const fit = fitStroke(px, s.closed, from);
  s.points = planar(p, fit.points);
  s.stroke = planar(p, px);
  s.params = fit.params;
  s.error = fit.error;
}

/**
 * A sketch as the page reads it, with its control points in the three coordinates of the display frame.
 * Every call makes new arrays, hence a page cannot write into what the board keeps.
 */
function publish(axes: [number, number], s: Stored): Sketch {
  const n = s.points.length / 2;
  const controlPoints = new Float64Array(3 * n);
  for (let i = 0; i < n; i++) {
    controlPoints[3 * i + axes[0]] = s.points[2 * i]!;
    controlPoints[3 * i + axes[1]] = s.points[2 * i + 1]!;
  }
  return { id: s.id, closed: s.closed, degree: DEGREE, controlPoints, knots: n > DEGREE ? knots(n, s.closed) : new Float64Array(0) };
}

/** Paints the curve of a sketch in a color, its control polygon, and its control points. The active sketch is drawn stronger. */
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
  // a casing in the background keeps the curve apart from the trajectories under it
  g.strokeStyle = rgba(theme.background, 0.7);
  g.lineWidth = width + 2.5;
  g.stroke();
  g.strokeStyle = color;
  g.lineWidth = width;
  g.stroke();
  for (let i = 0; i < px.length; i += 2) {
    g.beginPath();
    g.arc(px[i]!, px[i + 1]!, active ? 5.5 : 4, 0, 2 * Math.PI);
    // the filled control point is the start of an open sketch
    g.fillStyle = i === 0 && !s.closed ? color : theme.background;
    g.fill();
    g.strokeStyle = active ? theme.foreground : muted;
    g.lineWidth = 1.5;
    g.stroke();
  }
}
