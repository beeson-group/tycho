import { describe, expect, it } from 'vitest';
import { GLOW_FALLOFF, GLOW_FULL_WITHIN_RADII, lightGlowCore, lightGlowReach, lightGlowStrength, lightSeen, sphereOutline } from '../src/runtime/light-glow';

const FOV = 35;
const HALF = 400;
const radiusAt = (radiiAway: number): number => HALF / (radiiAway * Math.tan((FOV * Math.PI) / 360));

describe('the strength of the glow of the light', () => {
  it('is full while the camera is within 215.03 radii of the light, the distance of the Earth from the Sun', () => {
    expect(GLOW_FULL_WITHIN_RADII).toBe(215.03);
    for (const away of [2, 50, 215.03]) expect(lightGlowStrength(radiusAt(away), HALF, FOV)).toBeCloseTo(1, 12);
  });

  it('falls with the distance to the power 0.4 beyond that, which is the irradiance to the power 0.2', () => {
    expect(GLOW_FALLOFF).toBe(0.4);
    expect(lightGlowStrength(radiusAt(10 * 215.03), HALF, FOV)).toBeCloseTo(10 ** -0.4, 12);
    expect(lightGlowStrength(radiusAt(30 * 215.03), HALF, FOV)).toBeCloseTo(30 ** -0.4, 12);
  });

  it('does not depend on the size of the panel or on the field of view for one distance', () => {
    const away = 5 * 215.03;
    const wide = 1200 / (away * Math.tan((60 * Math.PI) / 360));
    expect(lightGlowStrength(wide, 1200, 60)).toBeCloseTo(lightGlowStrength(radiusAt(away), HALF, FOV), 12);
  });
});

describe('the bright core that the glow displays over the disc of the light', () => {
  it('covers the whole disc while the disc is at most 16 px in radius, so that the dot and the sphere of the light are one bright disc', () => {
    for (const radius of [0, 5, 10.7, 16]) expect(lightGlowCore(radius)).toBe(1);
  });

  it('fades out up to a radius of 48 px, from where the map of the light is displayed alone', () => {
    const fading = [20, 32, 44].map(lightGlowCore);
    expect(fading[0]).toBeLessThan(1);
    expect(fading[1]).toBeCloseTo(0.5, 12);
    expect(fading[2]).toBeGreaterThan(0);
    for (let k = 1; k < fading.length; k++) expect(fading[k]!).toBeLessThan(fading[k - 1]!);
    for (const radius of [48, 80, 3000]) expect(lightGlowCore(radius)).toBe(0);
  });
});

describe('the reach of the glow of the light', () => {
  it('covers the disc and the core, and shrinks with the strength', () => {
    expect(lightGlowReach(100, 7, 0)).toBeGreaterThanOrEqual(101);
    expect(lightGlowReach(0, 7, 0)).toBeGreaterThanOrEqual(8);
    expect(lightGlowReach(20, 7, 1)).toBeGreaterThan(lightGlowReach(20, 7, 0.1));
    expect(lightGlowReach(20, 7, 0.1)).toBeGreaterThan(lightGlowReach(20, 7, 0));
    expect(lightGlowReach(3, 7, 0.5)).toBe(lightGlowReach(7, 7, 0.5));
  });

  it('ends where the glow is fainter than one level of an 8-bit channel', () => {
    for (const [radius, strength] of [
      [20, 1],
      [3, 0.2],
      [60, 0.05],
    ] as const) {
      const r = Math.max(radius, 7);
      const d = lightGlowReach(radius, 7, strength);
      const glow = strength * (0.85 * (r / d) ** 1.7 + 0.18 * Math.exp(-(d - r) / (6 * r)));
      expect(glow).toBeLessThan(2 / 255);
    }
  });
});

describe('the part of the light that a nearer body leaves in sight', () => {
  const light = { x: 0, y: 0, radius: 10, depth: 0.9 };

  it('is all of it for a body behind the light, and for a nearer body beside it', () => {
    expect(lightSeen(light, { x: 0, y: 0, radius: 50, depth: 0.95 })).toBe(1);
    expect(lightSeen(light, { x: 70, y: 0, radius: 50, depth: 0.5 })).toBe(1);
  });

  it('is none of it behind a nearer body that covers its disc', () => {
    expect(lightSeen(light, { x: 30, y: 0, radius: 50, depth: 0.5 })).toBe(0);
  });

  it('falls from all to none as the body moves over the disc', () => {
    const seen = [60, 55, 50, 45, 40].map((x) => lightSeen(light, { x, y: 0, radius: 50, depth: 0.5 }));
    expect(seen[0]).toBe(1);
    expect(seen[4]).toBe(0);
    for (let k = 1; k < seen.length; k++) expect(seen[k]!).toBeLessThan(seen[k - 1]!);
  });

  it('is what a small body in transit leaves of the disc', () => {
    expect(lightSeen(light, { x: 0, y: 0, radius: 2, depth: 0.5 })).toBeCloseTo(0.96, 12);
  });

  it('is none of a light without a disc that lies behind a nearer body', () => {
    const point = { x: 0, y: 0, radius: 0, depth: 0.9 };
    expect(lightSeen(point, { x: 3, y: 0, radius: 5, depth: 0.5 })).toBe(0);
    expect(lightSeen(point, { x: 9, y: 0, radius: 5, depth: 0.5 })).toBe(1);
  });
});

describe('the part of the light that a nearer sphere leaves in sight of a perspective camera', () => {
  const focal = 1000;
  const seen = (toLight: [number, number, number], toBody: [number, number, number], radius: number, lightRadius = 1): number =>
    lightSeen(
      { x: 0, y: 0, radius: 10, depth: 0.9, sphere: { center: toLight, radius: lightRadius, focal } },
      { x: 999, y: 999, radius: 5, depth: 2, sphere: { center: toBody, radius, focal } },
    );
  const underTheCamera: [number, number, number] = [0, -1.02, 0.02];

  it('is none of a light below the horizon of a sphere whose center is behind the camera', () => {
    expect(seen([0, -50, -100], underTheCamera, 1)).toBe(0);
  });

  it('is all of a light above the horizon of that sphere', () => {
    expect(seen([0, 20, -100], underTheCamera, 1)).toBe(1);
  });

  it('is all of a light that is nearer than the sphere', () => {
    expect(seen([0, 0, -100], [0, 0, -200], 50)).toBe(1);
  });

  it('is none of a light behind the near side of a large sphere whose center is farther than the light', () => {
    expect(seen([0, 0, -5], [10, 0, -2], 10.1, 0.02)).toBe(0);
  });

  it('is all of a light in front of the near side of that sphere', () => {
    expect(seen([0, 0, -0.3], [10, 0, -2], 10.1, 0.02)).toBe(1);
  });

  it('is all of a large light whose near side is in front of a sphere beside it, also where their discs overlap', () => {
    expect(seen([10, 0, 0], [-6.6, 13.5, 0], 11.5, 9.8)).toBe(1);
  });

  it('is what a small sphere in transit leaves of the light', () => {
    expect(seen([0, 0, -100], [0, 0, -50], 0.1)).toBeCloseTo(0.96, 4);
  });

  it('falls from all to none as the sphere moves over the light', () => {
    const left = [2, 1.25, 1, 0.75, 0.5].map((x) => seen([0, 0, -100], [x, 0, -50], 1));
    expect(left[0]).toBe(1);
    expect(left[4]).toBe(0);
    for (let k = 1; k < left.length; k++) expect(left[k]!).toBeLessThan(left[k - 1]!);
  });
});

describe('the outline of a sphere on the screen of a perspective camera', () => {
  const focal = 1000;
  const tangents = (center: [number, number, number], radius: number): [number, number][] => {
    const away = Math.hypot(...center);
    const axis = center.map((q) => q / away) as [number, number, number];
    const seed: [number, number, number] = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const cross = (a: number[], b: number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
    const unit = (a: number[]) => a.map((q) => q / Math.hypot(...a));
    const u = unit(cross(axis, seed));
    const v = cross(axis, u);
    const sin = radius / away;
    return Array.from({ length: 48 }, (_, k) => {
      const turn = (k * Math.PI) / 24;
      const p = [0, 1, 2].map((i) => center[i]! * (1 - sin * sin) + radius * Math.sqrt(1 - sin * sin) * (Math.cos(turn) * u[i]! + Math.sin(turn) * v[i]!));
      return [(focal * p[0]!) / -p[2]!, (focal * p[1]!) / -p[2]!];
    });
  };

  it.each([
    [[0, 0, -10], 1],
    [[3, 0, -10], 2.5],
    [[-2, 4, -7], 2],
    [[0.4, -0.1, -0.9], 0.25],
  ] as [[number, number, number], number][])(
    'passes through the points where the lines of sight touch the sphere at %j with the radius %f',
    (center, radius) => {
      const o = sphereOutline(center, radius, focal)!;
      for (const [x, y] of tangents(center, radius)) {
        const [dx, dy] = [x - o.x, y - o.y];
        const on = Math.hypot((dx * o.along[0] + dy * o.along[1]) / o.long, (dy * o.along[0] - dx * o.along[1]) / o.short);
        expect(on).toBeCloseTo(1, 9);
      }
    },
  );

  it('is a circle around the sphere at the center of the screen, wider than the sphere at the depth of its center', () => {
    const o = sphereOutline([0, 0, -4], 1, focal)!;
    expect([o.x, o.y]).toEqual([0, 0]);
    expect(o.long).toBeCloseTo(o.short, 9);
    expect(o.long).toBeCloseTo(focal / Math.sqrt(15), 9);
  });

  it('is longer along the line from the center of the screen, and its center lies farther out than the center of the sphere', () => {
    const o = sphereOutline([3, 0, -10], 2.5, focal)!;
    expect(o.along).toEqual([1, 0]);
    expect(o.long).toBeGreaterThan(1.02 * o.short);
    expect(o.x).toBeGreaterThan((focal * 3) / 10 + 10);
  });

  it('is not given for a sphere that contains the camera, or that reaches the plane of the camera', () => {
    expect(sphereOutline([0, 0, -1], 2, focal)).toBeNull();
    expect(sphereOutline([5, 0, -1], 2, focal)).toBeNull();
    expect(sphereOutline([0, 0, 3], 1, focal)).toBeNull();
  });
});
