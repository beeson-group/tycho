import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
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
for (const type of ['tycho-legend-toggle', 'tycho-legend-collapse']) document.addEventListener(type, (e) => events.push({ type, detail: e.detail }));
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

describe.skipIf(chromePath === null)('the legend <tycho-legend>', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-legend-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'legend.html'), PAGE);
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
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 0 }] });
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await chrome.evaluate('new Promise((r) => setTimeout(r, 300))');
    } else {
      await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    }
    await frames();
  }

  const parts = () => chrome.evaluate<string[]>('parts()');

  it.each(SIZES)('draws the legend of the scene as hide/show buttons of at least 24 px, and an entry without a toggle as text, on $name', async (size) => {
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

  it.each(SIZES)('keeps the stored entry and the toggle of the scene as they were when the page cancels a press, on $name', async (size) => {
    await open(size);
    await chrome.evaluate(`viewer.setLegend('p1', TOOL)`);
    await frames();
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
