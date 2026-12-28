import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI)
  throw new Error('the test of lines behind a sphere needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const W = 600;
const H = 600;
const RADIUS = 3390;
const VIEWS = 24;
const FAR_FROM_THE_ORIGIN = [2e8, -5e7, 0];

const page = (at: number[], width: number): string => `<!doctype html><html><head><meta charset="utf-8">
<style>html, body { margin: 0; height: 100%; background: #000; } tycho-viewer { display: block; width: 100vw; height: 100vh; }</style>
<script src="tycho.js"></script></head><body><tycho-viewer theme="dark"></tycho-viewer><script>
const viewer = document.querySelector('tycho-viewer');
const R = ${RADIUS}, AT = ${JSON.stringify(at)}, N = 61;
const rows = (height) => Float64Array.from({ length: 3 * N * N }, (_, k) => {
  const [i, row, axis] = [Math.floor(k / 3) % N, Math.floor(k / 3 / N), k % 3];
  const along = row % 2 ? N - 1 - i : i;
  return AT[axis] + R * [(6 * along) / (N - 1) - 3, (6 * row) / (N - 1) - 3, height][axis];
});
const set = (name) => ({ frame: 'a', trajectories: 1, offsets: 'offsets', positions: name, channels: { time: { array: 'time' } } });
const lines = (name, color) => ({ kind: 'trajectories', sets: { set: name }, members: 'all', color, width: ${width}, head: false });
const view = (at, radii, azimuth) => ({ at, center: AT, width: radii * R, azimuth, elevation: 60 });
const scene = {
  format: 'tycho-scene', version: '0.6', title: 'Lines above and below a sphere', requires: ['bodies.radius', 'camera.keyframes_3d'],
  frames: { a: {} },
  bodies: { b: { frame: 'a', position: AT, color: '#808080', label: 'Body', radius: R } },
  trajectory_sets: { below: set('below'), above: set('above') },
  clock: { mode: 'fraction', channels: ['time'], frame_count: 120 },
  panels: {
    main: {
      frame: 'a', camera: { kind: '3d', keyframes: [view(0, 4, -90), view(1, 12, 90)] },
      reference: { sets: { set: 'below' }, member: { index: 0 } },
      layers: [{ kind: 'body', body: 'b', size: 1, true_size: true }, lines('below', '#00ff00'), lines('above', '#ff0000')],
    },
  },
  initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
};
const frame = () => new Promise((r) => requestAnimationFrame(r));
const ready = (async () => {
  await viewer.loadArrays(scene, {
    offsets: Uint32Array.of(0, N * N),
    below: { data: rows(-1.05), shape: [N * N, 3] },
    above: { data: rows(1.05), shape: [N * N, 3] },
    time: Float64Array.from({ length: N * N }, (_, i) => i),
  });
  viewer.pause();
  for (let i = 0; i < 3; i++) await frame();
})();
async function show(seconds) {
  viewer.seek(seconds);
  for (let i = 0; i < 2; i++) await frame();
}
async function linesOverTheSphere(png) {
  const shot = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob());
  const c = new OffscreenCanvas(shot.width, shot.height).getContext('2d');
  c.drawImage(shot, 0, 0);
  const { data } = c.getImageData(0, 0, shot.width, shot.height);
  const { camera, target, rect } = viewer.renderer.panels.get('p1');
  const canvas = viewer.renderer.canvas.getBoundingClientRect();
  const center = target.clone().set(...AT);
  const distance = camera.position.distanceTo(center);
  center.project(camera);
  const x0 = canvas.left + rect.x + ((center.x + 1) / 2) * rect.w, y0 = canvas.top + rect.y + ((1 - center.y) / 2) * rect.h;
  const reach = 0.95 * (R / Math.sqrt(distance ** 2 - R ** 2)) * (camera.projectionMatrix.elements[5] * rect.h) / 2;
  let below = 0, above = 0;
  for (let y = Math.ceil(y0 - reach); y <= y0 + reach; y++)
    for (let x = Math.ceil(x0 - reach); x <= x0 + reach; x++) {
      if (Math.hypot(x - x0, y - y0) > reach) continue;
      const i = 4 * (y * shot.width + x);
      if (data[i + 1] > data[i] + 40) below++;
      if (data[i] > data[i + 1] + 40) above++;
    }
  return { below, above, reach };
}
</script></body></html>`;

interface Seen {
  below: number;
  above: number;
  reach: number;
}

describe.skipIf(chromePath === null)('lines above and below a sphere at its true size', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-line-depth-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const views = async (at: number[], width: number): Promise<Seen[]> => {
    const file = join(dir, 'page.html');
    writeFileSync(file, page(at, width));
    await chrome.send('Page.navigate', { url: `file://${file}` });
    await chrome.evaluate(`new Promise((r) => { const t = () => (typeof ready === 'object' ? r(1) : setTimeout(t, 30)); t(); })`);
    await chrome.evaluate(`ready`);
    const seen: Seen[] = [];
    for (let k = 0; k < VIEWS; k++) {
      await chrome.evaluate(`show(${k / VIEWS})`);
      const { data } = (await chrome.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: W, height: H, scale: 1 } })) as {
        data: string;
      };
      seen.push(await chrome.evaluate<Seen>(`linesOverTheSphere('${data}')`));
    }
    return seen;
  };

  it.each([1, 3])(
    'of width %d are hidden behind it and displayed in front of it in every view, also far from the origin of their frame',
    async (width) => {
      const near = await views([0, 0, 0], width);
      const far = await views(FAR_FROM_THE_ORIGIN, width);
      expect(new Set(near.map(({ reach }) => reach.toFixed(1))).size).toBe(VIEWS);
      expect([...near, ...far].map(({ below }) => below)).toEqual(Array(2 * VIEWS).fill(0));
      expect(Math.min(...near.map(({ above }) => above))).toBeGreaterThan(100);
      expect(Math.max(...far.map(({ above }, k) => Math.abs(above / near[k]!.above - 1)))).toBeLessThan(0.1);
    },
    120000,
  );
});
