import { describe, expect, it } from 'vitest';
import {
  hitSelectionBox,
  moveSelection,
  rotateSelection,
  scaleSelection,
  selectionBox,
  selectionCorners,
  turnOfSelection,
  type SelectionBox,
} from '../src/runtime/selection';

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
  it('is the smallest upright box around the selected points, and is not given without a selected point', () => {
    expect(box(rectangle)).toEqual({ x: 30, y: 30, halfWidth: 20, halfHeight: 10, angle: 0 });
    expect(selectionBox([0, 0, ...rectangle, 900, 900], [1, 2, 3, 4])).toEqual(box(rectangle));
    expect(selectionBox([0, 0, 4, 2, 9, 9], [1])).toEqual({ x: 4, y: 2, halfWidth: 0, halfHeight: 0, angle: 0 });
    expect(selectionBox(rectangle, [])).toBeNull();
  });

  it('is the smallest box at a given angle, hence a turned rectangle has the box of its own sides', () => {
    const b = box(turned(rectangle, 30, 30, 0.7), 0.7);
    close([b.x, b.y, b.halfWidth, b.halfHeight, b.angle], [30, 30, 20, 10, 0.7]);
    const upright = box(turned(rectangle, 30, 30, Math.PI / 2));
    close([upright.x, upright.y, upright.halfWidth, upright.halfHeight], [30, 30, 10, 20]);
  });

  it('gives its corners in the order of the points of a rectangle, with half sides of at least a given length', () => {
    close(selectionCorners(box(rectangle)), rectangle);
    close(selectionCorners(box(turned(rectangle, 30, 30, 0.7), 0.7)), turned(rectangle, 30, 30, 0.7));
    close(selectionCorners(box([10, 30, 50, 30]), 10), [10, 20, 50, 20, 50, 40, 10, 40]);
    close(selectionCorners(box([30, 30]), 10), [20, 20, 40, 20, 40, 40, 20, 40]);
  });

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

  it('is hit in its own axes when it is turned', () => {
    const angle = 0.7;
    const b = box(turned(rectangle, 30, 30, angle), angle);
    const at = (x: number, y: number) => turned([x, y], 30, 30, angle) as [number, number];
    expect(hitSelectionBox(b, ...at(40, 35), REACH)).toEqual({ zone: 'inside' });
    expect(hitSelectionBox(b, ...at(52, 42), REACH)).toEqual({ zone: 'corner', corner: 2 });
    expect(hitSelectionBox(b, ...at(62, 52), REACH)).toEqual({ zone: 'rotation', corner: 2 });
    expect(hitSelectionBox(b, ...at(30, 60), REACH)).toBeNull();
    expect(hitSelectionBox(box(turned(rectangle, 30, 30, angle)), ...at(30, 60), REACH)).not.toBeNull();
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

  it('takes the angle of a rotation from the turn of the pointer about its center', () => {
    const b = box(rectangle);
    expect(turnOfSelection(b, 60, 30, 30, 60)).toBeCloseTo(Math.PI / 2, 12);
    expect(turnOfSelection(b, 60, 30, 30, 0)).toBeCloseTo(-Math.PI / 2, 12);
    expect(turnOfSelection(b, 29, 31, 29, 29)).toBeCloseTo(Math.PI / 2, 12);
    expect(turnOfSelection(b, 30, 30, 50, 50)).toBe(0);
    const from: [number, number] = [55, 45];
    const to: [number, number] = [20, 70];
    const angle = turnOfSelection(b, ...from, ...to);
    const [x, y] = rotateSelection(from, [0], b, angle);
    expect(Math.atan2(y! - 30, x! - 30)).toBeCloseTo(Math.atan2(to[1] - 30, to[0] - 30), 12);
  });

  it('scales the selected points so that the dragged corner follows the pointer and the opposite corner stays', () => {
    const b = box(rectangle);
    close(scaleSelection(rectangle, all(rectangle), b, 2, 20, 5), [10, 20, 70, 20, 70, 45, 10, 45]);
    close(scaleSelection(rectangle, all(rectangle), b, 0, 20, 5), [30, 25, 50, 25, 50, 40, 30, 40]);
    const inner = [...rectangle, 30, 30, 0, 0];
    close(scaleSelection(inner, [0, 1, 2, 3, 4], b, 1, 40, -10), [10, 10, 90, 10, 90, 40, 10, 40, 50, 25, 0, 0]);
    close(scaleSelection(rectangle, all(rectangle), b, 2, -60, 0), [10, 20, -10, 20, -10, 40, 10, 40]);
  });

  it('scales by one factor along both sides when the proportions are kept, by the move of the pointer along the diagonal', () => {
    const b = box(rectangle);
    close(scaleSelection(rectangle, all(rectangle), b, 2, 40, 20, true), [10, 20, 90, 20, 90, 60, 10, 60]);
    close(scaleSelection(rectangle, all(rectangle), b, 2, -10, 20, true), rectangle);
    close(scaleSelection(rectangle, all(rectangle), b, 0, 20, 10, true), [30, 30, 50, 30, 50, 40, 30, 40]);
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
