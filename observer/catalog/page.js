import { Catalog, Slot, PARAMETERS, STATE, units, branchName, spread } from './catalog.js';
import { ParameterPanel, PARAMETER, axisParameters, titled, scaleOf, stabilityExtent, BIFURCATION, phoneQuery, alongOrbit, alongCached, computeAlong } from './parameter-panel.js';

const FAINT = { rtol: 1e-9, atol: 1e-9, maxSamples: 160, minSamples: 96 };
const BOLD = { maxSamples: 2048, minSamples: 256 };
const PREVIEWS = [10, 20, 30, 50, 100];
const MOST_SHOWN = 10;
const CLOCK_INSET = 14;
const PLAY_AND_SCRUBBER = 174;
const CLOCK = { mode: 'fraction', channels: ['time'], frame_count: 720, seconds: 12 };
const COLORMAP = ['#30123b', '#4662d7', '#36aaf9', '#1ae4b6', '#72fe5e', '#c7ef34', '#fabb39', '#f66b19', '#cb2a04', '#7a0403'];

const TIP = {
  jacobi: '$C = x^2 + y^2 + 2(1 − \\mu)/r_1 + 2\\mu/r_2 − v^2$ [DU²/TU²]',
  source: "DyLAN: continued past the ends of JPL's family",
  drawn: 'Members displayed, at equal steps of arc length on a long branch',
  jpl: "Members displayed from JPL's catalog",
  added: "Members displayed from those continued past the ends of JPL's family",
};
const END = {
  'natural: libration point': "JPL's family ends at the libration point",
  'natural: returned to the family': "JPL's rows past a planar orbit are mirror images in the plane $z = 0$",
  'natural: surface of the primary': "JPL's end member passes below the surface of the primary",
  'natural: surface of the secondary': "JPL's end member passes below the surface of the secondary",
  'corrector failed': "pydylan did not close JPL's end member as a seed",
  'libration point': 'The continuation shrank to the libration point',
  'returned to the family': "The continuation came back to JPL's catalog",
  'left the family': 'The continuation left the family, and its members are left out',
  'surface of the primary': 'The next orbit of the continuation passes below the surface of the primary',
  'surface of the secondary': 'The next orbit of the continuation passes below the surface of the secondary',
  'member cap': 'The continuation stopped at its cap of new members',
  'time limit': 'The continuation stopped at its time limit',
};
const SIDE = { min: 440, default: 520, stage: 480 };
const PLOT = { box: 130, sections: 70, stage: 240 };
const LINK_LIMIT = 1800;
const PLANAR_ONLY = 'The Transfer optimizer fits planar orbits only.';
const ROUNDOFF = 1e-3;
const AT_LOAD = [{ system: 'earth-moon', family: 'halo', libr: 1, branch: 'N' }];
const HOME_JACOBI = 3.16330141;
const PYDYLAN = 'https://github.com/beeson-group/pydylan';
const MAP_CREDITS = 'https://github.com/beeson-group/tycho/blob/main/THIRD_PARTY_NOTICES.md#maps-of-bodies';

const PALETTE = {
  dark: { dim: '#8d8d88', truncate: [0.1, 0.92] },
  light: { dim: '#77756f', truncate: [0, 0.95] },
};
const LOCAL = 'local';
const HORIZON = {
  min: 1 / 16,
  max: 4,
  step: 1 / 16,
  info: '$\\Delta t$ is given in periods $T$ of each member.',
  stops: [
    { value: 1 / 16, label: '$T/16$' },
    { value: 1 / 4, label: '$T/4$' },
    { value: 1 / 2, label: '$T/2$' },
    { value: 1, label: '$T$' },
    { value: 2, label: '$2T$' },
    { value: 4, label: '$4T$' },
  ],
};
const LOCAL_CHANNEL = tycho.LOCAL_STABILITY.label;
const MANIFOLD = {
  sets: ['manifold-stable', 'manifold-unstable'],
  moved: 6,
};
const hexOf = (rgb) => `#${rgb.map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('')}`;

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

const bodyColor = (name, theme) => BODY_COLOR[name]?.[theme === 'dark' ? 0 : 1];

const DOM_PROPERTIES = new Set(['text', 'value', 'checked', 'disabled', 'hidden', 'selected']);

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

function nameOf(record, joint = ', ') {
  return [catalog.families.find((f) => f.id === record.family)?.name, record.libr === null ? null : `L${record.libr}`, branchName(record.branch) || null]
    .filter(Boolean)
    .join(joint);
}

const catalog = await Catalog.open(new URL(document.documentElement.dataset.catalog, document.baseURI).href);
const phone = phoneQuery();
const sideways = matchMedia(tycho.PHONE_SIDEWAYS);
const narrow = matchMedia('(max-width: 1000px)');
const preview = document.documentElement.hasAttribute('data-preview');
const tiled = (document.documentElement.dataset.preview ?? '') !== '';
const pinnedTheme = document.documentElement.dataset.theme;
const darkScheme = matchMedia('(prefers-color-scheme: dark)');
const themeNow = () => pinnedTheme ?? (preview || darkScheme.matches ? 'dark' : 'light');

const view = {
  dimensional: false,
  colormapVariable: 'jacobi',
  horizon: 1,
  count: 30,
  chart: { x: 'jacobi', y: 'x' },
  window: { x: [0, 1], y: [0, 1] },
  bodies: true,
  shown: { member: true, family: true, points: true },
  theme: themeNow(),
  manifolds: {
    open: false,
    source: 'member',
    branches: { 'Ws+': true, 'Ws-': true, 'Wu+': true, 'Wu-': true },
    count: 24,
    offset: tycho.MANIFOLD_OFFSET,
    duration: 2,
  },
};
const LEGEND = { member: 'Member', family: 'Family', points: tycho.LIBRATION_POINTS.label };
const PAGE = 'catalog';
const KEPT_VIEW = {
  dimensional: 'boolean',
  colormapVariable: 'string',
  horizon: 'number',
  count: 'number',
  bodies: 'boolean',
  shown: 'object',
  chart: 'object',
  window: 'object',
  manifolds: 'object',
};

const request = tycho.pickRequest();
const planarOnly = request?.tool === 'optimizer';
const planar = (family) => catalog.families.find((f) => f.id === family)?.planar === true;
const homeSystem = catalog.systems.some((s) => s.id === AT_LOAD[0].system) ? AT_LOAD[0].system : catalog.systems[0].id;

function permitted(wish) {
  const record = catalog.find(wish);
  if (!planarOnly || planar(record.family)) return wish;
  const inSystem = catalog.branches(record.system);
  const lyapunov = inSystem.filter((r) => r.family === 'lyapunov');
  const other = lyapunov.find((r) => r.libr === record.libr) ?? lyapunov[0] ?? inSystem.find((r) => planar(r.family));
  return other === undefined ? wish : { system: other.system, family: other.family, libr: other.libr, branch: other.branch };
}

function pickedFirst({ role, ref }) {
  const system = catalog.systems.some((s) => s.id === ref.system) ? ref.system : homeSystem;
  if (ref.family === undefined) return permitted({ system, family: 'lyapunov', libr: role === 'arrival' ? 2 : 1, branch: null });
  return permitted({ system, family: ref.family, libr: ref.point ?? null, branch: ref.branch ?? null });
}


const remembered = tiled || preview || request !== null ? null : await tycho.session.load(PAGE).then((kept) => kept?.view ?? null, () => null);
const keptRecord = (() => {
  try {
    return remembered?.record ? catalog.find(remembered.record) : null;
  } catch {
    return null;
  }
})();
for (const [key, type] of Object.entries(KEPT_VIEW)) {
  if (keptRecord && typeof remembered.view?.[key] === type && remembered.view[key] !== null) view[key] = remembered.view[key];
}
if (!(view.horizon >= HORIZON.min && view.horizon <= HORIZON.max)) view.horizon = 1;


const home = { ...AT_LOAD[0], system: homeSystem };
const first = (tiled && catalog.records.get(document.documentElement.dataset.preview)) ||
  (request !== null && pickedFirst(request)) ||
  keptRecord || home;
await catalog.load(catalog.find(first).key);
const slot = new Slot(catalog, first);
if (first === home) {
  const distance = (i) => Math.abs(slot.branch.value('jacobi', i) - HOME_JACOBI);
  slot.pick(slot.members.reduce((best, i) => (distance(i) < distance(best) ? i : best), slot.member));
}
if (request?.ref.member !== undefined && request.ref.family !== undefined && slot.record.family === request.ref.family) slot.pick(request.ref.member);

const drawn = { faint: new Map(), bold: null, selected: new Map(), extents: {}, columns: new WeakMap(), positions: new Int32Array(0), range: '', kinds: '' };
let selectedMembers = [];
if (keptRecord) {
  if (typeof remembered.ranges === 'object' && remembered.ranges !== null) slot.filter(remembered.ranges);
  if (Number.isInteger(remembered.member)) slot.pick(remembered.member);
  if (Array.isArray(remembered.selected)) selectedMembers = remembered.selected.filter((i) => i !== slot.member && slot.members.includes(i)).slice(-(MOST_SHOWN - 1));
}

function remember() {
  if (tiled || preview) return;
  const { system, family, libr, branch } = slot.record;
  const kept = Object.fromEntries(Object.keys(KEPT_VIEW).map((key) => [key, view[key]]));
  void tycho.session.save(PAGE, { tyo: '', view: { record: { system, family, libr, branch }, member: slot.member, ranges: slot.ranges, selected: selectedMembers, view: kept } });
}
let notice = '';

const system = () => catalog.system(slot.record.system);
const unit = () => units(system(), view.dimensional);

function extentOf(parameter) {
  if (drawn.extents[parameter] === undefined) {
    const branch = slot.branch;
    const [lo, hi] = branch.extent(parameter);
    const j = STATE.indexOf(parameter);
    const kind = j < 0 ? [] : STATE.slice(j - (j % 3), j - (j % 3) + 3);
    const widest = Math.max(0, ...kind.map((name) => branch.extent(name)).map(([a, b]) => b - a));
    if (parameter === 'stability') drawn.extents[parameter] = stabilityExtent(lo, hi);
    else drawn.extents[parameter] = hi - lo < ROUNDOFF * widest ? [(lo + hi - widest) / 2, (lo + hi + widest) / 2] : [lo, hi];
  }
  return drawn.extents[parameter];
}

const memberVariable = () => (view.colormapVariable === LOCAL ? 'stability' : view.colormapVariable);

const loc = { orbit: null, job: null, horizon: null, range: [-1, 1] };

function localValues() {
  return alongCached(boldOrbit(), LOCAL);
}

function localRange() {
  const values = localValues();
  if (values !== undefined) loc.range = tycho.localStabilityRange(values, unit().time);
  return loc.range;
}

function syncLocal() {
  ui.panel.horizon = view.horizon;
  const need = view.colormapVariable === LOCAL && currentMember() !== null;
  const orbit = need ? boldOrbit() : null;
  if (need && loc.job !== null && loc.orbit === orbit && loc.horizon === view.horizon) return;
  const before = loc.job;
  Object.assign(loc, { orbit: null, job: null });
  if (need) {
    const job = computeAlong(orbit, LOCAL, system().mass_ratio, view.horizon, () => {
      if (loc.job !== job) return;
      Object.assign(loc, { orbit: null, job: null });
      const sameRange = JSON.stringify(localRange()) === drawn.range;
      refresh(sameRange ? ORBIT : SCENE);
    });
    Object.assign(loc, { orbit, job, horizon: view.horizon });
  }
  before?.cancel();
}

function coloring() {
  const u = unit();
  const parameter = memberVariable();
  const factor = PARAMETER[parameter].factor?.(u) ?? 1;
  const [lo, hi] = extentOf(parameter);
  const log = scaleOf(PARAMETER[parameter].log, lo, hi).log;
  const f = log ? Math.log10 : (v) => v * factor;
  return {
    value: (i) => f(slot.branch.value(parameter, i)),
    range: [f(lo), hi > lo ? f(hi) : f(lo) + 1],
    label: log ? PARAMETER[parameter].logarithm : titled(parameter, u, 'bar' in PARAMETER[parameter] ? 'bar' : 'name'),
  };
}

function faintOrbit(i) {
  let orbit = drawn.faint.get(i);
  if (orbit === undefined) {
    if (drawn.faint.size > 600) drawn.faint.clear();
    orbit = slot.branch.orbit(i, FAINT);
    drawn.faint.set(i, orbit);
  }
  return orbit;
}

function selectedOrbit(i) {
  let orbit = drawn.selected.get(i);
  if (orbit === undefined) {
    if (drawn.selected.size > 4 * MOST_SHOWN) drawn.selected.clear();
    orbit = drawn.bold?.member === i ? drawn.bold.orbit : slot.branch.orbit(i, BOLD);
    drawn.selected.set(i, orbit);
  }
  return orbit;
}

function boldOrbit() {
  if (drawn.bold?.member !== slot.member) {
    const orbit = drawn.selected.get(slot.member) ?? slot.branch.orbit(slot.member, BOLD);
    drawn.selected.set(slot.member, orbit);
    drawn.bold = { member: slot.member, orbit };
  }
  return drawn.bold.orbit;
}

let drawnBranch = { key: slot.record.key, faint: drawn.faint, bold: drawn.bold, selected: drawn.selected, extents: drawn.extents };

function switchBranch(to, kept = null) {
  Object.assign(drawnBranch, { faint: drawn.faint, bold: drawn.bold, selected: drawn.selected, extents: drawn.extents });
  drawnBranch = kept?.key === to.key ? kept : { key: to.key, faint: new Map(), bold: null, selected: new Map(), extents: {} };
  Object.assign(drawn, { faint: drawnBranch.faint, bold: drawnBranch.bold, selected: drawnBranch.selected, extents: drawnBranch.extents });
}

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

function offsetArrays() {
  const at = slot.position;
  return { 'family/offset': Float64Array.from(drawn.positions, (p) => p - at) };
}

function familyArrays(length) {
  const members = slot.members;
  drawn.positions = members.length > 0 ? spread(members.length, view.count) : Int32Array.of(0);
  const indices = members.length > 0 ? Array.from(drawn.positions, (p) => members[p]) : [slot.member];
  const arrays = { ...packSet('family', indices.map(faintOrbit), length), 'family/value': Float64Array.from(indices, coloring().value), ...offsetArrays() };
  return arrays;
}

function orbitArrays(length) {
  const orbit = boldOrbit();
  const arrays = { ...packSet('orbit', [orbit], length), 'orbit/value': Float64Array.of(coloring().value(slot.member)) };
  if (view.colormapVariable === LOCAL) {
    const values = alongCached(orbit, LOCAL);
    if (values !== undefined) {
      const time = unit().time;
      arrays['orbit/local'] = values.map((v) => v / time);
    } else {
      const [lo, hi] = localRange();
      arrays['orbit/local'] = new Float64Array(orbit.time.length).fill((lo + hi) / 2);
    }
  }
  return arrays;
}

function selectedArrays(length) {
  if (selectedMembers.length === 0) return {};
  return { ...packSet('selected', selectedMembers.map(selectedOrbit), length), 'selected/value': Float64Array.from(selectedMembers, coloring().value) };
}

function sphere(name, radius) {
  const { rings, ...rest } = catalog.meta.bodies[name];
  return { ...rest, radius, ...(rings ? { rings: { ...rings, inner: rings.inner * radius, outer: rings.outer * radius } } : {}) };
}

function mapArrays() {
  return Object.fromEntries(catalog.textures(slot.record.system).map((texture) => [texture, catalog.maps.get(texture)]));
}

function librationArrays(length) {
  const still = (p) => ({ time: [0, 1], states: [p[0], p[1], p[2] ?? 0, 0, 0, 0, p[0], p[1], p[2] ?? 0, 0, 0, 0] });
  return packSet('points', system().L.map(still), length);
}

function allArrays(arcs) {
  const { length } = unit();
  return Object.assign(orbitArrays(length), selectedArrays(length), mapArrays(), familyArrays(length), librationArrays(length), arcs?.packed.arrays);
}

function camerasAbove(arrays, length) {
  const { mass_ratio: mu, L } = system();
  const xy = [(1 - mu) * length, 0];
  if (slot.record.libr !== null) xy.push(L[slot.record.libr - 1][0] * length, L[slot.record.libr - 1][1] * length);
  for (const name of ['family', 'orbit']) {
    const p = arrays[`${name}/positions`]?.data ?? [];
    for (let k = 0; k < p.length; k += 3) xy.push(p[k], p[k + 1]);
  }
  const area = viewer.shadowRoot?.querySelector('.panel-area')?.getBoundingClientRect();
  const aspect = area && area.height > 0 ? area.width / area.height : 1;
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

function sceneOf(arrays) {
  const { mass_ratio: mu, primary, secondary, L, lunit, radius_primary, radius_secondary } = system();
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
  const local = view.colormapVariable === LOCAL;
  const familyColor = local ? palette.dim : { parameter: 'value', colormap: COLORMAP, range, truncate: palette.truncate };
  const orbitRange = local ? localRange() : null;
  drawn.range = JSON.stringify(orbitRange);
  const kinds = legendKinds();
  drawn.kinds = String(kinds);
  const orbitColor = local ? { color: tycho.localStabilityColor(orbitRange, view.theme) } : {};
  const sets = {
    family: { ...set('family', drawn.positions.length), parameters: { value, offset: { array: 'family/offset' } } },
    orbit: { ...set('orbit', 1), parameters: { value: { ...value, array: 'orbit/value' } } },
  };
  if (local) sets.orbit.channels[LOCAL_CHANNEL] = { array: 'orbit/local', unit: u.dimensional ? 'day⁻¹' : tycho.LOCAL_STABILITY.unit };
  sets.points = { ...set('points', L.length), periodic: true };
  const selected = (arrays['selected/offsets']?.length ?? 1) - 1;
  if (selected > 0) sets.selected = { ...set('selected', selected), parameters: { value: { ...value, array: 'selected/value' } } };
  const tubes = man.drawn?.packed.sets ?? {};
  for (const [id, tube] of Object.entries(tubes)) sets[id] = { frame: 'rotating', ...tube };
  const visible = (part) => ({ visible: { input: `show-${part}` } });
  const layers = (inertial) => [
    {
      kind: 'trajectories',
      ...visible('family'),
      sets: { set: 'family' },
      members: 'all',
      color: familyColor,
      opacity: 0.35,
      width: 1,
      highlight: { input: 'near', width: 1, opacity: 0.75, kernel: { width: 0.07, opacity: 0.75 } },
    },
    ...(inertial ? [] : tycho.manifoldLayers(view.theme, Object.keys(tubes), { toggles: true })),
    ...(selected > 0
      ? [{ kind: 'trajectories', ...visible('member'), sets: { set: 'selected' }, members: 'all', color: familyColor, width: 2, head: { size: 6 } }]
      : []),
    {
      kind: 'trajectories',
      ...visible('member'),
      sets: { set: 'orbit' },
      members: { index: 0 },
      ...orbitColor,
      width: 2.5,
      head: { size: 8 },
    },
    {
      kind: 'trajectories',
      ...visible('member'),
      sets: { set: 'orbit' },
      members: { index: 0 },
      reveal: 'trail',
      trail: { fraction: 0.06 },
      ...orbitColor,
      width: 2,
    },
    { kind: 'body', body: 'primary', ...(inertial ? { trail: { fraction: 1 } } : {}), size: 8, true_size: view.bodies },
    { kind: 'body', body: 'secondary', ...(inertial ? { trail: { fraction: 1 } } : {}), size: 6, true_size: view.bodies },
    { ...tycho.librationLayer('points', palette.dim), ...visible('points') },
    ...L.map((_, k) => ({ kind: 'body', ...visible('points'), body: `L${k + 1}`, size: 4, opacity: 0 })),
    { kind: 'axes' },
    { kind: 'grid' },
  ];
  const reference = { sets: { set: 'orbit' }, member: { index: 0 } };
  const frame = (label, rest) => ({ label, axes: ['$x$', '$y$', '$z$'], unit: u.lengthUnit, ...rest });
  const above = catalog.families.find((f) => f.id === slot.record.family).planar ? camerasAbove(arrays, u.length) : null;
  const panel = (label, frameId, inertial) => ({ label, frame: frameId, camera: above?.[frameId] ?? { kind: '3d' }, reference, layers: layers(inertial) });

  return {
    format: 'tycho-scene',
    version: `${tycho.SCENE_MAJOR}.${tycho.SCENE_MINOR}`,
    requires: above ? ['layers.read_from', 'bodies.radius', 'camera.keyframes_3d'] : ['layers.read_from', 'bodies.radius'],
    frames: {
      rotating: frame('rotating, barycenter'),
      inertial: frame('inertial', { parent: 'rotating', rotation: { axis: 'z', angle: { channel: 'time' } } }),
      'inertial-primary': frame(`inertial, ${primary}`, { parent: 'inertial', origin: { body: 'primary' } }),
      'inertial-secondary': frame(`inertial, ${secondary}`, { parent: 'inertial', origin: { body: 'secondary' } }),
      'secondary-fixed': frame(`${secondary}-fixed`, { parent: 'rotating', origin: [(1 - mu) * u.length, 0, 0], rotation: { axis: 'z', angle: Math.PI } }),
    },
    bodies: {
      primary: {
        label: primary,
        frame: 'rotating',
        position: [-mu * u.length, 0, 0],
        color: bodyColor(primary, view.theme),
        ...sphere(primary, (radius_primary / lunit) * u.length),
      },
      secondary: {
        label: secondary,
        frame: 'secondary-fixed',
        position: [0, 0, 0],
        color: bodyColor(secondary, view.theme),
        ...sphere(secondary, (radius_secondary / lunit) * u.length),
      },
      ...Object.fromEntries(
        L.map((p, k) => [`L${k + 1}`, { label: `L${k + 1}`, frame: 'rotating', position: p.map((v) => v * u.length), color: palette.dim }]),
      ),
    },
    trajectory_sets: sets,
    inputs: {
      near: { kind: 'parameter', parameter: 'offset', default: 0 },
      ...Object.fromEntries(Object.entries(tycho.MANIFOLD_TOGGLES).map(([kind, id]) => [id, { kind: 'toggle', default: kindShown(kind) }])),
      member: { kind: 'parameter', parameter: 'value', default: coloring().value(slot.member) },
      ...Object.fromEntries(Object.keys(LEGEND).map((part) => [`show-${part}`, { kind: 'toggle', default: view.shown[part] && (part === 'points' || currentMember() !== null) }])),
    },
    overlays: tiled
      ? []
      : [
          {
            kind: 'legend',
            at: [0, 1],
            columns: 1,
            align: 'start',
            baseline: 'bottom',
            entries: [
              ...tycho.manifoldLegend(view.theme, kinds),
              local
                ? tycho.localStabilityLegend(view.theme, LEGEND.member, 'show-member')
                : { label: LEGEND.member, line: { width: 2.5 }, toggle: 'show-member' },
              local
                ? { label: LEGEND.family, line: { color: palette.dim, width: 1 }, toggle: 'show-family' }
                : { label: LEGEND.family, colormap: COLORMAP.slice(1, -1), toggle: 'show-family' },
              { label: LEGEND.points, marker: { ...tycho.LIBRATION_POINTS.marker, color: palette.dim }, toggle: 'show-points' },
            ],
          },
        ],
    clock: CLOCK,
    panels: {
      rotating: panel('rotating, barycenter', 'rotating', false),
      'inertial-primary': panel(`inertial, ${primary}`, 'inertial-primary', true),
      'inertial-secondary': panel(`inertial, ${secondary}`, 'inertial-secondary', true),
    },
    initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'rotating' } }, layout: { kind: 'panel', id: 'p1' } },
  };
}

const ARCS = 1;
const ORBIT = 2;
const SCENE = 3;
const FIT = 4;
const stale = { level: FIT, frame: 0, busy: false, waiting: [] };
let viewer = null;
let loaded = false;
let following = false;

function mark(level) {
  remember();
  committed();
  syncManifolds();
  syncLocal();
  refresh(level);
}

function refresh(level) {
  stale.level = Math.max(stale.level, level);
  if (stale.frame === 0) stale.frame = requestAnimationFrame(flush);
}

async function flush() {
  stale.frame = 0;
  if (stale.busy || viewer === null) return;
  stale.busy = true;
  let level = loaded ? stale.level : FIT;
  stale.level = 0;
  try {
    const arcs = tubeArrays();
    if (level > 0 && level < SCENE && (arcs?.key ?? '') !== man.shown) level = SCENE;
    man.drawn = arcs;
    if (level >= SCENE) {
      const arrays = allArrays(arcs);
      await viewer.loadArrays(JSON.stringify(sceneOf(arrays)), arrays, { keepView: level < FIT });
      man.shown = arcs?.key ?? '';
      loaded = true;
    } else if (level >= ORBIT) {
      await viewer.updateArrays(Object.assign(orbitArrays(unit().length), offsetArrays(), arcs?.packed.arrays));
    } else if (level === ARCS && arcs !== null) {
      await viewer.updateArrays(arcs.packed.arrays);
    }
    if (level >= ORBIT) viewer.setInput('member', coloring().value(slot.member));
    for (const [kind, id] of Object.entries(tycho.MANIFOLD_TOGGLES)) viewer.setInput(id, kindShown(kind));
    if (level !== ARCS) say(notice);
  } catch (error) {
    say(error?.rule === 'catalog-fetch' ? '' : error.message);
  }
  if (level !== ARCS) {
    drawChart();
    syncPlay();
    syncClock();
    placeClock();
  }
  stale.busy = false;
  if (stale.level > 0) mark(0);
  else rest();
}

function rest() {
  if (stale.level > 0 || stale.busy || stale.frame !== 0 || loc.job !== null) return;
  for (const done of stale.waiting.splice(0)) done();
}

async function idle() {
  await loading;
  for (let waited = null; waited !== sent;) {
    waited = sent;
    await waited;
  }
  return new Promise((done) => {
    stale.waiting.push(done);
    rest();
  });
}

const ui = {};

function info(text, name) {
  const node = el(
    'button',
    {
      type: 'button',
      class: 'info',
      'data-tip': text,
      'aria-label': `About ${name}`,
    },
    tycho.icon('info'),
  );
  tycho.attachTip(node);
  return node;
}

function say(text) {
  ui.status.textContent = text;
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
  control.disabled = options.length === 0;
  const shown = options.length === 0 ? [['', '–']] : options;
  control.replaceChildren(...shown.map(([id, text, more = {}]) => el('option', { value: String(id), text, selected: String(id) === String(value), ...more })));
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
  const color = select('color', 'Colormap variable', (id) => {
    view.colormapVariable = id;
    syncTable(true);
    mark(SCENE);
  });
  fill(
    color.control,
    [...['jacobi', 'period', 'stability'].map((p) => [p, tycho.plainLabel(PARAMETER[p].name)]), [LOCAL, tycho.LOCAL_STABILITY.label.toLowerCase()]],
    view.colormapVariable,
  );
  const horizonInfo = info(HORIZON.info, 'the horizon');
  horizonInfo.slot = 'info';
  const horizon = el(
    'tycho-slider',
    {
      name: 'horizon',
      stacked: '',
      oninput: () => {
        view.horizon = horizon.value;
        syncLocal();
        refresh(ORBIT);
      },
      onchange: () => mark(ORBIT),
    },
    horizonInfo,
  );
  Object.assign(horizon, { label: 'Horizon, $\\Delta t$', unit: '$T$', min: HORIZON.min, max: HORIZON.max, step: HORIZON.step, decimals: 4 });
  horizon.stops = HORIZON.stops;
  horizon.value = view.horizon;
  const count = select('preview', 'Number of orbits', (n) => {
    view.count = Number(n);
    mark(SCENE);
  });
  fill(
    count.control,
    PREVIEWS.map((n) => [n, String(n)]),
    view.count,
  );
  const bodies = el('input', {
    type: 'checkbox',
    name: 'bodies',
    checked: view.bodies,
    onchange: () => {
      view.bodies = bodies.checked;
      mark(SCENE);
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
    segmented('units', 'Units', units, view.dimensional ? 'km' : 'du', switched),
    color.field,
    count.field,
    (ui.unitValues = el('tycho-units')),
    el(
      'div',
      { class: 'field switch', 'data-field': 'bodies' },
      el('span', { class: 'name' }, el('span', { text: 'Bodies' })),
      el('label', { class: 'check' }, bodies, el('span', { text: 'Show bodies' })),
    ),
    el(
      'section',
      { 'aria-label': tycho.LOCAL_STABILITY.title },
      el('h2', {}, el('span', { text: tycho.LOCAL_STABILITY.title }), info(tycho.LOCAL_STABILITY.info, tycho.LOCAL_STABILITY.label.toLowerCase())),
      horizon,
    ),
  );
  const toggle = el(
    'button',
    {
      type: 'button',
      name: 'settings',
      title: 'Settings',
      'aria-label': 'Settings',
      'aria-expanded': 'false',
      'aria-controls': 'settings',
    },
    tycho.icon('settings'),
  );
  popup(toggle, panel);
  ui.settings = { units: panel.querySelector('#units'), color: color.control, count: count.control, bodies, horizon };
  return el('header', { id: 'title' }, el('h1', { text: document.title }), el('tycho-history-buttons'), buildMenu(), toggle, panel);
}

function download(blob, name) {
  const link = el('a', { href: URL.createObjectURL(blob), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function buildMenu() {
  ui.sends = [...document.querySelectorAll('header.observer [data-send]')].flatMap((entry) =>
    (entry.dataset.roles?.split(' ') ?? [null]).map((role) => {
      const href = new URL(entry.querySelector('a').href);
      if (role !== null) href.searchParams.set('role', role);
      const label = role === null ? entry.dataset.send : `${entry.dataset.send}, ${role}`;
      return { id: href.href, label, href: href.href, link: null, ready: false };
    }),
  );
  const menu = document.createElement('tycho-object-menu');
  menu.id = 'object-menu';
  menu.offers = ['save', 'copy-image', 'contribute'];
  menu.saves = [
    { id: 'member', label: 'Member .tyo' },
    { id: 'family', label: 'Family .tyo' },
  ];
  menu.addEventListener('tycho-object-save', (event) => {
    if (event.detail.id !== 'family') return;
    event.preventDefault();
    tycho.get(slot.record.key, { catalog: catalog.release.catalog, release: catalog.release.name }).then(
      (family) => download(tycho.write([family]), `${tycho.identifier(family)}.tyo`),
      (error) => say(`The family could not be saved: ${error.message}.`),
    );
  });
  menu.addEventListener('tycho-object-send', (event) => {
    if (event.detail.id === 'object') {
      if (event.detail.newTab) window.open(ui.objectLink, '_blank', 'noopener');
      else tycho.session.navigate(new URL(ui.objectLink, document.baseURI).href);
      return;
    }
    sendTo(ui.sends, event.detail);
  });
  menu.addEventListener('tycho-object-copy-image', async () => {
    try {
      await idle();
      await viewer.copyImage({ trim: true });
      say('The image is copied.');
    } catch (error) {
      say(error?.rule === 'clipboard' ? `${error.message.replace(/^\[clipboard\] /, '')}.` : 'The image could not be copied.');
    }
  });
  menu.addEventListener('tycho-object-contribute', async (event) => {
    const tab = window.open('about:blank', '_blank');
    try {
      await idle();
      const made = await tycho.contribute([event.detail.object], viewer);
      for (const file of made.files) download(file, file.name);
      if (tab) tab.location.href = made.link;
      else window.open(made.link, '_blank');
    } catch (error) {
      tab?.close();
      say(`The contribution could not be prepared: ${error.message}.`);
    }
  });
  ui.menu = menu;
  return menu;
}

function sendTo(sends, { id, newTab, object }) {
  const tool = sends.find((s) => s.id === id);
  if (!tool?.ready) return;
  const sameOrigin = new URL(tool.href).origin === location.origin;
  if (tool.link !== null && (newTab || !sameOrigin)) window.open(tool.link, '_blank', 'noopener');
  else if (sameOrigin)
    void tycho.session.send(tool.href, [object]).then((kept) => {
      if (!kept && tool.link !== null) tycho.session.navigate(new URL(tool.link, document.baseURI).href);
    });
}

let sends = 0;
let sent = Promise.resolve();

function syncSend() {
  const ticket = ++sends;
  const planar = catalog.families.find((f) => f.id === slot.record.family).planar;
  const object = catalog.object(slot.record.key, slot.member);
  ui.objectLink = `../o/#${catalog.address(slot.record.key, slot.member)}`;
  ui.menu.object = object;
  for (const s of ui.sends) Object.assign(s, { link: null, ready: false });
  const targets = () => [...ui.sends.map(({ id, label, ready }) => ({ id, label, disabled: !ready })), { id: 'object', label: 'Single object' }];
  ui.menu.targets = targets();
  const fragment = planar && ui.sends.length > 0 ? tycho.encodeLink([object]) : Promise.resolve(null);
  sent = fragment.then((encoded) => {
    if (ticket !== sends) return;
    for (const s of ui.sends) {
      const link = s.href + (encoded ?? '');
      s.ready = encoded !== null;
      s.link = s.ready && link.length <= LINK_LIMIT ? link : null;
    }
    ui.menu.targets = targets();
  });
}

let openPopup = null;

function popup(toggle, panel, onopen) {
  const opened = (open) => {
    if (open && openPopup !== null && openPopup !== opened) openPopup(false);
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) openPopup = opened;
    else if (openPopup === opened) openPopup = null;
    if (open) onopen?.();
  };
  toggle.addEventListener('click', () => opened(panel.hidden));
  document.addEventListener('pointerdown', (event) => panel.hidden || panel.contains(event.target) || toggle.contains(event.target) || opened(false));
  document.addEventListener('keydown', (event) => event.key === 'Escape' && !panel.hidden && (opened(false), toggle.focus()));
  return opened;
}

const BINS = 40;
const FILTER_CHARS = 9;

function buildFilters() {
  ui.filters = {};
  const rows = ['period', 'jacobi', 'stability'].map((parameter) => {
    const bars = Array.from({ length: BINS }, () => el('i'));
    const slider = el(
      'tycho-slider',
      { range: '', name: parameter, oninput: (event) => ranged(parameter, event.detail) },
      el('div', { class: 'bins', slot: 'above', 'aria-hidden': 'true' }, bars),
    );
    slider.chars = FILTER_CHARS;
    ui.filters[parameter] = { slider, bars };
    return slider;
  });
  ui.count = el('span', { class: 'count' });
  const clear = el('button', { type: 'button', name: 'clear', text: 'Clear', onclick: () => filtered({}) });
  const ranges = el('div', { id: 'ranges' }, rows);
  const shown = (open) => (ui.count.style.visibility = clear.style.visibility = open ? '' : 'hidden');
  const head = el('header', {}, el('h2', {}, disclosure('filters', 'Filters', ranges, shown)), ui.count, clear);
  shown(false);
  return el('section', { id: 'filters', 'aria-label': 'Filters' }, head, ranges);
}

const man = {
  opened: false,
  key: '',
  job: null,
  period: 1,
  planar: false,
  parent: null,
  arcs: [],
  picked: null,
  drawn: null,
  shown: '',
  down: null,
  sends: [],
};

function buildManifolds() {
  const m = el('tycho-manifolds', { id: 'manifolds' });
  ui.manifolds = m;
  const kept = view.manifolds;
  m.periods = Math.max(m.periods, kept.duration);
  m.value = { ...m.value, ...kept, branches: { ...m.value.branches, ...kept.branches }, open: kept.open === true };
  m.sources = tycho.manifoldSources(system().mass_ratio);
  view.manifolds = m.value;
  man.sends = [
    ...ui.sends.map((s) => ({ ...s, planar: true, link: null, ready: false })),
    { id: 'object', label: 'Single object', href: new URL('../o/', document.baseURI).href, planar: false, link: null, ready: false },
  ];
  m.addEventListener('input', (event) => {
    if (event.detail.key !== 'duration') return;
    view.manifolds.duration = event.detail.value.duration;
    syncPick();
    refresh(ARCS);
  });
  m.addEventListener('change', (event) => {
    view.manifolds = event.detail.value;
    syncManifolds();
    syncPick();
    refresh(ARCS);
    remember();
    committed();
  });
  m.addEventListener('tycho-object-send', (event) => sendTo(man.sends, event.detail));
  return m;
}

function syncManifolds() {
  const m = ui.manifolds;
  if (m === undefined) return;
  const sources = tycho.manifoldSources(system().mass_ratio);
  if (JSON.stringify(sources) !== JSON.stringify(m.sources)) {
    m.sources = sources;
    view.manifolds.source = m.value.source;
  }
  const { length, lengthUnit, velocity, velocityUnit, time, timeUnit } = unit();
  const units = { length, lengthUnit, velocity, velocityUnit, time, timeUnit, formats: ABOUT.manifolds[lengthUnit] };
  if (JSON.stringify(units) !== JSON.stringify(m.units)) m.units = units;
  const v = view.manifolds;
  const point = v.source.startsWith('L') ? Number(v.source.slice(1)) : null;
  const member = point === null ? currentMember() : null;
  man.opened ||= v.open;
  const key = man.opened ? JSON.stringify([slot.record.system, point ?? `${slot.record.key}/${member}`, v.count, v.offset]) : '';
  if (key === man.key) return;
  man.key = key;
  man.job?.cancel();
  man.job = null;
  const stub = (arc) => ({ ...arc, time: Float64Array.of(0, 1e-9), states: Float64Array.of(...arc.state, ...arc.state), stop: null });
  man.arcs = key === '' ? [] : man.arcs.map(stub);
  man.picked = null;
  syncPick();
  m.status = null;
  if (key === '') return;
  const s = system();
  const radii = [s.radius_primary / s.lunit, s.radius_secondary / s.lunit];
  const options = { count: v.count, offset: v.offset, radii, periods: tycho.manifoldPeriods };
  if (point !== null) {
    man.parent = tycho.identifier({ kind: 'equilibrium-point', recipe: { model: 'cr3bp/1', mass_ratio: s.mass_ratio, point }, system: { ...s.system } });
    man.planar = true;
    man.job = new tycho.ManifoldComputation({ massRatio: s.mass_ratio, point }, options, showArcs);
    showArcs(man.job);
  } else if (member === null) {
    m.kind = 'none';
    m.status = tycho.MANIFOLD_STATUS.empty;
    man.arcs = [];
  } else {
    const { state, period } = slot.branch.member(member);
    man.parent = catalog.address(slot.record.key, member);
    man.planar = catalog.families.find((f) => f.id === slot.record.family).planar;
    man.job = new tycho.ManifoldComputation({ orbit: { state, period, mass_ratio: s.mass_ratio } }, options, showArcs);
    man.period = m.period = period;
    m.status = man.job.status;
  }
}

function showArcs(job) {
  if (job !== man.job) return;
  const m = ui.manifolds;
  m.kind = job.kind;
  m.status = job.status;
  man.period = m.period = job.period;
  man.arcs = job.arcs;
  if (job.arcs.length > 0) {
    m.periods = job.periods;
    view.manifolds.duration = Math.min(job.periods, view.manifolds.duration);
  }
  refresh(ARCS);
}

function kindShown(kind) {
  return tycho.manifoldKindShown(view.manifolds.branches, kind, ui.manifolds?.kind);
}

function shownKind(kind, shown) {
  view.manifolds.branches = tycho.manifoldKindBranches(view.manifolds.branches, kind, shown);
  ui.manifolds.value = view.manifolds;
  syncPick();
  refresh(ARCS);
  remember();
  committed();
}

function manifoldsOnScreen() {
  const panels = Object.values(viewer.state?.panels ?? {});
  return panels.length === 0 || panels.some(({ panel }) => panel === 'rotating');
}

function legendKinds() {
  if (man.drawn === null || !(view.manifolds.duration > 0) || !manifoldsOnScreen()) return [];
  const kinds = new Set(man.arcs.map((arc) => (arc.branch[1] === 's' ? 'stable' : 'unstable')));
  if (man.drawn.packed.sets['manifold-arc'] !== undefined) kinds.add('picked');
  return [...kinds];
}

function chosenArcs() {
  return tycho.chosenManifoldArcs(man.arcs, view.manifolds.branches, ui.manifolds.kind);
}

function tubeArrays() {
  if (!man.opened || man.arcs.length === 0) return null;
  const chosen = chosenArcs();
  const at = chosen.indexOf(man.picked);
  const arcs = chosen.map((i) => man.arcs[i]);
  const packed = tycho.manifoldArrays(arcs, view.manifolds.duration * man.period, at < 0 ? null : at, { length: unit().length });
  return { packed, chosen, key: JSON.stringify(Object.entries(packed.sets).map(([id, s]) => [id, s.trajectories])) };
}

function pickedArc(event) {
  if (!event.composedPath()[0]?.classList?.contains('pbody')) return;
  const drawnArcs = man.drawn;
  const [x, y] = man.down ?? [NaN, NaN];
  if (drawnArcs === null || !(Math.hypot(event.clientX - x, event.clientY - y) <= MANIFOLD.moved)) return;
  const hit = viewer.trajectoryAt(event.clientX, event.clientY, MANIFOLD.sets);
  if (hit === null) return;
  const index = drawnArcs.chosen[drawnArcs.packed.members[hit.set]?.[hit.member]];
  if (man.arcs[index]?.stop == null) return;
  man.picked = index;
  syncPick();
  refresh(ARCS);
}

function syncPick() {
  const m = ui.manifolds;
  const s = system();
  const arc = chosenArcs().includes(man.picked) ? man.arcs[man.picked] : null;
  const selected = arc && tycho.selectedManifoldArc(arc, s.mass_ratio, view.manifolds.duration * man.period);
  if (selected === null) man.picked = null;
  m.arc = selected?.pick ?? null;
  const source = selected && { name: 'manifold arc', parent: man.parent, branch: arc.branch, phase: arc.phase };
  syncArcSend(selected && { kind: 'trajectory', recipe: selected.recipe, source, system: { ...s.system } });
}

let arcSends = 0;

function syncArcSend(object) {
  const ticket = ++arcSends;
  const m = ui.manifolds;
  for (const s of man.sends) Object.assign(s, { link: null, ready: false });
  const targets = () => man.sends.map(({ id, label, ready }) => ({ id, label, disabled: !ready }));
  m.object = object;
  m.targets = targets();
  if (object === null) return;
  void tycho.encodeLink([object]).then((encoded) => {
    if (ticket !== arcSends) return;
    for (const s of man.sends) {
      const link = s.href + encoded;
      s.ready = man.planar || !s.planar;
      s.link = s.ready && link.length <= LINK_LIMIT ? link : null;
    }
    m.targets = targets();
  });
}

function buildDivider() {
  ui.divider = el('tycho-divider', { grip: '', 'aria-label': 'Width of the columns', side: 'after', property: '--side', min: SIDE.min, default: SIDE.default });
  return ui.divider;
}

function buildPlotDivider() {
  ui.plotDivider = el('tycho-divider', {
    id: 'above-chart',
    grip: '',
    orientation: 'horizontal',
    'aria-label': 'Height of the plot',
    side: 'after',
    property: '--plot',
    default: 'auto',
  });
  return ui.plotDivider;
}

function fitDividers() {
  const first = document.querySelector('#first');
  const height = (selector) => first.querySelector(selector).offsetHeight;
  ui.divider.max = Math.max(SIDE.min, first.clientWidth - SIDE.stage);
  const room = narrow.matches
    ? height('#stage') + height('#chart') - PLOT.stage
    : first.clientHeight - height('#choose') + height('#sections') - height('#member') - PLOT.sections;
  const [chart, box] = ['#chart', '.chart-box'].map((selector) => first.querySelector(selector).getBoundingClientRect().height);
  ui.plotDivider.min = Math.ceil(chart - box + PLOT.box);
  ui.plotDivider.max = Math.max(ui.plotDivider.min, room);
}

function buildClock() {
  ui.scrub = Object.assign(el('tycho-clock'), { label: 'Time', max: CLOCK.frame_count - 1 });
  viewer.setClock(ui.scrub);
  ui.scrub.addEventListener('input', () => {
    viewer.seek((ui.scrub.value / CLOCK.frame_count) * CLOCK.seconds);
    syncClock();
  });
  ui.scrub.addEventListener('tycho-play', (event) => {
    if (event.detail.playing) viewer.play();
    else viewer.pause();
    syncPlay();
  });
  ui.time = el('span', { class: 'time', 'data-widest': clockText(0, 'days') });
  ui.use =
    request === null
      ? null
      : el('button', {
          type: 'button',
          name: 'use',
          class: 'main',
          slot: 'action',
          text: `Use as ${request.role}`,
          onclick: () => {
            const { system, family, libr, branch } = slot.record;
            const ref = { system, family, point: libr, branch, member: slot.member };
            tycho.returnPick(catalog.object(slot.record.key, slot.member), request, ref).catch((error) => say(error.message));
          },
        });
  ui.clock = el('div', { id: 'clock' }, ui.scrub, ui.time);
  if (ui.use) viewer.append(ui.use);
  return ui.clock;
}

function syncPlay() {
  if (ui.scrub) ui.scrub.playing = viewer?.playing === true;
  if (viewer?.playing) follow();
}

function follow() {
  if (following) return;
  following = true;
  const tick = () => {
    syncClock();
    if (viewer?.playing) requestAnimationFrame(tick);
    else {
      following = false;
      syncPlay();
    }
  };
  requestAnimationFrame(tick);
}

function clockText(time, timeUnit) {
  return `t = ${tycho.formatFixed(time, ABOUT.clock[timeUnit])} ${timeUnit}`;
}

function syncClock() {
  if (!loaded) return;
  const q = viewer.time / CLOCK.seconds;
  ui.scrub.value = Math.round(q * CLOCK.frame_count);
  ui.panel.clock = q;
  const { time } = boldOrbit();
  const u = unit();
  const text = clockText((time[0] + q * (time[time.length - 1] - time[0])) * u.time, u.timeUnit);
  if (ui.time.textContent !== text) ui.time.textContent = text;
}

function placeClock() {
  const stage = ui.clock.parentElement;
  stage.classList.remove('narrow');
  ui.clock.style.bottom = '';
  const box = viewer.getBoundingClientRect();
  const middle = box.left + box.width / 2;
  const { top, height } = ui.clock.getBoundingClientRect();
  const parts = [...(viewer.shadowRoot?.querySelector('footer')?.children ?? []), ui.use]
    .filter((e) => e && e.getClientRects().length > 0)
    .map((e) => e.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.bottom > top);
  const before = parts.filter((r) => (r.left + r.right) / 2 < middle).map((r) => r.right - box.left + 10);
  const after = parts.filter((r) => (r.left + r.right) / 2 >= middle).map((r) => box.right - r.left + 12);
  const left = Math.round(Math.max(CLOCK_INSET, ...before));
  const right = Math.round(Math.max(CLOCK_INSET, ...after));
  ui.clock.style.left = before.length > 0 ? `${left}px` : '';
  ui.clock.style.right = after.length > 0 ? `${right}px` : '';
  const tallest = parts.reduce((a, r) => (a === null || r.height > a.height ? r : a), null);
  if (tallest !== null) ui.clock.style.bottom = `${stage.getBoundingClientRect().bottom - (tallest.top + tallest.bottom) / 2 - height / 2}px`;
  stage.classList.toggle('narrow', phone.matches || parts.length === 0 || box.width - left - right < PLAY_AND_SCRUBBER + ui.time.offsetWidth);
}

function buildMember() {
  ui.member = el('tycho-member-strip', { name: 'member' });
  ui.member.addEventListener('input', (event) => picked(slot.members[event.detail.index]));
  ui.readouts = el('tycho-readouts', { columns: '2' });
  return el('section', { id: 'member', 'aria-label': 'Member' }, ui.member, ui.readouts);
}

function readoutItems(u) {
  return [
    { key: 'jacobi', label: PARAMETER.jacobi.name, format: ABOUT.jacobi, info: TIP.jacobi },
    { key: 'period', label: PARAMETER.period.name, unit: u.timeUnit, units: ['TU', 'days'], format: ABOUT.memberPeriod[u.timeUnit] },
    { key: 'stability', label: PARAMETER.stability.name, format: ABOUT.stability, info: tycho.STABILITY_INDEX.info },
    { key: 'source', label: 'source', chars: 6, info: TIP.source },
  ];
}

let moving = 0;
const barDrag = { jump: false, came: 0, by: 0 };
let loading = Promise.resolve();

async function moved(asked) {
  const ticket = ++moving;
  const wish = permitted({ ...slot.record, ...asked });
  const key = catalog.find(wish).key;
  if (!catalog.ready(key)) {
    say('Loading the branch…');
    const load = catalog.load(key);
    loading = load.catch(() => {});
    try {
      await load;
    } catch (error) {
      if (ticket === moving) say(error?.rule === 'catalog-fetch' ? '' : error.message);
      return syncChoice();
    }
    if (ticket !== moving) return;
    say('');
  }
  const before = slot.record;
  slot.choose(wish);
  if (slot.record !== before) {
    switchBranch(slot.record);
    selectedMembers = [];
    Object.assign(view.window, { x: [0, 1], y: [0, 1] });
  }
  syncChoice();
  syncTable(true);
  syncAbout();
  mark(FIT);
}

function filterScale(parameter) {
  const [lo, hi] = extentOf(parameter);
  return { ...scaleOf(PARAMETER[parameter].log, lo, hi), factor: PARAMETER[parameter].factor?.(unit()) ?? 1 };
}

function ranged(parameter, { low, value }) {
  const { slider } = ui.filters[parameter];
  const { factor } = filterScale(parameter);
  filtered({ ...slot.ranges, [parameter]: [low > slider.min ? low / factor : undefined, value < slider.max ? value / factor : undefined] });
}

function filtered(ranges) {
  slot.filter(ranges);
  selectedMembers = selectedMembers.filter((i) => i !== slot.member && slot.members.includes(i));
  syncFilters();
  syncMember();
  syncTable(true);
  mark(SCENE);
}

function pickedOnBar(event) {
  const kind = Object.keys(tycho.MANIFOLD_TOGGLES).find((k) => tycho.MANIFOLD_TOGGLES[k] === event.detail.id);
  if (kind !== undefined) return shownKind(kind, event.detail.value === true);
  const part = event.detail.id.startsWith('show-') ? event.detail.id.slice(5) : null;
  if (part !== null && part !== 'points' && currentMember() === null) {
    if (event.detail.value === true) viewer.setInput(event.detail.id, false);
    return;
  }
  if (part !== null && part in view.shown) {
    view.shown[part] = event.detail.value === true;
    return committed();
  }
  if (event.detail.id !== 'member') return;
  const { value } = coloring();
  const at = (i) => value(slot.members[i]);
  const from = Math.max(0, slot.members.indexOf(slot.member));
  const stops = () => [...new Set(Array.from(slot.members, (m) => value(m)).filter(Number.isFinite))].sort((a, b) => a - b);
  const k =
    barDrag.by === 0
      ? tycho.followValue(at, slot.members.length, from, event.detail.value, barDrag)
      : tycho.followValue(at, slot.members.length, from, tycho.stepStop(stops(), at(from), barDrag.by) ?? at(from), { jump: true, step: true });
  Object.assign(barDrag, { jump: false, by: 0 });
  viewer.setInput('member', at(k));
  picked(slot.members[k]);
}

function picked(i, others = []) {
  if (i === undefined) return;
  const before = selectedMembers.join();
  slot.pick(i);
  const kept = [...new Set(others)].filter((m) => m !== slot.member && slot.members.includes(m));
  selectedMembers = kept.slice(-(MOST_SHOWN - 1));
  notice = kept.length > selectedMembers.length ? `max ${MOST_SHOWN} members` : '';
  syncMember();
  syncTable(false);
  const sameRange = view.colormapVariable !== LOCAL || JSON.stringify(localRange()) === drawn.range;
  mark(selectedMembers.join() === before && sameRange ? ORBIT : SCENE);
}

function toggled(i) {
  if (i === slot.member) return void (selectedMembers.length > 0 && picked(selectedMembers.at(-1), selectedMembers.slice(0, -1)));
  if (selectedMembers.includes(i)) picked(slot.member, selectedMembers.filter((m) => m !== i));
  else picked(i, [...selectedMembers, slot.member]);
}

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
    families.map((f) => (planarOnly && !f.planar ? [f.id, `🔒 ${f.name}`, { disabled: true, title: PLANAR_ONLY }] : [f.id, f.name])),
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
    const { lo, hi, log, to, factor } = filterScale(parameter);
    Object.assign(f.slider, { label: titled(parameter, u, 'long'), scale: log ? 'log' : 'linear', min: lo * factor, max: hi * factor, disabled: !(hi > lo) });
    const counts = new Array(BINS).fill(0);
    for (let i = 0; i < slot.branch.count; i++) counts[Math.min(BINS - 1, Math.floor(to(slot.branch.value(parameter, i)) * BINS))]++;
    const most = Math.max(...counts);
    f.bars.forEach((bar, k) => (bar.style.height = counts[k] === 0 ? '0' : `${Math.max(8, 100 * Math.sqrt(counts[k] / most))}%`));
  }
  syncFilters();
  syncMember();
}

function syncFilters() {
  for (const [parameter, f] of Object.entries(ui.filters)) {
    const { lo, hi, to, factor } = filterScale(parameter);
    const [low, high] = (slot.ranges[parameter] ?? []).map((v) => (typeof v === 'number' ? Math.min(Math.max(v, lo), hi) : undefined));
    f.slider.values = [(low ?? lo) * factor, (high ?? hi) * factor];
    const [from, until] = [low === undefined ? 0 : to(low), high === undefined ? 1 : to(high)];
    f.bars.forEach((bar, k) => bar.classList.toggle('in', (k + 1) / BINS > from && k / BINS < until));
  }
}

function currentMember() {
  return slot.members.length > 0 ? slot.member : null;
}

function syncMember() {
  const u = unit();
  const m = currentMember() === null ? { jacobi: NaN, period: NaN, stability: NaN, source: '' } : slot.branch.member(slot.member);
  const n = slot.members.length;
  ui.member.count = n;
  ui.member.value = slot.position;
  ui.member.disabled = n < 2;
  ui.count.textContent = `${n}/${slot.branch.count} in range`;
  if (ui.readouts.items[1]?.unit !== u.timeUnit) ui.readouts.items = readoutItems(u);
  ui.readouts.set('jacobi', m.jacobi);
  ui.readouts.set('period', m.period * u.time);
  ui.readouts.set('stability', m.stability);
  ui.readouts.set('source', m.source);
  syncSend();
}

function buildChart() {
  const section = el('section', { id: 'chart', 'aria-label': 'Parameters' });
  const onaxes = () => {
    drawChart();
    committed();
  };
  const onclock = (q) => {
    viewer.seek(q * CLOCK.seconds);
    syncPlay();
    syncClock();
  };
  const horizons = Array.from({ length: Math.round((HORIZON.max - HORIZON.min) / HORIZON.step) + 1 }, (_, k) => HORIZON.min + k * HORIZON.step);
  const panel = new ParameterPanel(section, { ...view.chart, horizons, onpick: (i, how) => (how?.toggle ? toggled(i) : picked(i)), onaxes, onclock });
  Object.assign(ui, { panel, chart: panel.canvas, chartBox: panel.box, marks: panel.marks, home: panel.home, plot: panel.plot, hits: panel.hits });
  const kept = view.window;
  view.chart = panel.axes;
  view.window = panel.window;
  if (keptRecord && ['x', 'y'].every((key) => Array.isArray(kept[key]) && kept[key].length === 2 && kept[key].every(Number.isFinite))) {
    Object.assign(view.window, { x: [...kept.x], y: [...kept.y] });
  }
  drawChart();
  return section;
}

function columnsOf(branch) {
  let columns = drawn.columns.get(branch);
  if (columns === undefined) {
    columns = Object.fromEntries([...PARAMETERS, ...STATE].map((p) => [p, Float64Array.from({ length: branch.count }, (_, i) => branch.value(p, i))]));
    drawn.columns.set(branch, columns);
  }
  return columns;
}

function drawChart() {
  remember();
  const u = unit();
  const branch = slot.branch;
  const bifurcations = branch.bifurcations.filter((b) => b.type in BIFURCATION && !ui.panel.hidden.has(b.type));
  const into = new Set(bifurcations.flatMap((b) => b.into));
  const same = ({ mirror_of, negated }) => into.has(mirror_of) && !negated.includes(view.chart.x) && !negated.includes(view.chart.y);
  ui.ghosts = [...into].filter((key) => !same(catalog.records.get(key)));
  ui.panel.draw({
    parameters: axisParameters(u),
    members: columnsOf(branch),
    extents: Object.fromEntries([...PARAMETERS, ...STATE].map((id) => [id, extentOf(id)])),
    shown: slot.members,
    pieces: branch.pieces,
    ghosts: ui.ghosts.map((key) => ({ members: columnsOf(catalog.branch(key)), pieces: catalog.branch(key).pieces })),
    color: { parameter: memberVariable(), colormap: COLORMAP, truncate: PALETTE[view.theme].truncate },
    marks: bifurcations.map((b) => ({ type: b.type, at: b.at, into: b.into.map((key) => nameOf(catalog.records.get(key), ' ')) })),
    current: currentMember() ?? -1,
    selected: selectedMembers,
    orbit: (i) => (i === slot.member ? boldOrbit() : selectedOrbit(i)),
    massRatio: system().mass_ratio,
    horizon: view.horizon,
    local: view.colormapVariable === LOCAL && currentMember() !== null ? localColors() : undefined,
  });
}

function localColors() {
  const values = localValues();
  return values === undefined ? undefined : { values, ...tycho.localStabilityColor(tycho.localStabilityRange(values), view.theme) };
}

function integersOf(id, u) {
  const factor = PARAMETER[id].factor?.(u) ?? 1;
  let most = 0;
  for (const i of slot.members) most = Math.max(most, Math.abs(slot.branch.value(id, i) * factor));
  return Math.max(1, String(Math.floor(most)).length);
}

function tableColumns(u) {
  const numbers = (id, decimals) => ({ key: id, label: titled(id, u), format: { decimals, integers: integersOf(id, u), signed: true } });
  return [
    { key: 'member', label: 'member', chars: String(Math.max(1, slot.members.length)).length },
    ...STATE.map((id) => ({ ...numbers(id, 9), group: id.startsWith('v') ? 'velocity' : 'position' })),
    numbers('jacobi', 8),
    numbers('period', 7),
    { key: 'stability', label: titled('stability', u), format: { digits: 5 } },
    { key: 'source', label: 'source', chars: 5 },
  ];
}

function buildTable() {
  ui.table = el('tycho-table', { dock: 'bottom', multiple: '' });
  ui.table.addEventListener('tycho-select', (event) => {
    const ids = event.detail.ids.map(Number);
    picked(ids.at(-1), ids.slice(0, -1));
  });
  return ui.table;
}

function syncTable(rebuild) {
  if (rebuild) {
    const u = unit();
    const branch = slot.branch;
    const { value, range } = coloring();
    const { truncate } = PALETTE[view.theme];
    const span = range[1] - range[0] || 1;
    const columns = tableColumns(u);
    if (JSON.stringify(columns) !== JSON.stringify(ui.table.columns)) ui.table.columns = columns;
    ui.table.caption = `${slot.members.length} members`;
    const digits = String(Math.max(1, slot.members.length)).length;
    const at = (i) => truncate[0] + Math.min(Math.max((value(i) - range[0]) / span, 0), 1) * (truncate[1] - truncate[0]);
    const hex = (i) => hexOf(tycho.colormap(COLORMAP, at(i)));
    ui.member.colormap = slot.members.length > 1 ? { name: Array.from(slot.members, hex) } : null;
    ui.table.rows = Array.from(slot.members, (i, k) => {
      const m = branch.member(i);
      return {
        id: String(i),
        color: tycho.colormapCss(COLORMAP, at(i)),
        values: {
          member: String(k + 1).padStart(digits, '0'),
          ...Object.fromEntries(STATE.map((id, j) => [id, m.state[j] * PARAMETER[id].factor(u)])),
          jacobi: m.jacobi,
          period: m.period * u.time,
          stability: m.stability,
          source: m.source,
        },
      };
    });
  }
  ui.table.selection = currentMember() === null ? [] : [...selectedMembers, slot.member].map(String);
}

function buildAbout() {
  const meta = catalog.meta;
  const added = [...catalog.records.values()].some((r) => r.added > 0);
  const thinning = `The members are those of release ${catalog.release.name} of the catalog of TyCHO, in which the members that do not close are left out.`;
  ui.systemName = el('h2');
  ui.aboutSystem = el('tycho-readouts', { stack: '' });
  ui.familyName = el('h2');
  ui.aboutFamily = el('tycho-readouts', { stack: '' });
  const details = el(
    'div',
    { id: 'details' },
    el('section', { 'aria-label': 'System' }, ui.systemName, ui.aboutSystem),
    el('section', { 'aria-label': 'Family' }, ui.familyName, ui.aboutFamily),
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
      el(
        'p',
        {},
        'The maps of the bodies are made from works of NASA, JPL, the USGS, and the PDS, credited in the ',
        el('a', { href: MAP_CREDITS, rel: 'noopener', text: 'third-party notices of TyCHO' }),
        '.',
      ),
      el('p', { text: 'NASA, Caltech, and JPL do not endorse this page.' }),
    ),
  );
  return el('footer', { id: 'about' }, el('header', {}, el('h2', {}, disclosure('about', 'Detailed information', details))), details);
}

const digitsOf = (values) => Math.max(1, ...values.filter(Number.isFinite).map((v) => String(Math.floor(Math.abs(v))).length));

const ABOUT = (() => {
  const systems = catalog.systems;
  const records = [...catalog.records.values()];
  const days = (s) => s.tunit / 86400;
  const sized = (integers, digits) => ({ decimals: Math.max(0, digits - integers), integers });
  const lkm = digitsOf(systems.flatMap((s) => s.L.flat().map((v) => v * s.lunit)));
  const range = (parameter, scale) =>
    digitsOf(records.flatMap((r) => (r.limits?.[parameter] ?? []).flatMap((v) => scale(catalog.system(r.system)).map((f) => v * f))));
  const ends = records.flatMap((r) => r.ends.map((e) => (e === null ? '' : endText(e))));
  const mirrors = records.map((r) => catalog.records.get(r.mirror_of)).filter(Boolean).map((m) => nameOf(m));
  const periodTu = range('period', () => [1]);
  const periodDays = range('period', (s) => [days(s)]);
  const durationTu = range('period', () => [tycho.MANIFOLD_PERIODS[1]]);
  const durationDays = range('period', (s) => [tycho.MANIFOLD_PERIODS[1] * days(s)]);
  const phase = Math.max(periodTu, periodDays) + 3;
  const duration = Math.max(durationTu, durationDays) + 3;
  const reach = (s) => tycho.MANIFOLD_ESCAPE ** 2 + (2 * (1 - s.mass_ratio) * s.lunit) / s.radius_primary + (2 * s.mass_ratio * s.lunit) / s.radius_secondary;
  const fastest = systems.map((s) => Math.sqrt(reach(s)));
  return {
    du: sized(digitsOf(systems.map((s) => s.lunit)), 10),
    tus: sized(digitsOf(systems.map((s) => s.tunit)), 10),
    tud: sized(digitsOf(systems.map(days)), 8),
    radius: sized(digitsOf(systems.flatMap((s) => [s.radius_primary, s.radius_secondary])), 7),
    point: { du: { decimals: 9, signed: true }, km: { ...sized(lkm, 10), signed: true } },
    count: { decimals: 0, integers: digitsOf(records.flatMap((r) => [r.released, r.count, r.jpl ?? 0, r.added ?? 0])) },
    period: { decimals: 6, integers: range('period', (s) => [1, days(s)]) },
    clock: { TU: { decimals: 4, integers: periodTu }, days: { decimals: 4, integers: periodDays } },
    memberPeriod: { TU: sized(periodTu, 13), days: sized(periodDays, 13) },
    jacobi: { decimals: 8, integers: range('jacobi', () => [1]), signed: true },
    stability: { digits: 5 },
    mirror: Math.max(1, ...mirrors.map((m) => m.length)),
    end: Math.max(1, ...ends.map((e) => e.length)),
    manifolds: {
      DU: {
        phase: sized(periodTu, phase),
        duration: sized(durationTu, duration),
        velocity: { decimals: 6, integers: digitsOf(fastest), signed: true },
      },
      km: {
        phase: sized(periodDays, phase),
        duration: sized(durationDays, duration),
        length: { decimals: 1, integers: digitsOf(systems.map((s) => tycho.MANIFOLD_ESCAPE * s.lunit)), signed: true },
        velocity: { decimals: 5, integers: digitsOf(systems.map((s, i) => (fastest[i] * s.lunit) / s.tunit)), signed: true },
      },
    },
  };
})();

function endText(given) {
  return String(given.reason ?? '').replace(/^natural: /, '');
}

function syncAbout() {
  const s = system();
  const u = unit();
  const point = ABOUT.point[u.dimensional ? 'km' : 'du'];
  const pointChars = 2 * tycho.fixedChars(point) + 2;
  ui.systemName.textContent = s.name;
  ui.unitValues.values = { length: s.lunit, time: s.tunit };
  ui.aboutSystem.items = [
    { key: 'mu', label: '$\\mu$', format: { decimals: 10 } },
    { key: 'du', label: 'DU', unit: 'km', format: ABOUT.du },
    { key: 'tu-s', label: 'TU', unit: 's', format: ABOUT.tus },
    { key: 'tu-d', label: 'TU', unit: 'days', format: ABOUT.tud },
    { key: 'r1', label: `${s.primary} radius`, unit: 'km', format: ABOUT.radius },
    { key: 'r2', label: `${s.secondary} radius`, unit: 'km', format: ABOUT.radius },
    ...s.L.map((_, k) => ({ key: `L${k + 1}`, label: `L${k + 1} ($x$, $y$)`, unit: u.lengthUnit, chars: pointChars })),
  ];
  ui.aboutSystem.set('mu', s.mass_ratio);
  ui.aboutSystem.set('du', s.lunit);
  ui.aboutSystem.set('tu-s', s.tunit);
  ui.aboutSystem.set('tu-d', s.tunit / 86400);
  ui.aboutSystem.set('r1', s.radius_primary);
  ui.aboutSystem.set('r2', s.radius_secondary);
  s.L.forEach((p, k) => ui.aboutSystem.set(`L${k + 1}`, `${tycho.formatFixed(p[0] * u.length, point)}, ${tycho.formatFixed(p[1] * u.length, point)}`));

  const r = slot.record;
  const ranged = (parameter) => {
    const format = ABOUT[parameter];
    return { key: parameter, label: PARAMETER[parameter].long, unit: PARAMETER[parameter].unit(u), chars: 2 * tycho.fixedChars(format) + 4 };
  };
  const range = (parameter) => {
    const [lo, hi] = r.limits?.[parameter] ?? extentOf(parameter);
    const factor = PARAMETER[parameter].factor?.(u) ?? 1;
    return `${tycho.formatFixed(lo * factor, ABOUT[parameter])} to ${tycho.formatFixed(hi * factor, ABOUT[parameter])}`;
  };
  const end = (k) => {
    const given = r.ends[k];
    return { key: `end-${k}`, label: k === 0 ? 'first member' : 'last member', chars: ABOUT.end, info: END[given?.reason] ?? '' };
  };
  const mirrored = r.mirror_of ? catalog.records.get(r.mirror_of) : undefined;
  ui.familyName.textContent = nameOf(r);
  ui.aboutFamily.items = [
    { key: 'members', label: 'members', format: ABOUT.count, info: TIP.drawn },
    { key: 'jpl', label: 'JPL', format: ABOUT.count, info: TIP.jpl },
    { key: 'added', label: 'DyLAN', format: ABOUT.count, info: TIP.added },
    { key: 'mirror', label: 'mirror of', chars: ABOUT.mirror },
    ranged('period'),
    ranged('jacobi'),
    ranged('stability'),
    end(0),
    end(1),
  ];
  ui.aboutFamily.set('members', slot.branch.count);
  ui.aboutFamily.set('jpl', r.jpl ?? NaN);
  ui.aboutFamily.set('added', r.added ?? 0);
  ui.aboutFamily.set('mirror', mirrored ? nameOf(mirrored) : '');
  for (const parameter of ['period', 'jacobi', 'stability']) ui.aboutFamily.set(parameter, range(parameter));
  r.ends.forEach((given, k) => ui.aboutFamily.set(`end-${k}`, given === null ? '' : endText(given)));
  r.ends.forEach((given, k) => {
    const icon = ui.aboutFamily.shadowRoot?.querySelector(`[data-key=end-${k}] tycho-info`);
    if (!icon) return;
    const unexplained = !END[given?.reason];
    icon.style.visibility = unexplained ? 'hidden' : '';
    icon.inert = unexplained;
  });
}

function applyTheme() {
  view.theme = themeNow();
  document.documentElement.dataset.theme = view.theme;
  viewer?.setAttribute('theme', view.theme);
  syncTable(true);
  mark(SCENE);
}

const PHONE_PARTS = 'panels reset';

function makeViewer() {
  const kept = tiled
    ? { kiosk: '' }
    : preview
      ? { kiosk: 'panels' }
      : { noexport: '', tools: 'zoom reset table', ...(phone.matches ? { minimal: PHONE_PARTS } : {}) };
  const made = el('tycho-viewer', { theme: view.theme, ...kept });
  made.addEventListener('tycho-input', pickedOnBar);
  made.addEventListener('tycho-panels', () => {
    if (loaded && String(legendKinds()) !== drawn.kinds) refresh(SCENE);
  });
  made.addEventListener('pointerdown', () => Object.assign(barDrag, { jump: true, came: 0, by: 0 }), { capture: true });
  made.addEventListener(
    'keydown',
    (event) => {
      const by = tycho.barStep(event.key);
      if (by !== undefined) Object.assign(barDrag, { came: 0, by });
    },
    { capture: true },
  );
  made.addEventListener('pointermove', () => (barDrag.jump = false), { capture: true });
  made.addEventListener('pointerdown', (event) => (man.down = [event.clientX, event.clientY]));
  made.addEventListener('click', pickedArc);
  made.addEventListener('tycho-table', (event) => {
    if (event.detail.shown)
      requestAnimationFrame(() => {
        ui.table.selection = [];
        syncTable(false);
      });
  });
  const seek = made.seek.bind(made);
  made.seek = (t) => {
    seek(t);
    syncPlay();
    syncClock();
  };
  viewer = made;
  if (ui.status) made.append(ui.status);
  if (ui.use) made.append(ui.use);
  if (ui.table && !tiled) {
    made.setTable(ui.table);
    made.showTable(false);
  }
  return made;
}

const undo = { history: null, present: null, branch: null, restoring: false };

function pageState() {
  const { system: systemId, family, libr, branch } = slot.record;
  return {
    wish: { system: systemId, family, libr, branch },
    ranges: structuredClone(slot.ranges),
    member: slot.member,
    selected: [...selectedMembers],
    notice,
    view: {
      dimensional: view.dimensional,
      colormapVariable: view.colormapVariable,
      horizon: view.horizon,
      count: view.count,
      bodies: view.bodies,
      shown: { ...view.shown },
      manifolds: structuredClone(view.manifolds),
    },
    chart: { ...ui.panel.axes },
    hidden: [...ui.panel.hidden],
  };
}

function committed() {
  if (undo.history === null || undo.restoring) return;
  const before = undo.present;
  const after = pageState();
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  const [left, entered] = [undo.branch, drawnBranch];
  undo.present = after;
  undo.branch = entered;
  undo.history.record({ label: 'catalog', undo: () => restore(before, left), redo: () => restore(after, entered) });
}

function restore(state, kept) {
  undo.restoring = true;
  undo.present = state;
  const before = slot.record;
  const units = view.dimensional !== state.view.dimensional;
  slot.choose(state.wish);
  if (slot.record !== before) switchBranch(slot.record, kept);
  undo.branch = drawnBranch;
  slot.filter(structuredClone(state.ranges));
  slot.pick(state.member);
  selectedMembers = [...state.selected];
  notice = state.notice;
  Object.assign(view, { ...state.view, shown: { ...state.view.shown }, manifolds: structuredClone(state.view.manifolds) });
  ui.manifolds.periods = Math.max(ui.manifolds.periods, view.manifolds.duration);
  ui.manifolds.value = view.manifolds;
  Object.assign(ui.panel.axes, state.chart);
  ui.panel.hidden.clear();
  for (const id of state.hidden) ui.panel.hidden.add(id);
  ui.settings.units.querySelector(`input[value=${view.dimensional ? 'km' : 'du'}]`).checked = true;
  ui.settings.color.value = view.colormapVariable;
  ui.settings.horizon.value = view.horizon;
  ui.settings.count.value = String(view.count);
  ui.settings.bodies.checked = view.bodies;
  syncChoice();
  syncTable(true);
  syncAbout();
  mark(slot.record !== before || units ? FIT : SCENE);
  syncPick();
  for (const [part, shown] of Object.entries(view.shown)) viewer.setInput(`show-${part}`, shown && (part === 'points' || currentMember() !== null));
  undo.restoring = false;
}

buildTable();
ui.status = el('p', { id: 'status', role: 'status', slot: 'status' });
document.body.append(
  el(
    'main',
    { id: 'first' },
    el('div', { id: 'choose' }, buildSettings(), buildMenus(), el('div', { id: 'sections' }, buildFilters(), buildManifolds())),
    el('div', { id: 'stage', class: phone.matches ? 'narrow' : '' }, makeViewer(), buildClock()),
    el('div', { id: 'look' }, buildMember(), buildPlotDivider(), buildChart()),
    buildDivider(),
  ),
  buildAbout(),
);
syncChoice();
syncTable(true);
syncAbout();
applyTheme();
if (!preview) {
  undo.present = pageState();
  undo.branch = drawnBranch;
  undo.history = tycho.history.create({ root: document.querySelector('#first') });
}
darkScheme.addEventListener('change', applyTheme);
new ResizeObserver(placeClock).observe(document.querySelector('#stage'));
const synced = () => requestAnimationFrame(() => requestAnimationFrame(() => (syncPlay(), syncClock())));
for (const type of ['keydown', 'pointerdown', 'pointerup', 'pointercancel']) document.querySelector('#stage').addEventListener(type, synced, true);
document.querySelector('#stage').addEventListener('pointermove', (event) => event.buttons !== 0 && synced(), true);
ui.plotDivider.target = document.querySelector('#first');
const fitted = new ResizeObserver(() => requestAnimationFrame(fitDividers));
for (const part of ['#first', '#menus', '#member', '#chart header', '#chart tycho-legend']) fitted.observe(document.querySelector(part));
for (const query of [phone, sideways]) {
  query.addEventListener('change', () => {
    if (phone.matches && !preview) viewer.setAttribute('minimal', PHONE_PARTS);
    else viewer.removeAttribute('minimal');
    mark(FIT);
  });
}

globalThis.catalogPage = {
  END,
  catalog,
  syncAbout,
  slot,
  drawn,
  view,
  ui,
  undo,
  idle,
  coloring,
  bodyColor,
  get selected() {
    return selectedMembers;
  },
  get sent() {
    return sent;
  },
  manifolds: man,
  local: loc,
};

if (tiled) {
  const ready = (async () => {
    await idle();
    viewer.pause();
    viewer.seek(0);
    await idle();
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    return async () => viewer.play();
  })();
  globalThis.TychoPreview = { ready };
  if (window.parent !== window) {
    ready.then(async (play) => {
      window.parent.postMessage({ tycho: 'preview', ready: true }, '*');
      await new Promise((done) => setTimeout(done, 400));
      await play();
    });
  }
}
