import { describe, expect, it } from 'vitest';
import { hitSelectionBox, moveSelection, rotateSelection, scaleSelection, selectionBox, type SelectionBox } from '../src/runtime/selection';

const REACH = { corner: 8, rotation: 24, leastHalfSide: 10 };
const rectangle = [10, 20, 50, 20, 50, 40, 10, 40];
const all = (points: ArrayLike<number>): number[] => Array.from({ length: points.length / 2 }, (_, i) => i);
const turned = (points: number[], cx: number, cy: number, angle: number): number[] =>
  points.map((_, i) => {
    const x = points[i - (i % 2)]! - cx;
    const y = points[i - (i % 2) + 1]! - cy;
    return i % 2 === 0 ? cx + x * Math.cos(angle) - y * Math.sin(angle) : cy + x * Math.sin(angle) + y * Math.cos(angle);
  });
const close = (found: ArrayLike<number>, expected: number[], digits = 9): void => {
  expect(found.length).toBe(expected.length);
  expected.forEach((v, i) => expect(found[i], `number ${i}`).toBeCloseTo(v, digits));
};
const box = (points: number[], angle = 0): SelectionBox => selectionBox(points, all(points), angle)!;

describe('the selection box', () => {
  it('is hit on a corner, else inside it, and else in the rotation zone, which is outside it and within reach of a corner', () => {
    const b = box(rectangle);
    expect(hitSelectionBox(b, 30, 30, REACH)).toEqual({ zone: 'inside' });
    expect(hitSelectionBox(b, 11, 39, REACH)).toEqual({ zone: 'corner', corner: 3 });
    expect(hitSelectionBox(b, 30, 21, REACH)).toEqual({ zone: 'inside' });
    const outside: [number, number][] = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ];
    outside.forEach(([sx, sy], corner) => {
      const [x, y] = [30 + 20 * sx, 30 + 10 * sy];
      expect(hitSelectionBox(b, x + 3 * sx, y + 3 * sy, REACH), `corner ${corner}`).toEqual({ zone: 'corner', corner });
      expect(hitSelectionBox(b, x + 12 * sx, y + 12 * sy, REACH), `rotation ${corner}`).toEqual({ zone: 'rotation', corner });
      expect(hitSelectionBox(b, x + 12 * sx, y, REACH), `beside ${corner}`).toEqual({ zone: 'rotation', corner });
      expect(hitSelectionBox(b, x + 20 * sx, y + 20 * sy, REACH), `far ${corner}`).toBeNull();
      expect(hitSelectionBox(b, x - 12 * sx, y - 5 * sy, REACH), `within ${corner}`).toEqual({ zone: 'inside' });
    });
    expect(hitSelectionBox(b, 30, 60, REACH)).toBeNull();
    expect(hitSelectionBox(b, 30, 0, REACH)).toBeNull();
  });

  it('moves the selected points alone, into a new array', () => {
    const points = [0, 0, ...rectangle];
    const moved = moveSelection(points, [1, 3], 5, -7);
    expect(moved).toBeInstanceOf(Float64Array);
    expect([...moved]).toEqual([0, 0, 15, 13, 50, 20, 55, 33, 10, 40]);
    expect(points).toEqual([0, 0, ...rectangle]);
  });

  it('rotates the selected points about its center, after which the box at the new angle has the same sides', () => {
    const b = box(rectangle);
    const quarter = rotateSelection(rectangle, all(rectangle), b, Math.PI / 2);
    close(quarter, [40, 10, 40, 50, 20, 50, 20, 10]);
    const some = rotateSelection([...rectangle, 7, 7], all(rectangle), b, 0.4);
    close(some.slice(0, 8), turned(rectangle, 30, 30, 0.4));
    expect([...some.slice(8)]).toEqual([7, 7]);
    const after = selectionBox(some, all(rectangle), b.angle + 0.4)!;
    close([after.x, after.y, after.halfWidth, after.halfHeight], [30, 30, 20, 10]);
  });

  it('scales the selected points so that the dragged corner follows the pointer and the opposite corner stays', () => {
    const b = box(rectangle);
    close(scaleSelection(rectangle, all(rectangle), b, 2, 20, 5), [10, 20, 70, 20, 70, 45, 10, 45]);
    close(scaleSelection(rectangle, all(rectangle), b, 0, 20, 5), [30, 25, 50, 25, 50, 40, 30, 40]);
    const inner = [...rectangle, 30, 30, 0, 0];
    close(scaleSelection(inner, [0, 1, 2, 3, 4], b, 1, 40, -10), [10, 10, 90, 10, 90, 40, 10, 40, 50, 25, 0, 0]);
    close(scaleSelection(rectangle, all(rectangle), b, 2, -60, 0), [10, 20, -10, 20, -10, 40, 10, 40]);
  });

  it('scales a turned box along its own sides', () => {
    const angle = 0.7;
    const points = turned(rectangle, 30, 30, angle);
    const b = box(points, angle);
    const [dx, dy] = turned([20, 5], 0, 0, angle);
    close(scaleSelection(points, all(points), b, 2, dx!, dy!), turned([10, 20, 70, 20, 70, 45, 10, 45], 30, 30, angle));
  });

  it('is hit as a box of the least size when its points are on one line, and is then scaled along this line alone', () => {
    const line = [10, 30, 30, 30, 50, 30];
    const b = box(line);
    expect(b).toEqual({ x: 30, y: 30, halfWidth: 20, halfHeight: 0, angle: 0 });
    expect(hitSelectionBox(b, 30, 36, REACH)).toEqual({ zone: 'inside' });
    expect(hitSelectionBox(b, 30, 56, REACH)).toBeNull();
    expect(hitSelectionBox(b, 51, 41, REACH)).toEqual({ zone: 'corner', corner: 2 });
    expect(hitSelectionBox(b, 60, 50, REACH)).toEqual({ zone: 'rotation', corner: 2 });
    close(scaleSelection(line, all(line), b, 2, 20, 15), [10, 30, 40, 30, 70, 30]);
    close(scaleSelection(line, all(line), b, 2, 20, 15, true), [10, 30, 40, 30, 70, 30]);
    close(rotateSelection(line, all(line), b, Math.PI / 2), [30, 10, 30, 30, 30, 50]);
    const nearlyFlat = [10, 30, 30, 30 + 1e-13, 50, 30];
    close(scaleSelection(nearlyFlat, all(nearlyFlat), box(nearlyFlat), 2, 20, 15), [10, 30, 40, 30, 70, 30]);
    const upright = [30, 10, 30, 50];
    close(scaleSelection(upright, [0, 1], box(upright), 2, 15, 20), [30, 10, 30, 70]);
  });

  it('contains one point, which is moved, and which a rotation and a scaling leave in its place', () => {
    const b = box([30, 30]);
    expect(hitSelectionBox(b, 34, 27, REACH)).toEqual({ zone: 'inside' });
    expect(hitSelectionBox(b, 41, 41, REACH)).toEqual({ zone: 'corner', corner: 2 });
    expect([...scaleSelection([30, 30], [0], b, 2, 20, 15)]).toEqual([30, 30]);
    expect([...scaleSelection([30, 30], [0], b, 2, 20, 15, true)]).toEqual([30, 30]);
    expect([...rotateSelection([30, 30], [0], b, 1)]).toEqual([30, 30]);
    expect([...moveSelection([30, 30], [0], 1, 2)]).toEqual([31, 32]);
  });
});
