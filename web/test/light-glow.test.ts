import { describe, expect, it } from 'vitest';
import { GLOW_FALLOFF, GLOW_FULL_WITHIN_RADII, lightGlowStrength, lightSeen, sphereOutline } from '../src/runtime/light-glow';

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

  it('is all of a light in front of the near side of that sphere', () => {
    expect(seen([0, 0, -0.3], [10, 0, -2], 10.1, 0.02)).toBe(1);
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

  it('is not given for a sphere that contains the camera, or that reaches the plane of the camera', () => {
    expect(sphereOutline([0, 0, -1], 2, focal)).toBeNull();
    expect(sphereOutline([5, 0, -1], 2, focal)).toBeNull();
    expect(sphereOutline([0, 0, 3], 1, focal)).toBeNull();
  });
});
