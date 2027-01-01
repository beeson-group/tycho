import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { colorCode, PALETTES } from '../src/runtime/colors';
import { plainLabel } from '../src/runtime/math';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the legend needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const SIZES = [
  { name: 'a desktop', width: 1280, height: 800, mobile: false },
  { name: 'a phone', width: 390, height: 844, mobile: true },
];

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>html, body { margin: 0; height: 100%; background: #000; } tycho-viewer { display: block; width: 100vw; height: 100vh; }</style>
<script src="tycho.js"></script></head><body><tycho-viewer theme="dark"></tycho-viewer><script>
const viewer = document.querySelector('tycho-viewer');
const SAMPLES = 181;
const orbit = (radius) => {
  const positions = new Float64Array(3 * SAMPLES);
  for (let i = 0; i < SAMPLES; i++) {
    const th = (2 * Math.PI * i) / (SAMPLES - 1);
    positions[3 * i] = radius * Math.cos(th);
    positions[3 * i + 1] = radius * Math.sin(th);
    positions[3 * i + 2] = 0.2 * radius * Math.sin(2 * th);
  }
  return { data: positions, shape: [SAMPLES, 3] };
};
const time = Float64Array.from({ length: SAMPLES }, (_, i) => i);
const set = (name) => ({ frame: 'a', trajectories: 1, offsets: 'offsets', positions: name + '/positions', channels: { time: { array: 'time' } } });
const scene = {
  format: 'tycho-scene', version: '0.6', title: 'Legend',
  frames: { a: {} },
  trajectory_sets: { near: set('near'), far: set('far') },
  inputs: { show_near: { kind: 'toggle', default: true, scope: 'shared' }, show_far: { kind: 'toggle', default: true, scope: 'shared' } },
  clock: { mode: 'fraction', channels: ['time'], frame_count: 120 },
  panels: {
    main: {
      frame: 'a', camera: { kind: '3d' }, reference: { sets: { set: 'near' }, member: { index: 0 } },
      layers: [
        { kind: 'trajectories', sets: { set: 'near' }, members: 'all', color: '#ffffff', width: 2, visible: { input: 'show_near' } },
        { kind: 'trajectories', sets: { set: 'far' }, members: 'all', color: '#808080', width: 1, visible: { input: 'show_far' } },
      ],
    },
  },
  overlays: [{
    kind: 'legend', at: [0.98, 0.1], align: 'end', baseline: 'top',
    entries: [
      { label: 'Near orbit', line: { color: '#ffffff', width: 2 }, toggle: 'show_near' },
      { label: 'Far orbit', line: { color: '#808080', dash: [4, 3] }, toggle: 'show_far' },
      { label: 'Reference', marker: { shape: 'diamond', color: '#f0a050' } },
    ],
  }],
  initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
};
const frame = () => new Promise((r) => requestAnimationFrame(r));
window.events = [];
for (const type of ['tycho-legend-toggle', 'tycho-legend-collapse', 'tycho-legend-remove']) document.addEventListener(type, (e) => events.push({ type, detail: e.detail }));
const ready = (async () => {
  await viewer.loadArrays(scene, { offsets: Uint32Array.of(0, SAMPLES), 'near/positions': orbit(1), 'far/positions': orbit(3), time });
  viewer.pause();
  await document.fonts.ready;
  for (let i = 0; i < 3; i++) await frame();
})();
const legends = () => [...viewer.shadowRoot.querySelectorAll('tycho-legend')];
const sceneLegend = () => viewer.shadowRoot.querySelector('.panel-area > tycho-legend');
const panelLegend = () => viewer.shadowRoot.querySelector('.preadout > tycho-legend');
const entry = (legend, label) => [...legend.shadowRoot.querySelectorAll('.row')].find((r) => r.textContent === label);
function parts() {
  const holders = [...viewer.shadowRoot.querySelectorAll('.preadout, .panel-area')];
  return [...viewer.shadowRoot.querySelectorAll('*')]
    .filter((e) => e.tagName !== 'STYLE' && e.tagName !== 'TYCHO-LEGEND' && !holders.some((h) => e.contains(h)) && e.getClientRects().length > 0)
    .map((e) => { const r = e.getBoundingClientRect(); return [e.tagName, e.className, Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join(' '); });
}
const TOOL = [
  { id: 'orbit', label: 'Orbit', line: { color: 'var(--fg)', width: 2 } },
  { id: 'family', label: 'Catalog family, L1 Lyapunov', colormap: { name: ['#011959', '#3c6d56', '#ca923e', '#fdb4b4'], range: [0, 0.65] } },
  { id: 'burns', label: 'Burns', points: ['#ffffff', '#808080'] },
];
</script></body></html>`;

const CORPUS = fileURLToPath(new URL('../../spec/conformance/legend-toggles/', import.meta.url));
const CORPUS_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>html, body { margin: 0; height: 100%; background: #000; } tycho-viewer { display: block; width: 100vw; height: 100vh; }</style>
<script src="tycho.js"></script></head><body><script>
const scene = ${readFileSync(join(CORPUS, 'scene.tys'), 'utf-8')};
const change = JSON.parse(decodeURIComponent(location.hash.slice(1)) || '{}');
const overlay = scene.overlays[0];
Object.assign(overlay, change.overlay ?? {});
(change.entries ?? []).forEach((e, i) => Object.assign(overlay.entries[i], e));
const viewer = document.createElement('tycho-viewer');
viewer.setAttribute('theme', 'dark');
for (const [kind, text] of [['scene', btoa(JSON.stringify(scene))], ['data', '${readFileSync(join(CORPUS, 'data.tyd')).toString('base64')}']]) {
  const block = Object.assign(document.createElement('script'), { type: 'application/octet-stream', textContent: text });
  Object.assign(block.dataset, { tycho: kind, encoding: 'base64' });
  viewer.append(block);
}
document.body.append(viewer);
const sceneLegend = () => viewer.shadowRoot?.querySelector('.panel-area > tycho-legend') ?? null;
const box = (e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
const rows = () => [...sceneLegend().shadowRoot.querySelectorAll('.row')].map((r) => ({ row: box(r), sample: box(r.querySelector('canvas')), label: box(r.querySelector('.lb')),
  pad: parseFloat(getComputedStyle(r.querySelector('.lb')).paddingLeft) }));
function pixels(i) {
  const c = sceneLegend().shadowRoot.querySelectorAll('.row canvas')[i];
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  const at = (x, y) => [...d.slice(4 * (y * c.width + x), 4 * (y * c.width + x) + 4)];
  const mid = Math.floor(c.height / 2);
  const across = Array.from({ length: c.width }, (_, x) => at(x, mid)).filter((p) => p[3] > 0).length;
  return { width: c.width, height: c.height, center: at(Math.floor(c.width / 2), mid), across, row: Array.from({ length: c.width }, (_, x) => at(x, mid)) };
}
</script></body></html>`;

describe.skipIf(chromePath === null)('the legend <tycho-legend>', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-legend-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'legend.html'), PAGE);
    writeFileSync(join(dir, 'corpus.html'), CORPUS_PAGE);
    chrome = await Chrome.launch(chromePath!);
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const frames = () => chrome.evaluate(`(async () => { for (let i = 0; i < 3; i++) await frame(); })()`);

  async function open(size: (typeof SIZES)[number]): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: size.mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: size.mobile, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'legend.html')}` });
    await chrome.evaluate(`new Promise((r) => { const t = () => (typeof ready === 'object' ? r(1) : setTimeout(t, 30)); t(); })`);
    await chrome.evaluate(`ready`);
    expect(await chrome.evaluate<boolean>('sceneLegend().collapsed'), 'a legend of the scene starts collapsed on a phone only').toBe(size.mobile);
    if (size.mobile) await chrome.evaluate(`sceneLegend().shadowRoot.querySelector('.head').click()`);
    await frames();
  }

  const center = (expr: string) =>
    chrome.evaluate<[number, number]>(`(() => { const r = (${expr}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);

  async function press(size: (typeof SIZES)[number], expr: string): Promise<void> {
    const [x, y] = await center(expr);
    if (size.mobile) {
      await chrome.touchTap(x, y);
    } else {
      await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    }
    await frames();
  }

  const parts = () => chrome.evaluate<string[]>('parts()');

  it.each(SIZES)('displays the legend of the scene as hide/show buttons of at least 24 px, and an entry without a toggle as text, on $name', async (size) => {
    await open(size);
    const rows = await chrome.evaluate<{ tag: string; text: string; pressed: string | null; h: number; w: number; sample: boolean }[]>(`(() =>
      [...sceneLegend().shadowRoot.querySelectorAll('.row')].map((r) => {
        const b = r.getBoundingClientRect();
        return { tag: r.tagName, text: r.textContent, pressed: r.getAttribute('aria-pressed'), h: b.height, w: b.width, sample: !!r.querySelector('canvas') };
      }))()`);
    expect(rows.map(({ tag, text, pressed, sample }) => ({ tag, text, pressed, sample }))).toEqual([
      { tag: 'BUTTON', text: 'Near orbit', pressed: 'true', sample: true },
      { tag: 'BUTTON', text: 'Far orbit', pressed: 'true', sample: true },
      { tag: 'DIV', text: 'Reference', pressed: null, sample: true },
    ]);
    for (const r of rows) expect(Math.min(r.h, r.w)).toBeGreaterThanOrEqual(24);
    const group = await chrome.evaluate<{ role: string | null; label: string | null; expanded: string | null }>(`(() => {
      const box = sceneLegend().shadowRoot.querySelector('.lg');
      return { role: box.getAttribute('role'), label: box.getAttribute('aria-label'), expanded: box.querySelector('.head').getAttribute('aria-expanded') };
    })()`);
    expect(group).toEqual({ role: 'group', label: 'Legend', expanded: 'true' });
  });

  it.each(SIZES)('sets the toggle of an entry with a press, shows the crossed-out eye, and moves no other part, on $name', async (size) => {
    await open(size);
    const before = await parts();
    const legendBefore = await chrome.evaluate<number[]>(`(() => { const r = sceneLegend().getBoundingClientRect(); return [r.right, r.top]; })()`);
    for (const shown of [false, true]) {
      await press(size, `entry(sceneLegend(), 'Far orbit')`);
      const now = await chrome.evaluate<{ input: boolean; pressed: string; eye: boolean; drawn: number }>(`(() => {
        const r = entry(sceneLegend(), 'Far orbit');
        const drawn = [...viewer.renderer.panels.get('p1').draws.values()].filter((d) => d.group.visible).length;
        return { input: viewer.state.inputs.show_far, pressed: r.getAttribute('aria-pressed'), eye: !!r.querySelector('svg.i-eyeOff'), drawn };
      })()`);
      expect(now).toEqual({ input: shown, pressed: String(shown), eye: !shown, drawn: shown ? 2 : 1 });
      expect(await parts()).toEqual(before);
      expect(await chrome.evaluate<number[]>(`(() => { const r = sceneLegend().getBoundingClientRect(); return [r.right, r.top]; })()`)).toEqual(legendBefore);
    }
  });

  it.each(SIZES)('collapses and expands from its title without moving another part, on $name', async (size) => {
    await open(size);
    const before = await parts();
    for (const collapsed of [true, false]) {
      await press(size, `sceneLegend().shadowRoot.querySelector('.head')`);
      const state = await chrome.evaluate<{ collapsed: boolean; rows: number; expanded: string }>(`(() => ({
        collapsed: sceneLegend().collapsed,
        rows: [...sceneLegend().shadowRoot.querySelectorAll('.row')].filter((r) => r.getClientRects().length > 0).length,
        expanded: sceneLegend().shadowRoot.querySelector('.head').getAttribute('aria-expanded'),
      }))()`);
      expect(state).toEqual({ collapsed, rows: collapsed ? 0 : 3, expanded: String(!collapsed) });
      expect(await parts()).toEqual(before);
    }
  });

  it('sets a toggle from the keyboard with Space and Enter', async () => {
    await open(SIZES[0]!);
    await chrome.evaluate(`entry(sceneLegend(), 'Near orbit').focus()`);
    for (const [key, shown] of [
      [' ', false],
      ['Enter', true],
    ] as const) {
      const code = key === ' ' ? 'Space' : 'Enter';
      const keyCode = key === ' ' ? 32 : 13;
      await chrome.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, text: key === 'Enter' ? '\r' : ' ' });
      await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode });
      await frames();
      expect(await chrome.evaluate<boolean>(`viewer.state.inputs.show_near`)).toBe(shown);
    }
    expect(await chrome.evaluate<string>(`sceneLegend().shadowRoot.activeElement?.textContent`)).toBe('Near orbit');
  });

  it.each(SIZES)(
    'shows the legend of a page at the bottom left of its panel, sends its presses, and moves no other part as entries come and go, on $name',
    async (size) => {
      await open(size);
      const before = await parts();
      await chrome.evaluate(`viewer.setLegend('p1', TOOL)`);
      await frames();
      expect(await parts()).toEqual(before);
      const place = await chrome.evaluate<{ left: number; bottom: number }>(`(() => {
      const p = viewer.shadowRoot.querySelector('.panel .pbody').getBoundingClientRect(), r = panelLegend().getBoundingClientRect();
      return { left: r.left - p.left, bottom: p.bottom - r.bottom };
    })()`);
      expect(place.left).toBeGreaterThanOrEqual(0);
      expect(place.left).toBeLessThan(20);
      expect(place.bottom).toBeGreaterThanOrEqual(0);
      expect(place.bottom).toBeLessThan(20);
      if (size.mobile) await press(size, `panelLegend().shadowRoot.querySelector('.head')`);
      await press(size, `entry(panelLegend(), 'Burns')`);
      expect(await chrome.evaluate(`events.filter((e) => e.type === 'tycho-legend-toggle').map((e) => e.detail)`)).toEqual([
        { panel: 'p1', id: 'burns', hidden: true },
      ]);
      expect(await chrome.evaluate<boolean>(`!!entry(panelLegend(), 'Burns').querySelector('svg.i-eyeOff')`)).toBe(true);
      const withThree = await parts();
      const corner = `(() => { const r = panelLegend().getBoundingClientRect(); return [Math.round(r.left), Math.round(r.bottom)]; })()`;
      const at = await chrome.evaluate<number[]>(corner);
      await chrome.evaluate(`viewer.setLegend('p1', TOOL.slice(0, 2))`);
      await frames();
      expect(await parts()).toEqual(withThree);
      expect(await chrome.evaluate<number[]>(corner)).toEqual(at);
      await chrome.evaluate(`viewer.setLegend('p1', [...TOOL, { id: 'members', label: 'Family members', colors: ['#204060', '#60a0c0'] }])`);
      await frames();
      expect(await parts()).toEqual(withThree);
      expect(await chrome.evaluate<number[]>(corner)).toEqual(at);
      await press(size, `panelLegend().shadowRoot.querySelector('.head')`);
      expect(await parts()).toEqual(withThree);
      expect(await chrome.evaluate<number[]>(corner)).toEqual(at);
      await chrome.evaluate(`viewer.setLegend('p1', null)`);
      await frames();
      expect(await chrome.evaluate<boolean>(`panelLegend() === null`)).toBe(true);
      expect(await parts()).toEqual(before);
    },
  );

  it.each(SIZES)(
    'starts the legend of a page collapsed on a phone only, and keeps the choice of the user when the entries are given again, on $name',
    async (size) => {
      await open(size);
      await chrome.evaluate(`viewer.setLegend('p1', TOOL)`);
      await frames();
      expect(await chrome.evaluate<boolean>('panelLegend().collapsed')).toBe(size.mobile);
      await press(size, `panelLegend().shadowRoot.querySelector('.head')`);
      await chrome.evaluate(`viewer.setLegend('p1', TOOL.slice(0, 2))`);
      await frames();
      expect(await chrome.evaluate<boolean>('panelLegend().collapsed')).toBe(!size.mobile);
    },
  );

  it.each(SIZES)('keeps the stored entry and the toggle of the scene as they were when the page cancels a press, on $name', async (size) => {
    await open(size);
    await chrome.evaluate(`viewer.setLegend('p1', TOOL)`);
    await frames();
    if (size.mobile) await press(size, `panelLegend().shadowRoot.querySelector('.head')`);
    await chrome.evaluate(`window.cancel = (e) => e.preventDefault(); document.addEventListener('tycho-legend-toggle', cancel)`);
    await press(size, `entry(panelLegend(), 'Burns')`);
    await press(size, `entry(sceneLegend(), 'Far orbit')`);
    await chrome.evaluate(`document.removeEventListener('tycho-legend-toggle', cancel)`);
    const now = await chrome.evaluate<{ stored: boolean | undefined; eye: boolean; input: boolean; pressed: string }>(`(() => ({
      stored: viewer.legends.get('p1').entries.find((e) => e.id === 'burns').hidden,
      eye: !!entry(panelLegend(), 'Burns').querySelector('svg.i-eyeOff'),
      input: viewer.state.inputs?.show_far ?? true,
      pressed: entry(sceneLegend(), 'Far orbit').getAttribute('aria-pressed'),
    }))()`);
    expect(now).toEqual({ stored: undefined, eye: false, input: true, pressed: 'true' });
    await press(size, `entry(panelLegend(), 'Burns')`);
    expect(await chrome.evaluate<boolean>(`viewer.legends.get('p1').entries.find((e) => e.id === 'burns').hidden`)).toBe(true);
  });

  async function corpus<T>(change: object, expr: string): Promise<T> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: false, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: 'about:blank' });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'corpus.html')}#${encodeURIComponent(JSON.stringify(change))}` });
    return chrome.evaluate<T>(`(async () => {
      for (let t = 0; t < 400 && !(typeof sceneLegend === 'function' && sceneLegend()?.shadowRoot.querySelector('.row canvas')); t++) await new Promise((r) => setTimeout(r, 25));
      await document.fonts.ready;
      for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
      return ${expr};
    })()`);
  }

  type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number };
  type Row = { row: Box; sample: Box; label: Box; pad: number };
  type Pixels = { width: number; height: number; center: number[]; across: number; row: number[][] };
  const red = (p: number[]) => p[3]! > 200 && p[0]! > 200 && p[1]! < 80 && p[2]! < 80;

  it('lays the entries of a scene legend out in all of them per row by default, and in the columns of columns, filled from the top down', async () => {
    const one = await corpus<Row[]>({}, 'rows()');
    expect(one.map((r) => Math.round(r.row.top))).toEqual(one.map(() => Math.round(one[0]!.row.top)));
    expect(one[1]!.row.left).toBeGreaterThan(one[0]!.row.right - 1);
    const two = await corpus<Row[]>({ overlay: { columns: 2 } }, 'rows()');
    expect(two[1]!.row.left).toBeCloseTo(two[0]!.row.left, 0);
    expect(two[1]!.row.top).toBeGreaterThan(two[0]!.row.top + 20);
    const second = two[Math.ceil(two.length / 2)]!;
    expect(second.row.top).toBeCloseTo(two[0]!.row.top, 0);
    expect(second.row.left).toBeGreaterThan(two[0]!.row.right - 1);
    const lines = await corpus<Row[]>({ overlay: { columns: 1 } }, 'rows()');
    expect(new Set(lines.map((r) => Math.round(r.row.left))).size).toBe(1);
  }, 30000);

  it('spaces the columns of a scene legend by column_spacing in units of its size', async () => {
    for (const spacing of [1, 3]) {
      const rows = await corpus<Row[]>({ overlay: { size: 10, column_spacing: spacing } }, 'rows()');
      expect(rows[1]!.row.left - rows[0]!.row.right).toBeCloseTo(10 * spacing, 0);
    }
  }, 30000);

  it('displays the samples of a scene legend handle_length long, in units of its size', async () => {
    const rows = await corpus<Row[]>({ overlay: { size: 10, handle_length: 4 } }, 'rows()');
    expect(rows.map((r) => r.sample.width)).toEqual(rows.map(() => 40));
  }, 30000);

  it('keeps the gap handle_pad, in units of its size, between a sample of a scene legend and its label', async () => {
    const rows = await corpus<Row[]>({ overlay: { size: 10, handle_pad: 1.5 } }, 'rows()');
    expect(rows.map((r) => r.pad)).toEqual(rows.map(() => 15));
  }, 30000);

  it('displays the marker of a scene legend entry size CSS pixels wide', async () => {
    const small = await corpus<Pixels>({}, 'pixels(0)');
    const large = await corpus<Pixels>({ entries: [{ marker: { shape: 'disc', color: '#ffffff', size: 16 } }] }, 'pixels(0)');
    expect(large.across).toBeGreaterThan(30);
    expect(large.across).toBeLessThan(36);
    expect(large.across).toBeGreaterThan(small.across + 10);
  }, 30000);

  it('outlines the marker of a scene legend entry in edge, edge_width CSS pixels wide', async () => {
    const thin = await corpus<Pixels>({ entries: [{ marker: { color: '#ffffff', edge: '#ff0000', edge_width: 1, size: 12 } }] }, 'pixels(0)');
    const thick = await corpus<Pixels>({ entries: [{ marker: { color: '#ffffff', edge: '#ff0000', edge_width: 3, size: 12 } }] }, 'pixels(0)');
    expect(thin.center.slice(0, 3)).toEqual([255, 255, 255]);
    expect(thin.row.filter(red).length).toBeGreaterThan(0);
    expect(thick.row.filter(red).length).toBeGreaterThan(thin.row.filter(red).length + 2);
  }, 30000);

  it('displays the marker of a scene legend entry at its opacity', async () => {
    const half = await corpus<Pixels>({ entries: [{ marker: { color: '#ffffff', opacity: 0.4 } }] }, 'pixels(0)');
    expect(half.center[3]).toBeGreaterThan(90);
    expect(half.center[3]).toBeLessThan(115);
  }, 30000);

  it('displays the marker of a scene legend entry on its line when the entry has both', async () => {
    const both = await corpus<Pixels>({ entries: [{ line: { color: '#00ff00' }, marker: { color: '#ffffff', size: 6 } }] }, 'pixels(0)');
    expect(both.row[4]!.slice(0, 2)).toEqual([0, 255]);
    expect(both.center.slice(0, 3)).toEqual([255, 255, 255]);
  }, 30000);

  it('displays a line with band as a round-capped band 8 px wide, and a line with heads with that many arrowheads at its middle', async () => {
    await open(SIZES[0]);
    await chrome.evaluate(`viewer.setLegend('p1', [
      { id: 'band', label: 'Band', line: { color: '#ffffff', width: 2, opacity: 0.4, band: true } },
      { id: 'one', label: 'One', line: { color: '#ffffff', width: 2, heads: 1 } },
      { id: 'two', label: 'Two', line: { color: '#ffffff', width: 2, heads: 2 } },
      { id: 'plain', label: 'Plain', line: { color: '#ffffff', width: 2 } },
    ])`);
    await frames();
    const columns = await chrome.evaluate<
      { tall: number; alpha: number; ends: number[] }[]
    >(`[...panelLegend().shadowRoot.querySelectorAll('.row canvas')].map((c) => {
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, k = c.width / parseFloat(c.style.width);
      const tall = (x) => Array.from({ length: c.height }, (_, y) => d[4 * (y * c.width + x) + 3]).filter((a) => a > 0).length / k;
      return { tall: Array.from({ length: c.width }, (_, x) => tall(x)).filter((t) => t > 4).length / k, alpha: d[4 * (Math.floor(c.height / 2) * c.width + Math.floor(c.width / 2)) + 3],
        ends: [tall(Math.floor(0.5 * k)), tall(Math.round(c.width / 2))] };
    })`);
    const [band, one, two, plain] = columns;
    expect(band!.ends[1]).toBeGreaterThanOrEqual(7.5);
    expect(band!.ends[0]).toBeLessThan(band!.ends[1] - 1);
    expect(band!.alpha).toBeGreaterThan(90);
    expect(band!.alpha).toBeLessThan(115);
    expect(plain!.tall).toBe(0);
    expect(one!.tall).toBeGreaterThan(2);
    expect(two!.tall).toBeGreaterThanOrEqual(2 * one!.tall);
  }, 30000);

  it('keeps the camera that the person turned when an entry hides and shows a layer', async () => {
    await open(SIZES[0]!);
    const path = [
      [500, 400],
      [540, 420],
      [580, 440],
    ];
    await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: path[0]![0], y: path[0]![1], button: 'left', buttons: 1, clickCount: 1 });
    for (const [x, y] of path.slice(1)) await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: path[2]![0], y: path[2]![1], button: 'left', buttons: 0, clickCount: 1 });
    const pose = `(async () => {
      for (let i = 0; i < 3; i++) await frame();
      const c = viewer.renderer.panels.get('p1').camera;
      return [...c.position.toArray(), ...c.quaternion.toArray(), c.zoom].map((x) => x.toPrecision(9)).join();
    })()`;
    const moved = await chrome.evaluate<string>(pose);
    for (const shown of [false, true]) {
      await press(SIZES[0]!, `entry(sceneLegend(), 'Far orbit')`);
      expect({ shown, pose: await chrome.evaluate<string>(pose) }).toEqual({ shown, pose: moved });
    }
  });

  it.each(SIZES)(
    'shows the entries of a group of the page under its heading below those of the scene, each a hide/show button with a remove button, and moves no other part, on $name',
    async (size) => {
      await open(size);
      const before = await parts();
      const rowsBefore = await chrome.evaluate<number[][]>(
        `[...sceneLegend().shadowRoot.querySelectorAll('.row')].map((r) => { const b = r.getBoundingClientRect(); return [b.left, b.top, b.width]; })`,
      );
      await chrome.evaluate(`viewer.setLegendGroup('Objects', [
        { id: 'o1', label: '9n3c1h8a', line: { color: '#ff8a3d', dash: [5, 4] }, removable: true },
      ])`);
      await frames();
      const drawn = await chrome.evaluate<{ texts: string[]; remove: { label: string | null; w: number; h: number }; rows: number[][] }>(`(() => {
        const root = sceneLegend().shadowRoot;
        const texts = [...root.querySelectorAll('.rows > *, .groups > *')].map((e) => e.textContent);
        const x = root.querySelector('.rm'), b = x.getBoundingClientRect();
        const rows = [...root.querySelectorAll('.row')].slice(0, 3).map((r) => { const q = r.getBoundingClientRect(); return [q.left, q.top, q.width]; });
        return { texts, remove: { label: x.getAttribute('aria-label'), w: b.width, h: b.height }, rows };
      })()`);
      expect(drawn.texts).toEqual(['Near orbit', 'Far orbit', 'Reference', 'Objects', '9n3c1h8a']);
      expect(drawn.remove.label).toBe('Remove 9n3c1h8a');
      expect(Math.min(drawn.remove.w, drawn.remove.h)).toBeGreaterThanOrEqual(24);
      expect(drawn.rows.map((r) => [r[0], r[1]])).toEqual(rowsBefore.map((r) => [r[0], r[1]]));
      expect(await parts()).toEqual(before);
      const object = `entry(sceneLegend(), '9n3c1h8a')`;
      const legendBox = `(() => { const r = sceneLegend().getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()`;
      const shown = await chrome.evaluate<number[]>(legendBox);
      for (const on of [false, true]) {
        const sent = await chrome.evaluate<number>('events.length');
        await press(size, object);
        expect(await chrome.evaluate(`events.slice(${sent}).map((e) => [e.type, e.detail])`)).toEqual([
          ['tycho-legend-toggle', { panel: '', id: 'o1', hidden: !on }],
        ]);
        expect(await chrome.evaluate(`[viewer.state.inputs?.show_far ?? true, !!${object}.querySelector('svg.i-eyeOff')]`)).toEqual([true, !on]);
        expect(await chrome.evaluate<number[]>(legendBox)).toEqual(shown);
        expect(await parts()).toEqual(before);
      }
      const count = await chrome.evaluate<number>('events.length');
      await press(size, `sceneLegend().shadowRoot.querySelector('.rm')`);
      expect(await chrome.evaluate(`events.slice(${count}).map((e) => [e.type, e.detail])`)).toEqual([['tycho-legend-remove', { panel: '', id: 'o1' }]]);
      expect(await chrome.evaluate(`!!${object}`)).toBe(true);
      await chrome.evaluate(`viewer.setLegendGroup('Objects', null)`);
      await frames();
      expect(await chrome.evaluate(`[...sceneLegend().shadowRoot.querySelectorAll('.rows > *, .groups > *')].map((e) => e.textContent)`)).toEqual([
        'Near orbit',
        'Far orbit',
        'Reference',
      ]);
      expect(await parts()).toEqual(before);
    },
  );

  it('widens the legend to its widest entry, a group entry included, writes the detail of an entry dimmed below its label, and cuts a label on one line only at the width of the panel', async () => {
    await open(SIZES[0]!);
    const measured = await chrome.evaluate<{
      wide: {
        width: number;
        scene: number;
        inner: number;
        widest: number;
        cut: boolean[];
        below: boolean;
        dimmed: boolean;
        name: string | null;
        title: string;
        remove: string;
      };
      narrow: { width: number; cut: boolean; lines: number };
    }>(`(() => {
      const make = (entries, into = document.body) => { const l = document.createElement('tycho-legend'); l.entries = entries; into.append(l); return l; };
      const own = (e) => Math.max(...[...e.querySelectorAll('.lb')].map((l) => l.getBoundingClientRect().left + l.scrollWidth)) - e.getBoundingClientRect().left + (e.querySelector('.rm')?.getBoundingClientRect().width ?? 0);
      const scene = [{ id: 's1', label: 'Sun' }, { id: 's2', label: 'Neptune' }];
      const group = [{ id: 'g1', label: 'p15hh57n', detail: 'CR3BP', group: 'Objects', removable: true }, { id: 'g2', label: 'Periodic orbit p15hh57n', detail: 'ephemeris', group: 'Objects', removable: true }];
      const a = make(scene);
      const width = a.getBoundingClientRect().width;
      a.entries = [...scene, ...group];
      const root = a.shadowRoot;
      const box = root.querySelector('.lg');
      const item = root.querySelector('.item');
      const [label, detail] = item.querySelectorAll('.lb');
      const wide = { width, scene: a.getBoundingClientRect().width, inner: box.clientWidth - parseFloat(getComputedStyle(box).paddingLeft) - parseFloat(getComputedStyle(box).paddingRight),
        widest: Math.max(...[...root.querySelectorAll('.rows .row, .item')].map(own)), cut: [...root.querySelectorAll('.lb')].map((l) => l.scrollWidth > l.clientWidth),
        below: detail.getBoundingClientRect().top >= label.getBoundingClientRect().bottom, dimmed: getComputedStyle(detail).color !== getComputedStyle(label).color,
        name: item.querySelector('.row').getAttribute('aria-label'), title: item.querySelector('.row').title, remove: item.querySelector('.rm').getAttribute('aria-label') };
      a.remove();
      const panel = document.createElement('div');
      panel.style.width = '120px';
      document.body.append(panel);
      const b = make([...scene, group[1]], panel);
      const lb = b.shadowRoot.querySelector('.item .lb');
      const narrow = { width: b.getBoundingClientRect().width, cut: lb.scrollWidth > lb.clientWidth, lines: lb.getClientRects().length };
      panel.remove();
      return { wide, narrow };
    })()`);
    expect(measured.wide.scene, 'the group entries widen the legend').toBeGreaterThan(measured.wide.width + 40);
    expect(measured.wide.inner).toBeCloseTo(measured.wide.widest, 0);
    expect(measured.wide.cut).toEqual([false, false, false, false, false, false]);
    expect(measured.wide).toMatchObject({
      below: true,
      dimmed: true,
      name: 'p15hh57n · CR3BP',
      title: 'Hide p15hh57n · CR3BP',
      remove: 'Remove p15hh57n · CR3BP',
    });
    expect(measured.narrow).toEqual({ width: 120, cut: true, lines: 1 });
  });

  it.each([
    [
      ['Family', 'Member'],
      ['Member', 'Family'],
    ],
    [
      ['$x$', 'Wide, $\\lambda_\\max$'],
      ['Wide, $\\lambda_\\max$', '$x$'],
    ],
  ])('keeps every entry in place when the label of an entry changes to its alternate, at the width of the wider of the two', async (...pair) => {
    await open(SIZES[0]!);
    const seen = await chrome.evaluate<{ places: string[][]; texts: (string | null)[]; names: string[]; plain: number[]; heights: number[] }>(`(async () => {
      const rest = [{ id: 'b', label: 'Fold' }, { id: 'c', label: 'Krein' }];
      const l = document.createElement('tycho-legend');
      l.columns = 3;
      document.body.append(l);
      const boxes = () => [l, ...l.shadowRoot.querySelectorAll('.row')].map((r) => { const b = r.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map((v) => Math.round(v * 10) / 10).join(' '); });
      const out = { places: [], texts: [], names: [], plain: [], heights: [] };
      for (const [label, alternate] of ${JSON.stringify(pair)}) {
        l.entries = [{ id: 'a', label }, ...rest];
        await frame();
        out.plain.push(l.getBoundingClientRect().width);
        l.entries = [{ id: 'a', label, alternate }, ...rest];
        await frame();
        const row = l.shadowRoot.querySelector('.row');
        out.places.push(boxes());
        out.texts.push(row.innerText.trim());
        out.names.push(row.title);
        out.heights.push(row.querySelector('.lb').getBoundingClientRect().height);
      }
      l.remove();
      return out;
    })()`);
    expect(seen.plain[0]).not.toBe(seen.plain[1]);
    expect(seen.places[1]).toEqual(seen.places[0]);
    expect(parseFloat(seen.places[0]![0]!.split(' ')[2]!)).toBeCloseTo(Math.max(...seen.plain), 1);
    expect(seen.texts).toEqual(pair.map(([label]) => plainLabel(label)));
    expect(seen.names).toEqual(pair.map(([label]) => `Hide ${plainLabel(label)}`));
    expect(seen.heights[0]).toBe(seen.heights[1]);
  });

  it.each(['dark', 'light'] as const)(
    'displays a color that is written by name as the panel does, in a legend of a panel and in a group, in the %s theme',
    async (theme) => {
      await open(SIZES[0]!);
      const seen = await chrome.evaluate<{ panel: string[]; group: string[] }>(`(async () => {
      viewer.setAttribute('theme', '${theme === 'dark' ? 'light' : 'dark'}');
      const line = (color, k) => ({ id: 'e' + k, label: 'E' + k, line: { color, width: 3 } });
      const entries = [...['stable', 'gray', 'text', 'earth', undefined, '#ff0000', 'rgb(0, 128, 255)'].map(line),
        { id: 'marker', label: 'Marker', marker: { shape: 'square', size: 10, color: 'unstable' } },
        { id: 'colors', label: 'Colors', colors: ['center', 'center'] },
        { id: 'points', label: 'Points', points: ['error'] },
        { id: 'map', label: 'Map', colormap: { name: ['moon', 'moon'] } }];
      viewer.setLegend('p1', entries);
      viewer.setLegendGroup('Objects', entries);
      viewer.setAttribute('theme', '${theme}');
      for (let i = 0; i < 3; i++) await frame();
      const middle = (c) => '#' + [...c.getContext('2d').getImageData(c.width / 2, c.height / 2, 1, 1).data].slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('');
      const samples = (legend, part) => [...legend.shadowRoot.querySelectorAll(part + ' .row canvas')].map(middle);
      const out = { panel: samples(panelLegend(), '.rows'), group: samples(sceneLegend(), '.groups') };
      viewer.setLegend('p1', null);
      viewer.setLegendGroup('Objects', null);
      return out;
    })()`);
      const names = ['stable', 'gray', 'text', 'earth', 'text', '#ff0000', '#0080ff', 'unstable', 'center', 'error', 'moon'];
      const shown = names.map((name) => colorCode(name, PALETTES[theme]));
      expect(seen).toEqual({ panel: shown, group: shown });
    },
  );

  it('paints a legend and a slider with a colormap again without reading a pixel of a canvas', async () => {
    await open(SIZES[0]!);
    const reads = await chrome.evaluate<number>(`(() => {
      const legend = document.createElement('tycho-legend');
      legend.entries = ['viridis', ['#ffffff', 'text']].map((name, k) => ({ id: 'e' + k, label: 'E' + k, colormap: { name } }));
      const slider = document.createElement('tycho-slider');
      slider.colormap = { name: 'viridis' };
      document.body.append(legend, slider);
      const read = CanvasRenderingContext2D.prototype.getImageData;
      let count = 0;
      CanvasRenderingContext2D.prototype.getImageData = function (...at) { count++; return read.apply(this, at); };
      legend.repaint();
      for (const value of [0.2, 0.4]) { slider.value = value; slider.getBoundingClientRect(); slider.colormap = { name: 'viridis' }; }
      CanvasRenderingContext2D.prototype.getImageData = read;
      legend.remove();
      slider.remove();
      return count;
    })()`);
    expect(reads).toBe(0);
  });

  it('keeps the heading of a group and leaves the remove buttons out of the legend of an exported picture', async () => {
    await open(SIZES[0]!);
    const rows = await chrome.evaluate<{ texts: string[]; remove: number }>(`(() => {
      const l = document.createElement('tycho-legend');
      l.picture = true;
      l.entries = [{ id: 'a', label: 'Sun' }, { id: 'b', label: 'Orbit', group: 'Objects', removable: true }];
      document.body.append(l);
      const out = { texts: [...l.shadowRoot.querySelectorAll('.rows > *, .groups > *')].map((r) => r.textContent), remove: l.shadowRoot.querySelectorAll('.rm').length };
      l.remove();
      return out;
    })()`);
    expect(rows).toEqual({ texts: ['Sun', 'Objects', 'Orbit'], remove: 0 });
  });

  it('leaves the hidden entries out of the legend of an exported picture', async () => {
    await open(SIZES[0]!);
    const rows = await chrome.evaluate<string[]>(`(() => {
      const l = document.createElement('tycho-legend');
      l.picture = true;
      l.entries = TOOL.map((e, i) => ({ ...e, hidden: i === 1 }));
      document.body.append(l);
      const out = [...l.shadowRoot.querySelectorAll('.row')].map((r) => r.textContent);
      l.remove();
      return out;
    })()`);
    expect(rows).toEqual(['Orbit', 'Burns']);
    await press(SIZES[0]!, `entry(sceneLegend(), 'Far orbit')`);
    const png = await chrome.evaluate<number>(`viewer.exportImage().then((b) => b.size)`);
    expect(png).toBeGreaterThan(1000);
  });
});
