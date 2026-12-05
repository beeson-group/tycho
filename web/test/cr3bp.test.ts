import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CHECK_TOLERANCE,
  CLOSURE_TOLERANCE,
  EXTENT_TOLERANCE,
  INTEGRATOR_TOLERANCE,
  SAME_ORBIT_TOLERANCE,
  closure,
  derivative,
  distance,
  isCandidate,
  jacobi,
  librationPoints,
  monodromy,
  propagate,
  stabilityIndex,
  type PeriodicOrbit,
} from '../src/cr3bp.js';

interface Fixture {
  systems: { id: string; mass_ratio: number; L: number[][] }[];
  branches: { key: string; rows: number[][] }[];
}
const fixture = JSON.parse(readFileSync(new URL('./periodic-orbit-catalog.fixture.json', import.meta.url), 'utf-8')) as Fixture;

interface Reference {
  orbits: { system: string; family: string; source: string; mass_ratio: number; state: number[]; period: number; half_state: number[]; full_state: number[] }[];
}
const reference = JSON.parse(readFileSync(new URL('./periodic-orbit-catalog.pydylan.json', import.meta.url), 'utf-8')) as Reference;

interface Shared {
  orbits: Record<string, { recipe: PeriodicOrbit; closure: number; monodromy_norm: number; extent: number; candidate: boolean }>;
  pairs: { a: string; b: string; same: boolean; infinite?: boolean }[];
}
function norm(values: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i]! * values[i]!;
  return Math.sqrt(sum);
}

function extent(recipe: PeriodicOrbit): number {
  const { states } = propagate(recipe.state, recipe.mass_ratio, recipe.period, { rtol: CHECK_TOLERANCE, atol: CHECK_TOLERANCE });
  let largest = 0;
  for (let at = 0; at < states.length; at += 6) {
    const dx = states[at]! - recipe.state[0]!;
    const dy = states[at + 1]! - recipe.state[1]!;
    const dz = states[at + 2]! - recipe.state[2]!;
    largest = Math.max(largest, Math.sqrt(dx * dx + dy * dy + dz * dz));
  }
  return largest;
}

const shared = JSON.parse(readFileSync(new URL('../../spec/objects/orbits.json', import.meta.url), 'utf-8')) as Shared;

const massRatio = (key: string): number => fixture.systems.find((s) => s.id === key.split('/')[0])!.mass_ratio;
const passesBelowTheSurfaceOfTheMoon = fixture.branches.find((b) => b.key === 'earth-moon/dpo')!.rows[0]!;

function positionClosure(orbit: { time: Float64Array; states: Float64Array }): number {
  const last = 6 * (orbit.time.length - 1);
  return Math.hypot(orbit.states[last]! - orbit.states[0]!, orbit.states[last + 1]! - orbit.states[1]!, orbit.states[last + 2]! - orbit.states[2]!);
}

describe('the equations of motion', () => {
  it('give the Jacobi constant of JPL for every member', () => {
    for (const b of fixture.branches) for (const row of b.rows) expect(Math.abs(jacobi(row, massRatio(b.key)) - row[6]!), b.key).toBeLessThan(1e-13);
  });

  it('give a derivative of zero at the five libration points', () => {
    const out = new Float64Array(6);
    for (const system of fixture.systems) {
      for (const point of system.L) {
        derivative([...point, 0, 0, 0], system.mass_ratio, out);
        expect(Math.max(...out.map(Math.abs)), `${system.id} at ${point.join(', ')}`).toBeLessThan(1e-9);
      }
    }
  });

  it('read a state from an index of a longer array', () => {
    const row = fixture.branches[0]!.rows[1]!;
    const a = new Float64Array(6);
    const b = new Float64Array(6);
    derivative(row, 0.0121, a);
    derivative([9, 9, ...row], 0.0121, b, 2);
    expect(Array.from(b)).toEqual(Array.from(a));
    expect(jacobi([9, 9, ...row], 0.0121, 2)).toBe(jacobi(row, 0.0121));
  });
});

describe('the libration points and the stability index', () => {
  it('give the five libration points of JPL in their order', () => {
    for (const system of fixture.systems) {
      const points = librationPoints(system.mass_ratio);
      expect(points.length).toBe(5);
      points.forEach((p, k) => p.forEach((v, c) => expect(Math.abs(v - system.L[k]![c]!), `${system.id} L${k + 1}`).toBeLessThan(1e-9)));
    }
  });

  it('give the stability index of JPL within 0.5 percent, as the eigenvalues of NumPy for the same matrix do, for every member that stays away from the Moon', () => {
    for (const b of fixture.branches) {
      for (const row of b.rows) {
        if (row === passesBelowTheSurfaceOfTheMoon) continue;
        const index = stabilityIndex(monodromy([row, row[7]!, massRatio(b.key)]).matrix);
        expect(Math.abs(index - row[8]!) / row[8]!, b.key).toBeLessThan(5e-3);
      }
    }
  });

  it('give the stability index of JPL within 10 percent for the member that passes 0.004 DU from the Moon, whose index changes by 7 percent with the last bit of its state', () => {
    const row = passesBelowTheSurfaceOfTheMoon;
    const mu = massRatio('earth-moon/dpo');
    const orbit = propagate(row, mu, row[7]!, { rtol: CHECK_TOLERANCE, atol: CHECK_TOLERANCE });
    let closest = Infinity;
    for (let r = 0; r < orbit.time.length; r++)
      closest = Math.min(closest, Math.hypot(orbit.states[6 * r]! - 1 + mu, orbit.states[6 * r + 1]!, orbit.states[6 * r + 2]!));
    expect(closest).toBeLessThan(0.004);
    const indices = [-4, -3, -2, -1, 0, 1, 2, 3, 4].map((ulps) => {
      const state = row.slice(0, 6);
      state[0] = state[0]! * (1 + ulps * Number.EPSILON);
      return stabilityIndex(monodromy([state, row[7]!, mu]).matrix);
    });
    expect((Math.max(...indices) - Math.min(...indices)) / row[8]!).toBeGreaterThan(0.02);
    for (const index of indices) expect(Math.abs(index - row[8]!) / row[8]!).toBeLessThan(0.1);
  });

  it('gives 1 for a matrix whose eigenvalues lie on the unit circle', () => {
    const rotation = new Float64Array(36);
    for (let i = 0; i < 6; i++) rotation[7 * i] = 1;
    rotation[0] = rotation[7] = Math.cos(0.3);
    rotation[1] = -Math.sin(0.3);
    rotation[6] = Math.sin(0.3);
    expect(stabilityIndex(rotation)).toBeCloseTo(1, 12);
  });
});

describe('the integrator', () => {
  it('closes JPL members of every family of the fixture within 1e-7 DU after one period, and keeps their Jacobi constant within 1e-9', () => {
    expect(INTEGRATOR_TOLERANCE).toBe(1e-12);
    for (const b of fixture.branches) {
      const mu = massRatio(b.key);
      for (const row of b.rows) {
        const orbit = propagate(row, mu, row[7]!);
        expect(orbit.time.length, b.key).toBe(orbit.steps + 1);
        expect(positionClosure(orbit), b.key).toBeLessThan(1e-7);
        let drift = 0;
        for (let r = 0; r < orbit.time.length; r++) drift = Math.max(drift, Math.abs(jacobi(orbit.states, mu, 6 * r) - row[6]!));
        expect(drift, b.key).toBeLessThan(1e-9);
      }
    }
  });

  it('gives the state of a tighter tolerance within the looser one', () => {
    const b = fixture.branches.find((x) => x.key === 'earth-moon/dro')!;
    const row = b.rows[1]!;
    const tight = propagate(row, massRatio(b.key), row[7]!, { rtol: 1e-13, atol: 1e-13 });
    const loose = propagate(row, massRatio(b.key), row[7]!, { rtol: 1e-8, atol: 1e-8 });
    const end = (o: { states: Float64Array }) => Array.from(o.states.subarray(o.states.length - 6));
    const far = Math.max(...end(tight).map((v, i) => Math.abs(v - end(loose)[i]!)));
    expect(loose.steps).toBeLessThan(tight.steps / 4);
    expect(far).toBeGreaterThan(1e-12);
    expect(far).toBeLessThan(1e-5);
  });

  it('stores the time of every sample, from 0 to the duration and increasing', () => {
    const b = fixture.branches.find((x) => x.key === 'earth-moon/halo/L1/N')!;
    for (const options of [{}, { maxSamples: 64 }, { rtol: 1e-6, atol: 1e-6, minSamples: 400 }]) {
      const orbit = propagate(b.rows[0]!, massRatio(b.key), b.rows[0]![7]!, options);
      expect(orbit.states.length).toBe(6 * orbit.time.length);
      expect(orbit.time[0]).toBe(0);
      expect(orbit.time.at(-1)).toBe(b.rows[0]![7]);
      expect(Array.from(orbit.states.subarray(0, 6))).toEqual(b.rows[0]!.slice(0, 6));
      for (let r = 1; r < orbit.time.length; r++) expect(orbit.time[r]!).toBeGreaterThan(orbit.time[r - 1]!);
    }
  });

  it('bounds the number of samples from both sides, and places them evenly in the count of steps', () => {
    const b = fixture.branches.find((x) => x.key === 'earth-moon/halo/L1/N')!;
    const [row, mu] = [b.rows[2]!, massRatio(b.key)];
    const whole = propagate(row, mu, row[7]!);
    expect(whole.steps).toBeGreaterThan(200);
    const free = propagate(row, mu, row[7]!, { minSamples: 10, maxSamples: 100000 });
    expect(Array.from(free.time)).toEqual(Array.from(whole.time));
    expect(Array.from(free.states)).toEqual(Array.from(whole.states));

    const capped = propagate(row, mu, row[7]!, { minSamples: 30, maxSamples: 60 });
    expect(capped.time.length).toBe(60);
    expect(positionClosure(capped)).toBe(positionClosure(whole));
    for (let j = 0; j < 59; j++) {
      const position = (j * whole.steps) / 59;
      const step = Math.floor(position);
      expect(capped.time[j]).toBeCloseTo(whole.time[step]! + (position - step) * (whole.time[step + 1]! - whole.time[step]!), 12);
    }

    const coarse = propagate(row, mu, row[7]!, { rtol: 1e-7, atol: 1e-7 });
    const refined = propagate(row, mu, row[7]!, { rtol: 1e-7, atol: 1e-7, minSamples: 4 * coarse.steps + 1, maxSamples: 100000 });
    expect(refined.time.length).toBe(4 * coarse.steps + 1);
    for (let r = 0; r < coarse.time.length; r++) expect(refined.time[4 * r]).toBe(coarse.time[r]);

    const counts = new Set<string>();
    for (const branch of fixture.branches) {
      for (const member of branch.rows) {
        const orbit = propagate(member, massRatio(branch.key), member[7]!, { rtol: 1e-9, atol: 1e-9, minSamples: 96, maxSamples: 160 });
        expect(orbit.time.length, branch.key).toBe(Math.min(Math.max(orbit.steps + 1, 96), 160));
        counts.add(orbit.steps + 1 < 96 ? 'few' : orbit.steps + 1 > 160 ? 'many' : 'between');
      }
    }
    expect([...counts].sort()).toEqual(['between', 'few', 'many']);
  });

  it('samples inside a step by the dense output, near the error of the step', () => {
    for (const [key, member] of [
      ['earth-moon/dro', 1],
      ['earth-moon/halo/L1/N', 0],
    ] as const) {
      const row = fixture.branches.find((x) => x.key === key)!.rows[member]!;
      const mu = massRatio(key);
      const coarse = propagate(row, mu, row[7]!, { rtol: 1e-8, atol: 1e-8 });
      const dense = propagate(row, mu, row[7]!, { rtol: 1e-8, atol: 1e-8, minSamples: 2 * coarse.steps + 1, maxSamples: 100000 });
      const far = [0, 0];
      for (let step = 0; step < coarse.steps; step++) {
        const start = coarse.states.subarray(6 * step, 6 * step + 6);
        for (const part of [1, 2]) {
          const r = 2 * step + part;
          const exact = propagate(start, mu, dense.time[r]! - coarse.time[step]!);
          const last = 6 * (exact.time.length - 1);
          for (let i = 0; i < 6; i++) far[part - 1] = Math.max(far[part - 1]!, Math.abs(dense.states[6 * r + i]! - exact.states[last + i]!));
        }
      }
      const [inside, ends] = far as [number, number];
      expect(ends, key).toBeGreaterThan(1e-10);
      expect(ends, key).toBeLessThan(1e-7);
      expect(inside, key).toBeLessThan(30 * ends);
    }
  });

  it('gives the states of PyDyLAN after half a period and after a period within 1e-9, for JPL members and for members that PyDyLAN added', () => {
    expect(reference.orbits.filter((o) => o.source === 'jpl').length).toBeGreaterThan(20);
    expect(reference.orbits.filter((o) => o.source === 'pydylan').length).toBeGreaterThan(10);
    expect(new Set(reference.orbits.map((o) => o.system)).size).toBe(7);
    for (const o of reference.orbits) {
      const name = `${o.system}/${o.family}, period ${o.period}`;
      for (const [duration, state] of [
        [o.period / 2, o.half_state],
        [o.period, o.full_state],
      ] as const) {
        const orbit = propagate(o.state, o.mass_ratio, duration);
        const last = orbit.states.subarray(orbit.states.length - 6);
        for (let i = 0; i < 6; i++) expect(Math.abs(last[i]! - state[i]!), name).toBeLessThan(1e-9);
      }
    }
  });

  it('throws for a state at a body, where the equations of motion are singular', () => {
    expect(() => propagate([1 - 0.0121, 0, 0, 0, 0, 0], 0.0121, 10)).toThrow(/the step of the integrator/);
  });

  it.each([0, -1, Infinity, NaN])('refuses the duration %s, which is not positive and finite', (duration) => {
    expect(() => propagate([0.8, 0, 0, 0, 0.3, 0], 0.0121, duration)).toThrow(/the duration of a propagation/);
  });
});

describe('the closure of a periodic orbit', () => {
  it('is checked against tolerances kept in one constant each', () => {
    expect([INTEGRATOR_TOLERANCE, CHECK_TOLERANCE, CLOSURE_TOLERANCE, EXTENT_TOLERANCE, SAME_ORBIT_TOLERANCE]).toEqual([1e-12, 1e-14, 1e-10, 1e-2, 1e-9]);
  });

  it('gives the closure, the monodromy norm, the extent, and the candidates of the shared cases to the last bit', () => {
    for (const [name, o] of Object.entries(shared.orbits)) {
      expect(norm(monodromy(o.recipe).matrix), name).toBe(o.monodromy_norm);
      expect(extent(o.recipe), name).toBe(o.extent);
      expect(closure(o.recipe), name).toBe(o.closure);
      expect(isCandidate(o.recipe), name).toBe(o.candidate);
    }
  });

  it('is the distance of the state after one period of propagate from the initial state', () => {
    const { recipe } = shared.orbits['sun-earth-axial']!;
    const { states } = propagate(recipe.state, recipe.mass_ratio, recipe.period, { rtol: CHECK_TOLERANCE, atol: CHECK_TOLERANCE });
    const end = states.subarray(states.length - 6);
    expect(closure(recipe)).toBe(norm(Array.from(end, (v, i) => v - recipe.state[i]!)));
  });

  it('takes a recipe or the state, the period, and the mass ratio', () => {
    const { recipe } = shared.orbits['earth-moon-halo']!;
    expect(closure([recipe.state, recipe.period, recipe.mass_ratio])).toBe(closure(recipe));
    expect(closure({ state: recipe.state, period: recipe.period, mass_ratio: recipe.mass_ratio })).toBe(closure(recipe));
    expect(() => closure({ ...recipe, model: 'er3bp/1' })).toThrow(/cr3bp\/1/);
  });

  it('comes with the monodromy matrix from the same steps', () => {
    const { recipe } = shared.orbits['earth-moon-halo']!;
    const after = monodromy(recipe);
    const { states } = propagate(recipe.state, recipe.mass_ratio, recipe.period, { rtol: CHECK_TOLERANCE, atol: CHECK_TOLERANCE });
    expect(Array.from(after.state)).toEqual(Array.from(states.subarray(states.length - 6)));
    const h = 1e-7;
    for (let c = 0; c < 6; c++) {
      const up = Array.from(recipe.state);
      const down = Array.from(recipe.state);
      up[c]! += h;
      down[c]! -= h;
      const a = monodromy({ ...recipe, state: up }).state;
      const b = monodromy({ ...recipe, state: down }).state;
      for (let r = 0; r < 6; r++) expect(Math.abs((a[r]! - b[r]!) / (2 * h) - after.matrix[6 * r + c]!)).toBeLessThan(1e-4 * Math.hypot(...after.matrix));
    }
  });

  it('makes a candidate of an orbit that cannot be propagated over its period', () => {
    expect(isCandidate([[1 - 0.0121, 0, 0, 0, 0, 0], 10, 0.0121])).toBe(true);
  });
});

describe('the distance of two periodic orbits', () => {
  it('gives the answers of the shared cases', () => {
    expect(shared.pairs.filter((p) => p.same).length).toBeGreaterThan(1);
    for (const { a, b, same, infinite } of shared.pairs) {
      const d = distance(shared.orbits[a]!.recipe, shared.orbits[b]!.recipe);
      expect(d <= SAME_ORBIT_TOLERANCE, `${a} and ${b}`).toBe(same);
      expect(d === Infinity, `${a} and ${b}`).toBe(infinite === true);
      expect(distance(shared.orbits[b]!.recipe, shared.orbits[a]!.recipe)).toBe(d);
    }
  });

  it('is never small for two orbits of different mass ratios, even with the same state and period', () => {
    const { recipe } = shared.orbits['earth-moon-halo']!;
    expect(distance(recipe, { ...recipe, mass_ratio: recipe.mass_ratio * (1 + Number.EPSILON) })).toBe(Infinity);
  });

  it('is the difference of the periods when the curves are the same', () => {
    const { recipe } = shared.orbits['earth-moon-halo']!;
    expect(distance(recipe, { ...recipe, period: recipe.period + 1e-6 })).toBeCloseTo(1e-6, 12);
  });
});
