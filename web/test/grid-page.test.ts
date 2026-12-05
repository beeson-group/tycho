import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ORTHOGRAPHIC_DISC } from '../src/runtime/grid';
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
function scene(pts, view, projection, opacity, far) {
  const wide = far === undefined ? {} : { f: { frame: 'a', trajectories: 1, offsets: 'foff', positions: 'fpos', channels: { time: { array: 'ftime' } } } };
  return {
    format: 'tycho-scene', version: '0.6', requires: ['camera.keyframes_3d'], title: 'grid',
    theme: { background: '#000000', foreground: '#ffffff', grid: '#808080' },
    frames: { a: {} },
    trajectory_sets: { s: { frame: 'a', trajectories: 1, offsets: 'off', positions: 'pos', channels: { time: { array: 'time' } } }, ...wide },
    clock: { mode: 'fraction', channels: ['time'], frame_count: 4 },
    panels: { main: {
      frame: 'a', reference: { sets: { set: 's' }, member: { index: 0 } },
      camera: { kind: '3d', up: 'z', projection, keyframes: [{ at: 0, ...view }] },
      layers: [
        { kind: 'grid' },
        { kind: 'trajectories', sets: { set: 's' }, members: 'all', color: '#ff0000', width: 5, opacity },
        ...(far === undefined ? [] : [{ kind: 'trajectories', sets: { set: 'f' }, members: 'all', color: '#ff0000', width: 5, opacity: 0 }]),
      ],
    } },
    initial: { clock: { channel: 'time' }, panels: { main: { panel: 'main' } }, layout: { kind: 'panel', id: 'main' } },
  };
}
function arrays(pts, far) {
  const n = pts.length;
  const out = { off: Uint32Array.of(0, n), pos: { data: Float64Array.from(pts.flat()), shape: [n, 3] }, time: Float64Array.from(pts, (_, i) => i) };
  if (far === undefined) return out;
  return { ...out, foff: Uint32Array.of(0, far.length), fpos: { data: Float64Array.from(far.flat()), shape: [far.length, 3] }, ftime: Float64Array.from(far, (_, i) => i) };
}
const frame = () => new Promise((r) => requestAnimationFrame(r));
async function show(pts, view, projection = 'perspective', opacity = 0, far = undefined) {
  document.querySelector('tycho-viewer')?.remove();
  const v = document.createElement('tycho-viewer');
  v.setAttribute('kiosk', '');
  document.body.append(v);
  await v.loadArrays(scene(pts, view, projection, opacity, far), arrays(pts, far));
  v.pause();
  for (let k = 0; k < 3; k++) await frame();
  await new Promise((r) => setTimeout(r, 250));
  for (let k = 0; k < 2; k++) await frame();
  return v;
}
async function pixels(png) {
  const shot = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob());
  const c = new OffscreenCanvas(shot.width, shot.height).getContext('2d');
  c.drawImage(shot, 0, 0);
  return c.getImageData(0, 0, shot.width, shot.height);
}
function crossings(d, y) {
  let runs = 0;
  let gap = 2;
  for (let x = 0; x < ${W}; x++) {
    if (gray(d, 4 * (y * ${W} + x))) {
      if (gap >= 2) runs++;
      gap = 0;
    } else gap++;
  }
  return runs;
}
const gray = (d, i) => d[i] > 6 && Math.abs(d[i] - d[i + 1]) < 4 && Math.abs(d[i] - d[i + 2]) < 4;
function horizon() {
  const cam = document.querySelector('tycho-viewer').renderer.panels.get('main').camera;
  const dir = cam.getWorldDirection(cam.position.clone());
  const far = cam.position.clone().addScaledVector(dir.setZ(0).normalize(), 1e7).setZ(0).project(cam);
  return ((1 - far.y) / 2) * ${H};
}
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
    expect(r.top - r.horizon, JSON.stringify(r)).toBeLessThan(30);
    expect(r.top - r.horizon, JSON.stringify(r)).toBeGreaterThan(-1);
    expect(r.gaps, JSON.stringify(r)).toBe(0);
  }, 30000);

  async function reach(script: string): Promise<{ grid: number; inside: number; outside: number; extent: number }> {
    const png = await shot(script);
    return chrome.evaluate(`(async () => {
      const { data: d } = await pixels('${png}');
      const p = document.querySelector('tycho-viewer').renderer.panels.get('main');
      const cam = p.camera;
      const sine = Math.abs(cam.getWorldDirection(cam.position.clone()).z);
      let grid = 0, inside = 0, outside = 0, extent = 0;
      for (let y = 0; y < ${H}; y++)
        for (let x = 0; x < ${W}; x++) {
          if (!gray(d, 4 * (y * ${W} + x))) continue;
          const r = Math.hypot(x + 0.5 - ${W / 2}, (y + 0.5 - ${H / 2}) / sine) / ${Math.min(W, H)};
          grid++;
          if (r < ${ORTHOGRAPHIC_DISC.full}) inside++;
          if (r > ${ORTHOGRAPHIC_DISC.gone} + 0.01) outside++;
          extent = Math.max(extent, r);
        }
      return { grid: grid / (${W} * ${H}), inside, outside, extent };
    })()`);
  }

  it('fades out an orthographic camera around the center of the view, over a disc tied to the shorter side of the shown view', async () => {
    const r = await reach(`await show(${JSON.stringify(circle(0, 0, 1))}, { center: [0, 0, 0], width: 24, azimuth: -60, elevation: 20 }, 'orthographic')`);
    expect(r.inside, JSON.stringify(r)).toBeGreaterThan(500);
    expect(r.outside, JSON.stringify(r)).toBe(0);
  }, 30000);

  it('keeps the disc of an orthographic camera at the same size on the screen when zoomed fourfold in or out', async () => {
    const view = (width: number) =>
      `await show(${JSON.stringify(circle(0, 0, 1))}, { center: [0, 0, 0], width: ${width}, azimuth: -60, elevation: 20 }, 'orthographic')`;
    const [a, b, c] = [await reach(view(6)), await reach(view(24)), await reach(view(96))];
    const message = JSON.stringify({ a, b, c });
    for (const r of [a, c]) {
      expect(r.extent / b.extent, message).toBeGreaterThan(0.95);
      expect(r.extent / b.extent, message).toBeLessThan(1.05);
    }
    expect(b.extent, message).toBeGreaterThan(ORTHOGRAPHIC_DISC.full);
    for (const r of [a, b, c]) expect(r.extent, message).toBeLessThan(ORTHOGRAPHIC_DISC.gone + 0.01);
  }, 60000);

  it('hides the plane of an orthographic camera that looks along it, and shows it fully at 12 degrees above it', async () => {
    const view = (elevation: number) =>
      reach(`await show(${JSON.stringify(circle(0, 0, 1))}, { center: [0, 0, 0], width: 24, azimuth: -60, elevation: ${elevation} }, 'orthographic')`);
    const [flat, low, high] = [await view(1.5), await view(6), await view(12)];
    const message = JSON.stringify({ flat, low, high });
    expect(flat.grid, message).toBeLessThan(1e-4);
    expect(low.grid, message).toBeGreaterThan(flat.grid);
    expect(high.inside, message).toBeGreaterThan(500);
  }, 60000);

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

  it('draws the same lines in a fitted box 100000 times wider, with 3 to 20 lines across the panel at two zooms ten times apart, under both projections', async () => {
    const small = [
      [-1, -1, 0],
      [1, 1, 0],
    ];
    const far = [
      [0, 0, 0],
      [200000, 200000, 0],
    ];
    for (const [projection, width] of [
      ['orthographic', 4],
      ['orthographic', 40],
      ['perspective', 4],
      ['perspective', 40],
    ]) {
      const view = { center: [0, 0, 0], width, azimuth: -90, elevation: 90 };
      const a = await shot(`await show(${JSON.stringify(small)}, ${JSON.stringify(view)}, '${projection}')`);
      const b = await shot(`await show(${JSON.stringify(small)}, ${JSON.stringify(view)}, '${projection}', 0, ${JSON.stringify(far)})`);
      const r = await chrome.evaluate<{ mean: number; far: number; across: number[] }>(`(async () => {
        const { data: a } = await pixels('${a}');
        const { data: b } = await pixels('${b}');
        let sum = 0, far = 0;
        for (let i = 0; i < a.length; i += 4) {
          const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
          sum += d;
          if (d > 24) far++;
        }
        const n = a.length / 4;
        return { mean: sum / n, far: far / n, across: [crossings(a, ${H / 2 + 7}), crossings(b, ${H / 2 + 7})] };
      })()`);
      const message = JSON.stringify({ projection, width, ...r });
      expect(r.mean, message).toBeLessThan(0.3);
      expect(r.far, message).toBeLessThan(1e-3);
      for (const n of r.across) {
        expect(n, message).toBeGreaterThanOrEqual(3);
        expect(n, message).toBeLessThanOrEqual(20);
      }
    }
  }, 90000);
});
