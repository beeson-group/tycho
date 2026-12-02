import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import * as complex from '../src/evaluate/complex';
import { morphLayer, type LayerEnv } from '../src/evaluate/layers';
import { TychoError } from '../src/errors';
import { MorphDraw } from '../src/runtime/morph';
import { Shared, type DrawContext } from '../src/runtime/renderer';
import { sceneTheme } from '../src/runtime/colors';
import type { MorphLayer } from '../src/scene';
import { baseScene } from './helpers';

const zetaCalls = vi.hoisted(() => ({ n: 0 }));
vi.mock('../src/evaluate/complex', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/evaluate/complex')>();
  return { ...actual, zeta: (...args: Parameters<typeof actual.zeta>) => (zetaCalls.n++, actual.zeta(...args)) };
});
const zeta = complex.zeta;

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
  const zetaLayer = (over: Partial<MorphLayer> = {}): MorphLayer => ({
    kind: 'morph',
    map: 'zeta',
    terms: 24,
    alpha: 1,
    items: [
      { kind: 'line', from: [0.5, 1], to: [0.5, 3], samples: 3 },
      { kind: 'region', u: [-1, 0], v: [1, 2], samples: [2, 1] },
    ],
    ...over,
  });
  const zetaContext = () => {
    const scene = baseScene({ version: '0.6' });
    const ctx = { scene, shared: new Shared(), theme: sceneTheme(scene), disc: new THREE.Texture() } as unknown as DrawContext;
    const env = { scope: { scene, state: scene.initial, panel: scene.initial.panels.p1! }, clock: scene.clock, q: 0 } as unknown as LayerEnv;
    return { ctx, env };
  };
  const image = (u: number, v: number): [number, number] => zeta(u, v, 24)!;

  it('draws a zeta morph from the images of its samples, which are summed once when the layer is built', () => {
    const { ctx, env } = zetaContext();
    const layer = zetaLayer({ alpha: 0.5 });
    const draw = new MorphDraw(ctx, layer, 'key', 0);
    const [line, region] = draw.group.children.map((o) => (o as THREE.Mesh).geometry);
    const lineImage = line!.getAttribute('aImage');
    expect(lineImage.itemSize).toBe(4);
    expect(lineImage.count).toBe(2);
    const [z1, z2, z3] = [image(0.5, 1), image(0.5, 2), image(0.5, 3)];
    expect([0, 1, 2, 3].map((i) => lineImage.getComponent(0, i))).toEqual([z1, z2].flat().map(Math.fround));
    expect([0, 1, 2, 3].map((i) => lineImage.getComponent(1, i))).toEqual([z2, z3].flat().map(Math.fround));
    // a region of 2 by 1 cells has 3 by 2 vertices, in rows of constant v
    const regionImage = region!.getAttribute('aImage');
    expect(regionImage.itemSize).toBe(2);
    expect(regionImage.count).toBe(6);
    const vertices: [number, number][] = [];
    for (const v of [1, 2]) for (const u of [-1, -0.5, 0]) vertices.push([u, v]);
    vertices.forEach(([u, v], k) => {
      expect([0, 1].map((i) => regionImage.getComponent(k, i))).toEqual(image(u, v).map(Math.fround));
    });

    // at alpha = 0.5 the box holds the points halfway from each sample to its image, and nothing else
    draw.update(env, layer);
    const box = new THREE.Box3();
    draw.extend(box);
    const halfway = [[0.5, 1], [0.5, 2], [0.5, 3], ...vertices].map(([u, v]) => {
      const [x, y] = image(u!, v!);
      return [0.5 * u! + 0.5 * x, 0.5 * v! + 0.5 * y] as const;
    });
    expect(box.min.x).toBeCloseTo(Math.min(...halfway.map((p) => p[0])), 9);
    expect(box.max.x).toBeCloseTo(Math.max(...halfway.map((p) => p[0])), 9);
    expect(box.min.y).toBeCloseTo(Math.min(...halfway.map((p) => p[1])), 9);
    expect(box.max.y).toBeCloseTo(Math.max(...halfway.map((p) => p[1])), 9);
    draw.dispose();
  });

  it('does not upload the dash distances of a zeta line again while its progress stays the same', () => {
    const { ctx, env } = zetaContext();
    const layer = zetaLayer({ alpha: 0.5, items: [{ kind: 'line', from: [0.5, 1], to: [0.5, 3], samples: 9, dash: [4, 2] }] });
    const draw = new MorphDraw(ctx, layer, 'key', 0);
    const dist = (draw.group.children[0] as THREE.Mesh).geometry.getAttribute('aDist') as THREE.BufferAttribute;
    const before = dist.version;
    draw.update(env, layer);
    expect(dist.version).toBe(before + 1);
    draw.update(env, layer);
    draw.update(env, layer);
    expect(dist.version).toBe(before + 1);
    draw.dispose();
  });

  it('sums the images of a layer once, however often its draw is built again', () => {
    const { ctx } = zetaContext();
    const layer = zetaLayer();
    zetaCalls.n = 0;
    new MorphDraw(ctx, layer, 'key', 0).dispose();
    const summed = zetaCalls.n;
    expect(summed).toBe(3 + 6);
    // a new draw of the same layer, as after updateArrays, a change of the theme, or the restore of a lost context
    new MorphDraw(ctx, layer, 'key', 0).dispose();
    expect(zetaCalls.n).toBe(summed);
    // another layer sums its own images, and so does the same layer with other terms
    new MorphDraw(ctx, zetaLayer(), 'key', 0).dispose();
    expect(zetaCalls.n).toBe(2 * summed);
    new MorphDraw(ctx, { ...layer, terms: 25 }, 'key', 0).dispose();
    expect(zetaCalls.n).toBe(3 * summed);
  });
  it('fails by rule `morph`, as the evaluator does, where the sum of a zeta sample overflows, also in an item that a toggle hides', () => {
    const { ctx, env } = zetaContext();
    const thrown = (f: () => void): unknown => {
      try {
        f();
      } catch (e) {
        return e;
      }
      return null;
    };
    // the terms exp(-s * ln k) overflow at s = -800 for 400 terms, and the sum of s = -100 + 3j is finite but above 1e30
    for (const from of [-800, -100]) {
      const layer = zetaLayer({ terms: 400, items: [{ kind: 'line', from: [from, 3], to: [from + 1, 3], samples: 2 }] });
      const e = thrown(() => new MorphDraw(ctx, layer, 'key', 0));
      expect(e, String(from)).toBeInstanceOf(TychoError);
      expect((e as TychoError).rule).toBe('morph');
      expect((e as TychoError).message).toBe((thrown(() => morphLayer(env, layer)) as TychoError).message);
      const hidden = zetaLayer({ terms: 400, items: [{ kind: 'line', from: [from, 3], to: [from + 1, 3], samples: 2, visible: { input: 'extra' } }] });
      expect(
        thrown(() => new MorphDraw(ctx, hidden, 'key', 0)),
        String(from),
      ).toBeInstanceOf(TychoError);
    }
  });
});
