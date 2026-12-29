import { formatDate } from '../calendar.js';
import { fail } from '../errors.js';
import { resolveNumber, resolvePoints2d } from '../evaluate/layers.js';
import { referenceMember, oneSet, querySets, inputDef, inputValue, type PanelScope } from '../evaluate/resolve.js';
import type { SetCache } from '../evaluate/sets.js';
import { isParameterPanel, type CalendarDate, type Control, type Panel, type Scene, type SetQuery, type State, type TextPart } from '../scene.js';
import { clockValue, timeAt, keyframesValue, type Keyframe } from '../evaluate/timeline.js';
import { channelAtReading, type GeometryCache } from './geometry.js';
import { colorScaleTitle } from './colors.js';
import { plainLabel } from './math.js';

const MINUS = '−';
export const POLE_BOUNDS: [[number, number], [number, number]] = [
  [-3, 2],
  [-3.5, 3.5],
];

type Part = TextPart;

/**
 * A number for a readout. With `digits`, it is written to `digits` significant digits with trailing
 * zeros kept. Otherwise an integer is written as it is, and any other number to six significant
 * digits with trailing zeros dropped. An exponent is written as `e` and the exponent, and a minus sign as U+2212.
 *
 * @deprecated The width of its text changes with the value. A readout, a value box, or a cell of a table is written with
 * {@link formatFixed} instead.
 */
export function formatNumber(x: number, digits?: number, decimals?: number, grouping = false): string {
  if (!Number.isFinite(x)) return Number.isNaN(x) ? 'NaN' : x > 0 ? '∞' : `${MINUS}∞`;
  if (Object.is(x, -0)) x = 0;
  let s: string;
  if (decimals !== undefined) {
    s = x.toFixed(decimals);
    if (/^-0(\.0*)?$/.test(s)) s = s.slice(1);
  } else if (digits !== undefined) s = x.toPrecision(digits);
  else if (Number.isInteger(x) && Math.abs(x) < 1e21) s = String(x);
  else {
    s = x.toPrecision(6);
    const [mantissa, exponent] = s.split('e') as [string, string | undefined];
    const trimmed = mantissa.includes('.') ? mantissa.replace(/0+$/, '').replace(/\.$/, '') : mantissa;
    s = exponent === undefined ? trimmed : `${trimmed}e${exponent}`;
  }
  if (grouping && !s.includes('e')) s = s.replace(/^(-?)(\d+)/, (_, sign: string, whole: string) => sign + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
  return s.replace('e+', 'e').replace(/-/g, MINUS);
}

interface NumberFormat {
  date?: CalendarDate;
  width?: number;
  digits?: number;
  decimals?: number;
  grouping?: boolean;
  factor?: number;
  offset?: number;
}

function formatPart(x: number, p: NumberFormat): string {
  if (p.date !== undefined) return formatDate((p.factor ?? 1) * x + (p.offset ?? 0), p.date);
  const v = (p.factor ?? 1) * x + (p.offset ?? 0);
  const digits = p.digits ?? (p.decimals === undefined && !Number.isInteger(v) ? 6 : undefined);
  return formatNumber(v, digits, p.decimals, p.grouping ?? false).padStart(p.width ?? 0, ' ');
}

export function sliderDecimals(min: number, max: number, step?: number): number {
  if (step !== undefined && step > 0) {
    for (let d = 0; d < 6; d++) if (Math.abs(step * 10 ** d - Math.round(step * 10 ** d)) < 1e-9 * 10 ** d) return d;
    return 6;
  }
  return Math.min(6, Math.max(0, -Math.floor(Math.log10((max - min) / 100) + 1e-9)));
}

function inputFormat(scene: Scene, p: Extract<Part, { input: string }>): Extract<Part, { input: string }> {
  const def = inputDef(scene, p.input);
  if (def?.kind !== 'number' || p.digits !== undefined || p.decimals !== undefined || p.date !== undefined) return p;
  return { ...p, decimals: sliderDecimals(def.min, def.max, def.step) };
}

function dateChars(date: CalendarDate): number {
  return date.to === 'minute' ? 16 : 10;
}

export function sliderStops(scope: PanelScope, sets: SetCache, control: Extract<Control, { kind: 'slider' }>): number[] {
  const sel = inputDef(scope.scene, control.input);
  if (sel?.kind !== 'parameter' || sel.parameter === undefined || control.domain === undefined) return [];
  const arrays: ArrayLike<number>[] = [];
  for (const id of querySets(scope, control.domain)) {
    const set = sets.get(id);
    if (set.hasParameter(sel.parameter)) arrays.push(set.parameter(sel.parameter, 'control'));
  }
  let kept = stopsKept.get(sets);
  if (kept === undefined) stopsKept.set(sets, (kept = new Map()));
  const last = kept.get(sel.parameter);
  if (last !== undefined && last.arrays.length === arrays.length && last.arrays.every((a, i) => a === arrays[i])) return last.stops;
  const values: number[] = [];
  for (const p of arrays) for (let t = 0; t < p.length; t++) values.push(p[t]!);
  values.sort((a, b) => a - b);
  const stops = values.filter((v, i) => i === 0 || v !== values[i - 1]);
  kept.set(sel.parameter, { arrays, stops });
  return stops;
}

const stopsKept = new WeakMap<SetCache, Map<string, { arrays: ArrayLike<number>[]; stops: number[] }>>();

export function nearestStop(stops: readonly number[], value: number): number {
  let best = -1;
  for (let i = 0; i < stops.length; i++) if (best < 0 || Math.abs(stops[i]! - value) < Math.abs(stops[best]! - value)) best = i;
  return best;
}

export { REVOLUTION_SECONDS, loopSeconds } from '../evaluate/timeline.js';

export function loopPosition(start: number, time: number, perSecond: number, frameCount: number, speed: number, seconds: number): number {
  return start + (Math.max(0, time) * frameCount * speed) / (perSecond * seconds);
}

export function positionIndex(x: number, frameCount: number): number {
  const i = Math.floor(x);
  return ((i % frameCount) + frameCount) % frameCount;
}

export function positionProgress(x: number, frameCount: number): number {
  const q = (((x % frameCount) + frameCount) % frameCount) / frameCount;
  return q < 1 ? q : 0;
}

export function captionPanel(scene: Scene, state: State): string {
  const walk = (n: State['layout'], any: boolean): string | null => {
    if (n.kind !== 'panel') return walk(n.a, any) ?? walk(n.b, any);
    const shown = Object.hasOwn(state.panels, n.id) ? state.panels[n.id] : undefined;
    const declared = shown === undefined ? undefined : scene.panels[shown.panel];
    return !any && declared !== undefined && isParameterPanel(declared) ? null : n.id;
  };
  return walk(state.layout, false) ?? walk(state.layout, true)!;
}

export interface ReadoutContext {
  scene: Scene;
  geometry: GeometryCache;
  state: State;
  panel: string;
  frameIndex: number;
  progress?: number;
}

export function readoutText(ctx: ReadoutContext, parts: readonly Part[]): string {
  return readoutPieces(ctx, parts).join('');
}

export function readoutPieces(ctx: ReadoutContext, parts: readonly Part[]): string[] {
  const { scene, geometry, state } = ctx;
  const panel = state.panels[ctx.panel];
  if (panel === undefined || !Object.hasOwn(state.panels, ctx.panel)) return [];
  const scope: PanelScope = { scene, state, panel };
  const declared = scene.panels[panel.panel]!;
  const frameCount = scene.clock.frame_count;
  const i = ((ctx.frameIndex % frameCount) + frameCount) % frameCount;
  const q = ctx.progress ?? i / frameCount;
  let reference: { setId: string; trajectory: number } | null | undefined;
  const getReference = () => {
    if (reference === undefined) {
      const from = isParameterPanel(declared) ? null : declared.reference;
      const id = from === null ? null : oneSet(scope, from.sets);
      reference = from === null || id === null ? null : { setId: id, trajectory: referenceMember(scope, from.member, geometry.sets.get(id)) };
    }
    return reference;
  };
  const out: string[] = [];
  const s = timeAt(scene.clock, q);
  for (const p of parts) {
    if (typeof p === 'string') out.push(p);
    else if ('sub' in p) out.push(p.sub);
    else if ('sup' in p) out.push(p.sup);
    else if ('timed_text' in p) {
      let text = '';
      for (const [t, v] of p.timed_text) if ((t as number) <= s) text = String(v);
      out.push(text);
    } else if ('keyframes' in p) out.push(formatPart(keyframesValue(p.keyframes as Keyframe[], s), p));
    else if ('clock' in p) {
      if (p.clock === 'frame_index' || p.clock === 'frame_count') {
        const n = p.clock === 'frame_index' ? i : frameCount;
        const format = p.factor !== undefined || p.offset !== undefined || p.decimals !== undefined || p.grouping || p.date !== undefined;
        out.push(format ? formatPart(n, p) : String(n).padStart(p.width ?? 0, ' '));
      } else if (p.clock === 'time') out.push(formatPart(s, p));
      else out.push(formatPart(scene.clock.mode === 'fraction' ? q : clockValue(scene.clock, q), p));
    } else if ('roc_status' in p) {
      const poles = resolvePoints2d(scope, p.roc_status.poles, 'control', 1, 6, 'a roc_status poles');
      const period = p.roc_status.period !== undefined ? resolveNumber(scope, p.roc_status.period, 'control', true, 'a roc_status period') : 1;
      const sigmaMax = Math.max(...poles.map(([r]) => r));
      const rMax = Math.exp(sigmaMax * period);
      out.push(rocText(formatNumber(sigmaMax, undefined, 2), formatNumber(rMax, undefined, 2), sigmaMax < -1e-9));
    } else if ('input' in p) {
      const v = inputValue(scope, p.input);
      const def = inputDef(scene, p.input);
      if (typeof v === 'number') out.push(formatPart(v, inputFormat(scene, p)));
      else if (typeof v === 'boolean') out.push(v ? 'on' : 'off');
      else if (Array.isArray(v)) out.push(v.map(([x, y]) => `(${formatNumber(x, 3)}, ${formatNumber(y, 3)})`).join(', '));
      else if (def?.kind === 'choice' && def.labels !== undefined) out.push(def.labels[def.values.indexOf(v)] ?? v);
      else out.push(String(v));
    } else {
      const d = getReference();
      if (d === null) {
        out.push(''.padStart(p.width ?? 0, ' '));
        continue;
      }
      const set = geometry.sets.get(d.setId);
      if ('parameter' in p) out.push(formatPart(set.parameter(p.parameter, 'control')[d.trajectory]!, p));
      else if ('attr' in p) out.push(formatPart(set.attr(p.attr), p));
      else if ('channel' in p) {
        const tc = geometry.readings(d.setId, state.clock.channel).clocks[d.trajectory]!;
        if (!set.hasChannel(p.channel)) fail('control', `trajectory set ${d.setId} lacks channel ${JSON.stringify(p.channel)}`);
        const hold = set.def.channels?.[p.channel]?.interp === 'hold';
        out.push(formatPart(channelAtReading(set, tc, d.trajectory, p.channel, scene.clock, q, hold), p));
      }
    }
  }
  return out;
}

const rocText = (sigma: string, r: string, converges: boolean): string =>
  `Causal ROC: $\\sigma$ > ${sigma}, $|z|$ > ${r} (FT\u00a0&\u00a0DTFT\u00a0${converges ? 'converge)' : 'diverge)\u00a0⚠'}`;

export function widestRocText(scene: Scene, p: Part): string | null {
  if (typeof p === 'string' || !('roc_status' in p)) return null;
  const { poles, period = 1 } = p.roc_status;
  const def = inputDef(scene, poles.input);
  const [least, most] = (def?.kind === 'points_2d' ? def.bounds?.[0] : undefined) ?? POLE_BOUNDS[0];
  const longest = typeof period === 'number' ? undefined : inputDef(scene, period.input);
  const T = typeof period === 'number' ? period : longest?.kind === 'number' ? longest.max : 1;
  const [low, high, r] = [least, most, Math.exp(most * T)].map((x) => formatNumber(x, undefined, 2)) as [string, string, string];
  return rocText(low.length > high.length ? low : high, r, false);
}

export function widestText(values: Iterable<number>, write: (x: number) => string): number {
  let n = 0;
  for (const x of values) n = Math.max(n, write(x).length);
  return n;
}

const MAX_VALUES_READ_FOR_WIDTH = 4096;

export function* parameterValues(scene: Scene, sets: SetCache, name: string): Generator<number> {
  for (const id of Object.keys(scene.trajectory_sets)) {
    const set = sets.get(id);
    if (!set.hasParameter(name)) continue;
    const values = set.parameter(name, 'control');
    if (values.length <= MAX_VALUES_READ_FOR_WIDTH) {
      yield* values;
      continue;
    }
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < values.length; i++) {
      if (values[i]! < lo) lo = values[i]!;
      if (values[i]! > hi) hi = values[i]!;
    }
    yield lo;
    yield hi;
    for (let k = 0; k < MAX_VALUES_READ_FOR_WIDTH; k++) yield values[Math.floor((k * values.length) / MAX_VALUES_READ_FOR_WIDTH)]!;
  }
}

export function readsArrays(scene: Scene, p: Part): boolean {
  if (typeof p !== 'object') return false;
  if ('parameter' in p || 'attr' in p || 'channel' in p) return true;
  return 'input' in p && inputDef(scene, p.input)?.kind === 'parameter';
}

export function* numberValues(min: number, max: number, step?: number): Generator<number> {
  const count = step === undefined ? 1000 : Math.min(10000, Math.floor((max - min) / step + 1e-9));
  const by = step ?? (max - min) / 1000;
  for (let k = 0; k <= count; k++) yield min + k * by;
  yield max;
}

function rangeChars(lo: number, hi: number, p: NumberFormat): number {
  if (!(lo <= hi)) return 0;
  const ends = [lo, hi].map((x) => (p.factor ?? 1) * x + (p.offset ?? 0));
  const bare = { ...p, factor: undefined, offset: undefined };
  const write = (v: number) => formatPart(v, bare).length;
  const a = Math.min(ends[0]!, ends[1]!);
  const b = Math.max(ends[0]!, ends[1]!);
  let n = Math.max(write(a), write(b));
  if (p.date !== undefined || p.decimals !== undefined) return n;
  const largest = Math.max(Math.abs(a), Math.abs(b));
  if (!(largest > 0) || !Number.isFinite(largest)) return n;
  const smallest = a <= 0 && b >= 0 ? 0 : Math.min(Math.abs(a), Math.abs(b));
  const top = Math.floor(Math.log10(largest));
  const bottom = Math.max(top - SIGNIFICANT_RANGE, smallest > 0 ? Math.floor(Math.log10(smallest)) : -Infinity);
  if (smallest === 0) n = Math.max(n, write(0));
  for (let e = bottom; e <= top; e++)
    for (const m of [1, 1.5, 9.99999999]) {
      const v = m * 10 ** e;
      n = Math.max(n, write(v));
      if (a < 0) n = Math.max(n, write(-v));
    }
  return n;
}

const SIGNIFICANT_RANGE = 17;

function channelRange(scene: Scene, sets: SetCache, name: string): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const id of Object.keys(scene.trajectory_sets)) {
    const set = sets.get(id);
    if (!set.hasChannel(name)) continue;
    const values = set.channel(name, 'control');
    for (let i = 0; i < values.length; i++) {
      const x = values[i]!;
      if (x < lo) lo = x;
      if (x > hi) hi = x;
    }
  }
  return [lo, hi];
}

export function partChars(scene: Scene, sets: SetCache, p: Part): number | null {
  if (typeof p === 'object' && 'date' in p && p.date !== undefined) return dateChars(p.date);
  if (typeof p === 'object' && 'channel' in p) return rangeChars(...channelRange(scene, sets, p.channel), p) || null;
  if (typeof p === 'object' && 'keyframes' in p) {
    const values = (p.keyframes as Keyframe[]).map((k) => k[1]).filter((v): v is number => typeof v === 'number');
    return rangeChars(Math.min(...values), Math.max(...values), p) || null;
  }
  if (typeof p === 'string' || 'sub' in p || 'sup' in p || 'roc_status' in p) return null;
  if ('timed_text' in p) return Math.max(0, ...p.timed_text.map(([, v]) => plainLabel(String(v)).length));
  const write = (x: number) => formatPart(x, p);
  if ('clock' in p) {
    if (p.clock !== 'frame_index' && p.clock !== 'frame_count') return null;
    const format = p.factor !== undefined || p.offset !== undefined || p.decimals !== undefined || p.grouping;
    return widestText([0, scene.clock.frame_count - 1, scene.clock.frame_count], format ? write : (n) => String(n).padStart(p.width ?? 0, ' '));
  }
  if ('parameter' in p) return widestText(parameterValues(scene, sets, p.parameter), write);
  if ('attr' in p) {
    const attrs = Object.keys(scene.trajectory_sets)
      .map((id) => sets.get(id))
      .filter((set) => set.hasAttr(p.attr));
    return widestText(
      attrs.map((set) => set.attr(p.attr)),
      write,
    );
  }
  const def = inputDef(scene, p.input);
  if (def?.kind === 'number') return widestText(numberValues(def.min, def.max, def.step), (x) => formatPart(x, inputFormat(scene, p)));
  if (def?.kind === 'parameter' && def.parameter !== undefined) return widestText(parameterValues(scene, sets, def.parameter), write);
  if (def?.kind === 'choice') return Math.max(...(def.labels ?? def.values).map((v) => plainLabel(v).length));
  if (def?.kind === 'toggle') return 3;
  return null;
}

export interface ReadoutTile {
  label: string;
  part: number;
  unit: string;
  width: number | null;
}

export function readoutTiles(parts: readonly Part[]): ReadoutTile[] | null {
  const texts: string[] = [''];
  const values: number[] = [];
  parts.forEach((p, i) => {
    if (typeof p === 'string') texts[texts.length - 1] += p;
    else {
      values.push(i);
      texts.push('');
    }
  });
  if (values.length === 0) return null;
  const blank = (xs: string[]) => xs.every((x) => x.trim() === '');
  const tiles: ReadoutTile[] = [];
  for (let k = 0; k < values.length; k++) {
    const before = texts[k]!.split(',');
    const after = texts[k + 1]!.split(',');
    if (k > 0 ? before.length < 2 || !blank(before.slice(1, -1)) : !blank(before.slice(0, -1))) return null;
    if (k === values.length - 1 && !blank(after.slice(1))) return null;
    const label = before[before.length - 1]!.replace(/\s*[=:]\s*$/, '').trim();
    if (label === '') return null;
    const p = parts[values[k]!] as Exclude<Part, string>;
    const width = 'clock' in p ? 5 : null;
    tiles.push({ label, part: values[k]!, unit: after[0]!.trim(), width });
  }
  const constant = (t: ReadoutTile) => 'attr' in (parts[t.part] as object);
  return [...tiles.filter((t) => !constant(t)), ...tiles.filter(constant)];
}

/**
 * The detail of the event `tycho-fps`, i.e. how the frames of the last second went. It is fired when the frame rate of the Playback group
 * changes, also when it is hidden, and with null after a second without frames.
 */
export interface FrameReport {
  /** Frames presented in the last second. */
  drawn: number;
  /** Frames during playback that came more than half a refresh interval late, and 0 outside playback. */
  late: number;
  /** The refresh interval of the display in milliseconds, estimated from the frames of the last second. */
  refresh: number;
}

export class FrameMeter {
  private readonly times: number[] = [];

  reset(): void {
    this.times.length = 0;
  }

  note(now: number): void {
    this.times.push(now);
    let drop = 0;
    while (drop < this.times.length && this.times[drop]! < now - 1000) drop++;
    if (drop > 0) this.times.splice(0, drop);
  }

  report(now: number, paced = true): FrameReport | null {
    const t = this.times;
    if (t.length < 2 || now - t[0]! < 900 || now - t[t.length - 1]! > 1000) return null;
    const intervals = [];
    for (let i = 1; i < t.length; i++) intervals.push(t[i]! - t[i - 1]!);
    const sorted = [...intervals].sort((a, b) => a - b);
    const refresh = sorted[Math.floor(sorted.length / 10)]!;
    const late = paced ? intervals.filter((d) => d > 1.5 * refresh).length : 0;
    return { drawn: t.length, late, refresh };
  }
}

export function fpsText(report: FrameReport | null): string {
  return report === null ? '–– fps' : `${report.drawn} fps`;
}

export type KeyAction =
  | { kind: 'toggle' }
  | { kind: 'step'; by: number }
  | { kind: 'seek'; frame: number }
  | { kind: 'fit' }
  | { kind: 'slider'; by: number }
  | { kind: 'view'; axis: 'x' | 'y' | 'z'; sign: 1 | -1 }
  | { kind: 'turn'; degrees: number };

export function keyAction(key: string, shift: boolean, frameCount: number, code = ''): KeyAction | null {
  const n = shift ? 10 : 1;
  switch (key) {
    case 'x':
    case 'y':
    case 'z':
    case 'X':
    case 'Y':
    case 'Z':
      return { kind: 'view', axis: key.toLowerCase() as 'x' | 'y' | 'z', sign: shift ? -1 : 1 };
    case '.':
      return { kind: 'turn', degrees: 15 };
    case ',':
      return { kind: 'turn', degrees: -15 };
    case '>':
      return { kind: 'turn', degrees: 90 };
    case '<':
      return { kind: 'turn', degrees: -90 };
    case ' ':
    case 'k':
    case 'K':
      return { kind: 'toggle' };
    case 'ArrowRight':
      return { kind: 'step', by: n };
    case 'ArrowLeft':
      return { kind: 'step', by: -n };
    case 'Home':
      return { kind: 'seek', frame: 0 };
    case 'f':
    case 'F':
      return { kind: 'fit' };
    case 'ArrowUp':
      return { kind: 'slider', by: n };
    case 'ArrowDown':
      return { kind: 'slider', by: -n };
  }
  if (shift && code === 'Period') return { kind: 'turn', degrees: 90 };
  if (shift && code === 'Comma') return { kind: 'turn', degrees: -90 };
  return /^[0-9]$/.test(key) ? { kind: 'seek', frame: Math.round((frameCount * Number(key)) / 10) % frameCount } : null;
}

export function historyKey(key: string, ctrl: boolean, meta: boolean, shift: boolean, alt: boolean): 'undo' | 'redo' | null {
  if (alt || ctrl === meta) return null;
  const letter = key.toLowerCase();
  if (letter === 'z') return shift ? 'redo' : 'undo';
  return letter === 'y' && ctrl && !shift ? 'redo' : null;
}

export function controlUsesKey(tag: string, type: string, key: string): boolean {
  const moves = key.startsWith('Arrow') || key === 'Home' || key === 'End' || key === 'PageUp' || key === 'PageDown';
  if (tag === 'BUTTON' || (tag === 'INPUT' && type === 'checkbox')) return key === ' ' || key === 'Enter';
  if (tag === 'INPUT' && type === 'range') return moves;
  if (tag === 'SELECT') return moves || key === 'Enter' || key.length === 1;
  return tag === 'TEXTAREA' || tag === 'INPUT';
}

export interface ColorbarLink {
  input: string;
  label: string;
  domain: SetQuery;
}

function parameterLabels(scene: Scene, param: string): Set<string> {
  const out = new Set<string>([param]);
  for (const set of Object.values(scene.trajectory_sets)) {
    if (set !== undefined && Object.hasOwn(set.parameters ?? {}, param)) out.add(colorScaleTitle(set, { name: param, perTrajectory: true }));
  }
  return out;
}

export function colorbarLink(scene: Scene, panel: Panel, barLabel: string): ColorbarLink | null {
  for (const layer of panel.layers) {
    if (layer.kind !== 'trajectories' || layer.color === undefined || typeof layer.color === 'string' || !('parameter' in layer.color)) continue;
    const param = layer.color.parameter;
    if (!parameterLabels(scene, param).has(barLabel)) continue;
    for (const [id, v] of Object.entries(scene.inputs ?? {})) {
      if (v === undefined || v.kind !== 'parameter' || v.scope === 'per_panel' || v.parameter !== param) continue;
      const control = (scene.controls ?? []).find((c): c is Extract<Control, { kind: 'slider' }> => c.kind === 'slider' && c.input === id);
      return { input: id, label: control?.label ?? id, domain: control?.domain ?? layer.sets };
    }
  }
  return null;
}

export function barValue(lo: number, hi: number, t: number): number {
  return t <= 0 ? lo : t >= 1 ? hi : lo + t * (hi - lo);
}

const RIPPLE = 0.01;

function spanOf(valueAt: (i: number) => number, count: number): number {
  let [lo, hi] = [Infinity, -Infinity];
  for (let i = 0; i < count; i++) {
    const v = valueAt(i);
    if (Number.isFinite(v)) [lo, hi] = [Math.min(lo, v), Math.max(hi, v)];
  }
  return hi > lo ? hi - lo : 0;
}

/** How {@link followValue} reaches a value, which is also the state of a drag that {@link followValue} keeps from one call to the next. */
export interface FollowOptions {
  /** Whether the index after the last is the first, as for the frames of a loop. */
  periodic?: boolean;
  /** Whether the nearest index with the value is reached past turning points, as on a click. Each call clears it. */
  jump?: boolean;
  /** Whether a jump leaves the index at the start for its neighbor past the value, as a key step does, where a click would stay. Each call clears it. */
  step?: boolean;
  /** The direction, 1 or -1, of the last move of a drag, by which a drag turns back from a turning point. Each move of a drag sets it. */
  came?: number;
  /** The largest turn back of the values that a drag passes as a ripple, by default a hundredth of the span of the values. */
  tolerance?: number;
}

/**
 * Returns the index of `count` values at which a colorbar dragged from the index `from` to `target` lands. A drag moves from `from` to the side
 * on which the values move toward `target`, stays on that stretch, and stops at a turning point or at an end. From a turning point, it turns
 * back the way it came, or else moves to the side that lands nearer `target`. A click, with `jump`, lands on the index nearest `from` at which
 * `target` is crossed, and stays at `from` for a `target` within the tolerance of its value, as on a press of the line that marks it.
 */
export function followValue(valueAt: (i: number) => number, count: number, from: number, target: number, options: FollowOptions = {}): number {
  const { periodic = false, jump = false, step = false, came = 0 } = options;
  if (jump) options.jump = false;
  if (step) options.step = false;
  const index = (i: number) => (periodic ? ((i % count) + count) % count : i);
  const tolerance = options.tolerance ?? RIPPLE * spanOf(valueAt, count);
  const inside = (i: number) => periodic || (i >= 0 && i < count);
  const gap = (i: number) => valueAt(index(i)) - target;
  const start = gap(from);
  if (start === 0 || !Number.isFinite(start)) return from;
  const crossed = (a: number, b: number) => Number.isFinite(a) && Number.isFinite(b) && (b === 0 || Math.sign(a) !== Math.sign(b));
  if (jump) {
    if (!step && Math.abs(start) <= tolerance) return from;
    let [closest, least] = [from, Math.abs(start)];
    for (let k = 0; k < count; k++)
      for (const dir of [1, -1]) {
        const [i, j] = [from + dir * k, from + dir * (k + 1)];
        if (!inside(i) || !inside(j)) continue;
        const [a, b] = [gap(i), gap(j)];
        if (crossed(a, b)) return index(Math.abs(a) <= Math.abs(b) && !(step && i === from) ? i : j);
        if (Math.abs(b) < least) [closest, least] = [j, Math.abs(b)];
      }
    return index(closest);
  }
  const walk = (dir: number) => {
    let [best, least, before] = [from, Math.abs(start), start];
    const next = inside(from + dir) ? gap(from + dir) : NaN;
    const direct = crossed(start, next) || Math.abs(next) < Math.abs(start);
    for (let k = 1; k < count && inside(from + dir * k); k++) {
      const i = from + dir * k;
      const now = gap(i);
      if (!Number.isFinite(now)) break;
      if (crossed(before, now))
        return { dir, at: index(Math.abs(now) <= Math.abs(before) ? i : i - dir), steps: k, least: Math.min(Math.abs(now), Math.abs(before)), direct };
      if (Math.abs(now) < least) [best, least] = [i, Math.abs(now)];
      else if (Math.abs(now) > least + tolerance) break;
      before = now;
    }
    return { dir, at: index(best), steps: Infinity, least, direct };
  };
  const [ahead, behind] = [walk(1), walk(-1)];
  const moved =
    ahead.direct !== behind.direct
      ? ahead.direct
        ? ahead
        : behind
      : ahead.direct && came !== 0
        ? came > 0
          ? behind
          : ahead
        : ahead.steps < Infinity !== behind.steps < Infinity
          ? ahead.steps < Infinity
            ? ahead
            : behind
          : ahead.least !== behind.least
            ? ahead.least < behind.least
              ? ahead
              : behind
            : ahead.steps <= behind.steps
              ? ahead
              : behind;
  if (moved.at !== from) options.came = moved.dir;
  return moved.at;
}

const BAR_STEPS: Readonly<Record<string, number>> = {
  ArrowUp: 1,
  ArrowRight: 1,
  ArrowDown: -1,
  ArrowLeft: -1,
  PageUp: 10,
  PageDown: -10,
  Home: -Infinity,
  End: Infinity,
};

/** Returns the step by which a key moves a colorbar, as {@link stepStop} takes it, or undefined for a key that does not move it. */
export function barStep(key: string): number | undefined {
  return Object.hasOwn(BAR_STEPS, key) ? BAR_STEPS[key] : undefined;
}

/**
 * Returns the stop `by` stops beyond `value`, as a key steps a slider: up for a positive `by`, down for a negative one, and to the first or the
 * last stop for an infinite one. `stops` are sorted from the lowest. A step does not pass the first or the last stop, and is undefined where no
 * stop lies beyond `value`.
 */
export function stepStop(stops: readonly number[], value: number, by: number): number | undefined {
  let i = -1;
  if (by > 0) i = stops.findIndex((s) => s > value);
  else for (let k = stops.length - 1; k >= 0 && i < 0; k--) if (stops[k]! < value) i = k;
  return i < 0 || by === 0 ? undefined : stops[Math.min(stops.length - 1, Math.max(0, i + by - Math.sign(by)))];
}

export function barEnds(lo: number, hi: number): [string, string] {
  const scale = Math.max(Math.abs(lo), Math.abs(hi));
  const place = (x: number) => (x > 0 ? Math.floor(Math.log10(x) + 1e-9) : 0);
  const decimals = Math.max(2, 2 - place(scale), -place(Math.abs(hi - lo)));
  const tiny = scale > 0 && scale < 1e-6;
  const write = (x: number) => (tiny ? formatNumber(x, Math.min(17, decimals + place(scale) + 1)) : formatNumber(x, undefined, Math.min(100, decimals)));
  return [write(lo), write(hi)];
}
