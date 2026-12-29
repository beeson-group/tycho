import {
  ENVELOPE_PHASES,
  LOCAL_STABILITY,
  envelopeStepwise,
  factorizationStepwise,
  localStabilityStepwise,
  orbitPhasesStepwise,
  type OrbitFactorization,
  type OrbitPhases,
  type PeriodicOrbitLike,
} from '../cr3bp.js';
import type { Color, ColorSpec, Overlay } from '../scene.js';
import { colormap } from './colormaps.js';
import { PALETTES } from './colors.js';

const LEGEND_COLORS = 8;

/**
 * The options of a {@link LocalStabilityComputation}: the `horizon` in TU, which defaults to one period, and the time per animation frame in `chunk` ms.
 */
export interface LocalStabilityComputationOptions {
  horizon?: number;
  chunk?: number;
}

/**
 * The local stability of a periodic orbit at `times` in TU, computed in steps of `chunk` ms per animation frame, so that the page stays responsive on slow
 * machines. `update` is called once the values are computed. The orbit is integrated once. When the horizon is set again, the values are computed again from
 * the kept factorization, and `update` is called again.
 */
export class LocalStabilityComputation {
  /** The values of the local stability in TU⁻¹ at the horizon of the last `update`, or null until they are computed. */
  values: Float64Array | null = null;
  /** Whether the values are computed at the horizon, or the computation was canceled. */
  done = false;
  private readonly factoring: Generator<void, OrbitFactorization>;
  private factorization: OrbitFactorization | null = null;
  private steps: Generator<void, Float64Array> | null = null;
  private options: { horizon?: number };
  private readonly chunk: number;
  private canceled = false;
  private frame = 0;

  constructor(
    private readonly orbit: PeriodicOrbitLike,
    private readonly times: ArrayLike<number>,
    options: LocalStabilityComputationOptions,
    private readonly update: (computation: LocalStabilityComputation) => void,
  ) {
    this.options = this.checked(options.horizon);
    this.factoring = factorizationStepwise(orbit);
    this.chunk = options.chunk ?? 8;
    this.frame = requestAnimationFrame(() => this.step());
  }

  /** The horizon in TU, or undefined for one period. Setting it computes the values again without integrating the orbit again. */
  get horizon(): number | undefined {
    return this.options.horizon;
  }

  set horizon(horizon: number | undefined) {
    const options = this.checked(horizon);
    if (this.canceled || horizon === this.options.horizon) return;
    this.options = options;
    this.steps = null;
    if (!this.done) return;
    this.done = false;
    this.frame = requestAnimationFrame(() => this.step());
  }

  private checked(horizon: number | undefined): { horizon?: number } {
    const options = horizon === undefined ? {} : { horizon };
    localStabilityStepwise(this.orbit, [], options);
    return options;
  }

  /** The size of the kept factorization in bytes, which is 0 until the orbit is integrated. */
  get bytes(): number {
    return this.factorization?.dense.reduce((sum, page) => sum + page.byteLength, 0) ?? 0;
  }

  /** Stops the computation, and drops the factorization. `update` is not called again. */
  cancel(): void {
    cancelAnimationFrame(this.frame);
    this.canceled = true;
    this.done = true;
    this.factorization = null;
    this.steps = null;
  }

  private step(): void {
    if (this.canceled) return;
    const end = performance.now() + this.chunk;
    let finished = false;
    do {
      if (this.factorization === null) {
        const s = this.factoring.next();
        if (s.done) this.factorization = s.value;
        continue;
      }
      this.steps ??= localStabilityStepwise(this.factorization, this.times, this.options);
      const s = this.steps.next();
      if (s.done) {
        this.values = s.value;
        finished = true;
      }
    } while (!finished && performance.now() < end);
    if (!finished) {
      this.frame = requestAnimationFrame(() => this.step());
      return;
    }
    this.done = true;
    this.update(this);
  }
}

/**
 * The {@link localStabilityEnvelope} of each orbit of `orbits` in their order, at the horizon `periods` of each orbit, computed in steps of `chunk` ms per
 * animation frame. `update` is called after each frame in which the envelope of an orbit is computed. Each orbit is integrated once. When `periods` is set again, the
 * envelopes are computed again in the same order without integrating the orbits again.
 */
export class LocalStabilityEnvelopeComputation {
  /**
   * The least local stability along each orbit in TU⁻¹, NaN until it is computed. After a change of `periods`, the values of the former horizon are kept
   * until every envelope is computed at the new one.
   */
  readonly lows: Float64Array;
  /** The largest local stability along each orbit in TU⁻¹, kept like `lows`. */
  readonly highs: Float64Array;
  /** The number of orbits, from the first, whose envelopes are computed at `periods`. */
  computed = 0;
  private readonly phases: (OrbitPhases | null)[];
  private readonly orbitSteps: (Generator<void, OrbitPhases> | null)[];
  private steps: Generator<void, [number, number]> | null = null;
  private next: [Float64Array, Float64Array] | null = null;
  private horizon: number;
  private readonly chunk: number;
  private canceled = false;
  private frame = 0;

  constructor(
    private readonly orbits: readonly PeriodicOrbitLike[],
    options: { periods?: number; chunk?: number },
    private readonly update: (computation: LocalStabilityEnvelopeComputation) => void,
  ) {
    this.lows = new Float64Array(orbits.length).fill(NaN);
    this.highs = new Float64Array(orbits.length).fill(NaN);
    this.phases = orbits.map(() => null);
    this.orbitSteps = orbits.map(() => null);
    this.horizon = this.checked(options.periods ?? 1);
    this.chunk = options.chunk ?? 8;
    this.frame = requestAnimationFrame(() => this.step());
  }

  /** The horizon in periods of each orbit. Setting it computes the envelopes again from the first orbit. */
  get periods(): number {
    return this.horizon;
  }

  set periods(periods: number) {
    const horizon = this.checked(periods);
    if (this.canceled || horizon === this.horizon) return;
    const running = this.computed < this.orbits.length;
    this.horizon = horizon;
    this.computed = 0;
    this.steps = null;
    this.next = this.lows.some((v) => !Number.isNaN(v)) ? [this.lows.map(() => NaN), this.highs.map(() => NaN)] : null;
    if (!running) this.frame = requestAnimationFrame(() => this.step());
  }

  private checked(periods: number): number {
    if (!(Math.round(periods * ENVELOPE_PHASES) >= 1 && periods < Infinity))
      throw new RangeError(`the horizon of the envelope is at least 1/${ENVELOPE_PHASES} period, not ${periods}`);
    return periods;
  }

  /** Stops the computation. `update` is not called again. */
  cancel(): void {
    cancelAnimationFrame(this.frame);
    this.canceled = true;
    this.steps = null;
  }

  private step(): void {
    if (this.canceled) return;
    const end = performance.now() + this.chunk;
    let changed = false;
    while (this.computed < this.orbits.length && performance.now() < end) {
      const k = this.computed;
      const phases = this.phases[k];
      if (phases === null) {
        this.orbitSteps[k] ??= orbitPhasesStepwise(this.orbits[k]!);
        const s = this.orbitSteps[k].next();
        if (s.done) {
          this.phases[k] = s.value;
          this.orbitSteps[k] = null;
        }
        continue;
      }
      this.steps ??= envelopeStepwise(phases, this.horizon);
      const s = this.steps.next();
      if (!s.done) continue;
      const [lows, highs] = this.next ?? [this.lows, this.highs];
      [lows[k], highs[k]] = s.value;
      this.steps = null;
      this.computed++;
      changed ||= this.next === null;
    }
    if (this.next !== null && this.computed === this.orbits.length) {
      this.lows.set(this.next[0]);
      this.highs.set(this.next[1]);
      this.next = null;
      changed = true;
    }
    if (this.computed < this.orbits.length) this.frame = requestAnimationFrame(() => this.step());
    if (changed) this.update(this);
  }
}

function* overHorizons(orbit: PeriodicOrbitLike, times: ArrayLike<number>, horizons: readonly number[]): Generator<void, [Float64Array, Float64Array]> {
  const factorization = yield* factorizationStepwise(orbit);
  const lows = new Float64Array(times.length).fill(Infinity);
  const highs = new Float64Array(times.length).fill(-Infinity);
  for (const horizon of horizons) {
    const values = yield* localStabilityStepwise(factorization, times, { horizon });
    for (let i = 0; i < values.length; i++) {
      lows[i] = Math.min(lows[i]!, values[i]!);
      highs[i] = Math.max(highs[i]!, values[i]!);
    }
  }
  return [lows, highs];
}

/**
 * The least and the largest {@link localStability} of a periodic orbit over the horizons `horizons` in TU at each of the times `times` in TU, computed in steps
 * of `chunk` ms per animation frame. `update` is called once they are computed. The orbit is integrated once.
 */
export class LocalStabilityHorizonsComputation {
  /** The least local stability at each time in TU⁻¹, or null until it is computed. */
  lows: Float64Array | null = null;
  /** The largest local stability at each time in TU⁻¹, or null until it is computed. */
  highs: Float64Array | null = null;
  /** Whether the values are computed, or the computation was canceled. */
  done = false;
  private readonly steps: Generator<void, [Float64Array, Float64Array]>;
  private readonly chunk: number;
  private frame = 0;

  constructor(
    orbit: PeriodicOrbitLike,
    times: ArrayLike<number>,
    horizons: readonly number[],
    options: { chunk?: number },
    private readonly update: (computation: LocalStabilityHorizonsComputation) => void,
  ) {
    for (const horizon of horizons) localStabilityStepwise(orbit, [], { horizon });
    this.steps = overHorizons(orbit, times, horizons);
    this.chunk = options.chunk ?? 8;
    this.frame = requestAnimationFrame(() => this.step());
  }

  /** Stops the computation. `update` is not called again. */
  cancel(): void {
    cancelAnimationFrame(this.frame);
    this.done = true;
  }

  private step(): void {
    const end = performance.now() + this.chunk;
    do {
      const s = this.steps.next();
      if (!s.done) continue;
      [this.lows, this.highs] = s.value;
      this.done = true;
      this.update(this);
      return;
    } while (performance.now() < end);
    this.frame = requestAnimationFrame(() => this.step());
  }
}

/**
 * The range of the colormap of the local stability over the values `values`, in TU⁻¹. The range is centered on the middle of the values, and its span is at
 * least 5% of their mean, so that small variations along a nearly uniform orbit are not stretched over the whole colormap. When every value is 0, the range
 * is [-1, 1]. With `time`, the length of one TU in another time unit, e.g. in days, the range is given per this unit.
 */
export function localStabilityRange(values: ArrayLike<number>, time = 1): [number, number] {
  let [lo, hi, sum] = [Infinity, -Infinity, 0];
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
    sum += v;
  }
  const half = Math.max(hi - lo, (LOCAL_STABILITY.span * sum) / values.length) / 2 || 1;
  return [((lo + hi) / 2 - half) / time, ((lo + hi) / 2 + half) / time];
}

/**
 * The color of a trajectory layer by the local stability over the range `range`, e.g. of {@link localStabilityRange}, in the part of the colormap used in
 * the theme `theme`. The set of the layer has the local stability as a channel named `LOCAL_STABILITY.label`.
 */
export function localStabilityColor(range: readonly [number, number], theme: 'dark' | 'light'): Extract<ColorSpec, { channel: string; colormap: unknown }> {
  const [lo, hi] = LOCAL_STABILITY.truncate[theme];
  return { channel: LOCAL_STABILITY.label, colormap: LOCAL_STABILITY.colormap, range: [range[0], range[1]], truncate: [lo, hi] };
}

/**
 * The entry with the label `label` of a legend overlay for a layer colored by {@link localStabilityColor} in the theme `theme`, displayed as a bar of the
 * part of the colormap used in this theme. With `toggle`, the entry is the hide/show button of this toggle input.
 */
export function localStabilityLegend(theme: 'dark' | 'light', label: string, toggle?: string): Extract<Overlay, { kind: 'legend' }>['entries'][number] {
  const [lo, hi] = LOCAL_STABILITY.truncate[theme];
  const n = LEGEND_COLORS;
  const byte = (c: number) => Math.round(c * 255);
  const hex = (rgb: number[]) => `#${rgb.map((c) => byte(c).toString(16).padStart(2, '0')).join('')}`;
  const colors = Array.from({ length: n }, (_, k) =>
    hex(colormap(LOCAL_STABILITY.colormap, (lo * (n - 1 - k) + hi * k) / (n - 1), undefined, PALETTES[theme].background)),
  );
  return { label, colormap: colors as [Color, Color, ...Color[]], ...(toggle === undefined ? {} : { toggle }) };
}
