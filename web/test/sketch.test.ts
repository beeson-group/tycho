// Tests the fit of a sketch and its closing rule under Node. Both are pure functions of points on the screen, in px.
import { describe, expect, it } from 'vitest';
import {
  beziers,
  closingRadius,
  closure,
  deviation,
  ends,
  fewest,
  fitSpline,
  fitStroke,
  knots,
  MAX_CONTROL_POINTS,
  samplePoints,
  thin,
  TOLERANCE,
} from '../src/runtime/sketch';

/** A generator of numbers in [-0.5, 0.5) that gives the same sequence at every run. */
function noise(seed: number): () => number {
  let r = seed;
  return () => {
    r = (r * 16807) % 2147483647;
    return r / 2147483647 - 0.5;
  };
}

/** `count` points of the arc of a circle from the angle `a0` to `a1` in rad, as flat x, y pairs, each moved by up to `wobble` px. */
function arc(cx: number, cy: number, radius: number, a0: number, a1: number, count: number, wobble = 0, seed = 7): number[] {
  const rnd = noise(seed);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const a = a0 + ((a1 - a0) * i) / (count - 1);
    out.push(cx + radius * Math.cos(a) + 2 * wobble * rnd(), cy + radius * Math.sin(a) + 2 * wobble * rnd());
  }
  return out;
}

const point = (flat: ArrayLike<number>, i: number): [number, number] => [flat[2 * i]!, flat[2 * i + 1]!];
const distance = (a: [number, number], b: [number, number]): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** The cubic Bézier segments of a spline, each as its four points. */
function segments(points: ArrayLike<number>, closed: boolean): [number, number][][] {
  const b = beziers(points, closed);
  const out: [number, number][][] = [];
  for (let k = 0; 6 * k + 7 < b.length; k++) out.push([0, 1, 2, 3].map((j) => point(b, 3 * k + j)));
  return out;
}

describe('the knots of a sketch', () => {
  it('are clamped at both ends of an open spline, and uniform between', () => {
    expect([...knots(4, false)]).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
    expect([...knots(6, false)]).toEqual([0, 0, 0, 0, 1, 2, 3, 3, 3, 3]);
  });
  it('are uniform for a closed spline, which repeats its first three control points at its end', () => {
    // five control points become eight, and a cubic spline of eight control points has twelve knots
    expect([...knots(5, true)]).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });
});

describe('the fit of a spline with a given number of control points', () => {
  it('puts the control points of a straight stroke on its line, evenly spaced, with the ends at the ends of the stroke', () => {
    const fit = fitSpline([10, 20, 40, 60, 70, 100, 100, 140], false, 4);
    expect(fit.error).toBeLessThan(0.05);
    for (let i = 0; i < 4; i++) {
      expect(fit.points[2 * i]).toBeCloseTo(10 + 30 * i, 1);
      expect(fit.points[2 * i + 1]).toBeCloseTo(20 + 40 * i, 1);
    }
  });
  it('gives each sample a chord-length parameter, i.e. its length along the stroke over the whole length, scaled to the domain', () => {
    const fit = fitSpline([0, 0, 30, 0, 30, 40, 30, 100], false, 6);
    // the lengths along the stroke are 0, 30, 70, and 130 px, and the domain of six control points is [0, 3]
    expect([...fit.params].map((u) => +u.toFixed(6))).toEqual([0, +((30 / 130) * 3).toFixed(6), +((70 / 130) * 3).toFixed(6), 3]);
  });
  it('counts the closing chord in the length of a closed stroke, whose domain starts at the degree', () => {
    const fit = fitSpline([0, 0, 100, 0, 100, 100, 0, 100], true, 4);
    expect([...fit.params].map((u) => +u.toFixed(6))).toEqual([3, 4, 5, 6]);
  });
  it('fits a line to two samples and a closed spline to three, although they are fewer than the control points', () => {
    const line = fitSpline([0, 0, 90, 0], false, 4);
    expect([...line.points].map((v) => +v.toFixed(2))).toEqual([0, 0, 30, 0, 60, 0, 90, 0]);
    const loop = fitSpline([0, 0, 60, 0, 30, 50], true, 4);
    expect(loop.points.every((v) => Number.isFinite(v))).toBe(true);
    expect(loop.error).toBeLessThan(TOLERANCE);
  });
});

describe('the search for the fewest control points', () => {
  /** The number that the search returns for a test that passes from `threshold` on, and how many numbers the search tested. */
  const search = (from: number, most: number, threshold: number): [number, number] => {
    let tests = 0;
    const found = fewest(from, most, (n) => {
      tests++;
      return n >= threshold;
    });
    return [found, tests];
  };
  it('finds the first number that passes, from 4 to 128, with 14 tests at most', () => {
    let worst = 0;
    for (let threshold = 4; threshold <= 128; threshold++) {
      const [found, tests] = search(4, 128, threshold);
      expect(found).toBe(threshold);
      worst = Math.max(worst, tests);
    }
    expect(worst).toBeLessThanOrEqual(14);
    // a number that passes with one test is found with one test, and the next number with two
    expect(search(4, 128, 1)).toEqual([4, 1]);
    expect(search(4, 128, 5)).toEqual([5, 2]);
  });
  it('returns the largest number when no number passes, after 8 tests from 4 to 128', () => {
    expect(search(4, 128, 129)).toEqual([128, 8]);
    expect(search(4, 4, 9)).toEqual([4, 1]);
    expect(search(4, 37, 99)[0]).toBe(37);
  });
  it('starts at a given number, and does not look below it', () => {
    expect(search(20, 128, 5)).toEqual([20, 1]);
    expect(search(20, 128, 21)).toEqual([21, 2]);
    expect(search(20, 128, 26)[0]).toBe(26);
  });
});

describe('the fit of a stroke', () => {
  it('has the number of control points of a search that adds one at a time, for strokes whose error falls with the number', () => {
    const strokes: [number[], boolean][] = [
      [arc(300, 300, 180, 0.2, 5.2, 400, 1.2), false],
      [arc(300, 300, 150, 0, 2 * Math.PI * (1 - 1 / 300), 300, 1.2), true],
      [Array.from({ length: 600 }, (_, i) => [i, 40 * Math.sin(i / 9)]).flat(), false],
    ];
    for (const [stroke, closed] of strokes) {
      let count = 4;
      while (fitSpline(stroke, closed, count).error > TOLERANCE) count++;
      const fit = fitStroke(stroke, closed);
      expect(fit.points.length / 2).toBe(count);
      expect([...fit.points]).toEqual([...fitSpline(stroke, closed, count).points]);
    }
  });
  it('adds control points until a wobbly open stroke is within the tolerance, with far fewer of them than samples', () => {
    const stroke = arc(300, 300, 180, 0.2, 5.2, 400, 1.2);
    const fit = fitStroke(stroke, false);
    const count = fit.points.length / 2;
    expect(fit.error).toBeLessThanOrEqual(TOLERANCE);
    expect(count).toBeGreaterThan(4);
    expect(count).toBeLessThan(16);
    expect(fitSpline(stroke, false, count - 1).error).toBeGreaterThan(TOLERANCE);
    expect(distance(point(fit.points, 0), point(stroke, 0))).toBeLessThan(0.2);
    expect(distance(point(fit.points, count - 1), point(stroke, 399))).toBeLessThan(0.2);
  });
  it('fits a closed spline to a wobbly loop', () => {
    const stroke = arc(300, 300, 150, 0, 2 * Math.PI * (1 - 1 / 300), 300, 1.2);
    const fit = fitStroke(stroke, true);
    expect(fit.error).toBeLessThanOrEqual(TOLERANCE);
    expect(fit.points.length / 2).toBeLessThan(14);
  });
  it('starts the search at a given number of control points, e.g. the number of the last fit of a stroke that grows', () => {
    const stroke = arc(300, 300, 180, 0.2, 5.2, 400, 1.2);
    const cold = fitStroke(stroke, false);
    const count = cold.points.length / 2;
    expect([...fitStroke(stroke, false, count).points]).toEqual([...cold.points]);
    expect(fitStroke(stroke, false, count + 3).points.length / 2).toBe(count + 3);
  });
  it('stops at the largest number of control points, which is 128, and returns the error that is left', () => {
    const rnd = noise(3);
    const stroke: number[] = [];
    for (let i = 0; i < 600; i++) stroke.push(400 * rnd(), 400 * rnd());
    const fit = fitStroke(stroke, false);
    expect(MAX_CONTROL_POINTS).toBe(128);
    expect(fit.points.length / 2).toBe(MAX_CONTROL_POINTS);
    expect(fit.error).toBeGreaterThan(TOLERANCE);
  });
  it('fits a long stroke of many turns with more than 64 control points, within the tolerance', () => {
    // a wave of 25 periods over 4000 px, which a spline of 64 control points does not follow
    const stroke = Array.from({ length: 2000 }, (_, i) => [2 * i, 30 * Math.sin((2 * Math.PI * i) / 80)]).flat();
    expect(fitSpline(stroke, false, 64).error).toBeGreaterThan(TOLERANCE);
    const fit = fitStroke(stroke, false);
    expect(fit.points.length / 2).toBe(79);
    expect(fit.error).toBeLessThanOrEqual(TOLERANCE);
    expect(fitSpline(stroke, false, fit.points.length / 2 - 1).error).toBeGreaterThan(TOLERANCE);
  });
  it('uses four control points at least, and half as many as the samples of a short stroke at most', () => {
    expect(fitStroke([0, 0, 9, 3, 20, 3, 31, 12, 40, 30, 43, 55], false).points.length / 2).toBe(4);
    expect(fitStroke(arc(100, 100, 40, 0, 6, 14, 3), false).points.length / 2).toBeLessThanOrEqual(7);
  });
});

describe('the curve of a sketch', () => {
  const stroke = arc(300, 300, 180, 0.2, 5.2, 400, 1.2);
  const open = fitStroke(stroke, false);
  const loop = fitStroke(arc(300, 300, 150, 0, 2 * Math.PI * (1 - 1 / 300), 300, 1.2), true);

  it('has one cubic Bézier segment per knot span, and an open one runs from its first to its last control point', () => {
    const n = open.points.length / 2;
    const segs = segments(open.points, false);
    expect(segs).toHaveLength(n - 3);
    expect(distance(segs[0]![0]!, point(open.points, 0))).toBeLessThan(1e-9);
    expect(distance(segs[n - 4]![3]!, point(open.points, n - 1))).toBeLessThan(1e-9);
    expect(segments(loop.points, true)).toHaveLength(loop.points.length / 2);
  });
  it.each([
    ['an open', open.points, false],
    ['a closed', loop.points, true],
  ] as const)('has a continuous tangent and a continuous curvature at every knot of %s sketch', (_name, points, closed) => {
    const segs = segments(points, closed);
    const joints = closed ? segs.length : segs.length - 1;
    for (let k = 0; k < joints; k++) {
      const a = segs[k]!;
      const b = segs[(k + 1) % segs.length]!;
      for (const e of [0, 1] as const) {
        expect(a[3]![e]).toBeCloseTo(b[0]![e], 9);
        // every span has the length 1, hence the first and the second differences of the Bézier points are equal across a knot
        expect(a[3]![e] - a[2]![e]).toBeCloseTo(b[1]![e] - b[0]![e], 9);
        expect(a[3]![e] - 2 * a[2]![e] + a[1]![e]).toBeCloseTo(b[2]![e] - 2 * b[1]![e] + b[0]![e], 9);
      }
    }
  });
  it('changes over four spans at most when one control point is moved', () => {
    const moved = Float64Array.from(open.points);
    moved[2 * 5]! += 40;
    moved[2 * 5 + 1]! -= 25;
    const before = segments(open.points, false);
    const after = segments(moved, false);
    const changed = before.filter((s, k) => s.some((p, j) => distance(p, after[k]![j]!) > 1e-12)).length;
    expect(changed).toBeGreaterThan(0);
    expect(changed).toBeLessThanOrEqual(4);
  });
  it('is sampled at points that lie on it, from its start to its end', () => {
    const n = open.points.length / 2;
    const pts = samplePoints(open.points, false, 8);
    expect(pts.length / 2).toBe(8 * (n - 3) + 1);
    expect(distance(point(pts, 0), point(open.points, 0))).toBeLessThan(1e-9);
    expect(distance(point(pts, pts.length / 2 - 1), point(open.points, n - 1))).toBeLessThan(1e-9);
    // the sample in the middle of the first span is the point of its Bézier segment at one half
    const s = segments(open.points, false)[0]!;
    const mid = [0, 1].map((e) => (s[0]![e]! + 3 * s[1]![e]! + 3 * s[2]![e]! + s[3]![e]!) / 8) as [number, number];
    expect(distance(point(pts, 4), mid)).toBeLessThan(1e-9);
    // a closed spline is sampled once around, and its start is not repeated at the end
    expect(samplePoints(loop.points, true, 8).length / 2).toBe(8 * (loop.points.length / 2));
  });
  it('is as far from its stroke as the fit says, and further once a control point is moved', () => {
    expect(deviation(open.points, false, stroke, open.params)).toBeCloseTo(open.error, 12);
    const moved = Float64Array.from(open.points);
    moved[2 * 5]! += 40;
    expect(deviation(moved, false, stroke, open.params)).toBeGreaterThan(10);
  });
});

describe('the closing rule', () => {
  it('has a radius of 8 % of the length of the stroke, and of 16 px at least', () => {
    expect(closingRadius(100)).toBe(16);
    expect(closingRadius(200)).toBe(16);
    expect(closingRadius(1000)).toBe(80);
  });
  it('measures how far the end of a stroke is from its start, next to its closing radius', () => {
    // three sides of a rectangle, 1000 px long, whose ends are 200 px apart
    expect(ends([0, 0, 400, 0, 400, 200, 0, 200])).toEqual({ gap: 200, radius: 80 });
    expect(ends([0, 0, 30, 40])).toEqual({ gap: 50, radius: 16 });
  });
  it('cuts both tails where the last quarter of a stroke crosses its first quarter', () => {
    // the stroke runs right along y = 0, up, back to the left, and then down across its first segment at (50, 0)
    const cut = closure([0, 0, 100, 0, 200, 0, 300, 0, 300, 300, 50, 300, 50, -50])!;
    expect(cut.how).toBe('crossing');
    expect([...cut.samples]).toEqual([50, 0, 100, 0, 200, 0, 300, 0, 300, 300, 50, 300]);
    // the gap is the one of the whole stroke, which is 1200 px long and ends at (50, -50)
    expect(cut.gap).toBeCloseTo(Math.hypot(50, 50), 12);
    expect(cut.radius).toBeCloseTo(96, 12);
  });
  it('cuts a loop that is drawn past its start and across it, at a point on its start', () => {
    // a circle of radius 150 px that is drawn half a radian past its start, where it moves from the inside to the outside of the circle
    const count = 260;
    const stroke: number[] = [];
    for (let i = 0; i < count; i++) {
      const a = ((2 * Math.PI + 0.5) * i) / (count - 1);
      const r = a < 2 * Math.PI - 0.5 ? 150 : a < 2 * Math.PI ? 150 - 30 * (a - 2 * Math.PI + 0.5) : 135 + 60 * (a - 2 * Math.PI);
      stroke.push(300 + r * Math.cos(a), 300 + r * Math.sin(a));
    }
    const cut = closure(stroke)!;
    expect(cut.how).toBe('crossing');
    // the stroke is at the radius 150 again a quarter of a radian past its start
    expect(distance(point(cut.samples, 0), [300 + 150 * Math.cos(0.25), 300 + 150 * Math.sin(0.25)])).toBeLessThan(1);
    const kept = cut.samples.length / 2;
    expect(kept).toBeLessThan(count - 15);
    expect(kept).toBeGreaterThan(count - 30);
    expect(distance(point(cut.samples, kept - 1), point(cut.samples, 0))).toBeLessThan(5);
  });
  it('cuts at the first crossing along the last quarter when the tails cross more than once', () => {
    // the end of the stroke comes down in a zigzag across y = 0, at x = 53.3, 80, 120, and 160
    const cut = closure([0, 0, 100, 0, 200, 0, 300, 0, 300, 300, 0, 300, 20, 100, 60, -20, 100, 20, 140, -20, 180, 20])!;
    expect(cut.how).toBe('crossing');
    expect(point(cut.samples, 0)[0]).toBeCloseTo(20 + (40 * 100) / 120, 9);
    expect(point(cut.samples, 0)[1]).toBeCloseTo(0, 9);
    expect([...cut.samples.slice(2)]).toEqual([100, 0, 200, 0, 300, 0, 300, 300, 0, 300, 20, 100]);
  });
  it('closes a stroke that ends within the closing radius of its start, without a cut when its end is nearest to the start', () => {
    // the length is about 941 px, hence the radius is about 75 px, and the ends are about 64 px apart
    const big = arc(500, 500, 160, 0, 2 * Math.PI - 0.4, 200);
    const c = closure(big)!;
    expect(c.how).toBe('gap');
    expect([...c.samples]).toEqual(big);
    expect({ gap: c.gap, radius: c.radius }).toEqual(ends(big));
    expect(c.gap).toBeCloseTo(320 * Math.sin(0.2), 9);
    // the ends are about 95 px apart
    expect(closure(arc(500, 500, 160, 0, 2 * Math.PI - 0.6, 200))).toBeNull();
    // a stroke of about 100 px has the radius of 16 px, and its ends are about 14 px and 17 px apart
    expect(closure(arc(100, 100, 18, 0, 2 * Math.PI - 0.8, 60))!.how).toBe('gap');
    expect(closure(arc(100, 100, 18, 0, 2 * Math.PI - 1.0, 60))).toBeNull();
  });
  /** A loop of radius 150 px that winds inward by 2 px per turn, as `turns` turns in samples of 1.2 degrees. */
  const inward = (turns: number): number[] => {
    const out: number[] = [];
    for (let i = 0; i <= Math.round(300 * turns); i++) {
      const r = 150 - (2 * i) / 300;
      out.push(300 + r * Math.cos((2 * Math.PI * i) / 300), 300 + r * Math.sin((2 * Math.PI * i) / 300));
    }
    return out;
  };
  it('cuts the tail of a stroke that runs on beside its start, after the sample of its last quarter that is nearest to the start', () => {
    // the stroke is drawn 6 % past its start and does not cross it, and it is at its nearest to the start after one turn, 2 px inside
    const over = inward(1.06);
    const c = closure(over)!;
    expect(c.how).toBe('gap');
    expect([...c.samples]).toEqual(inward(1));
    expect(c.gap).toBeCloseTo(2, 9);
    // the stroke is closed by its end, which is within the closing radius of its whole length
    expect(c.radius).toBe(ends(over).radius);
    expect(ends(over).gap).toBeGreaterThan(50);
    expect(ends(over).gap).toBeLessThan(c.radius);
    // the fit of a loop is hence the same with and without the piece that is drawn twice
    const fit = fitStroke(c.samples, true);
    expect([...fit.points]).toEqual([...fitStroke(closure(inward(1))!.samples, true).points]);
    expect(fit.points.length / 2).toBeLessThan(fitStroke(over, true).points.length / 4);
  });
  it('leaves a stroke open whose end is outside of the closing radius, also when its last quarter passes near its start', () => {
    // the stroke passes 2 px from its start after one turn, and ends a fifth of a turn later, about 175 px from its start
    const far = inward(1.2);
    expect(ends(far).gap).toBeGreaterThan(ends(far).radius);
    expect(closure(far)).toBeNull();
  });
  it('leaves a stroke open whose ends are far apart, also when it crosses itself in its middle', () => {
    expect(closure(arc(300, 300, 150, 0, 3, 100))).toBeNull();
    // a stroke from left to right with a loop in its middle
    const stroke: number[] = [];
    for (let i = 0; i <= 200; i++) {
      const s = i / 200;
      const a = 2 * Math.PI * Math.min(1, Math.max(0, (s - 0.4) / 0.2));
      stroke.push(600 * s + 40 * Math.sin(a), 200 - 40 * (1 - Math.cos(a)));
    }
    expect(closure(stroke)).toBeNull();
  });
  it('leaves a stroke of less than 64 px open, although its ends are within 16 px', () => {
    expect(closure(arc(100, 100, 9, 0, 6, 30))).toBeNull();
    expect(closure([0, 0, 10, 0, 10, 10, 0, 10])).toBeNull();
  });
});

describe('the thinning of points', () => {
  it('keeps the first point and every point that is at least 2 px from the last one kept', () => {
    expect([...thin([0, 0, 1, 0, 1.9, 0, 2, 0, 3, 0, 4.5, 0, 4.6, 0])]).toEqual([0, 0, 2, 0, 4.5, 0]);
  });
  it('keeps the last point as well when it would keep the first alone', () => {
    expect([...thin([5, 5, 5.5, 5, 6, 5])]).toEqual([5, 5, 6, 5]);
  });
});
