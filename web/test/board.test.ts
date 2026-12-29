import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Container } from '../src/container';
import { Board, type BoardDetail, type PanelView, type PullDetail, type Sketch, type SketchDetail } from '../src/runtime/board';
import { INTERACTION, mixHex, PALETTES } from '../src/runtime/colors';
import type { PanelAreaRenderer, PanelPlane } from '../src/runtime/renderer';
import { closure, ends, LIVE_SAMPLES, subsample } from '../src/runtime/sketch';
import type { Scene } from '../src/scene';
import { validate } from '../src/validate';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the board test needs Google Chrome, which CI provides at /usr/bin/google-chrome');

type Logged<T> = T & { type: string; frameNo: number };
type PlainSketch = Omit<Sketch, 'controlPoints' | 'knots'> & { controlPoints: number[]; knots: number[] };
type SketchEvent = Logged<Omit<SketchDetail, 'sketch'> & { sketch: PlainSketch | null }>;
type PullEvent = Logged<PullDetail>;

function splineAt(s: Sketch | PlainSketch, u: number): [number, number, number] {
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

function arc(cx: number, cy: number, radius: number | ((a: number) => number), a0: number, a1: number, step = 8): [number, number][] {
  const r = typeof radius === 'number' ? () => radius : radius;
  const count = Math.max(2, Math.ceil((Math.abs(a1 - a0) * r(a0)) / step));
  return Array.from({ length: count + 1 }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / count;
    return [cx + r(a) * Math.cos(a), cy + r(a) * Math.sin(a)];
  });
}

describe('the calls of the board', () => {
  const plane: PanelPlane = {
    view: { x0: -2, x1: 2, y0: -1, y1: 1, w: 800, h: 400, stepX: 1, stepY: 1 },
    rect: { x: 10, y: 20, w: 800, h: 400 },
    frame: 'root',
  };
  type Shown = Record<string, { declared: string; axes: [number, number] | null }>;

  function fake(shown: Shown, at: () => PanelPlane | null = () => plane, kept?: (pid: string, gone: () => boolean) => void) {
    const events: (SketchDetail | PullDetail | BoardDetail)[] = [];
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
      kept,
    });
    return { board, events: events as SketchDetail[], drawn };
  }

  const panels = (): Shown => ({ flat: { declared: 'v', axes: [0, 1] }, side: { declared: 'w', axes: [0, 2] }, solid: { declared: 'u', axes: null } });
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
    expect(() => board.setMode('flat', 'draw' as 'sketch')).toThrow(/"off", "show", "sketch", or "pull"/);
    expect(() => board.close('flat', 7)).toThrow(/does not have a sketch 7/);
    expect(() => board.add('flat', [0, 0, 0, 1, 1])).toThrow(RangeError);
    expect(() => board.add('flat', [0, 0, 0])).toThrow(RangeError);
    expect(() => board.add('flat', [0, 0, 0, NaN, 1, 0])).toThrow(RangeError);
    expect(() => board.add('flat', [0, 0, NaN, 1, 1, 0])).toThrow(RangeError);
    expect(() => board.add('flat', [0, 0, 0, 1, 1, 0, 0, 1, 0, 1, 1, NaN], { controlPoints: true })).toThrow(RangeError);
    expect(() => board.add('flat', [0, 0, 0, 2, 1, 0], { closed: false, pixelsPerUnit: 1e308 })).toThrow(RangeError);
    expect(() => board.add('flat', [0, 0, 0, 2, 1, 0], { closed: false, pixelsPerUnit: Number.MIN_VALUE })).toThrow(RangeError);
    expect(board.sketches.flat).toEqual([]);
    expect(() => board.setPullOrigin('flat', [0, 0])).toThrow(RangeError);
    expect(() => board.setPullOrigin('flat', [0, 0, NaN])).toThrow(RangeError);
    expect(events).toEqual([]);
  });

  it('cannot fit a sketch on a panel that has not been displayed yet, which is not an error of a range', () => {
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
    expect([...sketch.knots]).toEqual([0, 0, 0, ...Array.from({ length: count - 2 }, (_, i) => i), count - 3, count - 3, count - 3]);
    expect(splineAt(sketch, 0)[0]).toBeCloseTo(0.5, 3);
    expect(splineAt(sketch, count - 3)[0]).toBeCloseTo(0.5 * Math.cos(3), 3);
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
    const before = [...returned.controlPoints];
    for (const s of all) {
      s.controlPoints.fill(9);
      s.knots.fill(9);
    }
    const kept = board.sketches.flat![0]!;
    expect([...kept.controlPoints]).toEqual(before);
    expect([...kept.knots.slice(0, 5)]).toEqual([0, 0, 0, 0, 1]);
    board.mark('flat');
    board.mark('flat');
    board.undo('flat');
    expect([...events[1]!.sketch!.controlPoints]).toEqual(before);
    expect(events[1]!.sketch!.knots).toBeInstanceOf(Float64Array);
  });

  it('close a sketch by the closing rule, by the option, and by a call, and leave it open when the option says so', () => {
    const { board, events } = fake(panels());
    const nearly = circle(0.5, 2 * Math.PI - 0.3);
    const ruled = board.add('flat', nearly);
    const step = (2 * Math.PI - 0.3) / 79;
    expect(ruled.closed).toBe(true);
    expect(events[0]!.join).toEqual({
      how: 'gap',
      gap: expect.closeTo(200 * Math.sin(0.15), 9),
      radius: expect.closeTo(0.08 * 79 * 200 * Math.sin(step / 2), 9),
    });
    const count = ruled.controlPoints.length / 3;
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
    expect(board.add('flat', circle(0.5, 3), { closed: true }).closed).toBe(true);
    expect(events[3]!.join).toEqual({
      how: 'forced',
      gap: expect.closeTo(200 * Math.sin(1.5), 9),
      radius: expect.closeTo(0.08 * 79 * 200 * Math.sin(1.5 / 79), 9),
    });
    const open = board.add('flat', circle(0.5, 3));
    const closed = board.close('flat', open.id);
    expect(events[5]).toMatchObject({ change: 'edit', live: false, join: { how: 'button' }, sketch: { id: open.id, closed: true } });
    expect(closed).toEqual(events[5]!.sketch);
    expect(closed).toEqual(board.sketches.flat!.at(-1));
    expect(closed.controlPoints).toBeInstanceOf(Float64Array);
    expect(closed.controlPoints.buffer).not.toBe(events[5]!.sketch!.controlPoints.buffer);
    expect([...closed.knots]).toEqual(Array.from({ length: closed.controlPoints.length / 3 + 7 }, (_, i) => i));
    expect(events[5]!.join!.gap).toBeCloseTo(200 * Math.sin(1.5), 0);
    expect(events[5]!.join!.radius).toBeCloseTo(24, 0);
    events[5]!.join!.gap = 0;
    board.mark('flat');
    board.mark('flat');
    board.undo('flat');
    expect(events[6]).toMatchObject({ change: 'undo', sketch: { id: open.id } });
    expect(events[6]!.join!.gap).toBeGreaterThan(190);
    board.clear('flat');
    board.add('flat', circle(0.5, 3), { closed: true });
    expect(() => board.close('flat', open.id)).toThrow(RangeError);
    const again = board.sketches.flat!.at(-1)!;
    expect(board.close('flat', again.id)).toEqual(again);
    expect(board.sketches.flat!.at(-1)).toEqual(again);
    expect(events).toHaveLength(9);
  });

  it('cut the tail of points that run on beside their start, and give the gap of a closed sketch from the cut', () => {
    const { board, events } = fake(panels());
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
    expect(events[1]!.join!.radius).toBeCloseTo(1.06 * events[0]!.join!.radius, 0);
  });

  it('fit a sketch at the scale that the page gives, also on a panel that has not been displayed yet', () => {
    const drawn = fake(panels()).board.add('flat', circle(0.5, 3));
    const { board, events } = fake(panels(), () => null);
    const given = board.add('flat', circle(0.5, 3), { pixelsPerUnit: [200, 200] });
    expect([...given.controlPoints]).toEqual([...drawn.controlPoints].map((v) => expect.closeTo(v, 9)));
    expect(board.add('flat', circle(0.5, 3), { pixelsPerUnit: 200 }).controlPoints).toEqual(given.controlPoints);
    const wobbly = Array.from({ length: 200 }, (_, i) => [-1.5 + (3 * i) / 199, 0.005 * Math.sin(i / 3), 0]).flat();
    expect(board.add('flat', wobbly, { pixelsPerUnit: 200 }).controlPoints.length / 3).toBe(4);
    expect(board.add('flat', wobbly, { pixelsPerUnit: [200, 4000] }).controlPoints.length / 3).toBeGreaterThan(12);
    const small = circle(0.05, 2 * Math.PI - 0.3);
    events.length = 0;
    expect(board.add('flat', small, { pixelsPerUnit: 200 }).closed).toBe(false);
    expect(board.add('flat', small, { pixelsPerUnit: 2000 }).closed).toBe(true);
    expect(events.map((e) => e.join)).toEqual([null, { how: 'gap', gap: expect.closeTo(200 * Math.sin(0.15), 9), radius: expect.any(Number) }]);
    for (const bad of [0, -200, NaN, Infinity, [200], [200, 0], [200, 200, 200], '200']) {
      expect(() => board.add('flat', small, { pixelsPerUnit: bad as number })).toThrow(RangeError);
    }
    expect(() => board.add('flat', small)).toThrow(/has not been displayed yet/);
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
    const ring = circle(0.5, 2 * Math.PI - 0.1, 8);
    expect(board.add('flat', ring, { controlPoints: true })).toMatchObject({ closed: false, controlPoints: Float64Array.from(ring) });
    expect([...board.add('flat', ring, { controlPoints: true, closed: true }).knots]).toEqual(Array.from({ length: 15 }, (_, i) => i));
    expect(board.add('flat', ring, { controlPoints: true, pixelsPerUnit: -1 }).controlPoints).toEqual(Float64Array.from(ring));
    expect(() => board.add('flat', circle(0.5, 2, 3), { controlPoints: true })).toThrow(/four points or more/);
    expect(() => board.add('flat', [...ring, 1], { controlPoints: true })).toThrow(RangeError);
    expect(() => board.add('flat', [...ring.slice(0, 10), NaN, 0], { controlPoints: true })).toThrow(/finite numbers/);
    expect(() => board.add('solid', ring, { controlPoints: true })).toThrow(RangeError);
    const small = board.add('flat', circle(0.5, 3, 4), { controlPoints: true });
    expect(() => board.close('flat', small.id)).toThrow(/has not been displayed yet/);
  });

  it('fit a sketch at the scale of its panel, hence with more control points where a wobble is larger on the screen', () => {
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
    expect(sketch.controlPoints[2]).toBeCloseTo(7, 6);
    expect(new Set([...sketch.controlPoints].filter((_, i) => i % 3 === 0).map((v) => v.toFixed(3))).size).toBeGreaterThan(1);
  });

  it('remove every sketch with clear', () => {
    const { board, events } = fake(panels());
    board.add('flat', circle(0.5, 3));
    board.add('flat', circle(0.7, 2));
    board.clear('flat');
    expect(events[2]).toEqual({ panel: 'flat', change: 'clear', live: false, sketch: null, join: null, error: 0 });
    expect(board.sketches.flat).toEqual([]);
    board.clear('flat');
    expect(events).toHaveLength(3);
  });

  it('leave the left button to the camera in the mode show, as in the mode off, and do not send an event for a mode that they set', () => {
    const { board, events, drawn } = fake(panels());
    for (const [mode, taken] of [
      ['show', false],
      ['sketch', true],
      ['show', false],
      ['pull', true],
      ['off', false],
    ] as const) {
      board.setMode('flat', mode);
      expect(board.mode('flat'), mode).toBe(mode);
      expect(drawn.get('flat'), mode).toBe(taken);
    }
    expect(events).toEqual([]);
    board.setMode('flat', 'show');
    board.tell('flat');
    expect(events).toEqual([{ panel: 'flat', mode: 'show' }]);
  });

  it('tell for each kept state whether its board was dropped, also when the panel has a new board', () => {
    const shown = panels();
    const states: (() => boolean)[] = [];
    const { board } = fake(shown, undefined, (_, gone) => states.push(gone));
    const gone = () => states.map((state) => state());
    board.add('side', circle(0.5, 3));
    board.mark('side');
    board.keep();
    expect(gone()).toEqual([false]);
    shown.side = { declared: 'w', axes: null };
    board.keep();
    expect(gone()).toEqual([true]);
    shown.side = { declared: 'w', axes: [0, 2] };
    board.keep();
    board.add('side', circle(0.3, 3));
    board.mark('side');
    expect(gone()).toEqual([true, false]);
    delete shown.side;
    board.keep();
    expect(gone()).toEqual([true, true]);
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
    expect(drawn.get('flat')).toBe(false);
    expect(events.slice(2)).toEqual([{ panel: 'flat', mode: 'off' }]);
    board.add('flat', circle(0.5, 3));
    events.length = 0;
    shown.flat = { declared: 'v', axes: [0, 2] };
    board.keep();
    expect(board.sketches).toEqual({ flat: [] });
    expect(events).toEqual([{ panel: 'flat', ...gone }]);
  });
});

const drawnPlane: PanelPlane = {
  view: { x0: -2, x1: 2, y0: -1, y1: 1, w: 800, h: 400, stepX: 1, stepY: 1 },
  rect: { x: 10, y: 20, w: 800, h: 400 },
  frame: 'root',
};
const drawnPanels = {
  flat: { declared: 'v', axes: [0, 1] as [number, number] },
  side: { declared: 'w', axes: [0, 2] as [number, number] },
  solid: { declared: 'u', axes: null },
};

function drawing(heard: (detail: SketchDetail) => void = () => undefined) {
  const events: SketchDetail[] = [];
  const renderer = { plane: (pid: string) => (pid === 'solid' ? null : drawnPlane), setBoard: () => undefined } as unknown as PanelAreaRenderer;
  const board = new Board({
    renderer: () => renderer,
    panels: () => Object.keys(drawnPanels),
    shown: (pid) => drawnPanels[pid as keyof typeof drawnPanels] ?? null,
    inert: () => false,
    invalidate: () => undefined,
    emit: (_type, detail) => {
      events.push(detail as SketchDetail);
      heard(detail as SketchDetail);
    },
  });
  const handlers = new Map<string, (ev: PointerEvent) => void>();
  board.listen({
    addEventListener: (type: string, handler: (ev: PointerEvent) => void) => handlers.set(type, handler),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000 }),
    offsetWidth: 1000,
    setPointerCapture: () => undefined,
  } as unknown as HTMLElement);
  const pointer = (type: 'down' | 'move' | 'up' | 'cancel', [x, y]: [number, number], pid = 'flat', more: Partial<PointerEvent> = {}): void =>
    handlers.get(`pointer${type}`)!({
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      button: 0,
      shiftKey: false,
      clientX: drawnPlane.rect.x + ((x - drawnPlane.view.x0) / (drawnPlane.view.x1 - drawnPlane.view.x0)) * drawnPlane.rect.w,
      clientY: drawnPlane.rect.y + ((drawnPlane.view.y1 - y) / (drawnPlane.view.y1 - drawnPlane.view.y0)) * drawnPlane.rect.h,
      target: { closest: () => ({ parentElement: { dataset: { id: pid } } }) },
      ...more,
    } as unknown as PointerEvent);
  const stroke = (path: [number, number][], end: 'up' | 'cancel' = 'up', pid = 'flat', more: Partial<PointerEvent> = {}): void => {
    pointer('down', path[0]!, pid, more);
    for (const at of path.slice(1)) pointer('move', at, pid, more);
    pointer(end, path[path.length - 1]!, pid, more);
  };
  const pointOf = (index: number, pid = 'flat'): [number, number] => {
    const s = board.sketches[pid]![index]!;
    return [s.controlPoints[0]!, s.controlPoints[pid === 'flat' ? 1 : 2]!];
  };
  const dragPoint = (index: number, by: [number, number], end: 'up' | 'cancel' = 'up', pid = 'flat'): void => {
    const [x, y] = pointOf(index, pid);
    stroke([[x, y], ...Array.from({ length: 5 }, (_, i): [number, number] => [x + (by[0] * (i + 1)) / 5, y + (by[1] * (i + 1)) / 5])], end, pid);
  };
  board.setMode('flat', 'sketch');
  return { board, events, pointer, stroke, dragPoint };
}

const line = (y: number, x0 = -1.5, x1 = 1.5): [number, number][] => Array.from({ length: 40 }, (_, i) => [x0 + ((x1 - x0) * i) / 39, y]);
const ring = (radius: number, a1: number, count = 80): number[] =>
  Array.from({ length: count }, (_, i) => [radius * Math.cos((a1 * i) / (count - 1)), radius * Math.sin((a1 * i) / (count - 1)), 0]).flat();

describe('the sketch history of a board', () => {
  it('keeps one state for each stroke and each drag of a control point, to which undo goes back and from which redo returns', () => {
    const { board, events, stroke, dragPoint } = drawing();
    expect(board.history('flat')).toEqual({ undo: 0, redo: 0, at: 0 });
    const states = [{ sketches: board.sketches.flat!, history: board.history('flat') }];
    const keep = (): number => states.push({ sketches: board.sketches.flat!, history: board.history('flat') });
    stroke(line(0.5));
    keep();
    stroke(line(-0.5));
    keep();
    dragPoint(0, [0.1, 0.2]);
    keep();
    expect(states.map((s) => s.sketches.length)).toEqual([0, 1, 2, 2]);
    expect(states.map((s) => [s.history.undo, s.history.redo])).toEqual([
      [0, 0],
      [1, 0],
      [2, 0],
      [3, 0],
    ]);
    expect(new Set(states.map((s) => s.history.at)).size).toBe(4);
    expect(states[3]!.sketches[0]).not.toEqual(states[2]!.sketches[0]);
    expect(states[3]!.sketches[1]).toEqual(states[2]!.sketches[1]);
    events.length = 0;
    for (const k of [2, 1, 0]) {
      board.undo('flat');
      expect(board.sketches.flat, `undo to ${k}`).toEqual(states[k]!.sketches);
      expect(board.history('flat'), `undo to ${k}`).toEqual({ undo: k, redo: 3 - k, at: states[k]!.history.at });
    }
    board.undo('flat');
    expect(board.history('flat')).toEqual({ undo: 0, redo: 3, at: 0 });
    for (const k of [1, 2, 3]) {
      board.redo('flat');
      expect(board.sketches.flat, `redo to ${k}`).toEqual(states[k]!.sketches);
      expect(board.history('flat'), `redo to ${k}`).toEqual({ undo: k, redo: 3 - k, at: states[k]!.history.at });
    }
    board.redo('flat');
    expect(board.history('flat')).toEqual(states[3]!.history);
    expect(events.map((e) => [e.change, e.live, e.sketch?.id ?? null])).toEqual([
      ['undo', false, states[2]!.sketches[1]!.id],
      ['undo', false, states[1]!.sketches[0]!.id],
      ['undo', false, null],
      ['redo', false, states[1]!.sketches[0]!.id],
      ['redo', false, states[2]!.sketches[1]!.id],
      ['redo', false, states[3]!.sketches[0]!.id],
    ]);
    expect(events[2]).toEqual({ panel: 'flat', change: 'undo', live: false, sketch: null, join: null, error: 0 });
    expect(events[5]!.sketch).toEqual(states[3]!.sketches[0]);
  });

  it('names the present state before the event of a gesture is sent', () => {
    const seen: number[] = [];
    const { board, stroke } = drawing((detail) => {
      if (!detail.live) seen.push(board.history('flat').at);
    });
    stroke(line(0.5));
    expect(seen).toEqual([board.history('flat').at]);
    expect(seen[0]).not.toBe(0);
  });

  it('keeps no state for a stroke that is cancelled or has fewer than three samples, for a press on a control point without a move, and for a cancelled drag', () => {
    const { board, stroke, dragPoint, pointer } = drawing();
    stroke(line(0.5));
    const before = { sketches: board.sketches.flat, history: board.history('flat') };
    stroke(line(-0.5), 'cancel');
    stroke([
      [0, -0.5],
      [0.004, -0.5],
    ]);
    dragPoint(0, [0, 0]);
    dragPoint(0, [0.2, 0.2], 'cancel');
    pointer('down', [0, -0.5]);
    for (const at of line(-0.5).slice(1, 20)) pointer('move', at);
    board.setMode('flat', 'show');
    board.setMode('flat', 'sketch');
    expect({ sketches: board.sketches.flat, history: board.history('flat') }).toEqual(before);
  });

  it('keeps a close by the page in the state that undo goes back to after the next stroke', () => {
    const { board, stroke } = drawing();
    stroke(line(0.5));
    board.close('flat', board.sketches.flat![0]!.id);
    const closed = board.sketches.flat;
    stroke(line(-0.5));
    board.undo('flat');
    expect(board.sketches.flat).toEqual(closed);
    expect(board.sketches.flat![0]!.closed).toBe(true);
  });

  it('drops the states that redo would return to at a new gesture', () => {
    const { board, stroke } = drawing();
    stroke(line(0.5));
    stroke(line(0));
    stroke(line(-0.5));
    board.undo('flat');
    board.undo('flat');
    expect(board.history('flat')).toMatchObject({ undo: 1, redo: 2 });
    stroke(line(0.8));
    const after = board.history('flat');
    expect(after).toMatchObject({ undo: 2, redo: 0 });
    const sketches = board.sketches.flat;
    board.redo('flat');
    expect([board.sketches.flat, board.history('flat')]).toEqual([sketches, after]);
  });

  it('keeps 100 states to go back to, hence 101 drags leave 100 undos', () => {
    const { board, stroke, dragPoint } = drawing();
    stroke(line(0));
    const first = board.sketches.flat;
    dragPoint(0, [0, 0.03]);
    const second = board.sketches.flat;
    for (let k = 1; k <= 100; k++) dragPoint(0, [0, k % 2 === 1 ? -0.03 : 0.03]);
    expect(board.history('flat')).toMatchObject({ undo: 100, redo: 0 });
    for (let k = 0; k < 100; k++) board.undo('flat');
    expect(board.history('flat')).toMatchObject({ undo: 0, redo: 100 });
    expect(board.sketches.flat).toEqual(second);
    expect(board.sketches.flat).not.toEqual(first);
    board.undo('flat');
    expect(board.sketches.flat).toEqual(second);
  });

  it('takes a call of the page into the present state, and keeps it as a state of its own after markSketchHistory', () => {
    const { board, stroke, events } = drawing();
    const a = board.add('flat', ring(0.5, 3));
    expect(board.history('flat')).toEqual({ undo: 0, redo: 0, at: 0 });
    const marked = board.mark('flat');
    expect(marked).not.toBe(0);
    expect(board.history('flat')).toEqual({ undo: 1, redo: 0, at: marked });
    expect(events.map((e) => e.change)).toEqual(['add']);
    const b = board.add('flat', ring(0.3, 2));
    board.close('flat', b.id);
    const called = board.sketches.flat!;
    expect(board.history('flat')).toEqual({ undo: 1, redo: 0, at: marked });
    stroke(line(-0.8));
    expect(board.history('flat')).toMatchObject({ undo: 2, redo: 0 });
    board.undo('flat');
    expect(board.sketches.flat).toEqual(called);
    expect(board.history('flat')).toEqual({ undo: 1, redo: 1, at: marked });
    board.undo('flat');
    expect(board.sketches.flat).toEqual([]);
    expect(board.history('flat')).toEqual({ undo: 0, redo: 2, at: 0 });
    board.redo('flat');
    expect(board.sketches.flat).toEqual(called);
    board.clear('flat');
    board.undo('flat');
    board.redo('flat');
    expect(board.sketches.flat).toEqual([]);
    expect(board.history('flat')).toEqual({ undo: 1, redo: 1, at: marked });
    board.undo('flat');
    const again = board.add('flat', ring(0.5, 3));
    expect(again.id).not.toBe(a.id);
    const second = board.mark('flat');
    const third = board.mark('flat');
    expect(new Set([0, marked, second, third]).size).toBe(4);
    expect(board.history('flat')).toEqual({ undo: 2, redo: 0, at: third });
    board.undo('flat');
    expect(board.sketches.flat).toEqual([again]);
    expect(board.history('flat')).toEqual({ undo: 1, redo: 1, at: second });
    board.undo('flat');
    expect(board.sketches.flat).toEqual([]);
  });

  it('starts at the present sketches after forget, hence the first undo goes back to a sketch that was added before it', () => {
    const { board } = drawing();
    const { id } = board.add('flat', ring(0.5, 3));
    board.forget('flat');
    const opened = board.sketches.flat;
    board.set('flat', id, ring(0.8, 3));
    board.mark('flat');
    const changed = board.sketches.flat;
    board.undo('flat');
    expect(board.sketches.flat).toEqual(opened);
    expect(board.history('flat')).toMatchObject({ undo: 0, redo: 1 });
    board.redo('flat');
    expect(board.sketches.flat).toEqual(changed);
  });

  it('keeps the history of each board apart, and gives a board without a state the name 0, also after its history is dropped', () => {
    const { board, stroke } = drawing();
    board.setMode('side', 'sketch');
    stroke(line(0.5));
    stroke(line(0.5), 'up', 'side');
    stroke(line(-0.5), 'up', 'side');
    expect([board.history('flat').undo, board.history('side').undo]).toEqual([1, 2]);
    expect(board.history('flat').at).not.toBe(board.history('side').at);
    board.undo('side');
    expect([board.sketches.flat!.length, board.sketches.side!.length]).toEqual([1, 1]);
    board.forget('side');
    expect(board.history('side')).toEqual({ undo: 0, redo: 0, at: 0 });
    expect(board.sketches.side).toHaveLength(1);
    expect(board.history('flat')).toMatchObject({ undo: 1, redo: 0 });
  });

  it('throws a RangeError for a panel that is not shown and for a panel with a 3d camera', () => {
    const { board } = drawing();
    for (const call of [board.history, board.mark, board.undo, board.redo, board.forget]) {
      expect(() => call.call(board, 'nowhere')).toThrow(RangeError);
      expect(() => call.call(board, 'solid')).toThrow(/3d camera/);
    }
  });
});

describe('the options of a board, and the calls that replace and sample a sketch', () => {
  const loop: [number, number][] = Array.from({ length: 60 }, (_, i) => [0.5 * Math.cos((6.2 * i) / 59), 0.5 * Math.sin((6.2 * i) / 59)]);
  const final = (events: SketchDetail[]): string[] => events.filter((e) => !e.live).map((e) => e.change);

  it('keep one sketch on a board with the option single, where a stroke and addSketch replace the sketches as one state and with one event', () => {
    const { board, events, stroke } = drawing();
    board.setMode('flat', 'sketch', { single: true });
    stroke(line(0.5));
    const first = board.sketches.flat!;
    stroke(line(-0.5));
    const second = board.sketches.flat!;
    expect([first.length, second.length]).toEqual([1, 1]);
    expect(second[0]!.id).not.toBe(first[0]!.id);
    expect(final(events)).toEqual(['add', 'add']);
    expect(board.history('flat')).toMatchObject({ undo: 2, redo: 0 });
    board.undo('flat');
    expect(board.sketches.flat).toEqual(first);
    board.redo('flat');
    events.length = 0;
    const added = board.add('flat', ring(0.3, 2));
    expect(board.sketches.flat).toEqual([added]);
    expect(final(events)).toEqual(['add']);
    stroke(line(0.2), 'cancel');
    expect(board.sketches.flat).toEqual([added]);
  });

  it('keep each option until it is set again, also when the mode stays, and across a change of mode', () => {
    const { board, stroke } = drawing();
    board.setMode('flat', 'sketch', { single: true });
    board.setMode('flat', 'show');
    board.setMode('flat', 'sketch', { closingRule: false });
    stroke(line(0.5));
    stroke(loop);
    expect(board.sketches.flat!.map((s) => s.closed)).toEqual([false]);
    board.setMode('flat', 'sketch', { single: false });
    stroke(loop.map(([x, y]): [number, number] => [x + 1, y]));
    expect(board.sketches.flat!.map((s) => s.closed)).toEqual([false, false]);
    board.setMode('flat', 'sketch', { closingRule: true });
    stroke(loop.map(([x, y]): [number, number] => [x - 1, y]));
    expect(board.sketches.flat!.map((s) => s.closed)).toEqual([false, false, true]);
    board.setMode('flat', 'sketch', {});
    board.forget('flat');
    board.keep();
    board.setMode('flat', 'sketch', { single: true });
    stroke(line(-0.8));
    expect(board.sketches.flat).toHaveLength(1);
  });

  it('leave every stroke open without the closing rule, and the points of addSketch too unless the option closed is true', () => {
    const { board, events, stroke } = drawing();
    board.setMode('flat', 'sketch', { closingRule: false });
    stroke(loop);
    expect(events.at(-1)).toMatchObject({ change: 'add', live: false, join: null, sketch: { closed: false } });
    const points = loop.flatMap(([x, y]) => [x, y, 0]);
    expect(board.add('flat', points).closed).toBe(false);
    expect(board.add('flat', points, { closed: true }).closed).toBe(true);
    expect(events.at(-1)!.join).toMatchObject({ how: 'gap' });
    board.setMode('side', 'sketch');
    expect(
      board.add(
        'side',
        loop.flatMap(([x, y]) => [x, 0, y]),
      ).closed,
    ).toBe(true);
  });

  it('take the mode sketch as show while the option pencil is false, and keep the sketches', () => {
    const { board, stroke } = drawing();
    stroke(line(0.5));
    board.setMode('flat', 'sketch', { pencil: false });
    expect([board.mode('flat'), board.pencil('flat')]).toEqual(['show', false]);
    board.setMode('flat', 'sketch');
    expect(board.mode('flat')).toBe('show');
    expect(board.sketches.flat).toHaveLength(1);
    board.setMode('flat', 'sketch', { pencil: true });
    expect([board.mode('flat'), board.pencil('flat')]).toEqual(['sketch', true]);
    expect(board.pencil('side')).toBe(true);
    expect(() => board.setMode('flat', 'show', { pencil: 'no' } as never)).toThrow(/pencil/);
  });

  it('throw a RangeError for an option that is not true or false, and then leave the mode and the options as they were', () => {
    const { board, stroke } = drawing();
    board.setMode('flat', 'sketch', { single: true });
    for (const options of [{ single: 1 }, { closingRule: 'no' }, { single: null }]) {
      expect(() => board.setMode('flat', 'show', options as never), JSON.stringify(options)).toThrow(RangeError);
    }
    expect(() => board.setMode('flat', 'show', { single: false, closingRule: 0 } as never)).toThrow(/closingRule/);
    expect(board.mode('flat')).toBe('sketch');
    stroke(line(0.5));
    stroke(line(-0.5));
    expect(board.sketches.flat).toHaveLength(1);
  });

  it('start a stroke only where the option canStart allows it, and leave the board as it was after a press elsewhere', () => {
    const { board, events, stroke, dragPoint } = drawing();
    const pointOf = (i: number): [number, number] => [board.sketches.flat![0]!.controlPoints[3 * i]!, board.sketches.flat![0]!.controlPoints[3 * i + 1]!];
    const asked: [number[], string][] = [];
    const canStart = (point: Float64Array, pointerType: string): boolean => {
      asked.push([Array.from(point), pointerType]);
      return point[1]! > 0;
    };
    board.setMode('flat', 'sketch', { single: true, canStart });
    stroke(line(0.5));
    const kept = board.sketches.flat!;
    expect(kept).toHaveLength(1);
    expect(asked[0]).toEqual([[-1.5, 0.5, 0], 'mouse']);
    const history = board.history('flat');
    events.length = 0;
    stroke(line(-0.5));
    expect(board.sketches.flat).toEqual(kept);
    expect(board.history('flat')).toEqual(history);
    expect(events).toEqual([]);
    dragPoint(0, [0, -0.8]);
    expect(board.sketches.flat![0]!.controlPoints[1]).toBeCloseTo(-0.3, 6);
    stroke(line(0.4), 'up', 'flat', { pointerType: 'touch' } as Partial<PointerEvent>);
    expect(asked.at(-1)![1]).toBe('touch');
    expect(board.sketches.flat![0]!.id).not.toBe(kept[0]!.id);
    board.setMode('flat', 'sketch', {});
    stroke(line(-0.6));
    expect(board.sketches.flat![0]!.controlPoints[1]).toBeCloseTo(0.4, 6);
    board.setMode('flat', 'sketch', { canStart: null });
    stroke(line(-0.6));
    expect(board.sketches.flat![0]!.controlPoints[1]).toBeCloseTo(-0.6, 6);
    board.setMode('flat', 'sketch', { canStart: () => false });
    stroke([pointOf(0)], 'up', 'flat', { shiftKey: true } as Partial<PointerEvent>);
    expect(board.selection('flat')).not.toBeNull();
    stroke(line(-0.9));
    expect(board.selection('flat')).toBeNull();
    expect(() => board.setMode('flat', 'sketch', { canStart: true } as never)).toThrow(/canStart/);
  });

  it('show the default cursor while canStart is set, over a place where a press neither starts a stroke nor drags', () => {
    const { board, pointer } = drawing();
    const classes = new Set<string>();
    board.attach('flat', {
      classList: { toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c)), remove: (c: string) => classes.delete(c) },
    } as never);
    board.add('flat', [-1, -0.5, 0, -0.5, -0.5, 0, 0, -0.5, 0, 0.5, -0.5, 0], { controlPoints: true });
    pointer('move', [0, -0.2]);
    expect(classes.has('nostart')).toBe(false);
    board.setMode('flat', 'sketch', { canStart: (point) => point[1]! > 0 });
    pointer('move', [0, 0.2]);
    expect(classes.has('nostart')).toBe(false);
    pointer('move', [0, -0.2]);
    expect(classes.has('nostart')).toBe(true);
    pointer('move', [-0.5, -0.5]);
    expect(classes.has('nostart')).toBe(false);
    pointer('move', [0, -0.2]);
    board.setMode('flat', 'show');
    expect(classes.has('nostart')).toBe(false);
  });

  it('display the curve of a sketch as a translucent band of 10 px with the option sketchStyle band, and as a line of 2.75 px by default', () => {
    const { board, stroke } = drawing();
    stroke(line(0.5));
    const strokes = (theme: (typeof PALETTES)['dark' | 'light']): { width: number; style: string; dash: number }[] => {
      const out: { width: number; style: string; dash: number }[] = [];
      let dash: number[] = [];
      const g = new Proxy({ lineWidth: 1, strokeStyle: '', fillStyle: '' } as Record<string, unknown>, {
        get: (t, key: string) =>
          key in t
            ? t[key]
            : key === 'setLineDash'
              ? (d: number[]) => (dash = d)
              : key === 'stroke'
                ? () => out.push({ width: t.lineWidth as number, style: String(t.strokeStyle), dash: dash.length })
                : () => undefined,
        set: (t, key: string, v) => ((t[key] = v), true),
      });
      board.paint(g as unknown as CanvasRenderingContext2D, { ...theme, sketch: '#60a5fa' });
      return out.filter((s) => s.dash === 0 && s.width > 1.5);
    };
    expect(strokes(PALETTES.dark).map((s) => s.width)).toEqual(expect.arrayContaining([2.75]));
    board.setMode('flat', 'sketch', { sketchStyle: 'band' });
    const dark = strokes(PALETTES.dark).filter((s) => s.width === 10);
    expect(dark).toHaveLength(1);
    expect(dark[0]!.style.replace(/\s/g, '')).toBe('rgba(96,165,250,0.35)');
    expect(strokes(PALETTES.dark).some((s) => s.width === 2.75)).toBe(false);
    expect(
      strokes(PALETTES.light)
        .find((s) => s.width === 10)!
        .style.replace(/\s/g, ''),
    ).toBe('rgba(96,165,250,0.25)');
    board.setMode('flat', 'sketch', {});
    expect(strokes(PALETTES.dark).some((s) => s.width === 10)).toBe(true);
    expect(() => board.setMode('flat', 'sketch', { sketchStyle: 'dots' } as never)).toThrow(/sketchStyle/);
  });

  it('replace the points of a sketch with setSketch, which keeps its id, its place among the sketches, and the active sketch', () => {
    const { board, events, stroke } = drawing();
    stroke(line(0.5));
    stroke(line(0));
    stroke(line(-0.5));
    const [a, b, c] = board.sketches.flat!;
    const history = board.history('flat');
    events.length = 0;
    const fitted = board.set('flat', b!.id, ring(0.4, 6.2));
    expect(fitted).toMatchObject({ id: b!.id, closed: true });
    expect(board.sketches.flat).toEqual([a, fitted, c]);
    expect(events).toEqual([
      { panel: 'flat', change: 'edit', live: false, sketch: fitted, join: expect.objectContaining({ how: 'gap' }), error: expect.any(Number) },
    ]);
    expect(board.history('flat')).toEqual(history);
    const exact = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0];
    const taken = board.set('flat', b!.id, exact, { controlPoints: true });
    expect([taken.id, taken.closed, [...taken.controlPoints]]).toEqual([b!.id, false, exact]);
    expect(board.set('flat', b!.id, ring(0.4, 6.2), { closed: false }).closed).toBe(false);
    const marked = board.mark('flat');
    board.set('flat', a!.id, exact, { controlPoints: true, closed: true });
    board.undo('flat');
    expect(board.sketches.flat).toEqual([a, b, c]);
    board.redo('flat');
    expect(board.history('flat').at).toBe(marked);
    expect(board.sketches.flat!.map((s) => [s.id, s.closed])).toEqual([
      [a!.id, true],
      [b!.id, false],
      [c!.id, false],
    ]);
    stroke(line(0.8));
    board.undo('flat');
    expect(board.sketches.flat!.map((s) => s.id)).toEqual([a!.id, b!.id, c!.id]);
  });

  it('throw a RangeError from setSketch for an unknown sketch and for points that addSketch refuses, and then leave the sketch as it was', () => {
    const { board, events, stroke } = drawing();
    stroke(line(0.5));
    const kept = board.sketches.flat;
    events.length = 0;
    expect(() => board.set('flat', 999, ring(0.4, 3))).toThrow(/does not have a sketch 999/);
    expect(() => board.set('side', kept![0]!.id, ring(0.4, 3))).toThrow(RangeError);
    expect(() => board.set('flat', kept![0]!.id, [0, 0, 0])).toThrow(RangeError);
    expect(() => board.set('flat', kept![0]!.id, [0, 0, 0, 1, NaN, 0])).toThrow(RangeError);
    expect(() => board.set('flat', kept![0]!.id, ring(0.4, 3), { pixelsPerUnit: -1 })).toThrow(RangeError);
    expect(() => board.set('solid', 1, ring(0.4, 3))).toThrow(/3d camera/);
    expect(board.sketches.flat).toEqual(kept);
    expect(events).toEqual([]);
  });

  it('cancels the drag of a control point of the panel at setSketch, hence the release does not move the new points', () => {
    const { board, pointer } = drawing();
    const exact = [0, 0, 0, 1, 0, 0, 1, 0.5, 0, 0, 0.5, 0];
    const s = board.add('flat', exact, { controlPoints: true });
    const history = board.history('flat');
    pointer('down', [0, 0]);
    pointer('move', [0.2, 0.2]);
    const moved = exact.map((v, i) => (i % 3 === 2 ? 0 : v - 0.5));
    board.set('flat', s.id, moved, { controlPoints: true });
    pointer('move', [0.3, 0.3]);
    pointer('up', [0.3, 0.3]);
    expect([...board.sketches.flat![0]!.controlPoints]).toEqual(moved);
    expect(board.history('flat')).toEqual(history);
  });

  it('sample a sketch along its curve in x, y, and z, an open one from end to end and a closed one once around', () => {
    const { board } = drawing();
    const open = board.add('flat', Array.from({ length: 80 }, (_, i) => [-1.5 + (3 * i) / 79, 0.4 * Math.sin(i / 6), 0]).flat());
    const n = open.controlPoints.length / 3;
    expect(n).toBeGreaterThan(5);
    const sampled = board.sampleOf('flat', open.id);
    expect(sampled).toBeInstanceOf(Float64Array);
    expect(sampled.length).toBe(3 * ((n - 3) * 16 + 1));
    for (const i of [0, 1, 16, 17, (n - 3) * 16]) {
      const at = splineAt(open, i / 16);
      for (let k = 0; k < 3; k++) expect(sampled[3 * i + k], `sample ${i}, coordinate ${k}`).toBeCloseTo(at[k]!, 12);
    }
    expect([...sampled.slice(0, 3)]).toEqual([...open.controlPoints.slice(0, 3)].map((v) => expect.closeTo(v, 12)));
    expect(board.sampleOf('flat', open.id, 2).length).toBe(3 * ((n - 3) * 2 + 1));
    expect(board.sampleOf('flat', open.id)).not.toBe(board.sampleOf('flat', open.id));
    board.setMode('side', 'off');
    const closed = board.add(
      'side',
      ring(0.5, 6.2).map((_, i, all) => (i % 3 === 1 ? 0 : i % 3 === 2 ? all[i - 1]! : all[i]!)),
    );
    const m = closed.controlPoints.length / 3;
    const around = board.sampleOf('side', closed.id, 4);
    expect(closed.closed).toBe(true);
    expect(around.length).toBe(3 * 4 * m);
    for (const i of [0, 1, 5, 4 * m - 1]) {
      const at = splineAt(closed, 3 + i / 4);
      for (let k = 0; k < 3; k++) expect(around[3 * i + k], `sample ${i}, coordinate ${k}`).toBeCloseTo(at[k]!, 12);
    }
    expect(around.filter((_, i) => i % 3 === 1).every((v) => v === 0)).toBe(true);
    expect(Math.hypot(around[0]! - around[3 * (4 * m - 1)]!, around[2]! - around[3 * (4 * m - 1) + 2]!)).toBeGreaterThan(1e-3);
  });

  it('throw a RangeError from sampleSketch for an unknown sketch and for a count per span that is not a positive whole number', () => {
    const { board } = drawing();
    const s = board.add('flat', ring(0.5, 3));
    expect(() => board.sampleOf('flat', 999)).toThrow(/does not have a sketch 999/);
    expect(() => board.sampleOf('side', s.id)).toThrow(RangeError);
    expect(() => board.sampleOf('solid', s.id)).toThrow(/3d camera/);
    for (const perSpan of [0, -1, 1.5, NaN, Infinity]) expect(() => board.sampleOf('flat', s.id, perSpan), String(perSpan)).toThrow(RangeError);
  });
});

describe('the selection of control points on a board', () => {
  const SHIFT = { shiftKey: true };
  const row = (y: number, count = 5): number[] => Array.from({ length: count }, (_, i) => [-1 + (2 * i) / (count - 1), y, 0]).flat();
  const at = (x: number, y: number, dx = 0, dy = 0): [number, number][] =>
    Array.from({ length: 6 }, (_, i): [number, number] => [x + (dx * i) / 5, y + (dy * i) / 5]);
  const click = (x: number, y: number): [number, number][] => [[x, y]];

  function two() {
    const made = drawing();
    const upper = made.board.add('flat', row(0.5), { controlPoints: true });
    const lower = made.board.add('flat', row(-0.5), { controlPoints: true });
    made.events.length = 0;
    return { ...made, upper, lower, history: made.board.history('flat') };
  }

  it('adds a control point to the selection with Shift and a click, and removes it with a second one', () => {
    const { board, stroke, upper, lower, events, history } = two();
    expect(board.selection('flat')).toBeNull();
    stroke(click(-0.5, 0.5), 'up', 'flat', SHIFT);
    expect(board.selection('flat')).toEqual({ id: upper.id, points: [1] });
    stroke(click(0.5, 0.52), 'up', 'flat', SHIFT);
    expect(board.selection('flat')).toEqual({ id: upper.id, points: [1, 3] });
    stroke(click(-0.5, 0.5), 'up', 'flat', SHIFT);
    expect(board.selection('flat')).toEqual({ id: upper.id, points: [3] });
    stroke(click(0, -0.5), 'up', 'flat', SHIFT);
    expect(board.selection('flat')).toEqual({ id: lower.id, points: [2] });
    stroke(click(0, -0.5), 'up', 'flat', SHIFT);
    expect(board.selection('flat')).toBeNull();
    expect(events).toEqual([]);
    expect(board.history('flat')).toEqual(history);
    expect(board.sketches.flat).toEqual([upper, lower]);
  });

  it('selects the control points of one sketch inside a rectangle that is dragged with Shift from empty space', () => {
    const { board, stroke, upper, lower, events, history } = two();
    stroke(at(-0.7, 0.8, 0.9, -0.6), 'up', 'flat', SHIFT);
    expect(board.selection('flat')).toEqual({ id: upper.id, points: [1, 2] });
    stroke(at(0.3, 0.8, 0.9, -0.6), 'up', 'flat', SHIFT);
    expect(board.selection('flat')).toEqual({ id: upper.id, points: [1, 2, 3, 4] });
    stroke(at(-1.2, 0.8, 0.9, -1.6), 'up', 'flat', SHIFT);
    expect(board.selection('flat')).toEqual({ id: upper.id, points: [0, 1, 2, 3, 4] });
    stroke(click(1, -0.5));
    expect(board.selection('flat')).toBeNull();
    stroke(at(-1.2, 0.8, 0.9, -1.6), 'up', 'flat', SHIFT);
    expect(board.selection('flat')).toEqual({ id: lower.id, points: [0, 1] });
    stroke(at(-1.2, 0.8, 0.9, -1.6), 'cancel', 'flat', SHIFT);
    stroke(at(1.3, 0.1, 0.3, 0.1), 'up', 'flat', SHIFT);
    expect(board.selection('flat')).toEqual({ id: lower.id, points: [0, 1] });
    board.clear('flat');
    const few = board.add('flat', row(0.5, 4), { controlPoints: true });
    const many = board.add('flat', row(0.4, 8), { controlPoints: true });
    board.add('flat', row(-0.8, 4), { controlPoints: true });
    stroke(at(-1.2, 0.8, 2.4, -0.6), 'up', 'flat', SHIFT);
    expect(board.selection('flat')).toEqual({ id: many.id, points: [0, 1, 2, 3, 4, 5, 6, 7] });
    expect(few.id).not.toBe(many.id);
    expect(events.filter((e) => e.change !== 'clear' && e.change !== 'add' && e.change !== 'remove')).toEqual([]);
    expect(board.history('flat')).toEqual(history);
  });

  it('moves every selected point with a drag of one of them, as one state of the history, and leaves the other points to the last bit', () => {
    const { board, stroke, upper, lower, events, history } = two();
    stroke(at(-0.7, 0.8, 0.9, -0.6), 'up', 'flat', SHIFT);
    stroke(at(0, 0.5, 0.25, -0.2));
    const [moved, other] = board.sketches.flat!;
    const expected = [...upper.controlPoints];
    for (const i of [1, 2]) {
      expected[3 * i] += 0.25;
      expected[3 * i + 1] -= 0.2;
    }
    expect([...moved!.controlPoints].map((v, i) => Math.abs(v - expected[i]!) < 1e-12)).toEqual(expected.map(() => true));
    for (const i of [0, 3, 4]) expect([...moved!.controlPoints.slice(3 * i, 3 * i + 3)]).toEqual([...upper.controlPoints.slice(3 * i, 3 * i + 3)]);
    expect(other).toEqual(lower);
    expect(board.selection('flat')).toEqual({ id: upper.id, points: [1, 2] });
    expect(board.history('flat')).toMatchObject({ undo: history.undo + 1, redo: 0 });
    expect(events.map((e) => [e.change, e.live, e.sketch!.id])).toEqual([['edit', false, upper.id]]);
    board.undo('flat');
    expect(board.sketches.flat).toEqual([upper, lower]);
    expect(board.selection('flat')).toEqual({ id: upper.id, points: [1, 2] });
  });

  it('moves a point alone that is not selected, and empties the selection at this press and at a press on empty space', () => {
    const { board, stroke, upper, events } = two();
    stroke(at(-0.7, 0.8, 0.9, -0.6), 'up', 'flat', SHIFT);
    stroke(at(1, 0.5, 0.1, 0.1));
    expect(board.selection('flat')).toBeNull();
    const moved = board.sketches.flat![0]!;
    expect(moved.controlPoints[12]).toBeCloseTo(1.1, 12);
    expect([...moved.controlPoints.slice(0, 12)]).toEqual([...upper.controlPoints.slice(0, 12)]);
    stroke(at(-0.7, 0.8, 0.9, -0.6), 'up', 'flat', SHIFT);
    expect(board.selection('flat')).not.toBeNull();
    stroke(click(0, 0), 'up', 'flat', SHIFT);
    expect(board.selection('flat')).not.toBeNull();
    events.length = 0;
    stroke(click(0, 0));
    expect(board.selection('flat')).toBeNull();
    expect(events.map((e) => e.change)).toEqual(['remove']);
    expect(board.sketches.flat).toHaveLength(2);
  });

  it('reads a press as one with Shift while Select is pressed, hence without a keyboard', () => {
    const { board, stroke, upper, history } = two();
    const touch = { pointerType: 'touch' };
    expect(board.selecting('flat')).toBe(false);
    board.setSelecting('flat', true);
    expect(board.selecting('flat')).toBe(true);
    stroke(click(-0.5, 0.56), 'up', 'flat', touch);
    stroke(click(0.02, 0.5), 'up', 'flat', touch);
    expect(board.selection('flat')).toEqual({ id: upper.id, points: [1, 2] });
    stroke(at(0.3, 0.8, 0.9, -0.6), 'up', 'flat', touch);
    expect(board.selection('flat')).toEqual({ id: upper.id, points: [1, 2, 3, 4] });
    expect(board.sketches.flat).toHaveLength(2);
    stroke(at(0, 0.5, 0, -0.2), 'up', 'flat', touch);
    expect(board.sketches.flat![0]!.controlPoints[7]).toBeCloseTo(0.3, 12);
    expect(board.history('flat')).toMatchObject({ undo: history.undo + 1 });
    stroke(click(0, -0.1), 'up', 'flat', touch);
    expect(board.selection('flat')).toEqual({ id: upper.id, points: [1, 2, 3, 4] });
    board.setSelecting('flat', false);
    expect(board.selection('flat')).toEqual({ id: upper.id, points: [1, 2, 3, 4] });
    stroke(click(0, -0.1), 'up', 'flat', touch);
    expect(board.selection('flat')).toBeNull();
    stroke(at(0.3, 0, 0.9, -0.2), 'up', 'flat', touch);
    expect(board.sketches.flat).toHaveLength(3);
  });

  it('releases Select and empties the selection when the board leaves the mode sketch, and does not press Select in another mode', () => {
    const { board, stroke } = two();
    board.setSelecting('flat', true);
    stroke(click(-0.5, 0.5));
    expect(board.selection('flat')).not.toBeNull();
    board.setMode('flat', 'show');
    expect([board.selecting('flat'), board.selection('flat')]).toEqual([false, null]);
    board.setSelecting('flat', true);
    expect(board.selecting('flat')).toBe(false);
    board.setMode('flat', 'sketch');
    expect([board.selecting('flat'), board.selection('flat')]).toEqual([false, null]);
    expect(board.selecting('side')).toBe(false);
    expect(() => board.selecting('nowhere')).toThrow(RangeError);
    expect(() => board.setSelecting('solid', true)).toThrow(/3d camera/);
    expect(() => board.selection('nowhere')).toThrow(RangeError);
  });

  it('selects every control point of a curve at a double press on it, with a mouse and with a finger, and not at two presses far apart', () => {
    const { board, pointer, stroke, lower, upper } = two();
    const curve = board.sampleOf('flat', lower.id, 4);
    const on: [number, number] = [curve[3 * 3]!, curve[3 * 3 + 1]!];
    const press = (where: [number, number], timeStamp: number, more: Partial<PointerEvent> = {}): void => {
      pointer('down', where, 'flat', { timeStamp, ...more });
      pointer('up', where, 'flat', { timeStamp: timeStamp + 40, ...more });
    };
    press(on, 1000);
    expect(board.selection('flat')).toBeNull();
    press(on, 1900);
    expect(board.selection('flat')).toBeNull();
    press([on[0] + 0.01, on[1]], 2100);
    expect(board.selection('flat')).toEqual({ id: lower.id, points: [0, 1, 2, 3, 4] });
    expect(board.sketches.flat).toHaveLength(2);
    stroke(click(0, 0));
    press(on, 5000);
    press([on[0] + 0.3, on[1]], 5100);
    expect(board.selection('flat')).toBeNull();
    press([0, 0.05], 7000);
    press([0, 0.05], 7100);
    expect(board.selection('flat')).toBeNull();
    const touch = { pointerType: 'touch' };
    const above = board.sampleOf('flat', upper.id, 4);
    press([above[3 * 5]!, above[3 * 5 + 1]! + 0.08], 9000, touch);
    press([above[3 * 5]! + 0.05, above[3 * 5 + 1]!], 9250, touch);
    expect(board.selection('flat')).toEqual({ id: upper.id, points: [0, 1, 2, 3, 4] });
    press(on, 12000, touch);
    press(on, 12100);
    expect(board.selection('flat')).toBeNull();
    expect(board.sketches.flat).toHaveLength(2);
  });

  it('puts each moved point back when a second finger is pressed or the browser cancels the pointer, and keeps no state and the selection', () => {
    const { board, pointer, upper, lower, events, history } = two();
    const touch = { pointerType: 'touch' };
    board.setSelecting('flat', true);
    pointer('down', [-0.5, 0.5], 'flat', touch);
    pointer('up', [-0.5, 0.5], 'flat', touch);
    pointer('down', [0, 0.5], 'flat', touch);
    pointer('up', [0, 0.5], 'flat', touch);
    for (const end of ['finger', 'cancel'] as const) {
      pointer('down', [0, 0.5], 'flat', touch);
      for (const [x, y] of at(0, 0.5, 0.3, 0.2).slice(1)) pointer('move', [x, y], 'flat', touch);
      board.flush();
      expect(board.sketches.flat![0]!.controlPoints[3]).toBeCloseTo(-0.2, 12);
      if (end === 'finger') pointer('down', [0.8, 0], 'flat', { ...touch, pointerId: 2, isPrimary: false });
      else pointer('cancel', [0.3, 0.7], 'flat', touch);
      pointer('move', [0.6, 0.9], 'flat', touch);
      pointer('up', [0.6, 0.9], 'flat', touch);
      expect(board.sketches.flat, end).toEqual([upper, lower]);
      expect(board.selection('flat'), end).toEqual({ id: upper.id, points: [1, 2] });
      expect(board.history('flat'), end).toEqual(history);
    }
    expect(events.map((e) => [e.change, e.live])).toEqual([
      ['edit', true],
      ['edit', false],
      ['edit', true],
      ['edit', false],
    ]);
    pointer('down', [-1.2, 0.8], 'flat', touch);
    for (const [x, y] of at(-1.2, 0.8, 2.4, -0.6).slice(1)) pointer('move', [x, y], 'flat', touch);
    pointer('down', [0.8, 0], 'flat', { ...touch, pointerId: 2, isPrimary: false });
    pointer('up', [1.2, 0.2], 'flat', touch);
    expect(board.selection('flat')).toEqual({ id: upper.id, points: [1, 2] });
  });

  it('keeps the selection of a sketch while the sketch has its points, and drops it with the sketch or its points', () => {
    const { board, stroke, upper, lower } = two();
    stroke(at(-1.2, 0.8, 2.4, -0.6), 'up', 'flat', SHIFT);
    expect(board.selection('flat')).toEqual({ id: upper.id, points: [0, 1, 2, 3, 4] });
    board.add('flat', row(0, 4), { controlPoints: true });
    expect(board.selection('flat')).toEqual({ id: upper.id, points: [0, 1, 2, 3, 4] });
    board.set('flat', lower.id, row(-0.6, 4), { controlPoints: true });
    expect(board.selection('flat')).toEqual({ id: upper.id, points: [0, 1, 2, 3, 4] });
    board.set('flat', upper.id, row(0.6, 4), { controlPoints: true });
    expect(board.selection('flat')).toBeNull();
    stroke(at(-1.2, 0.8, 2.4, -0.3), 'up', 'flat', SHIFT);
    expect(board.selection('flat')).toEqual({ id: upper.id, points: [0, 1, 2, 3] });
    board.clear('flat');
    expect(board.selection('flat')).toBeNull();
  });
});

describe('the selection box of a board', () => {
  const SHIFT = { shiftKey: true };
  const TOUCH = { pointerType: 'touch' };
  const SQUARE = [-0.4, -0.4, 0, 0.4, -0.4, 0, 0.4, 0.4, 0, -0.4, 0.4, 0, 0, 0, 0, 1.5, 0.8, 0];
  const path = ([x, y]: [number, number], [dx, dy]: [number, number]): [number, number][] =>
    Array.from({ length: 9 }, (_, i): [number, number] => [x + (dx * i) / 8, y + (dy * i) / 8]);
  const close = (got: ArrayLike<number>, want: number[]): void =>
    expect(Array.from(got).map((v, i) => Math.abs(v - want[i]!) < 1e-9 || [i, v, want[i]])).toEqual(want.map(() => true));
  const turned = (points: number[], turn: number, keep: number[]): number[] =>
    points.map((v, i) => {
      const k = Math.floor(i / 3);
      if (!keep.includes(k) || i % 3 === 2) return v;
      const [x, y] = [points[3 * k]!, points[3 * k + 1]!];
      return i % 3 === 0 ? x * Math.cos(turn) - y * Math.sin(turn) : x * Math.sin(turn) + y * Math.cos(turn);
    });

  function boxed(
    points = SQUARE,
    chosen: [[number, number], [number, number]] = [
      [-0.6, 0.6],
      [1.2, -1.2],
    ],
  ) {
    const made = drawing();
    const sketch = made.board.add('flat', points, { controlPoints: true });
    made.stroke(path(...chosen), 'up', 'flat', SHIFT);
    made.events.length = 0;
    return { ...made, sketch, history: made.board.history('flat') };
  }

  it('displays a selection box around two or more selected points, 12 px out from them, which turns and scales only when its shorter side reaches 66 px', () => {
    const { board, stroke, sketch } = boxed();
    expect(board.selection('flat')).toEqual({ id: sketch.id, points: [0, 1, 2, 3, 4] });
    const box = board.selectionBox('flat')!;
    expect(box.turns).toBe(true);
    close(box.corners, [-0.46, 0.46, 0.46, 0.46, 0.46, -0.46, -0.46, -0.46]);
    stroke([[0, 0.9]]);
    stroke(path([-0.5, 0.5], [0.6, -0.6]), 'up', 'flat', SHIFT);
    expect(board.selection('flat')).toEqual({ id: sketch.id, points: [3, 4] });
    stroke([[1.5, 0.8]], 'up', 'flat', SHIFT);
    expect(board.selection('flat')).toEqual({ id: sketch.id, points: [3, 4, 5] });
    stroke([[0, 0.9]]);
    stroke([[-0.4, -0.4]], 'up', 'flat', SHIFT);
    expect(board.selectionBox('flat')).toBeNull();
    stroke([[-0.4, 0.4]], 'up', 'flat', SHIFT);
    expect(board.selectionBox('flat')!.turns).toBe(false);
    close(board.selectionBox('flat')!.corners, [-0.46, 0.46, -0.34, 0.46, -0.34, -0.46, -0.46, -0.46]);
    stroke([[0, 0.9]]);
    stroke(path([-0.5, -0.5], [0.6, 0.6]), 'up', 'flat', SHIFT);
    expect(board.selection('flat')!.points).toEqual([0, 4]);
    expect(board.selectionBox('flat')!.turns).toBe(true);
    board.setMode('flat', 'show');
    expect(board.selectionBox('flat')).toBeNull();
  });

  it('moves the selection with a drag inside the box, as one state of the history, and keeps the stroke of the sketch', () => {
    const { board, stroke, sketch, events, history } = boxed();
    stroke(path([0.2, 0.1], [0.1, 0.05]));
    const want = SQUARE.map((v, i) => (i < 15 && i % 3 === 0 ? v + 0.1 : i < 15 && i % 3 === 1 ? v + 0.05 : v));
    close(board.sketches.flat![0]!.controlPoints, want);
    expect(events.map((e) => [e.change, e.live, e.sketch!.id])).toEqual([['edit', false, sketch.id]]);
    expect(board.history('flat')).toMatchObject({ undo: history.undo + 1, redo: 0 });
    close(board.selectionBox('flat')!.corners, [-0.36, 0.51, 0.56, 0.51, 0.56, -0.41, -0.36, -0.41]);
    stroke([[0.21, 0.11]]);
    expect(board.selection('flat')).toEqual({ id: sketch.id, points: [0, 1, 2, 3, 4] });
    expect(board.sketches.flat).toHaveLength(1);
    board.undo('flat');
    close(board.sketches.flat![0]!.controlPoints, SQUARE);
  });

  it('rotates the selection about the center of the box with a drag in the rotation zone outside a corner, and turns the box with it', () => {
    const { board, stroke, sketch, events, history } = boxed();
    stroke(path([0.51, -0.56], [0.05, 1.07]));
    close(board.sketches.flat![0]!.controlPoints, turned(SQUARE, Math.PI / 2, [0, 1, 2, 3, 4]));
    expect(events[events.length - 1]).toMatchObject({ change: 'edit', live: false, error: 0 });
    expect(board.history('flat')).toMatchObject({ undo: history.undo + 1 });
    stroke([
      [0.51, -0.56],
      [0.3 * Math.SQRT2 + 0.1, 0.1],
    ]);
    const turn = Math.atan2(0.1, 0.3 * Math.SQRT2 + 0.1) - Math.atan2(-0.56, 0.51);
    close(board.sketches.flat![0]!.controlPoints, turned(SQUARE, Math.PI / 2 + turn, [0, 1, 2, 3, 4]));
    const c = turned([-0.46, -0.46, 0, 0.46, -0.46, 0, 0.46, 0.46, 0, -0.46, 0.46, 0], turn, [0, 1, 2, 3]);
    const corners = board.selectionBox('flat')!.corners;
    const pairs = [0, 1, 2, 3].map((k) => [c[3 * k]!, c[3 * k + 1]!]);
    for (let k = 0; k < 4; k++) expect(pairs.some(([x, y]) => Math.hypot(x - corners[2 * k]!, y - corners[2 * k + 1]!) < 1e-9)).toBe(true);
    board.undo('flat');
    board.undo('flat');
    close(board.sketches.flat![0]!.controlPoints, SQUARE);
    expect(board.selection('flat')).toEqual({ id: sketch.id, points: [0, 1, 2, 3, 4] });
    close(board.selectionBox('flat')!.corners, [-0.46, 0.46, 0.46, 0.46, 0.46, -0.46, -0.46, -0.46]);
  });

  it('scales the selection about the opposite corner with a drag of a corner, and keeps its proportions with Shift', () => {
    const { board, stroke, events } = boxed();
    stroke(path([0.46, -0.46], [0.1, -0.1]));
    const scaled = (fx: number, fy: number): number[] =>
      SQUARE.map((v, i) => (i >= 15 || i % 3 === 2 ? v : i % 3 === 0 ? -0.4 + (v + 0.4) * fx : 0.4 + (v - 0.4) * fy));
    close(board.sketches.flat![0]!.controlPoints, scaled(1.125, 1.125));
    expect(events[events.length - 1]).toMatchObject({ change: 'edit', live: false, error: 0 });
    board.undo('flat');
    stroke(path([0.46, -0.46], [0.2, 0]));
    close(board.sketches.flat![0]!.controlPoints, scaled(1.25, 1));
    board.undo('flat');
    stroke(path([0.46, -0.46], [0.2, 0]), 'up', 'flat', SHIFT);
    close(board.sketches.flat![0]!.controlPoints, scaled(1.125, 1.125));
    expect(board.selection('flat')!.points).toEqual([0, 1, 2, 3, 4]);
  });

  it('gives a press the nearer of a selected point and a corner, with the reach of a control point for a mouse and for a finger', () => {
    const { board, stroke } = boxed();
    stroke(path([0.42, -0.42], [0.1, -0.1]));
    close(
      board.sketches.flat![0]!.controlPoints,
      SQUARE.map((v, i) => (i >= 15 || i % 3 === 2 ? v : i % 3 === 0 ? v + 0.1 : v - 0.1)),
    );
    board.undo('flat');
    const centerY = (): number => board.sketches.flat![0]!.controlPoints[13]!;
    stroke(path([0.53, -0.46], [0, 0.3]));
    expect([centerY(), board.sketches.flat![0]!.controlPoints[0]]).toEqual([expect.closeTo(0, 9), expect.not.closeTo(-0.4, 3)]);
    board.undo('flat');
    stroke(path([0.53, -0.46], [0, 0.3]), 'up', 'flat', TOUCH);
    expect(centerY()).toBeCloseTo(0.15, 9);
    board.undo('flat');
    stroke(path([0.59, -0.6], [0, 0.3]));
    expect(board.sketches.flat).toHaveLength(2);
    close(board.sketches.flat![0]!.controlPoints, SQUARE);
    expect(board.selection('flat')).toBeNull();
    board.undo('flat');
    stroke(path([-0.6, 0.6], [1.2, -1.2]), 'up', 'flat', SHIFT);
    stroke(path([0.59, -0.6], [0, 0.3]), 'up', 'flat', TOUCH);
    expect(board.sketches.flat).toHaveLength(1);
    expect([centerY(), board.sketches.flat![0]!.controlPoints[0]]).toEqual([expect.closeTo(0, 9), expect.not.closeTo(-0.4, 3)]);
  });

  it('only moves a box whose shorter side is under 66 px, also from its corners and from beyond them', () => {
    const { board, stroke } = boxed(SQUARE, [
      [-0.6, -0.3],
      [1.2, -0.3],
    ]);
    expect(board.selection('flat')!.points).toEqual([0, 1]);
    expect(board.selectionBox('flat')!.turns).toBe(false);
    stroke(path([0.46, -0.46], [0.1, -0.1]));
    close(
      board.sketches.flat![0]!.controlPoints,
      SQUARE.map((v, i) => (i >= 6 || i % 3 === 2 ? v : i % 3 === 0 ? v + 0.1 : v - 0.1)),
    );
    stroke(path([0.62, -0.61], [0, 0.3]));
    expect(board.sketches.flat).toHaveLength(2);
  });

  it('drops the stroke of a fitted sketch at a rotation or a scaling, hence its error stays 0 at the drags after them', () => {
    const { board, stroke, events } = drawing();
    const s = board.add('flat', ring(0.5, 2 * Math.PI - 0.3), { pixelsPerUnit: 200 });
    const n = s.controlPoints.length / 3;
    stroke(path([-0.95, 0.95], [1.9, -1.9]), 'up', 'flat', SHIFT);
    expect(board.selection('flat')!.points).toHaveLength(n);
    events.length = 0;
    stroke(path([0.2, 0.1], [0.1, 0.05]));
    expect(events[events.length - 1]!.error).toBeGreaterThan(0);
    const box = board.selectionBox('flat')!.corners;
    stroke(path([box[4]! + 0.01, box[5]! - 0.01], [0.1, -0.1]));
    expect(events[events.length - 1]).toMatchObject({ change: 'edit', live: false, error: 0 });
    stroke([[0, 0.97]]);
    const p = board.sketches.flat![0]!.controlPoints;
    stroke(path([p[0]!, p[1]!], [0.1, 0.1]));
    expect(events[events.length - 1]).toMatchObject({ change: 'edit', live: false, error: 0 });
  });

  it('puts the points back, keeps the stroke and the selection, and keeps no state when a second finger is pressed during a rotation', () => {
    const { board, pointer, sketch, events, history } = boxed();
    pointer('down', [0.51, -0.56], 'flat', TOUCH);
    for (const at of path([0.51, -0.56], [0.05, 1.07]).slice(1)) pointer('move', at, 'flat', TOUCH);
    board.flush();
    expect(board.sketches.flat![0]!.controlPoints[0]).toBeCloseTo(0.4, 9);
    pointer('down', [-0.8, 0.8], 'flat', { ...TOUCH, pointerId: 2, isPrimary: false });
    pointer('up', [0.56, 0.51], 'flat', TOUCH);
    expect(board.sketches.flat).toEqual([sketch]);
    expect(board.history('flat')).toEqual(history);
    expect(board.selection('flat')).toEqual({ id: sketch.id, points: [0, 1, 2, 3, 4] });
    close(board.selectionBox('flat')!.corners, [-0.46, 0.46, 0.46, 0.46, 0.46, -0.46, -0.46, -0.46]);
    expect(events.map((e) => [e.change, e.live])).toEqual([
      ['edit', true],
      ['edit', false],
    ]);
  });
});

describe('the snap of a board', () => {
  const SHIFT = { shiftKey: true };
  const OPEN = [-0.4, -0.4, 0, 0.4, -0.4, 0, 0.4, 0.4, 0, -0.4, 0.4, 0, 0, 0, 0, 1.5, 0.8, 0];
  const path = ([x, y]: [number, number], [dx, dy]: [number, number]): [number, number][] =>
    Array.from({ length: 9 }, (_, i): [number, number] => [x + (dx * i) / 8, y + (dy * i) / 8]);
  const ends = (s: Sketch | PlainSketch): number[] => {
    const c = Array.from(s.controlPoints);
    return [c[0]!, c[c.length - 3]!, c[c.length - 2]!];
  };
  const pin = (s: Sketch): number[] | null => {
    if (s.closed) return null;
    const c = Array.from(s.controlPoints);
    c[0] = -1;
    c[c.length - 3] = 1.5;
    c[c.length - 2] = 0.8;
    return c;
  };

  it('moves the ends of a stroke by the snap of the page in every frame and on release, before each event, and keeps the snapped sketch in the history', () => {
    const { board, events, pointer } = drawing();
    board.setSnap('flat', pin);
    const drawn = line(0.5, -0.5, 0.5);
    pointer('down', drawn[0]!);
    for (const at of drawn.slice(1, 20)) pointer('move', at);
    board.flush();
    const live = events[events.length - 1]!;
    expect(live).toMatchObject({ change: 'add', live: true });
    expect(ends(live.sketch!)).toEqual([-1, 1.5, 0.8]);
    const sampled = board.sampleOf('flat', live.sketch!.id, 4);
    expect([sampled[0], sampled[sampled.length - 3], sampled[sampled.length - 2]]).toEqual([-1, 1.5, 0.8].map((v) => expect.closeTo(v, 12)));
    for (const at of drawn.slice(20)) pointer('move', at);
    pointer('up', drawn[drawn.length - 1]!);
    const done = events[events.length - 1]!;
    expect(done).toMatchObject({ change: 'add', live: false });
    expect(ends(done.sketch!)).toEqual([-1, 1.5, 0.8]);
    expect(Number.isFinite(done.error)).toBe(true);
    expect(board.sketches.flat).toEqual([done.sketch]);
    board.undo('flat');
    board.redo('flat');
    expect(board.sketches.flat).toEqual([done.sketch]);
  });

  for (const pointerType of ['touch', 'pen']) {
    it(`moves the ends of a stroke of a ${pointerType} by the snap of the page in every frame and on release`, () => {
      const { board, events, pointer } = drawing();
      board.setSnap('flat', pin);
      const drawn = line(0.5, -0.5, 0.5);
      pointer('down', drawn[0]!, 'flat', { pointerType });
      for (const at of drawn.slice(1, 20)) pointer('move', at, 'flat', { pointerType });
      board.flush();
      expect(events[events.length - 1]).toMatchObject({ change: 'add', live: true });
      expect(ends(events[events.length - 1]!.sketch!)).toEqual([-1, 1.5, 0.8]);
      for (const at of drawn.slice(20)) pointer('move', at, 'flat', { pointerType });
      pointer('up', drawn[drawn.length - 1]!, 'flat', { pointerType });
      expect(events[events.length - 1]).toMatchObject({ change: 'add', live: false });
      expect(ends(events[events.length - 1]!.sketch!)).toEqual([-1, 1.5, 0.8]);
    });
  }

  it('samples the stroke under way by the id of its live events, and refuses the id once the stroke is cancelled', () => {
    const { board, events, pointer } = drawing();
    const drawn = line(0.5);
    pointer('down', drawn[0]!);
    for (const at of drawn.slice(1, 30)) pointer('move', at);
    expect(() => board.sampleOf('flat', 1)).toThrow(/does not have a sketch 1/);
    board.flush();
    const live = events[events.length - 1]!.sketch!;
    const sampled = board.sampleOf('flat', live.id);
    expect(sampled.length).toBe(3 * ((live.controlPoints.length / 3 - 3) * 16 + 1));
    expect(sampled[0]).toBeCloseTo(live.controlPoints[0]!, 12);
    expect(board.sketches.flat).toEqual([]);
    pointer('cancel', drawn[29]!);
    expect(() => board.sampleOf('flat', live.id)).toThrow(RangeError);
  });

  it('snaps the dragged points in every frame of a drag, a rotation, and a scaling of the selection, and keeps the selection', () => {
    const { board, events, pointer, stroke } = drawing();
    const sketch = board.add('flat', OPEN, { controlPoints: true });
    board.setSnap('flat', pin);
    stroke(path([-0.6, 0.6], [1.2, -1.2]), 'up', 'flat', SHIFT);
    const chosen = board.selection('flat');
    expect(chosen).toEqual({ id: sketch.id, points: [1, 2, 3, 4] });
    const drag = (from: [number, number], by: [number, number]): void => {
      events.length = 0;
      pointer('down', from);
      for (const at of path(from, by).slice(1, 5)) pointer('move', at);
      board.flush();
      expect(events[0]).toMatchObject({ change: 'edit', live: true });
      expect(ends(events[0]!.sketch!)).toEqual([-1, 1.5, 0.8]);
      for (const at of path(from, by).slice(5)) pointer('move', at);
      pointer('up', path(from, by)[8]!);
      expect(events[events.length - 1]).toMatchObject({ change: 'edit', live: false });
      expect(ends(board.sketches.flat![0]!)).toEqual([-1, 1.5, 0.8]);
      expect(board.selection('flat')).toEqual(chosen);
    };
    const pinned = board.sketches.flat![0]!;
    const turnFrom = (): [number, number] => {
      const box = board.selectionBox('flat')!.corners;
      return [box[4]! + 0.03, box[5]! - 0.03];
    };
    drag([0.4, 0.4], [-0.1, 0.05]);
    expect(board.sketches.flat![0]!.controlPoints[3]).toBeCloseTo(pinned.controlPoints[3]! - 0.1, 9);
    drag(turnFrom(), [0.3, 0.4]);
    const box = board.selectionBox('flat')!.corners;
    drag([box[4]!, box[5]!], [0.1, -0.1]);
    expect(board.history('flat').undo).toBe(3);
  });

  it('snaps every sketch of the board at the call without a state, and the sketches that addSketch, setSketch, closeSketch, undo, and redo give', () => {
    const { board, events, stroke } = drawing();
    const first = board.add('flat', OPEN, { controlPoints: true });
    const marked = board.mark('flat');
    stroke(line(0.5));
    const history = board.history('flat');
    stroke([[0.4, 0.4]], 'up', 'flat', SHIFT);
    const chosen = board.selection('flat');
    events.length = 0;
    board.setSnap('flat', pin);
    expect(events.map((e) => [e.change, e.live, e.sketch!.id])).toEqual(board.sketches.flat!.map((s) => ['edit', false, s.id]));
    expect(board.sketches.flat!.map(ends)).toEqual([
      [-1, 1.5, 0.8],
      [-1, 1.5, 0.8],
    ]);
    expect(board.history('flat')).toEqual(history);
    expect(board.selection('flat')).toEqual(chosen);
    events.length = 0;
    board.setSnap('flat', pin);
    expect(events).toEqual([]);
    expect(
      ends(
        board.add(
          'flat',
          OPEN.map((v) => v / 2),
          { controlPoints: true },
        ),
      ),
    ).toEqual([-1, 1.5, 0.8]);
    expect(
      ends(
        board.set(
          'flat',
          first.id,
          OPEN.map((v) => v / 3),
          { controlPoints: true },
        ),
      ),
    ).toEqual([-1, 1.5, 0.8]);
    board.undo('flat');
    expect(board.history('flat').at).toBe(marked);
    expect(board.sketches.flat!.map(ends)).toEqual([[-1, 1.5, 0.8]]);
    board.redo('flat');
    expect(board.sketches.flat!.map(ends)).toEqual([
      [-1, 1.5, 0.8],
      [-1, 1.5, 0.8],
      [-1, 1.5, 0.8],
    ]);
    const shut = board.close('flat', first.id);
    expect(shut.closed).toBe(true);
    board.setSnap('flat', null);
    const free = board.add('flat', OPEN, { controlPoints: true });
    expect([...free.controlPoints]).toEqual(OPEN);
  });

  it('leaves the points that the snap does not return, and the sketch under a drag, until the next move of its pointer', () => {
    const { board, events, pointer } = drawing();
    const sketch = board.add('flat', OPEN, { controlPoints: true });
    pointer('down', [0.4, 0.4]);
    pointer('move', [0.45, 0.45]);
    events.length = 0;
    board.setSnap('flat', pin);
    expect(events).toEqual([]);
    expect([...board.sketches.flat![0]!.controlPoints]).toEqual(OPEN);
    pointer('move', [0.5, 0.45]);
    board.flush();
    expect(ends(events[0]!.sketch!)).toEqual([-1, 1.5, 0.8]);
    pointer('up', [0.5, 0.45]);
    board.setSnap('flat', () => null);
    board.setSnap('flat', () => undefined);
    const kept = board.add('flat', OPEN, { controlPoints: true });
    expect([...kept.controlPoints]).toEqual(OPEN);
    expect(sketch.id).not.toBe(kept.id);
  });

  it('throws a RangeError for a snap that is not a function, and for control points of another count or not finite', () => {
    const { board, events } = drawing();
    expect(() => board.setSnap('flat', 5 as unknown as null)).toThrow(RangeError);
    expect(() => board.setSnap('solid', pin)).toThrow(/3d camera/);
    expect(() => board.setSnap('nope', pin)).toThrow(RangeError);
    board.setSnap('flat', () => [0, 0, 0]);
    expect(() => board.add('flat', OPEN, { controlPoints: true })).toThrow(/as many control points/);
    board.setSnap('flat', (s) => Array.from(s.controlPoints, () => NaN));
    expect(() => board.add('flat', OPEN, { controlPoints: true })).toThrow(/finite/);
    expect(board.sketches.flat).toEqual([]);
    expect(events).toEqual([]);
  });

  it('gives the snap the id that addSketch gives the sketch, and does not use up an id when the snap throws', () => {
    const { board } = drawing();
    const seen: number[] = [];
    let fail = false;
    board.setSnap('flat', (s) => {
      if (fail) throw new Error('snap');
      seen.push(s.id);
      return null;
    });
    const first = board.add('flat', OPEN, { controlPoints: true });
    expect(seen).toEqual([first.id]);
    fail = true;
    expect(() => board.add('flat', OPEN, { controlPoints: true })).toThrow('snap');
    fail = false;
    seen.length = 0;
    const second = board.add('flat', OPEN, { controlPoints: true });
    expect(seen).toEqual([second.id]);
    expect(second.id).toBe(first.id + 1);
  });

  it('keeps the history whole when the snap throws on undo or redo', () => {
    const { board } = drawing();
    let fail = false;
    board.setSnap('flat', () => {
      if (fail) throw new Error('snap');
      return null;
    });
    const first = board.add('flat', OPEN, { controlPoints: true });
    board.mark('flat');
    const second = board.add('flat', OPEN, { controlPoints: true });
    board.mark('flat');
    const ids = () => board.sketches.flat!.map((s) => s.id);
    fail = true;
    expect(() => board.undo('flat')).toThrow('snap');
    expect(ids()).toEqual([first.id, second.id]);
    fail = false;
    board.undo('flat');
    expect(ids()).toEqual([first.id]);
    fail = true;
    expect(() => board.redo('flat')).toThrow('snap');
    expect(ids()).toEqual([first.id]);
    fail = false;
    board.redo('flat');
    expect(ids()).toEqual([first.id, second.id]);
    expect(board.history('flat')).toMatchObject({ redo: 0 });
  });
});

describe.skipIf(chromePath === null)('the board in Chrome', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-board-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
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
window.early = [];
document.addEventListener('tycho-sketch', (e) => early.push({ panel: e.detail.panel, change: e.detail.change, live: e.detail.live, join: e.detail.join, error: e.detail.error }));
window.boards = [];
document.addEventListener('tycho-board', (e) => boards.push({ ...e.detail }));
window.views = [];
document.addEventListener('tycho-view', (e) => views.push({ panel: e.detail.panel, ...e.detail.view }));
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
    page('pencil-kiosk-panels.html', 'board="v" kiosk="panels"', () => undefined);
    page('pencil-minimal.html', 'board="v" minimal', () => undefined);
    page('pencil-3d.html', 'board="v"', (scene) => (scene.panels.v!.camera = { kind: '3d' }));
    page('pencil-two.html', 'board="w"', (scene) => {
      scene.panels.w = structuredClone(scene.panels.v!);
      scene.initial.panels.p2!.panel = 'w';
    });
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

  async function open(name = 'page.html', phone: boolean | 'upright' = false, reload = false): Promise<void> {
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
  const view = (panel = 'p1'): Promise<PanelView> =>
    call(`((p, r) => ({ ...p, left: p.left + r.left, top: p.top + r.top }))(v.panelView('${panel}'), v.getBoundingClientRect())`);
  const center = (p: PanelView): [number, number] => [p.left + p.width / 2, p.top + p.height / 2];
  const onPage = (p: PanelView, a: number, b: number): [number, number] => [
    p.left + ((a - p.x0) / (p.x1 - p.x0)) * p.width,
    p.top + ((p.y1 - b) / (p.y1 - p.y0)) * p.height,
  ];
  const onPlane = (p: PanelView, x: number, y: number): [number, number] => [
    p.x0 + ((x - p.left) / p.width) * (p.x1 - p.x0),
    p.y1 - ((y - p.top) / p.height) * (p.y1 - p.y0),
  ];

  const mouse = (
    type: 'mousePressed' | 'mouseMoved' | 'mouseReleased',
    [x, y]: [number, number],
    pressed = true,
    clickCount = 1,
    modifiers = 0,
  ): Promise<unknown> =>
    chrome.send('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: pressed || type !== 'mouseMoved' ? 'left' : 'none',
      buttons: pressed && type !== 'mouseReleased' ? 1 : 0,
      clickCount,
      modifiers,
    });
  async function drag(path: [number, number][], every = 6, modifiers = 0): Promise<void> {
    await mouse('mousePressed', path[0]!, true, 1, modifiers);
    for (let i = 1; i < path.length; i++) {
      await mouse('mouseMoved', path[i]!, true, 1, modifiers);
      if (i % every === 0) await frames(1);
    }
    await mouse('mouseReleased', path[path.length - 1]!, true, 1, modifiers);
    await frames();
  }
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', points: [number, number][]): Promise<unknown> =>
    chrome.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const burst = ([x, y]: [number, number], [dx, dy]: [number, number], count: number): Promise<void> =>
    chrome.evaluate(`(() => {
      for (let i = 1; i <= ${count}; i++) {
        const at = { clientX: ${x} + ${dx} * i, clientY: ${y} + ${dy} * i, pointerId: pressed.pointerId, pointerType: pressed.pointerType, isPrimary: true, buttons: 1 };
        pressed.target.dispatchEvent(new PointerEvent('pointermove', { ...at, bubbles: true, composed: true }));
      }
    })()`);
  const pixel = ([x, y]: [number, number]): Promise<number[]> =>
    call(`((c, a) => [...c.getContext('2d').getImageData(Math.round((${x} - a.left) * c.width / a.width), Math.round((${y} - a.top) * c.height / a.height), 1, 1).data])
      (v.shadowRoot.querySelector('canvas.paint'), v.shadowRoot.querySelector('.panel-area').getBoundingClientRect())`);
  const BLUE_OF_INTERACTION = [...[1, 3, 5].map((i) => parseInt(INTERACTION.dark.slice(i, i + 2), 16)), 255];
  const marks = (p: PanelView, s: Omit<PlainSketch, 'id'>): { curve: [number, number]; point: [number, number] } => {
    const count = s.controlPoints.length / 3;
    const curve = Array.from({ length: 201 }, (_, i) => splineAt({ id: 0, ...s }, ((count - 3) * i) / 200)).map(([x, y]) => onPage(p, x, y));
    const away = ([x, y]: [number, number]): number => Math.min(...curve.map(([a, b]) => Math.hypot(a - x, b - y)));
    const point = Array.from({ length: count }, (_, i) => onPage(p, s.controlPoints[3 * i]!, s.controlPoints[3 * i + 1]!)).sort(
      (a, b) => away(b) - away(a),
    )[0]!;
    expect(away(point)).toBeGreaterThan(6);
    return { curve: curve[100]!, point };
  };
  const painted = async (at: { curve: [number, number]; point: [number, number] }): Promise<[boolean, boolean]> => [
    (await pixel(at.curve))[3]! > 150,
    (await pixel(at.point))[3] === 255,
  ];
  const near = (a: PanelView, b: PanelView): void => {
    for (const key of ['x0', 'x1', 'y0', 'y1', 'left', 'top', 'width', 'height'] as const) expect(a[key], key).toBeCloseTo(b[key], 9);
  };

  it('fits a closed sketch to a stroke that ends near its start, and sends it while it is traced', async () => {
    await open();
    await call(`v.setBoardMode('p1', 'sketch')`);
    const p = await view();
    const [cx, cy] = center(p);
    await drag(arc(cx, cy, 90, 0, 2 * Math.PI - 0.35));
    const log = await events<SketchEvent>();
    const last = log[log.length - 1]!;
    expect(log.length).toBeGreaterThan(5);
    expect(log.every((e) => e.type === 'tycho-sketch' && e.panel === 'p1' && e.change === 'add' && e.sketch!.id === last.sketch!.id)).toBe(true);
    expect(log.slice(0, -1).every((e) => e.live && e.join === null && !e.sketch!.closed)).toBe(true);
    expect(new Set(log.slice(0, -1).map((e) => e.frameNo)).size).toBe(log.length - 1);
    const counts = log.slice(0, -1).map((e) => e.sketch!.controlPoints.length / 3);
    expect(counts).toEqual([...counts].sort((x, y) => x - y));
    expect(last).toMatchObject({ live: false, join: { how: 'gap' }, sketch: { closed: true, degree: 3 } });
    expect(last.join!.gap).toBeCloseTo(180 * Math.sin(0.175), 0);
    expect(last.join!.radius).toBeCloseTo(0.08 * 90 * (2 * Math.PI - 0.35), 0);
    expect(last.error).toBeLessThanOrEqual(4);
    const s = last.sketch!;
    const count = s.controlPoints.length / 3;
    expect(s.knots).toEqual(Array.from({ length: count + 7 }, (_, i) => i));
    const [ox, oy] = onPlane(p, cx, cy);
    const scale = p.width / (p.x1 - p.x0);
    for (let i = 0; i < 40; i++) {
      const [x, y, z] = splineAt(s, 3 + (count * i) / 40);
      expect(Math.abs(Math.hypot(x - ox, y - oy) * scale - 90)).toBeLessThan(8);
      expect(z).toBe(0);
    }
    expect(await call(`v.sketches`)).toEqual({ p1: [s], p2: [] });
    expect(await call(`[untyped, v.sketches.p1.every(typed), v.sketches.p1[0].controlPoints === v.sketches.p1[0].controlPoints]`)).toEqual([0, true, false]);
  }, 60000);

  it('cuts both tails of a stroke that crosses its start, and leaves a stroke open whose ends are far apart', async () => {
    await open();
    await call(`v.setBoardMode('p1', 'sketch')`);
    const [cx, cy] = center(await view());
    const radius = (a: number) => (a < 2 * Math.PI - 0.5 ? 90 : a < 2 * Math.PI ? 90 - 20 * (a - 2 * Math.PI + 0.5) : 80 + 40 * (a - 2 * Math.PI));
    await drag(arc(cx, cy, radius, 0, 2 * Math.PI + 0.5));
    const crossed = (await events<SketchEvent>()).pop()!;
    expect(crossed).toMatchObject({ change: 'add', live: false, join: { how: 'crossing' }, sketch: { closed: true } });
    expect(crossed.join!.gap).toBeCloseTo(Math.hypot(100 * Math.cos(0.5) - 90, 100 * Math.sin(0.5)), 0);
    expect(crossed.join!.radius).toBeGreaterThan(40);
    await drag(arc(cx, cy, 60, 0.2, 3));
    const open_ = (await events<SketchEvent>()).pop()!;
    expect(open_).toMatchObject({ change: 'add', live: false, join: null, sketch: { closed: false } });
    expect(open_.sketch!.id).toBeGreaterThan(crossed.sketch!.id);
    expect(open_.sketch!.knots.slice(0, 4)).toEqual([0, 0, 0, 0]);
    const closed = await call<PlainSketch>(`v.closeSketch('p1', ${open_.sketch!.id})`);
    const edits = await events<SketchEvent>();
    expect(edits).toMatchObject([{ change: 'edit', live: false, join: { how: 'button' }, sketch: { id: open_.sketch!.id, closed: true } }]);
    expect(closed).toEqual(edits[0]!.sketch);
    expect(await call(`typed(v.closeSketch('p1', ${open_.sketch!.id}))`)).toBe(true);
    expect(await call<PlainSketch>(`v.closeSketch('p1', ${open_.sketch!.id})`)).toEqual(closed);
    expect(await events<SketchEvent>()).toEqual([]);
    expect((await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1).toEqual([crossed.sketch, closed]);
  }, 60000);

  it('removes a stroke of fewer than three samples on release', async () => {
    await open();
    await call(`v.setBoardMode('p1', 'sketch')`);
    const at = center(await view());
    await drag([at, [at[0] + 1, at[1]]]);
    const log = await events<SketchEvent>();
    expect(log).toMatchObject([{ change: 'remove', live: false, join: null, sketch: { closed: false } }]);
    expect((await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1).toEqual([]);
  }, 60000);

  it('drags a control point that is pressed within reach, which changes this control point alone', async () => {
    await open();
    await call(`v.setBoardMode('p1', 'sketch')`);
    const p = await view();
    const [cx, cy] = center(p);
    await drag(arc(cx, cy, 100, 3.6, 5.8));
    const before = (await events<SketchEvent>()).pop()!.sketch!;
    const at = onPage(p, before.controlPoints[6]!, before.controlPoints[7]!);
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
    expect(last.error).toBeGreaterThan(8);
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
    expect(log.every((e) => e.error === 0 && e.join === null)).toBe(true);
  }, 60000);

  it('paints the sketches of a panel with their control points in the mode sketch and as bare curves in the mode show, keeps them in the other modes, and leaves the camera to a double click in the modes off and show', async () => {
    await open();
    await call(`v.setBoardMode('p1', 'sketch')`);
    const p = await view();
    const [cx, cy] = center(p);
    await drag(arc(cx, cy, 80, 3.6, 5.8));
    const s = (await events<SketchEvent>()).pop()!.sketch!;
    const first = onPage(p, s.controlPoints[0]!, s.controlPoints[1]!);
    expect(await pixel(first)).toEqual(BLUE_OF_INTERACTION);
    const count = s.controlPoints.length / 3;
    const curve = Array.from({ length: 201 }, (_, i) => splineAt(s, ((count - 3) * i) / 200)).map(([x, y]) => onPage(p, x, y));
    const away = ([x, y]: [number, number]): number => Math.min(...curve.map(([a, b]) => Math.hypot(a - x, b - y)));
    const farthest = Array.from({ length: count }, (_, i) => onPage(p, s.controlPoints[3 * i]!, s.controlPoints[3 * i + 1]!)).sort(
      (a, b) => away(b) - away(a),
    )[0]!;
    expect(away(farthest)).toBeGreaterThan(6);
    for (const mode of ['sketch', 'show', 'pull', 'off', 'show', 'sketch']) {
      await call(`v.setBoardMode('p1', '${mode}')`);
      await frames();
      if (mode === 'sketch' || mode === 'show') expect((await pixel(curve[100]!))[3], mode).toBeGreaterThan(150);
      else expect((await pixel(curve[100]!))[3], mode).toBe(0);
      expect((await pixel(farthest))[3], mode).toBe(mode === 'sketch' ? 255 : 0);
      expect((await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1, mode).toEqual([s]);
    }
    await call(`v.setBoardMode('p1', 'pull')`);
    await mouse('mousePressed', [cx + 150, cy + 100]);
    await mouse('mouseMoved', [cx + 190, cy + 130]);
    await frames();
    expect(await pixel([cx + 150, cy + 100])).toEqual(BLUE_OF_INTERACTION);
    expect((await pixel(curve[100]!))[3]).toBe(0);
    expect((await pixel(farthest))[3]).toBe(0);
    await mouse('mouseReleased', [cx + 190, cy + 130]);
    await call(`v.setBoardMode('p1', 'sketch')`);
    await frames();
    expect((await pixel(curve[100]!))[3]).toBeGreaterThan(150);
    expect(await call(`getComputedStyle(v.shadowRoot.querySelector('.panel[data-id="p1"] .pbody')).cursor`)).toBe('crosshair');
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
    expect((await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1).toHaveLength(1);
    await double();
    const fitted = await view();
    expect(fitted.x1 - fitted.x0).toBeCloseTo(p.x1 - p.x0, 9);
    await call(`v.setBoardMode('p1', 'show')`);
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY: -300 });
    await frames();
    expect((await view()).x1 - (await view()).x0).toBeLessThan(0.9 * (p.x1 - p.x0));
    await double();
    expect((await view()).x1 - (await view()).x0).toBeCloseTo(p.x1 - p.x0, 9);
    expect(await call(`boards`)).toEqual([]);
  }, 60000);

  it('moves the view with a drag in the mode show, also from a control point, and does not change a sketch there', async () => {
    await open();
    await call(`v.setBoardMode('p1', 'sketch')`);
    const p = await view();
    const [cx, cy] = center(p);
    await drag(arc(cx, cy, 80, 3.6, 5.8));
    const s = (await events<SketchEvent>()).pop()!.sketch!;
    await call(`v.setBoardMode('p1', 'show')`);
    await frames();
    expect(await call(`v.shadowRoot.querySelector('.panel[data-id="p1"] .pbody').classList.contains('board')`)).toBe(false);
    expect(await call(`getComputedStyle(v.shadowRoot.querySelector('.panel[data-id="p1"] .pbody')).cursor`)).not.toBe('crosshair');
    const from = onPage(p, s.controlPoints[6]!, s.controlPoints[7]!);
    await drag(Array.from({ length: 11 }, (_, i) => [from[0] + 8 * i, from[1] + 3 * i]));
    expect(await events()).toEqual([]);
    expect((await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1).toEqual([s]);
    const moved = await view();
    const scale = p.width / (p.x1 - p.x0);
    expect((p.x0 - moved.x0) * scale).toBeGreaterThan(60);
    expect((moved.y0 - p.y0) * scale).toBeGreaterThan(20);
    expect(await painted(marks(moved, s))).toEqual([true, false]);
    await drag(arc(cx, cy, 40, 0, 2));
    expect(await events()).toEqual([]);
    await call(`v.setBoardMode('p1', 'sketch')`);
    await frames();
    const at = onPage(await view(), s.controlPoints[6]!, s.controlPoints[7]!);
    await drag(Array.from({ length: 6 }, (_, i) => [at[0] + 4 * i, at[1]]));
    expect((await events<SketchEvent>()).pop()).toMatchObject({ change: 'edit', live: false, sketch: { id: s.id } });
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
    expect(await pixel([cx - 40, cy + 25])).toEqual(BLUE_OF_INTERACTION);
    const ring = await pixel([cx + 120 + 7, cy - 80]);
    expect(ring.slice(0, 3).map((c, i) => Math.abs(c - BLUE_OF_INTERACTION[i]!) <= 2)).toEqual([true, true, true]);
    expect(ring[3]).toBeGreaterThan(60);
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
    const end = log[log.length - 1]!;
    expect([end.vector[0] * scale[0], end.vector[1] * scale[1], end.vector[2]]).toEqual([expect.closeTo(170, 6), expect.closeTo(115, 6), 0]);
    expect(moves[moves.length - 1]!.vector).toEqual(end.vector);
    expect((await pixel([cx - 40, cy + 25]))[3]).toBe(0);
    expect((await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1).toEqual([]);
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
    expect(await pixel(first)).toEqual([...BLUE, 255]);
    const [mx, my] = splineAt(s, (s.controlPoints.length / 3 - 3) / 2);
    const [ax, ay] = onPage(p, mx, my);
    const block = await Promise.all(Array.from({ length: 25 }, (_, i) => pixel([ax + (i % 5) - 2, ay + Math.floor(i / 5) - 2])));
    expect(block).toContainEqual([...BLUE, 255]);
    const loop = arc(cx + 100, cy, 55, 0, 2 * Math.PI - 0.3);
    await mouse('mousePressed', loop[0]!);
    for (const at of loop.slice(1)) await mouse('mouseMoved', at);
    await frames();
    const ray = await Promise.all(Array.from({ length: 30 }, (_, i) => pixel([loop[0]![0] + 14 + i, cy])));
    const ring = ray.filter((rgba) => rgba[3]! > 100);
    expect(ring.length).toBeGreaterThan(0);
    expect(ring.every(blue)).toBe(true);
    const mixed = mixHex('#00aaff', PALETTES.dark.background, 0.3);
    expect(await pixel(first)).toEqual([...[1, 3, 5].map((i) => parseInt(mixed.slice(i, i + 2), 16)), 255]);
    await mouse('mouseReleased', loop[loop.length - 1]!);
    await call(`v.setBoardMode('p1', 'pull')`);
    await mouse('mousePressed', [cx, cy + 100]);
    await mouse('mouseMoved', [cx + 120, cy + 100]);
    await frames();
    expect(await pixel([cx, cy + 100])).toEqual([...BLUE, 255]);
    const across = await Promise.all([-2, -1, 0, 1, 2].map((dy) => pixel([cx + 60, cy + 100 + dy])));
    expect(across).toContainEqual([...BLUE, 255]);
    const around = await pixel([cx + 120 + 7, cy + 100]);
    expect(blue(around)).toBe(true);
    expect(around[3]).toBeGreaterThan(60);
    await mouse('mouseReleased', [cx + 120, cy + 100]);
  }, 60000);

  it('paints sketches in the interaction blue of the theme when the host does not set --tycho-sketch', async () => {
    await open();
    await call(`v.setBoardMode('p1', 'sketch')`);
    const p = await view();
    const [cx, cy] = center(p);
    await drag(arc(cx - 150, cy, 60, 3.6, 5.8));
    const s = (await events<SketchEvent>()).pop()!.sketch!;
    const first = onPage(p, s.controlPoints[0]!, s.controlPoints[1]!);
    expect(await pixel(first)).toEqual(BLUE_OF_INTERACTION);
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
    const short = arcOf(900);
    const whole = await draw(short);
    expect(whole.ring).toBeCloseTo(ends(short.flat()).radius, 3);
    expect(whole.ring).toBeGreaterThan(200);
    expect(whole.added).toMatchObject({ change: 'add', live: false, join: { how: 'gap' }, sketch: { closed: true } });
    const long = arcOf(1201);
    expect(closure(subsample(long.flat(), LIVE_SAMPLES))).toBeNull();
    const thinned = await draw(long);
    expect(thinned.ring).toBeNull();
    expect(thinned.added).toMatchObject({ change: 'add', live: false, join: { how: 'gap' }, sketch: { closed: true } });
    expect(thinned.added.join!.radius).toBeCloseTo(ends(long.flat()).radius, 3);
  }, 60000);

  it('traces a sketch along x and z on a panel of the plane xz', async () => {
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
    const sketches = await call<Record<string, PlainSketch[]>>(`v.sketches`);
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
    expect(await chrome.evaluate(load)).toBeNull();
    await frames(3);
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
    const from = onPlane(zoomed, cx, cy);
    const to = onPlane(fitted, cx + 80, cy - 40);
    expect(log[3]!.vector.slice(0, 2)).toEqual([expect.closeTo(to[0] - from[0], 6), expect.closeTo(to[1] - from[1], 6)]);
    expect(log[3]!.pixelsPerUnit[0]).toBeCloseTo(fitted.width / (fitted.x1 - fitted.x0), 6);
  }, 60000);

  it('traces a sketch with one finger on a phone, and gives both fingers to the camera when a second one is pressed', async () => {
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
    expect((await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1).toHaveLength(1);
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

  it('cancels the pull of a viewer that is removed from the page, and makes the next pull with a fresh finger once the viewer is back', async () => {
    await open('page.html', true);
    await call(`v.setBoardMode('p1', 'pull')`);
    const [cx, cy] = center(await view());
    await touch('touchStart', [[cx, cy]]);
    await touch('touchMove', [[cx + 30, cy + 30]]);
    await frames();
    expect((await events<PullEvent>()).map((e) => e.phase)).toEqual(['start', 'move']);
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
    expect((await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1).toEqual([]);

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
    expect((await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1).toEqual([before]);
  }, 60000);

  it('goes on with a stroke and a pull that leave the panel area, and ends them where the pointer is released', async () => {
    await open();
    await call(`v.setBoardMode('p1', 'sketch')`);
    const p = await view();
    const [cx, cy] = center(p);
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
    await mouse('mousePressed', [cx, cy]);
    await mouse('mouseReleased', [cx, cy]);
    await frames();
    expect((await events<PullEvent>()).map((e) => e.phase)).toEqual(['start', 'end']);
  }, 60000);

  it('ends the gesture on a board that a loaded scene does not keep, and tells the page that its sketches are gone', async () => {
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
    expect(log.slice(live.length).map((e) => [e.panel, e.change, e.live, e.sketch?.id ?? null])).toEqual([
      ['p1', 'remove', false, live[0]!.sketch!.id],
      ['p1', 'clear', false, null],
    ]);
    expect((await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1).toBeUndefined();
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
    expect(pulls[2]).toMatchObject({ panel: 'p1', vector: pulls[1]!.vector, pixelsPerUnit: pulls[1]!.pixelsPerUnit, frame: pulls[1]!.frame });
    await mouse('mouseReleased', [cx + 30, cy - 20]);
    await frames();
    expect(await events()).toEqual([]);
  }, 60000);

  it('sends the last events of a dropped board along the axes of its plane, also when the panel shows another plane now', async () => {
    const show = (panel: string): string => `v.store.update((s) => ({ ...s, panels: { ...s.panels, p1: { ...s.panels.p1, panel: '${panel}' } } }))`;
    const pick = show('w');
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
    await chrome.evaluate(`(async () => {
      const scene = JSON.parse(new TextDecoder().decode(tycho.decodeEmbedded(v.querySelector('[data-tycho=scene]').textContent, 'base64')));
      const data = await tycho.Container.parse(tycho.decodeEmbedded(v.querySelector('[data-tycho=data]').textContent, 'base64'));
      scene.panels.v.camera = { kind: '2d', plane: 'xz' };
      await v.loadArrays(scene, Object.fromEntries(data.names().map((name) => [name, data.array(name)])), { keepView: true });
    })()`);
    await frames(3);
    await mouse('mouseReleased', [cx + 30, cy - 36]);
    await frames();
    const added = await call<PlainSketch>(`added`);
    expect(added.controlPoints.slice(-3)).toEqual([expect.closeTo(2, 9), 0, expect.closeTo(3, 9)]);
    const log = await events<SketchEvent | PullEvent>();
    expect(log.map((e) => ('phase' in e ? e.phase : e.change))).toEqual(['start', 'move', 'cancel', 'add']);
    expect((log[3] as SketchEvent).sketch).toEqual(added);
    expect((await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1).toEqual([added]);
    const before = await view();
    await drag(arc(cx, cy, 80, 3.6, 5.8));
    const drawn = (await events<SketchEvent>()).pop()!;
    expect(drawn).toMatchObject({ panel: 'p1', change: 'add', live: false });
    expect(drawn.sketch!.controlPoints.filter((_, i) => i % 3 === 1).every((y) => y === 0)).toBe(true);
    expect(await view()).toEqual(before);
  }, 60000);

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
    const added = await call<PlainSketch[]>(`added`);
    const log = await events<SketchEvent | PullEvent>();
    expect(log.map((e) => [e.panel, 'phase' in e ? e.phase : e.change])).toEqual([
      ['p1', 'cancel'],
      ['p1', 'clear'],
      ['p2', 'clear'],
      ['p1', 'add'],
      ['p2', 'add'],
    ]);
    expect(log.slice(3).map((e) => (e as SketchEvent).sketch)).toEqual(added);
    for (const s of added) expect(s.controlPoints.slice(-3)).toEqual([expect.closeTo(2, 9), 0, expect.closeTo(3, 9)]);
    expect(await call<Record<string, PlainSketch[]>>(`v.sketches`)).toEqual({ p1: [added[0]], p2: [added[1]] });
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
    expect(((before.x0 - after.x0) * before.width) / (before.x1 - before.x0)).toBeCloseTo(80, 0);
    expect(await events()).toEqual([]);
    expect((await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1).toEqual([]);
  }, 60000);

  it('does not select the labels of a panel with a press, a drag, or a tap, in any mode of its board', async () => {
    const selection = (): Promise<{ type: string; text: string }[]> =>
      chrome.evaluate(`[getSelection(), v.shadowRoot.getSelection()].map((s) => ({ type: s.type, text: s.toString() }))`);
    const none = [
      { type: 'None', text: '' },
      { type: 'None', text: '' },
    ];
    const listen = `(() => {
      window.downs = 0;
      document.addEventListener('mousedown', () => downs++, true);
      const text = new TextDecoder().decode(tycho.decodeEmbedded(v.querySelector('[data-tycho=scene]').textContent, 'base64'));
      const data = tycho.decodeEmbedded(v.querySelector('[data-tycho=data]').textContent, 'base64');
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

  it('does not trace a sketch and does not take the pointer on a kiosk viewer', async () => {
    await open('kiosk.html');
    await call(`(v.pause(), v.setBoardMode('p1', 'sketch'))`);
    await frames();
    const p = await view();
    const [cx, cy] = center(p);
    await drag(arc(cx, cy, 60, 3.3, 6.1));
    expect(await events()).toEqual([]);
    const moved = await view();
    expect(Math.abs(moved.x0 - p.x0)).toBeGreaterThan(0.05 * (p.x1 - p.x0));
  }, 60000);

  const pencil = (): string => `v.toolStrip.button('pencil')`;
  const pressed = (panel = 'p1'): Promise<string | null> =>
    call(`v.shownPanel('${panel}')?.declared === v.pencilPanel ? String(v.board.mode('${panel}') === 'sketch') : null`);
  const boarded = (panel = 'p1'): Promise<boolean> => call(`v.shadowRoot.querySelector('.panel[data-id="${panel}"] .pbody').classList.contains('board')`);
  const middle = (element: string): Promise<[number, number]> =>
    call(`((r) => [r.left + r.width / 2, r.top + r.height / 2])(${element}.getBoundingClientRect())`);
  async function click(at: [number, number], modifiers = 0): Promise<void> {
    await mouse('mousePressed', at, true, 1, modifiers);
    await mouse('mouseReleased', at, true, 1, modifiers);
    await frames();
  }
  const kept = async (panel = 'p1'): Promise<Omit<PlainSketch, 'id'>[]> =>
    (await call<Record<string, PlainSketch[]>>(`v.sketches`))[panel]!.map(({ id: _, ...rest }) => rest);
  const early = (): Promise<{ panel: string; change: string; live: boolean; join: SketchDetail['join']; error: number }[]> => call(`early`);
  const resetScene = `v.shadowRoot.querySelector('[aria-label="Reset scene"]').click()`;

  const told = (): Promise<BoardDetail[]> => call(`boards.splice(0)`);
  const press = async (key: string, modifiers = 0): Promise<void> => {
    const sent = { key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), modifiers };
    await chrome.send('Input.dispatchKeyEvent', { type: modifiers === 0 ? 'keyDown' : 'rawKeyDown', ...sent, ...(modifiers === 0 ? { text: key } : {}) });
    await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', ...sent });
    await frames();
  };
  const [CTRL, META, SHIFT] = [2, 4, 8];

  it('switches the first panel that shows the declared panel of the attribute board between the modes sketch and show with the pencil of the tool strip', async () => {
    await open('pencil-two.html');
    expect(await pressed('p1')).toBeNull();
    expect(await pressed('p2')).toBe('false');
    expect(await call(`((b) => [b.getAttribute('aria-label'), b.dataset.tip, b.nextElementSibling.getAttribute('aria-label')])(${pencil()})`)).toEqual([
      'Sketch (E)',
      'Sketch (E)',
      'Select',
    ]);
    const p = await view('p2');
    const [cx, cy] = center(p);
    await click(await middle(pencil()));
    expect(await pressed('p2')).toBe('true');
    expect(await boarded('p2')).toBe(true);
    expect(await told()).toEqual([{ panel: 'p2', mode: 'sketch' }]);
    await drag(arc(cx, cy, 60, 3.3, 6.1));
    const drawn = await events<SketchEvent>();
    expect(drawn[drawn.length - 1]).toMatchObject({ panel: 'p2', change: 'add', live: false });
    near(await view('p2'), p);
    const at = marks(p, drawn[drawn.length - 1]!.sketch!);
    expect(await painted(at)).toEqual([true, true]);
    await click(await middle(pencil()));
    expect(await pressed('p2')).toBe('false');
    expect(await boarded('p2')).toBe(false);
    expect(await told()).toEqual([{ panel: 'p2', mode: 'show' }]);
    expect(await painted(at)).toEqual([true, false]);
    await drag(arc(cx, cy, 60, 3.3, 6.1));
    expect(await events()).toEqual([]);
    const moved = await view('p2');
    expect(Math.abs(moved.x0 - p.x0)).toBeGreaterThan(0.05 * (p.x1 - p.x0));
    expect(await kept('p2')).toHaveLength(1);
    for (const [mode, state] of [
      ['sketch', 'true'],
      ['pull', 'false'],
      ['sketch', 'true'],
      ['show', 'false'],
      ['off', 'false'],
    ] as const) {
      await call(`v.setBoardMode('p2', '${mode}')`);
      expect(await pressed('p2'), mode).toBe(state);
    }
    expect(await told()).toEqual([]);
    for (const from of ['off', 'pull', 'show']) {
      await call(`v.setBoardMode('p2', '${from}')`);
      await click(await middle(pencil()));
      expect(await told(), from).toEqual([{ panel: 'p2', mode: 'sketch' }]);
    }
    await call(`v.store.update((s) => ({ ...s, panels: { ...s.panels, p1: { ...s.panels.p1, panel: 'w' }, p2: { ...s.panels.p2, panel: 'v' } } }))`);
    await frames();
    expect([await pressed('p1'), await pressed('p2')]).toEqual(['false', null]);
  }, 60000);

  it('switches between the modes sketch and show with the key E, on the panel under the pointer or else on the first panel with a pencil', async () => {
    await open('pencil.html');
    const [cx, cy] = center(await view('p2'));
    await call(`v.focus()`);
    await mouse('mouseMoved', [cx, cy], false);
    await press('e');
    expect([await pressed('p1'), await pressed('p2'), await boarded('p2')]).toEqual(['false', 'true', true]);
    expect(await told()).toEqual([{ panel: 'p2', mode: 'sketch' }]);
    await press('E', SHIFT);
    expect([await pressed('p2'), await boarded('p2')]).toEqual(['false', false]);
    expect(await told()).toEqual([{ panel: 'p2', mode: 'show' }]);
    await mouse('mouseMoved', await middle(`v.shadowRoot.querySelector('header')`), false);
    await press('e');
    expect([await pressed('p1'), await pressed('p2')]).toEqual(['true', 'false']);
    expect(await told()).toEqual([{ panel: 'p1', mode: 'sketch' }]);
    for (const modifiers of [CTRL, META]) await press('e', modifiers);
    expect(await pressed('p1')).toBe('true');
    expect(await told()).toEqual([]);
    await call(`(window.outer = [], document.addEventListener('keydown', (e) => outer.push(e.key)))`);
    await press('e');
    expect([await pressed('p1'), await call(`outer`)]).toEqual(['false', []]);
    await open('pencil-two.html');
    await call(`v.focus()`);
    await mouse('mouseMoved', center(await view('p1')), false);
    await press('e');
    expect([await pressed('p1'), await pressed('p2')]).toEqual([null, 'true']);
    for (const name of ['page.html', 'pencil-kiosk.html']) {
      await open(name);
      await call(`(v.focus(), window.outer = [], document.addEventListener('keydown', (e) => outer.push(e.key)))`);
      await press('e');
      expect([await call(`outer`), await told(), await boarded('p1')], name).toEqual([['e'], [], false]);
    }
  }, 60000);

  const recorded = (): Promise<void> =>
    call(`(() => {
      window.h = tycho.history.create();
      window.page = { object: '', setting: 0 };
      window.change = (key, to, opens) => {
        const from = page[key];
        page[key] = to;
        h.record({ label: key, opens, undo: () => (page[key] = from), redo: () => (page[key] = to) });
      };
    })()`);

  it('undoes and redoes the changes of the page with the buttons of the tool strip after an object was opened, and moves nothing', async () => {
    for (const phone of [false, 'upright'] as const) {
      await open('pencil.html', phone);
      await recorded();
      const use = async (id: string): Promise<void> => {
        await click(await middle(`v.toolStrip.button('${id}')`));
        await frames();
      };
      const now = (): Promise<unknown[]> =>
        call(`[page.object, page.setting, ...['undo', 'redo'].map((id) => !v.toolStrip.button(id).disabled), v.sketches.p1?.length ?? 0]`);
      const places = (): Promise<number[][]> =>
        call(`[v.toolStrip, ...['pencil', 'select', 'undo', 'redo', 'clear'].map((id) => v.toolStrip.button(id)), v.shadowRoot.querySelector('.panel')]
          .map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })`);
      await use('pencil');
      const before = await places();
      expect(await now()).toEqual(['', 0, false, false, 0]);
      await call(`change('object', 'halo', true)`);
      await call(`change('setting', 1)`);
      await frames();
      expect(await now()).toEqual(['halo', 1, true, false, 0]);
      const states = [
        ['halo', 0, true, true, 0],
        ['', 0, false, true, 0],
      ];
      for (const state of states) {
        await use('undo');
        expect(await now()).toEqual(state);
        expect(await places()).toEqual(before);
      }
      await use('redo');
      expect(await now()).toEqual(states[0]);
      await use('redo');
      expect(await now()).toEqual(['halo', 1, true, false, 0]);
      await call(`(v.addSketch('p1', [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], { controlPoints: true }), v.markSketchHistory('p1'))`);
      await call(`change('setting', 2)`);
      await use('undo');
      expect(await now()).toEqual(['halo', 2, true, true, 0]);
      await use('undo');
      expect(await now()).toEqual(['halo', 1, true, true, 0]);
      expect(await places()).toEqual(before);
    }
  }, 60000);

  it('redoes with redoSketch what undoSketch has undone after an object was opened', async () => {
    await open('pencil.html');
    await recorded();
    await click(await middle(pencil()));
    await call(`(v.addSketch('p1', [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], { controlPoints: true }), v.markSketchHistory('p1'))`);
    await call(`(change('object', 'halo', true), change('setting', 1))`);
    const now = (): Promise<unknown[]> => call(`[page.object, page.setting, v.sketches.p1?.length ?? 0]`);
    const states = [
      ['halo', 1, 1],
      ['halo', 0, 1],
      ['', 0, 1],
      ['', 0, 0],
    ];
    for (const state of states.slice(1)) {
      await call(`v.undoSketch('p1')`);
      expect(await now()).toEqual(state);
    }
    for (const state of states.slice(0, -1).reverse()) {
      await call(`v.redoSketch('p1')`);
      expect(await now()).toEqual(state);
    }
    for (const change of ['undoSketch', 'redoSketch'])
      expect(await call(`(() => { try { v.${change}('none'); } catch (e) { return e.name; } })()`), change).toBe('RangeError');
    expect(await now()).toEqual(states[0]);
  }, 60000);

  it('starts the history at the sketches of the page with startSketchHistory, and leaves no undo of an earlier sketch', async () => {
    const now = (): Promise<unknown[]> =>
      call(`[v.sketches.p1.length, v.sketches.p1[0]?.controlPoints[1], ...['undo', 'redo'].map((id) => !v.toolStrip.button(id).disabled)]`);
    const curve = (y: number): string => `[0, ${y}, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], { controlPoints: true }`;
    for (const paged of [false, true]) {
      await open('pencil.html');
      if (paged) await recorded();
      await click(await middle(pencil()));
      await call(`(v.addSketch('p1', ${curve(0)}), v.markSketchHistory('p1'), v.clearSketches('p1'), v.markSketchHistory('p1'))`);
      await call(`v.addSketch('p1', ${curve(0.25)})`);
      expect(await now(), String(paged)).toEqual([1, 0.25, true, false]);
      await call(`v.startSketchHistory('p1')`);
      expect(await now(), String(paged)).toEqual([1, 0.25, false, false]);
      if (paged) expect(await call(`[h.can('undo'), h.can('redo')]`)).toEqual([false, false]);
      await call(`(v.setSketch('p1', v.sketches.p1[0].id, ${curve(0.5)}), v.markSketchHistory('p1'))`);
      expect(await now(), String(paged)).toEqual([1, 0.5, true, false]);
      await call(`v.undoSketch('p1')`);
      expect(await now(), String(paged)).toEqual([1, 0.25, false, true]);
      await call(`v.redoSketch('p1')`);
      expect(await now(), String(paged)).toEqual([1, 0.5, true, false]);
      expect(await call(`(() => { try { v.startSketchHistory('none'); } catch (e) { return e.name; } })()`)).toBe('RangeError');
    }
  }, 60000);

  it('undoes the actions before a sketch once its board was dropped by a 3d camera, and redoes them', async () => {
    const camera = async (to: string): Promise<void> => {
      await call(`((s) => { s.value = '${to}'; s.dispatchEvent(new Event('change', { bubbles: true })); })(
        v.shadowRoot.querySelector('.panel[data-id="p1"] .cam select'))`);
      await frames(3);
    };
    const now = (): Promise<unknown[]> => call(`[page.setting, v.sketches.p1?.length ?? null, h.can('undo'), h.can('redo')]`);
    for (const back of [false, true]) {
      await open('pencil.html');
      await recorded();
      await call(`change('setting', 1)`);
      await click(await middle(pencil()));
      await call(`(v.addSketch('p1', [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], { controlPoints: true }), v.markSketchHistory('p1'))`);
      await camera('3d');
      if (back) await camera('xy');
      const count = back ? 0 : null;
      expect(await now()).toEqual([1, count, true, false]);
      await press('z', CTRL);
      expect(await now()).toEqual([0, count, false, true]);
      await press('z', CTRL | SHIFT);
      expect(await now()).toEqual([1, count, true, false]);
      expect(await call('errors')).toEqual([]);
    }
    await open('pencil.html');
    await recorded();
    await call(`document.body.append(document.createElement('tycho-history-buttons'))`);
    const enabled = (): Promise<boolean> => call(`!document.querySelector('tycho-history-buttons').shadowRoot.querySelector('[name=undo]').disabled`);
    await call(`(v.addSketch('p1', [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], { controlPoints: true }), v.markSketchHistory('p1'))`);
    expect(await enabled()).toBe(true);
    await camera('3d');
    expect(await enabled()).toBe(false);
  }, 60000);

  it('cancels a stroke and a drag under way when an action of the page is undone or redone, and keeps the redo at the release', async () => {
    await open('pencil.html');
    await recorded();
    await click(await middle(pencil()));
    await call(`(v.addSketch('p1', [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], { controlPoints: true }), v.markSketchHistory('p1'))`);
    await call(`(change('object', 'halo', true), change('setting', 1), change('setting', 2))`);
    const p = await view();
    const [cx, cy] = center(p);
    const points = (): Promise<number[]> => call(`Array.from(v.sketches.p1[0].controlPoints)`);
    const before = await points();
    const [x, y] = onPage(p, before[0]!, before[1]!);
    const paths = {
      stroke: arc(cx, cy, 60, 3.3, 6.1).filter((_, i) => i % 4 === 0),
      drag: Array.from({ length: 10 }, (_, i): [number, number] => [x + 3 * i, y + 3 * i]),
    };
    const ways: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
      ['key', () => press('z', CTRL), () => press('z', CTRL | SHIFT)],
      ['strip', () => call(`v.toolStrip.button('undo').click()`), () => call(`v.toolStrip.button('redo').click()`)],
      ['method', () => call(`v.undoSketch('p1')`), () => call(`v.redoSketch('p1')`)],
    ];
    for (const [kind, path] of Object.entries(paths))
      for (const [way, undo, redo] of ways) {
        for (const [step, setting] of [
          [undo, 1],
          [undo, 0],
          [redo, 1],
          [redo, 2],
        ] as const) {
          await mouse('mousePressed', path[0]!, true);
          for (const at of path.slice(1, 7)) await mouse('mouseMoved', at, true);
          await frames();
          expect(await call(`v.board.gesture?.kind ?? null`), `${kind}, ${way}`).toBe(kind);
          await step();
          expect(await call(`[page.setting, v.board.gesture]`), `${kind}, ${way}`).toEqual([setting, null]);
          for (const at of path.slice(7)) await mouse('mouseMoved', at, true);
          await mouse('mouseReleased', path.at(-1)!, true);
          await frames();
          expect(await call(`[v.sketches.p1.length, h.can('redo')]`), `${kind}, ${way}`).toEqual([1, setting < 2]);
          expect(await points(), `${kind}, ${way}`).toEqual(before);
        }
      }
  }, 60000);

  const history = (panel = 'p1'): Promise<{ undo: number; redo: number; at: number }> => call(`v.sketchHistory('${panel}')`);
  const changes = async (): Promise<[string, string][]> => (await events<SketchEvent>()).filter((e) => !e.live).map((e) => [e.panel, e.change]);

  const select = (): string => `v.toolStrip.button('select')`;
  const selecting = (): Promise<[boolean, string | null]> => call(`((b) => [b.disabled, b.getAttribute('aria-pressed')])(${select()})`);
  const selection = (panel = 'p1'): Promise<{ id: number; points: number[] } | null> => call(`v.board.selection('${panel}')`);
  const pointsOf = (p: PanelView, s: { controlPoints: number[] }): [number, number][] =>
    Array.from({ length: s.controlPoints.length / 3 }, (_, i) => onPage(p, s.controlPoints[3 * i]!, s.controlPoints[3 * i + 1]!));
  async function rows(p: PanelView, step: number): Promise<{ upper: PlainSketch; lower: PlainSketch; at: (row: -1 | 1, i: number) => [number, number] }> {
    const [cx, cy] = center(p);
    const at = (row: -1 | 1, i: number): [number, number] => [cx + step * (i - 2), cy + row * step];
    const row = (r: -1 | 1): string => JSON.stringify(Array.from({ length: 5 }, (_, i) => [...onPlane(p, ...at(r, i)), 0]).flat());
    const upper = await call<PlainSketch>(`v.addSketch('p1', ${row(-1)}, { controlPoints: true })`);
    const lower = await call<PlainSketch>(`v.addSketch('p1', ${row(1)}, { controlPoints: true })`);
    await frames();
    await events();
    return { upper, lower, at };
  }
  const straight = ([x0, y0]: [number, number], [x1, y1]: [number, number], count = 12): [number, number][] =>
    Array.from({ length: count + 1 }, (_, i): [number, number] => [x0 + ((x1 - x0) * i) / count, y0 + ((y1 - y0) * i) / count]);
  async function tap(at: [number, number]): Promise<void> {
    await touch('touchStart', [at]);
    await touch('touchEnd', []);
    await frames();
  }
  async function swipe(path: [number, number][]): Promise<void> {
    await touch('touchStart', [path[0]!]);
    for (let i = 1; i < path.length; i++) {
      await touch('touchMove', [path[i]!]);
      if (i % 4 === 0) await frames(1);
    }
    await touch('touchEnd', []);
    await frames();
  }

  it('enables Select beside the pencil in the mode sketch, selects control points with Shift or Select, moves them together, and empties the selection', async () => {
    await open('pencil.html');
    expect(await selecting()).toEqual([true, 'false']);
    expect(
      await call(
        `((b) => [b.getAttribute('aria-label'), b.previousElementSibling.getAttribute('aria-label'), b.nextElementSibling.getAttribute('aria-label')])(${select()})`,
      ),
    ).toEqual(['Select', 'Sketch (E)', 'Undo']);
    await click(await middle(pencil()));
    expect(await selecting()).toEqual([false, 'false']);
    const p = await view();
    const [cx, cy] = center(p);
    const { upper, lower, at } = await rows(p, 60);
    await click(at(-1, 1), SHIFT);
    expect(await selection()).toEqual({ id: upper.id, points: [1] });
    await click(at(-1, 3), SHIFT);
    expect(await selection()).toEqual({ id: upper.id, points: [1, 3] });
    await click(at(-1, 1), SHIFT);
    expect(await selection()).toEqual({ id: upper.id, points: [3] });
    const light = async (xy: [number, number]): Promise<number> => (await pixel(xy)).slice(0, 3).reduce((sum, v) => sum + v, 0);
    expect((await light(at(-1, 3))) - (await light(at(-1, 1)))).toBeGreaterThan(300);
    await drag(straight([cx - 150, cy - 90], [cx - 30, cy - 30]), 6, SHIFT);
    expect(await selection()).toEqual({ id: upper.id, points: [0, 1, 3] });
    expect([await kept(), await events(), await history()]).toEqual([[upper, lower].map(({ id: _, ...rest }) => rest), [], { undo: 0, redo: 0, at: 0 }]);
    const [x0, y0] = at(-1, 0);
    await drag(straight([x0 + 3, y0 - 2], [x0 + 23, y0 + 28]));
    const moved = (await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1!;
    const from = pointsOf(p, upper);
    expect(pointsOf(p, moved[0]!).map(([x, y], i) => [Math.round(x - from[i]![0]), Math.round(y - from[i]![1])])).toEqual([
      [20, 30],
      [20, 30],
      [0, 0],
      [20, 30],
      [0, 0],
    ]);
    expect(moved[1]).toEqual(lower);
    const edits = await events<SketchEvent>();
    expect(edits.length).toBeGreaterThan(1);
    expect(edits.every((e) => e.change === 'edit' && e.sketch!.id === upper.id)).toBe(true);
    expect(edits.map((e) => e.live)).toEqual([...edits.slice(1).map(() => true), false]);
    expect(await history()).toMatchObject({ undo: 1, redo: 0 });
    expect(await selection()).toEqual({ id: upper.id, points: [0, 1, 3] });
    await press('z', CTRL);
    expect((await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1).toEqual([upper, lower]);
    expect(await selection()).toEqual({ id: upper.id, points: [0, 1, 3] });
    await events();
    await click([cx, cy]);
    expect(await selection()).toBeNull();
    expect((await events<SketchEvent>()).map((e) => e.change)).toEqual(['remove']);
    await click(await middle(select()));
    expect(await selecting()).toEqual([false, 'true']);
    await drag(straight([cx - 30, cy + 30], [cx + 150, cy + 90]));
    expect(await selection()).toEqual({ id: lower.id, points: [2, 3, 4] });
    await click(at(1, 0));
    expect(await selection()).toEqual({ id: lower.id, points: [0, 2, 3, 4] });
    expect([await kept(), await events()]).toEqual([[upper, lower].map(({ id: _, ...rest }) => rest), []]);
    await click(await middle(pencil()));
    expect([await selecting(), await selection()]).toEqual([[true, 'false'], null]);
    await click(await middle(pencil()));
    expect([await selecting(), await selection()]).toEqual([[false, 'false'], null]);
    await click(await middle(select()));
    await call(`v.setBoardMode('p1', 'pull')`);
    expect(await selecting()).toEqual([true, 'false']);
    expect(await call(`errors`)).toEqual([]);
  }, 60000);

  it('selects every control point of a curve at a double click on it, and leaves the camera where it is', async () => {
    await open('pencil.html');
    await click(await middle(pencil()));
    const p = await view();
    const [cx, cy] = center(p);
    const { upper, lower } = await rows(p, 60);
    const twice = async (at: [number, number]): Promise<void> => {
      await mouse('mousePressed', at);
      await mouse('mouseReleased', at);
      await mouse('mousePressed', at, true, 2);
      await mouse('mouseReleased', at, true, 2);
      await frames();
    };
    await twice([cx - 30, cy + 60]);
    expect(await selection()).toEqual({ id: lower.id, points: [0, 1, 2, 3, 4] });
    await twice([cx + 60, cy - 60]);
    expect(await selection()).toEqual({ id: upper.id, points: [0, 1, 2, 3, 4] });
    await twice([cx + 30, cy]);
    expect(await selection()).toBeNull();
    near(await view(), p);
    expect((await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1).toEqual([upper, lower]);
    expect(await call(`errors`)).toEqual([]);
  }, 60000);

  it('selects with one finger on a phone while Select is pressed, and with a double tap, and puts the moved points back when a second finger is pressed', async () => {
    await open('pencil.html', true);
    await tap(await middle(pencil()));
    expect(await selecting()).toEqual([false, 'false']);
    await tap(await middle(select()));
    expect(await selecting()).toEqual([false, 'true']);
    const p = await view();
    const [cx, cy] = center(p);
    const { upper, lower, at } = await rows(p, 50);
    await tap([at(-1, 1)[0] + 12, at(-1, 1)[1] - 12]);
    await tap(at(-1, 2));
    expect(await selection()).toEqual({ id: upper.id, points: [1, 2] });
    await swipe(straight([cx - 75, cy - 85], [cx - 108, cy - 25], 8));
    expect(await selection()).toEqual({ id: upper.id, points: [0, 1, 2] });
    expect([(await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1, await events()]).toEqual([[upper, lower], []]);
    const [x1, y1] = at(-1, 1);
    await touch('touchStart', [[x1, y1]]);
    for (let i = 1; i <= 6; i++) await touch('touchMove', [[x1 + 3 * i, y1 + 4 * i]]);
    await frames();
    const live = await events<SketchEvent>();
    expect(live.length).toBeGreaterThan(0);
    expect(live.every((e) => e.change === 'edit' && e.live)).toBe(true);
    expect(pointsOf(p, live[live.length - 1]!.sketch!).map(([x], i) => Math.round(x - at(-1, i)[0]))).toEqual([18, 18, 18, 0, 0]);
    const second: [number, number] = [cx + 110, cy + 5];
    await touch('touchStart', [[x1 + 18, y1 + 24], second]);
    await frames();
    expect((await events<SketchEvent>()).map((e) => [e.change, e.live])).toEqual([['edit', false]]);
    expect((await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1).toEqual([upper, lower]);
    for (let i = 1; i <= 10; i++)
      await touch('touchMove', [
        [x1 + 18 - 4 * i, y1 + 24],
        [second[0] + 4 * i, second[1]],
      ]);
    await frames();
    await touch('touchEnd', []);
    await frames();
    const zoomed = await view();
    expect(zoomed.x1 - zoomed.x0).toBeLessThan(0.9 * (p.x1 - p.x0));
    expect([(await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1, await events(), await history()]).toEqual([
      [upper, lower],
      [],
      { undo: 0, redo: 0, at: 0 },
    ]);
    expect(await selection()).toEqual({ id: upper.id, points: [0, 1, 2] });
    const before = pointsOf(zoomed, upper);
    await swipe(straight(before[2]!, [before[2]![0] + 10, before[2]![1] + 40], 8));
    const moved = (await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1![0]!;
    expect(pointsOf(zoomed, moved).map(([x, y], i) => [Math.round(x - before[i]![0]), Math.round(y - before[i]![1])])).toEqual([
      [10, 40],
      [10, 40],
      [10, 40],
      [0, 0],
      [0, 0],
    ]);
    expect(await history()).toMatchObject({ undo: 1, redo: 0 });
    const below = pointsOf(zoomed, lower);
    const on: [number, number] = [(below[2]![0] + below[3]![0]) / 2, below[2]![1] + 10];
    await touch('touchStart', [on]);
    await touch('touchEnd', []);
    await touch('touchStart', [[on[0] + 6, on[1] - 4]]);
    await touch('touchEnd', []);
    await frames();
    expect(await selection()).toEqual({ id: lower.id, points: [0, 1, 2, 3, 4] });
    await tap(await middle(select()));
    expect([await selecting(), await selection()]).toEqual([[false, 'false'], { id: lower.id, points: [0, 1, 2, 3, 4] }]);
    await tap([on[0], on[1] - 60]);
    expect(await selection()).toBeNull();
    expect((await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1).toHaveLength(2);
    expect(await call(`errors`)).toEqual([]);
  }, 60000);

  async function squared(p: PanelView): Promise<{ sketch: PlainSketch; c: [number, number] }> {
    const c = center(p);
    const offsets = [
      [-60, -60],
      [60, -60],
      [60, 60],
      [-60, 60],
      [0, 0],
    ];
    const points = offsets.flatMap(([dx, dy]) => [...onPlane(p, c[0] + dx!, c[1] + dy!), 0]);
    const sketch = await call<PlainSketch>(`v.addSketch('p1', ${JSON.stringify(points)}, { controlPoints: true })`);
    await frames();
    await events();
    return { sketch, c };
  }
  const placed = async (p: PanelView, [cx, cy]: [number, number]): Promise<[number, number][]> =>
    pointsOf(p, (await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1![0]!).map(([x, y]) => [Math.round(x - cx) + 0, Math.round(y - cy) + 0]);
  const around = ([cx, cy]: [number, number], [x, y]: [number, number], turn: number, count = 12): [number, number][] =>
    Array.from({ length: count + 1 }, (_, i): [number, number] => {
      const a = (turn * i) / count;
      return [cx + (x - cx) * Math.cos(a) - (y - cy) * Math.sin(a), cy + (x - cx) * Math.sin(a) + (y - cy) * Math.cos(a)];
    });
  const ROTATED = [
    [60, -60],
    [60, 60],
    [-60, 60],
    [-60, -60],
    [0, 0],
  ];

  it('displays the selection box, and rotates, scales, and moves the selection with the mouse, each as one state that the keys of the history undo and redo', async () => {
    await open('pencil.html');
    await click(await middle(pencil()));
    const p = await view();
    const { sketch, c } = await squared(p);
    const [cx, cy] = c;
    const edge: [number, number] = [cx - 72, cy + 30];
    const corner: [number, number] = [cx + 72, cy + 72];
    expect([(await pixel(edge))[3], (await pixel(corner))[3]]).toEqual([0, 0]);
    await drag(straight([cx - 100, cy - 100], [cx + 100, cy + 100]), 6, SHIFT);
    expect(await selection()).toEqual({ id: sketch.id, points: [0, 1, 2, 3, 4] });
    expect([(await pixel(edge))[3]! > 150, (await pixel(corner))[3]! > 150]).toEqual([true, true]);
    await drag(around(c, [cx + 84, cy + 84], Math.PI / 2), 3);
    expect(await placed(p, c)).toEqual(ROTATED);
    const turns = await events<SketchEvent>();
    expect(turns.length).toBeGreaterThan(1);
    expect(turns.map((e) => [e.change, e.live, e.error])).toEqual([...turns.slice(1).map(() => ['edit', true, 0]), ['edit', false, 0]]);
    await drag(straight(corner, [corner[0] + 30, corner[1] + 30]));
    expect(await placed(p, c)).toEqual([
      [90, -60],
      [90, 90],
      [-60, 90],
      [-60, -60],
      [15, 15],
    ]);
    await drag(straight([cx + 40, cy - 30], [cx + 20, cy - 20]));
    expect((await placed(p, c))[4]).toEqual([-5, 25]);
    expect(await history()).toMatchObject({ undo: 3, redo: 0 });
    await events();
    await press('z', CTRL);
    await press('z', CTRL);
    await press('z', CTRL);
    expect((await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1).toEqual([sketch]);
    await press('z', CTRL | SHIFT);
    expect(await placed(p, c)).toEqual(ROTATED);
    expect(await changes()).toEqual([
      ['p1', 'undo'],
      ['p1', 'undo'],
      ['p1', 'undo'],
      ['p1', 'redo'],
    ]);
    expect(await selection()).toEqual({ id: sketch.id, points: [0, 1, 2, 3, 4] });
    expect(await call(`errors`)).toEqual([]);
  }, 60000);

  it('rotates and scales the selection with one finger on a phone, and puts the points back when a second finger is pressed', async () => {
    await open('pencil.html', true);
    await tap(await middle(pencil()));
    const p = await view();
    const { sketch, c } = await squared(p);
    const [cx, cy] = c;
    await touch('touchStart', [[cx - 60, cy - 60]]);
    await touch('touchEnd', []);
    await touch('touchStart', [[cx - 58, cy - 61]]);
    await touch('touchEnd', []);
    await frames();
    expect(await selection()).toEqual({ id: sketch.id, points: [0, 1, 2, 3, 4] });
    await swipe(around(c, [cx + 92, cy + 92], Math.PI / 2));
    expect(await placed(p, c)).toEqual(ROTATED);
    expect(await history()).toMatchObject({ undo: 1 });
    await events();
    await touch('touchStart', [[cx + 75, cy + 75]]);
    for (let i = 1; i <= 6; i++) await touch('touchMove', [[cx + 75 + 5 * i, cy + 75 + 5 * i]]);
    await frames();
    const live = await events<SketchEvent>();
    expect(live.length).toBeGreaterThan(0);
    expect(live.every((e) => e.change === 'edit' && e.live)).toBe(true);
    await touch('touchStart', [
      [cx + 105, cy + 105],
      [cx - 100, cy - 120],
    ]);
    await frames();
    await touch('touchEnd', []);
    await frames();
    expect((await events<SketchEvent>()).map((e) => [e.change, e.live])).toEqual([['edit', false]]);
    expect(await history()).toMatchObject({ undo: 1, redo: 0 });
    const q = await view();
    const moved = [q.left + q.width / 2 - (p.left + p.width / 2), q.top + q.height / 2 - (p.top + p.height / 2)];
    expect(moved.map((v) => Math.abs(v) < 1e-6)).toEqual([true, true]);
    expect(await placed(p, c)).toEqual(ROTATED);
    await swipe(straight([cx + 75, cy + 75], [cx + 105, cy + 105], 8));
    expect((await placed(p, c))[4]).toEqual([15, 15]);
    expect(await history()).toMatchObject({ undo: 2, redo: 0 });
    expect(await call(`errors`)).toEqual([]);
  }, 60000);

  it('goes back in the sketch history with Ctrl+Z and Cmd+Z, and returns with Ctrl+Shift+Z, Cmd+Shift+Z, and Ctrl+Y, after a stroke on the board', async () => {
    await open('pencil.html');
    await call(`v.setBoardMode('p1', 'sketch')`);
    const [cx, cy] = center(await view());
    await drag(arc(cx, cy, 60, 3.3, 6.1));
    await drag(arc(cx, cy, 90, 0.2, 2.5));
    const both = await kept();
    const ats = [0, (await history()).at];
    expect(await history()).toMatchObject({ undo: 2, redo: 0 });
    await events();
    await call(`(window.outer = [], document.addEventListener('keydown', (e) => outer.push(e.key)))`);
    await press('z', CTRL);
    expect([await kept(), await history()]).toEqual([[both[0]], { undo: 1, redo: 1, at: expect.any(Number) }]);
    ats.splice(1, 0, (await history()).at);
    await press('z', META);
    expect([await kept(), await history()]).toEqual([[], { undo: 0, redo: 2, at: 0 }]);
    await press('z', META);
    expect(await history()).toEqual({ undo: 0, redo: 2, at: 0 });
    await press('z', CTRL | SHIFT);
    expect([await kept(), await history()]).toEqual([[both[0]], { undo: 1, redo: 1, at: ats[1] }]);
    await press('Z', META | SHIFT);
    expect([await kept(), await history()]).toEqual([both, { undo: 2, redo: 0, at: ats[2] }]);
    await press('z', CTRL);
    await press('y', CTRL);
    expect([await kept(), await history()]).toEqual([both, { undo: 2, redo: 0, at: ats[2] }]);
    expect(await changes()).toEqual([
      ['p1', 'undo'],
      ['p1', 'undo'],
      ['p1', 'redo'],
      ['p1', 'redo'],
      ['p1', 'undo'],
      ['p1', 'redo'],
    ]);
    expect(await call(`outer`)).toEqual([]);
    await press('y', META);
    await press('z', CTRL | 1);
    expect(await history()).toEqual({ undo: 2, redo: 0, at: ats[2] });
    expect(await call(`outer`)).toEqual(['y', 'z']);
    expect(await call(`errors`)).toEqual([]);
  }, 60000);

  it('reads the keys of the sketch history for the board in the mode sketch that was pressed last, or else for the first one, and leaves them to the page without such a board', async () => {
    await open('pencil.html');
    await call(`(v.setBoardMode('p1', 'sketch'), v.setBoardMode('p2', 'sketch'))`);
    const [one, two] = [center(await view('p1')), center(await view('p2'))];
    await drag(arc(...one, 60, 3.3, 6.1));
    await drag(arc(...two, 60, 3.3, 6.1));
    await press('z', CTRL);
    expect([(await kept('p1')).length, (await kept('p2')).length]).toEqual([1, 0]);
    await press('z', CTRL | SHIFT);
    await drag(arc(...one, 90, 0.2, 2.5));
    await press('z', CTRL);
    expect([(await kept('p1')).length, (await kept('p2')).length]).toEqual([1, 1]);
    await call(`v.setBoardMode('p1', 'show')`);
    await press('z', CTRL);
    expect([(await kept('p1')).length, (await kept('p2')).length]).toEqual([1, 0]);
    await call(`(v.setBoardMode('p2', 'show'), window.outer = [], document.addEventListener('keydown', (e) => outer.push([e.key, e.defaultPrevented])))`);
    await press('z', CTRL);
    await press('z', CTRL | SHIFT);
    expect([(await kept('p1')).length, (await kept('p2')).length]).toEqual([1, 0]);
    expect(await call(`outer`)).toEqual([
      ['z', false],
      ['z', false],
    ]);
    await open('pencil-kiosk.html');
    await call(`(v.focus(), v.setBoardMode('p1', 'sketch'), v.addSketch('p1', [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], { controlPoints: true }))`);
    await call(
      `(v.markSketchHistory('p1'), v.markSketchHistory('p1'), window.outer = [], document.addEventListener('keydown', (e) => outer.push([e.key, e.defaultPrevented])))`,
    );
    const marked = await history();
    expect(marked).toMatchObject({ undo: 2, redo: 0 });
    await press('z', CTRL);
    expect([await history(), await call(`outer`)]).toEqual([marked, [['z', false]]]);
  }, 60000);

  it('leaves Ctrl+Z to a text field of the page and to a text field in the viewer, and reads it from a button of the viewer', async () => {
    await open('pencil.html');
    await call(`v.setBoardMode('p1', 'sketch')`);
    const [cx, cy] = center(await view());
    await drag(arc(cx, cy, 60, 3.3, 6.1));
    await drag(arc(cx, cy, 90, 0.2, 2.5));
    const drawn = await history();
    await call(`(window.outer = [], addEventListener('keydown', (e) => outer.push([e.key, e.defaultPrevented])))`);
    await call(`(window.field = document.createElement('input'), field.value = 'abc', document.body.append(field), field.focus())`);
    expect(await call(`document.activeElement === field`)).toBe(true);
    await press('z', CTRL);
    await press('z', CTRL | SHIFT);
    await press('y', CTRL);
    expect(await history()).toEqual(drawn);
    await call(`(v.shadowRoot.append(field), field.focus())`);
    expect(await call(`v.shadowRoot.activeElement === field`)).toBe(true);
    await press('z', CTRL);
    await press('z', META);
    expect(await history()).toEqual(drawn);
    expect(await call(`outer`)).toEqual(Array.from({ length: 5 }, (_, i) => [i === 2 ? 'y' : 'z', false]));
    await call(
      `(window.area = document.createElement('div'), area.contentEditable = 'true', area.textContent = 'abc', v.shadowRoot.append(area), area.focus())`,
    );
    await press('z', CTRL);
    expect(await history()).toEqual(drawn);
    await call(`(outer.length = 0, ${pencil()}.focus())`);
    expect(await call(`v.shadowRoot.activeElement?.shadowRoot?.activeElement?.tagName`)).toBe('BUTTON');
    await press('z', CTRL);
    expect(await history()).toMatchObject({ undo: 1, redo: 1 });
    expect(await call(`outer`)).toEqual([]);
  }, 60000);

  it('replaces and samples a sketch from the page, and keeps one open sketch on a board with the options single and closingRule', async () => {
    await open('pencil.html');
    await call(`v.setBoardMode('p1', 'sketch', { single: true, closingRule: false })`);
    const p = await view();
    const [cx, cy] = center(p);
    await drag(arc(cx, cy, 60, 3.3, 6.1));
    await drag(arc(cx, cy, 70, 0, 2 * Math.PI - 0.1));
    const [drawn] = await call<PlainSketch[]>(`v.sketches.p1`);
    expect([(await kept()).length, drawn!.closed]).toEqual([1, false]);
    expect(await history()).toMatchObject({ undo: 2, redo: 0 });
    await events();
    const exact = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, -1, 2, 0];
    const set = await call<PlainSketch>(`v.setSketch('p1', ${drawn!.id}, ${JSON.stringify(exact)}, { controlPoints: true, closed: true })`);
    expect(set).toEqual({ id: drawn!.id, closed: true, degree: 3, controlPoints: exact, knots: Array.from({ length: 12 }, (_, i) => i) });
    expect(await call(`v.sketches.p1`)).toEqual([set]);
    expect(await changes()).toEqual([['p1', 'edit']]);
    expect(await history()).toMatchObject({ undo: 2, redo: 0 });
    const sampled = await call<{ typed: boolean; values: number[] }>(
      `((s) => ({ typed: s instanceof Float64Array, values: [...s] }))(v.sampleSketch('p1', ${drawn!.id}, 4))`,
    );
    expect([sampled.typed, sampled.values.length]).toEqual([true, 3 * 4 * 5]);
    for (const i of [0, 7, 19]) {
      const at = splineAt(set, 3 + i / 4);
      for (let k = 0; k < 3; k++) expect(sampled.values[3 * i + k], `sample ${i}, coordinate ${k}`).toBeCloseTo(at[k]!, 12);
    }
    expect(await call(`v.sampleSketch('p1', ${drawn!.id}).length`)).toBe(3 * 16 * 5);
    await settle();
    await open('pencil.html', false, true);
    expect(await kept()).toEqual([{ closed: true, degree: 3, controlPoints: exact, knots: set.knots }]);
    await drag(arc(cx, cy, 70, 0, 2 * Math.PI - 0.1));
    expect((await kept()).map((s) => s.closed)).toEqual([true, true]);
    expect(await call(`errors`)).toEqual([]);
  }, 60000);

  it('does not show the pencil of the tool strip without the attribute board, for a panel with a 3d camera, and on a kiosk viewer, and shows it under minimal', async () => {
    const shown = (tool: string): Promise<boolean> =>
      call(`((b) => !!b && !b.hidden && b.getClientRects().length > 0 && v.toolStrip.getClientRects().length > 0)(v.toolStrip.button('${tool}'))`);
    await open('page.html');
    expect([await shown('pencil'), await shown('select')]).toEqual([false, false]);
    await open('pencil.html');
    expect([await shown('pencil'), await shown('select')]).toEqual([true, true]);
    await open('pencil-minimal.html');
    expect([await shown('pencil'), await shown('select')]).toEqual([true, true]);
    await click(await middle(pencil()));
    expect(await pressed()).toBe('true');
    await open('pencil-kiosk.html');
    expect([await shown('pencil'), await shown('select')]).toEqual([false, false]);
    await open('pencil-kiosk-panels.html');
    expect(await call(`[...v.shadowRoot.querySelectorAll('.pheader .reset')].map((b) => b.getClientRects().length > 0)`)).toEqual([true, true]);
    expect([await shown('pencil'), await shown('select')]).toEqual([false, false]);
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'pencil-3d.html')}` });
    expect(
      await chrome.evaluate(`(async () => {
        while (!document.querySelector('tycho-viewer')?.state) await new Promise((r) => setTimeout(r, 50));
        const v = document.querySelector('tycho-viewer');
        const b = v.toolStrip.button('pencil');
        return [v.shadowRoot.querySelectorAll('.pheader').length, !!b && !b.hidden, errors.length];
      })()`),
    ).toEqual([2, false, 0]);
  }, 60000);

  it('gives the pencil and Select of the tool strip a touch target of at least 24 px on a phone, where a tap presses the pencil and one finger then traces a sketch', async () => {
    const rect = (element: string): Promise<{ left: number; right: number; top: number; bottom: number; width: number; height: number }> =>
      call(`((r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }))(${element}.getBoundingClientRect())`);
    await open('pencil.html', 'upright');
    const box = await rect(pencil());
    const beside = await rect(select());
    expect([box.width >= 24, box.height >= 24, beside.width >= 24, beside.height >= 24]).toEqual([true, true, true, true]);
    expect(box.bottom <= beside.top || beside.bottom <= box.top || box.right <= beside.left || beside.right <= box.left).toBe(true);
    const my = (box.top + box.bottom) / 2;
    const at: [number, number] = [(box.left + box.right) / 2, my];
    await chrome.touchTap(...at);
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
    await chrome.touchTap(...at);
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
    expect([await kept('p1'), await kept('p2')]).toEqual(before);
    const forced = { how: 'forced', gap: 0, radius: 0 };
    expect(await early()).toEqual([
      { panel: 'p1', change: 'add', live: false, join: null, error: 0 },
      { panel: 'p1', change: 'add', live: false, join: forced, error: 0 },
      { panel: 'p2', change: 'add', live: false, join: forced, error: 0 },
    ]);
    expect([await pressed('p1'), await pressed('p2')]).toEqual(['true', 'false']);
    expect([await boarded('p1'), await boarded('p2')]).toEqual([true, false]);
    expect(await told()).toEqual([{ panel: 'p1', mode: 'sketch' }]);
    const at = marks(await view(), before[0]![0]!);
    expect(await painted(at)).toEqual([true, true]);
    expect(await call(`v.sketchHistory('p1')`)).toEqual({ undo: 0, redo: 0, at: 0 });
    await call(
      `((first) => { v.clearSketches('p1'); v.addSketch('p1', first.controlPoints, { controlPoints: true, closed: first.closed }); })(v.sketches.p1[0])`,
    );
    await click(await middle(pencil()));
    await told();
    await open('pencil.html', false, true);
    expect([await kept('p1'), await kept('p2')]).toEqual([[before[0]![0]], before[1]]);
    expect([await pressed('p1'), await pressed('p2')]).toEqual(['false', 'false']);
    expect([await boarded('p1'), await boarded('p2')]).toEqual([false, false]);
    expect(await told()).toEqual([{ panel: 'p1', mode: 'show' }]);
    expect(await painted(at)).toEqual([true, false]);
    await call(`v.setBoardMode('p2', 'sketch')`);
    await told();
    await call(`v.store.update((s) => ({ ...s, layout: { ...s.layout, ratio: 0.4 } }))`);
    const initial = `JSON.stringify(v.state) === JSON.stringify(v.scene.initial)`;
    expect(await call(initial)).toBe(false);
    await call(`(window.atClear = [], document.addEventListener('tycho-sketch', (e) => { if (e.detail.change === 'clear') atClear.push(${initial}); }))`);
    await events();
    await call(`(v.markSketchHistory('p1'), v.markSketchHistory('p1'), v.undoSketch('p1'))`);
    expect(await call(`v.sketchHistory('p1')`)).toMatchObject({ undo: 1, redo: 1 });
    await call(resetScene);
    await frames();
    expect(await call(`v.sketchHistory('p1')`)).toEqual({ undo: 0, redo: 0, at: 0 });
    expect((await events<SketchEvent>()).map((e) => [e.panel, e.change])).toEqual([
      ['p1', 'undo'],
      ['p1', 'clear'],
      ['p2', 'clear'],
    ]);
    expect(await call(`atClear`)).toEqual([true, true]);
    expect(await call(`v.sketches`)).toEqual({ p1: [], p2: [] });
    expect([await pressed('p1'), await pressed('p2')]).toEqual(['false', 'false']);
    expect(await boarded('p2')).toBe(false);
    expect(await told()).toEqual([
      { panel: 'p1', mode: 'off' },
      { panel: 'p2', mode: 'off' },
    ]);
    await open('pencil.html', false, true);
    expect(await call(`v.sketches`)).toEqual({ p1: [], p2: [] });
    expect(await early()).toEqual([]);
    expect(await told()).toEqual([]);
    expect(await call(`Object.keys(localStorage).filter((k) => k.startsWith('tycho:boards:'))`)).toEqual([]);
  }, 60000);

  const settle = (): Promise<void> => chrome.evaluate(`(async () => { while (v.saveTimer !== 0) await new Promise((r) => setTimeout(r, 20)); })()`);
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
    await open('pencil-two.html');
    await call(
      `(v.setBoardMode('p1', 'sketch'), v.addSketch('p1', [${square}], { controlPoints: true }), v.addSketch('p2', [${square}], { controlPoints: true }))`,
    );
    await settle();
    const [key] = await boardKeys();
    expect(await call(`JSON.parse(localStorage.getItem('${key}'))`)).toEqual({
      p2: { panel: 'w', axes: [0, 1], mode: 'off', sketches: [{ closed: false, points: square }] },
    });
    const record = (panel: string, mode: object = { mode: 'sketch' }) => ({ panel, axes: [0, 1], ...mode, sketches: [{ closed: false, points: square }] });
    const store = (key: string, boards: object): Promise<void> =>
      chrome.evaluate(`(() => { v.remove(); localStorage.setItem('${key}', ${JSON.stringify(JSON.stringify(boards))}); })()`);
    await store(key!, { p1: record('v'), p2: record('w') });
    await open('pencil-two.html', false, true);
    expect([(await kept('p1')).length, await boarded('p1'), await pressed('p1')]).toEqual([0, false, null]);
    expect([(await kept('p2')).length, await boarded('p2'), await pressed('p2')]).toEqual([1, true, 'true']);
    expect((await early()).map((e) => e.panel)).toEqual(['p2']);
    expect(await told()).toEqual([{ panel: 'p2', mode: 'sketch' }]);
    for (const [stored, mode] of [
      [{ mode: 'show' }, 'show'],
      [{ pencil: true }, 'sketch'],
      [{ pencil: false }, 'off'],
      [{ mode: 'off' }, 'off'],
      [{ mode: 'pull' }, 'off'],
      [{ mode: 'draw' }, 'off'],
    ] as const) {
      await store(key!, { p2: record('w', stored) });
      await open('pencil-two.html', false, true);
      expect([(await kept('p2')).length, await pressed('p2')], JSON.stringify(stored)).toEqual([1, String(mode === 'sketch')]);
      expect(await told(), JSON.stringify(stored)).toEqual(mode === 'off' ? [] : [{ panel: 'p2', mode }]);
      expect(await call(`v.board.mode('p2')`), JSON.stringify(stored)).toBe(mode);
    }
    await call(`v.setBoardMode('p2', 'show')`);
    await settle();
    expect(await call(`JSON.parse(localStorage.getItem('${key}')).p2.mode`)).toBe('show');
    await call(`(v.clearSketches('p2'), v.setBoardMode('p2', 'pull'))`);
    await settle();
    expect(await boardKeys()).toEqual([]);
    await call(`v.setBoardMode('p2', 'show')`);
    await settle();
    expect(await call(`JSON.parse(localStorage.getItem('${key}'))`)).toEqual({ p2: { panel: 'w', axes: [0, 1], mode: 'show', sketches: [] } });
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
    const before = await call<PlainSketch[]>(`v.sketches.p1`);
    expect(before).toHaveLength(1);
    await open('pencil-kiosk.html', false, true);
    expect(await call(`v.sketches`)).toEqual({ p1: [], p2: [] });
    await call(`v.addSketch('p2', [${square}], { controlPoints: true })`);
    await open('pencil.html', false, true);
    expect([(await kept('p1')).length, (await kept('p2')).length]).toEqual([1, 0]);
    const again = `(async () => {
      const bytes = (kind) => Uint8Array.from(atob(v.querySelector('[data-tycho="' + kind + '"]').textContent), (c) => c.charCodeAt(0));
      await v.load(new TextDecoder().decode(bytes('scene')), bytes('data'));
    })()`;
    const shown = await call<PlainSketch[]>(`v.sketches.p1`);
    await events();
    await chrome.evaluate(again);
    await frames();
    expect(await call(`v.sketches.p1`)).toEqual(shown);
    expect(await events()).toEqual([]);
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
      p1: { panel: 'v', axes: [0, 1], mode: 'off', sketches: [{ closed: false, points: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0] }] },
    });
    const good = { closed: true, points: [0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0] };
    const stored: unknown[] = [
      '{',
      'null',
      '[1, 2]',
      '{"p1": 5, "p2": {"panel": "v"}}',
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

  it('traces a sketch, releases the pencil, and resets the scene on a page whose storage throws', async () => {
    await open('blocked.html');
    expect(await call(`(() => { try { return typeof localStorage; } catch (e) { return e.name; } })()`)).toBe('SecurityError');
    await click(await middle(pencil()));
    expect(await pressed()).toBe('true');
    const [cx, cy] = center(await view());
    await drag(arc(cx, cy, 60, 3.3, 6.1));
    expect((await events<SketchEvent>()).pop()).toMatchObject({ change: 'add', live: false });
    await settle();
    await chrome.evaluate(`window.dispatchEvent(new Event('pagehide'))`);
    await click(await middle(pencil()));
    expect(await pressed()).toBe('false');
    await call(resetScene);
    await frames();
    expect(await call(`v.sketches`)).toEqual({ p1: [], p2: [] });
    expect(await call(`errors`)).toEqual([]);
  }, 60000);
  const thrown = (statement: string): Promise<string | null> => call(`(() => { try { ${statement}; return null; } catch (e) { return e.name; } })()`);
  const viewed = (): Promise<(PanelView & { panel: string })[]> => call(`views.splice(0)`);
  async function open3d(): Promise<void> {
    await chrome.evaluate(`document.querySelectorAll('tycho-viewer').forEach((e) => e.remove())`);
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'pencil-3d.html')}` });
    await chrome.evaluate(`(async () => {
      while (!document.querySelector('tycho-viewer')?.state) await new Promise((r) => setTimeout(r, 50));
      window.v = document.querySelector('tycho-viewer');
      window.plain = (value) => JSON.parse(JSON.stringify(value));
    })()`);
  }

  it('presses Select from the page with setSelecting, also on a board without a pencil, and gives the selection with sketchSelection', async () => {
    await open('pencil.html');
    await call(`v.setSelecting('p1', true)`);
    expect([await call(`v.selecting('p1')`), await selecting()]).toEqual([false, [true, 'false']]);
    await click(await middle(pencil()));
    await call(`v.setSelecting('p1', true)`);
    expect([await call(`v.selecting('p1')`), await selecting()]).toEqual([true, [false, 'true']]);
    const p = await view();
    const [cx, cy] = center(p);
    const { lower } = await rows(p, 60);
    await drag(straight([cx - 30, cy + 30], [cx + 150, cy + 90]));
    expect(await call(`v.sketchSelection('p1')`)).toEqual({ id: lower.id, points: [2, 3, 4] });
    await call(`v.setSelecting('p1', false)`);
    expect([await call(`v.selecting('p1')`), await selecting(), await call(`v.sketchSelection('p1')`)]).toEqual([
      false,
      [false, 'false'],
      { id: lower.id, points: [2, 3, 4] },
    ]);
    await open('page.html');
    await call(`v.setBoardMode('p1', 'sketch')`);
    await call(`v.setSelecting('p1', true)`);
    const q = await view();
    const [qx, qy] = center(q);
    const two = await rows(q, 60);
    await drag(straight([qx - 150, qy - 90], [qx - 30, qy - 30]));
    expect([await call(`v.selecting('p1')`), await call(`v.sketchSelection('p1')`)]).toEqual([true, { id: two.upper.id, points: [0, 1] }]);
    await call(`v.setBoardMode('p1', 'show')`);
    expect([await call(`v.selecting('p1')`), await call(`v.sketchSelection('p1')`)]).toEqual([false, null]);
    await call(`v.setSelecting('p1', true)`);
    expect(await call(`v.selecting('p1')`)).toBe(false);
    expect([await thrown(`v.setSelecting('p9', true)`), await thrown(`v.setSelecting('p1', 1)`), await thrown(`v.sketchSelection('p9')`)]).toEqual([
      'RangeError',
      'RangeError',
      'RangeError',
    ]);
    await open3d();
    expect([await thrown(`v.setSelecting('p1', true)`), await thrown(`v.selecting('p1')`)]).toEqual(['RangeError', 'RangeError']);
    expect(await call(`errors`)).toEqual([]);
  }, 60000);

  it('shows a box of the plane whole and centered with setPanelView, and fires tycho-view at each change of the view of a 2d panel', async () => {
    await open('page.html');
    const first = await viewed();
    for (const panel of ['p1', 'p2']) near(first.filter((e) => e.panel === panel).pop()!, await call(`v.panelView('${panel}')`));
    await frames(4);
    expect(await viewed()).toEqual([]);
    expect(await call(`v.setPanelView('p1', { x0: -1, x1: 3, y0: -0.5, y1: 0.5 })`)).toBeNull();
    await frames();
    const p = await call<PanelView>(`v.panelView('p1')`);
    expect((p.x0 + p.x1) / 2).toBeCloseTo(1, 9);
    expect((p.y0 + p.y1) / 2).toBeCloseTo(0, 9);
    expect(Math.min((p.x1 - p.x0) / 4, (p.y1 - p.y0) / 1)).toBeCloseTo(1, 9);
    expect((p.x1 - p.x0) / (p.y1 - p.y0)).toBeCloseTo(p.width / p.height, 9);
    const told = await viewed();
    expect(told.map((e) => e.panel)).toEqual(['p1']);
    near(told[0]!, p);
    await frames(6);
    expect(await viewed()).toEqual([]);
    const at = await view();
    const [cx, cy] = center(at);
    await drag(straight([cx, cy], [cx + 60, cy + 40]));
    const panned = await viewed();
    expect(panned.length).toBeGreaterThan(0);
    expect(panned.every((e) => e.panel === 'p1')).toBe(true);
    near(panned.pop()!, await call(`v.panelView('p1')`));
    expect(await call<PanelView>(`v.panelView('p1')`)).not.toEqual(p);
    expect([
      await thrown(`v.setPanelView('p9', { x0: 0, x1: 1, y0: 0, y1: 1 })`),
      await thrown(`v.setPanelView('p1', { x0: 1, x1: 1, y0: 0, y1: 1 })`),
      await thrown(`v.setPanelView('p1', { x0: 0, x1: 1, y0: 0, y1: NaN })`),
      await thrown(`v.setPanelView('p1', null)`),
    ]).toEqual(['RangeError', 'RangeError', 'RangeError', 'RangeError']);
    await open3d();
    expect(await thrown(`v.setPanelView('p1', { x0: 0, x1: 1, y0: 0, y1: 1 })`)).toBe('RangeError');
    expect(await call(`errors`)).toEqual([]);
  }, 60000);

  it('paints the overlay of a panel under the labels and the sketches and over them, in the px of the viewer, clipped to the panel, each time the viewer is painted', async () => {
    await open('page.html');
    await call(`v.setBoardMode('p1', 'sketch')`);
    await chrome.evaluate(`(() => {
      window.got = [];
      window.ink = 'rgb(0, 0, 200)';
      window.layer = {
        under(g, view) {
          got.push({ ...view });
          g.fillStyle = 'rgb(200, 0, 0)';
          g.fillRect(view.left - 50, view.top - 50, view.width + 100, view.height + 100);
        },
        over(g, view) {
          g.fillStyle = ink;
          g.fillRect(view.left + view.width / 2 - 10, view.top + view.height / 2 - 10, 20, 20);
        },
      };
    })()`);
    expect(await call(`v.setOverlay('p1', layer)`)).toBeNull();
    await frames();
    const p = await view();
    const [cx, cy] = center(p);
    near((await call<PanelView[]>(`got`)).pop()!, await call(`v.panelView('p1')`));
    const line = straight([cx - 100, cy], [cx + 100, cy], 4).map(([x, y]) => [...onPlane(p, x, y), 0]);
    await call(`v.addSketch('p1', ${JSON.stringify(line.flat())})`);
    await frames();
    const rgb = async (at: [number, number]): Promise<number[]> => (await pixel(at)).slice(0, 3);
    expect(await rgb([cx, cy])).toEqual([0, 0, 200]);
    expect(await rgb([cx, cy + 40])).toEqual([200, 0, 0]);
    expect(await rgb([cx - 60, cy])).not.toEqual([200, 0, 0]);
    const q = await view('p2');
    expect((await pixel([q.left + 5, q.top + q.height / 2]))[0]).not.toBe(200);
    await call(`(window.ink = 'rgb(0, 200, 0)', v.setOverlay('p1', layer))`);
    await frames();
    expect(await rgb([cx, cy])).toEqual([0, 200, 0]);
    await call(`(got.length = 0, v.setPanelView('p1', { x0: -1, x1: 1, y0: -1, y1: 1 }))`);
    await frames();
    near((await call<PanelView[]>(`got`)).pop()!, await call(`v.panelView('p1')`));
    await call(`v.setOverlay('p1', { over: layer.over })`);
    await frames();
    expect(await rgb([cx, cy + 40])).not.toEqual([200, 0, 0]);
    expect(await rgb([cx, cy])).toEqual([0, 200, 0]);
    await call(`v.setOverlay('p1', null)`);
    await frames();
    expect(await rgb([cx, cy])).not.toEqual([0, 200, 0]);
    expect([await thrown(`v.setOverlay('p9', layer)`), await thrown(`v.setOverlay('p1', 3)`), await thrown(`v.setOverlay('p1', { over: 3 })`)]).toEqual([
      'RangeError',
      'RangeError',
      'RangeError',
    ]);
    await open3d();
    expect(await thrown(`v.setOverlay('p1', {})`)).toBe('RangeError');
    expect(await call(`errors`)).toEqual([]);
  }, 60000);

  it('snaps the sketches with setSnap in every frame of a drag of the mouse, and keeps the selection at the release', async () => {
    await open('pencil.html');
    await click(await middle(pencil()));
    const p = await view();
    const { upper, lower, at } = await rows(p, 60);
    const [ax, ay] = at(-1, 0);
    const pin = onPlane(p, ax - 30, ay)[0];
    await call(`v.setSnap('p1', (s) => { const c = Float64Array.from(s.controlPoints); c[0] = ${pin}; return c; })`);
    expect(await changes()).toEqual([
      ['p1', 'edit'],
      ['p1', 'edit'],
    ]);
    expect((await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1!.map((s) => s.controlPoints[0])).toEqual([pin, pin]);
    await click([ax - 30, ay], SHIFT);
    await click(at(-1, 1), SHIFT);
    expect(await selection()).toEqual({ id: upper.id, points: [0, 1] });
    await drag(straight([ax - 27, ay - 2], [ax - 7, ay + 28]));
    expect(await call(`errors`)).toEqual([]);
    const edits = await events<SketchEvent>();
    expect(edits.length).toBeGreaterThan(2);
    expect(edits.every((e) => e.change === 'edit' && e.sketch!.id === upper.id && e.sketch!.controlPoints[0] === pin)).toBe(true);
    const moved = (await call<Record<string, PlainSketch[]>>(`v.sketches`)).p1!;
    const from = pointsOf(p, { controlPoints: [pin, upper.controlPoints[1]!, 0, ...upper.controlPoints.slice(3)] });
    expect(pointsOf(p, moved[0]!).map(([x, y], i) => [Math.round(x - from[i]![0]), Math.round(y - from[i]![1])])).toEqual([
      [0, 30],
      [20, 30],
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
    expect(moved[1]!.controlPoints).toEqual([pin, ...lower.controlPoints.slice(1)]);
    expect([await selection(), await history()]).toEqual([
      { id: upper.id, points: [0, 1] },
      { undo: 1, redo: 0, at: expect.any(Number) },
    ]);
    await call(`v.setSnap('p1', null)`);
    expect(await events()).toEqual([]);
    expect(await thrown(`v.setSnap('p1', 3)`)).toBe('RangeError');
    expect(await call(`errors`)).toEqual([]);
  }, 60000);

  it('samples the stroke under way by the id of its live events, which is not in v.sketches until the release', async () => {
    await open('pencil.html');
    await click(await middle(pencil()));
    const [cx, cy] = center(await view());
    const path = arc(cx, cy, 80, 3.3, 6.1);
    await mouse('mousePressed', path[0]!);
    for (let i = 1; i < path.length / 2; i++) {
      await mouse('mouseMoved', path[i]!);
      if (i % 6 === 0) await frames(1);
    }
    await frames();
    const id = (await events<SketchEvent>()).filter((e) => e.live).pop()!.sketch!.id;
    const drawn = await call<number[]>(`v.sampleSketch('p1', ${id}, 4)`);
    expect([drawn.length % 3, drawn.length > 9, drawn.every(Number.isFinite), await kept()]).toEqual([0, true, true, []]);
    for (let i = Math.ceil(path.length / 2); i < path.length; i++) await mouse('mouseMoved', path[i]!);
    await mouse('mouseReleased', path[path.length - 1]!);
    await frames();
    expect((await call<PlainSketch[]>(`v.sketches.p1`)).map((s) => s.id)).toEqual([id]);
    expect(await call(`errors`)).toEqual([]);
  }, 60000);
});
