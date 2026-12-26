import type { ManifoldArc, ManifoldBranch } from '../cr3bp.js';
import type { TychoObject } from '../objects.js';
import type { Layer, Overlay, TrajectorySet } from '../scene.js';
import { INTERACTION } from './colors.js';
import { fixedChars, formatFixed, type FixedFormat } from './fixed.js';
import { icon } from './icons.js';
import { plainLabel, writeLabel } from './math.js';
import { MATH_FONT } from './math-font.js';
import { MANIFOLD_PERIODS } from './manifold-computation.js';
import type { ObjectMenuTarget, TychoObjectMenuElement } from './object-menu.js';
import type { TychoReadoutsElement } from './readout-grid.js';
import type { TychoSliderElement } from './slider.js';
import { partStyle } from './tokens.js';

/**
 * The kind of source of the manifolds, which decides the controls that apply. With `orbit`, every control applies. A collinear libration
 * point (`collinear`) has one arc per branch, and the arc count is disabled. With `spiral` and `mobius`, the plus and the minus side form
 * one sheet, and only the toggles of the stable and the unstable manifold apply. With `none`, only the header and the source apply.
 */
export type ManifoldKind = 'orbit' | 'collinear' | 'spiral' | 'mobius' | 'none';

/** A source in the select Source of a `<tycho-manifolds>`, e.g. the current member or a libration point. */
export interface ManifoldSource {
  value: string;
  label: string;
  disabled?: boolean;
}

/**
 * The value of a `<tycho-manifolds>`: whether the section is `open`, the `source`, the `branches` that are shown, the arc `count` per
 * branch, the perturbation `offset` in DU, and the propagation time `duration` in periods of the orbit.
 */
export interface ManifoldsValue {
  open: boolean;
  source: string;
  branches: Record<ManifoldBranch, boolean>;
  count: number;
  offset: number;
  duration: number;
}

/**
 * The units in which a `<tycho-manifolds>` shows its values, given as the factors from DU, DU/TU, and TU to the units shown and as the
 * names of these units, e.g. `{ length: 384400, lengthUnit: 'km', velocity: 1.02, velocityUnit: 'km/s', time: 4.34, timeUnit: 'days' }`.
 * With `formats`, the phase, the position, the velocity, and the duration are written in these formats in place of the defaults, e.g.
 * with as many integer digits as the largest value of a whole catalog, so that no part moves when the system changes.
 */
export interface ManifoldUnits {
  length: number;
  lengthUnit: string;
  velocity: number;
  velocityUnit: string;
  time: number;
  timeUnit: string;
  formats?: Partial<Record<'phase' | 'length' | 'velocity' | 'duration', FixedFormat>>;
}

/** The status line of a `<tycho-manifolds>`, with a short `label`, e.g. `Computing 037/096`, and an explanation in the tooltip of an info icon. */
export interface ManifoldStatus {
  label: string;
  info?: string;
}

/** The picked manifold arc in a `<tycho-manifolds>`, with its departure `phase` in TU, its initial `state` in DU and DU/TU, and its `stop`. */
export type ManifoldPick = Pick<ManifoldArc, 'phase' | 'stop'> & { state: ArrayLike<number> };

/** The detail of the `input` and `change` events of a `<tycho-manifolds>`, with the `key` of the changed part of the value and the whole `value`. */
export interface ManifoldsDetail {
  key: keyof ManifoldsValue;
  value: ManifoldsValue;
}

/** The colors of the manifolds as `[dark, light]`, violet for the stable tubes, orange for the unstable tubes, and the blue of interaction for the selected manifold arc. */
export const MANIFOLD_COLORS = {
  stable: ['#a78bfa', '#6d28d9'],
  unstable: ['#fb923c', '#d95f02'],
  picked: [INTERACTION.dark, INTERACTION.light],
} as const;

/** The names of the trajectory sets of the stable tubes, of the unstable tubes, and of the selected manifold arc. */
export const MANIFOLD_SETS = ['manifold-stable', 'manifold-unstable', 'manifold-arc'] as const;

/** The name of a trajectory set of the manifolds. */
export type ManifoldSet = (typeof MANIFOLD_SETS)[number];

/** The names of the toggles of the stable and the unstable manifolds, which the entries of {@link manifoldLegend} press and the layers of {@link manifoldLayers} read. */
export const MANIFOLD_TOGGLES = { stable: 'show-stable-manifold', unstable: 'show-unstable-manifold' } as const;

/**
 * Returns the trajectory layers of the manifolds over the sets of {@link manifoldArrays} in the theme `theme`, with the stable and the
 * unstable tubes first and the selected manifold arc on top. With `sets`, e.g. the keys of `sets` of {@link manifoldArrays}, only the layers of these
 * sets are returned. The layers are not fitted, hence the view is kept when the arcs change. With `toggles`, the stable and the unstable tubes
 * are omitted while their toggles of {@link MANIFOLD_TOGGLES} are false, and the scene declares these toggles.
 */
export function manifoldLayers(theme: 'dark' | 'light', sets: Iterable<string> = MANIFOLD_SETS, options: { toggles?: boolean } = {}): Layer[] {
  const k = theme === 'dark' ? 0 : 1;
  const shown = new Set(sets);
  const layer = (set: ManifoldSet, color: string, width: number, opacity: number, toggle?: string): Layer => ({
    kind: 'trajectories',
    sets: { set },
    members: 'all',
    fit: false,
    color,
    width,
    opacity,
    ...(options.toggles === true && toggle !== undefined ? { visible: { input: toggle } } : {}),
  });
  const all: [ManifoldSet, Layer][] = [
    ['manifold-stable', layer('manifold-stable', MANIFOLD_COLORS.stable[k], 1, 0.6, MANIFOLD_TOGGLES.stable)],
    ['manifold-unstable', layer('manifold-unstable', MANIFOLD_COLORS.unstable[k], 1, 0.6, MANIFOLD_TOGGLES.unstable)],
    ['manifold-arc', layer('manifold-arc', MANIFOLD_COLORS.picked[k], 2.5, 1)],
  ];
  return all.filter(([set]) => shown.has(set)).map(([, l]) => l);
}

/**
 * Returns the entries of a legend overlay for the layers of {@link manifoldLayers} in the theme `theme`. The key "selected manifold arc" is
 * first, so that the other entries keep their places in a legend placed by its bottom. The entries "stable manifold" and "unstable manifold"
 * press their toggles of {@link MANIFOLD_TOGGLES}. With `kinds`, only the entries of these kinds are returned, e.g. of the arcs drawn.
 */
export function manifoldLegend(
  theme: 'dark' | 'light',
  kinds: Iterable<'stable' | 'unstable' | 'picked'> = ['stable', 'unstable', 'picked'],
): Extract<Overlay, { kind: 'legend' }>['entries'] {
  const k = theme === 'dark' ? 0 : 1;
  const shown = new Set(kinds);
  return [
    ...(shown.has('picked') ? [{ label: 'selected manifold arc', line: { color: MANIFOLD_COLORS.picked[k], width: 2.5 } }] : []),
    ...(['stable', 'unstable'] as const)
      .filter((kind) => shown.has(kind))
      .map((kind) => ({ label: `${kind} manifold`, line: { color: MANIFOLD_COLORS[kind][k], width: 2 }, toggle: MANIFOLD_TOGGLES[kind] })),
  ];
}

/**
 * Whether the toggle of {@link MANIFOLD_TOGGLES} of the manifold `kind` is on, given the `branches` of a {@link ManifoldsValue} and the kind of source
 * `manifoldKind`. The toggle is on while either side of the manifold is shown. With the kinds `spiral` and `mobius`, the plus side covers both sides, and
 * the toggle is on while the plus side is shown.
 */
export function manifoldKindShown(branches: Record<ManifoldBranch, boolean>, kind: keyof typeof MANIFOLD_TOGGLES, manifoldKind?: ManifoldKind): boolean {
  const joined = manifoldKind === 'spiral' || manifoldKind === 'mobius';
  const s = kind === 'stable' ? 's' : 'u';
  return branches[`W${s}+`] || (!joined && branches[`W${s}-`]);
}

/** A copy of the `branches` of a {@link ManifoldsValue} in which both sides of the manifold `kind` are shown when `shown` is true, and hidden otherwise. */
export function manifoldKindBranches(
  branches: Record<ManifoldBranch, boolean>,
  kind: keyof typeof MANIFOLD_TOGGLES,
  shown: boolean,
): Record<ManifoldBranch, boolean> {
  const s = kind === 'stable' ? 's' : 'u';
  return { ...branches, [`W${s}+`]: shown, [`W${s}-`]: shown };
}

/** The arrays, the trajectory sets without their frame, and the index in the arcs of each trajectory of each set, from {@link manifoldArrays}. */
export interface ManifoldArrays {
  arrays: Record<string, Float32Array | Uint32Array | { data: Float32Array; shape: [number, number] }>;
  sets: Partial<Record<ManifoldSet, Omit<TrajectorySet, 'frame'>>>;
  members: Partial<Record<ManifoldSet, number[]>>;
}

interface Packed {
  offsets: Uint32Array;
  positions: Float32Array;
  time: Float32Array;
}

const packed = new Map<ManifoldSet, Packed>();

function buffers(set: ManifoldSet, trajectories: number, samples: number): Packed {
  let p = packed.get(set);
  if (p === undefined || p.offsets.length < trajectories + 1 || p.time.length < samples) {
    const t = Math.max(trajectories + 1, 2 * (p?.offsets.length ?? 0));
    const s = Math.max(samples, 2 * (p?.time.length ?? 0));
    p = { offsets: new Uint32Array(t), positions: new Float32Array(3 * s), time: new Float32Array(s) };
    packed.set(set, p);
  }
  return p;
}

function within(time: ArrayLike<number>, duration: number): number {
  let lo = 0;
  let hi = time.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (Math.abs(time[mid]!) <= duration) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Packs the manifold arcs `arcs` into the arrays and the trajectory sets named in {@link MANIFOLD_SETS}. Each arc is cut to its samples at
 * most `duration` from its start, in TU, and the arc of index `picked` is also packed alone into `manifold-arc`. The time of a stable arc is
 * negative and decreases along the arc. A set without an arc of two samples or more is left out. At most `maxSamples` samples are kept per
 * arc, 400 by default, evenly spread over its samples, with its first and its last sample kept. The positions are multiplied by `length`, 1
 * by default, e.g. to show them in km.
 *
 * The arrays are views into buffers that the next call reuses. A page thus passes them to `updateArrays` or `loadArrays` of the viewer
 * before it calls the function again, e.g. at each step of a drag of the propagation time.
 */
export function manifoldArrays(
  arcs: readonly Pick<ManifoldArc, 'branch' | 'time' | 'states'>[],
  duration: number,
  picked: number | null,
  options: { maxSamples?: number; length?: number } = {},
): ManifoldArrays {
  const most = Math.max(2, Math.floor(options.maxSamples ?? 400));
  const length = options.length ?? 1;
  const ends = arcs.map((a) => Math.min(within(a.time, duration), a.time.length, Math.floor(a.states.length / 6)));
  const kept = ends.map((n) => Math.min(n, most));
  const groups: Record<ManifoldSet, number[]> = { 'manifold-stable': [], 'manifold-unstable': [], 'manifold-arc': [] };
  arcs.forEach((a, i) => {
    if (kept[i]! < 2) return;
    groups[a.branch[1] === 's' ? 'manifold-stable' : 'manifold-unstable'].push(i);
    if (i === picked) groups['manifold-arc'].push(i);
  });
  const out: ManifoldArrays = { arrays: {}, sets: {}, members: {} };
  for (const set of MANIFOLD_SETS) {
    const members = groups[set];
    if (members.length === 0) continue;
    let samples = 0;
    for (const i of members) samples += kept[i]!;
    const p = buffers(set, members.length, samples);
    let s = 0;
    p.offsets[0] = 0;
    members.forEach((i, j) => {
      const arc = arcs[i]!;
      const n = ends[i]!;
      const m = kept[i]!;
      for (let k = 0; k < m; k++) {
        const from = m === n ? k : Math.round((k * (n - 1)) / (m - 1));
        p.time[s] = arc.time[from]!;
        p.positions[3 * s] = arc.states[6 * from]! * length;
        p.positions[3 * s + 1] = arc.states[6 * from + 1]! * length;
        p.positions[3 * s + 2] = arc.states[6 * from + 2]! * length;
        s++;
      }
      p.offsets[j + 1] = s;
    });
    out.arrays[`${set}/offsets`] = p.offsets.subarray(0, members.length + 1);
    out.arrays[`${set}/positions`] = { data: p.positions.subarray(0, 3 * samples), shape: [samples, 3] };
    out.arrays[`${set}/time`] = p.time.subarray(0, samples);
    out.sets[set] = { trajectories: members.length, offsets: `${set}/offsets`, positions: `${set}/positions`, channels: { time: { array: `${set}/time` } } };
    out.members[set] = members;
  }
  return out;
}

const BRANCHES: readonly ManifoldBranch[] = ['Ws+', 'Ws-', 'Wu+', 'Wu-'];
const STOPS: Record<ManifoldArc['stop'], string> = { time: 'Duration', escape: 'Escape', primary: 'Primary', secondary: 'Secondary' };
const STOP_CHARS = Math.max(...Object.values(STOPS).map((s) => s.length));
const MOST_NAMES = 6;
const OFFSETS: readonly [number, number] = [1e-8, 1e-3];
const COUNTS: readonly [number, number] = [4, 80];
const DU: ManifoldUnits = { length: 1, lengthUnit: 'DU', velocity: 1, velocityUnit: 'DU/TU', time: 1, timeUnit: 'TU' };
const timeUnits = (unit: string) => [...new Set(['TU', 'days', unit])];
const TIPS = {
  offset: 'Each arc starts this far along the eigenvector from the periodic orbit or point.',
  phase: 'The phase $\\tau$ is the time from the initial state of the orbit to the base point.',
  stop: 'An arc is stopped at the duration, at 5 DU from the barycenter, or at a body.',
};

const Base = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;

const CSS = `
:host { display: block; font-size: 12px; line-height: 1.4; --control: 30px; }
@media (pointer: coarse) { :host { --control: 44px; } }
:host([hidden]) { display: none; }
* { box-sizing: border-box; }
button, select { font: inherit; color: inherit; touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
button:focus-visible, select:focus-visible { outline: 2px solid var(--highlight); outline-offset: 1px; }
.top { container-type: inline-size; display: flex; align-items: center; gap: 4px; height: var(--control); min-width: 0; }
.head { display: flex; flex: none; align-items: center; gap: 6px; height: var(--control); padding: 0 10px 0 6px; border: 1px solid var(--line); border-radius: 4px;
  background: var(--surface); font-size: 13px; font-weight: 600; white-space: nowrap; cursor: pointer; }
.head svg { width: 14px; height: 14px; flex: none; }
@media (hover: hover) { .head:hover { border-color: var(--dim); } }
.body { display: grid; gap: 8px; padding: 4px 0 6px; }
.sliders { display: grid; grid-template-columns: auto auto; gap: 6px 12px; align-items: end; }
.sliders [data-key='duration'] { grid-column: 1 / -1; }
.body[hidden] { display: none; }
.name { display: flex; align-items: center; gap: 2px; min-width: 0; height: 24px; color: var(--dim); white-space: nowrap; }
.field { display: grid; gap: 2px; min-width: 0; }
select { flex: none; font-family: var(--font), ${MATH_FONT}; height: var(--control); margin: 0 4px; padding: 0 6px; border: 1px solid var(--line); border-radius: 4px; background: var(--surface); }
select:disabled { opacity: 0.55; }
.chips { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; }
.chip { display: flex; align-items: center; justify-content: center; gap: 6px; min-width: 0; height: var(--control); padding: 0 4px; border: 1px solid var(--line);
  border-radius: 4px; background: var(--surface); cursor: pointer; white-space: nowrap; }
.chip[aria-pressed='true'] { border-color: var(--dim); }
.chip[aria-pressed='false'] { color: var(--dim); }
.chip[aria-pressed='false'] .sw { background: none; }
.chip:disabled { opacity: 0.4; cursor: default; }
@media (hover: hover) { .chip:hover:enabled { background: var(--raised); } }
.sw { flex: none; width: 10px; height: 10px; border: 2px solid var(--c); border-radius: 50%; background: var(--c); }
.stable { --c: light-dark(${MANIFOLD_COLORS.stable[1]}, ${MANIFOLD_COLORS.stable[0]}); }
.unstable { --c: light-dark(${MANIFOLD_COLORS.unstable[1]}, ${MANIFOLD_COLORS.unstable[0]}); }
.w { display: inline-flex; align-items: center; font-family: ${MATH_FONT}; font-size: 15px; font-style: italic; }
.ix { display: inline-grid; grid-template-rows: 1fr 1fr; width: 0.7em; margin-left: 1px; font-family: inherit; font-size: 10px; line-height: 1; text-align: left; }
.ix span:last-child { font-style: normal; }
.status { position: relative; display: flex; flex: 1 1 0; height: 100%; justify-content: flex-end; align-items: center; gap: 2px; min-width: 0; color: var(--dim); white-space: nowrap; }
.head[aria-expanded='false'] ~ * { visibility: hidden; }
.status span { overflow: hidden; text-overflow: ellipsis; font-variant-numeric: lining-nums tabular-nums; }
.status tycho-info[hidden] { display: inline-grid; position: absolute; right: 0; visibility: hidden; }
@container (max-width: 340px) {
  .head { gap: 4px; padding: 0 6px 0 4px; font-size: 12px; }
  .head svg { width: 12px; height: 12px; }
  select { margin: 0; padding: 0 2px; font-size: 11px; }
  .status { font-size: 11px; }
}
.arc { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 2px 8px; padding-top: 6px; border-top: 1px solid var(--line); }
.arc tycho-readouts { grid-column: 1 / -1; }
`;

function stamp(tag: string, className: string, text = ''): HTMLElement {
  const e = document.createElement(tag);
  if (className !== '') e.className = className;
  if (text !== '') e.textContent = text;
  return e;
}

function info(text: string, label: string): HTMLElement {
  const i = document.createElement('tycho-info');
  i.setAttribute('text', text);
  i.setAttribute('label', label);
  return i;
}

/**
 * The class of the `<tycho-manifolds>` element, the section Manifolds of a side panel, closed at first. Its header row holds the button
 * that opens and closes the section, and only what is below the section is moved then. In this row, the select Source is shown after the
 * button while the section is open, and the status on the right, with its info icon after it. The section contains four toggles of the
 * branches, the sliders of the arc count and the perturbation offset side by side, the slider of the propagation time below them, and the
 * readout of the selected manifold arc with an Object menu that saves the arc or sends it to a tool, unless {@link pickable} is false. A
 * control that does not apply to the {@link kind} is disabled in its place.
 * The readout is blank while no arc is picked and keeps its place. The values are written in the formats of {@link units}.
 *
 * An `input` event is fired at each change by the person at the page, and a `change` event when the change is committed, e.g. at the end
 * of a drag, each a `CustomEvent` with a {@link ManifoldsDetail}. A page trims the arcs on `input` and computes them again on `change`. A
 * value set through a property does not fire an event. The events of the Object menu bubble out of the element.
 *
 * @example
 * ```js
 * const m = document.createElement('tycho-manifolds');
 * m.sources = [{ value: 'member', label: 'Member' }, { value: 'L1', label: 'L1' }];
 * m.period = 3.41;
 * m.addEventListener('change', (e) => compute(e.detail.value));
 * aside.append(m);
 * ```
 */
export class TychoManifoldsElement extends Base {
  private readonly root: ShadowRoot;
  private readonly head: HTMLButtonElement;
  private readonly body: HTMLDivElement;
  private readonly select: HTMLSelectElement;
  private readonly chips = {} as Record<ManifoldBranch, HTMLButtonElement>;
  private readonly indices = {} as Record<ManifoldBranch, HTMLElement>;
  private readonly count: TychoSliderElement;
  private readonly offset: TychoSliderElement;
  private readonly duration: TychoSliderElement;
  private readonly statusText: HTMLSpanElement;
  private readonly statusInfo: HTMLElement;
  private readonly arcPart: HTMLElement;
  private readonly readouts: TychoReadoutsElement;
  private readonly menu: TychoObjectMenuElement;
  private _value: ManifoldsValue = {
    open: false,
    source: '',
    branches: { 'Ws+': true, 'Ws-': true, 'Wu+': true, 'Wu-': true },
    count: 24,
    offset: 1e-5,
    duration: 2,
  };
  private _sources: ManifoldSource[] = [];
  private _period = 1;
  private _periods: number = MANIFOLD_PERIODS[0];
  private _units: ManifoldUnits = DU;
  private _kind: ManifoldKind = 'orbit';
  private _status: ManifoldStatus | null = null;
  private _arc: ManifoldPick | null = null;
  private _pickable = true;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
    this.head = stamp('button', 'head') as HTMLButtonElement;
    this.head.type = 'button';
    this.head.setAttribute('aria-controls', 'body');
    this.head.append(icon('chevronRight'), stamp('span', '', 'Manifolds'));
    this.body = stamp('div', 'body') as HTMLDivElement;
    this.body.id = 'body';
    this.body.hidden = true;

    this.select = document.createElement('select');
    this.select.setAttribute('aria-label', 'Source');

    const chips = stamp('div', 'chips');
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', 'Branches');
    for (const b of BRANCHES) {
      const chip = stamp('button', `chip ${b[1] === 's' ? 'stable' : 'unstable'}`) as HTMLButtonElement;
      chip.type = 'button';
      chip.dataset.branch = b;
      const ix = stamp('span', 'ix');
      ix.setAttribute('aria-hidden', 'true');
      this.indices[b] = ix;
      const w = stamp('span', 'w', 'W');
      w.append(ix);
      chip.append(stamp('span', 'sw'), w);
      this.chips[b] = chip;
      chips.append(chip);
    }
    const branches = stamp('div', 'field');
    branches.append(stamp('div', 'name', 'Branches'), chips);

    const sliders = stamp('div', 'sliders');
    const slider = (key: string, label: string, tip?: string, about?: string) => {
      const s = document.createElement('tycho-slider');
      s.dataset.key = key;
      s.label = label;
      s.stacked = true;
      if (tip !== undefined && about !== undefined) {
        const i = info(tip, about);
        i.setAttribute('slot', 'info');
        s.append(i);
      }
      sliders.append(s);
      return s;
    };
    this.count = slider('count', 'Number of arcs');
    this.count.min = COUNTS[0];
    this.count.max = COUNTS[1];
    this.count.step = 1;
    this.count.chars = 2;
    this.count.format = (v) => String(Math.round(v)).padStart(2, '0');
    this.offset = slider('offset', 'Offset', TIPS.offset, 'About the offset');
    this.offset.scale = 'log';
    this.offset.chars = fixedChars({ digits: 2 });
    this.offset.format = (v) => formatFixed(v, { digits: 2 });
    this.duration = slider('duration', 'Duration');

    const status = stamp('div', 'status');
    status.setAttribute('role', 'status');
    this.statusText = stamp('span', '') as HTMLSpanElement;
    this.statusInfo = info('', 'About the status');
    this.statusInfo.hidden = true;
    status.append(this.statusText, this.statusInfo);
    const top = stamp('div', 'top');
    top.append(this.head, this.select, status);

    this.arcPart = stamp('div', 'arc');
    this.readouts = document.createElement('tycho-readouts') as TychoReadoutsElement;
    this.readouts.setAttribute('columns', '2');
    this.menu = document.createElement('tycho-object-menu') as TychoObjectMenuElement;
    this.menu.offers = ['save'];
    this.arcPart.append(stamp('span', 'name', 'Selected manifold arc'), this.menu, this.readouts);

    this.body.append(branches, sliders, this.arcPart);
    this.root.append(partStyle(CSS), top, this.body);
    this.listen();
    this.sync();
  }

  connectedCallback(): void {
    this.fill();
    this.write();
  }

  /** The value of the section, with `offset` in DU and `duration` in periods of the orbit. Setting it does not fire an event. */
  get value(): ManifoldsValue {
    return structuredClone(this._value);
  }

  set value(v: ManifoldsValue) {
    this._value = {
      open: v.open,
      source: v.source,
      branches: { ...v.branches },
      count: Math.round(Math.min(COUNTS[1], Math.max(COUNTS[0], v.count))),
      offset: Math.min(OFFSETS[1], Math.max(OFFSETS[0], v.offset)),
      duration: Math.min(this._periods, Math.max(0, v.duration)),
    };
    this.sync();
  }

  /** The sources of the select Source, in their order. The source of {@link value} is selected, or else the first enabled source. */
  get sources(): ManifoldSource[] {
    return this._sources.map((s) => ({ ...s }));
  }

  set sources(sources: readonly ManifoldSource[]) {
    this._sources = sources.map((s) => ({ ...s }));
    this.fill();
  }

  /** The period of the orbit in TU, the unit of `duration` of {@link value}, 1 by default. */
  get period(): number {
    return this._period;
  }

  set period(v: number) {
    this._period = v > 0 && Number.isFinite(v) ? v : 1;
    this.sync();
  }

  /** The longest `duration` of {@link value} in whole periods, within {@link MANIFOLD_PERIODS}, 6 by default. A longer duration is clamped to it. */
  get periods(): number {
    return this._periods;
  }

  set periods(v: number) {
    const [least, most] = MANIFOLD_PERIODS;
    this._periods = Math.max(least, Math.min(most, Math.ceil(v) || least));
    this._value.duration = Math.min(this._periods, this._value.duration);
    this.sync();
  }

  /** The units in which the values are shown, by default DU, DU/TU, and TU. */
  get units(): ManifoldUnits {
    return { ...this._units };
  }

  set units(u: ManifoldUnits) {
    this._units = { ...u };
    this.write();
    this.sync();
  }

  /** The kind of source of the manifolds, `orbit` by default. The controls that do not apply are disabled in their places. */
  get kind(): ManifoldKind {
    return this._kind;
  }

  set kind(k: ManifoldKind) {
    this._kind = k;
    this.sync();
  }

  /** The status shown in the header row while the section is open, or null for none. */
  get status(): ManifoldStatus | null {
    return this._status === null ? null : { ...this._status };
  }

  set status(s: ManifoldStatus | null) {
    this._status = s === null ? null : { ...s };
    writeLabel(this.statusText, s?.label ?? '');
    const tip = s?.info ?? '';
    this.statusInfo.hidden = tip === '';
    this.statusInfo.setAttribute('text', tip);
  }

  /** The selected manifold arc shown in the readout, or null for a blank readout. */
  get arc(): ManifoldPick | null {
    return this._arc;
  }

  set arc(a: ManifoldPick | null) {
    this._arc = a;
    this.write();
  }

  /**
   * Whether an arc can be picked, true by default. When it is false, the readout of the selected manifold arc and its Object menu are left out of the
   * section, e.g. on a page whose board does not let an arc be picked. It is set once, before the element is shown.
   */
  get pickable(): boolean {
    return this._pickable;
  }

  set pickable(p: boolean) {
    this._pickable = p;
    if (p) this.body.append(this.arcPart);
    else this.arcPart.remove();
  }

  /** The Object of the selected manifold arc, which the Object menu saves and sends, or null, with which saving and sending are disabled. */
  get object(): TychoObject | null {
    return this.menu.object;
  }

  set object(o: TychoObject | null) {
    this.menu.object = o;
  }

  /** The tools under Send to in the Object menu. */
  get targets(): ObjectMenuTarget[] {
    return this.menu.targets;
  }

  set targets(t: readonly ObjectMenuTarget[]) {
    this.menu.targets = t;
  }

  private listen(): void {
    const stop = (e: Event) => e.stopPropagation();
    this.root.addEventListener('input', stop);
    this.root.addEventListener('change', stop);
    this.head.addEventListener('click', () => {
      this._value.open = !this._value.open;
      this.sync();
      this.fire('open', true);
    });
    this.select.addEventListener('change', () => {
      this._value.source = this.select.value;
      this.fire('source', true);
    });
    for (const b of BRANCHES) {
      this.chips[b].addEventListener('click', () => {
        this._value.branches[b] = !this._value.branches[b];
        this.sync();
        this.fire('branches', true);
      });
    }
    const slide = (s: TychoSliderElement, key: 'count' | 'offset' | 'duration', read: (v: number) => number) => {
      const on = (commit: boolean) => (e: Event) => {
        const v = read((e as CustomEvent<{ value: number }>).detail.value);
        const changed = v !== this._value[key];
        this._value[key] = v;
        if (changed) this.fire(key, commit);
        else if (commit) this.dispatchEvent(new CustomEvent<ManifoldsDetail>('change', { detail: { key, value: this.value } }));
      };
      s.addEventListener('input', on(false));
      s.addEventListener('change', on(true));
    };
    slide(this.count, 'count', (v) => Math.round(v));
    slide(this.offset, 'offset', (v) => v / this._units.length);
    slide(this.duration, 'duration', (v) => v / (this._period * this._units.time));
  }

  private fire(key: keyof ManifoldsValue, commit: boolean): void {
    this.dispatchEvent(new CustomEvent<ManifoldsDetail>('input', { detail: { key, value: this.value } }));
    if (commit) this.dispatchEvent(new CustomEvent<ManifoldsDetail>('change', { detail: { key, value: this.value } }));
  }

  private fill(): void {
    const options = this._sources.map((s) => {
      const o = document.createElement('option');
      o.value = s.value;
      o.textContent = plainLabel(s.label);
      o.disabled = s.disabled === true;
      return o;
    });
    this.select.replaceChildren(...options);
    const enabled = this._sources.filter((s) => s.disabled !== true);
    this._value.source = (enabled.find((s) => s.value === this._value.source) ?? enabled[0])?.value ?? '';
    this.select.value = this._value.source;
    this.select.disabled = enabled.length === 0;
  }

  private sync(): void {
    const v = this._value;
    const k = this._kind;
    const u = this._units;
    const none = k === 'none';
    const joined = k === 'spiral' || k === 'mobius';
    if (this.head.getAttribute('aria-expanded') !== String(v.open)) {
      this.head.setAttribute('aria-expanded', String(v.open));
      this.head.firstElementChild!.replaceWith(icon(v.open ? 'chevronDown' : 'chevronRight'));
    }
    this.body.hidden = !v.open;
    if (this.select.value !== v.source && this._sources.some((s) => s.value === v.source)) this.select.value = v.source;
    for (const b of BRANCHES) {
      const chip = this.chips[b];
      const minus = b[2] === '-';
      const sheet = joined && !minus;
      const sign = sheet ? ' ' : minus ? '−' : '+';
      const ix = this.indices[b];
      if (ix.textContent !== b[1]! + sign) ix.replaceChildren(stamp('span', '', b[1]!), stamp('span', '', sign));
      chip.disabled = none || (joined && minus);
      chip.setAttribute('aria-pressed', String(v.branches[joined ? (`${b.slice(0, 2)}+` as ManifoldBranch) : b]));
      const side = sheet ? '' : minus ? ', minus side' : ', plus side';
      chip.setAttribute('aria-label', `${b[1] === 's' ? 'Stable' : 'Unstable'} manifold${side}`);
    }
    this.count.disabled = none || k === 'collinear';
    this.count.value = v.count;
    this.offset.disabled = none;
    this.offset.units = [...new Set(['DU', 'km', u.lengthUnit])];
    this.offset.unit = u.lengthUnit;
    this.offset.min = OFFSETS[0] * u.length;
    this.offset.max = OFFSETS[1] * u.length;
    this.offset.value = v.offset * u.length;
    const t = this._period * u.time;
    this.duration.disabled = none;
    this.duration.units = timeUnits(u.timeUnit);
    this.duration.unit = u.timeUnit;
    this.duration.min = 0;
    const n = this._periods;
    this.duration.max = n * t;
    const every = Math.ceil(n / MOST_NAMES);
    const stops = Array.from({ length: n }, (_, i) => ({ value: (i + 1) * t, label: (n - i - 1) % every === 0 ? `$${i + 1}T$` : '' }));
    const before = this.duration.stops;
    if (before.length !== stops.length || before.some((s, i) => s.value !== stops[i]!.value || s.label !== stops[i]!.label)) this.duration.stops = stops;
    this.duration.value = v.duration * t;
  }

  private write(): void {
    const u = this._units;
    const formats: Record<'phase' | 'length' | 'velocity' | 'duration', FixedFormat> = {
      phase: u.time === 1 ? { decimals: 4, integers: 2 } : { decimals: 3, integers: 3 },
      length: u.length === 1 ? { decimals: 6, signed: true } : { decimals: 1, integers: 7, signed: true },
      velocity: u.velocity === 1 ? { decimals: 6, signed: true } : { decimals: 5, integers: 2, signed: true },
      duration: { decimals: 3, integers: 3 },
      ...u.formats,
    };
    const key = JSON.stringify([u.timeUnit, u.lengthUnit, u.velocityUnit, formats]);
    if (this.readouts.dataset.units !== key) {
      this.readouts.dataset.units = key;
      this.duration.chars = fixedChars(formats.duration);
      this.duration.format = (v) => formatFixed(v, formats.duration);
      const axis = (key: string, label: string, unit: string, format: FixedFormat) => ({ key, label, unit, format });
      this.readouts.items = [
        { key: 'phase', label: 'Phase, $\\tau$', unit: u.timeUnit, units: timeUnits(u.timeUnit), format: formats.phase, info: TIPS.phase },
        { key: 'stop', label: 'Stop', chars: STOP_CHARS, info: TIPS.stop },
        ...['x', 'y', 'z'].flatMap((c) => [axis(c, `$${c}$`, u.lengthUnit, formats.length), axis(`v${c}`, `$v_${c}$`, u.velocityUnit, formats.velocity)]),
      ];
    }
    const a = this._arc;
    const s = a?.state;
    this.readouts.set('phase', a === null ? NaN : a.phase * u.time);
    this.readouts.set('stop', a === null ? '' : STOPS[a.stop]);
    ['x', 'y', 'z'].forEach((c, i) => {
      this.readouts.set(c, s === undefined ? NaN : s[i]! * u.length);
      this.readouts.set(`v${c}`, s === undefined ? NaN : s[i + 3]! * u.velocity);
    });
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'tycho-manifolds': TychoManifoldsElement;
  }
}
