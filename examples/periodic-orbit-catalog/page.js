// The page of the periodic orbit catalog. The whole body is built here around one <tycho-viewer>. The catalog is read from the block
// #catalog-data, and the viewer is handed the orbits that are propagated here. build.py joins catalog.js and this file into one module.
import { Catalog, Slot, units, branchName, spread, statesCsv } from './catalog.js';

/* global tycho */

// the members of the faint family are propagated at a looser tolerance than TOLERANCE, since each is one thin line among many
const FAINT = { rtol: 1e-9, atol: 1e-9, maxSamples: 160, minSamples: 96 };
const BOLD = { maxSamples: 2048, minSamples: 256 };
const PREVIEWS = [10, 20, 30, 50, 100];
const PHONE = '(max-width: 760px)';
// turbo, sampled at ten equal steps
const COLORMAP = ['#30123b', '#4662d7', '#36aaf9', '#1ae4b6', '#72fe5e', '#c7ef34', '#fabb39', '#f66b19', '#cb2a04', '#7a0403'];

/**
 * The parameters of a member that the page shows. Each has its short label for a menu, a readout, or a column, its long label for
 * an axis, a filter, or a range, and its unit. The title of its axis is given where it differs from the long label, and the title
 * of the colorbar for its logarithm where it is colored by one.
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
    logarithm: 'log₁₀ stability index',
  },
  x: { name: 'x₀', long: 'Initial x, x₀', log: false, unit: (u) => u.lengthUnit, factor: (u) => u.length },
};

/** The explanations. One is kept only for what cannot be read from its label. */
const TIP = {
  jacobi: 'The Jacobi constant, x² + y² + 2(1 − μ)/r₁ + 2μ/r₂ − v², in DU²/TU².',
  source: "JPL for a member of JPL's catalog, and DyLAN for a member computed with PyDyLAN past an end of JPL's family.",
  members: 'The checked members as CSV, or every member in the table when none is checked.',
  kept: 'The members of the branch in this page, after the thinning.',
  jpl: "The members of the branch in JPL's catalog, before the thinning.",
  added: "The members computed with PyDyLAN past the ends of JPL's family, before the thinning.",
  pieces: 'A piece is a stretch of the family between two gaps.',
};
const CHART = 'One parameter of the members against another. A click selects the nearest member, and the arrow keys step through the members.';

/** The name of each type of bifurcation in the catalog, as examples/periodic-orbit-catalog/bifurcations.py stores it. */
const BIFURCATION = {
  tangent: 'Tangent bifurcation',
  fold: 'Fold, where the Jacobi constant of the family turns',
  doubling: 'Period-doubling bifurcation',
  tripling: 'Period-tripling bifurcation',
  quadrupling: 'Period-quadrupling bifurcation',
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

/** A number in subscript digits, as in L₁ and log₁₀. */
const subscript = (n) => String(n).replace(/\d/g, (d) => '₀₁₂₃₄₅₆₇₈₉'[d]);

// the icons of the viewer, from Lucide on its 24 px grid
const ICONS = {
  download: ['M12 15V3', 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm7 10 5 5 5-5'],
  chevronDown: ['m6 9 6 6 6-6'],
  info: ['M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0', 'M12 16v-4', 'M12 8h.01'],
  settings: [
    'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
    'M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
  ],
};

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const attrs = { viewBox: '0 0 24 24', 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' };
  for (const [k, v] of Object.entries({ ...attrs, 'stroke-linejoin': 'round', class: `icon icon-${name}` })) svg.setAttribute(k, v);
  for (const d of ICONS[name]) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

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

/** The map of a parameter from its values between `lo` and `hi` onto [0, 1], logarithmic for a wide range of the stability. */
function scaleOf(parameter, lo, hi) {
  const log = PARAMETER[parameter].log && lo > 0 && hi / lo >= 30;
  const f = log ? Math.log10 : (v) => v;
  const [a, b] = [f(lo), f(hi)];
  return { log, lo, hi, to: (v) => (b > a ? (f(v) - a) / (b - a) : 0.5) };
}

/** The short label of a parameter with its unit, as the title of a column, or its label `of` another length. */
function titled(parameter, u, of = 'name') {
  const name = PARAMETER[parameter].unit(u);
  return `${PARAMETER[parameter][of]}${name ? ` (${name})` : ''}`;
}

/** The name of a branch, e.g. `Halo, L1, Northern`, with its parts joined by `joint`. */
function nameOf(record, joint = ', ') {
  return [catalog.families.find((f) => f.id === record.family)?.name, record.libr === null ? null : `L${subscript(record.libr)}`, branchName(record.branch) || null]
    .filter(Boolean)
    .join(joint);
}

/** The tooltip of a bifurcation: its type, and the families born there. */
function bifurcationTip(bifurcation) {
  const names = bifurcation.into.map((key) => nameOf(catalog.records.get(key), ' '));
  const list = names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')}, and ${names.at(-1)}`;
  return `${BIFURCATION[bifurcation.type] ?? bifurcation.type}${names.length ? ` into ${list}, drawn dashed` : ''}.`;
}

const container = await tycho.Container.parse(tycho.decodeEmbedded(document.getElementById('catalog-data').textContent));
const catalog = new Catalog(container);
const phone = matchMedia(PHONE);
const darkScheme = matchMedia('(prefers-color-scheme: dark)');

const view = {
  dimensional: false,
  colorBy: 'jacobi',
  count: 30,
  chart: { x: 'jacobi', y: 'stability' },
  sort: { key: 'member', down: false },
  theme: darkScheme.matches ? 'dark' : 'light',
};

/** The family that is shown, with its filters and its selected member. */
const slot = new Slot(catalog, {
  system: catalog.systems.some((s) => s.id === 'earth-moon') ? 'earth-moon' : catalog.systems[0].id,
  family: 'halo',
  libr: 1,
  branch: 'N',
});

/** What is drawn of the family: the checked members, the propagated orbits, and the places of the previewed members. */
const drawn = { checked: new Set(), faint: new Map(), bold: null, extents: {}, positions: new Int32Array(0) };

const system = () => catalog.system(slot.record.system);
const unit = () => units(system(), view.dimensional);

function extentOf(parameter) {
  return (drawn.extents[parameter] ??= slot.branch.extent(parameter));
}

/** The place of member `i` in the colormap of the family, in [0, 1]. */
function shade(i) {
  const [lo, hi] = extentOf(view.colorBy);
  return scaleOf(view.colorBy, lo, hi).to(slot.branch.value(view.colorBy, i));
}

/** How the family is colored in the viewer: the value of a member, the range of the values, and the title and the unit of the colorbar. */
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
    label: log ? PARAMETER[parameter].logarithm : PARAMETER[parameter].long,
    unit: PARAMETER[parameter].unit(u),
  };
}

function shadeCss(i) {
  const [from, to] = PALETTE[view.theme].truncate;
  return tycho.colormapCss(COLORMAP, from + shade(i) * (to - from));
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

/** The distance of every previewed member from the selected one, counted in filtered members, by which the neighbors of the selection are lit. */
function offsetArrays() {
  const at = slot.position;
  return { 'family/offset': Float64Array.from(drawn.positions, (p) => p - at) };
}

function familyArrays(length) {
  const members = slot.members;
  drawn.positions = members.length > 0 ? spread(members.length, view.count) : Int32Array.of(0);
  const indices = members.length > 0 ? Array.from(drawn.positions, (p) => members[p]) : [slot.member];
  const arrays = { ...packSet('family', indices.map(faintOrbit), length), 'family/value': Float64Array.from(indices, coloring().value), ...offsetArrays() };
  if (drawn.checked.size > 0) Object.assign(arrays, packSet('checked', [...drawn.checked].map(faintOrbit), length));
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
  for (const name of ['family', 'checked', 'orbit']) {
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
  const { label, unit: unitName, range } = coloring();
  const value = { array: 'family/value', label, ...(unitName ? { unit: unitName } : {}) };
  const familyColor = { parameter: 'value', colormap: COLORMAP, range, truncate: palette.truncate };
  const sets = {
    family: { ...set('family', drawn.positions.length), parameters: { value, offset: { array: 'family/offset' } } },
    ...(drawn.checked.size > 0 ? { checked: set('checked', drawn.checked.size) } : {}),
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
    ...(drawn.checked.size > 0 ? [{ kind: 'trajectories', sets: { set: 'checked' }, members: 'all', color: palette.ink, opacity: 0.85, width: 1.5 }] : []),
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
        L.map((p, k) => [`L${k + 1}`, { label: `L${subscript(k + 1)}`, frame: 'rotating', position: p.map((v) => v * u.length), color: palette.dim }]),
      ),
    },
    trajectory_sets: sets,
    // near lights the selected member and its neighbors along the family, and member makes the colorbar a slider over the coloring value
    inputs: {
      near: { kind: 'parameter', parameter: 'offset', default: 0 },
      member: { kind: 'parameter', parameter: 'value', default: coloring().value(slot.member) },
    },
    clock: { mode: 'fraction', channels: ['time'], frame_count: 720, seconds: 12 },
    panels: {
      rotating: panel('rotating', 'rotating', false),
      'inertial-primary': panel(`inertial, ${primary}`, 'inertial-primary', true),
      'inertial-secondary': panel(`inertial, ${secondary}`, 'inertial-secondary', true),
    },
    controls: [{ kind: 'playback' }],
    readouts: [{ place: 'caption', parts: ['t = ', { channel: 'time', factor: u.time, digits: 4 }, ` ${u.timeUnit}`] }],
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
    icon('info'),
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
 * A button with a chevron that opens and closes `panel`, which is closed at first. `onchange` is called with whether the panel is
 * open, after each change.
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
    icon('chevronDown'),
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
    icon('settings'),
  );
  const opened = (open) => {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  };
  document.addEventListener('pointerdown', (event) => panel.hidden || event.target.closest('#settings, button[name=settings]') || opened(false));
  document.addEventListener('keydown', (event) => event.key === 'Escape' && !panel.hidden && (opened(false), toggle.focus()));
  return el('header', { id: 'title' }, el('h1', { text: document.title }), toggle, panel);
}

function buildFilters() {
  ui.filters = {};
  const rows = ['period', 'jacobi', 'stability'].map((parameter) => {
    const bound = (word, side) =>
      el('input', {
        type: 'number',
        step: 'any',
        inputmode: 'decimal',
        name: `${parameter}-${word}`,
        'aria-label': `${PARAMETER[parameter].long}, ${word}`,
        oninput: (event) => bounded(parameter, side, event.target.value),
      });
    const made = { label: el('span', { class: 'name' }), low: bound('lowest', 0), high: bound('highest', 1) };
    ui.filters[parameter] = made;
    return el('div', { class: 'range' }, made.label, made.low, made.high);
  });
  ui.count = el('span', { class: 'count' });
  const clear = el('button', {
    type: 'button',
    name: 'clear',
    text: 'Clear',
    onclick: () => {
      for (const f of Object.values(ui.filters)) f.low.value = f.high.value = '';
      filtered({});
    },
  });
  // the filters are closed at first. whether a filter is set can be read from the count beside their title
  const ranges = el('div', { id: 'ranges' }, rows);
  const shown = (open) => (clear.style.visibility = open ? '' : 'hidden');
  const head = el('header', {}, el('h2', {}, disclosure('filters', 'Filters', ranges, shown)), ui.count, clear);
  shown(false);
  return el('section', { id: 'filters', 'aria-label': 'Filters' }, head, ranges);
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
    drawn.checked.clear();
    drawn.faint.clear();
    drawn.bold = null;
    drawn.extents = {};
  }
  syncChoice();
  syncTable(true);
  syncAbout();
  mark(FIT);
}

/**
 * A bound of a filter was edited. Only this bound changes. The other bounds stay as they are in `slot.ranges`, since they are shown
 * rounded in their fields, and in the units shown.
 */
function bounded(parameter, side, text) {
  const factor = PARAMETER[parameter].factor?.(unit()) ?? 1;
  const range = [...(slot.ranges[parameter] ?? [undefined, undefined])];
  range[side] = text.trim() === '' || !Number.isFinite(Number(text)) ? undefined : Number(text) / factor;
  filtered({ ...slot.ranges, [parameter]: range });
}

function filtered(ranges) {
  slot.filter(ranges);
  for (const i of [...drawn.checked]) if (!slot.members.includes(i)) drawn.checked.delete(i);
  syncSelection();
  syncTable(true);
  mark(SCENE);
}

/** Selects the filtered member whose coloring value is nearest to the value given on the colorbar, and keeps the selection on a tie. */
function pickedOnBar(event) {
  if (event.detail.id !== 'member') return;
  const { value } = coloring();
  const distance = (i) => Math.abs(value(i) - event.detail.value);
  let best = slot.members.includes(slot.member) ? slot.member : slot.members[0];
  for (const i of slot.members) if (distance(i) < distance(best)) best = i;
  picked(best);
}

/** A member was selected, by the slider, in the table, in the parameter panel, or on the colorbar. */
function picked(i) {
  if (i === undefined) return;
  slot.select(i);
  syncSelection();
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
    points.map((p) => [p, `L${subscript(p)}`]),
    libr,
  );
  fill(
    ui.branch,
    branches.map((b) => [b, branchName(b)]),
    branch,
  );
  const u = unit();
  for (const [parameter, f] of Object.entries(ui.filters)) {
    const factor = PARAMETER[parameter].factor?.(u) ?? 1;
    const [lo, hi] = extentOf(parameter);
    f.label.textContent = titled(parameter, u, 'long');
    f.low.placeholder = show(lo * factor, 5);
    f.high.placeholder = show(hi * factor, 5);
    const range = slot.ranges[parameter] ?? [];
    f.low.value = typeof range[0] === 'number' ? show(range[0] * factor, 8) : '';
    f.high.value = typeof range[1] === 'number' ? show(range[1] * factor, 8) : '';
  }
  syncSelection();
}

function syncSelection() {
  const u = unit();
  const m = slot.branch.member(slot.member);
  const n = slot.members.length;
  ui.member.max = String(Math.max(n - 1, 0));
  ui.member.value = String(slot.position);
  ui.member.disabled = n < 2;
  ui.count.textContent = `${n} of ${slot.branch.count}`;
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
  // the markers of the bifurcations are buttons over the canvas, which carry their tooltips
  ui.marks = el('div', { class: 'marks' });
  ui.chartBox = el('div', { class: 'chart-box' }, ui.chart, ui.marks);
  const pick = (event) => {
    const box = ui.chart.getBoundingClientRect();
    const [x, y] = [event.clientX - box.left, event.clientY - box.top];
    const hit = ui.hits;
    let best = null;
    for (let k = 0; k < (hit?.members.length ?? 0); k++) {
      const d = (hit.px[k] - x) ** 2 + (hit.py[k] - y) ** 2;
      if (best === null || d < best.d) best = { d, i: hit.members[k] };
    }
    if (best !== null && best.d < 48 ** 2) picked(best.i);
  };
  ui.chart.addEventListener('pointerdown', (event) => {
    ui.chart.setPointerCapture(event.pointerId);
    pick(event);
  });
  ui.chart.addEventListener('pointermove', (event) => {
    if (ui.chart.hasPointerCapture(event.pointerId)) pick(event);
  });
  ui.chart.addEventListener('keydown', (event) => {
    const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
    if (by === undefined) return;
    event.preventDefault();
    picked(slot.members[Math.min(Math.max(slot.position + by, 0), slot.members.length - 1)]);
  });
  new ResizeObserver(drawChart).observe(ui.chartBox);
  return el('section', { id: 'chart', 'aria-label': 'Parameters' }, el('header', {}, axis('x', 'Abscissa'), axis('y', 'Ordinate')), ui.chartBox);
}

function ticksOf(scale, count) {
  if (scale.log) {
    const out = [];
    for (let e = Math.ceil(Math.log10(scale.lo) - 1e-9); e <= Math.log10(scale.hi) + 1e-9; e++) out.push(10 ** e);
    return { values: out, text: (v) => v.toLocaleString('en-US') };
  }
  const span = scale.hi - scale.lo || Math.abs(scale.lo) || 1;
  const raw = span / Math.max(count, 2);
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = power * (raw / power >= 5 ? 10 : raw / power >= 2 ? 5 : raw / power >= 1 ? 2 : 1);
  const values = [];
  for (let k = Math.ceil(scale.lo / step); k * step <= scale.hi + 1e-9 * step; k++) values.push(k * step);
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

  const axis = (parameter) => {
    const factor = PARAMETER[parameter].factor?.(u) ?? 1;
    const [lo, hi] = extentOf(parameter);
    return { parameter, factor, scale: scaleOf(parameter, lo * factor, hi * factor), title: PARAMETER[parameter].axis ?? titled(parameter, u, 'long') };
  };
  const [ax, ay] = [axis(view.chart.x), axis(view.chart.y)];
  const yTicks = ticksOf(ay.scale, Math.floor(box.height / 56));
  // the left edge of the plot is fixed, so that the plot keeps its place when the numbers of the ticks change their width
  const plot = { left: 64, top: 12, right: box.width - 16, bottom: box.height - 40 };
  const xTicks = ticksOf(ax.scale, Math.floor((plot.right - plot.left) / 64));
  const pad = 0.04;
  const px = (v) => plot.left + (pad + (1 - 2 * pad) * ax.scale.to(v)) * (plot.right - plot.left);
  const py = (v) => plot.bottom - (pad + (1 - 2 * pad) * ay.scale.to(v)) * (plot.bottom - plot.top);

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
  for (const v of xTicks.values) {
    const x = Math.round(px(v)) + 0.5;
    g.beginPath();
    g.moveTo(x, plot.top);
    g.lineTo(x, plot.bottom);
    g.stroke();
    g.fillText(xTicks.text(v), x, plot.bottom + 6);
  }
  g.fillStyle = ink;
  g.fillText(ax.title, (plot.left + plot.right) / 2, plot.bottom + 22);
  g.textAlign = 'left';
  g.fillText(ay.title, plot.left + 6, plot.top + 2);

  const at = (i) => [px(branch.value(ax.parameter, i) * ax.factor), py(branch.value(ay.parameter, i) * ay.factor)];
  const bifurcations = slot.record.bifurcations ?? [];
  // a branch that is the mirror image of another born at the same bifurcation has the same values, and its ghost is left out
  const into = new Set(bifurcations.flatMap((b) => b.into));
  ui.ghosts = [...into].filter((key) => !into.has(catalog.records.get(key).mirror_of));
  if (ui.ghosts.length > 0) {
    g.save();
    g.beginPath();
    g.rect(plot.left, plot.top, plot.right - plot.left, plot.bottom - plot.top);
    g.clip();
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
    g.restore();
  }
  if (slot.members.length < branch.count) {
    g.fillStyle = dim;
    g.globalAlpha = 0.35;
    for (let i = 0; i < branch.count; i++) {
      const [x, y] = at(i);
      g.fillRect(x - 1, y - 1, 2, 2);
    }
    g.globalAlpha = 1;
  }
  ui.hits = { members: slot.members, px: new Float32Array(slot.members.length), py: new Float32Array(slot.members.length) };
  slot.members.forEach((i, k) => {
    const [x, y] = at(i);
    ui.hits.px[k] = x;
    ui.hits.py[k] = y;
    g.fillStyle = shadeCss(i);
    g.fillRect(x - 1.5, y - 1.5, 3, 3);
  });
  g.strokeStyle = ink;
  g.lineWidth = 1.5;
  for (const i of drawn.checked) {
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
  placeMarks(
    bifurcations.map((b) => {
      const i = Math.floor(b.at);
      const f = b.at - i;
      const [x0, y0] = at(i);
      const [x1, y1] = at(Math.min(i + 1, branch.count - 1));
      return { x: x0 + f * (x1 - x0), y: y0 + f * (y1 - y0), tip: bifurcationTip(b) };
    }),
  );
}

/** Puts one marker on the parameter panel for each bifurcation. On a touch screen a tap opens the tooltip of a marker, and closes it. */
function placeMarks(marks) {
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
  marks.forEach(({ x, y, tip }, k) => {
    nodes[k].style.left = `${x}px`;
    nodes[k].style.top = `${y}px`;
    nodes[k].dataset.tip = tip;
    nodes[k].setAttribute('aria-label', tip);
  });
  if (explained?.classList.contains('mark')) {
    if (explained.isConnected) showTip(explained);
    else hideTip();
  }
}

// The table of the members, of which only the rows in view are in the document. The columns have fixed widths, in CSS pixels.

const COLUMNS = [
  { id: 'member', title: () => 'member', text: (m) => String(m.index + 1), width: 72 },
  ...['x', 'y', 'z', 'vx', 'vy', 'vz'].map((id, j) => ({
    id,
    title: (u) => `${['x', 'y', 'z', 'ẋ', 'ẏ', 'ż'][j]}₀ (${j < 3 ? u.lengthUnit : u.velocityUnit})`,
    text: (m, u) => fixed(m.state[j] * (j < 3 ? u.length : u.velocity), 9),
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
  ui.tableCount = el('span', { class: 'count' });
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
  const button = (name, text, onclick, tip) =>
    el('span', { class: 'action' }, el('button', { type: 'button', name, onclick }, icon('download'), el('span', { text })), tip ? info(tip, text) : null);
  // the table is closed at first, so that a scroll of the page is not caught by the scroll of its rows
  const title = el(
    'h2',
    {},
    disclosure('table', 'Table', ui.scroller, () => syncTable(false)),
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
          const indices = drawn.checked.size > 0 ? [...drawn.checked].sort((a, b) => a - b) : slot.members;
          download(`${stem()}-initial-conditions.csv`, slot.branch.csv(indices, unit()));
        },
        TIP.members,
      ),
      button('download-states', 'States of the orbit (CSV)', () => {
        download(`${stem()}-member-${slot.member + 1}-states.csv`, statesCsv(slot.branch.orbit(slot.member), unit()));
      }),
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
    const column = ['x', 'y', 'z', 'vx', 'vy', 'vz'].indexOf(key);
    const value =
      key === 'member' ? (i) => i : key === 'source' ? (i) => branch.source[i] : column >= 0 ? (i) => branch.state[6 * i + column] : (i) => branch[key][i];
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
  ui.tableCount.textContent = `${ui.order.length} members, ${drawn.checked.size} checked`;
  // the rows are written first, since the table cannot be scrolled to the selected member before it has its height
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
      checked: drawn.checked.has(i),
      'aria-label': `Show member ${i + 1} in the viewer`,
      onchange: () => {
        if (check.checked) drawn.checked.add(i);
        else drawn.checked.delete(i);
        syncTable(false);
        mark(SCENE);
      },
    });
    rows.push(
      el(
        'tr',
        {
          class: i === slot.member ? 'selected' : '',
          'aria-selected': String(i === slot.member),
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

// The system, the family, and the credits, below the table.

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
  const thinning = meta.thinning ? `each family branch is thinned to at most ${meta.thinning.members} members` : 'the families are thinned';
  ui.systemName = el('h2');
  ui.aboutSystem = readouts([['DU'], ['TU'], [''], [''], ...[1, 2, 3, 4, 5].map((k) => [`L${subscript(k)} (x, y)`])]);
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
  return el(
    'footer',
    { id: 'about' },
    el('section', { 'aria-label': 'System' }, ui.systemName, ui.aboutSystem.list),
    el('section', { 'aria-label': 'Family' }, ui.familyName, ui.aboutFamily.list),
    el(
      'section',
      { class: 'credits', 'aria-label': 'Credits' },
      el('h2', { text: 'Credits' }),
      el(
        'p',
        {},
        `Data: NASA/JPL Solar System Dynamics, retrieved on ${meta.retrieved}, from the `,
        el('a', { href: meta.address, rel: 'noopener', text: meta.title }),
        ` (${meta.address}).`,
      ),
      el('p', {
        text: `Changes to JPL's data: ${thinning}, the branches that mirror another branch are computed from it${added ? ', and the members with the source DyLAN are added past the ends of the families of JPL. The added members are computed with PyDyLAN' : ''}.`,
      }),
      el('p', { text: 'JPL calls the length unit LU. It is written DU in this page.' }),
      el('p', { text: 'The orbits are propagated in this page from the initial conditions. NASA, Caltech, and JPL do not endorse this page.' }),
    ),
  );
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
  viewer?.replaceWith(made);
  viewer = made;
  loaded = false;
  return made;
}

ui.status = el('p', { id: 'status', role: 'status', hidden: true });
document.body.append(
  el(
    'main',
    { id: 'first' },
    el('div', { id: 'choose' }, buildSettings(), buildMenus(), buildFilters()),
    el('div', { id: 'stage' }, makeViewer()),
    el('div', { id: 'look' }, buildMember(), buildChart()),
  ),
  buildTable(),
  buildAbout(),
  ui.status,
  ui.tip,
);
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
