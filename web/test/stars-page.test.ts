import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { PERSPECTIVE_FOV_DEGREES } from '../src/runtime/grid';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the stars layer needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const W = 800;
const H = 500;
const SPIN = 0.1;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
html, body { margin: 0; background: #000; }
tycho-viewer { position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px; }
</style><script src="tycho.js"></script></head><body>
<script>
function scene(o) {
  return {
    format: 'tycho-scene', version: '0.6', requires: ['camera.keyframes_3d', 'layers.stars'], title: 'stars',
    theme: { background: o.background ?? '#000000', foreground: '#ffffff', grid: '#808080' },
    frames: { a: {}, r: { parent: 'a', rotation: { axis: 'z', angle: { channel: 'spin' } } } },
    trajectory_sets: { s: { frame: 'a', trajectories: 1, offsets: 'off', positions: 'pos', channels: { time: { array: 'time' }, spin: { array: 'spin' } } } },
    clock: { mode: 'fraction', channels: ['time'], frame_count: 4 },
    panels: { main: {
      frame: 'a', reference: { sets: { set: 's' }, member: { index: 0 } },
      camera: o.kind === '2d' ? { kind: '2d', plane: 'xy' } : { kind: '3d', up: 'z', projection: o.projection ?? 'perspective', keyframes: [{ at: 0, ...o.view }] },
      layers: [
        { kind: 'trajectories', sets: { set: 's' }, members: 'all', color: '#ff0000', width: 2, opacity: 0 },
        { kind: 'stars', array: 'sky', frame: o.frame ?? 'a' },
      ],
    } },
    initial: { clock: { channel: 'time' }, panels: { main: { panel: 'main' } }, layout: { kind: 'panel', id: 'main' } },
  };
}
function arrays(stars) {
  const pts = [[0, 0, 0], [0.1, 0, 0], [0.1, 0.1, 0], [0, 0.1, 0], [0, 0, 0.1]];
  return {
    off: Uint32Array.of(0, pts.length),
    pos: { data: Float64Array.from(pts.flat()), shape: [pts.length, 3] },
    time: Float64Array.from(pts, (_, i) => i),
    spin: Float64Array.from(pts, (_, i) => ${SPIN} * i),
    sky: { data: Float32Array.from(stars.flat()), shape: [stars.length, 5] },
  };
}
const frame = () => new Promise((r) => requestAnimationFrame(r));
async function settle() {
  for (let k = 0; k < 3; k++) await frame();
  await new Promise((r) => setTimeout(r, 250));
  for (let k = 0; k < 2; k++) await frame();
}
async function show(stars, o) {
  document.querySelector('tycho-viewer')?.remove();
  const v = document.createElement('tycho-viewer');
  v.setAttribute('kiosk', '');
  document.body.append(v);
  await v.loadArrays(scene(o), arrays(stars));
  v.pause();
  await settle();
  return v;
}
async function pixels(png) {
  const shot = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob());
  const c = new OffscreenCanvas(shot.width, shot.height).getContext('2d');
  c.drawImage(shot, 0, 0);
  return c.getImageData(0, 0, shot.width, shot.height);
}
function spots(d, w, dark) {
  let n = 0, x = 0, y = 0, lit = 0;
  for (let i = 0; i < d.length; i += 4) {
    const v = dark ? 255 - Math.min(d[i], d[i + 1], d[i + 2]) : Math.max(d[i], d[i + 1], d[i + 2]);
    if (v < 24) continue;
    lit++;
    n += v;
    x += v * ((i / 4) % w);
    y += v * Math.floor(i / 4 / w);
  }
  return { lit, x: n > 0 ? x / n + 0.5 : NaN, y: n > 0 ? y / n + 0.5 : NaN };
}
function seen(d) {
  const p = document.querySelector('tycho-viewer').renderer.panels.get('main');
  const cam = p.camera;
  cam.updateMatrixWorld();
  const e = cam.matrixWorldInverse.elements;
  const x = e[0] * d[0] + e[4] * d[1] + e[8] * d[2];
  const y = e[1] * d[0] + e[5] * d[1] + e[9] * d[2];
  const z = e[2] * d[0] + e[6] * d[1] + e[10] * d[2];
  const fov = cam.isPerspectiveCamera ? cam.fov : ${PERSPECTIVE_FOV_DEGREES};
  const f = 1 / Math.tan((fov * Math.PI) / 360);
  const sx = ((f * p.rect.h) / p.rect.w) * (x / -z);
  const sy = f * (y / -z);
  return { x: ((sx + 1) / 2) * p.rect.w + p.rect.x, y: ((1 - sy) / 2) * p.rect.h + p.rect.y };
}
</script></body></html>`;

const VIEW = { center: [0, 0, 0], width: 4, azimuth: -90, elevation: 10 };
const STAR = [0.15, 1, -0.1, 0, 0.6];

interface Spot {
  lit: number;
  x: number;
  y: number;
}

describe.skipIf(chromePath === null)('the stars layer', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-stars-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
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

  async function spot(script: string, dark = false): Promise<Spot> {
    await chrome.evaluate(`(async () => { ${script}; })()`);
    const { data } = (await chrome.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: W, height: H, scale: 1 } })) as { data: string };
    return chrome.evaluate<Spot>(`pixels('${data}').then((d) => spots(d.data, ${W}, ${dark}))`);
  }

  const expected = (d: number[]) => chrome.evaluate<{ x: number; y: number }>(`seen(${JSON.stringify(d)})`);

  it('displays a star where the perspective camera of the view sees its direction, under both projections', async () => {
    const perspective = await spot(`await show([${JSON.stringify(STAR)}], { view: ${JSON.stringify(VIEW)} })`);
    const want = await expected(STAR.slice(0, 3));
    const orthographic = await spot(`await show([${JSON.stringify(STAR)}], { view: ${JSON.stringify(VIEW)}, projection: 'orthographic' })`);
    const r = JSON.stringify({ perspective, orthographic, want });
    expect(perspective.lit, r).toBeGreaterThan(0);
    expect(Math.hypot(perspective.x - want.x, perspective.y - want.y), r).toBeLessThan(1.5);
    expect(Math.hypot(orthographic.x - want.x, orthographic.y - want.y), r).toBeLessThan(1.5);
  }, 30000);

  it('moves a star when the frame of the layer turns against the display frame, with the static layers cached', async () => {
    const before = await spot(`await show([${JSON.stringify(STAR)}], { view: ${JSON.stringify(VIEW)}, frame: 'r' })`);
    const after = await spot(`document.querySelector('tycho-viewer').store.setFrame(2); await settle()`);
    const angle = 2 * SPIN;
    const [x, y, z] = STAR;
    const want = await expected([Math.cos(angle) * x! + Math.sin(angle) * y!, -Math.sin(angle) * x! + Math.cos(angle) * y!, z!]);
    const cached = await chrome.evaluate<boolean>(`document.querySelector('tycho-viewer').renderer.cacheStatic`);
    const r = JSON.stringify({ before, after, want, cached });
    expect(cached, r).toBe(true);
    expect(Math.hypot(after.x - before.x, after.y - before.y), r).toBeGreaterThan(20);
    expect(Math.hypot(after.x - want.x, after.y - want.y), r).toBeLessThan(1.5);
  }, 30000);
});
