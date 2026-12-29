import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ENVELOPE_PHASES, LOCAL_STABILITY, localStability, localStabilityEnvelope, monodromy, stabilityIndex, type PeriodicOrbit } from '../src/cr3bp';
import * as index from '../src/index';
import {
  LocalStabilityComputation,
  LocalStabilityEnvelopeComputation,
  LocalStabilityHorizonsComputation,
  localStabilityColor,
  localStabilityLegend,
  localStabilityRange,
} from '../src/runtime/local-stability';
import type { Scene } from '../src/scene';
import { validate } from '../src/validate';
import { MemoryArrays } from '../src/container';

const MAGMA = {
  dark: ['#7d5bbe', '#9a4eb3', '#b04495', '#c73f72', '#ec6061', '#fc9268', '#fec88d', '#fcfdbf'],
  light: ['#3b0f70', '#5d187d', '#7f2481', '#a2307d', '#c43d73', '#e25066', '#f7715c', '#fc986a'],
};

const closeTo = (actual: number[], expected: number[]) => expected.forEach((e, i) => expect(actual[i]).toBeCloseTo(e, 12));

describe('the coloring by the local stability', () => {
  it('is exported from the runtime, with the part of the colormap of each theme', () => {
    expect(LOCAL_STABILITY.truncate).toEqual({ dark: [0.2, 1], light: [0.2, 0.785] });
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
    expect(localStabilityColor([0.1, 0.4], 'light')).toEqual({ channel: 'Local stability', colormap: 'magma', range: [0.1, 0.4], truncate: [0.2, 0.785] });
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

describe('the envelope of the local stability', () => {
  const lyapunov = JSON.parse(readFileSync(new URL('../../observer/catalog/sample/earth-moon_lyapunov_L1.json', import.meta.url), 'utf-8')) as {
    system: { mass_ratio: string };
    fields: string[];
    data: (string | number)[][];
  };
  const field = (row: (string | number)[], name: string) => Number(row[lyapunov.fields.indexOf(name)]);
  const first = lyapunov.data[0]!;
  const orbit: PeriodicOrbit = {
    state: ['x', 'y', 'z', 'vx', 'vy', 'vz'].map((name) => field(first, name)),
    period: field(first, 'period'),
    mass_ratio: Number(lyapunov.system.mass_ratio),
  };
  const nu = field(first, 'stability');
  const floquet = Math.log(nu + Math.sqrt(nu * nu - 1)) / orbit.period;
  const halo = (
    JSON.parse(readFileSync(new URL('../../spec/objects/manifolds.json', import.meta.url), 'utf-8')) as { orbits: Record<string, { recipe: PeriodicOrbit }> }
  ).orbits['earth-moon-halo-l1']!.recipe;

  it('is exported from the runtime', () => {
    expect([index.localStabilityEnvelope, index.LocalStabilityEnvelopeComputation, index.LocalStabilityHorizonsComputation, index.ENVELOPE_PHASES]).toEqual([
      localStabilityEnvelope,
      LocalStabilityEnvelopeComputation,
      LocalStabilityHorizonsComputation,
      ENVELOPE_PHASES,
    ]);
  });

  it('gives the envelope of the first member of the Earth–Moon L1 Lyapunov family of JPL at 240 phases', () => {
    expect(orbit.period).toBeCloseTo(7.4458, 4);
    expect(floquet).toBeCloseTo(0.7289, 4);
    for (const [periods, lo, hi] of [
      [1, 0.7373, 1.7811],
      [4, 0.731, 0.9895],
      [1 / 4, 1.146, 3.736],
    ] as const) {
      const [low, high] = localStabilityEnvelope(orbit, { periods });
      expect(low, `the least value at ${periods} T`).toBeCloseTo(lo, 3);
      expect(high, `the largest value at ${periods} T`).toBeCloseTo(hi, 3);
    }
  });

  it('is never below the Floquet exponent over one period', () => {
    expect(localStabilityEnvelope(orbit)[0]).toBeGreaterThanOrEqual(floquet);
    const index = stabilityIndex(monodromy(halo).matrix);
    expect(localStabilityEnvelope(halo)[0]).toBeGreaterThanOrEqual(Math.log(index + Math.sqrt(index * index - 1)) / halo.period);
  });

  it('is the least and the largest local stability at the phases', () => {
    for (const periods of [1 / 16, 1, 2.5]) {
      const values = localStability(
        orbit,
        Array.from({ length: ENVELOPE_PHASES }, (_, i) => (i * orbit.period) / ENVELOPE_PHASES),
        { horizon: periods * orbit.period },
      );
      const [low, high] = localStabilityEnvelope(orbit, { periods });
      expect(low).toBeCloseTo(Math.min(...values), 10);
      expect(high).toBeCloseTo(Math.max(...values), 10);
    }
  });

  it('throws a RangeError on a horizon below one step between the phases', () => {
    expect(() => localStabilityEnvelope(orbit, { periods: 0 })).toThrow(RangeError);
    expect(() => localStabilityEnvelope(orbit, { periods: 1, phases: 16 })).not.toThrow();
    expect(() => localStabilityEnvelope(orbit, { periods: 1 / 64, phases: 16 })).toThrow(RangeError);
  });

  describe('computed across frames', () => {
    let frames: Map<number, () => void>;
    let last = 0;
    const flush = (most = 1000000) => {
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
      vi.restoreAllMocks();
    });

    const clock = () => {
      let t = 0;
      vi.spyOn(performance, 'now').mockImplementation(() => (t += 1));
    };

    it('computes the envelope of each orbit in their order, and calls update as they are computed', () => {
      clock();
      const counts: number[] = [];
      const c = new LocalStabilityEnvelopeComputation([orbit, halo], { chunk: 20 }, (e) => counts.push(e.computed));
      expect([c.computed, Number.isNaN(c.lows[0]), Number.isNaN(c.highs[1])]).toEqual([0, true, true]);
      flush();
      expect(counts.at(-1)).toBe(2);
      expect(counts).toEqual([...counts].sort((a, b) => a - b));
      expect([c.lows[0], c.highs[0]]).toEqual(localStabilityEnvelope(orbit));
      expect([c.lows[1], c.highs[1]]).toEqual(localStabilityEnvelope(halo));
    });

    it('computes the envelopes again when the horizon is set, without integrating the orbits again', () => {
      clock();
      const c = new LocalStabilityEnvelopeComputation([orbit, halo], { chunk: 20 }, () => {});
      const integrated = flush();
      c.periods = 4;
      expect([c.computed, c.periods]).toEqual([0, 4]);
      const ran = flush();
      expect(ran).toBeLessThan(integrated / 4);
      expect([c.lows[0], c.highs[0]]).toEqual(localStabilityEnvelope(orbit, { periods: 4 }));
      expect([c.lows[1], c.highs[1]]).toEqual(localStabilityEnvelope(halo, { periods: 4 }));
      c.periods = 4;
      expect(frames.size).toBe(0);
    });

    it('keeps the envelopes of the former horizon until every envelope is computed at the new one', () => {
      clock();
      const seen: number[][] = [];
      const c = new LocalStabilityEnvelopeComputation([orbit, halo], { chunk: 20 }, (e) => seen.push([...e.lows, ...e.highs]));
      flush();
      const before = [...c.lows, ...c.highs];
      c.periods = 4;
      seen.length = 0;
      let steps = 0;
      for (; frames.size > 0; steps++) {
        flush(1);
        if (frames.size > 0) expect([...c.lows, ...c.highs]).toEqual(before);
      }
      const [[lo0, hi0], [lo1, hi1]] = [localStabilityEnvelope(orbit, { periods: 4 }), localStabilityEnvelope(halo, { periods: 4 })];
      expect(steps).toBeGreaterThan(2);
      expect(seen).toEqual([[lo0, lo1, hi0, hi1]]);
    });

    it('takes a horizon set while the orbits are integrated', () => {
      clock();
      const c = new LocalStabilityEnvelopeComputation([orbit, halo], { chunk: 20 }, () => {});
      flush(3);
      c.periods = 1 / 4;
      expect(frames.size).toBe(1);
      flush();
      expect([c.computed, c.lows[1], c.highs[1]]).toEqual([2, ...localStabilityEnvelope(halo, { periods: 1 / 4 })]);
    });

    describe('over the horizons at each time of one orbit', () => {
      const horizons = Array.from({ length: 64 }, (_, k) => ((k + 1) / 16) * orbit.period);
      const times = Array.from({ length: 41 }, (_, i) => (i * orbit.period) / 40);

      it('is the least and the largest local stability over the 64 horizons, and has the values of each horizon within it', () => {
        clock();
        let updates = 0;
        const c = new LocalStabilityHorizonsComputation(orbit, times, horizons, { chunk: 20 }, () => updates++);
        expect([c.done, c.lows, c.highs]).toEqual([false, null, null]);
        expect(flush()).toBeGreaterThan(100);
        const values = horizons.map((horizon) => localStability(orbit, times, { horizon }));
        expect([c.done, updates]).toEqual([true, 1]);
        expect(Array.from(c.lows!)).toEqual(times.map((_, i) => Math.min(...values.map((v) => v[i]!))));
        expect(Array.from(c.highs!)).toEqual(times.map((_, i) => Math.max(...values.map((v) => v[i]!))));
        const inner = times.filter((_, i) => c.highs![i]! > Math.max(values[0]![i]!, values.at(-1)![i]!));
        expect(inner.length).toBeGreaterThan(0);
      });

      it('stops at cancel without calling update, and refuses an invalid horizon before scheduling a frame', () => {
        clock();
        let updates = 0;
        expect(() => new LocalStabilityHorizonsComputation(orbit, times, [1, 0], {}, () => updates++)).toThrow(RangeError);
        expect(frames.size).toBe(0);
        const c = new LocalStabilityHorizonsComputation(orbit, times, horizons, {}, () => updates++);
        flush(3);
        c.cancel();
        expect([frames.size, c.done, c.lows, updates]).toEqual([0, true, null, 0]);
      });
    });

    it('stops at cancel without calling update, and refuses an invalid horizon', () => {
      clock();
      let updates = 0;
      expect(() => new LocalStabilityEnvelopeComputation([orbit], { periods: 0 }, () => {})).toThrow(RangeError);
      expect(frames.size).toBe(0);
      const c = new LocalStabilityEnvelopeComputation([orbit], {}, () => updates++);
      expect(() => (c.periods = -1)).toThrow(RangeError);
      flush(2);
      c.cancel();
      flush();
      expect([updates, c.computed]).toEqual([0, 0]);
    });
  });
});
