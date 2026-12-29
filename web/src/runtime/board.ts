import { INTERACTION, isDark, mixHex, type Theme } from './colors.js';
import { rgba } from './paint.js';
import type { PanelAreaRenderer, PanelPlane } from './renderer.js';
import { hitSelectionBox, rotateSelection, scaleSelection, selectionBox, selectionCorners, turnOfSelection, type SelectionBox } from './selection.js';
import { beziers, closure, DEGREE, deviation, ends, fitStroke, knots, LIVE_SAMPLES, samplePoints, SPACING, subsample, thin } from './sketch.js';

/**
 * What a press on a board, i.e. a shown panel with a 2d camera, does, and whether its sketches are displayed. In `off`, the mode of every
 * panel at first, and in `show`, a press moves the camera. In `sketch`, it traces a {@link Sketch} or drags a control point. In `pull`, it
 * traces a pull ({@link PullDetail}).
 *
 * In `sketch` and `pull`, the left button and one finger trace, and the wheel, the other buttons, and two fingers move the camera. A second
 * finger, the removal of the viewer, and an error shown in place of the panels cancel a stroke or a pull under way.
 *
 * Sketches are displayed in `show` and in `sketch`, and are kept but hidden in `off` and `pull`. In `show`, only their curves are displayed. In
 * `sketch`, they are displayed with their control polygons, a press within 12 px of a control point with a mouse, or 22 px with a finger or a
 * pen, drags it, and any other press starts a stroke. The sketch pressed or traced last is the active sketch, displayed stronger.
 *
 * In `sketch`, control points of one sketch are selected as well. A press with Shift, or any press while the button Select of the panel is
 * pressed, adds a control point to the selection or removes it, and a drag of such a press from empty space selects the control points
 * inside its rectangle. A double press on a curve or on a control point selects every control point of its sketch. A drag of a selected
 * point moves every selected point, as one state of the {@link SketchHistory}. A press elsewhere without Shift empties the selection. The
 * selection is not stored, and it is emptied when the board leaves `sketch`.
 *
 * Two or more selected points are displayed in a selection box, 12 px out from them. A drag inside the box moves the selection, a drag of a
 * corner scales it about the opposite corner, with its proportions kept while Shift is pressed, and a drag in the rotation zone, i.e. outside
 * the box and within twice the reach of a control point from a corner, rotates it about the center of the box. A corner is pressed within
 * the reach of a control point, and a press within reach of both a corner and a selected point goes to the nearer one. A box whose shorter
 * side is under 66 px only moves. A rotation or a scaling drops the stroke to which the sketch was fitted, hence its `error` is 0 from then on.
 */
export type BoardMode = 'off' | 'show' | 'sketch' | 'pull';

/**
 * The detail of the event `tycho-board`, fired when the mode of a board changes without a call of `setBoardMode`. The mode is changed by
 * the pencil and the key E, by a stored board after a reload, by `reset`, and when the board is dropped.
 */
export interface BoardDetail {
  /** The key of the panel in `state.panels`. */
  panel: string;
  /** The mode of the board after the change, which is `off` for a dropped board. */
  mode: BoardMode;
}

/** The options of a board, given with `setBoardMode`. Each option is kept until it is given again, also across the modes of the board. */
export interface BoardOptions {
  /**
   * True keeps one sketch on the board. A stroke that becomes a sketch, and `addSketch`, then replace the sketches of the board, as one
   * state of the {@link SketchHistory} and with one event of change `add`. False by default.
   */
  single?: boolean;
  /**
   * False leaves every stroke open, without the closing rule of {@link SketchJoin} and without its ring. `addSketch` and `setSketch` then
   * leave their points open as well, unless they are called with `closed: true`. True by default.
   */
  closingRule?: boolean;
  /**
   * False disables the pencil and the Select button of the board in place, and the key E then passes over the board. A board in the mode
   * `sketch` is put in `show`, and `sketch` is taken as `show` until the option is true again. True by default.
   */
  pencil?: boolean;
  /**
   * Where a new stroke may start. The function gets x, y, and z of a press in the display frame, and the `pointerType` of the press, i.e.
   * `mouse`, `touch`, or `pen`. A press that misses every control point and the selection box, and for which the function returns false,
   * does not start a stroke and does not change the board. While the function is set, the cursor is a crosshair over the places where it
   * returns true or where a press would drag, and the default cursor elsewhere. Null, the default, lets a stroke start anywhere.
   */
  canStart?: ((point: Float64Array, pointerType: string) => boolean) | null;
  /**
   * How the curve of each sketch is displayed. `line`, the default, is a line of 2 px, or 2.75 px for the active sketch. `band` is a
   * round-capped sketch band of 10 px in the sketch color, at 35 % opacity in a dark theme and 25 % in a light one. The control points and
   * the dashed control polygon are displayed in both styles.
   */
  sketchStyle?: 'line' | 'band';
}

/**
 * How the ends of a closed sketch were joined. On release, the closing rule decides whether a stroke of on-screen length L is closed.
 *
 * 1. A stroke whose last quarter crosses its first quarter is closed at the first such crossing, and both tails are cut off.
 *
 * 2. Otherwise, a stroke that ends within the closing radius of its start, 8 % of L and at least 16 px, is closed. Its tail is cut at the
 * point of its last quarter nearest to the start.
 *
 * 3. Any other stroke stays open, and so does every stroke shorter than 64 px.
 *
 * While a release would close the stroke, a ring of the closing radius is displayed around its start.
 */
export interface SketchJoin {
  /** `crossing` and `gap` are the first two cases of the closing rule, `button` is `closeSketch`, and `forced` is `addSketch` with `closed: true`. */
  how: 'crossing' | 'gap' | 'button' | 'forced';
  /** The distance in px from the end of the stroke to its start, after the cut of case 2 and before the cut of case 1. */
  gap: number;
  /** The closing radius of the whole stroke in px, at the scale at which the sketch was closed. */
  radius: number;
}

/** The options of `addSketch` and `setSketch`. */
export interface SketchOptions {
  /** True closes the sketch even when the closing rule does not join its ends, and false leaves it open. By default, the rule decides. */
  closed?: boolean;
  /**
   * The px per unit of the display frame at which the points are fitted, one number or two for across and up. By default, the current scale
   * of the panel, which must have been displayed. A page that adds recorded strokes again gives the scale at which each was traced.
   */
  pixelsPerUnit?: number | [number, number];
  /**
   * True takes the points as the control points, without a fit or the closing rule, and ignores `pixelsPerUnit`. The `error` is then 0.
   * Control points read from `sketches` give the same sketches again, under new ids.
   */
  controlPoints?: boolean;
}

/**
 * A sketch, i.e. a uniform cubic B-spline in the display frame of its panel. Each sketch that the page gets has its own arrays.
 *
 * A stroke is the path of the pointer from press to release, sampled every 2 px. A spline with the fewest control points within 4 px of
 * every sample is fitted to it, with at least 4 and at most 128 control points. Above 64, a few more than the fewest may be taken. The
 * spline is fitted again in every frame in which the stroke grew, and on release. A stroke of fewer than three samples is removed on
 * release, and the closing rule of {@link SketchJoin} decides whether the others are closed.
 *
 * The first two derivatives along the parameter are continuous, and folded control points give a cusp. A sketch is kept in the display
 * plane, hence it stays at the same coordinates when the display frame changes.
 */
export interface Sketch {
  /** A positive integer that no other sketch of the viewer has. */
  id: number;
  /** Whether the spline is a closed curve. */
  closed: boolean;
  /** The degree of the spline, 3. */
  degree: number;
  /** x, y, and z of each control point in the display frame, 0 along the normal of the display plane. A closed sketch lists each control point once. */
  controlPoints: Float64Array;
  /**
   * The knots. An open sketch of n control points is clamped, with 0 four times, then 1 to n - 4, then n - 3 four times. A closed sketch
   * has the knots 0 to n + 6, for its control points followed by the first three again, and runs around once from 3 to n + 3. Another
   * B-spline library hence takes the knots as they are, with the first three control points appended for a closed sketch.
   */
  knots: Float64Array;
}

/**
 * The detail of the event `tycho-sketch`, fired when a sketch changes.
 *
 * A stroke fires `add` with `live: true` at most once per frame while it is traced, and one `add` with `live: false` on release. A drag
 * of control points or of a selection box fires `edit` likewise. A cancelled stroke, or one of fewer than three samples, ends with `remove`. Method calls fire
 * with `live: false`, and only when something changed. The events of a change are fired once it is done, hence a listener may call the
 * board methods.
 */
export interface SketchDetail {
  /** The key of the panel in `state.panels`. */
  panel: string;
  /**
   * `add` for a new sketch, `edit` for a dragged, closed, or replaced one, `remove` for a stroke that does not become a sketch, `undo` and `redo` for
   * a state of the {@link SketchHistory} that was brought back, `clear` for `clearSketches`, `reset`, or a board that was dropped or hidden, and
   * `show` for a sketch that is displayed again when the panel of a hidden board is switched back from a 3d camera.
   */
  change: 'add' | 'edit' | 'remove' | 'clear' | 'undo' | 'redo' | 'show';
  /** True during a drag, and false on release and after a call. */
  live: boolean;
  /**
   * The sketch after the change, or the sketch that was removed. With `undo` and `redo`, it is the active sketch of the state that was
   * brought back. It is null with `clear`, and with `undo` and `redo` to a state without a sketch.
   */
  sketch: Sketch | null;
  /** How the sketch was closed, or null for an open sketch and without a sketch. */
  join: SketchJoin | null;
  /** The largest distance in px between a sample of the stroke and the spline, at the scale of the panel, or 0 without a stroke. */
  error: number;
}

/**
 * The sketch history of a board, i.e. the states of its sketches to which `undoSketch` goes back and `redoSketch` returns. A state contains
 * every sketch of the board with its id, and which sketch is active.
 *
 * A state is kept after each stroke that became a sketch, after each drag of control points or of a selection box, and at each call of
 * `markSketchHistory`. A cancelled stroke or drag keeps none. Any other change by a call, e.g. of `addSketch` or `clearSketches`, becomes part of the present
 * state. A board keeps the 100 states before the present one, and a newly kept state drops the states that `redoSketch` would return to.
 *
 * The history is dropped with its board and by `reset`, and is not stored over a reload.
 */
export interface SketchHistory {
  /** How many states `undoSketch` can go back. */
  undo: number;
  /** How many states `redoSketch` can return. */
  redo: number;
  /**
   * The name of the present state, a number that no other state of the viewer has, and 0 on a board without a kept state. `undoSketch` and
   * `redoSketch` bring the name back with its state, hence a page can file its own data for a state under it.
   */
  at: number;
}

/**
 * The detail of the event `tycho-pull`. A pull is a vector from an origin, the point of the press unless moved with `setPullOrigin`, to the
 * pointer. It is displayed as a band while under way, and nothing of it is kept.
 */
export interface PullDetail {
  /** The key of the panel in `state.panels`. */
  panel: string;
  /**
   * `start` at the press, `move` at most once per frame, and `end` at the release, or `cancel`, e.g. by a second finger, `setBoardMode`, or
   * a dropped board.
   */
  phase: 'start' | 'move' | 'end' | 'cancel';
  /** x, y, and z of the origin in the display frame of the panel. */
  origin: [number, number, number];
  /** The vector from the origin to the pointer, in the display frame. It is zero at `start`. */
  vector: [number, number, number];
  /** The id of the display frame of the panel. */
  frame: string;
  /** `mouse`, `touch`, or `pen`. */
  pointerType: string;
  /** The px per unit of the display frame, across and up the panel. */
  pixelsPerUnit: [number, number];
}

/**
 * The snap of a board, i.e. a function of the page that moves control points of each sketch that changes, e.g. to keep the ends of a stroke
 * on two orbits. It gets the sketch after the change, and returns x, y, and z of as many control points in the display frame, or null to keep
 * them. Only the two coordinates of the plane of the panel are read.
 *
 * A snap set with `setSnap` is applied in every frame of a stroke, a drag of control points, or a drag of a selection box, at its release,
 * and after `addSketch`, `setSketch`, `closeSketch`, `undoSketch`, and `redoSketch`, each time before the event of the change. The selection
 * is kept. The `error` of a snapped sketch is measured against the snapped spline.
 */
export type SketchSnap = (sketch: Sketch) => ArrayLike<number> | null | undefined;

/** The selected control points of a board, which are all of one sketch. */
export interface SketchSelection {
  /** The id of the sketch. */
  id: number;
  /** The indices of the selected control points in `controlPoints` of the sketch, in ascending order. */
  points: number[];
}

/**
 * The view of a panel with a 2d camera, with which a page converts between the display frame and the page, e.g. to lay a marker over a panel.
 * For a parameter panel, it is the part of the plot between the axes. The values of the two parameters at its edges are `x0`, `x1`, `y0`, and
 * `y1`, and between the edges of a logarithmic axis the logarithm of the value is linear.
 */
export interface PanelView {
  /** The part of the display plane that the panel shows, from `x0` to `x1` along the right axis of the camera. */
  x0: number;
  x1: number;
  /** The part of the display plane that the panel shows, from `y0` to `y1` along the up axis of the camera. */
  y0: number;
  y1: number;
  /** The rectangle in which the panel is displayed, in CSS px, measured from the top left corner of the viewer element. */
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * What a page paints over a panel with a 2d camera, set with `setOverlay`. `under` is painted below the labels and the sketches of the panel,
 * and `over` above them. Both are given the 2d context of the viewer in CSS px, measured from the top left corner of the viewer element as
 * in {@link PanelView}, clipped to the panel, and the view of the panel at the time of painting.
 */
export interface Overlay {
  under?(g: CanvasRenderingContext2D, view: PanelView): void;
  over?(g: CanvasRenderingContext2D, view: PanelView): void;
}

/** The detail of the event `tycho-view`. */
export interface ViewDetail {
  /** The key of the panel in `state.panels`. */
  panel: string;
  /** The view of the panel after the change. */
  view: PanelView;
}

export interface BoardHost {
  renderer(): PanelAreaRenderer | null;
  panels(): string[];
  shown(pid: string): { declared: string; axes: [number, number] | null } | null;
  inert(): boolean;
  invalidate(): void;
  emit(type: 'tycho-sketch' | 'tycho-pull' | 'tycho-board', detail: SketchDetail | PullDetail | BoardDetail): void;
  kept?(step: (change: 'undo' | 'redo') => void): void;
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

interface State {
  at: number;
  sketches: Stored[];
  active: number | null;
}

interface PanelBoard {
  declared: string;
  readonly axes: [number, number];
  mode: BoardMode;
  hidden: boolean;
  sketches: Stored[];
  active: number | null;
  present: State;
  past: State[];
  future: State[];
  single: boolean;
  closingRule: boolean;
  pencil: boolean;
  canStart: ((point: Float64Array, pointerType: string) => boolean) | null;
  sketchStyle: 'line' | 'band';
  selection: { id: number; points: Set<number>; angle: number } | null;
  selecting: boolean;
  snap: SketchSnap | null;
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
  indices: number[];
  index: number;
  leaves: boolean;
  how: 'move' | 'rotate' | 'scale';
  box: SelectionBox | null;
  corner: number;
  angle: number;
  shift: boolean;
  anchor: [number, number];
  from: [number, number];
  at: [number, number];
  before: Float64Array;
  kept: Pick<Stored, 'stroke' | 'params' | 'error'>;
  moved: boolean;
  sent: boolean;
}

interface Rectangle extends Held {
  kind: 'rectangle';
  hit: { sketch: Stored; index: number } | null;
  corner: [number, number];
  from: [number, number];
  at: [number, number];
  moved: boolean;
}

interface Press {
  pid: string;
  pointerType: string;
  x: number;
  y: number;
  time: number;
}

interface Pull extends Held {
  kind: 'pull';
  origin: [number, number];
  at: [number, number];
}

const CONTROL_POINT_REACH_PX = { mouse: 12, coarse: 22 } as const;
const DRAG_SLACK_PX = 4;
const SAMPLES_PER_SPAN_ON_CLOSE = 8;
const SAMPLES_PER_SPAN = 16;
const ACTIVE_SKETCH_PREFERENCE_PX = 2;
const HISTORY_STATES = 100;
const DOUBLE_PRESS_MS = 400;
const SELECTED_POINT_RADIUS_PX = 9;
const SELECTION_BOX_MARGIN_PX = 12;
const LEAST_TURNING_SIDE_PX = 66;
const BOX_CORNER_PX = 7;
const SKETCH_BAND_PX = 10;
const SKETCH_BAND_OPACITY = { dark: 0.35, light: 0.25 } as const;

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
  private gesture: Stroke | Drag | Rectangle | Pull | null = null;
  private last: Press | null = null;
  private nextId = 1;
  private nextState = 1;
  private pressed: string | null = null;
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
        const same = shown?.declared === b.declared;
        if (same && shown.axes?.[0] === b.axes[0] && shown.axes[1] === b.axes[1]) {
          if (b.hidden) this.show(pid, b);
          continue;
        }
        if (b.hidden) {
          if (!same || shown.axes !== null) this.boards.delete(pid);
          continue;
        }
        if (same && shown.axes === null) b.hidden = true;
        else this.boards.delete(pid);
        this.host.renderer()?.setBoard(pid, false);
        this.bodies.get(pid)?.classList.remove('board');
        if (this.gesture?.pid === pid) this.cancel();
        if (b.sketches.length > 0) this.sketchEvent(pid, 'clear', false, null, b);
        if (b.mode !== 'off') this.send('tycho-board', { panel: pid, mode: 'off' });
      }
    });
  }

  private show(pid: string, b: PanelBoard): void {
    b.hidden = false;
    this.apply(pid, b);
    if (b.mode !== 'off') this.tell(pid);
    for (const s of b.sketches) this.sketchEvent(pid, 'show', false, s);
  }

  dropHidden(): void {
    for (const [pid, b] of this.boards) if (b.hidden) this.boards.delete(pid);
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

  private send(type: 'tycho-sketch' | 'tycho-pull' | 'tycho-board', detail: SketchDetail | PullDetail | BoardDetail): void {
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
      const present = { at: 0, sketches: [], active: null };
      const options = { single: false, closingRule: true, pencil: true, canStart: null, sketchStyle: 'line' as const };
      b = {
        declared: this.host.shown(pid)!.declared,
        axes: this.axes(pid),
        mode: 'off',
        hidden: false,
        sketches: [],
        active: null,
        present,
        past: [],
        future: [],
        ...options,
        selection: null,
        selecting: false,
        snap: null,
      };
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
    if (p === null) throw new Error(`the panel "${pid}" has not been displayed yet, hence a sketch cannot be fitted at its scale`);
    return p;
  }

  private apply(pid: string, b: PanelBoard): void {
    const on = (b.mode === 'sketch' || b.mode === 'pull') && !b.hidden && !this.host.inert();
    this.host.renderer()?.setBoard(pid, on);
    this.bodies.get(pid)?.classList.toggle('board', on);
    if (b.mode !== 'sketch' || !on) this.bodies.get(pid)?.classList.remove('nostart');
  }

  mode(pid: string): BoardMode {
    const b = this.boards.get(pid);
    return b === undefined || b.hidden || this.host.inert() ? 'off' : b.mode;
  }

  setMode(pid: string, mode: BoardMode, options: BoardOptions = {}): void {
    this.axes(pid);
    if (!MODES.includes(mode)) throw new RangeError(`a board mode is "off", "show", "sketch", or "pull", and not "${String(mode)}"`);
    for (const key of OPTIONS) {
      if (options[key] !== undefined && typeof options[key] !== 'boolean') throw new RangeError(`the option "${key}" of a board is true or false`);
    }
    const { canStart, sketchStyle } = options;
    if (canStart !== undefined && canStart !== null && typeof canStart !== 'function')
      throw new RangeError('the option "canStart" of a board is a function or null');
    if (sketchStyle !== undefined && sketchStyle !== 'line' && sketchStyle !== 'band')
      throw new RangeError('the option "sketchStyle" of a board is "line" or "band"');
    const b = this.board(pid);
    for (const key of OPTIONS) b[key] = options[key] ?? b[key];
    if (canStart !== undefined) b.canStart = canStart;
    if (sketchStyle !== undefined && sketchStyle !== b.sketchStyle) {
      b.sketchStyle = sketchStyle;
      this.host.invalidate();
    }
    if (b.canStart === null) this.bodies.get(pid)?.classList.remove('nostart');
    if (mode === 'sketch' && !b.pencil) mode = 'show';
    if (b.mode === mode) return;
    this.batch(() => {
      if (this.gesture?.pid === pid) this.cancel();
      b.mode = mode;
      if (mode !== 'sketch') {
        b.selection = null;
        b.selecting = false;
      }
      this.apply(pid, b);
    });
    this.host.invalidate();
  }

  count(pid: string): number {
    return this.boards.get(pid)?.sketches.length ?? 0;
  }

  pencil(pid: string): boolean {
    this.axes(pid);
    return this.boards.get(pid)?.pencil ?? true;
  }

  selecting(pid: string): boolean {
    this.axes(pid);
    return this.mode(pid) === 'sketch' && this.boards.get(pid)!.selecting;
  }

  setSelecting(pid: string, on: boolean): void {
    this.axes(pid);
    const b = this.boards.get(pid);
    if (b === undefined || b.mode !== 'sketch' || b.selecting === on) return;
    if (this.gesture?.pid === pid) this.cancel();
    b.selecting = on;
    this.host.invalidate();
  }

  selectionBox(pid: string): { corners: Float64Array; turns: boolean } | null {
    this.axes(pid);
    const b = this.boards.get(pid);
    const p = this.host.renderer()?.plane(pid) ?? null;
    const box = b === undefined || p === null ? null : framed(b, p);
    return box === null ? null : { corners: planar(p!, selectionCorners(box.outer)), turns: box.turns };
  }

  selection(pid: string): SketchSelection | null {
    this.axes(pid);
    const b = this.boards.get(pid);
    const chosen = b === undefined ? null : selected(b);
    return chosen === null ? null : { id: chosen.sketch.id, points: chosen.indices };
  }

  setSnap(pid: string, snap: SketchSnap | null): void {
    this.axes(pid);
    if (snap !== null && typeof snap !== 'function') throw new RangeError('the snap of a board is a function or null');
    const b = this.board(pid);
    b.snap = snap;
    const g = this.gesture;
    this.batch(() => {
      for (const s of b.sketches) {
        if (g !== null && g.pid === pid && 'sketch' in g && g.sketch === s) continue;
        if (this.snapped(pid, b, s)) this.sketchEvent(pid, 'edit', false, s);
      }
    });
    this.host.invalidate();
  }

  private snapped(pid: string, b: PanelBoard, s: Stored, p: Mapping | null = this.host.renderer()?.plane(pid) ?? null): boolean {
    if (b.snap === null || s.points.length === 0) return false;
    const got = b.snap(publish(b.axes, s));
    if (got === null || got === undefined) return false;
    if (got.length !== (s.points.length / 2) * 3) throw new RangeError('the snap of a board returns as many control points as the sketch has');
    let changed = false;
    const points = s.points.slice();
    for (let i = 0; i < points.length / 2; i++) {
      for (let k = 0; k < 2; k++) {
        const v = got[3 * i + b.axes[k]!]!;
        if (!Number.isFinite(v)) throw new RangeError('the snap of a board returns finite numbers');
        changed ||= v !== points[2 * i + k];
        points[2 * i + k] = v;
      }
    }
    if (!changed) return false;
    s.points = points;
    if (p !== null && s.stroke.length > 0) s.error = deviation(pixels(p, s.points), s.closed, pixels(p, s.stroke), s.params);
    return true;
  }

  tell(pid: string): void {
    this.send('tycho-board', { panel: pid, mode: this.mode(pid) });
  }

  get sketches(): Record<string, Sketch[]> {
    const out: Record<string, Sketch[]> = {};
    for (const pid of this.host.panels()) {
      const axes = this.host.shown(pid)?.axes ?? null;
      if (axes !== null) out[pid] = (this.boards.get(pid)?.sketches ?? []).map((s) => publish(axes, s));
    }
    return out;
  }

  private fitted(pid: string, axes: [number, number], points: ArrayLike<number>, options: SketchOptions, closingRule: boolean): Omit<Stored, 'id'> {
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
    if (taken) return { closed: closed === true, join: closed === true ? { how: 'forced', gap: 0, radius: 0 } : null, ...EMPTY, points: pairs };
    const p = scale === undefined ? this.scale(pid) : atScale(scale[0]!, scale[1]!);
    const px = thin(pixels(p, pairs));
    const rule = closed === false || (closed === undefined && !closingRule) ? null : closure(px);
    const join = rule !== null ? { how: rule.how, gap: rule.gap, radius: rule.radius } : closed === true ? { how: 'forced' as const, ...ends(px) } : null;
    const s = { id: 0, closed: join !== null, join, ...EMPTY };
    refit(s, p, rule?.samples ?? px);
    if (!Number.isFinite(s.error) || !s.points.every((v) => Number.isFinite(v))) {
      throw new RangeError('the fit of a sketch at this scale does not give control points in finite numbers');
    }
    return s;
  }

  private sketch(pid: string, id: number): { b: PanelBoard; index: number; s: Stored } {
    const b = this.boards.get(pid);
    const index = b?.sketches.findIndex((x) => x.id === id) ?? -1;
    if (b === undefined || index < 0) throw new RangeError(`the panel "${pid}" does not have a sketch ${id}`);
    return { b, index, s: b.sketches[index]! };
  }

  add(pid: string, points: ArrayLike<number>, options: SketchOptions = {}): Sketch {
    const axes = this.axes(pid);
    const s: Stored = { ...this.fitted(pid, axes, points, options, this.boards.get(pid)?.closingRule ?? true), id: this.nextId };
    const b = this.board(pid);
    this.snapped(pid, b, s);
    this.nextId++;
    this.batch(() => {
      if (b.single) this.cancelDrag(pid);
      b.sketches = b.single ? [s] : [...b.sketches, s];
      b.active = s.id;
      this.sketchEvent(pid, 'add', false, s);
    });
    this.host.invalidate();
    return publish(axes, s);
  }

  set(pid: string, id: number, points: ArrayLike<number>, options: SketchOptions = {}): Sketch {
    const axes = this.axes(pid);
    const { b, index } = this.sketch(pid, id);
    const s: Stored = { ...this.fitted(pid, axes, points, options, b.closingRule), id };
    this.snapped(pid, b, s);
    this.batch(() => {
      this.cancelDrag(pid);
      if (b.selection?.id === id) b.selection = null;
      b.sketches[index] = s;
      this.sketchEvent(pid, 'edit', false, s);
    });
    this.host.invalidate();
    return publish(axes, s);
  }

  sampleOf(pid: string, id: number, perSpan = SAMPLES_PER_SPAN): Float64Array {
    const axes = this.axes(pid);
    const g = this.gesture;
    const drawn = g?.kind === 'stroke' && g.pid === pid && g.sketch.id === id && g.sketch.points.length > 0 ? g.sketch : null;
    const s = drawn ?? this.sketch(pid, id).s;
    if (!Number.isInteger(perSpan) || perSpan < 1) throw new RangeError('the samples per span of a sketch are a positive whole number');
    return lifted(axes, samplePoints(s.points, s.closed, perSpan));
  }

  close(pid: string, id: number): Sketch {
    const axes = this.axes(pid);
    const { b, s } = this.sketch(pid, id);
    if (s.closed) return publish(axes, s);
    const p = this.scale(pid);
    this.batch(() => {
      this.cancelDrag(pid);
      if (b.selection?.id === id) b.selection = null;
      const px = samplePoints(pixels(p, s.points), false, SAMPLES_PER_SPAN_ON_CLOSE);
      s.closed = true;
      s.join = { how: 'button', ...ends(px) };
      refit(s, p, px);
      this.snapped(pid, b, s, p);
      this.sketchEvent(pid, 'edit', false, s);
    });
    this.host.invalidate();
    return publish(axes, s);
  }

  history(pid: string): SketchHistory {
    const b = this.boards.get(pid);
    if (b?.hidden !== true) this.axes(pid);
    return { undo: b?.past.length ?? 0, redo: b?.future.length ?? 0, at: b?.present.at ?? 0 };
  }

  mark(pid: string): number {
    this.axes(pid);
    const b = this.board(pid);
    this.keepState(pid, b);
    return b.present.at;
  }

  forget(pid: string): void {
    this.axes(pid);
    const b = this.boards.get(pid);
    if (b === undefined) return;
    b.past = [];
    b.future = [];
    b.present = stateOf(b, 0);
  }

  undo(pid: string): void {
    this.step(pid, 'undo');
  }

  redo(pid: string): void {
    this.step(pid, 'redo');
  }

  private step(pid: string, change: 'undo' | 'redo'): void {
    this.axes(pid);
    const b = this.boards.get(pid);
    if (b !== undefined) this.bringBack(pid, b, change);
  }

  edited(): string | null {
    if (this.pressed !== null && this.mode(this.pressed) === 'sketch') return this.pressed;
    return this.host.panels().find((pid) => this.mode(pid) === 'sketch') ?? null;
  }

  private keepState(pid: string, b: PanelBoard): void {
    b.past.push(b.present);
    if (b.past.length > HISTORY_STATES) b.past.shift();
    b.future = [];
    b.present = stateOf(b, this.nextState++);
    this.host.kept?.((change) => this.bringBack(pid, b, change));
  }

  private bringBack(pid: string, b: PanelBoard, change: 'undo' | 'redo'): void {
    const [from, to] = change === 'undo' ? [b.past, b.future] : [b.future, b.past];
    if (from.length === 0) return;
    const sketches = from[from.length - 1]!.sketches.map(copyOf);
    for (const s of sketches) this.snapped(pid, b, s);
    this.batch(() => {
      if (this.gesture?.board === b && this.gesture.kind !== 'pull') this.cancel();
      to.push(stateOf(b, b.present.at));
      b.present = from.pop()!;
      b.sketches = sketches;
      b.active = b.present.active;
      if (b.selection !== null) b.selection.angle = 0;
      if (this.boards.get(pid) === b && !b.hidden) this.sketchEvent(pid, change, false, b.sketches.find((s) => s.id === b.active) ?? null);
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
      b.selection = null;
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
    if (pid === undefined || b === undefined || b.mode === 'off' || b.mode === 'show') return;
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
    let hit: { sketch: Stored; index: number } | null = null;
    let nearest = Infinity;
    let away = Infinity;
    for (const s of b.sketches) {
      const px = pixels(p, s.points);
      for (let i = 0; i < px.length; i += 2) {
        const d = Math.hypot(px[i]! - x, px[i + 1]! - y);
        const rank = d - (s.id === b.active ? ACTIVE_SKETCH_PREFERENCE_PX : 0);
        if (d > reach || rank >= nearest) continue;
        nearest = rank;
        away = d;
        hit = { sketch: s, index: i / 2 };
      }
    }
    this.pressed = pid;
    this.host.invalidate();
    const before = this.last;
    this.last = { pid, pointerType: ev.pointerType, x, y, time: ev.timeStamp };
    if (before !== null && before.pid === pid && before.pointerType === ev.pointerType && ev.timeStamp - before.time <= DOUBLE_PRESS_MS) {
      const whole = Math.hypot(x - before.x, y - before.y) > reach ? null : (hit?.sketch ?? curveAt(b, p, x, y, reach));
      if (whole !== null) {
        this.last = null;
        b.selection = { id: whole.id, points: new Set(Array.from({ length: whole.points.length / 2 }, (_, i) => i)), angle: 0 };
        b.active = whole.id;
        return;
      }
    }
    b.present = stateOf(b, b.present.at);
    const chosen = selected(b);
    const within = hit !== null && chosen?.sketch === hit.sketch && chosen.indices.includes(hit.index);
    const picks = ev.shiftKey || b.selecting;
    const box = framed(b, p);
    const zone = box === null ? null : hitSelectionBox(box.outer, x, y, box.turns ? { corner: reach, rotation: 2 * reach, leastHalfSide: 0 } : NO_TURNS);
    const edge = zone === null || zone.zone === 'inside' ? Infinity : Math.hypot(...nth(selectionCorners(box!.outer), zone.corner, x, y));
    const drag = (sketch: Stored, indices: number[], index: number, how: Drag['how'], corner = 0): Drag => ({
      kind: 'drag',
      ...held,
      sketch,
      indices,
      index,
      leaves: false,
      how,
      box: box?.inner ?? null,
      corner,
      angle: b.selection?.angle ?? 0,
      shift: ev.shiftKey,
      anchor: [a!, c!],
      from: [x, y],
      at: [x, y],
      before: sketch.points.slice(),
      kept: { stroke: sketch.stroke, params: sketch.params, error: sketch.error },
      moved: false,
      sent: false,
    });
    if (hit !== null && (within || !picks) && away <= edge) {
      if (!within) b.selection = null;
      b.active = hit.sketch.id;
      this.gesture = { ...drag(hit.sketch, within ? chosen.indices : [hit.index], hit.index, 'move'), leaves: within && picks };
    } else if (box !== null && zone !== null && (hit === null || away > edge || zone.zone !== 'inside')) {
      b.active = box.sketch.id;
      const how = zone.zone === 'inside' ? 'move' : zone.zone === 'corner' ? 'scale' : 'rotate';
      this.gesture = drag(box.sketch, box.indices, -1, how, zone.zone === 'inside' ? 0 : zone.corner);
    } else if (picks) {
      this.gesture = { kind: 'rectangle', ...held, hit, corner: [x, y], from: [a!, c!], at: [a!, c!], moved: false };
    } else {
      b.selection = null;
      if (!this.starts(b, a!, c!, ev.pointerType)) return;
      const sketch: Stored = { id: this.nextId++, closed: false, join: null, ...EMPTY };
      this.gesture = { kind: 'stroke', ...held, sketch, samples: [a!, c!], x, y, ring: null };
    }
  }

  private starts(b: PanelBoard, a: number, c: number, pointerType: string): boolean {
    return b.canStart === null || b.canStart(lifted(b.axes, [a, c]), pointerType);
  }

  private hover(ev: PointerEvent): void {
    if (ev.pointerType === 'touch' || this.host.inert()) return;
    const body = (ev.target as Element | null)?.closest?.('.pbody') ?? null;
    const pid = (body?.parentElement as HTMLElement | null | undefined)?.dataset.id;
    const b = pid === undefined ? undefined : this.boards.get(pid);
    if (pid === undefined || b === undefined || b.canStart === null || b.mode !== 'sketch') return;
    const p = this.host.renderer()?.plane(pid) ?? null;
    if (p === null) return;
    const [x, y] = this.where(ev);
    const [a, c] = planar(p, [x, y]);
    const reach = ev.pointerType === 'mouse' ? CONTROL_POINT_REACH_PX.mouse : CONTROL_POINT_REACH_PX.coarse;
    const grabs = b.sketches.some((s) => {
      const px = pixels(p, s.points);
      for (let i = 0; i < px.length; i += 2) if (Math.hypot(px[i]! - x, px[i + 1]! - y) <= reach) return true;
      return false;
    });
    const box = framed(b, p);
    const boxed = box !== null && hitSelectionBox(box.outer, x, y, box.turns ? { corner: reach, rotation: 2 * reach, leastHalfSide: 0 } : NO_TURNS) !== null;
    const can = grabs || boxed || ev.shiftKey || b.selecting || this.starts(b, a!, c!, ev.pointerType);
    this.bodies.get(pid)?.classList.toggle('nostart', !can);
  }

  private move(ev: PointerEvent): void {
    const g = this.gesture;
    if (g === null) {
      this.hover(ev);
      return;
    }
    if (ev.pointerId !== g.pointer) return;
    g.client = [ev.clientX, ev.clientY];
    const p = this.shows(g);
    const [x, y] = this.where(ev);
    if (this.last !== null && Math.hypot(x - this.last.x, y - this.last.y) >= DRAG_SLACK_PX) this.last = null;
    if (g.kind === 'stroke') {
      const coalesced = ev.getCoalescedEvents?.() ?? [];
      for (const e of coalesced.length > 0 ? coalesced : [ev]) this.sample(g, p, e);
    } else if (g.kind === 'drag') {
      g.at = [x, y];
      g.shift = ev.shiftKey;
      if (!g.moved && Math.hypot(x - g.from[0], y - g.from[1]) < DRAG_SLACK_PX) return;
      g.moved = true;
      g.dirty = true;
    } else {
      const [a, c] = planar(p, [x, y]);
      g.at = [a!, c!];
      if (g.kind === 'pull') g.dirty = true;
      else g.moved ||= Math.hypot(x - g.corner[0], y - g.corner[1]) >= DRAG_SLACK_PX;
    }
    if (g.dirty || g.kind === 'rectangle') this.host.invalidate();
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
      if (g.moved) {
        this.place(g, p);
        this.keepState(g.pid, g.board);
        this.sketchEvent(g.pid, 'edit', false, g.sketch, g.board);
      } else if (g.leaves) {
        const points = g.board.selection?.points;
        points?.delete(g.index);
        if (g.board.selection !== null) g.board.selection.angle = 0;
        if (points?.size === 0) g.board.selection = null;
      }
      return;
    }
    if (g.kind === 'rectangle') {
      const found = g.moved ? enclosed(g.board, g.from, g.at) : g.hit !== null ? { sketch: g.hit.sketch, indices: [g.hit.index] } : null;
      if (found === null || !g.board.sketches.includes(found.sketch)) return;
      const points = selected(g.board)?.sketch === found.sketch ? g.board.selection!.points : new Set<number>();
      for (const i of found.indices) points.add(i);
      g.board.selection = { id: found.sketch.id, points, angle: 0 };
      g.board.active = found.sketch.id;
      return;
    }
    if (g.samples.length < 6) {
      this.discard(g, p);
      return;
    }
    const s = g.sketch;
    const px = pixels(p, g.samples);
    const rule = g.board.closingRule ? closure(px) : null;
    s.closed = rule !== null;
    s.join = rule === null ? null : { how: rule.how, gap: rule.gap, radius: rule.radius };
    refit(s, p, rule?.samples ?? px);
    this.snapped(g.pid, g.board, s, p);
    g.board.sketches = g.board.single ? [s] : [...g.board.sketches, s];
    g.board.active = s.id;
    this.keepState(g.pid, g.board);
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
    } else if (g.kind === 'stroke' && g.samples.length >= 6) {
      const px = pixels(p, g.samples);
      refit(g.sketch, p, px, g.sketch.points.length / 2);
      g.sketch.stroke = g.samples;
      this.snapped(g.pid, g.board, g.sketch, p);
      g.ring = !g.board.closingRule || closure(subsample(px, LIVE_SAMPLES)) === null ? null : ends(px).radius;
      this.sketchEvent(g.pid, 'add', true, g.sketch, g.board);
    }
  }

  private place(g: Drag, p: PanelPlane): void {
    const s = g.sketch;
    if (g.how === 'move' || g.box === null) {
      const [a, c] = planar(p, g.at);
      for (const i of g.indices) {
        s.points[2 * i] = g.before[2 * i]! + a! - g.anchor[0];
        s.points[2 * i + 1] = g.before[2 * i + 1]! + c! - g.anchor[1];
      }
      this.snapped(g.pid, g.board, s, null);
      s.error = deviation(pixels(p, s.points), s.closed, pixels(p, s.stroke), s.params);
      return;
    }
    const [x0, y0] = g.from;
    const [x, y] = g.at;
    const turn = g.how === 'rotate' ? turnOfSelection(g.box, x0, y0, x, y) : 0;
    const px = pixels(p, g.before);
    const back = planar(
      p,
      g.how === 'rotate' ? rotateSelection(px, g.indices, g.box, turn) : scaleSelection(px, g.indices, g.box, g.corner, x - x0, y - y0, g.shift),
    );
    for (const i of g.indices) {
      s.points[2 * i] = back[2 * i]!;
      s.points[2 * i + 1] = back[2 * i + 1]!;
    }
    Object.assign(s, { stroke: EMPTY.stroke, params: EMPTY.params, error: 0 });
    this.snapped(g.pid, g.board, s, null);
    if (g.board.selection !== null) g.board.selection.angle = g.angle + turn;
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
    } else if (g.kind === 'drag' && g.moved) {
      g.sketch.points.set(g.before);
      Object.assign(g.sketch, g.kept);
      if (g.board.selection !== null) g.board.selection.angle = g.angle;
      if (g.sent) this.sketchEvent(g.pid, 'edit', false, g.sketch, g.board);
    }
  }

  cancelSketch(): void {
    if (this.gesture !== null && this.gesture.kind !== 'pull') this.cancel();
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
    const color = theme.sketch ?? theme.interaction ?? (isDark(theme.background) ? INTERACTION.dark : INTERACTION.light);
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
      if (b.mode === 'sketch' || b.mode === 'show') {
        const drawn = gesture?.kind === 'stroke' ? gesture : null;
        const active = drawn === null ? b.active : drawn.sketch.id;
        const bare = b.mode === 'show';
        for (const s of b.sketches) if (s.id !== active) paintSketch(g, p, s, mixHex(color, theme.background, 0.3), false, bare, theme, muted, b.sketchStyle);
        for (const s of drawn === null ? b.sketches : [drawn.sketch]) if (s.id === active) paintSketch(g, p, s, color, true, bare, theme, muted, b.sketchStyle);
        const dragged = gesture?.kind === 'rectangle' && gesture.moved ? gesture : null;
        const chosen = bare ? null : selected(b);
        const box = bare || drawn !== null ? null : framed(b, p);
        if (box !== null) paintBox(g, box.outer, box.turns, color, theme.background);
        if (chosen !== null) paintSelected(g, pixels(p, chosen.sketch.points), chosen.indices, color, theme.foreground);
        if (dragged !== null) {
          const [x0, y0, x1, y1] = pixels(p, [...dragged.from, ...dragged.at]);
          const found = enclosed(b, dragged.from, dragged.at);
          if (found !== null) paintSelected(g, pixels(p, found.sketch.points), found.indices, color, theme.foreground);
          g.setLineDash([4, 3]);
          g.strokeStyle = theme.foreground;
          g.lineWidth = 1;
          g.strokeRect(Math.min(x0!, x1!), Math.min(y0!, y1!), Math.abs(x1! - x0!), Math.abs(y1! - y0!));
          g.setLineDash([]);
        }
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
const MODES: readonly unknown[] = ['off', 'show', 'sketch', 'pull'];
const OPTIONS = ['single', 'closingRule', 'pencil'] as const;

const copyOf = (s: Stored): Stored => ({ ...s, points: s.points.slice() });
const stateOf = (b: PanelBoard, at: number): State => ({ at, sketches: b.sketches.map(copyOf), active: b.active });

const NO_TURNS = { corner: -1, rotation: -1, leastHalfSide: 0 };

const nth = (corners: Float64Array, k: number, x: number, y: number): [number, number] => [corners[2 * k]! - x, corners[2 * k + 1]! - y];

function framed(b: PanelBoard, p: Mapping): { sketch: Stored; indices: number[]; inner: SelectionBox; outer: SelectionBox; turns: boolean } | null {
  const chosen = b.mode === 'sketch' ? selected(b) : null;
  if (chosen === null || chosen.indices.length < 2) return null;
  const inner = selectionBox(pixels(p, chosen.sketch.points), chosen.indices, b.selection!.angle)!;
  const outer = { ...inner, halfWidth: inner.halfWidth + SELECTION_BOX_MARGIN_PX, halfHeight: inner.halfHeight + SELECTION_BOX_MARGIN_PX };
  return { ...chosen, inner, outer, turns: 2 * Math.min(outer.halfWidth, outer.halfHeight) >= LEAST_TURNING_SIDE_PX };
}

function paintBox(g: CanvasRenderingContext2D, box: SelectionBox, turns: boolean, color: string, background: string): void {
  const corners = selectionCorners(box);
  g.beginPath();
  g.moveTo(corners[0]!, corners[1]!);
  for (let k = 2; k < 8; k += 2) g.lineTo(corners[k]!, corners[k + 1]!);
  g.closePath();
  g.strokeStyle = rgba(background, 0.7);
  g.lineWidth = 3;
  g.stroke();
  g.strokeStyle = color;
  g.lineWidth = 1.25;
  g.stroke();
  if (!turns) return;
  for (let k = 0; k < 8; k += 2) {
    g.save();
    g.translate(corners[k]!, corners[k + 1]!);
    g.rotate(box.angle);
    g.fillStyle = background;
    g.fillRect(-BOX_CORNER_PX / 2, -BOX_CORNER_PX / 2, BOX_CORNER_PX, BOX_CORNER_PX);
    g.strokeStyle = color;
    g.lineWidth = 1.5;
    g.strokeRect(-BOX_CORNER_PX / 2, -BOX_CORNER_PX / 2, BOX_CORNER_PX, BOX_CORNER_PX);
    g.restore();
  }
}

function selected(b: PanelBoard): { sketch: Stored; indices: number[] } | null {
  const chosen = b.selection;
  const sketch = chosen === null ? undefined : b.sketches.find((s) => s.id === chosen.id);
  if (chosen === null || sketch === undefined) return null;
  const indices = [...chosen.points].sort((i, j) => i - j);
  return indices.length === 0 || indices[indices.length - 1]! >= sketch.points.length / 2 ? null : { sketch, indices };
}

function enclosed(b: PanelBoard, from: [number, number], to: [number, number]): { sketch: Stored; indices: number[] } | null {
  const [x0, x1] = from[0] < to[0] ? [from[0], to[0]] : [to[0], from[0]];
  const [y0, y1] = from[1] < to[1] ? [from[1], to[1]] : [to[1], from[1]];
  const was = selected(b)?.sketch;
  let best: { sketch: Stored; indices: number[] } | null = null;
  let rank = 0;
  for (const sketch of b.sketches) {
    const indices: number[] = [];
    for (let i = 0; i < sketch.points.length; i += 2) {
      if (sketch.points[i]! >= x0 && sketch.points[i]! <= x1 && sketch.points[i + 1]! >= y0 && sketch.points[i + 1]! <= y1) indices.push(i / 2);
    }
    const now = indices.length === 0 ? 0 : sketch === was ? Infinity : sketch.id === b.active ? Number.MAX_VALUE : indices.length;
    if (now <= rank) continue;
    rank = now;
    best = { sketch, indices };
  }
  return best;
}

function curveAt(b: PanelBoard, p: Mapping, x: number, y: number, reach: number): Stored | null {
  let best: Stored | null = null;
  let nearest = Infinity;
  for (const s of b.sketches) {
    if (s.points.length < 2 * (DEGREE + 1)) continue;
    const px = samplePoints(pixels(p, s.points), s.closed, SAMPLES_PER_SPAN_ON_CLOSE);
    let d = Infinity;
    for (let i = 0; i + 3 < px.length; i += 2) {
      const ux = px[i + 2]! - px[i]!;
      const uy = px[i + 3]! - px[i + 1]!;
      const t = Math.min(1, Math.max(0, ((x - px[i]!) * ux + (y - px[i + 1]!) * uy) / (ux * ux + uy * uy || 1)));
      d = Math.min(d, Math.hypot(px[i]! + t * ux - x, px[i + 1]! + t * uy - y));
    }
    const rank = d - (s.id === b.active ? ACTIVE_SKETCH_PREFERENCE_PX : 0);
    if (d > reach || rank >= nearest) continue;
    nearest = rank;
    best = s;
  }
  return best;
}

function paintSelected(g: CanvasRenderingContext2D, px: ArrayLike<number>, indices: number[], color: string, fill: string): void {
  for (const i of indices) {
    g.beginPath();
    g.arc(px[2 * i]!, px[2 * i + 1]!, SELECTED_POINT_RADIUS_PX, 0, 2 * Math.PI);
    g.fillStyle = fill;
    g.fill();
    g.strokeStyle = color;
    g.lineWidth = 2;
    g.stroke();
  }
}

function refit(s: Stored, p: Mapping, px: ArrayLike<number>, from?: number): void {
  const fit = fitStroke(px, s.closed, from);
  s.points = planar(p, fit.points);
  s.stroke = planar(p, px);
  s.params = fit.params;
  s.error = fit.error;
}

function lifted(axes: [number, number], pairs: ArrayLike<number>): Float64Array {
  const n = pairs.length / 2;
  const out = new Float64Array(3 * n);
  for (let i = 0; i < n; i++) {
    out[3 * i + axes[0]] = pairs[2 * i]!;
    out[3 * i + axes[1]] = pairs[2 * i + 1]!;
  }
  return out;
}

function publish(axes: [number, number], s: Stored): Sketch {
  const n = s.points.length / 2;
  return { id: s.id, closed: s.closed, degree: DEGREE, controlPoints: lifted(axes, s.points), knots: n > DEGREE ? knots(n, s.closed) : new Float64Array(0) };
}

function paintSketch(
  g: CanvasRenderingContext2D,
  p: PanelPlane,
  s: Stored,
  color: string,
  active: boolean,
  bare: boolean,
  theme: Theme,
  muted: string,
  style: PanelBoard['sketchStyle'],
): void {
  const px = pixels(p, s.points);
  if (px.length < 2 * (DEGREE + 1)) return;
  const b = beziers(px, s.closed);
  const width = active ? 2.75 : 2;
  const band = style === 'band';
  if (!bare) {
    g.beginPath();
    g.moveTo(px[0]!, px[1]!);
    for (let i = 2; i < px.length; i += 2) g.lineTo(px[i]!, px[i + 1]!);
    if (s.closed) g.closePath();
    g.setLineDash([3, 4]);
    g.strokeStyle = muted;
    g.lineWidth = 1;
    g.stroke();
    g.setLineDash([]);
  }
  g.beginPath();
  g.moveTo(b[0]!, b[1]!);
  for (let i = 2; i < b.length; i += 6) g.bezierCurveTo(b[i]!, b[i + 1]!, b[i + 2]!, b[i + 3]!, b[i + 4]!, b[i + 5]!);
  if (s.closed) g.closePath();
  if (band) {
    g.strokeStyle = rgba(color, isDark(theme.background) ? SKETCH_BAND_OPACITY.dark : SKETCH_BAND_OPACITY.light);
    g.lineWidth = SKETCH_BAND_PX;
    g.stroke();
  } else {
    g.strokeStyle = rgba(theme.background, 0.7);
    g.lineWidth = width + 2.5;
    g.stroke();
    g.strokeStyle = color;
    g.lineWidth = width;
    g.stroke();
  }
  if (bare) return;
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
