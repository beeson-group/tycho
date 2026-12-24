import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of a tap after a drag needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
html, body { margin: 0; }
tycho-viewer { display: block; height: 240px; }
#columns { display: flex; height: 80px; }
#left { width: var(--left, 200px); }
#next { position: fixed; left: 0; bottom: 0; width: 100%; height: 60px; }
.tail { height: 2400px; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer id="plain"></tycho-viewer>
<tycho-viewer id="scrolled" kiosk pagescroll></tycho-viewer>
<tycho-slider min="0" max="1" value="0.5" step="0.01"></tycho-slider>
<div id="columns"><div id="left"></div><tycho-divider property="--left" min="100" max="300" default="200"></tycho-divider></div>
<div class="tail"></div>
<button id="next">Next</button>
<script>
const set = { frame: 'a', trajectories: 1, offsets: 'orbit/offsets', positions: 'orbit/positions', channels: { time: { array: 'orbit/time' } } };
const panel = (kind, color) => ({ frame: 'a', camera: { kind }, reference: { sets: { set: 'orbit' }, member: { index: 0 } }, layers: [{ kind: 'trajectories', sets: { set: 'orbit' }, members: { index: 0 }, color }] });
const scene = {
  format: 'tycho-scene', version: '0.2', title: 'One circle in two panels',
  frames: { a: {} },
  trajectory_sets: { orbit: set },
  clock: { mode: 'fraction', channels: ['time'], frame_count: 120 },
  panels: { space: panel('3d', { colormap: 'viridis', channel: 'time' }), plane: panel('2d', '#808080') },
  initial: {
    clock: { channel: 'time' },
    panels: { space: { panel: 'space' }, plane: { panel: 'plane' } },
    layout: { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'space' }, b: { kind: 'panel', id: 'plane' } },
  },
};
const angles = Array.from({ length: 91 }, (_, i) => (2 * Math.PI * i) / 90);
const arrays = () => ({
  'orbit/offsets': Uint32Array.of(0, 91),
  'orbit/positions': { data: Float64Array.from(angles.flatMap((th) => [Math.cos(th), Math.sin(th), 0])), shape: [91, 3] },
  'orbit/time': Float64Array.from(angles),
});
const frame = () => new Promise((r) => requestAnimationFrame(r));
const viewers = [...document.querySelectorAll('tycho-viewer')];
const inside = (tag, selector) => document.querySelector(tag).shadowRoot.querySelector(selector);
const parts = {
  plot: () => inside('#plain', '.panel[data-id="space"] .pbody'),
  header: () => inside('#plain', '.panel[data-id="space"] .handle .body'),
  pressed: () => inside('#scrolled', '.panel[data-id="space"] .pbody'),
  colorbar: () => inside('#plain', '.panel[data-id="space"] .cbar-g.live'),
  legend: () => inside('#plain', '.panel[data-id="space"] tycho-legend'),
  board: () => inside('#plain', '.panel[data-id="plane"] .pbody'),
  slider: () => inside('tycho-slider', '.rail'),
  divider: () => inside('tycho-divider', '.hit'),
};
const canceled = [];
addEventListener('touchmove', (e) => canceled.push(e.defaultPrevented));
const scale = () => { const { camera, controls } = document.querySelector('#plain').renderer.panels.get('space'); return camera.zoom / camera.position.distanceTo(controls.target); };
const ready = (async () => {
  for (const v of viewers) await v.loadArrays(scene, arrays());
  while (viewers.some((v) => v.renderer.panels.size < 2) || parts.slider() === null || parts.colorbar() === null) await frame();
  for (const v of viewers) v.pause();
  await frame();
})();
</script></body></html>`;

describe.skipIf(chromePath === null)('a tap after a drag with a finger', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-tap-after-drag-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'page.html'), PAGE);
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  async function open(): Promise<void> {
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(`new Promise((r) => { const t = () => (typeof ready === 'object' ? r(ready) : setTimeout(t, 30)); t(); })`);
  }

  const center = (part: string) =>
    chrome.evaluate<[number, number]>(`(() => { const r = parts.${part}().getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  const touch = (type: string, ...points: [number, number][]) =>
    chrome.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const next = () => chrome.touchTap(195, 814);

  async function flick(part: string, dx: number, dy: number): Promise<void> {
    const [x, y] = await center(part);
    await touch('touchStart', [x, y]);
    for (let i = 1; i <= 6; i++) await touch('touchMove', [x + (dx * i) / 6, y + (dy * i) / 6]);
    await touch('touchEnd');
  }

  it.each(['plot', 'header', 'pressed', 'colorbar', 'slider', 'divider'])('presses a button right after a quick drag of the %s', async (part) => {
    await open();
    for (const dx of [50, -50, 50]) {
      if (part === 'pressed') await chrome.touchTap(...(await center(part)));
      await flick(part, dx, 0);
      await next();
      expect(await chrome.evaluate('canceled.at(-1)'), 'the browser starts no scroll from the drag').toBe(true);
    }
  });

  it('presses a button right after two fingers zoom a plot', async () => {
    await open();
    const [x, y] = await center('plot');
    await expect.poll(() => chrome.evaluate<number>('scale()')).toBeGreaterThan(0);
    const before = await chrome.evaluate<number>('scale()');
    const fingers = (d: number): [number, number][] => [
      [x, y],
      [x + d, y],
    ];
    await touch('touchStart', [x, y]);
    await touch('touchStart', ...fingers(20));
    for (const d of [30, 40, 50, 60]) await touch('touchMove', ...fingers(d));
    await touch('touchEnd');
    await next();
    expect(await chrome.evaluate<number>('scale()')).toBeGreaterThan(1.5 * before);
  });

  it.each(['two fingers are lifted one by one', 'a press of the mouse on the plot'])('leaves a drag on a legend to the browser after %s', async (before) => {
    await open();
    await chrome.evaluate(`document.querySelector('#plain').setLegend('space', [{ id: 'a', label: 'Orbit', line: { color: '#808080' } }])`);
    await expect.poll(() => chrome.evaluate(`parts.legend()?.offsetHeight > 0`)).toBe(true);
    const [x, y] = await center('plot');
    if (before === 'a press of the mouse on the plot')
      for (const type of ['mousePressed', 'mouseReleased']) await chrome.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    else {
      const elsewhere = { x: 195, y: 814, id: 1 };
      await touch('touchStart', [x, y]);
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 0 }, elsewhere] });
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [elsewhere] });
      await touch('touchEnd');
    }
    await chrome.evaluate('canceled.splice(0)');
    await flick('legend', 0, -60);
    const canceled = await chrome.evaluate<boolean[]>('canceled');
    expect(canceled.length).toBeGreaterThan(0);
    expect(canceled).not.toContain(true);
  });

  it('keeps the browser from scrolling with two fingers that take over from a sketch', async () => {
    await open();
    await chrome.evaluate(`document.querySelector('#plain').setBoardMode('plane', 'sketch')`);
    const [x, y] = await center('board');
    await touch('touchStart', [x, y]);
    for (const d of [4, 8, 12, 16]) await touch('touchMove', [x + d, y]);
    await touch('touchStart', [x + 16, y], [x + 40, y]);
    await chrome.evaluate('canceled.splice(0)');
    for (const d of [48, 56, 64]) await touch('touchMove', [x + 16, y], [x + d, y]);
    await touch('touchEnd');
    const canceled = await chrome.evaluate<boolean[]>('canceled');
    expect(canceled.length).toBeGreaterThan(0);
    expect(canceled).not.toContain(false);
  });

  it('scrolls the page with a drag along y that starts on a slider, and leaves its value', async () => {
    await open();
    await flick('slider', 0, -120);
    await expect.poll(() => chrome.evaluate<number>('scrollY')).toBeGreaterThan(60);
    expect(await chrome.evaluate(`document.querySelector('tycho-slider').value`)).toBe(0.5);
  });
});
