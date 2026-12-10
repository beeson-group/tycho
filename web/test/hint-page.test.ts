import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the key hints needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>html, body { margin: 0; height: 100%; background: #000; } tycho-viewer { display: block; width: 100vw; height: 100vh; }</style>
<script src="tycho.js"></script></head><body><tycho-viewer theme="dark"></tycho-viewer><script>
const viewer = document.querySelector('tycho-viewer');
const SAMPLES = 181;
const positions = new Float64Array(3 * SAMPLES);
for (let i = 0; i < SAMPLES; i++) {
  const th = (2 * Math.PI * i) / (SAMPLES - 1);
  positions[3 * i] = Math.cos(th);
  positions[3 * i + 1] = Math.sin(th);
}
const time = Float64Array.from({ length: SAMPLES }, (_, i) => 1000 * i);
const scene = {
  format: 'tycho-scene', version: '0.6', title: 'Hints',
  frames: { a: {} },
  trajectory_sets: { orbit: { frame: 'a', trajectories: 1, offsets: 'offsets', positions: 'positions', channels: { time: { array: 'time' } } } },
  inputs: Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((k) => ['show_' + k, { kind: 'toggle', default: true, scope: 'shared' }])),
  clock: { mode: 'fraction', channels: ['time'], frame_count: 120 },
  panels: { main: { frame: 'a', camera: { kind: '3d' }, reference: { sets: { set: 'orbit' }, member: { index: 0 } }, layers: [{ kind: 'trajectories', sets: { set: 'orbit' }, members: 'all', color: '#ffffff' }] } },
  readouts: [{ place: 'panel', parts: ['Date [TDB] ', { clock: 'value', date: { epoch: '1972-01-01T00:00', to: 'minute' } }] }],
  overlays: [{
    kind: 'legend', at: [0.99, 0.99], align: 'end', baseline: 'bottom', columns: 1,
    entries: ['Sun', 'Mercury', 'Venus', 'Earth', 'Mars', 'Jupiter', 'Saturn', 'Uranus', 'Neptune'].map((label, i) =>
      ({ label, line: { color: '#ffffff', width: 2 }, toggle: 'show_' + 'abcdefghi'[i] })),
  }],
  initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
};
const frame = () => new Promise((r) => requestAnimationFrame(r));
const ready = (async () => {
  await viewer.loadArrays(scene, { offsets: Uint32Array.of(0, SAMPLES), positions: { data: positions, shape: [SAMPLES, 3] }, time });
  viewer.pause();
  await document.fonts.ready;
  for (let i = 0; i < 3; i++) await frame();
})();
const legend = () => viewer.shadowRoot.querySelector('.panel-area > tycho-legend');
const box = (e) => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
const hints = () => {
  const hint = viewer.shadowRoot.querySelector('.pbody .hint');
  const readout = viewer.shadowRoot.querySelector('.preadout > :not(tycho-legend)');
  return { hint: box(hint), shown: getComputedStyle(hint).visibility !== 'hidden', readout: box(readout), legend: box(legend()), opacity: getComputedStyle(hint).opacity };
};
</script></body></html>`;

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
const overlap = (a: Box, b: Box): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

describe.skipIf(chromePath === null)('the key hints of a 3d panel', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-hint-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'hint.html'), PAGE);
    chrome = await Chrome.launch(chromePath!);
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const frames = () => chrome.evaluate(`(async () => { for (let i = 0; i < 3; i++) await frame(); })()`);

  async function open(width: number, height: number): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'hint.html')}` });
    await chrome.evaluate(`new Promise((r) => { const t = () => (typeof ready === 'object' ? r(1) : setTimeout(t, 30)); t(); })`);
    await chrome.evaluate(`ready`);
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: width / 2, y: height / 2 });
    await frames();
  }

  const hints = () => chrome.evaluate<{ hint: Box; shown: boolean; readout: Box; legend: Box }>('hints()');

  it('hides the hints while they would cover the readout or the legend at 390 by 844, with the legend open and closed', async () => {
    await open(390, 844);
    for (const collapsed of [false, true, false]) {
      await chrome.evaluate(`legend().collapsed = ${collapsed}`);
      await frames();
      const now = await hints();
      expect(now.shown && (overlap(now.hint, now.readout) || overlap(now.hint, now.legend)), `legend collapsed: ${collapsed}`).toBe(false);
    }
  });

  it('shows the hints at 1280 by 800, and again once a narrow window is widened', async () => {
    await open(1280, 800);
    for (const width of [1280, 390, 1280]) {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width, height: width === 390 ? 844 : 800, deviceScaleFactor: 1, mobile: false });
      await frames();
      await frames();
      const now = await hints();
      expect(now.shown && (overlap(now.hint, now.readout) || overlap(now.hint, now.legend)), `width ${width}`).toBe(false);
      if (width === 1280) expect(now.shown, `width ${width}`).toBe(true);
    }
  });
});
