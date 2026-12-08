import { formatNumber } from './readouts.js';
import { partStyle } from './tokens.js';

/** A marked value of a `<tycho-slider>`, on which the thumb snaps. Its label is printed under the track. */
export interface SliderStop {
  value: number;
  label: string;
}

/** The scale of a `<tycho-slider>` between two neighboring docking dots, even in the value or even in its logarithm. */
export type SliderScale = 'linear' | 'log';

/** The detail of the `input` and `change` events of a `<tycho-slider>`, with the stop on which the thumb is docked, or `null`. */
export interface SliderDetail {
  value: number;
  stop: (SliderStop & { index: number }) | null;
}

const SNAP_PX = 8;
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

const SLIDER_CSS = `
:host { display: block; min-width: 0; --thumb: 18px; --rail: 30px; --dot: 8px; --box: 24px; -webkit-tap-highlight-color: transparent; }
:host([hidden]) { display: none; }
@media (pointer: coarse) { :host { --thumb: 24px; --rail: 40px; --dot: 10px; --box: 30px; } }
* { box-sizing: border-box; }
.row { display: flex; align-items: center; gap: 8px; min-width: 0; height: var(--box); font-size: 12px; }
.label { flex: 0 1 auto; min-width: 0; color: var(--dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.box { flex: none; height: var(--box); margin: 0 0 0 auto; padding: 0 6px; font: inherit; font-variant-numeric: lining-nums tabular-nums; color: var(--fg);
  text-align: right; background: var(--surface); border: 1px solid var(--line); border-radius: 4px; }
.box:hover:enabled { border-color: var(--dim); }
.box:focus { outline: none; }
.box:focus-visible { outline: 2px solid var(--fg); outline-offset: 1px; }
.rail { position: relative; height: var(--rail); cursor: pointer; touch-action: pan-y; -webkit-user-select: none; user-select: none; }
.rail > * { position: absolute; pointer-events: none; }
.track, .fill { top: calc(50% - 2px); height: 4px; }
.track { left: calc(var(--thumb) / 2); right: calc(var(--thumb) / 2); background: var(--track); }
.fill { left: calc(var(--thumb) / 2); width: calc((100% - var(--thumb)) * var(--p, 0)); background: var(--tone, var(--accent)); }
.at { left: calc(var(--thumb) / 2 + (100% - var(--thumb)) * var(--x, 0)); top: 50%; }
.thumb { width: var(--thumb); height: var(--thumb); border-radius: 50%; background: var(--bg); border: 2px solid var(--tone, var(--accent));
  pointer-events: auto; z-index: 3; transform: translate(-50%, -50%) translateX(calc(var(--td, 0) * var(--ts, 0) * -1px)); }
.thumb:focus { outline: none; }
.thumb:focus-visible { outline: 2px solid var(--fg); outline-offset: 1px; }
.dk { width: 0; height: 0; z-index: 4; }
.dk b { position: absolute; left: 0; top: 0; width: var(--dot); height: var(--dot); border-radius: 50%; border: 1.5px solid var(--dim); background: var(--bg);
  transform: translate(-50%, -50%) scale(calc(1 + 0.2 * var(--s, 0))); }
.dk.in b { border-color: var(--tone, var(--accent)); }
.dk b::after { content: ''; position: absolute; inset: -1.5px; border-radius: 50%; background: var(--tone, var(--accent)); opacity: var(--s, 0); }
.below { position: relative; min-height: ${ROW_PX + 2}px; font-size: 11px; line-height: ${ROW_PX}px; }
.below > span { position: absolute; top: 0; white-space: nowrap; color: var(--dim); font-variant-numeric: lining-nums tabular-nums; }
.below > .on { color: var(--fg); }
:host([compact]) .row, :host([compact]) .below, :host([inline]) .below { display: none; }
:host([inline]) { display: grid; grid-template-columns: minmax(0, auto) minmax(64px, 1fr) auto; align-items: center; column-gap: 8px; }
:host([inline]) .row { display: contents; }
:host([inline]) .rail { order: 1; height: calc(var(--thumb) + 6px); }
:host([inline]) .box { order: 2; }
:host([disabled]) { opacity: 0.55; }
:host([disabled]) .rail { cursor: default; }
:host([disabled]) .thumb, :host([disabled]) .dk.in b { border-color: var(--dim); }
:host([disabled]) .fill, :host([disabled]) .dk b::after { background: var(--dim); }
`;

interface Track {
  values: number[];
  end: number;
  val(q: number): number;
  pos(v: number): number;
}

function track(values: number[], log: boolean): Track {
  const end = values.length - 1;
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
  };
}

function parseNumber(text: string, unit: string): number | null {
  let t = String(text).replace(/−/g, '-').replace(/[\s,]/g, '');
  const u = unit.replace(/\s/g, '');
  if (u && t.endsWith(u)) t = t.slice(0, -u.length);
  t = t.replace(/[×x*]10(\^?)([⁻⁺]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+|[+-]?\d+)$/, (_, _caret: string, power: string) => 'e' + [...power].map((c) => SUPERSCRIPT[c] ?? c).join(''));
  return NUMBER.test(t) ? Number(t) : null;
}

export function sliderDecimals(min: number, max: number, step?: number): number {
  if (step !== undefined && step > 0) {
    for (let d = 0; d < 6; d++) if (Math.abs(step * 10 ** d - Math.round(step * 10 ** d)) < 1e-9 * 10 ** d) return d;
    return 6;
  }
  return Math.min(6, Math.max(0, -Math.floor(Math.log10((max - min) / 100) + 1e-9)));
}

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
  inside: boolean | null;
}

/**
 * The class of the `<tycho-slider>` element, the one slider of the viewer, of the site, and of the tools built on the runtime.
 *
 * The label and the typed value are drawn in a row above the track, and the printed bounds and the labels of the stops under it. The
 * docking dots of the bounds and of the stops are placed at even distances along the track. Between two neighboring docking dots, the
 * values are spaced evenly, or evenly in their logarithm when `scale` is `log`. When the thumb comes onto a docking dot, the thumb and the
 * dot are merged into one. The filled part of the track and the thumb are drawn in `--tone`, a color that a page may set, or else in the
 * accent of the page.
 *
 * Events `input` are fired while the value changes, and an event `change` when a value is committed by a drag, a key, or the typed value.
 * Each event is a `CustomEvent` with a {@link SliderDetail}. A value set through the property `value` does not fire an event.
 */
export class TychoSliderElement extends Base {
  static readonly observedAttributes = ['min', 'max', 'value', 'step', 'scale', 'label', 'unit', 'decimals', 'snap', 'disabled', 'compact'];

  private _min = 0;
  private _max = 1;
  private _value = 0;
  private _step = 0;
  private _scale: SliderScale = 'linear';
  private _stops: SliderStop[] = [];
  private _label = '';
  private _unit = '';
  private _decimals: number | null = null;
  private _format: ((value: number) => string) | null = null;
  private _parse: ((text: string) => number | null) | null = null;
  private _snap = SNAP_PX;
  private kept: SliderStop[] = [];
  private tr: Track = track([0, 1], false);
  private q = 0;
  private dirty = true;
  private editing = false;
  private grabbed: number | null = null;
  private docks: Dock[] = [];
  private names: HTMLSpanElement[] = [];
  private docked = -1;
  private raf = 0;
  private w = 0;
  private r = 9;
  private readonly root: ShadowRoot;
  private readonly labelEl: HTMLSpanElement;
  private readonly box: HTMLInputElement;
  private readonly rail: HTMLDivElement;
  private readonly fill: HTMLSpanElement;
  private readonly thumb: HTMLSpanElement;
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
    const row = make('div', 'row');
    this.labelEl = make('span', 'label');
    this.box = make('input', 'box');
    this.box.inputMode = 'decimal';
    this.box.autocomplete = 'off';
    this.box.spellcheck = false;
    row.append(this.labelEl, this.box);
    this.rail = make('div', 'rail');
    const line = make('span', 'track');
    this.fill = make('span', 'fill');
    this.thumb = make('span', 'thumb at');
    this.thumb.setAttribute('role', 'slider');
    this.thumb.tabIndex = 0;
    this.rail.append(line, this.fill, this.thumb);
    this.below = make('div', 'below');
    this.root.append(partStyle(SLIDER_CSS), row, this.rail, this.below);
    this.reduced = typeof matchMedia === 'undefined' ? null : matchMedia('(prefers-reduced-motion: reduce)');
    this.resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.layout());
    this.listen();
  }

  connectedCallback(): void {
    this.ensure();
    this.sync();
    this.resize?.observe(this.rail);
  }

  disconnectedCallback(): void {
    this.resize?.disconnect();
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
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

  /** The value, clamped to the bounds and rounded to the step when it is set. */
  get value(): number {
    this.ensure();
    return this._value;
  }
  set value(v: number) {
    this.ensure();
    const next = this.fit(Number(v));
    if (next === this._value && this.q === this.tr.pos(next) && (this.editing || this.box.value === this.text(next))) return;
    this._value = next;
    this.q = this.tr.pos(next);
    this.render(false);
  }

  /** The distance between two neighboring values that the slider may take, or 0 when any value may be taken. */
  get step(): number {
    return this._step;
  }
  set step(v: number) {
    if (v !== this._step) this.change(() => (this._step = v > 0 ? v : 0));
  }

  /** The scale between two neighboring docking dots, `linear` or `log`. */
  get scale(): SliderScale {
    return this._scale;
  }
  set scale(v: SliderScale) {
    if (v !== this._scale) this.change(() => (this._scale = v));
  }

  /** The stops between the bounds, in increasing order of value. Stops outside the bounds are left out. */
  get stops(): readonly SliderStop[] {
    return this._stops;
  }
  set stops(v: readonly SliderStop[]) {
    this.change(() => (this._stops = v.map((s) => ({ value: s.value, label: s.label }))));
  }

  /** The label, written at the left of the row above the track. */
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

  /** The count of decimals of the typed value and of the bounds, or `null` for a count that follows from the bounds and the step. */
  get decimals(): number | null {
    return this._decimals;
  }
  set decimals(v: number | null) {
    if (v !== this._decimals) this.change(() => (this._decimals = v));
  }

  /** The function with which values are written into the typed value, the bounds, and the text read by screen readers. */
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

  /** Whether the label, the track, and the typed value are drawn in one line, without the bounds, e.g. in the header of a panel. */
  get inline(): boolean {
    return this.hasAttribute('inline');
  }
  set inline(v: boolean) {
    this.toggleAttribute('inline', v);
  }

  /** Whether only the track is drawn, without the row above it and the bounds under it. */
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
    if (this._decimals === null && this._scale === 'log') {
      const small = v !== 0 && (Math.abs(v) < 1e-3 || Math.abs(v) >= 1e4);
      return small ? v.toExponential(3).replace('e+', 'e').replace(/-/g, '−') : formatNumber(v, 4);
    }
    return formatNumber(v, undefined, this._decimals ?? sliderDecimals(this._min, this._max, this._step));
  }

  private fit(v: number): number {
    const { _min: lo, _max: hi, _step: step } = this;
    let x = Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
    if (step > 0) x = Math.min(hi, Math.max(lo, Number((lo + Math.round((x - lo) / step) * step).toPrecision(12))));
    return x;
  }

  private ensure(): void {
    if (!this.dirty) return;
    this.dirty = false;
    const lo = this._min;
    const hi = this._max > lo ? this._max : lo + 1;
    const inside = this._stops.filter((s) => s.value > lo && s.value < hi).sort((a, b) => a.value - b.value);
    this.kept = inside.filter((s, i) => i === 0 || s.value > inside[i - 1]!.value);
    this.tr = track([lo, ...this.kept.map((s) => s.value), hi], this._scale === 'log');
    this._value = this.fit(this._value);
    this.q = this.tr.pos(this._value);
    const name = this._unit ? `${this._label} [${this._unit}]` : this._label;
    this.labelEl.textContent = name;
    this.box.setAttribute('aria-label', name);
    this.thumb.setAttribute('aria-label', name);
    this.thumb.setAttribute('aria-valuemin', String(lo));
    this.thumb.setAttribute('aria-valuemax', String(this._max));
    const samples = [lo, this._max, ...this.kept.map((s) => s.value)];
    for (let i = 0; i <= SAMPLES_FOR_WIDTH; i++) samples.push(this.fit(this.tr.val((i / SAMPLES_FOR_WIDTH) * this.tr.end)));
    const widest = samples.reduce((n, x) => Math.max(n, this.text(x).length), 1);
    this.box.style.width = `calc(${widest + 1}ch + 14px)`;
    this.rail.querySelectorAll('.dk').forEach((d) => d.remove());
    this.docks = this.tr.values.map((_, j) => {
      const e = document.createElement('span');
      e.className = 'dk at';
      e.style.setProperty('--x', String(j / this.tr.end));
      e.append(document.createElement('b'));
      this.rail.insertBefore(e, this.thumb);
      return { j, el: e, d: NaN, to: NaN, from: 0, t0: 0, key: '', inside: null };
    });
    this.names = this.tr.values.map((_, j) => {
      const s = document.createElement('span');
      s.textContent = j === 0 ? this.text(lo) : j === this.tr.end ? this.text(this._max) : this.kept[j - 1]!.label;
      return s;
    });
    this.below.replaceChildren(...this.names);
    this.docked = -1;
    this.layout();
  }

  private layout(): void {
    if (this.dirty) return this.ensure();
    this.w = this.rail.clientWidth;
    this.r = this.thumb.offsetWidth / 2 || this.r;
    const rows: [number, number][][] = [];
    let used = 1;
    const order = [0, this.tr.end, ...this.names.map((_, j) => j).slice(1, -1)];
    for (const j of order) {
      const s = this.names[j]!;
      const sw = s.offsetWidth;
      const c = this.r + (this.w - 2 * this.r) * (j / this.tr.end);
      const left = Math.max(0, Math.min(this.w - sw, c - sw / 2));
      let row = 0;
      while ((rows[row] ?? []).some(([a, b]) => left < b + LABEL_GAP_PX && left + sw > a - LABEL_GAP_PX)) row++;
      (rows[row] ??= []).push([left, left + sw]);
      s.style.left = `${left.toFixed(1)}px`;
      s.style.top = `${row * ROW_PX}px`;
      used = Math.max(used, row + 1);
    }
    this.below.style.height = `${used * ROW_PX + 2}px`;
    for (const o of this.docks) o.to = NaN;
    this.render(false);
  }

  private sync(): void {
    const off = this.disabled;
    this.thumb.tabIndex = off ? -1 : 0;
    if (off) this.thumb.setAttribute('aria-disabled', 'true');
    else this.thumb.removeAttribute('aria-disabled');
    this.box.disabled = off;
  }

  private stopAt(q: number): (SliderStop & { index: number }) | null {
    if (!Number.isInteger(q) || q <= 0 || q >= this.tr.end) return null;
    return { ...this.kept[q - 1]!, index: q - 1 };
  }

  private render(animate: boolean): void {
    const q = this.q;
    const p = (this.tr.end > 0 ? q / this.tr.end : 0).toFixed(5);
    this.fill.style.setProperty('--p', p);
    this.thumb.style.setProperty('--x', p);
    const shown = this.text(this._value);
    const stop = this.stopAt(q);
    this.thumb.setAttribute('aria-valuenow', String(this._value));
    this.thumb.setAttribute('aria-valuetext', shown + (this._unit ? ` ${this._unit}` : '') + (stop ? ` (${stop.label})` : ''));
    if (!this.editing && this.box.value !== shown) this.box.value = shown;
    const at = Number.isInteger(q) ? q : -1;
    if (this.docked !== at) {
      this.names[this.docked]?.classList.remove('on');
      if (at > 0 && at < this.tr.end) this.names[at]?.classList.add('on');
      this.docked = at;
    }
    for (const o of this.docks) {
      const inside = o.j < q;
      if (inside !== o.inside) {
        o.inside = inside;
        o.el.classList.toggle('in', inside);
      }
    }
    if (this.w > 0) this.aim(animate);
  }

  private aim(animate: boolean): void {
    const span = this.w - 2 * this.r;
    const R = this.r * 2.8;
    const tx = (span * this.q) / this.tr.end;
    const at = Number.isInteger(this.q) ? this.q : -1;
    const still = this.reduced?.matches === true;
    for (const o of this.docks) {
      let to = Math.max(-R, Math.min(R, tx - (span * o.j) / this.tr.end));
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
    const detail: SliderDetail = { value: this._value, stop: this.stopAt(this.q) };
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }

  private move(q: number, animate: boolean, events: ('input' | 'change')[]): void {
    q = Math.max(0, Math.min(this.tr.end, q));
    let v = Number.isInteger(q) ? this.tr.values[q]! : this.tr.val(q);
    if (this._step > 0 && !(Number.isInteger(q) && q > 0 && q < this.tr.end)) {
      v = this.fit(v);
      q = this.tr.pos(v);
    }
    const before = this._value;
    if (before === v && this.q === q) return;
    this._value = v;
    this.q = q;
    this.render(animate);
    if (before !== v) for (const type of events) this.emit(type);
  }

  private fromX(clientX: number, first: boolean): void {
    const b = this.rail.getBoundingClientRect();
    const span = b.width - 2 * this.r;
    const end = this.tr.end;
    let to = Math.max(0, Math.min(end, ((clientX - b.left - this.r) / span) * end));
    const j = Math.round(to);
    if (Math.abs(to - j) * (span / end) <= this._snap) to = j;
    this.move(to, first || Number.isInteger(this.q) !== Number.isInteger(to), ['input']);
  }

  private keyTo(key: string, shift: boolean): number | null {
    const { end } = this.tr;
    const q = this.q;
    if (key === 'Home') return 0;
    if (key === 'End') return end;
    if (key === 'PageUp') return Math.min(end, Math.floor(q) + 1);
    if (key === 'PageDown') return Math.max(0, Math.ceil(q) - 1);
    const sign = ({ ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 } as Record<string, number>)[key];
    if (sign === undefined) return null;
    const crossed = sign > 0 ? Math.floor(q) + 1 : Math.ceil(q) - 1;
    if (this._step > 0) {
      const p = this.tr.pos(this.fit(this._value + sign * this._step * (shift ? 10 : 1)));
      return crossed > 0 && crossed < end && (sign > 0 ? p > crossed : p < crossed) ? crossed : p;
    }
    const to = Math.max(0, Math.min(end, q + (sign * end) / (shift ? 10 : 100)));
    const px = (this.w - 2 * this.r) / end;
    if (crossed < 0 || crossed > end) return to;
    const reached = sign > 0 ? crossed <= to || (crossed - to) * px <= this._snap : crossed >= to || (to - crossed) * px <= this._snap;
    return reached ? crossed : to;
  }

  private commitTyped(): void {
    if (!this.editing) return;
    this.editing = false;
    const shown = this.text(this._value);
    if (this.box.value === shown) return;
    const typed = this._parse !== null ? this._parse(this.box.value) : parseNumber(this.box.value, this._unit);
    if (typed === null || !Number.isFinite(typed)) {
      this.box.value = shown;
      return;
    }
    const v = this.fit(typed);
    const before = this._value;
    this._value = v;
    this.q = this.tr.pos(v);
    this.box.value = this.text(v);
    this.render(true);
    if (before !== v) {
      this.emit('input');
      this.emit('change');
    }
  }

  private listen(): void {
    const rail = this.rail;
    rail.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || this.disabled) return;
      e.preventDefault();
      e.stopPropagation();
      this.thumb.focus({ preventScroll: true });
      rail.setPointerCapture(e.pointerId);
      this.grabbed = this._value;
      this.fromX(e.clientX, true);
    });
    rail.addEventListener('pointermove', (e) => {
      if (rail.hasPointerCapture(e.pointerId)) this.fromX(e.clientX, false);
    });
    const up = (e: PointerEvent) => {
      if (rail.hasPointerCapture(e.pointerId)) rail.releasePointerCapture(e.pointerId);
      if (this.grabbed === null) return;
      const was = this.grabbed;
      this.grabbed = null;
      if (was !== this._value) this.emit('change');
    };
    rail.addEventListener('pointerup', up);
    rail.addEventListener('pointercancel', up);
    this.thumb.addEventListener('keydown', (e) => {
      if (this.disabled) return;
      const to = this.keyTo(e.key, e.shiftKey);
      if (to === null) return;
      e.preventDefault();
      e.stopPropagation();
      this.move(to, true, ['input', 'change']);
    });
    const box = this.box;
    box.addEventListener('pointerdown', (e) => e.stopPropagation());
    box.addEventListener('input', (e) => {
      e.stopPropagation();
      this.editing = true;
    });
    box.addEventListener('change', (e) => e.stopPropagation());
    box.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        this.commitTyped();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.editing = false;
        box.value = this.text(this._value);
      }
    });
    box.addEventListener('blur', () => this.commitTyped());
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'tycho-slider': TychoSliderElement;
  }
}

export function defineSlider(tag = 'tycho-slider'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tag)) customElements.define(tag, TychoSliderElement);
}
