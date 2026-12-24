import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of kept views needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const W = 900;
const H = 600;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
html, body { margin: 0; background: #000; }
tycho-viewer { display: block; width: ${W}px; height: ${H}px; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark"></tycho-viewer>
<script>
const viewer = document.querySelector('tycho-viewer');
function scene(value, width) {
  const layers = [
    { kind: 'trajectories', sets: { set: 's' }, members: 'all', color: { channel: 'v', colormap: 'viridis', range: [0, 1] }, width: 2 },
    { kind: 'body', body: 'b', size: 6 },
  ];
  const panel = (camera) => ({ frame: 'a', camera, reference: { sets: { set: 's' }, member: { index: 0 } }, layers });
  return {
    format: 'tycho-scene',
    version: '0.6',
    requires: ['camera.keyframes_3d'],
    frames: { a: {} },
    bodies: { b: { label: 'Body', frame: 'a', position: [1.2, 0, 0], color: '#ff8800' } },
    trajectory_sets: {
      s: { frame: 'a', trajectories: 1, offsets: 'off', positions: 'pos', channels: { time: { array: 'time' }, v: { array: 'v' } }, parameters: { value: { array: 'value' } } },
    },
    inputs: { member: { kind: 'parameter', parameter: 'value', default: value }, far: { kind: 'toggle', default: false } },
    clock: { mode: 'fraction', channels: ['time'], frame_count: 4 },
    panels: {
      above: panel({ kind: '3d', keyframes: [{ at: 0, center: [0, 0, 0], width, azimuth: -90, elevation: 90 }], wide: { input: 'far', width: 40 } }),
      free: panel({ kind: '3d' }),
    },
    initial: {
      clock: { channel: 'time' },
      panels: { p1: { panel: 'above' }, p2: { panel: 'free' } },
      layout: { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'p1' }, b: { kind: 'panel', id: 'p2' } },
    },
  };
}
function arc(n, size) {
  const pos = new Float64Array(3 * n), time = new Float64Array(n), v = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const th = (2 * Math.PI * i) / (n - 1);
    pos[3 * i] = size * Math.cos(th);
    pos[3 * i + 1] = size * Math.sin(th);
    pos[3 * i + 2] = 0.2 * size * Math.sin(2 * th);
    time[i] = i;
    v[i] = i / (n - 1);
  }
  return { off: Uint32Array.of(0, n), pos: { data: pos, shape: [n, 3] }, time, v, value: Float64Array.of(size) };
}
function pose(pid) {
  const c = viewer.renderer.panels.get(pid).camera;
  return [...c.position.toArray(), ...c.quaternion.toArray(), c.zoom, c.fov ?? 0, c.top ?? 0];
}
function shownWidth() {
  const { camera, controls } = viewer.renderer.panels.get('p1');
  return 2 * camera.position.distanceTo(controls.target) * Math.tan((camera.fov * Math.PI) / 360) * camera.aspect;
}
const drawnHeight = () => viewer.renderer.panels.get('p1').drawn.position.z;
const frame = () => new Promise((r) => requestAnimationFrame(r));
async function settle() {
  for (let k = 0; k < 3; k++) await frame();
  await new Promise((r) => setTimeout(r, 250));
  for (let k = 0; k < 2; k++) await frame();
}
function parts() {
  const root = viewer.shadowRoot;
  return ['p1', 'p2'].map((pid) => {
    const panel = root.querySelector('.panel[data-id="' + pid + '"]');
    return {
      panel,
      labels: panel?.querySelector('.labels')?.textContent ?? '',
      bars: panel?.querySelectorAll('.cbar').length ?? 0,
    };
  });
}
async function watched(change) {
  const seen = [];
  let on = true;
  const look = () => {
    seen.push(parts());
    if (on) requestAnimationFrame(look);
  };
  look();
  await change();
  await settle();
  on = false;
  return seen;
}
</script></body></html>`;

type Parts = { panel: object | null; labels: string; bars: number }[];

describe.skipIf(chromePath === null)('a reload with keepView', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-keep-view-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'page.html'), PAGE);
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(
      `new Promise((r) => { const t = () => (typeof settle === 'function' && customElements.get('tycho-viewer') ? r(1) : setTimeout(t, 30)); t(); })`,
    );
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the panels, their labels and colorbars, and the cameras when only the defaults of inputs and the camera keyframes change', async () => {
    const result = await chrome.evaluate<{
      same: boolean[];
      seen: Parts[];
      before: number[][];
      after: number[][];
      resized: number[][];
      restored: number[][];
    }>(`(async () => {
      await viewer.loadArrays(scene(1, 3), arc(200, 1));
      await document.fonts.ready;
      await settle();
      const first = parts();
      const before = ['p1', 'p2'].map(pose);
      const seen = await watched(() => viewer.loadArrays(scene(1.5, 4.5), arc(300, 1.5), { keepView: true }));
      const same = parts().map((p, k) => p.panel === first[k].panel);
      const after = ['p1', 'p2'].map(pose);
      viewer.style.width = '${W - 120}px';
      await settle();
      const resized = ['p1', 'p2'].map(pose);
      viewer.style.width = '';
      await settle();
      const restored = ['p1', 'p2'].map(pose);
      return { same, seen: seen.map((s) => s.map(({ labels, bars }) => ({ panel: null, labels, bars }))), before, after, resized, restored };
    })()`);
    expect(result.same, 'the panel DOM is kept').toEqual([true, true]);
    for (const [k, frame] of result.seen.entries())
      for (const p of frame) {
        expect(p.labels, `the label of the body in frame ${k}`).toContain('Body');
        expect(p.bars, `the colorbar in frame ${k}`).toBe(1);
      }
    const close = (a: number[][], b: number[][]) => a.forEach((row, i) => row.forEach((v, j) => expect(v).toBeCloseTo(b[i]![j]!, 9)));
    close(result.after, result.before);
    close([result.resized[1]!.slice(0, 8)], [result.before[1]!.slice(0, 8)]);
    close(result.restored, result.before);
  }, 60000);

  it('keeps the width that belongs to a switch of the camera through new arrays, a new scene, and Reset views', async () => {
    const seen = await chrome.evaluate<Record<string, number>>(`(async () => {
      await viewer.loadArrays(scene(1, 3), arc(200, 1));
      await settle();
      const out = { start: shownWidth() };
      const heights = [drawnHeight()];
      viewer.setInput('far', true);
      const updated = viewer.updateArrays(arc(300, 1));
      await frame();
      while (viewer.renderer.panels.get('p1').transition !== null) {
        heights.push(drawnHeight());
        await frame();
      }
      heights.push(drawnHeight());
      await updated;
      await settle();
      out.steps = new Set(heights).size;
      out.falls = heights.filter((h, i) => i > 0 && h < heights[i - 1] - 1e-9).length;
      out.on = shownWidth();
      await viewer.updateArrays(arc(200, 1));
      await settle();
      out.newArrays = shownWidth();
      await viewer.loadArrays(scene(1, 4.5), arc(200, 1), { keepView: true });
      await settle();
      out.newScene = shownWidth();
      viewer.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
      await settle();
      out.reset = shownWidth();
      viewer.setInput('far', false);
      await settle();
      out.off = shownWidth();
      return out;
    })()`);
    expect(seen.steps, 'the camera moves in steps').toBeGreaterThan(3);
    expect(seen.falls, 'the camera only moves away').toBe(0);
    const { start, on, newArrays, newScene, reset, off } = seen;
    const widths = { start: 3, on: 40, newArrays: 40, newScene: 40, reset: 40, off: 4.5 };
    for (const [name, width] of Object.entries({ start, on, newArrays, newScene, reset, off }))
      expect(width, name).toBeCloseTo(widths[name as keyof typeof widths], 6);
  }, 60000);
});
