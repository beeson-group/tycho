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

/**
 * The relative and the absolute tolerance of a step on each entry of the state transition matrix, which is integrated together with the state in {@link
 * monodromy}, {@link localStability}, and {@link manifoldStarts}.
 */
export const VARIATION_TOLERANCE = 1e-10;

/**
 * The largest {@link symplecticDefect} of the state transition matrix between two nodes of a periodic orbit, relative to the square of its largest entry.
 * Above it, {@link manifoldStarts} gives the status `unconverged`.
 */
export const SYMPLECTIC_TOLERANCE = 1e-6;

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

type AfterStep = (y: Float64Array, t: number) => 'go' | 'stop' | 'changed';

const DENSE_PAGE = 256;

interface Steps {
  steps: number;
  rejected: number;
  dense: Float64Array[];
  time: number;
}

function integrate(
  y: Float64Array,
  rightHandSide: RightHandSide,
  mu: number,
  duration: number,
  rtol: number,
  atol: number,
  keep: number,
  after?: AfterStep,
): Steps {
  return integrating(y, rightHandSide, mu, duration, rtol, atol, keep, after, false).next().value as Steps;
}

function* integrating(
  y: Float64Array,
  rightHandSide: RightHandSide,
  mu: number,
  duration: number,
  rtol: number,
  atol: number,
  keep: number,
  after: AfterStep | undefined,
  pauses: boolean,
): Generator<void, Steps> {
  if (!(duration > 0 && duration < Infinity)) throw new Error(`the duration of a propagation is positive and finite, not ${duration}`);
  const n = y.length;
  const stride = 2 + 5 * keep;
  const k = Array.from({ length: 7 }, () => new Float64Array(n));
  const stage = new Float64Array(n);
  const next = new Float64Array(n);
  const dense: Float64Array[] = [];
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
    let state = 0;
    let variation = 0;
    for (let i = 0; i < n; i++) {
      let e = 0;
      for (let j = 0; j < 7; j++) e += E[j]! * k[j]![i]!;
      const size = Math.max(Math.abs(y[i]!), Math.abs(next[i]!));
      const scaled = (h * e) / (i < 6 ? atol + rtol * size : VARIATION_TOLERANCE * (1 + size));
      if (i < 6) state += scaled * scaled;
      else variation += scaled * scaled;
    }
    const error = Math.max(Math.sqrt(state / 6), n > 6 ? Math.sqrt(variation / (n - 6)) : 0);
    if (!(error <= 1)) {
      h /= Number.isFinite(error) ? Math.min(5, power11Of64(error) / 0.9) : 5;
      rejected++;
      afterReject = true;
      if (!(h > 1e-14 * Math.max(1, t))) throw new Error(`the step of the integrator fell to ${h} at time ${t}`);
      continue;
    }
    if (keep) {
      const page = (dense[steps >> 8] ??= new Float64Array(stride * DENSE_PAGE));
      const at = stride * (steps & 255);
      page[at] = t;
      page[at + 1] = h;
      for (let i = 0; i < keep; i++) {
        const difference = next[i]! - y[i]!;
        const bspl = h * k[0]![i]! - difference;
        let d = 0;
        for (let j = 0; j < 7; j++) d += D[j]! * k[j]![i]!;
        page[at + 2 + i] = y[i]!;
        page[at + 2 + keep + i] = difference;
        page[at + 2 + 2 * keep + i] = bspl;
        page[at + 2 + 3 * keep + i] = difference - h * k[6]![i]! - bspl;
        page[at + 2 + 4 * keep + i] = h * d;
      }
    }
    steps++;
    t = last ? duration : t + h;
    y.set(next);
    k[0]!.set(k[6]!);
    if (after) {
      const go = after(y, t);
      if (go === 'stop') break;
      if (go === 'changed') rightHandSide(y, mu, k[0]!);
    }
    const grow = 1 / Math.max(0.1, Math.min(5, power11Of64(error) / power5Of128(previousError) / 0.9));
    h *= afterReject ? Math.min(1, grow) : grow;
    previousError = Math.max(error, 1e-4);
    afterReject = false;
    if (pauses) yield;
  }
  return { steps, rejected, dense, time: t };
}

function denseValue(dense: Float64Array[], n: number, step: number, theta: number, i: number): number {
  const page = dense[step >> 8]!;
  const c = (2 + 5 * n) * (step & 255) + 2 + i;
  const theta1 = 1 - theta;
  return page[c]! + theta * (page[c + n]! + theta1 * (page[c + 2 * n]! + theta * (page[c + 3 * n]! + theta1 * page[c + 4 * n]!)));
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
  const { steps, rejected, dense } = integrate(y, derivative, massRatio, duration, rtol, atol, 6);
  const { maxSamples = Infinity, minSamples = 0 } = options;
  const n = Math.max(2, Math.min(Math.max(steps + 1, Math.floor(minSamples)), Math.floor(maxSamples)));
  const time = new Float64Array(n);
  const states = new Float64Array(6 * n);
  for (let j = 0; j < n - 1; j++) {
    const position = (j * steps) / (n - 1);
    const step = Math.floor(position);
    const page = dense[step >> 8]!;
    const at = 32 * (step & 255);
    const theta = position - step;
    time[j] = page[at]! + theta * page[at + 1]!;
    for (let i = 0; i < 6; i++) states[6 * j + i] = denseValue(dense, 6, step, theta, i);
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
  return { y, ...integrate(y, variational, massRatio, period, CHECK_TOLERANCE, CHECK_TOLERANCE, keep ? 6 : 0) };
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
    for (let j = 0; j < steps; j++) extent = Math.max(extent, fromPosition(dense[j >> 8]!, 32 * (j & 255) + 2, state));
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
 * The marker, the names, and the legend label of the libration points L1 to L5, as displayed on every page that marks them. The marker is a cross 7 CSS pixels wide, stroked
 * 1 CSS pixel wide. The color is left to the page.
 */
export const LIBRATION_POINTS = Object.freeze({
  label: 'Libration points',
  names: Object.freeze([1, 2, 3, 4, 5].map((k) => `$\\mathcal{L}_${k}$`)),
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
  let largest = 1;
  for (const [re, im] of multipliers(matrix)) largest = Math.max(largest, Math.hypot(re, im));
  return (largest + 1 / largest) / 2;
}

export function multipliers(matrix: ArrayLike<number>): [number, number][] {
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
  const first = (sum + (sum < 0 ? -root : root)) / 2;
  const sums: [number, number][] =
    discriminant >= 0
      ? [
          [first, 0],
          [first !== 0 ? product / first : 0, 0],
        ]
      : [
          [sum / 2, root / 2],
          [sum / 2, -root / 2],
        ];
  const values: [number, number][] = [
    [1, 0],
    [1, 0],
  ];
  for (const [re, im] of sums) {
    const [dRe, dIm] = complexSqrt(re * re - im * im - 4, 2 * re * im);
    const sign = re * dRe + im * dIm < 0 ? -1 : 1;
    const large: [number, number] = [(re + sign * dRe) / 2, (im + sign * dIm) / 2];
    const modulus = large[0] * large[0] + large[1] * large[1];
    values.push(large, [large[0] / modulus, -large[1] / modulus]);
  }
  return values.sort((a, b) => Math.hypot(b[0], b[1]) - Math.hypot(a[0], a[1]) || b[0] - a[0] || b[1] - a[1]);
}

function complexSqrt(re: number, im: number): [number, number] {
  const r = Math.hypot(re, im);
  const a = Math.sqrt(Math.max(0, (r + re) / 2));
  const b = Math.sqrt(Math.max(0, (r - re) / 2));
  return [a, im < 0 ? -b : b];
}

/** The label and the text of the info tooltip of the stability index, as displayed on every page that shows a {@link stabilityIndex}. */
export const STABILITY_INDEX = Object.freeze({
  label: 'Stability',
  info: '$\\nu = \\frac{1}{2}(|\\lambda_\\max| + 1/|\\lambda_\\max|)$, with $\\lambda_\\max$ the largest Floquet multiplier',
} as const);

/**
 * The label, the title of a section or an axis, the formula, the unit, the colormap, the part of the colormap used in the dark and in the light theme, the
 * least span of a range as a fraction of the mean, and the text of the info tooltip of the local stability, as displayed on every page that colors an orbit
 * by {@link localStability}.
 */
export const LOCAL_STABILITY = Object.freeze({
  label: 'Local stability',
  title: 'Local stability (FTLE)',
  formula: '$\\ln\\sigma_\\max(\\Phi(t+\\Delta t, t))/\\Delta t$',
  unit: 'TU⁻¹',
  colormap: 'magma',
  truncate: { dark: [0.2, 1], light: [0.2, 0.785] },
  span: 0.05,
  info: 'The finite-time Lyapunov exponent over the horizon $\\Delta t$, $\\ln\\sigma_\\max(\\Phi(t+\\Delta t, t))/\\Delta t$.\n$\\Phi$ is the state transition matrix, and $\\sigma_\\max$ is its largest singular value.',
} as const);

/** The Routh critical mass ratio, `(1 - sqrt(23 / 27)) / 2` or about 0.0385. Above it, L4 and L5 are unstable and their manifolds are spirals. */
export const ROUTH_MASS_RATIO = (1 - Math.sqrt(23 / 27)) / 2;

/** The offset of the start of a manifold arc from its base point along the eigenvector by default, in DU. */
export const MANIFOLD_OFFSET = 1e-5;

/** The distance from the origin beyond which a manifold arc is stopped by default, in DU. */
export const MANIFOLD_ESCAPE = 5;

/**
 * A branch of a manifold, i.e. `Ws+` or `Ws-` of the stable manifold, or `Wu+` or `Wu-` of the unstable manifold. The signs `+` and `-` are the two sides of
 * the orbit along the eigenvector.
 */
export type ManifoldBranch = 'Ws+' | 'Ws-' | 'Wu+' | 'Wu-';

/** The start of a manifold arc. */
export interface ManifoldStart {
  /** The branch of the arc. */
  branch: ManifoldBranch;
  /**
   * The time of the base point along the periodic orbit from its initial state, in TU. At L1 to L3 the phase is 0, and at L4 and L5 it is the angle of the
   * start on its circle divided by the imaginary part of the eigenvalue.
   */
  phase: number;
  /** The state of the base point, displaced by the offset along the eigenvector. */
  state: Float64Array;
}

/** The starts of the manifold arcs of a periodic orbit or of a libration point, as returned by {@link manifoldStarts} and {@link equilibriumStarts}. */
export interface ManifoldStarts {
  /**
   * The linear stability. It is `hyperbolic` when the multiplier of the largest modulus is real and above 1, and `mobius` when it is below -1, in which case
   * the two sides form one sheet. It is `spiral` at L4 and L5 above {@link ROUTH_MASS_RATIO}, and `krein` for a quartet of complex multipliers off the unit
   * circle. It is `stable` when every multiplier is within 1e-3 of the unit circle, or when the power iteration does not converge. It is `unconverged` when
   * the state transition matrix between two nodes is not symplectic within {@link SYMPLECTIC_TOLERANCE}. Starts are given only for the first three statuses.
   */
  status: 'hyperbolic' | 'mobius' | 'spiral' | 'krein' | 'stable' | 'unconverged';
  /** The multiplier of the largest modulus over one period, or its modulus when the status is `krein` or `stable`, and NaN when it is `unconverged`. */
  multiplier: number;
  /**
   * The period of the orbit, in TU. At L1 to L3 it is 2 pi divided by the frequency of the planar center, and at L4 and L5 it is 2 pi divided by the imaginary
   * part of the eigenvalue.
   */
  period: number;
  /** The starts of the branches `Ws+`, `Ws-`, `Wu+`, and `Wu-` in this order, with `count` starts each, or of `Ws+` and `Wu+` at L4 and L5. */
  starts: ManifoldStart[];
}

/** A manifold arc, i.e. a start propagated over a duration, as returned by {@link manifoldArc}. */
export type ManifoldArc = ManifoldStart & {
  /** The time of every sample from 0, in TU, negative on a stable branch. */
  time: Float64Array;
  /** The state of every sample, six numbers per sample, from the start. */
  states: Float64Array;
  /** The reason of the stop, i.e. `time` at the duration, `primary` or `secondary` at a body, or `escape` beyond the escape radius. */
  stop: 'time' | 'primary' | 'secondary' | 'escape';
};

const NODE_NORM = 1e3;
const NEARLY_STABLE = 1e-3;
const CONVERGED = 1e-13;
const ACCEPTED = 1e-5;
const MOST_ITERATIONS = 50000;
const STRIDE = 2 + 5 * 42;
const COLLISION = 1e-2;
const BRANCHES: readonly ManifoldBranch[] = ['Ws+', 'Ws-', 'Wu+', 'Wu-'];

function identity(): Float64Array {
  const out = new Float64Array(36);
  for (let i = 0; i < 6; i++) out[7 * i] = 1;
  return out;
}

function product(a: ArrayLike<number>, b: ArrayLike<number>): Float64Array {
  const out = new Float64Array(36);
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 6; j++) {
      let sum = 0;
      for (let l = 0; l < 6; l++) sum += a[6 * i + l]! * b[6 * l + j]!;
      out[6 * i + j] = sum;
    }
  }
  return out;
}

function times(a: ArrayLike<number>, v: ArrayLike<number>): Float64Array {
  const out = new Float64Array(6);
  for (let i = 0; i < 6; i++) {
    let sum = 0;
    for (let l = 0; l < 6; l++) sum += a[6 * i + l]! * v[l]!;
    out[i] = sum;
  }
  return out;
}

function scaled(v: Float64Array, by: number): Float64Array {
  return v.map((x) => x / by);
}

function velocityShift(sign: number): Float64Array {
  const out = identity();
  out[6 * 3 + 1] = -sign;
  out[6 * 4 + 0] = sign;
  return out;
}

const TO_CANONICAL = velocityShift(1);
const FROM_CANONICAL = velocityShift(-1);

/**
 * The symplectic defect of a state transition matrix of the CR3BP, given by rows, i.e. the largest entry of `C^T J C - J` divided by the square of the largest
 * entry of `C`, at least 1. `C` is the matrix in the canonical coordinates, whose momenta are `vx - y`, `vy + x`, and `vz`, and `J` is the symplectic matrix
 * of three pairs. The defect is 0 for an exact state transition matrix, and NaN when an entry is NaN.
 */
export function symplecticDefect(matrix: ArrayLike<number>): number {
  const c = product(product(TO_CANONICAL, matrix), FROM_CANONICAL);
  let size = 1;
  for (let i = 0; i < 36; i++) size = Math.max(size, Math.abs(c[i]!));
  let defect = 0;
  for (let a = 0; a < 6; a++) {
    for (let b = 0; b < 6; b++) {
      let sum = 0;
      for (let i = 0; i < 3; i++) sum += c[6 * i + a]! * c[6 * (i + 3) + b]! - c[6 * (i + 3) + a]! * c[6 * i + b]!;
      const j = b === a + 3 ? 1 : a === b + 3 ? -1 : 0;
      defect = Math.max(defect, Math.abs(sum - j));
    }
  }
  return defect / (size * size);
}

export function inverse(matrix: ArrayLike<number>): Float64Array {
  const canonical = product(product(TO_CANONICAL, matrix), FROM_CANONICAL);
  const swapped = new Float64Array(36);
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 6; j++) {
      const value = canonical[6 * ((j + 3) % 6) + ((i + 3) % 6)]!;
      swapped[6 * i + j] = i < 3 === j < 3 ? value : -value;
    }
  }
  return product(product(FROM_CANONICAL, swapped), TO_CANONICAL);
}

export function logLargestSingularValue(matrix: ArrayLike<number>): number {
  let largest = 0;
  for (let i = 0; i < 36; i++) largest = Math.max(largest, Math.abs(matrix[i]!));
  if (largest === 0) return -Infinity;
  const scale = 2 ** Math.floor(Math.log2(largest));
  const b = Float64Array.from({ length: 36 }, (_, i) => matrix[i]! / scale);
  const c = new Float64Array(36);
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 6; j++) {
      let sum = 0;
      for (let l = 0; l < 6; l++) sum += b[6 * l + i]! * b[6 * l + j]!;
      c[6 * i + j] = sum;
    }
  }
  let total = 0;
  for (let i = 0; i < 36; i++) total += c[i]! * c[i]!;
  for (let sweep = 0; sweep < 50; sweep++) {
    let off = 0;
    for (let p = 0; p < 6; p++) for (let q = p + 1; q < 6; q++) off += 2 * c[6 * p + q]! * c[6 * p + q]!;
    if (!(off > 1e-32 * total)) break;
    for (let p = 0; p < 5; p++) {
      for (let q = p + 1; q < 6; q++) {
        const cpq = c[6 * p + q]!;
        if (cpq === 0) continue;
        const theta = (c[7 * q]! - c[7 * p]!) / (2 * cpq);
        const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.hypot(theta, 1));
        const cos = 1 / Math.sqrt(t * t + 1);
        const sin = t * cos;
        for (let r = 0; r < 6; r++) {
          const rp = c[6 * r + p]!;
          const rq = c[6 * r + q]!;
          c[6 * r + p] = cos * rp - sin * rq;
          c[6 * r + q] = sin * rp + cos * rq;
        }
        for (let r = 0; r < 6; r++) {
          const pr = c[6 * p + r]!;
          const qr = c[6 * q + r]!;
          c[6 * p + r] = cos * pr - sin * qr;
          c[6 * q + r] = sin * pr + cos * qr;
        }
      }
    }
  }
  let diagonal = 0;
  for (let i = 0; i < 6; i++) diagonal = Math.max(diagonal, c[7 * i]!);
  return Math.log(diagonal) / 2 + Math.log(scale);
}

/**
 * The factorization of a periodic orbit, i.e. its integration over one period with the state transition matrices between its nodes, as computed by
 * {@link factorization}. From it, {@link localStability} is computed at any horizon without integrating the orbit again.
 */
export interface OrbitFactorization {
  /** The initial state of the orbit, in DU and DU/TU. */
  readonly state: Float64Array;
  /** The period of the orbit, in TU. */
  readonly period: number;
  /** The mass ratio of the system. */
  readonly massRatio: number;
  /** The pages of the dense output of the state and its state transition matrix over one period. */
  readonly dense: Float64Array[];
  /** The number of integration steps over one period. */
  readonly steps: number;
  /** The times of the nodes, in TU. */
  readonly nodes: number[];
  /** The index of the first step of each segment between two nodes. */
  readonly firstSteps: number[];
  /** The state transition matrix from each node to the next, row-major. */
  readonly factors: Float64Array[];
}

type Factorization = OrbitFactorization;

function factorize(orbit: PeriodicOrbitLike): Factorization {
  return factorizing(orbit, false).next().value as Factorization;
}

function* factorizing(orbit: PeriodicOrbitLike, pauses: boolean): Generator<void, Factorization> {
  const { state, period, mass_ratio } = periodicOrbit(orbit);
  const y = new Float64Array(42);
  for (let i = 0; i < 6; i++) {
    y[i] = state[i]!;
    y[6 + 7 * i] = 1;
  }
  const nodes = [0];
  const firstSteps = [0];
  const factors: Float64Array[] = [];
  let count = 0;
  const after: AfterStep = (y, t) => {
    count++;
    if (!(t < period && norm(y.subarray(6)) > NODE_NORM)) return 'go';
    factors.push(y.slice(6));
    y.set(identity(), 6);
    nodes.push(t);
    firstSteps.push(count);
    return 'changed';
  };
  const { steps, dense } = yield* integrating(y, variational, mass_ratio, period, CHECK_TOLERANCE, CHECK_TOLERANCE, 42, after, pauses);
  factors.push(y.slice(6));
  return { state: Float64Array.from(state), period, massRatio: mass_ratio, dense, steps, nodes, firstSteps, factors };
}

/** The {@link OrbitFactorization} of a periodic orbit. */
export function factorization(orbit: PeriodicOrbitLike): OrbitFactorization {
  return factorize(orbit);
}

/**
 * The computation of {@link factorization} step by step, as a generator that returns the same factorization. It yields after each step of the integrator.
 */
export function factorizationStepwise(orbit: PeriodicOrbitLike): Generator<void, OrbitFactorization> {
  return factorizing(orbit, true);
}

export function nodeFactors(orbit: PeriodicOrbitLike): { nodes: number[]; factors: Float64Array[] } {
  const { nodes, factors } = factorize(orbit);
  return { nodes, factors };
}

function cyclic(f: Pick<Factorization, 'factors'>, k: number): Float64Array {
  const m = f.factors.length;
  let out = identity();
  for (let j = 0; j < m; j++) out = product(f.factors[(k + j) % m]!, out);
  return out;
}

function at(f: Factorization, tau: number): { values: Float64Array; segment: number } {
  let low = 0;
  let high = f.steps - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (f.dense[middle >> 8]![STRIDE * (middle & 255)]! <= tau) low = middle;
    else high = middle - 1;
  }
  const page = f.dense[low >> 8]!;
  const start = STRIDE * (low & 255);
  const theta = Math.min(1, Math.max(0, (tau - page[start]!) / page[start + 1]!));
  const values = new Float64Array(42);
  for (let i = 0; i < 42; i++) values[i] = denseValue(f.dense, 42, low, theta, i);
  let segment = 0;
  while (segment + 1 < f.firstSteps.length && f.firstSteps[segment + 1]! <= low) segment++;
  return { values, segment };
}

function wrap(t: number, period: number): number {
  const tau = t - Math.floor(t / period) * period;
  return tau < period ? tau : 0;
}

function horizonOf(orbit: PeriodicOrbitLike | Factorization, options: { horizon?: number }): number {
  const horizon = options.horizon ?? ('factors' in orbit ? orbit : periodicOrbit(orbit)).period;
  if (!(horizon > 0 && horizon < Infinity)) throw new RangeError(`the horizon of the local stability is above 0 and finite, not ${horizon}`);
  return horizon;
}

function logStretch(
  f: Pick<Factorization, 'factors'>,
  cycles: Float64Array[],
  start: Float64Array,
  k: number,
  end: Float64Array,
  j: number,
  turns: number,
): number {
  const m = f.factors.length;
  const count = j - k + m * turns;
  if (count >= m) cycles[k] ??= cyclic(f, k);
  const whole = Math.floor(count / m);
  const parts = Array.from({ length: whole + (count % m) }, (_, i) => (i < whole ? cycles[k]! : f.factors[(k + i - whole) % m]!));
  let middle = parts[0] ?? null;
  let exponent = 0;
  for (const part of parts.slice(1)) {
    middle = product(part, middle!);
    let largest = 0;
    for (let c = 0; c < 36; c++) largest = Math.max(largest, Math.abs(middle[c]!));
    const shift = Math.floor(Math.log2(largest));
    middle = scaled(middle, 2 ** shift);
    exponent += shift;
  }
  const matrix = product(middle === null ? end : product(end, middle), inverse(start));
  return logLargestSingularValue(matrix) + exponent * Math.LN2;
}

/**
 * The local stability of a periodic orbit at the times `times` in TU, i.e. the natural logarithm of the largest singular value of the state transition matrix
 * from t to t + `horizon`, divided by `horizon`. The singular value is taken in the nondimensional Euclidean norm of the full state. The horizon is the period
 * T by default, and the times are taken modulo the period. The orbit is integrated once, over one period, and the matrix of every horizon is the product
 * `Phi(t + horizon, t_m) F_(m-1) ... F_k Phi(t, t_k)^-1` of the node factors `F`, taken cyclically, where t_k is the last node before t and
 * t_m is the last node before t + `horizon`. The accuracy of this form is not lost at large multipliers. The local stability tends to the largest eigenvalue
 * of the symmetric part of the Jacobian as the horizon shrinks, and to the Floquet exponent `ln|lambda_max| / T` as the horizon grows. The local stability is
 * never negative. In place of the orbit, its {@link OrbitFactorization} may be given, and the orbit is then not integrated again. Throws a `RangeError` when
 * the horizon is not above 0 and finite.
 */
export function localStability(orbit: PeriodicOrbitLike | OrbitFactorization, times: ArrayLike<number>, options: { horizon?: number } = {}): Float64Array {
  return localStabilityComputing(orbit, times, horizonOf(orbit, options), false).next().value as Float64Array;
}

/**
 * The computation of {@link localStability} step by step, as a generator that returns the same values. It yields after each step of the integrator and at
 * each time, so that a page can call `next()` until its time for the frame is spent, and go on in the next frame.
 */
export function localStabilityStepwise(
  orbit: PeriodicOrbitLike | OrbitFactorization,
  times: ArrayLike<number>,
  options: { horizon?: number } = {},
): Generator<void, Float64Array> {
  return localStabilityComputing(orbit, times, horizonOf(orbit, options), true);
}

function* localStabilityComputing(
  orbit: PeriodicOrbitLike | Factorization,
  times: ArrayLike<number>,
  horizon: number,
  pauses: boolean,
): Generator<void, Float64Array> {
  const f = 'factors' in orbit ? orbit : yield* factorizing(orbit, pauses);
  const whole = Math.floor(horizon / f.period);
  const rest = Math.max(0, horizon - whole * f.period);
  const cycles: Float64Array[] = [];
  const out = new Float64Array(times.length);
  for (let i = 0; i < times.length; i++) {
    if (pauses) yield;
    let tau = wrap(times[i]!, f.period);
    const from = at(f, tau);
    let to = from;
    let turns = whole;
    if (rest > 0) {
      tau += rest;
      while (tau >= f.period) {
        tau -= f.period;
        turns++;
      }
      to = at(f, tau);
    }
    out[i] = logStretch(f, cycles, from.values.subarray(6), from.segment, to.values.subarray(6), to.segment, turns) / horizon;
  }
  return out;
}

/** The number of phases at equal steps over one period at which {@link localStabilityEnvelope} is computed by default. */
export const ENVELOPE_PHASES = 240;

export interface OrbitPhases {
  readonly period: number;
  readonly factors: Float64Array[];
  readonly matrices: Float64Array[];
  readonly segments: Int32Array;
}

export function* orbitPhasesStepwise(orbit: PeriodicOrbitLike | OrbitFactorization, count = ENVELOPE_PHASES): Generator<void, OrbitPhases> {
  const f = 'factors' in orbit ? orbit : yield* factorizing(orbit, true);
  const matrices: Float64Array[] = [];
  const segments = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const { values, segment } = at(f, (i * f.period) / count);
    matrices.push(values.slice(6));
    segments[i] = segment;
  }
  return { period: f.period, factors: f.factors, matrices, segments };
}

export function* envelopeStepwise(phases: OrbitPhases, periods: number): Generator<void, [number, number]> {
  const count = phases.matrices.length;
  const shift = Math.round(periods * count);
  if (!(shift >= 1 && shift < Infinity)) throw new RangeError(`the horizon of the local stability envelope is at least 1/${count} period, not ${periods}`);
  const horizon = (shift * phases.period) / count;
  const cycles: Float64Array[] = [];
  let [lo, hi] = [Infinity, -Infinity];
  for (let i = 0; i < count; i++) {
    yield;
    const j = (i + shift) % count;
    const turns = Math.floor((i + shift) / count);
    const value = logStretch(phases, cycles, phases.matrices[i]!, phases.segments[i]!, phases.matrices[j]!, phases.segments[j]!, turns) / horizon;
    lo = Math.min(lo, value);
    hi = Math.max(hi, value);
  }
  return [lo, hi];
}

/**
 * The least and the largest {@link localStability} of a periodic orbit at `phases` times at equal steps over one period, in TU⁻¹. The horizon is given in
 * `periods` of the orbit, 1 by default, and is rounded to a whole number of steps between the phases. With the default of {@link ENVELOPE_PHASES} phases,
 * every multiple of 1/16 period is a whole number of steps. At one period, the least value is never below the Floquet exponent `ln|lambda_max| / T`. The orbit
 * is integrated once, over one period. Throws a `RangeError` when the horizon is below one step between the phases.
 */
export function localStabilityEnvelope(orbit: PeriodicOrbitLike | OrbitFactorization, options: { periods?: number; phases?: number } = {}): [number, number] {
  const phases = drain(orbitPhasesStepwise(orbit, options.phases));
  return drain(envelopeStepwise(phases, options.periods ?? 1));
}

function drain<T>(steps: Generator<void, T>): T {
  for (;;) {
    const s = steps.next();
    if (s.done) return s.value;
  }
}

function unit(v: Float64Array): Float64Array {
  return scaled(v, norm(v));
}

function* iterating(
  start: Float64Array,
  cycle: (v: Float64Array) => Float64Array,
  pauses: boolean,
  mostIterations = MOST_ITERATIONS,
): Generator<void, Float64Array | null> {
  let v = unit(start);
  let change = Infinity;
  for (let iteration = 0; iteration < mostIterations; iteration++) {
    if (pauses) yield;
    let w = cycle(v);
    let dot = 0;
    for (let i = 0; i < 6; i++) dot += w[i]! * v[i]!;
    if (dot < 0) w = w.map((x) => -x);
    change = 0;
    for (let i = 0; i < 6; i++) change += (w[i]! - v[i]!) * (w[i]! - v[i]!);
    v = w;
    change = Math.sqrt(change);
    if (change < CONVERGED) return v;
  }
  return change < ACCEPTED ? v : null;
}

function largestColumn(matrix: Float64Array): Float64Array {
  let best = 0;
  let largest = -1;
  for (let j = 0; j < 6; j++) {
    let sum = 0;
    for (let i = 0; i < 6; i++) sum += matrix[6 * i + j]! * matrix[6 * i + j]!;
    if (sum > largest) {
      largest = sum;
      best = j;
    }
  }
  return Float64Array.from({ length: 6 }, (_, i) => matrix[6 * i + best]!);
}

function anchored(v: Float64Array): boolean {
  const position = Math.hypot(v[0]!, v[1]!, v[2]!);
  const whole = norm(v);
  for (let i = 0; i < 6; i++) {
    const zero = 1e-9 * (i < 3 ? position : whole);
    if (Math.abs(v[i]!) > zero) return v[i]! > 0;
  }
  return true;
}

function normalized(v: Float64Array): Float64Array {
  const position = Math.hypot(v[0]!, v[1]!, v[2]!);
  const whole = norm(v);
  return scaled(v, position < 1e-3 * whole ? whole : position);
}

function* directions(
  f: Factorization,
  stable: boolean,
  sign: number,
  pauses: boolean,
  mostIterations = MOST_ITERATIONS,
): Generator<void, Float64Array[] | null> {
  const m = f.factors.length;
  const inverses = stable ? f.factors.map(inverse) : [];
  const cycle = (v: Float64Array): Float64Array => {
    if (stable) for (let k = m - 1; k >= 0; k--) v = unit(times(inverses[k]!, v));
    else for (let k = 0; k < m; k++) v = unit(times(f.factors[k]!, v));
    return v;
  };
  const monodromyMatrix = cyclic(f, 0);
  const first = yield* iterating(largestColumn(stable ? inverse(monodromyMatrix) : monodromyMatrix), cycle, pauses, mostIterations);
  if (first === null) return null;
  const nodes = [first];
  if (stable) {
    let v: Float64Array = first.map((x) => sign * x);
    const backward: Float64Array[] = [];
    for (let k = m - 1; k >= 1; k--) {
      v = unit(times(inverses[k]!, v));
      backward.unshift(v);
    }
    nodes.push(...backward);
  } else for (let k = 0; k + 1 < m; k++) nodes.push(unit(times(f.factors[k]!, nodes[k]!)));
  return anchored(first) ? nodes : nodes.map((v) => v.map((x) => -x));
}

function dominant(matrix: Float64Array): { status: ManifoldStarts['status']; multiplier: number } {
  const [re, im] = multipliers(matrix)[0]!;
  const modulus = Math.hypot(re, im);
  if (modulus < 1 + NEARLY_STABLE) return { status: 'stable', multiplier: modulus };
  if (im !== 0) return { status: 'krein', multiplier: modulus };
  return { status: re < 0 ? 'mobius' : 'hyperbolic', multiplier: re };
}

function* phasing(f: Factorization, count: number, pauses: boolean): Generator<void, number[]> {
  const parts = 8;
  const time: number[] = [0];
  const length: number[] = [0];
  let previous = f.state;
  for (let j = 0; j < f.steps; j++) {
    if (pauses) yield;
    const page = f.dense[j >> 8]!;
    const start = STRIDE * (j & 255);
    for (let p = 1; p <= parts; p++) {
      const theta = p / parts;
      const point = [0, 1, 2].map((i) => denseValue(f.dense, 42, j, theta, i));
      length.push(length.at(-1)! + Math.hypot(point[0]! - previous[0]!, point[1]! - previous[1]!, point[2]! - previous[2]!));
      time.push(page[start]! + theta * page[start + 1]!);
      previous = Float64Array.from(point);
    }
  }
  const total = length.at(-1)!;
  const out: number[] = [];
  let r = 0;
  for (let i = 0; i < count; i++) {
    const target = (i * total) / count;
    while (length[r + 1]! < target) r++;
    const span = length[r + 1]! - length[r]!;
    out.push(span > 0 ? time[r]! + ((target - length[r]!) / span) * (time[r + 1]! - time[r]!) : time[r]!);
  }
  return out;
}

/**
 * The starts of the manifold arcs of a periodic orbit, `count` per branch, at base points spaced at equal arc length along the orbit from its initial state,
 * with the offset `offset` in DU. The stable and the unstable direction are found by power iteration through the state transition matrices of the segments
 * between the nodes, and carried along the orbit with the state transition matrix. Each direction is scaled to a unit position part, or to a unit state when
 * its position part is below 1e-3 of the state. Its sign is chosen at the phase 0, so that the first nonzero component of the position part, in the order x,
 * y, and z, is positive.
 */
export function manifoldStarts(orbit: PeriodicOrbitLike, options: { count?: number; offset?: number } = {}): ManifoldStarts {
  return starting(orbit, options, false).next().value as ManifoldStarts;
}

/**
 * The computation of {@link manifoldStarts} step by step, as a generator that returns the same starts. It yields after each step of the integrator and each
 * power iteration, and along the orbit, so that a page can call `next()` until its time for the frame is spent, and go on in the next frame.
 */
export function manifoldStartsStepwise(orbit: PeriodicOrbitLike, options: { count?: number; offset?: number } = {}): Generator<void, ManifoldStarts> {
  return starting(orbit, options, true);
}

export function* starting(
  orbit: PeriodicOrbitLike,
  options: { count?: number; offset?: number },
  pauses: boolean,
  mostIterations = MOST_ITERATIONS,
): Generator<void, ManifoldStarts> {
  const count = options.count ?? 24;
  const offset = options.offset ?? MANIFOLD_OFFSET;
  const f = yield* factorizing(orbit, pauses);
  if (!f.factors.every((m) => symplecticDefect(m) <= SYMPLECTIC_TOLERANCE)) return { status: 'unconverged', multiplier: NaN, period: f.period, starts: [] };
  const { status, multiplier } = dominant(cyclic(f, 0));
  const none = (status: ManifoldStarts['status'], value = multiplier): ManifoldStarts => ({ status, multiplier: value, period: f.period, starts: [] });
  if (status !== 'hyperbolic' && status !== 'mobius') return none(status);
  const sign = multiplier < 0 ? -1 : 1;
  const stableNodes = yield* directions(f, true, sign, pauses, mostIterations);
  if (stableNodes === null) return none('stable', Math.abs(multiplier));
  const unstableNodes = yield* directions(f, false, sign, pauses, mostIterations);
  if (unstableNodes === null) return none('stable', Math.abs(multiplier));
  const taus = yield* phasing(f, count, pauses);
  const points = taus.map((tau) => at(f, tau));
  const starts: ManifoldStart[] = [];
  for (const branch of BRANCHES) {
    const nodes = branch[1] === 's' ? stableNodes : unstableNodes;
    const side = branch[2] === '+' ? offset : -offset;
    taus.forEach((phase, i) => {
      const { values, segment } = points[i]!;
      const direction = normalized(times(values.subarray(6), nodes[segment]!));
      starts.push({ branch, phase, state: Float64Array.from({ length: 6 }, (_, c) => values[c]! + side * direction[c]!) });
    });
  }
  return { status, multiplier, period: f.period, starts };
}

function planarHessian(point: ArrayLike<number>, mu: number): [number, number, number] {
  const x1 = point[0]! + mu;
  const x2 = point[0]! - 1 + mu;
  const py = point[1]!;
  const r1 = x1 * x1 + py * py;
  const r2 = x2 * x2 + py * py;
  const g1 = (1 - mu) / (r1 * Math.sqrt(r1));
  const g2 = mu / (r2 * Math.sqrt(r2));
  const h1 = (3 * g1) / r1;
  const h2 = (3 * g2) / r2;
  return [1 - g1 - g2 + h1 * x1 * x1 + h2 * x2 * x2, (h1 * x1 + h2 * x2) * py, 1 - g1 - g2 + (h1 + h2) * py * py];
}

function eigenvector(re: number, im: number, uxx: number, uxy: number): [Float64Array, Float64Array] {
  const xRe = uxy + 2 * re;
  const xIm = 2 * im;
  const yRe = re * re - im * im - uxx;
  const yIm = 2 * re * im;
  return [Float64Array.of(xRe, yRe, 0, re * xRe - im * xIm, re * yRe - im * yIm, 0), Float64Array.of(xIm, yIm, 0, re * xIm + im * xRe, re * yIm + im * yRe, 0)];
}

function orthogonalAxes(a: Float64Array, b: Float64Array): [Float64Array, Float64Array] {
  let aa = 0;
  let bb = 0;
  let ab = 0;
  for (let i = 0; i < 6; i++) {
    aa += a[i]! * a[i]!;
    bb += b[i]! * b[i]!;
    ab += a[i]! * b[i]!;
  }
  const phi = -Math.atan2(2 * ab, aa - bb) / 2;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  let major = a.map((x, i) => cos * x - sin * b[i]!);
  let minor = a.map((x, i) => sin * x + cos * b[i]!);
  if (norm(minor) > norm(major)) [major, minor] = [minor, major.map((x) => -x)];
  if (!anchored(major)) [major, minor] = [major.map((x) => -x), minor.map((x) => -x)];
  const position = Math.hypot(major[0]!, major[1]!, major[2]!);
  const by = position < 1e-3 * norm(major) ? norm(major) : position;
  return [scaled(major, by), scaled(minor, by)];
}

/**
 * The starts of the manifold arcs of the libration point `point` of the mass ratio `massRatio`, from the eigenvectors of the planar linearized equations of
 * motion, with the offset `offset` in DU. At L1 to L3, four starts are given at the phase 0. At L4 and L5 above {@link ROUTH_MASS_RATIO}, `count` starts of
 * `Ws+` and of `Wu+` are placed on a circle in the plane of the real and the imaginary part of each complex eigenvector. Below it, the status is `stable` and
 * starts are not given. Throws when the point is not 1, 2, 3, 4, or 5.
 */
export function equilibriumStarts(massRatio: number, point: 1 | 2 | 3 | 4 | 5, options: { count?: number; offset?: number } = {}): ManifoldStarts {
  if (![1, 2, 3, 4, 5].includes(point)) throw new Error(`a libration point is 1, 2, 3, 4, or 5, not ${point}`);
  const count = options.count ?? 24;
  const offset = options.offset ?? MANIFOLD_OFFSET;
  const base = Float64Array.of(...librationPoints(massRatio)[point - 1]!, 0, 0, 0);
  const [uxx, uxy, uyy] = planarHessian(base, massRatio);
  const b = 4 - uxx - uyy;
  const c = uxx * uyy - uxy * uxy;
  const discriminant = b * b - 4 * c;
  const shifted = (direction: Float64Array, side: number) => base.map((x, i) => x + side * direction[i]!);
  if (point <= 3) {
    const root = Math.sqrt(discriminant);
    const lambda = Math.sqrt((-b + root) / 2);
    const omega = Math.sqrt((b + root) / 2);
    const period = (2 * Math.PI) / omega;
    const stable = eigenvector(-lambda, 0, uxx, uxy)[0];
    const unstable = eigenvector(lambda, 0, uxx, uxy)[0];
    const direction = (v: Float64Array) => normalized(anchored(v) ? v : v.map((x) => -x));
    const starts = BRANCHES.map((branch) => ({
      branch,
      phase: 0,
      state: shifted(direction(branch[1] === 's' ? stable : unstable), branch[2] === '+' ? offset : -offset),
    }));
    return { status: 'hyperbolic', multiplier: Math.exp(lambda * period), period, starts };
  }
  if (!(massRatio > ROUTH_MASS_RATIO)) {
    const omega = Math.sqrt((b + Math.sqrt(Math.max(0, discriminant))) / 2);
    return { status: 'stable', multiplier: 1, period: (2 * Math.PI) / omega, starts: [] };
  }
  const [alpha, beta] = complexSqrt(-b / 2, Math.sqrt(Math.max(0, -discriminant)) / 2);
  const period = (2 * Math.PI) / beta;
  const starts: ManifoldStart[] = [];
  for (const branch of ['Ws+', 'Wu+'] as const) {
    const [major, minor] = orthogonalAxes(...eigenvector(branch === 'Wu+' ? alpha : -alpha, beta, uxx, uxy));
    for (let i = 0; i < count; i++) {
      const angle = (2 * Math.PI * i) / count;
      const direction = major.map((x, c) => Math.cos(angle) * x + Math.sin(angle) * minor[c]!);
      starts.push({ branch, phase: angle / beta, state: shifted(direction, offset) });
    }
  }
  return { status: 'spiral', multiplier: Math.exp(alpha * period), period, starts };
}

function reflected(values: ArrayLike<number>): Float64Array {
  return Float64Array.from(values, (x, i) => (i % 2 === 1 ? -x : x));
}

/**
 * The manifold arc of a start, propagated over the positive duration `duration` in TU, with the steps of {@link propagate}. A stable branch is propagated
 * backward in time through the time reversal of the CR3BP, in which y, vx, vz, and t are negated. After each step, the arc is stopped within `radii[0]` of the
 * primary or `radii[1]` of the secondary in DU, where 0 turns the test off, beyond `escape` from the origin, or at the duration. A step that falls below 1e-14
 * of the time within 0.01 DU of a body is reported as a stop at that body. Throws when the duration is not positive and finite, or when the step falls
 * elsewhere.
 */
export function manifoldArc(
  start: ManifoldStart,
  massRatio: number,
  duration: number,
  options: { radii?: readonly [number, number]; escape?: number; rtol?: number; atol?: number } = {},
): ManifoldArc {
  return arcing(start, massRatio, duration, options, false).next().value as ManifoldArc;
}

/** The computation of {@link manifoldArc} step by step, as a generator that returns the same arc. It yields after each step of the integrator. */
export function manifoldArcStepwise(
  start: ManifoldStart,
  massRatio: number,
  duration: number,
  options: { radii?: readonly [number, number]; escape?: number; rtol?: number; atol?: number } = {},
): Generator<void, ManifoldArc> {
  return arcing(start, massRatio, duration, options, true);
}

function* arcing(
  start: ManifoldStart,
  massRatio: number,
  duration: number,
  options: NonNullable<Parameters<typeof manifoldArc>[3]>,
  pauses: boolean,
): Generator<void, ManifoldArc> {
  const stable = start.branch[1] === 's';
  const [primary, secondary] = options.radii ?? [0, 0];
  const escape = options.escape ?? MANIFOLD_ESCAPE;
  const mu = massRatio;
  const y = stable ? reflected(start.state) : Float64Array.from(start.state);
  const time = [0];
  const states = Array.from(y);
  const distances = (y: ArrayLike<number>) => {
    const s = y[1]! * y[1]! + y[2]! * y[2]!;
    return [Math.sqrt((y[0]! + mu) ** 2 + s), Math.sqrt((y[0]! - 1 + mu) ** 2 + s), Math.sqrt(y[0]! * y[0]! + s)] as const;
  };
  let stop: ManifoldArc['stop'] = 'time';
  const after: AfterStep = (y, t) => {
    time.push(t);
    states.push(...y);
    const [rho1, rho2, r] = distances(y);
    if (rho1 <= primary) stop = 'primary';
    else if (rho2 <= secondary) stop = 'secondary';
    else if (r > escape) stop = 'escape';
    return stop === 'time' ? 'go' : 'stop';
  };
  try {
    yield* integrating(y, derivative, mu, duration, options.rtol ?? INTEGRATOR_TOLERANCE, options.atol ?? INTEGRATOR_TOLERANCE, 0, after, pauses);
  } catch (error) {
    if (!(error instanceof Error && error.message.startsWith('the step of the integrator'))) throw error;
    const [rho1, rho2] = distances(states.slice(-6));
    if (Math.min(rho1, rho2) > COLLISION) throw error;
    stop = rho1 <= rho2 ? 'primary' : 'secondary';
  }
  return {
    branch: start.branch,
    phase: start.phase,
    state: Float64Array.from(start.state),
    time: Float64Array.from(time, (t) => (stable ? -t : t)),
    states: stable ? reflected(states) : Float64Array.from(states),
    stop,
  };
}
