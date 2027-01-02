import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the room of a legend needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const SIZES = [
  { name: 'a desktop', width: 1280, height: 800, touch: false },
  { name: 'a small desktop window', width: 1024, height: 600, touch: false },
  { name: 'a short desktop window', width: 844, height: 390, touch: false },
  { name: 'a phone in landscape', width: 844, height: 390, touch: true },
  { name: 'a phone', width: 390, height: 844, touch: true },
];

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>html, body { margin: 0; height: 100%; background: #000; } body { display: grid; grid-template-rows: 31px 1fr 60px; }
tycho-viewer { display: block; min-height: 0; }</style>
<script src="tycho.js"></script></head><body><nav></nav><tycho-viewer theme="dark"></tycho-viewer><div></div><script>
const viewer = document.querySelector('tycho-viewer');
const SAMPLES = 181;
const orbit = (radius) => {
  const positions = new Float64Array(3 * SAMPLES);
  for (let i = 0; i < SAMPLES; i++) {
    const th = (2 * Math.PI * i) / (SAMPLES - 1);
    positions[3 * i] = radius * Math.cos(th);
    positions[3 * i + 1] = radius * Math.sin(th);
  }
  return { data: positions, shape: [SAMPLES, 3] };
};
const time = Float64Array.from({ length: SAMPLES }, (_, i) => i);
const scene = {
  format: 'tycho-scene', version: '0.6', title: 'Legend room',
  frames: { a: {} },
  trajectory_sets: { near: { frame: 'a', trajectories: 1, offsets: 'offsets', positions: 'near/positions', channels: { time: { array: 'time' } } } },
  clock: { mode: 'fraction', channels: ['time'], frame_count: 120 },
  panels: { main: { frame: 'a', camera: { kind: '3d' }, reference: { sets: { set: 'near' }, member: { index: 0 } }, layers: [{ kind: 'trajectories', sets: { set: 'near' }, members: 'all', color: '#ffffff', width: 2 }] } },
  readouts: [{ place: 'panel', parts: ['t = ', { channel: 'time', digits: 4 }] }],
  inputs: { points: { kind: 'toggle', default: false, scope: 'shared' } },
  overlays: [{
    kind: 'legend', at: [0.99, 0.99], align: 'end', baseline: 'bottom', columns: 1,
    entries: [...Array.from({ length: 13 }, (_, i) => ({ label: 'Body ' + i, marker: { color: '#f0a050' } })),
      { label: 'Libration points', marker: { shape: 'cross', size: 7, edge_width: 1, color: 'gray' }, toggle: 'points' }],
  }],
  initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
};
const frame = () => new Promise((r) => requestAnimationFrame(r));
const ready = (async () => {
  await viewer.loadArrays(scene, { offsets: Uint32Array.of(0, SAMPLES), 'near/positions': orbit(1), time });
  viewer.pause();
  viewer.setLegend('p1', ['A', 'B', 'C', 'D'].map((l) => ({ id: l, label: 'Entry ' + l, line: { color: '#ffffff' } })));
  await document.fonts.ready;
  for (let i = 0; i < 3; i++) await frame();
})();
const legend = (which) => viewer.shadowRoot.querySelector(which === 'panel' ? '.preadout > tycho-legend' : '.panel-area > tycho-legend');
const inner = (which, sel) => legend(which).shadowRoot.querySelector(sel);
const rows = (which) => [...legend(which).shadowRoot.querySelectorAll('.row')];
const box = (e) => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
function hit(x, y) {
  let e = document.elementFromPoint(x, y);
  while (e !== null && e.shadowRoot) {
    const deeper = e.shadowRoot.elementFromPoint(x, y);
    if (deeper === null || deeper === e) break;
    e = deeper;
  }
  return e;
}
const hits = (e) => { const r = e.getBoundingClientRect(); const h = hit(r.left + r.width / 2, r.top + r.height / 2); return h !== null && (h === e || e.contains(h)); };
function parts() {
  const holders = [...viewer.shadowRoot.querySelectorAll('.preadout, .panel-area')];
  return [...viewer.shadowRoot.querySelectorAll('*')]
    .filter((e) => e.tagName !== 'STYLE' && e.tagName !== 'TYCHO-LEGEND' && !holders.some((h) => e.contains(h)) && e.getClientRects().length > 0)
    .map((e) => { const r = e.getBoundingClientRect(); return [e.tagName, e.className, Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join(' '); });
}
function room(which) {
  const sr = viewer.shadowRoot;
  const header = box(sr.querySelector('.pheader'));
  const body = box(sr.querySelector('.pbody'));
  const strip = sr.querySelector('tycho-tool-strip');
  return { legend: box(legend(which)), header, body, strip: strip.offsetWidth > 0 ? box(strip) : null };
}
</script></body></html>`;

describe.skipIf(chromePath === null)('the room of an open legend in a short panel', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-legend-room-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'room.html'), PAGE);
    chrome = await Chrome.launch(chromePath!);
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const frames = () => chrome.evaluate(`(async () => { for (let i = 0; i < 4; i++) await frame(); })()`);

  async function open(size: (typeof SIZES)[number]): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: size.touch });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: size.touch, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'room.html')}` });
    await chrome.evaluate(`new Promise((r) => { const t = () => (typeof ready === 'object' ? r(1) : setTimeout(t, 30)); t(); })`);
    await chrome.evaluate(`ready`);
    for (const which of ['panel', 'scene']) if (await chrome.evaluate<boolean>(`legend('${which}').collapsed`)) await press(size, `inner('${which}', '.head')`);
    await frames();
  }

  const center = (expr: string) =>
    chrome.evaluate<[number, number]>(`(() => { const r = (${expr}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);

  async function press(size: (typeof SIZES)[number], expr: string): Promise<void> {
    const [x, y] = await center(expr);
    if (size.touch) {
      await chrome.touchTap(x, y);
    } else {
      await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    }
    await frames();
  }

  it.each(SIZES)('displays the last entry with a toggle on $name, off at first, and moves no part when it is pressed or the legend is closed', async (size) => {
    await open(size);
    const last = `rows('scene').at(-1)`;
    await chrome.evaluate(`inner('scene', '.list').scrollTop = 1e6`);
    await frames();
    const on = () => chrome.evaluate<boolean>(`viewer.state.inputs?.points ?? false`);
    const places = () => chrome.evaluate<string[]>(`[...parts(), ...rows('scene').flatMap((r) => [r, ...r.children]).map((e) => JSON.stringify(box(e)))]`);
    expect(await on()).toBe(false);
    const before = await places();
    const others = await chrome.evaluate<string[]>('parts()');
    for (const shown of [true, false]) {
      await press(size, last);
      expect(await on()).toBe(shown);
      expect(await places()).toEqual(before);
    }
    await press(size, `inner('scene', '.head')`);
    expect(await chrome.evaluate<string[]>('parts()')).toEqual(others);
  });
});
