/**
 * Readouts and the pure helpers behind the controls (section 2.9). The helpers cover number
 * formatting, the slider's stops, the text of a readout and its split into stat tiles, and the map
 * from wall time to the loop position that playback and a video export draw. They also cover the
 * frame rate shown during playback, the keyboard map, and the colorbar that sets a parameter input.
 */
import { fail } from '../errors.js';
import { resolveNumber, resolvePoints2d } from '../evaluate/layers.js';
import { referenceMember, oneSet, querySets, inputDef, inputValue, type PanelScope } from '../evaluate/resolve.js';
import type { SetCache } from '../evaluate/sets.js';
import { isParameterPanel, type Control, type Panel, type Scene, type SetQuery, type State, type TextPart } from '../scene.js';
import { clockValue, timeAt, keyframesValue, type Keyframe } from '../evaluate/timeline.js';
import { channelAtReading, type GeometryCache } from './geometry.js';
import { colorbarLabel } from './overlay.js';

const MINUS = '−';

/**
 * A number for a readout. With `digits`, it is written to `digits` significant digits with trailing
 * zeros kept. Otherwise an integer is written as it is, and any other number to six significant
 * digits with trailing zeros dropped. An exponent is written as `e` and the exponent, and a minus sign as U+2212.
 */
export function formatNumber(x: number, digits?: number, decimals?: number, grouping = false): string {
  if (!Number.isFinite(x)) return Number.isNaN(x) ? 'NaN' : x > 0 ? '∞' : `${MINUS}∞`;
  if (x === 0) x = 0; // turns negative zero into zero
  let s: string;
  if (decimals !== undefined) {
    s = x.toFixed(decimals);
    // a value that rounds to zero is written without a sign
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

/** The options of a part that gives a number (rule `timeline-parts`). */
interface NumberFormat {
  width?: number;
  digits?: number;
  decimals?: number;
  grouping?: boolean;
  factor?: number;
  offset?: number;
}

/** A number of a part, scaled by its factor and offset and written by its format (rule `timeline-parts`). */
function formatPart(x: number, p: NumberFormat): string {
  return formatNumber((p.factor ?? 1) * x + (p.offset ?? 0), p.digits, p.decimals, p.grouping ?? false).padStart(p.width ?? 0, ' ');
}

/** The slider's stops, which are the distinct parameter values of the matched trajectory sets in increasing order (section 2.9). */
export function sliderStops(scope: PanelScope, sets: SetCache, control: Extract<Control, { kind: 'slider' }>): number[] {
  const sel = inputDef(scope.scene, control.input);
  if (sel?.kind !== 'parameter' || sel.parameter === undefined || control.domain === undefined) return [];
  const arrays: ArrayLike<number>[] = [];
  for (const id of querySets(scope, control.domain)) {
    const set = sets.get(id);
    if (set.hasParameter(sel.parameter)) arrays.push(set.parameter(sel.parameter, 'control'));
  }
  // the stops are kept while the arrays are, since a move of the slider asks for them again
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

/** The last stops of each parameter, with the arrays of values that they were found from, by cache of trajectory sets. */
const stopsKept = new WeakMap<SetCache, Map<string, { arrays: ArrayLike<number>[]; stops: number[] }>>();

/** The index of the stop nearest a value, the lowest index winning a tie, or -1 when `stops` is empty. */
export function nearestStop(stops: readonly number[], value: number): number {
  let best = -1;
  for (let i = 0; i < stops.length; i++) if (best < 0 || Math.abs(stops[i]! - value) < Math.abs(stops[best]! - value)) best = i;
  return best;
}

export { REVOLUTION_SECONDS, loopSeconds } from '../evaluate/timeline.js';

/**
 * The loop position, in frame indices and unwrapped, `time` after a playback showed frame index
 * `start`, with `perSecond` units of time to the second. A loop of `frameCount` frames lasts `seconds / speed`
 * seconds. Live playback counts milliseconds and a video export its frames, and one division of
 * exact products keeps a position that should be an integer exact.
 */
export function loopPosition(start: number, time: number, perSecond: number, frameCount: number, speed: number, seconds: number): number {
  return start + (Math.max(0, time) * frameCount * speed) / (perSecond * seconds);
}

/** The frame index at a loop position, i.e. its integer part wrapped into [0, frameCount). */
export function positionIndex(x: number, frameCount: number): number {
  const i = Math.floor(x);
  return ((i % frameCount) + frameCount) % frameCount;
}

/** The progress q in [0, 1) at a loop position, which lies between two frame indices while playing. */
export function positionProgress(x: number, frameCount: number): number {
  const q = (((x % frameCount) + frameCount) % frameCount) / frameCount;
  return q < 1 ? q : 0;
}

/**
 * The shown panel through which the caption reads (section 2.9), i.e. the first in layout order that does not show a parameter panel, and
 * the first in layout order when every shown panel shows one.
 */
export function captionPanel(scene: Scene, state: State): string {
  const walk = (n: State['layout'], any: boolean): string | null => {
    if (n.kind !== 'panel') return walk(n.a, any) ?? walk(n.b, any);
    const shown = Object.hasOwn(state.panels, n.id) ? state.panels[n.id] : undefined;
    const declared = shown === undefined ? undefined : scene.panels[shown.panel];
    return !any && declared !== undefined && isParameterPanel(declared) ? null : n.id;
  };
  return walk(state.layout, false) ?? walk(state.layout, true)!;
}

/** The panel, the state, and the frame index through which a readout reads. A caption without a panel does not read anything. */
export interface ReadoutContext {
  scene: Scene;
  geometry: GeometryCache;
  state: State;
  /** The panel whose reference and values the readout reads. */
  panel: string;
  frameIndex: number;
  /** The progress at which the channel parts read, between two frame indices while playing. It defaults to frameIndex / frameCount. */
  progress?: number;
}

type Part = TextPart;

/** The text of a readout. A part that the reference cannot give, because its query does not match any set, reads as a dash. */
export function readoutText(ctx: ReadoutContext, parts: readonly Part[]): string {
  return readoutPieces(ctx, parts).join('');
}

/** The text of each part of a readout, one per part, or an empty list when the panel is missing. */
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
      // a parameter panel does not have a reference trajectory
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
        const format = p.factor !== undefined || p.offset !== undefined || p.decimals !== undefined || p.grouping;
        out.push(format ? formatPart(n, p) : String(n).padStart(p.width ?? 0, ' '));
      } else if (p.clock === 'time') out.push(formatPart(s, p));
      else out.push(formatPart(scene.clock.mode === 'fraction' ? q : clockValue(scene.clock, q), p));
    } else if ('roc_status' in p) {
      const poles = resolvePoints2d(scope, p.roc_status.poles, 'control', 1, 6, 'a roc_status poles');
      const period = p.roc_status.period !== undefined ? resolveNumber(scope, p.roc_status.period, 'control', true, 'a roc_status period') : 1;
      const sigmaMax = Math.max(...poles.map(([r]) => r));
      const rMax = Math.exp(sigmaMax * period);
      const converges = sigmaMax < -1e-9;
      const sStr = formatNumber(sigmaMax, undefined, 2);
      const rStr = formatNumber(rMax, undefined, 2);
      out.push(converges ? `Causal ROC: σ > ${sStr}, |z| > ${rStr} (FT & DTFT converge)` : `Causal ROC: σ > ${sStr}, |z| > ${rStr} (FT & DTFT diverge) ⚠`);
    } else if ('input' in p) {
      const v = inputValue(scope, p.input);
      const def = inputDef(scene, p.input);
      if (typeof v === 'number') out.push(formatPart(v, p));
      else if (typeof v === 'boolean') out.push(v ? 'on' : 'off');
      else if (Array.isArray(v)) out.push(v.map(([x, y]) => `(${formatNumber(x, 3)}, ${formatNumber(y, 3)})`).join(', '));
      else if (def?.kind === 'choice' && def.labels !== undefined) out.push(def.labels[def.values.indexOf(v)] ?? v);
      else out.push(String(v));
    } else {
      const d = getReference();
      if (d === null) {
        out.push('—');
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

// widths

/** The most characters that `write` gives for any of `values`, or 0 for none. */
export function widestText(values: Iterable<number>, write: (x: number) => string): number {
  let n = 0;
  for (const x of values) n = Math.max(n, write(x).length);
  return n;
}

/** The most values of a parameter array that a width is read from, which bounds the cost of a change of the arrays (hard invariant 2). */
const WIDTH_VALUES = 4096;

/**
 * The values of the parameter `name` over every trajectory set that has it. An array longer than WIDTH_VALUES gives its least and
 * greatest values and WIDTH_VALUES values evenly spaced along it.
 */
export function* parameterValues(scene: Scene, sets: SetCache, name: string): Generator<number> {
  for (const id of Object.keys(scene.trajectory_sets)) {
    const set = sets.get(id);
    if (!set.hasParameter(name)) continue;
    const values = set.parameter(name, 'control');
    if (values.length <= WIDTH_VALUES) {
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
    for (let k = 0; k < WIDTH_VALUES; k++) yield values[Math.floor((k * values.length) / WIDTH_VALUES)]!;
  }
}

/** Whether a value part of a readout is read from the arrays of the data, i.e. from a parameter, an attribute, or a parameter input. */
export function readsArrays(scene: Scene, p: Part): boolean {
  if (typeof p !== 'object') return false;
  if ('parameter' in p || 'attr' in p) return true;
  return 'input' in p && inputDef(scene, p.input)?.kind === 'parameter';
}

/** The values that a number input between `min` and `max` takes, i.e. the multiples of its step, or else a thousand even steps. */
export function* numberValues(min: number, max: number, step?: number): Generator<number> {
  const count = step === undefined ? 1000 : Math.min(10000, Math.floor((max - min) / step + 1e-9));
  const by = step ?? (max - min) / 1000;
  for (let k = 0; k <= count; k++) yield min + k * by;
  yield max;
}

/**
 * The most characters that a value part of a readout writes over the scene and its data, or null when the value depends on more,
 * e.g. on a channel, on the time of the timeline, or on keyframes.
 */
export function partChars(scene: Scene, sets: SetCache, p: Part): number | null {
  if (typeof p === 'string' || 'sub' in p || 'sup' in p || 'keyframes' in p || 'roc_status' in p || 'channel' in p) return null;
  if ('timed_text' in p) return Math.max(0, ...p.timed_text.map(([, v]) => String(v).length));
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
  if (def?.kind === 'number') return widestText(numberValues(def.min, def.max, def.step), write);
  if (def?.kind === 'parameter' && def.parameter !== undefined) return widestText(parameterValues(scene, sets, def.parameter), write);
  if (def?.kind === 'choice') return Math.max(...(def.labels ?? def.values).map((v) => v.length));
  if (def?.kind === 'toggle') return 3;
  return null;
}

// stat tiles

/** One stat tile of a readout: its label, the index of its value part, and its unit. */
export interface ReadoutTile {
  label: string;
  part: number;
  unit: string;
  /** The least width of the value in ch, for a value that changes during playback (a channel or the clock), so that it does not move its neighbors. */
  width: number | null;
}

/**
 * A readout as stat tiles, or null when its text does not split. Parts are flat text, hence the
 * split is a heuristic. A value's label is the text after the last comma before it, less a
 * trailing "=" or ":", and its unit is the text after it up to the next comma. It fails when a
 * label is empty, when the text between two values does not have a comma to split at, or when any
 * text would be left over. Attribute parts, which are scene constants, go last.
 */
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
    // the text between two values holds the first one's unit and the second one's label
    if (k > 0 ? before.length < 2 || !blank(before.slice(1, -1)) : !blank(before.slice(0, -1))) return null;
    if (k === values.length - 1 && !blank(after.slice(1))) return null;
    const label = before[before.length - 1]!.replace(/\s*[=:]\s*$/, '').trim();
    if (label === '') return null;
    const p = parts[values[k]!] as Exclude<Part, string>;
    const width = 'clock' in p || 'keyframes' in p ? 5 : 'channel' in p ? (p.digits ?? 6) + 5 : null;
    tiles.push({ label, part: values[k]!, unit: after[0]!.trim(), width });
  }
  const constant = (t: ReadoutTile) => 'attr' in (parts[t.part] as object);
  return [...tiles.filter((t) => !constant(t)), ...tiles.filter(constant)];
}

// playback

/** How the last second of draws went: draws presented, late ones, and the display's refresh interval. It is the detail of the event `tycho-fps`. */
export interface FrameReport {
  /** Draws presented in the last second. */
  drawn: number;
  /** Draws during playback that came more than half a refresh interval after the one they should have followed, and 0 outside playback. */
  late: number;
  /** The estimated refresh interval of the display in milliseconds. */
  refresh: number;
}

/**
 * Counts the draws presented in the last second, as the Playback group shows it. An average of
 * intervals hides a dropped refresh among smooth ones. The meter therefore keeps the presentation
 * times themselves. The refresh interval is estimated as the shortest interval that recurs, taken as the
 * 10th percentile of the window, and a draw is late when its interval exceeds the refresh interval by half.
 */
export class FrameMeter {
  private readonly times: number[] = [];

  reset(): void {
    this.times.length = 0;
  }

  /** Records a draw presented at `now`, in milliseconds, and forgets those over a second old. */
  note(now: number): void {
    this.times.push(now);
    let drop = 0;
    while (drop < this.times.length && this.times[drop]! < now - 1000) drop++;
    if (drop > 0) this.times.splice(0, drop);
  }

  /**
   * The report of the last second, or null until a full second of draws has been seen since the last reset or after a stall. Late
   * draws are counted only when the draws are `paced` by playback, since outside playback the viewer draws on demand, e.g. at each
   * move of a drag, and a pause of the pointer is not a late draw.
   */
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

/** The Playback group's frame rate, which shows the draws in the last second, or dashes before a second has passed and once a second passed without a draw. */
export function fpsText(report: FrameReport | null): string {
  return report === null ? '–– fps' : `${report.drawn} fps`;
}

/** The tooltip behind the frame rate. */
export function fpsTitle(report: FrameReport | null): string {
  if (report === null) return 'Frames drawn per second, counting every draw, e.g. during playback or a drag';
  const hz = Math.round(1000 / report.refresh);
  return `${report.drawn} frames drawn in the last second, ${report.late} of them late during playback, on a display refreshing about ${hz} times a second`;
}

export type KeyAction =
  | { kind: 'toggle' }
  | { kind: 'step'; by: number }
  | { kind: 'seek'; frame: number }
  | { kind: 'fit' }
  | { kind: 'slider'; by: number }
  | { kind: 'view'; axis: 'x' | 'y' | 'z'; sign: 1 | -1 }
  | { kind: 'turn'; degrees: number };

/**
 * The action of a key, following common video players. Space or k plays and pauses. The left and right
 * arrows step one frame and pause, and ten with Shift. Home or 0 goes to frame 0, and a digit from 1 to 9
 * goes to as many tenths of the loop. The key f fits every panel. The up and down arrows step the first
 * shared slider by one stop, or by ten with Shift. In a panel with a 3d camera, x, y, and z show
 * the view from the positive side of that axis, and from the negative side with Shift, and "," and "." turn
 * it about the camera's up axis by 15 degrees, where "." turns it as a drag to the right does. Shift with
 * either turns it by 90 degrees. Shift with them gives "<" and ">" on a US keyboard and other characters
 * elsewhere, hence the two keys are then known by `code`, the `code` of the key event.
 */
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

/** Whether a focused form control takes `key` itself, given the tag name and the `type` of the control. */
export function controlUsesKey(tag: string, type: string, key: string): boolean {
  const moves = key.startsWith('Arrow') || key === 'Home' || key === 'End' || key === 'PageUp' || key === 'PageDown';
  if (tag === 'BUTTON' || (tag === 'INPUT' && type === 'checkbox')) return key === ' ' || key === 'Enter';
  if (tag === 'INPUT' && type === 'range') return moves;
  if (tag === 'SELECT') return moves || key === 'Enter' || key.length === 1;
  return tag === 'TEXTAREA' || tag === 'INPUT';
}

// a colorbar as a slider

/** The shared input of kind parameter that dragging a colorbar sets, with the label of its control and the trajectory sets that its stops come from. */
export interface ColorbarLink {
  input: string;
  label: string;
  domain: SetQuery;
}

/** The labels a colorbar over a parameter can carry, as the renderer writes them. */
function parameterLabels(scene: Scene, param: string): Set<string> {
  const out = new Set<string>([param]);
  for (const set of Object.values(scene.trajectory_sets)) {
    const params = set?.parameters;
    if (params === undefined || !Object.hasOwn(params, param)) continue;
    const def = params[param]!;
    out.add(colorbarLabel(def.label ?? param, def.unit));
  }
  return out;
}

/**
 * The parameter input that a colorbar of the declared panel `panel` sets. It is found from the bar's label, through a trajectory
 * layer colored by a parameter whose label the bar carries and a shared input of kind parameter over the
 * same parameter. The stops of its keys come from the parameter input's slider domain, else from the layer's sets.
 * The result is null when a matching layer or a matching parameter input does not exist.
 */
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

/** The value at `t` in [0, 1] along a bar from `lo` to `hi`, with `t` clamped to [0, 1], as a range input gives it. */
export function barValue(lo: number, hi: number, t: number): number {
  return t <= 0 ? lo : t >= 1 ? hi : lo + t * (hi - lo);
}

/**
 * The end numbers of a bar from `lo` to `hi`. Two integers are written as they are, as for an iterate count. Other ends are written to
 * at least three significant digits, and to as many as show their difference to one significant digit, as a tick number shows its step.
 */
export function barEnds(lo: number, hi: number): [string, string] {
  if (Number.isInteger(lo) && Number.isInteger(hi)) return [formatNumber(lo), formatNumber(hi)];
  const span = Math.abs(hi - lo);
  const scale = Math.max(Math.abs(lo), Math.abs(hi));
  let digits = span > 0 ? Math.min(17, Math.max(3, Math.floor(Math.log10(scale)) - Math.floor(Math.log10(span) + 1e-9) + 1)) : 3;
  for (; ; digits++) {
    const ends: [string, string] = [formatNumber(lo, digits), formatNumber(hi, digits)];
    if (lo === hi || ends[0] !== ends[1] || digits >= 17) return ends;
  }
}
