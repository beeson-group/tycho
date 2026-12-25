import type { TypedArray } from '../container.js';
import { plotted, type ForbiddenRegion } from '../evaluate/parameters.js';
import { inputDef, inputValue, type PanelScope } from '../evaluate/resolve.js';
import type { SetCache } from '../evaluate/sets.js';
import type { ParameterPanel, Scene } from '../scene.js';
import { colormapCss } from './colormaps.js';
import { chosenColormap, colormapPosition, colorScale, colorScaleTitle, gradientCss, gradientStops, hexRgb, mixHex, themed, type Theme } from './colors.js';
import { formatFixed, type FixedFormat } from './fixed.js';
import { colorbarLabel, mergeColorbars, type Colorbar } from './overlay.js';
import { plainLabel } from './math.js';
import { FONT, paintedWidth, paintLabel } from './paint.js';
import { formatNumber } from './readouts.js';
import type { Rect } from './tiles.js';

const MARGIN = 0.04;
const DEEPEST = 1 / 2000;
const ZOOM_DRAG = Math.LN2 / 100;
const REACH = { mouse: 48, coarse: 22 } as const;
export const TAP_SLOP = { mouse: 4, coarse: 10 } as const;
const TAP_REACH = { mouse: 4, coarse: 8 } as const;
const HOVER_REACH = 12;
const DOT = { whole: 1, zoomed: 3, zoom: 4 } as const;
const RING = { radius: 4, width: 1.25 } as const;
const CURSOR_STEP = 10;
const FORBIDDEN_OPACITY = 0.12;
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
  if (f === undefined)
    formats.set(key, (f = new Intl.NumberFormat('en-US', { minimumFractionDigits: least, maximumFractionDigits: most, useGrouping: false })));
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

function partWithin(lo: number, hi: number): [number, number] {
  const [from, to] = [Math.min(Math.max(lo, 0), 1), Math.min(Math.max(hi, 0), 1)];
  const width = Math.max(to - from, DEEPEST);
  const start = Math.min(from, 1 - width);
  return [start, start + width];
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  bare: boolean;
}

export function plotBox(width: number, height: number, header: number, inset = 0, end = width): Box {
  const box = { left: inset + 80, top: header + 12, right: end - 16, bottom: height - 40, bare: false };
  if (box.right - box.left >= 80 && box.bottom - box.top >= 40) return box;
  return { left: inset + 8, top: header + 8, right: end - 8, bottom: height - 8, bare: true };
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

const MOST_PIXELS_PER_STAMP = 100;

export function traceMembers(
  g: Tracer,
  px: ArrayLike<number>,
  py: ArrayLike<number>,
  shade: Uint8Array | null,
  order: Uint32Array | null,
  colors: readonly string[],
  line: boolean,
  box: Box,
  size = 3,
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
  if (size === 0) return;
  color = -1;
  for (let i = 0; i < n; i++) {
    const k = order === null ? i : order[i]!;
    const [x, y] = [px[k]!, py[k]!];
    if (x < left || x > right || y < top || y > bottom) continue;
    const s = shade === null ? 0 : shade[k]!;
    if (s !== color) g.fillStyle = colors[(color = s)]!;
    g.fillRect(x - size / 2, y - size / 2, size, size);
  }
}

export function stampMembers(
  picture: Pick<ImageData, 'data' | 'width' | 'height'>,
  px: ArrayLike<number>,
  py: ArrayLike<number>,
  shade: Uint8Array | null,
  order: Uint32Array | null,
  colors: readonly string[],
  [left, top]: readonly [number, number],
  ratio: number,
  size = 3,
): void {
  const { data, width, height } = picture;
  const pixels = new Uint32Array(data.buffer);
  const inks = new Uint32Array(Uint8ClampedArray.from(colors.flatMap((c) => [...hexRgb(c), 1].map((v) => 255 * v))).buffer);
  const side = Math.max(1, Math.round(size * ratio));
  for (let i = 0; i < px.length; i++) {
    const k = order === null ? i : order[i]!;
    const x = Math.round((px[k]! - size / 2) * ratio) - left;
    const y = Math.round((py[k]! - size / 2) * ratio) - top;
    if (!(x > -side && x < width && y > -side && y < height)) continue;
    const ink = inks[shade === null ? 0 : shade[k]!]!;
    const [from, to, last] = [Math.max(x, 0), Math.min(x + side, width), Math.min(y + side, height)];
    for (let row = Math.max(y, 0); row < last; row++) for (let at = row * width + from; at < row * width + to; at++) pixels[at] = ink;
  }
}

type Outline = Pick<CanvasRenderingContext2D, 'moveTo' | 'lineTo' | 'closePath'>;

export function clippedCurve(px: readonly number[], py: readonly number[], top: number, bottom: number): [number, number][] {
  const inside = (y: number) => Math.min(Math.max(y, top), bottom);
  const out: [number, number][] = [[px[0]!, inside(py[0]!)]];
  for (let i = 1; i < px.length; i++) {
    const [x0, y0, x1, y1] = [px[i - 1]!, py[i - 1]!, px[i]!, py[i]!];
    if (Number.isFinite(y0) && Number.isFinite(y1)) {
      const edges = [top, bottom].filter((edge) => (y0 - edge) * (y1 - edge) < 0);
      if (y1 < y0) edges.reverse();
      for (const edge of edges) out.push([x0 + ((edge - y0) / (y1 - y0)) * (x1 - x0), edge]);
    } else {
      const edge = inside(Number.isFinite(y0) ? y1 : y0);
      out.push([x0, edge], [x1, edge]);
    }
    out.push([x1, inside(y1)]);
  }
  return out;
}

export function traceReachable(g: Outline, region: ForbiddenRegion, px: (v: number) => number, py: (v: number) => number, box: Box): void {
  const { x, lower, upper } = region;
  const [left, right, top, bottom] = [box.left - 2, box.right + 2, box.top - 2, box.bottom + 2];
  const close = (from: number, to: number) => {
    if (to - from < 2) return;
    const at = Array.from({ length: to - from }, (_, k) => px(x[from + k]!));
    const curve = (values: TypedArray) =>
      clippedCurve(
        at,
        at.map((_, k) => py(values[from + k]!)),
        top,
        bottom,
      );
    [...curve(upper), ...curve(lower).reverse()].forEach(([a, b], k) => (k === 0 ? g.moveTo(a, b) : g.lineTo(a, b)));
    g.closePath();
  };
  let first = 0;
  while (first + 1 < x.length && px(x[first + 1]!) <= left) first++;
  let from = first;
  for (let i = first; i <= x.length; i++) {
    const known = i < x.length && !Number.isNaN(lower[i]!) && !Number.isNaN(upper[i]!);
    const past = i > first && i <= x.length - 1 && px(x[i]!) >= right;
    if (known && !past) continue;
    close(from, known ? i + 1 : i);
    if (past) return;
    from = i + 1;
  }
}

function ring(g: CanvasRenderingContext2D, x: number, y: number, radius: number): void {
  g.beginPath();
  g.arc(x, y, radius, 0, 2 * Math.PI);
  g.stroke();
}

function traceRings(g: CanvasRenderingContext2D, { px, py }: Places, shade: Uint8Array | null, colors: readonly string[], box: Box): void {
  g.lineWidth = RING.width;
  for (let k = 0; k < px.length; k++) {
    const [x, y] = [px[k]!, py[k]!];
    if (!(x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)) continue;
    g.strokeStyle = colors[shade === null ? 0 : shade[k]!]!;
    ring(g, x, y, RING.radius);
  }
}

export function dotSize({ x, y }: PlotWindow): number {
  const zoom = 1 / Math.sqrt((x[1] - x[0]) * (y[1] - y[0]));
  return Math.min(DOT.whole * (DOT.zoomed / DOT.whole) ** (Math.log(zoom) / Math.log(DOT.zoom)), DOT.zoomed);
}

export interface PlotAxis {
  parameter: string;
  label: string;
  unit: string | undefined;
  title: string;
  log: boolean;
  lo: number;
  hi: number;
  margin: number;
}

function axisPlaces(a: PlotAxis, [from, to]: [number, number]): { place(v: number): number; value(f: number): number } {
  const scale = axisScale(a.log, a.lo, a.hi);
  const inner = 1 - 2 * a.margin;
  return {
    place: (v) => (a.margin + inner * scale.to(v) - from) / (to - from),
    value: (f) => scale.from((from + f * (to - from) - a.margin) / inner),
  };
}

export function cursorFormat(a: PlotAxis): FixedFormat {
  if (a.log) return { digits: 5, signed: false };
  const largest = Math.max(Math.abs(a.lo), Math.abs(a.hi), 1);
  const span = a.hi > a.lo ? a.hi - a.lo : largest;
  return { decimals: Math.min(Math.max(4 - Math.floor(Math.log10(span)), 0), 12), integers: Math.floor(Math.log10(largest)) + 1, signed: a.lo < 0 };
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
  marker: 'square' | 'ring' | 'dot';
  colors: string[];
  sets: PlotSet[];
}

export interface PlotData {
  x: PlotAxis;
  y: PlotAxis;
  forbidden: ForbiddenRegion | null;
  layers: PlotLayer[];
  colorbars: Colorbar[];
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
    const { label, unit } = parameterNames(scope.scene, a.parameter, first);
    const named = { parameter: a.parameter, label, unit, title: colorbarLabel(label, unit), log: a.log };
    if (a.range !== undefined) return { ...named, lo: a.range[0], hi: a.range[1], margin: 0 };
    let [lo, hi] = [Infinity, -Infinity];
    for (const l of p.layers) {
      for (const s of l.sets) {
        const [a, b] = extentOf(s[key]);
        [lo, hi] = [Math.min(lo, a), Math.max(hi, b)];
      }
    }
    if (!(lo <= hi)) [lo, hi] = a.log ? [1, 10] : [0, 1];
    return { ...named, lo, hi, margin: MARGIN };
  };
  const choice = (input: string) => {
    const v = inputValue(scope, input);
    return typeof v === 'string' ? v : undefined;
  };
  const colorbars: Colorbar[] = [];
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
    if (mapped !== null && l.layer.colorbar === true) {
      for (const s of l.sets) {
        const scale = colorScale(mapped, s.set, choice);
        const [lo, hi] = scale.range;
        if (!(lo <= hi)) continue;
        const marker = s.current === null || hi === lo ? null : colormapPosition(scale.values[s.current]!, scale.range);
        colorbars.push({ label: colorScaleTitle(s.set.def, scale), gradient: gradientCss(scale), stops: gradientStops(scale), lo, hi, marker, band: null });
      }
    }
    const value = input === null ? null : inputValue(scope, input);
    return {
      input,
      value: typeof value === 'number' ? value : null,
      line: l.layer.line ?? true,
      marker: l.layer.marker?.shape ?? 'square',
      colors,
      sets: l.sets.map((s): PlotSet => {
        const shaded = mapped === null ? null : shadesOf(s.set.parameter(mapped.parameter, 'panel'), mapped.range);
        const values = parameter === null ? null : s.set.parameter(parameter);
        return { id: s.set.id, x: s.x, y: s.y, current: s.current, shade: shaded?.shade ?? null, order: shaded?.order ?? null, values };
      }),
    };
  });
  return { x: axis('x'), y: axis('y'), forbidden: p.forbidden, layers, colorbars: mergeColorbars(colorbars) };
}

export function samePicture(a: PlotData | null, b: PlotData | null): boolean {
  if (a === null || b === null) return false;
  const array = (u: ArrayLike<number> | null, v: ArrayLike<number> | null): boolean => {
    if (u === v) return true;
    if (u === null || v === null || u.length !== v.length) return false;
    for (let k = 0; k < u.length; k++) if (u[k] !== v[k]) return false;
    return true;
  };
  const axis = (u: PlotAxis, v: PlotAxis) =>
    u.parameter === v.parameter && u.title === v.title && u.log === v.log && u.lo === v.lo && u.hi === v.hi && u.margin === v.margin;
  const region = (u: ForbiddenRegion | null, v: ForbiddenRegion | null) =>
    u === v || (u !== null && v !== null && array(u.x, v.x) && array(u.lower, v.lower) && array(u.upper, v.upper));
  const set = (u: PlotSet, v: PlotSet) => array(u.x, v.x) && array(u.y, v.y) && array(u.shade, v.shade);
  const layer = (u: PlotLayer, v: PlotLayer) =>
    u.line === v.line &&
    u.marker === v.marker &&
    (u.colors === v.colors || u.colors.join() === v.colors.join()) &&
    u.sets.length === v.sets.length &&
    u.sets.every((s, k) => set(s, v.sets[k]!));
  return (
    axis(a.x, b.x) &&
    axis(a.y, b.y) &&
    region(a.forbidden, b.forbidden) &&
    a.layers.length === b.layers.length &&
    a.layers.every((l, k) => layer(l, b.layers[k]!))
  );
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

/** The detail of the event `tycho-tap`, sent when a parameter panel is tapped at a place without a member of a layer with an input. */
export interface TapDetail {
  /** The key of the panel in `state.panels`. */
  panel: string;
  /** The value of the parameter of the horizontal axis at this place, in its unit. */
  x: number;
  /** The value of the parameter of the vertical axis at this place, in its unit. */
  y: number;
  /** The member displayed at this place, or null for an empty place. `member` counts the trajectories of the set `set` from 0. */
  hit: { set: string; member: number } | null;
}

export interface ShownPlane {
  view: { x0: number; x1: number; y0: number; y1: number };
  rect: Rect;
}

export interface PlotHost {
  pick(input: string, value: number): void;
  tap(x: number, y: number, hit: TapDetail['hit']): void;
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
  private size = { w: 0, h: 0, header: 0, inset: 0, end: 0, foot: 0 };
  private box: Box = plotBox(0, 0, 0);
  private hits: Hits[] = [];
  private readonly members = document.createElement('canvas');
  private readonly stamps = document.createElement('canvas');
  private picture = new ImageData(1, 1);
  private places: Places[] = [];
  private repaint = true;
  private mouse: [number, number] | null = null;
  private hover: { at: number; k: number } | null = null;
  private cursor: [number, number] | null = null;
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

  place(width: number, height: number, header: number, inset = 0, end = width, foot = 0): void {
    const s = this.size;
    const next = { w: width, h: height, header, inset, end, foot };
    if (Object.entries(next).every(([key, value]) => s[key as keyof typeof s] === value)) return;
    this.size = next;
    this.stale = this.repaint = true;
  }

  get view(): PlotView {
    return { window: this.window, shown: this.shown };
  }

  plane(left: number, top: number): ShownPlane | null {
    const { data, box, ratio } = this;
    const [w, h] = [box.right - box.left, box.bottom - box.top];
    if (data === null || ratio === 0 || w < 8 || h < 8) return null;
    const [x, y] = [axisPlaces(data.x, this.window.x), axisPlaces(data.y, this.window.y)];
    return { view: { x0: x.value(0), x1: x.value(1), y0: y.value(0), y1: y.value(1) }, rect: { x: left + box.left, y: top + box.top, w, h } };
  }

  reset(): void {
    this.show({ x: [0, 1], y: [0, 1] });
  }

  showPart({ x0, x1, y0, y1 }: ShownPlane['view']): boolean {
    if (this.data === null) return false;
    const part = (a: PlotAxis, lo: number, hi: number): [number, number] => {
      const { place } = axisPlaces(a, [0, 1]);
      return partWithin(place(lo), place(hi));
    };
    this.show({ x: part(this.data.x, x0, x1), y: part(this.data.y, y0, y1) });
    return true;
  }

  zoomBox(left: number, top: number, right: number, bottom: number): boolean {
    const b = this.box;
    if (right - left < 1 || bottom - top < 1 || b.right <= b.left || b.bottom <= b.top) return false;
    const clamp = (f: number) => Math.min(Math.max(f, 0), 1);
    const span = ([a, z]: [number, number], f0: number, f1: number) => partWithin(a + clamp(f0) * (z - a), a + clamp(f1) * (z - a));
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

  private nearest([x, y]: [number, number], reach: number, among: (layer: PlotLayer) => boolean = () => true): { at: number; k: number } | null {
    let best: { at: number; k: number; d: number } | null = null;
    for (const [at, hits] of this.hits.entries()) {
      if (!among(hits.layer)) continue;
      const k = nearestHit(hits.px, hits.py, x, y, this.box, reach);
      if (k < 0) continue;
      const d = (hits.px[k]! - x) ** 2 + (hits.py[k]! - y) ** 2;
      if (best === null || d < best.d) best = { at, k, d };
    }
    return best === null ? null : { at: best.at, k: best.k };
  }

  private pick(place: [number, number], reach: number): PlotLayer | null {
    const found = this.nearest(place, reach, (layer) => layer.input !== null);
    if (found === null) return null;
    const best = { hits: this.hits[found.at]!, k: found.k };
    this.host.pick(best.hits.layer.input!, best.hits.set.values![best.k]!);
    return best.hits.layer;
  }

  private valuesAt([fx, fy]: [number, number]): [number, number] | null {
    if (this.data === null || !(fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1)) return null;
    return [axisPlaces(this.data.x, this.window.x).value(fx), axisPlaces(this.data.y, this.window.y).value(fy)];
  }

  private tap(at: [number, number], reach: number): void {
    const values = this.valuesAt(at);
    if (values === null) return;
    const b = this.box;
    const near = this.nearest([b.left + at[0] * (b.right - b.left), b.bottom - at[1] * (b.bottom - b.top)], reach);
    this.host.tap(...values, near === null ? null : { set: this.hits[near.at]!.set.id, member: near.k });
  }

  private moveCursor(to: [number, number] | null): void {
    if (to === this.cursor) return;
    this.cursor = to === null ? null : [Math.min(Math.max(to[0], 0), 1), Math.min(Math.max(to[1], 0), 1)];
    this.stale = true;
    this.host.invalidate();
  }

  get tapsOnly(): boolean {
    return this.data !== null && this.data.layers.every((l) => l.input === null);
  }

  private cursorKey(e: KeyboardEvent): boolean {
    if (!this.tapsOnly) return false;
    const by = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowDown: [0, -1], ArrowUp: [0, 1] } as Record<string, [number, number]>)[e.key];
    if (by === undefined && e.key !== 'Enter') return false;
    const { box, cursor } = this;
    const step = e.shiftKey ? 1 : CURSOR_STEP;
    if (cursor === null) this.moveCursor([0.5, 0.5]);
    else if (by === undefined) this.tap(cursor, TAP_REACH.mouse);
    else this.moveCursor([cursor[0] + (by[0] * step) / (box.right - box.left), cursor[1] + (by[1] * step) / (box.bottom - box.top)]);
    return true;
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
    let tapping: { from: [number, number]; how: 'mouse' | 'coarse' } | null = null;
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
      this.moveCursor(null);
      tapping = null;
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
      if (layer === null && e.button === 0) tapping = { from: place(e), how: e.pointerType === 'mouse' ? 'mouse' : 'coarse' };
    });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('mousedown', (e) => {
      if (e.button === 1) e.preventDefault();
    });
    c.addEventListener('pointermove', (e) => {
      const was = held.get(e.pointerId);
      const at = place(e);
      if (was === undefined) {
        if (e.pointerType === 'mouse') this.point(at);
        return;
      }
      if (tapping !== null && apart([tapping.from, at]) > TAP_SLOP[tapping.how]) tapping = null;
      if (selecting !== null) return pickSoon(at);
      if (e.pointerType === 'mouse') this.mouse = at;
      const before = [...held.values()];
      held.set(e.pointerId, at);
      const after = [...held.values()];
      if (zooming !== null) return this.zoom(Math.exp((at[1] - was[1]) * ZOOM_DRAG), zooming);
      const [from, to] = [fractions(middle(before)), fractions(middle(after))];
      this.zoom(apart(before) / apart(after), from, [to[0] - from[0], to[1] - from[1]]);
    });
    const lifted = (e: PointerEvent) => {
      if (e.type === 'pointerup') pickNow();
      if (e.type === 'pointerup' && e.pointerType === 'mouse') this.point(place(e));
      if (e.type === 'pointerup' && tapping !== null) this.tap(fractions(place(e)), TAP_REACH[tapping.how]);
      tapping = null;
      held.delete(e.pointerId);
      selecting = null;
      zooming = null;
    };
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) c.addEventListener(type, lifted);
    c.addEventListener('pointerleave', () => this.point(null));
    c.addEventListener('blur', () => this.moveCursor(null));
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
      if (this.cursorKey(e)) {
      } else if (by !== undefined) {
        const step = this.data === null ? null : steppedValue(this.data, by);
        if (step !== null) this.host.pick(step.input, step.value);
      } else if (factor !== undefined) this.zoom(factor, this.cursor ?? [0.5, 0.5]);
      else if (e.key === '0') this.reset();
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
  }

  private hovered(): { at: number; k: number } | null {
    return this.mouse === null ? null : this.nearest(this.mouse, this.tapsOnly ? TAP_REACH.mouse : HOVER_REACH);
  }

  private point(at: [number, number] | null): void {
    this.mouse = at;
    const hover = this.hovered();
    if (hover?.at === this.hover?.at && hover?.k === this.hover?.k) return;
    this.stale = true;
    this.host.invalidate();
  }

  draw(ratio: number): void {
    if (!this.stale && ratio === this.ratio) return;
    if (ratio !== this.ratio) this.repaint = true;
    this.stale = false;
    this.ratio = ratio;
    const c = this.canvas;
    const { w, h, header, inset, end, foot } = this.size;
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
    this.hover = null;
    const whole = [...this.window.x, ...this.window.y].join() === '0,1,0,1';
    if (this.home.disabled !== whole) this.home.disabled = whole;
    const box = (this.box = plotBox(w, h - foot, header, inset, end));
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
    this.hover = this.hovered();
    const hover = this.hover === null ? undefined : this.hits[this.hover.at];
    if (hover !== undefined) {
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
      ring(g, x, y, 8);
    }
    const note = (lines: string[], x: number, y: number) => {
      const [width, height] = [Math.max(...lines.map((t) => paintedWidth(g, t, { font: theme.font ?? FONT }))) + 12, 16 * lines.length + 4];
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
      lines.forEach((t, i) => paintLabel(g, t, left + 6, top + 4 + 16 * i, { font: theme.font ?? FONT, baseline: 'top' }));
    };
    if (hover !== undefined) {
      note(this.namedMember(data, hover, this.hover!.k), hover.px[this.hover!.k]!, hover.py[this.hover!.k]!);
    }
    const under = this.cursor === null ? null : this.valuesAt(this.cursor);
    if (under !== null) {
      const [x, y] = [box.left + this.cursor![0] * (box.right - box.left), box.bottom - this.cursor![1] * (box.bottom - box.top)];
      g.beginPath();
      g.moveTo(x - 8, y);
      g.lineTo(x + 8, y);
      g.moveTo(x, y - 8);
      g.lineTo(x, y + 8);
      g.stroke();
      note(this.namedCursor(data, under), x, y);
    }
    const named = current.map((hits) => ` Current member: ${this.namedMember(data, hits, hits.set.current!).join(', ')}.`);
    if (under !== null) named.push(` Cursor: ${this.namedCursor(data, under).join(', ')}.`);
    this.describe(plainLabel(`Parameter panel, ${data.y.title} against ${data.x.title}.${named.join('')}`));
  }

  private paintMembers(data: PlotData, theme: Theme, box: Box, ratio: number): void {
    const c = this.members;
    const { w } = this.size;
    [c.width, c.height] = [this.canvas.width, this.canvas.height];
    const [ax, ay] = [axisPlaces(data.x, this.window.x), axisPlaces(data.y, this.window.y)];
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
    const yTicks = axisTicks(data.y.log, ay.value(0), ay.value(1), Math.floor((box.bottom - box.top) / 56));
    let xTicks: ReturnType<typeof axisTicks>;
    let wide: number[];
    for (let count = Math.floor((box.right - box.left) / 64); ; count--) {
      xTicks = axisTicks(data.x.log, ax.value(0), ax.value(1), count);
      wide = xTicks.values.map((v) => g.measureText(xTicks.text(v)).width);
      const gaps = xTicks.values.slice(1).map((v, k) => px(v) - px(xTicks.values[k]!) - (wide[k]! + wide[k + 1]!) / 2);
      if (count <= 2 || Math.min(...gaps) >= 12) break;
    }

    if (data.forbidden !== null) {
      const height = data.y.log ? (v: number) => py(Math.max(v, 0)) : py;
      g.save();
      g.beginPath();
      g.rect(box.left, box.top, box.right - box.left, box.bottom - box.top);
      g.clip();
      traceReachable(g, data.forbidden, px, height, box);
      g.fillStyle = ink;
      g.globalAlpha = FORBIDDEN_OPACITY;
      g.fill('evenodd');
      g.restore();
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
    if (!box.bare) {
      const title = { font: theme.font ?? FONT, align: 'center' } as const;
      paintLabel(g, data.x.title, (box.left + box.right) / 2, box.bottom + 22, { ...title, baseline: 'top', maxWidth: box.right - box.left });
      g.save();
      g.translate(box.left - 70, (box.top + box.bottom) / 2);
      g.rotate(-Math.PI / 2);
      paintLabel(g, data.y.title, 0, 0, { ...title, baseline: 'middle', maxWidth: box.bottom - box.top });
      g.restore();
    }

    g.beginPath();
    g.rect(box.left, box.top, box.right - box.left, box.bottom - box.top);
    g.clip();
    g.lineJoin = 'round';
    const fewest = ratio < 2 ? ((box.right - box.left) * (box.bottom - box.top) * ratio ** 2) / MOST_PIXELS_PER_STAMP : Infinity;
    const dot = dotSize(this.window);
    let at = 0;
    for (const layer of data.layers) {
      const size = { square: 3, ring: 0, dot }[layer.marker];
      for (const set of layer.sets) {
        const places = this.places[at++]!;
        g.lineWidth = 1.5;
        if (!layer.line && layer.marker !== 'ring' && set.x.length > fewest) this.stamp(g, places, set, layer.colors, box, ratio, size);
        else traceMembers(g, places.px, places.py, set.shade, set.order, layer.colors, layer.line, box, size);
        if (layer.marker === 'ring') traceRings(g, places, set.shade, layer.colors, box);
      }
    }
  }

  private stamp(g: CanvasRenderingContext2D, { px, py }: Places, set: PlotSet, colors: readonly string[], box: Box, ratio: number, size: number): void {
    const [left, top] = [Math.floor(box.left * ratio), Math.floor(box.top * ratio)];
    const [width, height] = [Math.ceil(box.right * ratio) - left, Math.ceil(box.bottom * ratio) - top];
    if (this.picture.width === width && this.picture.height === height) this.picture.data.fill(0);
    else {
      this.picture = new ImageData(width, height);
      [this.stamps.width, this.stamps.height] = [width, height];
    }
    const inks = colors.map((c) => ((g.fillStyle = c), g.fillStyle));
    stampMembers(this.picture, px, py, set.shade, set.order, inks, [left, top], ratio, size);
    this.stamps.getContext('2d')?.putImageData(this.picture, 0, 0);
    g.save();
    g.resetTransform();
    g.drawImage(this.stamps, left, top);
    g.restore();
  }

  private named(data: PlotData, x: string, y: string): string[] {
    const one = (a: PlotAxis, v: string) => `${a.label} ${v}${a.unit ? ` ${a.unit}` : ''}`;
    return [one(data.x, x), one(data.y, y)];
  }

  private namedMember(data: PlotData, hits: Hits, k: number): string[] {
    return this.named(data, formatNumber(hits.set.x[k]!), formatNumber(hits.set.y[k]!));
  }

  private namedCursor(data: PlotData, [x, y]: [number, number]): string[] {
    return this.named(data, formatFixed(x, cursorFormat(data.x)), formatFixed(y, cursorFormat(data.y)));
  }

  private describe(label: string): void {
    if (label === this.label) return;
    this.label = label;
    this.canvas.setAttribute('aria-label', label);
  }
}
