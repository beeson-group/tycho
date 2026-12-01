// The catalog of periodic orbits of the circular restricted three-body problem (CR3BP) as one module: the members of every family
// branch, the equations of motion, the integrator, the choice of a family and a member per slot, the units, and the CSV text. The
// DOM is not used here and nothing is imported, so that another page can import the module. Its interface is described in README.md,
// next to this file.
//
// Every state is x, y, z, vx, vy, vz in the nondimensional rotating frame, with the primary at -mu and the secondary at 1 - mu on the
// x axis, where mu is the mass ratio. The frame turns by 1 rad in one nondimensional time unit.

/** The relative and the absolute tolerance of `propagate`, chosen from the measurements in README.md. */
export const TOLERANCE = 1e-12;

/** The three parameters of a member that can be filtered by a range. */
export const PARAMETERS = ["jacobi", "period", "stability"];

/**
 * Writes the time derivative of the state `y` into `out`, by the equations of motion of the CR3BP.
 *
 * @param {ArrayLike<number>} y the state, read from index `at` on
 * @param {number} mu the mass ratio
 * @param {Float64Array} out the six derivatives
 * @param {number} [at] the index of x in `y`, 0 by default
 */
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

/**
 * The Jacobi constant of a state in JPL's convention, x^2 + y^2 + 2 (1 - mu) / rho1 + 2 mu / rho2 - v^2, where rho1 and rho2 are the
 * distances to the primary and to the secondary and v is the speed in the rotating frame.
 *
 * @param {ArrayLike<number>} y the state, read from index `at` on
 * @param {number} mu the mass ratio
 * @param {number} [at] the index of x in `y`, 0 by default
 * @returns {number}
 */
export function jacobi(y, mu, at = 0) {
  const x = y[at];
  const py = y[at + 1];
  const z = y[at + 2];
  const s = py * py + z * z;
  const rho1 = Math.sqrt((x + mu) * (x + mu) + s);
  const rho2 = Math.sqrt((x - 1 + mu) * (x - 1 + mu) + s);
  const v2 =
    y[at + 3] * y[at + 3] + y[at + 4] * y[at + 4] + y[at + 5] * y[at + 5];
  return x * x + py * py + (2 * (1 - mu)) / rho1 + (2 * mu) / rho2 - v2;
}

// the coefficients of the 5(4) pair of [Dormand and Prince 1980](https://doi.org/10.1016/0771-050X(80)90013-3). E is the difference
// between the weights of order 5 and of order 4, and D are the weights of the dense output of the code DOPRI5 of Hairer, Norsett,
// and Wanner
const A = [
  [1 / 5],
  [3 / 40, 9 / 40],
  [44 / 45, -56 / 15, 32 / 9],
  [19372 / 6561, -25360 / 2187, 64448 / 6561, -212 / 729],
  [9017 / 3168, -355 / 33, 46732 / 5247, 49 / 176, -5103 / 18656],
  [35 / 384, 0, 500 / 1113, 125 / 192, -2187 / 6784, 11 / 84],
];
const E = [
  71 / 57600,
  0,
  -71 / 16695,
  71 / 1920,
  -17253 / 339200,
  22 / 525,
  -1 / 40,
];
const D = [
  -12715105075 / 11282082432,
  0,
  87487479700 / 32700410799,
  -10690763975 / 1880347072,
  701980252875 / 199316789632,
  -1453857185 / 822651844,
  69997945 / 29380423,
];

/**
 * Propagates a state of the CR3BP over `duration` with the 5(4) pair of Dormand and Prince, in adaptive steps.
 *
 * Sampling: the number of samples is the number of accepted steps plus one, raised to `minSamples` and capped at `maxSamples`. With
 * the number of steps plus one, the samples are the initial state and the ends of the steps, which lie close together where the motion
 * is fast. With another number `n`, sample `j` lies at the step position `j * steps / (n - 1)`, whose whole part is a step and whose
 * fraction is the place inside this step. Such a sample is computed by the dense output of the pair, which is of order 4. The last
 * sample is always the state at the end of the last step.
 *
 * @param {ArrayLike<number>} state the initial state
 * @param {number} mu the mass ratio
 * @param {number} duration the time to propagate over, nondimensional and positive
 * @param {{rtol?: number, atol?: number, maxSamples?: number, minSamples?: number}} [options] the tolerances, `TOLERANCE` by default,
 *   and the bounds on the number of samples, which is not bounded by default. `maxSamples` takes precedence, and is at least 2
 * @returns {{time: Float64Array, states: Float64Array, steps: number, rejected: number}} the time of every sample from 0 to
 *   `duration`, the states as rows of six, and the numbers of accepted and of rejected steps
 * @throws {Error} when the step falls below the resolution of the time, as it does for a state at a body
 */
export function propagate(state, mu, duration, options = {}) {
  const rtol = options.rtol ?? TOLERANCE;
  const atol = options.atol ?? TOLERANCE;
  const y = Float64Array.from({ length: 6 }, (_, i) => state[i]);
  const k = Array.from({ length: 7 }, () => new Float64Array(6));
  const stage = new Float64Array(6);
  const next = new Float64Array(6);
  // per accepted step, the start time, the step, and the five rows of six coefficients of the dense output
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
      if (!(h > 1e-14 * Math.max(1, t)))
        throw new Error(`the step of the integrator fell to ${h} at time ${t}`);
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
    // the step-size controller of DOPRI5, which is stabilized by the error of the step before
    const grow =
      1 /
      Math.max(0.1, Math.min(5, error ** 0.17 / previousError ** 0.04 / 0.9));
    h *= afterReject ? Math.min(1, grow) : grow;
    previousError = Math.max(error, 1e-4);
    afterReject = false;
  }

  const { maxSamples = Infinity, minSamples = 0 } = options;
  const n = Math.max(
    2,
    Math.min(
      Math.max(steps + 1, Math.floor(minSamples)),
      Math.floor(maxSamples),
    ),
  );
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
      states[6 * j + i] =
        dense[c] +
        theta *
          (dense[c + 6] +
            theta1 *
              (dense[c + 12] +
                theta * (dense[c + 18] + theta1 * dense[c + 24])));
    }
  }
  time[n - 1] = duration;
  states.set(y, 6 * (n - 1));
  return { time, states, steps, rejected };
}

/** The first step of `propagate`, by the rule of Hairer, Norsett, and Wanner for a method of order 5. */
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
  for (let i = 0; i < 6; i++)
    d2 += ((f1[i] - f0[i]) / (atol + rtol * Math.abs(y[i]))) ** 2;
  d2 = Math.sqrt(d2) / h;
  const largest = Math.max(Math.sqrt(d1), d2);
  const h1 =
    largest <= 1e-15 ? Math.max(1e-6, h * 1e-3) : (0.01 / largest) ** 0.2;
  return Math.min(100 * h, h1, duration);
}

/**
 * The indices of `count` members spread evenly over `n` members, with the first and the last member among them. Every member is
 * returned when `count` is at least `n`.
 *
 * @param {number} n the number of members
 * @param {number} count the number of members to pick
 * @returns {Int32Array} the indices in increasing order, each once
 */
export function spread(n, count) {
  if (n <= 0 || count <= 0) return new Int32Array(0);
  if (count >= n) return Int32Array.from({ length: n }, (_, i) => i);
  if (count === 1) return Int32Array.of((n - 1) >> 1);
  return Int32Array.from({ length: count }, (_, i) =>
    Math.round((i * (n - 1)) / (count - 1)),
  );
}

/**
 * The factors from nondimensional values to the units shown, and the names of these units. The units are km, km/s, and days when
 * `dimensional` is true, and otherwise the nondimensional length unit DU, DU/TU, and the nondimensional time unit TU.
 *
 * @param {{lunit: number, tunit: number}} system a system of the catalog, with its length unit in km and its time unit in s
 * @param {boolean} dimensional
 */
export function units(system, dimensional) {
  if (!dimensional)
    return {
      dimensional,
      length: 1,
      velocity: 1,
      time: 1,
      lengthUnit: "DU",
      velocityUnit: "DU/TU",
      timeUnit: "TU",
    };
  return {
    dimensional,
    length: system.lunit,
    velocity: system.lunit / system.tunit,
    time: system.tunit / 86400,
    lengthUnit: "km",
    velocityUnit: "km/s",
    timeUnit: "d",
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Closed curves in the xy plane, with which a sketch is compared with the members of a planar family. A curve is a flat array of the
// x and the y of its points, and its last point is joined to its first.

/** The options of `propagate` for the orbits of the coarse pass of `Branch.nearest`, and for the orbits of `Branch.distance`. */
const COARSE = { rtol: 1e-6, atol: 1e-6, maxSamples: 48, minSamples: 32 };
const FINE = { rtol: 1e-9, atol: 1e-9, maxSamples: 1024, minSamples: 512 };

/**
 * The closed uniform cubic B-spline of the given control points, as a curve. A closed sketch of the board of a `<tycho-viewer>` is
 * this spline of its `controlPoints`, in the plane of the panel.
 *
 * @param {ArrayLike<number>} controlPoints the control points, `dimension` values per point, of which the first two are read
 * @param {number} [dimension] the number of values per control point
 * @param {number} [perSpan] the number of points of the curve per control point
 * @returns {Float64Array} the curve
 */
export function splineCurve(controlPoints, dimension = 3, perSpan = 8) {
  const n = Math.floor(controlPoints.length / dimension);
  const curve = new Float64Array(2 * n * perSpan);
  for (let k = 0; k < perSpan; k++) {
    const u = k / perSpan;
    const basis = [
      (1 - u) ** 3 / 6,
      (3 * u ** 3 - 6 * u ** 2 + 4) / 6,
      (-3 * u ** 3 + 3 * u ** 2 + 3 * u + 1) / 6,
      u ** 3 / 6,
    ];
    for (let j = 0; j < n; j++) {
      for (let c = 0; c < 2; c++) {
        let value = 0;
        for (let i = 0; i < 4; i++)
          value += basis[i] * controlPoints[((j + i) % n) * dimension + c];
        curve[2 * (j * perSpan + k) + c] = value;
      }
    }
  }
  return curve;
}

/**
 * One period of an orbit repeated over a longer time `span`, so that two orbits of different periods are shown over the same time.
 * The last sample lies at `span`. The result never has more than `most` samples. Each repeated revolution keeps the same samples of
 * the period, at least 128 of them or all when the period has fewer. When `span` holds more revolutions than this allows, only the
 * first ones are repeated, and the orbit then rests at its initial state until `span`.
 *
 * @param {{time: Float64Array, states: Float64Array}} orbit a result of `propagate` over one period
 * @param {number} span the time to fill, at least the period
 * @param {number} [most] the largest number of samples, 8192 by default
 * @returns {{time: Float64Array, states: Float64Array, revolutions: number, rests: boolean}} the samples, the number of revolutions
 *   that they follow, with a last one that `span` cuts short, and whether the orbit rests after them
 */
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
  rows.forEach((r, k) =>
    states.set(orbit.states.subarray(6 * r, 6 * r + 6), 6 * k),
  );
  // the last sample lies between two samples of the period, or at its end
  let j = rest > 0 ? 0 : last - 1;
  while (rest > 0 && j < last - 1 && orbit.time[j + 1] < rest) j++;
  const w =
    rest > 0 ? (rest - orbit.time[j]) / (orbit.time[j + 1] - orbit.time[j]) : 1;
  const from = rests ? 0 : j;
  const to = rests ? 0 : j + 1;
  for (let c = 0; c < 6; c++)
    states[6 * (n - 1) + c] =
      (1 - w) * orbit.states[6 * from + c] + w * orbit.states[6 * to + c];
  return { time, states, revolutions, rests };
}

/**
 * The samples of a propagated periodic orbit in the xy plane, as a curve. The last sample is left out, since it is the first again.
 *
 * @param {{time: Float64Array, states: Float64Array}} orbit a result of `propagate` over one period
 * @returns {Float64Array} the curve
 */
export function orbitCurve(orbit) {
  const n = orbit.time.length - 1;
  const curve = new Float64Array(2 * n);
  for (let r = 0; r < n; r++) {
    curve[2 * r] = orbit.states[6 * r];
    curve[2 * r + 1] = orbit.states[6 * r + 1];
  }
  return curve;
}

/**
 * A closed curve sampled again at `count` points at equal steps of its length, from its first point on.
 *
 * @param {ArrayLike<number>} curve a closed curve
 * @param {number} count the number of points
 * @returns {Float64Array} the curve of `count` points
 */
export function resample(curve, count) {
  const n = curve.length >> 1;
  const along = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    along[i + 1] =
      along[i] +
      Math.hypot(
        curve[2 * j] - curve[2 * i],
        curve[2 * j + 1] - curve[2 * i + 1],
      );
  }
  const out = new Float64Array(2 * count);
  let i = 0;
  for (let k = 0; k < count; k++) {
    const s = (k * along[n]) / count;
    while (i < n - 1 && along[i + 1] <= s) i++;
    const j = (i + 1) % n;
    const t =
      along[i + 1] > along[i] ? (s - along[i]) / (along[i + 1] - along[i]) : 0;
    out[2 * k] = curve[2 * i] + t * (curve[2 * j] - curve[2 * i]);
    out[2 * k + 1] =
      curve[2 * i + 1] + t * (curve[2 * j + 1] - curve[2 * i + 1]);
  }
  return out;
}

/** The mean and the largest distance of the points of the closed curve `a` from the polyline of the closed curve `b`. */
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
      const t =
        length2 > 0
          ? Math.min(
              Math.max(((a[i] - x0) * dx + (a[i + 1] - y0) * dy) / length2, 0),
              1,
            )
          : 0;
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

/**
 * The distance of two closed curves. The mean distance is the average of two means, from each point of one curve to the polyline of
 * the other. The largest distance is the larger of the two largest such distances. Both are measured at the points of the curves only.
 * The largest distance is therefore near the Hausdorff distance of the curves only when both have many points, as the curves of
 * `resample` and `orbitCurve` have. The distance depends neither on the direction nor on the first point of a curve. The mean is
 * weighted by the points, and a sketch is therefore sampled with `resample` first.
 *
 * @param {ArrayLike<number>} a a closed curve
 * @param {ArrayLike<number>} b a closed curve
 * @returns {{mean: number, largest: number}} the distances, in the unit of the curves
 */
export function curveDistance(a, b) {
  const [meanA, largestA] = fromPoints(a, b);
  const [meanB, largestB] = fromPoints(b, a);
  return { mean: (meanA + meanB) / 2, largest: Math.max(largestA, largestB) };
}

const BRANCH_NAMES = {
  N: "Northern",
  S: "Southern",
  E: "Eastern",
  W: "Western",
};

/** The name shown for a branch id: Northern, Southern, Eastern, or Western, and p:q for the two digits of a resonance. */
export function branchName(id) {
  if (id === null) return "";
  return BRANCH_NAMES[id] ?? (/^\d\d$/.test(id) ? `${id[0]}:${id[1]}` : id);
}

/**
 * The members of one family branch, in the order of continuation along the family. The states are the rows of six of `state`, and
 * `period`, `jacobi`, `stability`, and `source` are arrays of one value per member. A `source` of 0 is JPL, and 1 is DyLAN.
 */
export class Branch {
  constructor(record, system, state, period, stability, source) {
    /** The entry of the branch in the meta, with `family`, `libr`, `branch`, `whole`, `limits`, `ends`, and `mirror_of`. */
    this.record = record;
    this.key = record.key;
    /** The system of the branch, an entry of `Catalog.systems`. */
    this.system = system;
    this.mu = system.mass_ratio;
    this.count = period.length;
    this.state = state;
    this.period = period;
    this.stability = stability;
    this.source = source;
    this.jacobi = Float64Array.from({ length: this.count }, (_, i) =>
      jacobi(state, this.mu, 6 * i),
    );
  }

  /** One member as an object, with a copy of its state. */
  member(i) {
    return {
      index: i,
      state: Array.from(this.state.subarray(6 * i, 6 * i + 6)),
      period: this.period[i],
      jacobi: this.jacobi[i],
      stability: this.stability[i],
      source: this.source[i] === 1 ? "DyLAN" : "JPL",
    };
  }

  /** The value of a parameter of member `i`: `jacobi`, `period`, `stability`, `x`, or `member`, which is the index. */
  value(parameter, i) {
    if (parameter === "x") return this.state[6 * i];
    if (parameter === "member") return i;
    return this[parameter][i];
  }

  /** The smallest and the largest value of a parameter over the members. */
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

  /**
   * The indices of the members whose period, Jacobi constant, and stability index lie in the given ranges, bounds included.
   *
   * @param {{period?: number[], jacobi?: number[], stability?: number[]}} [ranges] a range `[low, high]` per parameter, in
   *   nondimensional units. The members are not filtered by a parameter without a range, or by a bound that is not a finite number
   * @returns {Int32Array} the indices in the order of the family
   */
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

  /**
   * Member `i` propagated over one period and sampled as `propagate` describes. The xy curve of the member is the columns 0 and 1
   * of the returned states.
   *
   * @param {number} i the index of the member
   * @param {object} [options] the options of `propagate`
   */
  orbit(i, options) {
    return propagate(
      this.state.subarray(6 * i, 6 * i + 6),
      this.mu,
      this.period[i],
      options,
    );
  }

  /**
   * The distance of the xy curve of member `i` from a closed curve, as `curveDistance` measures it.
   *
   * @param {number} i the index of the member
   * @param {ArrayLike<number>} curve a closed curve, best with points at equal steps of its length, as `resample` returns them
   * @param {object} [options] the options of `propagate` for the orbit of the member
   * @returns {{mean: number, largest: number}}
   */
  distance(i, curve, options = FINE) {
    return curveDistance(curve, orbitCurve(this.orbit(i, options)));
  }

  /**
   * The member whose xy curve is nearest to a closed curve, which is the member with the smallest mean distance of `curveDistance`.
   * Every member of the branch is compared with the curve in a coarse pass, with few samples of the orbit and of the curve. The
   * `refine` best members of this pass are then compared as `distance` does, and so are the neighbors of the best of them along the
   * family, for as long as a neighbor is nearer. A member that passes through a body cannot be propagated, and its distances are
   * infinite. The distances of the returned member are infinite when no member of the branch can be propagated.
   *
   * @param {ArrayLike<number>} curve a closed curve, as for `distance`
   * @param {{refine?: number}} [options] the number of members that are kept from the coarse pass, 8 by default
   * @returns {{index: number, mean: number, largest: number}} the member and its distance
   */
  nearest(curve, options) {
    const search = this.search(curve, options);
    let step = search.next();
    while (!step.done) step = search.next();
    return step.value;
  }

  /**
   * The search of `nearest` as a generator, for a caller that spreads the search over several frames. The generator yields after
   * each comparison of a member with the curve, with the number of comparisons so far, and it returns what `nearest` returns.
   *
   * @param {ArrayLike<number>} curve a closed curve, as for `distance`
   * @param {{refine?: number}} [options] the options of `nearest`
   * @returns {Generator<number, {index: number, mean: number, largest: number}>}
   */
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
    const ranked = Array.from(coarse.keys()).sort(
      (a, b) => coarse[a] - coarse[b],
    );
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

  /**
   * The initial conditions of the given members as CSV text, one member per row under a header row. Members are numbered from 1.
   *
   * @param {ArrayLike<number>} indices the indices of the members
   * @param {ReturnType<typeof units>} unit the units of the lengths, the velocities, and the period
   */
  csv(indices, unit) {
    const { lengthUnit: l, velocityUnit: v, timeUnit: t } = unit;
    const rows = [
      `member,x0 (${l}),y0 (${l}),z0 (${l}),vx0 (${v}),vy0 (${v}),vz0 (${v}),C (DU2/TU2),T (${t}),stability,source`,
    ];
    for (const i of indices) {
      const m = this.member(i);
      const state = m.state.map(
        (value, j) => value * (j < 3 ? unit.length : unit.velocity),
      );
      rows.push(
        [
          i + 1,
          ...state,
          m.jacobi,
          m.period * unit.time,
          m.stability,
          m.source,
        ].join(","),
      );
    }
    return rows.join("\n") + "\n";
  }
}

/**
 * The states of a propagated orbit as CSV text, one sample per row under a header row.
 *
 * @param {{time: Float64Array, states: Float64Array}} orbit a result of `propagate`
 * @param {ReturnType<typeof units>} unit the units of the time, the lengths, and the velocities
 */
export function statesCsv(orbit, unit) {
  const { lengthUnit: l, velocityUnit: v, timeUnit: t } = unit;
  const rows = [
    `time (${t}),x (${l}),y (${l}),z (${l}),vx (${v}),vy (${v}),vz (${v})`,
  ];
  for (let r = 0; r < orbit.time.length; r++) {
    const row = [orbit.time[r] * unit.time];
    for (let j = 0; j < 6; j++)
      row.push(orbit.states[6 * r + j] * (j < 3 ? unit.length : unit.velocity));
    rows.push(row.join(","));
  }
  return rows.join("\n") + "\n";
}

/**
 * The catalog over a parsed TyCHO data container, i.e. over any object with `header.meta`, `has(name)`, and `array(name)`. The
 * systems, the families, and the family branches are listed in its meta `catalog`, and the members of every stored branch are read
 * from its arrays.
 */
export class Catalog {
  constructor(container) {
    const meta = container.header.meta.catalog;
    this.container = container;
    /** The meta of the catalog, with its title, its address, the date `retrieved`, and `added_by`. */
    this.meta = meta;
    this.systems = meta.systems;
    this.families = meta.families;
    /** The record of every branch by its key, i.e. its entry of the meta, completed for a mirror image from the mirrored branch. */
    this.records = new Map();
    for (const raw of meta.branches) {
      // a mirror image may be listed with the keys of its mirror alone. the rest is then read from its key and from the mirrored record
      const [system, family, ...rest] = raw.key.split("/");
      const point = rest.find((part) => /^L\d$/.test(part));
      const other = rest.find((part) => !/^L\d$/.test(part));
      const record = {
        system,
        family,
        libr: point === undefined ? null : Number(point[1]),
        branch: other ?? null,
        mirror_of: null,
        ...raw,
      };
      record.libr ??= null;
      record.branch =
        record.branch === null || record.branch === undefined
          ? null
          : String(record.branch);
      this.records.set(record.key, record);
    }
    for (const record of this.records.values()) {
      if (record.mirror_of === null) continue;
      const { key, system, family, libr, branch, mirror_of, mirror, ...rest } =
        record;
      Object.assign(record, this.records.get(mirror_of), rest, {
        key,
        system,
        family,
        libr,
        branch,
        mirror_of,
        mirror,
      });
    }
    this.loaded = new Map();
  }

  /** The system with this id. */
  system(id) {
    const system = this.systems.find((s) => s.id === id);
    if (system === undefined)
      throw new Error(`the catalog does not have a system ${id}`);
    return system;
  }

  /** The records of the branches of a system, in the order of the meta, and of one family alone when `familyId` is given. */
  branches(systemId, familyId) {
    return [...this.records.values()].filter(
      (r) =>
        r.system === systemId &&
        (familyId === undefined || r.family === familyId),
    );
  }

  /**
   * The branch with this key, e.g. `earth-moon/halo/L1/N`, with its members. A branch that is the mirror image of another one is
   * computed from it. With the mirror `z`, z and vz change sign. With the mirror `y`, y, vx, and vz change sign, which is the mirror
   * image in the xz plane with the time reversed.
   *
   * @returns {Branch}
   */
  branch(key) {
    let branch = this.loaded.get(key);
    if (branch !== undefined) return branch;
    const record = this.records.get(key);
    if (record === undefined)
      throw new Error(`the catalog does not have a branch ${key}`);
    const system = this.system(record.system);
    if (record.mirror_of === null) {
      const get = (name) => this.container.array(`${key}/${name}`).data;
      branch = new Branch(
        record,
        system,
        get("state"),
        get("period"),
        get("stability"),
        get("source"),
      );
    } else {
      const from = this.branch(record.mirror_of);
      const flipped = record.mirror === "z" ? [2, 5] : [1, 3, 5];
      const state = Float64Array.from(from.state);
      for (let i = 0; i < from.count; i++)
        for (const j of flipped) state[6 * i + j] = 0 - state[6 * i + j];
      branch = new Branch(
        record,
        system,
        state,
        from.period,
        from.stability,
        from.source,
      );
    }
    this.loaded.set(key, branch);
    return branch;
  }
}

/**
 * The choice of one slot: a system, a family, a libration point, a branch, the ranges by which its members are filtered, and one
 * member. A slot is always on a branch that exists. The menus of a page are filled from `choices()`, and `choose()` moves the slot
 * to the branch nearest to what a menu asks for.
 */
export class Slot {
  /**
   * @param {Catalog} catalog
   * @param {{system?: string, family?: string, libr?: number | null, branch?: string | null}} [wish] the branch to start on, which
   *   is the first branch of the first system by default
   */
  constructor(catalog, wish = {}) {
    this.catalog = catalog;
    this.record = null;
    /** The ranges by which the members are filtered, as `Branch.filter` takes them. */
    this.ranges = {};
    /** The indices of the members that the ranges leave, in the order of the family. */
    this.members = new Int32Array(0);
    /** The index of the selected member in the branch. */
    this.member = 0;
    this.choose({ system: catalog.systems[0].id, ...wish });
  }

  /** The members of the slot's branch. */
  get branch() {
    return this.catalog.branch(this.record.key);
  }

  /**
   * What the menus offer for the slot's choice: the families of its system, the libration points of its family, and the branches
   * at its libration point. The list of libration points or of branches is empty for a family without them.
   */
  choices() {
    const { system, family, libr } = this.record;
    const inSystem = this.catalog.branches(system);
    const inFamily = inSystem.filter((r) => r.family === family);
    const unique = (values) => [...new Set(values)].filter((v) => v !== null);
    return {
      families: this.catalog.families.filter((f) =>
        inSystem.some((r) => r.family === f.id),
      ),
      points: unique(inFamily.map((r) => r.libr)).sort(),
      branches: unique(
        inFamily.filter((r) => r.libr === libr).map((r) => r.branch),
      ),
    };
  }

  /**
   * Moves the slot to the branch that fits `wish` best. A key that `wish` leaves out keeps its value where a branch with this value
   * exists. When the branch changes, the ranges are cleared and the member in the middle of the family is selected.
   *
   * @param {{system?: string, family?: string, libr?: number | null, branch?: string | null}} wish
   */
  choose(wish) {
    const want = { ...(this.record ?? {}), ...wish };
    let candidates = [...this.catalog.records.values()];
    for (const key of ["system", "family", "libr", "branch"]) {
      const matching = candidates.filter((r) => r[key] === want[key]);
      if (matching.length > 0) candidates = matching;
      else if (key === "system")
        throw new Error(`the catalog does not have a system ${want.system}`);
    }
    const record = candidates[0];
    if (record === this.record) return;
    this.record = record;
    this.ranges = {};
    this.members = this.branch.filter();
    this.member = this.members[this.members.length >> 1];
  }

  /**
   * Filters the members by ranges, as `Branch.filter` describes, and moves the selection to the nearest member that is left. The
   * selection stays where it is when the ranges do not leave any member.
   */
  filter(ranges) {
    this.ranges = ranges;
    this.members = this.branch.filter(ranges);
    this.select(this.member);
  }

  /** Selects the member that is nearest to index `i` among the filtered members, and returns its index. */
  select(i) {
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

  /** The position of the selected member among the filtered members, which a slider shows. */
  get position() {
    return Math.max(0, this.members.indexOf(this.member));
  }

  /** The indices of `count` of the filtered members, spread evenly over them. */
  spread(count) {
    return spread(this.members.length, count).map((p) => this.members[p]);
  }
}
