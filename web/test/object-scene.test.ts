import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { lookup, members } from '../src/catalog';
import { TychoError } from '../src/errors';
import { kindNoun, modelName, objectRefusal, objectScene } from '../src/object-scene';
import { arrayReference, identifier, validateObject, type TychoObject } from '../src/objects';
import { SCENE_MAJOR, SCENE_MINOR, type Scene } from '../src/scene';
import { validate } from '../src/validate';
import { MemoryArrays } from '../src/container';
import { evaluate } from '../src/evaluate';
import type { BodyLayerResult, LayerResult, PointsLayerResult, TrajectoriesLayerResult } from '../src/evaluate/types';

const fixture = fileURLToPath(new URL('../../spec/catalog/fixture/', import.meta.url));
const CATALOG = 'https://fixture.test/catalog/';
const ORBIT = 'p15hh57n9yv9yfjb9k1y17bx05b9ab22@2026.12/earth-moon/halo/L1/N';
const FAMILY = 'earth-moon/halo/L1/N';

beforeAll(() =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      try {
        return new Response(readFileSync(join(fixture, String(input).slice(CATALOG.length))));
      } catch {
        return new Response('not found', { status: 404 });
      }
    }),
  ),
);
afterAll(() => vi.unstubAllGlobals());

function sceneOf(drawn: ReturnType<typeof objectScene>): Scene {
  return {
    format: 'tycho-scene',
    version: `${SCENE_MAJOR}.${SCENE_MINOR}`,
    frames: { rotating: { axes: ['x', 'y', 'z'] } },
    inputs: drawn.inputs,
    bodies: drawn.bodies,
    trajectory_sets: drawn.trajectory_sets,
    clock: { mode: 'fraction', channels: ['time'], frame_count: 720, seconds: 12 },
    panels: { rotating: { frame: 'rotating', camera: { kind: '3d' }, reference: drawn.reference, layers: drawn.layers } },
    initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'rotating' } }, layout: { kind: 'panel', id: 'p1' } },
  } as Scene;
}

const DAY = 86400;
const KERNELS = '17d5dc2c2e5cf799914014dd6582e634b100a330e61c4ae389c2f6834f5ed1b2';

function ephemeris(times: number[]): { object: TychoObject; arrays: Record<string, ArrayBuffer> } {
  const time = Float64Array.from(times);
  const state = Float64Array.from(times.flatMap((_, k) => [326000 * Math.cos(k / 4), 326000 * Math.sin(k / 4), 1000 * k, 0, 0.9, 0]));
  const samples = { time: arrayReference(time), state: arrayReference({ data: state, shape: [times.length, 6] }) };
  const object: TychoObject = {
    kind: 'trajectory',
    recipe: {
      model: 'ephemeris/1',
      kernels: KERNELS,
      frame: 'ECLIPJ2000',
      center: 399,
      bodies: [10, 301, 399],
      epoch: times[0]!,
      state: Array.from(state.subarray(0, 6)),
      duration: times.at(-1)! - times[0]!,
    },
    samples,
    source: { name: 'fake propagator', version: '0', from: 'p15hh57n9yv9yfjb9k1y17bx05b9ab22' },
  };
  return { object, arrays: { [samples.time.sha256]: time.buffer, [samples.state.sha256]: state.buffer } };
}

describe('objectScene', () => {
  it('displays a periodic orbit of cr3bp/1 opened by its address, with the Earth, the Moon, the nearby libration points, and a head on the orbit', async () => {
    const { object } = await lookup(ORBIT, { catalog: CATALOG });
    const drawn = objectScene([{ object }], { frame: 'rotating' });
    expect(drawn.bodies.primary).toMatchObject({ label: 'Earth', frame: 'rotating' });
    expect(drawn.bodies.secondary).toMatchObject({ label: 'Moon', frame: 'rotating' });
    expect(Object.keys(drawn.bodies)).toContain('L1');
    expect(drawn.trajectory_sets.orbit).toMatchObject({ frame: 'rotating', trajectories: 1 });
    expect(drawn.reference).toEqual({ sets: { set: 'orbit' }, member: { index: 0 } });
    expect(drawn.layers.filter((l) => l.kind === 'trajectories' && 'head' in l && l.opacity !== 0)).toHaveLength(1);
    expect(drawn.entries).toEqual([
      { id: 'show-0', label: 'Periodic orbit p15hh57n', hidden: false, line: {} },
      { id: 'show-points', label: 'Libration points', hidden: false, marker: { shape: 'cross', size: 7, edgeWidth: 1, color: '#8d8d88' } },
    ]);
    expect(drawn.inputs['show-0']).toEqual({ kind: 'toggle', default: true, scope: 'shared' });
    expect(drawn.points.length).toBeGreaterThan(10);
    expect(() => validate(sceneOf(drawn))).not.toThrow();
  });

  it('displays a family of cr3bp/1 opened by its address, colored by its Jacobi constant, and keeps a hidden object hidden', async () => {
    const found = await lookup(FAMILY, { catalog: CATALOG });
    const family = await members(found.path, { catalog: CATALOG, release: found.release });
    const drawn = objectScene([{ object: found.object, members: family, hidden: true }], { frame: 'rotating' });
    expect(drawn.trajectory_sets['family-0']!.parameters).toEqual({ jacobi: { array: 'family-0/jacobi', label: '$C$' } });
    expect(drawn.reference.sets).toEqual({ set: 'family-0' });
    expect(drawn.entries[0]).toMatchObject({ id: 'show-0', hidden: true, colormap: {} });
    expect(drawn.inputs['show-0']).toMatchObject({ default: false });
    expect(() => validate(sceneOf(drawn))).not.toThrow();
  });

  it('displays a system with its five libration points as crosses, listed and toggled in the legend', () => {
    const drawn = objectScene([{ object: { kind: 'system', recipe: { model: 'cr3bp/1', mass_ratio: 0.1 } } }], { frame: 'rotating' });
    expect(Object.keys(drawn.bodies)).toEqual(['primary', 'secondary', 'L1', 'L2', 'L3', 'L4', 'L5']);
    expect(drawn.reference.sets).toEqual({ set: 'anchor' });
    const marks = drawn.layers
      .filter((l) => l.kind === 'trajectories' && l.opacity === 0)
      .map((l) => [(l as { sets: { set: string } }).sets.set, (l as { head: object }).head]);
    expect(marks).toEqual([['points', { shape: 'cross', size: 7, edge_width: 1, color: '#8d8d88' }]]);
    expect(drawn.trajectory_sets.points!.trajectories).toBe(5);
    expect(drawn.entries.at(-1)).toEqual({
      id: 'show-points',
      label: 'Libration points',
      hidden: false,
      marker: { shape: 'cross', size: 7, edgeWidth: 1, color: '#8d8d88' },
    });
    for (const k of [1, 2, 3, 4, 5])
      expect(drawn.layers).toContainEqual({ kind: 'body', body: `L${k}`, size: 4, opacity: 0, visible: { input: 'show-points' } });
    expect(() => validate(sceneOf(drawn))).not.toThrow();
  });

  it('names every part with a prefix, so that the objects of two calls are placed into one scene', async () => {
    const { object } = await lookup(ORBIT, { catalog: CATALOG });
    const system: TychoObject = { kind: 'system', recipe: { model: 'cr3bp/1', mass_ratio: 0.1 } };
    const a = objectScene([{ object }], { frame: 'rotating', prefix: 'a-' });
    const b = objectScene([{ object: system }], { frame: 'rotating', prefix: 'b-' });
    for (const drawn of [a, b]) {
      const prefix = drawn === a ? 'a-' : 'b-';
      for (const ids of [drawn.bodies, drawn.trajectory_sets, drawn.inputs, drawn.arrays].map(Object.keys))
        for (const id of ids) expect(id.startsWith(prefix)).toBe(true);
      for (const entry of drawn.entries) expect(drawn.inputs[entry.id]).toBeDefined();
      for (const set of Object.values(drawn.trajectory_sets))
        for (const array of [
          set.offsets,
          set.positions,
          ...Object.values(set.channels ?? {}).flatMap((c) => (c !== undefined && 'array' in c ? [c.array] : [])),
        ])
          expect(drawn.arrays[array]).toBeDefined();
    }
    const merged = {
      ...a,
      bodies: { ...a.bodies, ...b.bodies },
      trajectory_sets: { ...a.trajectory_sets, ...b.trajectory_sets },
      inputs: { ...a.inputs, ...b.inputs },
      layers: [...a.layers, ...b.layers],
    };
    expect(a.reference).toEqual({ sets: { set: 'a-orbit' }, member: { index: 0 } });
    expect(() => validate(sceneOf(merged))).not.toThrow();
  });

  it('displays an orbit in a pair frame of the page, on the clock of the pair, without bodies, and labeled by its identifier and its model', async () => {
    const { object } = await lookup(ORBIT, { catalog: CATALOG });
    const drawn = objectScene([{ object }], { frame: 'pair', pair: true });
    expect(drawn.bodies).toEqual({});
    const orbit = drawn.layers.filter((l) => l.kind === 'trajectories');
    expect(orbit.length).toBeGreaterThan(0);
    for (const layer of orbit) expect(layer).toMatchObject({ read_from: 'reference', fit: false });
    expect(orbit.filter((l) => 'head' in l).map((l) => l.clock)).toEqual([{ channel: 'time', frame: 'pair' }]);
    expect(orbit.filter((l) => !('head' in l)).map((l) => l.dash)).toEqual([[5, 4]]);
    expect(drawn.entries[0]!.line).toEqual({ dash: [5, 4] });
    expect(drawn.entries.map((e) => [e.label, e.detail])).toEqual([['p15hh57n', 'CR3BP']]);
    const uniform = { t: { start: 0, step: 1 } };
    const set = (id: string) => ({ frame: 'ecl', trajectories: 1, offsets: `${id}/offsets`, positions: `${id}/positions`, channels: uniform });
    const scene = {
      ...sceneOf(drawn),
      frames: { ecl: {}, pair: { parent: 'ecl', pair: { primary: 'p', secondary: 's', mu: object.recipe.mass_ratio } } },
      bodies: { p: { trajectory: { set: 'p', member: 0 } }, s: { trajectory: { set: 's', member: 0 } } },
      trajectory_sets: { ...drawn.trajectory_sets, p: set('p'), s: set('s') },
      clock: { mode: 'epoch', channels: ['t'], frame_count: 100, range: [0, 50] },
      initial: { clock: { channel: 't' }, panels: { p1: { panel: 'rotating' } }, layout: { kind: 'panel', id: 'p1' } },
    } as Scene;
    scene.panels.rotating = { ...scene.panels.rotating!, frame: 'ecl', reference: { sets: { set: 's' }, member: { index: 0 } } };
    expect(() => validate(scene)).not.toThrow();
  });

  it('displays each periodic orbit and its legend line in the color of its object', async () => {
    const { object } = await lookup(ORBIT, { catalog: CATALOG });
    const drawn = objectScene([{ object, color: '#ff8a3d' }], { frame: 'rotating' });
    for (const layer of drawn.layers.filter((l) => l.kind === 'trajectories' && l.opacity !== 0)) expect(layer).toMatchObject({ color: '#ff8a3d' });
    expect(drawn.entries[0]).toMatchObject({ line: { color: '#ff8a3d' } });
  });

  it('displays an equilibrium point as a marker in the color of its object, also in a pair frame', () => {
    const object: TychoObject = { kind: 'equilibrium-point', recipe: { model: 'cr3bp/1', mass_ratio: 0.1, point: 4 } };
    for (const pair of [false, true]) {
      const drawn = objectScene([{ object, color: '#ff8a3d' }], { frame: 'rotating', pair, prefix: 'e-' });
      const id = Object.keys(drawn.bodies).find((b) => drawn.bodies[b]!.color === '#ff8a3d')!;
      expect(drawn.bodies[id]).toMatchObject({ frame: 'rotating', label: '$\\mathcal{L}_4$' });
      expect((drawn.bodies[id] as { position: number[] }).position.map((x) => +x.toFixed(6))).toEqual([0.4, 0.866025, 0]);
      expect(drawn.layers).toContainEqual(expect.objectContaining({ kind: 'body', body: id, visible: { input: 'e-show-0' } }));
      expect(drawn.entries).toEqual([
        {
          id: 'e-show-0',
          label: pair ? identifier(object).slice(0, 8) : `Equilibrium point ${identifier(object).slice(0, 8)}`,
          ...(pair ? { detail: 'CR3BP' } : {}),
          hidden: false,
          marker: { shape: 'cross', size: 7, edgeWidth: 1, color: '#ff8a3d' },
        },
      ]);
      expect(drawn.layers).toContainEqual(
        expect.objectContaining({ kind: 'trajectories', head: { shape: 'cross', size: 7, edge_width: 1, color: '#ff8a3d' }, visible: { input: 'e-show-0' } }),
      );
    }
    expect(objectRefusal(object)).toBeNull();
  });

  it('keeps the cross of an equilibrium point on its body in an inertial panel at every clock time', async () => {
    const { object: orbit } = await lookup(ORBIT, { catalog: CATALOG });
    const mu = orbit.recipe.mass_ratio as number;
    const point: TychoObject = { kind: 'equilibrium-point', recipe: { model: 'cr3bp/1', mass_ratio: mu, point: 4 } };
    const drawn = objectScene([{ object: orbit }, { object: point }], { frame: 'rotating' });
    const scene = sceneOf(drawn);
    scene.frames.inertial = { parent: 'rotating', rotation: { axis: 'z', angle: { channel: 'time' } } } as Scene['frames'][string];
    scene.panels.rotating!.frame = 'inertial';
    for (const frame of [100, 400]) {
      const { layers } = evaluate(scene, new MemoryArrays(drawn.arrays), scene.initial, frame).panels.p1 as { layers: LayerResult[] };
      const labelled = layers.filter(
        (l): l is BodyLayerResult => l.kind === 'body' && /^\$\\mathcal\{L\}_[1-5]\$$/.test(drawn.bodies[(l as BodyLayerResult).body]!.label ?? ''),
      );
      const crosses = layers.flatMap((l, i) =>
        JSON.stringify(drawn.layers[i]).includes('"cross"')
          ? l.kind === 'points'
            ? (l as PointsLayerResult).members.flatMap((m) => m.points)
            : (l as TrajectoriesLayerResult).members.map((m) => m.head!)
          : [],
      );
      expect(crosses).toHaveLength(labelled.length);
      for (const c of crosses) expect(Math.min(...labelled.map((b) => Math.hypot(...c.map((x, k) => x - b.position![k]!))))).toBeLessThan(1e-9);
    }
  });

  it('names every model in capitals, and keeps an unknown id as it is', () => {
    expect(['cr3bp/1', 'cr3bp/2', 's2bp/1', 'er3bp/1', 'bcr4bp/1', 'hr4bp/1', 'xyz/1'].map(modelName)).toEqual([
      'CR3BP',
      'CR3BP with $\\sigma$',
      'S2BP',
      'ER3BP',
      'BCR4BP',
      'HR4BP',
      'xyz/1',
    ]);
  });

  it('refuses an object of a model it does not display, with a message that names the model', async () => {
    const { object } = await lookup(ORBIT, { catalog: CATALOG });
    const other: TychoObject = { kind: 'periodic-orbit', recipe: { ...object.recipe, model: 'cr3bp/2', secondary_parameter: 0.5 } };
    expect(objectRefusal(object)).toBeNull();
    expect(objectRefusal(other)).toBe(
      'This periodic orbit was computed in the CR3BP with the secondary parameter $\\sigma$, but this page only supports the CR3BP.',
    );
    expect(objectRefusal({ kind: 'periodic-orbit', recipe: { ...object.recipe, model: 's2bp/1' } })).toBe(
      'This periodic orbit was computed in the S2BP, but this page only supports the CR3BP.',
    );
    expect(objectRefusal({ kind: 'trajectory', recipe: { model: 'cr3bp/1' } })).toBeNull();
    expect(objectRefusal({ kind: 'transfer', recipe: { model: 'cr3bp/1' } })).toBeNull();
    expect(objectRefusal({ kind: 'transfer', recipe: { model: 'er3bp/1' } })).toBe(
      'This transfer was computed in the ER3BP, but this page only supports the CR3BP.',
    );
    expect(objectRefusal({ kind: 'periodic-orbit', recipe: { model: 's2bp/1' } })).toBe(
      'This periodic orbit was computed in the S2BP, but this page only supports the CR3BP.',
    );
    expect(objectRefusal({ kind: 'comet', recipe: { model: 'cr3bp/1' } })).toBe(
      'This page supports systems, equilibrium points, periodic orbits, periodic orbit families, trajectory arcs, and transfers, but not comet.',
    );
    expect(() => objectScene([{ object }, { object: other }], { frame: 'rotating' })).toThrow(TychoError);
    expect(() => objectScene([{ object: other }], { frame: 'rotating' })).toThrow(/object-drawn.*the CR3BP with the secondary parameter σ/);
  });

  it('lists the kinds that a page displays in the refusal of another kind, by default those that objectScene displays', () => {
    const family: TychoObject = { kind: 'family', recipe: { model: 'cr3bp/1' } };
    expect(objectRefusal(family)).toBeNull();
    expect(objectRefusal(family, ['system', 'equilibrium-point', 'periodic-orbit'])).toBe(
      'This page supports systems, equilibrium points, and periodic orbits, but not periodic orbit families.',
    );
    expect(objectRefusal({ kind: 'transfer', recipe: { model: 'cr3bp/1' } }, ['system', 'periodic-orbit'])).toBe(
      'This page supports systems and periodic orbits, but not transfers.',
    );
    expect([kindNoun('family'), kindNoun('equilibrium-point', true), kindNoun('unknown')]).toEqual(['periodic orbit family', 'equilibrium points', 'unknown']);
  });
});

describe('objectScene of a trajectory and a transfer of the CR3BP', () => {
  const MU = 0.012150584269940354;
  const halo = (x: number): TychoObject => ({
    kind: 'periodic-orbit',
    recipe: { model: 'cr3bp/1', mass_ratio: MU, state: [x, 0, 0.2, 0, -0.2, 0], period: 2.5 },
  });
  const transfer: TychoObject = {
    kind: 'transfer',
    recipe: {
      model: 'cr3bp/1',
      mass_ratio: MU,
      departure: halo(0.82),
      arrival: halo(1.12),
      burns: [
        { time: 0.5, dv: [0, 0.05, 0] },
        { time: 1.5, dv: [0.02, -0.03, 0] },
      ],
      time_of_flight: 2,
    },
    parameters: { total_dv: 0.0861 },
  };
  const trajectory: TychoObject = { kind: 'trajectory', recipe: { model: 'cr3bp/1', mass_ratio: MU, state: [0.82, 0, 0.2, 0, -0.2, 0], duration: 3 } };

  it('displays a transfer as its arcs, its departure and arrival orbits, and a ring, a dot, and an arrow at each burn, in a valid scene', () => {
    validateObject(transfer);
    const drawn = objectScene([{ object: transfer }], { frame: 'rotating' });
    expect(() => validate(sceneOf(drawn))).not.toThrow();
    expect(drawn.trajectory_sets['ends-0']?.trajectories).toBe(2);
    expect(drawn.trajectory_sets['burns-0']?.trajectories).toBe(2);
    const burnLayers = drawn.layers.filter((l) => 'sets' in l && (l.sets as { set: string }).set === 'burns-0');
    expect(burnLayers.map((l) => l.kind)).toEqual(['points', 'points', 'arrow']);
    expect((burnLayers[0] as { marker: { shape: string } }).marker.shape).toBe('ring');
    const time = drawn.arrays['orbit/time'] as Float64Array;
    expect(time[0]).toBeCloseTo(0.5, 12);
    expect(time.at(-1)).toBeCloseTo(2.5, 12);
    expect(drawn.entries.map((e) => e.label)).toEqual([`Transfer ${identifier(transfer).slice(0, 8)}`, 'Libration points']);
    expect(drawn.reference.sets).toEqual({ set: 'orbit' });
  });

  it('displays the burns of a transfer in a pair frame with only the keys that the scene format gives points and arrows', () => {
    const drawn = objectScene([{ object: transfer }], { frame: 'pair', pair: true });
    const burnLayers = drawn.layers.filter((l) => 'sets' in l && (l.sets as { set: string }).set === 'burns-0') as Record<string, unknown>[];
    expect(burnLayers.map((l) => [l.kind, 'read_from' in l, 'fit' in l])).toEqual([
      ['points', false, true],
      ['points', false, true],
      ['arrow', false, false],
    ]);
  });

  it('displays a trajectory propagated from its state over its duration, in a valid scene', () => {
    validateObject(trajectory);
    const drawn = objectScene([{ object: trajectory }], { frame: 'rotating' });
    expect(() => validate(sceneOf(drawn))).not.toThrow();
    const time = drawn.arrays['orbit/time'] as Float64Array;
    expect([time[0], time.at(-1)]).toEqual([0, 3]);
    expect(drawn.entries.map((e) => e.label)).toEqual([`Trajectory ${identifier(trajectory).slice(0, 8)}`, 'Libration points']);
  });
});

describe('objectScene of an ephemeris trajectory', () => {
  const start = 9473.5 * DAY;
  const times = Array.from({ length: 41 }, (_, k) => start + k * DAY);

  it('displays its path solid in the color of its object, each sample placed at its own time, with a dot timed by the clock of the page in days', () => {
    const { object, arrays } = ephemeris(times);
    validateObject(object);
    const drawn = objectScene([{ object, arrays, color: '#ff8a3d' }], { frame: 'earth', prefix: 'e-', clock: { channel: 't', seconds: DAY } });
    expect(drawn.trajectory_sets['e-ephemeris-0']).toEqual({
      frame: 'earth',
      trajectories: 1,
      offsets: 'e-ephemeris-0/offsets',
      positions: 'e-ephemeris-0/positions',
      channels: { t: { array: 'e-ephemeris-0/time' } },
    });
    expect(Array.from(drawn.arrays['e-ephemeris-0/time'] as Float64Array)).toEqual(times.map((t) => t / DAY));
    const positions = drawn.arrays['e-ephemeris-0/positions'] as { data: Float64Array; shape: number[] };
    expect(positions.shape).toEqual([41, 3]);
    expect(Array.from(positions.data.subarray(3, 6))).toEqual([326000 * Math.cos(0.25), 326000 * Math.sin(0.25), 1000]);
    const visible = { input: 'e-show-0' };
    expect(drawn.layers).toEqual([
      {
        kind: 'trajectories',
        sets: { set: 'e-ephemeris-0' },
        members: { index: 0 },
        color: '#ff8a3d',
        width: 1.25,
        fit: false,
        visible,
      },
      { kind: 'body', body: 'e-ephemeris-0', size: 7, visible },
    ]);
    expect(drawn.bodies['e-ephemeris-0']).toEqual({ trajectory: { set: 'e-ephemeris-0', member: 0 }, before: 'hidden', after: 'hidden', color: '#ff8a3d' });
    expect(drawn.entries).toEqual([{ id: 'e-show-0', label: 'p15hh57n', detail: 'ephemeris', hidden: false, line: { color: '#ff8a3d' } }]);
    expect(drawn.inputs).toEqual({ 'e-show-0': { kind: 'toggle', default: true, scope: 'shared' } });
  });

  it('is valid in a scene of an epoch clock in days, outside of which its dot is hidden', () => {
    const { object, arrays } = ephemeris(times);
    const drawn = objectScene([{ object, arrays }], { frame: 'earth', clock: { channel: 't', seconds: DAY } });
    const scene = {
      ...sceneOf(drawn),
      frames: { earth: {} },
      clock: { mode: 'epoch', channels: ['t'], frame_count: 1000, range: [9000, 10000] },
      initial: { clock: { channel: 't' }, panels: { p1: { panel: 'rotating' } }, layout: { kind: 'panel', id: 'p1' } },
    } as Scene;
    scene.panels.rotating = { ...scene.panels.rotating!, frame: 'earth' };
    expect(() => validate(scene)).not.toThrow();
  });

  it('displays only the samples inside the range of the clock of the page, and is refused with fewer than two of them', () => {
    const { object, arrays } = ephemeris(times);
    const within = (range: [number, number]) => objectScene([{ object, arrays }], { frame: 'earth', clock: { channel: 't', seconds: DAY, range } });
    const first = start / DAY;
    const days = times.map((t) => t / DAY);
    for (const [range, from, to] of [
      [[first - 10, first + 60], 0, 41],
      [[first + 5, first + 60], 5, 41],
      [[first - 10, first + 12.5], 0, 13],
      [[first + 5, first + 12.5], 5, 13],
    ] as const) {
      const drawn = within([...range]);
      expect(Array.from(drawn.arrays['ephemeris-0/time'] as Float64Array)).toEqual(days.slice(from, to));
      expect(Array.from(drawn.arrays['ephemeris-0/offsets'] as Uint32Array)).toEqual([0, to - from]);
      const { data, shape } = drawn.arrays['ephemeris-0/positions'] as { data: Float64Array; shape: number[] };
      expect(shape).toEqual([to - from, 3]);
      expect(Array.from({ length: to - from }, (_, k) => data[3 * k + 2])).toEqual(times.map((_, k) => 1000 * k).slice(from, to));
    }
    for (const range of [
      [first - 20, first - 10],
      [first + 60, first + 70],
      [first - 10, first],
    ] as [number, number][])
      expect(() => within(range)).toThrow(/object-span/);
  });

  it('is refused without the clock of the page, beside an object of the CR3BP, with arrays of other bytes, and with times that do not increase', async () => {
    const { object, arrays } = ephemeris(times);
    const clock = { channel: 't', seconds: DAY };
    expect(() => objectScene([{ object, arrays }], { frame: 'earth' })).toThrow(/object-drawn/);
    const { object: orbit } = await lookup(ORBIT, { catalog: CATALOG });
    expect(() => objectScene([{ object: orbit }, { object, arrays }], { frame: 'earth', clock })).toThrow(/object-drawn/);
    const wrong = Object.fromEntries(Object.entries(arrays).map(([sha, buffer]) => [sha, new Float64Array(buffer).map((x) => x + 1).buffer]));
    expect(() => objectScene([{ object, arrays: wrong }], { frame: 'earth', clock })).toThrow(/object-array/);
    expect(() => objectScene([{ object, arrays: {} }], { frame: 'earth', clock })).toThrow(/object-array/);
    const back = ephemeris([start, start + DAY, start + DAY]);
    expect(() => objectScene([back], { frame: 'earth', clock })).toThrow(/object-drawn/);
  });
});
