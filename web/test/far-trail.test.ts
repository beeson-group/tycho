import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { progress } from '../src/evaluate/clock';
import { evaluate } from '../src/evaluate/index';
import type { LayerEnv } from '../src/evaluate/layers';
import type { SetData } from '../src/evaluate/sets';
import type { TrajectoriesLayerResult, Vec3 } from '../src/evaluate/types';
import { sceneTheme } from '../src/runtime/colors';
import { GeometryCache } from '../src/runtime/geometry';
import { planPanel, Shared, TrajectoryDraw, type TrajectoryPlan } from '../src/runtime/renderer';
import type { Scene } from '../src/scene';
import { MemoryStore } from './helpers';
import { loadCorpus } from './corpus';

const DISTANCE = 6e9;
const AU = 1.495978707e8;
const SAMPLES = 400;
const STEP = 2e6;
const FRAMES = 4000;

function farScene(width: number): { scene: Scene; data: MemoryStore } {
  const angle = (i: number) => (i * STEP) / DISTANCE;
  const r = DISTANCE / AU;
  const positions = Array.from({ length: SAMPLES }, (_, i) => [r * Math.cos(angle(i)), r * Math.sin(angle(i)), 0.02 * r * Math.sin(angle(i))]);
  const scene: Scene = {
    format: 'tycho-scene',
    version: '0.6',
    requires: ['layers.read_from'],
    frames: {
      sun: { unit: 'AU' },
      centered: { parent: 'sun', origin: { body: 'far' }, scale: AU, unit: 'km' },
      about: { parent: 'centered', rotation: { axis: 'x', angle: 0.3 } },
    },
    trajectory_sets: { s: { frame: 'sun', trajectories: 1, offsets: 'off', positions: 'pos', channels: { t: { array: 't' } } } },
    bodies: { far: { trajectory: { set: 's', member: 0 } } },
    clock: { mode: 'epoch', channels: ['t'], frame_count: FRAMES, range: [0, SAMPLES - 1] },
    panels: {
      main: {
        frame: 'about',
        reference: { sets: { set: 's' }, member: { index: 0 } },
        camera: { kind: '3d', projection: 'orthographic' },
        layers: [{ kind: 'trajectories', sets: { set: 's' }, members: 'all', reveal: 'trail', trail: { fraction: 0.3 }, read_from: 'reference', width }],
      },
    },
    initial: { clock: { channel: 't' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
  } as Scene;
  const data = new MemoryStore()
    .add('off', [0, SAMPLES], 'uint32')
    .add('pos', positions, 'float32')
    .add(
      't',
      Array.from({ length: SAMPLES }, (_, i) => i),
    );
  return { scene, data };
}

function gpuImage(object: THREE.Object3D, v: ArrayLike<number>): Vec3 {
  const anchor = ((object as THREE.Mesh).material as THREE.ShaderMaterial | undefined)?.uniforms?.uAnchor?.value as THREE.Vector3 | undefined;
  const a = anchor === undefined ? [0, 0, 0] : [anchor.x, anchor.y, anchor.z];
  const w = [0, 1, 2].map((k) => Math.fround(Math.fround(v[k]!) - Math.fround(a[k]!)));
  const m = object.matrixWorld.elements.map(Math.fround);
  const f = Math.fround;
  return [0, 1, 2].map((r) => f(f(f(f(m[r]! * w[0]!) + f(m[4 + r]! * w[1]!)) + f(m[8 + r]! * w[2]!)) + m[12 + r]!)) as Vec3;
}

function drawnPoints(group: THREE.Object3D): Vec3[] {
  group.updateMatrixWorld(true);
  const out: Vec3[] = [];
  group.traverseVisible((o) => {
    const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (g === undefined) return;
    const count = (g as THREE.InstancedBufferGeometry).instanceCount;
    for (const name of ['instanceStart', 'instanceEnd', 'position']) {
      const a = g.getAttribute(name) as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
      if (a === undefined || (name === 'position' && g.getAttribute('instanceStart') !== undefined)) continue;
      const n = name === 'position' ? a.count : Math.min(a.count, Number.isFinite(count) ? count : a.count);
      for (let i = 0; i < n; i++) out.push(gpuImage(o, [a.getX(i), a.getY(i), a.getZ(i)]));
    }
  });
  return out;
}

describe('a trail read from the reference in a frame about a body far from the origin of its trajectory set (read-from)', () => {
  for (const width of [1, 2]) {
    it(`ends at the body 6e9 units out to within a unit in every frame, in float32 on the GPU, at width ${width}`, () => {
      const { scene, data } = farScene(width);
      const geometry = new GeometryCache(scene, data);
      const ctx = { scene, geometry, shared: new Shared(), theme: sceneTheme(scene), disc: new THREE.Texture() };
      const plan = planPanel(scene, geometry, scene.initial, 'p1');
      const layer = plan.layers.find((l) => l.kind === 'trajectories') as TrajectoryPlan & { set: SetData };
      const draw = new TrajectoryDraw(ctx, layer, plan.display, 'k');
      const errors: number[] = [];
      for (let i = 2000; i < 2040; i++) {
        const q = progress(FRAMES, i);
        const env: LayerEnv = { scope: plan.scope, frames: geometry.frames, clock: scene.clock, channel: 't', q, display: plan.display };
        draw.place(env, plan.reference);
        draw.update(layer, scene, q);
        const want = (evaluate(scene, data, scene.initial, i).panels.p1!.layers[0] as TrajectoriesLayerResult).members[0]!.line.at(-1)!;
        expect(Math.hypot(...want)).toBeLessThan(1e-3);
        const drawn = drawnPoints(draw.group);
        errors.push(Math.min(...drawn.map((p) => Math.hypot(p[0] - want[0], p[1] - want[1], p[2] - want[2]))));
      }
      expect(Math.max(...errors), errors.join(' ')).toBeLessThan(1);
    });
  }
});

describe('a trail whose length is keyframed (trail-wrap, keyframes)', () => {
  for (const width of [1, 2]) {
    it(`runs from the tail of the evaluator to its head on every frame, at width ${width}`, () => {
      const { scene, data } = loadCorpus('trail-start');
      const geometry = new GeometryCache(scene, data);
      const ctx = { scene, geometry, shared: new Shared(), theme: sceneTheme(scene), disc: new THREE.Texture() };
      const plan = planPanel(scene, geometry, scene.initial, 'p');
      const layer = plan.layers.find((l) => l.kind === 'trajectories') as TrajectoryPlan & { set: SetData };
      const draw = new TrajectoryDraw(ctx, { ...layer, layer: { ...layer.layer, width } }, plan.display, 'k');
      const shares: number[] = [];
      for (let i = 0; i < scene.clock.frame_count; i++) {
        draw.update(layer, scene, progress(scene.clock.frame_count, i));
        const line = (evaluate(scene, data, scene.initial, i).panels.p!.layers[1] as TrajectoriesLayerResult).members[0]!.line;
        const { uniforms } = draw as unknown as { uniforms: Record<string, THREE.IUniform> };
        shares.push(uniforms.uFraction!.value as number);
        const [tail, head] = [line[0]![0], line.at(-1)![0]];
        expect(head - tail, `frame ${i}`).toBeCloseTo(shares[i]!, 6);
      }
      expect(shares.map((x) => x.toFixed(2))).toEqual(['0.12', '0.17', '0.22', '0.27', '0.32', '0.37', '0.42', '0.47', '0.52', '0.57']);
    });
  }
});
