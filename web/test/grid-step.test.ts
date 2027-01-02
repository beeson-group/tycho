import { describe, expect, it } from 'vitest';
import { LINE_SPACING_PX, LINES_ACROSS, planeSteps } from '../src/runtime/grid';

const full = (width: number, scale: number, px: number) => {
  const { fine, coarse, fineOpacity } = planeSteps(width, scale, px);
  return fineOpacity > 0.5 ? fine : coarse;
};

describe('the steps of the grid plane of a 3d camera', () => {
  it('puts 5 to 32 lines across every shown width, from 1e-3 to 1e10, in a panel of 1280 pixels', () => {
    for (let e = -3; e <= 10; e += 0.01) {
      const width = 10 ** e;
      const lines = width / full(width, 1, 1280);
      expect(lines, String(width)).toBeGreaterThanOrEqual(0.5 * LINES_ACROSS);
      expect(lines, String(width)).toBeLessThanOrEqual(3.2 * LINES_ACROSS);
    }
  });

  it('puts about one line per LINE_SPACING_PX on a phone, and at least one in a narrow panel', () => {
    const phone = 390 / full(390, 1, 390);
    expect(phone).toBeGreaterThanOrEqual((0.5 * 390) / LINE_SPACING_PX);
    expect(phone).toBeLessThanOrEqual((3.2 * 390) / LINE_SPACING_PX);
    expect(100 / full(100, 1, 100)).toBeGreaterThanOrEqual(0.5 * 3);
  });

  it('counts the shown width in units of the plane, which a stretch of the axes divides', () => {
    expect(planeSteps(30, 10, 800)).toEqual(planeSteps(3, 1, 800));
  });
});
