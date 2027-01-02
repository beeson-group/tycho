import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { sceneTheme } from '../src/runtime/colors';
import { GeometryCache } from '../src/runtime/geometry';
import { PanelAreaRenderer, Shared } from '../src/runtime/renderer';
import { baseScene, MemoryStore } from './helpers';

const DEPTH_STEP = 2 ** -24;

function panel() {
  const scene = baseScene({ version: '0.6' });
  scene.panels.main!.camera = { kind: '3d' };
  scene.panels.main!.layers.push({ kind: 'axes' });
  const positions = [
    [1, 0, 0],
    [1.001, 0.0001, 0.0001],
  ];
  const data = new MemoryStore().add('off', [0, 2], 'uint32').add('pos', positions).add('time', [0, 1]);
  const ctx = { scene, geometry: new GeometryCache(scene, data), shared: new Shared(), theme: sceneTheme(scene), disc: new THREE.Texture() };
  const gl = new Proxy({}, { get: (_, key) => () => (key === 'getContext' ? { flush: () => undefined } : undefined) });
  const stage = Object.assign(Object.create(PanelAreaRenderer.prototype), {
    ctx,
    gl,
    panels: new Map(),
    retired: [],
    undrawn: [],
    lastState: null,
    transitions: false,
    size: { w: 0, h: 0, ratio: 0 },
    background: new THREE.Color(),
    cacheStatic: false,
    onChange: () => undefined,
  });
  const draw = () => stage.renderAt(scene.initial, 0, 400, 400, 1);
  draw();
  const p = stage.panel('p1');
  const camera = p.camera as THREE.PerspectiveCamera;
  const moveTo = (distance: number) => {
    const target = p.controls?.target ?? p.target;
    camera.position.sub(target).setLength(distance).add(target);
    p.userMoved = true;
    draw();
    const resolved = (DEPTH_STEP * (camera.far - camera.near) * distance ** 2) / (camera.far * camera.near);
    return { distance, resolved, near: camera.near, far: camera.far, toOrigin: camera.position.length() };
  };
  return { home: p.homeDistance as number, moveTo };
}

describe('the depth range of a 3d camera', () => {
  it('resolves depth near the target to a small fraction of its distance after the camera is moved away from or toward it', () => {
    const { home, moveTo } = panel();
    for (const distance of [home, 300 * home, home / 300, 1e5 * home]) {
      const seen = moveTo(distance);
      expect(seen.resolved / distance).toBeLessThan(1e-3);
      expect(seen.near).toBeLessThan(distance / 2);
      expect(seen.far).toBeGreaterThan(seen.toOrigin + Math.hypot(1.001, 0.0001, 0.0001));
    }
  });
});
