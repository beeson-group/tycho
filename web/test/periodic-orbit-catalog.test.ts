// Tests of the catalog module of the example page examples/periodic-orbit-catalog: the equations of motion, the integrator, the mirror
// images, the filters, the spread of members, the choice of a slot, the units, the CSV text, and the distance of a sketch from the
// members. The members of the fixture are rows of
// JPL's Three-Body Periodic Orbit Catalog, three per family branch, with JPL's Jacobi constant, period, and stability index.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  Branch,
  Catalog,
  Slot,
  TOLERANCE,
  branchName,
  curveDistance,
  derivative,
  jacobi,
  orbitCurve,
  propagate,
  resample,
  splineCurve,
  spread,
  statesCsv,
  tile,
  units,
} from '../../examples/periodic-orbit-catalog/catalog.js';

interface Fixture {
  systems: { id: string; mass_ratio: number; lunit: number; tunit: number; L: number[][] }[];
  branches: { key: string; whole: number; limits: Record<string, number[]>; rows: number[][] }[];
}
const fixture = JSON.parse(readFileSync(new URL('./periodic-orbit-catalog.fixture.json', import.meta.url), 'utf-8')) as Fixture;

/** Orbits that PyDyLAN propagated, each with its state after half the period and after the full period. */
interface Reference {
  orbits: { system: string; family: string; source: string; mass_ratio: number; state: number[]; period: number; half_state: number[]; full_state: number[] }[];
}
const reference = JSON.parse(readFileSync(new URL('./periodic-orbit-catalog.pydylan.json', import.meta.url), 'utf-8')) as Reference;

/** The mass ratio of the system of a branch of the fixture. */
const massRatio = (key: string): number => fixture.systems.find((s) => s.id === key.split('/')[0])!.mass_ratio;

// JPL's southern halo branch and its vertical branch of L5 are not stored. the catalog computes them as mirror images, and the test
// compares them with JPL's rows
const MIRRORS: Record<string, { mirror_of: string; mirror: string }> = {
  'earth-moon/halo/L1/S': { mirror_of: 'earth-moon/halo/L1/N', mirror: 'z' },
  'earth-moon/vertical/L5': { mirror_of: 'earth-moon/vertical/L4', mirror: 'y' },
};

/** A catalog over the fixture, through an object with the three members of a container that the catalog reads. */
function catalog(): Catalog {
  const arrays = new Map<string, { data: Float64Array | Uint8Array }>();
  const branches = fixture.branches.map((b) => {
    if (b.key in MIRRORS) return { key: b.key, ...MIRRORS[b.key] };
    arrays.set(`${b.key}/state`, { data: Float64Array.from(b.rows.flatMap((r) => r.slice(0, 6))) });
    arrays.set(`${b.key}/period`, { data: Float64Array.from(b.rows.map((r) => r[7]!)) });
    arrays.set(`${b.key}/stability`, { data: Float64Array.from(b.rows.map((r) => r[8]!)) });
    arrays.set(`${b.key}/source`, { data: Uint8Array.from(b.rows.map((_, i) => (i === 2 ? 1 : 0))) });
    return {
      key: b.key,
      count: b.rows.length,
      whole: b.whole,
      limits: b.limits,
      mirror_of: null,
      ends: [null, { reason: 'period', detail: 'the cap of the period' }],
    };
  });
  const families = ['lyapunov', 'halo', 'vertical', 'butterfly', 'dro', 'dpo', 'resonant'].map((id) => ({
    id,
    name: id,
    planar: ['lyapunov', 'dro', 'dpo', 'resonant'].includes(id),
  }));
  const meta = { catalog: { title: 'Three-Body Periodic Orbit Catalog', retrieved: '2026-12-01', systems: fixture.systems, families, branches } };
  return new Catalog({ header: { meta }, has: (name: string) => arrays.has(name), array: (name: string) => arrays.get(name)! });
}

/** The distance between the positions of the first and of the last sample of a propagated orbit. */
function closure(orbit: { time: Float64Array; states: Float64Array }): number {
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

describe('the integrator', () => {
  it('closes JPL members of every family of the fixture within 1e-7 DU after one period, and keeps their Jacobi constant within 1e-9', () => {
    expect(TOLERANCE).toBe(1e-12);
    for (const b of fixture.branches) {
      const mu = massRatio(b.key);
      for (const row of b.rows) {
        const orbit = propagate(row, mu, row[7]!);
        expect(orbit.time.length, b.key).toBe(orbit.steps + 1);
        expect(closure(orbit), b.key).toBeLessThan(1e-7);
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
    // between the bounds, the samples are the ends of the steps
    const free = propagate(row, mu, row[7]!, { minSamples: 10, maxSamples: 100000 });
    expect(Array.from(free.time)).toEqual(Array.from(whole.time));
    expect(Array.from(free.states)).toEqual(Array.from(whole.states));

    // above the cap, sample j lies at the step position j * steps / (n - 1), and the first and the last state stay exact
    const capped = propagate(row, mu, row[7]!, { minSamples: 30, maxSamples: 60 });
    expect(capped.time.length).toBe(60);
    expect(closure(capped)).toBe(closure(whole));
    for (let j = 0; j < 59; j++) {
      const position = (j * whole.steps) / 59;
      const step = Math.floor(position);
      expect(capped.time[j]).toBeCloseTo(whole.time[step]! + (position - step) * (whole.time[step + 1]! - whole.time[step]!), 12);
    }

    // below the least number, every step is cut into equal parts
    const coarse = propagate(row, mu, row[7]!, { rtol: 1e-7, atol: 1e-7 });
    const refined = propagate(row, mu, row[7]!, { rtol: 1e-7, atol: 1e-7, minSamples: 4 * coarse.steps + 1, maxSamples: 100000 });
    expect(refined.time.length).toBe(4 * coarse.steps + 1);
    for (let r = 0; r < coarse.time.length; r++) expect(refined.time[4 * r]).toBe(coarse.time[r]);

    // with both bounds, the number of samples lies between them for orbits of few and of many steps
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
    // every step of an orbit is propagated again from its start at the default tolerance, to its middle and to its end. the sample
    // of the dense output in the middle is about as far from this as the end of the step is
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
    // PyDyLAN propagated these orbits with its Dormand-Prince 8(7) method at a tolerance of 1e-13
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
});

describe('an orbit repeated over the period of another', () => {
  // a circle of the given period, sampled at equal times, with the first state again at the end
  const circular = (period: number, samples: number) => {
    const time = Float64Array.from({ length: samples + 1 }, (_, k) => (k * period) / samples);
    const states = new Float64Array(6 * (samples + 1));
    time.forEach((t, k) => states.set([Math.cos((2 * Math.PI * t) / period), Math.sin((2 * Math.PI * t) / period)], 6 * k));
    return { time, states };
  };
  const increasing = (time: Float64Array) => time.every((t, k) => k === 0 || t > time[k - 1]);

  it('never has more samples than the cap, for any two periods', () => {
    for (const samples of [256, 700, 2048])
      for (const ratio of [1, 1.0000001, 1.5, 2, 3.999, 7.3, 62.9, 63, 63.5, 100, 1e3, 761000, 1e9]) {
        const period = 0.0056;
        const tiled = tile(circular(period, samples), ratio * period);
        expect(tiled.time.length).toBeLessThanOrEqual(8192);
        expect(tiled.states.length).toBe(6 * tiled.time.length);
        expect(increasing(tiled.time)).toBe(true);
        expect(tiled.time.at(-1)).toBe(ratio * period);
        // each repeated revolution keeps the samples of a closed curve
        const first = tiled.time.findIndex((t) => t >= period * (1 - 1e-12));
        expect(first === -1 ? tiled.time.length : first).toBeGreaterThanOrEqual(Math.min(128, Math.floor(ratio * samples)));
        // 63 revolutions of 128 samples are the most that the cap holds
        expect(tiled.rests).toBe(ratio > 63);
        expect(tiled.revolutions).toBe(Math.min(Math.ceil(ratio), 63));
      }
  });

  it('follows the orbit over every revolution, and ends between two samples', () => {
    const period = 2;
    const tiled = tile(circular(period, 256), 7.3);
    expect(tiled.rests).toBe(false);
    expect(tiled.revolutions).toBe(4);
    for (let k = 0; k < tiled.time.length; k++) {
      const angle = Math.PI * tiled.time[k];
      expect(tiled.states[6 * k]).toBeCloseTo(Math.cos(angle), 3);
      expect(tiled.states[6 * k + 1]).toBeCloseTo(Math.sin(angle), 3);
    }
  });

  it('repeats only the first revolutions of a much shorter orbit, and then rests at the initial state', () => {
    // the periods of a long-period orbit and of a low prograde orbit of the Sun and Mars
    const tiled = tile(circular(0.0056, 2048), 4263);
    const n = tiled.time.length;
    expect(tiled.rests).toBe(true);
    expect(tiled.revolutions).toBe(63);
    expect(n).toBeLessThanOrEqual(8192);
    expect(tiled.time[n - 2]).toBeCloseTo(63 * 0.0056, 12);
    expect(Array.from(tiled.states.subarray(6 * (n - 2)))).toEqual([1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0]);
    // the revolutions before are whole, and not the initial position at every sample
    const xs = new Set(Array.from({ length: n }, (_, k) => tiled.states[6 * k].toFixed(6)));
    expect(xs.size).toBeGreaterThan(60);
  });
});

describe('the catalog', () => {
  it('computes a mirror image in the xy plane and one in the xz plane with the time reversed, which are JPL members', () => {
    const c = catalog();
    for (const key of Object.keys(MIRRORS)) {
      const branch = c.branch(key);
      const rows = fixture.branches.find((b) => b.key === key)!.rows;
      expect(branch.count).toBe(3);
      expect(branch.record.mirror_of).toBe(MIRRORS[key]!.mirror_of);
      // a zero that changed sign is still the zero of JPL's row
      for (const [i, row] of rows.entries()) {
        expect(branch.member(i).state.map((v: number) => v + 0)).toEqual(row.slice(0, 6).map((v) => v + 0));
        expect(branch.period[i]).toBe(row[7]);
        expect(Math.abs(branch.jacobi[i]! - row[6]!)).toBeLessThan(1e-13);
        expect(closure(branch.orbit(i))).toBeLessThan(1e-7);
      }
      // the limits and the ends of a mirror image are those of the mirrored branch
      expect(branch.record.limits).toEqual(c.branch(MIRRORS[key]!.mirror_of).record.limits);
      expect(branch.record.ends).toEqual(c.branch(MIRRORS[key]!.mirror_of).record.ends);
    }
    expect(c.branch('earth-moon/halo/L1/S').record).toMatchObject({ system: 'earth-moon', family: 'halo', libr: 1, branch: 'S' });
    expect(c.branch('earth-moon/vertical/L5').record).toMatchObject({ family: 'vertical', libr: 5, branch: null });
  });

  it('reads the members, their source, and the parameters of a branch', () => {
    const branch = catalog().branch('earth-moon/resonant/32');
    const rows = fixture.branches.find((b) => b.key === 'earth-moon/resonant/32')!.rows;
    expect(branch.record).toMatchObject({ system: 'earth-moon', family: 'resonant', libr: null, branch: '32' });
    expect(branch.system.name).toBe('Earth-Moon');
    expect(branch.mu).toBe(fixture.systems[0]!.mass_ratio);
    expect([0, 1, 2].map((i) => branch.member(i).source)).toEqual(['JPL', 'JPL', 'DyLAN']);
    expect(branch.member(1)).toMatchObject({ index: 1, state: rows[1]!.slice(0, 6), period: rows[1]![7], stability: rows[1]![8] });
    ['x', 'y', 'z', 'vx', 'vy', 'vz'].forEach((component, j) => expect(branch.value(component, 2), component).toBe(rows[2]![j]));
    expect(branch.value('member', 2)).toBe(2);
    expect(branch.extent('period')).toEqual([Math.min(...rows.map((r) => r[7]!)), Math.max(...rows.map((r) => r[7]!))]);
    expect(() => catalog().branch('earth-moon/halo/L9')).toThrow(/does not have a branch/);
    expect(branchName('32')).toBe('3:2');
    expect(branchName('N')).toBe('Northern');
    expect(branchName(null)).toBe('');
  });

  it('filters the members by ranges of the period, the Jacobi constant, and the stability index, bounds included', () => {
    const branch = catalog().branch('earth-moon/halo/L1/N');
    const rows = fixture.branches.find((b) => b.key === 'earth-moon/halo/L1/N')!.rows;
    expect(Array.from(branch.filter())).toEqual([0, 1, 2]);
    expect(Array.from(branch.filter({ period: [rows[1]![7]!, rows[0]![7]!] }))).toEqual([0, 1]);
    expect(Array.from(branch.filter({ jacobi: [1, null] as unknown as number[] }))).toEqual([1, 2]);
    expect(Array.from(branch.filter({ jacobi: [1, 9], stability: [0, 200] }))).toEqual([1]);
    expect(Array.from(branch.filter({ stability: [2000, 3000] }))).toEqual([]);
    // a bound that is not a finite number is not a bound
    expect(Array.from(branch.filter({ jacobi: [Infinity, undefined] as unknown as number[], period: [NaN, -Infinity] }))).toEqual([0, 1, 2]);
  });

  it('spreads members evenly, with the first and the last among them', () => {
    expect(Array.from(spread(10, 4))).toEqual([0, 3, 6, 9]);
    expect(Array.from(spread(1000, 3))).toEqual([0, 500, 999]);
    expect(Array.from(spread(3, 5))).toEqual([0, 1, 2]);
    expect(Array.from(spread(7, 1))).toEqual([3]);
    expect(Array.from(spread(0, 4))).toEqual([]);
    const picked = Array.from(spread(5731, 20));
    expect(picked.length).toBe(20);
    expect(new Set(picked).size).toBe(20);
    expect([picked[0], picked.at(-1)]).toEqual([0, 5730]);
  });
});

describe('a slot', () => {
  it('offers only what exists, and moves to the nearest branch that exists', () => {
    const slot = new Slot(catalog(), { system: 'earth-moon', family: 'halo' });
    expect(slot.record.key).toBe('earth-moon/halo/L1/N');
    expect(slot.choices().families.map((f: { id: string }) => f.id)).toEqual(['lyapunov', 'halo', 'vertical', 'butterfly', 'dro', 'dpo', 'resonant']);
    expect(slot.choices().points).toEqual([1]);
    expect(slot.choices().branches).toEqual(['N', 'S']);
    slot.choose({ branch: 'S' });
    expect(slot.record.key).toBe('earth-moon/halo/L1/S');
    // the vertical family does not have branches, and the libration point 1 does not exist for it in the fixture
    slot.choose({ family: 'vertical' });
    expect(slot.record.key).toBe('earth-moon/vertical/L4');
    expect(slot.choices()).toMatchObject({ points: [4, 5], branches: [] });
    slot.choose({ libr: 5 });
    expect(slot.record.key).toBe('earth-moon/vertical/L5');
    slot.choose({ family: 'dro' });
    expect(slot.choices()).toMatchObject({ points: [], branches: [] });
    slot.choose({ family: 'resonant' });
    expect(slot.choices().branches).toEqual(['32']);
    // the Sun-Earth system of the fixture lacks the resonant family, hence the slot moves to the first branch of this system
    slot.choose({ system: 'sun-earth' });
    expect(slot.record.key).toBe('sun-earth/halo/L2/N');
    expect(slot.choices().families.map((f: { id: string }) => f.id)).toEqual(['lyapunov', 'halo']);
    slot.choose({ family: 'lyapunov' });
    expect(slot.record.key).toBe('sun-earth/lyapunov/L1');
    expect(() => slot.choose({ system: 'pluto-charon' })).toThrow(/does not have a system/);
  });

  it('makes the member in the middle of a new branch current, and the nearest member that a filter leaves', () => {
    const slot = new Slot(catalog(), { system: 'earth-moon', family: 'halo' });
    expect([slot.member, slot.position, Array.from(slot.members)]).toEqual([1, 1, [0, 1, 2]]);
    const stability = slot.branch.stability;
    slot.filter({ stability: [stability[1]! + 1, null] as unknown as number[] });
    expect(Array.from(slot.members)).toEqual([0, 2]);
    expect([slot.member, slot.position]).toEqual([0, 0]);
    expect(slot.pick(2)).toBe(2);
    expect(slot.pick(1)).toBe(0);
    slot.filter({ stability: [1e9, 2e9] });
    expect([Array.from(slot.members), slot.member]).toEqual([[], 0]);
    slot.filter({});
    expect(Array.from(slot.spread(2))).toEqual([0, 2]);
    // another branch clears the ranges
    slot.filter({ period: [0, 1] });
    slot.choose({ branch: 'S' });
    expect([slot.ranges, Array.from(slot.members), slot.member]).toEqual([{}, [0, 1, 2], 1]);
  });
});

describe('the units and the CSV text', () => {
  const system = fixture.systems[0]!;

  it('convert lengths to km, velocities to km/s, and times to days', () => {
    expect(units(system, false)).toMatchObject({ length: 1, velocity: 1, time: 1, lengthUnit: 'DU', velocityUnit: 'DU/TU', timeUnit: 'TU' });
    const si = units(system, true);
    expect(si).toMatchObject({ lengthUnit: 'km', velocityUnit: 'km/s', timeUnit: 'd' });
    expect(si.length).toBeCloseTo(389703.2648, 3);
    expect(si.velocity).toBeCloseTo(1.01755, 4);
    // one revolution of the Moon, 2 pi time units, is a sidereal month
    expect(2 * Math.PI * si.time).toBeCloseTo(27.85, 1);
  });

  it('write the initial conditions of members, in either units', () => {
    const branch = catalog().branch('earth-moon/halo/L1/N');
    const rows = fixture.branches.find((b) => b.key === 'earth-moon/halo/L1/N')!.rows;
    const lines = branch.csv([0, 2], units(system, false)).split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe('member,x0 [DU],y0 [DU],z0 [DU],vx0 [DU/TU],vy0 [DU/TU],vz0 [DU/TU],C [DU2/TU2],T [TU],stability,source');
    expect(lines[1]!.split(',')).toEqual(['1', ...rows[0]!.slice(0, 6).map(String), String(branch.jacobi[0]), String(rows[0]![7]), String(rows[0]![8]), 'JPL']);
    expect(lines[2]!.split(',').at(-1)).toBe('DyLAN');
    expect(lines[3]).toBe('');
    // every number is written with the digits that give back the same float64
    expect(lines[1]!.split(',').slice(1, 7).map(Number)).toEqual(rows[0]!.slice(0, 6));

    const si = units(system, true);
    const km = branch.csv([0], si).split('\n');
    expect(km[0]).toBe('member,x0 [km],y0 [km],z0 [km],vx0 [km/s],vy0 [km/s],vz0 [km/s],C [DU2/TU2],T [d],stability,source');
    const cells = km[1]!.split(',').map(Number);
    expect(cells[1]).toBe(rows[0]![0]! * si.length);
    expect(cells[5]).toBe(rows[0]![4]! * si.velocity);
    expect(cells[8]).toBe(rows[0]![7]! * si.time);
  });

  it('write the states of a propagated orbit, in either units', () => {
    const orbit = { time: Float64Array.of(0, 0.5), states: Float64Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12) };
    expect(statesCsv(orbit, units(system, false))).toBe('time [TU],x [DU],y [DU],z [DU],vx [DU/TU],vy [DU/TU],vz [DU/TU]\n0,1,2,3,4,5,6\n0.5,7,8,9,10,11,12\n');
    const si = units(system, true);
    const lines = statesCsv(orbit, si).split('\n');
    expect(lines[0]).toBe('time [d],x [km],y [km],z [km],vx [km/s],vy [km/s],vz [km/s]');
    expect(lines[2]!.split(',').map(Number)).toEqual([
      0.5 * si.time,
      7 * si.length,
      8 * si.length,
      9 * si.length,
      10 * si.velocity,
      11 * si.velocity,
      12 * si.velocity,
    ]);
  });
});

describe('a sketch compared with the members', () => {
  /** A circle around the origin as a closed curve of `n` points, from the angle `start` on, in the direction of the sign of `turn`. */
  const circle = (radius: number, n: number, start = 0, turn = 1): Float64Array =>
    Float64Array.from({ length: 2 * n }, (_, k) => {
      const angle = start + (turn * 2 * Math.PI * (k >> 1)) / n;
      return radius * (k % 2 === 0 ? Math.cos(angle) : Math.sin(angle));
    });

  // without a secondary, the circular orbits around the primary are periodic in the rotating frame. this family of 41 circles has
  // the radii 0.30, 0.31, and so on to 0.70
  const radii = Array.from({ length: 41 }, (_, i) => 0.3 + 0.01 * i);
  const circles = new Branch(
    { key: 'test/circles' },
    { id: 'test', mass_ratio: 0 },
    Float64Array.from(radii.flatMap((r) => [r, 0, 0, 0, r ** -0.5 - r, 0])),
    Float64Array.from(radii.map((r) => (2 * Math.PI) / (r ** -1.5 - 1))),
    new Float64Array(41).fill(1),
    new Uint8Array(41),
  );

  it('samples the closed spline of a sketch, and a curve at equal steps of its length', () => {
    // the uniform cubic B-spline of the corners of a square passes through the middle of the points 1/6, 2/3, and 1/6 of three corners
    const square = splineCurve(Float64Array.of(1, 1, 0, -1, 1, 0, -1, -1, 0, 1, -1, 0), 3, 8);
    expect(square.length).toBe(2 * 4 * 8);
    expect(square[0]).toBeCloseTo((1 + 4 * -1 + -1) / 6, 14);
    expect(square[1]).toBeCloseTo((1 + 4 * 1 + -1) / 6, 14);
    expect(Array.from(splineCurve(Float64Array.of(1, 1, -1, 1, -1, -1, 1, -1), 2, 8))).toEqual(Array.from(square));

    // a rectangle of the perimeter 12, from four corners to twelve points at steps of 1
    const steps = resample(Float64Array.of(0, 0, 4, 0, 4, 2, 0, 2), 12);
    const expected = [0, 0, 1, 0, 2, 0, 3, 0, 4, 0, 4, 1, 4, 2, 3, 2, 2, 2, 1, 2, 0, 2, 0, 1];
    expected.forEach((value, k) => expect(steps[k]).toBeCloseTo(value, 12));
  });

  it('measures a distance that depends neither on the direction nor on the start of the sketch', () => {
    const inner = circle(1, 720);
    const outer = circle(1.25, 720);
    const { mean, largest } = curveDistance(inner, outer);
    expect(mean).toBeCloseTo(0.25, 4);
    expect(largest).toBeCloseTo(0.25, 4);
    // the same points, from the point 100 on and in the other direction
    const turned = curveDistance(circle(1, 720, (2 * Math.PI * 100) / 720, -1), outer);
    expect(turned.mean).toBeCloseTo(mean, 12);
    expect(turned.largest).toBeCloseTo(largest, 12);

    // a point of a square is at most half a diagonal minus the radius away from the circle inside it, and the circle touches its sides
    const box = resample(Float64Array.of(1, 1, -1, 1, -1, -1, 1, -1), 400);
    const boxed = curveDistance(box, inner);
    expect(boxed.largest).toBeCloseTo(Math.SQRT2 - 1, 4);
    expect(boxed.mean).toBeGreaterThan(0.05);
    expect(boxed.mean).toBeLessThan(boxed.largest);
    expect(curveDistance(inner, box)).toEqual(boxed);
  });

  it('finds a JPL member of a planar branch from its own samples, at a distance near zero', () => {
    const made = catalog();
    for (const key of ['earth-moon/lyapunov/L1', 'earth-moon/dro', 'earth-moon/dpo', 'earth-moon/resonant/32']) {
      const branch = made.branch(key);
      for (let i = 0; i < branch.count; i++) {
        const sketch = resample(orbitCurve(branch.orbit(i, { maxSamples: 2048, minSamples: 512 })), 256);
        const found = branch.nearest(sketch);
        expect(found.index, `${key}, member ${i}`).toBe(i);
        expect(found.mean, `${key}, member ${i}`).toBeLessThan(3e-4);
        expect(found.largest).toBeLessThan(3e-3);
        expect(branch.distance(i, sketch)).toEqual({ mean: found.mean, largest: found.largest });
      }
    }
  });

  it('finds the neighbor of a member from a scaled copy of it, at a distance of the right size', () => {
    // member 15 has the radius 0.45, and its copy scaled to the radius 0.46 is member 16
    const scaled = resample(orbitCurve(circles.orbit(15, { minSamples: 512 })), 256).map((v) => (v * 0.46) / 0.45);
    const neighbor = circles.nearest(scaled);
    expect(neighbor.index).toBe(16);
    expect(neighbor.mean).toBeLessThan(2e-4);

    // a circle between two members is found at the member nearer to it, at the difference of the radii, however it was drawn
    const found = circles.nearest(circle(0.4537, 256, 4, -1));
    expect(found.index).toBe(15);
    expect(found.mean).toBeCloseTo(0.0037, 4);
    expect(found.largest).toBeCloseTo(0.0037, 3);
    expect(circles.distance(16, circle(0.4537, 256)).mean).toBeCloseTo(0.0063, 4);

    // the search does not stop at the members that the coarse pass ranks first
    expect(circles.nearest(circle(0.4537, 256), { refine: 1 }).index).toBe(15);
    expect(circles.nearest(circle(0.2, 256)).index).toBe(0);
    expect(circles.nearest(circle(0.9, 256)).index).toBe(40);
  });

  it('searches in steps that a page can spread over frames, with the result of the search in one call', () => {
    const sketch = circle(0.4537, 256, 4, -1);
    const search = circles.search(sketch);
    const counts: number[] = [];
    let step = search.next();
    while (!step.done) {
      counts.push(step.value);
      step = search.next();
    }
    // one step per compared member: every member coarsely, and then the best ones again
    expect(counts.length).toBeGreaterThan(circles.count);
    expect(counts.length).toBeLessThan(circles.count + 20);
    expect(counts).toEqual(counts.map((_, k) => k + 1));
    expect(step.value).toEqual(circles.nearest(sketch));
    expect(step.value).toEqual({ index: 15, mean: expect.closeTo(0.0037, 4), largest: expect.closeTo(0.0037, 3) });
  });

  it('gives infinite distances for a branch whose members cannot be propagated', () => {
    // the only member starts at the primary, where the equations of motion are singular
    const mu = 0.0121;
    const system = { id: 'test', mass_ratio: mu };
    const stuck = new Branch({ key: 'test/stuck' }, system, Float64Array.of(-mu, 0, 0, 0, 0, 0), Float64Array.of(1), Float64Array.of(1), new Uint8Array(1));
    expect(stuck.nearest(circle(1, 64))).toEqual({ index: 0, mean: Infinity, largest: Infinity });
  });

  it('measures the largest distance at the points of the curves only', () => {
    // the two polygons have the same corners in another order. the middle of a side of one is 0.7071 from the other
    expect(curveDistance([0, 0, 1, 1, 2, 0, 2, 2, 0, 2], [0, 0, 2, 0, 1, 1, 2, 2, 0, 2])).toEqual({ mean: 0, largest: 0 });
    const dense = curveDistance(resample([0, 0, 1, 1, 2, 0, 2, 2, 0, 2], 400), resample([0, 0, 2, 0, 1, 1, 2, 2, 0, 2], 400));
    expect(dense.largest).toBeCloseTo(Math.SQRT1_2, 2);
  });
});
