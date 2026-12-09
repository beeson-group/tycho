import type { Members } from './catalog.js';
import type { ArrayInput } from './container.js';
import { librationPoints, propagate, type PropagateOptions, type Propagation } from './cr3bp.js';
import { TychoError } from './errors.js';
import { identifier, type TychoObject } from './objects.js';
import type { LegendEntry } from './runtime/legend.js';
import type { Body, Input, Layer, Reference, TrajectorySet } from './scene.js';

/** An object to draw, with the members of a family when they are known, and whether its legend entry starts hidden. */
export interface SceneObject {
  object: TychoObject;
  members?: Members | null;
  hidden?: boolean;
}

/** The id of the frame in which every part is placed, and the number of the object whose periodic orbit is drawn bold with a head. */
export interface ObjectSceneOptions {
  frame: string;
  selected?: number;
}

/**
 * The parts of a scene in which objects are drawn. A page places them into its scene, and gives the arrays to `loadArrays` and the entries
 * to `setLegend`. The input of the same id is toggled by each legend entry, and the camera of the page is fitted to `points`.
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
const DRAWN_KINDS = ['system', 'periodic-orbit', 'family'];
const NOUNS: Record<string, [string, string]> = {
  system: ['system', 'systems'],
  'periodic-orbit': ['periodic orbit', 'periodic orbits'],
  family: ['periodic orbit family', 'periodic orbit families'],
  trajectory: ['trajectory arc', 'trajectory arcs'],
  transfer: ['transfer', 'transfers'],
};
const DRAWN_LIST = DRAWN_KINDS.map((kind, i) => `${i === DRAWN_KINDS.length - 1 ? 'and ' : ''}${NOUNS[kind]![1]}`).join(', ');
const MODEL_NAMES: Record<string, string> = {
  'cr3bp/2': 'the CR3BP with the secondary parameter σ',
  's2bp/1': 'the S2BP',
  'er3bp/1': 'the ER3BP',
  'bcr4bp/1': 'the BCR4BP',
  'hr4bp/1': 'the HR4BP',
};
const KINDS: Record<string, string> = {
  'periodic-orbit': 'periodic orbit',
  family: 'family',
  system: 'system',
  trajectory: 'trajectory',
  transfer: 'transfer',
};
const COLORMAP: [string, string, ...string[]] = ['#30123b', '#4662d7', '#36aaf9', '#1ae4b6', '#72fe5e', '#c7ef34', '#fabb39', '#f66b19', '#cb2a04', '#7a0403'];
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
const NEARBY = 0.5;

const kindName = (object: TychoObject) => KINDS[object.kind] ?? object.kind;

/**
 * Returns null for an object that {@link objectScene} draws, and otherwise the reason why it is not drawn, as a sentence for the reader of a page.
 * Systems, periodic orbits, and periodic orbit families of the CR3BP are drawn.
 */
export function objectRefusal(object: TychoObject): string | null {
  const [one, many] = NOUNS[object.kind] ?? [object.kind, object.kind];
  if (!DRAWN_KINDS.includes(object.kind)) return `This page supports ${DRAWN_LIST}, but not ${many}.`;
  if (object.recipe?.model === MODEL) return null;
  return `This ${one} was computed in ${MODEL_NAMES[String(object.recipe?.model)] ?? 'another model'}, but this page only supports the CR3BP.`;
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

/**
 * Returns the bodies, the trajectory sets, the layers, and the legend entries of one or more valid objects of one mass ratio, all placed in the frame
 * `options.frame`. A `TychoError` of the rule `object-drawn`, with the message of {@link objectRefusal}, is thrown for an object that is not drawn.
 */
export function objectScene(objects: readonly SceneObject[], options: ObjectSceneOptions): ObjectScene {
  for (const { object } of objects) {
    const refusal = objectRefusal(object);
    if (refusal !== null) throw new TychoError('object-drawn', refusal);
  }
  const { frame } = options;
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
    const text = `${kindName(s.object)} ${identifier(s.object).slice(0, 8)}`;
    return text[0]!.toUpperCase() + text.slice(1);
  };
  const shownBy = (shown: SceneObject, sample: Partial<LegendEntry>) => {
    const id = `show-${objects.indexOf(shown)}`;
    inputs[id] = { kind: 'toggle', default: !shown.hidden, scope: 'shared' };
    entries.push({ id, label: label(shown), hidden: !!shown.hidden, ...sample });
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
    trajectory_sets[id] = set(id, orbits.length, { parameters: { jacobi: { array: `${id}/jacobi`, label: 'C' } } });
    layers.push({
      kind: 'trajectories',
      sets: { set: id },
      members: 'all',
      color: { parameter: 'jacobi', colormap: COLORMAP, range: [lo, hi > lo ? hi : lo + 1], truncate: TRUNCATE },
      opacity: 0.55,
      width: 1,
      visible: shownBy(shown, { colormap: { name: COLORMAP, range: TRUNCATE } }),
    });
    for (const o of orbits) sampled(points, o);
  });
  const orbits = objects.filter((s) => s.object.kind === 'periodic-orbit');
  const bold = orbits.map((s) => trace(s.object.recipe.state as number[], s.object.recipe.period as number, mu, BOLD));
  const drawn = orbits.filter((_, k) => bold[k] !== null);
  const drawnOrbits = bold.filter((o): o is Propagation => o !== null);
  if (drawnOrbits.length > 0) {
    Object.assign(arrays, pack('orbit', drawnOrbits));
    trajectory_sets.orbit = set('orbit', drawnOrbits.length);
    const head = drawn.indexOf(selected);
    drawnOrbits.forEach((o, k) => {
      const main = k === head;
      const visible = shownBy(drawn[k]!, main ? { line: {} } : { line: { color: DIM, dash: DASH } });
      layers.push({
        kind: 'trajectories',
        sets: { set: 'orbit' },
        members: { index: k },
        ...(main ? {} : { color: DIM, dash: DASH }),
        width: main ? 2 : 1.25,
        visible,
      });
      if (main)
        layers.push({
          kind: 'trajectories',
          sets: { set: 'orbit' },
          members: { index: k },
          reveal: 'trail',
          trail: { fraction: 0.06 },
          width: 2,
          head: { size: 7 },
          visible,
        });
      sampled(points, o);
    });
  }
  const followed = trajectory_sets.orbit ? 'orbit' : trajectory_sets['family-0'] ? 'family-0' : 'anchor';
  if (followed === 'anchor') {
    trajectory_sets.anchor = set('anchor', 1);
    Object.assign(arrays, {
      'anchor/offsets': Uint32Array.of(0, 2),
      'anchor/positions': { data: new Float64Array(6), shape: [2, 3] },
      'anchor/time': Float64Array.of(0, 1),
    });
  }
  const bodies: Record<string, Body> = {
    primary: { label: system.primary ?? 'primary', frame, position: [-mu, 0, 0], color: BODY_COLOR[system.primary ?? ''] ?? INK },
    secondary: { label: system.secondary ?? 'secondary', frame, position: [1 - mu, 0, 0], color: BODY_COLOR[system.secondary ?? ''] ?? INK },
  };
  const near = nearbyPoints(points, libration);
  for (const k of near) bodies[`L${k + 1}`] = { label: `L${k + 1}`, frame, position: libration[k] as [number, number, number], color: DIM };
  const systemShown = objects.find((s) => s.object.kind === 'system');
  const bodiesVisible =
    systemShown === undefined ? {} : { visible: shownBy(systemShown, { marker: { shape: 'disc', color: BODY_COLOR[system.secondary ?? ''] ?? INK } }) };
  layers.push(
    { kind: 'body', body: 'primary', size: 8, ...bodiesVisible },
    { kind: 'body', body: 'secondary', size: 6, ...bodiesVisible },
    ...near.map((k): Layer => ({ kind: 'body', body: `L${k + 1}`, size: 4, ...bodiesVisible })),
  );
  return {
    bodies,
    trajectory_sets,
    layers,
    inputs,
    arrays,
    entries,
    reference: { sets: { set: followed }, member: { index: 0 } },
    points: points.length > 0 ? [...points, ...near.map((k) => libration[k]!)] : [[-mu, 0, 0], [1 - mu, 0, 0], ...libration],
  };
}
