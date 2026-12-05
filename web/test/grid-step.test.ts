import { describe, expect, it } from 'vitest';
import { LINE_SPACING_PX, LINES_ACROSS, planeStep } from '../src/runtime/grid';

describe('the step of the grid plane of a 3d camera', () => {
  it('keeps the step of 0.2 of the periodic orbit catalog at its first zoom, 3.44 wide in a panel 832 pixels wide', () => {
    expect(planeStep(3.438, 1, 832)).toBe(0.2);
  });

  it('puts 7 to 17.5 lines across every shown width, from 1e-3 to 1e10, in a panel of 1280 pixels', () => {
    for (let e = -3; e <= 10; e += 0.01) {
      const width = 10 ** e;
      const lines = width / planeStep(width, 1, 1280);
      expect(lines, String(width)).toBeGreaterThanOrEqual(0.7 * LINES_ACROSS * (1 - 1e-9));
      expect(lines, String(width)).toBeLessThanOrEqual(1.75 * LINES_ACROSS * (1 + 1e-9));
    }
  });

  it('puts about one line per LINE_SPACING_PX on a phone, and three lines at least in a narrow panel', () => {
    const phone = 390 / planeStep(390, 1, 390);
    expect(phone).toBeGreaterThanOrEqual((0.7 * 390) / LINE_SPACING_PX);
    expect(phone).toBeLessThanOrEqual((1.75 * 390) / LINE_SPACING_PX);
    expect(100 / planeStep(100, 1, 100)).toBeGreaterThanOrEqual(0.7 * 3);
  });

  it('counts the shown width in units of the plane, which a stretch of the axes divides', () => {
    expect(planeStep(30, 10, 800)).toBe(planeStep(3, 1, 800));
  });
});
