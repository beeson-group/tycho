export const phoneQuery = () =>
  matchMedia(`(max-width: 760px), ${tycho.PHONE_SIDEWAYS}`);

export const PARAMETER = {
  jacobi: { name: "$C$", long: "Jacobi constant, $C$", log: false, unit: () => "" },
  period: {
    name: "$T$",
    long: "Period, $T$",
    log: false,
    unit: (u) => u.timeUnit,
    factor: (u) => u.time,
  },
  stability: {
    get name() {
      return tycho.STABILITY_INDEX.label.toLowerCase();
    },
    long: "Stability index",
    log: true,
    unit: () => "",
    axis: "Stability index, $\\frac{1}{2}(|\\lambda_\\max| + 1/|\\lambda_\\max|)$",
    bar: "Stability index",
    logarithm: "$\\log_{10}$ stability index",
  },
  x: {
    name: "$x_0$",
    long: "Initial $x$, $x_0$",
    log: false,
    unit: (u) => u.lengthUnit,
    factor: (u) => u.length,
  },
  y: {
    name: "$y_0$",
    long: "Initial $y$, $y_0$",
    log: false,
    unit: (u) => u.lengthUnit,
    factor: (u) => u.length,
  },
  z: {
    name: "$z_0$",
    long: "Initial $z$, $z_0$",
    log: false,
    unit: (u) => u.lengthUnit,
    factor: (u) => u.length,
  },
  vx: {
    name: "$\\dot{x}_0$",
    long: "Initial $x$-velocity, $\\dot{x}_0$",
    log: false,
    unit: (u) => u.velocityUnit,
    factor: (u) => u.velocity,
  },
  vy: {
    name: "$\\dot{y}_0$",
    long: "Initial $y$-velocity, $\\dot{y}_0$",
    log: false,
    unit: (u) => u.velocityUnit,
    factor: (u) => u.velocity,
  },
  vz: {
    name: "$\\dot{z}_0$",
    long: "Initial $z$-velocity, $\\dot{z}_0$",
    log: false,
    unit: (u) => u.velocityUnit,
    factor: (u) => u.velocity,
  },
  member: {
    name: "member",
    long: "Member, $n$",
    log: false,
    unit: () => "",
    integer: true,
  },
  phase: {
    name: "phase",
    long: "Phase along the orbit, $\\theta$",
    log: false,
    unit: () => "deg",
    along: true,
  },
  local: {
    name: "local stability",
    get shorter() {
      return [tycho.LOCAL_STABILITY.title, tycho.LOCAL_STABILITY.label];
    },
    get axis() {
      return `${tycho.LOCAL_STABILITY.title}, ${tycho.LOCAL_STABILITY.formula}`;
    },
    log: false,
    unit: (u) => (u.dimensional ? "day⁻¹" : tycho.LOCAL_STABILITY.unit),
    factor: (u) => 1 / u.time,
    along: true,
    costly: true,
    envelope: true,
    get span() {
      return tycho.LOCAL_STABILITY.span;
    },
  },
  time: {
    name: "$t$",
    long: "Time along the orbit, $t$",
    log: false,
    unit: (u) => u.timeUnit,
    factor: (u) => u.time,
    along: true,
  },
  "orbit-x": {
    name: "$x$",
    long: "Position along the orbit, $x$",
    log: false,
    unit: (u) => u.lengthUnit,
    factor: (u) => u.length,
    along: true,
    column: 0,
  },
  "orbit-y": {
    name: "$y$",
    long: "Position along the orbit, $y$",
    log: false,
    unit: (u) => u.lengthUnit,
    factor: (u) => u.length,
    along: true,
    column: 1,
  },
  "orbit-z": {
    name: "$z$",
    long: "Position along the orbit, $z$",
    log: false,
    unit: (u) => u.lengthUnit,
    factor: (u) => u.length,
    along: true,
    column: 2,
  },
  "orbit-vx": {
    name: "$\\dot{x}$",
    long: "Velocity along the orbit, $\\dot{x}$",
    log: false,
    unit: (u) => u.velocityUnit,
    factor: (u) => u.velocity,
    along: true,
    column: 3,
  },
  "orbit-vy": {
    name: "$\\dot{y}$",
    long: "Velocity along the orbit, $\\dot{y}$",
    log: false,
    unit: (u) => u.velocityUnit,
    factor: (u) => u.velocity,
    along: true,
    column: 4,
  },
  "orbit-vz": {
    name: "$\\dot{z}$",
    long: "Velocity along the orbit, $\\dot{z}$",
    log: false,
    unit: (u) => u.velocityUnit,
    factor: (u) => u.velocity,
    along: true,
    column: 5,
  },
};

const ALONG = new WeakMap();
const JOBS = new Map();
const OVER_HORIZONS = new WeakMap();
const KEPT_BYTES = 64e6;

function alongColumns(orbit) {
  let columns = ALONG.get(orbit);
  if (columns === undefined) ALONG.set(orbit, (columns = {}));
  return columns;
}

function periodOf(orbit) {
  return orbit.time[orbit.time.length - 1] - orbit.time[0];
}

function trimJobs(latest) {
  let bytes = 0;
  for (const { job } of JOBS.values()) bytes += job.bytes;
  for (const [orbit, { job }] of JOBS) {
    if (bytes <= KEPT_BYTES) break;
    if (orbit === latest || !job.done) continue;
    bytes -= job.bytes;
    job.cancel();
    JOBS.delete(orbit);
  }
}

export function alongCached(orbit, id, horizon) {
  const columns = ALONG.get(orbit);
  return PARAMETER[id]?.costly && horizon !== undefined && columns?.horizon !== horizon ? undefined : columns?.[id];
}

export function computeAlong(orbit, id, massRatio, horizon, done) {
  const period = periodOf(orbit);
  let entry = JOBS.get(orbit);
  if (entry?.horizon === horizon && entry.job.done && entry.job.values !== null) Object.assign(alongColumns(orbit), { [id]: entry.job.values, horizon });
  if (alongCached(orbit, id, horizon) !== undefined) return null;
  if (entry === undefined) {
    const listeners = new Set();
    const time = alongOrbit(orbit, "time");
    const job = new tycho.LocalStabilityComputation([orbit.states.slice(0, 6), period, massRatio], time, { horizon: horizon * period }, (finished) => {
      if (listeners.size > 0) Object.assign(alongColumns(orbit), { [id]: finished.values, horizon: entry.horizon });
      JOBS.delete(orbit);
      JOBS.set(orbit, entry);
      trimJobs(orbit);
      for (const listener of [...listeners]) {
        listeners.delete(listener);
        listener(finished.values);
      }
    });
    entry = { job, listeners, horizon };
    JOBS.set(orbit, entry);
  } else if (entry.horizon !== horizon) {
    entry.horizon = horizon;
    entry.job.horizon = horizon * period;
  }
  entry.listeners.add(done);
  return {
    cancel() {
      entry.listeners.delete(done);
      if (entry.listeners.size > 0 || entry.job.bytes > 0) return;
      entry.job.cancel();
      if (JOBS.get(orbit) === entry) JOBS.delete(orbit);
    },
  };
}

export function alongOrbit(orbit, id, massRatio, horizon) {
  const columns = alongColumns(orbit);
  if (alongCached(orbit, id, horizon) === undefined) {
    const { time, states } = orbit;
    const n = time.length;
    const period = periodOf(orbit);
    const column = PARAMETER[id].column;
    if (id === "time") columns[id] = time.map((t) => t - time[0]);
    else if (id === "phase")
      columns[id] = time.map((t) => (360 * (t - time[0])) / period);
    else if (id === "local")
      Object.assign(columns, {
        [id]: tycho.localStability(
          [states.slice(0, 6), period, massRatio],
          alongOrbit(orbit, "time"),
          { horizon: (horizon ?? 1) * period },
        ),
        horizon: horizon ?? 1,
      });
    else
      columns[id] = Float64Array.from(
        { length: n },
        (_, r) => states[6 * r + column],
      );
  }
  return columns[id];
}

export function atClock(time, values, clock) {
  const n = time.length;
  const t = time[0] + clock * (time[n - 1] - time[0]);
  let [lo, hi] = [0, n - 1];
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (time[mid] <= t) lo = mid;
    else hi = mid;
  }
  const f = time[hi] > time[lo] ? (t - time[lo]) / (time[hi] - time[lo]) : 0;
  return values[lo] + Math.min(Math.max(f, 0), 1) * (values[hi] - values[lo]);
}

function withUnit(text, parameter, u) {
  const name = PARAMETER[parameter].unit(u);
  return `${text}${name ? ` [${name}]` : ""}`;
}

export function titled(parameter, u, of = "name") {
  return withUnit(PARAMETER[parameter][of], parameter, u);
}

export function axisParameters(u, ids = Object.keys(PARAMETER)) {
  return ids.map((id) => ({
    id,
    name: tycho.plainLabel(PARAMETER[id].name),
    title: titled(id, u, "axis" in PARAMETER[id] ? "axis" : "long"),
    shorter: PARAMETER[id].shorter?.map((text) => withUnit(text, id, u)),
    log: PARAMETER[id].log,
    factor: PARAMETER[id].factor?.(u) ?? 1,
    integer: PARAMETER[id].integer ?? false,
    along: PARAMETER[id].along ?? false,
  }));
}

export const BIFURCATION = {
  tangent: { label: "Tangent", name: "Tangent bifurcation", marker: "square" },
  fold: { label: "Fold", name: "Simple fold bifurcation", marker: "triangle" },
  doubling: {
    label: "Doubling",
    marker: "diamond",
    name: "Period-doubling bifurcation",
    detail: "a family of period $2T$ starts here",
  },
  tripling: {
    label: "Tripling",
    marker: "ring",
    name: "Period-tripling bifurcation",
    detail: "a family of period $3T$ starts here",
    hollow: true,
  },
  quadrupling: {
    label: "Quadrupling",
    marker: "star",
    name: "Period-quadrupling bifurcation",
    detail: "a family of period $4T$ starts here",
    hollow: true,
  },
  krein: {
    label: "Krein",
    marker: "plus",
    name: "Krein collision",
    detail: "complex unstable on one side",
    collision: true,
  },
  hyperbolic: {
    label: "Hyperbolic",
    marker: "cross",
    name: "Collision of two hyperbolic pairs",
    detail: "complex unstable on one side",
    collision: true,
  },
};

const GLYPH = {
  square: "M2.75 2.75h6.5v6.5h-6.5z",
  triangle: "M6 1.25 10.75 9.5h-9.5z",
  diamond: "M6 1.5 10.5 6 6 10.5 1.5 6z",
  ring: "M6 2.25a3.75 3.75 0 1 1 0 7.5a3.75 3.75 0 1 1 0-7.5z",
  star: "M6.00 0.20 7.47 3.98 11.52 4.21 8.38 6.77 9.41 10.69 6.00 8.50 2.59 10.69 3.62 6.77 0.48 4.21 4.53 3.98z",
  plus: "M6 1v10M1 6h10",
  cross: "M2.25 2.25l7.5 7.5M2.25 9.75l7.5-7.5",
};

const SAMPLE = {
  ring: { size: 9, color: "var(--fg)" },
  plus: { size: 10, color: "var(--fg)" },
  cross: { size: 9, color: "var(--fg)" },
  star: { size: 12, color: "var(--bg)", edge: "var(--fg)", edgeWidth: 1.25 },
};

const CROSSING = {
  critical: { tangent: 1, doubling: -1, tripling: -0.5, quadrupling: 0 },
  agreement: 0.01,
  noise: 8,
  depth: 1e-5,
  order: 6,
  window: 32,
  merge: 2,
  coarse: 0.5,
};

const CHART =
  "One parameter of the members against another. A click makes the nearest member current, a click with Command, or with Control on Windows and Linux, adds it to the shown members or takes it out, and the arrow keys step through the members. " +
  "The wheel, a pinch, and the keys + and - zoom. A drag with the right button zooms to a rectangle, and a right click turns the zoom tool on or off. A drag away from the members, or a drag with the wheel button, " +
  "moves the view. A double click or the key 0 resets it.";
const ALONG_CHART =
  "Quantities along the current member and the selected members. On a click or a drag, the clock is moved to the nearest point of the current member. " +
  "The arrow keys step through the members. The wheel, a pinch, and the keys + and - zoom. A double click or the key 0 resets the view.";
const MODE = {
  members: {
    icon: "layers",
    label: "One point per member",
  },
  orbit: {
    icon: "sheet",
    label: "Along the orbit",
  },
};
const MARGIN = 0.04;
const DEEPEST = 1 / 2000;
const BOX_PIXELS = 4;
const SHADES = 128;
const INSET = { left: 80, top: 12, right: 16, bottom: 40 };
const HIDDEN_AT_FIRST = ["tripling", "quadrupling", "envelope"];
const SETTLE = 100;
const LEGEND_COLUMNS = 4;
const ENVELOPE_CHUNK = 4;
const FLOQUET_DASH = [5, 4];
const ENVELOPE_OPACITY = 0.18;
const CLOSED = 1e-6;
const INITIAL_STATE = ["x", "y", "z", "vx", "vy", "vz"];

function coarseToFine(n) {
  let bits = 0;
  while (1 << bits < n) bits++;
  const reversed = (p) => {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((p >> b) & 1) << (bits - 1 - b);
    return r;
  };
  const inner = Array.from({ length: Math.max(0, n - 2) }, (_, k) => k + 1).sort((a, b) => reversed(a) - reversed(b));
  return n < 2 ? Array.from({ length: n }, () => 0) : [0, n - 1, ...inner];
}

function sampled(shown, most) {
  const n = Math.min(shown.length, most);
  const at = (k) => (n === shown.length ? k : Math.round((k * (shown.length - 1)) / (n - 1)));
  return coarseToFine(n).map((k) => shown[at(k)]);
}

function floquetOf(index, period) {
  return index > 1 ? Math.log(index + Math.sqrt(index * index - 1)) / period : 0;
}

function passesOf(x) {
  const passes = [[0]];
  const directions = [0];
  for (let r = 1; r < x.length; r++) {
    const direction = Math.sign(x[r] - x[r - 1]);
    if (direction !== 0 && directions.at(-1) === -direction) {
      passes.push([r - 1]);
      directions.push(direction);
    } else if (direction !== 0) directions[directions.length - 1] = direction;
    passes.at(-1).push(r);
  }
  const span = x.reduce((most, v) => Math.max(most, Math.abs(v - x[0])), 0);
  if (passes.length > 1 && directions[0] === directions.at(-1) && Math.abs(x.at(-1) - x[0]) <= CLOSED * span)
    passes[0] = [...passes.pop(), ...passes[0]];
  return passes;
}

const STYLE = `
.parameter-panel {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.parameter-panel > header {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 10px;
  min-height: var(--control);
}

.parameter-panel .field {
  display: grid;
  flex: 1 0 auto;
  gap: 3px;
}

.parameter-panel .name,
.parameter-panel tycho-tool-strip {
  flex: none;
}

.parameter-panel tycho-tool-strip {
  margin-left: auto;
}

.parameter-panel .mode {
  display: flex;
  flex: none;
  align-items: center;
  height: var(--control);
  color: var(--dim);
}

.parameter-panel .mode svg {
  display: block;
  width: 16px;
  height: 16px;
}

.parameter-panel > tycho-legend {
  flex: none;
  align-self: center;
  margin-top: 2px;
}

.chart-box {
  position: relative;
  flex: 1;
  min-height: 0;
}

.chart-box canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  touch-action: none;
  cursor: crosshair;
}

.chart-box .zoombox {
  position: absolute;
  z-index: 2;
  box-sizing: border-box;
  border: 1px solid var(--highlight);
  background: color-mix(in srgb, var(--highlight) 12%, transparent);
  pointer-events: none;
}

.marks {
  --mark: 18px;
  position: absolute;
  inset: 0;
  overflow: hidden;
  isolation: isolate;
  pointer-events: none;
}

.mark {
  position: absolute;
  width: var(--mark);
  height: var(--mark);
  min-height: 0;
  margin: calc(var(--mark) / -2) 0 0 calc(var(--mark) / -2);
  padding: 0;
  border: 0;
  background: none;
  pointer-events: auto;
  cursor: help;
}

.mark svg {
  position: absolute;
  inset: calc(50% - 6px);
  width: 12px;
  height: 12px;
  overflow: visible;
  fill: var(--bg);
  stroke: var(--fg);
  stroke-width: 1.5;
  pointer-events: none;
}

.mark:is([data-shape='plus'], [data-shape='cross']) svg {
  fill: none;
}

.mark.hollow {
  z-index: 1;
}

.mark.collision {
  z-index: 2;
}

.mark.covered {
  pointer-events: none;
}

@media (pointer: coarse) {
  .marks {
    --mark: var(--control);
  }
}
`;

export function bifurcations({
  inPlane,
  outOfPlane,
  jacobi,
  pieces = [],
  stability,
}) {
  const n = inPlane.length;
  const breaks = new Set(pieces);
  const sizeOf = (nu) => {
    const square = nu * nu - 1;
    const size =
      square >= 0
        ? Math.abs(nu + Math.sqrt(square))
        : Math.hypot(nu, Math.sqrt(-square));
    return Math.max(size, 1 / size);
  };
  const trusted = new Uint8Array(n);
  const blocked = new Int32Array(n);
  for (let i = 0, untrusted = 0; i < n; i++) {
    let known = Number.isFinite(inPlane[i]) && Number.isFinite(outOfPlane[i]);
    if (known && stability) {
      const size = Math.max(sizeOf(inPlane[i]), sizeOf(outOfPlane[i]));
      known =
        Math.abs((size + 1 / size) / 2 - stability[i]) <=
        CROSSING.agreement * Math.abs(stability[i]);
    }
    trusted[i] = known ? 1 : 0;
    if (!known) untrusted++;
    blocked[i] = untrusted;
  }
  const scatter = (value) => {
    const out = new Float64Array(n);
    if (n <= CROSSING.order) return out;
    let rough = Float64Array.from(value, (v) => (Number.isFinite(v) ? v : 0));
    for (let order = 0; order < CROSSING.order; order++)
      rough = rough.subarray(1).map((v, k) => v - rough[k]);
    const m = rough.length;
    const period = 2 * (m - 1);
    const reflected = (p) => {
      if (m === 1) return 0;
      const q = ((p % period) + period) % period;
      return q < m ? q : period - q;
    };
    const width = 2 * CROSSING.window + 1;
    const before = CROSSING.window + CROSSING.order / 2;
    const seen = new Float64Array(width);
    const scale = 0.6745 * Math.sqrt(924);
    for (let w = 0; w < n; w++) {
      for (let t = 0; t < width; t++)
        seen[t] = Math.abs(rough[reflected(w - before + t)]);
      seen.sort();
      out[w] = seen[CROSSING.window] / scale;
    }
    return out;
  };
  const found = [];
  [inPlane, outOfPlane].forEach((nu, index) => {
    for (const [kind, critical] of Object.entries(CROSSING.critical)) {
      const value = Float64Array.from(nu, (v) => v - critical);
      const noise = scatter(value);
      const sided = [];
      for (let i = 0; i < n; i++) {
        const size = Math.abs(value[i]);
        if (
          trusted[i] &&
          size > CROSSING.noise * noise[i] &&
          size > CROSSING.depth
        )
          sided.push(i);
      }
      let last = -Infinity;
      for (let s = 1; s < sided.length; s++) {
        const [i, j] = [sided[s - 1], sided[s]];
        if (value[i] >= 0 === value[j] >= 0 || blocked[i] !== blocked[j])
          continue;
        const signs = [];
        let broken = false;
        for (let k = i; k < j; k++) {
          if (breaks.has(k + 1)) broken = true;
          if (value[k] >= 0 !== value[k + 1] >= 0) signs.push(k);
        }
        if (broken) continue;
        const k = signs[signs.length >> 1];
        const at = Number(
          (k + value[k] / (value[k] - value[k + 1])).toFixed(3),
        );
        if (kind !== "tangent" && Math.abs(nu[k + 1] - nu[k]) > CROSSING.coarse)
          continue;
        const previous = last;
        last = Math.trunc(at);
        if (last - previous < CROSSING.merge) continue;
        let [rising, falling] = [false, false];
        for (let t = Math.max(i - 1, 0); t < Math.min(j + 1, n - 1); t++) {
          if (jacobi[t + 1] > jacobi[t]) rising = true;
          if (jacobi[t + 1] < jacobi[t]) falling = true;
        }
        found.push({
          at,
          type: kind === "tangent" && rising && falling ? "fold" : kind,
          outOfPlane: index === 1,
        });
      }
    }
  });
  return found.sort(
    (a, b) =>
      a.at - b.at ||
      (a.type < b.type ? -1 : a.type > b.type ? 1 : 0) ||
      Number(a.outOfPlane) - Number(b.outOfPlane),
  );
}

const STABILITY_SPAN = 1e-4;

export function stabilityExtent(lo, hi) {
  return [lo, Math.max(hi, lo + STABILITY_SPAN * lo)];
}

export function scaleOf(log, lo, hi) {
  log = Boolean(log) && lo > 0 && hi / lo >= 30;
  const [f, inverse] = log
    ? [Math.log10, (v) => 10 ** v]
    : [(v) => v, (v) => v];
  const [a, b] = [f(lo), f(hi)];
  const spans = b - a > 1e-12 * Math.max(1, Math.abs(a));
  const width = spans ? b - a : Math.abs(a) || 1;
  const start = spans ? a : (a + b) / 2 - width / 2;
  return {
    log,
    lo,
    hi,
    to: (v) => (f(v) - start) / width,
    from: (t) => inverse(start + t * width),
  };
}

function ticksOf(log, lo, hi, count, integer = false) {
  if (log) {
    const out = [];
    for (
      let e = Math.ceil(Math.log10(lo) - 1e-9);
      e <= Math.log10(hi) + 1e-9;
      e++
    )
      out.push(10 ** e);
    if (out.length > 1)
      return { values: out, text: (v) => tycho.formatNumber(v) };
  }
  const raw = (hi - lo) / Math.max(count, 2);
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(
    power *
      (raw / power >= 5 ? 10 : raw / power >= 2 ? 5 : raw / power >= 1 ? 2 : 1),
    integer ? 1 : 0,
  );
  const values = [];
  for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + 1e-9 * step; k++)
    values.push(k * step || 0);
  if (values.length < 2 && count < 10 && !(integer && step === 1))
    return ticksOf(false, lo, hi, Math.max(count, 2) + 1, integer);
  const decimals = Math.min(
    Math.max(0, -Math.floor(Math.log10(step) + 1e-9)),
    12,
  );
  return {
    values,
    text: (v) => tycho.formatNumber(v, undefined, decimals),
  };
}

const ORDINALS = new WeakMap();

function columnOf(members, id) {
  if (members[id] !== undefined || id !== "member") return members[id];
  let column = ORDINALS.get(members);
  if (column === undefined) {
    const count = Object.values(members)[0]?.length ?? 0;
    column = Float64Array.from({ length: count }, (_, i) => i + 1);
    ORDINALS.set(members, column);
  }
  return column;
}

function tipLines(tips) {
  const counts = new Map();
  for (const tip of tips) counts.set(tip, (counts.get(tip) ?? 0) + 1);
  return [...counts]
    .map(([tip, n]) => (n > 1 ? `${n} × ${tip}` : tip))
    .join("\n");
}

function tag(name, props = {}, ...children) {
  const node = document.createElement(name);
  for (const [key, value] of Object.entries(props)) {
    if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "disabled" || key === "hidden") node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}

export class ChartGestures {
  #limits;
  #bounds;
  #ease;
  #onchange;
  #strip;
  #frame = 0;
  #easing = 0;
  #moved = false;

  constructor({
    surface,
    box = surface,
    keys = surface,
    zoombox = null,
    strip = null,
    limits,
    bounds = null,
    ease = 0,
    plot,
    pick = () => false,
    rightClick = () => false,
    step = null,
    select = null,
    onchange,
  }) {
    this.#limits = { x: [...limits.x], y: [...limits.y] };
    this.#bounds = bounds;
    this.#ease = ease;
    this.#onchange = onchange;
    this.#strip = strip;
    this.window = { x: [...limits.x], y: [...limits.y] };
    strip?.addEventListener("tycho-tool", ({ detail }) => {
      if (detail.id === "reset") this.reset();
    });
    const home = () => (strip ? strip.button("reset").click() : this.reset());
    const pressed = () => strip?.pressed("zoom") === true;
    const selecting = () =>
      select !== null && strip?.pressed("select") === true;
    const pressZoom = () => strip?.button("zoom")?.click();
    const toggleSelect = () => strip.button("select")?.click();
    const place = (event) => {
      const rect = surface.getBoundingClientRect();
      return [event.clientX - rect.left, event.clientY - rect.top];
    };
    const fractions = ([x, y]) => {
      const p = plot();
      return [
        (x - p.left) / (p.right - p.left),
        (p.bottom - y) / (p.bottom - p.top),
      ];
    };
    const held = new Map();
    let picking = false;
    let boxing = null;
    const within = ([x, y]) => {
      const p = plot();
      return x >= p.left && x <= p.right && y >= p.top && y <= p.bottom;
    };
    const inPlot = ([x, y]) => {
      const p = plot();
      return [
        Math.min(Math.max(x, p.left), p.right),
        Math.min(Math.max(y, p.top), p.bottom),
      ];
    };
    const drawBox = () => {
      if (zoombox === null) return;
      const [[x0, y0], [x1, y1]] = [boxing.from, boxing.to];
      Object.assign(zoombox.style, {
        left: `${Math.min(x0, x1)}px`,
        top: `${Math.min(y0, y1)}px`,
        width: `${Math.abs(x1 - x0)}px`,
        height: `${Math.abs(y1 - y0)}px`,
      });
      zoombox.hidden = false;
    };
    const escape = (event) => {
      if (event.key !== "Escape" || boxing === null) return;
      event.preventDefault();
      event.stopPropagation();
      endBox(false);
    };
    const startBox = (pointer, at, selects) => {
      boxing = { pointer, from: at, to: at, selects, drawn: !selects };
      addEventListener("keydown", escape, true);
      if (boxing.drawn) drawBox();
    };
    const endBox = (apply, event) => {
      const done = boxing;
      boxing = null;
      removeEventListener("keydown", escape, true);
      if (zoombox !== null) zoombox.hidden = true;
      const wide =
        Math.abs(done.to[0] - done.from[0]) >= BOX_PIXELS &&
        Math.abs(done.to[1] - done.from[1]) >= BOX_PIXELS;
      if (done.selects) {
        if (!apply) return;
        if (!done.drawn && !select.hit(done.from)) select.clear();
        else if (done.drawn && wide) select.boxed(done.from, done.to, event);
        return;
      }
      strip?.setPressed("zoom", false);
      if (!apply || !wide) return;
      cancelAnimationFrame(this.#easing);
      this.#easing = 0;
      const [a, b] = [fractions(done.from), fractions(done.to)];
      ["x", "y"].forEach((key, k) => {
        const [from, to] = this.window[key];
        const [lowest, highest] = this.#bound(key);
        const [lo, hi] = [Math.min(a[k], b[k]), Math.max(a[k], b[k])];
        const span = Math.max(
          (hi - lo) * (to - from),
          DEEPEST * (this.#limits[key][1] - this.#limits[key][0]),
        );
        const start = Math.min(
          Math.max(from + lo * (to - from), lowest),
          highest - span,
        );
        this.window[key] = [start, start + span];
      });
      this.#moved = true;
      this.#changed();
    };
    const middle = (points) =>
      [0, 1].map(
        (k) => points.reduce((sum, p) => sum + p[k], 0) / points.length,
      );
    const apart = (points) =>
      points.length < 2
        ? 1
        : Math.hypot(
            points[0][0] - points[1][0],
            points[0][1] - points[1][1],
          ) || 1;
    tycho.onRightButton(surface, {
      drag: (from) => {
        if (!pressed()) pressZoom();
        if (strip === null || pressed())
          startBox(from.pointerId, inPlot(place(from)), false);
      },
      click: (from) => {
        if (rightClick(place(from), from)) return;
        if (strip?.button("zoom")?.getClientRects().length) pressZoom();
      },
    });
    surface.addEventListener("pointerdown", (event) => {
      if (event.button > 2) return;
      surface.setPointerCapture(event.pointerId);
      if (
        boxing === null &&
        held.size === 0 &&
        event.button === 0 &&
        !(event.metaKey || event.ctrlKey)
      ) {
        if (pressed())
          return void startBox(event.pointerId, inPlot(place(event)), false);
        if (selecting() && within(place(event)))
          return void startBox(event.pointerId, place(event), true);
      }
      if (boxing?.selects && held.size === 0) {
        const first = boxing;
        endBox(false);
        held.set(first.pointer, first.to);
      }
      if (boxing !== null) return;
      held.set(event.pointerId, place(event));
      picking =
        held.size === 1 &&
        event.button === 0 &&
        pick(place(event), event) &&
        !(event.metaKey || event.ctrlKey);
    });
    surface.addEventListener("contextmenu", (event) => event.preventDefault());
    surface.addEventListener(
      "mousedown",
      (event) => event.button === 1 && event.preventDefault(),
    );
    surface.addEventListener("pointermove", (event) => {
      if (boxing?.pointer === event.pointerId) {
        const at = inPlot(place(event));
        if (
          !boxing.drawn &&
          Math.hypot(at[0] - boxing.from[0], at[1] - boxing.from[1]) <=
            BOX_PIXELS
        )
          return;
        boxing.to = at;
        boxing.drawn = true;
        return void drawBox();
      }
      if (!held.has(event.pointerId)) return;
      if (picking) return void pick(place(event), event);
      const before = [...held.values()];
      held.set(event.pointerId, place(event));
      const after = [...held.values()];
      const [from, to] = [fractions(middle(before)), fractions(middle(after))];
      this.#zoom(apart(before) / apart(after), from, [
        to[0] - from[0],
        to[1] - from[1],
      ]);
    });
    const lifted = (event) => {
      if (boxing?.pointer === event.pointerId) {
        if (event.type === "pointerup" && boxing.drawn)
          boxing.to = inPlot(place(event));
        endBox(event.type === "pointerup", event);
      }
      held.delete(event.pointerId);
      picking = false;
    };
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
      surface.addEventListener(type, lifted);
    surface.addEventListener("dblclick", (event) => {
      if (!event.ctrlKey) home();
    });
    box.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        const factor = Math.exp(
          event.deltaY *
            (event.deltaMode === 1 ? 16 : 1) *
            (event.ctrlKey ? 0.01 : 0.002),
        );
        const at = place(event);
        const [x, y] = fractions(at);
        const p = plot();
        this.#zoom(factor, [
          at[0] < p.left ? null : x,
          at[1] > p.bottom ? null : y,
        ]);
      },
      { passive: false },
    );
    surface.addEventListener("keydown", (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[
        event.key
      ];
      const factor = { "+": 2 / 3, "=": 2 / 3, "-": 3 / 2 }[event.key];
      if (by !== undefined && step !== null) step(by);
      else if (factor !== undefined) this.#zoom(factor, [0.5, 0.5]);
      else if (event.key === "0") home();
      else return;
      event.preventDefault();
    });
    keys.addEventListener("keydown", (event) => {
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.defaultPrevented
      )
        return;
      const target = event.composedPath()[0];
      if (
        target instanceof Element &&
        target.closest("input, textarea, select, [contenteditable]")
      )
        return;
      if (event.key === "Escape" && pressed()) strip.setPressed("zoom", false);
      else if (event.key === "Escape" && selecting()) {
        if (select.any()) select.clear();
        else toggleSelect();
      } else if (
        event.key.toLowerCase() === "s" &&
        !event.repeat &&
        select !== null &&
        strip?.button("select") &&
        !event.shiftKey
      )
        toggleSelect();
      else return;
      event.preventDefault();
    });
  }

  get atHome() {
    return ["x", "y"].every(
      (key) =>
        this.window[key][0] === this.#limits[key][0] &&
        this.window[key][1] === this.#limits[key][1],
    );
  }

  get moved() {
    return this.#moved;
  }

  get limits() {
    return { x: [...this.#limits.x], y: [...this.#limits.y] };
  }

  set limits(next) {
    if (
      ["x", "y"].every(
        (key) =>
          next[key][0] === this.#limits[key][0] &&
          next[key][1] === this.#limits[key][1],
      )
    )
      return;
    this.#limits = { x: [...next.x], y: [...next.y] };
    this.#strip?.setDisabled("reset", this.atHome);
  }

  reset(ease = this.#ease) {
    cancelAnimationFrame(this.#easing);
    this.#easing = 0;
    this.#moved = false;
    const start = { x: [...this.window.x], y: [...this.window.y] };
    const begun = performance.now();
    const step = (now) => {
      const t = ease > 0 ? Math.min(1, (now - begun) / ease) : 1;
      const eased = t < 1 ? 1 - (1 - t) ** 3 : 1;
      const end = this.#limits;
      for (const key of ["x", "y"])
        this.window[key] =
          t < 1
            ? start[key].map((v, k) => v + (end[key][k] - v) * eased)
            : [...end[key]];
      this.#changed();
      this.#easing = t < 1 ? requestAnimationFrame(step) : 0;
    };
    step(begun);
  }

  #bound(key) {
    return this.#bounds?.[key] ?? this.#limits[key];
  }

  #changed() {
    this.#strip?.setDisabled("reset", this.atHome);
    this.#onchange();
  }

  #zoom(factor, at, by = [0, 0]) {
    cancelAnimationFrame(this.#easing);
    this.#easing = 0;
    ["x", "y"].forEach((key, k) => {
      if (at[k] === null) return;
      const [a, b] = this.window[key];
      const [lowest, highest] = this.#bound(key);
      const span = Math.min(
        Math.max(
          (b - a) * factor,
          DEEPEST * (this.#limits[key][1] - this.#limits[key][0]),
        ),
        highest - lowest,
      );
      const from = Math.min(
        Math.max(a + at[k] * (b - a) - (at[k] + by[k]) * span, lowest),
        highest - span,
      );
      if (!Number.isFinite(from + span)) return;
      if (from !== a || from + span !== b) this.#moved = true;
      this.window[key] = [from, from + span];
    });
    this.#frame ||= requestAnimationFrame(() => {
      this.#frame = 0;
      this.#changed();
    });
  }
}

let styled = false;

export class ParameterPanel {
  static envelopeMembers = 64;
  #data = null;
  #listed = "";
  #fitted = "";
  #everyMember = new Int32Array(0);
  #legendListed = "";
  #onpick;
  #onaxes;
  #onclock;
  #clock = 0;
  #along = false;
  #kept = {};
  #current = -1;
  #changedAt = -Infinity;
  #settling = 0;
  #computing = { orbit: null, job: null };
  #envelope = { family: null, key: "", members: [], job: null, current: -1, currentJob: null, held: undefined };
  #envelopeShown = false;
  #horizons;
  #orbitEnvelope = { orbit: null, job: null, range: null };
  #orbitEnvelopeShown = false;
  #redraw = 0;
  #mark = null;

  constructor(container, { x, y, horizons = null, onpick, onaxes, onclock } = {}) {
    if (!styled) document.head.prepend(tag("style", { text: STYLE }));
    styled = true;
    this.#horizons = horizons;
    this.#onpick = onpick;
    this.#onaxes = onaxes;
    this.#onclock = onclock;
    this.axes = { x, y };
    this.plot = { left: 0, top: 0, right: 0, bottom: 0 };
    this.hits = {
      members: this.#everyMember,
      px: new Float32Array(0),
      py: new Float32Array(0),
      curve: null,
      envelope: null,
    };
    this.menus = {};
    const name = container.id || "chart";
    const axis = (key, label) => {
      const control = tag("select", {
        name: `${name}-${key}`,
        id: `f-${name}-${key}`,
        disabled: true,
        onchange: () => {
          this.axes[key] = control.value;
          this.window[key] = [0, 1];
          this.#changed();
        },
      });
      this.menus[key] = control;
      return tag(
        "div",
        { class: "field", "data-field": control.name },
        tag(
          "span",
          { class: "name" },
          tag("label", { for: control.id, text: label }),
        ),
        control,
      );
    };
    this.canvas = tag("canvas", {
      tabindex: "0",
      role: "img",
      "aria-label": `Parameter panel. ${CHART}`,
    });
    this.marks = tag("div", { class: "marks" });
    this.zoombox = tag("div", { class: "zoombox", hidden: true });
    this.box = tag(
      "div",
      { class: "chart-box" },
      this.canvas,
      this.marks,
      this.zoombox,
    );
    this.hidden = new Set(HIDDEN_AT_FIRST);
    this.legend = tag("tycho-legend");
    this.legend.columns = LEGEND_COLUMNS;
    this.legend.columnSpacing = 0;
    this.legend.collapsed = phoneQuery().matches;
    this.legend.addEventListener("tycho-legend-toggle", ({ detail }) => {
      if (detail.hidden) this.hidden.add(detail.id);
      else this.hidden.delete(detail.id);
      this.#changed();
    });
    this.strip = tag("tycho-tool-strip");
    this.strip.addTool({
      id: "reset",
      icon: "house",
      label: "Reset view",
      disabled: true,
    });
    this.strip.addTool({
      id: "zoom",
      icon: "zoomIn",
      label: "Zoom to rectangle (right click)",
      kind: "toggle",
    });
    this.strip.fit(0);
    this.home = this.strip.button("reset");
    this.gestures = new ChartGestures({
      surface: this.canvas,
      box: this.box,
      zoombox: this.zoombox,
      strip: this.strip,
      limits: { x: [0, 1], y: [0, 1] },
      plot: () => this.plot,
      pick: (at, event) => this.#pick(at, event),
      step: (by) => this.#step(by),
      onchange: () => this.draw(),
    });
    tycho.keepNextTap(this.canvas);
    this.window = this.gestures.window;
    new ResizeObserver(() => this.draw()).observe(this.box);
    this.mode = tag("span", { class: "mode", role: "img" });
    this.#mode(false);
    container.classList.add("parameter-panel");
    container.append(
      tag(
        "header",
        {},
        this.mode,
        axis("y", "Ordinate"),
        axis("x", "Abscissa"),
        this.strip,
      ),
      this.box,
      this.legend,
    );
    this.#list([]);
    this.#legend({});
    const fitted = new ResizeObserver(() => requestAnimationFrame(() => this.#fitLegend()));
    for (const part of [container, this.legend]) fitted.observe(part);
  }

  #fitLegend() {
    const { legend } = this;
    const cut = () => {
      const rows = [...legend.shadowRoot.querySelectorAll(".row")];
      const room = rows[0].parentElement.getBoundingClientRect().right;
      return rows.some((row) => row.getBoundingClientRect().right > room + 0.5);
    };
    for (let n = LEGEND_COLUMNS; n >= 1; n--) {
      if (legend.columns !== n) {
        legend.columns = n;
        legend.repaint();
      }
      if (legend.collapsed || !cut()) return;
    }
  }

  #changed() {
    if (this.#onaxes) this.#onaxes();
    else this.draw();
  }

  get along() {
    return this.#along;
  }

  get clock() {
    return this.#clock;
  }

  get envelope() {
    return this.#envelopeShown ? this.#envelope : null;
  }

  set clock(fraction) {
    if (fraction === this.#clock) return;
    this.#clock = fraction;
    if (this.#along) this.draw();
  }

  set horizon(horizon) {
    if (this.#data === null || this.#data.horizon === horizon) return;
    this.#data.horizon = horizon;
    this.#computing.job?.cancel();
    this.#computing = { orbit: null, job: null };
  }

  #mode(along) {
    const mode = MODE[along ? "orbit" : "members"];
    this.#along = along;
    if (this.mode.dataset.mode === mode.icon) return;
    this.mode.dataset.mode = mode.icon;
    this.mode.replaceChildren(tycho.icon(mode.icon));
    this.mode.setAttribute("aria-label", mode.label);
    this.canvas.setAttribute(
      "aria-label",
      `Parameter panel. ${along ? ALONG_CHART : CHART}`,
    );
  }

  #seek([x, y]) {
    const { plot } = this;
    const curve = this.hits.curve;
    if (
      curve === null ||
      x < plot.left ||
      x > plot.right ||
      y < plot.top ||
      y > plot.bottom
    )
      return false;
    const { px, py, time } = curve;
    let best = { d: Infinity, t: time[0] };
    for (let k = 0; k + 1 < px.length; k++) {
      const [dx, dy] = [px[k + 1] - px[k], py[k + 1] - py[k]];
      const length = dx * dx + dy * dy;
      const f =
        length > 0
          ? Math.min(
              Math.max(((x - px[k]) * dx + (y - py[k]) * dy) / length, 0),
              1,
            )
          : 0;
      const d = (px[k] + f * dx - x) ** 2 + (py[k] + f * dy - y) ** 2;
      if (d < best.d) best = { d, t: time[k] + f * (time[k + 1] - time[k]) };
    }
    const span = time[time.length - 1] - time[0];
    const fraction = span > 0 ? (best.t - time[0]) / span : 0;
    this.#onclock?.(fraction < 1 ? fraction : 0);
    return true;
  }

  #pick([x, y], event) {
    if (this.#along) return this.#seek([x, y]);
    const { plot } = this;
    const { members, px, py } = this.hits;
    const [top, bottom] = this.#envelopeShown ? [this.hits.top, this.hits.bottom] : [py, py];
    let best = null;
    for (let k = 0; k < members.length; k++) {
      if (
        px[k] < plot.left ||
        px[k] > plot.right ||
        bottom[k] < plot.top ||
        top[k] > plot.bottom
      )
        continue;
      const d = (px[k] - x) ** 2 + Math.max(0, top[k] - y, y - bottom[k]) ** 2;
      if (best === null || d < best.d) best = { d, i: members[k] };
    }
    if (best === null || best.d >= 48 ** 2) return false;
    this.#onpick?.(best.i, {
      toggle: event.type === "pointerdown" && (event.metaKey || event.ctrlKey),
    });
    return true;
  }

  #step(by) {
    const members = this.hits.members;
    if (members.length === 0) return;
    const position = Math.max(0, members.indexOf(this.#data?.current));
    this.#onpick?.(
      members[Math.min(Math.max(position + by, 0), members.length - 1)],
    );
  }

  #list(parameters) {
    const ids = parameters.map((p) => p.id);
    const along = (id) => parameters.find((p) => p.id === id)?.along === true;
    const spatial = INITIAL_STATE.every((id) => ids.includes(id));
    const pairs = (x, y) => along(x) === along(y) || (spatial && !along(x) && PARAMETER[y]?.envelope === true);
    const fallback = { x: ids[0], y: ids[Math.min(1, ids.length - 1)] };
    for (const key of ["x", "y"]) {
      if (ids.length === 0 || ids.includes(this.axes[key])) continue;
      this.axes[key] = fallback[key];
      this.window[key] = [0, 1];
    }
    const mode = along(this.axes.x);
    const kept = this.#kept[mode];
    const switched = mode !== this.#along && along(this.axes.y) !== mode && ids.includes(kept) && kept !== this.axes.y;
    if (ids.length > 0 && (!pairs(this.axes.x, this.axes.y) || switched)) {
      this.axes.y =
        ids.includes(kept) && pairs(this.axes.x, kept)
          ? kept
          : (ids.find((id) => along(id) === mode && id !== this.axes.x) ??
            this.axes.x);
      this.window.y = [0, 1];
    }
    if (ids.length > 0) this.#kept[along(this.axes.x)] = this.axes.y;
    const listed = JSON.stringify(parameters.map((p) => [p.id, p.name]));
    for (const key of ["x", "y"]) {
      const control = this.menus[key];
      if (listed !== this.#listed) {
        control.disabled = ids.length === 0;
        control.replaceChildren(
          ...(ids.length === 0 ? [{ id: "", name: "–" }] : parameters).map(
            (p) => tag("option", { value: p.id, text: p.name }),
          ),
        );
      }
      if (control.value !== this.axes[key]) control.value = this.axes[key];
    }
    for (const option of this.menus.y.options)
      option.disabled = ids.length > 0 && !pairs(this.axes.x, option.value);
    this.#listed = listed;
    if (this.#fitted !== listed) this.#fit(listed);
  }

  #fit(listed) {
    const widths = ["x", "y"].map((key) => {
      const control = this.menus[key];
      const alone = control.cloneNode(true);
      alone.removeAttribute("id");
      alone.removeAttribute("name");
      alone.style.cssText =
        "position: absolute; visibility: hidden; width: auto; min-width: 0";
      control.parentElement.append(alone);
      const width = alone.getBoundingClientRect().width;
      alone.remove();
      return width;
    });
    if (widths.some((w) => w === 0)) return;
    for (const [k, key] of ["x", "y"].entries())
      this.menus[key].style.minWidth = `${Math.ceil(widths[k])}px`;
    this.#fitted = listed;
  }

  draw(data) {
    if (data !== undefined) this.#data = data;
    data = this.#data;
    if (data === null) return;
    const parameters = data.orbit
      ? data.parameters
      : data.parameters.filter((p) => !p.along);
    this.#list(parameters);
    const described = (id) => parameters.find((p) => p.id === id);
    const along = described(this.axes.x)?.along === true;
    this.#mode(along);
    const { canvas, plot, window: shownPart } = this;
    const box = this.box.getBoundingClientRect();
    if (box.width < 40 || box.height < 40 || parameters.length === 0) return;
    const current = data.current ?? -1;
    const now = performance.now();
    const hurried = now - this.#changedAt < SETTLE;
    if (current !== this.#current) {
      this.#current = current;
      this.#changedAt = now;
    }
    const drawn = along
      ? [
          ...(data.selected ?? []).filter((i) => i !== current),
          ...(current >= 0 ? [current] : []),
        ]
      : [];
    const horizon = data.horizon ?? 1;
    this.#orbitEnvelopeShown = along && this.#horizons !== null && PARAMETER[this.axes.y]?.envelope === true;
    const enveloped = this.#orbitEnvelopeShown && !this.hidden.has("envelope") && current >= 0 ? data.orbit(current) : null;
    if (this.#orbitEnvelope.orbit !== enveloped) this.#stopOrbitEnvelope(enveloped);
    const unready = (i) =>
      [this.axes.x, this.axes.y].some(
        (id) =>
          PARAMETER[id]?.costly &&
          alongCached(data.orbit(i), id, horizon) === undefined,
      );
    const pending = drawn.filter(unready);
    if (pending.length > 0) {
      const target = data.orbit(pending.at(-1));
      if (hurried) {
        this.#computing.job?.cancel();
        this.#computing = { orbit: null, job: null };
        clearTimeout(this.#settling);
        this.#settling = setTimeout(() => this.draw(), SETTLE);
        return;
      }
      if (
        this.#computing.orbit !== target ||
        this.#computing.horizon !== horizon
      ) {
        const before = this.#computing.job;
        const id = [this.axes.x, this.axes.y].find((axis) => PARAMETER[axis]?.costly);
        const job = computeAlong(target, id, data.massRatio, horizon, () => {
          if (this.#computing.job !== job) return;
          this.#computing = { orbit: null, job: null };
          this.draw();
        });
        this.#computing = { orbit: target, job, horizon };
        before?.cancel();
        if (job === null) {
          this.#computing = { orbit: null, job: null };
          this.draw();
        }
      }
      return;
    } else if (this.#computing.job !== null) {
      this.#computing.job.cancel();
      this.#computing = { orbit: null, job: null };
    }
    const envelope = !along && PARAMETER[this.axes.y]?.envelope === true && data.massRatio !== undefined;
    this.#envelopeShown = envelope;
    let floquets = null;
    let envelopeValues = [];
    if (envelope) {
      floquets = Float64Array.from(columnOf(data.members, "stability"), (index, i) => floquetOf(index, columnOf(data.members, "period")[i]));
      const shown = data.shown ?? Array.from({ length: floquets.length }, (_, i) => i);
      if (this.hidden.has("envelope")) this.#stopEnvelopes();
      const e = this.hidden.has("envelope") ? this.#envelope : this.#envelopes(data, horizon, shown);
      const computed = (job) => (job === null ? [] : [...job.lows, ...job.highs].filter((v) => !Number.isNaN(v)));
      envelopeValues = [Array.from(shown, (i) => floquets[i]), computed(e.job), this.#currentRange(e) ?? []];
    } else this.#stopEnvelopes();
    const orbitEnvelope = enveloped === null ? null : this.#overHorizons(enveloped, data.massRatio);
    const curves = drawn.map((i) => {
      const orbit = data.orbit(i);
      return {
        i,
        time: alongOrbit(orbit, "time"),
        x: alongOrbit(orbit, this.axes.x, data.massRatio, horizon),
        y: alongOrbit(orbit, this.axes.y, data.massRatio, horizon),
      };
    });
    const ratio = devicePixelRatio || 1;
    const [wide, tall] = [
      Math.round(box.width * ratio),
      Math.round(box.height * ratio),
    ];
    if (canvas.width !== wide) canvas.width = wide;
    if (canvas.height !== tall) canvas.height = tall;
    const g = canvas.getContext("2d");
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    const style = getComputedStyle(this.box);
    const [ink, dim, line] = ["--fg", "--dim", "--line"].map((name) => {
      const inScheme = document.createElement("span");
      inScheme.style.cssText = `display: none; color: var(${name})`;
      this.box.append(inScheme);
      const color = getComputedStyle(inScheme).color;
      inScheme.remove();
      return color;
    });
    const font = style.fontFamily;
    g.font = `12px ${font}`;

    const extentOf = (id) => {
      if (data.extents?.[id]) return data.extents[id];
      let [lo, hi, sum, n] = [Infinity, -Infinity, 0, 0];
      const columns =
        envelope && id === this.axes.y
          ? envelopeValues
          : described(id)?.along
            ? [...curves.map((c) => (id === this.axes.x ? c.x : c.y)), ...(id === this.axes.y ? (this.#orbitEnvelope.range ?? []) : [])]
            : [columnOf(data.members, id) ?? []];
      for (const column of columns)
        for (const v of column) {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
          sum += v;
          n++;
        }
      const span = PARAMETER[id]?.span;
      if (!(lo <= hi)) return [0, 1];
      if (id === "stability") return stabilityExtent(lo, hi);
      if (span === undefined) return [lo, hi];
      const half = Math.max(hi - lo, (span * sum) / n) / 2;
      return [(lo + hi) / 2 - half, (lo + hi) / 2 + half];
    };
    const axis = (key) => {
      const {
        id,
        title,
        shorter = [],
        name,
        log,
        factor = 1,
        integer,
      } = described(this.axes[key]);
      const [lo, hi] = extentOf(id);
      const scale = scaleOf(log, lo * factor, hi * factor);
      const [from, to] = shownPart[key];
      return {
        values: columnOf(data.members, id) ?? [],
        factor,
        integer,
        log: scale.log,
        place: (v) =>
          (MARGIN + (1 - 2 * MARGIN) * scale.to(v) - from) / (to - from),
        ends: [from, to].map((w) =>
          scale.from((w - MARGIN) / (1 - 2 * MARGIN)),
        ),
        titles: [title ?? name, ...shorter],
      };
    };
    const [ax, ay] = [axis("x"), axis("y")];
    this.strip.setDisabled(
      "reset",
      [...shownPart.x, ...shownPart.y].join() === "0,1,0,1",
    );
    const mine = curves.find((curve) => curve.i === current);
    const local = mine !== undefined && data.local?.values.length === mine.x.length ? data.local : null;
    const sample = local === null ? { line: {} } : { colormap: { name: local.colormap, range: local.truncate } };
    this.#legend(data, sample);
    Object.assign(plot, {
      left: INSET.left,
      top: INSET.top,
      right: box.width - INSET.right,
      bottom: box.height - INSET.bottom,
    });
    const px = (v) => plot.left + ax.place(v) * (plot.right - plot.left);
    const py = (v) => plot.bottom - ay.place(v) * (plot.bottom - plot.top);
    const yTicks = ticksOf(
      ay.log,
      ...ay.ends,
      Math.floor(box.height / 56),
      ay.integer,
    );
    let xTicks;
    let widths;
    for (let count = Math.floor((plot.right - plot.left) / 64); ; count--) {
      xTicks = ticksOf(ax.log, ...ax.ends, count, ax.integer);
      widths = xTicks.values.map((v) => g.measureText(xTicks.text(v)).width);
      const gaps = xTicks.values
        .slice(1)
        .map(
          (v, k) =>
            px(v) - px(xTicks.values[k]) - (widths[k] + widths[k + 1]) / 2,
        );
      if (count <= 2 || Math.min(...gaps) >= 12) break;
    }

    g.clearRect(0, 0, box.width, box.height);
    g.strokeStyle = line;
    g.fillStyle = dim;
    g.lineWidth = 1;
    g.textBaseline = "middle";
    g.textAlign = "right";
    for (const v of yTicks.values) {
      const y = Math.round(py(v)) + 0.5;
      g.beginPath();
      g.moveTo(plot.left, y);
      g.lineTo(plot.right, y);
      g.stroke();
      g.fillText(yTicks.text(v), plot.left - 8, y, plot.left - 34);
    }
    g.textBaseline = "top";
    g.textAlign = "center";
    xTicks.values.forEach((v, k) => {
      const x = Math.round(px(v)) + 0.5;
      g.beginPath();
      g.moveTo(x, plot.top);
      g.lineTo(x, plot.bottom);
      g.stroke();
      if (x - widths[k] / 2 >= 0 && x + widths[k] / 2 <= box.width)
        g.fillText(xTicks.text(v), x, plot.bottom + 6);
    });
    g.fillStyle = ink;
    const fitting = ({ titles }, room) =>
      titles.find((text) => tycho.paintedWidth(g, text, { font }) <= room) ?? titles.at(-1);
    const middle = (plot.left + plot.right) / 2;
    tycho.paintLabel(
      g,
      fitting(ax, 2 * Math.min(middle, box.width - middle)),
      middle,
      plot.bottom + 22,
      { font, align: "center", baseline: "top" },
    );
    g.save();
    g.translate(10, (plot.top + plot.bottom) / 2);
    g.rotate(-Math.PI / 2);
    const center = (plot.top + plot.bottom) / 2;
    const height = 2 * Math.min(center, box.height - center);
    tycho.paintLabel(g, fitting(ay, height), 0, 0, {
      font,
      align: "center",
      baseline: "middle",
      maxWidth: height,
    });
    g.restore();

    g.save();
    g.beginPath();
    g.rect(plot.left, plot.top, plot.right - plot.left, plot.bottom - plot.top);
    g.clip();
    this.#mark = null;
    const count = columnOf(data.members, "member").length;
    if (this.#everyMember.length !== count)
      this.#everyMember = Int32Array.from({ length: count }, (_, i) => i);
    const shades = new Array(SHADES + 1);
    let colorOf = () => ink;
    if (data.color) {
      const { parameter, colormap, truncate = [0, 1] } = data.color;
      const values = columnOf(data.members, parameter);
      const scale = scaleOf(described(parameter)?.log, ...extentOf(parameter));
      colorOf = (i) => {
        const shade = Math.round(scale.to(values[i]) * SHADES);
        return (shades[shade] ??= tycho.colormapCss(
          colormap,
          truncate[0] + (shade / SHADES) * (truncate[1] - truncate[0]),
        ));
      };
    }
    if (along) {
      this.hits.envelope = orbitEnvelope === null ? null : this.#drawOrbitEnvelope(g, mine, orbitEnvelope, { px, py, ax, ay, ink });
      this.#curves(g, this.hidden.has("family") ? [] : curves, {
        px,
        py,
        ax,
        ay,
        ink,
        colorOf,
        current,
        local,
      });
      Object.assign(this.hits, {
        members: data.shown ?? this.#everyMember,
        px: new Float32Array(0),
        py: new Float32Array(0),
      });
      g.restore();
      this.#ring(g);
      this.#place([]);
      return;
    }
    this.hits.curve = this.hits.envelope = null;
    if (envelope) {
      this.#drawEnvelope(g, { px, py, ax, ay, ink, data, floquets });
      g.restore();
      this.#ring(g);
      this.#place([]);
      return;
    }
    const at = (i) => [
      px(ax.values[i] * ax.factor),
      py(ay.values[i] * ay.factor),
    ];
    if (data.ghosts?.length > 0) {
      g.strokeStyle = dim;
      g.lineWidth = 1;
      g.setLineDash([4, 3]);
      for (const ghost of data.ghosts) {
        const [xs, ys] = [
          columnOf(ghost.members, this.axes.x),
          columnOf(ghost.members, this.axes.y),
        ];
        const breaks = new Set(ghost.pieces);
        g.beginPath();
        for (let i = 0; i < xs.length; i++) {
          const [x, y] = [px(xs[i] * ax.factor), py(ys[i] * ay.factor)];
          if (i === 0 || breaks.has(i)) g.moveTo(x, y);
          else g.lineTo(x, y);
        }
        g.stroke();
      }
      g.setLineDash([]);
    }
    const family = !this.hidden.has("family");
    const members = family
      ? (data.shown ?? this.#everyMember)
      : new Int32Array(0);
    const n = members.length;
    const breaks = new Set(data.pieces);
    g.lineWidth = 1.5;
    g.lineJoin = "round";
    if (family && n < count) {
      g.strokeStyle = g.fillStyle = dim;
      g.globalAlpha = 0.35;
      g.beginPath();
      for (let i = 0; i < count; i++) {
        const [x, y] = at(i);
        if (i === 0 || breaks.has(i)) g.moveTo(x, y);
        else g.lineTo(x, y);
        g.fillRect(x - 1, y - 1, 2, 2);
      }
      g.stroke();
      g.globalAlpha = 1;
    }
    const colors = Array.from(members, colorOf);
    const [hx, hy] = [new Float32Array(n), new Float32Array(n)];
    for (let k = 0; k < n; k++) [hx[k], hy[k]] = at(members[k]);
    Object.assign(this.hits, { members, px: hx, py: hy });
    let color = "";
    let end = -1;
    g.beginPath();
    for (let k = 1; k < n; k++) {
      if (members[k] !== members[k - 1] + 1 || breaks.has(members[k])) continue;
      if (colors[k - 1] !== color) {
        g.stroke();
        g.beginPath();
        g.strokeStyle = color = colors[k - 1];
        end = -1;
      }
      if (end !== k - 1) g.moveTo(hx[k - 1], hy[k - 1]);
      g.lineTo(hx[k], hy[k]);
      end = k;
    }
    g.stroke();
    color = "";
    for (let k = 0; k < n; k++) {
      if (colors[k] !== color) g.fillStyle = color = colors[k];
      g.fillRect(hx[k] - 1.5, hy[k] - 1.5, 3, 3);
    }
    g.strokeStyle = ink;
    g.lineWidth = 1.5;
    g.lineJoin = "miter";
    for (const i of data.selected ?? []) {
      const [x, y] = at(i);
      g.strokeRect(x - 4.5, y - 4.5, 9, 9);
    }
    if (family && data.current >= 0 && data.current < count)
      this.#target(g, ...at(data.current), ink);
    g.restore();
    this.#ring(g);
    this.#place(
      (data.marks ?? [])
        .filter(
          (mark) => mark.type in BIFURCATION && !this.hidden.has(mark.type),
        )
        .map((mark) => {
          const i = Math.floor(mark.at);
          const f = mark.at - i;
          const [x0, y0] = at(i);
          const [x1, y1] = at(Math.min(i + 1, count - 1));
          const [x, y] = [x0 + f * (x1 - x0), y0 + f * (y1 - y0)];
          const shown =
            x >= plot.left &&
            x <= plot.right &&
            y >= plot.top &&
            y <= plot.bottom;
          const {
            name,
            detail,
            marker,
            hollow = false,
            collision = false,
          } = BIFURCATION[mark.type];
          const into = mark.into ?? [];
          const list =
            into.length < 3
              ? into.join(" and ")
              : `${into.slice(0, -1).join(", ")}, and ${into.at(-1)}`;
          const tip = into.length
            ? `${name} into ${list}, displayed dashed`
            : `${name}${detail ? `: ${detail}` : ""}.`;
          return { x, y, tip, marker, hollow, collision, shown };
        }),
    );
  }

  #envelopes(data, horizon, shown) {
    const e = this.#envelope;
    const members = sampled(shown, ParameterPanel.envelopeMembers);
    const key = `${data.massRatio} ${members.join()}`;
    const orbitOf = (i) => ({
      state: INITIAL_STATE.map((id) => columnOf(data.members, id)[i]),
      period: columnOf(data.members, "period")[i],
      mass_ratio: data.massRatio,
    });
    const job = (orbits) => new tycho.LocalStabilityEnvelopeComputation(orbits, { periods: horizon, chunk: ENVELOPE_CHUNK }, () => this.#later());
    if (e.family !== data.members || e.key !== key) {
      this.#stopEnvelopes();
      Object.assign(e, { family: data.members, key, members, job: job(members.map(orbitOf)) });
    }
    if (e.job.periods !== horizon) {
      e.held = this.#currentRange(e);
      e.job.periods = horizon;
    }
    const current = data.current ?? -1;
    if (e.current !== current) {
      e.currentJob?.cancel();
      e.held = undefined;
      e.current = current;
      e.currentJob = current >= 0 && !members.includes(current) ? job([orbitOf(current)]) : null;
    }
    if (e.currentJob !== null) e.currentJob.periods = horizon;
    return e;
  }

  #currentRange(e) {
    if (e.held !== undefined && e.job.computed < e.members.length) return e.held;
    const job = e.currentJob;
    return job === null || Number.isNaN(job.lows[0]) ? null : [job.lows[0], job.highs[0]];
  }

  #stopEnvelopes() {
    const e = this.#envelope;
    e.job?.cancel();
    e.currentJob?.cancel();
    Object.assign(e, { family: null, key: "", members: [], job: null, current: -1, currentJob: null, held: undefined });
  }

  #stopOrbitEnvelope(orbit) {
    const e = this.#orbitEnvelope;
    e.job?.cancel();
    this.#orbitEnvelope = { orbit, job: null, range: orbit === null ? null : e.range };
  }

  #overHorizons(orbit, massRatio) {
    const e = this.#orbitEnvelope;
    const known = OVER_HORIZONS.get(orbit);
    if (known !== undefined) {
      e.range = [known.lows, known.highs];
      return known;
    }
    if (e.job !== null) return null;
    const period = periodOf(orbit);
    e.job = new tycho.LocalStabilityHorizonsComputation(
      [orbit.states.slice(0, 6), period, massRatio],
      alongOrbit(orbit, "time"),
      this.#horizons.map((horizon) => horizon * period),
      {},
      ({ lows, highs }) => {
        OVER_HORIZONS.set(orbit, { lows, highs });
        this.#later();
      },
    );
    return null;
  }

  #later() {
    this.#redraw ||= requestAnimationFrame(() => {
      this.#redraw = 0;
      this.draw();
    });
  }

  #drawEnvelope(g, { px, py, ax, ay, ink, data, floquets }) {
    const e = this.#envelope;
    const shown = data.shown ?? this.#everyMember;
    const xOf = (i) => px(ax.values[i] * ax.factor);
    const yOf = (v) => py(v * ay.factor);
    const runs = (list) => {
      const out = [];
      for (const i of list) {
        const run = out.at(-1);
        if (run !== undefined && !(data.pieces ?? []).some((p) => run.at(-1) < p && p <= i)) run.push(i);
        else out.push([i]);
      }
      return out;
    };
    const range = new Map();
    e.members.forEach((i, k) => {
      if (!Number.isNaN(e.job.lows[k])) range.set(i, [e.job.lows[k], e.job.highs[k]]);
    });
    const own = this.#currentRange(e);
    if (own !== null) range.set(e.current, own);
    g.lineJoin = "round";
    g.lineWidth = 1.5;
    g.strokeStyle = g.fillStyle = ink;
    if (!this.hidden.has("envelope"))
      for (const run of runs([...e.members].filter((i) => range.has(i)).sort((a, b) => a - b))) {
        g.globalAlpha = ENVELOPE_OPACITY;
        g.beginPath();
        for (const i of run) g.lineTo(xOf(i), yOf(range.get(i)[1]));
        for (const i of [...run].reverse()) g.lineTo(xOf(i), yOf(range.get(i)[0]));
        g.closePath();
        g.fill();
        g.globalAlpha = 1;
        for (const side of [0, 1]) {
          g.beginPath();
          for (const i of run) g.lineTo(xOf(i), yOf(range.get(i)[side]));
          g.stroke();
        }
      }
    if (!this.hidden.has("floquet")) {
      g.setLineDash(FLOQUET_DASH);
      for (const run of runs(shown)) {
        g.beginPath();
        for (const i of run) g.lineTo(xOf(i), yOf(floquets[i]));
        g.stroke();
      }
      g.setLineDash([]);
    }
    const [hx, hy] = [Float32Array.from(shown, xOf), Float32Array.from(shown, (i) => yOf(floquets[i]))];
    const band = this.hidden.has("envelope") ? new Map() : range;
    const floquet = !this.hidden.has("floquet");
    const known = [...band.keys()].sort((a, b) => a - b);
    const bandAt = (i) => {
      if (band.has(i)) return band.get(i);
      let [lo, hi] = [0, known.length];
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (known[m] < i) lo = m + 1;
        else hi = m;
      }
      const [a, b] = [known[lo - 1], known[lo]];
      if (a === undefined || b === undefined || (data.pieces ?? []).some((p) => a < p && p <= b)) return [];
      const t = (i - a) / (b - a);
      return band.get(a).map((v, side) => v + (band.get(b)[side] - v) * t);
    };
    const drawn = (i, k) => [...(floquet ? [hy[k]] : []), ...bandAt(i).map(yOf)];
    const top = Float32Array.from(shown, (i, k) => Math.min(...drawn(i, k)));
    const bottom = Float32Array.from(shown, (i, k) => Math.max(...drawn(i, k)));
    Object.assign(this.hits, { members: shown, px: hx, py: hy, top, bottom });
    g.lineJoin = "miter";
    if (floquet) for (const i of data.selected ?? []) g.strokeRect(xOf(i) - 4.5, yOf(floquets[i]) - 4.5, 9, 9);
    const current = data.current ?? -1;
    if (current < 0 || current >= floquets.length) return;
    const x = xOf(current);
    if (floquet) this.#target(g, x, yOf(floquets[current]), ink);
    if (!band.has(current)) return;
    const [lo, hi] = range.get(current);
    const colorOf = data.local ? this.#shadeOf(data.local) : () => ink;
    const pieces = Math.max(1, Math.ceil(Math.abs(yOf(hi) - yOf(lo))));
    const values = Float64Array.from({ length: pieces + 1 }, (_, r) => lo + ((hi - lo) * r) / pieces);
    g.lineWidth = 2;
    this.#shaded(g, values.map(() => x), values.map(yOf), values, colorOf);
    for (const v of [lo, hi]) {
      g.strokeStyle = colorOf(v);
      g.beginPath();
      g.moveTo(x - 5, yOf(v));
      g.lineTo(x + 5, yOf(v));
      g.stroke();
    }
  }

  #drawOrbitEnvelope(g, curve, { lows, highs }, { px, py, ax, ay, ink }) {
    const x = Float32Array.from(curve.x, (v) => px(v * ax.factor));
    const [bottom, top] = [lows, highs].map((values) => Float32Array.from(values, (v) => py(v * ay.factor)));
    const passes = passesOf(curve.x);
    g.fillStyle = g.strokeStyle = ink;
    g.globalAlpha = ENVELOPE_OPACITY;
    for (const pass of passes) {
      g.beginPath();
      for (const r of pass) g.lineTo(x[r], top[r]);
      for (const r of [...pass].reverse()) g.lineTo(x[r], bottom[r]);
      g.fill();
    }
    g.globalAlpha = 1;
    g.lineWidth = 1;
    g.lineJoin = "round";
    for (const side of [top, bottom]) {
      g.beginPath();
      for (let r = 0; r < x.length; r++) g.lineTo(x[r], side[r]);
      g.stroke();
    }
    return { px: x, top, bottom, passes };
  }

  #target(g, x, y, ink) {
    const { plot } = this;
    g.strokeStyle = ink;
    g.globalAlpha = 0.45;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(Math.round(x) + 0.5, plot.top);
    g.lineTo(Math.round(x) + 0.5, plot.bottom);
    g.moveTo(plot.left, Math.round(y) + 0.5);
    g.lineTo(plot.right, Math.round(y) + 0.5);
    g.stroke();
    g.globalAlpha = 1;
    this.#mark = { x, y, ink };
  }

  #ring(g) {
    if (this.#mark === null) return;
    const { x, y, ink } = this.#mark;
    const { left, right, top, bottom } = this.plot;
    if (x < left || x > right || y < top || y > bottom) return;
    g.lineWidth = 2;
    g.strokeStyle = g.fillStyle = ink;
    g.beginPath();
    g.arc(x, y, 3, 0, 2 * Math.PI);
    g.fill();
    g.beginPath();
    g.arc(x, y, 8, 0, 2 * Math.PI);
    g.stroke();
  }

  #curves(g, curves, { px, py, ax, ay, ink, colorOf, current, local }) {
    let hit = null;
    g.lineJoin = "round";
    for (const curve of curves) {
      const mine = curve.i === current;
      const n = curve.x.length;
      const [cx, cy] = [new Float32Array(n), new Float32Array(n)];
      for (let r = 0; r < n; r++) {
        cx[r] = px(curve.x[r] * ax.factor);
        cy[r] = py(curve.y[r] * ay.factor);
      }
      g.lineWidth = mine ? 2 : 1.5;
      if (mine && local !== null) this.#shaded(g, cx, cy, local.values, this.#shadeOf(local));
      else {
        g.strokeStyle = mine ? ink : colorOf(curve.i);
        g.beginPath();
        for (let r = 0; r < n; r++) g.lineTo(cx[r], cy[r]);
        g.stroke();
      }
      if (mine) hit = { px: cx, py: cy, time: curve.time };
    }
    g.lineJoin = "miter";
    for (const curve of curves) {
      const x = px(atClock(curve.time, curve.x, this.#clock) * ax.factor);
      const y = py(atClock(curve.time, curve.y, this.#clock) * ay.factor);
      if (curve.i === current) {
        this.#target(g, x, y, ink);
        hit.at = [x, y];
      } else {
        g.strokeStyle = ink;
        g.lineWidth = 1.5;
        g.strokeRect(x - 4.5, y - 4.5, 9, 9);
      }
    }
    this.hits.curve = hit;
  }

  #shadeOf({ range: [lo, hi], colormap, truncate }) {
    const shades = new Array(SHADES + 1);
    return (v) => {
      const shade = Math.round(Math.min(1, Math.max(0, (v - lo) / (hi - lo))) * SHADES);
      return (shades[shade] ??= tycho.colormapCss(colormap, truncate[0] + (shade / SHADES) * (truncate[1] - truncate[0])));
    };
  }

  #shaded(g, cx, cy, values, colorOf) {
    let color = "";
    for (let r = 1; r < cx.length; r++) {
      const next = colorOf((values[r - 1] + values[r]) / 2);
      if (next !== color) {
        if (color !== "") g.stroke();
        g.strokeStyle = color = next;
        g.beginPath();
        g.moveTo(cx[r - 1], cy[r - 1]);
      }
      g.lineTo(cx[r], cy[r]);
    }
    if (color !== "") g.stroke();
  }

  #legend(data, curve) {
    const family = data.color ? { colormap: { name: data.color.colormap, range: data.color.truncate ?? [0, 1] } } : { line: {} };
    const enveloped = this.#envelopeShown || this.#orbitEnvelopeShown;
    const { hyperbolic, ...others } = BIFURCATION;
    const entries = [
      this.#envelopeShown
        ? { id: "floquet", label: "Floquet", alternate: "Member", line: { dash: FLOQUET_DASH } }
        : this.#along
          ? { id: "family", label: "Member", alternate: "Family", ...curve }
          : { id: "family", label: "Family", alternate: "Member", ...family },
      ...Object.entries(enveloped ? others : BIFURCATION).map(([id, { label, marker }]) => ({
        id,
        label,
        marker: {
          shape: marker,
          ...(SAMPLE[marker] ?? {
            size: 10,
            color: "var(--bg)",
            edge: "var(--fg)",
            edgeWidth: 1.5,
          }),
        },
      })),
      ...(enveloped ? [{ id: "envelope", label: "Envelope", alternate: hyperbolic.label, line: { band: true, opacity: 0.3 } }] : []),
    ].map((entry) =>
      (this.#along || this.#envelopeShown) && !["family", "envelope", "floquet"].includes(entry.id)
        ? { ...entry, hidden: true, fixed: true }
        : { ...entry, hidden: this.hidden.has(entry.id) },
    );
    const listed = JSON.stringify(entries);
    if (listed === this.#legendListed) return;
    this.#legendListed = listed;
    this.legend.entries = entries;
    this.#fitLegend();
  }

  #place(marks) {
    marks = marks.filter((mark) => mark.shown);
    const half =
      parseFloat(getComputedStyle(this.marks).getPropertyValue("--mark")) / 2;
    const under = (button, mark) =>
      Math.max(Math.abs(mark.x - button.x), Math.abs(mark.y - button.y)) <
      half + 1;
    const rank = (mark) => (mark.collision ? 2 : mark.hollow ? 1 : 0);
    const ranked = [...marks].sort((a, b) => rank(a) - rank(b));
    const buttons = [];
    for (const mark of ranked)
      if (!buttons.some((button) => under(button, mark))) buttons.push(mark);
    const nodes = [...this.marks.children];
    while (nodes.length < marks.length) {
      const node = tag("button", { type: "button", class: "mark" });
      tycho.attachTip(node);
      this.marks.append(node);
      nodes.push(node);
    }
    for (const node of nodes.slice(marks.length)) node.remove();
    marks.forEach((mark, k) => {
      const node = nodes[k];
      const own = buttons.includes(mark);
      node.classList.toggle("hollow", mark.hollow);
      node.classList.toggle("collision", mark.collision);
      if (node.dataset.shape !== mark.marker) {
        node.dataset.shape = mark.marker;
        const svg = document.createElementNS(
          "http://www.w3.org/2000/svg",
          "svg",
        );
        svg.setAttribute("viewBox", "0 0 12 12");
        svg.setAttribute("aria-hidden", "true");
        const path = document.createElementNS(
          "http://www.w3.org/2000/svg",
          "path",
        );
        path.setAttribute("d", GLYPH[mark.marker]);
        svg.append(path);
        node.replaceChildren(svg);
      }
      node.classList.toggle("covered", !own);
      node.style.left = `${mark.x}px`;
      node.style.top = `${mark.y}px`;
      node.tabIndex = own ? 0 : -1;
      if (own) {
        node.dataset.tip = tipLines(
          ranked
            .filter((other) => under(mark, other))
            .map((other) => other.tip),
        );
        node.setAttribute("aria-label", tycho.plainLabel(node.dataset.tip));
        node.removeAttribute("aria-hidden");
      } else {
        delete node.dataset.tip;
        node.removeAttribute("aria-label");
        node.setAttribute("aria-hidden", "true");
      }
    });
  }
}
