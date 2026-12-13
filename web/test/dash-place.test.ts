import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { LayerEnv } from '../src/evaluate/layers';
import type { SetData } from '../src/evaluate/sets';
import { sceneTheme } from '../src/runtime/colors';
import { GeometryCache } from '../src/runtime/geometry';
import { planPanel, Shared, TrajectoryDraw, type TrajectoryPlan } from '../src/runtime/renderer';
import type { Scene } from '../src/scene';
import { MemoryStore } from './helpers';

const N = 200;

function dashed(): { draw: TrajectoryDraw; set: SetData } {
  const scene: Scene = {
    format: 'tycho-scene',
    version: '0.2',
    frames: { a: {} },
    trajectory_sets: { s: { frame: 'a', trajectories: 1, offsets: 'off', positions: 'pos', channels: { t: { array: 't' } } } },
    clock: { mode: 'fraction', channels: ['t'], frame_count: 4 },
    panels: {
      main: {
        frame: 'a',
        camera: { kind: '3d' },
        reference: { sets: { set: 's' }, member: { index: 0 } },
        layers: [{ kind: 'trajectories', sets: { set: 's' }, members: 'all', dash: [12, 8] }],
      },
    },
    initial: { clock: { channel: 't' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
  } as Scene;
  const ring = Array.from({ length: N }, (_, i) => [Math.cos((2 * Math.PI * i) / N), Math.sin((2 * Math.PI * i) / N), 0]);
  const data = new MemoryStore()
    .add('off', [0, N], 'uint32')
    .add('pos', ring, 'float32')
    .add(
      't',
      Array.from({ length: N }, (_, i) => i),
    );
  const geometry = new GeometryCache(scene, data);
  const ctx = { scene, geometry, shared: new Shared(), theme: sceneTheme(scene), disc: new THREE.Texture() };
  const plan = planPanel(scene, geometry, scene.initial, 'p1');
  const layer = plan.layers.find((l) => l.kind === 'trajectories') as TrajectoryPlan & { set: SetData };
  const draw = new TrajectoryDraw(ctx, layer, plan.display, 'k');
  draw.update(layer, scene, 0.5);
  draw.screenDist();
  draw.update(layer, scene, 0.5);
  return { draw, set: layer.set };
}

describe('the restarts of the dashes of a trajectory under a 3d camera', () => {
  it('are placed again only when the camera, the panel, or the members change', () => {
    const { draw, set } = dashed();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 100);
    camera.position.set(0, -3, 2);
    camera.lookAt(0, 0, 0);
    const rect = { x: 0, y: 0, w: 600, h: 600 };
    const start = vi.spyOn(set, 'start');
    draw.placeDash(camera, rect, 600, 600, 1, true);
    const first = start.mock.calls.length;
    expect(first).toBeGreaterThan(0);
    draw.placeDash(camera, rect, 600, 600, 1, true);
    expect(start.mock.calls.length).toBe(first);
    draw.placeDash(camera, { ...rect, w: 300 }, 600, 600, 1, true);
    expect(start.mock.calls.length).toBe(2 * first);
    camera.position.set(0, -3, 3);
    camera.lookAt(0, 0, 0);
    draw.placeDash(camera, { ...rect, w: 300 }, 600, 600, 1, true);
    expect(start.mock.calls.length).toBe(3 * first);
  });
});

const S = 361;
const STEP = 0.05;

function pairScene(reveal: boolean, readFrom: boolean): { scene: Scene; data: MemoryStore } {
  const scene = {
    format: 'tycho-scene',
    version: '0.6',
    frames: {
      ecl: {},
      c: { parent: 'ecl', pair: { primary: 'p', secondary: 's', mu: 0.1 } },
    },
    bodies: { p: { trajectory: { set: 'still', member: 0 } }, s: { trajectory: { set: 'circ', member: 0 } } },
    trajectory_sets: {
      still: { frame: 'ecl', trajectories: 1, offsets: 'off', positions: 'still', channels: { t: { start: 0, step: STEP } }, interpolation: 'lagrange-8' },
      circ: { frame: 'ecl', trajectories: 1, offsets: 'off', positions: 'circ', channels: { t: { start: 0, step: STEP } }, interpolation: 'lagrange-8' },
      orbit: { frame: 'c', trajectories: 1, offsets: 'orbit/off', positions: 'orbit', channels: { t: { array: 'orbit/t' } } },
    },
    clock: { mode: 'epoch', channels: ['t'], frame_count: 100, range: [1, 15] },
    panels: {
      main: {
        frame: 'ecl',
        camera: { kind: '3d' },
        reference: { sets: { set: 'circ' }, member: { index: 0 } },
        layers: [
          {
            kind: 'trajectories',
            sets: { set: 'orbit' },
            ...(readFrom ? { read_from: 'reference', clock: { channel: 't', frame: 'c' } } : {}),
            members: 'all',
            dash: [12, 8],
            fit: false,
            ...(reveal ? { reveal: 'trail', trail: { fraction: 0.3 } } : {}),
          },
        ],
      },
    },
    initial: { clock: { channel: 't' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
  } as unknown as Scene;
  const M = 200;
  const orbit = Array.from({ length: M }, (_, i) => {
    const th = (2 * Math.PI * i) / (M - 1);
    return [0.7 + 0.2 * Math.cos(th), 0.2 * Math.sin(th), 0.1 * Math.sin(2 * th)];
  });
  const data = new MemoryStore()
    .add('off', [0, S], 'uint32')
    .add(
      'still',
      Array.from({ length: S }, () => [0, 0, 0]),
      'float64',
    )
    .add(
      'circ',
      Array.from({ length: S }, (_, i) => [(1 + 0.3 * Math.sin(i * STEP)) * Math.cos(i * STEP), (1 + 0.3 * Math.sin(i * STEP)) * Math.sin(i * STEP), 0]),
      'float64',
    )
    .add('orbit/off', [0, M], 'uint32')
    .add('orbit', orbit, 'float64')
    .add(
      'orbit/t',
      Array.from({ length: M }, (_, i) => (2 * Math.PI * i) / (M - 1)),
    );
  return { scene, data };
}

function restartsAt(scene: Scene, data: MemoryStore, qs: number[]): Float32Array {
  const geometry = new GeometryCache(scene, data);
  const ctx = { scene, geometry, shared: new Shared(), theme: sceneTheme(scene), disc: new THREE.Texture() };
  const plan = planPanel(scene, geometry, scene.initial, 'p1');
  const layer = plan.layers.find((l) => l.kind === 'trajectories') as TrajectoryPlan & { set: SetData };
  const draw = new TrajectoryDraw(ctx, layer, plan.display, 'k');
  const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 100);
  camera.position.set(0, 0, 2.2);
  camera.lookAt(0, 0, 0);
  for (const q of qs) {
    const env: LayerEnv = { scope: plan.scope, frames: geometry.frames, clock: scene.clock, channel: 't', q, display: plan.display };
    draw.place(env, plan.reference);
    draw.update(layer, scene, q);
    draw.screenDist();
    draw.update(layer, scene, q);
    draw.placeDash(camera, { x: 0, y: 0, w: 600, h: 600 }, 600, 600, 1, true);
    {
      const x = draw as unknown as { dashScreen: Float64Array; dashFrom: { data: Float32Array }; src: { dist: Float32Array } };
      console.log(
        'DBG',
        q,
        Array.from(x.dashScreen.slice(0, 6))
          .map((v) => v.toFixed(0))
          .join(','),
        Array.from(x.dashScreen.slice(200, 206))
          .map((v) => v.toFixed(0))
          .join(','),
        x.dashFrom.data.filter((v) => v !== 0).length,
        x.src.dist.slice(0, 4).join(','),
      );
    }
  }
  return Float32Array.from((draw as unknown as { dashFrom: { data: Float32Array } }).dashFrom.data);
}

describe('the restarts of the dashes of a trajectory in a pair frame under a still 3d camera', () => {
  for (const readFrom of [false, true])
    for (const reveal of [false, true]) {
      it(`follow the displayed geometry from one clock reading to the next${readFrom ? ', read from the reference' : ''}${reveal ? ', with a trail reveal' : ''}`, () => {
        const { scene, data } = pairScene(reveal, readFrom);
        const fresh = restartsAt(scene, data, [0.6]);
        expect(fresh.some((v) => v !== 0)).toBe(true);
        if (readFrom) expect(restartsAt(scene, data, [0.1])).not.toEqual(fresh);
        expect(restartsAt(scene, data, [0.1, 0.6])).toEqual(fresh);
        expect(restartsAt(scene, data, [0.1, 0.35, 0.6])).toEqual(fresh);
      });
    }
});
