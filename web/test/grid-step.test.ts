import { describe, expect, it } from 'vitest';
import { LINE_SPACING_PX, LINES_ACROSS, planeSteps } from '../src/runtime/grid';

const full = (width: number, scale: number, px: number) => {
  const { fine, coarse, fineOpacity } = planeSteps(width, scale, px);
  return fineOpacity > 0.5 ? fine : coarse;
};

const opacityOfLine = (place: number, width: number) => {
  const { fine, coarse, fineOpacity } = planeSteps(width, 1, 1280);
  const on = (step: number) => Math.abs(place / step - Math.round(place / step)) < 1e-6;
  return on(coarse) ? 1 : on(fine) ? fineOpacity : 0;
};

describe('the steps of the grid plane of a 3d camera', () => {
  it('keeps the step of 0.2 of the periodic orbit catalog at its first zoom, 3.44 wide in a panel 832 pixels wide', () => {
    expect(planeSteps(3.438, 1, 832)).toEqual({ fine: 0.2, coarse: 1, fineOpacity: 1 });
  });

  it('puts 5 to 32 lines across every shown width, from 1e-3 to 1e10, in a panel of 1280 pixels', () => {
    for (let e = -3; e <= 10; e += 0.01) {
      const width = 10 ** e;
      const lines = width / full(width, 1, 1280);
      expect(lines, String(width)).toBeGreaterThanOrEqual(0.5 * LINES_ACROSS);
      expect(lines, String(width)).toBeLessThanOrEqual(3.2 * LINES_ACROSS);
    }
  });

  it('fades each line in or out during a zoom, by at most 0.05 for a change of the width of 1%, and never both ways', () => {
    for (const place of [1, 2, 3, 4, 5, 6, 10, 15, 20, 30, 50, 100, 200, 500, 1000]) {
      let before = opacityOfLine(place, 0.1);
      for (let width = 0.1; width < 1e6; width *= 1.01) {
        const now = opacityOfLine(place, width);
        expect(before - now, `line ${place} at the width ${width}`).toBeLessThanOrEqual(0.05);
        expect(now, `line ${place} at the width ${width}`).toBeLessThanOrEqual(before);
        before = now;
      }
      expect(before).toBe(0);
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
