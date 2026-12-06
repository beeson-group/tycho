import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as catalogClient from '../src/catalog.js';
import * as cr3bp from '../src/cr3bp.js';
import { identifier } from '../src/objects.js';
import {
  Branch,
  Catalog,
  Slot,
  branchName,
  curveDistance,
  librationPoints,
  onDrawn,
  orbitCurve,
  resample,
  splineCurve,
  spread,
  statesCsv,
  tile,
  units,
} from '../../site/catalog/catalog.js';

Object.assign(globalThis, { tycho: { ...cr3bp, ...catalogClient, identifier } });

interface Fixture {
  systems: { id: string; mass_ratio: number; lunit: number; tunit: number; L: number[][] }[];
  branches: { key: string; whole: number; limits: Record<string, number[]>; rows: number[][] }[];
}
const fixture = JSON.parse(readFileSync(new URL('./periodic-orbit-catalog.fixture.json', import.meta.url), 'utf-8')) as Fixture;

const massRatio = (key: string): number => fixture.systems.find((s) => s.id === key.split('/')[0])!.mass_ratio;

const MIRRORS: Record<string, { mirror_of: string; negated: string[] }> = {
  'earth-moon/halo/L1/S': { mirror_of: 'earth-moon/halo/L1/N', negated: ['z', 'vz'] },
  'earth-moon/vertical/L5': { mirror_of: 'earth-moon/vertical/L4', negated: ['y', 'vx', 'vz'] },
};

function catalog(): Catalog {
  const branches = fixture.branches.map((b) =>
    b.key in MIRRORS
      ? { key: b.key, ...MIRRORS[b.key] }
      : {
          key: b.key,
          count: b.rows.length,
          whole: b.whole,
          limits: b.limits,
          mirror_of: null,
          pieces: [],
          bifurcations: [],
          ends: [null, { reason: 'period', detail: 'the cap of the period' }],
        },
  );
  const families = ['lyapunov', 'halo', 'vertical', 'butterfly', 'dro', 'dpo', 'resonant'].map((id) => ({
    id,
    name: id,
    planar: ['lyapunov', 'dro', 'dpo', 'resonant'].includes(id),
  }));
  const meta = { catalog: { title: 'Three-Body Periodic Orbit Catalog', retrieved: '2026-12-01', systems: fixture.systems, families, branches } };
  const made = new Catalog({ header: { meta } });
  for (const { key, rows } of fixture.branches) {
    const record = made.records.get(key);
    const state = Float64Array.from(rows.flatMap((r) => r.slice(0, 6)));
    const source = Uint8Array.from(rows.map((_, i) => (i === 2 ? 1 : 0)));
    made.loaded.set(
      key,
      new Branch(record, made.system(record.system), state, Float64Array.from(rows.map((r) => r[7]!)), Float64Array.from(rows.map((r) => r[8]!)), source),
    );
  }
  return made;
}

function closure(orbit: { time: Float64Array; states: Float64Array }): number {
  const last = 6 * (orbit.time.length - 1);
  return Math.hypot(orbit.states[last]! - orbit.states[0]!, orbit.states[last + 1]! - orbit.states[1]!, orbit.states[last + 2]! - orbit.states[2]!);
}

describe('an orbit repeated over the period of another', () => {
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
        const first = tiled.time.findIndex((t) => t >= period * (1 - 1e-12));
        expect(first === -1 ? tiled.time.length : first).toBeGreaterThanOrEqual(Math.min(128, Math.floor(ratio * samples)));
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
    const tiled = tile(circular(0.0056, 2048), 4263);
    const n = tiled.time.length;
    expect(tiled.rests).toBe(true);
    expect(tiled.revolutions).toBe(63);
    expect(n).toBeLessThanOrEqual(8192);
    expect(tiled.time[n - 2]).toBeCloseTo(63 * 0.0056, 12);
    expect(Array.from(tiled.states.subarray(6 * (n - 2)))).toEqual([1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0]);
    const xs = new Set(Array.from({ length: n }, (_, k) => tiled.states[6 * k].toFixed(6)));
    expect(xs.size).toBeGreaterThan(60);
  });
});

describe('the pieces and the bifurcations of a branch among its drawn members', () => {
  const drawn = Uint32Array.of(0, 4, 9, 10, 15, 19);
  const at = (record: object) => onDrawn({ pieces: [], bifurcations: [], ...record }, drawn);

  it('begins each piece at the first drawn member at or after its first row, and drops a piece without a drawn member after the first', () => {
    expect(at({ pieces: [5, 10] }).pieces).toEqual([2, 3]);
    expect(at({ pieces: [11, 12] }).pieces).toEqual([4]);
    expect(at({ pieces: [16, 20] }).pieces).toEqual([5]);
  });

  it('places a bifurcation between the drawn members before and after it, in proportion to its row', () => {
    const found = at({
      bifurcations: [
        { at: 2, type: 'fold', into: [] },
        { at: 9, type: 'fold', into: [] },
        { at: 12.5, type: 'doubling', into: ['a'] },
      ],
    });
    expect(found.bifurcations).toEqual([
      { at: 0.5, type: 'fold', into: [] },
      { at: 2, type: 'fold', into: [] },
      { at: 3.5, type: 'doubling', into: ['a'] },
    ]);
  });

  it('keeps a bifurcation within its piece, at the drawn member of the piece nearest to it, and drops it in a piece without a drawn member', () => {
    const found = at({ pieces: [6, 11, 15], bifurcations: [7, 12, 13, 18].map((row) => ({ at: row, type: 'fold', into: [] })) });
    expect(found.pieces).toEqual([2, 4]);
    expect(found.bifurcations.map((b: { at: number }) => b.at)).toEqual([2, 4.75]);
  });
});

describe('the catalog', () => {
  it('gives a mirror image in the xy plane and one in the xz plane the record of its partner, and both are JPL members', () => {
    const c = catalog();
    for (const key of Object.keys(MIRRORS)) {
      const branch = c.branch(key);
      const rows = fixture.branches.find((b) => b.key === key)!.rows;
      expect(branch.count).toBe(3);
      expect(branch.record.mirror_of).toBe(MIRRORS[key]!.mirror_of);
      for (const [i, row] of rows.entries()) {
        expect(branch.member(i).state.map((v: number) => v + 0)).toEqual(row.slice(0, 6).map((v) => v + 0));
        expect(branch.period[i]).toBe(row[7]);
        expect(Math.abs(branch.jacobi[i]! - row[6]!)).toBeLessThan(1e-13);
        expect(closure(branch.orbit(i))).toBeLessThan(1e-7);
      }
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
    slot.choose({ family: 'vertical' });
    expect(slot.record.key).toBe('earth-moon/vertical/L4');
    expect(slot.choices()).toMatchObject({ points: [4, 5], branches: [] });
    slot.choose({ libr: 5 });
    expect(slot.record.key).toBe('earth-moon/vertical/L5');
    slot.choose({ family: 'dro' });
    expect(slot.choices()).toMatchObject({ points: [], branches: [] });
    slot.choose({ family: 'resonant' });
    expect(slot.choices().branches).toEqual(['32']);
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
  const circle = (radius: number, n: number, start = 0, turn = 1): Float64Array =>
    Float64Array.from({ length: 2 * n }, (_, k) => {
      const angle = start + (turn * 2 * Math.PI * (k >> 1)) / n;
      return radius * (k % 2 === 0 ? Math.cos(angle) : Math.sin(angle));
    });

  const radii = Array.from({ length: 41 }, (_, i) => 0.3 + 0.01 * i);
  const circles = new Branch(
    { key: 'test/circles', pieces: [], bifurcations: [] },
    { id: 'test', mass_ratio: 0 },
    Float64Array.from(radii.flatMap((r) => [r, 0, 0, 0, r ** -0.5 - r, 0])),
    Float64Array.from(radii.map((r) => (2 * Math.PI) / (r ** -1.5 - 1))),
    new Float64Array(41).fill(1),
    new Uint8Array(41),
  );

  it('samples the closed spline of a sketch, and a curve at equal steps of its length', () => {
    const square = splineCurve(Float64Array.of(1, 1, 0, -1, 1, 0, -1, -1, 0, 1, -1, 0), 3, 8);
    expect(square.length).toBe(2 * 4 * 8);
    expect(square[0]).toBeCloseTo((1 + 4 * -1 + -1) / 6, 14);
    expect(square[1]).toBeCloseTo((1 + 4 * 1 + -1) / 6, 14);
    expect(Array.from(splineCurve(Float64Array.of(1, 1, -1, 1, -1, -1, 1, -1), 2, 8))).toEqual(Array.from(square));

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
    const turned = curveDistance(circle(1, 720, (2 * Math.PI * 100) / 720, -1), outer);
    expect(turned.mean).toBeCloseTo(mean, 12);
    expect(turned.largest).toBeCloseTo(largest, 12);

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
    const scaled = resample(orbitCurve(circles.orbit(15, { minSamples: 512 })), 256).map((v) => (v * 0.46) / 0.45);
    const neighbor = circles.nearest(scaled);
    expect(neighbor.index).toBe(16);
    expect(neighbor.mean).toBeLessThan(2e-4);

    const found = circles.nearest(circle(0.4537, 256, 4, -1));
    expect(found.index).toBe(15);
    expect(found.mean).toBeCloseTo(0.0037, 4);
    expect(found.largest).toBeCloseTo(0.0037, 3);
    expect(circles.distance(16, circle(0.4537, 256)).mean).toBeCloseTo(0.0063, 4);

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
    expect(counts.length).toBeGreaterThan(circles.count);
    expect(counts.length).toBeLessThan(circles.count + 20);
    expect(counts).toEqual(counts.map((_, k) => k + 1));
    expect(step.value).toEqual(circles.nearest(sketch));
    expect(step.value).toEqual({ index: 15, mean: expect.closeTo(0.0037, 4), largest: expect.closeTo(0.0037, 3) });
  });

  it('gives infinite distances for a branch whose members cannot be propagated', () => {
    const mu = 0.0121;
    const system = { id: 'test', mass_ratio: mu };
    const stuck = new Branch(
      { key: 'test/stuck', pieces: [], bifurcations: [] },
      system,
      Float64Array.of(-mu, 0, 0, 0, 0, 0),
      Float64Array.of(1),
      Float64Array.of(1),
      new Uint8Array(1),
    );
    expect(stuck.nearest(circle(1, 64))).toEqual({ index: 0, mean: Infinity, largest: Infinity });
  });

  it('measures the largest distance at the points of the curves only', () => {
    expect(curveDistance([0, 0, 1, 1, 2, 0, 2, 2, 0, 2], [0, 0, 2, 0, 1, 1, 2, 2, 0, 2])).toEqual({ mean: 0, largest: 0 });
    const dense = curveDistance(resample([0, 0, 1, 1, 2, 0, 2, 2, 0, 2], 400), resample([0, 0, 2, 0, 1, 1, 2, 2, 0, 2], 400));
    expect(dense.largest).toBeCloseTo(Math.SQRT1_2, 2);
  });

  it('compares two orbits in three dimensions, so that a halo member and its mirror image are apart', () => {
    const made = catalog();
    const north = orbitCurve(made.branch('earth-moon/halo/L1/N').orbit(1), 3);
    const south = orbitCurve(made.branch('earth-moon/halo/L1/S').orbit(1), 3);
    expect(north.length).toBeGreaterThan(300);
    const apart = curveDistance(north, south, 3);
    expect(apart.mean).toBeGreaterThan(0.01);
    expect(apart.largest).toBeGreaterThan(0.05);

    const n = north.length / 3;
    const turned = Float64Array.from({ length: 3 * n }, (_, k) => north[3 * ((n + 7 - Math.floor(k / 3)) % n) + (k % 3)]!);
    for (const other of [north, turned]) {
      const same = curveDistance(north, other, 3);
      expect(same.mean).toBeLessThan(1e-12);
      expect(same.largest).toBeLessThan(1e-12);
    }
  });
});

describe('a catalog over a release', () => {
  const root = new URL('../../spec/catalog/fixture/', import.meta.url);
  const fetched: string[] = [];
  beforeAll(() =>
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      fetched.push(String(input));
      try {
        return new Response(new Uint8Array(readFileSync(new URL(String(input)))));
      } catch {
        return new Response('', { status: 404 });
      }
    }),
  );
  afterAll(() => vi.unstubAllGlobals());

  it('names the systems, the families, and the branches of the manifest, and fetches no blob before a branch is loaded', async () => {
    const made = await Catalog.open(root.href);
    expect(made.release.name).toBe('2026.12');
    expect(made.systems.map((s: { id: string; name: string }) => [s.id, s.name])).toEqual([['earth-moon', 'Earth-Moon']]);
    expect(made.families.map((f: { name: string }) => f.name)).toContain('Halo');
    expect(made.records.get('earth-moon/halo/L1/S')).toMatchObject({ family: 'halo', libr: 1, branch: 'S', mirror_of: 'earth-moon/halo/L1/N' });
    expect(() => made.branch('earth-moon/halo/L1/N')).toThrow(/not loaded/);
    expect(fetched.filter((url) => url.includes('/blob/'))).toEqual([]);
  });

  it('loads a branch with its Jacobi constants and the counts of its sources, and links each member to its object', async () => {
    const made = await Catalog.open(root.href);
    await made.load('earth-moon/halo/L1/S');
    const slot = new Slot(made, { system: 'earth-moon', family: 'halo', libr: 1, branch: 'S' });
    const columns = await catalogClient.members('earth-moon/halo/L1/S', { catalog: root.href, drawn: true });
    expect(slot.branch.count).toBe(columns.count);
    expect(slot.branch.jacobi).toBe(columns.jacobi);
    expect(slot.record.jpl + slot.record.added).toBe(columns.count);
    const address = made.address(slot.record.key, slot.member)!;
    expect(address).toMatch(/^[0-9a-z]{32}@2026\.12\/earth-moon\/halo\/L1\/S$/);
    const object = await catalogClient.get(address, { catalog: root.href });
    expect(identifier(object)).toBe(address.slice(0, 32));
    expect(object.recipe.state).toEqual(slot.branch.member(slot.member).state);
  });

  it('puts the libration points where the catalog of JPL puts them', () => {
    for (const system of fixture.systems) {
      librationPoints(system.mass_ratio).forEach((point: number[], k: number) =>
        point.forEach((v, j) => expect(Math.abs(v - system.L[k]![j]!), `L${k + 1}`).toBeLessThan(1e-9)),
      );
    }
  });
});
