/**
 * The plot of a parameter panel (rule `parameter-panel`), i.e. one parameter of the members of trajectory sets against another, on a
 * canvas of its own. `plotData` resolves what a shown panel plots, and a `ParameterPlot` draws it and answers the pointer and the keys.
 * A press near a member of a layer with an input makes this member the current one, and a drag moves the current member. A press
 * elsewhere moves the view, as two pointers and the wheel zoom it. A second pointer takes a press near a member back.
 */
import type { TypedArray } from '../container.js';
import { plotted } from '../evaluate/parameters.js';
import { inputDef, inputValue, type PanelScope } from '../evaluate/resolve.js';
import type { SetCache } from '../evaluate/sets.js';
import type { ParameterPanel, Scene } from '../scene.js';
import { colormapCss } from './colormaps.js';
import { chosenColormap, colormapPosition, mixHex, themed, type Theme } from './colors.js';
import { colorbarLabel } from './overlay.js';
import { FONT } from './paint.js';
import { formatNumber } from './readouts.js';

/** The margin around the values on each axis, as a fraction of the axis. */
const MARGIN = 0.04;
/** The smallest part of an axis that a zoom shows. */
const DEEPEST = 1 / 2000;
/** The zoom of a drag with the right button, as the logarithm of its factor per pixel. As in a panel with a camera, 100 px zoom by two. */
const ZOOM_DRAG = Math.LN2 / 100;
/**
 * The distance in CSS pixels within which a press picks a member. It is shorter for a finger, which moves the view by a drag from any
 * place farther from the members.
 */
const REACH = { mouse: 48, coarse: 22 } as const;
/** The count of colors into which the colormap of a layer is divided, so that the members of one color are painted together. */
const SHADES = 64;
/** The name of the parameter that holds the index of each member (rule `index-channel`), and its title on an axis. */
const INDEX = '@index';

/** The map `to` of the values between `lo` and `hi` onto [0, 1], and its inverse `from`. */
export interface Scale {
  to(v: number): number;
  from(t: number): number;
}

/** The scale of an axis over the values from `lo` to `hi`. A single value lies in the middle of an axis as wide as this value. */
export function axisScale(log: boolean, lo: number, hi: number): Scale {
  const f = log ? Math.log10 : (v: number) => v;
  const inverse = log ? (v: number) => 10 ** v : (v: number) => v;
  const [a, b] = [f(lo), f(hi)];
  const width = b > a ? b - a : Math.abs(a) || 1;
  const start = b > a ? a : a - width / 2;
  return { to: (v) => (f(v) - start) / width, from: (t) => inverse(start + t * width) };
}

/**
 * About `count` ticks between `lo` and `hi`, with their text. On a logarithmic axis they are powers of ten, where it shows two or more
 * of them. Numbers below 0.0001, and powers of ten from 1,000,000, are written with an exponent.
 */
export function axisTicks(log: boolean, lo: number, hi: number, count: number): { values: number[]; text: (v: number) => string } {
  const minus = (s: string) => s.replace(/-/g, '−');
  if (log) {
    const all: number[] = [];
    for (let e = Math.ceil(Math.log10(lo) - 1e-9); e <= Math.log10(hi) + 1e-9; e++) all.push(e);
    if (all.length > 1) {
      // the exponents are the multiples of one step, so that a tick stays while the axis is moved
      const step = Math.ceil(all.length / Math.max(count, 2));
      let kept = all.filter((e) => e % step === 0);
      if (kept.length < 2) kept = all.filter((_, k) => k % step === 0);
      const plain = kept[0]! >= -4 && kept[kept.length - 1]! < 6;
      const text = (v: number) => (plain ? decimalFormat(0, 4).format(v) : minus(`1e${Math.round(Math.log10(v))}`));
      return { values: kept.map((e) => 10 ** e), text };
    }
  }
  const raw = (hi - lo) / Math.max(count, 2);
  if (!(raw > 0)) return { values: [lo], text: (v) => formatNumber(v) };
  const power = 10 ** Math.floor(Math.log10(raw));
  // a narrower step is taken while fewer than two ticks are on the axis
  let step = power;
  let values: number[] = [];
  const most = 10 * Math.max(count, 2) + 2;
  for (const m of [10, 5, 2, 1].slice(raw / power >= 5 ? 0 : raw / power >= 2 ? 1 : 2)) {
    step = m * power;
    values = [];
    // on an axis of a few units in the last place, the steps cannot be told apart. the count of steps is bounded there, and a tick is
    // kept only when it is past the one before it
    for (let k = Math.ceil(lo / step - 1e-9), n = 0; n < most && k * step <= hi + 1e-9 * step; k++, n++) {
      const v = k * step || 0;
      if (values.length === 0 || v > values[values.length - 1]!) values.push(v);
    }
    if (values.length > 1) break;
  }
  if (values.length === 0) return { values: [lo], text: (v) => formatNumber(v) };
  const largest = Math.max(...values.map(Math.abs));
  if (largest < 1e-4) {
    const digits = Math.floor(Math.log10(largest) + 1e-9) - Math.floor(Math.log10(step) + 1e-9);
    return { values, text: (v) => (v === 0 ? '0' : minus(v.toExponential(digits))) };
  }
  const decimals = Math.min(Math.max(0, -Math.floor(Math.log10(step) + 1e-9)), 12);
  const format = decimalFormat(decimals, decimals);
  return { values, text: (v) => minus(format.format(v)) };
}

/** A format of numbers in English with grouped thousands, kept by its counts of decimals, since a format is slow to make. */
function decimalFormat(least: number, most: number): Intl.NumberFormat {
  const key = `${least} ${most}`;
  let f = formats.get(key);
  if (f === undefined) formats.set(key, (f = new Intl.NumberFormat('en-US', { minimumFractionDigits: least, maximumFractionDigits: most })));
  return f;
}
const formats = new Map<string, Intl.NumberFormat>();

/** The part of each axis that a plot shows, as fractions of the whole axis. */
export interface PlotWindow {
  x: [number, number];
  y: [number, number];
}

/**
 * The window `w` zoomed by `factor` about the place `at`, and then moved by `by`. Both are fractions of the plot, from its left and
 * from its bottom. An axis whose place is null is kept. The result stays inside the whole axes.
 */
export function zoomWindow(w: PlotWindow, factor: number, at: [number | null, number | null], by: [number, number] = [0, 0]): PlotWindow {
  const one = ([a, b]: [number, number], k: 0 | 1): [number, number] => {
    const p = at[k];
    if (p === null) return [a, b];
    const span = Math.min(Math.max((b - a) * factor, DEEPEST), 1);
    const from = Math.min(Math.max(a + p * (b - a) - (p + by[k]) * span, 0), 1 - span);
    return [from, from + span];
  };
  return { x: one(w.x, 0), y: one(w.y, 1) };
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** Whether the numbers of the ticks and the titles of the axes are left out. */
  bare: boolean;
}

/**
 * The box of the plot in a panel of `width` by `height` CSS pixels under a header of `header` pixels. The left edge is fixed, so that
 * the plot keeps its place when the numbers of the ticks change their width. The title of the vertical axis is written above the box,
 * where no member is drawn through it. A panel that is too small for the numbers and the titles is plotted without them, e.g. one of
 * several panels on a phone. Where the header leaves less than 24 pixels below it, the box takes the whole height, and the plot is
 * drawn behind the header, as the drawing of a panel with a camera is.
 */
export function plotBox(width: number, height: number, header: number): Box {
  const box = { left: 64, top: header + 28, right: width - 16, bottom: height - 40, bare: false };
  if (box.right - box.left >= 80 && box.bottom - box.top >= 40) return box;
  return { left: 8, top: height - header - 16 >= 24 ? header + 8 : 8, right: width - 8, bottom: height - 8, bare: true };
}

/** The index of the member in the box that is nearest to (x, y), when one is within `reach` pixels, and -1 otherwise. */
export function nearestHit(px: ArrayLike<number>, py: ArrayLike<number>, x: number, y: number, box: Box, reach: number = REACH.mouse): number {
  let best = -1;
  let d2 = reach * reach;
  for (let k = 0; k < px.length; k++) {
    const [a, b] = [px[k]!, py[k]!];
    if (a < box.left || a > box.right || b < box.top || b > box.bottom) continue;
    const d = (a - x) ** 2 + (b - y) ** 2;
    if (d < d2) [best, d2] = [k, d];
  }
  return best;
}

type Tracer = Pick<CanvasRenderingContext2D, 'strokeStyle' | 'fillStyle' | 'beginPath' | 'moveTo' | 'lineTo' | 'stroke' | 'fillRect'>;

/**
 * Strokes the line through the members of a set at (px, py), when `line` is true, and fills a square point at each member over it.
 * Each segment of the line has the color of its first member. The segments of one color are stroked together, and the points are filled
 * by color, in the order `order`, which visits the members by their shades `shade`. What the clip of the box would
 * cut whole is left out, and so is a segment shorter than 2 pixels, which the points at its ends cover. Hence a dense family costs
 * little more than its points.
 */
export function traceMembers(
  g: Tracer,
  px: ArrayLike<number>,
  py: ArrayLike<number>,
  shade: Uint8Array | null,
  order: Uint32Array | null,
  colors: readonly string[],
  line: boolean,
  box: Box,
): void {
  const n = px.length;
  // the points are squares 3 pixels wide, and the line is 1.5 pixels wide
  const [left, right, top, bottom] = [box.left - 1.5, box.right + 1.5, box.top - 1.5, box.bottom + 1.5];
  let color = -1;
  if (line) {
    g.beginPath();
    let last = -2;
    for (let i = 0; i < n; i++) {
      const k = order === null ? i : order[i]!;
      if (k === n - 1) continue;
      const [x0, y0, x1, y1] = [px[k]!, py[k]!, px[k + 1]!, py[k + 1]!];
      if ((x1 - x0) ** 2 + (y1 - y0) ** 2 < 4) continue;
      if ((x0 < left && x1 < left) || (x0 > right && x1 > right) || (y0 < top && y1 < top) || (y0 > bottom && y1 > bottom)) continue;
      const s = shade === null ? 0 : shade[k]!;
      if (s !== color) {
        g.stroke();
        g.beginPath();
        g.strokeStyle = colors[(color = s)]!;
        last = -2;
      }
      if (k !== last + 1) g.moveTo(x0, y0);
      g.lineTo(x1, y1);
      last = k;
    }
    g.stroke();
  }
  // a point is filled as a rectangle of its own, which costs less than a rectangle in a path
  color = -1;
  for (let i = 0; i < n; i++) {
    const k = order === null ? i : order[i]!;
    const [x, y] = [px[k]!, py[k]!];
    if (x < left || x > right || y < top || y > bottom) continue;
    const s = shade === null ? 0 : shade[k]!;
    if (s !== color) g.fillStyle = colors[(color = s)]!;
    g.fillRect(x - 1.5, y - 1.5, 3, 3);
  }
}

export interface PlotAxis {
  parameter: string;
  label: string;
  unit: string | undefined;
  /** The label with the unit in brackets. */
  title: string;
  log: boolean;
  /** The smallest and the largest value over every plotted member. */
  lo: number;
  hi: number;
}

export interface PlotSet {
  id: string;
  x: TypedArray;
  y: TypedArray;
  /** The current member of the layer in this set, or null for a layer without an input. */
  current: number | null;
  /** The index into the colors of the layer per member, or null where every member has the first color. */
  shade: Uint8Array | null;
  /** The indices of the members in the order of their shades, so that the members of one color are painted together, or null without shades. */
  order: Uint32Array | null;
  /** The value per member that a pick writes into the input of the layer, or null for a layer without an input. */
  values: TypedArray | null;
}

export interface PlotLayer {
  input: string | null;
  /** The value of the input, or null for a layer without an input. */
  value: number | null;
  line: boolean;
  /** One CSS color, or the colors of a colormap from its low end to its high end. */
  colors: string[];
  sets: PlotSet[];
}

export interface PlotData {
  x: PlotAxis;
  y: PlotAxis;
  layers: PlotLayer[];
}

/**
 * The label and the unit of a parameter, as the trajectory set `set` declares them, or else the first trajectory set of the scene that
 * declares the parameter. A parameter without a label is named by its name.
 */
function parameterNames(scene: Scene, name: string, set?: string): { label: string; unit: string | undefined } {
  if (name === INDEX) return { label: 'Index', unit: undefined };
  const ids = [...(set === undefined ? [] : [set]), ...Object.keys(scene.trajectory_sets)];
  for (const id of ids) {
    const parameters = scene.trajectory_sets[id]?.parameters;
    if (parameters === undefined || !Object.hasOwn(parameters, name)) continue;
    return { label: parameters[name]!.label ?? name, unit: parameters[name]!.unit };
  }
  return { label: name, unit: undefined };
}

/** The title of a parameter on an axis and in a menu, i.e. its label with its unit in brackets. */
export function parameterTitle(scene: Scene, name: string, set?: string): string {
  const { label, unit } = parameterNames(scene, name, set);
  return colorbarLabel(label, unit);
}

/** The indices of the members in the order of their shades, and in the order of the indices within one shade. */
export function byShade(shade: Uint8Array): Uint32Array {
  const starts = new Uint32Array(SHADES + 1);
  for (const s of shade) starts[s + 1] = starts[s + 1]! + 1;
  for (let s = 0; s < SHADES; s++) starts[s + 1] = starts[s + 1]! + starts[s]!;
  const order = new Uint32Array(shade.length);
  shade.forEach((s, k) => {
    order[starts[s]!] = k;
    starts[s] = starts[s]! + 1;
  });
  return order;
}

/** What the parameter panel `panel` plots in a shown panel: its axes, and the members, the colors, and the current member of each layer. */
/** The least and the greatest of some values, kept while the array of the values is. */
function extentOf(values: ArrayLike<number>): readonly [number, number] {
  let e = extents.get(values);
  if (e === undefined) {
    let [lo, hi] = [Infinity, -Infinity];
    for (let i = 0; i < values.length; i++) {
      if (values[i]! < lo) lo = values[i]!;
      if (values[i]! > hi) hi = values[i]!;
    }
    extents.set(values, (e = [lo, hi]));
  }
  return e;
}
const extents = new WeakMap<ArrayLike<number>, readonly [number, number]>();

/**
 * The shade of each member over the range of a colormap, the extent of the values by default, and the members in the order of their
 * shades. They are kept while the array of the values and the range are, since a pick asks for them again at every move.
 */
function shadesOf(values: ArrayLike<number>, given: readonly [number, number] | undefined): { shade: Uint8Array; order: Uint32Array } {
  const range = given ?? extentOf(values);
  const kept = shadings.get(values);
  if (kept !== undefined && kept.range[0] === range[0] && kept.range[1] === range[1]) return kept;
  const shade = Uint8Array.from(values, (v) => Math.round(colormapPosition(v, range) * (SHADES - 1)));
  const made = { range, shade, order: byShade(shade) };
  shadings.set(values, made);
  return made;
}
const shadings = new WeakMap<ArrayLike<number>, { range: readonly [number, number]; shade: Uint8Array; order: Uint32Array }>();
/** The colors of the shades of a colormap, by its name and its truncation. */
const shadeColors = new Map<string, string[]>();

export function plotData(scope: PanelScope, panel: ParameterPanel, sets: SetCache, theme: Theme): PlotData {
  const p = plotted(scope, panel, sets);
  const first = p.layers.find((l) => l.sets.length > 0)?.sets[0]!.set.id;
  const axis = (key: 'x' | 'y'): PlotAxis => {
    const a = p[key];
    let [lo, hi] = [Infinity, -Infinity];
    for (const l of p.layers) {
      for (const s of l.sets) {
        const [a, b] = extentOf(s[key]);
        [lo, hi] = [Math.min(lo, a), Math.max(hi, b)];
      }
    }
    if (!(lo <= hi)) [lo, hi] = a.log ? [1, 10] : [0, 1];
    const { label, unit } = parameterNames(scope.scene, a.parameter, first);
    return { parameter: a.parameter, label, unit, title: colorbarLabel(label, unit), log: a.log, lo, hi };
  };
  const choice = (input: string) => {
    const v = inputValue(scope, input);
    return typeof v === 'string' ? v : undefined;
  };
  const layers = p.layers.map((l): PlotLayer => {
    const spec = l.layer.color;
    const input = l.layer.input ?? null;
    const parameter = input === null ? null : (inputDef(scope.scene, input) as { parameter: string }).parameter;
    const mapped = spec !== undefined && typeof spec !== 'string' && 'parameter' in spec ? spec : null;
    let colors = [spec === undefined || typeof spec !== 'string' ? theme.foreground : themed(spec, theme)];
    if (mapped !== null) {
      const id = chosenColormap(mapped.colormap, choice);
      const [from, to] = mapped.truncate ?? [0, 1];
      const key = `${id} ${from} ${to}`;
      colors = shadeColors.get(key) ?? Array.from({ length: SHADES }, (_, k) => colormapCss(id, from + (k / (SHADES - 1)) * (to - from)));
      shadeColors.set(key, colors);
    }
    const value = input === null ? null : inputValue(scope, input);
    return {
      input,
      value: typeof value === 'number' ? value : null,
      line: l.layer.line ?? true,
      colors,
      sets: l.sets.map((s): PlotSet => {
        const shaded = mapped === null ? null : shadesOf(s.set.parameter(mapped.parameter, 'panel'), mapped.range);
        const values = parameter === null ? null : s.set.parameter(parameter);
        return { id: s.set.id, x: s.x, y: s.y, current: s.current, shade: shaded?.shade ?? null, order: shaded?.order ?? null, values };
      }),
    };
  });
  return { x: axis('x'), y: axis('y'), layers };
}

/**
 * Whether two plots have the same axes, members, and colors, i.e. the same picture apart from their current members. The picture of
 * the members is then kept, and only the markers of the current members are painted again.
 */
export function samePicture(a: PlotData | null, b: PlotData | null): boolean {
  if (a === null || b === null) return false;
  const array = (u: ArrayLike<number> | null, v: ArrayLike<number> | null): boolean => {
    if (u === v) return true;
    if (u === null || v === null || u.length !== v.length) return false;
    for (let k = 0; k < u.length; k++) if (u[k] !== v[k]) return false;
    return true;
  };
  const axis = (u: PlotAxis, v: PlotAxis) => u.parameter === v.parameter && u.title === v.title && u.log === v.log && u.lo === v.lo && u.hi === v.hi;
  const set = (u: PlotSet, v: PlotSet) => array(u.x, v.x) && array(u.y, v.y) && array(u.shade, v.shade);
  const layer = (u: PlotLayer, v: PlotLayer) =>
    u.line === v.line &&
    (u.colors === v.colors || u.colors.join() === v.colors.join()) &&
    u.sets.length === v.sets.length &&
    u.sets.every((s, k) => set(s, v.sets[k]!));
  return axis(a.x, b.x) && axis(a.y, b.y) && a.layers.length === b.layers.length && a.layers.every((l, k) => layer(l, b.layers[k]!));
}

/**
 * The input and the value that make the member `by` places beside the current one current, in the first layer with an input and
 * the first of its sets, or null when the plot does not have such a layer. The member stays inside its set. Among the members of one
 * value, the input shows the first (section 2.5), hence the places are counted over the first member of each value.
 */
export function steppedValue(data: PlotData, by: number): { input: string; value: number } | null {
  for (const l of data.layers) {
    if (l.input === null) continue;
    for (const s of l.sets) {
      if (s.current === null || s.values === null || s.values.length === 0) continue;
      const seen = new Set<number>();
      const shown: number[] = [];
      let at = 0;
      for (let k = 0; k < s.values.length; k++) {
        if (seen.has(s.values[k]!)) continue;
        seen.add(s.values[k]!);
        if (k <= s.current) at = shown.length;
        shown.push(k);
      }
      return { input: l.input, value: s.values[shown[Math.min(Math.max(at + by, 0), shown.length - 1)]!]! };
    }
  }
  return null;
}

/** The part of the axes that a plot shows, with the parameter of each axis, with which a plot that is built in its place starts. */
export interface PlotView {
  window: PlotWindow;
  shown: { x?: string; y?: string };
}

/** What a plot asks of the viewer that shows it. */
export interface PlotHost {
  /** Writes `value` into the shared input `input`, as a control of the viewer does. */
  pick(input: string, value: number): void;
  /** Asks for a draw at the next animation frame. */
  invalidate(): void;
}

/** The members of one set of one layer where the last draw put them, in CSS pixels from the corner of the canvas. */
interface Hits extends Places {
  layer: PlotLayer;
  set: PlotSet;
}

interface Places {
  px: Float32Array;
  py: Float32Array;
}

/** The plot of one shown parameter panel. The canvas fills the body of the panel, and the button `home` of the header is disabled while the plot shows the whole axes. */
export class ParameterPlot {
  readonly canvas = document.createElement('canvas');
  private data: PlotData | null = null;
  private theme: Theme | null = null;
  private window: PlotWindow = { x: [0, 1], y: [0, 1] };
  /** The parameter of each axis of which `window` shows a part. */
  private shown: PlotView['shown'] = {};
  private size = { w: 0, h: 0, header: 0 };
  private box: Box = plotBox(0, 0, 0);
  private hits: Hits[] = [];
  /**
   * The picture of the axes and of the members, over which the markers are drawn, with the places of the members in it. It is painted
   * again only when the members, the axes, the colors, or the size change, so that a drag of the current member costs one copy.
   */
  private readonly members = document.createElement('canvas');
  private places: Places[] = [];
  private repaint = true;
  /** The member under the pointer of a mouse, which the plot names. */
  private hover: { at: number; k: number } | null = null;
  private ratio = 0;
  private stale = true;
  private label = '';

  constructor(
    private readonly host: PlotHost,
    private readonly home: HTMLButtonElement,
    view?: PlotView,
  ) {
    if (view !== undefined) [this.window, this.shown] = [view.window, view.shown];
    const c = this.canvas;
    c.className = 'plot';
    c.tabIndex = 0;
    c.setAttribute('role', 'img');
    home.disabled = true;
    this.listen();
  }

  /** Gives the plot what it draws from the next draw on, or null for a panel that cannot be drawn. A new parameter on an axis is shown whole. */
  set(data: PlotData | null, theme: Theme): void {
    for (const key of ['x', 'y'] as const) {
      if (data?.[key].parameter !== this.shown[key]) this.window[key] = [0, 1];
      this.shown[key] = data?.[key].parameter;
    }
    if (theme !== this.theme || !samePicture(data, this.data)) this.repaint = true;
    this.data = data;
    this.theme = theme;
    this.stale = true;
  }

  /** Gives the plot the size of the body of its panel and the height of the header over it, in CSS pixels. */
  place(width: number, height: number, header: number): void {
    if (width === this.size.w && height === this.size.h && header === this.size.header) return;
    this.size = { w: width, h: height, header };
    this.stale = this.repaint = true;
  }

  get view(): PlotView {
    return { window: this.window, shown: this.shown };
  }

  /** Shows the whole of both axes. */
  reset(): void {
    this.show({ x: [0, 1], y: [0, 1] });
  }

  private show(window: PlotWindow): void {
    this.window = window;
    this.stale = this.repaint = true;
    this.host.invalidate();
  }

  private zoom(factor: number, at: [number | null, number | null], by?: [number, number]): void {
    this.show(zoomWindow(this.window, factor, at, by));
  }

  /** Makes the member nearest to a place current, when one of a layer with an input is within `reach`, and returns its layer, or null. */
  private pick([x, y]: [number, number], reach: number): PlotLayer | null {
    let best: { hits: Hits; k: number; d: number } | null = null;
    for (const hits of this.hits) {
      if (hits.layer.input === null) continue;
      const k = nearestHit(hits.px, hits.py, x, y, this.box, reach);
      if (k < 0) continue;
      const d = (hits.px[k]! - x) ** 2 + (hits.py[k]! - y) ** 2;
      if (best === null || d < best.d) best = { hits, k, d };
    }
    if (best === null) return null;
    this.host.pick(best.hits.layer.input!, best.hits.set.values![best.k]!);
    return best.hits.layer;
  }

  private listen(): void {
    const c = this.canvas;
    const place = (e: MouseEvent): [number, number] => {
      const r = c.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    /** A place on the canvas as fractions of the plot, from its left and from its bottom. */
    const fractions = ([x, y]: [number, number]): [number, number] => {
      const b = this.box;
      return [(x - b.left) / (b.right - b.left), (b.bottom - y) / (b.bottom - b.top)];
    };
    const middle = (points: [number, number][]): [number, number] =>
      [0, 1].map((k) => points.reduce((sum, p) => sum + p[k]!, 0) / points.length) as [number, number];
    const apart = (points: [number, number][]) => (points.length < 2 ? 1 : Math.hypot(points[0]![0] - points[1]![0], points[0]![1] - points[1]![1]) || 1);
    const held = new Map<number, [number, number]>();
    /** The input that a press near a member moves, with its value before the press, while the pointer is held. */
    let selecting: { input: string; value: number | null; reach: number } | null = null;
    let zooming: [number, number] | null = null;
    // the picks of one frame are made once, at the place of the last one
    let picking: [number, number] | null = null;
    const pickNow = () => {
      const last = picking;
      picking = null;
      if (last !== null && selecting !== null) this.pick(last, selecting.reach);
    };
    const pickSoon = (at: [number, number]) => {
      if (picking === null) requestAnimationFrame(pickNow);
      picking = at;
    };
    c.addEventListener('pointerdown', (e) => {
      if (e.button > 2) return;
      c.setPointerCapture(e.pointerId);
      held.set(e.pointerId, place(e));
      // the right button zooms by the drag of its pointer alone, and with another pointer the two zoom as two fingers do
      zooming = e.button === 2 && held.size === 1 ? fractions(place(e)) : null;
      if (held.size > 1) {
        // a second pointer takes the press of the first back, e.g. the second finger of a pinch, and the two then zoom the view
        if (selecting !== null && selecting.value !== null) this.host.pick(selecting.input, selecting.value);
        selecting = null;
        return;
      }
      const reach = e.pointerType === 'mouse' ? REACH.mouse : REACH.coarse;
      const layer = e.button === 0 ? this.pick(place(e), reach) : null;
      selecting = layer === null ? null : { input: layer.input!, value: layer.value, reach };
    });
    // the menu of the right button, and the scrolling that the wheel button starts, are not opened over the plot
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('mousedown', (e) => {
      if (e.button === 1) e.preventDefault();
    });
    c.addEventListener('pointermove', (e) => {
      const was = held.get(e.pointerId);
      if (was === undefined) {
        if (e.pointerType === 'mouse') this.point(place(e));
        return;
      }
      const at = place(e);
      if (selecting !== null) return pickSoon(at);
      const before = [...held.values()];
      held.set(e.pointerId, at);
      const after = [...held.values()];
      if (zooming !== null) return this.zoom(Math.exp((at[1] - was[1]) * ZOOM_DRAG), zooming);
      const [from, to] = [fractions(middle(before)), fractions(middle(after))];
      this.zoom(apart(before) / apart(after), from, [to[0] - from[0], to[1] - from[1]]);
    });
    const lifted = (e: PointerEvent) => {
      // the pick of the last move is made before the pointer is let go, so that a quick drag ends at the member under it
      if (e.type === 'pointerup') pickNow();
      held.delete(e.pointerId);
      selecting = null;
      zooming = null;
    };
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) c.addEventListener(type, lifted);
    c.addEventListener('pointerleave', () => this.point(null));
    c.addEventListener(
      'wheel',
      (e) => {
        const factor = Math.exp(e.deltaY * (e.deltaMode === 1 ? 16 : 1) * (e.ctrlKey ? 0.01 : 0.002));
        // the wheel scrolls the page where it cannot zoom out
        if (factor >= 1 && this.home.disabled) return;
        e.preventDefault();
        const at = place(e);
        const [x, y] = fractions(at);
        // over the numbers of an axis, the wheel zooms this axis alone
        this.zoom(factor, [at[0] < this.box.left ? null : x, at[1] > this.box.bottom ? null : y]);
      },
      { passive: false },
    );
    c.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const by = ({ ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 } as Record<string, number>)[e.key];
      const factor = ({ '+': 2 / 3, '=': 2 / 3, '-': 3 / 2 } as Record<string, number>)[e.key];
      if (by !== undefined) {
        const step = this.data === null ? null : steppedValue(this.data, by);
        if (step !== null) this.host.pick(step.input, step.value);
      } else if (factor !== undefined) this.zoom(factor, [0.5, 0.5]);
      else if (e.key === '0') this.reset();
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
  }

  /** Names the member under the pointer of a mouse, or none for null. */
  private point(at: [number, number] | null): void {
    let best: { at: number; k: number; d: number } | null = null;
    if (at !== null) {
      this.hits.forEach((hits, i) => {
        const k = nearestHit(hits.px, hits.py, at[0], at[1], this.box, 12);
        if (k < 0) return;
        const d = (hits.px[k]! - at[0]) ** 2 + (hits.py[k]! - at[1]) ** 2;
        if (best === null || d < best.d) best = { at: i, k, d };
      });
    }
    const hover = best as { at: number; k: number } | null;
    if (hover?.at === this.hover?.at && hover?.k === this.hover?.k) return;
    this.hover = hover === null ? null : { at: hover.at, k: hover.k };
    this.stale = true;
    this.host.invalidate();
  }

  /** Draws the plot at the pixel ratio `ratio`, when what it shows changed since the last draw. */
  draw(ratio: number): void {
    if (!this.stale && ratio === this.ratio) return;
    if (ratio !== this.ratio) this.repaint = true;
    this.stale = false;
    this.ratio = ratio;
    const c = this.canvas;
    const { w, h, header } = this.size;
    const [bw, bh] = [Math.max(1, Math.round(w * ratio)), Math.max(1, Math.round(h * ratio))];
    if (c.width !== bw || c.height !== bh) {
      c.width = bw;
      c.height = bh;
    }
    const g = c.getContext('2d');
    const [data, theme] = [this.data, this.theme];
    if (g === null) return;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, bw, bh);
    this.hits = [];
    const whole = [...this.window.x, ...this.window.y].join() === '0,1,0,1';
    if (this.home.disabled !== whole) this.home.disabled = whole;
    const box = (this.box = plotBox(w, h, header));
    if (data === null || theme === null || box.right - box.left < 8 || box.bottom - box.top < 8) return this.describe('Parameter panel');
    if (this.repaint) this.paintMembers(data, theme, box, ratio);
    this.repaint = false;
    g.drawImage(this.members, 0, 0);
    let at = 0;
    for (const layer of data.layers) for (const set of layer.sets) this.hits.push({ layer, set, ...this.places[at++]! });
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    const ink = theme.foreground;
    g.font = `12px ${theme.font ?? FONT}`;
    g.textBaseline = 'top';
    g.strokeStyle = g.fillStyle = ink;
    g.save();
    g.beginPath();
    g.rect(box.left, box.top, box.right - box.left, box.bottom - box.top);
    g.clip();
    // the crosshair of the current member of each layer with an input
    const current = this.hits.filter((hits) => hits.set.current !== null && hits.set.current < hits.px.length);
    g.globalAlpha = 0.45;
    g.lineWidth = 1;
    for (const hits of current) {
      const [x, y] = [hits.px[hits.set.current!]!, hits.py[hits.set.current!]!];
      g.beginPath();
      g.moveTo(Math.round(x) + 0.5, box.top);
      g.lineTo(Math.round(x) + 0.5, box.bottom);
      g.moveTo(box.left, Math.round(y) + 0.5);
      g.lineTo(box.right, Math.round(y) + 0.5);
      g.stroke();
    }
    g.globalAlpha = 1;
    const hover = this.hover === null ? undefined : this.hits[this.hover.at];
    if (hover !== undefined && this.hover!.k < hover.px.length) {
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(hover.px[this.hover!.k]!, hover.py[this.hover!.k]!, 5.5, 0, 2 * Math.PI);
      g.stroke();
    }
    g.restore();
    // the marker of a current member in the plot is drawn whole, hence its ring may cross the edge of the plot
    g.lineWidth = 2;
    for (const hits of current) {
      const [x, y] = [hits.px[hits.set.current!]!, hits.py[hits.set.current!]!];
      if (x < box.left || x > box.right || y < box.top || y > box.bottom) continue;
      g.beginPath();
      g.arc(x, y, 3, 0, 2 * Math.PI);
      g.fill();
      g.beginPath();
      g.arc(x, y, 8, 0, 2 * Math.PI);
      g.stroke();
    }
    if (hover !== undefined && this.hover!.k < hover.px.length) {
      // the values of the member under the pointer, on the background so that they can be read over the members. They are written at
      // the first corner of the member where they are inside the plot
      const lines = this.named(data, hover, this.hover!.k);
      const [x, y] = [hover.px[this.hover!.k]!, hover.py[this.hover!.k]!];
      const [width, height] = [Math.max(...lines.map((t) => g.measureText(t).width)) + 12, 16 * lines.length + 4];
      const corners = [
        [x + 10, y - 10 - height],
        [x - 10 - width, y - 10 - height],
        [x + 10, y + 10],
        [x - 10 - width, y + 10],
      ] as const;
      const free = ([left, top]: readonly [number, number]) => left >= box.left && left + width <= box.right && top >= box.top && top + height <= box.bottom;
      const [left, top] = corners.find(free) ?? [Math.max(box.left, box.right - width), box.top];
      g.fillStyle = `${theme.background}cc`;
      g.fillRect(left, top, width, height);
      g.fillStyle = ink;
      lines.forEach((t, i) => g.fillText(t, left + 6, top + 4 + 16 * i));
    }
    const named = current.map((hits) => ` Current member: ${this.named(data, hits, hits.set.current!).join(', ')}.`);
    this.describe(`Parameter panel, ${data.y.title} against ${data.x.title}.${named.join('')}`);
  }

  /** Paints the axes and the members of the plot into the picture that the markers are drawn over, and keeps the places of the members. */
  private paintMembers(data: PlotData, theme: Theme, box: Box, ratio: number): void {
    const c = this.members;
    const { w } = this.size;
    [c.width, c.height] = [this.canvas.width, this.canvas.height];
    const axis = (a: PlotAxis, [from, to]: [number, number]) => {
      const scale = axisScale(a.log, a.lo, a.hi);
      return {
        // the place of a value as a fraction of the plot, and the values at the two ends of the plot
        place: (v: number) => (MARGIN + (1 - 2 * MARGIN) * scale.to(v) - from) / (to - from),
        ends: [from, to].map((t) => scale.from((t - MARGIN) / (1 - 2 * MARGIN))) as [number, number],
      };
    };
    const [ax, ay] = [axis(data.x, this.window.x), axis(data.y, this.window.y)];
    const px = (v: number) => box.left + ax.place(v) * (box.right - box.left);
    const py = (v: number) => box.bottom - ay.place(v) * (box.bottom - box.top);
    // a place is affine in the value, or in its logarithm on a logarithmic axis, hence it is found from the places of two values
    const placed = (values: ArrayLike<number>, log: boolean, place: (v: number) => number) => {
      const [v0, v1] = log ? [1, 10] : [0, 1];
      const [at, by] = [place(v0), place(v1) - place(v0)];
      const out = new Float32Array(values.length);
      for (let i = 0; i < values.length; i++) out[i] = at + by * (log ? Math.log10(values[i]!) : values[i]!);
      return out;
    };
    this.places = data.layers.flatMap((layer) => layer.sets.map((set) => ({ px: placed(set.x, data.x.log, px), py: placed(set.y, data.y.log, py) })));
    const g = c.getContext('2d');
    if (g === null) return;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    const ink = theme.foreground;
    g.font = `12px ${theme.font ?? FONT}`;
    const yTicks = axisTicks(data.y.log, ...ay.ends, Math.floor((box.bottom - box.top) / 56));
    // the numbers of the horizontal axis are longer in a deep zoom, where fewer of them are written, so that they stay apart
    let xTicks: ReturnType<typeof axisTicks>;
    let wide: number[];
    for (let count = Math.floor((box.right - box.left) / 64); ; count--) {
      xTicks = axisTicks(data.x.log, ...ax.ends, count);
      wide = xTicks.values.map((v) => g.measureText(xTicks.text(v)).width);
      const gaps = xTicks.values.slice(1).map((v, k) => px(v) - px(xTicks.values[k]!) - (wide[k]! + wide[k + 1]!) / 2);
      if (count <= 2 || Math.min(...gaps) >= 12) break;
    }

    g.strokeStyle = theme.grid;
    g.fillStyle = mixHex(theme.foreground, theme.background, 0.287);
    g.lineWidth = 1;
    g.textBaseline = 'middle';
    g.textAlign = 'right';
    for (const v of yTicks.values) {
      const y = Math.round(py(v)) + 0.5;
      if (y < box.top - 1 || y > box.bottom + 1) continue;
      g.beginPath();
      g.moveTo(box.left, y);
      g.lineTo(box.right, y);
      g.stroke();
      if (!box.bare) g.fillText(yTicks.text(v), box.left - 8, y, box.left - 12);
    }
    g.textBaseline = 'top';
    g.textAlign = 'center';
    xTicks.values.forEach((v, k) => {
      const x = Math.round(px(v)) + 0.5;
      if (x < box.left - 1 || x > box.right + 1) return;
      g.beginPath();
      g.moveTo(x, box.top);
      g.lineTo(x, box.bottom);
      g.stroke();
      // a number that would cross an edge of the canvas is left out
      if (!box.bare && x - wide[k]! / 2 >= 0 && x + wide[k]! / 2 <= w) g.fillText(xTicks.text(v), x, box.bottom + 6);
    });
    g.fillStyle = ink;
    if (!box.bare) g.fillText(data.x.title, (box.left + box.right) / 2, box.bottom + 22, box.right - box.left);
    g.textAlign = 'left';
    if (!box.bare) g.fillText(data.y.title, box.left, box.top - 20, box.right - box.left);

    // a zoom moves members out of the plot, where nothing of them is drawn
    g.beginPath();
    g.rect(box.left, box.top, box.right - box.left, box.bottom - box.top);
    g.clip();
    g.lineJoin = 'round';
    g.lineWidth = 1.5;
    let at = 0;
    for (const layer of data.layers) {
      for (const set of layer.sets) {
        const { px: hx, py: hy } = this.places[at++]!;
        traceMembers(g, hx, hy, set.shade, set.order, layer.colors, layer.line, box);
      }
    }
  }

  /** The value of each axis at a member, each with the label of its parameter before it and its unit after it. */
  private named(data: PlotData, hits: Hits, k: number): string[] {
    const one = (a: PlotAxis, v: number) => `${a.label} ${formatNumber(v)}${a.unit ? ` ${a.unit}` : ''}`;
    return [one(data.x, hits.set.x[k]!), one(data.y, hits.set.y[k]!)];
  }

  private describe(label: string): void {
    if (label === this.label) return;
    this.label = label;
    this.canvas.setAttribute('aria-label', label);
  }
}
