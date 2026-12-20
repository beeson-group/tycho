import { describe, expect, it } from 'vitest';
import type { ManifoldArc } from '../src/cr3bp';
import {
  MANIFOLD_COLORS,
  MANIFOLD_TOGGLES,
  manifoldArrays,
  manifoldKindBranches,
  manifoldKindShown,
  manifoldLayers,
  manifoldLegend,
} from '../src/runtime/manifolds';
import * as index from '../src/index';
import type { Scene } from '../src/scene';
import { validate } from '../src/validate';
import { MemoryArrays } from '../src/container';

function arc(branch: ManifoldArc['branch'], samples: number, step: number, start = 0): Pick<ManifoldArc, 'branch' | 'time' | 'states'> {
  const sign = branch[1] === 's' ? -1 : 1;
  const time = Float64Array.from({ length: samples }, (_, i) => (i === 0 ? 0 : sign * i * step));
  const states = new Float64Array(6 * samples);
  for (let i = 0; i < samples; i++) states.set([start + i, 10 * i, 100 * i, 1, 2, 3], 6 * i);
  return { branch, time, states };
}

describe('manifoldArrays', () => {
  it('cuts each arc to the samples within the duration of its start, by the absolute value of its signed time', () => {
    const arcs = [arc('Ws+', 11, 0.5), arc('Wu-', 11, 0.5, 100), arc('Ws-', 5, 1, 200)];
    const p = manifoldArrays(arcs, 2, null);
    expect(Object.keys(p.sets)).toEqual(['manifold-stable', 'manifold-unstable']);
    expect(p.members).toEqual({ 'manifold-stable': [0, 2], 'manifold-unstable': [1] });
    expect([...(p.arrays['manifold-stable/offsets'] as Uint32Array)]).toEqual([0, 5, 8]);
    expect([...(p.arrays['manifold-stable/time'] as Float32Array)]).toEqual([0, -0.5, -1, -1.5, -2, 0, -1, -2]);
    expect([...(p.arrays['manifold-unstable/time'] as Float32Array)]).toEqual([0, 0.5, 1, 1.5, 2]);
    const positions = p.arrays['manifold-unstable/positions'] as { data: Float32Array; shape: number[] };
    expect(positions.shape).toEqual([5, 3]);
    expect([...positions.data.slice(0, 6)]).toEqual([100, 0, 0, 101, 10, 100]);
  });

  it('keeps every sample up to the end of an arc shorter than the duration, and an arc that ends exactly at the duration', () => {
    const p = manifoldArrays([arc('Wu+', 4, 1)], 3, null);
    expect([...(p.arrays['manifold-unstable/time'] as Float32Array)]).toEqual([0, 1, 2, 3]);
    expect([...(manifoldArrays([arc('Wu+', 4, 1)], 99, null).arrays['manifold-unstable/time'] as Float32Array)]).toEqual([0, 1, 2, 3]);
  });

  it('leaves out an arc of fewer than two samples within the duration, and a set without arcs', () => {
    const p = manifoldArrays([arc('Ws+', 5, 1), arc('Wu+', 5, 1)], 0.5, 0);
    expect(p.sets).toEqual({});
    expect(p.arrays).toEqual({});
    expect(manifoldArrays([], 2, null).sets).toEqual({});
  });

  it('packs the picked arc alone into manifold-arc, as well as into its tube', () => {
    const arcs = [arc('Ws+', 6, 1), arc('Wu+', 6, 1, 50), arc('Wu-', 6, 1, 70)];
    const p = manifoldArrays(arcs, 3, 2);
    expect(p.members['manifold-arc']).toEqual([2]);
    expect(p.sets['manifold-arc']).toEqual({
      trajectories: 1,
      offsets: 'manifold-arc/offsets',
      positions: 'manifold-arc/positions',
      channels: { time: { array: 'manifold-arc/time' } },
    });
    expect([...(p.arrays['manifold-arc/positions'] as { data: Float32Array }).data.filter((_, i) => i % 3 === 0)]).toEqual([70, 71, 72, 73]);
  });

  it('spreads at most maxSamples samples evenly over a long arc, with its first and its last sample, and scales the positions by length', () => {
    const p = manifoldArrays([arc('Wu+', 1001, 0.01)], 10, null, { maxSamples: 5, length: 2 });
    expect([...(p.arrays['manifold-unstable/time'] as Float32Array)]).toEqual([0, 2.5, 5, 7.5, 10].map(Math.fround));
    expect([...(p.arrays['manifold-unstable/positions'] as { data: Float32Array }).data.filter((_, i) => i % 3 === 0)]).toEqual([0, 500, 1000, 1500, 2000]);
    expect((manifoldArrays([arc('Wu+', 1001, 0.01)], 10, null).arrays['manifold-unstable/time'] as Float32Array).length).toBe(400);
  });

  it('reuses its buffers, so that a drag of the duration does not allocate, and returns views of the current length', () => {
    const arcs = [arc('Ws+', 201, 0.03), arc('Ws-', 201, 0.03)];
    const a = manifoldArrays(arcs, 6, null).arrays['manifold-stable/time'] as Float32Array;
    const b = manifoldArrays(arcs, 3, null).arrays['manifold-stable/time'] as Float32Array;
    expect(b.buffer).toBe(a.buffer);
    expect(b.length).toBe(2 * 101);
  });

  it('gives arrays and sets that a scene validates, with the layers of manifoldLayers', () => {
    const p = manifoldArrays([arc('Ws+', 20, 0.5), arc('Wu-', 20, 0.5)], 4, 1);
    const scene = {
      format: 'tycho-scene',
      version: '0.6',
      frames: { rotating: {} },
      trajectory_sets: Object.fromEntries(Object.entries(p.sets).map(([k, s]) => [k, { frame: 'rotating', ...s }])),
      clock: { mode: 'fraction', channels: ['time'], frame_count: 10 },
      panels: {
        main: {
          frame: 'rotating',
          reference: { sets: { set: 'manifold-stable' }, member: { index: 0 } },
          layers: manifoldLayers('light', Object.keys(p.sets)),
        },
      },
      initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
    } as unknown as Scene;
    expect(validate(scene, new MemoryArrays(p.arrays))).toEqual([]);
  });
});

describe('manifoldLayers', () => {
  it('displays thin translucent tubes and a wide opaque picked arc on top, in the colors of the theme, without fitting the view', () => {
    expect(manifoldLayers('dark')).toEqual([
      { kind: 'trajectories', sets: { set: 'manifold-stable' }, members: 'all', fit: false, color: '#a78bfa', width: 1, opacity: 0.6 },
      { kind: 'trajectories', sets: { set: 'manifold-unstable' }, members: 'all', fit: false, color: '#fb923c', width: 1, opacity: 0.6 },
      { kind: 'trajectories', sets: { set: 'manifold-arc' }, members: 'all', fit: false, color: '#5aa9ff', width: 2.5, opacity: 1 },
    ]);
    expect(manifoldLayers('light', ['manifold-unstable']).map((l) => (l as { color: string }).color)).toEqual([MANIFOLD_COLORS.unstable[1]]);
  });
});

describe('manifoldLegend', () => {
  it('gives a toggle entry per kind of manifold in the colors of its layers, and a fixed key for the selected arc, in the colors of the theme', () => {
    expect(manifoldLegend('dark')).toEqual([
      { label: 'selected manifold arc', line: { color: '#5aa9ff', width: 2.5 } },
      { label: 'stable manifold', line: { color: '#a78bfa', width: 2 }, toggle: 'show-stable-manifold' },
      { label: 'unstable manifold', line: { color: '#fb923c', width: 2 }, toggle: 'show-unstable-manifold' },
    ]);
    expect(manifoldLegend('light', ['unstable', 'stable']).map((e) => e.line?.color)).toEqual([MANIFOLD_COLORS.stable[1], MANIFOLD_COLORS.unstable[1]]);
  });

  it('gives layers that the toggles of its entries show and hide, in a scene that validates', () => {
    const layers = manifoldLayers('light', ['manifold-stable', 'manifold-unstable', 'manifold-arc'], { toggles: true });
    expect(layers.map((l) => ('visible' in l ? l.visible : null))).toEqual([{ input: MANIFOLD_TOGGLES.stable }, { input: MANIFOLD_TOGGLES.unstable }, null]);
    const p = manifoldArrays([arc('Ws+', 20, 0.5), arc('Wu-', 20, 0.5)], 4, 1);
    const scene = {
      format: 'tycho-scene',
      version: '0.6',
      frames: { rotating: {} },
      trajectory_sets: Object.fromEntries(Object.entries(p.sets).map(([k, s]) => [k, { frame: 'rotating', ...s }])),
      inputs: Object.fromEntries(Object.values(MANIFOLD_TOGGLES).map((id) => [id, { kind: 'toggle', default: true }])),
      overlays: [{ kind: 'legend', at: [0, 1], entries: manifoldLegend('light') }],
      clock: { mode: 'fraction', channels: ['time'], frame_count: 10 },
      panels: {
        main: {
          frame: 'rotating',
          reference: { sets: { set: 'manifold-stable' }, member: { index: 0 } },
          layers: manifoldLayers('light', Object.keys(p.sets), { toggles: true }),
        },
      },
      initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
    } as unknown as Scene;
    expect(validate(scene, new MemoryArrays(p.arrays))).toEqual([]);
  });
});

describe('manifoldKindShown and manifoldKindBranches', () => {
  const branches = { 'Ws+': false, 'Ws-': true, 'Wu+': true, 'Wu-': false };

  it('are exported from the runtime', () => {
    expect([index.manifoldKindShown, index.manifoldKindBranches]).toEqual([manifoldKindShown, manifoldKindBranches]);
  });

  it('show the toggle of a kind while either side of its branches is shown', () => {
    for (const k of ['orbit', 'collinear', 'none', undefined] as const) {
      expect(manifoldKindShown(branches, 'stable', k), String(k)).toBe(true);
      expect(manifoldKindShown(branches, 'unstable', k), String(k)).toBe(true);
      expect(manifoldKindShown({ ...branches, 'Ws-': false }, 'stable', k), String(k)).toBe(false);
    }
  });

  it('show the toggle of a kind while its plus side is shown, for the kinds spiral and mobius, whose plus side covers both sides', () => {
    for (const k of ['spiral', 'mobius'] as const) {
      expect(manifoldKindShown(branches, 'stable', k), k).toBe(false);
      expect(manifoldKindShown(branches, 'unstable', k), k).toBe(true);
    }
  });

  it('set both sides of a kind in a new object, and keep the other kind and the given branches', () => {
    const before = { ...branches };
    expect(manifoldKindBranches(branches, 'stable', false)).toEqual({ 'Ws+': false, 'Ws-': false, 'Wu+': true, 'Wu-': false });
    expect(manifoldKindBranches(branches, 'unstable', true)).toEqual({ 'Ws+': false, 'Ws-': true, 'Wu+': true, 'Wu-': true });
    expect(manifoldKindBranches(branches, 'stable', true)).not.toBe(branches);
    expect(branches).toEqual(before);
  });

  it('give back the state of a toggle that was set, for every kind of source', () => {
    for (const k of ['orbit', 'collinear', 'spiral', 'mobius', 'none'] as const)
      for (const kind of ['stable', 'unstable'] as const)
        for (const shown of [false, true]) expect(manifoldKindShown(manifoldKindBranches(branches, kind, shown), kind, k), `${k} ${kind}`).toBe(shown);
  });
});
