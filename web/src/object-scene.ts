import type { Members } from './catalog.js';
import { MemoryArrays, type ArrayInput } from './container.js';
import { LIBRATION_POINTS, librationLayer, librationPoints, propagate, type PropagateOptions, type Propagation } from './cr3bp.js';
import { TychoError } from './errors.js';
import { identifier, resolveArray, type ArrayReference, type TychoObject } from './objects.js';
import type { LegendEntry } from './runtime/legend.js';
import { plainLabel } from './runtime/math.js';
import type { Body, Input, Layer, Reference, TrajectorySet } from './scene.js';

/**
 * An object to display, with the members of a family when they are known, whether its legend entry starts hidden, and the color of its periodic orbit.
 * The `arrays` of an ephemeris trajectory contain the bytes of its samples under their SHA-256.
 */
export interface SceneObject {
  object: TychoObject;
  members?: Members | null;
  hidden?: boolean;
  color?: string;
  arrays?: Readonly<Record<string, ArrayBuffer>>;
}

/**
 * The id of the frame in which every part is placed, and the number of the object whose periodic orbit is displayed bold with a head. Every id of
 * the parts starts with `prefix`. With `pair`, the frame is a pair frame of the page, whose bodies are displayed by the page: the orbits are read
 * at the reference of the panel and dashed, the head follows the clock of the pair, no body is displayed, and each label is the first eight characters
 * of the identifier of its object, with the detail `CR3BP`.
 *
 * An ephemeris trajectory is displayed only with `clock`, the channel of the epoch clock of the page and the seconds of TDB in one of its units, counted
 * from J2000. Only the samples inside the `range` of this clock, given in its units, are displayed. Its frame is then the frame of the page in km about its
 * center, with the axes of ECLIPJ2000. Its label is the first eight characters of the identifier of the object from which it was propagated, with the
 * detail `ephemeris`.
 */
export interface ObjectSceneOptions {
  frame: string;
  selected?: number;
  prefix?: string;
  pair?: boolean;
  clock?: { channel: string; seconds: number; range?: readonly [number, number] };
}

/**
 * The parts of a scene in which objects are displayed. A page places them into its scene, and gives the arrays to `loadArrays` and the entries
 * to `setLegend`. The input of the same id is toggled by each legend entry, and `points` are positions on the objects.
 */
export interface ObjectScene {
  bodies: Record<string, Body>;
  trajectory_sets: Record<string, TrajectorySet>;
  layers: Layer[];
  inputs: Record<string, Input>;
  arrays: Record<string, ArrayInput>;
  entries: LegendEntry[];
  reference: Reference;
  points: number[][];
}

const MODEL = 'cr3bp/1';
const EPHEMERIS = 'ephemeris/1';
const DRAWN_KINDS = ['system', 'equilibrium-point', 'periodic-orbit', 'family', 'trajectory', 'transfer'];
const NOUNS: Record<string, [string, string]> = {
  system: ['system', 'systems'],
  'equilibrium-point': ['equilibrium point', 'equilibrium points'],
  'periodic-orbit': ['periodic orbit', 'periodic orbits'],
  family: ['periodic orbit family', 'periodic orbit families'],
  trajectory: ['trajectory arc', 'trajectory arcs'],
  transfer: ['transfer', 'transfers'],
  'low-thrust-transfer': ['low-thrust transfer', 'low-thrust transfers'],
};
const MODEL_NAMES: Record<string, string> = {
  'cr3bp/1': 'CR3BP',
  'cr3bp/2': 'CR3BP with $\\sigma$',
  's2bp/1': 'S2BP',
  'er3bp/1': 'ER3BP',
  'bcr4bp/1': 'BCR4BP',
  'hr4bp/1': 'HR4BP',
  [EPHEMERIS]: 'Ephemeris',
};
const IN_WORDS: Record<string, string> = {
  'cr3bp/2': 'the CR3BP with the secondary parameter $\\sigma$',
  [EPHEMERIS]: 'the ephemeris model on the SPICE kernels of the Solar system ephemeris page',
};
const KINDS: Record<string, string> = {
  'equilibrium-point': 'equilibrium point',
  'periodic-orbit': 'periodic orbit',
  family: 'family',
  system: 'system',
  trajectory: 'trajectory',
  transfer: 'transfer',
  'low-thrust-transfer': 'low-thrust transfer',
};
const COLORMAP = 'turbo';
const TRUNCATE: [number, number] = [0.1, 0.92];
const INK = '#f2f2ef';
const DASH: [number, number] = [5, 4];
const DIM = '#8d8d88';
const BODY_COLOR: Record<string, string> = {
  Sun: '#ffcc33',
  Earth: '#56b4e9',
  Moon: '#999999',
  Mars: '#e27b58',
  Phobos: '#8a7f73',
  Jupiter: '#d39c7e',
  Europa: '#c8b48c',
  Saturn: '#a49b72',
  Enceladus: '#dfeaf0',
  Titan: '#d9a441',
};
const BOLD: PropagateOptions = { minSamples: 400, maxSamples: 1200 };
const FAINT: PropagateOptions = { rtol: 1e-9, atol: 1e-9, minSamples: 96, maxSamples: 160 };
const FAMILY_SHOWN = 40;
const RING = 11;
const DOT = 4;
const ARROW_SHARE = 0.15;
const NEARBY = 0.5;

const kindName = (object: TychoObject) => KINDS[object.kind] ?? object.kind;

/** The name of the kind of an object in words, e.g. "periodic orbit" for `periodic-orbit`, or its plural with `plural`. */
export function kindNoun(kind: string, plural = false): string {
  return NOUNS[kind]?.[plural ? 1 : 0] ?? kind;
}

/** The name of a model in capitals, as a page shows it to a reader, e.g. CR3BP for `cr3bp/1`. An id that is not a model is returned as it is. */
export function modelName(model: string): string {
  return Object.hasOwn(MODEL_NAMES, model) ? MODEL_NAMES[model]! : model;
}

const inWords = (model: string) => IN_WORDS[model] ?? (Object.hasOwn(MODEL_NAMES, model) ? `the ${modelName(model)}` : 'another model');

const listed = (words: string[]) => (words.length < 3 ? words.join(' and ') : `${words.slice(0, -1).join(', ')}, and ${words.at(-1)}`);

/**
 * Returns null for an object that a page displays, and otherwise the reason why it is not displayed, as a sentence for the reader of the page.
 * `drawn` lists the kinds that the page displays, by default the kinds that {@link objectScene} displays: systems, equilibrium points, periodic orbits,
 * periodic orbit families, trajectories, and transfers. Objects of the CR3BP alone are displayed.
 */
export function objectRefusal(object: TychoObject, drawn: string[] = DRAWN_KINDS): string | null {
  if (!drawn.includes(object.kind)) return `This page supports ${listed(drawn.map((kind) => kindNoun(kind, true)))}, but not ${kindNoun(object.kind, true)}.`;
  if (object.recipe?.model === MODEL) return null;
  return `This ${kindNoun(object.kind)} was computed in ${inWords(String(object.recipe?.model))}, but this page only supports the ${modelName(MODEL)}.`;
}

function pack(name: string, orbits: Propagation[]): Record<string, ArrayInput> {
  const total = orbits.reduce((sum, o) => sum + o.time.length, 0);
  const positions = new Float64Array(3 * total);
  const time = new Float64Array(total);
  const offsets = new Uint32Array(orbits.length + 1);
  let at = 0;
  orbits.forEach((orbit, k) => {
    for (let r = 0; r < orbit.time.length; r++, at++) {
      for (let c = 0; c < 3; c++) positions[3 * at + c] = orbit.states[6 * r + c]!;
      time[at] = orbit.time[r]!;
    }
    offsets[k + 1] = at;
  });
  return {
    [`${name}/offsets`]: offsets,
    [`${name}/positions`]: { data: positions, shape: [total, 3] },
    [`${name}/time`]: time,
  };
}

function thinned(count: number): number[] {
  if (count <= FAMILY_SHOWN) return Array.from({ length: count }, (_, i) => i);
  return [...new Set(Array.from({ length: FAMILY_SHOWN }, (_, k) => Math.round((k * (count - 1)) / (FAMILY_SHOWN - 1))))];
}

function trace(state: ArrayLike<number>, period: number, mu: number, options: PropagateOptions): Propagation | null {
  try {
    return propagate(state, mu, period, options);
  } catch {
    return null;
  }
}

function sampled(points: number[][], orbit: Propagation): void {
  for (let r = 0; r < orbit.time.length; r += 4) points.push([orbit.states[6 * r]!, orbit.states[6 * r + 1]!, orbit.states[6 * r + 2]!]);
}

function nearbyPoints(points: number[][], libration: number[][]): number[] {
  if (points.length === 0) return [0, 1, 2, 3, 4];
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const p of points)
    for (let c = 0; c < 3; c++) {
      lo[c] = Math.min(lo[c]!, p[c]!);
      hi[c] = Math.max(hi[c]!, p[c]!);
    }
  const size = Math.max(...hi.map((h, c) => h - lo[c]!));
  const center = lo.map((l, c) => (l + hi[c]!) / 2);
  const reach = libration.map((p) => Math.max(...p.map((v, c) => Math.abs(v - center[c]!) - (hi[c]! - lo[c]!) / 2)));
  const near = reach.flatMap((r, k) => (r <= NEARBY * size ? [k] : []));
  return near.length > 0 ? near : [reach.indexOf(Math.min(...reach))];
}

interface Burn {
  time: number;
  dv: number[];
}

const last = (p: Propagation) => p.states.slice(-6);

function joined(pieces: { start: number; arc: Propagation }[]): Propagation {
  const time: number[] = [];
  const states: number[] = [];
  pieces.forEach(({ start, arc }, k) => {
    for (let r = k === 0 ? 0 : 1; r < arc.time.length; r++) {
      time.push(start + arc.time[r]!);
      for (let c = 0; c < 6; c++) states.push(arc.states[6 * r + c]!);
    }
  });
  return { ...pieces[0]!.arc, time: Float64Array.from(time), states: Float64Array.from(states) };
}

function transferPath(recipe: Record<string, unknown>, mu: number): { arcs: Propagation; burns: { position: number[]; dv: number[] }[] } | null {
  const burns = recipe.burns as Burn[];
  const end = burns[0]!.time + (recipe.time_of_flight as number);
  let state = Float64Array.from((recipe.departure as { recipe: { state: number[] } }).recipe.state);
  if (burns[0]!.time !== 0) {
    const coast = trace(state, burns[0]!.time, mu, FAINT);
    if (coast === null) return null;
    state = last(coast);
  }
  const pieces: { start: number; arc: Propagation }[] = [];
  const marks: { position: number[]; dv: number[] }[] = [];
  for (const [k, burn] of burns.entries()) {
    marks.push({ position: Array.from(state.subarray(0, 3)), dv: burn.dv });
    for (let c = 0; c < 3; c++) state[3 + c]! += burn.dv[c]!;
    const until = burns[k + 1]?.time ?? end;
    if (!(until > burn.time)) continue;
    const arc = trace(state, until - burn.time, mu, BOLD);
    if (arc === null) return null;
    pieces.push({ start: burn.time, arc });
    state = last(arc);
  }
  return pieces.length === 0 ? null : { arcs: joined(pieces), burns: marks };
}

function pathOf(object: TychoObject, mu: number): Propagation | null {
  const { recipe } = object;
  if (object.kind === 'periodic-orbit') return trace(recipe.state as number[], recipe.period as number, mu, BOLD);
  return trace(recipe.state as number[], recipe.duration as number, mu, BOLD);
}

const isEphemeris = (object: TychoObject) => object.kind === 'trajectory' && object.recipe?.model === EPHEMERIS;

function ephemerisSamples(shown: SceneObject, { seconds, range }: NonNullable<ObjectSceneOptions['clock']>): { time: Float64Array; state: Float64Array } {
  const { time, state } = shown.object.samples as Record<'time' | 'state', ArrayReference>;
  const read = (reference: ArrayReference) => {
    const buffer = shown.arrays?.[reference.sha256];
    if (buffer === undefined || buffer.byteLength % 8 !== 0) throw new TychoError('object-array', `the array ${reference.sha256} is not given`);
    const data = new Float64Array(buffer);
    return resolveArray(reference, new MemoryArrays({ [reference.sha256]: { data, shape: reference.shape } })).data as Float64Array;
  };
  const samples = { time: read(time), state: read(state) };
  if (samples.time.some((t, k) => k > 0 && !(t > samples.time[k - 1]!)))
    throw new TychoError('object-drawn', 'The times of the samples of this ephemeris trajectory do not increase.');
  if (range === undefined) return samples;
  let from = 0;
  let to = samples.time.length;
  while (from < to && samples.time[from]! < range[0] * seconds) from++;
  while (to > from && samples.time[to - 1]! > range[1] * seconds) to--;
  if (to - from < 2) throw new TychoError('object-span', 'This ephemeris trajectory is outside the time span of this page.');
  return { time: samples.time.subarray(from, to), state: samples.state.subarray(6 * from, 6 * to) };
}

function ephemerisScene(objects: readonly SceneObject[], options: ObjectSceneOptions): ObjectScene {
  const { frame, clock } = options;
  if (clock === undefined) throw new TychoError('object-drawn', 'This page does not display ephemeris trajectories.');
  const trajectory_sets: Record<string, TrajectorySet> = {};
  const arrays: Record<string, ArrayInput> = {};
  const bodies: Record<string, Body> = {};
  const layers: Layer[] = [];
  const inputs: Record<string, Input> = {};
  const entries: LegendEntry[] = [];
  const points: number[][] = [];
  objects.forEach((shown, n) => {
    const { time, state } = ephemerisSamples(shown, clock);
    const id = `ephemeris-${n}`;
    const positions = new Float64Array(3 * time.length);
    for (let k = 0; k < time.length; k++) for (let c = 0; c < 3; c++) positions[3 * k + c] = state[6 * k + c]!;
    for (let k = 0; k < time.length; k += 8) points.push([positions[3 * k]!, positions[3 * k + 1]!, positions[3 * k + 2]!]);
    Object.assign(arrays, {
      [`${id}/offsets`]: Uint32Array.of(0, time.length),
      [`${id}/positions`]: { data: positions, shape: [time.length, 3] },
      [`${id}/time`]: time.map((t) => t / clock.seconds),
    });
    trajectory_sets[id] = {
      frame,
      trajectories: 1,
      offsets: `${id}/offsets`,
      positions: `${id}/positions`,
      channels: { [clock.channel]: { array: `${id}/time` } },
    };
    const look = shown.color === undefined ? {} : { color: shown.color };
    const from = String(shown.object.source?.from ?? identifier(shown.object)).slice(0, 8);
    const input = `show-${n}`;
    inputs[input] = { kind: 'toggle', default: !shown.hidden, scope: 'shared' };
    entries.push({ id: input, label: from, detail: 'ephemeris', hidden: !!shown.hidden, line: look });
    const visible = { input };
    layers.push({ kind: 'trajectories', sets: { set: id }, members: { index: 0 }, ...look, width: 1.25, fit: false, visible });
    bodies[id] = { trajectory: { set: id, member: 0 }, before: 'hidden', after: 'hidden', ...look };
    layers.push({ kind: 'body', body: id, size: 7, visible });
  });
  return prefixed(options.prefix ?? '', {
    bodies,
    trajectory_sets,
    layers,
    inputs,
    arrays,
    entries,
    reference: { sets: { set: 'ephemeris-0' }, member: { index: 0 } },
    points,
  });
}

/**
 * Returns the bodies, the trajectory sets, the layers, and the legend entries of one or more valid objects of one mass ratio, all placed in the frame
 * `options.frame`. A `TychoError` of the rule `object-drawn`, with the message of {@link objectRefusal}, is thrown for an object that is not displayed.
 * Ephemeris trajectories are displayed together, without objects of the CR3BP, on the clock of `options.clock`. Each sample of a path is placed at
 * its own time, and its dot follows the clock within the span of its samples and is hidden outside it.
 */
export function objectScene(objects: readonly SceneObject[], options: ObjectSceneOptions): ObjectScene {
  if (objects.length > 0 && objects.every((s) => isEphemeris(s.object))) return ephemerisScene(objects, options);
  for (const { object } of objects) {
    const refusal = objectRefusal(object);
    if (refusal !== null) throw new TychoError('object-drawn', plainLabel(refusal));
  }
  const { frame, pair = false } = options;
  const onPair: { read_from?: 'reference'; fit?: false } = pair ? { read_from: 'reference', fit: false } : {};
  const selected = objects[options.selected ?? 0]!;
  const mu = selected.object.recipe.mass_ratio as number;
  const system = objects.find((s) => s.object.system)?.object.system ?? {};
  const libration = librationPoints(mu);
  const trajectory_sets: Record<string, TrajectorySet> = {};
  const arrays: Record<string, ArrayInput> = {};
  const layers: Layer[] = [];
  const points: number[][] = [];
  const inputs: Record<string, Input> = {};
  const entries: LegendEntry[] = [];
  const label = (s: SceneObject) => {
    const id = identifier(s.object).slice(0, 8);
    const kind = kindName(s.object);
    return pair ? id : `${kind[0]!.toUpperCase()}${kind.slice(1)} ${id}`;
  };
  const shownBy = (shown: SceneObject, sample: Partial<LegendEntry>) => {
    const id = `show-${objects.indexOf(shown)}`;
    inputs[id] = { kind: 'toggle', default: !shown.hidden, scope: 'shared' };
    entries.push({ id, label: label(shown), ...(pair ? { detail: 'CR3BP' } : {}), hidden: !!shown.hidden, ...sample });
    return { input: id };
  };
  const set = (id: string, count: number, extra: Partial<TrajectorySet> = {}): TrajectorySet => ({
    frame,
    trajectories: count,
    offsets: `${id}/offsets`,
    positions: `${id}/positions`,
    channels: { time: { array: `${id}/time` } },
    ...extra,
  });
  const families: { shown: SceneObject; orbits: Propagation[]; values: number[] }[] = [];
  for (const shown of objects) {
    const m = shown.members;
    if (shown.object.kind !== 'family' || !m) continue;
    const orbits: Propagation[] = [];
    const values: number[] = [];
    for (const i of thinned(m.count)) {
      const orbit = trace(m.state.subarray(6 * i, 6 * i + 6), m.period[i]!, mu, FAINT);
      if (orbit === null) continue;
      orbits.push(orbit);
      values.push(m.jacobi[i]!);
    }
    if (orbits.length > 0) families.push({ shown, orbits, values });
  }
  const familyValues = families.flatMap((f) => f.values);
  const lo = Math.min(...familyValues);
  const hi = Math.max(...familyValues);
  families.forEach(({ shown, orbits, values }, n) => {
    const id = `family-${n}`;
    Object.assign(arrays, pack(id, orbits), { [`${id}/jacobi`]: Float64Array.from(values) });
    trajectory_sets[id] = set(id, orbits.length, { parameters: { jacobi: { array: `${id}/jacobi`, label: '$C$' } } });
    layers.push({
      kind: 'trajectories',
      sets: { set: id },
      members: 'all',
      color: { parameter: 'jacobi', colormap: COLORMAP, range: [lo, hi > lo ? hi : lo + 1], truncate: TRUNCATE },
      opacity: 0.55,
      width: 1,
      ...onPair,
      visible: shownBy(shown, { colormap: { name: COLORMAP, range: TRUNCATE } }),
    });
    for (const o of orbits) sampled(points, o);
  });
  const orbits = objects.filter((s) => ['periodic-orbit', 'trajectory', 'transfer'].includes(s.object.kind));
  const transfers = new Map(orbits.filter((s) => s.object.kind === 'transfer').map((s) => [s, transferPath(s.object.recipe, mu)]));
  const bold = orbits.map((s) => (transfers.has(s) ? (transfers.get(s)?.arcs ?? null) : pathOf(s.object, mu)));
  const shownWith = new Map<SceneObject, Layer['visible']>();
  const drawn = orbits.filter((_, k) => bold[k] !== null);
  const drawnOrbits = bold.filter((o): o is Propagation => o !== null);
  if (drawnOrbits.length > 0) {
    Object.assign(arrays, pack('orbit', drawnOrbits));
    trajectory_sets.orbit = set('orbit', drawnOrbits.length);
    const head = drawn.indexOf(selected);
    drawnOrbits.forEach((o, k) => {
      const main = k === head;
      const color = drawn[k]!.color ?? (main ? undefined : DIM);
      const look = { ...(color === undefined ? {} : { color }), ...(main && !pair ? {} : { dash: DASH }) };
      const visible = shownBy(drawn[k]!, { line: look });
      shownWith.set(drawn[k]!, visible);
      layers.push({
        kind: 'trajectories',
        sets: { set: 'orbit' },
        members: { index: k },
        ...look,
        width: main ? 2 : 1.25,
        ...onPair,
        visible,
      });
      if (main)
        layers.push({
          kind: 'trajectories',
          sets: { set: 'orbit' },
          members: { index: k },
          ...(color === undefined ? {} : { color }),
          reveal: 'trail',
          trail: { fraction: 0.06 },
          width: 2,
          head: { size: 7 },
          ...onPair,
          ...(pair ? { clock: { channel: 'time', frame } } : {}),
          visible,
        });
      sampled(points, o);
    });
  }
  objects.forEach((shown, n) => {
    const visible = shownWith.get(shown);
    const path = transfers.get(shown);
    if (visible === undefined || !path) return;
    const { recipe } = shown.object;
    const ends = (['departure', 'arrival'] as const).map((role) => {
      const end = (recipe[role] as { recipe: Record<string, unknown> }).recipe;
      return trace(end.state as number[], end.period as number, mu, FAINT);
    });
    const endOrbits = ends.filter((o): o is Propagation => o !== null);
    if (endOrbits.length > 0) {
      const id = `ends-${n}`;
      Object.assign(arrays, pack(id, endOrbits));
      trajectory_sets[id] = set(id, endOrbits.length);
      layers.push({ kind: 'trajectories', sets: { set: id }, members: 'all', color: DIM, dash: DASH, width: 1.25, ...onPair, visible });
      for (const o of endOrbits) sampled(points, o);
    }
    const id = `burns-${n}`;
    const count = path.burns.length;
    const positions = new Float64Array(6 * count);
    const vectors = [0, 1, 2].map(() => new Float64Array(2 * count));
    path.burns.forEach(({ position, dv }, k) => {
      positions.set(position, 6 * k);
      positions.set(position, 6 * k + 3);
      for (let c = 0; c < 3; c++) vectors[c]!.fill(dv[c]!, 2 * k, 2 * k + 2);
    });
    const largest = Math.max(...path.burns.map(({ dv }) => Math.hypot(...dv)));
    const extent = Math.max(...[0, 1, 2].map((c) => Math.max(...points.map((p) => p[c]!)) - Math.min(...points.map((p) => p[c]!))));
    Object.assign(arrays, {
      [`${id}/offsets`]: Uint32Array.from({ length: count + 1 }, (_, k) => 2 * k),
      [`${id}/positions`]: { data: positions, shape: [2 * count, 3] },
      [`${id}/time`]: Float64Array.from({ length: 2 * count }, (_, k) => k % 2),
      ...Object.fromEntries(['vx', 'vy', 'vz'].map((c, k) => [`${id}/${c}`, vectors[k]!])),
    });
    trajectory_sets[id] = {
      ...set(id, count),
      channels: Object.fromEntries(['time', 'vx', 'vy', 'vz'].map((c) => [c, { array: `${id}/${c}` }])),
    };
    const color = shown.color ?? INK;
    const burnSet = { sets: { set: id }, members: 'all' as const, visible };
    layers.push(
      { kind: 'points', ...burnSet, fit: false, marker: { shape: 'ring', size: RING, color } },
      { kind: 'points', ...burnSet, fit: false, marker: { size: DOT, color } },
      {
        kind: 'arrow',
        ...burnSet,
        vector: ['vx', 'vy', 'vz'],
        scale: largest > 0 ? (ARROW_SHARE * extent) / largest : 1,
        color,
        width: 2.5,
        head: { size: 12 },
      },
    );
  });
  const followed = trajectory_sets.orbit ? 'orbit' : trajectory_sets['family-0'] ? 'family-0' : 'anchor';
  if (followed === 'anchor') {
    trajectory_sets.anchor = set('anchor', 1);
    Object.assign(arrays, {
      'anchor/offsets': Uint32Array.of(0, 2),
      'anchor/positions': { data: new Float64Array(6), shape: [2, 3] },
      'anchor/time': Float64Array.of(0, 1),
    });
  }
  const bodies: Record<string, Body> = {};
  const marked = new Set<number>();
  const librationMarks = (id: string, ks: readonly number[], color: string, visible: Layer['visible'] | undefined, fit = false) => {
    trajectory_sets[id] = set(id, ks.length, { periodic: true });
    const positions = new Float64Array(6 * ks.length);
    ks.forEach((k, n) => {
      positions.set(libration[k]!, 6 * n);
      positions.set(libration[k]!, 6 * n + 3);
    });
    Object.assign(arrays, {
      [`${id}/offsets`]: Uint32Array.from({ length: ks.length + 1 }, (_, n) => 2 * n),
      [`${id}/positions`]: { data: positions, shape: [2 * ks.length, 3] },
      [`${id}/time`]: Float64Array.from({ length: 2 * ks.length }, (_, n) => n % 2),
    });
    layers.push({ ...librationLayer(id, color), fit, ...(visible ? { visible } : {}) });
  };
  objects.forEach((shown, n) => {
    if (shown.object.kind !== 'equilibrium-point') return;
    const k = (shown.object.recipe.point as number) - 1;
    const color = shown.color ?? INK;
    bodies[`point-${n}`] = { label: LIBRATION_POINTS.names[k]!, frame, position: libration[k] as [number, number, number], color };
    const visible = shownBy(shown, {
      marker: { shape: LIBRATION_POINTS.marker.shape, size: LIBRATION_POINTS.marker.size, edgeWidth: LIBRATION_POINTS.marker.edge_width, color },
    });
    layers.push({ kind: 'body', body: `point-${n}`, size: 7, opacity: 0, visible });
    librationMarks(`point-${n}-marker`, [k], color, visible, !pair && followed !== 'anchor');
    points.push(libration[k]!);
    marked.add(k);
  });
  const near = pair ? [] : nearbyPoints(points, libration).filter((k) => !marked.has(k));
  if (!pair) {
    bodies.primary = { label: system.primary ?? 'primary', frame, position: [-mu, 0, 0], color: BODY_COLOR[system.primary ?? ''] ?? INK };
    bodies.secondary = { label: system.secondary ?? 'secondary', frame, position: [1 - mu, 0, 0], color: BODY_COLOR[system.secondary ?? ''] ?? INK };
    for (const k of near) bodies[`L${k + 1}`] = { label: LIBRATION_POINTS.names[k]!, frame, position: libration[k] as [number, number, number], color: DIM };
    const systemShown = objects.find((s) => s.object.kind === 'system');
    const bodiesVisible =
      systemShown === undefined ? {} : { visible: shownBy(systemShown, { marker: { shape: 'disc', color: BODY_COLOR[system.secondary ?? ''] ?? INK } }) };
    layers.push({ kind: 'body', body: 'primary', size: 8, ...bodiesVisible }, { kind: 'body', body: 'secondary', size: 6, ...bodiesVisible });
    if (near.length > 0) {
      inputs['show-points'] = { kind: 'toggle', default: true, scope: 'shared' };
      const { shape, size, edge_width } = LIBRATION_POINTS.marker;
      entries.push({ id: 'show-points', label: LIBRATION_POINTS.label, hidden: false, marker: { shape, size, edgeWidth: edge_width, color: DIM } });
      const visible = { input: 'show-points' };
      layers.push(...near.map((k): Layer => ({ kind: 'body', body: `L${k + 1}`, size: 4, opacity: 0, visible })));
      librationMarks('points', near, DIM, visible);
    }
  }
  return prefixed(options.prefix ?? '', {
    bodies,
    trajectory_sets,
    layers,
    inputs,
    arrays,
    entries,
    reference: { sets: { set: followed }, member: { index: 0 } },
    points: points.length > 0 ? [...points, ...near.map((k) => libration[k]!)] : [[-mu, 0, 0], [1 - mu, 0, 0], ...libration],
  });
}

function prefixed(prefix: string, drawn: ObjectScene): ObjectScene {
  if (prefix === '') return drawn;
  const named = <T>(record: Record<string, T>, each: (value: T) => T = (v) => v) =>
    Object.fromEntries(Object.entries(record).map(([id, value]) => [prefix + id, each(value)]));
  const values = <T>(record: Record<string, T> | undefined) =>
    record &&
    Object.fromEntries(Object.entries(record).map(([k, v]) => [k, v && typeof v === 'object' && 'array' in v ? { ...v, array: prefix + v.array } : v]));
  const set = (s: TrajectorySet): TrajectorySet =>
    ({ ...s, offsets: prefix + s.offsets, positions: prefix + s.positions, channels: values(s.channels), parameters: values(s.parameters) }) as TrajectorySet;
  const layer = (l: Layer): Layer => {
    const out = { ...l } as Record<string, unknown>;
    if ('sets' in l && l.sets !== undefined && 'set' in l.sets) out.sets = { ...l.sets, set: prefix + l.sets.set };
    if ('body' in l && typeof l.body === 'string') out.body = prefix + l.body;
    if (l.visible !== undefined && typeof l.visible === 'object' && 'input' in l.visible) out.visible = { input: prefix + l.visible.input };
    return out as unknown as Layer;
  };
  return {
    ...drawn,
    bodies: named(drawn.bodies, (b) => (b.trajectory === undefined ? b : { ...b, trajectory: { ...b.trajectory, set: prefix + b.trajectory.set } })),
    trajectory_sets: named(drawn.trajectory_sets, set),
    layers: drawn.layers.map(layer),
    inputs: named(drawn.inputs),
    arrays: named(drawn.arrays),
    entries: drawn.entries.map((e) => ({ ...e, id: prefix + e.id })),
    reference: { ...drawn.reference, sets: { set: prefix + (drawn.reference.sets as { set: string }).set } },
  };
}
