import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pairOf } from '../../site/pairs.js';
import { attach, COLORS, compose, Shelf } from '../../site/solar-system/objects.js';
import { lookup } from '../src/catalog';
import { kindNoun, objectRefusal, objectScene } from '../src/object-scene';
import { identifier, type TychoObject } from '../src/objects';
import type { Scene } from '../src/scene';

const tycho = { kindNoun, objectRefusal, objectScene, identifier };
const KEY = 'tycho.solar-system.objects';
const fixture = fileURLToPath(new URL('../../spec/catalog/fixture/', import.meta.url));
const CATALOG = 'https://fixture.test/catalog/';
const ORBIT = 'p15hh57n9yv9yfjb9k1y17bx05b9ab22@2026.12/earth-moon/halo/L1/N';
const EARTH_MOON = 0.01215058560962404;
const PAIRS = [
  {
    primary: 'sun',
    secondary: 'earth',
    naif: [10, 399],
    mu: 3.0035e-6,
    period: 365.25,
    parent: 'ecliptic',
    views: ['full', 'earth'],
    distance: { full: 1, earth: 1.496e8 },
  },
  {
    primary: 'sun',
    secondary: 'jupiter',
    naif: [10, 599],
    mu: 9.5388e-4,
    period: 4332.6,
    parent: 'ecliptic',
    views: ['full', 'jupiter'],
    distance: { full: 5.2, jupiter: 7.78e8 },
  },
  { primary: 'earth', secondary: 'moon', naif: [399, 301], mu: 0.01215, period: 27.32, parent: 'earth', views: ['earth'], distance: { earth: 384400 } },
  { primary: 'jupiter', secondary: 'io', naif: [599, 501], mu: 4.7044e-5, period: 1.769, parent: 'jupiter', views: ['jupiter'], distance: { jupiter: 421700 } },
  {
    primary: 'jupiter',
    secondary: 'europa',
    naif: [599, 502],
    mu: 4.7044e-5,
    period: 3.551,
    parent: 'jupiter',
    views: ['jupiter'],
    distance: { jupiter: 671000 },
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

describe('the pair of an Object on the Solar system page', () => {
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

  it('is refused in words, without an identifier or a code, beyond 5%, for a pair not on the page, and for kinds and models that the page does not draw', () => {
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
    expect(pairOf(family, PAIRS, tycho).refusal).toBe('This page supports systems, equilibrium points, and periodic orbits, but not periodic orbit families.');
    const trajectory = { kind: 'trajectory', recipe: { model: 'cr3bp/1', mass_ratio: EARTH_MOON, state: [0.8, 0, 0, 0, 0.2, 0], duration: 1 } };
    expect(pairOf(trajectory, PAIRS, tycho).refusal).toBe('This page supports systems, equilibrium points, and periodic orbits, but not trajectory arcs.');
    const other = { ...orbit(EARTH_MOON), recipe: { ...orbit(EARTH_MOON).recipe, model: 'er3bp/1', eccentricity: 0.05 } };
    expect(pairOf(other, PAIRS, tycho).refusal).toBe('This periodic orbit was computed in the ER3BP, but this page only supports the CR3BP.');
  });
});

describe('the shelf of the Objects of the Solar system page', () => {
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

  it('gives an added Object the first color that no kept Object holds, and a kept Object without a color one when it is read', () => {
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

describe('the Objects of the Solar system page, opened on a viewer', () => {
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
    const glued = attach({ viewer, menu, scene: base, pairs: PAIRS, tycho, viewsShown: () => {}, storage: null });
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

describe('the scene of the Solar system page with its Objects', () => {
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
    const pair = { ...PAIRS[2]!, distance: { earth: 1 } };
    const { scene } = compose(base(), [{ id: 'a', object, pair, color: '#ff8a3d' }], tycho);
    expect((scene.panels.earth!.camera as { keyframes: { width: number }[] }).keyframes[0]!.width).toBe(100);
    const days = ((object.recipe.period as number) * pair.period) / (2 * Math.PI);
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
