// Tests in a headless Google Chrome that the shaders of a zeta morph compile and draw: its lines, its dashed lines, and its regions, whole and
// revealed in part. The scene shows the critical line, a dashed line, and a region under the map zeta at three values of alpha. three.js
// reports a shader that does not compile on the console, which the test keeps. The test runs where Chrome is found, and fails in CI when it is
// not.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the zeta morph needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const W = 800;
const H = 500;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
html, body { margin: 0; background: #000; }
tycho-viewer { position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px; }
</style><script>
window.__errors = [];
addEventListener('error', (e) => __errors.push(String(e.message)));
for (const kind of ['error', 'warn']) {
  const say = console[kind];
  console[kind] = (...a) => { __errors.push(kind + ': ' + a.map(String).join(' ')); say.apply(console, a); };
}
</script><script src="tycho.js"></script></head><body>
<script>
// a scene of one trajectory, which only gives the panel its reference, and a zeta morph layer at the given alpha. The line of the critical
// line is whole, the dashed line is revealed up to 0.6 of its length, and the region is revealed up to 0.5 of its radius
const ITEMS = [
  { kind: 'line', from: [0.5, -5], to: [0.5, 5], samples: 161, color: '#38d0e8', width: 4 },
  { kind: 'line', from: [2, -5], to: [2, 5], samples: 81, color: '#f0a050', width: 3, dash: [6, 3], reveal: 0.6 },
  { kind: 'region', u: [-1, 0], v: [1, 3], samples: [4, 16], color: '#b06ef3', opacity: 0.6, reveal: 0.5, reveal_origin: [-0.5, 2] },
];
function scene(alpha, terms, items) {
  return {
    format: 'tycho-scene', version: '0.6', requires: ['layers.morph', 'camera.keyframes'], title: 'zeta',
    theme: { background: '#000000', foreground: '#ffffff', grid: '#202020' },
    frames: { a: {} },
    trajectory_sets: { s: { frame: 'a', trajectories: 1, offsets: 'off', positions: 'pos', channels: { time: { array: 'time' } } } },
    clock: { mode: 'fraction', channels: ['time'], frame_count: 4 },
    panels: { main: {
      frame: 'a', reference: { sets: { set: 's' }, member: { index: 0 } },
      camera: { kind: '2d', keyframes: [{ at: 0, center: [0, 0], width: 14 }] },
      layers: [{ kind: 'morph', map: 'zeta', terms, alpha, items: items ?? ITEMS }],
    } },
    initial: { clock: { channel: 'time' }, panels: { main: { panel: 'main' } }, layout: { kind: 'panel', id: 'main' } },
  };
}
const arrays = () => ({ off: Uint32Array.of(0, 2), pos: { data: Float64Array.of(0, 0, 0, 1, 0, 0), shape: [2, 3] }, time: Float64Array.of(0, 1) });
const frame = () => new Promise((r) => requestAnimationFrame(r));
// a new kiosk viewer, which shows the scene once it is drawn
async function show(alpha, terms = 24, items) {
  document.querySelector('tycho-viewer')?.remove();
  const v = document.createElement('tycho-viewer');
  v.setAttribute('kiosk', '');
  document.body.append(v);
  await v.loadArrays(scene(alpha, terms, items), arrays());
  v.pause();
  for (let k = 0; k < 6; k++) await frame();
  await new Promise((r) => setTimeout(r, 250));
  return v;
}
async function pixels(png) {
  const shot = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob());
  const c = new OffscreenCanvas(shot.width, shot.height).getContext('2d');
  c.drawImage(shot, 0, 0);
  return c.getImageData(0, 0, shot.width, shot.height).data;
}
const near = (d, i, r, g, b) => Math.abs(d[i] - r) < 30 && Math.abs(d[i + 1] - g) < 30 && Math.abs(d[i + 2] - b) < 30;
// the pixels of the picture that are not the black background, and the horizontal extent of the pixels of one color
async function measure(png) {
  const d = await pixels(png);
  const ink = { any: 0, cyan: 0, orange: 0, violet: 0, left: Infinity, right: -Infinity };
  for (let y = 0; y < ${H}; y++) {
    for (let x = 0; x < ${W}; x++) {
      const i = 4 * (y * ${W} + x);
      if (d[i] + d[i + 1] + d[i + 2] > 40) ink.any++;
      if (near(d, i, 0x38, 0xd0, 0xe8)) {
        ink.cyan++;
        ink.left = Math.min(ink.left, x);
        ink.right = Math.max(ink.right, x);
      }
      if (near(d, i, 0xf0, 0xa0, 0x50)) ink.orange++;
      if (d[i + 2] > 100 && d[i] > 60 && d[i + 1] < 90 && d[i] < d[i + 2]) ink.violet++;
    }
  }
  return { ...ink, extent: ink.cyan === 0 ? 0 : ink.right - ink.left + 1 };
}
</script></body></html>`;

describe.skipIf(chromePath === null)('the zeta morph of a viewer on a page', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-zeta-morph-'));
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

  interface Ink {
    any: number;
    cyan: number;
    orange: number;
    violet: number;
    extent: number;
  }

  /** Shows the scene at `alpha` and `terms`, and measures the screenshot of the viewer. */
  async function look(alpha: number, terms = 24, items?: unknown[]): Promise<Ink & { errors: string[]; panelError: string | null }> {
    await chrome.evaluate(`(async () => { await show(${alpha}, ${terms}, ${JSON.stringify(items ?? null)} ?? undefined); })()`);
    const { data } = (await chrome.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: W, height: H, scale: 1 } })) as { data: string };
    const ink = await chrome.evaluate<Ink>(`measure('${data}')`);
    const panelError = await chrome.evaluate<string | null>(`document.querySelector('tycho-viewer').renderer.panels.get('main').error ?? null`);
    return { ...ink, errors: await chrome.evaluate<string[]>('__errors'), panelError };
  }

  it('compiles its shaders and draws its lines, its dashed line, and its region without an error on the console', async () => {
    const half = await look(0.5);
    expect(half.errors).toEqual([]);
    // the whole line in cyan, the dashed line in orange, and the part of the region in violet are drawn on the black background
    expect(half.any).toBeGreaterThan(1000);
    expect(half.cyan).toBeGreaterThan(300);
    expect(half.orange).toBeGreaterThan(30);
    expect(half.violet).toBeGreaterThan(30);
  });

  it('deforms the line of the plane into its image as alpha goes from 0 to 1', async () => {
    const plane = await look(0);
    const image = await look(1);
    expect(plane.errors).toEqual([]);
    expect(image.errors).toEqual([]);
    // the critical line is a stripe of 4 px at first, and the image of its first zero is a loop, which is much wider
    expect(plane.extent).toBeGreaterThan(0);
    expect(plane.extent).toBeLessThan(12);
    expect(image.extent).toBeGreaterThan(60);
  });

  it('draws the images of the greatest number of terms, 400, without an error', async () => {
    const most = await look(1, 400);
    expect(most.errors).toEqual([]);
    expect(most.cyan).toBeGreaterThan(300);
    expect(most.extent).toBeGreaterThan(60);
  });
  it('shows a sample whose sum overflows as an error of the panel and draws nothing of the layer, as the evaluators reject it', async () => {
    const line = { kind: 'line', from: [-800, 0], to: [-799, 0], samples: 2, color: '#38d0e8', width: 4 };
    const bad = await look(0.5, 400, [line]);
    expect(bad.panelError).toMatch(/^\[morph\] a sample of a zeta morph is at s = -800 \+ j 0/);
    expect(bad.cyan).toBe(0);
    // the same layer with a sample whose sum is finite is drawn, hence the panel shows no error
    const fine = await look(0.5, 400, [{ ...line, from: [0.5, -5], to: [0.5, 5], samples: 161 }]);
    expect(fine.panelError).toBeNull();
    expect(fine.cyan).toBeGreaterThan(300);
  });
});
