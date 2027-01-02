import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Container } from '../src/container';
import { Board, type BoardDetail, type PanelView, type PullDetail, type Sketch, type SketchDetail } from '../src/runtime/board';
import { INTERACTION } from '../src/runtime/colors';
import type { PanelAreaRenderer, PanelPlane } from '../src/runtime/renderer';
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
});

describe('the options of a board, and the calls that replace and sample a sketch', () => {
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
  async function open3d(): Promise<void> {
    await chrome.evaluate(`document.querySelectorAll('tycho-viewer').forEach((e) => e.remove())`);
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'pencil-3d.html')}` });
    await chrome.evaluate(`(async () => {
      while (!document.querySelector('tycho-viewer')?.state) await new Promise((r) => setTimeout(r, 50));
      window.v = document.querySelector('tycho-viewer');
      window.plain = (value) => JSON.parse(JSON.stringify(value));
    })()`);
  }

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
});
