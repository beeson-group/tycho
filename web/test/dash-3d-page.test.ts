import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI)
  throw new Error('the test of dashes under a 3d camera needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const W = 600;
const H = 600;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
html, body { margin: 0; background: #000; }
tycho-viewer { display: block; width: ${W}px; height: ${H}px; }
</style><script src="tycho.js"></script></head><body>
<script>
function ring(radius) {
  const n = 400;
  const pos = new Float64Array(3 * n), time = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const th = (2 * Math.PI * i) / (n - 1);
    pos[3 * i] = radius * Math.cos(th);
    pos[3 * i + 1] = radius * Math.sin(th);
    time[i] = i;
  }
  return { off: Uint32Array.of(0, n), pos: { data: pos, shape: [n, 3] }, time };
}
function scene(camera, dash) {
  return {
    format: 'tycho-scene', version: '0.2', title: 'ring',
    theme: { background: '#000000' },
    frames: { a: {} },
    trajectory_sets: { s: { frame: 'a', trajectories: 1, offsets: 'off', positions: 'pos', channels: { time: { array: 'time' } } } },
    clock: { mode: 'fraction', channels: ['time'], frame_count: 4 },
    panels: { main: { frame: 'a', camera, reference: { sets: { set: 's' }, member: { index: 0 } },
      layers: [{ kind: 'trajectories', sets: { set: 's' }, members: 'all', color: '#ffffff', width: 3, ...(dash ? { dash: [12, 8] } : {}) }] } },
    initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
  };
}
async function lit(camera, radius, dash) {
  const v = document.createElement('tycho-viewer');
  v.setAttribute('theme', 'dark');
  v.setAttribute('minimal', '');
  v.style.cssText = 'position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px';
  document.body.append(v);
  await v.loadArrays(scene(camera, dash), ring(radius));
  for (let k = 0; k < 4; k++) await new Promise((r) => requestAnimationFrame(r));
  await new Promise((r) => setTimeout(r, 200));
  cancelAnimationFrame(v.raf);
  v.raf = 0;
  v.schedule = () => {};
  const g = v.shadowRoot.querySelector('canvas[data-engine]').getContext('webgl2');
  v.renderer.renderAt(v.store.state, 0.5, ${W}, ${H}, 1);
  const pixels = new Uint8Array(4 * g.drawingBufferWidth * g.drawingBufferHeight);
  g.readPixels(0, 0, g.drawingBufferWidth, g.drawingBufferHeight, g.RGBA, g.UNSIGNED_BYTE, pixels);
  let on = 0;
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 128) on++;
  v.remove();
  return on;
}
</script></body></html>`;

describe.skipIf(chromePath === null)('a dashed trajectory under a 3d camera', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-dash-3d-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'page.html'), PAGE);
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(
      `new Promise((r) => { const t = () => (typeof lit === 'function' && customElements.get('tycho-viewer') ? r(1) : setTimeout(t, 30)); t(); })`,
    );
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  for (const radius of [0.3, 1, 3e5])
    it(`is dashed in CSS pixels, whatever the size of the ring in its frame, at a radius of ${radius}`, async () => {
      const share = await chrome.evaluate<number>(`(async () => {
        const camera = { kind: '3d', projection: 'perspective' };
        return (await lit(camera, ${radius}, true)) / (await lit(camera, ${radius}, false));
      })()`);
      expect(share).toBeGreaterThan(0.45);
      expect(share).toBeLessThan(0.75);
    }, 60000);
});
