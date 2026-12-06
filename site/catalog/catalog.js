
export const PARAMETERS = ['jacobi', 'period', 'stability'];

export const STATE = ['x', 'y', 'z', 'vx', 'vy', 'vz'];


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

export const FAMILIES = [
  ['lyapunov', 'Lyapunov', true],
  ['halo', 'Halo', false],
  ['vertical', 'Vertical', false],
  ['axial', 'Axial', false],
  ['longp', 'Long period', true],
  ['short', 'Short period', true],
  ['butterfly', 'Butterfly', false],
  ['dragonfly', 'Dragonfly', false],
  ['dro', 'Distant retrograde', true],
  ['dpo', 'Distant prograde', true],
  ['lpo', 'Low prograde', true],
  ['resonant', 'Resonant', true],
].map(([id, name, planar]) => ({ id, name, planar }));

const RADII = {
  'sun-earth': [695700, 6378],
  'sun-mars': [695700, 3389.5],
  'earth-moon': [6378.1366, 1737.1],
  'mars-phobos': [3396.19, 11.267],
  'jupiter-europa': [71492, 1560.8],
  'saturn-enceladus': [60268, 252.1],
  'saturn-titan': [60268, 2574.7],
};

export function librationPoints(mu) {
  const collinear = (x) => {
    for (let k = 0; k < 50; k++) {
      const r1 = Math.abs(x + mu);
      const r2 = Math.abs(x - 1 + mu);
      const f = x - ((1 - mu) * (x + mu)) / r1 ** 3 - (mu * (x - 1 + mu)) / r2 ** 3;
      const step = f / (1 + (2 * (1 - mu)) / r1 ** 3 + (2 * mu) / r2 ** 3);
      x -= step;
      if (Math.abs(step) < 1e-15) break;
    }
    return [x, 0, 0];
  };
  const hill = Math.cbrt(mu / 3);
  return [collinear(1 - mu - hill), collinear(1 - mu + hill), collinear(-1 - (5 * mu) / 12), [0.5 - mu, Math.sqrt(3) / 2, 0], [0.5 - mu, -Math.sqrt(3) / 2, 0]];
}

const BRANCH_NAMES = { N: 'Northern', S: 'Southern', E: 'Eastern', W: 'Western' };

export function branchName(id) {
  if (id === null) return '';
  return BRANCH_NAMES[id] ?? (/^\d\d$/.test(id) ? `${id[0]}:${id[1]}` : id);
}

export function onDrawn(record, row) {
  const n = row.length;
  const below = (value) => {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (row[mid] < value) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const pieces = [...new Set(record.pieces.map(below))].filter((i) => i > 0 && i < n);
  const bounds = [0, ...record.pieces, Infinity];
  const bifurcations = record.bifurcations.flatMap((b) => {
    const piece = bounds.findLastIndex((start) => start <= b.at);
    const [first, end] = [below(bounds[piece]), below(bounds[piece + 1])];
    if (first === end) return [];
    const k = below(b.at);
    if (k <= first) return [{ ...b, at: first }];
    if (k >= end) return [{ ...b, at: end - 1 }];
    if (row[k] === b.at) return [{ ...b, at: k }];
    return [{ ...b, at: k - 1 + (b.at - row[k - 1]) / (row[k] - row[k - 1]) }];
  });
  return { pieces, bifurcations };
}

export class Branch {
  constructor(record, system, state, period, stability, source, jacobi, row) {
    this.record = record;
    this.key = record.key;
    this.system = system;
    this.mu = system.mass_ratio;
    this.count = period.length;
    this.state = state;
    this.period = period;
    this.stability = stability;
    this.source = source;
    this.jacobi = jacobi ?? Float64Array.from({ length: this.count }, (_, i) => tycho.jacobi(state, this.mu, 6 * i));
    Object.assign(this, onDrawn(record, row ?? Uint32Array.from({ length: this.count }, (_, i) => i)));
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
    return tycho.propagate(this.state.subarray(6 * i, 6 * i + 6), this.mu, this.period[i], options);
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

async function bytesOf(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} could not be fetched: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

export class Catalog {
  constructor(container, release) {
    const meta = container.header.meta.catalog;
    this.release = release;
    this.meta = meta;
    this.systems = meta.systems;
    this.families = meta.families;
    this.records = new Map();
    for (const raw of meta.branches) {
      const [system, family, ...rest] = raw.key.split('/');
      const point = rest.find((part) => /^L\d$/.test(part));
      const other = rest.find((part) => !/^L\d$/.test(part));
      const record = { system, family, libr: point === undefined ? null : Number(point[1]), branch: other ?? null, mirror_of: null, negated: [], ...raw };
      record.libr ??= null;
      record.branch = record.branch === null || record.branch === undefined ? null : String(record.branch);
      this.records.set(record.key, record);
    }
    for (const record of this.records.values()) {
      if (record.mirror_of === null) continue;
      const { key, system, family, libr, branch, mirror_of, negated, ...rest } = record;
      Object.assign(record, this.records.get(mirror_of), rest, { key, system, family, libr, branch, mirror_of, negated });
    }
    this.loaded = new Map();
    this.maps = new Map();
    this.fetching = new Map();
  }

  static async open(catalog, release) {
    const manifest = await tycho.manifest({ catalog, release });
    const systems = manifest.systems.map(({ name, identifier, mass_ratio, system }) => {
      const [radius_primary, radius_secondary] = RADII[name] ?? [0, 0];
      const { primary, secondary, length_km: lunit, time_s: tunit } = system;
      const L = librationPoints(mass_ratio);
      return {
        id: name,
        name: `${primary}-${secondary}`,
        primary,
        secondary,
        mass_ratio,
        lunit,
        tunit,
        radius_primary,
        radius_secondary,
        L,
        identifier,
        system,
      };
    });
    const present = new Set(manifest.branches.map((b) => b.path.split('/')[1]));
    const known = new Set(FAMILIES.map((f) => f.id));
    const families = [
      ...FAMILIES.filter((f) => present.has(f.id)),
      ...[...present].filter((id) => !known.has(id)).map((id) => ({ id, name: id, planar: false })),
    ];
    const branches = manifest.branches.map(({ path, identifier, count, drawn, mirror, period, jacobi, stability, bifurcations, pieces, ends }) => ({
      key: path,
      identifier,
      count: drawn.count,
      released: count,
      limits: { period, jacobi, stability },
      mirror_of: mirror?.of ?? null,
      negated: (mirror?.negate ?? []).map((i) => STATE[i]),
      bifurcations,
      pieces,
      ends,
    }));
    const { title, address, retrieved, credit } = manifest.source;
    const meta = { title, address, retrieved, credit, systems, families, branches, bodies: manifest.bodies };
    return new Catalog({ header: { meta: { catalog: meta } } }, { name: manifest.release, catalog, sources: manifest.sources });
  }

  drawnWith(key) {
    return [key, ...(this.records.get(key)?.bifurcations ?? []).flatMap((b) => b.into)];
  }

  textures(systemId) {
    const { primary, secondary } = this.system(systemId);
    return [primary, secondary].flatMap((name) => {
      const { texture, rings } = this.meta.bodies[name];
      return rings ? [texture, rings.texture] : [texture];
    });
  }

  ready(key) {
    const textures = this.records.has(key) ? this.textures(this.records.get(key).system) : [];
    return this.drawnWith(key).every((k) => this.loaded.has(k)) && textures.every((t) => this.maps.has(t));
  }

  async load(key) {
    const textures = this.records.has(key) ? this.textures(this.records.get(key).system) : [];
    await Promise.all([...this.drawnWith(key).map((k) => this.loadOne(k)), ...textures.map((t) => this.loadMap(t))]);
  }

  loadMap(texture) {
    if (!this.fetching.has(texture)) {
      const fetched = bytesOf(new URL(`map/${texture}.webp`, this.release.catalog)).then((bytes) => void this.maps.set(texture, bytes));
      this.fetching.set(
        texture,
        fetched.catch((error) => (this.fetching.delete(texture), Promise.reject(error))),
      );
    }
    return this.fetching.get(texture);
  }

  async loadOne(key) {
    if (this.loaded.has(key)) return;
    const record = this.records.get(key);
    if (record === undefined) throw new Error(`the catalog does not have a branch ${key}`);
    const m = await tycho.members(key, { catalog: this.release.catalog, release: this.release.name, drawn: true });
    let added = 0;
    for (const code of m.source) if (m.sources[code] !== 'JPL') added++;
    record.jpl = m.count - added;
    record.added = added;
    this.loaded.set(key, new Branch(record, this.system(record.system), m.state, m.period, m.stability, m.source, m.jacobi, m.row));
  }

  find(want) {
    let candidates = [...this.records.values()];
    for (const key of ['system', 'family', 'libr', 'branch']) {
      const matching = candidates.filter((r) => r[key] === want[key]);
      if (matching.length > 0) candidates = matching;
      else if (key === 'system') throw new Error(`the catalog does not have a system ${want.system}`);
    }
    return candidates[0];
  }

  object(key, i) {
    const branch = this.branch(key);
    const system = this.system(branch.record.system);
    return {
      kind: 'periodic-orbit',
      recipe: { model: 'cr3bp/1', mass_ratio: system.mass_ratio, state: Array.from(branch.state.subarray(6 * i, 6 * i + 6)), period: branch.period[i] },
      parameters: { jacobi: branch.jacobi[i], stability: branch.stability[i] },
      source: { name: this.release.sources[branch.source[i]] },
      system: { ...system.system },
    };
  }

  address(key, i) {
    return `${tycho.identifier(this.object(key, i))}@${this.release.name}/${key}`;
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
    const branch = this.loaded.get(key);
    if (branch !== undefined) return branch;
    if (!this.records.has(key)) throw new Error(`the catalog does not have a branch ${key}`);
    throw new Error(`the branch ${key} is not loaded yet`);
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
    const record = this.catalog.find({ ...(this.record ?? {}), ...wish });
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
