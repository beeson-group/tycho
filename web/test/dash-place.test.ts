import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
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
