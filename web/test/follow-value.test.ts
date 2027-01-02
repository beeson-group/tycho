import { describe, expect, it } from 'vitest';
import { followValue, stepStop } from '../src/runtime/readouts';

const along = (values: number[]) => (i: number) => values[i]!;
const HUMP = [0, 1, 2, 3, 4, 3, 2, 1, 0];

describe('followValue', () => {
  it('follows a drag along the stretch it is on, in both directions, and not to the other place with the same value', () => {
    expect(followValue(along(HUMP), HUMP.length, 2, 3)).toBe(3);
    expect(followValue(along(HUMP), HUMP.length, 2, 1)).toBe(1);
    expect(followValue(along(HUMP), HUMP.length, 6, 3)).toBe(5);
    expect(followValue(along(HUMP), HUMP.length, 6, 1)).toBe(7);
  });

  it('lands on the index nearest the value where the value is crossed between two indices', () => {
    expect(followValue(along(HUMP), HUMP.length, 0, 2.4)).toBe(2);
    expect(followValue(along(HUMP), HUMP.length, 0, 2.6)).toBe(3);
  });

  it('stops a drag at a turning point when the value lies beyond it', () => {
    expect(followValue(along(HUMP), HUMP.length, 2, 5)).toBe(4);
    expect(followValue(along(HUMP), HUMP.length, 6, 5)).toBe(4);
    expect(followValue(along([0, 1, 2, 1, 0, 1, 2, 3, 4]), 9, 1, 3.5)).toBe(2);
  });

  it('turns a drag back the way it came from a turning point', () => {
    expect(followValue(along(HUMP), HUMP.length, 4, 2, { came: 1 })).toBe(2);
    expect(followValue(along(HUMP), HUMP.length, 4, 2, { came: -1 })).toBe(6);
  });

  it('jumps on a click to the nearest index at which the value is crossed, past a turning point', () => {
    const values = [0, 1, 2, 1, 0, 1, 2, 3, 4];
    expect(followValue(along(values), values.length, 1, 3.6, { jump: true })).toBe(8);
    expect(followValue(along(values), values.length, 1, 1.4, { jump: true })).toBe(1);
    expect(followValue(along(values), values.length, 5, 1.4, { jump: true })).toBe(5);
    expect(followValue(along(HUMP), HUMP.length, 1, 9, { jump: true })).toBe(4);
  });

  it('wraps around the ends of a periodic sequence', () => {
    const loop = [0, 1, 2, 3, 4, 3, 2, 1];
    expect(followValue(along(loop), loop.length, 7, 0.4, { periodic: true })).toBe(0);
    expect(followValue(along(loop), loop.length, 7, 0.4)).toBe(7);
    expect(followValue(along(loop), loop.length, 1, 1.4, { periodic: true, jump: true })).toBe(1);
    expect(followValue(along(loop), loop.length, 0, 3.6, { periodic: true, jump: true })).toBe(4);
  });

  it('records in the options the way a drag move went, also over more than half of a periodic sequence, and turns back that way', () => {
    const arc = [2, 3, 4, 5, 6, 4, 2, 0, 1];
    const drag = { periodic: true, came: 0 };
    expect(followValue(along(arc), arc.length, 8, 6, drag)).toBe(4);
    expect(drag.came).toBe(1);
    expect(followValue(along(arc), arc.length, 4, 1.4, drag)).toBe(8);
    expect(drag.came).toBe(-1);
  });

  it('stays where the value is already reached, and does not pass a value that is not finite', () => {
    expect(followValue(along(HUMP), HUMP.length, 3, 3)).toBe(3);
    expect(followValue(along([0, 1, NaN, 3]), 4, 1, 3)).toBe(1);
    expect(followValue(along([0, 1, NaN, 3]), 4, 1, 3, { jump: true })).toBe(3);
  });
});

describe('stepStop', () => {
  it('steps to the stops strictly beyond the value, and not past the first and the last', () => {
    const stops = [1, 2, 3];
    expect(stepStop(stops, 2.1, -1)).toBe(2);
    expect(stepStop(stops, 2.1, 1)).toBe(3);
    expect(stepStop(stops, 0.5, 1)).toBe(1);
    expect(stepStop(stops, 3.5, -1)).toBe(3);
    expect(stepStop(stops, 2, 10)).toBe(3);
    expect(stepStop(stops, 2, -Infinity)).toBe(1);
    expect(stepStop(stops, 0.5, -1)).toBeUndefined();
    expect(stepStop(stops, 3, 1)).toBeUndefined();
  });
});
