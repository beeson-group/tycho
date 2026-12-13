import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Container } from '../src/container';
import { loopSeconds } from '../src/evaluate/timeline';
import type { Scene } from '../src/scene';
import { validate } from '../src/validate';
import { AUDIT } from './audit';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the layout shift test needs Google Chrome, which CI provides at /usr/bin/google-chrome');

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
    { kind: 'points_2d', input: 'poles', secondary_input: 'zeros', label: 'Poles', show_range: [0, L / 2] },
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

function page(scene: Scene, data: Uint8Array, attributes: string, extra = ''): string {
  const block = (kind: string, bytes: Uint8Array) =>
    `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; height: 100%; background: #000; color: #ddd; font-family: "Helvetica Neue", Arial, sans-serif; }
tycho-viewer { display: block; width: 100%; height: 100%; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark"${attributes}>${block('scene', new TextEncoder().encode(JSON.stringify(scene)))}${block('data', data)}${extra}</tycho-viewer>
</body></html>`;
}

interface Offender {
  element: string;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

interface Change {
  name: string;
  setup?: string;
  act: string | ((chrome: Chrome) => Promise<void>);
  when?: string;
  grows?: string;
}

const frame = (n: number | string) => `v.pause(); v.store.setFrame(${n});`;
const key = (k: string) =>
  `v.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', code: '${k.length === 1 ? 'Key' + k.toUpperCase() : k}', bubbles: true, composed: true }));`;
const q = (sel: string) => `v.shadowRoot.querySelector('${sel}')`;
const wait = (ms: number) => `await new Promise((r) => setTimeout(r, ${ms}));`;
const pick = (sel: string, value: string) => `{ const s = ${q(sel)}; s.value = ${value}; s.dispatchEvent(new Event('change', { bubbles: true })); }`;
const slide = (nth: number) =>
  `{ const r = v.shadowRoot.querySelectorAll('.vars tycho-slider')[${nth}]; r.value = r.max; r.dispatchEvent(new Event('input', { bubbles: true })); }`;
const has = (sel: string) => `!!${q(sel)}`;
const tool = (id: string) => `v.toolStrip.button('${id}')`;
const usable = (id: string) => `(() => { const b = ${tool(id)}; return !!b && !b.hidden && b.getClientRects().length > 0; })()`;
const board = `Object.keys(v.state.panels)[0]`;
const sketch = `v.addSketch(${board}, [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], { controlPoints: true }); v.markSketchHistory(${board});`;
const drag = (from: [number, number], to: [number, number]) => `{
  const r = ${q('.panel .pbody')}.getBoundingClientRect();
  const veil = ${q('.zoomveil')};
  const at = ([x, y]) => ({ clientX: r.left + r.width * x, clientY: r.top + r.height * y, pointerId: 7, bubbles: true, button: 0 });
  veil.dispatchEvent(new PointerEvent('pointerdown', at([${from}])));
  veil.dispatchEvent(new PointerEvent('pointermove', at([${to}])));
  veil.dispatchEvent(new PointerEvent('pointerup', at([${to}])));
}`;
const visible = (sel: string) => `(() => { const e = ${q(sel)}; return !!e && e.getClientRects().length > 0; })()`;
const expandPad = `if (${q('.picker.collapsed')}) ${q('.picker-toggle')}.click();`;
const openExport = `if (${q('.exportbar')}.hidden) ${q('.disclose')}.click();`;
const clipboard = (answer: string) =>
  `Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: () => ${answer} } }); window.ClipboardItem ??= class { constructor(o) { this.o = o; } };`;
const until = (cond: string) => `for (let t = 0; t < 200 && !(${cond}); t++) await new Promise((r) => setTimeout(r, 50));`;
const playUntilRate = `await new Promise((done, fail) => {
  let over = false;
  const late = setTimeout(() => fail(new Error('the rate of the Playback group did not show in 10 s, i.e. fewer than 3 frames a second were displayed')), 10000);
  const end = () => {
    over = true;
    clearTimeout(late);
    v.removeEventListener('tycho-fps', shown);
    done();
  };
  function shown(e) {
    if (e.detail !== null) end();
  }
  v.addEventListener('tycho-fps', shown);
  v.play();
  (function untilStopped() {
    if (over) return;
    if (v.playing) requestAnimationFrame(untilStopped);
    else end();
  })();
});`;
const copy = `${q('.cap.export [aria-label="Copy image"]')}.click(); ${until(`${q('.copynote')}.textContent !== ''`)}`;
const memory = `Object.fromEntries(v.geometry.data.names().map((n) => { const a = v.geometry.data.array(n); return [n, { data: a.data.slice(), shape: a.shape }]; }))`;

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

async function dragSlider(chrome: Chrome): Promise<void> {
  const r = await chrome.evaluate<{ left: number; right: number; y: number }>(
    `(() => { const r = ${q('.vars tycho-slider')}.shadowRoot.querySelector('.rail').getBoundingClientRect(); return { left: r.left + 12, right: r.right - 12, y: r.top + r.height / 2 }; })()`,
  );
  const mouse = (type: string, x: number, buttons: number) =>
    chrome.send('Input.dispatchMouseEvent', { type, x, y: r.y, button: 'left', buttons, clickCount: 1 });
  await mouse('mousePressed', r.left, 1);
  for (let k = 1; k <= 6; k++) await mouse('mouseMoved', r.left + ((r.right - r.left) * k) / 6, 1);
  await mouse('mouseReleased', r.right, 0);
}

const sliderPart = (nth: number, sel: string) => `v.shadowRoot.querySelectorAll('.vars tycho-slider')[${nth}].shadowRoot.querySelector('${sel}')`;
const sliderKey = (nth: number, k: string) =>
  `${sliderPart(nth, '.thumb')}.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, composed: true, cancelable: true }));`;

const clockPart = (sel: string) => `v.clock.shadowRoot.querySelector('${sel}')`;

const headed = `!!document.querySelector('tycho-history-buttons')`;
const pageHistory = `window.h ??= tycho.history.create();`;
const action = `h.record({ label: 'k', undo() {}, redo() {} });`;

const CHANGES: Change[] = [
  { name: 'enable the undo button of the page by an action', when: headed, setup: `${frame(5)} ${pageHistory}`, act: action },
  { name: 'disable the undo button of the page by undo', when: headed, setup: `${frame(5)} ${pageHistory} ${action}`, act: 'h.undo();' },
  { name: 'disable the redo button of the page by redo', when: headed, setup: `${frame(5)} ${pageHistory} ${action} h.undo();`, act: 'h.redo();' },
  { name: 'play with the button of the footer', when: 'v.clock !== null', setup: frame(5), act: `${clockPart('button')}.click();` },
  { name: 'pause with the button of the footer', when: 'v.clock !== null', setup: `${frame(5)} ${playUntilRate}`, act: `${clockPart('button')}.click();` },
  {
    name: 'scrub the clock to its last frame',
    when: 'v.clock !== null',
    setup: frame(5),
    act: `${clockPart('input')}.value = ${clockPart('input')}.max; ${clockPart('input')}.dispatchEvent(new Event('input', { bubbles: true }));`,
  },
  { name: 'enable Undo and Clear by a sketch', when: usable('undo'), setup: frame(5), act: sketch },
  { name: 'undo a sketch with the button', when: usable('undo'), setup: `${frame(5)} ${sketch}`, act: `${tool('undo')}.click();` },
  { name: 'redo a sketch with the button', when: usable('redo'), setup: `${frame(5)} ${sketch} ${tool('undo')}.click();`, act: `${tool('redo')}.click();` },
  { name: 'clear the sketches with the bin', when: usable('clear'), setup: `${frame(5)} ${sketch}`, act: `${tool('clear')}.click();` },
  {
    name: 'reset the views with the house',
    when: usable('reset'),
    setup: `${frame(5)} ${q('.panel .pbody')}.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, bubbles: true }));`,
    act: `${tool('reset')}.click(); ${wait(300)}`,
  },
  {
    name: 'show the Timeline view button by a zoom off the keyframes of the camera',
    when: `Object.values(v.scene.panels).some((p) => p.camera === undefined || p.camera.kind === '2d')`,
    setup: `${frame(5)} {
      const s = structuredClone(v.scene);
      for (const p of Object.values(s.panels)) if (p.camera === undefined || p.camera.kind === '2d') p.camera = { kind: '2d', keyframes: [{ at: 0, center: [0, 0], width: 4 }] };
      await v.loadArrays(s, ${memory});
      ${wait(300)}
    }`,
    act: `${q('.panel .pbody')}.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, bubbles: true })); ${wait(300)}
      if (${q('.panel .pbody .follow')}.hidden) throw new Error('the Timeline view button was not shown');`,
  },
  { name: 'arm the zoom tool', when: usable('zoom'), setup: frame(5), act: `${tool('zoom')}.click();` },
  { name: 'cancel the zoom tool with Escape', when: usable('zoom'), setup: `${frame(5)} ${tool('zoom')}.click();`, act: key('Escape') },
  { name: 'cancel the zoom tool with its button', when: usable('zoom'), setup: `${frame(5)} ${tool('zoom')}.click();`, act: `${tool('zoom')}.click();` },
  {
    name: 'zoom a panel to a dragged box',
    when: usable('zoom'),
    setup: `${frame(5)} ${tool('zoom')}.click();`,
    act: `${drag([0.3, 0.3], [0.6, 0.5])} ${wait(300)}`,
  },
  {
    name: 'show the Table tool when a panel gets a table',
    setup: frame(5),
    act: `const t = document.createElement('tycho-table'); v.setTable(t); v.showTable(false);`,
    grows: 'tycho-tool-strip[Tools]',
  },
  {
    name: 'switch the table on with the Table tool',
    setup: `${frame(5)} const t = document.createElement('tycho-table'); v.setTable(t); v.showTable(false);`,
    act: `${tool('table')}.click();`,
  },
  {
    name: 'switch the table off with the Table tool',
    setup: `${frame(5)} const t = document.createElement('tycho-table'); v.setTable(t); v.showTable(false); v.showTable(true);`,
    act: `${tool('table')}.click();`,
  },
  {
    name: 'unfold a row of the table into its sub-rows',
    setup: `${frame(5)} const t = document.createElement('tycho-table'); window.nested = t; t.hideable = true; t.action = { icon: 'bin', label: 'Delete' };
      t.columns = [{ key: 'name', label: 'Transfer', chars: 11 }, { key: 'dv', label: 'Δv [km/s]', format: { decimals: 4 } }, { key: 'tof', label: 'TOF [TU]', format: { decimals: 4 } }];
      t.rows = ['a', 'b', 'c'].map((id, k) => ({ id, values: { name: 'Transfer 0' + k, dv: 0.5 + k, tof: 1 + k },
        children: [{ values: { name: 'Burn 1 · t 0.0000', dv: 0.25, tof: 'coast 1.0000' } }, { values: { name: 'Burn 2 · t 1.0000', dv: 0.25 + k } }] }));
      v.setTable(t); v.showTable(true);`,
    act: `nested.shadowRoot.querySelector('tr[data-id="a"] .chev').click();`,
    grows: 'tycho-table',
  },
  {
    name: 'hide and show every row of the table with the eye of its header',
    setup: `${frame(5)} const t = document.createElement('tycho-table'); window.headed = t; t.hideable = true; t.action = { icon: 'bin', label: 'Delete' };
      t.columns = [{ key: 'name', label: 'Transfer', chars: 11 }, { key: 'dv', label: 'Δv [km/s]', format: { decimals: 4 } }, { key: 'tof', label: 'TOF [TU]', format: { decimals: 4 } }];
      t.rows = ['a', 'b', 'c'].map((id, k) => ({ id, values: { name: 'Transfer 0' + k, dv: 0.5 + k, tof: 1 + k },
        children: [{ values: { name: 'Burn 1 · t 0.0000', dv: 0.25, tof: 'coast 1.0000' } }, { values: { name: 'Burn 2 · t 1.0000', dv: 0.25 + k } }] }));
      v.setTable(t); v.showTable(true);`,
    act: `headed.shadowRoot.querySelector('thead .ey .act').click();`,
  },
  {
    name: 'say a status',
    when: `!!document.querySelector('[slot=status]')`,
    setup: frame(5),
    act: `document.querySelector('[slot=status]').textContent = 'Converged after 12 iterations';`,
  },
  {
    name: 'clear the status',
    when: `!!document.querySelector('[slot=status]')`,
    setup: `${frame(5)} document.querySelector('[slot=status]').textContent = 'Converged after 12 iterations';`,
    act: `document.querySelector('[slot=status]').textContent = '';`,
  },
  {
    name: 'disable the action',
    when: `!!document.querySelector('[slot=action]')`,
    setup: frame(5),
    act: `document.querySelector('[slot=action]').disabled = true;`,
  },
  { name: 'play until the rate shows', setup: frame(5), act: playUntilRate },
  { name: 'play with k', setup: frame(5), act: key('k') },
  { name: 'pause with k', setup: `${frame(5)} ${playUntilRate}`, act: key('k') },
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
  { name: 'move the first slider', when: has('.vars tycho-slider'), setup: frame(5), act: slide(0) },
  { name: 'move the second slider', when: `v.shadowRoot.querySelectorAll('.vars tycho-slider').length > 1`, setup: frame(5), act: slide(1) },
  { name: 'drag a slider across its track', when: visible('.vars tycho-slider'), setup: frame(5), act: dragSlider },
  {
    name: 'type a value into a slider',
    when: `v.shadowRoot.querySelectorAll('.vars tycho-slider').length > 1`,
    setup: frame(5),
    act: `{ const b = ${sliderPart(1, '.box')}; b.focus(); b.value = '999.5'; b.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); }`,
  },
  { name: 'move a slider to its upper end with End', when: has('.vars tycho-slider'), setup: frame(5), act: sliderKey(1, 'End') },
  { name: 'move a slider to its lower end with Home', when: has('.vars tycho-slider'), setup: `${frame(5)} ${sliderKey(1, 'End')}`, act: sliderKey(1, 'Home') },
  {
    name: 'move the first slider from its lower to its upper end, past its widest value, with End',
    when: has('.vars tycho-slider'),
    setup: `${frame(5)} ${sliderKey(0, 'Home')}`,
    act: sliderKey(0, 'End'),
  },
  {
    name: 'move the slider of a panel from its lower to its upper end with End',
    when: has('.pheader tycho-slider'),
    setup: `${frame(5)} ${q('.pheader tycho-slider')}.shadowRoot.querySelector('.thumb').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, composed: true, cancelable: true }));`,
    act: `${q('.pheader tycho-slider')}.shadowRoot.querySelector('.thumb').dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, composed: true, cancelable: true }));`,
  },
  {
    name: 'move the slider of a panel',
    when: has('.pheader tycho-slider'),
    setup: frame(5),
    act: `{ const r = ${q('.pheader tycho-slider')}; r.value = -37.123; r.dispatchEvent(new Event('input', { bubbles: true })); }`,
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
  {
    name: 'leave the time range of the pole-zero pad',
    when: has('.picker'),
    setup: `${frame(5)} ${expandPad}`,
    act: frame('v.scene.clock.frame_count - 1'),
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
  { name: 'press the pencil of a panel', when: usable('pencil'), setup: frame(5), act: `${tool('pencil')}.click();` },
  {
    name: 'release the pencil of a panel',
    when: usable('pencil'),
    setup: `${frame(5)} ${tool('pencil')}.click();`,
    act: `${tool('pencil')}.click();`,
  },
  {
    name: 'press Select of a panel',
    when: usable('select'),
    setup: `${frame(5)} ${tool('pencil')}.click();`,
    act: `${tool('select')}.click(); if (${tool('select')}.getAttribute('aria-pressed') !== 'true') throw new Error('Select was not pressed');`,
  },
  {
    name: 'release Select of a panel',
    when: usable('select'),
    setup: `${frame(5)} ${tool('pencil')}.click(); ${tool('select')}.click();`,
    act: `${tool('select')}.click();`,
  },
  {
    name: 'release the pencil of a panel while Select is pressed',
    when: usable('select'),
    setup: `${frame(5)} ${tool('pencil')}.click(); ${tool('select')}.click();`,
    act: `${tool('pencil')}.click(); if (!${tool('select')}.disabled) throw new Error('Select was not disabled');`,
  },
  { name: 'press the pencil of a panel with the key E', when: usable('pencil'), setup: frame(5), act: key('e') },
  { name: 'release the pencil of a panel with the key E', when: usable('pencil'), setup: `${frame(5)} ${key('e')}`, act: key('e') },
  {
    name: 'show the sketches of a panel from the page',
    when: usable('pencil'),
    setup: frame(5),
    act: `v.setBoardMode(Object.keys(v.state.panels)[0], 'show');`,
  },
  {
    name: 'press the pencil of a panel from the page',
    when: usable('pencil'),
    setup: frame(5),
    act: `v.setBoardMode(Object.keys(v.state.panels)[0], 'sketch');`,
  },
  {
    name: 'disable the pencil of a sketching panel from the page',
    when: usable('pencil'),
    setup: `${frame(5)} ${tool('pencil')}.click();`,
    act: `v.setBoardMode(Object.keys(v.state.panels)[0], 'show', { pencil: false }); ${key('e')} if (!${tool('pencil')}.disabled || ${tool('pencil')}.getAttribute('aria-pressed') !== 'false') throw new Error('the pencil was not disabled');`,
  },
  {
    name: 'enable the pencil of a panel from the page',
    when: usable('pencil'),
    setup: `${frame(5)} v.setBoardMode(Object.keys(v.state.panels)[0], 'show', { pencil: false });`,
    act: `v.setBoardMode(Object.keys(v.state.panels)[0], 'show', { pencil: true }); if (${tool('pencil')}.disabled) throw new Error('the pencil was not enabled');`,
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
  {
    name: 'copy the image with its button',
    when: visible('.cap.export [aria-label="Copy image"]'),
    setup: `${frame(5)} ${clipboard('Promise.resolve()')}`,
    act: copy,
  },
  {
    name: 'copy the image with its button, which the browser refuses',
    when: visible('.cap.export [aria-label="Copy image"]'),
    setup: `${frame(5)} ${clipboard(`Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'))`)}`,
    act: copy,
  },
  {
    name: 'let the message of a copy disappear',
    when: visible('.cap.export [aria-label="Copy image"]'),
    setup: `${frame(5)} ${clipboard('Promise.resolve()')} ${copy}`,
    act: until(`${q('.copynote')}.textContent === ''`),
  },
];

const SLOTTED = [
  'say a status',
  'clear the status',
  'disable the action',
  'enable the undo button of the page by an action',
  'disable the undo button of the page by undo',
  'disable the redo button of the page by redo',
];

const HEADER = `<header style="display: flex; align-items: center; gap: 8px; height: 44px; padding: 0 12px"><h1 style="margin: 0 auto 0 0; font-size: 16px">Page</h1>
<tycho-history-buttons></tycho-history-buttons><button type="button">Send</button><button type="button">Save</button></header>`;

const TITLED = '<tycho-object-menu slot="title"></tycho-object-menu><tycho-history-buttons slot="title"></tycho-history-buttons>';
const LONG = 'Converged after 12 iterations, with a residual of 0.0000012 and a period of 6.2831 TU';

const FOOTER_STATUS: Change[] = [
  { name: 'say a long status', setup: frame(5), act: `document.querySelector('[slot=status]').textContent = '${LONG}';` },
  {
    name: 'clear the long status',
    setup: `${frame(5)} document.querySelector('[slot=status]').textContent = '${LONG}';`,
    act: `document.querySelector('[slot=status]').textContent = '';`,
  },
];

const SIZES = [
  { size: 'desktop', width: 1200, height: 675, mobile: false },
  { size: 'phone', width: 390, height: 844, mobile: true },
  { size: 'phone in landscape', width: 667, height: 375, mobile: true },
] as const;

type Size = { size: string; width: number; height: number; mobile: boolean };

describe.skipIf(chromePath === null)('the layout of a page', () => {
  let chrome: Chrome;
  let dir: string;
  const pages: { page: string; path: string }[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-shift-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    const { scene, data } = await testScene();
    const ends = '<span slot="status" role="status"></span><button slot="action" type="button">Propagate</button>';
    for (const [name, attributes] of [
      ['plain', ' board="main"'],
      ['slide', ' board="main" minimal="slide"'],
      ['minimal', ' board="main" minimal'],
      ['kiosk', ' board="main" kiosk'],
      ['kiosk with its panel headers, picker, and bare colorbars', ' board="main" kiosk="panels picker gradients"'],
    ] as const) {
      writeFileSync(join(dir, `${name}.html`), page(scene, data, attributes));
      pages.push({ page: name, path: join(dir, `${name}.html`) });
    }
    const clockless: Scene = { ...scene, controls: scene.controls!.filter((c) => c.kind !== 'playback' && c.kind !== 'action') };
    delete clockless.steps;
    writeFileSync(join(dir, 'clockless.html'), page(clockless, data, ' board="main" minimal', ends));
    pages.push({ page: 'minimal, without a clock, with the status and the action of the page in the panel', path: join(dir, 'clockless.html') });
    writeFileSync(join(dir, 'footer.html'), page(scene, data, ' board="main"', ends));
    const headedPage = page(scene, data, ' board="main"')
      .replace(
        'tycho-viewer { display: block; width: 100%; height: 100%; }',
        'body { display: flex; flex-direction: column; } tycho-viewer { display: block; flex: 1; min-height: 0; }',
      )
      .replace('<body>\n', `<body>\n${HEADER}`);
    writeFileSync(join(dir, 'headed.html'), headedPage);
    pages.push({ page: 'with the undo and redo buttons of the page in a header', path: join(dir, 'headed.html') });
    writeFileSync(join(dir, 'titled.html'), page(scene, data, ' board="main"', TITLED));
    for (const p of (process.env.TYCHO_LAYOUT_PAGES ?? '').split(',').filter((p) => p !== '')) pages.push({ page: p, path: resolve(p) });
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  async function open(path: string, s: Size): Promise<void> {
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
      localStorage.clear();
      v.shadowRoot.querySelector('[aria-label="Reset scene"]').click();
      v.pause();
      await document.fonts.ready;
      for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
    })()`);
  }

  const frames = `for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));`;

  async function offenders(path: string, s: Size, changes: readonly Change[] = CHANGES): Promise<{ found: string[]; skipped: string[] }> {
    const found: string[] = [];
    const skipped: string[] = [];
    for (const c of changes) {
      await open(path, s);
      if (c.when !== undefined && !(await chrome.evaluate<boolean>(c.when))) {
        skipped.push(c.name);
        continue;
      }
      await chrome.evaluate(`(async () => {
        ${c.setup ?? ''} ${frames} ${wait(100)}
        await Promise.all([...document.getAnimations(), ...v.shadowRoot.getAnimations()].map((a) => a.finished.catch(() => {})));
        ${frames} audit.snap();
      })()`);
      if (typeof c.act === 'string') await chrome.evaluate(`(async () => { ${c.act} })()`);
      else await c.act(chrome);
      const out = await chrome.evaluate<Offender[]>(`(async () => { ${frames} return audit.diff(); })()`);
      for (const o of out) {
        const line = `${o.element} moved by (${o.dx}, ${o.dy}) and resized by (${o.dw}, ${o.dh})`;
        const grown = c.grows !== undefined && o.element.endsWith(c.grows) && o.dx === 0 && o.dy === 0 && o.dw >= 0 && o.dh >= 0 && o.dw + o.dh > 0;
        if (!grown) found.push(`${c.name}: ${line}`);
      }
    }
    return { found, skipped };
  }

  const STRIP = `(() => {
    const strip = v.toolStrip;
    const panel = strip.parentElement.getBoundingClientRect();
    const header = strip.parentElement.querySelector('.pheader').getBoundingClientRect();
    const buttons = strip.toolIds.map((id) => strip.button(id)).filter((b) => !b.hidden);
    const faults = [];
    const boxes = buttons.map((b) => ({ name: b.getAttribute('aria-label'), r: b.getBoundingClientRect() }));
    boxes.forEach((a, i) => {
      if (a.r.left < panel.left || a.r.right > panel.right || a.r.top < header.bottom || a.r.bottom > panel.bottom) faults.push(a.name + ' leaves its panel');
      if (a.r.width < 24 || a.r.height < 24) faults.push(a.name + ' is smaller than 24 px');
      for (const b of boxes.slice(i + 1)) {
        if (a.r.left < b.r.right && b.r.left < a.r.right && a.r.top < b.r.bottom && b.r.top < a.r.bottom) faults.push(a.name + ' overlaps ' + b.name);
      }
    });
    return { panel: strip.parentElement.dataset.id, tools: boxes.map((b) => b.name), faults };
  })()`;

  for (const s of [SIZES[1], { size: 'wide desktop', width: 1440, height: 900, mobile: false }] as const) {
    it(`keeps the status of the footer on one line beside the action, at the size of a ${s.size}`, async () => {
      const { found } = await offenders(join(dir, 'footer.html'), s, FOOTER_STATUS);
      expect(found).toEqual([]);
    }, 120000);
  }

  for (const s of SIZES) {
    it(`keeps the tools of the strip in the top left panel, below its header, without an overlap, at the size of a ${s.size}`, async () => {
      await open(pages[0]!.path, s);
      const first = await chrome.evaluate<string>(`Object.keys(v.state.panels)[0]`);
      const sound = { panel: first, tools: ['Sketch (E)', 'Select', 'Undo', 'Redo', 'Clear', 'Reset views (F)', 'Zoom to a box'], faults: [] };
      expect(await chrome.evaluate(`(async () => { ${frames} return ${STRIP}; })()`)).toEqual(sound);
      await chrome.evaluate(`${tool('pencil')}.click()`);
      expect(await chrome.evaluate(`(async () => { ${frames} return ${STRIP}; })()`)).toEqual(sound);
    }, 60000);

    it(`does not move any part of the page when another part changes, at the size of a ${s.size}`, async () => {
      const report: Record<string, string[]> = {};
      for (const p of pages) {
        const { found, skipped } = await offenders(p.path, s);
        report[p.page] = found;
        if (p.page === 'plain') expect(skipped.filter((name) => !SLOTTED.includes(name))).toEqual([]);
        if (p.page.startsWith('with the undo')) expect(skipped.filter((name) => SLOTTED.slice(3).includes(name))).toEqual([]);
      }
      expect(report).toEqual(Object.fromEntries(pages.map((p) => [p.page, []])));
    }, 600000);
  }

  for (const s of [
    { size: 'desktop of 1440 by 900', width: 1440, height: 900, mobile: false },
    { size: 'phone of 390 by 844', width: 390, height: 844, mobile: true },
  ]) {
    it(`does not move any part of the page when the undo and redo buttons beside the title of the viewer are enabled or disabled, at the size of a ${s.size}`, async () => {
      const history = CHANGES.filter((c) => SLOTTED.slice(3).includes(c.name));
      expect(await offenders(join(dir, 'titled.html'), s, history)).toEqual({ found: [], skipped: [] });
    }, 120000);
  }
});

describe.skipIf(chromePath === null)('the parts that a kiosk page keeps', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-kiosk-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    const { scene, data } = await testScene();
    writeFileSync(join(dir, 'kiosk.html'), page(scene, data, ' kiosk'));
    writeFileSync(join(dir, 'parts.html'), page(scene, data, ' kiosk="panels picker gradients"'));
    writeFileSync(join(dir, 'phone.html'), page(scene, data, ' minimal="slide" kiosk-phone="gradients"'));
    writeFileSync(join(dir, 'parted.html'), page(scene, data, ' kiosk').replace('</style>', 'tycho-viewer::part(colorbars) { display: none; }\n</style>'));
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  interface Parts {
    playing: boolean;
    bars: boolean[];
    headers: boolean[];
    tools: boolean;
    picker: boolean;
    collapsed: boolean;
    overlap: boolean;
    inside: boolean;
    barText: boolean;
    gradient: boolean;
    scroll: boolean;
    parts: (string | null)[];
  }

  async function parts(name: string, width: number, height: number, mobile: boolean): Promise<Parts> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, name)}` });
    return chrome.evaluate<Parts>(`(async () => {
      const t0 = Date.now();
      while (!document.querySelector('tycho-viewer')?.state) {
        if (Date.now() - t0 > 30000) throw new Error('the viewer did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      const v = document.querySelector('tycho-viewer');
      const playing = v.playing;
      v.pause();
      v.store.setFrame(5);
      for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
      await new Promise((r) => setTimeout(r, 300));
      const q = (sel) => v.shadowRoot.querySelector(sel);
      const all = (sel) => [...v.shadowRoot.querySelectorAll(sel)];
      const shown = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
      const box = (e) => e.getBoundingClientRect();
      const picker = q('.picker');
      const area = box(q('.panel-area'));
      const p = box(picker);
      const host = box(v);
      return {
        playing,
        bars: ['header', '.stats', 'footer'].map((sel) => shown(q(sel))),
        headers: all('.pheader').map(shown),
        tools: all('.pheader [aria-label="Reset view"], .pheader [aria-label="Close panel"], .pheader .handle select').every(shown),
        picker: shown(picker),
        collapsed: picker.classList.contains('collapsed'),
        overlap: p.left < area.right && area.left < p.right && p.top < area.bottom && area.top < p.bottom,
        inside: p.left >= host.left && p.right <= host.right && p.top >= host.top && p.bottom <= host.bottom,
        barText: all('.cbar-t, .cbar-n').some(shown),
        gradient: all('.cbar-g').some(shown),
        scroll: document.documentElement.scrollHeight > innerHeight,
        parts: all('.cbars').map((e) => e.getAttribute('part')),
      };
    })()`);
  }

  it('hides every part but the panels on a plain kiosk page, and plays at once', async () => {
    const got = await parts('kiosk.html', 1024, 576, false);
    expect([got.playing, got.bars, got.headers, got.picker, got.barText, got.gradient]).toEqual([
      true,
      [false, false, false],
      [false, false],
      false,
      true,
      true,
    ]);
  });

  it('keeps the panel headers, the picker beside the panels, and the bare gradients of the colorbars named by its tokens on a desktop', async () => {
    const got = await parts('parts.html', 1024, 576, false);
    expect(got).toMatchObject({ playing: true, bars: [false, false, false], headers: [true, true], tools: true, picker: true, collapsed: false });
    expect([got.overlap, got.inside, got.barText, got.gradient]).toEqual([false, true, false, true]);
  });

  it('keeps the picker collapsed over the panels in the 16:9 frame of a phone', async () => {
    const got = await parts('parts.html', 390, 219, true);
    expect(got).toMatchObject({ playing: true, bars: [false, false, false], headers: [true, true], picker: true, collapsed: true, inside: true });
  });

  it('names the colorbars of each panel after its declared panel, so that the page hides them with ::part', async () => {
    expect((await parts('kiosk.html', 1024, 576, false)).parts).toEqual(['colorbars colorbars-main', 'colorbars colorbars-main']);
    expect((await parts('parted.html', 1024, 576, false)).gradient).toBe(false);
  });

  it('is a kiosk with the parts named by kiosk-phone on a phone, and keeps its minimal bars elsewhere', async () => {
    const desk = await parts('phone.html', 1024, 576, false);
    expect([desk.bars[0], desk.bars[2], desk.headers, desk.barText]).toEqual([true, true, [true, true], true]);
    const phone = await parts('phone.html', 390, 219, true);
    expect(phone).toMatchObject({
      playing: true,
      bars: [false, false, false],
      headers: [false, false],
      picker: false,
      barText: false,
      gradient: true,
      scroll: false,
    });
  });
});
