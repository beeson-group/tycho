import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { lookup, members } from '../src/catalog';
import { TychoError } from '../src/errors';
import { objectRefusal, objectScene } from '../src/object-scene';
import type { TychoObject } from '../src/objects';
import { SCENE_MAJOR, SCENE_MINOR, type Scene } from '../src/scene';
import { validate } from '../src/validate';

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

describe('objectScene', () => {
  it('draws a periodic orbit of cr3bp/1 opened by its address, with the Earth, the Moon, the nearby libration points, and a head on the orbit', async () => {
    const { object } = await lookup(ORBIT, { catalog: CATALOG });
    const drawn = objectScene([{ object }], { frame: 'rotating' });
    expect(drawn.bodies.primary).toMatchObject({ label: 'Earth', frame: 'rotating' });
    expect(drawn.bodies.secondary).toMatchObject({ label: 'Moon', frame: 'rotating' });
    expect(Object.keys(drawn.bodies)).toContain('L1');
    expect(drawn.trajectory_sets.orbit).toMatchObject({ frame: 'rotating', trajectories: 1 });
    expect(drawn.reference).toEqual({ sets: { set: 'orbit' }, member: { index: 0 } });
    expect(drawn.layers.filter((l) => l.kind === 'trajectories' && 'head' in l)).toHaveLength(1);
    expect(drawn.entries).toEqual([{ id: 'show-0', label: 'Periodic orbit p15hh57n', hidden: false, line: {} }]);
    expect(drawn.inputs['show-0']).toEqual({ kind: 'toggle', default: true, scope: 'shared' });
    expect(drawn.points.length).toBeGreaterThan(10);
    expect(() => validate(sceneOf(drawn))).not.toThrow();
  });

  it('draws a family of cr3bp/1 opened by its address, colored by its Jacobi constant, and keeps a hidden object hidden', async () => {
    const found = await lookup(FAMILY, { catalog: CATALOG });
    const family = await members(found.path, { catalog: CATALOG, release: found.release });
    const drawn = objectScene([{ object: found.object, members: family, hidden: true }], { frame: 'rotating' });
    expect(drawn.trajectory_sets['family-0']!.parameters).toEqual({ jacobi: { array: 'family-0/jacobi', label: 'C' } });
    expect(drawn.reference.sets).toEqual({ set: 'family-0' });
    expect(drawn.entries[0]).toMatchObject({ id: 'show-0', hidden: true, colormap: {} });
    expect(drawn.inputs['show-0']).toMatchObject({ default: false });
    expect(() => validate(sceneOf(drawn))).not.toThrow();
  });

  it('draws a system with its five libration points', () => {
    const drawn = objectScene([{ object: { kind: 'system', recipe: { model: 'cr3bp/1', mass_ratio: 0.1 } } }], { frame: 'rotating' });
    expect(Object.keys(drawn.bodies)).toEqual(['primary', 'secondary', 'L1', 'L2', 'L3', 'L4', 'L5']);
    expect(drawn.reference.sets).toEqual({ set: 'anchor' });
    expect(() => validate(sceneOf(drawn))).not.toThrow();
  });

  it('refuses an object of a model it does not draw, with a message that names the model', async () => {
    const { object } = await lookup(ORBIT, { catalog: CATALOG });
    const other: TychoObject = { kind: 'periodic-orbit', recipe: { ...object.recipe, model: 'cr3bp/2', secondary_parameter: 0.5 } };
    expect(objectRefusal(object)).toBeNull();
    expect(objectRefusal(other)).toMatch(/^The periodic orbit \w{32} of the model cr3bp\/2 is not drawn/);
    expect(() => objectScene([{ object }, { object: other }], { frame: 'rotating' })).toThrow(TychoError);
    expect(() => objectScene([{ object: other }], { frame: 'rotating' })).toThrow(/object-drawn.*cr3bp\/2/);
  });
});
