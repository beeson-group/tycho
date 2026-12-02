// The page of the periodic orbit catalog. The whole body is built here around one <tycho-viewer>. The catalog is read from the block
// #catalog-data, and the viewer is handed the orbits that are propagated here. build.py joins catalog.js and this file into one module.
import { Catalog, Slot, STATE, FLIPPED, units, branchName, spread, statesCsv } from './catalog.js';

/* global tycho */

// the members of the faint family are propagated at a looser tolerance than TOLERANCE, since each is one thin line among many
const FAINT = { rtol: 1e-9, atol: 1e-9, maxSamples: 160, minSamples: 96 };
const BOLD = { maxSamples: 2048, minSamples: 256 };
const PREVIEWS = [10, 20, 30, 50, 100];
const PHONE = '(max-width: 760px)';
// every member is drawn over one loop of the clock
const CLOCK = { mode: 'fraction', channels: ['time'], frame_count: 720, seconds: 12 };
// turbo, sampled at ten equal steps
const COLORMAP = ['#30123b', '#4662d7', '#36aaf9', '#1ae4b6', '#72fe5e', '#c7ef34', '#fabb39', '#f66b19', '#cb2a04', '#7a0403'];

/**
 * The parameters of a member that the page shows. Each has its short label for a menu, a readout, or a column, its long label for
 * an axis or a filter, and its unit. The title of its axis is given where it differs from the long label. The title of its colorbar
 * is given where it differs from the short label, and for its logarithm where it is colored by one.
 */
const PARAMETER = {
  jacobi: { name: 'C', long: 'Jacobi constant, C', log: false, unit: () => '' },
  period: { name: 'T', long: 'Period, T', log: false, unit: (u) => u.timeUnit, factor: (u) => u.time },
  stability: {
    name: 'stability',
    long: 'Stability index',
    log: true,
    unit: () => '',
    axis: 'Stability index, ½(|λₘₐₓ| + 1/|λₘₐₓ|)',
    bar: 'Stability index',
    logarithm: 'log₁₀ stability index',
  },
  x: { name: 'x₀', long: 'Initial x, x₀', log: false, unit: (u) => u.lengthUnit, factor: (u) => u.length },
  y: { name: 'y₀', long: 'Initial y, y₀', log: false, unit: (u) => u.lengthUnit, factor: (u) => u.length },
  z: { name: 'z₀', long: 'Initial z, z₀', log: false, unit: (u) => u.lengthUnit, factor: (u) => u.length },
  vx: { name: 'ẋ₀', long: 'Initial x-velocity, ẋ₀', log: false, unit: (u) => u.velocityUnit, factor: (u) => u.velocity },
  vy: { name: 'ẏ₀', long: 'Initial y-velocity, ẏ₀', log: false, unit: (u) => u.velocityUnit, factor: (u) => u.velocity },
  vz: { name: 'ż₀', long: 'Initial z-velocity, ż₀', log: false, unit: (u) => u.velocityUnit, factor: (u) => u.velocity },
};

/** The explanations. One is kept only for what cannot be read from its label. */
const TIP = {
  jacobi: 'The Jacobi constant, x² + y² + 2(1 − μ)/r₁ + 2μ/r₂ − v², in DU²/TU².',
  source: "JPL for a member of JPL's catalog, and DyLAN for a member computed with pydylan past an end of JPL's family.",
  members: 'The initial conditions of the selected members, or of every member in the table when none is selected.',
  states: 'The states along one period of the orbit of the current member, the member on the slider.',
  kept: 'The members of the branch in this page, after the thinning.',
  jpl: "The members of the branch in JPL's catalog, before the thinning.",
  added: "The members computed with pydylan past the ends of JPL's family, before the thinning.",
  pieces: 'A piece is a stretch of the family between two gaps.',
};
const CHART =
  'One parameter of the members against another. A click makes the nearest member current, and the arrow keys step through the members. ' +
  'The wheel, a pinch, a drag with the right button, and the keys + and - zoom. A drag away from the members, or a drag with the wheel button, ' +
  'moves the view. A double click or the key 0 resets it.';
// the margin around the values on each axis of the parameter panel, as a fraction of the axis, and the smallest part of an axis
// that a zoom shows
const MARGIN = 0.04;
const DEEPEST = 1 / 2000;
// a component of the initial state whose span is smaller than this fraction of the widest span of its kind, position or velocity, is
// numerical error, as is y₀ of a halo orbit. above 1e-6, these fractions in the catalog leave their widest gap between 5e-4 and 2e-3
const ROUNDOFF = 1e-3;
// the repository of pydylan, with which the members past the ends of JPL's families were computed
const PYDYLAN = 'https://github.com/beeson-group/pydylan';
// the zoom of a drag with the right button, as the logarithm of its factor per pixel. as in a panel of the viewer, 100 px zoom by two
const ZOOM_DRAG = Math.LN2 / 100;

/**
 * The name of each type of bifurcation and collision that the page marks, and what happens there. A `hollow` type is marked by a hollow
 * circle, and only while its switch in the settings is on. A `collision` is marked by a cross, and every other type by a diamond.
 */
const BIFURCATION = {
  tangent: { name: 'Tangent bifurcation' },
  fold: { name: 'Simple fold bifurcation' },
  doubling: { name: 'Period-doubling bifurcation', detail: 'a family with twice this period starts here' },
  tripling: { name: 'Period-tripling bifurcation', detail: 'a family with three times this period starts here', hollow: true },
  quadrupling: { name: 'Period-quadrupling bifurcation', detail: 'a family with four times this period starts here', hollow: true },
  krein: {
    name: 'Krein collision',
    detail: 'two pairs of eigenvalues on the unit circle meet here, and the orbits are complex unstable on one side',
    collision: true,
  },
  hyperbolic: {
    name: 'Collision of two hyperbolic pairs',
    detail: 'two pairs of real eigenvalues meet here, and the orbits are complex unstable on one side',
    collision: true,
  },
};

const PALETTE = {
  dark: { ink: '#f2f2ef', dim: '#8d8d88', truncate: [0.1, 0.92] },
  light: { ink: '#141413', dim: '#77756f', truncate: [0, 0.95] },
};

// the planets and the Sun after the pairs of solar-system-matlab, the lighter on the dark page and the darker on the light page
const BODY_COLOR = {
  Sun: ['#ffcc33', '#fc9601'],
  Earth: ['#56b4e9', '#56b4e9'],
  Moon: ['#999999', '#999999'],
  Mars: ['#e27b58', '#663926'],
  Phobos: ['#8a7f73', '#5e544a'],
  Jupiter: ['#d39c7e', '#90614d'],
  Europa: ['#c8b48c', '#8a7650'],
  Saturn: ['#a49b72', '#7b7869'],
  Enceladus: ['#dfeaf0', '#7f9aa8'],
  Titan: ['#d9a441', '#a8701c'],
};

/** The color of a body by its name on the dark or the light page, and the ink for a body without its own. */
const bodyColor = (name, theme) => BODY_COLOR[name]?.[theme === 'dark' ? 0 : 1] ?? PALETTE[theme].ink;

const DOM_PROPERTIES = new Set(['text', 'value', 'checked', 'disabled', 'hidden', 'selected']);

/** An element with its attributes, its listeners (keys that start with `on`), and its children. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (DOM_PROPERTIES.has(key)) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined));
  return node;
}

/** A number as it is shown in a field or in a range, with at most `digits` significant digits. */
function show(value, digits = 6) {
  if (!Number.isFinite(value)) return '';
  const size = Math.abs(value);
  if (size !== 0 && (size < 1e-4 || size >= 1e9)) return value.toExponential(digits - 1);
  return String(Number(value.toPrecision(digits)));
}

/** A number as it is shown in a readout or in the table, with `digits` significant digits, so that its width stays the same. */
function fixed(value, digits) {
  if (!Number.isFinite(value)) return '';
  const size = Math.abs(value);
  if (size !== 0 && (size < 1e-4 || size >= 10 ** digits)) return value.toExponential(digits - 1);
  return value.toPrecision(digits);
}

/**
 * The map `to` of a parameter from its values between `lo` and `hi` onto [0, 1], logarithmic for a wide range of the stability, and
 * its inverse `from`. A parameter with one value lies in the middle of an axis as wide as this value.
 */
function scaleOf(parameter, lo, hi) {
  const log = PARAMETER[parameter].log && lo > 0 && hi / lo >= 30;
  const [f, inverse] = log ? [Math.log10, (v) => 10 ** v] : [(v) => v, (v) => v];
  const [a, b] = [f(lo), f(hi)];
  const width = b > a ? b - a : Math.abs(a) || 1;
  return { log, lo, hi, to: (v) => (b > a ? (f(v) - a) / width : 0.5), from: (t) => inverse(a + (b > a ? t : t - 0.5) * width) };
}

/** The short label of a parameter with its unit, as the title of a column, or its label `of` another length. */
function titled(parameter, u, of = 'name') {
  const name = PARAMETER[parameter].unit(u);
  return `${PARAMETER[parameter][of]}${name ? ` [${name}]` : ''}`;
}

/** The name of a branch, e.g. `Halo, L1, Northern`, with its parts joined by `joint`. */
function nameOf(record, joint = ', ') {
  return [catalog.families.find((f) => f.id === record.family)?.name, record.libr === null ? null : `L${record.libr}`, branchName(record.branch) || null]
    .filter(Boolean)
    .join(joint);
}

/** The tooltip of a bifurcation or a collision: its type, the families born there, and what happens there. */
function bifurcationTip(bifurcation) {
  const { name, detail } = BIFURCATION[bifurcation.type];
  const names = bifurcation.into.map((key) => nameOf(catalog.records.get(key), ' '));
  const list = names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')}, and ${names.at(-1)}`;
  return `${name}${names.length ? ` into ${list}, drawn dashed` : ''}${detail ? `: ${detail}` : ''}.`;
}

const container = await tycho.Container.parse(tycho.decodeEmbedded(document.getElementById('catalog-data').textContent));
const catalog = new Catalog(container);
const phone = matchMedia(PHONE);
const darkScheme = matchMedia('(prefers-color-scheme: dark)');

const view = {
  dimensional: false,
  colorBy: 'jacobi',
  count: 30,
  chart: { x: 'jacobi', y: 'x' },
  // the part of each axis of the parameter panel that is shown, as fractions of the axis. [0, 1] is the whole axis
  window: { x: [0, 1], y: [0, 1] },
  sort: { key: 'member', down: false },
  // whether the period-tripling and -quadrupling bifurcations are marked
  tripling: false,
  theme: darkScheme.matches ? 'dark' : 'light',
};

/** The family that is shown, with its filters and its current member. */
const slot = new Slot(catalog, {
  system: catalog.systems.some((s) => s.id === 'earth-moon') ? 'earth-moon' : catalog.systems[0].id,
  family: 'halo',
  libr: 1,
  branch: 'N',
});

/** What is drawn of the family: the selected members, the propagated orbits, and the places of the previewed members. */
const drawn = { selected: new Set(), faint: new Map(), bold: null, extents: {}, positions: new Int32Array(0) };

const system = () => catalog.system(slot.record.system);
const unit = () => units(system(), view.dimensional);

/**
 * The smallest and the largest value of a parameter over the members of the family. A component of the initial state that is numerical
 * error spans as much as the widest component of its kind, with every member in the middle.
 */
function extentOf(parameter) {
  if (drawn.extents[parameter] === undefined) {
    const branch = slot.branch;
    const [lo, hi] = branch.extent(parameter);
    const j = STATE.indexOf(parameter);
    const kind = j < 0 ? [] : STATE.slice(j - (j % 3), j - (j % 3) + 3);
    const widest = Math.max(0, ...kind.map((name) => branch.extent(name)).map(([a, b]) => b - a));
    drawn.extents[parameter] = hi - lo < ROUNDOFF * widest ? [(lo + hi - widest) / 2, (lo + hi + widest) / 2] : [lo, hi];
  }
  return drawn.extents[parameter];
}

/** The place of member `i` in the colormap of the family, in [0, 1]. */
function shade(i) {
  const [lo, hi] = extentOf(view.colorBy);
  return scaleOf(view.colorBy, lo, hi).to(slot.branch.value(view.colorBy, i));
}

/** How the family is colored in the viewer: the value of a member, the range of the values, and the title of the colorbar with its unit. */
function coloring() {
  const u = unit();
  const parameter = view.colorBy;
  const factor = PARAMETER[parameter].factor?.(u) ?? 1;
  const [lo, hi] = extentOf(parameter);
  const log = scaleOf(parameter, lo, hi).log;
  const f = log ? Math.log10 : (v) => v * factor;
  return {
    value: (i) => f(slot.branch.value(parameter, i)),
    range: [f(lo), hi > lo ? f(hi) : f(lo) + 1],
    label: log ? PARAMETER[parameter].logarithm : titled(parameter, u, 'bar' in PARAMETER[parameter] ? 'bar' : 'name'),
  };
}

/**
 * The color of member `i` in the parameter panel, at a multiple of 1/128 of the colormap. Neighbors along the family thus often share
 * a color, and the segments of the line of the family between them are drawn together.
 */
function shadeCss(i) {
  const [from, to] = PALETTE[view.theme].truncate;
  return tycho.colormapCss(COLORMAP, from + (Math.round(shade(i) * 128) / 128) * (to - from));
}

// The orbits and the arrays of the viewer.

function faintOrbit(i) {
  let orbit = drawn.faint.get(i);
  if (orbit === undefined) {
    if (drawn.faint.size > 600) drawn.faint.clear();
    orbit = slot.branch.orbit(i, FAINT);
    drawn.faint.set(i, orbit);
  }
  return orbit;
}

function boldOrbit() {
  if (drawn.bold?.member !== slot.member) drawn.bold = { member: slot.member, orbit: slot.branch.orbit(slot.member, BOLD) };
  return drawn.bold.orbit;
}

/** The arrays of one trajectory set, with the positions in the units shown and the nondimensional time, which is the angle of the rotating frame. */
function packSet(name, orbits, length) {
  const total = orbits.reduce((sum, orbit) => sum + orbit.time.length, 0);
  const positions = new Float64Array(3 * total);
  const time = new Float64Array(total);
  const offsets = new Uint32Array(orbits.length + 1);
  let at = 0;
  orbits.forEach((orbit, k) => {
    for (let r = 0; r < orbit.time.length; r++, at++) {
      for (let c = 0; c < 3; c++) positions[3 * at + c] = orbit.states[6 * r + c] * length;
      time[at] = orbit.time[r];
    }
    offsets[k + 1] = at;
  });
  return { [`${name}/offsets`]: offsets, [`${name}/positions`]: { data: positions, shape: [total, 3] }, [`${name}/time`]: time };
}

/** The distance of every previewed member from the current one, counted in filtered members, by which the neighbors of the current member are lit. */
function offsetArrays() {
  const at = slot.position;
  return { 'family/offset': Float64Array.from(drawn.positions, (p) => p - at) };
}

function familyArrays(length) {
  const members = slot.members;
  drawn.positions = members.length > 0 ? spread(members.length, view.count) : Int32Array.of(0);
  const indices = members.length > 0 ? Array.from(drawn.positions, (p) => members[p]) : [slot.member];
  const arrays = { ...packSet('family', indices.map(faintOrbit), length), 'family/value': Float64Array.from(indices, coloring().value), ...offsetArrays() };
  if (drawn.selected.size > 0) Object.assign(arrays, packSet('selected', [...drawn.selected].map(faintOrbit), length));
  return arrays;
}

function orbitArrays(length) {
  return { ...packSet('orbit', [boldOrbit()], length), 'orbit/value': Float64Array.of(coloring().value(slot.member)) };
}

/** The surfaces of the two bodies as three circles each, in the rotating frame. */
function surfaceArrays(length) {
  const { mass_ratio: mu, lunit, radius_primary: r1, radius_secondary: r2 } = system();
  const circles = [];
  const n = 48;
  for (const [center, radius] of [
    [-mu, r1 / lunit],
    [1 - mu, r2 / lunit],
  ])
    for (const [u, v] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ]) {
      const states = new Float64Array(6 * (n + 1));
      for (let k = 0; k <= n; k++) {
        states[6 * k] = center;
        states[6 * k + u] += radius * Math.cos((2 * Math.PI * k) / n);
        states[6 * k + v] += radius * Math.sin((2 * Math.PI * k) / n);
      }
      circles.push({ time: new Float64Array(n + 1), states });
    }
  const { 'surfaces/time': unused, ...arrays } = packSet('surfaces', circles, length);
  return arrays;
}

function allArrays() {
  const { length } = unit();
  return Object.assign(orbitArrays(length), surfaceArrays(length), familyArrays(length));
}

/**
 * The cameras of the three panels above the plane of a planar family, each with one keyframe that holds the drawn orbits, the
 * secondary, and the libration point of the family. The rotating panel is centered on the box of these points. An inertial panel is
 * centered on its body, around which the points turn, and it holds the circle that they sweep. A keyframe gives the width of the
 * window, hence the height of the window follows from the aspect of the panel area, which is read when the scene is made.
 */
function camerasAbove(arrays, length) {
  const { mass_ratio: mu, L } = system();
  const xy = [(1 - mu) * length, 0];
  if (slot.record.libr !== null) xy.push(L[slot.record.libr - 1][0] * length, L[slot.record.libr - 1][1] * length);
  for (const name of ['family', 'selected', 'orbit']) {
    const p = arrays[`${name}/positions`]?.data ?? [];
    for (let k = 0; k < p.length; k += 3) xy.push(p[k], p[k + 1]);
  }
  const area = viewer.shadowRoot?.querySelector('.panel-area')?.getBoundingClientRect();
  const aspect = area && area.height > 0 ? area.width / area.height : 1;
  // a tenth of margin, as in the fit of the viewer
  const camera = (cx, cy, width, height) => ({
    kind: '3d',
    keyframes: [{ at: 0, center: [cx, cy, 0], width: 1.1 * Math.max(width, height * aspect), azimuth: -90, elevation: 90 }],
  });
  const box = [Infinity, -Infinity, Infinity, -Infinity];
  for (let k = 0; k < xy.length; k += 2) {
    box[0] = Math.min(box[0], xy[k]);
    box[1] = Math.max(box[1], xy[k]);
    box[2] = Math.min(box[2], xy[k + 1]);
    box[3] = Math.max(box[3], xy[k + 1]);
  }
  const around = (x) => {
    let r = 0;
    for (let k = 0; k < xy.length; k += 2) r = Math.max(r, Math.hypot(xy[k] - x, xy[k + 1]));
    return camera(0, 0, 2 * r, 2 * r);
  };
  return {
    rotating: camera((box[0] + box[1]) / 2, (box[2] + box[3]) / 2, box[1] - box[0], box[3] - box[2]),
    'inertial-primary': around(-mu * length),
    'inertial-secondary': around((1 - mu) * length),
  };
}

/**
 * The scene of the viewer for the current system, units, and theme, over the arrays of `allArrays`. Its keys are written in the same
 * order at each call.
 */
function sceneOf(arrays) {
  const { mass_ratio: mu, primary, secondary, L } = system();
  const u = unit();
  const palette = PALETTE[view.theme];
  const set = (id, trajectories) => ({
    frame: 'rotating',
    trajectories,
    offsets: `${id}/offsets`,
    positions: `${id}/positions`,
    channels: { time: { array: `${id}/time` } },
  });
  const { label, range } = coloring();
  const value = { array: 'family/value', label };
  const familyColor = { parameter: 'value', colormap: COLORMAP, range, truncate: palette.truncate };
  const sets = {
    family: { ...set('family', drawn.positions.length), parameters: { value, offset: { array: 'family/offset' } } },
    ...(drawn.selected.size > 0 ? { selected: set('selected', drawn.selected.size) } : {}),
    orbit: { ...set('orbit', 1), parameters: { value: { ...value, array: 'orbit/value' } } },
    surfaces: { frame: 'rotating', trajectories: 6, offsets: 'surfaces/offsets', positions: 'surfaces/positions' },
  };
  const layers = (inertial) => [
    {
      kind: 'trajectories',
      sets: { set: 'family' },
      members: 'all',
      color: familyColor,
      opacity: 0.35,
      width: 1,
      highlight: { input: 'near', width: 1, opacity: 0.75, kernel: { width: 0.07, opacity: 0.75 } },
    },
    ...(drawn.selected.size > 0 ? [{ kind: 'trajectories', sets: { set: 'selected' }, members: 'all', color: palette.ink, opacity: 0.85, width: 1.5 }] : []),
    {
      kind: 'trajectories',
      sets: { set: 'orbit' },
      members: { index: 0 },
      color: familyColor,
      width: 2.5,
      head: { size: 11, edge: palette.ink, edge_width: 1.5 },
    },
    { kind: 'trajectories', sets: { set: 'orbit' }, members: { index: 0 }, reveal: 'trail', trail: { fraction: 0.06 }, color: palette.ink, width: 2 },
    { kind: 'trajectories', sets: { set: 'surfaces' }, members: 'all', read_from: 'reference', fit: false, color: palette.ink, opacity: 0.7, width: 1 },
    { kind: 'body', body: 'primary', ...(inertial ? { trail: { fraction: 1 } } : {}), size: 8 },
    { kind: 'body', body: 'secondary', ...(inertial ? { trail: { fraction: 1 } } : {}), size: 6 },
    ...L.map((_, k) => ({ kind: 'body', body: `L${k + 1}`, size: 4 })),
    { kind: 'axes' },
    { kind: 'grid' },
  ];
  const reference = { sets: { set: 'orbit' }, member: { index: 0 } };
  const frame = (label, rest) => ({ label, axes: ['x', 'y', 'z'], unit: u.lengthUnit, ...rest });
  const above = catalog.families.find((f) => f.id === slot.record.family).planar ? camerasAbove(arrays, u.length) : null;
  const panel = (label, frameId, inertial) => ({ label, frame: frameId, camera: above?.[frameId] ?? { kind: '3d' }, reference, layers: layers(inertial) });

  return {
    format: 'tycho-scene',
    version: `${tycho.SCENE_MAJOR}.${tycho.SCENE_MINOR}`,
    requires: above ? ['layers.read_from', 'camera.keyframes_3d'] : ['layers.read_from'],
    frames: {
      rotating: frame('rotating'),
      inertial: frame('inertial', { parent: 'rotating', rotation: { axis: 'z', angle: { channel: 'time' } } }),
      'inertial-primary': frame(`inertial, ${primary}`, { parent: 'inertial', origin: { body: 'primary' } }),
      'inertial-secondary': frame(`inertial, ${secondary}`, { parent: 'inertial', origin: { body: 'secondary' } }),
    },
    bodies: {
      primary: { label: primary, frame: 'rotating', position: [-mu * u.length, 0, 0], color: bodyColor(primary, view.theme) },
      secondary: { label: secondary, frame: 'rotating', position: [(1 - mu) * u.length, 0, 0], color: bodyColor(secondary, view.theme) },
      ...Object.fromEntries(
        L.map((p, k) => [`L${k + 1}`, { label: `L${k + 1}`, frame: 'rotating', position: p.map((v) => v * u.length), color: palette.dim }]),
      ),
    },
    trajectory_sets: sets,
    // near lights the current member and its neighbors along the family, and member makes the colorbar a slider over the coloring value
    inputs: {
      near: { kind: 'parameter', parameter: 'offset', default: 0 },
      member: { kind: 'parameter', parameter: 'value', default: coloring().value(slot.member) },
    },
    clock: CLOCK,
    panels: {
      rotating: panel('rotating', 'rotating', false),
      'inertial-primary': panel(`inertial, ${primary}`, 'inertial-primary', true),
      'inertial-secondary': panel(`inertial, ${secondary}`, 'inertial-secondary', true),
    },
    initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'rotating' } }, layout: { kind: 'panel', id: 'p1' } },
  };
}

// Updates of the viewer. A change marks what became stale, and the viewer is handed the arrays once, in the next animation frame.

const ORBIT = 1;
const SCENE = 2;
const FIT = 3;
const stale = { level: FIT, frame: 0, busy: false, waiting: [] };
let viewer = null;
let loaded = false;
let following = false;

function mark(level) {
  stale.level = Math.max(stale.level, level);
  if (stale.frame === 0) stale.frame = requestAnimationFrame(flush);
}

async function flush() {
  stale.frame = 0;
  if (stale.busy || viewer === null) return;
  stale.busy = true;
  const level = loaded ? stale.level : FIT;
  stale.level = 0;
  try {
    if (level >= SCENE) {
      // the arrays come first, since the trajectories of the scene are counted from them
      const arrays = allArrays();
      await viewer.loadArrays(JSON.stringify(sceneOf(arrays)), arrays, { keepView: level < FIT });
      loaded = true;
    } else if (level > 0) {
      await viewer.updateArrays(Object.assign(orbitArrays(unit().length), offsetArrays()));
    }
    if (level > 0) viewer.setInput('member', coloring().value(slot.member));
    say('');
  } catch (error) {
    say(error.message);
  }
  drawChart();
  syncPlay();
  syncClock();
  placeClock();
  stale.busy = false;
  if (stale.level > 0) mark(0);
  else rest();
}

function rest() {
  if (stale.level > 0 || stale.busy || stale.frame !== 0) return;
  for (const done of stale.waiting.splice(0)) done();
}

/** Resolves once every change made so far is shown in the viewer. */
function idle() {
  return new Promise((done) => {
    stale.waiting.push(done);
    rest();
  });
}

// The explanations. Each is the tooltip of an info icon beside the label that it explains. The tooltip is opened while the pointer
// of a mouse is over the icon, while the icon has the focus of the keyboard, and by a tap on the icon.

const ui = {};
ui.tip = el('div', { id: 'tip', role: 'tooltip', hidden: true });
let explained = null;

function showTip(anchor) {
  if (!anchor.dataset.tip) return hideTip();
  explained = anchor;
  ui.tip.textContent = anchor.dataset.tip;
  ui.tip.hidden = false;
  const box = anchor.getBoundingClientRect();
  const { width, height } = ui.tip.getBoundingClientRect();
  const below = box.bottom + 6 + height <= innerHeight;
  ui.tip.style.left = `${Math.max(8, Math.min(box.left, innerWidth - width - 8))}px`;
  ui.tip.style.top = `${below ? box.bottom + 6 : Math.max(8, box.top - height - 6)}px`;
}

function hideTip() {
  explained = null;
  ui.tip.hidden = true;
}

/** The info icon that opens `text`, the explanation of what is called `name`. */
function info(text, name) {
  const node = el(
    'button',
    {
      type: 'button',
      class: 'info',
      'data-tip': text,
      'aria-label': `About ${name}`,
      'aria-describedby': 'tip',
      // a tap opens and closes the explanation. under a mouse it is already open
      onclick: (event) => (explained === node && event.pointerType !== 'mouse' ? hideTip() : showTip(node)),
    },
    tycho.icon('info'),
  );
  return node;
}

document.addEventListener('pointerover', (event) => {
  if (event.pointerType !== 'mouse') return;
  const anchor = event.target.closest?.('.info, .mark') ?? null;
  if (anchor === explained) return;
  if (anchor === null) hideTip();
  else showTip(anchor);
});
document.addEventListener('pointerdown', (event) => event.target.closest?.('.info, .mark') || hideTip(), true);
document.addEventListener('focusin', (event) => event.target.matches?.('.info:focus-visible, .mark:focus-visible') && showTip(event.target));
document.addEventListener('focusout', hideTip);
document.addEventListener('keydown', (event) => event.key === 'Escape' && hideTip());
document.addEventListener('scroll', hideTip, { capture: true, passive: true });
// the pointer of a finger leaves the page when the finger is lifted, before the click that opens an explanation
document.documentElement.addEventListener('pointerleave', (event) => event.pointerType === 'mouse' && hideTip());

// The controls of the first screen.

function say(text) {
  ui.status.textContent = text;
  ui.status.hidden = text === '';
}

function field(name, label, control) {
  control.id = `f-${name}`;
  return el('div', { class: 'field', 'data-field': name }, el('span', { class: 'name' }, el('label', { for: control.id, text: label })), control);
}

function select(name, label, onchange) {
  const control = el('select', { name, onchange: () => onchange(control.value) });
  return { control, field: field(name, label, control) };
}

function fill(control, options, value) {
  // a menu that does not apply to the family keeps its place, and is disabled
  control.disabled = options.length === 0;
  const shown = options.length === 0 ? [['', '–']] : options;
  control.replaceChildren(...shown.map(([id, text]) => el('option', { value: String(id), text, selected: String(id) === String(value) })));
}

function segmented(name, label, options, value, onchange) {
  const group = el(
    'div',
    { class: 'segmented', id: name, role: 'radiogroup', 'aria-label': label },
    options.map(([id, text]) =>
      el('label', {}, el('input', { type: 'radio', name, value: id, checked: id === value, onchange: () => onchange(id) }), el('span', { text })),
    ),
  );
  return el('div', { class: 'field', 'data-field': name }, el('span', { class: 'name' }, el('span', { text: label })), group);
}

/** A label and its value in a list of readouts. The pair has an info icon when `tip` is a text, and an empty text is one that is written later. */
function pair(term, tip) {
  const value = el('dd');
  const icon = tip === undefined ? null : info(tip, term);
  return { node: el('div', { class: 'pair' }, el('dt', {}, el('span', { text: term }), icon), value), value, info: icon };
}

/**
 * A button with a chevron that opens and closes `panel`, which is closed at first. The chevron points to the right while the panel is
 * closed, and down while it is open. `onchange` is called with whether the panel is open, after each change.
 */
function disclosure(name, label, panel, onchange) {
  panel.hidden = true;
  const toggle = el(
    'button',
    {
      type: 'button',
      name,
      class: 'disclosure',
      'aria-expanded': 'false',
      'aria-controls': panel.id,
      onclick: () => {
        panel.hidden = !panel.hidden;
        toggle.setAttribute('aria-expanded', String(!panel.hidden));
        onchange?.(!panel.hidden);
      },
    },
    tycho.icon('chevronRight'),
    el('span', { text: label }),
  );
  return toggle;
}

function buildMenus() {
  const menu = (name, label, key, read) => {
    const made = select(name, label, (value) => moved({ [key]: read(value) }));
    ui[name] = made.control;
    return made.field;
  };
  return el(
    'div',
    { id: 'menus' },
    menu('system', 'System', 'system', String),
    menu('family', 'Family', 'family', String),
    menu('libr', 'Libration point', 'libr', Number),
    menu('branch', 'Branch', 'branch', String),
  );
}

function buildSettings() {
  const color = select('color', 'Color by', (id) => {
    view.colorBy = id;
    mark(SCENE);
  });
  fill(
    color.control,
    ['jacobi', 'period', 'stability'].map((p) => [p, PARAMETER[p].name]),
    view.colorBy,
  );
  const count = select('preview', 'Number of orbits', (n) => {
    view.count = Number(n);
    mark(SCENE);
  });
  fill(
    count.control,
    PREVIEWS.map((n) => [n, String(n)]),
    view.count,
  );
  const tripling = el('input', {
    type: 'checkbox',
    name: 'tripling',
    checked: view.tripling,
    onchange: () => {
      view.tripling = tripling.checked;
      drawChart();
    },
  });
  const switched = (id) => {
    view.dimensional = id === 'km';
    syncChoice();
    syncTable(true);
    syncAbout();
    mark(FIT);
  };
  const units = [
    ['du', 'DU, TU'],
    ['km', 'km, days'],
  ];
  const panel = el(
    'div',
    { id: 'settings', role: 'group', 'aria-label': 'Settings', hidden: true },
    segmented('units', 'Units', units, 'du', switched),
    color.field,
    count.field,
    el(
      'div',
      { class: 'field switch', 'data-field': 'tripling' },
      el('span', { class: 'name' }, el('span', { text: 'Bifurcations' })),
      el('label', { class: 'check' }, tripling, el('span', { text: 'Period-tripling and -quadrupling' })),
    ),
  );
  // the settings are opened over the page, so that nothing below them moves
  const toggle = el(
    'button',
    {
      type: 'button',
      name: 'settings',
      title: 'Settings',
      'aria-label': 'Settings',
      'aria-expanded': 'false',
      'aria-controls': 'settings',
      onclick: () => opened(panel.hidden),
    },
    tycho.icon('settings'),
  );
  const opened = (open) => {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  };
  document.addEventListener('pointerdown', (event) => panel.hidden || event.target.closest('#settings, button[name=settings]') || opened(false));
  document.addEventListener('keydown', (event) => event.key === 'Escape' && !panel.hidden && (opened(false), toggle.focus()));
  return el('header', { id: 'title' }, el('h1', { text: document.title }), toggle, panel);
}

// the steps of the slider of a filter along its scale, and the bars of its histogram
const STEPS = 1000;
const BINS = 40;

/**
 * A filter of each parameter: a field for its lowest value, a slider with two thumbs under a histogram of the members, and a field
 * for its highest value. A thumb at an end of its slider leaves its bound open.
 */
function buildFilters() {
  ui.filters = {};
  const rows = ['period', 'jacobi', 'stability'].map((parameter) => {
    const named = (word) => ({ name: `${parameter}-${word}`, 'aria-label': `${PARAMETER[parameter].long}, ${word}` });
    const field = (word, side) =>
      el('input', {
        type: 'text',
        autocomplete: 'off',
        ...named(word),
        onchange: (event) => bounded(parameter, side, event.target.value),
        onkeydown: (event) => {
          const by = { ArrowUp: 1, ArrowDown: -1 }[event.key];
          if (by === undefined) return;
          event.preventDefault();
          stepped(parameter, side, by);
        },
      });
    const thumb = (word, side) =>
      el('input', {
        type: 'range',
        min: '0',
        max: String(STEPS),
        step: '1',
        ...named(`${word}-slider`),
        oninput: (event) => slid(parameter, side, Number(event.target.value)),
      });
    const made = {
      label: el('span', { class: 'name' }),
      low: field('lowest', 0),
      high: field('highest', 1),
      thumbs: [thumb('lowest', 0), thumb('highest', 1)],
      fill: el('span', { class: 'fill' }),
      bars: Array.from({ length: BINS }, () => el('i')),
    };
    ui.filters[parameter] = made;
    const slider = el('div', { class: 'dual' }, el('span', { class: 'rail' }), made.fill, made.thumbs);
    return el(
      'div',
      { class: 'range' },
      made.label,
      made.low,
      el('div', { class: 'between' }, el('div', { class: 'bins', 'aria-hidden': 'true' }, made.bars), slider),
      made.high,
    );
  });
  ui.count = el('span', { class: 'count' });
  const clear = el('button', { type: 'button', name: 'clear', text: 'Clear', onclick: () => filtered({}) });
  // the filters are closed at first. their count and their button keep their places while the filters are closed
  const ranges = el('div', { id: 'ranges' }, rows);
  const shown = (open) => (ui.count.style.visibility = clear.style.visibility = open ? '' : 'hidden');
  const head = el('header', {}, el('h2', {}, disclosure('filters', 'Filters', ranges, shown)), ui.count, clear);
  shown(false);
  return el('section', { id: 'filters', 'aria-label': 'Filters' }, head, ranges);
}

/** The bar that plays, pauses, and scrubs the clock of the viewer, which is without its Playback capsule, with the time on its right. */
function buildClock() {
  ui.play = el('button', {
    type: 'button',
    name: 'play',
    onclick: () => {
      if (viewer.playing) viewer.pause();
      else viewer.play();
      syncPlay();
    },
  });
  ui.scrub = el('input', {
    type: 'range',
    name: 'scrub',
    min: '0',
    max: String(CLOCK.frame_count - 1),
    step: '1',
    value: '0',
    'aria-label': 'Time',
    oninput: () => viewer.seek((Number(ui.scrub.value) / CLOCK.frame_count) * CLOCK.seconds),
  });
  ui.time = el('span', { class: 'time' });
  ui.clock = el('div', { id: 'clock' }, ui.play, ui.scrub, ui.time);
  syncPlay();
  return ui.clock;
}

function syncPlay() {
  const word = viewer?.playing ? 'Pause' : 'Play';
  if (viewer?.playing) follow();
  if (ui.play.title === word) return;
  ui.play.title = word;
  ui.play.setAttribute('aria-label', word);
  ui.play.replaceChildren(tycho.icon(viewer?.playing ? 'pause' : 'play'));
}

/** Moves the slider of the bar with the clock, and writes the time of the current member, for as long as the clock runs. */
function follow() {
  if (following) return;
  following = true;
  const tick = () => {
    syncClock();
    if (viewer?.playing) requestAnimationFrame(tick);
    else following = false;
  };
  requestAnimationFrame(tick);
}

function syncClock() {
  if (!loaded) return;
  const q = viewer.time / CLOCK.seconds;
  const scrub = String(Math.round(q * CLOCK.frame_count));
  if (ui.scrub.value !== scrub) ui.scrub.value = scrub;
  const { time } = boldOrbit();
  const u = unit();
  const text = `t = ${fixed((time[0] + q * (time[time.length - 1] - time[0])) * u.time, 4)} ${u.timeUnit}`;
  if (ui.time.textContent !== text) ui.time.textContent = text;
}

/** Ends the bar at the View group of the viewer, which is at the right end of the row of the bar. A phone has no View group. */
function placeClock() {
  const group = viewer.shadowRoot?.querySelector('.cap.view');
  const room = group?.getClientRects().length ? viewer.getBoundingClientRect().right - group.getBoundingClientRect().left + 12 : null;
  ui.clock.style.right = room === null ? '' : `${Math.round(room)}px`;
}

function buildMember() {
  const step = (by) => () => picked(slot.members[Math.min(Math.max(slot.position + by, 0), slot.members.length - 1)]);
  ui.member = el('input', {
    type: 'range',
    name: 'member',
    min: '0',
    step: '1',
    'aria-label': 'Member of the family',
    oninput: () => picked(slot.members[Number(ui.member.value)]),
  });
  ui.values = {};
  const pairs = [
    ['jacobi', PARAMETER.jacobi.name, TIP.jacobi],
    ['period', PARAMETER.period.name],
    ['source', 'source', TIP.source],
    ['mu', 'μ'],
  ].map(([id, term, tip]) => {
    const made = pair(term, tip);
    made.node.dataset.value = id;
    ui.values[id] = made.value;
    return made.node;
  });
  return el(
    'section',
    { id: 'member', 'aria-label': 'Member' },
    el(
      'div',
      { class: 'slider' },
      el('button', { type: 'button', name: 'previous', 'aria-label': 'Previous member', text: '‹', onclick: step(-1) }),
      ui.member,
      el('button', { type: 'button', name: 'next', 'aria-label': 'Next member', text: '›', onclick: step(1) }),
    ),
    el('dl', { class: 'values' }, pairs),
  );
}

/** The family was moved to another branch, or to another system. */
function moved(wish) {
  const before = slot.record;
  slot.choose(wish);
  if (slot.record !== before) {
    drawn.selected.clear();
    drawn.faint.clear();
    drawn.bold = null;
    drawn.extents = {};
    view.window = { x: [0, 1], y: [0, 1] };
  }
  syncChoice();
  syncTable(true);
  syncAbout();
  mark(FIT);
}

/** The scale of a filter, along which its slider and its histogram run, and the factor of the units shown. */
function filterScale(parameter) {
  const [lo, hi] = extentOf(parameter);
  return { ...scaleOf(parameter, lo, hi), factor: PARAMETER[parameter].factor?.(unit()) ?? 1 };
}

/** A bound of a filter becomes `value`, or open without one. The other bound is opened when it would lie on the wrong side of `value`. */
function setBound(parameter, side, value) {
  const range = [...(slot.ranges[parameter] ?? [undefined, undefined])];
  range[side] = value;
  if (range[0] > range[1]) range[1 - side] = undefined;
  filtered({ ...slot.ranges, [parameter]: range });
}

/**
 * A field of a filter was edited. Only this bound changes. The other bounds stay as they are in `slot.ranges`, since they are shown
 * rounded in their fields, and in the units shown.
 */
function bounded(parameter, side, text) {
  const value = Number(text);
  setBound(parameter, side, text.trim() === '' || !Number.isFinite(value) ? undefined : value / filterScale(parameter).factor);
}

/** A thumb of a filter was moved to `at` of the STEPS of its slider. The bound is a round number in the units shown. */
function slid(parameter, side, at) {
  const { lo, hi, log, from, to, factor } = filterScale(parameter);
  const other = slot.ranges[parameter]?.[1 - side];
  const limit = other === undefined ? (side ? 0 : STEPS) : Math.round(to(Math.min(Math.max(other, lo), hi)) * STEPS);
  const step = side ? Math.max(at, limit) : Math.min(at, limit);
  const digits = log ? 3 : Math.max(1, 4 + Math.floor(Math.log10(Math.max(Math.abs(lo), Math.abs(hi)) / (hi - lo || 1))));
  const round = Number((from(step / STEPS) * factor).toPrecision(digits)) / factor;
  // a thumb that is pushed against the other one stops at its bound
  const value = other === undefined ? round : side ? Math.max(round, other) : Math.min(round, other);
  setBound(parameter, side, step === (side ? STEPS : 0) ? undefined : value);
}

/** The arrow keys of a field move its bound by ten steps of its slider. */
function stepped(parameter, side, by) {
  const { lo, hi, to } = filterScale(parameter);
  const value = slot.ranges[parameter]?.[side] ?? (side ? hi : lo);
  const at = Math.round(to(Math.min(Math.max(value, lo), hi)) * STEPS) + 10 * by;
  slid(parameter, side, Math.min(Math.max(at, 0), STEPS));
}

function filtered(ranges) {
  slot.filter(ranges);
  syncFilters();
  for (const i of [...drawn.selected]) if (!slot.members.includes(i)) drawn.selected.delete(i);
  syncMember();
  syncTable(true);
  mark(SCENE);
}

/** Makes the filtered member whose coloring value is nearest to the value given on the colorbar current, and keeps the current member on a tie. */
function pickedOnBar(event) {
  if (event.detail.id !== 'member') return;
  const { value } = coloring();
  const distance = (i) => Math.abs(value(i) - event.detail.value);
  let best = slot.members.includes(slot.member) ? slot.member : slot.members[0];
  for (const i of slot.members) if (distance(i) < distance(best)) best = i;
  picked(best);
}

/** A member was made current, by the slider, in the table, in the parameter panel, or on the colorbar. */
function picked(i) {
  if (i === undefined) return;
  slot.pick(i);
  syncMember();
  syncTable(false);
  mark(ORBIT);
}

/** Writes the menus and the filters for the branch and the units shown. */
function syncChoice() {
  const { families, points, branches } = slot.choices();
  const { system: systemId, family, libr, branch } = slot.record;
  fill(
    ui.system,
    catalog.systems.map((s) => [s.id, s.name]),
    systemId,
  );
  fill(
    ui.family,
    families.map((f) => [f.id, f.name]),
    family,
  );
  fill(
    ui.libr,
    points.map((p) => [p, `L${p}`]),
    libr,
  );
  fill(
    ui.branch,
    branches.map((b) => [b, branchName(b)]),
    branch,
  );
  const u = unit();
  for (const [parameter, f] of Object.entries(ui.filters)) {
    const { lo, hi, to, factor } = filterScale(parameter);
    f.label.textContent = titled(parameter, u, 'long');
    f.low.placeholder = show(lo * factor, 5);
    f.high.placeholder = show(hi * factor, 5);
    // the decimal keypad of a phone is without a minus sign
    for (const field of [f.low, f.high]) field.setAttribute('inputmode', lo < 0 ? 'text' : 'decimal');
    // the bars count the members of the branch along the scale of the slider, and their heights follow the square root of the count
    const counts = new Array(BINS).fill(0);
    for (let i = 0; i < slot.branch.count; i++) counts[Math.min(BINS - 1, Math.floor(to(slot.branch.value(parameter, i)) * BINS))]++;
    const most = Math.max(...counts);
    f.bars.forEach((bar, k) => (bar.style.height = counts[k] === 0 ? '0' : `${Math.max(8, 100 * Math.sqrt(counts[k] / most))}%`));
    for (const thumb of f.thumbs) thumb.disabled = !(hi > lo);
  }
  syncFilters();
  syncMember();
}

/** Writes the bounds of the filters into their fields, their thumbs, and their histograms. */
function syncFilters() {
  for (const [parameter, f] of Object.entries(ui.filters)) {
    const { lo, hi, to, factor } = filterScale(parameter);
    const range = slot.ranges[parameter] ?? [];
    const at = range.map((v) => (typeof v === 'number' ? to(Math.min(Math.max(v, lo), hi)) : undefined));
    const [from, until] = [at[0] ?? 0, at[1] ?? 1];
    f.low.value = typeof range[0] === 'number' ? show(range[0] * factor, 8) : '';
    f.high.value = typeof range[1] === 'number' ? show(range[1] * factor, 8) : '';
    f.thumbs[0].value = String(Math.round(from * STEPS));
    f.thumbs[1].value = String(Math.round(until * STEPS));
    // the thumb of the lowest value is over the other one where both are at the upper end, so that it can be moved back
    f.thumbs[0].style.zIndex = from > 0.5 ? '2' : '';
    f.fill.style.left = `calc(var(--thumb) / 2 + (100% - var(--thumb)) * ${from})`;
    f.fill.style.width = `calc((100% - var(--thumb)) * ${Math.max(until - from, 0)})`;
    f.bars.forEach((bar, k) => bar.classList.toggle('in', (k + 1) / BINS > from && k / BINS < until));
  }
}

function syncMember() {
  const u = unit();
  const m = slot.branch.member(slot.member);
  const n = slot.members.length;
  ui.member.max = String(Math.max(n - 1, 0));
  ui.member.value = String(slot.position);
  ui.member.disabled = n < 2;
  ui.count.textContent = `${n}/${slot.branch.count} in range`;
  ui.values.source.textContent = m.source;
  ui.values.jacobi.textContent = fixed(m.jacobi, 8);
  ui.values.period.textContent = `${fixed(m.period * u.time, 7)} ${u.timeUnit}`;
  ui.values.mu.textContent = fixed(system().mass_ratio, 8);
}

// The parameter panel, one parameter of the members against another.

function buildChart() {
  const axis = (key, label) => {
    const made = select(`chart-${key}`, label, (parameter) => {
      view.chart[key] = parameter;
      view.window[key] = [0, 1];
      drawChart();
    });
    fill(
      made.control,
      Object.keys(PARAMETER).map((p) => [p, PARAMETER[p].name]),
      view.chart[key],
    );
    return made.field;
  };
  ui.chart = el('canvas', { tabindex: '0', role: 'img', 'aria-label': `Parameter panel. ${CHART}` });
  // the markers of the bifurcations and collisions are buttons over the canvas, which carry their tooltips
  ui.marks = el('div', { class: 'marks' });
  ui.chartBox = el('div', { class: 'chart-box' }, ui.chart, ui.marks);
  ui.home = el(
    'button',
    {
      type: 'button',
      name: 'home',
      title: 'Reset view',
      'aria-label': 'Reset view',
      disabled: true,
      onclick: () => {
        view.window = { x: [0, 1], y: [0, 1] };
        drawChart();
      },
    },
    tycho.icon('house'),
  );
  const place = (event) => {
    const box = ui.chart.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  };
  /** A place on the canvas as fractions of the plot, from its left and from its bottom. */
  const fractions = ([x, y]) => [(x - ui.plot.left) / (ui.plot.right - ui.plot.left), (ui.plot.bottom - y) / (ui.plot.bottom - ui.plot.top)];
  /** Makes the member in the plot that is nearest to the pointer current, when one is near, and returns whether one was. */
  const pick = (event) => {
    const [x, y] = place(event);
    const { members, px, py } = ui.hits ?? { members: [] };
    let best = null;
    for (let k = 0; k < members.length; k++) {
      if (px[k] < ui.plot.left || px[k] > ui.plot.right || py[k] < ui.plot.top || py[k] > ui.plot.bottom) continue;
      const d = (px[k] - x) ** 2 + (py[k] - y) ** 2;
      if (best === null || d < best.d) best = { d, i: members[k] };
    }
    if (best === null || best.d >= 48 ** 2) return false;
    picked(best.i);
    return true;
  };
  // a pointer that goes down near a member moves the current member while it is held. a pointer that goes down elsewhere moves the view,
  // and two pointers zoom and move the view. as in a panel of the viewer, the wheel button of a mouse moves the view from any place, and
  // the right button zooms it about the place where the button went down, in by a drag upward and out by a drag downward
  const held = new Map();
  let selecting = false;
  let zooming = null;
  const middle = (points) => [0, 1].map((k) => points.reduce((sum, p) => sum + p[k], 0) / points.length);
  const apart = (points) => (points.length < 2 ? 1 : Math.hypot(points[0][0] - points[1][0], points[0][1] - points[1][1]) || 1);
  ui.chart.addEventListener('pointerdown', (event) => {
    if (event.button > 2) return;
    ui.chart.setPointerCapture(event.pointerId);
    held.set(event.pointerId, place(event));
    zooming = event.button === 2 ? fractions(place(event)) : null;
    selecting = held.size === 1 && event.button === 0 && pick(event);
  });
  // the menu of the right button, and the scrolling that the wheel button starts, are not opened over the plot
  ui.chart.addEventListener('contextmenu', (event) => event.preventDefault());
  ui.chart.addEventListener('mousedown', (event) => event.button === 1 && event.preventDefault());
  ui.chart.addEventListener('pointermove', (event) => {
    if (!held.has(event.pointerId)) return;
    if (selecting) return void pick(event);
    const before = [...held.values()];
    held.set(event.pointerId, place(event));
    const after = [...held.values()];
    if (zooming) return void zoomChart(Math.exp((after[0][1] - before[0][1]) * ZOOM_DRAG), zooming);
    const [from, to] = [fractions(middle(before)), fractions(middle(after))];
    zoomChart(apart(before) / apart(after), from, [to[0] - from[0], to[1] - from[1]]);
  });
  const lifted = (event) => {
    held.delete(event.pointerId);
    selecting = false;
    zooming = null;
  };
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) ui.chart.addEventListener(type, lifted);
  // as in a panel of the viewer
  ui.chart.addEventListener('dblclick', () => ui.home.click());
  ui.chartBox.addEventListener(
    'wheel',
    (event) => {
      const factor = Math.exp(event.deltaY * (event.deltaMode === 1 ? 16 : 1) * (event.ctrlKey ? 0.01 : 0.002));
      // the wheel scrolls the page where it cannot zoom out
      if (factor >= 1 && ui.home.disabled) return;
      event.preventDefault();
      const at = place(event);
      const [x, y] = fractions(at);
      // over the numbers of an axis, the wheel zooms this axis alone
      zoomChart(factor, [at[0] < ui.plot.left ? null : x, at[1] > ui.plot.bottom ? null : y]);
    },
    { passive: false },
  );
  ui.chart.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
    const factor = { '+': 2 / 3, '=': 2 / 3, '-': 3 / 2 }[event.key];
    if (by !== undefined) picked(slot.members[Math.min(Math.max(slot.position + by, 0), slot.members.length - 1)]);
    else if (factor !== undefined) zoomChart(factor, [0.5, 0.5]);
    else if (event.key === '0') ui.home.click();
    else return;
    event.preventDefault();
  });
  new ResizeObserver(drawChart).observe(ui.chartBox);
  return el('section', { id: 'chart', 'aria-label': 'Parameters' }, el('header', {}, axis('x', 'Abscissa'), axis('y', 'Ordinate'), ui.home), ui.chartBox);
}

/**
 * Zooms the parameter panel by `factor` about the place `at`, and then moves it by `by`. Both are fractions of the plot, from its
 * left and from its bottom. An axis whose place is null is kept. The view stays inside the whole axes.
 */
function zoomChart(factor, at, by = [0, 0]) {
  ['x', 'y'].forEach((key, k) => {
    if (at[k] === null) return;
    const [a, b] = view.window[key];
    const span = Math.min(Math.max((b - a) * factor, DEEPEST), 1);
    const from = Math.min(Math.max(a + at[k] * (b - a) - (at[k] + by[k]) * span, 0), 1 - span);
    view.window[key] = [from, from + span];
  });
  // the events of one frame are drawn once
  ui.chartFrame ||= requestAnimationFrame(() => {
    ui.chartFrame = 0;
    drawChart();
  });
}

/** About `count` ticks between `lo` and `hi`. On a logarithmic axis they are the powers of ten, where it shows two or more of them. */
function ticksOf(log, lo, hi, count) {
  if (log) {
    const out = [];
    for (let e = Math.ceil(Math.log10(lo) - 1e-9); e <= Math.log10(hi) + 1e-9; e++) out.push(10 ** e);
    if (out.length > 1) return { values: out, text: (v) => v.toLocaleString('en-US') };
  }
  const raw = (hi - lo) / Math.max(count, 2);
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = power * (raw / power >= 5 ? 10 : raw / power >= 2 ? 5 : raw / power >= 1 ? 2 : 1);
  const values = [];
  for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + 1e-9 * step; k++) values.push(k * step || 0);
  const decimals = Math.min(Math.max(0, -Math.floor(Math.log10(step) + 1e-9)), 12);
  return { values, text: (v) => v.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) };
}

function drawChart() {
  const canvas = ui.chart;
  const box = ui.chartBox.getBoundingClientRect();
  if (box.width < 40 || box.height < 40) return;
  const ratio = devicePixelRatio || 1;
  canvas.width = Math.round(box.width * ratio);
  canvas.height = Math.round(box.height * ratio);
  const g = canvas.getContext('2d');
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  const style = getComputedStyle(document.body);
  const [ink, dim, line] = ['--fg', '--dim', '--line'].map((name) => style.getPropertyValue(name).trim());
  const u = unit();
  const branch = slot.branch;
  g.font = `12px ${style.fontFamily}`;

  const axis = (key) => {
    const parameter = view.chart[key];
    const factor = PARAMETER[parameter].factor?.(u) ?? 1;
    const [lo, hi] = extentOf(parameter);
    const scale = scaleOf(parameter, lo * factor, hi * factor);
    const [from, to] = view.window[key];
    return {
      parameter,
      factor,
      log: scale.log,
      // the place of a value as a fraction of the plot, and the values at the two ends of the plot
      place: (v) => (MARGIN + (1 - 2 * MARGIN) * scale.to(v) - from) / (to - from),
      ends: [from, to].map((w) => scale.from((w - MARGIN) / (1 - 2 * MARGIN))),
      title: PARAMETER[parameter].axis ?? titled(parameter, u, 'long'),
    };
  };
  const [ax, ay] = [axis('x'), axis('y')];
  ui.home.disabled = [...view.window.x, ...view.window.y].join() === '0,1,0,1';
  // the left edge of the plot is fixed, so that the plot keeps its place when the numbers of the ticks change their width
  const plot = { left: 64, top: 12, right: box.width - 16, bottom: box.height - 40 };
  ui.plot = plot;
  const px = (v) => plot.left + ax.place(v) * (plot.right - plot.left);
  const py = (v) => plot.bottom - ay.place(v) * (plot.bottom - plot.top);
  const yTicks = ticksOf(ay.log, ...ay.ends, Math.floor(box.height / 56));
  // the numbers of the abscissa are longer in a deep zoom, where fewer of them are written, so that they stay apart
  let xTicks;
  let wide;
  for (let count = Math.floor((plot.right - plot.left) / 64); ; count--) {
    xTicks = ticksOf(ax.log, ...ax.ends, count);
    wide = xTicks.values.map((v) => g.measureText(xTicks.text(v)).width);
    const gaps = xTicks.values.slice(1).map((v, k) => px(v) - px(xTicks.values[k]) - (wide[k] + wide[k + 1]) / 2);
    if (count <= 2 || Math.min(...gaps) >= 12) break;
  }

  g.clearRect(0, 0, box.width, box.height);
  g.strokeStyle = line;
  g.fillStyle = dim;
  g.lineWidth = 1;
  g.textBaseline = 'middle';
  g.textAlign = 'right';
  for (const v of yTicks.values) {
    const y = Math.round(py(v)) + 0.5;
    g.beginPath();
    g.moveTo(plot.left, y);
    g.lineTo(plot.right, y);
    g.stroke();
    g.fillText(yTicks.text(v), plot.left - 8, y, plot.left - 12);
  }
  g.textBaseline = 'top';
  g.textAlign = 'center';
  xTicks.values.forEach((v, k) => {
    const x = Math.round(px(v)) + 0.5;
    g.beginPath();
    g.moveTo(x, plot.top);
    g.lineTo(x, plot.bottom);
    g.stroke();
    // a number that would cross an edge of the canvas is left out
    if (x - wide[k] / 2 >= 0 && x + wide[k] / 2 <= box.width) g.fillText(xTicks.text(v), x, plot.bottom + 6);
  });
  g.fillStyle = ink;
  g.fillText(ax.title, (plot.left + plot.right) / 2, plot.bottom + 22);
  g.textAlign = 'left';
  g.fillText(ay.title, plot.left + 6, plot.top + 2);

  // a zoom moves members out of the plot, where nothing of them is drawn
  g.save();
  g.beginPath();
  g.rect(plot.left, plot.top, plot.right - plot.left, plot.bottom - plot.top);
  g.clip();
  const at = (i) => [px(branch.value(ax.parameter, i) * ax.factor), py(branch.value(ay.parameter, i) * ay.factor)];
  const bifurcations = (slot.record.bifurcations ?? []).filter((b) => b.type in BIFURCATION && (view.tripling || !BIFURCATION[b.type].hollow));
  // the ghost of a branch that is the mirror image of another born at the same bifurcation is left out where it has the same values,
  // i.e. where neither axis is a component that its mirror changes in sign
  const into = new Set(bifurcations.flatMap((b) => b.into));
  const same = ({ mirror_of, mirror }) => into.has(mirror_of) && ![ax, ay].some((a) => FLIPPED[mirror].includes(a.parameter));
  ui.ghosts = [...into].filter((key) => !same(catalog.records.get(key)));
  if (ui.ghosts.length > 0) {
    g.strokeStyle = dim;
    g.lineWidth = 1;
    g.setLineDash([4, 3]);
    for (const key of ui.ghosts) {
      const other = catalog.branch(key);
      const breaks = new Set(other.record.pieces ?? []);
      g.beginPath();
      for (let i = 0; i < other.count; i++) {
        const [x, y] = [px(other.value(ax.parameter, i) * ax.factor), py(other.value(ay.parameter, i) * ay.factor)];
        if (i === 0 || breaks.has(i)) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.stroke();
    }
    g.setLineDash([]);
  }
  // the family is drawn as a line through its members, with a point on each member. the line is broken at each gap of the family, and
  // at the members that the filters leave out, which are drawn dim
  const breaks = new Set(slot.record.pieces ?? []);
  g.lineWidth = 1.5;
  g.lineJoin = 'round';
  if (slot.members.length < branch.count) {
    g.strokeStyle = g.fillStyle = dim;
    g.globalAlpha = 0.35;
    g.beginPath();
    for (let i = 0; i < branch.count; i++) {
      const [x, y] = at(i);
      if (i === 0 || breaks.has(i)) g.moveTo(x, y);
      else g.lineTo(x, y);
      g.fillRect(x - 1, y - 1, 2, 2);
    }
    g.stroke();
    g.globalAlpha = 1;
  }
  const members = slot.members;
  const n = members.length;
  const colors = Array.from(members, shadeCss);
  const [hx, hy] = [new Float32Array(n), new Float32Array(n)];
  members.forEach((i, k) => ([hx[k], hy[k]] = at(i)));
  ui.hits = { members, px: hx, py: hy };
  // each segment of the line has the color of its first member, and the consecutive segments of one color are stroked together
  let color = '';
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
  colors.forEach((c, k) => {
    g.fillStyle = c;
    g.fillRect(hx[k] - 1.5, hy[k] - 1.5, 3, 3);
  });
  g.strokeStyle = ink;
  g.lineWidth = 1.5;
  g.lineJoin = 'miter';
  for (const i of drawn.selected) {
    const [x, y] = at(i);
    g.strokeRect(x - 4.5, y - 4.5, 9, 9);
  }
  const [x, y] = at(slot.member);
  g.globalAlpha = 0.45;
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(Math.round(x) + 0.5, plot.top);
  g.lineTo(Math.round(x) + 0.5, plot.bottom);
  g.moveTo(plot.left, Math.round(y) + 0.5);
  g.lineTo(plot.right, Math.round(y) + 0.5);
  g.stroke();
  g.globalAlpha = 1;
  g.lineWidth = 2;
  g.fillStyle = ink;
  g.beginPath();
  g.arc(x, y, 3, 0, 2 * Math.PI);
  g.fill();
  g.beginPath();
  g.arc(x, y, 8, 0, 2 * Math.PI);
  g.stroke();
  g.restore();
  placeMarks(
    bifurcations.map((b) => {
      const i = Math.floor(b.at);
      const f = b.at - i;
      const [x0, y0] = at(i);
      const [x1, y1] = at(Math.min(i + 1, branch.count - 1));
      const [x, y] = [x0 + f * (x1 - x0), y0 + f * (y1 - y0)];
      const shown = x >= plot.left && x <= plot.right && y >= plot.top && y <= plot.bottom;
      const { hollow = false, collision = false } = BIFURCATION[b.type];
      return { x, y, tip: bifurcationTip(b), hollow, collision, shown };
    }),
  );
}

/** The lines of a tooltip, each once, with the number of its repeats in front of a line that repeats. */
function tipLines(tips) {
  const counts = new Map();
  for (const tip of tips) counts.set(tip, (counts.get(tip) ?? 0) + 1);
  return [...counts].map(([tip, n]) => (n > 1 ? `${n} × ${tip}` : tip)).join('\n');
}

/**
 * Puts the markers that are shown on the parameter panel, each at its place, with the crosses over the other shapes. A marker whose center
 * lies under the button of another marker gets no button of its own, and the tooltip of a button lists every marker whose center lies under
 * it, one per line. The diamonds get their buttons first, then the hollow circles, then the crosses, and their lines are listed in this
 * order. On a touch screen a tap opens the tooltip of a marker, and closes it.
 */
function placeMarks(marks) {
  marks = marks.filter((mark) => mark.shown);
  const half = parseFloat(getComputedStyle(ui.marks).getPropertyValue('--mark')) / 2;
  const under = (button, mark) => Math.max(Math.abs(mark.x - button.x), Math.abs(mark.y - button.y)) < half;
  const rank = (mark) => (mark.collision ? 2 : mark.hollow ? 1 : 0);
  const ranked = [...marks].sort((a, b) => rank(a) - rank(b));
  const buttons = [];
  for (const mark of ranked) if (!buttons.some((button) => under(button, mark))) buttons.push(mark);
  const nodes = [...ui.marks.children];
  while (nodes.length < marks.length) {
    const node = el('button', {
      type: 'button',
      class: 'mark',
      onpointerdown: (event) => (node.touched = event.pointerType !== 'mouse'),
      onclick: () => (explained === node && node.touched ? hideTip() : showTip(node)),
    });
    ui.marks.append(node);
    nodes.push(node);
  }
  for (const node of nodes.slice(marks.length)) node.remove();
  const explaining = explained?.dataset.tip;
  marks.forEach((mark, k) => {
    const node = nodes[k];
    const own = buttons.includes(mark);
    node.classList.toggle('hollow', mark.hollow);
    node.classList.toggle('collision', mark.collision);
    node.classList.toggle('covered', !own);
    node.style.left = `${mark.x}px`;
    node.style.top = `${mark.y}px`;
    node.tabIndex = own ? 0 : -1;
    if (own) {
      node.dataset.tip = tipLines(ranked.filter((other) => under(mark, other)).map((other) => other.tip));
      node.setAttribute('aria-label', node.dataset.tip);
      node.removeAttribute('aria-hidden');
    } else {
      delete node.dataset.tip;
      node.removeAttribute('aria-label');
      node.setAttribute('aria-hidden', 'true');
    }
  });
  if (explained?.classList.contains('mark')) {
    if (explained.isConnected && explained.dataset.tip === explaining) showTip(explained);
    else hideTip();
  }
}

// The table of the members, of which only the rows in view are in the document. The columns have fixed widths, in CSS pixels.

const COLUMNS = [
  { id: 'member', title: () => 'member', text: (m) => String(m.index + 1), width: 72 },
  ...STATE.map((id, j) => ({
    id,
    title: (u) => titled(id, u),
    text: (m, u) => fixed(m.state[j] * PARAMETER[id].factor(u), 9),
    width: 140,
  })),
  ...['jacobi', 'period', 'stability'].map((p) => ({
    id: p,
    title: (u) => titled(p, u),
    text: (m, u) => fixed(m[p] * (PARAMETER[p].factor?.(u) ?? 1), 8),
    width: 120,
  })),
  { id: 'source', title: () => 'source', text: (m) => m.source, tip: TIP.source, width: 96 },
];
const CHECK_WIDTH = 56;

function buildTable() {
  ui.tableCount = el('span', { class: 'count', style: 'visibility: hidden' });
  ui.head = el('tr');
  ui.rows = el('tbody');
  const widths = [CHECK_WIDTH, ...COLUMNS.map((c) => c.width)];
  const table = el(
    'table',
    { style: `min-width: ${widths.reduce((sum, w) => sum + w, 0)}px` },
    el(
      'colgroup',
      {},
      widths.map((w) => el('col', { style: `width: ${w}px` })),
    ),
    el('thead', {}, ui.head),
    ui.rows,
  );
  ui.scroller = el('div', { id: 'members', class: 'scroller', onscroll: () => renderRows() }, table);
  new ResizeObserver(() => renderRows()).observe(ui.scroller);
  const download = (name, text) => {
    const link = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/csv' })), download: name });
    link.click();
    URL.revokeObjectURL(link.href);
  };
  const stem = () => slot.record.key.replaceAll('/', '-');
  // each file has its info icon, so that an icon between two buttons is read with the button before it
  const button = (name, text, onclick, tip) =>
    el('span', { class: 'action' }, el('button', { type: 'button', name, onclick }, tycho.icon('download'), el('span', { text })), info(tip, text));
  // the table is closed at first, so that a scroll of the page is not caught by the scroll of its rows
  const title = el(
    'h2',
    {},
    disclosure('table', 'Table', ui.scroller, (open) => {
      ui.tableCount.style.visibility = open ? '' : 'hidden';
      syncTable(false);
    }),
  );
  return el(
    'section',
    { id: 'table', 'aria-label': 'Table' },
    el(
      'header',
      {},
      title,
      ui.tableCount,
      button(
        'download-members',
        'Initial conditions (CSV)',
        () => {
          const indices = drawn.selected.size > 0 ? [...drawn.selected].sort((a, b) => a - b) : slot.members;
          download(`${stem()}-initial-conditions.csv`, slot.branch.csv(indices, unit()));
        },
        TIP.members,
      ),
      button(
        'download-states',
        'Current orbit (CSV)',
        () => download(`${stem()}-member-${slot.member + 1}-states.csv`, statesCsv(slot.branch.orbit(slot.member), unit())),
        TIP.states,
      ),
    ),
    ui.scroller,
  );
}

/** Fills the table. With `reorder`, the rows are sorted again, as after a change of the members or of the units. */
function syncTable(reorder) {
  if (reorder || ui.order === undefined) {
    const u = unit();
    const branch = slot.branch;
    const { key, down } = view.sort;
    const value = key === 'source' ? (i) => branch.source[i] : (i) => branch.value(key, i);
    ui.order = Array.from(slot.members).sort((a, b) => (down ? -1 : 1) * (value(a) - value(b) || a - b));
    ui.head.replaceChildren(
      el('th', { scope: 'col', text: 'show' }),
      ...COLUMNS.map(({ id, title, tip }) => {
        const cell = el(
          'th',
          { scope: 'col', 'aria-sort': key === id ? (down ? 'descending' : 'ascending') : 'none' },
          el('button', {
            type: 'button',
            text: title(u),
            onclick: () => {
              view.sort = { key: id, down: key === id && !down };
              syncTable(true);
            },
          }),
        );
        if (tip) cell.append(info(tip, title(u)));
        return cell;
      }),
    );
  }
  ui.tableCount.textContent = `${drawn.selected.size}/${ui.order.length} selected`;
  // the rows are written first, since the table cannot be scrolled to the current member before it has its height
  renderRows();
  const at = ui.order.indexOf(slot.member);
  const height = rowHeight();
  const [top, tall] = [ui.scroller.scrollTop, ui.scroller.clientHeight];
  if (at < 0 || tall === 0 || (at * height >= top && (at + 3) * height <= top + tall)) return;
  ui.scroller.scrollTop = Math.max(0, (at + 1.5) * height - tall / 2);
  renderRows();
}

const rowHeight = () => parseFloat(getComputedStyle(ui.scroller).getPropertyValue('--row')) || 28;

function renderRows() {
  if (ui.scroller.hidden) return ui.rows.replaceChildren();
  const order = ui.order ?? [];
  const branch = slot.branch;
  const u = unit();
  const height = rowHeight();
  const first = Math.max(0, Math.floor(ui.scroller.scrollTop / height) - 6);
  const last = Math.min(order.length, first + Math.ceil((ui.scroller.clientHeight || 400) / height) + 12);
  const spacer = (rows) => el('tr', { class: 'spacer', 'aria-hidden': 'true', style: `height: ${rows * height}px` });
  const rows = [];
  for (let k = first; k < last; k++) {
    const i = order[k];
    const m = branch.member(i);
    const check = el('input', {
      type: 'checkbox',
      checked: drawn.selected.has(i),
      'aria-label': `Show member ${i + 1} in the viewer`,
      onchange: () => {
        if (check.checked) drawn.selected.add(i);
        else drawn.selected.delete(i);
        syncTable(false);
        mark(SCENE);
      },
    });
    rows.push(
      el(
        'tr',
        {
          class: i === slot.member ? 'current' : '',
          'aria-current': String(i === slot.member),
          'data-member': String(i),
          onclick: (event) => event.target !== check && picked(i),
        },
        el('td', {}, check),
        COLUMNS.map(({ id, text }) =>
          el('td', {}, id === 'member' ? el('button', { type: 'button', text: text(m, u), 'aria-label': `Select member ${i + 1}` }) : text(m, u)),
        ),
      ),
    );
  }
  ui.rows.replaceChildren(spacer(first), ...rows, spacer(order.length - last));
}

// The system, the family, and the credits, below the table, closed at first.

/** A list of readouts from rows of `[term, tip]`. With `write`, the values are written in the same order, each as a text or as `[text, tip]`. */
function readouts(rows) {
  const pairs = rows.map(([term, tip]) => pair(term, tip));
  const list = el(
    'dl',
    { class: 'values' },
    pairs.map((p) => p.node),
  );
  const write = (values) =>
    values.forEach((value, k) => {
      const [text, tip] = Array.isArray(value) ? value : [value];
      pairs[k].value.textContent = text;
      if (!Array.isArray(value)) return;
      pairs[k].info.dataset.tip = tip ?? '';
      pairs[k].info.style.visibility = tip ? '' : 'hidden';
    });
  return { list, write, pairs };
}

function buildAbout() {
  const meta = catalog.meta;
  const added = meta.added_by || [...catalog.records.values()].some((r) => r.added > 0);
  const thinning = meta.thinning ? `Each branch of a family is thinned to at most ${meta.thinning.members} members.` : 'The families are thinned.';
  ui.systemName = el('h2');
  ui.aboutSystem = readouts([['DU'], ['TU'], [''], [''], ...[1, 2, 3, 4, 5].map((k) => [`L${k} (x, y)`])]);
  ui.familyName = el('h2');
  ui.aboutFamily = readouts([
    ['members', TIP.kept],
    ['JPL', TIP.jpl],
    ['DyLAN', TIP.added],
    ['mirror of'],
    ['pieces', TIP.pieces],
    ...['period', 'jacobi', 'stability'].map((p) => [PARAMETER[p].long]),
    ['first end', ''],
    ['last end', ''],
  ]);
  const details = el(
    'div',
    { id: 'details' },
    el('section', { 'aria-label': 'System' }, ui.systemName, ui.aboutSystem.list),
    el('section', { 'aria-label': 'Family' }, ui.familyName, ui.aboutFamily.list),
    el(
      'section',
      { class: 'credits', 'aria-label': 'Credits' },
      el('h2', { text: 'Credits' }),
      el('p', {}, 'The data are taken from the ', el('a', { href: meta.address, rel: 'noopener', text: meta.title }), ' of NASA/JPL Solar System Dynamics.'),
      el(
        'p',
        {},
        `The data of JPL are changed in this page. ${thinning}`,
        added
          ? [' Some families were continued beyond the limits of the JPL database using ', el('a', { href: PYDYLAN, rel: 'noopener', text: 'pydylan' }), '.']
          : [],
      ),
      el('p', { text: 'NASA, Caltech, and JPL do not endorse this page.' }),
    ),
  );
  return el('footer', { id: 'about' }, el('header', {}, el('h2', {}, disclosure('about', 'Detailed information', details))), details);
}

function syncAbout() {
  const s = system();
  const u = unit();
  const point = (p) => `${fixed(p[0] * u.length, 9)}, ${fixed(p[1] * u.length, 9)}${u.dimensional ? ' km' : ''}`;
  ui.systemName.textContent = s.name;
  ui.aboutSystem.pairs[2].node.querySelector('dt span').textContent = `${s.primary} radius`;
  ui.aboutSystem.pairs[3].node.querySelector('dt span').textContent = `${s.secondary} radius`;
  ui.aboutSystem.write([
    `${show(s.lunit, 10)} km`,
    `${show(s.tunit, 10)} s = ${show(s.tunit / 86400, 8)} d`,
    `${show(s.radius_primary, 7)} km`,
    `${show(s.radius_secondary, 7)} km`,
    ...s.L.map(point),
  ]);

  const r = slot.record;
  const range = (parameter) => {
    const [lo, hi] = r.limits?.[parameter] ?? extentOf(parameter);
    const factor = PARAMETER[parameter].factor?.(u) ?? 1;
    const word = PARAMETER[parameter].unit(u);
    return `${show(lo * factor, 7)} to ${show(hi * factor, 7)}${word ? ` ${word}` : ''}`;
  };
  // the reason of an end is a short phrase, marked as natural where JPL's members reach the end. its detail, made of sentences, is
  // the explanation of the reason
  const end = (k) => {
    const given = r.ends?.[k];
    if (given === null || given === undefined) return ['–'];
    return [String(given.reason ?? '').replace(/^natural: /, '') || '–', given.detail || undefined];
  };
  const mirrored = r.mirror_of ? catalog.records.get(r.mirror_of) : undefined;
  ui.familyName.textContent = nameOf(r);
  ui.aboutFamily.write([
    String(slot.branch.count),
    r.jpl === undefined ? '–' : String(r.jpl),
    String(r.added ?? 0),
    mirrored ? nameOf(mirrored) : '–',
    String((r.pieces?.length ?? 0) + 1),
    range('period'),
    range('jacobi'),
    range('stability'),
    end(0),
    end(1),
  ]);
}

function applyTheme() {
  view.theme = darkScheme.matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = view.theme;
  viewer?.setAttribute('theme', view.theme);
  mark(SCENE);
}

/**
 * Puts a viewer for the width of the page in the place of the current one. The viewer is without its Export capsule at every width.
 * On a phone it keeps the controls of its panels, and it is also without its readouts of the frame rate and its View group.
 * The attribute `minimal` is read once by a viewer, hence a new viewer is made when the width crosses the width of a phone.
 */
function makeViewer() {
  const made = el('tycho-viewer', { theme: view.theme, noexport: '', ...(phone.matches ? { minimal: 'panels' } : {}) });
  made.addEventListener('tycho-input', pickedOnBar);
  // the viewer fires no event at a seek, which a script, e.g. web/scripts/poster.mjs, may call as well as the bar
  const seek = made.seek.bind(made);
  made.seek = (t) => {
    seek(t);
    syncPlay();
    syncClock();
  };
  viewer?.replaceWith(made);
  viewer = made;
  loaded = false;
  if (ui.play) syncPlay();
  placeView();
  return made;
}

/** Moves the View group of the viewer to the right end of its row, since the bar of the clock is at the left end. */
function placeView() {
  viewer.shadowRoot?.querySelector('footer')?.style.setProperty('justify-content', 'flex-end');
}

ui.status = el('p', { id: 'status', role: 'status', hidden: true });
document.body.append(
  el(
    'main',
    { id: 'first' },
    el('div', { id: 'choose' }, buildSettings(), buildMenus(), buildFilters()),
    el('div', { id: 'stage' }, makeViewer(), buildClock()),
    el('div', { id: 'look' }, buildMember(), buildChart()),
  ),
  buildTable(),
  buildAbout(),
  ui.status,
  ui.tip,
);
placeView();
syncChoice();
syncTable(true);
syncAbout();
applyTheme();
darkScheme.addEventListener('change', applyTheme);
phone.addEventListener('change', () => {
  makeViewer();
  mark(FIT);
});

/** What a test or the console of the browser reads: the catalog, the family, the choices of the person, the coloring, and `idle()`. */
globalThis.catalogPage = { catalog, slot, drawn, view, ui, idle, coloring, bodyColor };
