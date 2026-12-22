import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CHECK_TOLERANCE,
  LOCAL_STABILITY,
  MANIFOLD_ESCAPE,
  MANIFOLD_OFFSET,
  ROUTH_MASS_RATIO,
  SYMPLECTIC_TOLERANCE,
  closure,
  derivative,
  equilibriumStarts,
  factorization,
  factorizationStepwise,
  inverse,
  logLargestSingularValue,
  librationPoints,
  localStability,
  localStabilityStepwise,
  manifoldArc,
  manifoldArcStepwise,
  manifoldStarts,
  manifoldStartsStepwise,
  monodromy,
  multipliers,
  nodeFactors,
  propagate,
  starting,
  symplecticDefect,
  type ManifoldStart,
  type PeriodicOrbit,
} from '../src/cr3bp.js';
import * as index from '../src/index.js';

interface Expected {
  status: string;
  multiplier: number;
  starts: { branch: string; phase: number; state: number[] }[];
  arcs: { start: number; duration: number; time: number; state: number[]; stop: string }[];
}
interface Cases {
  constants: { local_stability: object; routh_mass_ratio: number; manifold_offset: number; manifold_escape: number; count: number };
  orbits: Record<
    string,
    Expected & {
      recipe: PeriodicOrbit;
      multipliers: [number, number][];
      phases: number[];
      local_stability: number[];
      horizons?: number[];
      local_stability_at_horizons?: number[][];
    }
  >;
  equilibria: Record<string, Expected & { mass_ratio: number; point: 1 | 2 | 3 | 4 | 5; period: number }>;
}
const cases = JSON.parse(readFileSync(new URL('../../spec/objects/manifolds.json', import.meta.url), 'utf-8')) as Cases;
const { count } = cases.constants;

const ARC_TOLERANCE = 1e-9;

function close(actual: number, expected: number, name: string, tolerance = 1e-12): void {
  expect(Math.abs(actual - expected), name).toBeLessThanOrEqual(tolerance * Math.max(1, Math.abs(expected)));
}

function closeAll(actual: ArrayLike<number>, expected: ArrayLike<number>, name: string, tolerance = 1e-12): void {
  expect(actual.length, name).toBe(expected.length);
  for (let i = 0; i < expected.length; i++) close(actual[i]!, expected[i]!, `${name} [${i}]`, tolerance);
}

function checkStarts(starts: ManifoldStart[], expected: Expected, massRatio: number, name: string): void {
  expect(starts.length, name).toBe(expected.starts.length);
  starts.forEach((s, i) => {
    expect(s.branch, name).toBe(expected.starts[i]!.branch);
    close(s.phase, expected.starts[i]!.phase, `${name} phase ${i}`);
    closeAll(s.state, expected.starts[i]!.state, `${name} start ${i}`);
  });
  for (const arc of expected.arcs) {
    const a = manifoldArc(starts[arc.start]!, massRatio, arc.duration);
    expect(a.stop, name).toBe(arc.stop);
    close(a.time.at(-1)!, arc.time, `${name} arc time`);
    closeAll(a.states.subarray(a.states.length - 6), arc.state, `${name} arc ${arc.start}`, ARC_TOLERANCE);
  }
}

function state(recipe: PeriodicOrbit, t: number): Float64Array {
  if (t === 0) return Float64Array.from(recipe.state);
  const { states } = propagate(recipe.state, recipe.mass_ratio, t, { rtol: CHECK_TOLERANCE, atol: CHECK_TOLERANCE });
  return states.slice(states.length - 6);
}

function times(a: ArrayLike<number>, v: ArrayLike<number>): number[] {
  return [0, 1, 2, 3, 4, 5].map((i) => [0, 1, 2, 3, 4, 5].reduce((sum, l) => sum + a[6 * i + l]! * v[l]!, 0));
}

function product(a: ArrayLike<number>, b: ArrayLike<number>): Float64Array {
  const out = new Float64Array(36);
  for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) for (let l = 0; l < 6; l++) out[6 * i + j]! += a[6 * i + l]! * b[6 * l + j]!;
  return out;
}

const norm = (v: ArrayLike<number>) => Math.sqrt(Array.from(v).reduce((sum, x) => sum + x * x, 0));
const reflect = (v: ArrayLike<number>) => Array.from(v, (x, i) => (i % 2 === 1 ? -x : x));
const orbit = (name: string) => cases.orbits[name]!.recipe;
const SITNIKOV: PeriodicOrbit = { model: 'cr3bp/1', state: [0, 0, 0.1, 0, 0, 0], period: 6.813382665320251, mass_ratio: 0.5 };

describe('the shared cases of the local stability and the manifolds', () => {
  it('give the constants of pytycho, exported from the runtime', () => {
    expect(LOCAL_STABILITY).toEqual(cases.constants.local_stability);
    expect([ROUTH_MASS_RATIO, MANIFOLD_OFFSET, MANIFOLD_ESCAPE]).toEqual([
      cases.constants.routh_mass_ratio,
      cases.constants.manifold_offset,
      cases.constants.manifold_escape,
    ]);
    expect([
      index.localStability,
      index.localStabilityStepwise,
      index.manifoldStarts,
      index.manifoldStartsStepwise,
      index.equilibriumStarts,
      index.manifoldArc,
      index.manifoldArcStepwise,
      index.symplecticDefect,
    ]).toEqual([
      localStability,
      localStabilityStepwise,
      manifoldStarts,
      manifoldStartsStepwise,
      equilibriumStarts,
      manifoldArc,
      manifoldArcStepwise,
      symplecticDefect,
    ]);
  });

  it.each(Object.keys(cases.orbits))('give the answers of pytycho for the periodic orbit %s', (name) => {
    const expected = cases.orbits[name]!;
    const values = multipliers(monodromy(expected.recipe).matrix);
    expected.multipliers.forEach(([re, im], i) => {
      close(values[i]![0], re, `${name} multiplier ${i}`);
      close(values[i]![1], im, `${name} multiplier ${i}`);
    });
    closeAll(localStability(expected.recipe, expected.phases), expected.local_stability, name);
    (expected.horizons ?? []).forEach((horizon, row) => {
      closeAll(localStability(expected.recipe, expected.phases, { horizon }), expected.local_stability_at_horizons![row]!, name, ARC_TOLERANCE);
    });
    const starts = manifoldStarts(expected.recipe, { count });
    expect(starts.status).toBe(expected.status);
    close(starts.multiplier, expected.multiplier, name);
    expect(starts.period).toBe(expected.recipe.period);
    checkStarts(starts.starts, expected, expected.recipe.mass_ratio, name);
  });

  it.each(Object.keys(cases.equilibria))('give the answers of pytycho for the libration point %s', (name) => {
    const expected = cases.equilibria[name]!;
    const starts = equilibriumStarts(expected.mass_ratio, expected.point, { count });
    expect(starts.status).toBe(expected.status);
    close(starts.multiplier, expected.multiplier, name);
    close(starts.period, expected.period, name);
    checkStarts(starts.starts, expected, expected.mass_ratio, name);
  });

  it('cover every status but a status of a spiral at a periodic orbit', () => {
    const statuses = [...Object.values(cases.orbits), ...Object.values(cases.equilibria)].map((c) => c.status);
    expect(new Set(statuses)).toEqual(new Set(['hyperbolic', 'mobius', 'krein', 'stable', 'spiral']));
  });
});

describe('the node factors', () => {
  it('multiply to the monodromy matrix, from the steps of monodromy', () => {
    for (const name of ['earth-moon-halo-l1', 'earth-moon-resonant', 'sun-earth-halo-l2']) {
      const { nodes, factors } = nodeFactors(orbit(name));
      expect(factors.length, name).toBe(nodes.length);
      let all: Float64Array = Float64Array.from({ length: 36 }, (_, i) => (i % 7 === 0 ? 1 : 0));
      for (const factor of factors) all = product(factor, all);
      const { matrix } = monodromy(orbit(name));
      for (let i = 0; i < 36; i++) expect(Math.abs(all[i]! - matrix[i]!), name).toBeLessThan(1e-10 * norm(matrix));
    }
    expect(nodeFactors(orbit('earth-moon-resonant')).factors.length).toBeGreaterThan(2);
  });

  it('are inverted by the symplectic structure', () => {
    const { factors } = nodeFactors(orbit('earth-moon-halo-l1'));
    for (const factor of factors) {
      const one = product(factor, inverse(factor));
      for (let i = 0; i < 36; i++) expect(Math.abs(one[i]! - (i % 7 === 0 ? 1 : 0))).toBeLessThan(1e-12 * norm(factor) ** 2);
    }
    const { matrix } = monodromy([state(orbit('earth-moon-dro'), 0), 0.4, orbit('earth-moon-dro').mass_ratio]);
    const one = product(inverse(matrix), matrix);
    for (let i = 0; i < 36; i++) expect(Math.abs(one[i]! - (i % 7 === 0 ? 1 : 0))).toBeLessThan(1e-12);
  });
});

describe('the multipliers', () => {
  it('give the stable multiplier as the reciprocal of the unstable one', () => {
    const values = multipliers(monodromy({ model: 'cr3bp/1', state: [0, 0, 0.1, 0, 0, 0], period: 6.813382665320251, mass_ratio: 0.5 }).matrix);
    expect(Math.hypot(...values[0]!)).toBeGreaterThan(1e10);
    expect(Math.abs(values[0]![0] * values[5]![0] - 1)).toBeLessThan(1e-12);
  });
});

describe('the largest singular value', () => {
  it('is the 2-norm of a diagonal matrix, and of a matrix with two close singular values, in logarithm', () => {
    const diagonal = new Float64Array(36);
    [3, -7, 2, 7 - 1e-9, 0.5, 1].forEach((v, i) => (diagonal[7 * i] = v));
    expect(logLargestSingularValue(diagonal)).toBeCloseTo(Math.log(7), 14);
    const shear = Float64Array.from({ length: 36 }, (_, i) => (i % 7 === 0 ? 1 : 0));
    shear[1] = 2;
    expect(logLargestSingularValue(shear)).toBeCloseTo(Math.log(1 + Math.SQRT2), 14);
  });

  it('does not overflow on entries near 1e200, and is minus infinity on a zero matrix', () => {
    const shear = Float64Array.from({ length: 36 }, (_, i) => (i % 7 === 0 ? 1e200 : 0));
    shear[1] = 2e200;
    expect(logLargestSingularValue(shear)).toBeCloseTo(Math.log(1 + Math.SQRT2) + 200 * Math.LN10, 12);
    expect(logLargestSingularValue(new Float64Array(36))).toBe(-Infinity);
  });
});

describe('the local stability', () => {
  it('is the exponent of the STM over one period, integrated from the state at each phase', () => {
    for (const name of ['earth-moon-halo-l1', 'sun-earth-halo-l2']) {
      const recipe = orbit(name);
      const phases = Array.from({ length: 8 }, (_, i) => (i * recipe.period) / 8 + 0.01);
      const values = localStability(recipe, phases);
      phases.forEach((t, i) => {
        const direct = logLargestSingularValue(monodromy([state(recipe, t), recipe.period, recipe.mass_ratio]).matrix) / recipe.period;
        expect(Math.abs(values[i]! - direct), `${name} at ${t}`).toBeLessThan(1e-8);
      });
    }
  });

  it('is the default over one period, bit for bit', () => {
    const recipe = orbit('earth-moon-halo-l1');
    const phases = Array.from({ length: 16 }, (_, i) => (i * recipe.period) / 16);
    expect(Array.from(localStability(recipe, phases, { horizon: recipe.period }))).toEqual(Array.from(localStability(recipe, phases)));
  });

  it('has a shared case with a horizon below and a horizon above one period', () => {
    const expected = cases.orbits['earth-moon-halo-l1']!;
    const [below, above] = expected.horizons!;
    expect(below).toBeLessThan(expected.recipe.period);
    expect(above).toBeGreaterThan(expected.recipe.period);
  });

  it.each([-1, 1])('is continuous at a horizon of one period, from the side %d', (side) => {
    const recipe = orbit('earth-moon-halo-l1');
    const phases = Array.from({ length: 8 }, (_, i) => (i * recipe.period) / 8);
    const beside = localStability(recipe, phases, { horizon: (1 + side * 1e-6) * recipe.period });
    const at = localStability(recipe, phases);
    phases.forEach((_, i) => expect(Math.abs(beside[i]! / at[i]! - 1)).toBeLessThan(1e-5));
  });

  it.each([1 / 16, 1 / 4, 3 / 2, 4])('is that of the matrix integrated over a horizon of %d periods at a multiplier of 1e10', (fraction) => {
    expect(Math.abs(multipliers(monodromy(SITNIKOV).matrix)[0]![0])).toBeGreaterThan(1e10);
    const horizon = fraction * SITNIKOV.period;
    const phases = Array.from({ length: 6 }, (_, i) => ((i + 0.3) * SITNIKOV.period) / 6);
    const values = localStability(SITNIKOV, phases, { horizon });
    phases.forEach((t, i) => {
      const direct = logLargestSingularValue(monodromy([state(SITNIKOV, t), horizon, SITNIKOV.mass_ratio]).matrix) / horizon;
      expect(Math.abs(values[i]! - direct), `at ${t}`).toBeLessThan(1e-9);
    });
  });

  it.each(['earth-moon-halo-l1', 'earth-moon-dro', 'earth-moon-lyapunov-l1'])(
    'is that of the matrix integrated over a sixteenth of the period of %s',
    (name) => {
      const recipe = orbit(name);
      const horizon = recipe.period / 16;
      const phases = Array.from({ length: 6 }, (_, i) => ((i + 0.3) * recipe.period) / 6);
      const values = localStability(recipe, phases, { horizon });
      phases.forEach((t, i) => {
        const direct = logLargestSingularValue(monodromy([state(recipe, t), horizon, recipe.mass_ratio]).matrix) / horizon;
        expect(Math.abs(values[i]! - direct), `${name} at ${t}`).toBeLessThan(1e-8);
      });
    },
  );

  it('tends to the Floquet exponent as the horizon grows', () => {
    const floquet = Math.log(Math.abs(multipliers(monodromy(SITNIKOV).matrix)[0]![0])) / SITNIKOV.period;
    const f = factorization(SITNIKOV);
    const excess = [1, 4, 32, 100].map((turns) => localStability(f, [0.3], { horizon: turns * SITNIKOV.period })[0]! - floquet);
    for (let i = 1; i < excess.length; i++) expect(excess[i]).toBeLessThan(excess[i - 1]!);
    expect(excess.at(-1)).toBeGreaterThan(0);
    expect(excess.at(-1)).toBeLessThan(2e-3);
  });

  it('is computed from a factorization without integrating the orbit again', () => {
    const recipe = orbit('earth-moon-halo-l1');
    const phases = Array.from({ length: 16 }, (_, i) => (i * recipe.period) / 16);
    const steps = factorizationStepwise(recipe);
    let integrated = 0;
    let step = steps.next();
    for (; !step.done; step = steps.next()) integrated++;
    expect(integrated).toBeGreaterThan(nodeFactors(recipe).nodes.length);
    for (const fraction of [1 / 16, 1, 4]) {
      const horizon = fraction * recipe.period;
      const again = localStabilityStepwise(step.value, phases, { horizon });
      let yields = 0;
      let last = again.next();
      for (; !last.done; last = again.next()) yields++;
      expect(yields).toBe(phases.length);
      expect(Array.from(last.value)).toEqual(Array.from(localStability(recipe, phases, { horizon })));
    }
  });

  it('tends to the largest eigenvalue of the symmetric part of the Jacobian as the horizon shrinks', () => {
    const recipe = orbit('earth-moon-halo-l1');
    const mu = recipe.mass_ratio;
    const t = 0.3 * recipe.period;
    const x = state(recipe, t);
    const h = 1e-6;
    const jacobian = new Float64Array(36);
    for (let j = 0; j < 6; j++) {
      const plus = new Float64Array(6);
      const minus = new Float64Array(6);
      derivative(
        Array.from(x, (v, c) => v + (c === j ? h : 0)),
        mu,
        plus,
      );
      derivative(
        Array.from(x, (v, c) => v - (c === j ? h : 0)),
        mu,
        minus,
      );
      for (let i = 0; i < 6; i++) jacobian[6 * i + j] = (plus[i]! - minus[i]!) / (2 * h);
    }
    const epsilon = 1e-7;
    const shifted = Float64Array.from(
      { length: 36 },
      (_, k) => (k % 7 === 0 ? 1 : 0) + (epsilon * (jacobian[k]! + jacobian[6 * (k % 6) + Math.floor(k / 6)]!)) / 2,
    );
    const limit = logLargestSingularValue(shifted) / epsilon;
    const errors = [1e-3, 1e-4].map((fraction) => Math.abs(localStability(recipe, [t], { horizon: fraction * recipe.period })[0]! - limit));
    expect(errors[1]! / errors[0]!).toBeGreaterThan(0.05);
    expect(errors[1]! / errors[0]!).toBeLessThan(0.2);
  });

  it('refuses a horizon that is not above 0 and finite', () => {
    const recipe = orbit('earth-moon-halo-l1');
    for (const horizon of [0, -1, NaN, Infinity]) {
      expect(() => localStability(recipe, [0], { horizon })).toThrow(RangeError);
      expect(() => localStabilityStepwise(recipe, [0], { horizon })).toThrow(RangeError);
      expect(() => localStability(factorization(recipe), [0], { horizon })).toThrow(RangeError);
    }
  });

  it('is the same when computed step by step, yielding after each step of the integrator and at each time', () => {
    for (const name of ['earth-moon-halo-l1', 'sun-earth-halo-l2']) {
      const recipe = orbit(name);
      const phases = Array.from({ length: 16 }, (_, i) => (i * recipe.period) / 16);
      const steps = localStabilityStepwise(recipe, phases);
      let yields = 0;
      let step = steps.next();
      for (; !step.done; step = steps.next()) yields++;
      expect(yields).toBeGreaterThan(nodeFactors(recipe).nodes.length + phases.length);
      expect(Array.from(step.value)).toEqual(Array.from(localStability(recipe, phases)));

      const horizon = 0.25 * recipe.period;
      const shortSteps = localStabilityStepwise(recipe, phases.slice(0, 4), { horizon });
      let shortYields = 0;
      let shortStep = shortSteps.next();
      for (; !shortStep.done; shortStep = shortSteps.next()) shortYields++;
      expect(shortYields).toBeGreaterThan(nodeFactors(recipe).nodes.length + 4);
      expect(Array.from(shortStep.value)).toEqual(Array.from(localStability(recipe, phases.slice(0, 4), { horizon })));
    }
  });

  it('yields in small steps on a Saturn-Enceladus long period L4 orbit', () => {
    const recipe: PeriodicOrbit = {
      model: 'cr3bp/1',
      mass_ratio: 1.901109735892602e-7,
      state: [0.499999809889026, 0.8660254070428111, 0, 3.6656248320294763e-9, -2.1164528053456255e-9, 0],
      period: 5546.620800718956,
    };
    const phases = Array.from({ length: 200 }, (_, i) => (i * recipe.period) / 200);
    const steps = localStabilityStepwise(recipe, phases);
    let yields = 0;
    let longest = 0;
    let step = steps.next();
    while (!step.done) {
      yields++;
      const before = process.threadCpuUsage();
      step = steps.next();
      const { user, system } = process.threadCpuUsage(before);
      longest = Math.max(longest, (user + system) / 1000);
    }
    expect(yields).toBeGreaterThan(1000);
    expect(longest).toBeLessThan(8);
    expect(Array.from(step.value)).toEqual(Array.from(localStability(recipe, phases)));
  });

  it('is never negative, and positive on a stable DRO', () => {
    for (const name of Object.keys(cases.orbits)) {
      const recipe = orbit(name);
      const values = localStability(
        recipe,
        Array.from({ length: 50 }, (_, i) => (i * recipe.period) / 50),
      );
      for (const value of values) expect(value, name).toBeGreaterThanOrEqual(0);
      if (name === 'earth-moon-dro') for (const value of values) expect(value).toBeGreaterThan(0);
    }
  });
});

describe('the starts of the manifolds of a periodic orbit', () => {
  it('lie along the eigenvectors of the monodromy matrix at each phase, to a backward error of 1e-8, on the orbits that close within 1e-10', () => {
    const closed = Object.keys(cases.orbits).filter((name) => closure(orbit(name)) < 1e-10 && cases.orbits[name]!.starts.length > 0);
    expect(closed).toEqual(['earth-moon-halo-l1', 'sun-earth-halo-l2']);
    for (const name of closed) {
      const recipe = orbit(name);
      const { multiplier, starts } = manifoldStarts(recipe, { count: 6 });
      for (let i = 0; i < 6; i++) {
        const point = state(recipe, starts[i]!.phase);
        const { matrix } = monodromy([point, recipe.period, recipe.mass_ratio]);
        for (const [plus, minus, map] of [
          [12 + i, 18 + i, matrix],
          [i, 6 + i, inverse(matrix)],
        ] as const) {
          const v = starts[plus]!.state.map((x, c) => (x - starts[minus]!.state[c]!) / (2 * MANIFOLD_OFFSET));
          const after = times(map, v);
          const residual = norm(after.map((x, c) => x - multiplier * v[c]!));
          expect(residual / (norm(map) * norm(v)), `${name} phase ${i}`).toBeLessThan(1e-8);
          expect(Math.hypot(v[0]!, v[1]!, v[2]!)).toBeCloseTo(1, 5);
        }
      }
    }
  });

  it('start at the phase 0 with a positive x on the position part, and are spaced along the orbit', () => {
    for (const name of ['earth-moon-halo-l1', 'earth-moon-resonant']) {
      const recipe = orbit(name);
      const { starts } = manifoldStarts(recipe, { count: 12 });
      expect(starts.map((s) => s.branch)).toEqual(['Ws+', 'Ws-', 'Wu+', 'Wu-'].flatMap((b) => Array(12).fill(b)));
      expect(starts[0]!.phase).toBe(0);
      expect(starts[0]!.state[0]! - recipe.state[0]!).toBeGreaterThan(0);
      expect(starts[24]!.state[0]! - recipe.state[0]!).toBeGreaterThan(0);
      const phases = starts.slice(0, 12).map((s) => s.phase);
      for (let i = 1; i < 12; i++) expect(phases[i]!).toBeGreaterThan(phases[i - 1]!);
      expect(phases[11]!).toBeLessThan(recipe.period);
    }
  });

  it('are those of a hyperbolic orbit when its two unstable multipliers nearly tie', () => {
    const recipe: PeriodicOrbit = { model: 'cr3bp/1', state: [0, 0, 0.991403, 0, 0, 0], period: 5.9460920310183685, mass_ratio: 0.5 };
    const { status, multiplier, starts } = manifoldStarts(recipe, { count: 2 });
    expect(status).toBe('hyperbolic');
    expect(starts.length).toBe(8);
    const { matrix } = monodromy(recipe);
    for (const [plus, minus, mapping] of [
      [4, 6, matrix],
      [0, 2, inverse(matrix)],
    ] as const) {
      const v = starts[plus]!.state.map((x, c) => (x - starts[minus]!.state[c]!) / (2 * MANIFOLD_OFFSET));
      const w = Array.from({ length: 6 }, (_, i) => v.reduce((sum, x, j) => sum + mapping[6 * i + j]! * x, 0));
      expect(Math.abs(Math.hypot(...w) / Math.hypot(...v) / multiplier - 1)).toBeLessThan(1e-4);
    }
  });

  it('give no starts for a Krein quartet or a stable orbit', () => {
    expect(manifoldStarts(orbit('earth-moon-halo-krein')).starts).toEqual([]);
    expect(manifoldStarts(orbit('earth-moon-dro')).starts).toEqual([]);
  });

  it.each(['earth-moon-halo-l1', 'sun-earth-halo-l2'])(
    'give a stable status with the modulus of the multiplier and no starts when the power iteration does not converge, for %s',
    (name) => {
      const expected = cases.orbits[name]!;
      const recipe = expected.recipe;
      const first = starting(recipe, { count: 4 }, false, 1).next();
      if (!first.done) throw new Error('expected synchronous completion');
      const result = first.value;
      expect(result.status).toBe('stable');
      close(result.multiplier, Math.abs(expected.multiplier), name);
      expect(result.period).toBe(recipe.period);
      expect(result.starts).toEqual([]);
      const steps = starting(recipe, { count: 4 }, true, 1);
      let step = steps.next();
      while (!step.done) step = steps.next();
      expect(step.value).toEqual(result);
    },
  );

  it.each(Object.keys(cases.orbits))('are the same when computed step by step, with a yield after each step of the integrator, for the orbit %s', (name) => {
    const recipe = orbit(name);
    const steps = manifoldStartsStepwise(recipe, { count });
    let yields = 0;
    let step = steps.next();
    for (; !step.done; step = steps.next()) yields++;
    expect(yields).toBeGreaterThan(nodeFactors(recipe).nodes.length);
    expect(step.value).toEqual(manifoldStarts(recipe, { count }));
  });
});

describe('the state transition matrix of a long period orbit about L4 or L5', () => {
  const orbits: [string, number, number[], number][] = [
    [
      'Saturn-Enceladus long period L4',
      1.901109735892602e-7,
      [0.499999809889026, 0.8660254070428111, 0, 3.6656248320294763e-9, -2.1164528053456255e-9, 0],
      5546.620800718956,
    ],
    ['Sun-Earth long period L5', 3.0542e-6, [0.4999942487691803, -0.8660254037844387, 0, 1.751761699168951e-6, 1.0114085412626295e-6, 0], 1383.806760607603],
    [
      'Saturn-Titan long period L4',
      2.366393158331484e-4,
      [0.4998870605967501, 0.8660254037844338, 0, 8.030867452908317e-5, -4.649858486797473e-5, 0],
      157.1045475300433,
    ],
  ];

  it.each(orbits)(
    'is integrated to the tolerance of its entries, so that the orbit %s is stable, as JPL gives it',
    (_, mu, state, period) => {
      const recipe: PeriodicOrbit = { model: 'cr3bp/1', state, period, mass_ratio: mu };
      const starts = manifoldStarts(recipe, { count: 4 });
      expect(starts.status).toBe('stable');
      expect(starts.starts).toEqual([]);
      for (const factor of nodeFactors(recipe).factors) expect(symplecticDefect(factor)).toBeLessThan(SYMPLECTIC_TOLERANCE);
    },
    60_000,
  );
});

describe('the symplectic defect', () => {
  it('is near 0 for a monodromy matrix, above the tolerance for a perturbed one, and NaN for a NaN entry', () => {
    const { matrix } = monodromy(orbit('earth-moon-dro'));
    expect(symplecticDefect(matrix)).toBeLessThan(1e-12);
    const perturbed = Float64Array.from(matrix);
    perturbed[3] = perturbed[3]! + 1e-3 * Math.max(...matrix.map(Math.abs));
    expect(symplecticDefect(perturbed)).toBeGreaterThan(SYMPLECTIC_TOLERANCE);
    perturbed[5] = NaN;
    expect(symplecticDefect(perturbed)).toBeNaN();
  });
});

describe('the starts of the manifolds of a libration point', () => {
  it('lie along the eigenvectors of the linearized equations of motion', () => {
    const mu = cases.equilibria['earth-moon-l1']!.mass_ratio;
    for (const point of [1, 2, 3] as const) {
      const base = [...librationPoints(mu)[point - 1]!, 0, 0, 0];
      const { starts, multiplier, period } = equilibriumStarts(mu, point);
      expect(starts.map((s) => s.branch)).toEqual(['Ws+', 'Ws-', 'Wu+', 'Wu-']);
      const rate = Math.log(multiplier) / period;
      for (const [k, value] of [
        [0, -rate],
        [2, rate],
      ] as const) {
        const v = starts[k]!.state.map((x, c) => (x - base[c]!) / MANIFOLD_OFFSET);
        const d = new Float64Array(6);
        const h = 1e-6;
        const out = [new Float64Array(6), new Float64Array(6)];
        index.derivative(
          base.map((x, c) => x + h * v[c]!),
          mu,
          out[0]!,
        );
        index.derivative(
          base.map((x, c) => x - h * v[c]!),
          mu,
          out[1]!,
        );
        for (let c = 0; c < 6; c++) d[c] = (out[0]![c]! - out[1]![c]!) / (2 * h);
        for (let c = 0; c < 6; c++) expect(Math.abs(d[c]! - value * v[c]!), `L${point}`).toBeLessThan(1e-6 * Math.abs(value));
        expect(Math.hypot(v[0]!, v[1]!, v[2]!)).toBeCloseTo(1, 9);
      }
    }
  });

  it('give the stable manifold of L1 as the unstable manifold reflected in time', () => {
    const mu = cases.equilibria['earth-moon-l1']!.mass_ratio;
    const { starts, period } = equilibriumStarts(mu, 1);
    for (const [s, u] of [
      [0, 2],
      [1, 3],
    ] as const) {
      const apart = (a: ArrayLike<number>, b: ArrayLike<number>) => Math.max(...Array.from(a, (x, i) => Math.abs(x - b[i]!)));
      expect(apart(starts[s]!.state, reflect(starts[u]!.state))).toBe(0);
      const stable = manifoldArc(starts[s]!, mu, period);
      const unstable = manifoldArc(starts[u]!, mu, period);
      expect(
        apart(
          stable.time,
          Array.from(unstable.time, (t) => -t),
        ),
      ).toBe(0);
      expect(apart(stable.states, reflect(unstable.states))).toBe(0);
    }
  });

  it('give spirals on a circle of the eigenplanes above the Routh critical mass ratio only', () => {
    expect(ROUTH_MASS_RATIO).toBeCloseTo(0.0385208965, 10);
    for (const point of [4, 5] as const) {
      expect(equilibriumStarts(ROUTH_MASS_RATIO * 0.999, point).status).toBe('stable');
      const { status, multiplier, period, starts } = equilibriumStarts(0.10878, point, { count: 8 });
      expect(status).toBe('spiral');
      expect(starts.map((s) => s.branch)).toEqual([...Array(8).fill('Ws+'), ...Array(8).fill('Wu+')]);
      const base = [...librationPoints(0.10878)[point - 1]!, 0, 0, 0];
      for (const half of [0, 8]) {
        const major = starts[half]!.state.map((x, c) => (x - base[c]!) / MANIFOLD_OFFSET);
        const minor = starts[half + 2]!.state.map((x, c) => (x - base[c]!) / MANIFOLD_OFFSET);
        expect(Math.abs(major.reduce((sum, x, c) => sum + x * minor[c]!, 0))).toBeLessThan(1e-9);
        expect(Math.hypot(major[0]!, major[1]!, major[2]!)).toBeCloseTo(1, 9);
        expect(major[0]!).toBeGreaterThan(0);
        const alpha = (half === 0 ? -1 : 1) * (Math.log(multiplier) / period);
        const beta = (2 * Math.PI) / period;
        const h = 1e-6;
        const jacobian = (v: Float64Array) => {
          const plus = new Float64Array(6);
          const minus = new Float64Array(6);
          derivative(
            base.map((x, c) => x + h * v[c]!),
            0.10878,
            plus,
          );
          derivative(
            base.map((x, c) => x - h * v[c]!),
            0.10878,
            minus,
          );
          return plus.map((x, c) => (x - minus[c]!) / (2 * h));
        };
        const [jMajor, jMinor] = [jacobian(major), jacobian(minor)];
        for (let c = 0; c < 6; c++) {
          expect(Math.abs(jMajor[c]! - (alpha * major[c]! - beta * minor[c]!))).toBeLessThan(1e-6);
          expect(Math.abs(jMinor[c]! - (beta * major[c]! + alpha * minor[c]!))).toBeLessThan(1e-6);
        }
        const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => Array.from(a).reduce((sum, x, c) => sum + x * b[c]!, 0);
        for (const start of starts.slice(half, half + 8)) {
          const d = start.state.map((x, c) => (x - base[c]!) / MANIFOLD_OFFSET);
          const [a, b] = [dot(d, major) / dot(major, major), dot(d, minor) / dot(minor, minor)];
          for (let c = 0; c < 6; c++) expect(Math.abs(a * major[c]! + b * minor[c]! - d[c]!)).toBeLessThan(1e-9);
          expect(Math.hypot(a, b)).toBeCloseTo(1, 9);
        }
      }
    }
    for (let k = -8; k <= 8; k++) {
      const mu = ROUTH_MASS_RATIO + k * 2 ** (Math.floor(Math.log2(ROUTH_MASS_RATIO)) - 52);
      for (const point of [4, 5] as const) {
        const { status, starts } = equilibriumStarts(mu, point, { count: 4 });
        expect(status, `${k} ulps`).toBe(mu > ROUTH_MASS_RATIO ? 'spiral' : 'stable');
        for (const start of starts) for (const x of start.state) expect(Number.isFinite(x)).toBe(true);
      }
    }
    expect(() => equilibriumStarts(0.0121, 6 as 5)).toThrow(/libration point/);
  });
});

describe('the manifold arcs', () => {
  const recipe = orbit('earth-moon-halo-l1');
  const mu = recipe.mass_ratio;

  it('come back to their start when propagated back in time', () => {
    const { starts } = manifoldStarts(recipe, { count: 4 });
    const unstable = manifoldArc(starts[8]!, mu, recipe.period / 3);
    const end = unstable.states.slice(unstable.states.length - 6);
    const back = manifoldArc({ branch: 'Ws+', phase: 0, state: end }, mu, recipe.period / 3, { rtol: 1e-13, atol: 1e-13 });
    expect(back.time.at(-1)).toBe(-recipe.period / 3);
    const last = back.states.subarray(back.states.length - 6);
    for (let c = 0; c < 6; c++) expect(Math.abs(last[c]! - starts[8]!.state[c]!)).toBeLessThan(1e-9);
  });

  it('stop at the propagation time, at the escape radius, and at the radii of the bodies', () => {
    const { starts } = manifoldStarts(recipe, { count: 4 });
    const arc = manifoldArc(starts[8]!, mu, 6 * recipe.period);
    expect(arc.stop).toBe('time');
    expect(arc.time.at(-1)).toBe(6 * recipe.period);
    expect(arc.states.length).toBe(6 * arc.time.length);
    expect(Array.from(arc.states.subarray(0, 6))).toEqual(Array.from(starts[8]!.state));

    const escaping = manifoldArc({ branch: 'Wu+', phase: 0, state: Float64Array.of(1.2, 0, 0, 0, 2, 0) }, mu, 20, { escape: 2 });
    expect(escaping.stop).toBe('escape');
    expect(Math.hypot(...escaping.states.subarray(escaping.states.length - 6, escaping.states.length - 3))).toBeGreaterThan(2);
    expect(Math.hypot(...escaping.states.subarray(escaping.states.length - 12, escaping.states.length - 9))).toBeLessThanOrEqual(2);

    const falling = { branch: 'Wu-', phase: 0, state: Float64Array.of(1 - mu + 0.01, 0, 0, 0, -0.01, 0) } as const;
    const moon = manifoldArc(falling, mu, 1, { radii: [0, 0.005] });
    expect(moon.stop).toBe('secondary');
    expect(Math.hypot(moon.states.at(-6)! - 1 + mu, moon.states.at(-5)!, moon.states.at(-4)!)).toBeLessThanOrEqual(0.005);
    const collision = manifoldArc(falling, mu, 1);
    expect(collision.stop).toBe('secondary');
    expect(collision.time.at(-1)!).toBeLessThan(1);
    const towardEarth = { ...falling, state: Float64Array.of(-mu + 0.1, 0, 0, 0, -0.1, 0) };
    expect(manifoldArc(towardEarth, mu, 1, { radii: [0.05, 0] }).stop).toBe('primary');
    expect(manifoldArc(towardEarth, mu, 1).stop).toBe('primary');
    expect(() => manifoldArc(falling, mu, -1)).toThrow(/duration/);
    const away = { branch: 'Wu+', phase: 0, state: Float64Array.of(1.2, 0, 0, 0, 2, 0) } as const;
    expect(() => manifoldArc(away, mu, 0.01, { rtol: 1e-50, atol: 1e-50 })).toThrow(/step of the integrator/);
  });

  it('are the same when computed step by step, with a yield after each step of the integrator, for each kind of stop', () => {
    const { starts } = manifoldStarts(recipe, { count: 4 });
    const falling = { branch: 'Wu-', phase: 0, state: Float64Array.of(1 - mu + 0.01, 0, 0, 0, -0.01, 0) } as const;
    const away = { branch: 'Wu+', phase: 0, state: Float64Array.of(1.2, 0, 0, 0, 2, 0) } as const;
    const cases: [ManifoldStart, number, Parameters<typeof manifoldArc>[3]][] = [
      [starts[2]!, 6 * recipe.period, {}],
      [starts[8]!, 6 * recipe.period, {}],
      [away, 20, { escape: 2 }],
      [falling, 1, { radii: [0, 0.005] }],
      [falling, 1, {}],
    ];
    for (const [start, duration, options] of cases) {
      const steps = manifoldArcStepwise(start, mu, duration, options);
      let yields = 0;
      let step = steps.next();
      for (; !step.done; step = steps.next()) yields++;
      const arc = manifoldArc(start, mu, duration, options);
      expect(yields).toBeGreaterThanOrEqual(arc.time.length - 2);
      expect(step.value).toEqual(arc);
    }
    const failing = manifoldArcStepwise(away, mu, 0.01, { rtol: 1e-50, atol: 1e-50 });
    expect(() => {
      while (!failing.next().done);
    }).toThrow(/step of the integrator/);
  });
});
