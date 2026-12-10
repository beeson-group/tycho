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

const MARGIN = 0.04;
const DEEPEST = 1 / 2000;
const ZOOM_DRAG = Math.LN2 / 100;
const REACH = { mouse: 48, coarse: 22 } as const;
const SHADES = 64;
const INDEX = '@index';

export interface Scale {
  to(v: number): number;
  from(t: number): number;
}

export function axisScale(log: boolean, lo: number, hi: number): Scale {
  const f = log ? Math.log10 : (v: number) => v;
  const inverse = log ? (v: number) => 10 ** v : (v: number) => v;
  const [a, b] = [f(lo), f(hi)];
  const width = b > a ? b - a : Math.abs(a) || 1;
  const start = b > a ? a : a - width / 2;
  return { to: (v) => (f(v) - start) / width, from: (t) => inverse(start + t * width) };
}

export function axisTicks(log: boolean, lo: number, hi: number, count: number): { values: number[]; text: (v: number) => string } {
  const minus = (s: string) => s.replace(/-/g, '−');
  if (log) {
    const all: number[] = [];
    for (let e = Math.ceil(Math.log10(lo) - 1e-9); e <= Math.log10(hi) + 1e-9; e++) all.push(e);
    if (all.length > 1) {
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
  let step = power;
  let values: number[] = [];
  const most = 10 * Math.max(count, 2) + 2;
  for (const m of [10, 5, 2, 1].slice(raw / power >= 5 ? 0 : raw / power >= 2 ? 1 : 2)) {
    step = m * power;
    values = [];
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

function decimalFormat(least: number, most: number): Intl.NumberFormat {
  const key = `${least} ${most}`;
  let f = formats.get(key);
  if (f === undefined) formats.set(key, (f = new Intl.NumberFormat('en-US', { minimumFractionDigits: least, maximumFractionDigits: most })));
  return f;
}
const formats = new Map<string, Intl.NumberFormat>();

export interface PlotWindow {
  x: [number, number];
  y: [number, number];
}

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
  bare: boolean;
}

export function plotBox(width: number, height: number, header: number, inset = 0): Box {
  const box = { left: inset + 64, top: header + 28, right: width - 16, bottom: height - 40, bare: false };
  if (box.right - box.left >= 80 && box.bottom - box.top >= 40) return box;
  return { left: inset + 8, top: header + 8, right: width - 8, bottom: height - 8, bare: true };
}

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
  title: string;
  log: boolean;
  lo: number;
  hi: number;
}

export interface PlotSet {
  id: string;
  x: TypedArray;
  y: TypedArray;
  current: number | null;
  shade: Uint8Array | null;
  order: Uint32Array | null;
  values: TypedArray | null;
}

export interface PlotLayer {
  input: string | null;
  value: number | null;
  line: boolean;
  colors: string[];
  sets: PlotSet[];
}

export interface PlotData {
  x: PlotAxis;
  y: PlotAxis;
  layers: PlotLayer[];
}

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

export function parameterTitle(scene: Scene, name: string, set?: string): string {
  const { label, unit } = parameterNames(scene, name, set);
  return colorbarLabel(label, unit);
}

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

export interface PlotView {
  window: PlotWindow;
  shown: { x?: string; y?: string };
}

export interface PlotHost {
  pick(input: string, value: number): void;
  invalidate(): void;
}

interface Hits extends Places {
  layer: PlotLayer;
  set: PlotSet;
}

interface Places {
  px: Float32Array;
  py: Float32Array;
}

export class ParameterPlot {
  readonly canvas = document.createElement('canvas');
  private data: PlotData | null = null;
  private theme: Theme | null = null;
  private window: PlotWindow = { x: [0, 1], y: [0, 1] };
  private shown: PlotView['shown'] = {};
  private size = { w: 0, h: 0, header: 0, inset: 0 };
  private box: Box = plotBox(0, 0, 0);
  private hits: Hits[] = [];
  private readonly members = document.createElement('canvas');
  private places: Places[] = [];
  private repaint = true;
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

  place(width: number, height: number, header: number, inset = 0): void {
    const s = this.size;
    if (width === s.w && height === s.h && header === s.header && inset === s.inset) return;
    this.size = { w: width, h: height, header, inset };
    this.stale = this.repaint = true;
  }

  get view(): PlotView {
    return { window: this.window, shown: this.shown };
  }

  reset(): void {
    this.show({ x: [0, 1], y: [0, 1] });
  }

  zoomBox(left: number, top: number, right: number, bottom: number): boolean {
    const b = this.box;
    if (right - left < 1 || bottom - top < 1 || b.right <= b.left || b.bottom <= b.top) return false;
    const clamp = (f: number) => Math.min(Math.max(f, 0), 1);
    const span = ([a, z]: [number, number], f0: number, f1: number): [number, number] => {
      const [u, w] = [clamp(f0), clamp(f1)];
      const width = Math.max((w - u) * (z - a), DEEPEST);
      const from = Math.min(Math.max(a + u * (z - a), 0), 1 - width);
      return [from, from + width];
    };
    const fx = (px: number) => (px - b.left) / (b.right - b.left);
    const fy = (py: number) => (b.bottom - py) / (b.bottom - b.top);
    this.show({ x: span(this.window.x, fx(left), fx(right)), y: span(this.window.y, fy(bottom), fy(top)) });
    return true;
  }

  private show(window: PlotWindow): void {
    this.window = window;
    this.stale = this.repaint = true;
    this.host.invalidate();
  }

  private zoom(factor: number, at: [number | null, number | null], by?: [number, number]): void {
    this.show(zoomWindow(this.window, factor, at, by));
  }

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
    const fractions = ([x, y]: [number, number]): [number, number] => {
      const b = this.box;
      return [(x - b.left) / (b.right - b.left), (b.bottom - y) / (b.bottom - b.top)];
    };
    const middle = (points: [number, number][]): [number, number] =>
      [0, 1].map((k) => points.reduce((sum, p) => sum + p[k]!, 0) / points.length) as [number, number];
    const apart = (points: [number, number][]) => (points.length < 2 ? 1 : Math.hypot(points[0]![0] - points[1]![0], points[0]![1] - points[1]![1]) || 1);
    const held = new Map<number, [number, number]>();
    let selecting: { input: string; value: number | null; reach: number } | null = null;
    let zooming: [number, number] | null = null;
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
      zooming = e.button === 2 && held.size === 1 ? fractions(place(e)) : null;
      if (held.size > 1) {
        if (selecting !== null && selecting.value !== null) this.host.pick(selecting.input, selecting.value);
        selecting = null;
        return;
      }
      const reach = e.pointerType === 'mouse' ? REACH.mouse : REACH.coarse;
      const layer = e.button === 0 ? this.pick(place(e), reach) : null;
      selecting = layer === null ? null : { input: layer.input!, value: layer.value, reach };
    });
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
        if (factor >= 1 && this.home.disabled) return;
        e.preventDefault();
        const at = place(e);
        const [x, y] = fractions(at);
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

  draw(ratio: number): void {
    if (!this.stale && ratio === this.ratio) return;
    if (ratio !== this.ratio) this.repaint = true;
    this.stale = false;
    this.ratio = ratio;
    const c = this.canvas;
    const { w, h, header, inset } = this.size;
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
    const box = (this.box = plotBox(w, h, header, inset));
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

  private paintMembers(data: PlotData, theme: Theme, box: Box, ratio: number): void {
    const c = this.members;
    const { w } = this.size;
    [c.width, c.height] = [this.canvas.width, this.canvas.height];
    const axis = (a: PlotAxis, [from, to]: [number, number]) => {
      const scale = axisScale(a.log, a.lo, a.hi);
      return {
        place: (v: number) => (MARGIN + (1 - 2 * MARGIN) * scale.to(v) - from) / (to - from),
        ends: [from, to].map((t) => scale.from((t - MARGIN) / (1 - 2 * MARGIN))) as [number, number],
      };
    };
    const [ax, ay] = [axis(data.x, this.window.x), axis(data.y, this.window.y)];
    const px = (v: number) => box.left + ax.place(v) * (box.right - box.left);
    const py = (v: number) => box.bottom - ay.place(v) * (box.bottom - box.top);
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
      if (!box.bare && x - wide[k]! / 2 >= 0 && x + wide[k]! / 2 <= w) g.fillText(xTicks.text(v), x, box.bottom + 6);
    });
    g.fillStyle = ink;
    if (!box.bare) g.fillText(data.x.title, (box.left + box.right) / 2, box.bottom + 22, box.right - box.left);
    g.textAlign = 'left';
    if (!box.bare) g.fillText(data.y.title, box.left, box.top - 20, box.right - box.left);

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
