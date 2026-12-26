import {
  LIBRATION_POINTS,
  equilibriumStarts,
  MANIFOLD_OFFSET,
  manifoldArcStepwise,
  manifoldStartsStepwise,
  ROUTH_MASS_RATIO,
  type ManifoldArc,
  type ManifoldBranch,
  type ManifoldStart,
  type ManifoldStarts,
  type PeriodicOrbit,
} from '../cr3bp.js';
import type { ManifoldKind, ManifoldPick, ManifoldSource, ManifoldStatus } from './manifolds.js';

/**
 * The status lines of a `<tycho-manifolds>` for each linear stability without arcs, for a source without a member, while the starts are computed, and for
 * arcs whose step failed.
 */
export const MANIFOLD_STATUS = {
  krein: { label: 'Krein quartet', info: 'Four multipliers of the orbit are complex and off the unit circle.' },
  stable: { label: 'Linearly stable', info: 'Every multiplier of the orbit is within 1e-3 of the unit circle.' },
  unconverged: { label: 'Not converged', info: 'The state transition matrix is not symplectic within 1e-6.' },
  empty: { label: 'No member in range' },
  computing: { label: 'Computing' },
  failed: { label: 'Failed', info: 'The step of the integrator became too small away from both bodies.' },
} as const satisfies Record<string, ManifoldStatus>;

/** The libration points whose manifolds can be shown. */
export const MANIFOLD_POINTS = [1, 2, 3, 4, 5] as const;

/** The sources of a `<tycho-manifolds>`: the current member, and the libration points, of which L4 and L5 are disabled up to {@link ROUTH_MASS_RATIO}. */
export function manifoldSources(massRatio: number): ManifoldSource[] {
  const spiral = massRatio > ROUTH_MASS_RATIO;
  return [
    { value: 'member', label: 'Member' },
    ...MANIFOLD_POINTS.map((k) => ({ value: `L${k}`, label: LIBRATION_POINTS.names[k - 1]!, disabled: k > 3 && !spiral })),
  ];
}

/** The least and the largest number of periods of the longest duration of the manifolds. */
export const MANIFOLD_PERIODS = [6, 15] as const;

/**
 * The longest duration of the manifolds in whole periods, given the `multiplier` by which an arc grows per period: the periods in which
 * {@link MANIFOLD_OFFSET} grows to 1 DU, within {@link MANIFOLD_PERIODS}.
 */
export function manifoldPeriods(multiplier: number): number {
  const [least, most] = MANIFOLD_PERIODS;
  return Math.max(least, Math.min(most, Math.ceil(Math.log(1 / MANIFOLD_OFFSET) / Math.log(Math.abs(multiplier)))));
}

/** What the manifolds are computed for: a periodic `orbit`, or the libration `point` of the system of mass ratio `massRatio`. */
export type ManifoldOrigin = { orbit: PeriodicOrbit } | { massRatio: number; point: (typeof MANIFOLD_POINTS)[number] };

/**
 * The options of a {@link ManifoldComputation}: the arc `count` per branch, the `offset` in DU, the `radii` of the primary and the secondary in DU at which an
 * arc stops, the duration in `periods` of the orbit or a function that gives it
 * from the multiplier of the largest modulus, e.g. {@link manifoldPeriods}, the time per animation frame in `chunk` ms, the least time between two updates in `push` ms, and the
 * `tolerance` of the integrator of the arcs.
 */
export interface ManifoldComputationOptions {
  count: number;
  offset: number;
  radii: readonly [number, number];
  periods?: number | ((multiplier: number) => number);
  chunk?: number;
  push?: number;
  tolerance?: number;
}

const digits = (n: number) => String(n).padStart(3, '0');

/** A manifold arc of a {@link ManifoldComputation}, whose `stop` is null until it is computed, when it holds only its start. */
export type ComputedManifoldArc = Omit<ManifoldArc, 'stop'> & { stop: ManifoldArc['stop'] | null };

/**
 * The manifold arcs of an orbit or of a libration point, computed in steps of `chunk` ms per animation frame, so that the page stays responsive on slow
 * machines. `update` is called at most every `push` ms while the arcs are computed, and once at the end. Until an arc is computed, it holds only its start.
 */
export class ManifoldComputation {
  /** The arcs, one per start, in the order of the starts. */
  arcs: ComputedManifoldArc[] = [];
  /** The kind of source, which decides the controls that apply. */
  kind: ManifoldKind = 'none';
  /** The period of the orbit, or of the linear motion about the point, in TU. */
  period: number;
  /** The duration of the arcs in periods, final once the starts are computed. */
  periods: number = MANIFOLD_PERIODS[0];
  /** The status line, or null when every arc is computed. */
  status: ManifoldStatus | null = null;
  /** Whether every arc is computed. */
  done = false;
  /** The number of arcs computed, including those that failed. */
  integrations = 0;
  private starts: ManifoldStart[] | null = null;
  private monodromy: Generator<void, ManifoldStarts> | null = null;
  private arc: Generator<void, ManifoldArc> | null = null;
  private next = 0;
  private failed = 0;
  private pushed = performance.now();
  private frame = 0;
  private readonly massRatio: number;

  constructor(
    private readonly origin: ManifoldOrigin,
    private readonly options: ManifoldComputationOptions,
    private readonly update: (computation: ManifoldComputation) => void,
  ) {
    if (typeof options.periods === 'number') this.periods = options.periods;
    if ('point' in origin) {
      this.massRatio = origin.massRatio;
      this.period = 1;
      this.adopt(equilibriumStarts(origin.massRatio, origin.point, options), origin.point <= 3 ? 'collinear' : 'spiral');
    } else {
      this.massRatio = origin.orbit.mass_ratio;
      this.period = origin.orbit.period;
      this.status = MANIFOLD_STATUS.computing;
    }
    this.frame = requestAnimationFrame(() => (this.frame = requestAnimationFrame(() => this.step())));
  }

  /** Stops the computation. `update` is not called again. */
  cancel(): void {
    cancelAnimationFrame(this.frame);
    this.done = true;
  }

  private adopt(found: ManifoldStarts, kind?: ManifoldKind): void {
    this.starts = found.starts;
    this.period = found.period;
    if (typeof this.options.periods === 'function' && found.starts.length > 0) this.periods = this.options.periods(found.multiplier);
    this.kind = kind ?? ({ hyperbolic: 'orbit', mobius: 'mobius' } as Record<string, ManifoldKind>)[found.status] ?? 'none';
    if (found.starts.length === 0) this.status = (MANIFOLD_STATUS as Record<string, ManifoldStatus>)[found.status] ?? null;
    this.arcs = found.starts.map((start) => ({
      ...start,
      time: Float64Array.of(0, 1e-9),
      states: Float64Array.of(...start.state, ...start.state),
      stop: null,
    }));
  }

  private step(): void {
    if (this.done) return;
    const end = performance.now() + (this.options.chunk ?? 8);
    if (this.starts === null) {
      this.monodromy ??= manifoldStartsStepwise((this.origin as { orbit: PeriodicOrbit }).orbit, this.options);
      let s;
      do s = this.monodromy.next();
      while (!s.done && performance.now() < end);
      if (s.done) this.adopt(s.value);
      this.frame = requestAnimationFrame(() => this.step());
      return;
    }
    const tolerance = this.options.tolerance ?? 1e-10;
    const options = { radii: this.options.radii, rtol: tolerance, atol: tolerance };
    while (this.next < this.starts.length && performance.now() < end) {
      this.arc ??= manifoldArcStepwise(this.starts[this.next]!, this.massRatio, this.periods * this.period, options);
      try {
        let s;
        do s = this.arc.next();
        while (!s.done && performance.now() < end);
        if (!s.done) break;
        this.arcs[this.next] = s.value;
      } catch {
        this.failed++;
      }
      this.arc = null;
      this.integrations++;
      this.next++;
    }
    const total = this.starts.length;
    this.done = this.next >= total;
    if (total > 0) {
      const failed = this.failed > 0 ? { ...MANIFOLD_STATUS.failed, label: `Failed ${digits(this.failed)}/${digits(total)}` } : null;
      this.status = this.done ? failed : { label: `Computing ${digits(this.next)}/${digits(total)}` };
    }
    const now = performance.now();
    if (!this.done) this.frame = requestAnimationFrame(() => this.step());
    if (this.done || now - this.pushed >= (this.options.push ?? 100)) {
      this.pushed = now;
      this.update(this);
    }
  }
}

/** The indices of the arcs whose branch is shown. With the kinds `spiral` and `mobius`, the plus and the minus side form one sheet, shown by the plus toggle. */
export function chosenManifoldArcs(arcs: readonly ManifoldStart[], branches: Record<ManifoldBranch, boolean>, kind: ManifoldKind): number[] {
  const joined = kind === 'spiral' || kind === 'mobius';
  const chosen: number[] = [];
  arcs.forEach((arc, i) => branches[joined ? (`${arc.branch.slice(0, 2)}+` as ManifoldBranch) : arc.branch] && chosen.push(i));
  return chosen;
}

/**
 * The selected manifold arc up to the duration `limit` in TU: its {@link ManifoldPick}, and the recipe of the trajectory of the arc, which starts at the end of
 * a stable arc and at the start of an unstable one. Null when the arc is not computed or has no sample within the limit.
 */
export function selectedManifoldArc(
  arc: ComputedManifoldArc,
  massRatio: number,
  limit: number,
): { pick: ManifoldPick; recipe: { model: 'cr3bp/1'; mass_ratio: number; state: number[]; duration: number } } | null {
  if (arc.stop === null || !(Math.abs(arc.time[1]!) <= limit)) return null;
  let n = 1;
  while (n + 1 < arc.time.length && Math.abs(arc.time[n + 1]!) <= limit) n++;
  const state = arc.branch[1] === 's' ? arc.states.subarray(6 * n, 6 * n + 6) : arc.state;
  return {
    pick: { phase: arc.phase, state: arc.state, stop: n + 1 < arc.time.length ? 'time' : arc.stop },
    recipe: { model: 'cr3bp/1', mass_ratio: massRatio, state: Array.from(state), duration: Math.abs(arc.time[n]!) },
  };
}
