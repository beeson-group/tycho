import { LOCAL_STABILITY, localStabilityStepwise, type PeriodicOrbitLike } from '../cr3bp.js';
import type { Color, ColorSpec, Overlay } from '../scene.js';
import { colormap } from './colormaps.js';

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
 * machines. `update` is called once the values are computed.
 */
export class LocalStabilityComputation {
  /** The values of the local stability in TU⁻¹, or null until they are computed. */
  values: Float64Array | null = null;
  /** Whether the values are computed, or the computation was canceled. */
  done = false;
  private readonly steps: Generator<void, Float64Array>;
  private readonly chunk: number;
  private frame = 0;

  constructor(
    orbit: PeriodicOrbitLike,
    times: ArrayLike<number>,
    options: LocalStabilityComputationOptions,
    private readonly update: (computation: LocalStabilityComputation) => void,
  ) {
    this.steps = localStabilityStepwise(orbit, times, options);
    this.chunk = options.chunk ?? 8;
    this.frame = requestAnimationFrame(() => this.step());
  }

  /** Stops the computation. `update` is not called again. */
  cancel(): void {
    cancelAnimationFrame(this.frame);
    this.done = true;
  }

  private step(): void {
    if (this.done) return;
    const end = performance.now() + this.chunk;
    let s;
    do s = this.steps.next();
    while (!s.done && performance.now() < end);
    if (!s.done) {
      this.frame = requestAnimationFrame(() => this.step());
      return;
    }
    this.values = s.value;
    this.done = true;
    this.update(this);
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
  const colors = Array.from({ length: n }, (_, k) => hex(colormap(LOCAL_STABILITY.colormap, (lo * (n - 1 - k) + hi * k) / (n - 1))));
  return { label, colormap: colors as [Color, Color, ...Color[]], ...(toggle === undefined ? {} : { toggle }) };
}
