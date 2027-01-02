import { describe, expect, it } from 'vitest';
import { TychoError } from '../src/errors';
import { evaluate } from '../src/evaluate/index';
import {
  cameraWindow,
  checkCameraKeyframes,
  checkKeyframes,
  clockValue,
  ease,
  loopSeconds,
  numberAt,
  opacityAt,
  timeAt,
  keyframesValue,
} from '../src/evaluate/timeline';
import { formatNumber } from '../src/runtime/readouts';
import { layoutAt } from '../src/runtime/renderer';
import { boxTicks, tickLabel } from '../src/runtime/paint';
import { tile } from '../src/runtime/tiles';
import type { LabelLayerResult, PanelResult, PointsLayerResult, TrajectoriesLayerResult } from '../src/evaluate/types';
import type { Clock, Layer, Layout, Panel, Scene, TrajectoriesLayer } from '../src/scene';
import { validate } from '../src/validate';
import { loadCorpus } from './corpus';
import { MemoryStore } from './helpers';

const rule = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    if (e instanceof TychoError) return e.rule;
    throw e;
  }
  return 'no error';
};

describe('eases (rule `ease`)', () => {
  it('run from 0 to 1, the smooth one as smoothstep and in-out as the cubic of both halves, and `hold` stays at 0', () => {
    for (const name of ['linear', 'smooth', 'in', 'out', 'in-out']) {
      expect(ease(name, 0)).toBe(0);
      expect(ease(name, 1)).toBe(1);
    }
    expect(ease(undefined, 0.3)).toBe(0.3);
    expect(ease('smooth', 0.25)).toBe(0.25 * 0.25 * (3 - 2 * 0.25));
    expect(ease('in', 0.5)).toBe(0.125);
    expect(ease('out', 0.5)).toBe(0.875);
    expect(ease('in-out', 0.25)).toBe(0.0625);
    expect(ease('in-out', 0.75)).toBe(0.9375);
    expect(ease('hold', 0.99)).toBe(0);
    expect(rule(() => ease('bounce', 0.5))).toBe('ease');
  });
});

describe('lists of keyframes (rule `keyframes`)', () => {
  const keys = checkKeyframes(
    [
      [1, 0],
      [3, 10, 'smooth'],
      [3, 20],
      [5, 20],
      [6, 30, 'hold'],
    ],
    'a keyframes',
  );
  it('keep the first value before the first key and the last after the last key', () => {
    expect(keyframesValue(keys, -5)).toBe(0);
    expect(keyframesValue(keys, 1)).toBe(0);
    expect(keyframesValue(keys, 99)).toBe(30);
  });
  it('blend with the ease of the later key, jump at two keys of one time, and stay flat under `hold`', () => {
    expect(keyframesValue(keys, 2)).toBe(5);
    expect(keyframesValue(keys, 1.5)).toBeCloseTo(10 * ease('smooth', 0.25), 15);
    expect(keyframesValue(keys, 3)).toBe(20);
    expect(keyframesValue(keys, 4)).toBe(20);
    expect(keyframesValue(keys, 5.99)).toBe(20);
    expect(keyframesValue(keys, 6)).toBe(30);
  });
  it('are refused with decreasing times, an unknown ease, or no key, and give a number or an opacity at a time', () => {
    expect(
      rule(() =>
        checkKeyframes(
          [
            [2, 0],
            [1, 1],
          ],
          'x',
        ),
      ),
    ).toBe('keyframes');
    expect(rule(() => checkKeyframes([[0, 0, 'wobble']], 'x'))).toBe('ease');
    expect(rule(() => checkKeyframes([], 'x'))).toBe('keyframes');
    expect(rule(() => checkKeyframes([[0, 'a']], 'x'))).toBe('keyframes');
    expect(numberAt(undefined, 3, 7)).toBe(7);
    expect(numberAt(0.5, 3, 7)).toBe(0.5);
    expect(
      opacityAt(
        {
          keyframes: [
            [0, 0],
            [2, 4],
          ],
        },
        1,
      ),
    ).toBe(1);
  });
});

describe('the clock of a timeline (rule `clock-keyframes`)', () => {
  const clock: Clock = {
    mode: 'epoch',
    channels: ['t'],
    frame_count: 100,
    seconds: 10,
    keyframes: [
      [0, 0],
      [5, 50],
      [7, 50],
      [10, 80],
    ],
  };
  it('runs over seconds or 8 seconds a revolution, and reads its keys at s = q L', () => {
    expect(loopSeconds(clock)).toBe(10);
    expect(loopSeconds({ revolutions: 3 })).toBe(24);
    expect(timeAt(clock, 0.25)).toBe(2.5);
    expect(clockValue(clock, 0.25)).toBe(25);
    expect(clockValue(clock, 0.6)).toBe(50);
    expect(clockValue({ ...clock, keyframes: undefined, range: [2, 4] }, 0.5)).toBe(3);
    expect(rule(() => clockValue({ ...clock, range: [0, 1] }, 0.5))).toBe('clock-keyframes');
  });
});

describe('camera windows (rule `camera-keyframes`)', () => {
  const keys = [
    { at: 0, width: 4, center: [0, 0] as [number, number] },
    { at: 2, width: 1, center: [2, 2] as [number, number], ease: 'linear' as const },
    { at: 4, width: 1, follow: [{ layer: 0, member: 0 }] as [{ layer: number; member: number }] },
  ];
  it('blends centers linearly and widths geometrically, with each center taken at the time', () => {
    const w = cameraWindow(keys, 1, (i) => keys[i]!.center ?? [9, 9]);
    expect(w).toEqual({ center: [1, 1], width: 2, height: null });
    expect(cameraWindow(keys, 3, (i) => keys[i]!.center ?? [4, 6])).toEqual({ center: [3, 4], width: 1, height: null });
    expect(cameraWindow(keys, 9, (i) => keys[i]!.center ?? [4, 6])).toEqual({ center: [4, 6], width: 1, height: null });
    expect(cameraWindow(keys, 3, (i) => (i === 2 ? null : keys[i]!.center!))).toBeNull();
  });
  it('checks its keys', () => {
    expect(rule(() => checkCameraKeyframes([{ at: 0, width: 1 }], false, 'cam'))).toBe('camera-keyframes');
    expect(rule(() => checkCameraKeyframes([{ at: 0, width: 0, center: [0, 0] }], false, 'cam'))).toBe('camera-keyframes');
    expect(rule(() => checkCameraKeyframes([{ at: 0, width: 1, height: 1, center: [0, 0] }], false, 'cam'))).toBe('camera-keyframes');
    expect(
      rule(() =>
        checkCameraKeyframes(
          [
            { at: 1, width: 1, center: [0, 0] },
            { at: 0, width: 1, center: [0, 0] },
          ],
          false,
          'cam',
        ),
      ),
    ).toBe('camera-keyframes');
    expect(rule(() => checkCameraKeyframes([{ at: 0, width: 1, center: [0, 0], ease: 'zoom' }], false, 'cam'))).toBe('ease');
    expect(() => checkCameraKeyframes([{ at: 0, width: 1, height: 2, center: [0, 0] }], true, 'cam')).not.toThrow();
  });
});

describe('layouts at a time (section 2.11)', () => {
  const layout: Layout = {
    kind: 'split',
    dir: 'row',
    ratio: 0.5,
    keyframes: [
      [0, 1],
      [1, 0.5, 'smooth'],
    ],
    a: { kind: 'panel', id: 'p1' },
    b: { kind: 'panel', id: 'p2' },
  };
  it('take the ratio of a split from its keys, and a side of share 0 loses its gutter', () => {
    const at0 = layoutAt(layout, 0) as Extract<Layout, { kind: 'split' }>;
    expect(at0.ratio).toBe(1);
    const tiles = tile(at0, { x: 0, y: 0, w: 106, h: 50 }, 6);
    expect(tiles.panels.get('p1')).toEqual({ x: 0, y: 0, w: 106, h: 50 });
    expect(tiles.panels.get('p2')!.w).toBe(0);
    expect(tiles.gutters).toEqual([]);
    expect((layoutAt(layout, 1) as Extract<Layout, { kind: 'split' }>).ratio).toBe(0.5);
    const still: Layout = { ...layout, keyframes: undefined };
    expect(layoutAt(still, 0)).toBe(still);
  });
});

describe('formats of a number part (rule `timeline-parts`)', () => {
  it('write decimals, group thousands with commas, and keep a true minus', () => {
    expect(formatNumber(3.14159, undefined, 1)).toBe('3.1');
    expect(formatNumber(-0.04, undefined, 1)).toBe('0.0');
    expect(formatNumber(1945, undefined, 0, true)).toBe('1,945');
    expect(formatNumber(-1234567.891, undefined, 2, true)).toBe('−1,234,567.89');
    expect(formatNumber(12, 3)).toBe('12.0');
  });
});

describe('display helpers (section 2.11)', () => {
  it('tick a box as matplotlib does, at the smallest of 1, 2, 2.5, and 5 times a power of ten that leaves at most the bins', () => {
    expect(boxTicks(0, 22.06, 9)).toEqual({ values: [0, 2.5, 5, 7.5, 10, 12.5, 15, 17.5, 20], step: 2.5 });
    expect(boxTicks(-0.595, 1.255, 9).step).toBe(0.25);
    expect(boxTicks(-1.15, 1.15, 4)).toEqual({ values: [-1, 0, 1], step: 1 });
    expect(boxTicks(-1.06, -0.94, 2).values.map((v) => Number(v.toFixed(2)))).toEqual([-1.05, -1, -0.95]);
    expect(tickLabel(2.5, 2.5)).toBe('2.5');
    expect(tickLabel(-0.5, 0.25)).toBe('−0.50');
    expect(tickLabel(1e-17, 0.2)).toBe('0.0');
  });
});

describe('a points layer (rule `points`)', () => {
  it('is rejected by the evaluator where it grows on a set that is not periodic, under a clock with revolutions (rule `revolutions`)', () => {
    const c = loadCorpus('revolutions');
    const layers = c.scene.panels.v!.layers;
    const trajectory = layers[5] as TrajectoriesLayer;
    layers[5] = { kind: 'points', sets: trajectory.sets, members: trajectory.members, reveal: 'grow' };
    expect(rule(() => evaluate(c.scene, c.data, c.scene.initial, 0))).toBe('revolutions');
  });
});

const timelineScene = (layers: Layer[], camera?: Panel['camera']): { scene: Scene; data: MemoryStore } => {
  const t = [0, 1, 2, 3, 4];
  const data = new MemoryStore()
    .add('a/offsets', [0, 5, 10], 'uint32')
    .add('a/positions', [...t.map((x) => [x, 0]), ...t.map((x) => [x, 1])])
    .add('a/channels/t', [...t, ...t])
    .add(
      'a/channels/tau',
      [...t, ...t].map((x) => 10 - x),
    )
    .add('a/channels/S', [1, -1, 1, -1, 1, 1, -1, 1, -1, 1]);
  const kinds = new Set(layers.map((l) => l.kind));
  const scene: Scene = {
    format: 'tycho-scene',
    version: '0.6',
    requires: [
      'clock.keyframes',
      ...(layers.some((l) => 'clock' in l) ? ['layers.clock'] : []),
      ...(kinds.has('label') ? ['layers.label'] : []),
      ...(kinds.has('points') ? ['layers.points'] : []),
      ...(camera ? ['camera.keyframes'] : []),
    ],
    frames: { root: { axes: ['x', 'y', 'z'] } },
    trajectory_sets: {
      a: {
        frame: 'root',
        trajectories: 2,
        offsets: 'a/offsets',
        positions: 'a/positions',
        channels: { t: { array: 'a/channels/t' }, tau: { array: 'a/channels/tau' }, S: { array: 'a/channels/S' } },
        periodic: false,
      },
    },
    clock: {
      mode: 'epoch',
      channels: ['t'],
      frame_count: 10,
      seconds: 5,
      keyframes: [
        [0, 0],
        [5, 4, 'smooth'],
      ],
    },
    panels: { v: { frame: 'root', reference: { sets: { set: 'a' }, member: { index: 0 } }, layers, ...(camera ? { camera } : {}) } },
    initial: { inputs: {}, clock: { channel: 't' }, panels: { p: { panel: 'v' } }, layout: { kind: 'panel', id: 'p' } },
  };
  validate(scene, data, scene.initial);
  return { scene, data };
};

describe('a clock of keyframes read by layers, cameras, labels, and points (rules `layer-clock`, `camera-keyframes`, `label`, `points`)', () => {
  it('a layer clock reads its own channel through its own keyframes', () => {
    const { scene, data } = timelineScene([
      {
        kind: 'trajectories',
        sets: { set: 'a' },
        members: 'all',
        reveal: 'grow',
        head: true,
        clock: {
          channel: 'tau',
          keyframes: [
            [0, 10],
            [5, 6],
          ],
        },
      },
    ]);
    const layer = evaluate(scene, data, scene.initial, 5).panels.p!.layers[0] as TrajectoriesLayerResult;
    expect(layer.members.map((m) => m.head)).toEqual([
      [2, 0, 0],
      [2, 1, 0],
    ]);
  });
  it('a camera follows the midpoint of two heads with an offset, blends the centers linearly and the widths geometrically, and has no window where a followed member is missing', () => {
    const { scene, data } = timelineScene([{ kind: 'trajectories', sets: { set: 'a' }, members: 'all', reveal: 'grow', head: true }], {
      kind: '2d',
      keyframes: [
        { at: 0, width: 1, center: [0, 0], ease: 'smooth' },
        {
          at: 4,
          width: 4,
          follow: [
            { layer: 0, member: 0 },
            { layer: 0, member: 1 },
          ],
          offset: [0, 1],
          ease: 'linear',
        },
      ],
    });
    const t = 4 * 0.4 * 0.4 * (3 - 0.8);
    const camera = (evaluate(scene, data, scene.initial, 4).panels.p as PanelResult).camera!;
    expect(camera.center[0]).toBeCloseTo(0.5 * t, 12);
    expect(camera.center[1]).toBeCloseTo(0.5 * 1.5, 12);
    expect(camera.width).toBeCloseTo(2, 12);
    expect(camera.height).toBeNull();
    (scene.panels.v!.layers[0] as TrajectoriesLayer).sets = { tags: { kind: 'none' } };
    expect((evaluate(scene, data, scene.initial, 4).panels.p as PanelResult).camera).toBeNull();
    expect((evaluate(scene, data, scene.initial, 9).panels.p as PanelResult).camera).toBeNull();
  });
  it('a label at a member stands at its reading, and a label at the screen has no position', () => {
    const { scene, data } = timelineScene([
      { kind: 'trajectories', sets: { set: 'a' }, members: 'all', reveal: 'none' },
      {
        kind: 'label',
        text: [
          't = ',
          { clock: 'value', decimals: 1, factor: 2 },
          ' days, ',
          {
            keyframes: [
              [0, 0],
              [5, 1000],
            ],
            decimals: 0,
            grouping: true,
          },
        ],
        at: { sets: { set: 'a' }, member: 1 },
        offset: [4, -4],
        align: 'end',
        baseline: 'bottom',
        size: 15,
        color: '#123456',
        weight: 'bold',
        box: { fill: '#ffffff', edge: '#999999', pad: 3, radius: 2, opacity: 0.9 },
        opacity: {
          keyframes: [
            [1, 0],
            [1.5, 1, 'smooth'],
            [3, 1],
            [3.5, 0, 'smooth'],
          ],
        },
        leader: { color: '#000000', width: 1 },
      },
      { kind: 'label', text: 's', at: { screen: [0.5, 0.5] } },
    ]);
    const layers = evaluate(scene, data, scene.initial, 0).panels.p!.layers as LabelLayerResult[];
    expect(layers[1]).toEqual({ kind: 'label', position: [0, 1, 0] });
    expect(layers[2]).toEqual({ kind: 'label', position: null });
  });
  it('points appear as the reading passes them, and a member displayed whole keeps every sample', () => {
    const { scene, data } = timelineScene([
      {
        kind: 'points',
        sets: { set: 'a' },
        members: { index: 0 },
        marker: { shape: 'diamond', size: 9, color: '#ffffff', edge: '#1f4e79', edge_width: 2 },
        reveal: 'grow',
      },
      { kind: 'points', sets: { set: 'a' }, members: { index: 1 }, after: 'hidden' },
    ]);
    const layers = evaluate(scene, data, scene.initial, 4).panels.p!.layers as PointsLayerResult[];
    expect(layers[0]!.members).toEqual([
      {
        index: 0,
        points: [
          [0, 0, 0],
          [1, 0, 0],
        ],
      },
    ]);
    expect(layers[1]!.members[0]!.points).toHaveLength(5);
  });
});
