import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { compose, pairOf, Shelf } from '../../site/solar-system/objects.js';
import { lookup } from '../src/catalog';
import { objectRefusal, objectScene } from '../src/object-scene';
import { identifier, type TychoObject } from '../src/objects';
import type { Scene } from '../src/scene';

const tycho = { objectRefusal, objectScene, identifier };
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

  it('is refused, with the reason, beyond 5%, for codes of no pair, and for kinds and models that the page does not draw', () => {
    expect(pairOf(orbit(1.06 * EARTH_MOON), PAIRS, tycho).refusal).toMatch(/is not within 5% of that of a pair of this page\.$/);
    expect(pairOf(orbit(1.06 * EARTH_MOON, { primary_naif: 399, secondary_naif: 301 }), PAIRS, tycho).refusal).toMatch(/by more than 5%\.$/);
    expect(pairOf(orbit(EARTH_MOON, { primary_naif: 499, secondary_naif: 401 }), PAIRS, tycho).refusal).toMatch(/NAIF codes 499 and 401, which are not a pair/);
    const family = { ...orbit(EARTH_MOON), kind: 'family' };
    expect(pairOf(family, PAIRS, tycho).refusal).toMatch(/is a family, which this page does not draw yet\.$/);
    const trajectory = { kind: 'trajectory', recipe: { model: 'cr3bp/1', mass_ratio: EARTH_MOON, state: [0.8, 0, 0, 0, 0.2, 0], duration: 1 } };
    expect(pairOf(trajectory, PAIRS, tycho).refusal).toBe(objectRefusal(trajectory));
    const other = { ...orbit(EARTH_MOON), recipe: { ...orbit(EARTH_MOON).recipe, model: 'er3bp/1', eccentricity: 0.05 } };
    expect(pairOf(other, PAIRS, tycho).refusal).toBe(objectRefusal(other));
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

  it('keeps each Object once, under one key, as {object, hidden}, and shows a hidden Object again when it is added again', () => {
    const store = storage();
    const shelf = new Shelf(store, KEY, identifier);
    const id = shelf.add(orbit(EARTH_MOON));
    shelf.hide(id, true);
    expect(JSON.parse(store.kept.get(KEY)!)).toEqual([{ object: orbit(EARTH_MOON), hidden: true }]);
    expect(shelf.add(orbit(EARTH_MOON))).toBe(id);
    expect(JSON.parse(store.kept.get(KEY)!)).toEqual([{ object: orbit(EARTH_MOON), hidden: false }]);
    expect(new Shelf(store, KEY, identifier).items).toEqual([{ object: orbit(EARTH_MOON), hidden: false }]);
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
    expect(shelf.items).toEqual([{ object: orbit(EARTH_MOON), hidden: true }]);
    expect(new Shelf(null, KEY, identifier).items).toEqual([]);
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
