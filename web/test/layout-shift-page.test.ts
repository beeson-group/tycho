// Tests in a headless Google Chrome that no part of a page moves or changes size when another part changes (hard invariant 7, #131),
// i.e. when the clock is played or paused, a frame is stepped, a control is used, or the data changes. Before and after each change,
// the box of every element of the page and of the viewer's shadow root is recorded. An element whose box moved or resized by more than
// half a pixel is an offender, unless the change wrote its text, its children, its style, or its attribute `hidden`, or those of an
// ancestor. The pages show the corpus scene broucke-mini at 128 frames, with a control of each kind, readouts, steps, a colorbar, and a pencil in the header of each panel,
// in a plain viewer, under `minimal="slide"`, and under `kiosk`, at the size of a desktop, of a phone, and of a phone in landscape. The environment variable TYCHO_LAYOUT_PAGES may give the paths of more
// pages separated by commas, e.g. of the pages built from `examples/`. The test runs where Chrome is found, and fails in CI when it is not.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Container } from '../src/container';
import { loopSeconds } from '../src/evaluate/timeline';
import type { Scene } from '../src/scene';
import { validate } from '../src/validate';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the layout shift test needs Google Chrome, which CI provides at /usr/bin/google-chrome');

/** The corpus scene broucke-mini at 128 frames, with a control of each kind, caption and panel readouts, a colorbar, and three steps. */
async function testScene(): Promise<{ scene: Scene; data: Uint8Array }> {
  const dir = join(root, 'spec/conformance/broucke-mini');
  const scene = JSON.parse(readFileSync(join(dir, 'scene.tys'), 'utf-8')) as Scene;
  const data = new Uint8Array(readFileSync(join(dir, 'data.tyd')));
  scene.title = 'Broucke families';
  scene.clock.frame_count = 128;
  const L = loopSeconds(scene.clock);
  const tags = { family: { input: 'family' }, branch: { input: 'branch' } };
  const layers = scene.panels.main!.layers;
  layers[0] = { ...layers[0]!, color: { colormap: 'viridis', parameter: 'eccentricity' }, highlight: { input: 'e' } } as (typeof layers)[0];
  layers[2] = { ...layers[2]!, visible: { input: 'm2' } } as (typeof layers)[0];
  const modes: [string, ...string[]] = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'];
  const labels = modes.map((m, i) => `mode ${m}${'x'.repeat(i)}`) as [string, ...string[]];
  scene.inputs = {
    ...scene.inputs,
    mode: { kind: 'choice', values: modes, labels, default: 'a', scope: 'shared' },
    m2: { kind: 'toggle', default: true, scope: 'shared' },
    k: { kind: 'number', min: 0, max: 1000, step: 0.5, default: 1, scope: 'shared' },
    w: { kind: 'number', min: -50, max: 50, default: 0, scope: 'per_panel' },
    poles: {
      kind: 'points_2d',
      default: [[-0.5, 0]],
      scope: 'shared',
      min_points: 1,
      max_points: 4,
      bounds: [
        [-3, 2],
        [-3, 3],
      ],
    },
    zeros: {
      kind: 'points_2d',
      default: [],
      scope: 'shared',
      min_points: 0,
      max_points: 3,
      bounds: [
        [-3, 2],
        [-3, 3],
      ],
    },
  } as Scene['inputs'];
  scene.controls = [
    { kind: 'tabs', input: 'family', label: 'family' },
    { kind: 'tabs', input: 'branch', label: 'branch' },
    { kind: 'slider', input: 'e', label: 'eccentricity', domain: { tags } },
    { kind: 'tabs', input: 'mode', label: 'mode' },
    { kind: 'toggle', input: 'm2', label: 'm2', color: '#f0a050', show_range: [0, L / 3] },
    { kind: 'slider', input: 'k', label: 'k' },
    { kind: 'action', label: 'Replay', from: 'a', to: 'b' },
    { kind: 'tabs', input: 'frame', label: 'frame' },
    { kind: 'slider', input: 'w', label: 'w' },
    { kind: 'points_2d', input: 'poles', secondary_input: 'zeros', label: 'Poles' },
    { kind: 'playback' },
  ];
  scene.readouts = [
    { place: 'caption', parts: ['e = ', { parameter: 'eccentricity', digits: 4 }, ', k = ', { input: 'k' }, ', mu = ', { attr: 'mu', digits: 6 }] },
    { place: 'caption', parts: ['index ', { clock: 'frame_index' }, ' of ', { clock: 'frame_count' }] },
    { place: 'caption', parts: [{ clock: 'frame_index' }, ' frames shown, at ', { input: 'k' }] },
    { place: 'panel', parts: ['true anomaly = ', { channel: 'true_anomaly', digits: 3 }, ' rad, time = ', { channel: 'time', digits: 3 }, ' TU'] },
  ];
  scene.steps = [
    { id: 'a', at: 0, label: 'Start' },
    { id: 'b', at: L / 2, label: 'Half of the loop' },
    { id: 'c', at: (3 * L) / 4, label: 'Three quarters' },
  ];
  scene.initial = {
    inputs: {},
    clock: { channel: 'true_anomaly' },
    panels: { p1: { panel: 'main', inputs: { frame: 'rotating-pulsating' } }, p2: { panel: 'main', inputs: { frame: 'barycentric-inertial' } } },
    layout: { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'p1' }, b: { kind: 'panel', id: 'p2' } },
  };
  validate(scene, await Container.parse(data));
  return { scene, data };
}

/**
 * The script of the page side, as `window.audit`. `snap()` records the box of every element, its own text, its style, its attribute
 * `hidden`, and its children. `diff()` returns the outermost elements whose box moved since. It leaves out an element whose text,
 * style, or attribute `hidden` changed, together with its descendants, and an element whose children changed, without its
 * descendants. An element is matched across the two records by its identity.
 */
const AUDIT = `(() => {
  const ids = new WeakMap();
  let next = 0;
  const id = (e) => ids.get(e) ?? (ids.set(e, ++next), next);
  const elements = () => {
    const all = [...document.body.querySelectorAll('*')];
    for (const v of document.querySelectorAll('tycho-viewer')) if (v.shadowRoot) all.push(...v.shadowRoot.querySelectorAll('*'));
    return all.filter((e) => !['SCRIPT', 'STYLE', 'TEMPLATE'].includes(e.tagName));
  };
  const sig = (e) => {
    let text = '';
    for (const n of e.childNodes) if (n.nodeType === 3) text += n.nodeValue;
    return { own: text + '|' + e.hidden + '|' + e.getAttribute('style'), kids: [...e.children].map(id).join(',') };
  };
  const parent = (e) => e.parentElement ?? e.getRootNode().host ?? null;
  const name = (e) => {
    const parts = [];
    for (let x = e; x && parts.length < 4; x = parent(x)) {
      const label = x.getAttribute('aria-label');
      parts.unshift(x.tagName.toLowerCase() + (x.classList.length ? '.' + [...x.classList].join('.') : '') + (label ? '[' + label + ']' : ''));
    }
    const text = (e.textContent ?? '').trim().slice(0, 24);
    return parts.join(' > ') + (text ? ' "' + text + '"' : '');
  };
  let before = null;
  return {
    snap() {
      before = new Map();
      for (const e of elements()) {
        const r = e.getBoundingClientRect();
        before.set(id(e), { e, sig: sig(e), box: [r.left, r.top, r.width, r.height] });
      }
    },
    diff() {
      const changed = new Set();
      const moved = new Map();
      for (const e of elements()) {
        const b = before.get(id(e));
        const now = b === undefined ? null : sig(e);
        if (now === null || b.sig.own !== now.own) {
          changed.add(e);
          continue;
        }
        if (b.sig.kids !== now.kids) continue;
        const r = e.getBoundingClientRect();
        const d = [r.left - b.box[0], r.top - b.box[1], r.width - b.box[2], r.height - b.box[3]];
        if (d.some((x) => Math.abs(x) > 0.5)) moved.set(e, d);
      }
      const under = (e, set) => {
        for (let x = e; x; x = parent(x)) if (set.has(x)) return true;
        return false;
      };
      const out = [];
      for (const [e, d] of moved) {
        if (under(e, changed)) continue;
        const p = parent(e);
        if (p && moved.has(p) && !under(p, changed)) continue;
        out.push({ element: name(e), dx: +d[0].toFixed(1), dy: +d[1].toFixed(1), dw: +d[2].toFixed(1), dh: +d[3].toFixed(1) });
      }
      return out;
    },
  };
})()`;

/** A page with the scene of `testScene` in a viewer with `attributes`. */
function page(scene: Scene, data: Uint8Array, attributes: string): string {
  const block = (kind: string, bytes: Uint8Array) =>
    `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; height: 100%; background: #000; color: #ddd; font-family: "Helvetica Neue", Arial, sans-serif; }
tycho-viewer { display: block; width: 100%; height: 100%; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark"${attributes}>${block('scene', new TextEncoder().encode(JSON.stringify(scene)))}${block('data', data)}</tycho-viewer>
</body></html>`;
}

interface Offender {
  element: string;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

/**
 * A change of a page, with its name, a script that sets up the state before it, and a script or a function that makes it. The script
 * `when` returns whether the change applies to the page.
 */
interface Change {
  name: string;
  setup?: string;
  act: string | ((chrome: Chrome) => Promise<void>);
  when?: string;
}

const frame = (n: number | string) => `v.pause(); v.store.setFrame(${n});`;
const key = (k: string) =>
  `v.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', code: '${k.length === 1 ? 'Key' + k.toUpperCase() : k}', bubbles: true, composed: true }));`;
const q = (sel: string) => `v.shadowRoot.querySelector('${sel}')`;
const wait = (ms: number) => `await new Promise((r) => setTimeout(r, ${ms}));`;
const pick = (sel: string, value: string) => `{ const s = ${q(sel)}; s.value = ${value}; s.dispatchEvent(new Event('change', { bubbles: true })); }`;
const slide = (nth: number) =>
  `{ const r = v.shadowRoot.querySelectorAll('.vars input[type=range]')[${nth}]; r.value = r.max; r.dispatchEvent(new Event('input', { bubbles: true })); }`;
const has = (sel: string) => `!!${q(sel)}`;
const visible = (sel: string) => `(() => { const e = ${q(sel)}; return !!e && e.getClientRects().length > 0; })()`;
const expandPad = `if (${q('.picker.collapsed')}) ${q('.picker-toggle')}.click();`;
const openExport = `if (${q('.exportbar')}.hidden) ${q('.disclose')}.click();`;
// the arrays of the data shown, copied, which loadArrays and updateArrays take
const memory = `Object.fromEntries(v.geometry.data.names().map((n) => { const a = v.geometry.data.array(n); return [n, { data: a.data.slice(), shape: a.shape }]; }))`;

/** Drags the first live colorbar with the mouse from its bottom to its top. */
async function dragColorbar(chrome: Chrome): Promise<void> {
  const r = await chrome.evaluate<{ x: number; top: number; bottom: number }>(
    `(() => { const r = ${q('.cbar-g.live')}.getBoundingClientRect(); return { x: r.left + r.width / 2, top: r.top + 2, bottom: r.bottom - 2 }; })()`,
  );
  const mouse = (type: string, y: number, buttons: number) =>
    chrome.send('Input.dispatchMouseEvent', { type, x: r.x, y, button: 'left', buttons, clickCount: 1 });
  await mouse('mousePressed', r.bottom, 1);
  for (let k = 1; k <= 4; k++) await mouse('mouseMoved', r.bottom + ((r.top - r.bottom) * k) / 4, 1);
  await mouse('mouseReleased', r.top, 0);
}

/** The changes made on every page. A change that does not apply to a page, e.g. a step on a page without steps, is left out there. */
const CHANGES: Change[] = [
  { name: 'play with the button', when: visible('.icon.play'), setup: frame(5), act: `${q('.icon.play')}.click();` },
  { name: 'pause with the button', when: visible('.icon.play'), setup: `${frame(5)} v.play(); ${wait(1500)}`, act: `${q('.icon.play')}.click();` },
  { name: 'play for a second and a half, until the rate shows', setup: frame(5), act: `v.play(); ${wait(1500)}` },
  { name: 'play with k', setup: frame(5), act: key('k') },
  { name: 'pause with k', setup: `${frame(5)} v.play(); ${wait(1500)}`, act: key('k') },
  ...(
    [
      [0, 9],
      [8, 9],
      [9, 10],
      [10, 9],
      [98, 99],
      [99, 100],
      [100, 99],
    ] as const
  ).map(([a, b]) => ({
    name: `step from frame ${a} to ${b}`,
    when: 'v.scene.clock.frame_count > 100',
    setup: frame(a),
    act: Math.abs(b - a) === 1 ? key(b > a ? 'ArrowRight' : 'ArrowLeft') : frame(b),
  })),
  { name: 'step to the last frame', setup: frame(0), act: frame('v.scene.clock.frame_count - 1') },
  { name: 'step from the last frame to 0', setup: frame('v.scene.clock.frame_count - 1'), act: key('Home') },
  { name: 'press a tab', when: has('.vars .seg button[aria-pressed=false]'), setup: frame(5), act: `${q('.vars .seg button[aria-pressed=false]')}.click();` },
  { name: 'pick in a compact select', when: has('.vars select'), setup: frame(5), act: pick('.vars select', 's.options[s.options.length - 1].value') },
  { name: 'flip a toggle', when: visible('.vars input[type=checkbox]'), setup: frame(5), act: `${q('.vars input[type=checkbox]')}.click();` },
  { name: 'move the first slider', when: has('.vars input[type=range]'), setup: frame(5), act: slide(0) },
  { name: 'move the second slider', when: `v.shadowRoot.querySelectorAll('.vars input[type=range]').length > 1`, setup: frame(5), act: slide(1) },
  {
    name: 'move the slider of a panel',
    when: has('.pheader input[type=range]'),
    setup: frame(5),
    act: `{ const r = ${q('.pheader input[type=range]')}; r.value = '-37.123'; r.dispatchEvent(new Event('input', { bubbles: true })); }`,
  },
  { name: 'press an action control', when: visible('.vars .btn'), setup: frame(5), act: `${q('.vars .btn')}.click(); ${wait(300)}` },
  {
    name: 'press a tab of the clock',
    when: has('.cap.playback .seg button[aria-pressed=false]'),
    setup: frame(5),
    act: `${q('.cap.playback .seg button[aria-pressed=false]')}.click();`,
  },
  { name: 'pick a speed', when: visible('.cap.playback select'), setup: frame(5), act: pick('.cap.playback select', `'4'`) },
  { name: 'add a pole on the pole-zero pad', when: has('.pz-btn'), setup: `${frame(5)} ${expandPad}`, act: `${q('.pz-btn')}.click();` },
  {
    name: 'add a zero on the pole-zero pad',
    when: has('.pz-btn'),
    setup: `${frame(5)} ${expandPad}`,
    act: `v.shadowRoot.querySelectorAll('.pz-btn')[1].click();`,
  },
  {
    name: 'remove a point on the pole-zero pad',
    when: has('.pz-btn'),
    setup: `${frame(5)} ${expandPad} ${q('.pz-btn')}.click();`,
    act: `[...v.shadowRoot.querySelectorAll('.pz-btn')].at(-1).click();`,
  },
  { name: 'pick a step', when: has('.cap.steps select'), setup: frame(5), act: pick('.cap.steps select', 's.options[s.options.length - 1].value') },
  { name: 'go to the next step', when: has('.cap.steps select'), setup: 'v.goto(0);', act: `${q('.cap.steps [aria-label="Next step"]')}.click();` },
  { name: 'go to the previous step', when: has('.cap.steps select'), setup: 'v.goto(1);', act: `${q('.cap.steps [aria-label="Previous step"]')}.click();` },
  { name: 'drag a colorbar', when: visible('.cbar-g.live'), setup: frame(5), act: dragColorbar },
  {
    name: 'pick the frame of a panel',
    when: has('.pheader .handle select'),
    setup: frame(5),
    act: pick('.pheader .handle select', 's.options[(s.selectedIndex + 1) % s.options.length].value'),
  },
  // each camera is switched from another one, and the transition of the camera ends before the places are compared
  {
    name: 'switch the camera of a panel to a plane',
    when: visible('.pheader .cam select'),
    setup: `${frame(5)} ${pick('.pheader .cam select', `'3d'`)} ${wait(400)}`,
    act: `${pick('.pheader .cam select', `'xz'`)} ${wait(400)}`,
  },
  {
    name: 'switch the camera of a panel to the 3d camera',
    when: visible('.pheader .cam select'),
    setup: `${frame(5)} ${pick('.pheader .cam select', `'yz'`)} ${wait(400)}`,
    act: `${pick('.pheader .cam select', `'3d'`)} ${wait(400)}`,
  },
  { name: 'press the pencil of a panel', when: visible('.pheader .pencil'), setup: frame(5), act: `${q('.pheader .pencil')}.click();` },
  {
    name: 'release the pencil of a panel',
    when: visible('.pheader .pencil'),
    setup: `${frame(5)} ${q('.pheader .pencil')}.click();`,
    act: `${q('.pheader .pencil')}.click();`,
  },
  {
    name: 'press the pencil of a panel from the page',
    when: visible('.pheader .pencil'),
    setup: frame(5),
    act: `v.setBoardMode(Object.keys(v.state.panels)[0], 'sketch');`,
  },
  { name: 'show the same data with loadArrays', setup: frame(5), act: `await v.loadArrays(v.scene, ${memory}, { keepView: true }); ${wait(300)}` },
  {
    name: 'scale every parameter by 1000 with updateArrays',
    when: `Object.values(v.scene.trajectory_sets).some((s) => s.parameters)`,
    setup: `${frame(5)} await v.loadArrays(v.scene, ${memory}, { keepView: true }); ${wait(300)}`,
    act: `{
      const arrays = {};
      for (const s of Object.values(v.scene.trajectory_sets)) for (const p of Object.values(s.parameters ?? {})) {
        const a = v.geometry.data.array(p.array);
        arrays[p.array] = { data: a.data.map((x) => x * 1000 + 0.123), shape: a.shape };
      }
      await v.updateArrays(arrays);
      ${wait(300)}
    }`,
  },
  {
    name: 'choose another size, rate, and count of loops of an export',
    when: visible('.disclose:not(:disabled)'),
    setup: `${frame(5)} ${openExport}`,
    act: `for (const s of v.shadowRoot.querySelectorAll('.exportbar select')) { s.value = s.options[s.options.length - 1].value; s.dispatchEvent(new Event('change')); }`,
  },
  {
    name: 'choose an export over the limits, which is refused',
    when: `${visible('.disclose:not(:disabled)')} && ${has('.cap.playback select')}`,
    setup: `${frame(5)} ${pick('.cap.playback select', `'0.25'`)} ${openExport}`,
    act: `for (const s of v.shadowRoot.querySelectorAll('.exportbar select')) { s.value = s.options[s.options.length - 1].value; s.dispatchEvent(new Event('change')); }
      if (!${q('.exportbar .btn.primary')}.disabled) throw new Error('the export was not refused');`,
  },
  {
    name: 'start an export',
    when: visible('.disclose:not(:disabled)'),
    setup: `${frame(5)} ${openExport}`,
    act: `${q('.exportbar .btn.primary')}.click(); ${wait(500)}`,
  },
  {
    name: 'cancel an export',
    when: visible('.disclose:not(:disabled)'),
    setup: `${frame(5)} ${openExport} ${q('.exportbar .btn.primary')}.click(); ${wait(500)}`,
    act: `${q('.exportbar .btn:not(.primary)')}.click(); ${wait(300)}`,
  },
];

const SIZES = [
  { size: 'desktop', width: 1200, height: 675, mobile: false },
  { size: 'phone', width: 390, height: 844, mobile: true },
  { size: 'phone in landscape', width: 667, height: 375, mobile: true },
] as const;

describe.skipIf(chromePath === null)('the layout of a page', () => {
  let chrome: Chrome;
  let dir: string;
  const pages: { page: string; path: string }[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-shift-'));
    await build({
      entryPoints: [join(root, 'web/src/index.ts')],
      bundle: true,
      format: 'iife',
      globalName: 'tycho',
      outfile: join(dir, 'tycho.js'),
      logLevel: 'error',
    });
    const { scene, data } = await testScene();
    for (const [name, attributes] of [
      ['plain', ' board="main"'],
      ['slide', ' board="main" minimal="slide"'],
      ['kiosk', ' board="main" kiosk'],
    ] as const) {
      writeFileSync(join(dir, `${name}.html`), page(scene, data, attributes));
      pages.push({ page: name, path: join(dir, `${name}.html`) });
    }
    for (const p of (process.env.TYCHO_LAYOUT_PAGES ?? '').split(',').filter((p) => p !== '')) pages.push({ page: p, path: resolve(p) });
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  /** Opens a page at a size, with its viewer paused and its stored state dropped. */
  async function open(path: string, s: (typeof SIZES)[number]): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: s.mobile, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${path}` });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      while (!document.querySelector('tycho-viewer')?.state) {
        if (Date.now() - t0 > 30000) throw new Error('the viewer did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      window.v = document.querySelector('tycho-viewer');
      window.audit = ${AUDIT};
      // a state stored by an earlier change is dropped
      localStorage.clear();
      v.shadowRoot.querySelector('[aria-label="Reset scene"]').click();
      v.pause();
      await document.fonts.ready;
      // the colorbars of a new state, e.g. the one of Reset scene, are built at its next draw (barsFor in element.ts)
      for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
    })()`);
  }

  const frames = `for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));`;

  /** Every offender of every change on a page at a size. */
  async function offenders(path: string, s: (typeof SIZES)[number]): Promise<{ found: string[]; skipped: string[] }> {
    const found: string[] = [];
    const skipped: string[] = [];
    for (const c of CHANGES) {
      await open(path, s);
      if (c.when !== undefined && !(await chrome.evaluate<boolean>(c.when))) {
        skipped.push(c.name);
        continue;
      }
      // the transitions that the setup started, e.g. the turn of a chevron, end before the first record
      await chrome.evaluate(`(async () => {
        ${c.setup ?? ''} ${frames} ${wait(100)}
        await Promise.all([...document.getAnimations(), ...v.shadowRoot.getAnimations()].map((a) => a.finished.catch(() => {})));
        ${frames} audit.snap();
      })()`);
      if (typeof c.act === 'string') await chrome.evaluate(`(async () => { ${c.act} })()`);
      else await c.act(chrome);
      const out = await chrome.evaluate<Offender[]>(`(async () => { ${frames} return audit.diff(); })()`);
      for (const o of out) found.push(`${c.name}: ${o.element} moved by (${o.dx}, ${o.dy}) and resized by (${o.dw}, ${o.dh})`);
    }
    return { found, skipped };
  }

  for (const s of SIZES) {
    it(`does not move any part of the page when another part changes, at the size of a ${s.size}`, async () => {
      const report: Record<string, string[]> = {};
      for (const p of pages) {
        const { found, skipped } = await offenders(p.path, s);
        report[p.page] = found;
        // the plain page has a control of each kind, hence every change applies to it
        if (p.page === 'plain') expect(skipped).toEqual([]);
      }
      expect(report).toEqual(Object.fromEntries(pages.map((p) => [p.page, []])));
    }, 600000);
  }
});
