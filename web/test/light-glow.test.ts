import { describe, expect, it } from 'vitest';
import { GLOW_FALLOFF, GLOW_FULL_WITHIN_RADII, lightGlowCore, lightGlowReach, lightGlowStrength, lightSeen } from '../src/runtime/light-glow';

const FOV = 35;
const HALF = 400;
const radiusAt = (radiiAway: number): number => HALF / (radiiAway * Math.tan((FOV * Math.PI) / 360));

describe('the strength of the glow of the light', () => {
  it('is full while the camera is within 215.03 radii of the light, the distance of the Earth from the Sun', () => {
    expect(GLOW_FULL_WITHIN_RADII).toBe(215.03);
    for (const away of [2, 50, 215.03]) expect(lightGlowStrength(radiusAt(away), HALF, FOV)).toBeCloseTo(1, 12);
  });

  it('falls with the distance to the power 0.8 beyond that, which is the irradiance to the power 0.4', () => {
    expect(GLOW_FALLOFF).toBe(0.8);
    expect(lightGlowStrength(radiusAt(10 * 215.03), HALF, FOV)).toBeCloseTo(10 ** -0.8, 12);
    expect(lightGlowStrength(radiusAt(30 * 215.03), HALF, FOV)).toBeCloseTo(30 ** -0.8, 12);
  });

  it('does not depend on the size of the panel or on the field of view for one distance', () => {
    const away = 5 * 215.03;
    const wide = 1200 / (away * Math.tan((60 * Math.PI) / 360));
    expect(lightGlowStrength(wide, 1200, 60)).toBeCloseTo(lightGlowStrength(radiusAt(away), HALF, FOV), 12);
  });
});

describe('the bright core that the glow draws over the disc of the light', () => {
  it('covers the whole disc while the disc is at most 16 px in radius, so that the dot and the sphere of the light are one bright disc', () => {
    for (const radius of [0, 5, 10.7, 16]) expect(lightGlowCore(radius)).toBe(1);
  });

  it('fades out up to a radius of 48 px, from where the map of the light is drawn alone', () => {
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
