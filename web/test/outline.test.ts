import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { outlinePaths } from '../src/runtime/outline';
import { outlineCorners, planeView } from '../src/runtime/renderer';
import type { InsetBoxLayerResult, Vec3 } from '../src/evaluate/types';

type Vec2 = [number, number];
const square = (x0: number, y0: number, x1: number, y1: number): [Vec2, Vec2, Vec2, Vec2] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

describe('the paths of an outline', () => {
  it('is one closed ring when it is solid and inside the panel', () => {
    const { closed, paths } = outlinePaths(square(10, 10, 90, 60), 100, 100);
    expect(closed).toBe(true);
    expect(paths).toEqual([square(10, 10, 90, 60)]);
  });
  it('cuts dashes of the given length along the ring, through the corners', () => {
    const { closed, paths } = outlinePaths(square(0, 0, 10, 10), 100, 100, [4, 2]);
    expect(closed).toBe(false);
    expect(paths.length).toBe(7);
    expect(paths[3]).toEqual([
      [10, 8],
      [10, 10],
      [8, 10],
    ]);
  });
  it('lays out only the dashes near the panel when the ring is far larger than the panel', () => {
    const { paths } = outlinePaths(square(-1e9, -1e9, 50, 50), 100, 100, [4, 3]);
    expect(paths.length).toBeGreaterThan(10);
    expect(paths.length).toBeLessThan(30);
    for (const p of paths) for (const [x, y] of p) expect(Math.abs(x) + Math.abs(y)).toBeLessThan(500);
  });
});

describe('the corners of an outline', () => {
  const map = (scale: number): InsetBoxLayerResult & { origin: Vec3; axes: [Vec3, Vec3, Vec3] } => ({
    kind: 'inset_box',
    panel: 'closeup',
    shown_panel: 'b',
    frame: 'zoom',
    origin: [0, 0, 0],
    axes: [
      [scale, 0, 0],
      [0, scale, 0],
      [0, 0, scale],
    ],
  });
  const plane = { kind: '2d', plane: 'xy' } as const;
  it('maps the target camera rectangle into the host camera panel', () => {
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    camera.position.set(0, 0, 10);
    camera.lookAt(0, 0, 0);
    const view = planeView(camera, plane, 200, 100);
    const corners = outlineCorners(map(0.5), view, plane, camera, plane, 200, 100)!;
    const expected = square(50, 75, 150, 25);
    corners.forEach((c, i) => {
      expect(c[0]).toBeCloseTo(expected[i]![0], 9);
      expect(c[1]).toBeCloseTo(expected[i]![1], 9);
    });
  });
  it('hides the outline when a corner is behind a perspective camera', () => {
    const camera = new THREE.PerspectiveCamera(45, 2, 0.1, 100);
    camera.position.set(0, 0, 0.5);
    camera.lookAt(0, 0, 0);
    const view = planeView(new THREE.OrthographicCamera(-1, 1, 1, -1), plane, 200, 100);
    const orbit = { kind: '3d' } as const;
    expect(outlineCorners(map(1), { ...view, x0: -1, x1: 1, y0: -1, y1: 1 }, plane, camera, orbit, 200, 100)).not.toBeNull();
    camera.position.set(0, 0, -0.5);
    camera.lookAt(0, 0, -1);
    expect(outlineCorners(map(1), { ...view, x0: -1, x1: 1, y0: -1, y1: 1 }, plane, camera, orbit, 200, 100)).toBeNull();
  });
});
