// Tests the board of a viewer. The calls are tested under Node against a viewer that is faked. The gestures are tested in a headless
// Google Chrome on a page with the corpus scene two-panels, with a mouse and with fingers. The Chrome tests run where Chrome is
// found, and fail in CI when it is not.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Container } from '../src/container';
import { Board, type PanelView, type PullDetail, type Sketch, type SketchDetail } from '../src/runtime/board';
import { mixHex, PALETTES } from '../src/runtime/colors';
import type { PanelAreaRenderer, PanelPlane } from '../src/runtime/renderer';
import { closure, ends, LIVE_SAMPLES, subsample } from '../src/runtime/sketch';
import type { Scene } from '../src/scene';
import { validate } from '../src/validate';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the board test needs Google Chrome, which CI provides at /usr/bin/google-chrome');

type Logged<T> = T & { type: string; frameNo: number };
/** A sketch as a Chrome test reads it. A value comes from the page as JSON, hence the page turns the typed arrays into arrays. */
type Read = Omit<Sketch, 'controlPoints' | 'knots'> & { controlPoints: number[]; knots: number[] };
type SketchEvent = Logged<Omit<SketchDetail, 'sketch'> & { sketch: Read | null }>;
type PullEvent = Logged<PullDetail>;

/**
 * The point of a sketch at the parameter `u`, by the algorithm of de Boor on the data that the page reads. The knots of a closed sketch
 * are those of the spline whose control points are followed by the first three again, hence the index of a control point wraps.
 */
function splineAt(s: Sketch | Read, u: number): [number, number, number] {
  const p = s.degree;
  const points = Array.from(s.controlPoints);
  const knots = Array.from(s.knots);
  const n = points.length / 3;
  const count = knots.length - p - 1;
  let k = p;
  while (k < count - 1 && knots[k + 1]! <= u) k++;
  const d = Array.from({ length: p + 1 }, (_, j) => points.slice(3 * ((k - p + j) % n), 3 * ((k - p + j) % n) + 3));
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const lo = knots[k - p + j]!;
      const alpha = (u - lo) / (knots[k + 1 + j - r]! - lo);
      d[j] = d[j]!.map((v, e) => (1 - alpha) * d[j - 1]![e]! + alpha * v);
    }
  }
  return d[p] as [number, number, number];
}

/** Points on the arc of a circle from the angle `a0` to `a1`, about `step` px apart. The radius may change with the angle. */
function arc(cx: number, cy: number, radius: number | ((a: number) => number), a0: number, a1: number, step = 4): [number, number][] {
  const r = typeof radius === 'number' ? () => radius : radius;
  const count = Math.max(2, Math.ceil((Math.abs(a1 - a0) * r(a0)) / step));
  return Array.from({ length: count + 1 }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / count;
    return [cx + r(a) * Math.cos(a), cy + r(a) * Math.sin(a)];
  });
}

describe('the calls of the board', () => {
  // a panel of 800 by 400 px that shows 4 by 2 units, hence 200 px per unit
  const plane: PanelPlane = {
    view: { x0: -2, x1: 2, y0: -1, y1: 1, w: 800, h: 400, stepX: 1, stepY: 1 },
    rect: { x: 10, y: 20, w: 800, h: 400 },
    frame: 'root',
  };
  type Shown = Record<string, { declared: string; axes: [number, number] | null }>;

  function fake(shown: Shown, at: () => PanelPlane | null = () => plane) {
    const events: (SketchDetail | PullDetail)[] = [];
    const drawn = new Map<string, boolean>();
    const renderer = {
      plane: (pid: string) => (shown[pid]?.axes ? at() : null),
      setBoard: (pid: string, on: boolean) => drawn.set(pid, on),
    } as unknown as PanelAreaRenderer;
    const board = new Board({
      renderer: () => renderer,
      panels: () => Object.keys(shown),
      shown: (pid) => shown[pid] ?? null,
      inert: () => false,
      invalidate: () => undefined,
      emit: (_type, detail) => events.push(detail),
    });
    return { board, events: events as SketchDetail[], drawn };
  }

  const panels = (): Shown => ({ flat: { declared: 'v', axes: [0, 1] }, side: { declared: 'w', axes: [0, 2] }, solid: { declared: 'u', axes: null } });
  /** x, y, and z of the points of an arc in the plane xy, with the radius in units. */
  const circle = (radius: number, a1: number, count = 80): number[] =>
    Array.from({ length: count }, (_, i) => [radius * Math.cos((a1 * i) / (count - 1)), radius * Math.sin((a1 * i) / (count - 1)), 0]).flat();

  it('throw a RangeError for a panel that is not shown, for a panel with a 3d camera, for an unknown mode, and for an unknown sketch', () => {
    const { board, events } = fake(panels());
    for (const pid of ['nope', 'solid']) {
      expect(() => board.setMode(pid, 'sketch')).toThrow(RangeError);
      expect(() => board.add(pid, circle(0.5, 3))).toThrow(RangeError);
      expect(() => board.close(pid, 1)).toThrow(RangeError);
      expect(() => board.undo(pid)).toThrow(RangeError);
      expect(() => board.clear(pid)).toThrow(RangeError);
      expect(() => board.setPullOrigin(pid, [0, 0, 0])).toThrow(RangeError);
    }
    expect(() => board.view('nope')).toThrow(RangeError);
    expect(board.view('solid')).toBeNull();
    expect(() => board.setMode('flat', 'draw' as 'sketch')).toThrow(/"off", "sketch", or "pull"/);
    expect(() => board.close('flat', 7)).toThrow(/does not have a sketch 7/);
    expect(() => board.add('flat', [0, 0, 0, 1, 1])).toThrow(RangeError);
    expect(() => board.add('flat', [0, 0, 0])).toThrow(RangeError);
    expect(() => board.add('flat', [0, 0, 0, NaN, 1, 0])).toThrow(RangeError);
    // a coordinate along the normal of the plane of the panel is checked as well, although the sketch does not keep it
    expect(() => board.add('flat', [0, 0, NaN, 1, 1, 0])).toThrow(RangeError);
    expect(() => board.add('flat', [0, 0, 0, 1, 1, 0, 0, 1, 0, 1, 1, NaN], { controlPoints: true })).toThrow(RangeError);
    // points that are finite in units of the display frame and not in px at the scale of the page
    expect(() => board.add('flat', [0, 0, 0, 2, 1, 0], { closed: false, pixelsPerUnit: 1e308 })).toThrow(RangeError);
    // a scale at which one px is not a finite number of units, hence the control points of a finite fit in px are not finite in units
    expect(() => board.add('flat', [0, 0, 0, 2, 1, 0], { closed: false, pixelsPerUnit: Number.MIN_VALUE })).toThrow(RangeError);
    expect(board.sketches.flat).toEqual([]);
    expect(() => board.setPullOrigin('flat', [0, 0])).toThrow(RangeError);
    expect(() => board.setPullOrigin('flat', [0, 0, NaN])).toThrow(RangeError);
    expect(events).toEqual([]);
  });

  it('cannot fit a sketch on a panel that has not been drawn yet, which is not an error of a range', () => {
    const { board } = fake(panels(), () => null);
    let thrown: unknown;
    try {
      board.add('flat', circle(0.5, 3));
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(RangeError);
    expect(board.view('flat')).toBeNull();
  });

  it('fit an open sketch to points, send it as an event, and list it under the key of its panel', () => {
    const { board, events } = fake(panels());
    const sketch = board.add('flat', circle(0.5, 3));
    expect(events).toEqual([{ panel: 'flat', change: 'add', live: false, sketch, join: null, error: expect.any(Number) }]);
    expect(events[0]!.error).toBeLessThanOrEqual(4);
    expect(sketch).toMatchObject({ id: 1, closed: false, degree: 3 });
    const count = sketch.controlPoints.length / 3;
    expect(count).toBeGreaterThanOrEqual(4);
    // the knots are clamped, and the spline runs from the first point to the last
    expect([...sketch.knots]).toEqual([0, 0, 0, ...Array.from({ length: count - 2 }, (_, i) => i), count - 3, count - 3, count - 3]);
    expect(splineAt(sketch, 0)[0]).toBeCloseTo(0.5, 3);
    expect(splineAt(sketch, count - 3)[0]).toBeCloseTo(0.5 * Math.cos(3), 3);
    // at 200 px per unit, 4 px are 0.02 units
    for (let i = 0; i <= 20; i++) {
      const [x, y, z] = splineAt(sketch, ((count - 3) * i) / 20);
      expect(Math.abs(Math.hypot(x, y) - 0.5)).toBeLessThan(0.02);
      expect(z).toBe(0);
    }
    expect(board.sketches).toEqual({ flat: [sketch], side: [] });
  });

  it('give the control points and the knots of a sketch as Float64Arrays, which are new at every read', () => {
    const { board, events } = fake(panels());
    const returned = board.add('flat', circle(0.5, 3));
    const all = [returned, events[0]!.sketch!, board.sketches.flat![0]!, board.sketches.flat![0]!];
    for (const s of all) {
      expect(s.controlPoints).toBeInstanceOf(Float64Array);
      expect(s.knots).toBeInstanceOf(Float64Array);
    }
    expect(new Set(all.map((s) => s.controlPoints.buffer)).size).toBe(4);
    expect(new Set(all.map((s) => s.knots.buffer)).size).toBe(4);
    // a page that writes into what it read does not change what the board keeps
    const before = [...returned.controlPoints];
    for (const s of all) {
      s.controlPoints.fill(9);
      s.knots.fill(9);
    }
    const kept = board.sketches.flat![0]!;
    expect([...kept.controlPoints]).toEqual(before);
    expect([...kept.knots.slice(0, 5)]).toEqual([0, 0, 0, 0, 1]);
    board.undo('flat');
    expect([...events[1]!.sketch!.controlPoints]).toEqual(before);
    expect(events[1]!.sketch!.knots).toBeInstanceOf(Float64Array);
  });

  it('close a sketch by the closing rule, by the option, and by a call, and leave it open when the option says so', () => {
    const { board, events } = fake(panels());
    const nearly = circle(0.5, 2 * Math.PI - 0.3);
    const ruled = board.add('flat', nearly);
    // the ends of the stroke are 29.9 px apart at 200 px per unit, and 8 % of its length are 47.9 px
    const step = (2 * Math.PI - 0.3) / 79;
    expect(ruled.closed).toBe(true);
    expect(events[0]!.join).toEqual({
      how: 'gap',
      gap: expect.closeTo(200 * Math.sin(0.15), 9),
      radius: expect.closeTo(0.08 * 79 * 200 * Math.sin(step / 2), 9),
    });
    const count = ruled.controlPoints.length / 3;
    // a closed sketch lists each control point once, and its knots are uniform
    expect(count).toBeGreaterThanOrEqual(4);
    expect(ruled.controlPoints.slice(-3)).not.toEqual(ruled.controlPoints.slice(0, 3));
    expect([...ruled.knots]).toEqual(Array.from({ length: count + 7 }, (_, i) => i));
    expect(splineAt(ruled, 3)).toEqual(splineAt(ruled, count + 3).map((v) => expect.closeTo(v, 9)));
    for (let i = 0; i <= 40; i++) {
      const [x, y] = splineAt(ruled, 3 + (count * i) / 40);
      expect(Math.abs(Math.hypot(x, y) - 0.5)).toBeLessThan(0.03);
    }
    expect(board.add('flat', nearly, { closed: false }).closed).toBe(false);
    expect(events[1]!.join).toBeNull();
    expect(board.add('flat', nearly, { closed: true }).closed).toBe(true);
    expect(events[2]!.join).toEqual(events[0]!.join);
    // half a circle does not close by the rule, since its ends are 199.5 px apart
    expect(board.add('flat', circle(0.5, 3), { closed: true }).closed).toBe(true);
    expect(events[3]!.join).toEqual({
      how: 'forced',
      gap: expect.closeTo(200 * Math.sin(1.5), 9),
      radius: expect.closeTo(0.08 * 79 * 200 * Math.sin(1.5 / 79), 9),
    });
    const open = board.add('flat', circle(0.5, 3));
    const closed = board.close('flat', open.id);
    expect(events[5]).toMatchObject({ change: 'edit', live: false, join: { how: 'button' }, sketch: { id: open.id, closed: true } });
    // the call returns the closed sketch, in arrays of its own
    expect(closed).toEqual(events[5]!.sketch);
    expect(closed).toEqual(board.sketches.flat!.at(-1));
    expect(closed.controlPoints).toBeInstanceOf(Float64Array);
    expect(closed.controlPoints.buffer).not.toBe(events[5]!.sketch!.controlPoints.buffer);
    expect([...closed.knots]).toEqual(Array.from({ length: closed.controlPoints.length / 3 + 7 }, (_, i) => i));
    // the gap of a sketch that a call closes is the one between the ends of its spline
    expect(events[5]!.join!.gap).toBeCloseTo(200 * Math.sin(1.5), 0);
    expect(events[5]!.join!.radius).toBeCloseTo(24, 0);
    // the page cannot change what the board keeps
    events[5]!.join!.gap = 0;
    board.undo('flat');
    expect(events[6]!.join!.gap).toBeGreaterThan(190);
    board.add('flat', circle(0.5, 3), { closed: true });
    expect(() => board.close('flat', open.id)).toThrow(RangeError);
    // a sketch that is closed already is returned as it is, without an event
    const again = board.sketches.flat!.at(-1)!;
    expect(board.close('flat', again.id)).toEqual(again);
    expect(board.sketches.flat!.at(-1)).toEqual(again);
    expect(events).toHaveLength(8);
  });

  it('cut the tail of points that run on beside their start, and give the gap of a closed sketch from the cut', () => {
    const { board, events } = fake(panels());
    // a loop that winds inward by 2 px per turn at 200 px per unit, as `turns` turns
    const inward = (turns: number): number[] =>
      Array.from({ length: Math.round(300 * turns) + 1 }, (_, i) => {
        const r = 0.75 - (0.01 * i) / 300;
        return [r * Math.cos((2 * Math.PI * i) / 300), r * Math.sin((2 * Math.PI * i) / 300), 0];
      }).flat();
    const loop = board.add('flat', inward(1));
    const over = board.add('flat', inward(1.06));
    expect(over.closed).toBe(true);
    expect([...over.controlPoints]).toEqual([...loop.controlPoints]);
    expect(over.controlPoints.length / 3).toBeLessThan(8);
    expect(events[1]!.join).toMatchObject({ how: 'gap', gap: expect.closeTo(2, 9) });
    // the closing radius is the one of the whole stroke
    expect(events[1]!.join!.radius).toBeCloseTo(1.06 * events[0]!.join!.radius, 0);
  });

  it('fit a sketch at the scale that the page gives, also on a panel that has not been drawn yet', () => {
    const drawn = fake(panels()).board.add('flat', circle(0.5, 3));
    const { board, events } = fake(panels(), () => null);
    const given = board.add('flat', circle(0.5, 3), { pixelsPerUnit: [200, 200] });
    expect([...given.controlPoints]).toEqual([...drawn.controlPoints].map((v) => expect.closeTo(v, 9)));
    expect(board.add('flat', circle(0.5, 3), { pixelsPerUnit: 200 }).controlPoints).toEqual(given.controlPoints);
    // a wobble of 1 px at 200 px per unit is one of 20 px at 4000 px per unit along y
    const wobbly = Array.from({ length: 200 }, (_, i) => [-1.5 + (3 * i) / 199, 0.005 * Math.sin(i / 3), 0]).flat();
    expect(board.add('flat', wobbly, { pixelsPerUnit: 200 }).controlPoints.length / 3).toBe(4);
    expect(board.add('flat', wobbly, { pixelsPerUnit: [200, 4000] }).controlPoints.length / 3).toBeGreaterThan(12);
    // a stroke of 59 px is not closed, and the same points are a stroke of 590 px at ten times the scale, which is closed
    const small = circle(0.05, 2 * Math.PI - 0.3);
    events.length = 0;
    expect(board.add('flat', small, { pixelsPerUnit: 200 }).closed).toBe(false);
    expect(board.add('flat', small, { pixelsPerUnit: 2000 }).closed).toBe(true);
    expect(events.map((e) => e.join)).toEqual([null, { how: 'gap', gap: expect.closeTo(200 * Math.sin(0.15), 9), radius: expect.any(Number) }]);
    for (const bad of [0, -200, NaN, Infinity, [200], [200, 0], [200, 200, 200], '200']) {
      expect(() => board.add('flat', small, { pixelsPerUnit: bad as number })).toThrow(RangeError);
    }
    // without a scale, the panel has to be drawn
    expect(() => board.add('flat', small)).toThrow(/has not been drawn yet/);
  });

  it('take points as the control points of a sketch, without a fit and without the closing rule, so that a sketch that was read is restored to the last bit', () => {
    const drawn = fake(panels()).board;
    drawn.add('flat', circle(0.5, 3));
    drawn.add('flat', circle(0.5, 2 * Math.PI - 0.3));
    drawn.add(
      'side',
      circle(0.5, 2).map((v, i, all) => (i % 3 === 2 ? all[i - 1]! : v)),
    );
    const bits = (values: Float64Array): number[] => [...new Uint8Array(values.buffer, values.byteOffset, values.byteLength)];
    // the panel has not been drawn, and a scale is not needed
    const { board, events } = fake(panels(), () => null);
    for (const [pid, read] of Object.entries(drawn.sketches).flatMap(([pid, list]) => list.map((sketch) => [pid, sketch] as const))) {
      const back = board.add(pid, read.controlPoints, { controlPoints: true, closed: read.closed });
      expect(back).toEqual({ ...read, id: expect.any(Number) });
      expect(bits(back.controlPoints)).toEqual(bits(read.controlPoints));
      expect(bits(board.sketches[pid]!.at(-1)!.controlPoints)).toEqual(bits(read.controlPoints));
      expect(events.at(-1)).toEqual({
        panel: pid,
        change: 'add',
        live: false,
        sketch: back,
        join: read.closed ? { how: 'forced', gap: 0, radius: 0 } : null,
        error: 0,
      });
    }
    expect(events.map((e) => e.sketch!.closed)).toEqual([false, true, false]);
    // without the option closed the sketch is open, also when its control points would be joined by the closing rule
    const ring = circle(0.5, 2 * Math.PI - 0.1, 8);
    expect(board.add('flat', ring, { controlPoints: true })).toMatchObject({ closed: false, controlPoints: Float64Array.from(ring) });
    expect([...board.add('flat', ring, { controlPoints: true, closed: true }).knots]).toEqual(Array.from({ length: 15 }, (_, i) => i));
    // the px per unit are ignored
    expect(board.add('flat', ring, { controlPoints: true, pixelsPerUnit: -1 }).controlPoints).toEqual(Float64Array.from(ring));
    expect(() => board.add('flat', circle(0.5, 2, 3), { controlPoints: true })).toThrow(/four points or more/);
    expect(() => board.add('flat', [...ring, 1], { controlPoints: true })).toThrow(RangeError);
    expect(() => board.add('flat', [...ring.slice(0, 10), NaN, 0], { controlPoints: true })).toThrow(/finite numbers/);
    expect(() => board.add('solid', ring, { controlPoints: true })).toThrow(RangeError);
    // a sketch of four control points is closed by a call as any other, once its panel is drawn
    const small = board.add('flat', circle(0.5, 3, 4), { controlPoints: true });
    expect(() => board.close('flat', small.id)).toThrow(/has not been drawn yet/);
  });

  it('fit a sketch at the scale of its panel, hence with more control points where a wobble is larger on the screen', () => {
    // a wobble of 1 px at 200 px per unit, and of 20 px at 4000 px per unit
    const wobbly = Array.from({ length: 200 }, (_, i) => [-1.5 + (3 * i) / 199, 0.005 * Math.sin(i / 3), 0]).flat();
    const near: PanelPlane = { ...plane, view: { ...plane.view, x0: -2, x1: 2, y0: -0.05, y1: 0.05 } };
    const far = fake(panels()).board.add('flat', wobbly);
    const close = fake(panels(), () => near).board.add('flat', wobbly);
    expect(far.controlPoints.length / 3).toBe(4);
    expect(close.controlPoints.length / 3).toBeGreaterThan(12);
  });

  it('move the two coordinates of the plane of the panel, and leave the third at 0', () => {
    const { board } = fake(panels());
    const points = circle(0.5, 3).map((v, i) => (i % 3 === 2 ? 7 : v));
    const sketch = board.add('side', points);
    for (let i = 0; i < sketch.controlPoints.length; i += 3) expect(sketch.controlPoints[i + 1]).toBe(0);
    // y of the points was the second coordinate of the plane xy, and z, which is 7, is the second coordinate of the plane xz
    expect(sketch.controlPoints[2]).toBeCloseTo(7, 6);
    expect(new Set([...sketch.controlPoints].filter((_, i) => i % 3 === 0).map((v) => v.toFixed(3))).size).toBeGreaterThan(1);
  });

  it('remove the active sketch with undo, and every sketch with clear', () => {
    const { board, events } = fake(panels());
    const first = board.add('flat', circle(0.5, 3));
    const second = board.add('flat', circle(0.7, 2));
    board.undo('flat');
    expect(events[2]).toMatchObject({ change: 'undo', live: false, sketch: second });
    expect(board.sketches.flat).toEqual([first]);
    board.add('flat', circle(0.3, 2));
    board.clear('flat');
    expect(events[4]).toEqual({ panel: 'flat', change: 'clear', live: false, sketch: null, join: null, error: 0 });
    expect(board.sketches.flat).toEqual([]);
    board.clear('flat');
    board.undo('flat');
    expect(events).toHaveLength(5);
  });

  it('keep the sketches of a panel while its key shows the same declared panel with a 2d camera of the same plane', () => {
    const shown = panels();
    const { board, events, drawn } = fake(shown);
    board.add('flat', circle(0.5, 3));
    board.add('side', circle(0.5, 3));
    board.keep();
    expect([board.sketches.flat!.length, board.sketches.side!.length]).toEqual([1, 1]);
    events.length = 0;
    shown.flat = { declared: 'other', axes: [0, 1] };
    delete shown.side;
    board.keep();
    expect(board.sketches).toEqual({ flat: [] });
    // the page is told that the sketches of a board that is not kept are gone
    const gone = { change: 'clear', live: false, sketch: null, join: null, error: 0 };
    expect(events).toEqual([
      { panel: 'flat', ...gone },
      { panel: 'side', ...gone },
    ]);
    board.setMode('flat', 'sketch');
    expect(drawn.get('flat')).toBe(true);
    shown.flat = { declared: 'v', axes: [0, 1] };
    board.keep();
    expect(board.mode('flat')).toBe('off');
    // the camera of the panel has the left mouse button and one finger again
    expect(drawn.get('flat')).toBe(false);
    expect(events).toHaveLength(2);
    board.add('flat', circle(0.5, 3));
    events.length = 0;
    shown.flat = { declared: 'v', axes: [0, 2] };
    board.keep();
    expect(board.sketches).toEqual({ flat: [] });
    expect(events).toEqual([{ panel: 'flat', ...gone }]);
  });
});

describe.skipIf(chromePath === null)('the board in Chrome', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-board-'));
    await build({
      entryPoints: [join(root, 'web/src/index.ts')],
      bundle: true,
      format: 'iife',
      globalName: 'tycho',
      outfile: join(dir, 'tycho.js'),
      logLevel: 'error',
    });
    const corpus = join(root, 'spec/conformance/two-panels');
    const data = new Uint8Array(readFileSync(join(corpus, 'data.tyd')));
    const container = await Container.parse(data);
    const block = (kind: string, bytes: Uint8Array) =>
      `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
    const page = (name: string, attributes: string, change: (scene: Scene) => void, head = '') => {
      const scene = JSON.parse(readFileSync(join(corpus, 'scene.tys'), 'utf-8')) as Scene;
      change(scene);
      validate(scene, container);
      writeFileSync(
        join(dir, name),
        `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; height: 100%; background: #000; }
tycho-viewer { display: block; width: 100%; height: 100%; }
</style><script>
// the events of the sketches that a load restores are sent before a test can listen, hence the page logs them from its start
window.early = [];
document.addEventListener('tycho-sketch', (e) => early.push({ panel: e.detail.panel, change: e.detail.change, live: e.detail.live, join: e.detail.join, error: e.detail.error }));
window.errors = [];
addEventListener('error', (e) => errors.push(String(e.message)));
addEventListener('unhandledrejection', (e) => errors.push(String(e.reason)));
${head}</script><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark" ${attributes}>${block('scene', new TextEncoder().encode(JSON.stringify(scene)))}${block('data', data)}</tycho-viewer>
</body></html>`,
      );
    };
    page('page.html', '', () => undefined);
    page('xz.html', '', (scene) => (scene.panels.v!.camera = { kind: '2d', plane: 'xz' }));
    page('two.html', '', (scene) => (scene.panels.w = structuredClone(scene.panels.v!)));
    page('planes.html', '', (scene) => (scene.panels.w = { ...structuredClone(scene.panels.v!), camera: { kind: '2d', plane: 'xz' } }));
    page('kiosk.html', 'kiosk', () => undefined);
    page('color.html', 'style="--tycho-sketch: #0af"', () => undefined);
    page('pencil.html', 'board="v"', () => undefined);
    page('pencil-kiosk.html', 'board="v" kiosk', () => undefined);
    page('pencil-minimal.html', 'board="v" minimal', () => undefined);
    page('pencil-3d.html', 'board="v"', (scene) => (scene.panels.v!.camera = { kind: '3d' }));
    page('pencil-two.html', 'board="w"', (scene) => {
      scene.panels.w = structuredClone(scene.panels.v!);
      scene.initial.panels.p2!.panel = 'w';
    });
    // a page that switches a board on from JavaScript and gives it a sketch of its own once the scene is shown
    page(
      'seeded.html',
      '',
      () => undefined,
      `addEventListener('DOMContentLoaded', async () => {
  const viewer = document.querySelector('tycho-viewer');
  while (!viewer.state) await new Promise((r) => setTimeout(r, 20));
  viewer.setBoardMode('p1', 'sketch');
  viewer.addSketch('p1', [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], { controlPoints: true });
  window.seeded = true;
});`,
    );
    // a browser that blocks the storage of a page throws at every read of `localStorage`
    page(
      'blocked.html',
      'board="v"',
      () => undefined,
      `Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('The operation is insecure.', 'SecurityError'); } });`,
    );
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const frames = (count = 2): Promise<void> =>
    chrome.evaluate(`(async () => { for (let i = 0; i < ${count}; i++) await new Promise((r) => requestAnimationFrame(r)); })()`);

  /**
   * Loads a page at 1000 by 600 px with a mouse, or as a phone with a touch screen, on its side or upright, and logs the events of the board.
   * The page starts without what the pages before it stored, unless `reload` is true.
   */
  async function open(name = 'page.html', phone: boolean | 'upright' = false, reload = false): Promise<void> {
    // a viewer that is removed stores its state at once, hence the page that is left does not store anything after the storage is cleared
    if (!reload)
      await chrome.evaluate(`(() => { try { document.querySelectorAll('tycho-viewer').forEach((e) => e.remove()); localStorage.clear(); } catch {} })()`);
    const size = phone === 'upright' ? { width: 390, height: 844 } : { width: 844, height: 390 };
    await chrome.send(
      'Emulation.setDeviceMetricsOverride',
      phone !== false ? { ...size, deviceScaleFactor: 3, mobile: true } : { width: 1000, height: 600, deviceScaleFactor: 1, mobile: false },
    );
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone !== false, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, name)}` });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      while (!document.querySelector('tycho-viewer')?.state) {
        if (Date.now() - t0 > 20000) throw new Error('the viewer did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      window.v = document.querySelector('tycho-viewer');
      window.log = [];
      window.frameNo = 0;
      const count = () => { window.frameNo++; requestAnimationFrame(count); };
      requestAnimationFrame(count);
      // a value is read from the page as JSON, in which a typed array is not an array
      window.plain = (value) => JSON.parse(JSON.stringify(value, (key, x) => (ArrayBuffer.isView(x) ? Array.from(x) : x)));
      window.typed = (s) => s.controlPoints instanceof Float64Array && s.knots instanceof Float64Array;
      window.untyped = 0;
      document.addEventListener('tycho-sketch', (e) => { if (e.detail.sketch !== null && !typed(e.detail.sketch)) untyped++; });
      for (const type of ['tycho-sketch', 'tycho-pull']) document.addEventListener(type, (e) => log.push(plain({ type, frameNo, ...e.detail })));
      document.addEventListener('pointerdown', (e) => { window.pressed = { target: e.composedPath()[0], pointerId: e.pointerId, pointerType: e.pointerType }; }, true);
      while (v.panelView('p1') === null) await new Promise((r) => requestAnimationFrame(r));
    })()`);
    await frames();
  }

  const call = <T>(expression: string): Promise<T> =>
    chrome.evaluate<T>(`(() => { const out = (${expression}); return out === undefined ? null : plain(out); })()`);
  const events = <T>(): Promise<T[]> => chrome.evaluate<T[]>('log.splice(0)');
  /** What a panel shows, with its rectangle from the top left corner of the page. */
  const view = (panel = 'p1'): Promise<PanelView> =>
    call(`((p, r) => ({ ...p, left: p.left + r.left, top: p.top + r.top }))(v.panelView('${panel}'), v.getBoundingClientRect())`);
  const center = (p: PanelView): [number, number] => [p.left + p.width / 2, p.top + p.height / 2];
  /** A point of the display plane on the page. */
  const onPage = (p: PanelView, a: number, b: number): [number, number] => [
    p.left + ((a - p.x0) / (p.x1 - p.x0)) * p.width,
    p.top + ((p.y1 - b) / (p.y1 - p.y0)) * p.height,
  ];
  const onPlane = (p: PanelView, x: number, y: number): [number, number] => [
    p.x0 + ((x - p.left) / p.width) * (p.x1 - p.x0),
    p.y1 - ((y - p.top) / p.height) * (p.y1 - p.y0),
  ];

  const mouse = (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', [x, y]: [number, number], pressed = true, clickCount = 1): Promise<unknown> =>
    chrome.send('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: pressed || type !== 'mouseMoved' ? 'left' : 'none',
      buttons: pressed && type !== 'mouseReleased' ? 1 : 0,
      clickCount,
    });
  /** Draws a path with the left mouse button, with an animation frame after every few moves. */
  async function drag(path: [number, number][], every = 6): Promise<void> {
    await mouse('mousePressed', path[0]!);
    for (let i = 1; i < path.length; i++) {
      await mouse('mouseMoved', path[i]!);
      if (i % every === 0) await frames(1);
    }
    await mouse('mouseReleased', path[path.length - 1]!);
    await frames();
  }
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', points: [number, number][]): Promise<unknown> =>
    chrome.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  /** Moves the pressed pointer `count` times within one task of the page. Chrome sends the moves of a real pointer once per animation frame. */
  const burst = ([x, y]: [number, number], [dx, dy]: [number, number], count: number): Promise<void> =>
    chrome.evaluate(`(() => {
      for (let i = 1; i <= ${count}; i++) {
        const at = { clientX: ${x} + ${dx} * i, clientY: ${y} + ${dy} * i, pointerId: pressed.pointerId, pointerType: pressed.pointerType, isPrimary: true, buttons: 1 };
        pressed.target.dispatchEvent(new PointerEvent('pointermove', { ...at, bubbles: true, composed: true }));
      }
    })()`);
  /** The red, green, blue, and alpha of what the board painted at a point of the page. */
  const pixel = ([x, y]: [number, number]): Promise<number[]> =>
    call(`((c, a) => [...c.getContext('2d').getImageData(Math.round((${x} - a.left) * c.width / a.width), Math.round((${y} - a.top) * c.height / a.height), 1, 1).data])
      (v.shadowRoot.querySelector('canvas.paint'), v.shadowRoot.querySelector('.panel-area').getBoundingClientRect())`);
  const ORANGE = [240, 160, 80, 255];
  const near = (a: PanelView, b: PanelView): void => {
    for (const key of ['x0', 'x1', 'y0', 'y1', 'left', 'top', 'width', 'height'] as const) expect(a[key], key).toBeCloseTo(b[key], 9);
  };

  it('fits a closed sketch to a stroke that ends near its start, and sends it while it is drawn', async () => {
    await open();
    await call(`v.setBoardMode('p1', 'sketch')`);
    const p = await view();
    const [cx, cy] = center(p);
    await drag(arc(cx, cy, 90, 0, 2 * Math.PI - 0.35));
    const log = await events<SketchEvent>();
    const last = log[log.length - 1]!;
    expect(log.length).toBeGreaterThan(5);
    expect(log.every((e) => e.type === 'tycho-sketch' && e.panel === 'p1' && e.change === 'add' && e.sketch!.id === last.sketch!.id)).toBe(true);
    // every event but the last is sent during the drag, with the open sketch, and no two of them in one animation frame
    expect(log.slice(0, -1).every((e) => e.live && e.join === null && !e.sketch!.closed)).toBe(true);
    expect(new Set(log.slice(0, -1).map((e) => e.frameNo)).size).toBe(log.length - 1);
    // the number of control points does not fall while the stroke is drawn
    const counts = log.slice(0, -1).map((e) => e.sketch!.controlPoints.length / 3);
    expect(counts).toEqual([...counts].sort((x, y) => x - y));
    expect(last).toMatchObject({ live: false, join: { how: 'gap' }, sketch: { closed: true, degree: 3 } });
    // the ends of the stroke are 31.3 px apart, and 8 % of its length are 42.7 px
    expect(last.join!.gap).toBeCloseTo(180 * Math.sin(0.175), 0);
    expect(last.join!.radius).toBeCloseTo(0.08 * 90 * (2 * Math.PI - 0.35), 0);
    expect(last.error).toBeLessThanOrEqual(4);
    const s = last.sketch!;
    const count = s.controlPoints.length / 3;
    expect(s.knots).toEqual(Array.from({ length: count + 7 }, (_, i) => i));
    // the spline is the circle that was drawn, in the units of the display frame
    const [ox, oy] = onPlane(p, cx, cy);
    const scale = p.width / (p.x1 - p.x0);
    for (let i = 0; i < 40; i++) {
      const [x, y, z] = splineAt(s, 3 + (count * i) / 40);
      expect(Math.abs(Math.hypot(x - ox, y - oy) * scale - 90)).toBeLessThan(8);
      expect(z).toBe(0);
    }
    expect(await call(`v.sketches`)).toEqual({ p1: [s], p2: [] });
    // the page reads typed arrays, in the events and in the property, and each read has its own
    expect(await call(`[untyped, v.sketches.p1.every(typed), v.sketches.p1[0].controlPoints === v.sketches.p1[0].controlPoints]`)).toEqual([0, true, false]);
    // a stroke that runs on for 6 % of a turn beside its start, 3 px inside of it, is cut where it is nearest to the start
    const inward = (a: number) => 90 - (1.5 * a) / Math.PI;
    const drawn = async (turns: number): Promise<SketchEvent> => {
      await call(`v.clearSketches('p1')`);
      await events();
      await drag(arc(cx, cy, inward, 0, 2 * Math.PI * turns));
      return (await events<SketchEvent>()).pop()!;
    };
    const loop = await drawn(1);
    const over = await drawn(1.06);
    expect(over).toMatchObject({ change: 'add', live: false, join: { how: 'gap' }, sketch: { closed: true } });
    expect(over.join!.gap).toBeLessThan(5);
    expect(over.join!.radius).toBeCloseTo(1.06 * loop.join!.radius, 0);
    expect(over.sketch!.controlPoints.length / 3).toBeLessThanOrEqual(loop.sketch!.controlPoints.length / 3 + 1);
    expect(over.sketch!.controlPoints.length / 3).toBeLessThan(8);
  }, 60000);

  it('cuts both tails of a stroke that crosses its start, and leaves a stroke open whose ends are far apart', async () => {
    await open();
    await call(`v.setBoardMode('p1', 'sketch')`);
    const [cx, cy] = center(await view());
    // the stroke turns inward before its start and crosses it a quarter of a radian later
    const radius = (a: number) => (a < 2 * Math.PI - 0.5 ? 90 : a < 2 * Math.PI ? 90 - 20 * (a - 2 * Math.PI + 0.5) : 80 + 40 * (a - 2 * Math.PI));
    await drag(arc(cx, cy, radius, 0, 2 * Math.PI + 0.5));
    const crossed = (await events<SketchEvent>()).pop()!;
    expect(crossed).toMatchObject({ change: 'add', live: false, join: { how: 'crossing' }, sketch: { closed: true } });
    // the stroke ends at the radius 100 half a radian past its start, 48 px from it, which is more than half of its closing radius
    expect(crossed.join!.gap).toBeCloseTo(Math.hypot(100 * Math.cos(0.5) - 90, 100 * Math.sin(0.5)), 0);
    expect(crossed.join!.radius).toBeGreaterThan(40);
    await drag(arc(cx, cy, 60, 0.2, 3));
    const open_ = (await events<SketchEvent>()).pop()!;
    expect(open_).toMatchObject({ change: 'add', live: false, join: null, sketch: { closed: false } });
    expect(open_.sketch!.id).toBeGreaterThan(crossed.sketch!.id);
    expect(open_.sketch!.knots.slice(0, 4)).toEqual([0, 0, 0, 0]);
    const closed = await call<Read>(`v.closeSketch('p1', ${open_.sketch!.id})`);
    const edits = await events<SketchEvent>();
    expect(edits).toMatchObject([{ change: 'edit', live: false, join: { how: 'button' }, sketch: { id: open_.sketch!.id, closed: true } }]);
    // the call returns the closed sketch, and a second call returns the same sketch without an event
    expect(closed).toEqual(edits[0]!.sketch);
    expect(await call(`typed(v.closeSketch('p1', ${open_.sketch!.id}))`)).toBe(true);
    expect(await call<Read>(`v.closeSketch('p1', ${open_.sketch!.id})`)).toEqual(closed);
    expect(await events<SketchEvent>()).toEqual([]);
    expect((await call<Record<string, Read[]>>(`v.sketches`)).p1).toEqual([crossed.sketch, closed]);
  }, 60000);

  it('removes a stroke of fewer than three samples on release', async () => {
    await open();
    await call(`v.setBoardMode('p1', 'sketch')`);
    const at = center(await view());
    await drag([at, [at[0] + 1, at[1]]]);
    const log = await events<SketchEvent>();
    expect(log).toMatchObject([{ change: 'remove', live: false, join: null, sketch: { closed: false } }]);
    expect((await call<Record<string, Read[]>>(`v.sketches`)).p1).toEqual([]);
  }, 60000);

  it('drags a control point that is pressed within reach, which changes this control point alone', async () => {
    await open();
    await call(`v.setBoardMode('p1', 'sketch')`);
    const p = await view();
    const [cx, cy] = center(p);
    await drag(arc(cx, cy, 100, 3.6, 5.8));
    const before = (await events<SketchEvent>()).pop()!.sketch!;
    const at = onPage(p, before.controlPoints[6]!, before.controlPoints[7]!);
    // the press is 8 px from the control point, which keeps this distance from the pointer
    const from: [number, number] = [at[0] + 8, at[1]];
    await drag(
      Array.from({ length: 11 }, (_, i) => [from[0] + 4 * i, from[1] - 3 * i]),
      2,
    );
    const log = await events<SketchEvent>();
    const last = log[log.length - 1]!;
    expect(log.length).toBeGreaterThan(2);
    expect(log.every((e) => e.change === 'edit' && e.sketch!.id === before.id)).toBe(true);
    expect(log.map((e) => e.live)).toEqual([...log.slice(1).map(() => true), false]);
    expect(new Set(log.slice(0, -1).map((e) => e.frameNo)).size).toBe(log.length - 1);
    const after = last.sketch!.controlPoints;
    const scale = p.width / (p.x1 - p.x0);
    expect((after[6]! - before.controlPoints[6]!) * scale).toBeCloseTo(40, 6);
    expect((after[7]! - before.controlPoints[7]!) * scale).toBeCloseTo(30, 6);
    expect(after.filter((_, i) => i !== 6 && i !== 7)).toEqual(before.controlPoints.filter((_, i) => i !== 6 && i !== 7));
    // the spline has left its stroke by more than the tolerance of the fit
    expect(last.error).toBeGreaterThan(8);
    // a press beyond the reach of every control point starts a new stroke
    await drag([
      [at[0] + 60, at[1] + 60],
      [at[0] + 61, at[1] + 60],
    ]);
    expect(await events<SketchEvent>()).toMatchObject([{ change: 'remove' }]);
  }, 60000);

  it('restores a sketch from its control points on the page, and a drag then moves one of them as in any sketch', async () => {
    await open();
    await call(`v.setBoardMode('p1', 'sketch')`);
    const p = await view();
    const [cx, cy] = center(p);
    await drag(arc(cx, cy, 100, 3.6, 5.8));
    await drag(arc(cx, cy, 60, 0, 2 * Math.PI - 0.3));
    // the page reads its sketches, loses them, and gives their control points back
    const same = await call<boolean[]>(`(() => {
      const read = v.sketches.p1;
      v.clearSketches('p1');
      return read.map((s) => {
        const back = v.addSketch('p1', s.controlPoints, { controlPoints: true, closed: s.closed });
        const kept = v.sketches.p1.at(-1);
        return back.id !== s.id && back.closed === s.closed && typed(back) && kept.controlPoints.length === s.controlPoints.length
          && s.controlPoints.every((x, i) => Object.is(x, back.controlPoints[i]) && Object.is(x, kept.controlPoints[i]))
          && s.knots.every((x, i) => x === back.knots[i]);
      });
    })()`);
    expect(same).toEqual([true, true]);
    const added = (await events<SketchEvent>()).slice(-2);
    expect(added).toMatchObject([
      { change: 'add', live: false, join: null, error: 0, sketch: { closed: false } },
      { change: 'add', live: false, join: { how: 'forced', gap: 0, radius: 0 }, error: 0, sketch: { closed: true } },
    ]);
    // both are painted, and the one that was added last is the active sketch
    const before = added[0]!.sketch!;
    const at = onPage(p, before.controlPoints[6]!, before.controlPoints[7]!);
    expect((await pixel(at))[3]).toBeGreaterThan(100);
    await drag(
      Array.from({ length: 11 }, (_, i) => [at[0] + 4 * i, at[1] - 3 * i]),
      2,
    );
    const log = await events<SketchEvent>();
    const last = log[log.length - 1]!;
    expect(log.length).toBeGreaterThan(2);
    expect(log.every((e) => e.change === 'edit' && e.sketch!.id === before.id)).toBe(true);
    expect(log.map((e) => e.live)).toEqual([...log.slice(1).map(() => true), false]);
    const after = last.sketch!.controlPoints;
    const scale = p.width / (p.x1 - p.x0);
    expect((after[6]! - before.controlPoints[6]!) * scale).toBeCloseTo(40, 6);
    expect((after[7]! - before.controlPoints[7]!) * scale).toBeCloseTo(30, 6);
    expect(after.filter((_, i) => i !== 6 && i !== 7)).toEqual(before.controlPoints.filter((_, i) => i !== 6 && i !== 7));
    // a sketch that was not fitted does not have a stroke to be measured against
    expect(log.every((e) => e.error === 0 && e.join === null)).toBe(true);
  }, 60000);

  it('paints the sketches of a panel in the mode sketch alone, keeps them in the other modes, and leaves the camera to a double click in the mode off alone', async () => {
    await open();
    await call(`v.setBoardMode('p1', 'sketch')`);
    const p = await view();
    const [cx, cy] = center(p);
    await drag(arc(cx, cy, 80, 3.6, 5.8));
    const s = (await events<SketchEvent>()).pop()!.sketch!;
    const first = onPage(p, s.controlPoints[0]!, s.controlPoints[1]!);
    // the first control point of an open sketch is filled with the orange of the curve
    expect(await pixel(first)).toEqual(ORANGE);
    // the control point that is farthest from the curve, and the middle of the curve
    const count = s.controlPoints.length / 3;
    const curve = Array.from({ length: 201 }, (_, i) => splineAt(s, ((count - 3) * i) / 200)).map(([x, y]) => onPage(p, x, y));
    const away = ([x, y]: [number, number]): number => Math.min(...curve.map(([a, b]) => Math.hypot(a - x, b - y)));
    const farthest = Array.from({ length: count }, (_, i) => onPage(p, s.controlPoints[3 * i]!, s.controlPoints[3 * i + 1]!)).sort(
      (a, b) => away(b) - away(a),
    )[0]!;
    expect(away(farthest)).toBeGreaterThan(6);
    for (const mode of ['sketch', 'pull', 'off', 'sketch']) {
      await call(`v.setBoardMode('p1', '${mode}')`);
      await frames();
      if (mode === 'sketch') expect((await pixel(curve[100]!))[3], mode).toBeGreaterThan(150);
      else expect((await pixel(curve[100]!))[3], mode).toBe(0);
      expect((await pixel(farthest))[3], mode).toBe(mode === 'sketch' ? 255 : 0);
      expect((await call<Record<string, Read[]>>(`v.sketches`)).p1, mode).toEqual([s]);
    }
    // a pull on a panel that keeps a sketch paints its band alone
    await call(`v.setBoardMode('p1', 'pull')`);
    await mouse('mousePressed', [cx + 150, cy + 100]);
    await mouse('mouseMoved', [cx + 190, cy + 130]);
    await frames();
    expect(await pixel([cx + 150, cy + 100])).toEqual(ORANGE);
    expect((await pixel(curve[100]!))[3]).toBe(0);
    expect((await pixel(farthest))[3]).toBe(0);
    await mouse('mouseReleased', [cx + 190, cy + 130]);
    await call(`v.setBoardMode('p1', 'sketch')`);
    await frames();
    expect((await pixel(curve[100]!))[3]).toBeGreaterThan(150);
    expect(await call(`getComputedStyle(v.shadowRoot.querySelector('.panel[data-id="p1"] .pbody')).cursor`)).toBe('crosshair');
    // the wheel zooms the camera on a board, and a double click does not fit it again
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY: -300 });
    await frames();
    const zoomed = await view();
    expect(zoomed.x1 - zoomed.x0).toBeLessThan(0.9 * (p.x1 - p.x0));
    const double = async (): Promise<void> => {
      for (const clicks of [1, 2]) {
        await mouse('mousePressed', [cx + 150, cy + 100], true, clicks);
        await mouse('mouseReleased', [cx + 150, cy + 100], true, clicks);
      }
      await frames();
    };
    await double();
    expect(await view()).toEqual(zoomed);
    await call(`v.setBoardMode('p1', 'off')`);
    await frames();
    expect(await call(`getComputedStyle(v.shadowRoot.querySelector('.panel[data-id="p1"] .pbody')).cursor`)).not.toBe('crosshair');
    expect((await call<Record<string, Read[]>>(`v.sketches`)).p1).toHaveLength(1);
    await double();
    const fitted = await view();
    expect(fitted.x1 - fitted.x0).toBeCloseTo(p.x1 - p.x0, 9);
  }, 60000);

  it('sends a pull from its origin to the pointer, and moves the origin when a listener of its start sets it', async () => {
    await open();
    await call(`v.setBoardMode('p1', 'pull')`);
    const p = await view();
    const [cx, cy] = center(p);
    const snap = onPlane(p, cx - 40, cy + 25);
    await call(`document.addEventListener('tycho-pull', (e) => { if (e.detail.phase === 'start') v.setPullOrigin('p1', [${snap[0]}, ${snap[1]}, 0]); })`);
    await mouse('mousePressed', [cx, cy]);
    for (let i = 1; i <= 10; i++) await mouse('mouseMoved', [cx + 12 * i, cy - 8 * i]);
    await frames();
    // the band starts with a dot at the origin that the listener set, and ends in a ring around the pointer
    expect(await pixel([cx - 40, cy + 25])).toEqual(ORANGE);
    const ring = await pixel([cx + 120 + 7, cy - 80]);
    expect(ring.slice(0, 3).map((c, i) => Math.abs(c - ORANGE[i]!) <= 2)).toEqual([true, true, true]);
    expect(ring[3]).toBeGreaterThan(60);
    // halfway along the band, where its casing alone has an alpha of 178
    expect((await pixel([cx + 40, cy - 27.5]))[3]).toBeGreaterThan(150);
    expect((await pixel([cx - 40, cy - 25]))[3]).toBe(0);
    await mouse('mouseMoved', [cx + 130, cy - 90]);
    await mouse('mouseReleased', [cx + 130, cy - 90]);
    await frames();
    const log = await events<PullEvent>();
    const moves = log.filter((e) => e.phase === 'move');
    expect(log.map((e) => e.phase)).toEqual(['start', ...moves.map(() => 'move'), 'end']);
    expect(moves.length).toBeGreaterThan(2);
    expect(new Set(moves.map((e) => e.frameNo)).size).toBe(moves.length);
    const pressed = onPlane(p, cx, cy);
    const scale: [number, number] = [p.width / (p.x1 - p.x0), p.height / (p.y1 - p.y0)];
    expect(log[0]).toMatchObject({ type: 'tycho-pull', panel: 'p1', vector: [0, 0, 0], frame: 'shift', pointerType: 'mouse' });
    expect(log[0]!.origin).toEqual([expect.closeTo(pressed[0], 9), expect.closeTo(pressed[1], 9), 0]);
    expect(log[0]!.pixelsPerUnit).toEqual(scale.map((k) => expect.closeTo(k, 9)));
    for (const e of log.slice(1)) expect(e.origin).toEqual([expect.closeTo(snap[0], 9), expect.closeTo(snap[1], 9), 0]);
    // the last vector runs from the origin that the page set to the point of the release, 170 px to the right and 115 px up
    const end = log[log.length - 1]!;
    expect([end.vector[0] * scale[0], end.vector[1] * scale[1], end.vector[2]]).toEqual([expect.closeTo(170, 6), expect.closeTo(115, 6), 0]);
    expect(moves[moves.length - 1]!.vector).toEqual(end.vector);
    // the band is removed after the end, and a pull does not leave a sketch
    expect((await pixel([cx - 40, cy + 25]))[3]).toBe(0);
    expect((await call<Record<string, Read[]>>(`v.sketches`)).p1).toEqual([]);
  }, 60000);

  it('paints sketches, the ring of the closing radius, and the band of a pull in the color of the custom property --tycho-sketch of the host', async () => {
    await open('color.html');
    const BLUE = [0, 170, 255];
    const blue = (rgba: number[]): boolean => rgba.slice(0, 3).every((c, i) => Math.abs(c - BLUE[i]!) <= 2);
    await call(`v.setBoardMode('p1', 'sketch')`);
    const p = await view();
    const [cx, cy] = center(p);
    await drag(arc(cx - 150, cy, 60, 3.6, 5.8));
    const s = (await events<SketchEvent>()).pop()!.sketch!;
    const first = onPage(p, s.controlPoints[0]!, s.controlPoints[1]!);
    // the first control point of an open sketch is filled with the color of its curve
    expect(await pixel(first)).toEqual([...BLUE, 255]);
    // the curve is 2.75 px wide, hence it covers one px at least of a block of 5 by 5 px around its middle
    const [mx, my] = splineAt(s, (s.controlPoints.length / 3 - 3) / 2);
    const [ax, ay] = onPage(p, mx, my);
    const block = await Promise.all(Array.from({ length: 25 }, (_, i) => pixel([ax + (i % 5) - 2, ay + Math.floor(i / 5) - 2])));
    expect(block).toContainEqual([...BLUE, 255]);
    // a stroke that comes back to its start has the ring of its closing radius around the start, which is 26 px here
    const loop = arc(cx + 100, cy, 55, 0, 2 * Math.PI - 0.3);
    await mouse('mousePressed', loop[0]!);
    for (const at of loop.slice(1)) await mouse('mouseMoved', at);
    await frames();
    const ray = await Promise.all(Array.from({ length: 30 }, (_, i) => pixel([loop[0]![0] + 14 + i, cy])));
    const ring = ray.filter((rgba) => rgba[3]! > 100);
    expect(ring.length).toBeGreaterThan(0);
    expect(ring.every(blue)).toBe(true);
    // the sketch that is drawn is the active one, and the other sketch is painted in the color mixed with 30 % of the background
    const mixed = mixHex('#00aaff', PALETTES.dark.background, 0.3);
    expect(await pixel(first)).toEqual([...[1, 3, 5].map((i) => parseInt(mixed.slice(i, i + 2), 16)), 255]);
    await mouse('mouseReleased', loop[loop.length - 1]!);
    await call(`v.setBoardMode('p1', 'pull')`);
    await mouse('mousePressed', [cx, cy + 100]);
    await mouse('mouseMoved', [cx + 120, cy + 100]);
    await frames();
    // the dot at the origin of the band, the band of 2.5 px, which covers one px of a column at least, and the ring around the pointer
    expect(await pixel([cx, cy + 100])).toEqual([...BLUE, 255]);
    const across = await Promise.all([-2, -1, 0, 1, 2].map((dy) => pixel([cx + 60, cy + 100 + dy])));
    expect(across).toContainEqual([...BLUE, 255]);
    const around = await pixel([cx + 120 + 7, cy + 100]);
    expect(blue(around)).toBe(true);
    expect(around[3]).toBeGreaterThan(60);
    await mouse('mouseReleased', [cx + 120, cy + 100]);
  }, 60000);

  it('sends one event for all the moves of the pointer within an animation frame', async () => {
    await open();
    await call(`v.setBoardMode('p1', 'sketch')`);
    const p = await view();
    const [cx, cy] = center(p);
    const scale = p.width / (p.x1 - p.x0);
    await mouse('mousePressed', [cx - 100, cy]);
    await burst([cx - 100, cy], [3, 1], 40);
    await frames();
    const live = await events<SketchEvent>();
    expect(live).toMatchObject([{ change: 'add', live: true, join: null }]);
    // every move of the burst is a sample of the stroke, which ends 120 px to the right and 40 px below its start
    const drawn = live[0]!.sketch!;
    const end = splineAt(drawn, drawn.controlPoints.length / 3 - 3);
    const [ex, ey] = onPlane(p, cx + 20, cy + 40);
    expect(Math.hypot(end[0] - ex, end[1] - ey) * scale).toBeLessThan(0.01);
    await mouse('mouseReleased', [cx + 20, cy + 40]);
    await frames();
    const added = await events<SketchEvent>();
    expect(added).toMatchObject([{ change: 'add', live: false, sketch: { id: drawn.id } }]);
    const s = added[0]!.sketch!;
    const at = onPage(p, s.controlPoints[3]!, s.controlPoints[4]!);
    await mouse('mousePressed', at);
    await burst(at, [1, -2], 40);
    await frames();
    const edit = await events<SketchEvent>();
    expect(edit).toMatchObject([{ change: 'edit', live: true }]);
    // Chrome keeps the position of the press as two floats of 32 bits
    expect((edit[0]!.sketch!.controlPoints[3]! - s.controlPoints[3]!) * scale).toBeCloseTo(40, 3);
    expect((edit[0]!.sketch!.controlPoints[4]! - s.controlPoints[4]!) * scale).toBeCloseTo(80, 3);
    await mouse('mouseReleased', [at[0] + 40, at[1] - 80]);
    await frames();
    const placed = await events<SketchEvent>();
    expect(placed).toMatchObject([{ change: 'edit', live: false }]);
    expect(placed[0]!.sketch!.controlPoints).toEqual(edit[0]!.sketch!.controlPoints.map((v) => expect.closeTo(v, 6)));
    await call(`v.setBoardMode('p1', 'pull')`);
    await mouse('mousePressed', [cx, cy + 60]);
    await burst([cx, cy + 60], [2, -1], 40);
    await frames();
    const pull = await events<PullEvent>();
    expect(pull.map((e) => e.phase)).toEqual(['start', 'move']);
    expect([pull[1]!.vector[0] * scale, pull[1]!.vector[1] * scale]).toEqual([expect.closeTo(80, 6), expect.closeTo(40, 6)]);
    await mouse('mouseReleased', [cx + 80, cy + 20]);
    await frames();
    expect((await events<PullEvent>()).map((e) => e.phase)).toEqual(['end']);
  }, 60000);

  it('decides the ring of a stroke of more than 1000 samples on every k-th sample, and closes the stroke on release by all its samples', async () => {
    await open();
    await call(`v.setBoardMode('p1', 'sketch')`);
    const [cx, cy] = center(await view());
    // an arc of 4.2 rad with a radius of 80 px, whose ends are 138 px apart. every second sample is 3 px further out, hence the samples
    // are 3 px apart, and the stroke is many times as long as the arc
    const arcOf = (count: number): [number, number][] =>
      Array.from({ length: count }, (_, i) => {
        const angle = (4.2 * i) / (count - 1);
        return [cx + (80 + 3 * (i % 2)) * Math.cos(angle), cy + (80 + 3 * (i % 2)) * Math.sin(angle)];
      });
    const draw = async (path: [number, number][]): Promise<{ ring: number | null; added: SketchEvent }> => {
      await call(`v.clearSketches('p1')`);
      await mouse('mousePressed', path[0]!);
      await chrome.evaluate(`(() => {
        for (const [clientX, clientY] of ${JSON.stringify(path.slice(1))}) {
          const at = { clientX, clientY, pointerId: pressed.pointerId, pointerType: pressed.pointerType, isPrimary: true, buttons: 1 };
          pressed.target.dispatchEvent(new PointerEvent('pointermove', { ...at, bubbles: true, composed: true }));
        }
      })()`);
      await frames();
      const ring = await call<number | null>(`v.board.gesture.ring`);
      await mouse('mouseReleased', path[path.length - 1]!);
      await frames();
      return { ring, added: (await events<SketchEvent>()).pop()! };
    };
    // the closing radius of 900 samples is 8 % of 2700 px, and the ends are within it
    const short = arcOf(900);
    const whole = await draw(short);
    expect(whole.ring).toBeCloseTo(ends(short.flat()).radius, 3);
    expect(whole.ring).toBeGreaterThan(200);
    expect(whole.added).toMatchObject({ change: 'add', live: false, join: { how: 'gap' }, sketch: { closed: true } });
    // of 1201 samples, the ring is decided on every second, which lie on the arc of 336 px, whose closing radius is 27 px
    const long = arcOf(1201);
    expect(closure(subsample(long.flat(), LIVE_SAMPLES))).toBeNull();
    const thinned = await draw(long);
    expect(thinned.ring).toBeNull();
    expect(thinned.added).toMatchObject({ change: 'add', live: false, join: { how: 'gap' }, sketch: { closed: true } });
    expect(thinned.added.join!.radius).toBeCloseTo(ends(long.flat()).radius, 3);
  }, 60000);

  it('draws along x and z on a panel of the plane xz', async () => {
    await open('xz.html');
    await call(`v.setBoardMode('p1', 'sketch')`);
    const p = await view();
    const [cx, cy] = center(p);
    await drag(arc(cx, cy, 80, 3.6, 5.8));
    const s = (await events<SketchEvent>()).pop()!.sketch!;
    const count = s.controlPoints.length / 3;
    const [x, , z] = splineAt(s, count - 3);
    const [ex, ez] = onPlane(p, cx + 80 * Math.cos(5.8), cy + 80 * Math.sin(5.8));
    const scale = p.width / (p.x1 - p.x0);
    expect(Math.hypot(x - ex, z - ez) * scale).toBeLessThan(1);
    for (let i = 0; i < count; i++) expect(s.controlPoints[3 * i + 1]).toBe(0);
    await call(`v.setBoardMode('p1', 'pull')`);
    await drag([
      [cx, cy],
      [cx + 30, cy - 60],
    ]);
    const end = (await events<PullEvent>()).pop()!;
    expect(end.phase).toBe('end');
    expect([end.vector[0] * scale, end.vector[1], end.vector[2] * scale]).toEqual([expect.closeTo(30, 6), 0, expect.closeTo(60, 6)]);
  }, 60000);

  it('keeps the modes and the sketches of its panels when a scene is loaded, and fits every camera again, also during a pull', async () => {
    await open();
    const fitted = await view();
    await call(`v.setBoardMode('p1', 'sketch')`);
    const [cx, cy] = center(fitted);
    await drag(arc(cx, cy, 80, 3.6, 5.8));
    const sketches = await call<Record<string, Read[]>>(`v.sketches`);
    const zoom = async (): Promise<PanelView> => {
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx - 60, y: cy + 30, deltaX: 0, deltaY: -300 });
      await frames();
      const zoomed = await view();
      expect(zoomed.x1 - zoomed.x0).toBeLessThan(0.9 * (fitted.x1 - fitted.x0));
      return zoomed;
    };
    await zoom();
    const other = await view('p2');
    await events();
    const load = `(async (text, data) => {
      await v.load(text, data);
      return v.panelView('p1');
    })(new TextDecoder().decode(tycho.decodeEmbedded(v.querySelector('[data-tycho=scene]').textContent, 'base64')),
      tycho.decodeEmbedded(v.querySelector('[data-tycho=data]').textContent, 'base64'))`;
    // a panel of the loaded scene does not have a view before its first frame
    expect(await chrome.evaluate(load)).toBeNull();
    await frames(3);
    // the camera of a board is fitted again, as the one of a panel whose mode is off
    near(await view(), fitted);
    expect(await view('p2')).toEqual(other);
    expect(await call(`v.sketches`)).toEqual(sketches);
    expect(await call(`getComputedStyle(v.shadowRoot.querySelector('.panel[data-id="p1"] .pbody')).cursor`)).toBe('crosshair');
    await call(`v.setBoardMode('p1', 'pull')`);
    const zoomed = await zoom();
    await mouse('mousePressed', [cx, cy]);
    await mouse('mouseMoved', [cx + 20, cy]);
    await frames();
    await chrome.evaluate(load);
    await mouse('mouseMoved', [cx + 50, cy - 10]);
    await frames();
    await mouse('mouseReleased', [cx + 80, cy - 40]);
    await frames();
    const log = await events<PullEvent>();
    expect(log.map((e) => e.phase)).toEqual(['start', 'move', 'move', 'end']);
    near(await view(), fitted);
    // the pull keeps its origin, and its pointer is read on the fitted view
    const from = onPlane(zoomed, cx, cy);
    const to = onPlane(fitted, cx + 80, cy - 40);
    expect(log[3]!.vector.slice(0, 2)).toEqual([expect.closeTo(to[0] - from[0], 6), expect.closeTo(to[1] - from[1], 6)]);
    expect(log[3]!.pixelsPerUnit[0]).toBeCloseTo(fitted.width / (fitted.x1 - fitted.x0), 6);
  }, 60000);

  it('draws with one finger on a phone, and gives both fingers to the camera when a second one is pressed', async () => {
    await open('page.html', true);
    await call(`v.setBoardMode('p1', 'sketch')`);
    const p = await view();
    const [cx, cy] = center(p);
    const path = arc(cx, cy, 60, 3.3, 6.1);
    await touch('touchStart', [path[0]!]);
    for (let i = 1; i < path.length; i++) {
      await touch('touchMove', [path[i]!]);
      if (i % 6 === 0) await frames(1);
    }
    await touch('touchEnd', []);
    await frames();
    const drawn = await events<SketchEvent>();
    expect(drawn.length).toBeGreaterThan(3);
    expect(drawn[drawn.length - 1]).toMatchObject({ change: 'add', live: false, join: null });
    // a finger reaches a control point from 18 px
    const s = drawn[drawn.length - 1]!.sketch!;
    const at = onPage(p, s.controlPoints[3]!, s.controlPoints[4]!);
    await touch('touchStart', [[at[0] + 18, at[1]]]);
    await touch('touchMove', [[at[0] + 18, at[1] + 10]]);
    await touch('touchMove', [[at[0] + 18, at[1] + 20]]);
    await frames();
    await touch('touchEnd', []);
    await frames();
    const edits = await events<SketchEvent>();
    expect(edits.length).toBeGreaterThan(1);
    expect(edits.every((e) => e.change === 'edit' && e.sketch!.id === s.id)).toBe(true);
    expect(edits.map((e) => e.live)).toEqual([...edits.slice(1).map(() => true), false]);
    // the second finger removes the stroke under way, and the two fingers then zoom the camera
    const a: [number, number] = [cx - 30, cy + 40];
    const b: [number, number] = [cx + 30, cy + 40];
    await touch('touchStart', [a]);
    for (let i = 1; i <= 8; i++) await touch('touchMove', [[a[0] - 2 * i, a[1] + i]]);
    await frames();
    const a1: [number, number] = [a[0] - 16, a[1] + 8];
    await touch('touchStart', [a1, b]);
    await frames();
    const canceled = await events<SketchEvent>();
    expect(canceled.length).toBeGreaterThan(1);
    expect(canceled[canceled.length - 1]).toMatchObject({ change: 'remove', live: false });
    expect(canceled.slice(0, -1).every((e) => e.change === 'add' && e.live)).toBe(true);
    for (let i = 1; i <= 10; i++)
      await touch('touchMove', [
        [a1[0] - 5 * i, a1[1]],
        [b[0] + 5 * i, b[1]],
      ]);
    await frames();
    await touch('touchEnd', []);
    await frames();
    const zoomed = await view();
    expect(zoomed.x1 - zoomed.x0).toBeLessThan(0.8 * (p.x1 - p.x0));
    expect(await events()).toEqual([]);
    expect((await call<Record<string, Read[]>>(`v.sketches`)).p1).toHaveLength(1);
    // a pull is canceled in the same way
    await call(`v.setBoardMode('p1', 'pull')`);
    await touch('touchStart', [a]);
    await touch('touchMove', [[a[0] + 20, a[1]]]);
    await frames();
    await touch('touchStart', [[a[0] + 20, a[1]], b]);
    await frames();
    await touch('touchEnd', []);
    await frames();
    const pull = await events<PullEvent>();
    expect(pull.map((e) => e.phase)).toEqual(['start', 'move', 'cancel']);
    expect(pull.every((e) => e.pointerType === 'touch')).toBe(true);
    // a pull is canceled as well when the browser cancels its finger
    await touch('touchStart', [a]);
    await touch('touchMove', [[a[0] + 20, a[1]]]);
    await frames();
    await touch('touchCancel', []);
    await frames();
    expect((await events<PullEvent>()).map((e) => e.phase)).toEqual(['start', 'move', 'cancel']);
  }, 60000);

  it('gives both fingers to the camera when a second finger is pressed during a pull that a load kept', async () => {
    await open('page.html', true);
    await call(`v.setBoardMode('p1', 'pull')`);
    const [cx, cy] = center(await view());
    const a: [number, number] = [cx - 40, cy];
    await touch('touchStart', [a]);
    await touch('touchMove', [[a[0] - 5, a[1]]]);
    await frames();
    await chrome.evaluate(`v.load(new TextDecoder().decode(tycho.decodeEmbedded(v.querySelector('[data-tycho=scene]').textContent, 'base64')),
      tycho.decodeEmbedded(v.querySelector('[data-tycho=data]').textContent, 'base64'))`);
    await frames(3);
    const fitted = await view();
    await touch('touchMove', [[a[0] - 10, a[1]]]);
    await frames();
    const a1: [number, number] = [a[0] - 10, a[1]];
    const b: [number, number] = [cx + 40, cy];
    await touch('touchStart', [a1, b]);
    for (let i = 1; i <= 10; i++)
      await touch('touchMove', [
        [a1[0] - 5 * i, a1[1]],
        [b[0] + 5 * i, b[1]],
      ]);
    await frames();
    await touch('touchEnd', []);
    await frames();
    const pull = await events<PullEvent>();
    expect(pull.map((e) => e.phase)).toEqual(['start', ...pull.slice(1, -1).map(() => 'move'), 'cancel']);
    const zoomed = await view();
    expect(zoomed.x1 - zoomed.x0).toBeLessThan(0.8 * (fitted.x1 - fitted.x0));
  }, 60000);

  it('leaves the camera without a finger when the browser cancels both fingers, or when a pen is pressed, during a pull that a load kept', async () => {
    const reload = `v.load(new TextDecoder().decode(tycho.decodeEmbedded(v.querySelector('[data-tycho=scene]').textContent, 'base64')),
      tycho.decodeEmbedded(v.querySelector('[data-tycho=data]').textContent, 'base64'))`;
    /** Starts a pull with one finger, loads the scene of the page again, and returns the center of the panel and where the finger is. */
    const pullAcrossLoad = async (): Promise<[number, number, [number, number]]> => {
      await open('page.html', true);
      await chrome.evaluate(`(window.errors = [], window.addEventListener('error', (e) => errors.push(e.message)))`);
      await call(`v.setBoardMode('p1', 'pull')`);
      const [cx, cy] = center(await view());
      await touch('touchStart', [[cx - 40, cy]]);
      await touch('touchMove', [[cx - 45, cy]]);
      await frames();
      await chrome.evaluate(reload);
      await frames(3);
      await touch('touchMove', [[cx - 50, cy]]);
      await frames();
      return [cx, cy, [cx - 50, cy]];
    };
    const phases = async (): Promise<string[]> => (await events<PullEvent>()).map((e) => e.phase);
    const [cx, cy, a] = await pullAcrossLoad();
    await touch('touchStart', [a, [cx + 40, cy]]);
    await frames();
    await touch('touchCancel', []);
    await frames();
    expect((await phases()).pop()).toBe('cancel');
    // one finger pans the camera by its 40 px and does not zoom it, since the camera controls are not left with a finger of the canceled gesture
    await call(`v.setBoardMode('p1', 'off')`);
    const before = await view();
    await touch('touchStart', [[cx, cy]]);
    for (let i = 1; i <= 8; i++) await touch('touchMove', [[cx + 5 * i, cy]]);
    await frames();
    await touch('touchEnd', []);
    await frames();
    const after = await view();
    expect(after.x1 - after.x0).toBeCloseTo(before.x1 - before.x0, 9);
    expect(((before.x0 - after.x0) * before.width) / (before.x1 - before.x0)).toBeCloseTo(40, 0);
    expect(await chrome.evaluate('errors')).toEqual([]);

    // a pen ends the pull as a second finger does. the finger is not given to the camera controls, which treat a pen as a mouse
    const [px, py] = await pullAcrossLoad();
    const pen = (type: 'mousePressed' | 'mouseReleased'): Promise<unknown> =>
      chrome.send('Input.dispatchMouseEvent', {
        type,
        x: px + 30,
        y: py,
        pointerType: 'pen',
        button: 'left',
        buttons: type === 'mousePressed' ? 1 : 0,
        clickCount: 1,
      });
    await pen('mousePressed');
    await frames();
    await pen('mouseReleased');
    await touch('touchEnd', []);
    await frames();
    expect((await phases()).pop()).toBe('cancel');
    expect(await chrome.evaluate('errors')).toEqual([]);
  }, 60000);

  it('cancels a pull of a pen when a finger is pressed, and keeps the finger from the camera while the pen is pressed, without an error', async () => {
    await open('page.html', true);
    await chrome.evaluate(`(window.errors = [], window.addEventListener('error', (e) => errors.push(e.message)))`);
    await call(`v.setBoardMode('p1', 'pull')`);
    const [cx, cy] = center(await view());
    const pen = (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', x: number): Promise<unknown> =>
      chrome.send('Input.dispatchMouseEvent', { type, x, y: cy, pointerType: 'pen', button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await pen('mousePressed', cx - 40);
    await pen('mouseMoved', cx - 20);
    await frames();
    await touch('touchStart', [[cx + 40, cy + 20]]);
    await frames();
    await touch('touchEnd', []);
    await frames();
    await pen('mouseReleased', cx - 20);
    await frames();
    expect((await events<PullEvent>()).map((e) => e.phase)).toEqual(['start', 'move', 'cancel']);
    expect(await chrome.evaluate('errors')).toEqual([]);
    // without the board, the pen pans the camera, and a finger that is pressed and moved meanwhile neither pans nor zooms it
    await call(`v.setBoardMode('p1', 'off')`);
    await pen('mousePressed', cx);
    await pen('mouseMoved', cx + 30);
    await frames();
    const before = await view();
    await touch('touchStart', [[cx + 60, cy + 40]]);
    for (let i = 1; i <= 6; i++) await touch('touchMove', [[cx + 60 + 10 * i, cy + 40]]);
    await frames();
    const after = await view();
    expect([after.x0, after.x1, after.y0, after.y1]).toEqual([before.x0, before.x1, before.y0, before.y1]);
    await touch('touchEnd', []);
    await pen('mouseReleased', cx + 30);
    await frames();
    expect(await chrome.evaluate('errors')).toEqual([]);
  }, 60000);

  it('cancels the pull of a viewer that is removed from the page, and draws the next pull with a fresh finger once the viewer is back', async () => {
    await open('page.html', true);
    await call(`v.setBoardMode('p1', 'pull')`);
    const [cx, cy] = center(await view());
    await touch('touchStart', [[cx, cy]]);
    await touch('touchMove', [[cx + 30, cy + 30]]);
    await frames();
    expect((await events<PullEvent>()).map((e) => e.phase)).toEqual(['start', 'move']);
    // an event of a viewer that is not on the page does not bubble up to the document, hence a listener on the viewer logs it
    await call(`(v.addEventListener('tycho-pull', (e) => log.push(plain(e.detail)), { once: true }), v.remove())`);
    expect((await events<PullEvent>()).map((e) => e.phase)).toEqual(['cancel']);
    await touch('touchEnd', []);
    await call(`document.body.append(v)`);
    await chrome.evaluate(`(async () => { while (v.panelView('p1') === null) await new Promise((r) => requestAnimationFrame(r)); })()`);
    await touch('touchStart', [[cx, cy]]);
    await touch('touchMove', [[cx + 30, cy - 10]]);
    await frames();
    await touch('touchEnd', []);
    await frames();
    expect((await events<PullEvent>()).map((e) => e.phase)).toEqual(['start', 'move', 'end']);
  }, 60000);

  it('cancels a pull, a stroke, and the drag of a control point when a load fails, and does not send their result at the release', async () => {
    // the viewer shows the error in place of its panels, and the pressed mouse is still captured by the element of the panel
    const fail = async (): Promise<void> => {
      await chrome.evaluate(`v.load('{', new Uint8Array())`);
      expect(await call(`v.shadowRoot.querySelector('.status').textContent`)).toMatch(/cannot be read/);
    };
    await open();
    await call(`v.setBoardMode('p1', 'pull')`);
    const p = await view();
    const [cx, cy] = center(p);
    await mouse('mousePressed', [cx, cy]);
    await mouse('mouseMoved', [cx + 30, cy - 35]);
    await frames();
    await fail();
    expect((await events<PullEvent>()).map((e) => e.phase)).toEqual(['start', 'move', 'cancel']);
    await mouse('mouseReleased', [cx + 30, cy - 35]);
    expect(await events()).toEqual([]);

    await open();
    await call(`v.setBoardMode('p1', 'sketch')`);
    await mouse('mousePressed', [cx - 60, cy]);
    for (let i = 1; i <= 12; i++) await mouse('mouseMoved', [cx - 60 + 10 * i, cy + 2 * i]);
    await frames();
    await fail();
    const stroke = await events<SketchEvent>();
    expect(stroke.length).toBeGreaterThan(1);
    expect(stroke.pop()).toMatchObject({ change: 'remove', live: false });
    expect(stroke.every((e) => e.change === 'add' && e.live)).toBe(true);
    await mouse('mouseReleased', [cx + 60, cy + 24]);
    expect(await events()).toEqual([]);
    expect((await call<Record<string, Read[]>>(`v.sketches`)).p1).toEqual([]);

    await open();
    await call(`v.setBoardMode('p1', 'sketch')`);
    await drag(arc(cx, cy, 100, 3.6, 5.8));
    const before = (await events<SketchEvent>()).pop()!.sketch!;
    const at = onPage(p, before.controlPoints[6]!, before.controlPoints[7]!);
    await mouse('mousePressed', at);
    await mouse('mouseMoved', [at[0] + 40, at[1] - 30]);
    await frames();
    await fail();
    const edits = await events<SketchEvent>();
    expect(edits.map((e) => [e.change, e.live])).toEqual([
      ['edit', true],
      ['edit', false],
    ]);
    expect(edits[0]!.sketch!.controlPoints).not.toEqual(before.controlPoints);
    expect(edits[1]!.sketch!.controlPoints).toEqual(before.controlPoints);
    await mouse('mouseReleased', [at[0] + 40, at[1] - 30]);
    expect(await events()).toEqual([]);
    expect((await call<Record<string, Read[]>>(`v.sketches`)).p1).toEqual([before]);
  }, 60000);

  it('goes on with a stroke and a pull that leave the panel area, and ends them where the pointer is released', async () => {
    await open();
    await call(`v.setBoardMode('p1', 'sketch')`);
    const p = await view();
    const [cx, cy] = center(p);
    // a point of the bar with the controls, under the panels
    const below = (await call<number>(`v.shadowRoot.querySelector('.panel-area').getBoundingClientRect().bottom`)) + 20;
    expect(below).toBeGreaterThan(p.top + p.height + 10);
    await drag(Array.from({ length: 41 }, (_, i): [number, number] => [cx - 60 + i, cy + ((below - cy) * i) / 40]));
    const drawn = (await events<SketchEvent>()).pop()!;
    expect(drawn).toMatchObject({ panel: 'p1', change: 'add', live: false });
    const count = drawn.sketch!.controlPoints.length / 3;
    expect(onPage(p, drawn.sketch!.controlPoints[3 * count - 3]!, drawn.sketch!.controlPoints[3 * count - 2]!)[1]).toBeCloseTo(below, 0);
    await call(`v.setBoardMode('p1', 'pull')`);
    await mouse('mousePressed', [cx, cy]);
    for (let i = 1; i <= 10; i++) await mouse('mouseMoved', [cx + i, cy + ((below - cy) * i) / 10]);
    await frames();
    await mouse('mouseReleased', [cx + 10, below]);
    await frames();
    const log = await events<PullEvent>();
    expect([log[0]!.phase, log[log.length - 1]!.phase]).toEqual(['start', 'end']);
    expect(log[log.length - 1]!.vector[1] * (p.height / (p.y1 - p.y0))).toBeCloseTo(cy - below, 3);
    // the next press starts a pull, since the one before has ended
    await mouse('mousePressed', [cx, cy]);
    await mouse('mouseReleased', [cx, cy]);
    await frames();
    expect((await events<PullEvent>()).map((e) => e.phase)).toEqual(['start', 'end']);
  }, 60000);

  it('ends the gesture on a board that a loaded scene does not keep, and tells the page that its sketches are gone', async () => {
    // the scene of the page with a 3d camera on its declared panel, hence without a board
    const solid = `((text, data) => {
      const scene = JSON.parse(text);
      scene.panels.v.camera = { kind: '3d' };
      return v.load(JSON.stringify(scene), data);
    })(new TextDecoder().decode(tycho.decodeEmbedded(v.querySelector('[data-tycho=scene]').textContent, 'base64')),
      tycho.decodeEmbedded(v.querySelector('[data-tycho=data]').textContent, 'base64'))`;
    await open();
    await call(`v.setBoardMode('p1', 'sketch')`);
    const [cx, cy] = center(await view());
    await drag(arc(cx, cy, 80, 3.6, 5.8));
    await events();
    await mouse('mousePressed', [cx - 100, cy + 60]);
    for (let i = 1; i <= 12; i++) await mouse('mouseMoved', [cx - 100 + 6 * i, cy + 60 + 2 * i]);
    await frames();
    await chrome.evaluate(solid);
    await frames(3);
    const log = await events<SketchEvent>();
    const live = log.filter((e) => e.live);
    expect(live.length).toBeGreaterThan(0);
    // the stroke under way is removed, and then every sketch of the board
    expect(log.slice(live.length).map((e) => [e.panel, e.change, e.live, e.sketch?.id ?? null])).toEqual([
      ['p1', 'remove', false, live[0]!.sketch!.id],
      ['p1', 'clear', false, null],
    ]);
    expect((await call<Record<string, Read[]>>(`v.sketches`)).p1).toBeUndefined();
    await mouse('mouseReleased', [cx - 28, cy + 84]);
    await frames();
    expect(await events()).toEqual([]);

    await open();
    await call(`v.setBoardMode('p1', 'pull')`);
    await mouse('mousePressed', [cx, cy]);
    await mouse('mouseMoved', [cx + 30, cy - 20]);
    await frames();
    await chrome.evaluate(solid);
    await frames(3);
    const pulls = await events<PullEvent>();
    expect(pulls.map((e) => e.phase)).toEqual(['start', 'move', 'cancel']);
    // the cancel has the vector and the scale of the panel on which the pull was drawn
    expect(pulls[2]).toMatchObject({ panel: 'p1', vector: pulls[1]!.vector, pixelsPerUnit: pulls[1]!.pixelsPerUnit, frame: pulls[1]!.frame });
    await mouse('mouseReleased', [cx + 30, cy - 20]);
    await frames();
    expect(await events()).toEqual([]);
  }, 60000);

  it('sends the last events of a dropped board along the axes of its plane, also when the panel shows another plane now', async () => {
    const show = (panel: string): string => `v.store.update((s) => ({ ...s, panels: { ...s.panels, p1: { ...s.panels.p1, panel: '${panel}' } } }))`;
    const pick = show('w');
    // the page saves the panel that p1 shows, and the next load of the page shows it again
    const fresh = async (): Promise<void> => {
      await open('planes.html');
      await call(show('v'));
      await frames();
    };
    const xz = `((text, data) => {
      const scene = JSON.parse(text);
      scene.panels.v.camera = { kind: '2d', plane: 'xz' };
      return v.load(JSON.stringify(scene), data);
    })(new TextDecoder().decode(tycho.decodeEmbedded(v.querySelector('[data-tycho=scene]').textContent, 'base64')),
      tycho.decodeEmbedded(v.querySelector('[data-tycho=data]').textContent, 'base64'))`;
    for (const change of [pick, xz]) {
      await fresh();
      await call(`v.setBoardMode('p1', 'pull')`);
      const [cx, cy] = center(await view());
      await mouse('mousePressed', [cx, cy]);
      await mouse('mouseMoved', [cx + 30, cy - 36]);
      await frames();
      await chrome.evaluate(change);
      await frames(3);
      const pulls = await events<PullEvent>();
      expect(pulls.map((e) => e.phase)).toEqual(['start', 'move', 'cancel']);
      expect(pulls[2]).toMatchObject({ origin: pulls[1]!.origin, vector: pulls[1]!.vector, pixelsPerUnit: pulls[1]!.pixelsPerUnit, frame: pulls[1]!.frame });
      await mouse('mouseReleased', [cx + 30, cy - 36]);
      await frames();
      expect(await events()).toEqual([]);
    }
    await fresh();
    await call(`v.setBoardMode('p1', 'sketch')`);
    const [cx, cy] = center(await view());
    await drag(arc(cx, cy, 80, 3.6, 5.8));
    await mouse('mousePressed', [cx - 100, cy + 60]);
    for (let i = 1; i <= 12; i++) await mouse('mouseMoved', [cx - 100 + 6 * i, cy + 60 + 2 * i]);
    await frames();
    await events();
    await chrome.evaluate(pick);
    await frames(3);
    const log = await events<SketchEvent>();
    expect(log.map((e) => e.change)).toEqual(['remove', 'clear']);
    // the stroke under way was drawn in the plane xy, hence its control points have z = 0 and y apart from 0
    const removed = log[0]!.sketch!.controlPoints;
    expect(removed.filter((_, i) => i % 3 === 2).every((z) => z === 0)).toBe(true);
    expect(removed.filter((_, i) => i % 3 === 1).some((y) => y !== 0)).toBe(true);
    await mouse('mouseReleased', [cx - 28, cy + 84]);
  }, 60000);

  it('gives a panel a new board when a listener of the last event of its dropped board sets its mode and adds a sketch', async () => {
    await open();
    await call(`v.setBoardMode('p1', 'pull')`);
    const [cx, cy] = center(await view());
    await mouse('mousePressed', [cx, cy]);
    await mouse('mouseMoved', [cx + 30, cy - 36]);
    await frames();
    await chrome.evaluate(`document.addEventListener('tycho-pull', (e) => {
      if (e.detail.phase !== 'cancel') return;
      v.setBoardMode('p1', 'sketch');
      window.added = plain(v.addSketch('p1', [0, 0, 0, 2, 0, 3], { closed: false, pixelsPerUnit: 12 }));
    })`);
    // the scene and the arrays of the page, with the plane xz in the panel
    await chrome.evaluate(`(async () => {
      const scene = JSON.parse(new TextDecoder().decode(tycho.decodeEmbedded(v.querySelector('[data-tycho=scene]').textContent, 'base64')));
      const data = await tycho.Container.parse(tycho.decodeEmbedded(v.querySelector('[data-tycho=data]').textContent, 'base64'));
      scene.panels.v.camera = { kind: '2d', plane: 'xz' };
      await v.loadArrays(scene, Object.fromEntries(data.names().map((name) => [name, data.array(name)])), { keepView: true });
    })()`);
    await frames(3);
    await mouse('mouseReleased', [cx + 30, cy - 36]);
    await frames();
    const added = await call<Read>(`added`);
    expect(added.controlPoints.slice(-3)).toEqual([expect.closeTo(2, 9), 0, expect.closeTo(3, 9)]);
    const log = await events<SketchEvent | PullEvent>();
    expect(log.map((e) => ('phase' in e ? e.phase : e.change))).toEqual(['start', 'move', 'cancel', 'add']);
    expect((log[3] as SketchEvent).sketch).toEqual(added);
    expect((await call<Record<string, Read[]>>(`v.sketches`)).p1).toEqual([added]);
    // the left mouse button draws on the new board, along x and z
    const before = await view();
    await drag(arc(cx, cy, 80, 3.6, 5.8));
    const drawn = (await events<SketchEvent>()).pop()!;
    expect(drawn).toMatchObject({ panel: 'p1', change: 'add', live: false });
    expect(drawn.sketch!.controlPoints.filter((_, i) => i % 3 === 1).every((y) => y === 0)).toBe(true);
    expect(await view()).toEqual(before);
  }, 60000);

  /** Keeps the scene of the page with the plane xz in its panels, and its arrays, as `next` and `arrays` of the page. */
  const xz = (): Promise<void> =>
    chrome.evaluate(`(async () => {
      window.next = JSON.parse(new TextDecoder().decode(tycho.decodeEmbedded(v.querySelector('[data-tycho=scene]').textContent, 'base64')));
      next.panels.v.camera = { kind: '2d', plane: 'xz' };
      const data = await tycho.Container.parse(tycho.decodeEmbedded(v.querySelector('[data-tycho=data]').textContent, 'base64'));
      window.arrays = Object.fromEntries(data.names().map((name) => [name, data.array(name)]));
    })()`);

  it('sends the last events of the boards that a new scene drops before the events of the sketches that a listener of them adds', async () => {
    await open();
    await xz();
    await call(`v.addSketch('p1', [0, 0, 0, 2, 3, 0], { closed: false, pixelsPerUnit: 12 })`);
    await call(`v.addSketch('p2', [0, 0, 0, 2, 1, 0], { closed: false, pixelsPerUnit: 12 })`);
    await call(`v.setBoardMode('p1', 'pull')`);
    const [cx, cy] = center(await view());
    await mouse('mousePressed', [cx, cy]);
    await mouse('mouseMoved', [cx + 30, cy - 36]);
    await frames();
    await events();
    await chrome.evaluate(`document.addEventListener('tycho-pull', (e) => {
      if (e.detail.phase !== 'cancel') return;
      window.added = ['p1', 'p2'].map((pid) => plain(v.addSketch(pid, [0, 0, 0, 2, 0, 3], { closed: false, pixelsPerUnit: 12 })));
    })`);
    await chrome.evaluate(`v.loadArrays(next, arrays, { keepView: true })`);
    await frames(3);
    await mouse('mouseReleased', [cx + 30, cy - 36]);
    await frames();
    const added = await call<Read[]>(`added`);
    const log = await events<SketchEvent | PullEvent>();
    // a page that keeps the sketches by their events has the two new ones, as the viewer does
    expect(log.map((e) => [e.panel, 'phase' in e ? e.phase : e.change])).toEqual([
      ['p1', 'cancel'],
      ['p1', 'clear'],
      ['p2', 'clear'],
      ['p1', 'add'],
      ['p2', 'add'],
    ]);
    expect(log.slice(3).map((e) => (e as SketchEvent).sketch)).toEqual(added);
    // both sketches are along x and z, also the one on the board that was dropped after the board of the listener
    for (const s of added) expect(s.controlPoints.slice(-3)).toEqual([expect.closeTo(2, 9), 0, expect.closeTo(3, 9)]);
    expect(await call<Record<string, Read[]>>(`v.sketches`)).toEqual({ p1: [added[0]], p2: [added[1]] });
  }, 60000);

  it('leaves a board in the mode that a listener of its canceled pull set after the listener showed another plane', async () => {
    await open();
    await xz();
    await call(`v.setBoardMode('p1', 'pull')`);
    const [cx, cy] = center(await view());
    await mouse('mousePressed', [cx, cy]);
    await mouse('mouseMoved', [cx + 30, cy - 36]);
    await frames();
    await chrome.evaluate(`document.addEventListener('tycho-pull', (e) => {
      if (e.detail.phase !== 'cancel') return;
      void v.loadArrays(next, arrays, { keepView: true });
      v.setBoardMode('p1', 'sketch');
    })`);
    await call(`v.setBoardMode('p1', 'off')`);
    await frames(3);
    await mouse('mouseReleased', [cx + 30, cy - 36]);
    await frames();
    expect(await call(`v.board.mode('p1')`)).toBe('sketch');
    expect(await call(`getComputedStyle(v.shadowRoot.querySelector('.panel[data-id="p1"] .pbody')).cursor`)).toBe('crosshair');
    await events();
    // the left mouse button draws on the board, and the camera does not move
    const before = await view();
    await drag(arc(cx, cy, 80, 3.6, 5.8));
    expect((await events<SketchEvent>()).pop()).toMatchObject({ panel: 'p1', change: 'add', live: false });
    expect(await view()).toEqual(before);
  }, 60000);

  it('gives the left mouse button back to the camera of a panel that stays shown without its board', async () => {
    await open('two.html');
    await call(`v.setBoardMode('p1', 'sketch')`);
    const [cx, cy] = center(await view());
    await drag(arc(cx, cy, 80, 3.6, 5.8));
    await events();
    // the key p1 shows another declared panel, as after a pick in the header of its panel
    await call(`v.store.update((s) => ({ ...s, panels: { ...s.panels, p1: { ...s.panels.p1, panel: 'w' } } }))`);
    await frames(4);
    expect((await events<SketchEvent>()).map((e) => [e.panel, e.change])).toEqual([['p1', 'clear']]);
    expect(await call(`getComputedStyle(v.shadowRoot.querySelector('.panel[data-id="p1"] .pbody')).cursor`)).not.toBe('crosshair');
    const before = await view();
    await drag(
      [
        [cx, cy],
        [cx + 40, cy + 10],
        [cx + 80, cy + 20],
      ],
      1,
    );
    const after = await view();
    // the drag pans the camera by its 80 px, and nothing is drawn
    expect(((before.x0 - after.x0) * before.width) / (before.x1 - before.x0)).toBeCloseTo(80, 0);
    expect(await events()).toEqual([]);
    expect((await call<Record<string, Read[]>>(`v.sketches`)).p1).toEqual([]);
  }, 60000);

  it('does not select the labels of a panel with a press, a drag, or a tap, in any mode of its board', async () => {
    const selection = (): Promise<{ type: string; text: string }[]> =>
      chrome.evaluate(`[getSelection(), v.shadowRoot.getSelection()].map((s) => ({ type: s.type, text: s.toString() }))`);
    const none = [
      { type: 'None', text: '' },
      { type: 'None', text: '' },
    ];
    // the default action of a mousedown is what starts a selection, and Chrome sends one after a tap of a finger as well
    const listen = `(() => {
      window.downs = 0;
      document.addEventListener('mousedown', () => downs++, true);
      const text = new TextDecoder().decode(tycho.decodeEmbedded(v.querySelector('[data-tycho=scene]').textContent, 'base64'));
      const data = tycho.decodeEmbedded(v.querySelector('[data-tycho=data]').textContent, 'base64');
      // a scene that is loaded during a pull writes every label again
      document.addEventListener('tycho-pull', (e) => {
        if (e.detail.phase !== 'move' || window.loaded) return;
        window.loaded = true;
        void v.load(JSON.stringify({ ...JSON.parse(text), title: 'another title' }), data);
      });
    })()`;
    const downs = (count: number): Promise<void> =>
      chrome.evaluate(`(async () => { while (downs < ${count}) await new Promise((r) => requestAnimationFrame(r)); })()`);
    for (const mode of ['sketch', 'pull', 'off']) {
      await open();
      await chrome.evaluate(listen);
      await call(`v.setBoardMode('p1', '${mode}')`);
      const [cx, cy] = center(await view());
      await mouse('mousePressed', [cx, cy]);
      await downs(1);
      await frames();
      expect(await selection(), `${mode}, a press of the mouse`).toEqual(none);
      for (let i = 1; i <= 8; i++) {
        await mouse('mouseMoved', [cx + 3 * i, cy]);
        await frames(1);
      }
      await mouse('mouseReleased', [cx + 24, cy]);
      await frames();
      expect(await chrome.evaluate('window.loaded === true'), mode).toBe(mode === 'pull');
      expect(await selection(), `${mode}, a drag of the mouse`).toEqual(none);
    }
    for (const mode of ['sketch', 'pull', 'off']) {
      await open('page.html', true);
      await chrome.evaluate(listen);
      await call(`v.setBoardMode('p1', '${mode}')`);
      const [cx, cy] = center(await view());
      await touch('touchStart', [[cx, cy]]);
      await touch('touchEnd', []);
      await downs(1);
      await frames();
      expect(await selection(), `${mode}, a tap of a finger`).toEqual(none);
      await touch('touchStart', [[cx, cy]]);
      for (let i = 1; i <= 8; i++) {
        await touch('touchMove', [[cx + 3 * i, cy]]);
        await frames(1);
      }
      await touch('touchEnd', []);
      await frames();
      expect(await chrome.evaluate('window.loaded === true'), mode).toBe(mode === 'pull');
      expect(await selection(), `${mode}, a drag of a finger`).toEqual(none);
    }
  }, 60000);

  it('does not draw and does not take the pointer on a kiosk viewer', async () => {
    await open('kiosk.html');
    await call(`(v.pause(), v.setBoardMode('p1', 'sketch'))`);
    await frames();
    const p = await view();
    const [cx, cy] = center(p);
    await drag(arc(cx, cy, 60, 3.3, 6.1));
    expect(await events()).toEqual([]);
    // the drag has moved the camera, as on a panel whose mode is off
    const moved = await view();
    expect(Math.abs(moved.x0 - p.x0)).toBeGreaterThan(0.05 * (p.x1 - p.x0));
  }, 60000);

  // the pencil, i.e. the button of a board that the page switched on with the attribute `board`, and the saving of the boards

  const pencil = (panel = 'p1'): string => `v.shadowRoot.querySelector('.panel[data-id="${panel}"] .pencil')`;
  /** The attribute `aria-pressed` of the pencil of a panel, or null for a panel without a pencil. */
  const pressed = (panel = 'p1'): Promise<string | null> => call(`${pencil(panel)}?.getAttribute('aria-pressed') ?? null`);
  const boarded = (panel = 'p1'): Promise<boolean> => call(`v.shadowRoot.querySelector('.panel[data-id="${panel}"] .pbody').classList.contains('board')`);
  const middle = (element: string): Promise<[number, number]> =>
    call(`((r) => [r.left + r.width / 2, r.top + r.height / 2])(${element}.getBoundingClientRect())`);
  async function click(at: [number, number]): Promise<void> {
    await mouse('mousePressed', at);
    await mouse('mouseReleased', at);
    await frames();
  }
  /** The sketches of a panel without their ids, which a reload gives anew. */
  const kept = async (panel = 'p1'): Promise<Omit<Read, 'id'>[]> =>
    (await call<Record<string, Read[]>>(`v.sketches`))[panel]!.map(({ id: _, ...rest }) => rest);
  const early = (): Promise<{ panel: string; change: string; live: boolean; join: SketchDetail['join']; error: number }[]> => call(`early`);
  const resetScene = `v.shadowRoot.querySelector('[aria-label="Reset scene"]').click()`;

  it('shows a pencil in the header of every panel that shows the declared panel of the attribute board, which enters and leaves the mode sketch', async () => {
    await open('pencil-two.html');
    // p1 shows the declared panel v, and p2 the declared panel w, which the attribute names
    expect(await pressed('p1')).toBeNull();
    expect(await pressed('p2')).toBe('false');
    expect(await call(`((b) => [b.getAttribute('aria-label'), b.title, b.nextElementSibling.getAttribute('aria-label')])(${pencil('p2')})`)).toEqual([
      'Sketch',
      'Sketch: draw on this panel',
      'Reset view',
    ]);
    const p = await view('p2');
    const [cx, cy] = center(p);
    await click(await middle(pencil('p2')));
    expect(await pressed('p2')).toBe('true');
    expect(await boarded('p2')).toBe(true);
    await drag(arc(cx, cy, 60, 3.3, 6.1));
    const drawn = await events<SketchEvent>();
    expect(drawn[drawn.length - 1]).toMatchObject({ panel: 'p2', change: 'add', live: false });
    near(await view('p2'), p);
    // a second press leaves the mode. a drag then moves the camera, and the sketch is kept
    await click(await middle(pencil('p2')));
    expect(await pressed('p2')).toBe('false');
    expect(await boarded('p2')).toBe(false);
    await drag(arc(cx, cy, 60, 3.3, 6.1));
    expect(await events()).toEqual([]);
    const moved = await view('p2');
    expect(Math.abs(moved.x0 - p.x0)).toBeGreaterThan(0.05 * (p.x1 - p.x0));
    expect(await kept('p2')).toHaveLength(1);
    // the pencil follows the mode that the page sets
    for (const [mode, state] of [
      ['sketch', 'true'],
      ['pull', 'false'],
      ['sketch', 'true'],
      ['off', 'false'],
    ] as const) {
      await call(`v.setBoardMode('p2', '${mode}')`);
      expect(await pressed('p2'), mode).toBe(state);
    }
    // a panel that is made to show the declared panel of the attribute gets a pencil, and loses it with this declared panel
    await call(`v.store.update((s) => ({ ...s, panels: { ...s.panels, p1: { ...s.panels.p1, panel: 'w' }, p2: { ...s.panels.p2, panel: 'v' } } }))`);
    await frames();
    expect([await pressed('p1'), await pressed('p2')]).toEqual(['false', null]);
  }, 60000);

  it('does not show a pencil without the attribute board, for a panel with a 3d camera, and on a kiosk viewer, and shows it alone under minimal', async () => {
    const shown = (selector: string): Promise<boolean[]> =>
      call(`[...v.shadowRoot.querySelectorAll('.pheader ${selector}')].map((b) => b.getClientRects().length > 0)`);
    await open('page.html');
    expect(await shown('.pencil')).toEqual([]);
    await open('pencil.html');
    expect(await shown('.pencil')).toEqual([true, true]);
    await open('pencil-minimal.html');
    expect(await shown('.pencil')).toEqual([true, true]);
    expect(await shown('.icon:not(.pencil)')).toEqual([false, false, false, false]);
    await click(await middle(pencil()));
    expect(await pressed()).toBe('true');
    await open('pencil-kiosk.html');
    expect(await shown('.pencil')).toEqual([false, false]);
    // without a scene, a viewer that is given this attribute and a panel with a 3d camera reads it without an error
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'pencil-3d.html')}` });
    expect(
      await chrome.evaluate(`(async () => {
        while (!document.querySelector('tycho-viewer')?.state) await new Promise((r) => setTimeout(r, 50));
        const v = document.querySelector('tycho-viewer');
        return [v.shadowRoot.querySelectorAll('.pheader').length, v.shadowRoot.querySelectorAll('.pencil').length, errors.length];
      })()`),
    ).toEqual([2, 0, 0]);
  }, 60000);

  it('gives the pencil the box of the other icons on a phone, where a tap within 6 px of this box presses it and one finger then draws', async () => {
    const rect = (element: string): Promise<{ left: number; right: number; top: number; bottom: number; width: number; height: number }> =>
      call(`((r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }))(${element}.getBoundingClientRect())`);
    // on a phone on its side, where the pencil fits on the row of the header, the header is as high as the one of a page without a pencil
    await open('page.html', true);
    const plain = await rect(`v.shadowRoot.querySelector('.pheader')`);
    await open('pencil.html', true);
    expect((await rect(`${pencil()}.closest('.pheader')`)).height).toBe(plain.height);
    await open('pencil.html', 'upright');
    const box = await rect(pencil());
    const house = await rect(`${pencil()}.nextElementSibling`);
    expect([box.width, box.height]).toEqual([house.width, house.height]);
    /** The label of the button that a tap at a point of the page presses, or null. */
    const under = (x: number, y: number): Promise<string | null> =>
      call(`v.shadowRoot.elementFromPoint(${x}, ${y})?.closest('button')?.getAttribute('aria-label') ?? null`);
    const [mx, my] = [(box.left + box.right) / 2, (box.top + box.bottom) / 2];
    expect([await under(box.left - 5, my), await under(box.right + 5, my), await under(mx, box.bottom + 5)]).toEqual(['Sketch', 'Sketch', 'Sketch']);
    expect([await under(box.left - 7, my), await under(box.right + 7, my), await under(mx, box.bottom + 7)]).toEqual([null, null, null]);
    expect([await under(house.left + 1, my), await under(house.right - 1, my)]).toEqual(['Reset view', 'Reset view']);
    // above its box, the pencil is pressed within the gap between two rows of the header alone
    expect([await under(mx, box.top - 1), await under(mx, box.top - 3)]).toEqual(['Sketch', expect.not.stringMatching('Sketch')]);
    // the pencil does not reach out of the viewer or over another button of its header
    const overlaps = await call<number>(`((h) => {
      const boxes = [...h.querySelectorAll('button')].map((b) => b.getBoundingClientRect());
      let n = 0;
      for (let i = 0; i < boxes.length; i++) {
        if (boxes[i].left < 0 || boxes[i].right > innerWidth) n++;
        for (let j = i + 1; j < boxes.length; j++)
          if (boxes[i].left < boxes[j].right && boxes[j].left < boxes[i].right && boxes[i].top < boxes[j].bottom && boxes[j].top < boxes[i].bottom) n++;
      }
      return n;
    })(${pencil()}.closest('.pheader'))`);
    expect(overlaps).toBe(0);
    const at: [number, number] = [box.left - 4, my];
    await touch('touchStart', [at]);
    await touch('touchEnd', []);
    await frames();
    expect(await pressed()).toBe('true');
    const [cx, cy] = center(await view());
    const path = arc(cx, cy, 50, 3.3, 6.1);
    await touch('touchStart', [path[0]!]);
    for (let i = 1; i < path.length; i++) {
      await touch('touchMove', [path[i]!]);
      if (i % 6 === 0) await frames(1);
    }
    await touch('touchEnd', []);
    await frames();
    const drawn = await events<SketchEvent>();
    expect(drawn[drawn.length - 1]).toMatchObject({ panel: 'p1', change: 'add', live: false });
    await touch('touchStart', [at]);
    await touch('touchEnd', []);
    await frames();
    expect(await pressed()).toBe('false');
  }, 60000);

  it('saves the sketches and the pencil with the state of the page, and a reload brings them back', async () => {
    await open('pencil.html');
    await click(await middle(pencil()));
    const p = await view();
    const [cx, cy] = center(p);
    await drag(arc(cx, cy, 60, 3.3, 6.1));
    await drag(arc(cx, cy, 90, 0, 2 * Math.PI - 0.35));
    await call(`v.addSketch('p2', [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, -1, 2, 0], { controlPoints: true, closed: true })`);
    const before = [await kept('p1'), await kept('p2')];
    expect(before.map((s) => s.map((x) => x.closed))).toEqual([[false, true], [true]]);
    await open('pencil.html', false, true);
    // the same sketches, to the last bit, each sent as an added sketch that was not fitted to a stroke
    expect([await kept('p1'), await kept('p2')]).toEqual(before);
    const forced = { how: 'forced', gap: 0, radius: 0 };
    expect(await early()).toEqual([
      { panel: 'p1', change: 'add', live: false, join: null, error: 0 },
      { panel: 'p1', change: 'add', live: false, join: forced, error: 0 },
      { panel: 'p2', change: 'add', live: false, join: forced, error: 0 },
    ]);
    // the pencil of p1 is pressed again, hence its sketches are painted, and the pencil of p2 is not
    expect([await pressed('p1'), await pressed('p2')]).toEqual(['true', 'false']);
    expect([await boarded('p1'), await boarded('p2')]).toEqual([true, false]);
    const first = before[0]![0]!;
    expect((await pixel(onPage(await view(), first.controlPoints[0]!, first.controlPoints[1]!)))[3]).toBe(255);
    // a sketch that is removed, and a pencil that is released, stay so after the next reload
    await call(`v.undoSketch('p1')`);
    await click(await middle(pencil()));
    await open('pencil.html', false, true);
    expect([await kept('p1'), await kept('p2')]).toEqual([[before[0]![0]], before[1]]);
    expect([await pressed('p1'), await pressed('p2')]).toEqual(['false', 'false']);
    // Reset scene removes every sketch and releases every pencil, and the page then starts without them
    await click(await middle(pencil('p2')));
    await call(`v.store.update((s) => ({ ...s, layout: { ...s.layout, ratio: 0.4 } }))`);
    const initial = `JSON.stringify(v.state) === JSON.stringify(v.scene.initial)`;
    expect(await call(initial)).toBe(false);
    await call(`(window.atClear = [], document.addEventListener('tycho-sketch', (e) => { if (e.detail.change === 'clear') atClear.push(${initial}); }))`);
    await events();
    await call(resetScene);
    await frames();
    expect((await events<SketchEvent>()).map((e) => [e.panel, e.change])).toEqual([
      ['p1', 'clear'],
      ['p2', 'clear'],
    ]);
    // a listener of either event finds the scene in its initial state
    expect(await call(`atClear`)).toEqual([true, true]);
    expect(await call(`v.sketches`)).toEqual({ p1: [], p2: [] });
    expect([await pressed('p1'), await pressed('p2')]).toEqual(['false', 'false']);
    expect(await boarded('p2')).toBe(false);
    await open('pencil.html', false, true);
    expect(await call(`v.sketches`)).toEqual({ p1: [], p2: [] });
    expect(await early()).toEqual([]);
    expect(await call(`Object.keys(localStorage).filter((k) => k.startsWith('tycho:boards:'))`)).toEqual([]);
  }, 60000);

  /** Waits until the viewer has stored what was changed, which it does 300 ms after the last change. */
  const settle = (): Promise<void> => chrome.evaluate(`new Promise((r) => setTimeout(r, 400))`);
  const boardKeys = (): Promise<string[]> => call(`Object.keys(localStorage).filter((k) => k.startsWith('tycho:boards:'))`);
  const square = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0];

  it('saves a pencil that is pressed or released without a change of a sketch', async () => {
    await open('pencil.html');
    await settle();
    await click(await middle(pencil()));
    await open('pencil.html', false, true);
    expect([await pressed(), await boarded()]).toEqual(['true', true]);
    const [cx, cy] = center(await view());
    await drag(arc(cx, cy, 60, 3.3, 6.1));
    await settle();
    await click(await middle(pencil()));
    await open('pencil.html', false, true);
    expect([await pressed(), await boarded()]).toEqual(['false', false]);
    expect(await kept()).toHaveLength(1);
  }, 60000);

  it('leaves a board without a pencil to the page, hence the sketch that a page adds at its start is not doubled by a reload', async () => {
    const counts: number[] = [];
    for (let load = 1; load <= 4; load++) {
      await open('seeded.html', false, load > 1);
      await chrome.evaluate(`(async () => { while (!window.seeded) await new Promise((r) => setTimeout(r, 20)); })()`);
      counts.push((await kept()).length);
      await settle();
    }
    expect(counts).toEqual([1, 1, 1, 1]);
    expect(await boardKeys()).toEqual([]);
    // a viewer without the attribute neither reads nor writes what a viewer with a pencil stored for the same scene
    await open('pencil.html');
    await call(`v.addSketch('p1', [${square}], { controlPoints: true })`);
    const before = await kept();
    await open('page.html', false, true);
    expect(await boardKeys()).toHaveLength(1);
    expect(await call(`v.sketches`)).toEqual({ p1: [], p2: [] });
    expect(await early()).toEqual([]);
    await call(`(v.setBoardMode('p1', 'sketch'), v.addSketch('p1', [${square.map((x) => 2 * x)}], { controlPoints: true }))`);
    await settle();
    await call(resetScene);
    await settle();
    await open('pencil.html', false, true);
    expect(await kept()).toEqual(before);
  }, 60000);

  it('stores and adds again the sketches of the panels with a pencil alone, and presses a stored pencil on these alone', async () => {
    // p1 shows the declared panel v, and p2 the declared panel w, which the attribute names
    await open('pencil-two.html');
    await call(
      `(v.setBoardMode('p1', 'sketch'), v.addSketch('p1', [${square}], { controlPoints: true }), v.addSketch('p2', [${square}], { controlPoints: true }))`,
    );
    await settle();
    const [key] = await boardKeys();
    expect(await call(`JSON.parse(localStorage.getItem('${key}'))`)).toEqual({
      p2: { panel: 'w', axes: [0, 1], pencil: false, sketches: [{ closed: false, points: square }] },
    });
    const record = (panel: string) => ({ panel, axes: [0, 1], pencil: true, sketches: [{ closed: false, points: square }] });
    await chrome.evaluate(`(() => { v.remove(); localStorage.setItem('${key}', ${JSON.stringify(JSON.stringify({ p1: record('v'), p2: record('w') }))}); })()`);
    await open('pencil-two.html', false, true);
    expect([(await kept('p1')).length, await boarded('p1'), await pressed('p1')]).toEqual([0, false, null]);
    expect([(await kept('p2')).length, await boarded('p2'), await pressed('p2')]).toEqual([1, true, 'true']);
    expect((await early()).map((e) => e.panel)).toEqual(['p2']);
    // the same record for the scene of a viewer without the attribute
    await open('pencil.html');
    await call(`v.addSketch('p1', [${square}], { controlPoints: true })`);
    await settle();
    const [other] = await boardKeys();
    await chrome.evaluate(
      `(() => { v.remove(); localStorage.setItem('${other}', ${JSON.stringify(JSON.stringify({ p1: { ...record('v'), sketches: [] } }))}); })()`,
    );
    await open('page.html', false, true);
    expect([await call(`v.sketches`), await boarded('p1'), await pressed('p1')]).toEqual([{ p1: [], p2: [] }, false, null]);
  }, 60000);

  it('does not add the stored sketches to a board that a second load of the scene kept, and not on a kiosk viewer', async () => {
    await open('pencil.html');
    await click(await middle(pencil()));
    const [cx, cy] = center(await view());
    await drag(arc(cx, cy, 60, 3.3, 6.1));
    await click(await middle(pencil()));
    const before = await call<Read[]>(`v.sketches.p1`);
    expect(before).toHaveLength(1);
    // a kiosk viewer of the same scene neither adds the stored sketches nor stores its own
    await open('pencil-kiosk.html', false, true);
    expect(await call(`v.sketches`)).toEqual({ p1: [], p2: [] });
    await call(`v.addSketch('p2', [${square}], { controlPoints: true })`);
    await open('pencil.html', false, true);
    expect([(await kept('p1')).length, (await kept('p2')).length]).toEqual([1, 0]);
    const again = `(async () => {
      const bytes = (kind) => Uint8Array.from(atob(v.querySelector('[data-tycho="' + kind + '"]').textContent), (c) => c.charCodeAt(0));
      await v.load(new TextDecoder().decode(bytes('scene')), bytes('data'));
    })()`;
    // a board whose pencil is released keeps its sketches over a second load, under their ids, and the stored ones are not added to them
    const shown = await call<Read[]>(`v.sketches.p1`);
    await events();
    await chrome.evaluate(again);
    await frames();
    expect(await call(`v.sketches.p1`)).toEqual(shown);
    expect(await events()).toEqual([]);
    // a board whose pencil is pressed, and whose sketches were removed since they were stored, stays without them
    await click(await middle(pencil()));
    await call(`v.clearSketches('p1')`);
    await settle();
    const [key] = await boardKeys();
    const stale = { p1: { panel: 'v', axes: [0, 1], pencil: true, sketches: [{ closed: false, points: square }] } };
    await call(`localStorage.setItem('${key}', ${JSON.stringify(JSON.stringify(stale))})`);
    await events();
    await chrome.evaluate(again);
    await frames();
    expect([await call(`v.sketches.p1`), await pressed()]).toEqual([[], 'true']);
    expect(await events()).toEqual([]);
  }, 60000);

  it('skips what it cannot read of the stored boards, and shows the scene', async () => {
    await open('pencil.html');
    await call(`v.addSketch('p1', [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], { controlPoints: true })`);
    await open('pencil.html', false, true);
    const key = await call<string>(`Object.keys(localStorage).find((k) => k.startsWith('tycho:boards:'))`);
    expect(key).toMatch(/^tycho:boards:[0-9a-f]{8}:\d+$/);
    expect(await call(`JSON.parse(localStorage.getItem('${key}'))`)).toEqual({
      p1: { panel: 'v', axes: [0, 1], pencil: false, sketches: [{ closed: false, points: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0] }] },
    });
    const good = { closed: true, points: [0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0] };
    const stored: unknown[] = [
      '{',
      'null',
      '[1, 2]',
      '{"p1": 5, "p2": {"panel": "v"}}',
      // p1 has a sketch of three control points after a sketch that can be read, p2 is stored for another declared panel, and p9 is not shown
      JSON.stringify({
        p1: { panel: 'v', axes: [0, 1], pencil: true, sketches: [good, { closed: false, points: [0, 0, 0, 1, 0, 0, 1, 1, 0] }, good] },
        p2: { panel: 'w', axes: [0, 1], pencil: true, sketches: [good] },
        p9: { panel: 'v', axes: [0, 1], pencil: true, sketches: [good] },
      }),
      JSON.stringify({
        p1: {
          panel: 'v',
          axes: [0, 1],
          pencil: 'yes',
          sketches: [{ closed: false, points: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, null, 0] }, { points: 'abcdefghijkl' }],
        },
      }),
    ];
    const found: unknown[] = [];
    for (const text of stored) {
      // the viewer is removed before the write, as a viewer that is left stores its boards
      await chrome.evaluate(`(() => { v.remove(); localStorage.setItem('${key}', ${JSON.stringify(text)}); })()`);
      await open('pencil.html', false, true);
      found.push([
        (await kept('p1')).map((s) => [s.closed, s.controlPoints]),
        await kept('p2'),
        await pressed('p1'),
        await pressed('p2'),
        await call(`errors`),
      ]);
    }
    const none = [[], [], 'false', 'false', []];
    expect(found).toEqual([none, none, none, none, [[[true, good.points]], [], 'true', 'false', []], none]);
  }, 60000);

  it('draws, releases the pencil, and resets the scene on a page whose storage throws', async () => {
    await open('blocked.html');
    expect(await call(`(() => { try { return typeof localStorage; } catch (e) { return e.name; } })()`)).toBe('SecurityError');
    await click(await middle(pencil()));
    expect(await pressed()).toBe('true');
    const [cx, cy] = center(await view());
    await drag(arc(cx, cy, 60, 3.3, 6.1));
    expect((await events<SketchEvent>()).pop()).toMatchObject({ change: 'add', live: false });
    // the viewer tries to store the boards 300 ms after a change, and when the page is hidden
    await chrome.evaluate(`new Promise((r) => setTimeout(r, 500))`);
    await chrome.evaluate(`window.dispatchEvent(new Event('pagehide'))`);
    await click(await middle(pencil()));
    expect(await pressed()).toBe('false');
    await call(resetScene);
    await frames();
    expect(await call(`v.sketches`)).toEqual({ p1: [], p2: [] });
    expect(await call(`errors`)).toEqual([]);
  }, 60000);
});
