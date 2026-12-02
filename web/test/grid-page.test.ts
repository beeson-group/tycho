// Tests in a headless Google Chrome the grid plane of a 3d camera: it runs to the horizon at a low elevation, it covers the view of an
// orthographic camera, it is drawn under the data, it is drawn in a video export, and a scene in km does not lose precision far from the
// origin. Each scene shows a mid-gray grid on black and one trajectory, which is red where the test looks at it and transparent elsewhere.
// The test runs where Chrome is found, and fails in CI when it is not.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the grid plane needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const W = 800;
const H = 500;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
html, body { margin: 0; background: #000; }
tycho-viewer { position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px; }
</style><script src="tycho.js"></script></head><body>
<script>
// a scene of one trajectory through the points pts under a 3d camera with one keyframe, drawn over a grid layer
function scene(pts, view, projection, opacity) {
  return {
    format: 'tycho-scene', version: '0.6', requires: ['camera.keyframes_3d'], title: 'grid',
    theme: { background: '#000000', foreground: '#ffffff', grid: '#808080' },
    frames: { a: {} },
    trajectory_sets: { s: { frame: 'a', trajectories: 1, offsets: 'off', positions: 'pos', channels: { time: { array: 'time' } } } },
    clock: { mode: 'fraction', channels: ['time'], frame_count: 4 },
    panels: { main: {
      frame: 'a', reference: { sets: { set: 's' }, member: { index: 0 } },
      camera: { kind: '3d', up: 'z', projection, keyframes: [{ at: 0, ...view }] },
      layers: [{ kind: 'grid' }, { kind: 'trajectories', sets: { set: 's' }, members: 'all', color: '#ff0000', width: 5, opacity }],
    } },
    initial: { clock: { channel: 'time' }, panels: { main: { panel: 'main' } }, layout: { kind: 'panel', id: 'main' } },
  };
}
function arrays(pts) {
  const n = pts.length;
  return { off: Uint32Array.of(0, n), pos: { data: Float64Array.from(pts.flat()), shape: [n, 3] }, time: Float64Array.from(pts, (_, i) => i) };
}
const frame = () => new Promise((r) => requestAnimationFrame(r));
// a new kiosk viewer, which shows the scene once it is drawn and refined
async function show(pts, view, projection = 'perspective', opacity = 0) {
  document.querySelector('tycho-viewer')?.remove();
  const v = document.createElement('tycho-viewer');
  v.setAttribute('kiosk', '');
  document.body.append(v);
  await v.loadArrays(scene(pts, view, projection, opacity), arrays(pts));
  v.pause();
  for (let k = 0; k < 3; k++) await frame();
  await new Promise((r) => setTimeout(r, 250));
  for (let k = 0; k < 2; k++) await frame();
  return v;
}
// the pixels of a PNG in base64
async function pixels(png) {
  const shot = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob());
  const c = new OffscreenCanvas(shot.width, shot.height).getContext('2d');
  c.drawImage(shot, 0, 0);
  return c.getImageData(0, 0, shot.width, shot.height);
}
// a pixel of the grid is gray and brighter than the black background
const gray = (d, i) => d[i] > 6 && Math.abs(d[i] - d[i + 1]) < 4 && Math.abs(d[i] - d[i + 2]) < 4;
// the row of the panel at which the plane z = 0 meets the horizon, seen along the direction in which the camera looks
function horizon() {
  const cam = document.querySelector('tycho-viewer').renderer.panels.get('main').camera;
  const dir = cam.getWorldDirection(cam.position.clone());
  const far = cam.position.clone().addScaledVector(dir.setZ(0).normalize(), 1e7).setZ(0).project(cam);
  return ((1 - far.y) / 2) * ${H};
}
// the panel pixels at which the trajectory between its two points is drawn, at 41 fractions along it
function along(a, b) {
  const p = document.querySelector('tycho-viewer').renderer.panels.get('main');
  const out = [];
  for (let k = 0; k <= 40; k++) {
    const t = 0.1 + (0.8 * k) / 40;
    const q = a.map((x, i) => x + t * (b[i] - x));
    const v = p.camera.position.clone().set(q[0], q[1], q[2]).multiply(p.scene.scale).project(p.camera);
    out.push([Math.round(((v.x + 1) / 2) * p.rect.w + p.rect.x), Math.round(((1 - v.y) / 2) * p.rect.h + p.rect.y)]);
  }
  return out;
}
</script></body></html>`;

/** A circle of radius r about (cx, cy, 0) in the plane z = 0, in 64 points. */
const circle = (cx: number, cy: number, r: number) =>
  Array.from({ length: 65 }, (_, i) => [cx + r * Math.cos((i * Math.PI) / 32), cy + r * Math.sin((i * Math.PI) / 32), 0]);

describe.skipIf(chromePath === null)('the grid plane of a 3d camera', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-grid-'));
    await build({
      entryPoints: [join(root, 'web/src/index.ts')],
      bundle: true,
      format: 'iife',
      globalName: 'tycho',
      outfile: join(dir, 'tycho.js'),
      logLevel: 'error',
    });
    writeFileSync(join(dir, 'page.html'), PAGE);
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(
      `new Promise((r) => { const t = () => (typeof show === 'function' && customElements.get('tycho-viewer') ? r(1) : setTimeout(t, 30)); t(); })`,
    );
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  /** Shows a scene in the page with `script`, and returns the screenshot of the viewer as a PNG in base64. */
  async function shot(script: string): Promise<string> {
    await chrome.evaluate(`(async () => { ${script}; })()`);
    const { data } = (await chrome.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: W, height: H, scale: 1 } })) as { data: string };
    return data;
  }

  it('runs to the horizon at a low elevation, with a grid pixel in every row below it', async () => {
    const png = await shot(`await show(${JSON.stringify(circle(0, 0, 1))}, { center: [0, 0, 0], width: 4, azimuth: -90, elevation: 10 })`);
    const r = await chrome.evaluate<{ horizon: number; top: number; gaps: number }>(`(async () => {
      const { data: d } = await pixels('${png}');
      const rows = [];
      for (let y = 0; y < ${H}; y++) {
        let n = 0;
        for (let x = 0; x < ${W}; x++) if (gray(d, 4 * (y * ${W} + x))) n++;
        rows.push(n);
      }
      const top = rows.findIndex((n) => n > 0);
      return { horizon: horizon(), top, gaps: rows.slice(top).filter((n) => n === 0).length };
    })()`);
    // the box of the circle is 2 wide, hence a grid out to 2.5 times its side would end about 60 rows below the horizon
    expect(r.top - r.horizon, JSON.stringify(r)).toBeLessThan(30);
    expect(r.top - r.horizon, JSON.stringify(r)).toBeGreaterThan(-1);
    expect(r.gaps, JSON.stringify(r)).toBe(0);
  }, 30000);

  it('covers the view of an orthographic camera, with grid pixels in every tile of 50 by 50 pixels', async () => {
    const png = await shot(`await show(${JSON.stringify(circle(0, 0, 1))}, { center: [0, 0, 0], width: 24, azimuth: -60, elevation: 30 }, 'orthographic')`);
    const empty = await chrome.evaluate<number[][]>(`(async () => {
      const { data: d } = await pixels('${png}');
      const empty = [];
      for (let ty = 0; ty < ${H}; ty += 50)
        for (let tx = 0; tx < ${W}; tx += 50) {
          let n = 0;
          for (let y = ty; y < ty + 50; y++) for (let x = tx; x < tx + 50; x++) if (gray(d, 4 * (y * ${W} + x))) n++;
          if (n === 0) empty.push([tx, ty]);
        }
      return empty;
    })()`);
    expect(empty).toEqual([]);
  }, 30000);

  it('is drawn under the data, also where the data lies below the plane', async () => {
    const a = [-1.5, -1, -0.6];
    const b = [1.5, 1, 0.6];
    const png = await shot(`await show(${JSON.stringify([a, b])}, { center: [0, 0, 0], width: 4, azimuth: -70, elevation: 25 }, 'perspective', 1)`);
    const mixed = await chrome.evaluate<number[][]>(`(async () => {
      const { data: d } = await pixels('${png}');
      return along(${JSON.stringify(a)}, ${JSON.stringify(b)})
        .map(([x, y]) => [...d.slice(4 * (y * ${W} + x), 4 * (y * ${W} + x) + 3)])
        .filter(([r, g, b]) => r < 250 || g > 2 || b > 2);
    })()`);
    expect(mixed).toEqual([]);
  }, 30000);

  it('is drawn in a video export as on the page', async () => {
    const png = await shot(`await show(${JSON.stringify(circle(0, 0, 1))}, { center: [0, 0, 0], width: 4, azimuth: -70, elevation: 20 })`);
    const r = await chrome.evaluate<{ mean: number; far: number; grid: number }>(`(async () => {
      const v = document.querySelector('tycho-viewer');
      const stop = new AbortController();
      let frame = null;
      await v.exportVideo({
        size: { width: ${W}, height: ${H}, pixelRatio: 1 }, start: 0, signal: stop.signal,
        onFrame: (f) => { frame = f.getContext('2d').getImageData(0, 0, f.width, f.height); stop.abort(); },
      }).catch((e) => { if (e.name !== 'AbortError') throw e; });
      const a = frame.data;
      const { data: b } = await pixels('${png}');
      let sum = 0, far = 0, grid = 0;
      for (let i = 0; i < a.length; i += 4) {
        const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
        sum += d;
        if (d > 32) far++;
        if (gray(a, i)) grid++;
      }
      const n = a.length / 4;
      return { mean: sum / n, far: far / n, grid: grid / n };
    })()`);
    expect(r.grid, JSON.stringify(r)).toBeGreaterThan(0.02);
    expect(r.mean, JSON.stringify(r)).toBeLessThan(0.5);
    expect(r.far, JSON.stringify(r)).toBeLessThan(1e-3);
  }, 60000);

  it('draws the same picture near the Moon at 384400 km from the origin as 384000 km nearer to it', async () => {
    // the lines are 5 km apart, a step whose multiples by powers of 10 up to 500 divide 384000, and the view is 30 km wide
    const near = async (x: number) => shot(`await show(${JSON.stringify(circle(x, 0, 20))}, { center: [${x}, 0, 0], width: 30, azimuth: -90, elevation: 30 })`);
    const [a, b] = [await near(400), await near(384400)];
    const r = await chrome.evaluate<{ mean: number; far: number; grid: number }>(`(async () => {
      const { data: a } = await pixels('${a}');
      const { data: b } = await pixels('${b}');
      let sum = 0, far = 0, grid = 0;
      for (let i = 0; i < a.length; i += 4) {
        const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
        sum += d;
        if (d > 24) far++;
        if (gray(a, i)) grid++;
      }
      const n = a.length / 4;
      return { mean: sum / n, far: far / n, grid: grid / n };
    })()`);
    expect(r.grid, JSON.stringify(r)).toBeGreaterThan(0.02);
    expect(r.mean, JSON.stringify(r)).toBeLessThan(0.3);
    expect(r.far, JSON.stringify(r)).toBeLessThan(1e-3);
  }, 60000);
});
