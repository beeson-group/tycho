import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pairOf } from '../../observer/pairs.js';
import { attach, COLORS, compose, DAY, Shelf, TEXT } from '../../observer/solar-system-ephemeris/objects.js';
import { lookup } from '../src/catalog';
import { MemoryArrays } from '../src/container';
import { evaluate } from '../src/evaluate/index';
import type { BodyLayerResult, TrajectoriesLayerResult } from '../src/evaluate/types';
import { kindNoun, objectRefusal, objectScene } from '../src/object-scene';
import { arrayReference, identifier, read, write, type TychoObject } from '../src/objects';
import type { Scene } from '../src/scene';

const tycho = { kindNoun, objectRefusal, objectScene, identifier, read };
const KEY = 'tycho.solar-system-ephemeris.objects';
const fixture = fileURLToPath(new URL('../../spec/catalog/fixture/', import.meta.url));
const CATALOG = 'https://fixture.test/catalog/';
const ORBIT = 'p15hh57n9yv9yfjb9k1y17bx05b9ab22@2026.12/earth-moon/halo/L1/N';
const EARTH_MOON = 0.01215058560962404;
const KERNELS = '17d5dc2c2e5cf799914014dd6582e634b100a330e61c4ae389c2f6834f5ed1b2';
const PAIRS = [
  {
    primary: 'sun',
    secondary: 'earth',
    naif: [10, 399],
    mu: 3.0035e-6,
    time_s: 5022548,
    parent: 'ecliptic',
    views: ['full', 'earth'],
    length_km: 1.496e8,
  },
  {
    primary: 'sun',
    secondary: 'jupiter',
    naif: [10, 599],
    mu: 9.5388e-4,
    time_s: 59577527,
    parent: 'ecliptic',
    views: ['full', 'jupiter'],
    length_km: 7.78e8,
  },
  { primary: 'earth', secondary: 'moon', naif: [399, 301], mu: 0.01215, time_s: 375677, parent: 'earth', views: ['earth'], length_km: 384400 },
  { primary: 'jupiter', secondary: 'io', naif: [599, 501], mu: 4.7044e-5, time_s: 24325, parent: 'jupiter', views: ['jupiter'], length_km: 421700 },
  {
    primary: 'jupiter',
    secondary: 'europa',
    naif: [599, 502],
    mu: 4.7044e-5,
    time_s: 48830,
    parent: 'jupiter',
    views: ['jupiter'],
    length_km: 671000,
  },
];

const orbit = (mu: number, system?: TychoObject['system']): TychoObject => ({
  kind: 'periodic-orbit',
  recipe: { model: 'cr3bp/1', mass_ratio: mu, state: [0.8, 0, 0, 0, 0.2, 0], period: 2.7 },
  ...(system === undefined ? {} : { system }),
});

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

describe('the pair of an Object on the Solar system ephemeris page', () => {
  it('is the pair of the NAIF codes of the block system, when the mass ratios agree within 5%', () => {
    expect(pairOf(orbit(EARTH_MOON, { primary_naif: 399, secondary_naif: 301 }), PAIRS, tycho).pair?.secondary).toBe('moon');
    expect(pairOf(orbit(1.04 * 3.0035e-6, { primary_naif: 10, secondary_naif: 399 }), PAIRS, tycho).pair?.secondary).toBe('earth');
  });

  it('takes the barycenter codes 1 to 9 as the planet', () => {
    expect(pairOf(orbit(EARTH_MOON, { primary_naif: 3, secondary_naif: 301 }), PAIRS, tycho).pair?.secondary).toBe('moon');
    expect(pairOf(orbit(9.5388e-4, { primary_naif: 10, secondary_naif: 5 }), PAIRS, tycho).pair?.secondary).toBe('jupiter');
  });

  it('is the pair of the codes of the recipe of a system', () => {
    const system = { kind: 'system', recipe: { model: 'cr3bp/1', mass_ratio: EARTH_MOON, primary: 399, secondary: 301 } };
    expect(pairOf(system, PAIRS, tycho).pair?.secondary).toBe('moon');
  });

  it('is the pair of the nearest mass ratio within 5% without codes, and the first in page order on a tie', () => {
    expect(pairOf(orbit(EARTH_MOON), PAIRS, tycho).pair?.secondary).toBe('moon');
    expect(pairOf(orbit(0.97 * 9.5388e-4), PAIRS, tycho).pair?.secondary).toBe('jupiter');
    expect(pairOf(orbit(4.7044e-5), PAIRS, tycho).pair?.secondary).toBe('io');
  });

  it('is refused in words, without an identifier or a code, beyond 5%, for a pair not on the page, and for kinds and models that the page does not display', () => {
    const names = (body: string) => ({ earth: 'Earth', moon: 'Moon' })[body] ?? body;
    expect(pairOf(orbit(1.06 * EARTH_MOON), PAIRS, tycho).refusal).toBe(
      'This periodic orbit was computed with a mass ratio more than 5% away from the one of every pair of bodies on this page.',
    );
    expect(pairOf(orbit(1.06 * EARTH_MOON, { primary_naif: 399, secondary_naif: 301 }), PAIRS, tycho, names).refusal).toBe(
      'This periodic orbit was computed with a mass ratio more than 5% away from the one of Earth and Moon on this page.',
    );
    expect(pairOf(orbit(EARTH_MOON, { primary: 'Saturn', secondary: 'Mimas', primary_naif: 699, secondary_naif: 601 }), PAIRS, tycho).refusal).toBe(
      'This periodic orbit was computed for Saturn and Mimas, a pair of bodies not shown on this page.',
    );
    const system = { kind: 'system', recipe: { model: 'cr3bp/1', mass_ratio: EARTH_MOON, primary: 699, secondary: 601 } };
    expect(pairOf(system, PAIRS, tycho).refusal).toBe('This system was computed for a pair of bodies not shown on this page.');
    const family = { ...orbit(EARTH_MOON), kind: 'family' };
    expect(pairOf(family, PAIRS, tycho).refusal).toBe(
      'This page supports systems, equilibrium points, periodic orbits, and transfers, but not periodic orbit families.',
    );
    const trajectory = { kind: 'trajectory', recipe: { model: 'cr3bp/1', mass_ratio: EARTH_MOON, state: [0.8, 0, 0, 0, 0.2, 0], duration: 1 } };
    expect(pairOf(trajectory, PAIRS, tycho).refusal).toBe(
      'This page supports systems, equilibrium points, periodic orbits, and transfers, but not trajectory arcs.',
    );
    const other = { ...orbit(EARTH_MOON), recipe: { ...orbit(EARTH_MOON).recipe, model: 'er3bp/1', eccentricity: 0.05 } };
    expect(pairOf(other, PAIRS, tycho).refusal).toBe('This periodic orbit was computed in the ER3BP, but this page only supports the CR3BP.');
  });
});

describe('the shelf of the Objects of the Solar system ephemeris page', () => {
  const storage = () => {
    const kept = new Map<string, string>();
    return {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
      removeItem: (k: string) => void kept.delete(k),
      kept,
    };
  };

  it('keeps each Object once, under one key, as {object, hidden, color}, and shows a hidden Object again when it is added again', () => {
    const store = storage();
    const shelf = new Shelf(store, KEY, identifier);
    const id = shelf.add(orbit(EARTH_MOON));
    shelf.hide(id, true);
    expect(JSON.parse(store.kept.get(KEY)!)).toEqual([{ object: orbit(EARTH_MOON), hidden: true, color: COLORS[0] }]);
    expect(shelf.add(orbit(EARTH_MOON))).toBe(id);
    expect(JSON.parse(store.kept.get(KEY)!)).toEqual([{ object: orbit(EARTH_MOON), hidden: false, color: COLORS[0] }]);
    expect(new Shelf(store, KEY, identifier).items).toEqual([{ object: orbit(EARTH_MOON), hidden: false, color: COLORS[0] }]);
    shelf.remove(id);
    expect(store.kept.has(KEY)).toBe(false);
  });

  it('keeps the Objects for the tab alone, without an error, when the storage is refused', () => {
    const refused = {
      getItem: () => {
        throw new DOMException('refused', 'SecurityError');
      },
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
      removeItem: () => {},
    };
    const shelf = new Shelf(refused, KEY, identifier);
    expect(shelf.items).toEqual([]);
    const id = shelf.add(orbit(EARTH_MOON));
    shelf.hide(id, true);
    expect(shelf.items).toEqual([{ object: orbit(EARTH_MOON), hidden: true, color: COLORS[0] }]);
    expect(new Shelf(null, KEY, identifier).items).toEqual([]);
  });

  it('gives an added Object the first color that no kept Object has, and a kept Object without a color one when it is read', () => {
    const store = storage();
    const states = [0.8, 0.81, 0.82].map((x) => ({ ...orbit(EARTH_MOON), recipe: { ...orbit(EARTH_MOON).recipe, state: [x, 0, 0, 0, 0.2, 0] } }));
    store.setItem(KEY, JSON.stringify([{ object: states[0], hidden: false }]));
    const shelf = new Shelf(store, KEY, identifier);
    expect(shelf.items[0]!.color).toBe(COLORS[0]);
    const second = shelf.add(states[1]!);
    shelf.add(states[2]!);
    shelf.remove(identifier(states[0]!));
    expect(shelf.find(second)!.color).toBe(COLORS[1]);
    expect(shelf.add(states[0]!) && shelf.items.map((item: { color: string }) => item.color)).toEqual([COLORS[1], COLORS[2], COLORS[0]]);
  });
});

describe('the Objects of the Solar system ephemeris page, opened on a viewer', () => {
  it('keeps the colors of the other Objects in the legend and in the scene when the first Object is removed', async () => {
    const shown: { scene?: Scene; entries?: { id: string; line: { color: string } }[] } = {};
    const viewer = Object.assign(new EventTarget(), {
      loadArrays: async (scene: Scene) => void (shown.scene = scene),
      setLegendGroup: (_: string, entries: { id: string; line: { color: string } }[]) => void (shown.entries = entries),
      showView: () => {},
    });
    const menu = Object.assign(new EventTarget(), { dataset: { key: KEY }, refuse: () => {} });
    const base = {
      format: 'tycho-scene',
      version: '0.6',
      frames: { ecliptic: { unit: 'AU' }, earth: { parent: 'ecliptic', origin: { body: 'earth' }, scale: 1.495978707e8, unit: 'km' } },
      bodies: {},
      trajectory_sets: {},
      clock: { mode: 'epoch', channels: ['t'], frame_count: 1000, range: [0, 365.25], seconds: 10 },
      panels: { earth: { frame: 'earth', camera: { kind: '3d', keyframes: [{ at: 0, width: 100 }] }, layers: [] } },
    } as unknown as Scene;
    const glued = attach({ viewer, menu, scene: base, pairs: { kernels: KERNELS, pairs: PAIRS }, tycho, viewsShown: () => {}, storage: null });
    const objects = [0.8, 0.81, 0.82].map((x) => ({ ...orbit(EARTH_MOON), recipe: { ...orbit(EARTH_MOON).recipe, state: [x, 0, 0, 0, 0.2, 0] } }));
    await glued.open(objects);
    const ids = objects.map((o) => identifier(o));
    const colors = () => ({
      legend: Object.fromEntries(shown.entries!.map((e) => [e.id, e.line.color])),
      scene: Object.fromEntries(
        ids.map((id) => [
          id,
          [...new Set(JSON.stringify(shown.scene!.panels.earth!.layers.filter((l) => JSON.stringify(l).includes(`object-${id}-`))).match(/#[0-9a-f]{6}/g))],
        ]),
      ),
    });
    const before = colors();
    expect(before.legend).toEqual({ [ids[0]!]: COLORS[0], [ids[1]!]: COLORS[1], [ids[2]!]: COLORS[2] });
    expect(before.scene[ids[1]!]).toContain(COLORS[1]);
    viewer.dispatchEvent(new CustomEvent('tycho-legend-remove', { detail: { panel: '', id: ids[0] } }));
    await glued.settled();
    const after = colors();
    expect(after.legend).toEqual({ [ids[1]!]: COLORS[1], [ids[2]!]: COLORS[2] });
    expect(after.scene[ids[1]!]).toEqual(before.scene[ids[1]!]);
    expect(after.scene[ids[2]!]).toEqual(before.scene[ids[2]!]);
    expect(after.scene[ids[0]!]).toEqual([]);
  });
});

describe('the scene of the Solar system ephemeris page with its Objects', () => {
  const base = (): Scene =>
    ({
      format: 'tycho-scene',
      version: '0.6',
      frames: { ecliptic: { unit: 'AU' }, earth: { parent: 'ecliptic', origin: { body: 'earth' }, scale: 1.495978707e8, unit: 'km' } },
      bodies: { earth: { trajectory: { set: 'earth', member: 0 } }, moon: { trajectory: { set: 'moon', member: 0 } } },
      trajectory_sets: {
        earth: { frame: 'ecliptic', trajectories: 1, offsets: 'eo', positions: 'ep', channels: { t: { array: 'et' } } },
        moon: { frame: 'earth', trajectories: 1, offsets: 'mo', positions: 'mp', channels: { t: { array: 'mt' } } },
      },
      clock: { mode: 'epoch', channels: ['t'], frame_count: 1000, range: [0, 365.25], seconds: 10 },
      panels: {
        full: {
          frame: 'ecliptic',
          camera: { kind: '3d', keyframes: [{ at: 0, width: 3 }] },
          reference: { sets: { set: 'earth' }, member: { index: 0 } },
          layers: [],
        },
        earth: {
          frame: 'earth',
          camera: { kind: '3d', keyframes: [{ at: 0, width: 100 }] },
          reference: { sets: { set: 'earth' }, member: { index: 0 } },
          layers: [],
          speed: 0.5,
        },
      },
      initial: { clock: { channel: 't' }, panels: { p1: { panel: 'full' } }, layout: { kind: 'panel', id: 'p1' } },
    }) as unknown as Scene;

  it('adds an Object of a planet and its moon to the view of the planet alone, in a pair frame, with its arrays, and widens the camera to the orbit', async () => {
    const { object } = await lookup(ORBIT, { catalog: CATALOG });
    const pair = PAIRS[2]!;
    const { scene, arrays } = compose(base(), [{ id: 'a', object, pair, color: '#ff8a3d' }], tycho);
    expect(scene.frames['pair-moon']).toEqual({ parent: 'earth', pair: { primary: 'earth', secondary: 'moon', mu: pair.mu } });
    expect(scene.panels.full!.layers).toEqual([]);
    expect(scene.panels.earth!.layers.length).toBeGreaterThan(0);
    expect(Object.keys(arrays).every((name) => name.startsWith('object-a-'))).toBe(true);
    expect(Object.keys(scene.trajectory_sets).filter((name) => name.startsWith('object-a-')).length).toBeGreaterThan(0);
    const width = (scene.panels.earth!.camera as { keyframes: { width: number }[] }).keyframes[0]!.width;
    expect(width).toBeGreaterThan(2 * 0.8 * 384400);
    expect(width).toBeLessThan(2 * 1.5 * 1.2 * 384400);
  });

  it('never narrows the camera, and slows a view to a revolution of the orbit in 4 s when its speed was faster', async () => {
    const { object } = await lookup(ORBIT, { catalog: CATALOG });
    const pair = { ...PAIRS[2]!, length_km: 1 };
    const { scene } = compose(base(), [{ id: 'a', object, pair, color: '#ff8a3d' }], tycho);
    expect((scene.panels.earth!.camera as { keyframes: { width: number }[] }).keyframes[0]!.width).toBe(100);
    const days = ((object.recipe.period as number) * pair.time_s) / DAY;
    expect(scene.panels.earth!.speed).toBeCloseTo(Math.min(0.5, days / 4 / 36.525), 10);
    expect(scene.panels.full!.speed).toBeUndefined();
  });

  it('adds an Object of the Sun and a planet to the home view and to the view of the planet', async () => {
    const { object } = await lookup(ORBIT, { catalog: CATALOG });
    const pair = PAIRS[0]!;
    const { scene } = compose(base(), [{ id: 'b', object, pair, color: '#4fc3f7' }], tycho);
    expect(scene.frames['pair-earth']).toEqual({ parent: 'ecliptic', pair: { primary: 'sun', secondary: 'earth', mu: pair.mu } });
    expect(scene.panels.full!.layers.length).toBe(scene.panels.earth!.layers.length);
    expect(scene.panels.full!.layers.length).toBeGreaterThan(0);
  });

  it('is the scene of the page itself without a shown Object', () => {
    expect(compose(base(), [], tycho)).toEqual({ scene: base(), arrays: {} });
  });
});

describe('the path of an ephemeris trajectory of the Sun and a planet', () => {
  const AU = 1.495978707e8;
  const LAST = 200;
  const planetAt = (day: number) => [AU * Math.cos(day / 58), AU * Math.sin(day / 58), 0];
  const offsetAt = (day: number) => [1.5e6 * Math.cos(day / 20), 1.5e6 * Math.sin(day / 20), 4e5 * Math.sin(day / 10)];
  const flownAt = (day: number) => planetAt(day).map((x, c) => x + offsetAt(day)[c]!);
  const days = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, k) => from + k);
  const pageOf = (from: number, to: number) => {
    const time = Float64Array.from(days(from, to), (day) => day * DAY);
    const state = Float64Array.from(days(from, to).flatMap((day) => [...flownAt(day), 0, 0, 0]));
    const samples = { time: arrayReference(time), state: arrayReference({ data: state, shape: [time.length, 6] }) };
    const object: TychoObject = {
      kind: 'trajectory',
      recipe: {
        model: 'ephemeris/1',
        kernels: KERNELS,
        frame: 'ECLIPJ2000',
        center: 10,
        bodies: [10, 399],
        epoch: from * DAY,
        state: Array.from(state.subarray(0, 6)),
        duration: (to - from) * DAY,
      },
      samples,
    };
    const reference = { sets: { set: 'earth' }, member: { index: 0 } };
    const base = {
      format: 'tycho-scene',
      version: '0.6',
      frames: {
        ecliptic: { unit: 'AU' },
        'ecliptic-km': { parent: 'ecliptic', scale: AU, unit: 'km' },
        earth: { parent: 'ecliptic', origin: { body: 'earth' }, scale: AU, unit: 'km' },
      },
      bodies: { earth: { trajectory: { set: 'earth', member: 0 } } },
      trajectory_sets: { earth: { frame: 'ecliptic-km', trajectories: 1, offsets: 'eo', positions: 'ep', channels: { t: { array: 'et' } } } },
      clock: { mode: 'epoch', channels: ['t'], frame_count: LAST, range: [0, LAST], seconds: 10 },
      panels: {
        full: { frame: 'ecliptic', camera: { kind: '3d' }, reference, layers: [] },
        earth: { frame: 'earth', camera: { kind: '3d' }, reference, layers: [] },
      },
      initial: {
        clock: { channel: 't' },
        panels: { p1: { panel: 'full' }, p2: { panel: 'earth' } },
        layout: { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'p1' }, b: { kind: 'panel', id: 'p2' } },
      },
    } as unknown as Scene;
    const arrays = { [samples.time.sha256]: time.buffer, [samples.state.sha256]: state.buffer };
    const composed = compose(base, [{ id: 'a', object, pair: PAIRS[0], color: '#ff8a3d', samples: arrays }], tycho);
    const data = new MemoryArrays({
      eo: Uint32Array.of(0, LAST + 1),
      ep: { data: Float64Array.from(days(0, LAST).flatMap(planetAt)), shape: [LAST + 1, 3] },
      et: Float64Array.from(days(0, LAST)),
      ...composed.arrays,
    });
    return (day: number) => {
      const { panels } = evaluate(composed.scene, data, composed.scene.initial as never, day);
      const shown = (id: 'p1' | 'p2') => {
        const [path, dot] = panels[id]!.layers as [TrajectoriesLayerResult, BodyLayerResult];
        return { line: path.members[0]!.line, dot: dot.position };
      };
      return { full: shown('p1'), earth: shown('p2') };
    };
  };
  const near = (seen: number[][], wanted: number[][], within: number) => {
    expect(seen.length).toBe(wanted.length);
    expect(Math.max(...seen.map((p, k) => Math.hypot(...p.map((x, c) => x - wanted[k]![c]!))))).toBeLessThan(within);
  };

  it('is one curve at every time of the clock in the panel of the planet, with each sample relative to the planet at its own time, and the dot on it', () => {
    const at = pageOf(20, 150);
    const [early, late] = [at(30), at(140)];
    expect(late.earth.line).toEqual(early.earth.line);
    near(early.earth.line, days(20, 150).map(offsetAt), 1e-3);
    near([early.earth.dot!, late.earth.dot!], [offsetAt(30), offsetAt(140)], 1e-3);
  });

  it('is its path about the Sun in the panel of the solar system', () => {
    const at = pageOf(20, 150);
    const [early, late] = [at(30), at(140)];
    expect(late.full.line).toEqual(early.full.line);
    near(
      early.full.line,
      days(20, 150).map((day) => flownAt(day).map((x) => x / AU)),
      1e-12,
    );
  });

  it('ends in both panels at the end of the range of the clock, after which the position of the planet is not known', () => {
    const { full, earth } = pageOf(150, 260)(170);
    near(earth.line, days(150, LAST).map(offsetAt), 1e-3);
    expect(full.line.length).toBe(earth.line.length);
  });
});

describe('an ephemeris trajectory on the Solar system ephemeris page', () => {
  const base = (): Scene =>
    ({
      format: 'tycho-scene',
      version: '0.6',
      frames: { ecliptic: { unit: 'AU' }, earth: { parent: 'ecliptic', origin: { body: 'earth' }, scale: 1.495978707e8, unit: 'km' } },
      bodies: {},
      trajectory_sets: {},
      clock: { mode: 'epoch', channels: ['t'], frame_count: 1000, range: [9000, 10000], seconds: 100 },
      panels: { earth: { frame: 'earth', camera: { kind: '3d', keyframes: [{ at: 0, width: 100 }] }, layers: [] } },
    }) as unknown as Scene;
  const model = orbit(EARTH_MOON, { primary_naif: 399, secondary_naif: 301 });
  const START = 9473.5 * DAY;
  const trajectory = (overrides: Record<string, unknown> = {}, from = identifier(model), start = START) => {
    const times = Array.from({ length: 11 }, (_, k) => start + k * DAY);
    const time = Float64Array.from(times);
    const state = Float64Array.from(times.flatMap((_, k) => [326000 * Math.cos(k / 4), 326000 * Math.sin(k / 4), 0, 0, 0.9, 0]));
    const samples = { time: arrayReference(time), state: arrayReference({ data: state, shape: [times.length, 6] }) };
    const object: TychoObject = {
      kind: 'trajectory',
      recipe: {
        model: 'ephemeris/1',
        kernels: KERNELS,
        frame: 'ECLIPJ2000',
        center: 399,
        bodies: [10, 301, 399],
        epoch: start,
        state: Array.from(state.subarray(0, 6)),
        duration: 10 * DAY,
        ...overrides,
      },
      samples,
      source: { name: 'fake propagator', version: '0', from },
    };
    return { object, arrays: { [samples.time.sha256]: time.buffer, [samples.state.sha256]: state.buffer } };
  };
  const page = async (records: Map<string, { object: string; arrays: Record<string, ArrayBuffer> }>, storage = new Map<string, string>()) => {
    const shown: {
      view?: string;
      scene?: Scene;
      entries?: { id: string; label: string; detail?: string; line: { color: string; dash?: number[] } }[];
      seeks: number[];
      refusals: (string | null)[];
    } = {
      seeks: [],
      refusals: [],
    };
    const viewer = Object.assign(new EventTarget(), {
      playing: false,
      loadArrays: async (scene: Scene) => void (shown.scene = scene),
      setLegendGroup: (_: string, entries: typeof shown.entries) => void (shown.entries = entries),
      showView: (view: string) => void (shown.view = view),
      seek: (seconds: number) => void shown.seeks.push(seconds),
      play: () => {},
    });
    const menu = Object.assign(new EventTarget(), { dataset: { key: KEY }, refuse: (text: string | null) => void shown.refusals.push(text) });
    const dropped: string[] = [];
    const taken: string[] = [];
    const carry = {
      take: async (id: string) => (taken.push(id), records.get(id)),
      drop: async (id: string) => void (dropped.push(id), records.delete(id)),
      keep: async (id: string, record: { object: string; arrays: Record<string, ArrayBuffer> }) => void records.set(id, record),
    };
    const store = {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
    } as unknown as Storage;
    const glued = attach({ viewer, menu, scene: base(), pairs: { kernels: KERNELS, pairs: PAIRS }, tycho, viewsShown: () => {}, storage: store, carry });
    await glued.settled();
    return { glued, shown, viewer, dropped, taken, storage };
  };
  const place = { hash: '', pathname: '/solar-system-ephemeris/', search: '' };
  const link = (object: TychoObject) => {
    place.hash = `#tyk=${identifier(object)}`;
    vi.stubGlobal('location', place);
    vi.stubGlobal('history', { replaceState: () => void (place.hash = '') });
  };
  const kept = async (object: TychoObject, arrays: Record<string, ArrayBuffer>) =>
    new Map([[identifier(object), { object: await write([model, object]).text(), arrays }]]);

  it('adds the object and its trajectory in one color, the trajectory solid and the model dashed, shows the view of the primary, and sets the clock to the epoch', async () => {
    const { object, arrays } = trajectory();
    const { glued, shown } = await page(await kept(object, arrays));
    link(object);
    await glued.openLink();
    expect(place.hash).toBe('');
    expect(shown.refusals.at(-1)).toBeNull();
    expect(shown.view).toBe('earth');
    expect(shown.entries!.map((e) => e.id)).toEqual([identifier(model), identifier(object)]);
    expect(shown.entries![0]!.line).toEqual({ color: COLORS[0], dash: [5, 4] });
    expect(shown.entries![1]!.line).toEqual({ color: COLORS[0] });
    expect(shown.entries!.map((e) => [e.label, e.detail])).toEqual([
      [identifier(model).slice(0, 8), 'CR3BP'],
      [identifier(model).slice(0, 8), 'ephemeris'],
    ]);
    expect(shown.seeks).toEqual([((START / DAY - 9000) / 1000) * 100]);
    expect(shown.scene!.frames.earth).toBeDefined();
    expect(Object.values(shown.scene!.trajectory_sets).some((set) => set?.frame === 'earth' && set.channels?.t !== undefined)).toBe(true);
  });

  it('shows the same Objects after a reload, and drops the kept samples when the object is removed', async () => {
    const { object, arrays } = trajectory();
    const records = await kept(object, arrays);
    const first = await page(records);
    link(object);
    await first.glued.openLink();
    const again = await page(records, first.storage);
    expect(again.shown.entries!.map((e) => e.id)).toEqual([identifier(model), identifier(object)]);
    again.viewer.dispatchEvent(new CustomEvent('tycho-legend-remove', { detail: { panel: '', id: identifier(model) } }));
    await again.glued.settled();
    expect(again.shown.entries).toEqual([]);
    expect(again.dropped).toEqual([identifier(object)]);
    expect(records.size).toBe(0);
  });

  it('brings back a removed object and its trajectory from a snapshot without reading their samples again, and keeps the samples again', async () => {
    const { object, arrays } = trajectory();
    const records = await kept(object, arrays);
    const { glued, shown, viewer, taken } = await page(records);
    link(object);
    await glued.openLink();
    const before = glued.snapshot();
    const entries = shown.entries;
    viewer.dispatchEvent(new CustomEvent('tycho-legend-remove', { detail: { panel: '', id: identifier(model) } }));
    await glued.settled();
    expect(shown.entries).toEqual([]);
    const reads = taken.length;
    await glued.apply(before);
    expect(shown.entries).toEqual(entries);
    expect(taken.length).toBe(reads);
    expect([...records.keys()]).toEqual([identifier(object)]);
    await glued.apply({ items: [], samples: new Map(), pairs: new Map() });
    expect(shown.entries).toEqual([]);
    expect(records.size).toBe(0);
  });

  it('tells after a reload that the trajectory is not kept when its record is gone, and keeps its object', async () => {
    const { object, arrays } = trajectory();
    const records = await kept(object, arrays);
    const first = await page(records);
    link(object);
    await first.glued.openLink();
    records.clear();
    const again = await page(records, first.storage);
    expect(again.shown.refusals.at(-1)).toBe(TEXT.missing);
    expect(again.shown.entries!.map((e) => e.id)).toEqual([identifier(model)]);
  });

  it.each([
    ['kernels', { kernels: '0'.repeat(64) }, undefined, TEXT.kernels],
    ['from', {}, 'another', TEXT.from],
    ['center', { center: 10 }, undefined, TEXT.center],
  ])('is refused with a message, without the model it brought, and its record is dropped, when its %s does not match', async (_, overrides, from, text) => {
    const { object, arrays } = trajectory(overrides, from);
    const { glued, shown, dropped } = await page(await kept(object, arrays));
    link(object);
    await glued.openLink();
    expect(shown.refusals.at(-1)).toBe(text);
    expect(glued.shelf.items).toEqual([]);
    expect(dropped).toEqual([identifier(object)]);
  });

  it('is refused with a message, without the model it brought, and its record is dropped, when its samples are outside the range of the clock of the page', async () => {
    const { object, arrays } = trajectory({}, undefined, 10100 * DAY);
    const { glued, shown, dropped } = await page(await kept(object, arrays));
    link(object);
    await glued.openLink();
    expect(shown.refusals.at(-1)).toBe(TEXT.span);
    expect(TEXT.span).toBeDefined();
    expect(glued.shelf.items).toEqual([]);
    expect(dropped).toEqual([identifier(object)]);
  });

  it('is refused with a message when its record is not kept in this browser, or its samples are missing', async () => {
    const { object, arrays } = trajectory();
    const missing = await page(new Map());
    link(object);
    await missing.glued.openLink();
    expect(missing.shown.refusals.at(-1)).toBe(TEXT.missing);
    const partial = await page(await kept(object, { [object.samples!.time!.sha256]: arrays[object.samples!.time!.sha256]! }));
    link(object);
    await partial.glued.openLink();
    expect(partial.shown.refusals.at(-1)).toBe(TEXT.samples);
    expect(partial.glued.shelf.items).toEqual([]);
    expect(partial.dropped).toEqual([identifier(object)]);
  });
});
