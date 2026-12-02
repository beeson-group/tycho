import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { zeta } from '../src/evaluate/complex';
import type { LayerEnv } from '../src/evaluate/layers';
import { MorphDraw } from '../src/runtime/morph';
import { Shared, type DrawContext } from '../src/runtime/renderer';
import { sceneTheme } from '../src/runtime/colors';
import type { MorphLayer } from '../src/scene';
import { baseScene } from './helpers';

describe('the drawing of a morph layer (rule `morph`)', () => {
  it('blends each pixel of a solid line once, since the quads of its segments overlap at their joints', () => {
    const scene = baseScene({ version: '0.6' });
    const ctx = { scene, shared: new Shared(), theme: sceneTheme(scene), disc: new THREE.Texture() } as unknown as DrawContext;
    const layer: MorphLayer = {
      kind: 'morph',
      map: 'conformal_exp',
      alpha: 1,
      period: 1,
      items: [
        { kind: 'line', from: [0, -1], to: [0, 1], opacity: 0.5 },
        { kind: 'line', from: [-1, 0], to: [1, 0] },
        { kind: 'line', from: [-1, 1], to: [1, 1], dash: [4, 2] },
        { kind: 'region', u: [-1, 0], v: [0, 1] },
      ],
    };
    const draw = new MorphDraw(ctx, layer, 'key', 3);
    const [first, second, dashed, region] = draw.group.children.map((o) => (o as THREE.Mesh).material as THREE.Material);
    for (const m of [first!, second!]) {
      expect(m.stencilWrite).toBe(true);
      expect(m.stencilFunc).toBe(THREE.NotEqualStencilFunc);
      expect(m.stencilZPass).toBe(THREE.ReplaceStencilOp);
    }
    // two lines carry different marks, so that the later line is still drawn over the earlier one where they cross
    expect(first!.stencilRef).not.toBe(second!.stencilRef);
    // the marks of flat trajectories layers are the low ones
    expect(Math.min(first!.stencilRef, second!.stencilRef)).toBeGreaterThanOrEqual(128);
    expect(dashed!.stencilWrite).toBe(false);
    expect(region!.stencilWrite).toBe(false);
    draw.dispose();
  });
  it('draws a zeta morph from the images of its samples, which are summed once when the layer is built', () => {
    const scene = baseScene({ version: '0.6' });
    const ctx = { scene, shared: new Shared(), theme: sceneTheme(scene), disc: new THREE.Texture() } as unknown as DrawContext;
    const layer: MorphLayer = {
      kind: 'morph',
      map: 'zeta',
      terms: 24,
      alpha: 1,
      items: [
        { kind: 'line', from: [0.5, 1], to: [0.5, 3], samples: 3 },
        { kind: 'region', u: [-1, 0], v: [1, 2], samples: [1, 1] },
      ],
    };
    const draw = new MorphDraw(ctx, layer, 'key', 0);
    const [line, region] = draw.group.children.map((o) => (o as THREE.Mesh).geometry);
    const image = (u: number, v: number): [number, number] => zeta(u, v, 24)!;
    const lineImage = line!.getAttribute('aImage');
    expect(lineImage.itemSize).toBe(4);
    expect(lineImage.count).toBe(2);
    const [z1, z2, z3] = [image(0.5, 1), image(0.5, 2), image(0.5, 3)];
    expect([0, 1, 2, 3].map((i) => lineImage.getComponent(0, i))).toEqual([z1, z2].flat().map(Math.fround));
    expect([0, 1, 2, 3].map((i) => lineImage.getComponent(1, i))).toEqual([z2, z3].flat().map(Math.fround));
    const regionImage = region!.getAttribute('aImage');
    expect(regionImage.itemSize).toBe(2);
    expect(regionImage.count).toBe(4);
    expect([0, 1].map((i) => regionImage.getComponent(3, i))).toEqual(image(0, 2).map(Math.fround));

    const env = { scope: { scene, state: scene.initial, panel: scene.initial.panels.p1! }, clock: scene.clock, q: 0 } as unknown as LayerEnv;
    draw.update(env, layer);
    const box = new THREE.Box3();
    draw.extend(box);
    for (const z of [z1, z2, z3, image(-1, 1), image(0, 2)]) {
      expect(box.containsPoint(new THREE.Vector3(z[0], z[1], 0))).toBe(true);
    }
    draw.dispose();
  });
});
