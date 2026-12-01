// The page of the periodic-orbit catalog. It builds the whole body around one <tycho-viewer>, reads the catalog from the block
// #catalog-data, and hands the viewer the orbits that it propagates. build.py joins catalog.js and this file into one module.
import { Catalog, Slot, units, branchName, spread, statesCsv, splineCurve, resample } from './catalog.js';

/* global tycho */

// the members of the faint family are propagated at a looser tolerance than TOLERANCE, since each is one thin line among many
const FAINT = { rtol: 1e-9, atol: 1e-9, maxSamples: 160, minSamples: 96 };
const BOLD = { maxSamples: 2048, minSamples: 256 };
const TILE_CAP = 8192;
const PREVIEWS = [10, 20, 30, 50, 100];
const PHONE = '(max-width: 760px)';

const PROPERTY = {
  jacobi: { name: 'Jacobi constant', log: false, unit: () => '' },
  period: { name: 'Period', log: false, unit: (u) => u.timeUnit, factor: (u) => u.time },
  stability: { name: 'Stability index', log: true, unit: () => '' },
  x: { name: 'x of the initial state', log: false, unit: (u) => u.lengthUnit, factor: (u) => u.length },
};

const PALETTE = {
  dark: { a: '#ff7262', b: '#5aa9ff', ink: '#f2f2ef', dim: '#8d8d88', truncate: [0.2, 0.85] },
  light: { a: '#c4321f', b: '#1560bd', ink: '#141413', dim: '#77756f', truncate: [0.4, 1] },
};

const PROPERTIES_SET = new Set(['text', 'value', 'checked', 'disabled', 'hidden', 'selected', 'open']);

/** An element with its attributes, its listeners (keys that start with `on`), and its children. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (PROPERTIES_SET.has(key)) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined));
  return node;
}

/** A number as a readout shows it, with `digits` significant digits. */
function show(value, digits = 6) {
  if (!Number.isFinite(value)) return '';
  const size = Math.abs(value);
  if (size !== 0 && (size < 1e-4 || size >= 1e9)) return value.toExponential(digits - 1);
  return String(Number(value.toPrecision(digits)));
}

/** The map of a property from its values between `lo` and `hi` onto [0, 1], logarithmic for a wide range of the stability index. */
function scaleOf(property, lo, hi) {
  const log = PROPERTY[property].log && lo > 0 && hi / lo >= 30;
  const f = log ? Math.log10 : (v) => v;
  const [a, b] = [f(lo), f(hi)];
  return { log, lo, hi, to: (v) => (b > a ? (f(v) - a) / (b - a) : 0.5) };
}

const container = await tycho.Container.parse(tycho.decodeEmbedded(document.getElementById('catalog-data').textContent));
const catalog = new Catalog(container);
const query = new URLSearchParams(location.search);
const phone = matchMedia(PHONE);
const darkScheme = matchMedia('(prefers-color-scheme: dark)');

const view = {
  system: catalog.systems.some((s) => s.id === 'earth-moon') ? 'earth-moon' : catalog.systems[0].id,
  dimensional: false,
  colorBy: 'jacobi',
  count: 30,
  chart: { x: 'jacobi', y: 'stability' },
  tableSlot: 0,
  sort: { key: 'member', down: false },
  tab: phone.matches ? 'orbits' : 'chart',
  theme: darkScheme.matches ? 'dark' : 'light',
  /** The drawing of the person, with its slot, the member to draw, and what was measured, or null. */
  sketch: null,
};

/** The page's side of one slot: its colors, what it shows, and the orbits that it has propagated. */
function lane(id, name, colormap, wish) {
  return {
    id,
    name,
    colormap,
    slot: new Slot(catalog, { system: view.system, ...wish }),
    shown: true,
    pinned: new Set(),
    faint: new Map(),
    bold: null,
    extents: {},
    positions: new Int32Array(0),
    ui: {},
  };
}
const lanes = [lane('a', 'Departure', 'reds', { family: 'halo', libr: 1, branch: 'N' }), lane('b', 'Arrival', 'blues', { family: 'lyapunov', libr: 2 })];

const system = () => catalog.system(view.system);
const unit = () => units(system(), view.dimensional);
const shownLanes = () => lanes.filter((l) => l.shown);

function extentOf(l, property) {
  return (l.extents[property] ??= l.slot.branch.extent(property));
}

/** The place of member `i` of a lane in the colormap of its family, in [0, 1]. */
function shade(l, i) {
  const [lo, hi] = extentOf(l, view.colorBy);
  return scaleOf(view.colorBy, lo, hi).to(l.slot.branch.value(view.colorBy, i));
}

/** How the viewer colors the family of a lane: the value of a member, the range of the values, and the title and the unit of its colorbar. */
function coloring(l) {
  const u = unit();
  const property = view.colorBy;
  const factor = PROPERTY[property].factor?.(u) ?? 1;
  const [lo, hi] = extentOf(l, property);
  const log = scaleOf(property, lo, hi).log;
  const f = log ? Math.log10 : (v) => v * factor;
  const name = PROPERTY[property].name;
  return {
    value: (i) => f(l.slot.branch.value(property, i)),
    range: [f(lo), hi > lo ? f(hi) : f(lo) + 1],
    label: log ? `log10 of the ${name.toLowerCase()}` : name,
    unit: PROPERTY[property].unit(u),
  };
}

function shadeCss(l, i) {
  const [from, to] = PALETTE[view.theme].truncate;
  return tycho.colormapCss(l.colormap, from + shade(l, i) * (to - from));
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The orbits and the arrays of the viewer

function faintOrbit(l, i) {
  let orbit = l.faint.get(i);
  if (orbit === undefined) {
    if (l.faint.size > 600) l.faint.clear();
    orbit = l.slot.branch.orbit(i, FAINT);
    l.faint.set(i, orbit);
  }
  return orbit;
}

function boldOrbit(l) {
  if (l.bold?.member !== l.slot.member) l.bold = { member: l.slot.member, orbit: l.slot.branch.orbit(l.slot.member, BOLD) };
  return l.bold.orbit;
}

/**
 * One period of an orbit repeated over `span`, so that the two slots run over the same time. The last sample lies at `span`, between
 * two samples of the period.
 */
function tile(orbit, span) {
  const last = orbit.time.length - 1;
  const period = orbit.time[last];
  const whole = Math.floor(span / period + 1e-9);
  let rest = span - whole * period;
  if (rest < 1e-9 * period) rest = 0;
  const stride = Math.max(1, Math.ceil(((whole + 1) * last) / TILE_CAP));
  const times = [];
  const rows = [];
  for (let k = 0; k < whole; k++)
    for (let r = 0; r < last; r += stride) {
      times.push(k * period + orbit.time[r]);
      rows.push(r);
    }
  for (let r = 0; rest > 0 && r < last && orbit.time[r] < rest - 1e-9 * period; r += stride) {
    times.push(whole * period + orbit.time[r]);
    rows.push(r);
  }
  const n = rows.length + 1;
  const time = Float64Array.from([...times, span]);
  const states = new Float64Array(6 * n);
  rows.forEach((r, k) => states.set(orbit.states.subarray(6 * r, 6 * r + 6), 6 * k));
  let j = rest > 0 ? 0 : last - 1;
  while (rest > 0 && j < last - 1 && orbit.time[j + 1] < rest) j++;
  const w = rest > 0 ? (rest - orbit.time[j]) / (orbit.time[j + 1] - orbit.time[j]) : 1;
  for (let c = 0; c < 6; c++) states[6 * (n - 1) + c] = (1 - w) * orbit.states[6 * j + c] + w * orbit.states[6 * (j + 1) + c];
  return { time, states };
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

/** The distance of every previewed member from the selected one, counted in filtered members, which lights the neighbors of the selection. */
function offsetArrays(l) {
  const at = l.slot.position;
  return { [`family-${l.id}/offset`]: Float64Array.from(l.positions, (p) => p - at) };
}

function familyArrays(l, length) {
  const members = l.slot.members;
  l.positions = members.length > 0 ? spread(members.length, view.count) : Int32Array.of(0);
  const indices = members.length > 0 ? Array.from(l.positions, (p) => members[p]) : [l.slot.member];
  const arrays = {
    ...packSet(
      `family-${l.id}`,
      indices.map((i) => faintOrbit(l, i)),
      length,
    ),
    [`family-${l.id}/value`]: Float64Array.from(indices, coloring(l).value),
    ...offsetArrays(l),
  };
  if (l.pinned.size > 0)
    Object.assign(
      arrays,
      packSet(
        `pinned-${l.id}`,
        [...l.pinned].map((i) => faintOrbit(l, i)),
        length,
      ),
    );
  return arrays;
}

function orbitArrays(length) {
  const shown = shownLanes();
  const span = Math.max(...shown.map((l) => l.slot.branch.period[l.slot.member]));
  return Object.assign({}, ...shown.map((l) => packSet(`orbit-${l.id}`, [tile(boldOrbit(l), span)], length)));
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

/** The drawing of the person as one closed trajectory in the xy plane of the rotating frame. */
function sketchArrays(length) {
  const { curve } = view.sketch;
  const n = curve.length / 2;
  const states = new Float64Array(6 * (n + 1));
  for (let k = 0; k <= n; k++) {
    states[6 * k] = curve[2 * (k % n)];
    states[6 * k + 1] = curve[2 * (k % n) + 1];
  }
  const { 'sketch/time': unused, ...arrays } = packSet('sketch', [{ time: new Float64Array(n + 1), states }], length);
  return arrays;
}

function allArrays() {
  const { length } = unit();
  return Object.assign(
    orbitArrays(length),
    surfaceArrays(length),
    view.sketch?.curve ? sketchArrays(length) : {},
    ...shownLanes().map((l) => familyArrays(l, length)),
  );
}

// the Sun, the Earth, and the Moon take an article, and the other bodies of the catalog do not
const the = (body) => (['Sun', 'Earth', 'Moon'].includes(body) ? `the ${body}` : body);

/** The scene of the viewer for the current system, units, theme, and shown slots. Its keys are written in the same order at each call. */
function sceneOf() {
  const { mass_ratio: mu, primary, secondary, L } = system();
  const u = unit();
  const palette = PALETTE[view.theme];
  const shown = shownLanes();
  const set = (id) => ({
    frame: 'rotating',
    trajectories: 0,
    offsets: `${id}/offsets`,
    positions: `${id}/positions`,
    channels: { time: { array: `${id}/time` } },
  });
  const sets = {};
  for (const l of shown) {
    const { label, unit: unitName } = coloring(l);
    const value = { array: `family-${l.id}/value`, label, ...(unitName ? { unit: unitName } : {}) };
    sets[`family-${l.id}`] = { ...set(`family-${l.id}`), trajectories: l.positions.length, parameters: { value, offset: { array: `family-${l.id}/offset` } } };
    if (l.pinned.size > 0) sets[`pinned-${l.id}`] = { ...set(`pinned-${l.id}`), trajectories: l.pinned.size };
    sets[`orbit-${l.id}`] = { ...set(`orbit-${l.id}`), trajectories: 1 };
  }
  sets.surfaces = { frame: 'rotating', trajectories: 6, offsets: 'surfaces/offsets', positions: 'surfaces/positions' };
  const drawing = view.sketch?.drawing === true;
  const drawn = view.sketch?.curve ? true : false;
  if (drawn) sets.sketch = { frame: 'rotating', trajectories: 1, offsets: 'sketch/offsets', positions: 'sketch/positions' };

  // while the person draws, the orbits are not shown. their layers stay without opacity, since the panels are fitted to them
  const hidden = shown.flatMap((l) => [
    { kind: 'trajectories', sets: { set: `family-${l.id}` }, members: 'all', color: palette[l.id], opacity: 0, width: 1 },
    { kind: 'trajectories', sets: { set: `orbit-${l.id}` }, members: { index: 0 }, color: palette[l.id], opacity: 0, width: 1 },
  ]);
  const orbits = (inertial) => [
    ...shown.flatMap((l) => [
      {
        kind: 'trajectories',
        sets: { set: `family-${l.id}` },
        members: 'all',
        // a colorbar cannot be turned off, and two of them cover the orbits in a panel as narrow as a phone
        color: view.wide ? { parameter: 'value', colormap: l.colormap, range: coloring(l).range, truncate: palette.truncate } : palette[l.id],
        opacity: 0.2,
        width: 1,
        highlight: { input: `near-${l.id}`, width: 1, opacity: 0.75, kernel: { width: 0.07, opacity: 0.75 } },
      },
      ...(l.pinned.size > 0
        ? [{ kind: 'trajectories', sets: { set: `pinned-${l.id}` }, members: 'all', color: palette[l.id], opacity: 0.85, width: 1.5 }]
        : []),
    ]),
    ...shown.flatMap((l) => [
      { kind: 'trajectories', sets: { set: `orbit-${l.id}` }, members: { index: 0 }, color: palette[l.id], width: 2.5 },
      {
        kind: 'trajectories',
        sets: { set: `orbit-${l.id}` },
        members: { index: 0 },
        reveal: 'trail',
        trail: { fraction: 0.06 },
        head: { color: palette[l.id], size: 11, edge: palette.ink, edge_width: 1.5 },
        color: palette.ink,
        width: 2,
      },
    ]),
    ...(drawn && !inertial
      ? [{ kind: 'trajectories', sets: { set: 'sketch' }, members: 'all', read_from: 'reference', fit: false, color: palette.ink, dash: [7, 5], width: 2 }]
      : []),
  ];
  const layers = (inertial) => [
    ...(drawing ? hidden : orbits(inertial)),
    { kind: 'trajectories', sets: { set: 'surfaces' }, members: 'all', read_from: 'reference', fit: false, color: palette.ink, opacity: 0.7, width: 1 },
    { kind: 'body', body: 'primary', ...(inertial ? { trail: { fraction: 1 } } : {}), size: 8 },
    { kind: 'body', body: 'secondary', ...(inertial ? { trail: { fraction: 1 } } : {}), size: 6 },
    ...L.map((_, k) => ({ kind: 'body', body: `L${k + 1}`, size: 4 })),
    { kind: 'axes' },
    { kind: 'grid' },
  ];
  const reference = { sets: { set: `orbit-${shown[0].id}` }, member: { index: 0 } };
  const frame = (label, rest) => ({ label, axes: ['x', 'y', 'z'], unit: u.lengthUnit, ...rest });
  const panel = (label, frameId, camera, inertial) => ({ label, frame: frameId, camera, reference, layers: layers(inertial) });
  const first = { kind: 'panel', id: 'p1' };
  // a drawing is made and shown in the xy plane, which a phone shows in place of the 3d panel for as long as the drawing is kept
  const only = view.sketch === null ? 'rotating' : 'rotating-xy';

  return {
    format: 'tycho-scene',
    version: `${tycho.SCENE_MAJOR}.${tycho.SCENE_MINOR}`,
    requires: ['layers.read_from'],
    frames: {
      rotating: frame('Rotating frame'),
      inertial: frame('Inertial frame', { parent: 'rotating', rotation: { axis: 'z', angle: { channel: 'time' } } }),
      'inertial-primary': frame(`Inertial frame, centered on ${the(primary)}`, { parent: 'inertial', origin: { body: 'primary' } }),
      'inertial-secondary': frame(`Inertial frame, centered on ${the(secondary)}`, { parent: 'inertial', origin: { body: 'secondary' } }),
    },
    bodies: {
      primary: { label: primary, frame: 'rotating', position: [-mu * u.length, 0, 0], color: palette.ink },
      secondary: { label: secondary, frame: 'rotating', position: [(1 - mu) * u.length, 0, 0], color: palette.ink },
      ...Object.fromEntries(
        L.map((p, k) => [`L${k + 1}`, { label: `L${k + 1}`, frame: 'rotating', position: p.map((v) => v * u.length), color: palette.dim }]),
      ),
    },
    trajectory_sets: sets,
    inputs: Object.fromEntries(shown.map((l) => [`near-${l.id}`, { kind: 'parameter', parameter: 'offset', default: 0 }])),
    clock: { mode: 'fraction', channels: ['time'], frame_count: 720, seconds: 12 },
    panels: {
      rotating: panel('Rotating frame', 'rotating', { kind: '3d' }, false),
      'rotating-xy': panel('xy plane', 'rotating', { kind: '2d', plane: 'xy' }, false),
      'inertial-primary': panel(`Inertial frame, centered on ${the(primary)}`, 'inertial-primary', { kind: '3d' }, true),
      'inertial-secondary': panel(`Inertial frame, centered on ${the(secondary)}`, 'inertial-secondary', { kind: '3d' }, true),
    },
    controls: [{ kind: 'playback' }],
    readouts: [{ place: 'caption', parts: ['t = ', { channel: 'time', factor: u.time, digits: 4 }, ` ${u.timeUnit}`] }],
    initial: {
      clock: { channel: 'time' },
      panels: view.wide ? { p1: { panel: 'rotating' }, p2: { panel: 'rotating-xy' } } : { p1: { panel: only } },
      layout: view.wide ? { kind: 'split', dir: 'row', ratio: 0.58, a: first, b: { kind: 'panel', id: 'p2' } } : first,
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Updates of the viewer. A change marks what it made stale, and the next animation frame hands the viewer the arrays once.

const ORBIT = 1;
const FAMILY = 2;
const SCENE = 3;
const FIT = 4;
const stale = { level: FIT, lanes: new Set(), frame: 0, busy: false, searches: 0, waiting: [] };
let viewer = null;
let loaded = false;

function mark(level, l) {
  stale.level = Math.max(stale.level, level);
  if (l !== undefined) stale.lanes.add(l);
  if (stale.frame === 0) stale.frame = requestAnimationFrame(flush);
}

async function flush() {
  stale.frame = 0;
  if (stale.busy || viewer === null) return;
  stale.busy = true;
  const level = loaded ? stale.level : FIT;
  const marked = [...stale.lanes];
  stale.level = 0;
  stale.lanes.clear();
  try {
    if (level >= SCENE) {
      // the arrays come first, since the scene counts the trajectories that they hold
      const arrays = allArrays();
      await viewer.loadArrays(JSON.stringify(sceneOf()), arrays, { keepView: level < FIT });
      loaded = true;
    } else if (level > 0) {
      const { length } = unit();
      const families = level === FAMILY ? marked.filter((l) => l.shown) : [];
      await viewer.updateArrays(Object.assign(orbitArrays(length), ...shownLanes().map(offsetArrays), ...families.map((l) => familyArrays(l, length))));
    }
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
  if (stale.level > 0 || stale.busy || stale.frame !== 0 || stale.searches > 0) return;
  for (const done of stale.waiting.splice(0)) done();
}

/** Resolves once the viewer shows every change made so far, and the page has compared a drawing with its branch. */
function idle() {
  return new Promise((done) => {
    stale.waiting.push(done);
    rest();
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The page

const ui = {};

function say(text) {
  ui.status.textContent = text;
  ui.status.hidden = text === '';
}

function select(name, label, onchange) {
  const control = el('select', { name, onchange: () => onchange(control.value) });
  return { control, field: el('label', { class: 'field' }, el('span', { text: label }), control) };
}

function fill(control, options, value) {
  control.replaceChildren(...options.map(([id, text]) => el('option', { value: String(id), text, selected: String(id) === String(value) })));
}

function segmented(name, label, options, value, onchange) {
  return el(
    'fieldset',
    { class: 'segmented', id: name },
    el('legend', { text: label }),
    options.map(([id, text]) =>
      el('label', {}, el('input', { type: 'radio', name, value: id, checked: id === value, onchange: () => onchange(id) }), el('span', { text })),
    ),
  );
}

function buildBar() {
  const systems = select('system', 'System', (id) => {
    view.system = id;
    for (const l of lanes) moved(l, { system: id });
    syncAbout();
  });
  fill(
    systems.control,
    catalog.systems.map((s) => [s.id, s.name]),
    view.system,
  );
  ui.status = el('p', { class: 'status', role: 'status', hidden: true });
  return el(
    'header',
    { class: 'bar' },
    el('h1', { text: document.title }),
    systems.field,
    segmented(
      'units',
      'Units',
      [
        ['lu', 'LU, TU'],
        ['km', 'km, days'],
      ],
      'lu',
      (id) => {
        view.dimensional = id === 'km';
        // the points of a board are in the units shown
        if (view.sketch?.drawing) dropSketch();
        for (const l of lanes) syncLane(l);
        syncTable(true);
        syncAbout();
        mark(FIT);
      },
    ),
    ui.status,
  );
}

function buildDisplay() {
  const color = select('color', 'Family colored by', (id) => {
    view.colorBy = id;
    for (const l of lanes) {
      syncLegend(l);
      mark(SCENE, l);
    }
  });
  fill(
    color.control,
    ['jacobi', 'period', 'stability'].map((p) => [p, PROPERTY[p].name]),
    view.colorBy,
  );
  const count = select('preview', 'Family preview', (n) => {
    view.count = Number(n);
    for (const l of lanes) mark(SCENE, l);
  });
  fill(
    count.control,
    PREVIEWS.map((n) => [n, `${n} members`]),
    view.count,
  );
  return el('div', { class: 'display' }, color.field, count.field);
}

function buildLane(l) {
  const u = l.ui;
  const menu = (name, label, key, read) => {
    const made = select(name, label, (value) => moved(l, { [key]: read(value) }));
    u[name] = made.control;
    u[`${name}Field`] = made.field;
    return made.field;
  };
  u.shown = el('input', {
    type: 'checkbox',
    name: 'shown',
    checked: true,
    onchange: () => {
      l.shown = u.shown.checked;
      for (const other of lanes) other.ui.shown.disabled = other.shown && shownLanes().length === 1;
      mark(SCENE, l);
    },
  });
  const step = (by) => () => picked(l, l.slot.members[Math.min(Math.max(l.slot.position + by, 0), l.slot.members.length - 1)]);
  u.member = el('input', {
    type: 'range',
    name: 'member',
    min: '0',
    step: '1',
    'aria-label': `Member of the ${l.name.toLowerCase()} family`,
    oninput: () => picked(l, l.slot.members[Number(u.member.value)]),
  });
  u.where = el('p', { class: 'where' });
  u.values = el('dl', { class: 'values' });
  u.legend = el('div', { class: 'legend' });
  u.count = el('span', { class: 'count' });
  u.filters = {};
  const rows = ['period', 'jacobi', 'stability'].map((property) => {
    const bound = (word) =>
      el('input', {
        type: 'number',
        step: 'any',
        inputmode: 'decimal',
        name: `${property}-${word}`,
        'aria-label': `${PROPERTY[property].name}, ${word}`,
        oninput: () => filtered(l),
      });
    u.filters[property] = { label: el('span'), low: bound('lowest'), high: bound('highest') };
    return el('div', { class: 'range' }, u.filters[property].label, u.filters[property].low, u.filters[property].high);
  });
  return el(
    'section',
    { class: 'slot', 'data-slot': l.id, 'aria-label': `${l.name} orbit` },
    el(
      'header',
      {},
      el('h2', { text: `${l.name} orbit` }),
      el('div', { class: 'tools' }, el('label', { class: 'check' }, u.shown, el('span', { text: 'Show' }))),
    ),
    el(
      'div',
      { class: 'menus' },
      menu('family', 'Family', 'family', String),
      menu('libr', 'Libration point', 'libr', Number),
      menu('branch', 'Branch', 'branch', String),
    ),
    el(
      'div',
      { class: 'member' },
      el('button', { type: 'button', 'aria-label': 'Previous member', text: '‹', onclick: step(-1) }),
      u.member,
      el('button', { type: 'button', 'aria-label': 'Next member', text: '›', onclick: step(1) }),
    ),
    u.where,
    u.values,
    u.legend,
    buildDraw(l),
    el(
      'details',
      { class: 'filters' },
      el('summary', {}, el('span', { text: 'Filter the members' }), u.count),
      rows,
      el('button', {
        type: 'button',
        text: 'Clear the filters',
        onclick: () => {
          for (const f of Object.values(u.filters)) f.low.value = f.high.value = '';
          filtered(l);
        },
      }),
    ),
  );
}

/** A slot moved to another branch, or to another system. */
function moved(l, wish) {
  const before = l.slot.record;
  l.slot.choose(wish);
  if (l.slot.record !== before) {
    if (view.sketch?.lane === l) dropSketch();
    l.pinned.clear();
    l.faint.clear();
    l.bold = null;
    l.extents = {};
    for (const f of Object.values(l.ui.filters)) f.low.value = f.high.value = '';
  }
  syncLane(l);
  syncTable(true);
  syncAbout();
  mark(FIT, l);
}

function filtered(l) {
  const u = unit();
  const ranges = {};
  for (const [property, f] of Object.entries(l.ui.filters)) {
    const factor = PROPERTY[property].factor?.(u) ?? 1;
    const read = (input) => (input.value.trim() === '' || !Number.isFinite(Number(input.value)) ? undefined : Number(input.value) / factor);
    ranges[property] = [read(f.low), read(f.high)];
  }
  l.slot.filter(ranges);
  for (const i of [...l.pinned]) if (!l.slot.members.includes(i)) l.pinned.delete(i);
  syncSelection(l);
  syncTable(true);
  mark(SCENE, l);
}

/** A member was selected, by the slider, in the table, or in the parameter panel. */
function picked(l, i) {
  if (i === undefined) return;
  l.slot.select(i);
  syncSelection(l);
  syncTable(false);
  mark(ORBIT);
}

function syncLane(l) {
  const { families, points, branches } = l.slot.choices();
  const { family, libr, branch } = l.slot.record;
  fill(
    l.ui.family,
    families.map((f) => [f.id, f.name]),
    family,
  );
  fill(
    l.ui.libr,
    points.map((p) => [p, `L${p}`]),
    libr,
  );
  fill(
    l.ui.branch,
    branches.map((b) => [b, branchName(b)]),
    branch,
  );
  l.ui.librField.hidden = points.length === 0;
  l.ui.branchField.hidden = branches.length === 0;
  const u = unit();
  for (const [property, f] of Object.entries(l.ui.filters)) {
    const factor = PROPERTY[property].factor?.(u) ?? 1;
    const [lo, hi] = extentOf(l, property);
    const name = PROPERTY[property].unit(u);
    f.label.textContent = `${PROPERTY[property].name}${name ? ` (${name})` : ''}`;
    f.low.placeholder = show(lo * factor, 5);
    f.high.placeholder = show(hi * factor, 5);
    const range = l.slot.ranges[property] ?? [];
    f.low.value = typeof range[0] === 'number' ? show(range[0] * factor, 8) : '';
    f.high.value = typeof range[1] === 'number' ? show(range[1] * factor, 8) : '';
  }
  syncLegend(l);
  syncSelection(l);
}

function syncLegend(l) {
  const u = unit();
  const [lo, hi] = extentOf(l, view.colorBy);
  const factor = PROPERTY[view.colorBy].factor?.(u) ?? 1;
  const [from, to] = PALETTE[view.theme].truncate;
  const stops = Array.from({ length: 9 }, (_, k) => tycho.colormapCss(l.colormap, from + (k / 8) * (to - from)));
  const name = PROPERTY[view.colorBy].unit(u);
  l.ui.legend.replaceChildren(
    el('span', { text: show(lo * factor, 5) }),
    el('i', {
      style: `background: linear-gradient(to right, ${stops.join(', ')})`,
      title: `${PROPERTY[view.colorBy].name}${scaleOf(view.colorBy, lo, hi).log ? ', on a logarithmic scale' : ''}`,
    }),
    el('span', { text: `${show(hi * factor, 5)}${name ? ` ${name}` : ''}` }),
  );
}

function syncSelection(l) {
  const { slot } = l;
  const u = unit();
  const m = slot.branch.member(slot.member);
  const n = slot.members.length;
  l.ui.member.max = String(Math.max(n - 1, 0));
  l.ui.member.value = String(slot.position);
  l.ui.member.disabled = n < 2;
  l.ui.count.textContent = `${n} of ${slot.branch.count}`;
  l.ui.where.textContent = n === 0 ? 'The filters do not leave any member.' : `Member ${slot.member + 1} of ${slot.branch.count}, from ${m.source}`;
  l.ui.values.replaceChildren(
    ...[
      ['Jacobi constant', show(m.jacobi, 8)],
      ['Period', `${show(m.period * u.time, 7)} ${u.timeUnit}`],
      ['Stability index', show(m.stability, 6)],
    ].flatMap(([term, text]) => [el('dt', { text: term }), el('dd', { text })]),
  );
  syncDraw();
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The drawing test. The person hides the orbits, draws a member of a planar family on the board of the xy panel, and reads how far
// the drawing is from this member and from the nearest member of the branch.

/** The key of the panel of the viewer that shows the xy plane of the rotating frame, on which the person draws. */
const boardKey = () => Object.entries(viewer.state?.panels ?? {}).find(([, shown]) => shown.panel === 'rotating-xy')?.[0];

function buildDraw(l) {
  const u = l.ui;
  const button = (text, onclick) => el('button', { type: 'button', text, onclick });
  u.drawStart = button('Draw it yourself', () => startSketch(l));
  u.drawHint = el('p');
  u.drawUndo = button('Undo', () => viewer.undoSketch(boardKey()));
  u.drawWipe = button('Clear', () => viewer.clearSketches(boardKey()));
  u.drawTools = el('div', { class: 'row' }, u.drawUndo, u.drawWipe, button('Show the orbits', showOrbits));
  u.drawOwn = el('p');
  u.drawNearest = el('p');
  u.drawPick = button('', () => {
    const { index } = view.sketch.found;
    if (!l.slot.members.includes(index)) {
      for (const f of Object.values(u.filters)) f.low.value = f.high.value = '';
      filtered(l);
    }
    picked(l, index);
  });
  u.drawResult = el('div', { class: 'result' }, u.drawOwn, u.drawNearest, el('div', { class: 'row' }, u.drawPick, button('Clear', dropSketch)));
  u.draw = el('div', { class: 'draw', role: 'group', 'aria-label': 'Drawing test' }, u.drawStart, u.drawHint, u.drawTools, u.drawResult);
  return u.draw;
}

function syncDraw() {
  const { length, lengthUnit } = unit();
  const far = (d) => `${show(d.mean * length, 3)} ${lengthUnit} on average and ${show(d.largest * length, 3)} ${lengthUnit} at most`;
  for (const l of lanes) {
    const u = l.ui;
    const sketch = view.sketch?.lane === l ? view.sketch : null;
    const drawing = sketch?.drawing === true;
    u.draw.hidden = sketch === null && catalog.families.find((f) => f.id === l.slot.record.family)?.planar !== true;
    u.drawStart.hidden = sketch !== null;
    u.drawStart.disabled = view.sketch?.drawing === true;
    u.drawHint.hidden = u.drawTools.hidden = !drawing;
    u.drawResult.hidden = sketch === null || drawing;
    if (drawing) {
      const none = (viewer?.sketches?.[boardKey()] ?? []).length === 0;
      u.drawHint.textContent = `Draw member ${sketch.target + 1} as one closed curve in the xy plane. The orbits are hidden until you show them.`;
      u.drawUndo.disabled = u.drawWipe.disabled = none;
    } else if (sketch !== null && sketch.found === null) {
      u.drawOwn.textContent = `Comparing your drawing with the ${l.slot.branch.count} members of this branch.`;
      u.drawNearest.hidden = u.drawPick.hidden = true;
    } else if (sketch !== null && !Number.isFinite(sketch.found.mean)) {
      // no member of the branch could be propagated
      u.drawOwn.textContent = `Your drawing could not be compared with the ${l.slot.branch.count} members of this branch.`;
      u.drawNearest.hidden = u.drawPick.hidden = true;
    } else if (sketch !== null) {
      const { target, own, found } = sketch;
      const count = l.slot.branch.count;
      u.drawNearest.hidden = false;
      u.drawOwn.textContent = Number.isFinite(own.mean)
        ? `Your drawing is ${far(own)} from member ${target + 1}, which you drew.`
        : `Your drawing could not be compared with member ${target + 1}, which you drew.`;
      u.drawNearest.textContent =
        found.index === target
          ? `Member ${target + 1} is also the nearest of the ${count} members of this branch.`
          : `The nearest of the ${count} members of this branch is member ${found.index + 1}, with the Jacobi constant ${show(l.slot.branch.jacobi[found.index], 8)}. Your drawing is ${far(found)} from it.`;
      u.drawPick.textContent = `Select member ${found.index + 1}`;
      u.drawPick.hidden = l.slot.member === found.index;
    }
  }
}

/** Hides the orbits and turns the xy panel into a board. The selected member of the slot is the one to draw. */
async function startSketch(l) {
  dropSketch();
  const sketch = { lane: l, target: l.slot.member, drawing: true, curve: null, own: null, found: null, switched: false };
  view.sketch = sketch;
  syncDraw();
  mark(SCENE);
  await idle();
  if (view.sketch !== sketch) return;
  if (boardKey() === undefined) {
    // the person closed the xy panel, or the page is as narrow as a phone. the first arrangement of the scene has the panel
    sketch.switched = true;
    viewer.reset();
  }
  viewer.setBoardMode(boardKey(), 'sketch');
  syncDraw();
  l.ui.draw.scrollIntoView({ block: 'nearest' });
}

/** Ends the board, shows the orbits again under the drawing, and compares the drawing with the members of the branch. */
function showOrbits() {
  const sketch = view.sketch;
  const key = boardKey();
  const drawn = key === undefined ? undefined : viewer.sketches[key]?.at(-1);
  if (drawn === undefined) return dropSketch();
  try {
    const closed = drawn.closed ? drawn : viewer.closeSketch(key, drawn.id);
    const { length } = unit();
    sketch.curve = resample(splineCurve(closed.controlPoints), 256).map((v) => v / length);
  } catch (error) {
    return say(error.message);
  }
  viewer.clearSketches(key);
  viewer.setBoardMode(key, 'off');
  sketch.drawing = false;
  syncDraw();
  sketch.lane.ui.draw.scrollIntoView({ block: 'nearest' });
  mark(SCENE);
  compare(sketch);
}

/**
 * Compares the drawing with the members of its branch. The search of a branch of long orbits takes seconds on a slow machine. It is
 * therefore run for about 12 ms at a time, and between two such runs the browser draws a frame and answers the person.
 */
async function compare(sketch) {
  const { branch } = sketch.lane.slot;
  const search = branch.search(sketch.curve);
  let step = { done: false };
  stale.searches++;
  while (!step.done) {
    await new Promise((done) => setTimeout(done));
    // the person may have cleared the drawing or chosen another branch meanwhile
    if (view.sketch !== sketch || sketch.lane.slot.branch !== branch) break;
    const end = performance.now() + 12;
    while (!step.done && performance.now() < end) step = search.next();
  }
  stale.searches--;
  if (step.done) {
    try {
      sketch.own = branch.distance(sketch.target, sketch.curve);
    } catch {
      sketch.own = { mean: Infinity, largest: Infinity };
    }
    sketch.found = step.value;
    syncDraw();
    sketch.lane.ui.draw.scrollIntoView({ block: 'nearest' });
  }
  rest();
}

/** Removes the drawing and what the page states about it, and ends the board when the person is still drawing. */
function dropSketch() {
  const sketch = view.sketch;
  if (sketch === null) return;
  const key = boardKey();
  if (sketch.drawing && key !== undefined) {
    viewer.clearSketches(key);
    viewer.setBoardMode(key, 'off');
  }
  view.sketch = null;
  syncDraw();
  mark(SCENE);
  // a phone gets its 3d panel back
  if (sketch.switched && !view.wide) idle().then(() => view.sketch === null && viewer.reset());
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The parameter panel, one property of the members against another

function buildChart() {
  const axis = (key, label) => {
    const made = select(`chart-${key}`, label, (property) => {
      view.chart[key] = property;
      drawChart();
    });
    fill(
      made.control,
      Object.keys(PROPERTY).map((p) => [p, PROPERTY[p].name]),
      view.chart[key],
    );
    return made.field;
  };
  ui.chart = el('canvas', {
    tabindex: '0',
    role: 'img',
    'aria-label':
      'The members of the two families, one property against another. A click selects the nearest member, and the arrow keys step through the members.',
  });
  ui.chartBox = el('div', { class: 'chart-box' }, ui.chart);
  const pick = (event) => {
    const box = ui.chart.getBoundingClientRect();
    const [x, y] = [event.clientX - box.left, event.clientY - box.top];
    let best = null;
    for (const hit of ui.hits ?? [])
      for (let k = 0; k < hit.members.length; k++) {
        const d = (hit.px[k] - x) ** 2 + (hit.py[k] - y) ** 2;
        if (best === null || d < best.d) best = { d, lane: hit.lane, i: hit.members[k] };
      }
    if (best !== null && best.d < 48 ** 2) {
      view.tableSlot = lanes.indexOf(best.lane);
      picked(best.lane, best.i);
    }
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
    const { slot } = lanes[view.tableSlot];
    picked(lanes[view.tableSlot], slot.members[Math.min(Math.max(slot.position + by, 0), slot.members.length - 1)]);
  });
  new ResizeObserver(drawChart).observe(ui.chartBox);
  return el(
    'section',
    { class: 'pane', id: 'chart', 'aria-label': 'Parameters' },
    el('div', { class: 'toolbar' }, axis('x', 'Across'), axis('y', 'Up')),
    ui.chartBox,
  );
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
  const palette = PALETTE[view.theme];
  const u = unit();
  const shown = shownLanes();
  const font = `12px ${style.fontFamily}`;
  g.font = font;

  const axis = (property) => {
    const factor = PROPERTY[property].factor?.(u) ?? 1;
    const extents = shown.map((l) => extentOf(l, property));
    const lo = Math.min(...extents.map((e) => e[0])) * factor;
    const hi = Math.max(...extents.map((e) => e[1])) * factor;
    const name = PROPERTY[property].unit(u);
    return { property, factor, scale: scaleOf(property, lo, hi), title: `${PROPERTY[property].name}${name ? ` (${name})` : ''}` };
  };
  const [ax, ay] = [axis(view.chart.x), axis(view.chart.y)];
  const yTicks = ticksOf(ay.scale, Math.floor(box.height / 56));
  const left = Math.max(44, ...yTicks.values.map((v) => g.measureText(yTicks.text(v)).width + 14));
  const plot = { left, top: 12, right: box.width - 16, bottom: box.height - 40 };
  const xTicks = ticksOf(ax.scale, Math.floor((plot.right - plot.left) / 90));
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
    g.fillText(yTicks.text(v), plot.left - 8, y);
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
  g.textBaseline = 'top';
  g.fillText(ay.title, plot.left + 6, plot.top + 2);

  ui.hits = [];
  for (const l of shown) {
    const { slot } = l;
    const branch = slot.branch;
    const at = (i) => [px(branch.value(ax.property, i) * ax.factor), py(branch.value(ay.property, i) * ay.factor)];
    if (slot.members.length < branch.count) {
      g.fillStyle = dim;
      g.globalAlpha = 0.35;
      for (let i = 0; i < branch.count; i++) {
        const [x, y] = at(i);
        g.fillRect(x - 1, y - 1, 2, 2);
      }
      g.globalAlpha = 1;
    }
    const hit = { lane: l, members: slot.members, px: new Float32Array(slot.members.length), py: new Float32Array(slot.members.length) };
    slot.members.forEach((i, k) => {
      const [x, y] = at(i);
      hit.px[k] = x;
      hit.py[k] = y;
      g.fillStyle = shadeCss(l, i);
      g.fillRect(x - 1.5, y - 1.5, 3, 3);
    });
    ui.hits.push(hit);
    g.strokeStyle = palette[l.id];
    g.lineWidth = 1.5;
    for (const i of l.pinned) {
      const [x, y] = at(i);
      g.strokeRect(x - 4.5, y - 4.5, 9, 9);
    }
  }
  for (const l of shown) {
    const branch = l.slot.branch;
    const x = px(branch.value(ax.property, l.slot.member) * ax.factor);
    const y = py(branch.value(ay.property, l.slot.member) * ay.factor);
    g.strokeStyle = palette[l.id];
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
    g.fillStyle = palette[l.id];
    g.beginPath();
    g.arc(x, y, 3, 0, 2 * Math.PI);
    g.fill();
    g.beginPath();
    g.arc(x, y, 8, 0, 2 * Math.PI);
    g.stroke();
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The table of the members, of which only the rows in view are in the document

const COLUMNS = [
  ['member', 'Member', () => '', (m) => String(m.index + 1)],
  ...['x', 'y', 'z', 'vx', 'vy', 'vz'].map((name, j) => [
    name,
    `${name}0`,
    (u) => (j < 3 ? u.lengthUnit : u.velocityUnit),
    (m, u) => show(m.state[j] * (j < 3 ? u.length : u.velocity), 9),
  ]),
  ['jacobi', 'Jacobi constant', () => '', (m) => show(m.jacobi, 9)],
  ['period', 'Period', (u) => u.timeUnit, (m, u) => show(m.period * u.time, 8)],
  ['stability', 'Stability index', () => '', (m) => show(m.stability, 7)],
  ['source', 'Source', () => '', (m) => m.source],
];

function buildTable() {
  ui.tableSlot = segmented(
    'table-slot',
    'Members of',
    lanes.map((l, k) => [String(k), l.name]),
    '0',
    (k) => {
      view.tableSlot = Number(k);
      syncTable(true);
    },
  );
  ui.tableNote = el('span', { class: 'note' });
  ui.head = el('tr');
  ui.rows = el('tbody');
  ui.scroller = el('div', { class: 'scroller', onscroll: () => renderRows() }, el('table', {}, el('thead', {}, ui.head), ui.rows));
  new ResizeObserver(() => renderRows()).observe(ui.scroller);
  const download = (name, text) => {
    const link = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/csv' })), download: name });
    link.click();
    URL.revokeObjectURL(link.href);
  };
  const stem = () => lanes[view.tableSlot].slot.record.key.replaceAll('/', '-');
  return el(
    'section',
    { class: 'pane', id: 'table', 'aria-label': 'Table' },
    el(
      'div',
      { class: 'toolbar' },
      ui.tableSlot,
      ui.tableNote,
      el('button', {
        type: 'button',
        name: 'download-members',
        text: 'Download initial conditions',
        title: 'The checked members as CSV, or every member in the table when none is checked',
        onclick: () => {
          const l = lanes[view.tableSlot];
          const indices = l.pinned.size > 0 ? [...l.pinned].sort((a, b) => a - b) : l.slot.members;
          download(`${stem()}-initial-conditions.csv`, l.slot.branch.csv(indices, unit()));
        },
      }),
      el('button', {
        type: 'button',
        name: 'download-states',
        text: 'Download states of the orbit',
        title: 'The selected member propagated over one period, as CSV',
        onclick: () => {
          const { slot } = lanes[view.tableSlot];
          download(`${stem()}-member-${slot.member + 1}-states.csv`, statesCsv(slot.branch.orbit(slot.member), unit()));
        },
      }),
    ),
    ui.scroller,
  );
}

/** Fills the table for its slot. With `reorder`, the rows are sorted again, as after a change of the members or of the units. */
function syncTable(reorder) {
  const l = lanes[view.tableSlot];
  const { slot } = l;
  for (const input of ui.tableSlot.querySelectorAll('input')) input.checked = Number(input.value) === view.tableSlot;
  ui.scroller.dataset.slot = l.id;
  if (reorder || ui.order === undefined) {
    const u = unit();
    const branch = slot.branch;
    const { key, down } = view.sort;
    const column = ['x', 'y', 'z', 'vx', 'vy', 'vz'].indexOf(key);
    const value =
      key === 'member' ? (i) => i : key === 'source' ? (i) => branch.source[i] : column >= 0 ? (i) => branch.state[6 * i + column] : (i) => branch[key][i];
    ui.order = Array.from(slot.members).sort((a, b) => (down ? -1 : 1) * (value(a) - value(b) || a - b));
    ui.head.replaceChildren(
      el('th', { scope: 'col', text: 'Show' }),
      ...COLUMNS.map(([id, name, unitName]) =>
        el(
          'th',
          { scope: 'col', 'aria-sort': key === id ? (down ? 'descending' : 'ascending') : 'none' },
          el('button', {
            type: 'button',
            text: `${name}${unitName(u) ? ` (${unitName(u)})` : ''}`,
            onclick: () => {
              view.sort = { key: id, down: key === id && !down };
              syncTable(true);
            },
          }),
        ),
      ),
    );
  }
  const checked = l.pinned.size;
  ui.tableNote.textContent = `${ui.order.length} members${checked > 0 ? `, ${checked} checked` : ''}`;
  // the rows are written first, since the table cannot scroll to the selected member before it has its height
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
  const order = ui.order ?? [];
  const l = lanes[view.tableSlot];
  const branch = l.slot.branch;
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
      checked: l.pinned.has(i),
      'aria-label': `Show member ${i + 1} in the viewer`,
      onchange: () => {
        if (check.checked) l.pinned.add(i);
        else l.pinned.delete(i);
        syncTable(false);
        mark(SCENE, l);
      },
    });
    rows.push(
      el(
        'tr',
        {
          class: i === l.slot.member ? 'selected' : '',
          'aria-selected': String(i === l.slot.member),
          'data-member': String(i),
          onclick: (event) => event.target !== check && picked(l, i),
        },
        el('td', {}, check),
        COLUMNS.map(([id, , , text]) =>
          el('td', {}, id === 'member' ? el('button', { type: 'button', text: text(m, u), 'aria-label': `Select member ${i + 1}` }) : text(m, u)),
        ),
      ),
    );
  }
  ui.rows.replaceChildren(spacer(first), ...rows, spacer(order.length - last));
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The system, the limits of the families, and the credits

function buildAbout() {
  ui.about = el('div', { class: 'about' });
  return el('section', { class: 'pane', id: 'about', 'aria-label': 'System and credits' }, ui.about);
}

function syncAbout() {
  const s = system();
  const u = unit();
  const list = (pairs) =>
    el(
      'dl',
      {},
      pairs.flatMap(([term, text]) => [el('dt', { text: term }), el('dd', { text })]),
    );
  const point = (p) => `${show(p[0] * u.length, 9)}, ${show(p[1] * u.length, 9)}${u.dimensional ? ' km' : ''}`;
  const family = (l) => {
    const r = l.slot.record;
    const limits = r.limits ?? {};
    const name = [catalog.families.find((f) => f.id === r.family)?.name, r.libr === null ? null : `L${r.libr}`, branchName(r.branch) || null]
      .filter(Boolean)
      .join(', ');
    const range = (property) => {
      const [lo, hi] = limits[property] ?? extentOf(l, property);
      const factor = PROPERTY[property].factor?.(u) ?? 1;
      const word = PROPERTY[property].unit(u);
      return `${show(lo * factor, 7)} to ${show(hi * factor, 7)}${word ? ` ${word}` : ''}`;
    };
    const ends = (r.ends ?? []).map((end, k) => {
      if (end === null || end === undefined) return null;
      // the reason is a short phrase, marked as natural where JPL's members reach the end, and the detail is made of sentences
      const reason = String(end.reason ?? '').replace(/^natural: /, '');
      const text = [reason && `${reason[0].toUpperCase()}${reason.slice(1)}.`, end.detail].filter(Boolean).join(' ');
      return [k === 0 ? 'End at the first member' : 'End at the last member', text];
    });
    const members = [
      `${l.slot.branch.count} in this page`,
      r.jpl !== undefined ? `${r.jpl} in JPL's catalog` : null,
      r.added ? `${r.added} added with PyDyLAN` : null,
      r.mirror_of ? 'computed as a mirror image' : null,
      r.pieces?.length > 0 ? `in ${r.pieces.length + 1} pieces` : null,
    ];
    return el(
      'section',
      { 'data-slot': l.id },
      el('h3', { text: `${l.name} family: ${name}` }),
      list([
        ['Members', members.filter(Boolean).join(', ')],
        ['Period', range('period')],
        ['Jacobi constant', range('jacobi')],
        ['Stability index', range('stability')],
        ...ends.filter(Boolean),
      ]),
    );
  };
  const meta = catalog.meta;
  const added = meta.added_by || [...catalog.records.values()].some((r) => r.added > 0);
  const thinning = meta.thinning ? `each family branch is thinned to at most ${meta.thinning.members} members` : 'the families are thinned';
  ui.about.replaceChildren(
    el(
      'section',
      {},
      el('h3', { text: `${s.name} system` }),
      list([
        ['Mass ratio', show(s.mass_ratio, 10)],
        ['Length unit (LU)', `${show(s.lunit, 10)} km`],
        ['Time unit (TU)', `${show(s.tunit, 10)} s, or ${show(s.tunit / 86400, 8)} days`],
        [`Radius of ${the(s.primary)}`, `${show(s.radius_primary, 7)} km`],
        [`Radius of ${the(s.secondary)}`, `${show(s.radius_secondary, 7)} km`],
        ...s.L.map((p, k) => [`L${k + 1} (x, y)`, point(p)]),
      ]),
    ),
    ...lanes.map(family),
    el(
      'section',
      { class: 'credits' },
      el('h3', { text: 'Credits' }),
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
      el('p', { text: 'The orbits are propagated in this page from the initial conditions. NASA, Caltech, and JPL do not endorse this page.' }),
    ),
  );
}

// ---------------------------------------------------------------------------------------------------------------------------------

function showTab(tab) {
  view.tab = tab;
  document.body.dataset.tab = tab;
  for (const button of ui.tabs.children) button.setAttribute('aria-selected', String(button.value === tab));
  for (const pane of document.querySelectorAll('.pane')) pane.classList.toggle('active', pane.id === tab);
  syncTable(false);
  drawChart();
}

function applyTheme() {
  view.theme = darkScheme.matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = view.theme;
  viewer?.setAttribute('theme', view.theme);
  for (const l of lanes) syncLegend(l);
  mark(SCENE);
}

document.body.dataset.layout = query.get('layout') === 'stack' ? 'stack' : 'side';

/**
 * Puts a viewer for the width of the page in the place of the current one. On a phone the viewer keeps the controls of its panels
 * and drops its readouts of the frame rate, its View group, and its export. A viewer reads `minimal` once, and it arranges its panels
 * as the scene says only at its first load. A new viewer is therefore made when the width crosses that of a phone.
 */
function makeViewer() {
  view.wide = !phone.matches;
  const made = el('tycho-viewer', {
    theme: view.theme,
    ...(phone.matches ? { minimal: 'panels' } : {}),
    'ontycho-sketch': (event) => event.detail.live || syncDraw(),
  });
  viewer?.replaceWith(made);
  viewer = made;
  loaded = false;
  return made;
}

ui.tabs = el(
  'nav',
  { class: 'tabs', role: 'tablist', 'aria-label': 'Panes' },
  [
    ['orbits', 'Orbits'],
    ['chart', 'Parameters'],
    ['table', 'Table'],
    ['about', 'System and credits'],
  ].map(([id, text]) => el('button', { type: 'button', role: 'tab', value: id, text, onclick: () => showTab(id) })),
);
document.body.append(
  buildBar(),
  el(
    'section',
    { class: 'pane', id: 'orbits', 'aria-label': 'Orbits' },
    lanes.map(buildLane),
    buildDisplay(),
    el('p', {
      class: 'credit',
      text: `Data: NASA/JPL Solar System Dynamics, retrieved on ${catalog.meta.retrieved}. The changes to the data are listed under System and credits.`,
    }),
  ),
  el('div', { id: 'stage' }, makeViewer()),
  ui.tabs,
  buildChart(),
  buildTable(),
  buildAbout(),
);
for (const l of lanes) syncLane(l);
syncAbout();
applyTheme();
showTab(view.tab);
darkScheme.addEventListener('change', applyTheme);
phone.addEventListener('change', () => {
  // the board of a drawing is the one of the viewer that goes
  if (view.sketch?.drawing) dropSketch();
  makeViewer();
  showTab(!phone.matches && view.tab === 'orbits' ? 'chart' : view.tab);
  mark(FIT);
});

/** What a test or the console of the browser reads: the catalog, the slots, the choices of the page, and `idle()`. */
globalThis.catalogPage = { catalog, lanes, view, ui, idle };
