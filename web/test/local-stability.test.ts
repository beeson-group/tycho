import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOCAL_STABILITY, localStability, type PeriodicOrbit } from '../src/cr3bp';
import * as index from '../src/index';
import { LocalStabilityComputation, localStabilityColor, localStabilityLegend, localStabilityRange } from '../src/runtime/local-stability';
import type { Scene } from '../src/scene';
import { validate } from '../src/validate';
import { MemoryArrays } from '../src/container';

const MAGMA = {
  dark: ['#3b0f70', '#691c80', '#982d7f', '#c73f72', '#ec6061', '#fc9268', '#fec88d', '#fcfdbf'],
  light: ['#3b0f70', '#61197f', '#862781', '#ae347b', '#d2446d', '#ee6260', '#fb8b66', '#feb780'],
};

const closeTo = (actual: number[], expected: number[]) => expected.forEach((e, i) => expect(actual[i]).toBeCloseTo(e, 12));

describe('the coloring by the local stability', () => {
  it('is exported from the runtime, with the part of the colormap of each theme', () => {
    expect(LOCAL_STABILITY.truncate).toEqual({ dark: [0.2, 1], light: [0.2, 0.85] });
    expect([index.LocalStabilityComputation, index.localStabilityRange, index.localStabilityColor, index.localStabilityLegend]).toEqual([
      LocalStabilityComputation,
      localStabilityRange,
      localStabilityColor,
      localStabilityLegend,
    ]);
  });

  it('spans the values, divided by the time unit', () => {
    closeTo(localStabilityRange([1, 3, 2]), [1, 3]);
    closeTo(localStabilityRange(Float64Array.of(1, 3, 2), 4), [0.25, 0.75]);
  });

  it('spans at least 5% of the mean of the values, about their middle', () => {
    closeTo(localStabilityRange([10, 10.1]), [10.05 - 0.25125, 10.05 + 0.25125]);
    closeTo(localStabilityRange([10, 10.1], 2), [(10.05 - 0.25125) / 2, (10.05 + 0.25125) / 2]);
  });

  it('spans [-1, 1] when every value is 0', () => {
    expect(localStabilityRange([0, 0, 0])).toEqual([-1, 1]);
  });

  it('colors a trajectory over the channel of the local stability, in the part of the colormap of the theme', () => {
    expect(localStabilityColor([0.1, 0.4], 'dark')).toEqual({ channel: 'Local stability', colormap: 'magma', range: [0.1, 0.4], truncate: [0.2, 1] });
    expect(localStabilityColor([0.1, 0.4], 'light')).toEqual({ channel: 'Local stability', colormap: 'magma', range: [0.1, 0.4], truncate: [0.2, 0.85] });
  });

  it('gives a legend entry with the colors of the part of the colormap of the theme, and its toggle when one is given', () => {
    expect(localStabilityLegend('dark', 'current member', 'show-member')).toEqual({ label: 'current member', colormap: MAGMA.dark, toggle: 'show-member' });
    expect(localStabilityLegend('light', 'current member')).toEqual({ label: 'current member', colormap: MAGMA.light });
  });

  it('gives a layer color and a legend entry that a scene validates', () => {
    const scene = {
      format: 'tycho-scene',
      version: '0.6',
      frames: { rotating: {} },
      trajectory_sets: {
        orbit: {
          frame: 'rotating',
          trajectories: 1,
          offsets: 'offsets',
          positions: 'positions',
          channels: { time: { array: 'time' }, [LOCAL_STABILITY.label]: { array: 'local', unit: LOCAL_STABILITY.unit } },
        },
      },
      inputs: { 'show-member': { kind: 'toggle', default: true } },
      overlays: [{ kind: 'legend', at: [0, 1], entries: [localStabilityLegend('dark', 'current member', 'show-member')] }],
      clock: { mode: 'fraction', channels: ['time'], frame_count: 10 },
      panels: {
        main: {
          frame: 'rotating',
          reference: { sets: { set: 'orbit' }, member: { index: 0 } },
          layers: [{ kind: 'trajectories', sets: { set: 'orbit' }, members: 'all', color: localStabilityColor(localStabilityRange([0.2, 0.3]), 'dark') }],
        },
      },
      initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
    } as unknown as Scene;
    const arrays = new MemoryArrays({
      offsets: Uint32Array.of(0, 3),
      positions: { data: Float32Array.of(0, 0, 0, 1, 0, 0, 1, 1, 0), shape: [3, 3] },
      time: Float32Array.of(0, 1, 2),
      local: Float32Array.of(0.2, 0.25, 0.3),
    });
    expect(validate(scene, arrays)).toEqual([]);
  });
});

describe('a local stability computation', () => {
  const cases = JSON.parse(readFileSync(new URL('../../spec/objects/manifolds.json', import.meta.url), 'utf-8')) as {
    orbits: Record<string, { recipe: PeriodicOrbit }>;
  };
  const orbit = cases.orbits['earth-moon-halo-l1']!.recipe;
  const phases = Array.from({ length: 32 }, (_, i) => (i * orbit.period) / 32);

  let frames: Map<number, () => void>;
  let last = 0;
  const flush = (most = 100000) => {
    let n = 0;
    for (; frames.size > 0 && n < most; n++) {
      const [id, f] = frames.entries().next().value as [number, () => void];
      frames.delete(id);
      f();
    }
    return n;
  };

  beforeEach(() => {
    frames = new Map();
    globalThis.requestAnimationFrame = (f: FrameRequestCallback) => (frames.set(++last, () => f(0)), last);
    globalThis.cancelAnimationFrame = (id: number) => void frames.delete(id);
  });

  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
    Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
  });

  it('computes localStability across frames and calls update once done', () => {
    let t = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (t += 1));
    let updates = 0;
    const c = new LocalStabilityComputation(orbit, phases, { chunk: 3 }, () => updates++);
    expect([c.done, c.values]).toEqual([false, null]);
    const ran = flush();
    now.mockRestore();
    expect([c.done, updates]).toEqual([true, 1]);
    expect(ran).toBeGreaterThan(10);
    expect(Array.from(c.values!)).toEqual(Array.from(localStability(orbit, phases)));
  });

  it('stops at cancel, without calling update', () => {
    let t = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (t += 1));
    let updates = 0;
    const c = new LocalStabilityComputation(orbit, phases, { chunk: 3 }, () => updates++);
    flush(2);
    c.cancel();
    flush();
    now.mockRestore();
    expect([c.done, c.values, updates]).toEqual([true, null, 0]);
  });

  it('throws a RangeError on an invalid horizon before scheduling a frame', () => {
    expect(() => new LocalStabilityComputation(orbit, phases, { horizon: 0 }, () => {})).toThrow(RangeError);
    expect(frames.size).toBe(0);
  });

  it('computes the values again from the kept factorization when the horizon is set, without integrating the orbit again', () => {
    let t = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (t += 1));
    let updates = 0;
    const c = new LocalStabilityComputation(orbit, phases, { chunk: 3 }, () => updates++);
    expect(c.bytes).toBe(0);
    const integrated = flush();
    expect(c.bytes).toBeGreaterThan(0);
    for (const [k, fraction] of [1 / 16, 4, 1].entries()) {
      const horizon = fraction * orbit.period;
      c.horizon = horizon;
      expect([c.done, c.horizon]).toEqual([false, horizon]);
      const ran = flush();
      expect(ran).toBeLessThanOrEqual(Math.ceil((phases.length + 1) / 3) + 1);
      expect(ran).toBeLessThan(integrated / 4);
      expect([c.done, updates]).toEqual([true, k + 2]);
      expect(Array.from(c.values!)).toEqual(Array.from(localStability(orbit, phases, { horizon })));
    }
    expect(Array.from(c.values!)).toEqual(Array.from(localStability(orbit, phases)));
    c.horizon = orbit.period;
    expect([c.done, frames.size]).toEqual([true, 0]);
    now.mockRestore();
  });

  it('takes a horizon set while the orbit is integrated, and calls update once', () => {
    let t = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (t += 1));
    let updates = 0;
    const c = new LocalStabilityComputation(orbit, phases, { chunk: 3 }, () => updates++);
    flush(2);
    c.horizon = 2.5 * orbit.period;
    expect(frames.size).toBe(1);
    flush();
    now.mockRestore();
    expect([c.done, updates]).toEqual([true, 1]);
    expect(Array.from(c.values!)).toEqual(Array.from(localStability(orbit, phases, { horizon: 2.5 * orbit.period })));
  });

  it('refuses an invalid horizon that is set, and drops the factorization at cancel', () => {
    const c = new LocalStabilityComputation(orbit, phases, {}, () => {});
    flush();
    expect(() => (c.horizon = -1)).toThrow(RangeError);
    expect(c.horizon).toBeUndefined();
    c.cancel();
    expect(c.bytes).toBe(0);
    c.horizon = orbit.period / 2;
    expect(frames.size).toBe(0);
  });
});
