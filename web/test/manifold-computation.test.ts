import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { equilibriumStarts, manifoldArc, manifoldStarts, type ManifoldArc, type PeriodicOrbit } from '../src/cr3bp.ts';
import * as index from '../src/index.ts';
import {
  chosenManifoldArcs,
  MANIFOLD_STATUS,
  ManifoldComputation,
  manifoldPeriods,
  manifoldSources,
  selectedManifoldArc,
  type ComputedManifoldArc,
} from '../src/runtime/manifold-computation.ts';

const cases = JSON.parse(readFileSync(new URL('../../spec/objects/manifolds.json', import.meta.url), 'utf-8')) as {
  orbits: Record<string, { recipe: PeriodicOrbit }>;
};
const orbit = (name: string) => cases.orbits[name]!.recipe;
const RADII = [0.01, 0.005] as const;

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

describe('a manifold computation', () => {
  it('is exported by the runtime', () => {
    expect([index.ManifoldComputation, index.MANIFOLD_STATUS, index.chosenManifoldArcs, index.selectedManifoldArc, index.manifoldSources]).toEqual([
      ManifoldComputation,
      MANIFOLD_STATUS,
      chosenManifoldArcs,
      selectedManifoldArc,
      manifoldSources,
    ]);
  });

  it('gives the arcs of manifoldArc over 6 periods for every start of an orbit, and calls update once it is done', () => {
    const recipe = orbit('earth-moon-lyapunov-l1');
    const updates: [boolean, string | null][] = [];
    const c = new ManifoldComputation({ orbit: recipe }, { count: 2, offset: 1e-5, radii: RADII }, (x) => updates.push([x.done, x.status?.label ?? null]));
    expect([c.status, c.done, c.arcs]).toEqual([MANIFOLD_STATUS.computing, false, []]);
    flush();
    const found = manifoldStarts(recipe, { count: 2, offset: 1e-5 });
    expect([c.kind, c.period, c.status, c.done, c.integrations]).toEqual(['orbit', found.period, null, true, found.starts.length]);
    expect(updates.at(-1)).toEqual([true, null]);
    found.starts.forEach((start, i) => {
      const want = manifoldArc(start, recipe.mass_ratio, 6 * found.period, { radii: RADII, rtol: 1e-10, atol: 1e-10 });
      expect(c.arcs[i]).toEqual(want);
    });
  });

  it('has a longest duration of the whole periods in which the default offset grows to 1 DU, from 6 to 15', () => {
    expect([1e9, 2675, 10, 3.02, -3.02, 2.2, 1.01, 1].map(manifoldPeriods)).toEqual([6, 6, 6, 11, 11, 15, 15, 15]);
    const mu = 0.01215058560962404;
    const periods = ([1, 2, 3] as const).map((point) => {
      const c = new ManifoldComputation({ massRatio: mu, point }, { count: 1, offset: 1e-5, radii: RADII, periods: manifoldPeriods }, () => {});
      flush();
      const arc = c.arcs[0]!;
      const longest = Math.abs(arc.time.at(-1)!) / c.period;
      if (point === 3) expect(longest).toBeCloseTo(11, 9);
      const base = equilibriumStarts(mu, point, { offset: 0 }).starts[0]!.state;
      const n = arc.states.length - 6;
      expect(Math.hypot(arc.states[n]! - base[0]!, arc.states[n + 1]! - base[1]!), `the distance from L${point}`).toBeGreaterThan(0.1);
      return c.periods;
    });
    expect(periods).toEqual([6, 6, 11]);
  });

  it('resumes in the next frame an arc that is not done at the end of a chunk', () => {
    const recipe = orbit('earth-moon-lyapunov-l1');
    let t = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (t += 1));
    const c = new ManifoldComputation({ orbit: recipe }, { count: 2, offset: 1e-5, radii: RADII, chunk: 3 }, () => {});
    const ran = flush();
    now.mockRestore();
    const found = manifoldStarts(recipe, { count: 2, offset: 1e-5 });
    expect([c.done, c.integrations]).toEqual([true, found.starts.length]);
    expect(ran).toBeGreaterThan(10 * found.starts.length);
    found.starts.forEach((start, i) =>
      expect(c.arcs[i]).toEqual(manifoldArc(start, recipe.mass_ratio, 6 * found.period, { radii: RADII, rtol: 1e-10, atol: 1e-10 })),
    );
  });

  it('counts the arcs in its status while they are computed', () => {
    const labels = new Set<string>();
    const c = new ManifoldComputation({ orbit: orbit('earth-moon-lyapunov-l1') }, { count: 4, offset: 1e-5, radii: RADII, chunk: 1, push: 0 }, (x) => {
      if (!x.done) labels.add(x.status!.label);
    });
    flush();
    expect(c.done).toBe(true);
    expect([...labels].every((l) => /^Computing \d{3}\/016$/.test(l))).toBe(true);
    expect(labels.size).toBeGreaterThan(1);
  });

  it('gives the status of a Krein quartet and no arcs', () => {
    const c = new ManifoldComputation({ orbit: orbit('earth-moon-halo-krein') }, { count: 4, offset: 1e-5, radii: RADII }, () => {});
    flush();
    expect([c.kind, c.status, c.arcs, c.done]).toEqual(['none', MANIFOLD_STATUS.krein, [], true]);
  });

  it('adopts the starts of a libration point at once, as collinear at L1 and as stable at L4 of the Earth-Moon system', () => {
    const mu = orbit('earth-moon-dro').mass_ratio;
    const l1 = new ManifoldComputation({ massRatio: mu, point: 1 }, { count: 1, offset: 1e-5, radii: RADII }, () => {});
    expect([l1.kind, l1.period, l1.arcs.map((a) => a.stop)]).toEqual(['collinear', equilibriumStarts(mu, 1).period, [null, null, null, null]]);
    flush();
    expect(l1.arcs.every((a) => a.stop !== null)).toBe(true);
    const l4 = new ManifoldComputation({ massRatio: mu, point: 4 }, { count: 4, offset: 1e-5, radii: RADII }, () => {});
    expect([l4.kind, l4.status, l4.arcs]).toEqual(['spiral', MANIFOLD_STATUS.stable, []]);
  });

  it('stops at cancel, without another update', () => {
    let updates = 0;
    const c = new ManifoldComputation({ orbit: orbit('earth-moon-lyapunov-l1') }, { count: 4, offset: 1e-5, radii: RADII, push: 0 }, () => updates++);
    flush(4);
    c.cancel();
    const seen = updates;
    flush();
    expect([updates, c.arcs.some((a) => a.stop === null) || c.arcs.length === 0]).toEqual([seen, true]);
  });
});

describe('the manifold sources', () => {
  it('disable L4 and L5 up to the Routh mass ratio', () => {
    expect(manifoldSources(0.0121).map((s) => [s.value, s.disabled ?? false])).toEqual([
      ['member', false],
      ['L1', false],
      ['L2', false],
      ['L3', false],
      ['L4', true],
      ['L5', true],
    ]);
    expect(manifoldSources(0.1).filter((s) => s.disabled)).toEqual([]);
  });
});

describe('the chosen manifold arcs', () => {
  const arcs = (['Ws+', 'Ws-', 'Wu+', 'Wu-'] as const).map((branch) => ({ branch, phase: 0, state: new Float64Array(6) }));
  const branches = { 'Ws+': true, 'Ws-': false, 'Wu+': false, 'Wu-': true };

  it('follow the toggle of each branch, and the plus toggle for both sides of one sheet', () => {
    expect(chosenManifoldArcs(arcs, branches, 'orbit')).toEqual([0, 3]);
    expect(chosenManifoldArcs(arcs, branches, 'mobius')).toEqual([0, 1]);
    expect(chosenManifoldArcs(arcs, branches, 'spiral')).toEqual([0, 1]);
  });
});

describe('the selected manifold arc', () => {
  const arc = (branch: 'Ws+' | 'Wu+'): ManifoldArc => ({
    branch,
    phase: 0.5,
    state: Float64Array.of(1, 2, 3, 4, 5, 6),
    time: branch === 'Ws+' ? Float64Array.of(0, -1, -2, -3) : Float64Array.of(0, 1, 2, 3),
    states: Float64Array.from({ length: 24 }, (_, i) => i),
    stop: 'primary',
  });

  it('ends at the last sample within the limit, and starts the trajectory of a stable arc at that sample', () => {
    expect(selectedManifoldArc(arc('Ws+'), 0.01, 2.5)).toEqual({
      pick: { phase: 0.5, state: Float64Array.of(1, 2, 3, 4, 5, 6), stop: 'time' },
      recipe: { model: 'cr3bp/1', mass_ratio: 0.01, state: [12, 13, 14, 15, 16, 17], duration: 2 },
    });
    expect(selectedManifoldArc(arc('Wu+'), 0.01, 10)).toEqual({
      pick: { phase: 0.5, state: Float64Array.of(1, 2, 3, 4, 5, 6), stop: 'primary' },
      recipe: { model: 'cr3bp/1', mass_ratio: 0.01, state: [1, 2, 3, 4, 5, 6], duration: 3 },
    });
  });

  it('is null for an arc that is not computed, or that has no sample within the limit', () => {
    const pending: ComputedManifoldArc = { ...arc('Wu+'), stop: null };
    expect([selectedManifoldArc(pending, 0.01, 10), selectedManifoldArc(arc('Wu+'), 0.01, 0.5)]).toEqual([null, null]);
  });
});
