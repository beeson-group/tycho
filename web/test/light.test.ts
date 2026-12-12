import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { progress } from '../src/evaluate/clock';
import { evaluate } from '../src/evaluate/index';
import type { LayerEnv } from '../src/evaluate/layers';
import type { BodyLayerResult, Vec3 } from '../src/evaluate/types';
import { sceneTheme } from '../src/runtime/colors';
import { GeometryCache } from '../src/runtime/geometry';
import { BodyDraw, Shared, type DrawContext } from '../src/runtime/renderer';
import type { BodyLayer, Camera, Scene, State } from '../src/scene';
import { loadCorpus } from './corpus';

const corpus = loadCorpus('light');

function envAt(scene: Scene, geo: GeometryCache, state: State, panel: string, display: string, i: number): LayerEnv {
  const scope = { scene, state, panel: { panel } };
  return { scope, frames: geo.frames, clock: scene.clock, channel: state.clock.channel, q: progress(scene.clock.frame_count, i), display };
}

interface Drawn {
  lit: boolean;
  sun: THREE.Vector3;
  basis: THREE.Matrix3;
}

function drawSphere(scene: Scene, panel: string, body: string, i: number, camera: Camera): Drawn {
  const geo = new GeometryCache(scene, corpus.data);
  const ctx = { scene, geometry: geo, shared: new Shared(), theme: sceneTheme(scene), disc: new THREE.Texture() } as unknown as DrawContext;
  const layer: BodyLayer = { kind: 'body', body, true_size: true };
  const draw = new BodyDraw(ctx, layer, body);
  const state: State = { ...scene.initial, panels: { p1: { panel } } };
  const display = scene.panels[panel]!.frame as string;
  const reference = { set: geo.sets.get('planets'), trajectory: 0 };
  draw.update(envAt(scene, geo, state, panel, display, i), layer, reference as never);
  const lens = new THREE.PerspectiveCamera(35, 1, 0.001, 100);
  lens.position.copy(draw.at!).add(new THREE.Vector3(0, 0, 0.5));
  lens.lookAt(draw.at!);
  draw.place(lens, camera, { x: 0, y: 0, w: 1000, h: 1000 }, new THREE.Vector3(1, 1, 1));
  const sphere = draw.group.children[2] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  expect(sphere.visible).toBe(true);
  const u = sphere.material.uniforms;
  const basis = new THREE.Matrix3().setFromMatrix4(sphere.matrix);
  draw.dispose();
  return { lit: u.lit!.value === 1, sun: (u.sun!.value as THREE.Vector3).clone(), basis };
}

const along = (d: Drawn): Vec3 => d.sun.clone().applyMatrix3(d.basis).normalize().toArray();

describe('the light of a sphere (light)', () => {
  it('stays toward the sun while the globe turns under it', () => {
    const scene = corpus.scene;
    const longitudes: number[] = [];
    for (const i of [1, 3, 7, 13, 22, 30]) {
      const state: State = { ...scene.initial, panels: { p1: { panel: 'planet' } } };
      const [, planet, globe] = evaluate(scene, corpus.data, state, i).panels.p1!.layers as BodyLayerResult[];
      globe!.light!.forEach((x, k) => expect(x).toBeCloseTo(planet!.light![k]!, 12));
      const drawn = drawSphere(scene, 'planet', 'globe', i, { kind: '3d' });
      expect(drawn.lit).toBe(true);
      along(drawn).forEach((x, k) => expect(x).toBeCloseTo(globe!.light![k]!, 6));
      longitudes.push(Math.atan2(drawn.sun.y, drawn.sun.x));
    }
    expect(new Set(longitudes.map((l) => l.toFixed(3))).size).toBe(longitudes.length);
  });

  it('lights a sphere from the evaluated direction in the full panel and in the planet panel', () => {
    for (const panel of ['full', 'planet']) {
      const state: State = { ...corpus.scene.initial, panels: { p1: { panel } } };
      const want = evaluate(corpus.scene, corpus.data, state, 5).panels.p1!.layers as BodyLayerResult[];
      for (const [j, body] of [
        [1, 'planet'],
        [3, 'rock'],
      ] as const) {
        const drawn = drawSphere(corpus.scene, panel, body, 5, { kind: '3d' });
        expect(drawn.lit).toBe(true);
        along(drawn).forEach((x, k) => expect(x).toBeCloseTo(want[j]!.light![k]!, 6));
      }
    }
  });

  it('follows a light on a trajectory, and lights a sphere at the position of the light from the viewer', () => {
    const scene = structuredClone(corpus.scene);
    scene.light = 'planet';
    for (const i of [0, 4, 12, 28]) {
      const v = progress(scene.clock.frame_count, i);
      const p: Vec3 = [Math.cos(2 * Math.PI * v), Math.sin(2 * Math.PI * v), 0];
      const toward = (from: Vec3): Vec3 =>
        new THREE.Vector3(...p)
          .sub(new THREE.Vector3(...from))
          .normalize()
          .toArray();
      const [sun, planet, globe, rock] = evaluate(scene, corpus.data, scene.initial, i).panels.p1!.layers as BodyLayerResult[];
      sun!.light!.forEach((x, k) => expect(x).toBeCloseTo(toward([0, 0, 0])[k]!, 12));
      rock!.light!.forEach((x, k) => expect(x).toBeCloseTo(toward([0, 2, 0])[k]!, 12));
      expect(planet!.light).toBeNull();
      expect(globe!.light).toBeNull();
      along(drawSphere(scene, 'full', 'rock', i, { kind: '3d' })).forEach((x, k) => expect(x).toBeCloseTo(toward([0, 2, 0])[k]!, 6));
      for (const body of ['planet', 'globe']) {
        const drawn = drawSphere(scene, 'full', body, i, { kind: '3d' });
        expect(drawn.lit, body).toBe(false);
        expect(drawn.sun.toArray().every(Number.isFinite), body).toBe(true);
      }
    }
  });

  it('displays a sphere under a 2d camera whose light needs a channel that the reference lacks, lit from the viewer', () => {
    const scene = structuredClone(corpus.scene);
    scene.bodies!.lamp = { frame: 'planet_fixed', position: [1, 0, 0] };
    scene.light = 'lamp';
    expect(drawSphere(scene, 'flat', 'rock', 5, { kind: '2d', plane: 'xy' }).lit).toBe(false);
  });

  it('leaves the light body, a sphere under a 2d camera, and a scene without a light lit from the viewer', () => {
    expect(drawSphere(corpus.scene, 'full', 'sun', 5, { kind: '3d' }).lit).toBe(false);
    expect(drawSphere(corpus.scene, 'flat', 'planet', 5, { kind: '2d', plane: 'xy' }).lit).toBe(false);
    const dark = structuredClone(corpus.scene);
    delete dark.light;
    expect(drawSphere(dark, 'full', 'planet', 5, { kind: '3d' }).lit).toBe(false);
  });
});
