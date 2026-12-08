import { Catalog, Slot, STATE, units, branchName, spread } from './catalog.js';
import { ParameterPanel, scaleOf, BIFURCATION } from './parameter-panel.js';

const FAINT = { rtol: 1e-9, atol: 1e-9, maxSamples: 160, minSamples: 96 };
const BOLD = { maxSamples: 2048, minSamples: 256 };
const PREVIEWS = [10, 20, 30, 50, 100];
const PHONE = '(max-width: 760px)';
const CLOCK = { mode: 'fraction', channels: ['time'], frame_count: 720, seconds: 12 };
const COLORMAP = ['#30123b', '#4662d7', '#36aaf9', '#1ae4b6', '#72fe5e', '#c7ef34', '#fabb39', '#f66b19', '#cb2a04', '#7a0403'];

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

const TIP = {
  jacobi: 'The Jacobi constant, x² + y² + 2(1 − μ)/r₁ + 2μ/r₂ − v², in DU²/TU².',
  source: "JPL for a member of JPL's catalog, and DyLAN for a member computed with pydylan past an end of JPL's family.",
  drawn: 'The members of the branch that this page draws. A branch with many members is drawn with some of them, at equal steps of arc length.',
  jpl: "The members that this page draws from JPL's catalog.",
  added: "The members that this page draws from those computed with pydylan past the ends of JPL's family.",
  pieces: 'A piece is a stretch of the family between two gaps.',
};
const LINK_LIMIT = 1800;
const ROUNDOFF = 1e-3;
const PYDYLAN = 'https://github.com/beeson-group/pydylan';
const MAP_CREDITS = 'https://github.com/beeson-group/tycho/blob/main/THIRD_PARTY_NOTICES.md#maps-of-bodies';

const PALETTE = {
  dark: { ink: '#f2f2ef', dim: '#8d8d88', truncate: [0.1, 0.92] },
  light: { ink: '#141413', dim: '#77756f', truncate: [0, 0.95] },
};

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

const bodyColor = (name, theme) => BODY_COLOR[name]?.[theme === 'dark' ? 0 : 1] ?? PALETTE[theme].ink;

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

function show(value, digits = 6) {
  if (!Number.isFinite(value)) return '';
  const size = Math.abs(value);
  if (size !== 0 && (size < 1e-4 || size >= 1e9)) return value.toExponential(digits - 1);
  return String(Number(value.toPrecision(digits)));
}

function fixed(value, digits) {
  if (!Number.isFinite(value)) return '';
  const size = Math.abs(value);
  if (size !== 0 && (size < 1e-4 || size >= 10 ** digits)) return value.toExponential(digits - 1);
  return value.toPrecision(digits);
}

function titled(parameter, u, of = 'name') {
  const name = PARAMETER[parameter].unit(u);
  return `${PARAMETER[parameter][of]}${name ? ` [${name}]` : ''}`;
}

function nameOf(record, joint = ', ') {
  return [catalog.families.find((f) => f.id === record.family)?.name, record.libr === null ? null : `L${record.libr}`, branchName(record.branch) || null]
    .filter(Boolean)
    .join(joint);
}

const catalog = await Catalog.open(new URL(document.documentElement.dataset.catalog, document.baseURI).href);
const phone = matchMedia(PHONE);
const preview = document.documentElement.hasAttribute('data-preview');
const tiled = (document.documentElement.dataset.preview ?? '') !== '';
const pinnedTheme = document.documentElement.dataset.theme;
const darkScheme = matchMedia('(prefers-color-scheme: dark)');
const themeNow = () => pinnedTheme ?? (preview || darkScheme.matches ? 'dark' : 'light');

const view = {
  dimensional: false,
  colorBy: 'jacobi',
  count: 30,
  chart: { x: 'jacobi', y: 'x' },
  window: { x: [0, 1], y: [0, 1] },
  sort: { key: 'member', down: false },
  tripling: false,
  bodies: true,
  shown: { member: true, family: true, points: true },
  theme: themeNow(),
};
const LEGEND = { member: 'Member', family: 'Family', points: 'Libration points' };

const first = (tiled && catalog.records.get(document.documentElement.dataset.preview)) || {
  system: catalog.systems.some((s) => s.id === 'earth-moon') ? 'earth-moon' : catalog.systems[0].id,
  family: 'halo',
  libr: 1,
  branch: 'N',
};
await catalog.load(catalog.find(first).key);
const slot = new Slot(catalog, first);

const drawn = { selected: new Set(), faint: new Map(), bold: null, extents: {}, columns: new WeakMap(), positions: new Int32Array(0) };

const system = () => catalog.system(slot.record.system);
const unit = () => units(system(), view.dimensional);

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

function coloring() {
  const u = unit();
  const parameter = view.colorBy;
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

function boldOrbit() {
  if (drawn.bold?.member !== slot.member) drawn.bold = { member: slot.member, orbit: slot.branch.orbit(slot.member, BOLD) };
  return drawn.bold.orbit;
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
  if (drawn.selected.size > 0) Object.assign(arrays, packSet('selected', [...drawn.selected].map(faintOrbit), length));
  return arrays;
}

function orbitArrays(length) {
  return { ...packSet('orbit', [boldOrbit()], length), 'orbit/value': Float64Array.of(coloring().value(slot.member)) };
}

function sphere(name, radius) {
  const { rings, ...rest } = catalog.meta.bodies[name];
  return { ...rest, radius, ...(rings ? { rings: { ...rings, inner: rings.inner * radius, outer: rings.outer * radius } } : {}) };
}

function mapArrays() {
  return Object.fromEntries(catalog.textures(slot.record.system).map((texture) => [texture, catalog.maps.get(texture)]));
}

function allArrays() {
  const { length } = unit();
  return Object.assign(orbitArrays(length), mapArrays(), familyArrays(length));
}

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
  const familyColor = { parameter: 'value', colormap: COLORMAP, range, truncate: palette.truncate };
  const sets = {
    family: { ...set('family', drawn.positions.length), parameters: { value, offset: { array: 'family/offset' } } },
    ...(drawn.selected.size > 0 ? { selected: set('selected', drawn.selected.size) } : {}),
    orbit: { ...set('orbit', 1), parameters: { value: { ...value, array: 'orbit/value' } } },
  };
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
    ...(drawn.selected.size > 0 ? [{ kind: 'trajectories', sets: { set: 'selected' }, members: 'all', color: palette.ink, opacity: 0.85, width: 1.5 }] : []),
    {
      kind: 'trajectories',
      ...visible('member'),
      sets: { set: 'orbit' },
      members: { index: 0 },
      color: familyColor,
      width: 2.5,
      head: { size: 7, edge: palette.ink, edge_width: 1 },
    },
    {
      kind: 'trajectories',
      ...visible('member'),
      sets: { set: 'orbit' },
      members: { index: 0 },
      reveal: 'trail',
      trail: { fraction: 0.06 },
      color: palette.ink,
      width: 2,
    },
    { kind: 'body', body: 'primary', ...(inertial ? { trail: { fraction: 1 } } : {}), size: 8, true_size: view.bodies },
    { kind: 'body', body: 'secondary', ...(inertial ? { trail: { fraction: 1 } } : {}), size: 6, true_size: view.bodies },
    ...L.map((_, k) => ({ kind: 'body', ...visible('points'), body: `L${k + 1}`, size: 4 })),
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
    requires: above ? ['layers.read_from', 'bodies.radius', 'camera.keyframes_3d'] : ['layers.read_from', 'bodies.radius'],
    frames: {
      rotating: frame('rotating'),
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
      member: { kind: 'parameter', parameter: 'value', default: coloring().value(slot.member) },
      ...Object.fromEntries(Object.keys(LEGEND).map((part) => [`show-${part}`, { kind: 'toggle', default: view.shown[part] }])),
    },
    overlays: tiled
      ? []
      : [
          {
            kind: 'legend',
            at: [0, 1],
            align: 'start',
            baseline: 'bottom',
            entries: [
              { label: LEGEND.member, line: { color: palette.ink, width: 2.5 }, toggle: 'show-member' },
              { label: LEGEND.family, colors: COLORMAP.slice(1, -1), toggle: 'show-family' },
              { label: LEGEND.points, marker: { shape: 'disc', color: palette.dim }, toggle: 'show-points' },
            ],
          },
        ],
    clock: CLOCK,
    panels: {
      rotating: panel('rotating', 'rotating', false),
      'inertial-primary': panel(`inertial, ${primary}`, 'inertial-primary', true),
      'inertial-secondary': panel(`inertial, ${secondary}`, 'inertial-secondary', true),
    },
    initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'rotating' } }, layout: { kind: 'panel', id: 'p1' } },
  };
}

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

function pair(term, tip) {
  const value = el('dd');
  const icon = tip === undefined ? null : info(tip, term);
  return { node: el('div', { class: 'pair' }, el('dt', {}, el('span', { text: term }), icon), value), value, info: icon };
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
    disabled: ![...catalog.records.values()].some((r) => r.bifurcations.length > 0),
    onchange: () => {
      view.tripling = tripling.checked;
      drawChart();
    },
  });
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
    segmented('units', 'Units', units, 'du', switched),
    color.field,
    count.field,
    el(
      'div',
      { class: 'field switch', 'data-field': 'tripling' },
      el('span', { class: 'name' }, el('span', { text: 'Bifurcations' })),
      el('label', { class: 'check' }, tripling, el('span', { text: 'Period-tripling and -quadrupling' })),
    ),
    el(
      'div',
      { class: 'field switch', 'data-field': 'bodies' },
      el('span', { class: 'name' }, el('span', { text: 'Bodies' })),
      el('label', { class: 'check' }, bodies, el('span', { text: 'Show bodies' })),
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
  return el('header', { id: 'title' }, el('h1', { text: document.title }), buildMenu(), toggle, panel);
}

function download(blob, name) {
  const link = el('a', { href: URL.createObjectURL(blob), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function buildMenu() {
  ui.sends = [...document.querySelectorAll('header.site [data-send]')].flatMap((entry) =>
    (entry.dataset.roles?.split(' ') ?? [null]).map((role) => {
      const href = new URL(entry.querySelector('a').href);
      if (role !== null) href.searchParams.set('role', role);
      const label = role === null ? entry.dataset.send : `${entry.dataset.send}, ${role}`;
      return { id: href.href, label, href: href.href, link: null };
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
    const link = event.detail.id === 'object' ? ui.objectLink : ui.sends.find((s) => s.id === event.detail.id)?.link;
    if (link) window.open(link, '_blank', 'noopener');
  });
  menu.addEventListener('tycho-object-copy-image', async () => {
    try {
      await viewer.copyImage({ trim: true });
      say('The image is copied.');
    } catch (error) {
      say(error?.rule === 'clipboard' ? `${error.message.replace(/^\[clipboard\] /, '')}.` : 'The image could not be copied.');
    }
  });
  menu.addEventListener('tycho-object-contribute', async (event) => {
    const tab = window.open('about:blank', '_blank');
    try {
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

let sends = 0;
let sent = Promise.resolve();

function syncSend() {
  const ticket = ++sends;
  const planar = catalog.families.find((f) => f.id === slot.record.family).planar;
  const object = catalog.object(slot.record.key, slot.member);
  ui.objectLink = `../o/#${catalog.address(slot.record.key, slot.member)}`;
  ui.menu.object = object;
  for (const s of ui.sends) s.link = null;
  const targets = () => [...ui.sends.map(({ id, label, link }) => ({ id, label, disabled: link === null })), { id: 'object', label: 'Object tool' }];
  ui.menu.targets = targets();
  const fragment = planar && ui.sends.length > 0 ? tycho.encodeLink([object]) : Promise.resolve(null);
  sent = fragment.then((encoded) => {
    if (ticket !== sends) return;
    for (const s of ui.sends) {
      const link = s.href + (encoded ?? '');
      s.link = encoded !== null && link.length <= LINK_LIMIT ? link : null;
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

const STEPS = 1000;
const BINS = 40;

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
  const ranges = el('div', { id: 'ranges' }, rows);
  const shown = (open) => (ui.count.style.visibility = clear.style.visibility = open ? '' : 'hidden');
  const head = el('header', {}, el('h2', {}, disclosure('filters', 'Filters', ranges, shown)), ui.count, clear);
  shown(false);
  return el('section', { id: 'filters', 'aria-label': 'Filters' }, head, ranges);
}

function buildDivider() {
  const divider = el('div', { id: 'divider', role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': 'Width of the columns' });
  const first = () => divider.parentElement;
  const side = () => first().getBoundingClientRect().right - document.querySelector('#look').getBoundingClientRect().left;
  const place = (width) => {
    first().style.setProperty('--side', `${Math.round(width)}px`);
    divider.setAttribute('aria-valuenow', String(Math.round((100 * (first().clientWidth - side())) / first().clientWidth)));
  };
  divider.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    divider.setPointerCapture(event.pointerId);
    divider.focus();
  });
  divider.addEventListener(
    'pointermove',
    (event) => divider.hasPointerCapture(event.pointerId) && place(first().getBoundingClientRect().right - event.clientX),
  );
  divider.addEventListener('keydown', (event) => {
    const step = { ArrowLeft: 16, ArrowRight: -16 }[event.key];
    if (!step) return;
    event.preventDefault();
    place(side() + step);
  });
  return divider;
}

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
  ui.scrub = Object.assign(el('tycho-slider', { name: 'scrub', compact: '' }), { label: 'Time', min: 0, max: CLOCK.frame_count - 1, step: 1 });
  ui.scrub.addEventListener('input', () => viewer.seek((ui.scrub.value / CLOCK.frame_count) * CLOCK.seconds));
  ui.time = el('span', { class: 'time' });
  const request = tycho.pickRequest();
  ui.use =
    request === null
      ? null
      : el('button', {
          type: 'button',
          name: 'use',
          class: 'main',
          text: `Use as ${request.role}`,
          onclick: () => tycho.returnPick(catalog.object(slot.record.key, slot.member), request).catch((error) => say(error.message)),
        });
  ui.clock = el('div', { id: 'clock' }, ui.play, ui.scrub, ui.time, ui.use);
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
  ui.scrub.value = Math.round(q * CLOCK.frame_count);
  const { time } = boldOrbit();
  const u = unit();
  const text = `t = ${fixed((time[0] + q * (time[time.length - 1] - time[0])) * u.time, 4)} ${u.timeUnit}`;
  if (ui.time.textContent !== text) ui.time.textContent = text;
}

function placeClock() {
  const group = viewer.shadowRoot?.querySelector('.cap.view');
  const room = group?.getClientRects().length ? viewer.getBoundingClientRect().right - group.getBoundingClientRect().left + 12 : null;
  ui.clock.style.right = room === null ? '' : `${Math.round(room)}px`;
}

function buildMember() {
  const step = (by) => () => picked(slot.members[Math.min(Math.max(slot.position + by, 0), slot.members.length - 1)]);
  ui.member = Object.assign(el('tycho-slider', { name: 'member', compact: '' }), { label: 'Member of the family', step: 1 });
  ui.member.addEventListener('input', () => picked(slot.members[ui.member.value]));
  ui.readouts = document.createElement('tycho-readouts');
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
    ui.readouts,
  );
}

function readoutItems(u) {
  return [
    { key: 'jacobi', label: PARAMETER.jacobi.name, format: { decimals: 8, signed: true }, info: TIP.jacobi },
    { key: 'period', label: PARAMETER.period.name, unit: u.timeUnit, format: { decimals: 7, integers: 3 } },
    { key: 'source', label: 'source', chars: 5, info: TIP.source },
    { key: 'mu', label: 'μ', format: { decimals: 10 } },
  ];
}

let moving = 0;
let loading = Promise.resolve();

async function moved(wish) {
  const ticket = ++moving;
  const key = catalog.find({ ...slot.record, ...wish }).key;
  if (!catalog.ready(key)) {
    say('Loading the branch…');
    const load = catalog.load(key);
    loading = load.catch(() => {});
    try {
      await load;
    } catch (error) {
      if (ticket === moving) say(error.message);
      return syncChoice();
    }
    if (ticket !== moving) return;
    say('');
  }
  const before = slot.record;
  slot.choose(wish);
  if (slot.record !== before) {
    drawn.selected.clear();
    drawn.faint.clear();
    drawn.bold = null;
    drawn.extents = {};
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

function setBound(parameter, side, value) {
  const range = [...(slot.ranges[parameter] ?? [undefined, undefined])];
  range[side] = value;
  if (range[0] > range[1]) range[1 - side] = undefined;
  filtered({ ...slot.ranges, [parameter]: range });
}

function bounded(parameter, side, text) {
  const value = Number(text);
  setBound(parameter, side, text.trim() === '' || !Number.isFinite(value) ? undefined : value / filterScale(parameter).factor);
}

function slid(parameter, side, at) {
  const { lo, hi, log, from, to, factor } = filterScale(parameter);
  const other = slot.ranges[parameter]?.[1 - side];
  const limit = other === undefined ? (side ? 0 : STEPS) : Math.round(to(Math.min(Math.max(other, lo), hi)) * STEPS);
  const step = side ? Math.max(at, limit) : Math.min(at, limit);
  const digits = log ? 3 : Math.max(1, 4 + Math.floor(Math.log10(Math.max(Math.abs(lo), Math.abs(hi)) / (hi - lo || 1))));
  const round = Number((from(step / STEPS) * factor).toPrecision(digits)) / factor;
  const value = other === undefined ? round : side ? Math.max(round, other) : Math.min(round, other);
  setBound(parameter, side, step === (side ? STEPS : 0) ? undefined : value);
}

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

function pickedOnBar(event) {
  const part = event.detail.id.startsWith('show-') ? event.detail.id.slice(5) : null;
  if (part !== null && part in view.shown) view.shown[part] = event.detail.value === true;
  if (event.detail.id !== 'member') return;
  const { value } = coloring();
  const distance = (i) => Math.abs(value(i) - event.detail.value);
  let best = slot.members.includes(slot.member) ? slot.member : slot.members[0];
  for (const i of slot.members) if (distance(i) < distance(best)) best = i;
  picked(best);
}

function picked(i) {
  if (i === undefined) return;
  slot.pick(i);
  syncMember();
  syncTable(false);
  mark(ORBIT);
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
    for (const field of [f.low, f.high]) field.setAttribute('inputmode', lo < 0 ? 'text' : 'decimal');
    const counts = new Array(BINS).fill(0);
    for (let i = 0; i < slot.branch.count; i++) counts[Math.min(BINS - 1, Math.floor(to(slot.branch.value(parameter, i)) * BINS))]++;
    const most = Math.max(...counts);
    f.bars.forEach((bar, k) => (bar.style.height = counts[k] === 0 ? '0' : `${Math.max(8, 100 * Math.sqrt(counts[k] / most))}%`));
    for (const thumb of f.thumbs) thumb.disabled = !(hi > lo);
  }
  syncFilters();
  syncMember();
}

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
  ui.member.max = Math.max(n - 1, 1);
  ui.member.value = slot.position;
  ui.member.disabled = n < 2;
  ui.count.textContent = `${n}/${slot.branch.count} in range`;
  if (ui.readouts.items[1]?.unit !== u.timeUnit) ui.readouts.items = readoutItems(u);
  ui.readouts.set('jacobi', m.jacobi);
  ui.readouts.set('period', m.period * u.time);
  ui.readouts.set('source', m.source);
  ui.readouts.set('mu', system().mass_ratio);
  syncSend();
}

function buildChart() {
  const section = el('section', { id: 'chart', 'aria-label': 'Parameters' });
  const panel = new ParameterPanel(section, { ...view.chart, onpick: picked, onaxes: drawChart });
  Object.assign(ui, { panel, chart: panel.canvas, chartBox: panel.box, marks: panel.marks, home: panel.home, plot: panel.plot, hits: panel.hits });
  view.chart = panel.axes;
  view.window = panel.window;
  drawChart();
  return section;
}

function columnsOf(branch) {
  let columns = drawn.columns.get(branch);
  if (columns === undefined) {
    columns = Object.fromEntries(Object.keys(PARAMETER).map((p) => [p, Float64Array.from({ length: branch.count }, (_, i) => branch.value(p, i))]));
    drawn.columns.set(branch, columns);
  }
  return columns;
}

function drawChart() {
  const u = unit();
  const branch = slot.branch;
  const bifurcations = branch.bifurcations.filter((b) => b.type in BIFURCATION && (view.tripling || !BIFURCATION[b.type].hollow));
  const into = new Set(bifurcations.flatMap((b) => b.into));
  const same = ({ mirror_of, negated }) => into.has(mirror_of) && !negated.includes(view.chart.x) && !negated.includes(view.chart.y);
  ui.ghosts = [...into].filter((key) => !same(catalog.records.get(key)));
  ui.panel.draw({
    parameters: Object.keys(PARAMETER).map((id) => ({
      id,
      name: PARAMETER[id].name,
      title: PARAMETER[id].axis ?? titled(id, u, 'long'),
      log: PARAMETER[id].log,
      factor: PARAMETER[id].factor?.(u) ?? 1,
    })),
    members: columnsOf(branch),
    extents: Object.fromEntries(Object.keys(PARAMETER).map((id) => [id, extentOf(id)])),
    shown: slot.members,
    pieces: branch.pieces,
    selected: drawn.selected,
    ghosts: ui.ghosts.map((key) => ({ members: columnsOf(catalog.branch(key)), pieces: catalog.branch(key).pieces })),
    color: { parameter: view.colorBy, colormap: COLORMAP, truncate: PALETTE[view.theme].truncate },
    marks: bifurcations.map((b) => ({ type: b.type, at: b.at, into: b.into.map((key) => nameOf(catalog.records.get(key), ' ')) })),
    current: slot.member,
  });
}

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
  const title = el(
    'h2',
    {},
    disclosure('table', 'Table', ui.scroller, (open) => {
      ui.tableCount.style.visibility = open ? '' : 'hidden';
      syncTable(false);
    }),
  );
  return el('section', { id: 'table', 'aria-label': 'Table' }, el('header', {}, title, ui.tableCount), ui.scroller);
}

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
  const added = [...catalog.records.values()].some((r) => r.added > 0);
  const chosen = [...catalog.records.values()].some((r) => r.count < r.released)
    ? ' A branch with many members is drawn with some of them, at equal steps of arc length.'
    : '';
  const thinning = `The members are those of release ${catalog.release.name} of the catalog of TyCHO, in which the members that do not close are left out.${chosen}`;
  ui.systemName = el('h2');
  ui.aboutSystem = readouts([['DU'], ['TU'], [''], [''], ...[1, 2, 3, 4, 5].map((k) => [`L${k} (x, y)`])]);
  ui.familyName = el('h2');
  ui.aboutFamily = readouts([
    ['members', TIP.drawn],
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
  const end = (k) => {
    const given = r.ends[k];
    if (given === null) return ['–'];
    return [String(given.reason ?? '').replace(/^natural: /, '') || '–', given.detail || undefined];
  };
  const mirrored = r.mirror_of ? catalog.records.get(r.mirror_of) : undefined;
  ui.familyName.textContent = nameOf(r);
  ui.aboutFamily.write([
    String(slot.branch.count),
    r.jpl === undefined ? '–' : String(r.jpl),
    String(r.added ?? 0),
    mirrored ? nameOf(mirrored) : '–',
    String(r.pieces.length + 1),
    range('period'),
    range('jacobi'),
    range('stability'),
    end(0),
    end(1),
  ]);
}

function applyTheme() {
  view.theme = themeNow();
  document.documentElement.dataset.theme = view.theme;
  viewer?.setAttribute('theme', view.theme);
  mark(SCENE);
}

function makeViewer() {
  const kept = tiled ? { kiosk: '' } : preview ? { kiosk: 'panels' } : { noexport: '', ...(phone.matches ? { minimal: 'panels' } : {}) };
  const made = el('tycho-viewer', { theme: view.theme, ...kept });
  made.addEventListener('tycho-input', pickedOnBar);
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
    buildDivider(),
  ),
  buildTable(),
  buildAbout(),
  ui.status,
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

globalThis.catalogPage = {
  catalog,
  slot,
  drawn,
  view,
  ui,
  idle,
  coloring,
  bodyColor,
  get sent() {
    return sent;
  },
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
