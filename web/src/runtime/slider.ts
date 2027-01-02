import { ignoreAutofill } from './autofill.js';
import { cssColorHex } from './colors.js';
import { colormapCss, isColormap, type ColormapId } from './colormaps.js';
import { plainLabel, writeLabel } from './math.js';
import { formatNumber, sliderDecimals } from './readouts.js';
import { partStyle } from './tokens.js';
import { keepNextTap } from './touch.js';

/**
 * A marked value of a `<tycho-slider>`, on which the thumb snaps, with a docking dot on the track and its label printed under the track. A
 * stop at `min` or at `max` gives that end its docking dot and its label, e.g. "S2BP". The label of a stop without one is its value, written
 * as the box writes it. Its `at` is its place along the track, from 0 at the left end to 1 at the right end. The stops without one are placed
 * at even distances between their neighbors.
 */
export interface SliderStop {
  value: number;
  label?: string;
  at?: number;
}

/** The colormap of the track of a `<tycho-slider>`, displayed from `range[0]` at `min` to `range[1]` at `max`, with `range` `[0, 1]` by default. */
export interface SliderColormap {
  name: ColormapId;
  range?: readonly [number, number];
}

/** The scale of a `<tycho-slider>` between two neighboring docking dots, even in the value or even in its logarithm. */
export type SliderScale = 'linear' | 'log';

/**
 * The detail of the `input` and `change` events of a `<tycho-slider>`, with the named stop on which the thumb is docked, or `null`. A stop at
 * an end counts when it was given. Its `index` counts the named stops from the left, the ends included. A slider with the attribute `range`
 * also gives its lower value as `low`.
 */
export interface SliderDetail {
  value: number;
  /** The lower value of a slider with the attribute `range`, whose upper value is `value`. */
  low?: number;
  stop: { value: number; label: string; index: number } | null;
}

const SNAP_PX = 8;
const SLOP_PX = 8;
const ROW_PX = 14;
const LABEL_GAP_PX = 6;
const CAPTURE_MS = 180;
const SAMPLES_FOR_WIDTH = 64;
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const SUPERSCRIPT: Record<string, string> = {
  '⁰': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
  '⁻': '-',
  '⁺': '+',
};

const TRACK_MIN_PX = 96;
const GAP_PX = 8;
const GRADIENT_STOPS = 16;
const PX_PER_LISTED_COLOR = 2;

const SLIDER_CSS = `
:host { display: grid; grid-template-columns: max-content minmax(${TRACK_MIN_PX}px, 1fr) auto; column-gap: ${GAP_PX}px; align-items: center; min-width: 0;
  font-size: 12px; --thumb: 18px; --rail: 30px; --dot: 8px; --box: 24px; -webkit-tap-highlight-color: transparent; }
:host([hidden]) { display: none; }
:host([stacked]), :host([narrow]) { grid-template-columns: minmax(0, 1fr) auto; }
@media (pointer: coarse) { :host { --thumb: 24px; --rail: 40px; --dot: 10px; --box: 30px; } }
* { box-sizing: border-box; }
.name { grid-column: 1; grid-row: 1; justify-self: start; display: inline-flex; align-items: center; gap: 2px; min-height: var(--box); white-space: nowrap; }
.label { color: var(--dim); white-space: nowrap; }
.ruler { position: absolute; width: 0; height: 0; overflow: hidden; visibility: hidden; white-space: nowrap; }
.ruler > span { display: block; }
.variants { display: inline-grid; }
.variants > * { grid-area: 1 / 1; }
.alt { visibility: hidden; white-space: nowrap; }
.box { grid-column: -2 / -1; grid-row: 1; justify-self: end; width: calc((var(--chars) + 1) * 1ch + 14px); height: var(--box); padding: 0 6px; font: inherit;
  font-variant-numeric: lining-nums tabular-nums; color: var(--fg); text-align: right; background: var(--surface); border: 1px solid var(--line); border-radius: 4px; }
@media (pointer: coarse) { .box { width: calc(var(--chars) * 1ch + 9px); min-width: var(--box); padding: 0 3px; } }
.box:hover:enabled { border-color: var(--dim); }
.rail { grid-column: 2; grid-row: 1; position: relative; height: var(--rail); min-width: 0; cursor: pointer; touch-action: pan-y; -webkit-user-select: none;
  user-select: none; --c: var(--tint, var(--tone, var(--accent))); --map: var(--ramp, var(--c)); }
.rail > * { position: absolute; pointer-events: none; }
.track, .fill { top: calc(50% - 2px); height: 4px; left: calc(var(--thumb) / 2); right: calc(var(--thumb) / 2); }
.track { background: var(--track); }
.fill { background: var(--map); clip-path: inset(0 calc((1 - var(--p, 0)) * 100%) 0 calc(var(--p0, 0) * 100%)); }
.at { left: calc(var(--thumb) / 2 + (100% - var(--thumb)) * var(--x, 0)); top: 50%; }
.thumb { width: var(--thumb); height: var(--thumb); border-radius: 50%; background: var(--bg); border: 2px solid var(--c);
  pointer-events: auto; z-index: 3; transform: translate(-50%, -50%) translateX(calc(var(--td, 0) * var(--ts, 0) * -1px)); }
.dk { width: 0; height: 0; z-index: 4; }
.dk b { position: absolute; left: 0; top: 0; width: var(--dot); height: var(--dot); border-radius: 50%; border: 1.5px solid var(--dim); background: var(--bg);
  transform: translate(-50%, -50%) scale(calc(1 + 0.2 * var(--s, 0))); }
.dk b::after { content: ''; position: absolute; inset: -1.5px; border-radius: 50%; background: var(--c); opacity: var(--s, 0); }
.above { display: none; grid-column: 2; grid-row: 2; padding: 0 calc(var(--thumb) / 2); margin-bottom: calc((var(--thumb) - var(--rail)) / 2);
  pointer-events: none; }
:host([range]) .name { grid-column: 1 / -1; grid-row: 1; }
:host([range]) .above { display: block; }
:host([range]) .rail { grid-row: 3; }
:host([range]) .box { grid-row: 3; }
:host([range]) .box.low { grid-column: 1; justify-self: start; }
:host([range]) .below { grid-row: 4; }
.below { grid-column: 2; grid-row: 2; position: relative; min-height: ${ROW_PX + 2}px; font-size: calc(11em / 12); line-height: ${ROW_PX}px; }
.below:empty { display: none; }
.below > span { position: absolute; top: 0; white-space: nowrap; color: var(--dim); font-variant-numeric: lining-nums tabular-nums; }
.below > .on { color: var(--fg); }
:host([stacked]) .name, :host([narrow]) .name { grid-column: 1 / -2; min-width: 0; white-space: normal; }
:host([stacked]) .label, :host([narrow]) .label, :host([stacked]) .alt, :host([narrow]) .alt { white-space: normal; }
:host([stacked]) .rail, :host([narrow]) .rail { grid-column: 1 / -1; grid-row: 2; }
:host([stacked]) .below, :host([narrow]) .below { grid-column: 1 / -1; grid-row: 3; }
:host([range][narrow]) { grid-template-columns: auto minmax(0, 1fr) auto; }
:host([range][narrow]) .name, :host([range][narrow]) .above, :host([range][narrow]) .rail, :host([range][narrow]) .below { grid-column: 1 / -1; }
:host([range][narrow]) .rail { grid-row: 3; }
:host([range][narrow]) .below { grid-row: 4; }
:host([range][narrow]) .box { grid-row: 5; }
:host([compact]) { display: block; }
:host([compact]) .name, :host([compact]) .box, :host([compact]) .below { display: none; }
:host([disabled]) { opacity: 0.55; }
:host([disabled]) .rail { cursor: default; --c: var(--dim); --map: var(--dim); }
`;

interface Track {
  values: number[];
  end: number;
  val(q: number): number;
  pos(v: number): number;
  x(q: number): number;
  q(x: number): number;
}

function places(given: (number | undefined)[]): number[] {
  const end = given.length - 1;
  const x = given.map((at, i) => (i === 0 ? 0 : i === end ? 1 : at));
  let last = 0;
  for (let i = 1; i <= end; i++) {
    const at = x[i];
    if (at === undefined) continue;
    if (!(at > x[last]! && at < 1) && i < end) {
      x[i] = undefined;
      continue;
    }
    for (let j = last + 1; j < i; j++) x[j] = x[last]! + ((at - x[last]!) * (j - last)) / (i - last);
    last = i;
  }
  return x as number[];
}

function track(values: number[], log: boolean, given: (number | undefined)[] = []): Track {
  const end = values.length - 1;
  const at = places(values.map((_, i) => given[i]));
  const geometric = (i: number) => log && values[i]! > 0;
  return {
    values,
    end,
    val(q) {
      if (!(q > 0)) return values[0]!;
      if (q >= end) return values[end]!;
      const i = Math.floor(q);
      const t = q - i;
      const a = values[i]!;
      const b = values[i + 1]!;
      if (t === 0) return a;
      const v = geometric(i) ? Math.exp(Math.log(a) + t * (Math.log(b) - Math.log(a))) : a + t * (b - a);
      return Math.min(b, Math.max(a, v));
    },
    pos(v) {
      if (!(v > values[0]!)) return 0;
      if (v >= values[end]!) return end;
      let i = 0;
      while (v >= values[i + 1]!) i++;
      const a = values[i]!;
      const b = values[i + 1]!;
      return i + (geometric(i) ? (Math.log(v) - Math.log(a)) / (Math.log(b) - Math.log(a)) : (v - a) / (b - a));
    },
    x(q) {
      const i = Math.min(end - 1, Math.floor(q));
      return at[i]! + (q - i) * (at[i + 1]! - at[i]!);
    },
    q(x) {
      if (!(x > 0)) return 0;
      if (x >= 1) return end;
      let i = 0;
      while (x >= at[i + 1]!) i++;
      return i + (x - at[i]!) / (at[i + 1]! - at[i]!);
    },
  };
}

function parseNumber(text: string, unit: string): number | null {
  let t = String(text).replace(/[−‒]/g, '-').replace(/[\s,]/g, '');
  const u = unit.replace(/\s/g, '');
  if (u && t.endsWith(u)) t = t.slice(0, -u.length);
  t = t.replace(/[×x*]10(\^?)([⁻⁺]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+|[+-]?\d+)$/, (_, _caret: string, power: string) => 'e' + [...power].map((c) => SUPERSCRIPT[c] ?? c).join(''));
  return NUMBER.test(t) ? Number(t) : null;
}

const RANGE_DIGITS = 4;
const smooth = (k: number) => k * k * (3 - 2 * k);
const spring = (u: number) => 1 + 3.2 * (u - 1) ** 3 + 2.2 * (u - 1) ** 2;
const Base = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;

interface Dock {
  j: number;
  el: HTMLSpanElement;
  d: number;
  to: number;
  from: number;
  t0: number;
  key: string;
}

function decimalsOf(step: number): number {
  const [digits, exponent] = step.toExponential().split('e');
  return Math.min(100, Math.max(0, (digits!.split('.')[1]?.length ?? 0) - Number(exponent)));
}

/**
 * The class of the `<tycho-slider>` element, the one slider of the viewer, of tycho.observer, and of the tools built on the runtime.
 *
 * The label, the track, and the box with the typed value are displayed in one row. The label is never cut or covered. When the label on one
 * line, a track of 96 px, and the box do not fit in the width of the slider, the label and the box are displayed above the track, and the
 * attribute `narrow` is set. The label then takes the width that the box leaves and wraps onto further lines. The attribute `stacked` asks
 * for this form at any width, e.g. for a slider with many stops whose names need the full width. The sliders of a `<tycho-slider-group>` share the column of their labels, so that their tracks start at one place, and the group
 * decides the form of all of them together. An element with the attribute `slot="info"`, e.g. a `<tycho-info>`, is displayed after the label.
 *
 * The thumb snaps onto the stops, whose docking dots are placed at even distances along the track, unless a stop gives its place `at`, and
 * whose names are printed in a second row under the track. The name of the stop on which the thumb is docked is bright. The ends have neither a docking dot nor a name, unless a
 * stop is given at `min` or at `max`. Between two neighboring docking points, the values are spaced evenly, or evenly in their logarithm when
 * `scale` is `log`. When the thumb comes onto a docking dot, the thumb and the dot are merged into one. The box is as wide as the widest value
 * that the slider can show, so that nothing moves while the thumb runs.
 *
 * The filled part of the track and the thumb are displayed in `--tone`, a color that a page may set, or else in the accent of the page. A slider
 * given a {@link TychoSliderElement.colormap} displays the filled part of its track in that colormap along the range, and its thumb in the color of
 * its value. Only the thumb takes the color of the value. A docking dot looks the same on the filled and on the empty part of the track.
 *
 * A slider with the attribute `range` has two thumbs, which cannot cross, and two boxes. The lower value, {@link TychoSliderElement.low}, is
 * written in a box at the left of the track, and the upper value, `value`, in a box at the right. A pointer moves the thumb nearest to it.
 * The label is displayed above the track, and an element with the attribute `slot="above"`, e.g. a histogram, between the label and the track,
 * as wide as the track.
 *
 * A slider with the attribute `exact` keeps a typed value, or a value set through a property, with all its digits, and rounds only the value
 * of a drag or of a key to its step. The box still shows a fixed count of decimals, given by `decimals` or `format`.
 *
 * Events `input` are fired while the value changes, and an event `change` when a value is committed by a drag, a key, or the typed value.
 * Each event is a `CustomEvent` with a {@link SliderDetail}. A value set through the property `value` does not fire an event.
 *
 * @example
 * ```html
 * <tycho-slider-group>
 *   <tycho-slider label="Semi-major axis, a" unit="DU" min="0.02" max="5" step="0.0001" value="0.3"></tycho-slider>
 *   <tycho-slider label="Tolerance" min="1e-14" max="1e-6" scale="log" value="1e-12">
 *     <tycho-info slot="info" text="The relative tolerance of the integrator."></tycho-info>
 *   </tycho-slider>
 * </tycho-slider-group>
 * ```
 *
 * @example
 * ```js
 * sigma.stops = [{ value: 0, label: 'S2BP' }, { value: 1, label: 'Earth–Moon' }];
 * mu.setAttribute('stacked', '');
 * mu.stops = systems.map((s) => ({ value: s.mu, label: s.name }));
 * member.colormap = { name: 'turbo' };
 * ```
 */
export class TychoSliderElement extends Base {
  static readonly observedAttributes = [
    'min',
    'max',
    'value',
    'step',
    'scale',
    'label',
    'unit',
    'decimals',
    'snap',
    'disabled',
    'colormap',
    'stacked',
    'narrow',
    'range',
    'exact',
  ];

  private _min = 0;
  private _max = 1;
  private _value = 0;
  private _step = 0;
  private _scale: SliderScale = 'linear';
  private _stops: SliderStop[] = [];
  private _label = '';
  private _unit = '';
  private _units: string[] = [];
  private _decimals: number | null = null;
  private _format: ((value: number) => string) | null = null;
  private _parse: ((text: string) => number | null) | null = null;
  private _snap = SNAP_PX;
  private _colormap: SliderColormap | null = null;
  private background: string | undefined;
  private _chars: number | null = null;
  private kept: { value: number; label: string }[] = [];
  private ends: [string | null, string | null] = [null, null];
  private tint = '';
  private ramp = 0;
  private tr: Track = track([0, 1], false);
  private q = 0;
  private _low = 0;
  private ql = 0;
  private active: 0 | 1 = 1;
  private dirty = true;
  private editing = [false, false];
  private dragged: boolean | null = null;
  private press: [number, number] | null = null;
  private docks: Dock[] = [];
  private names: (HTMLSpanElement | null)[] = [];
  private docked = -1;
  private raf = 0;
  private held = 0;
  private w = 0;
  private r = 9;
  private readonly root: ShadowRoot;
  private readonly nameEl: HTMLSpanElement;
  private readonly labelEl: HTMLSpanElement;
  private readonly variants: HTMLSpanElement;
  private readonly ruler: HTMLSpanElement;
  private readonly box: HTMLInputElement;
  private readonly rail: HTMLDivElement;
  private readonly fill: HTMLSpanElement;
  private readonly thumb: HTMLSpanElement;
  private readonly lowBox: HTMLInputElement;
  private readonly lowThumb: HTMLSpanElement;
  private readonly above: HTMLDivElement;
  private readonly below: HTMLDivElement;
  private readonly resize: ResizeObserver | null;
  private readonly reduced: MediaQueryList | null;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string) => {
      const n = document.createElement(tag);
      n.className = cls;
      return n;
    };
    this.nameEl = make('span', 'name');
    this.labelEl = make('span', 'label');
    this.variants = make('span', 'variants');
    this.variants.append(this.labelEl);
    const info = document.createElement('slot');
    info.name = 'info';
    this.ruler = make('span', 'ruler');
    this.nameEl.append(this.variants, info, this.ruler);
    const box = (cls: string) => {
      const b = ignoreAutofill(make('input', cls));
      b.inputMode = 'decimal';
      b.spellcheck = false;
      return b;
    };
    const thumb = (cls: string) => {
      const t = make('span', cls);
      t.setAttribute('role', 'slider');
      t.tabIndex = 0;
      return t;
    };
    this.box = box('box');
    this.lowBox = box('box low');
    this.rail = make('div', 'rail');
    const line = make('span', 'track');
    this.fill = make('span', 'fill');
    this.thumb = thumb('thumb at');
    this.lowThumb = thumb('thumb low at');
    this.rail.append(line, this.fill, this.thumb);
    this.above = make('div', 'above');
    const above = document.createElement('slot');
    above.name = 'above';
    this.above.append(above);
    this.below = make('div', 'below');
    this.root.append(partStyle(SLIDER_CSS), this.nameEl, this.above, this.rail, this.box, this.below);
    this.reduced = typeof matchMedia === 'undefined' ? null : matchMedia('(prefers-reduced-motion: reduce)');
    this.resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.layout(true));
    this.listen();
  }

  connectedCallback(): void {
    this.layout(true);
    this.sync();
    this.resize?.observe(this.rail);
  }

  disconnectedCallback(): void {
    this.resize?.disconnect();
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.held) cancelAnimationFrame(this.held);
    this.held = 0;
  }

  attributeChangedCallback(name: string, _old: string | null, text: string | null): void {
    const n = text === null ? NaN : Number(text);
    if (name === 'min' && Number.isFinite(n)) this.min = n;
    else if (name === 'max' && Number.isFinite(n)) this.max = n;
    else if (name === 'value' && Number.isFinite(n)) this.value = n;
    else if (name === 'step') this.step = Number.isFinite(n) ? n : 0;
    else if (name === 'scale') this.scale = text === 'log' ? 'log' : 'linear';
    else if (name === 'label') this.label = text ?? '';
    else if (name === 'unit') this.unit = text ?? '';
    else if (name === 'decimals') this.decimals = Number.isFinite(n) ? n : null;
    else if (name === 'snap') this.snap = Number.isFinite(n) ? n : SNAP_PX;
    else if (name === 'disabled') this.sync();
    else if (name === 'colormap') this.colormap = text ? { name: text as ColormapId } : null;
    else if (name === 'stacked') this.fitRow();
    else if (name === 'narrow') this.reflow();
    else if (name === 'range') this.change(() => this.sync());
    else if (name === 'exact') this.change(() => undefined);
  }

  private reflow(): void {
    const resize = this.resize;
    if (resize === null || !this.isConnected) return;
    resize.unobserve(this.rail);
    if (this.held) cancelAnimationFrame(this.held);
    this.held = requestAnimationFrame(() => {
      this.held = 0;
      if (this.isConnected) resize.observe(this.rail);
    });
    this.layout();
  }

  /** The lower bound. */
  get min(): number {
    return this._min;
  }
  set min(v: number) {
    if (v !== this._min) this.change(() => (this._min = v));
  }

  /** The upper bound. */
  get max(): number {
    return this._max;
  }
  set max(v: number) {
    if (v !== this._max) this.change(() => (this._max = v));
  }

  /** The value, clamped to the bounds when it is set, and rounded to the step unless the slider is {@link exact}. */
  get value(): number {
    this.ensure();
    return this._value;
  }
  set value(v: number) {
    this.ensure();
    const next = Math.max(this.taken(Number(v)), this.range ? this._low : -Infinity);
    if (next === this._value && this.q === this.tr.pos(next) && (this.editing[1] || this.box.value === this.text(next))) return;
    this._value = next;
    this.q = this.tr.pos(next);
    this.render(false);
  }

  /** Whether the slider has two thumbs, for a lower and an upper value. The attribute is `range`. */
  get range(): boolean {
    return this.hasAttribute('range');
  }
  set range(v: boolean) {
    this.toggleAttribute('range', v);
  }

  /** The lower value of a slider with the attribute `range`, which is never above `value`. */
  get low(): number {
    this.ensure();
    return this._low;
  }

  /** The lower and the upper value of a slider with the attribute `range`, set together in either order. */
  get values(): [number, number] {
    this.ensure();
    return [this._low, this._value];
  }
  set values(v: readonly [number, number]) {
    this.ensure();
    const [a, b] = [this.taken(Number(v[0])), this.taken(Number(v[1]))];
    this._low = Math.min(a, b);
    this._value = Math.max(a, b);
    this.ql = this.tr.pos(this._low);
    this.q = this.tr.pos(this._value);
    this.render(false);
  }

  /** The distance between two neighboring values that the slider may take, or 0 when any value may be taken. */
  get step(): number {
    return this._step;
  }
  set step(v: number) {
    if (v !== this._step) this.change(() => (this._step = v > 0 ? v : 0));
  }

  /** Whether a typed value and a value set through a property are kept with all their digits, and not rounded to the step. The attribute is `exact`. */
  get exact(): boolean {
    return this.hasAttribute('exact');
  }
  set exact(v: boolean) {
    this.toggleAttribute('exact', v);
  }

  /** The scale between two neighboring docking dots, `linear` or `log`. */
  get scale(): SliderScale {
    return this._scale;
  }
  set scale(v: SliderScale) {
    if (v !== this._scale) this.change(() => (this._scale = v));
  }

  /** The stops, in increasing order of value. A stop at a bound gives that end its docking dot and its name. Stops outside the bounds are left out. */
  get stops(): readonly SliderStop[] {
    return this._stops;
  }
  set stops(v: readonly SliderStop[]) {
    this.change(() => (this._stops = v.map((s) => ({ value: s.value, label: s.label, at: s.at }))));
  }

  /** The label, written at the left of the track. */
  get label(): string {
    return this._label;
  }
  set label(v: string) {
    if (v !== this._label) this.change(() => (this._label = v));
  }

  /** The unit of the value, written in square brackets after the label. */
  get unit(): string {
    return this._unit;
  }
  set unit(v: string) {
    if (v !== this._unit) this.change(() => (this._unit = v));
  }

  /** The units that {@link unit} may be switched between, e.g. `['DU', 'km']`, so that the label keeps the width of the longest one. */
  get units(): string[] {
    return [...this._units];
  }
  set units(v: string[]) {
    if (v.join('\n') !== this._units.join('\n')) this.change(() => (this._units = [...v]));
  }

  /** The count of decimals of the typed value, or `null` for a count that follows from the bounds and the step. */
  get decimals(): number | null {
    return this._decimals;
  }
  set decimals(v: number | null) {
    if (v !== this._decimals) this.change(() => (this._decimals = v));
  }

  /** The function with which values are written into the box, the names of the stops without a label, and the text read by screen readers. */
  get format(): ((value: number) => string) | null {
    return this._format;
  }
  set format(v: ((value: number) => string) | null) {
    this.change(() => (this._format = v));
  }

  /**
   * The function with which a typed text is read as a value, returning `null` when the text is not a value. By default, numbers such as
   * `3e-6`, `3×10⁻⁶`, and `−1` are read.
   */
  get parse(): ((text: string) => number | null) | null {
    return this._parse;
  }
  set parse(v: ((text: string) => number | null) | null) {
    this._parse = v;
  }

  /** The distance in px within which a dragged thumb is snapped onto a stop or a bound. */
  get snap(): number {
    return this._snap;
  }
  set snap(v: number) {
    this._snap = Math.max(0, v);
  }

  /** Whether the slider is disabled. A disabled slider is kept in its place and at its size. */
  get disabled(): boolean {
    return this.hasAttribute('disabled');
  }
  set disabled(v: boolean) {
    this.toggleAttribute('disabled', v);
  }

  /**
   * The count of characters for which the box is wide, or `null` for the widest value that the slider can show. A page sets it when the
   * values of the slider change with its data, so that the box and the track keep their widths.
   */
  get chars(): number | null {
    return this._chars;
  }
  set chars(v: number | null) {
    if (v !== this._chars) this.change(() => (this._chars = v !== null && v > 0 ? Math.ceil(v) : null));
  }

  /** Whether the label and the box are displayed above the track, which then takes the full width, at any width. The attribute is `stacked`. */
  get stacked(): boolean {
    return this.hasAttribute('stacked');
  }
  set stacked(v: boolean) {
    this.toggleAttribute('stacked', v);
  }

  /**
   * The colormap in which the filled part of the track is displayed along the range, with the thumb in the color of its value, or `null` for
   * one color. The name is one of the colormaps of the runtime, e.g. `plasma`, or a list of at least two `#rrggbb` colors at equal steps. The
   * attribute `colormap` takes the name of a colormap of the runtime. A name or a list that is not a colormap gives one color. The track of a
   * list takes a color of the list every 2 px, and every color when the list is shorter. It is painted again only when its width changes. A page
   * whose background changes sets the colormap again, as the colors of the runtime depend on the background.
   */
  get colormap(): SliderColormap | null {
    return this._colormap;
  }
  set colormap(v: SliderColormap | null) {
    this._colormap = v === null || !isColormap(v.name) ? null : { name: v.name, range: v.range ?? [0, 1] };
    this.paintMap();
    this.render(false);
  }

  /** Whether only the track is displayed, without the label, the box, and the names of the stops. The attribute is `compact`. */
  get compact(): boolean {
    return this.hasAttribute('compact');
  }
  set compact(v: boolean) {
    this.toggleAttribute('compact', v);
  }

  private change(apply: () => unknown): void {
    apply();
    this.dirty = true;
    queueMicrotask(() => this.ensure());
  }

  private text(v: number): string {
    if (this._format !== null) return this._format(v);
    if (this.range) return formatNumber(v, RANGE_DIGITS);
    if (this._decimals === null && this._scale === 'log') {
      const small = v !== 0 && (Math.abs(v) < 1e-3 || Math.abs(v) >= 1e4);
      return small ? v.toExponential(3).replace('e+', 'e').replace(/-/g, '−') : formatNumber(v, 4);
    }
    return formatNumber(v, undefined, this._decimals ?? sliderDecimals(this._min, this._max, this._step));
  }

  private inside(v: number): number {
    return Math.min(this._max, Math.max(this._min, Number.isFinite(v) ? v : this._min));
  }

  private taken(v: number): number {
    return this.exact ? this.inside(v) : this.fit(v);
  }

  private fit(v: number): number {
    const { _min: lo, _max: hi, _step: step } = this;
    const x = this.inside(v);
    if (step <= 0) return x;
    const onStep = Math.min(hi, Number((lo + Math.round((x - lo) / step) * step).toFixed(Math.max(decimalsOf(step), decimalsOf(lo)))));
    return Math.abs(hi - x) < Math.abs(onStep - x) ? hi : onStep;
  }

  private ensure(): void {
    if (!this.dirty) return;
    this.dirty = false;
    const lo = this._min;
    const hi = this._max > lo ? this._max : lo + 1;
    const named = (s: SliderStop) => s.label ?? this.text(s.value);
    const inside = this._stops.filter((s) => s.value > lo && s.value < hi).sort((a, b) => a.value - b.value);
    const kept = inside.filter((s, i) => i === 0 || s.value > inside[i - 1]!.value);
    this.kept = kept.map((s) => ({ value: s.value, label: named(s) }));
    const atEnd = (v: number) => this._stops.find((s) => s.value === v);
    this.ends = [atEnd(lo), atEnd(this._max)].map((s) => (s === undefined ? null : named(s))) as [string | null, string | null];
    this.tr = track([lo, ...this.kept.map((s) => s.value), hi], this._scale === 'log', [0, ...kept.map((s) => s.at), 1]);
    this._value = this.taken(this._value);
    this.q = this.tr.pos(this._value);
    const range = this.range;
    this.box.inputMode = this.lowBox.inputMode = lo < 0 ? 'text' : 'decimal';
    this._low = Math.min(this.taken(this._low), this._value);
    this.ql = this.tr.pos(this._low);
    if (range && !this.lowThumb.isConnected) {
      this.rail.insertBefore(this.lowThumb, this.thumb);
      this.root.insertBefore(this.lowBox, this.above);
    } else if (!range && this.lowThumb.isConnected) {
      this.lowThumb.remove();
      this.lowBox.remove();
    }
    const name = this._unit ? `${this._label} [${this._unit}]` : this._label;
    writeLabel(this.labelEl, name);
    const others = this._units.filter((u) => u !== this._unit).map((u) => `${this._label} [${u}]`);
    const alts = others.map((text) => {
      const a = document.createElement('span');
      a.className = 'alt';
      a.setAttribute('aria-hidden', 'true');
      writeLabel(a, text);
      return a;
    });
    this.variants.replaceChildren(this.labelEl, ...alts);
    this.ruler.replaceChildren(
      ...[name, ...others].map((text) => {
        const r = document.createElement('span');
        writeLabel(r, text);
        return r;
      }),
    );
    const ends = range ? [`${name}, lowest`, `${name}, highest`] : [name, name];
    for (const [k, part] of [this.lowBox, this.lowThumb, this.box, this.thumb].entries()) part.setAttribute('aria-label', plainLabel(ends[k >> 1]!));
    for (const t of [this.lowThumb, this.thumb]) {
      t.setAttribute('aria-valuemin', String(lo));
      t.setAttribute('aria-valuemax', String(this._max));
    }
    const samples = [lo, this._max, ...this.kept.map((s) => s.value)];
    for (let i = 0; i <= SAMPLES_FOR_WIDTH; i++) samples.push(this.fit(this.tr.val((i / SAMPLES_FOR_WIDTH) * this.tr.end)));
    const widest = this._chars ?? samples.reduce((n, x) => Math.max(n, this.text(x).length), 1);
    for (const b of [this.box, this.lowBox]) b.style.setProperty('--chars', String(widest));
    this.rail.querySelectorAll('.dk').forEach((d) => d.remove());
    this.docks = this.tr.values.flatMap((_, j) => {
      if (this.nameAt(j) === null) return [];
      const e = document.createElement('span');
      e.className = 'dk at';
      e.style.setProperty('--x', String(this.tr.x(j)));
      e.append(document.createElement('b'));
      this.rail.insertBefore(e, this.thumb);
      return [{ j, el: e, d: NaN, to: NaN, from: 0, t0: 0, key: '' }];
    });
    this.names = this.tr.values.map((_, j) => {
      const name = this.nameAt(j);
      if (name === null) return null;
      const s = document.createElement('span');
      writeLabel(s, name);
      return s;
    });
    this.below.replaceChildren(...this.names.filter((n) => n !== null));
    this.docked = -1;
    this.paintMap();
    this.layout(true);
  }

  private nameAt(j: number): string | null {
    if (j === 0) return this.ends[0];
    if (j === this.tr.end) return this.ends[1];
    return this.kept[j - 1]!.label;
  }

  /** The widths in px of the label with its info icon and of the box, which decide whether a row fits. Read by `<tycho-slider-group>`. */
  measure(): [number, number] {
    return [this.nameEl.offsetWidth - this.variants.offsetWidth + this.ruler.scrollWidth, this.box.offsetWidth];
  }

  private fitRow(): void {
    const group = this.parentElement;
    if (group !== null && group.localName === GROUP_TAG) return (group as TychoSliderGroupElement).fit();
    if (this.clientWidth === 0) return;
    const [name, box] = this.measure();
    const beside = this.range ? box : name;
    this.toggleAttribute('narrow', !this.compact && ((this.stacked && !this.range) || beside + box + TRACK_MIN_PX + 2 * GAP_PX > this.clientWidth));
  }

  private paintMap(changed = true): void {
    const map = this._colormap;
    if (map === null) {
      this.rail.style.removeProperty('--ramp');
      this.rail.style.removeProperty('--tint');
      this.tint = '';
      this.ramp = 0;
      return;
    }
    const listed = typeof map.name === 'string' ? 0 : map.name.length - 1;
    const steps = Math.max(GRADIENT_STOPS, Math.min(listed, Math.ceil((this.w - 2 * this.r) / PX_PER_LISTED_COLOR)));
    const background = cssColorHex(getComputedStyle(this.thumb).backgroundColor) ?? undefined;
    if (!changed && steps === this.ramp && background === this.background) return;
    this.ramp = steps;
    this.background = background;
    const [from, to] = map.range ?? [0, 1];
    const colors = Array.from({ length: steps + 1 }, (_, k) => colormapCss(map.name, from + ((to - from) * k) / steps, background));
    this.rail.style.setProperty('--ramp', `linear-gradient(to right, ${colors.join(', ')})`);
    this.tint = '';
  }

  private layout(resized = false): void {
    if (this.dirty) return this.ensure();
    if (resized) this.fitRow();
    this.w = this.rail.clientWidth;
    this.r = this.thumb.offsetWidth / 2 || this.r;
    this.paintMap(false);
    const rows: [number, number][][] = [];
    let used = 1;
    const order = [0, this.tr.end, ...this.names.map((_, j) => j).slice(1, -1)];
    for (const j of order) {
      const s = this.names[j];
      if (s === null || s === undefined || s.textContent === '') continue;
      const sw = s.offsetWidth;
      const c = this.r + (this.w - 2 * this.r) * this.tr.x(j);
      const left = Math.max(0, Math.min(this.w - sw, c - sw / 2));
      let row = 0;
      while ((rows[row] ?? []).some(([a, b]) => left < b + LABEL_GAP_PX && left + sw > a - LABEL_GAP_PX)) row++;
      (rows[row] ??= []).push([left, left + sw]);
      s.style.left = `${left.toFixed(1)}px`;
      s.style.top = `${row * ROW_PX}px`;
      used = Math.max(used, row + 1);
    }
    this.below.style.height = this.below.childElementCount > 0 ? `${used * ROW_PX + 2}px` : '';
    for (const o of this.docks) o.to = NaN;
    this.render(false);
  }

  private sync(): void {
    const off = this.disabled;
    for (const t of [this.thumb, this.lowThumb]) {
      t.tabIndex = off ? -1 : 0;
      if (off) t.setAttribute('aria-disabled', 'true');
      else t.removeAttribute('aria-disabled');
    }
    this.box.disabled = this.lowBox.disabled = off;
  }

  private stopAt(q: number): SliderDetail['stop'] {
    const label = Number.isInteger(q) ? this.nameAt(q) : null;
    if (label === null) return null;
    const first = this.ends[0] === null ? 0 : 1;
    if (q === 0) return { value: this._min, label, index: 0 };
    if (q === this.tr.end) return { value: this._max, label, index: first + this.kept.length };
    return { ...this.kept[q - 1]!, index: first + q - 1 };
  }

  private render(animate: boolean): void {
    const q = this.q;
    const p = this.tr.x(q).toFixed(5);
    this.fill.style.setProperty('--p', p);
    this.thumb.style.setProperty('--x', p);
    const map = this._colormap;
    if (map !== null) {
      const [from, to] = map.range ?? [0, 1];
      const tint = colormapCss(map.name, from + (to - from) * Number(p), this.background);
      if (tint !== this.tint) this.rail.style.setProperty('--tint', (this.tint = tint));
    }
    const told = (thumb: HTMLSpanElement, box: HTMLInputElement, editing: boolean, v: number, at: number) => {
      const shown = this.text(v);
      const stop = this.stopAt(at);
      thumb.setAttribute('aria-valuenow', String(v));
      thumb.setAttribute('aria-valuetext', shown.trim() + (this._unit ? ` ${plainLabel(this._unit)}` : '') + (stop ? ` (${plainLabel(stop.label)})` : ''));
      if (!editing && box.value !== shown) box.value = shown;
    };
    told(this.thumb, this.box, this.editing[1]!, this._value, q);
    if (this.range) {
      const p0 = this.tr.x(this.ql).toFixed(5);
      this.fill.style.setProperty('--p0', p0);
      this.lowThumb.style.setProperty('--x', p0);
      told(this.lowThumb, this.lowBox, this.editing[0]!, this._low, this.ql);
    } else this.fill.style.removeProperty('--p0');
    const at = Number.isInteger(q) ? q : -1;
    if (this.docked !== at) {
      if (this.docked >= 0) this.names[this.docked]?.classList.remove('on');
      if (at >= 0) this.names[at]?.classList.add('on');
      this.docked = at;
    }
    if (this.w > 0) this.aim(animate);
  }

  private aim(animate: boolean): void {
    const span = this.w - 2 * this.r;
    const R = this.r * 2.8;
    const tx = span * this.tr.x(this.q);
    const at = Number.isInteger(this.q) ? this.q : -1;
    const still = this.reduced?.matches === true;
    for (const o of this.docks) {
      let to = Math.max(-R, Math.min(R, tx - span * this.tr.x(o.j)));
      if (still) to = o.j === at ? 0 : to < 0 ? -R : R;
      if (to === o.to) continue;
      o.to = to;
      if (animate && !still && !Number.isNaN(o.d)) {
        o.from = o.d;
        o.t0 = performance.now();
      } else {
        o.t0 = 0;
        o.d = to;
      }
    }
    this.tick();
  }

  private tick(): void {
    const t = performance.now();
    const R = this.r * 2.8;
    let busy = false;
    let best: { d: number; s: number } | null = null;
    for (const o of this.docks) {
      if (o.t0) {
        const u = Math.min(1, (t - o.t0) / CAPTURE_MS);
        o.d = u >= 1 ? o.to : o.from + (o.to - o.from) * spring(u);
        if (u >= 1) o.t0 = 0;
        else busy = true;
      }
      const s = smooth(Math.max(0, 1 - Math.abs(o.d) / R));
      const key = o.d.toFixed(2);
      if (key !== o.key) {
        o.key = key;
        o.el.style.setProperty('--s', s.toFixed(3));
      }
      if (best === null || Math.abs(o.d) < Math.abs(best.d)) best = { d: o.d, s };
    }
    if (best !== null) {
      this.thumb.style.setProperty('--td', best.d.toFixed(2));
      this.thumb.style.setProperty('--ts', best.s.toFixed(3));
    }
    if (busy && !this.raf)
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        this.tick();
      });
  }

  private emit(type: 'input' | 'change'): void {
    const detail: SliderDetail = { value: this._value, ...(this.range ? { low: this._low } : {}), stop: this.stopAt(this.active ? this.q : this.ql) };
    if (type === 'input' && this.dragged === false) this.dragged = true;
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }

  private move(q: number, animate: boolean, events: ('input' | 'change')[]): void {
    q = Math.max(0, Math.min(this.tr.end, q));
    let v = Number.isInteger(q) ? this.tr.values[q]! : this.tr.val(q);
    if (this._step > 0 && !(Number.isInteger(q) && q > 0 && q < this.tr.end)) {
      v = this.fit(v);
      q = this.tr.pos(v);
    }
    if (!Number.isInteger(q)) {
      v = this.shown(v);
      q = this.tr.pos(v);
    }
    const lower = this.range && this.active === 0;
    if (lower && q > this.q) [q, v] = [this.q, this._value];
    if (this.range && !lower && q < this.ql) [q, v] = [this.ql, this._low];
    const before = lower ? this._low : this._value;
    if (before === v && (lower ? this.ql : this.q) === q) return;
    if (lower) [this._low, this.ql] = [v, q];
    else [this._value, this.q] = [v, q];
    this.render(animate);
    if (before !== v) for (const type of events) this.emit(type);
  }

  private read(text: string): number | null {
    return this._parse !== null ? this._parse(text) : parseNumber(text, plainLabel(this._unit));
  }

  private shown(v: number): number {
    if (!this.range || this._step > 0 || v <= this._min || v >= this._max) return v;
    const text = this.text(v);
    const read = this.read(text);
    return read === null || !Number.isFinite(read) ? v : Math.min(this._max, Math.max(this._min, read));
  }

  private stepped(v: number, sign: number): number | null {
    const text = this.text(v);
    const read = this.read(text);
    if (read === null) return null;
    const plain = text.replace(/−/g, '-').trim();
    const [mantissa, power] = plain.toLowerCase().split('e') as [string, string | undefined];
    const decimals = mantissa.split('.')[1]?.replace(/\D.*$/, '').length ?? 0;
    const unit = 10 ** ((power === undefined ? 0 : Number(power.replace(/[^\d+-].*$/, ''))) - decimals);
    return Number((read + sign * unit).toPrecision(12));
  }

  private qAt(clientX: number): number {
    const b = this.rail.getBoundingClientRect();
    return this.tr.q((clientX - b.left - this.r) / (b.width - 2 * this.r));
  }

  private fromX(clientX: number, first: boolean): void {
    const b = this.rail.getBoundingClientRect();
    const span = b.width - 2 * this.r;
    const x = Math.max(0, Math.min(1, (clientX - b.left - this.r) / span));
    let to = this.tr.q(x);
    const gap = (j: number) => Math.abs(this.tr.x(j) - x) * span;
    const near = gap(Math.floor(to)) < gap(Math.ceil(to)) ? Math.floor(to) : Math.ceil(to);
    if (gap(near) <= this._snap) to = near;
    this.move(to, first || Number.isInteger(this.q) !== Number.isInteger(to), ['input']);
  }

  private keyTo(key: string, shift: boolean): number | null {
    const { end } = this.tr;
    const q = this.active ? this.q : this.ql;
    const value = this.active ? this._value : this._low;
    if (key === 'Home') return 0;
    if (key === 'End') return end;
    const page = ({ PageUp: 1, PageDown: -1 } as Record<string, number>)[key];
    if (page !== undefined) {
      if (end > 1) return page > 0 ? Math.min(end, Math.floor(q) + 1) : Math.max(0, Math.ceil(q) - 1);
      const tenth = Math.max(0, Math.min(1, q + page / 10));
      if (this._step === 0) return tenth;
      const step = this.tr.pos(this.fit(value + page * this._step));
      return page > 0 ? Math.max(tenth, step) : Math.min(tenth, step);
    }
    const sign = ({ ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 } as Record<string, number>)[key];
    if (sign === undefined) return null;
    const crossed = sign > 0 ? Math.floor(q) + 1 : Math.ceil(q) - 1;
    if (this._step > 0) {
      const p = this.tr.pos(this.fit(value + sign * this._step * (shift ? 10 : 1)));
      return crossed > 0 && crossed < end && (sign > 0 ? p > crossed : p < crossed) ? crossed : p;
    }
    const x = Math.max(0, Math.min(1, this.tr.x(q) + sign / (shift ? 10 : 100)));
    if (crossed < 0 || crossed > end) return this.tr.q(x);
    const left = sign * (this.tr.x(crossed) - x) * (this.w - 2 * this.r);
    return left <= this._snap ? crossed : this.tr.q(x);
  }

  private commitTyped(side: 0 | 1): void {
    if (!this.editing[side]) return;
    this.editing[side] = false;
    const box = side ? this.box : this.lowBox;
    const typed = this.read(box.value);
    this.commit(side, typed);
  }

  private commit(side: 0 | 1, typed: number | null): void {
    const box = side ? this.box : this.lowBox;
    const before = side ? this._value : this._low;
    const shown = this.text(before);
    if (typed === null || !Number.isFinite(typed)) {
      box.value = shown;
      return;
    }
    const seen = this.text(this.taken(typed));
    if (this.exact ? typed === this.read(shown) : seen === shown) {
      box.value = shown;
      return;
    }
    const fitted = this.exact
      ? this.taken(typed)
      : seen === this.text(this._min)
        ? this._min
        : seen === this.text(this._max)
          ? this._max
          : this.shown(this.taken(typed));
    const v = !this.range ? fitted : side ? Math.max(fitted, this._low) : Math.min(fitted, this._value);
    this.active = side;
    if (side) [this._value, this.q] = [v, this.tr.pos(v)];
    else [this._low, this.ql] = [v, this.tr.pos(v)];
    box.value = this.text(v);
    this.render(true);
    if (before !== v) {
      this.emit('input');
      this.emit('change');
    }
  }

  private listen(): void {
    const rail = this.rail;
    const seek = (from: number, to: number) => {
      if (this.range) {
        const at = this.qAt(from);
        const [dl, dh] = [Math.abs(at - this.ql), Math.abs(at - this.q)];
        this.active = dl < dh || (dl === dh && at < this.q) ? 0 : 1;
      } else this.active = 1;
      (this.active ? this.thumb : this.lowThumb).focus({ preventScroll: true });
      this.fromX(to, true);
    };
    rail.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || this.disabled) return;
      e.preventDefault();
      e.stopPropagation();
      rail.setPointerCapture(e.pointerId);
      this.dragged = false;
      this.press = e.pointerType === 'mouse' ? null : [e.clientX, e.clientY];
      if (this.press === null) seek(e.clientX, e.clientX);
    });
    rail.addEventListener('pointermove', (e) => {
      if (!rail.hasPointerCapture(e.pointerId)) return;
      const p = this.press;
      if (p === null) return this.fromX(e.clientX, false);
      const [dx, dy] = [Math.abs(e.clientX - p[0]), Math.abs(e.clientY - p[1])];
      if (Math.max(dx, dy) < SLOP_PX) return;
      this.press = null;
      if (dx > dy) return seek(p[0], e.clientX);
      this.dragged = null;
      rail.releasePointerCapture(e.pointerId);
    });
    const up = (e: PointerEvent) => {
      if (e.type === 'pointerup' && this.press !== null) seek(this.press[0], this.press[0]);
      this.press = null;
      if (rail.hasPointerCapture(e.pointerId)) rail.releasePointerCapture(e.pointerId);
      const dragged = this.dragged;
      this.dragged = null;
      if (dragged) this.emit('change');
    };
    keepNextTap(rail, { sideways: true });
    rail.addEventListener('pointerup', up);
    rail.addEventListener('pointercancel', up);
    for (const side of [0, 1] as const) {
      (side ? this.thumb : this.lowThumb).addEventListener('keydown', (e) => {
        if (this.disabled) return;
        this.active = side;
        const to = this.keyTo(e.key, e.shiftKey);
        if (to === null) return;
        e.preventDefault();
        e.stopPropagation();
        this.move(to, true, ['input', 'change']);
      });
      const box = side ? this.box : this.lowBox;
      box.addEventListener('pointerdown', (e) => e.stopPropagation());
      box.addEventListener('input', (e) => {
        e.stopPropagation();
        this.editing[side] = true;
      });
      box.addEventListener('change', (e) => e.stopPropagation());
      box.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          this.commitTyped(side);
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          this.editing[side] = false;
          this.commit(side, this.stepped(side ? this._value : this._low, e.key === 'ArrowUp' ? 1 : -1));
        } else if (e.key === 'Escape') {
          e.preventDefault();
          this.editing[side] = false;
          box.value = this.text(side ? this._value : this._low);
        }
      });
      box.addEventListener('blur', () => this.commitTyped(side));
    }
  }
}

const GROUP_TAG = 'tycho-slider-group';

const GROUP_CSS = `
:host { display: grid; grid-template-columns: max-content minmax(${TRACK_MIN_PX}px, 1fr) auto; column-gap: ${GAP_PX}px; row-gap: 6px; align-items: center; min-width: 0; }
:host([hidden]) { display: none; }
:host([narrow]) { grid-template-columns: minmax(0, 1fr) auto; }
::slotted(*) { grid-column: 1 / -1; }
::slotted(tycho-slider:not([compact])) { grid-template-columns: subgrid; }
`;

/**
 * The class of the `<tycho-slider-group>` element, a group of `<tycho-slider>` elements displayed one below the other, whose labels share one
 * column so that their tracks start at one place, and whose boxes share another. When the widest label, a track of 96 px, and the widest box
 * do not fit in the width of the group, or when the group has the attribute `stacked`, each slider of the group displays its label and its box
 * above its track, and the group and its sliders get the attribute `narrow`. The form follows from the width only, never from a value.
 */
export class TychoSliderGroupElement extends Base {
  static readonly observedAttributes = ['stacked'];

  private readonly resize: ResizeObserver | null;
  private held = 0;

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.append(partStyle(GROUP_CSS), document.createElement('slot'));
    this.resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.fit());
  }

  connectedCallback(): void {
    this.resize?.observe(this);
  }

  disconnectedCallback(): void {
    this.resize?.disconnect();
    if (this.held) cancelAnimationFrame(this.held);
    this.held = 0;
  }

  attributeChangedCallback(): void {
    this.fit();
  }

  /** Decides again whether the sliders of the group fit in one row each, e.g. after a label was changed. */
  fit(): void {
    if (this.clientWidth === 0) return;
    const sliders = [...this.children].filter((c): c is TychoSliderElement => c instanceof TychoSliderElement && !c.compact);
    let name = 0;
    let box = 0;
    for (const s of sliders) {
      const [n, b] = s.measure();
      name = Math.max(name, n);
      box = Math.max(box, b);
    }
    const narrow = this.hasAttribute('stacked') || name + box + TRACK_MIN_PX + 2 * GAP_PX > this.clientWidth;
    if (narrow !== this.hasAttribute('narrow')) this.reflow();
    this.toggleAttribute('narrow', narrow);
    for (const s of sliders) s.toggleAttribute('narrow', narrow);
  }

  private reflow(): void {
    const resize = this.resize;
    if (resize === null || !this.isConnected) return;
    resize.unobserve(this);
    if (this.held) cancelAnimationFrame(this.held);
    this.held = requestAnimationFrame(() => {
      this.held = 0;
      if (this.isConnected) resize.observe(this);
    });
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'tycho-slider': TychoSliderElement;
    'tycho-slider-group': TychoSliderGroupElement;
  }
}

export function defineSlider(tag = 'tycho-slider'): void {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get(tag)) customElements.define(tag, TychoSliderElement);
  if (!customElements.get(GROUP_TAG)) customElements.define(GROUP_TAG, TychoSliderGroupElement);
}
