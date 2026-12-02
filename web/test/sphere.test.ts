import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { dotFade, portraitBasis, sphereSegments } from '../src/runtime/sphere';

const toPortrait = (longitude: number, latitude: number, p: [number, number, number]) =>
  new THREE.Vector3(...p).applyMatrix4(portraitBasis(longitude, latitude).transpose()).toArray();

describe('the portrait basis', () => {
  it('turns the portrait point toward the viewer, the east toward the right, and the north up, by a rotation', () => {
    for (const [lon, lat] of [
      [0, 0],
      [Math.PI / 2, 0],
      [-0.85, 0.47],
    ] as const) {
      const n: [number, number, number] = [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
      toPortrait(lon, lat, n).forEach((x, i) => expect(x).toBeCloseTo([0, 0, 1][i]!, 12));
      toPortrait(lon, lat, [-Math.sin(lon), Math.cos(lon), 0]).forEach((x, i) => expect(x).toBeCloseTo([1, 0, 0][i]!, 12));
      const pole = toPortrait(lon, lat, [0, 0, 1]);
      expect(pole[0]).toBeCloseTo(0, 12);
      expect(pole[1]).toBeCloseTo(Math.cos(lat), 12);
      expect(portraitBasis(lon, lat).determinant()).toBeCloseTo(1, 12);
    }
  });
});

describe('the sphere on the screen', () => {
  it('has more segments as it grows on the screen', () => {
    expect([1, 23, 24, 95, 96, 383, 384, 1e5].map(sphereSegments)).toEqual([16, 16, 32, 32, 64, 64, 128, 128]);
  });

  it('is not drawn below one dot size, and takes over from the dot by two dot sizes', () => {
    expect(dotFade(8, 3.9)).toBeNull();
    expect(dotFade(8, 4)).toBe(0);
    expect(dotFade(8, 6)).toBe(0.5);
    expect(dotFade(8, 8)).toBe(1);
    expect(dotFade(8, 80)).toBe(1);
  });
});
