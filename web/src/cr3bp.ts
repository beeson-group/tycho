/** The relative and the absolute tolerance of {@link propagate} by default, with which an orbit is displayed. */
export const INTEGRATOR_TOLERANCE = 1e-12;

/** The relative and the absolute tolerance of {@link propagate} in {@link closure}, {@link monodromy}, and {@link distance}. */
export const CHECK_TOLERANCE = 1e-14;

/**
 * The largest {@link closure} of a periodic orbit of the catalog, relative to the Frobenius norm of its monodromy matrix. A periodic orbit
 * whose closure is larger is a candidate, as {@link isCandidate} tells.
 */
export const CLOSURE_TOLERANCE = 1e-10;

/**
 * The largest {@link closure} of a periodic orbit of the catalog, relative to its extent. The extent is the largest distance of the
 * positions of the samples of {@link propagate} at {@link CHECK_TOLERANCE} over one period from the initial position. A periodic orbit
 * whose closure is larger is a candidate, as {@link isCandidate} tells.
 */
export const EXTENT_TOLERANCE = 1e-2;

/** The largest {@link distance} of two periodic orbits that are the same orbit. */
export const SAME_ORBIT_TOLERANCE = 1e-9;

/** The options of {@link propagate}. */
export interface PropagateOptions {
  /** The relative tolerance of a step, {@link INTEGRATOR_TOLERANCE} by default. */
  rtol?: number;
  /** The absolute tolerance of a step, {@link INTEGRATOR_TOLERANCE} by default. */
  atol?: number;
  /** The largest number of samples. */
  maxSamples?: number;
  /** The smallest number of samples. */
  minSamples?: number;
}

/** A propagated state, as returned by {@link propagate}. */
export interface Propagation {
  /** The time of every sample, from 0 to the duration. */
  time: Float64Array;
  /** The state of every sample, six numbers per sample. */
  states: Float64Array;
  /** The number of accepted steps. */
  steps: number;
  /** The number of rejected steps. */
  rejected: number;
}

/** A periodic orbit of the CR3BP, written as the recipe of an object of the kind `periodic-orbit`, whose `model` is `cr3bp/1`. */
export interface PeriodicOrbit {
  readonly model?: string;
  readonly mass_ratio: number;
  readonly state: ArrayLike<number>;
  readonly period: number;
}

/** A periodic orbit given as a recipe, or as its initial state, its period, and its mass ratio. */
export type PeriodicOrbitLike = PeriodicOrbit | readonly [state: ArrayLike<number>, period: number, massRatio: number];

/** The state of a periodic orbit after one period, and its monodromy matrix, as returned by {@link monodromy}. */
export interface Monodromy {
  /** The state after one period. */
  state: Float64Array;
  /** The monodromy matrix, i.e. the state transition matrix over one period, by rows. */
  matrix: Float64Array;
}

/**
 * The derivative of a state `x, y, z, vx, vy, vz` of the circular restricted three-body problem (CR3BP), nondimensional and in the
 * rotating frame, with the primary at `-massRatio` and the secondary at `1 - massRatio` on the x axis. The state is read from `y` at the
 * index `at`, and the derivative is written into `out`.
 */
export function derivative(y: ArrayLike<number>, massRatio: number, out: { [i: number]: number }, at = 0): void {
  const mu = massRatio;
  const x = y[at]!;
  const py = y[at + 1]!;
  const z = y[at + 2]!;
  const vx = y[at + 3]!;
  const vy = y[at + 4]!;
  const x1 = x + mu;
  const x2 = x - 1 + mu;
  const s = py * py + z * z;
  const rho1 = Math.sqrt(x1 * x1 + s);
  const rho2 = Math.sqrt(x2 * x2 + s);
  const g1 = (1 - mu) / (rho1 * rho1 * rho1);
  const g2 = mu / (rho2 * rho2 * rho2);
  out[0] = vx;
  out[1] = vy;
  out[2] = y[at + 5]!;
  out[3] = 2 * vy + x - g1 * x1 - g2 * x2;
  out[4] = -2 * vx + py - (g1 + g2) * py;
  out[5] = -(g1 + g2) * z;
}

function variational(y: Float64Array, mu: number, out: Float64Array): void {
  derivative(y, mu, out);
  const x1 = y[0]! + mu;
  const x2 = y[0]! - 1 + mu;
  const py = y[1]!;
  const z = y[2]!;
  const s = py * py + z * z;
  const r1 = x1 * x1 + s;
  const r2 = x2 * x2 + s;
  const g1 = (1 - mu) / (r1 * Math.sqrt(r1));
  const g2 = mu / (r2 * Math.sqrt(r2));
  const h1 = (3 * g1) / r1;
  const h2 = (3 * g2) / r2;
  const uxx = 1 - g1 - g2 + h1 * x1 * x1 + h2 * x2 * x2;
  const uyy = 1 - g1 - g2 + (h1 + h2) * py * py;
  const uzz = -g1 - g2 + (h1 + h2) * z * z;
  const uxy = (h1 * x1 + h2 * x2) * py;
  const uxz = (h1 * x1 + h2 * x2) * z;
  const uyz = (h1 + h2) * py * z;
  for (let c = 0; c < 6; c++) {
    const p0 = y[6 + c]!;
    const p1 = y[12 + c]!;
    const p2 = y[18 + c]!;
    const p3 = y[24 + c]!;
    const p4 = y[30 + c]!;
    out[6 + c] = p3;
    out[12 + c] = p4;
    out[18 + c] = y[36 + c]!;
    out[24 + c] = uxx * p0 + uxy * p1 + uxz * p2 + 2 * p4;
    out[30 + c] = uxy * p0 + uyy * p1 + uyz * p2 - 2 * p3;
    out[36 + c] = uxz * p0 + uyz * p1 + uzz * p2;
  }
}

/** The Jacobi constant of a state of the CR3BP, read from `y` at the index `at`. */
export function jacobi(y: ArrayLike<number>, massRatio: number, at = 0): number {
  const mu = massRatio;
  const x = y[at]!;
  const py = y[at + 1]!;
  const z = y[at + 2]!;
  const s = py * py + z * z;
  const rho1 = Math.sqrt((x + mu) * (x + mu) + s);
  const rho2 = Math.sqrt((x - 1 + mu) * (x - 1 + mu) + s);
  const v2 = y[at + 3]! * y[at + 3]! + y[at + 4]! * y[at + 4]! + y[at + 5]! * y[at + 5]!;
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

type RightHandSide = (y: Float64Array, mu: number, out: Float64Array) => void;

interface Steps {
  steps: number;
  rejected: number;
  dense: Float64Array;
}

function integrate(y: Float64Array, rightHandSide: RightHandSide, mu: number, duration: number, rtol: number, atol: number, keep: boolean): Steps {
  if (!(duration > 0 && duration < Infinity)) throw new Error(`the duration of a propagation is positive and finite, not ${duration}`);
  const n = y.length;
  const k = Array.from({ length: 7 }, () => new Float64Array(n));
  const stage = new Float64Array(n);
  const next = new Float64Array(n);
  let dense = new Float64Array(keep ? 32 * 256 : 0);
  let steps = 0;
  let rejected = 0;

  rightHandSide(y, mu, k[0]!);
  let h = firstStep(y, k[0]!, mu, duration, rtol, atol);
  let t = 0;
  let previousError = 1e-4;
  let afterReject = false;
  while (t < duration) {
    const last = t + 1.01 * h >= duration;
    if (last) h = duration - t;
    for (let s = 1; s < 7; s++) {
      const a = A[s - 1]!;
      for (let i = 0; i < n; i++) {
        let sum = 0;
        for (let j = 0; j < s; j++) sum += a[j]! * k[j]![i]!;
        stage[i] = y[i]! + h * sum;
      }
      if (s === 6) next.set(stage);
      rightHandSide(stage, mu, k[s]!);
    }
    let sum = 0;
    for (let i = 0; i < 6; i++) {
      let e = 0;
      for (let j = 0; j < 7; j++) e += E[j]! * k[j]![i]!;
      const scale = atol + rtol * Math.max(Math.abs(y[i]!), Math.abs(next[i]!));
      const scaled = (h * e) / scale;
      sum += scaled * scaled;
    }
    const error = Math.sqrt(sum / 6);
    if (!(error <= 1)) {
      h /= Number.isFinite(error) ? Math.min(5, power11Of64(error) / 0.9) : 5;
      rejected++;
      afterReject = true;
      if (!(h > 1e-14 * Math.max(1, t))) throw new Error(`the step of the integrator fell to ${h} at time ${t}`);
      continue;
    }
    if (keep) {
      if (32 * (steps + 1) > dense.length) {
        const grown = new Float64Array(2 * dense.length);
        grown.set(dense);
        dense = grown;
      }
      const at = 32 * steps;
      dense[at] = t;
      dense[at + 1] = h;
      for (let i = 0; i < 6; i++) {
        const difference = next[i]! - y[i]!;
        const bspl = h * k[0]![i]! - difference;
        let d = 0;
        for (let j = 0; j < 7; j++) d += D[j]! * k[j]![i]!;
        dense[at + 2 + i] = y[i]!;
        dense[at + 8 + i] = difference;
        dense[at + 14 + i] = bspl;
        dense[at + 20 + i] = difference - h * k[6]![i]! - bspl;
        dense[at + 26 + i] = h * d;
      }
    }
    steps++;
    t = last ? duration : t + h;
    y.set(next);
    k[0]!.set(k[6]!);
    const grow = 1 / Math.max(0.1, Math.min(5, power11Of64(error) / power5Of128(previousError) / 0.9));
    h *= afterReject ? Math.min(1, grow) : grow;
    previousError = Math.max(error, 1e-4);
    afterReject = false;
  }
  return { steps, rejected, dense };
}

function roots(x: number): [number, number, number, number, number] {
  const eighth = Math.sqrt(Math.sqrt(Math.sqrt(x)));
  const sixteenth = Math.sqrt(eighth);
  const thirtySecond = Math.sqrt(sixteenth);
  const sixtyFourth = Math.sqrt(thirtySecond);
  return [eighth, sixteenth, thirtySecond, sixtyFourth, Math.sqrt(sixtyFourth)];
}

function power11Of64(x: number): number {
  const [eighth, , thirtySecond, sixtyFourth] = roots(x);
  return eighth * thirtySecond * sixtyFourth;
}

function power5Of128(x: number): number {
  const [, , thirtySecond, , last] = roots(x);
  return thirtySecond * last;
}

function power13Of64(x: number): number {
  const [eighth, sixteenth, , sixtyFourth] = roots(x);
  return eighth * sixteenth * sixtyFourth;
}

function firstStep(y: Float64Array, f0: Float64Array, mu: number, duration: number, rtol: number, atol: number): number {
  let d0 = 0;
  let d1 = 0;
  for (let i = 0; i < 6; i++) {
    const scale = atol + rtol * Math.abs(y[i]!);
    d0 += (y[i]! / scale) * (y[i]! / scale);
    d1 += (f0[i]! / scale) * (f0[i]! / scale);
  }
  let h = d0 < 1e-10 || d1 < 1e-10 ? 1e-6 : 0.01 * Math.sqrt(d0 / d1);
  h = Math.min(h, duration);
  const y1 = new Float64Array(6);
  const f1 = new Float64Array(6);
  for (let i = 0; i < 6; i++) y1[i] = y[i]! + h * f0[i]!;
  derivative(y1, mu, f1);
  let d2 = 0;
  for (let i = 0; i < 6; i++) {
    const scaled = (f1[i]! - f0[i]!) / (atol + rtol * Math.abs(y[i]!));
    d2 += scaled * scaled;
  }
  d2 = Math.sqrt(d2) / h;
  const largest = Math.max(Math.sqrt(d1), d2);
  const h1 = largest <= 1e-15 ? Math.max(1e-6, h * 1e-3) : power13Of64(0.01 / largest);
  return Math.min(100 * h, h1, duration);
}

/**
 * A state of the CR3BP propagated over a duration, with the 5(4) pair of Dormand and Prince in adaptive steps. The samples are the
 * initial state and the end of every step, unless their number is changed by `minSamples` or `maxSamples`. Samples inside a step are
 * then taken from the dense output of the pair. The last sample is always the state at the end of the last step. Throws when the
 * duration is not positive and finite, and when the step falls below 1e-14 of the time, e.g. at a body.
 */
export function propagate(state: ArrayLike<number>, massRatio: number, duration: number, options: PropagateOptions = {}): Propagation {
  const y = Float64Array.from({ length: 6 }, (_, i) => state[i]!);
  const rtol = options.rtol ?? INTEGRATOR_TOLERANCE;
  const atol = options.atol ?? INTEGRATOR_TOLERANCE;
  const { steps, rejected, dense } = integrate(y, derivative, massRatio, duration, rtol, atol, true);
  const { maxSamples = Infinity, minSamples = 0 } = options;
  const n = Math.max(2, Math.min(Math.max(steps + 1, Math.floor(minSamples)), Math.floor(maxSamples)));
  const time = new Float64Array(n);
  const states = new Float64Array(6 * n);
  for (let j = 0; j < n - 1; j++) {
    const position = (j * steps) / (n - 1);
    const at = 32 * Math.floor(position);
    const theta = position - Math.floor(position);
    const theta1 = 1 - theta;
    time[j] = dense[at]! + theta * dense[at + 1]!;
    for (let i = 0; i < 6; i++) {
      const c = at + 2 + i;
      states[6 * j + i] = dense[c]! + theta * (dense[c + 6]! + theta1 * (dense[c + 12]! + theta * (dense[c + 18]! + theta1 * dense[c + 24]!)));
    }
  }
  time[n - 1] = duration;
  states.set(y, 6 * (n - 1));
  return { time, states, steps, rejected };
}

function periodicOrbit(orbit: PeriodicOrbitLike): PeriodicOrbit {
  if (Array.isArray(orbit)) {
    const [state, period, massRatio] = orbit as readonly [ArrayLike<number>, number, number];
    return { state, period, mass_ratio: massRatio };
  }
  const recipe = orbit as PeriodicOrbit;
  if (recipe.model !== undefined && recipe.model !== 'cr3bp/1') throw new Error(`the model of a periodic orbit is cr3bp/1, not ${recipe.model}`);
  return recipe;
}

function finalState(state: ArrayLike<number>, massRatio: number, duration: number): Float64Array {
  if (!(duration > 0)) return Float64Array.from({ length: 6 }, (_, i) => state[i]!);
  const { states } = propagate(state, massRatio, duration, { rtol: CHECK_TOLERANCE, atol: CHECK_TOLERANCE });
  return states.slice(states.length - 6);
}

function apart(a: ArrayLike<number>, b: ArrayLike<number>, at = 0): number {
  let sum = 0;
  for (let i = 0; i < 6; i++) sum += (a[at + i]! - b[i]!) * (a[at + i]! - b[i]!);
  return Math.sqrt(sum);
}

function norm(values: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i]! * values[i]!;
  return Math.sqrt(sum);
}

/**
 * The closure of a periodic orbit, i.e. the norm of the difference between its state after one period and its initial state. The state
 * after one period is computed with {@link propagate} at {@link CHECK_TOLERANCE}.
 */
export function closure(orbit: PeriodicOrbitLike): number {
  const { state, period, mass_ratio } = periodicOrbit(orbit);
  return apart(finalState(state, mass_ratio, period), state);
}

/**
 * The state of a periodic orbit after one period and its monodromy matrix, propagated together at {@link CHECK_TOLERANCE}. The steps are
 * those of {@link propagate}, hence the state is the one of {@link closure}.
 */
export function monodromy(orbit: PeriodicOrbitLike): Monodromy {
  const { state, period, mass_ratio } = periodicOrbit(orbit);
  const { y } = withVariations(state, period, mass_ratio, false);
  return { state: y.slice(0, 6), matrix: y.slice(6) };
}

function withVariations(state: ArrayLike<number>, period: number, massRatio: number, keep: boolean): Steps & { y: Float64Array } {
  const y = new Float64Array(42);
  for (let i = 0; i < 6; i++) {
    y[i] = state[i]!;
    y[6 + 7 * i] = 1;
  }
  return { y, ...integrate(y, variational, massRatio, period, CHECK_TOLERANCE, CHECK_TOLERANCE, keep) };
}

function fromPosition(a: ArrayLike<number>, at: number, b: ArrayLike<number>): number {
  const dx = a[at]! - b[0]!;
  const dy = a[at + 1]! - b[1]!;
  const dz = a[at + 2]! - b[2]!;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * Whether a periodic orbit is a candidate, i.e. whether its {@link closure} is above {@link CLOSURE_TOLERANCE} times the Frobenius norm
 * of its monodromy matrix, or above {@link EXTENT_TOLERANCE} times its extent. A periodic orbit is a candidate as well when it cannot be
 * propagated over its period. The steps are those of {@link monodromy}.
 */
export function isCandidate(orbit: PeriodicOrbitLike): boolean {
  const { state, period, mass_ratio } = periodicOrbit(orbit);
  try {
    const { y, steps, dense } = withVariations(state, period, mass_ratio, true);
    let extent = fromPosition(y, 0, state);
    for (let j = 0; j < steps; j++) extent = Math.max(extent, fromPosition(dense, 32 * j + 2, state));
    const closure = apart(y, state);
    return !(closure <= CLOSURE_TOLERANCE * norm(y.subarray(6)) && closure <= EXTENT_TOLERANCE * extent);
  } catch {
    return true;
  }
}

function alongStep(start: Float64Array, length: number, point: ArrayLike<number>, mu: number): number {
  const f = new Float64Array(6);
  let tau = 0;
  let least = Infinity;
  for (let iteration = 0; iteration < 16; iteration++) {
    const x = finalState(start, mu, tau);
    least = Math.min(least, apart(x, point));
    derivative(x, mu, f);
    let along = 0;
    let speed = 0;
    for (let i = 0; i < 6; i++) {
      along += (point[i]! - x[i]!) * f[i]!;
      speed += f[i]! * f[i]!;
    }
    const next = Math.min(Math.max(tau + along / speed, 0), length);
    if (!(Math.abs(next - tau) > 1e-15 * length)) break;
    tau = next;
  }
  return least;
}

function fromCurve(point: ArrayLike<number>, orbit: PeriodicOrbit): number {
  const { time, states } = propagate(orbit.state, orbit.mass_ratio, orbit.period, { rtol: CHECK_TOLERANCE, atol: CHECK_TOLERANCE });
  const n = time.length - 1;
  let nearest = 0;
  for (let r = 1; r < n; r++) if (apart(states, point, 6 * r) < apart(states, point, 6 * nearest)) nearest = r;
  let least = apart(states, point, 6 * nearest);
  for (const r of [(nearest + n - 1) % n, nearest]) {
    least = Math.min(least, alongStep(states.slice(6 * r, 6 * r + 6), time[r + 1]! - time[r]!, point, orbit.mass_ratio));
  }
  return least;
}

/**
 * The distance of two periodic orbits, which is at most {@link SAME_ORBIT_TOLERANCE} when they are the same orbit, whichever their first
 * points. It is infinite when their mass ratios differ. Otherwise it is the larger of two numbers, i.e. the difference of the periods and
 * the distance of the initial state of one orbit from the other orbit propagated at {@link CHECK_TOLERANCE}, in the six numbers of the
 * state. Of the two orders of the orbits, the order with the smaller distance is taken.
 */
export function distance(a: PeriodicOrbitLike, b: PeriodicOrbitLike): number {
  const first = periodicOrbit(a);
  const second = periodicOrbit(b);
  if (first.mass_ratio !== second.mass_ratio) return Infinity;
  const states = Math.min(fromCurve(second.state, first), fromCurve(first.state, second));
  return Math.max(Math.abs(first.period - second.period), states);
}

function collinear(mu: number, x: number): number {
  for (let iteration = 0; iteration < 50; iteration++) {
    const r1 = Math.abs(x + mu);
    const r2 = Math.abs(x - 1 + mu);
    const f = x - ((1 - mu) * (x + mu)) / r1 ** 3 - (mu * (x - 1 + mu)) / r2 ** 3;
    const step = f / (1 + (2 * (1 - mu)) / r1 ** 3 + (2 * mu) / r2 ** 3);
    x -= step;
    if (Math.abs(step) < 1e-15) break;
  }
  return x;
}

/**
 * The marker and the legend label of the libration points L1 to L5, as displayed on every page that marks them. The marker is a cross 7 CSS pixels wide, stroked
 * 1 CSS pixel wide. The color is left to the page.
 */
export const LIBRATION_POINTS = Object.freeze({
  label: 'Libration points',
  marker: Object.freeze({ shape: 'cross', size: 7, edge_width: 1 }),
} as const);

/**
 * The layer that displays the crosses of the libration points of the still trajectory set `set` in `color`. Each cross is the head of a hidden trajectory read
 * in the context of the reference trajectory, so that it stays on its point in every frame, as a body does.
 */
export function librationLayer(set: string, color: string) {
  return {
    kind: 'trajectories' as const,
    sets: { set },
    members: 'all' as const,
    opacity: 0,
    read_from: 'reference' as const,
    fit: false,
    head: { ...LIBRATION_POINTS.marker, color },
  };
}

/**
 * The five libration points of the CR3BP with the mass ratio `massRatio`, as `[x, y, z]` in the rotating frame, in the order L1 to L5. L1 lies between the
 * primary and the secondary, L2 beyond the secondary, and L3 beyond the primary. L4 leads the secondary at positive y, and L5 trails it.
 */
export function librationPoints(massRatio: number): number[][] {
  const mu = massRatio;
  const hill = Math.cbrt(mu / 3);
  const x = [collinear(mu, 1 - mu - hill), collinear(mu, 1 - mu + hill), collinear(mu, -1 - (5 * mu) / 12)];
  const h = Math.sqrt(3) / 2;
  return [
    [x[0]!, 0, 0],
    [x[1]!, 0, 0],
    [x[2]!, 0, 0],
    [0.5 - mu, h, 0],
    [0.5 - mu, -h, 0],
  ];
}

/**
 * The stability index of a periodic orbit, i.e. the half of `|lambda| + 1 / |lambda|`, where `lambda` is the eigenvalue of the largest magnitude of its
 * monodromy matrix. The matrix is given by rows, as {@link monodromy} returns it. The eigenvalues of a monodromy matrix of the CR3BP come in reciprocal
 * pairs, and one pair is 1 and 1. The sums `lambda + 1 / lambda` of the two other pairs are computed from the traces of the matrix and of its square. The
 * index is 1 when every eigenvalue lies on the unit circle.
 */
export function stabilityIndex(matrix: ArrayLike<number>): number {
  let trace = 0;
  let squared = 0;
  for (let i = 0; i < 6; i++) {
    trace += matrix[7 * i]!;
    for (let k = 0; k < 6; k++) squared += matrix[6 * i + k]! * matrix[6 * k + i]!;
  }
  const sum = trace - 2;
  const product = (sum * sum - squared - 2) / 2;
  const discriminant = sum * sum - 4 * product;
  const root = Math.sqrt(Math.abs(discriminant));
  const sums: [number, number][] =
    discriminant >= 0
      ? [
          [(sum + root) / 2, 0],
          [(sum - root) / 2, 0],
        ]
      : [
          [sum / 2, root / 2],
          [sum / 2, -root / 2],
        ];
  let largest = 1;
  for (const [re, im] of sums) {
    const [dRe, dIm] = complexSqrt(re * re - im * im - 4, 2 * re * im);
    for (const sign of [1, -1]) largest = Math.max(largest, Math.hypot((re + sign * dRe) / 2, (im + sign * dIm) / 2));
  }
  return (largest + 1 / largest) / 2;
}

function complexSqrt(re: number, im: number): [number, number] {
  const r = Math.hypot(re, im);
  const a = Math.sqrt(Math.max(0, (r + re) / 2));
  const b = Math.sqrt(Math.max(0, (r - re) / 2));
  return [a, im < 0 ? -b : b];
}
