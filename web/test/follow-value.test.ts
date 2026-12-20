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

  it('passes a turn back smaller than the tolerance, and stops at one larger', () => {
    const ripple = [0, 1, 2, 1.95, 3, 4];
    expect(followValue(along(ripple), ripple.length, 1, 3.4, { tolerance: 0 })).toBe(2);
    expect(followValue(along(ripple), ripple.length, 1, 3.4, { tolerance: 0.1 })).toBe(4);
    expect(followValue(along([0, 100, 200, 199.5, 300]), 5, 1, 250)).toBe(4);
  });

  it('keeps a drag on its own side rather than past a turn back smaller than the tolerance on the other side', () => {
    const hump = [0, 1, 2, 2.2, 2.1, 1.5, 0.5];
    expect(followValue(along(hump), hump.length, 2, 1.4, { came: -1, tolerance: 0.5 })).toBe(1);
    expect(followValue(along(hump), hump.length, 4, 1.4, { came: 1, tolerance: 0.5 })).toBe(5);
    expect(followValue(along(hump), hump.length, 3, 1.4, { came: 1, tolerance: 0.5 })).toBe(1);
  });

  it('turns a drag back from a turning point to the end of the side it came from when only the other side reaches the value', () => {
    const peak = [0, 1, 2, 3, 4, 3, 2, 1, 0, -1];
    expect(followValue(along(peak), peak.length, 4, -0.4, { came: 1 })).toBe(0);
    expect(followValue(along(peak), peak.length, 4, -0.4, { came: -1 })).toBe(8);
  });

  it('keeps a drag on the side that moves toward the value when only the other side reaches it past a peak within the tolerance', () => {
    const near = [2, 3, 3.9, 4, 3, 2, 1, 0];
    expect(followValue(along(near), near.length, 2, 1.4, { tolerance: 0.5 })).toBe(0);
  });

  it('moves a drag from a turning point it did not come to on the side that lands nearer the value', () => {
    const gap = [2, 0.9, 3.07, 3.06, 2.93, 2.66];
    expect(followValue(along(gap), gap.length, 2, 3)).toBe(3);
  });

  it('leaves the start on a step, as of a key, where a click would stay', () => {
    const steep = [0, 1, 2, 2.45, 2.485, 2.52, 3];
    expect(followValue(along(steep), steep.length, 4, 2.4767, { jump: true })).toBe(4);
    expect(followValue(along(steep), steep.length, 4, 2.4767, { jump: true, step: true })).toBe(3);
    expect(followValue(along(steep), steep.length, 4, 2.51, { jump: true, step: true })).toBe(5);
  });

  it('records in the options the way a drag move went, also over more than half of a periodic sequence, and turns back that way', () => {
    const arc = [2, 3, 4, 5, 6, 4, 2, 0, 1];
    const drag = { periodic: true, came: 0 };
    expect(followValue(along(arc), arc.length, 8, 6, drag)).toBe(4);
    expect(drag.came).toBe(1);
    expect(followValue(along(arc), arc.length, 4, 1.4, drag)).toBe(8);
    expect(drag.came).toBe(-1);
  });

  it('clears the jump and the step of the options, and records no way for a jump', () => {
    const press = { jump: true, step: true, came: 0 };
    expect(followValue(along(HUMP), HUMP.length, 1, 3, press)).toBe(3);
    expect(press).toEqual({ jump: false, step: false, came: 0 });
  });

  it('keeps the start on a click within the tolerance of its value, as on a press of the line that marks it', () => {
    const peak = [0, 1, 2, 3, 2, 1, 0, 1, 2, 3, 4, 5];
    expect(followValue(along(peak), peak.length, 3, 3.04, { jump: true })).toBe(3);
    expect(followValue(along(peak), peak.length, 3, 3.2, { jump: true })).toBe(9);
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
