
export const TOLERANCE = 1e-12;

export const PARAMETERS = ['jacobi', 'period', 'stability'];

export const STATE = ['x', 'y', 'z', 'vx', 'vy', 'vz'];

export const FLIPPED = { z: ['z', 'vz'], y: ['y', 'vx', 'vz'] };

export function derivative(y, mu, out, at = 0) {
  const x = y[at];
  const py = y[at + 1];
  const z = y[at + 2];
  const vx = y[at + 3];
  const vy = y[at + 4];
  const x1 = x + mu;
  const x2 = x - 1 + mu;
  const s = py * py + z * z;
  const rho1 = Math.sqrt(x1 * x1 + s);
  const rho2 = Math.sqrt(x2 * x2 + s);
  const g1 = (1 - mu) / (rho1 * rho1 * rho1);
  const g2 = mu / (rho2 * rho2 * rho2);
  out[0] = vx;
  out[1] = vy;
  out[2] = y[at + 5];
  out[3] = 2 * vy + x - g1 * x1 - g2 * x2;
  out[4] = -2 * vx + py - (g1 + g2) * py;
  out[5] = -(g1 + g2) * z;
}

export function jacobi(y, mu, at = 0) {
  const x = y[at];
  const py = y[at + 1];
  const z = y[at + 2];
  const s = py * py + z * z;
  const rho1 = Math.sqrt((x + mu) * (x + mu) + s);
  const rho2 = Math.sqrt((x - 1 + mu) * (x - 1 + mu) + s);
  const v2 = y[at + 3] * y[at + 3] + y[at + 4] * y[at + 4] + y[at + 5] * y[at + 5];
  return x * x + py * py + (2 * (1 - mu)) / rho1 + (2 * mu) / rho2 - v2;
}

const A = [
  [1 / 5],
  [3 / 40, 9 / 40],
  [44 / 45, -56 / 15, 32 / 9],
  [19372 / 6561, -25360 / 2187, 64448 / 6561, -212 / 729],
  [9017 / 3168, -355 / 33, 46732 / 5247, 49 / 176, -5103 / 18656],
  [35 / 384, 0, 500 / 1113, 125 / 192, -2187 / 6784, 11 / 84],
];
const E = [71 / 57600, 0, -71 / 16695, 71 / 1920, -17253 / 339200, 22 / 525, -1 / 40];
const D = [
  -12715105075 / 11282082432,
  0,
  87487479700 / 32700410799,
  -10690763975 / 1880347072,
  701980252875 / 199316789632,
  -1453857185 / 822651844,
  69997945 / 29380423,
];

export function propagate(state, mu, duration, options = {}) {
  const rtol = options.rtol ?? TOLERANCE;
  const atol = options.atol ?? TOLERANCE;
  const y = Float64Array.from({ length: 6 }, (_, i) => state[i]);
  const k = Array.from({ length: 7 }, () => new Float64Array(6));
  const stage = new Float64Array(6);
  const next = new Float64Array(6);
  let dense = new Float64Array(32 * 256);
  let steps = 0;
  let rejected = 0;

  derivative(y, mu, k[0]);
  let h = firstStep(y, k[0], mu, duration, rtol, atol, stage, k[1]);
  let t = 0;
  let previousError = 1e-4;
  let afterReject = false;
  while (t < duration) {
    const last = t + 1.01 * h >= duration;
    if (last) h = duration - t;
    for (let s = 1; s < 7; s++) {
      const a = A[s - 1];
      for (let i = 0; i < 6; i++) {
        let sum = 0;
        for (let j = 0; j < s; j++) sum += a[j] * k[j][i];
        stage[i] = y[i] + h * sum;
      }
      if (s === 6) next.set(stage);
      derivative(stage, mu, k[s]);
    }
    let sum = 0;
    for (let i = 0; i < 6; i++) {
      let e = 0;
      for (let j = 0; j < 7; j++) e += E[j] * k[j][i];
      const scale = atol + rtol * Math.max(Math.abs(y[i]), Math.abs(next[i]));
      sum += ((h * e) / scale) ** 2;
    }
    const error = Math.sqrt(sum / 6);
    if (!(error <= 1)) {
      h /= Number.isFinite(error) ? Math.min(5, error ** 0.17 / 0.9) : 5;
      rejected++;
      afterReject = true;
      if (!(h > 1e-14 * Math.max(1, t))) throw new Error(`the step of the integrator fell to ${h} at time ${t}`);
      continue;
    }
    if (32 * (steps + 1) > dense.length) {
      const grown = new Float64Array(2 * dense.length);
      grown.set(dense);
      dense = grown;
    }
    const at = 32 * steps;
    dense[at] = t;
    dense[at + 1] = h;
    for (let i = 0; i < 6; i++) {
      const difference = next[i] - y[i];
      const bspl = h * k[0][i] - difference;
      let d = 0;
      for (let j = 0; j < 7; j++) d += D[j] * k[j][i];
      dense[at + 2 + i] = y[i];
      dense[at + 8 + i] = difference;
      dense[at + 14 + i] = bspl;
      dense[at + 20 + i] = difference - h * k[6][i] - bspl;
      dense[at + 26 + i] = h * d;
    }
    steps++;
    t = last ? duration : t + h;
    y.set(next);
    k[0].set(k[6]);
    const grow = 1 / Math.max(0.1, Math.min(5, error ** 0.17 / previousError ** 0.04 / 0.9));
    h *= afterReject ? Math.min(1, grow) : grow;
    previousError = Math.max(error, 1e-4);
    afterReject = false;
  }

  const { maxSamples = Infinity, minSamples = 0 } = options;
  const n = Math.max(2, Math.min(Math.max(steps + 1, Math.floor(minSamples)), Math.floor(maxSamples)));
  const time = new Float64Array(n);
  const states = new Float64Array(6 * n);
  for (let j = 0; j < n - 1; j++) {
    const position = (j * steps) / (n - 1);
    const at = 32 * Math.floor(position);
    const theta = position - Math.floor(position);
    const theta1 = 1 - theta;
    time[j] = dense[at] + theta * dense[at + 1];
    for (let i = 0; i < 6; i++) {
      const c = at + 2 + i;
      states[6 * j + i] = dense[c] + theta * (dense[c + 6] + theta1 * (dense[c + 12] + theta * (dense[c + 18] + theta1 * dense[c + 24])));
    }
  }
  time[n - 1] = duration;
  states.set(y, 6 * (n - 1));
  return { time, states, steps, rejected };
}

function firstStep(y, f0, mu, duration, rtol, atol, y1, f1) {
  let d0 = 0;
  let d1 = 0;
  for (let i = 0; i < 6; i++) {
    const scale = atol + rtol * Math.abs(y[i]);
    d0 += (y[i] / scale) ** 2;
    d1 += (f0[i] / scale) ** 2;
  }
  let h = d0 < 1e-10 || d1 < 1e-10 ? 1e-6 : 0.01 * Math.sqrt(d0 / d1);
  h = Math.min(h, duration);
  for (let i = 0; i < 6; i++) y1[i] = y[i] + h * f0[i];
  derivative(y1, mu, f1);
  let d2 = 0;
  for (let i = 0; i < 6; i++) d2 += ((f1[i] - f0[i]) / (atol + rtol * Math.abs(y[i]))) ** 2;
  d2 = Math.sqrt(d2) / h;
  const largest = Math.max(Math.sqrt(d1), d2);
  const h1 = largest <= 1e-15 ? Math.max(1e-6, h * 1e-3) : (0.01 / largest) ** 0.2;
  return Math.min(100 * h, h1, duration);
}

export function spread(n, count) {
  if (n <= 0 || count <= 0) return new Int32Array(0);
  if (count >= n) return Int32Array.from({ length: n }, (_, i) => i);
  if (count === 1) return Int32Array.of((n - 1) >> 1);
  return Int32Array.from({ length: count }, (_, i) => Math.round((i * (n - 1)) / (count - 1)));
}

export function units(system, dimensional) {
  if (!dimensional) return { dimensional, length: 1, velocity: 1, time: 1, lengthUnit: 'DU', velocityUnit: 'DU/TU', timeUnit: 'TU' };
  return {
    dimensional,
    length: system.lunit,
    velocity: system.lunit / system.tunit,
    time: system.tunit / 86400,
    lengthUnit: 'km',
    velocityUnit: 'km/s',
    timeUnit: 'd',
  };
}

const COARSE = { rtol: 1e-6, atol: 1e-6, maxSamples: 48, minSamples: 32 };
const FINE = { rtol: 1e-9, atol: 1e-9, maxSamples: 1024, minSamples: 512 };

export function splineCurve(controlPoints, dimension = 3, perSpan = 8) {
  const n = Math.floor(controlPoints.length / dimension);
  const curve = new Float64Array(2 * n * perSpan);
  for (let k = 0; k < perSpan; k++) {
    const u = k / perSpan;
    const basis = [(1 - u) ** 3 / 6, (3 * u ** 3 - 6 * u ** 2 + 4) / 6, (-3 * u ** 3 + 3 * u ** 2 + 3 * u + 1) / 6, u ** 3 / 6];
    for (let j = 0; j < n; j++) {
      for (let c = 0; c < 2; c++) {
        let value = 0;
        for (let i = 0; i < 4; i++) value += basis[i] * controlPoints[((j + i) % n) * dimension + c];
        curve[2 * (j * perSpan + k) + c] = value;
      }
    }
  }
  return curve;
}

export function tile(orbit, span, most = 8192) {
  const last = orbit.time.length - 1;
  const period = orbit.time[last];
  let whole = Math.floor(span / period + 1e-9);
  let rest = span - whole * period;
  if (rest < 1e-9 * period) rest = 0;
  const limit = Math.max(1, Math.floor((most - 2) / Math.min(last, 128)));
  const rests = whole + (rest > 0 ? 1 : 0) > limit;
  if (rests) [whole, rest] = [limit, 0];
  const revolutions = whole + (rest > 0 ? 1 : 0);
  const per = Math.min(last, Math.floor((most - 2) / revolutions));
  const times = [];
  const rows = [];
  for (let k = 0; k <= whole; k++)
    for (let j = 0; j < per; j++) {
      const r = Math.floor((j * last) / per);
      if (k === whole && orbit.time[r] >= rest - 1e-9 * period) break;
      times.push(k * period + orbit.time[r]);
      rows.push(r);
    }
  if (rests) {
    times.push(whole * period);
    rows.push(0);
  }
  const n = rows.length + 1;
  const time = Float64Array.from([...times, span]);
  const states = new Float64Array(6 * n);
  rows.forEach((r, k) => states.set(orbit.states.subarray(6 * r, 6 * r + 6), 6 * k));
  let j = rest > 0 ? 0 : last - 1;
  while (rest > 0 && j < last - 1 && orbit.time[j + 1] < rest) j++;
  const w = rest > 0 ? (rest - orbit.time[j]) / (orbit.time[j + 1] - orbit.time[j]) : 1;
  const from = rests ? 0 : j;
  const to = rests ? 0 : j + 1;
  for (let c = 0; c < 6; c++) states[6 * (n - 1) + c] = (1 - w) * orbit.states[6 * from + c] + w * orbit.states[6 * to + c];
  return { time, states, revolutions, rests };
}

export function orbitCurve(orbit, dimension = 2) {
  const n = orbit.time.length - 1;
  const curve = new Float64Array(dimension * n);
  for (let r = 0; r < n; r++) for (let c = 0; c < dimension; c++) curve[dimension * r + c] = orbit.states[6 * r + c];
  return curve;
}

export function resample(curve, count) {
  const n = curve.length >> 1;
  const along = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    along[i + 1] = along[i] + Math.hypot(curve[2 * j] - curve[2 * i], curve[2 * j + 1] - curve[2 * i + 1]);
  }
  const out = new Float64Array(2 * count);
  let i = 0;
  for (let k = 0; k < count; k++) {
    const s = (k * along[n]) / count;
    while (i < n - 1 && along[i + 1] <= s) i++;
    const j = (i + 1) % n;
    const t = along[i + 1] > along[i] ? (s - along[i]) / (along[i + 1] - along[i]) : 0;
    out[2 * k] = curve[2 * i] + t * (curve[2 * j] - curve[2 * i]);
    out[2 * k + 1] = curve[2 * i + 1] + t * (curve[2 * j + 1] - curve[2 * i + 1]);
  }
  return out;
}

function fromPoints(a, b) {
  let sum = 0;
  let largest = 0;
  for (let i = 0; i < a.length; i += 2) {
    let nearest = Infinity;
    let x0 = b[b.length - 2];
    let y0 = b[b.length - 1];
    for (let j = 0; j < b.length; j += 2) {
      const dx = b[j] - x0;
      const dy = b[j + 1] - y0;
      const length2 = dx * dx + dy * dy;
      const t = length2 > 0 ? Math.min(Math.max(((a[i] - x0) * dx + (a[i + 1] - y0) * dy) / length2, 0), 1) : 0;
      const ex = a[i] - x0 - t * dx;
      const ey = a[i + 1] - y0 - t * dy;
      nearest = Math.min(nearest, ex * ex + ey * ey);
      x0 = b[j];
      y0 = b[j + 1];
    }
    sum += Math.sqrt(nearest);
    largest = Math.max(largest, Math.sqrt(nearest));
  }
  return [sum / (a.length >> 1), largest];
}

function fromPoints3(a, b) {
  let sum = 0;
  let largest = 0;
  for (let i = 0; i < a.length; i += 3) {
    let nearest = Infinity;
    let x0 = b[b.length - 3];
    let y0 = b[b.length - 2];
    let z0 = b[b.length - 1];
    for (let j = 0; j < b.length; j += 3) {
      const dx = b[j] - x0;
      const dy = b[j + 1] - y0;
      const dz = b[j + 2] - z0;
      const length2 = dx * dx + dy * dy + dz * dz;
      const t = length2 > 0 ? Math.min(Math.max(((a[i] - x0) * dx + (a[i + 1] - y0) * dy + (a[i + 2] - z0) * dz) / length2, 0), 1) : 0;
      const ex = a[i] - x0 - t * dx;
      const ey = a[i + 1] - y0 - t * dy;
      const ez = a[i + 2] - z0 - t * dz;
      nearest = Math.min(nearest, ex * ex + ey * ey + ez * ez);
      x0 = b[j];
      y0 = b[j + 1];
      z0 = b[j + 2];
    }
    sum += Math.sqrt(nearest);
    largest = Math.max(largest, Math.sqrt(nearest));
  }
  return [sum / (a.length / 3), largest];
}

export function curveDistance(a, b, dimension = 2) {
  const from = dimension === 3 ? fromPoints3 : fromPoints;
  const [meanA, largestA] = from(a, b);
  const [meanB, largestB] = from(b, a);
  return { mean: (meanA + meanB) / 2, largest: Math.max(largestA, largestB) };
}

const BRANCH_NAMES = { N: 'Northern', S: 'Southern', E: 'Eastern', W: 'Western' };

export function branchName(id) {
  if (id === null) return '';
  return BRANCH_NAMES[id] ?? (/^\d\d$/.test(id) ? `${id[0]}:${id[1]}` : id);
}

export class Branch {
  constructor(record, system, state, period, stability, source) {
    this.record = record;
    this.key = record.key;
    this.system = system;
    this.mu = system.mass_ratio;
    this.count = period.length;
    this.state = state;
    this.period = period;
    this.stability = stability;
    this.source = source;
    this.jacobi = Float64Array.from({ length: this.count }, (_, i) => jacobi(state, this.mu, 6 * i));
  }

  member(i) {
    return {
      index: i,
      state: Array.from(this.state.subarray(6 * i, 6 * i + 6)),
      period: this.period[i],
      jacobi: this.jacobi[i],
      stability: this.stability[i],
      source: this.source[i] === 1 ? 'DyLAN' : 'JPL',
    };
  }

  value(parameter, i) {
    const component = STATE.indexOf(parameter);
    if (component >= 0) return this.state[6 * i + component];
    if (parameter === 'member') return i;
    return this[parameter][i];
  }

  extent(parameter) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < this.count; i++) {
      const v = this.value(parameter, i);
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return [lo, hi];
  }

  filter(ranges = {}) {
    const kept = [];
    members: for (let i = 0; i < this.count; i++) {
      for (const parameter of PARAMETERS) {
        const range = ranges[parameter];
        if (range === undefined || range === null) continue;
        const v = this[parameter][i];
        if (Number.isFinite(range[0]) && v < range[0]) continue members;
        if (Number.isFinite(range[1]) && v > range[1]) continue members;
      }
      kept.push(i);
    }
    return Int32Array.from(kept);
  }

  orbit(i, options) {
    return propagate(this.state.subarray(6 * i, 6 * i + 6), this.mu, this.period[i], options);
  }

  distance(i, curve, options = FINE) {
    return curveDistance(curve, orbitCurve(this.orbit(i, options)));
  }

  nearest(curve, options) {
    const search = this.search(curve, options);
    let step = search.next();
    while (!step.done) step = search.next();
    return step.value;
  }

  *search(curve, options = {}) {
    const few = resample(curve, 48);
    const compare = (i, points, how) => {
      try {
        return this.distance(i, points, how);
      } catch {
        return { mean: Infinity, largest: Infinity };
      }
    };
    let compared = 0;
    const coarse = new Float64Array(this.count);
    for (let i = 0; i < this.count; i++) {
      coarse[i] = compare(i, few, COARSE).mean;
      yield ++compared;
    }
    const ranked = Array.from(coarse.keys()).sort((a, b) => coarse[a] - coarse[b]);
    const fine = new Map();
    const at = function* (i) {
      if (!fine.has(i)) {
        fine.set(i, compare(i, curve, FINE));
        yield ++compared;
      }
      return fine.get(i).mean;
    };
    let best = ranked[0];
    let least = yield* at(best);
    for (const i of ranked.slice(1, options.refine ?? 8)) {
      const mean = yield* at(i);
      if (mean < least) [best, least] = [i, mean];
    }
    for (const step of [-1, 1]) {
      for (let i = best + step; i >= 0 && i < this.count; i += step) {
        const mean = yield* at(i);
        if (!(mean < least)) break;
        [best, least] = [i, mean];
      }
    }
    return { index: best, ...fine.get(best) };
  }

  csv(indices, unit) {
    const { lengthUnit: l, velocityUnit: v, timeUnit: t } = unit;
    const rows = [`member,x0 [${l}],y0 [${l}],z0 [${l}],vx0 [${v}],vy0 [${v}],vz0 [${v}],C [DU2/TU2],T [${t}],stability,source`];
    for (const i of indices) {
      const m = this.member(i);
      const state = m.state.map((value, j) => value * (j < 3 ? unit.length : unit.velocity));
      rows.push([i + 1, ...state, m.jacobi, m.period * unit.time, m.stability, m.source].join(','));
    }
    return rows.join('\n') + '\n';
  }
}

export function statesCsv(orbit, unit) {
  const { lengthUnit: l, velocityUnit: v, timeUnit: t } = unit;
  const rows = [`time [${t}],x [${l}],y [${l}],z [${l}],vx [${v}],vy [${v}],vz [${v}]`];
  for (let r = 0; r < orbit.time.length; r++) {
    const row = [orbit.time[r] * unit.time];
    for (let j = 0; j < 6; j++) row.push(orbit.states[6 * r + j] * (j < 3 ? unit.length : unit.velocity));
    rows.push(row.join(','));
  }
  return rows.join('\n') + '\n';
}

export class Catalog {
  constructor(container) {
    const meta = container.header.meta.catalog;
    this.container = container;
    this.meta = meta;
    this.systems = meta.systems;
    this.families = meta.families;
    this.records = new Map();
    for (const raw of meta.branches) {
      const [system, family, ...rest] = raw.key.split('/');
      const point = rest.find((part) => /^L\d$/.test(part));
      const other = rest.find((part) => !/^L\d$/.test(part));
      const record = { system, family, libr: point === undefined ? null : Number(point[1]), branch: other ?? null, mirror_of: null, ...raw };
      record.libr ??= null;
      record.branch = record.branch === null || record.branch === undefined ? null : String(record.branch);
      this.records.set(record.key, record);
    }
    for (const record of this.records.values()) {
      if (record.mirror_of === null) continue;
      const { key, system, family, libr, branch, mirror_of, mirror, ...rest } = record;
      Object.assign(record, this.records.get(mirror_of), rest, { key, system, family, libr, branch, mirror_of, mirror });
    }
    this.loaded = new Map();
  }

  system(id) {
    const system = this.systems.find((s) => s.id === id);
    if (system === undefined) throw new Error(`the catalog does not have a system ${id}`);
    return system;
  }

  branches(systemId, familyId) {
    return [...this.records.values()].filter((r) => r.system === systemId && (familyId === undefined || r.family === familyId));
  }

  branch(key) {
    let branch = this.loaded.get(key);
    if (branch !== undefined) return branch;
    const record = this.records.get(key);
    if (record === undefined) throw new Error(`the catalog does not have a branch ${key}`);
    const system = this.system(record.system);
    if (record.mirror_of === null) {
      const get = (name) => this.container.array(`${key}/${name}`).data;
      branch = new Branch(record, system, get('state'), get('period'), get('stability'), get('source'));
    } else {
      const from = this.branch(record.mirror_of);
      const flipped = FLIPPED[record.mirror].map((name) => STATE.indexOf(name));
      const state = Float64Array.from(from.state);
      for (let i = 0; i < from.count; i++) for (const j of flipped) state[6 * i + j] = 0 - state[6 * i + j];
      branch = new Branch(record, system, state, from.period, from.stability, from.source);
    }
    this.loaded.set(key, branch);
    return branch;
  }
}

export class Slot {
  constructor(catalog, wish = {}) {
    this.catalog = catalog;
    this.record = null;
    this.ranges = {};
    this.members = new Int32Array(0);
    this.member = 0;
    this.choose({ system: catalog.systems[0].id, ...wish });
  }

  get branch() {
    return this.catalog.branch(this.record.key);
  }

  choices() {
    const { system, family, libr } = this.record;
    const inSystem = this.catalog.branches(system);
    const inFamily = inSystem.filter((r) => r.family === family);
    const unique = (values) => [...new Set(values)].filter((v) => v !== null);
    return {
      families: this.catalog.families.filter((f) => inSystem.some((r) => r.family === f.id)),
      points: unique(inFamily.map((r) => r.libr)).sort(),
      branches: unique(inFamily.filter((r) => r.libr === libr).map((r) => r.branch)),
    };
  }

  choose(wish) {
    const want = { ...(this.record ?? {}), ...wish };
    let candidates = [...this.catalog.records.values()];
    for (const key of ['system', 'family', 'libr', 'branch']) {
      const matching = candidates.filter((r) => r[key] === want[key]);
      if (matching.length > 0) candidates = matching;
      else if (key === 'system') throw new Error(`the catalog does not have a system ${want.system}`);
    }
    const record = candidates[0];
    if (record === this.record) return;
    this.record = record;
    this.ranges = {};
    this.members = this.branch.filter();
    this.member = this.members[this.members.length >> 1];
  }

  filter(ranges) {
    this.ranges = ranges;
    this.members = this.branch.filter(ranges);
    this.pick(this.member);
  }

  pick(i) {
    const members = this.members;
    if (members.length === 0) return this.member;
    let lo = 0;
    let hi = members.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (members[mid] < i) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && i - members[lo - 1] <= members[lo] - i) lo--;
    this.member = members[lo];
    return this.member;
  }

  get position() {
    return Math.max(0, this.members.indexOf(this.member));
  }

  spread(count) {
    return spread(this.members.length, count).map((p) => this.members[p]);
  }
}
