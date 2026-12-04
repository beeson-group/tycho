import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the image export needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
html, body { margin: 0; background: #000; }
tycho-viewer { display: block; width: 640px; height: 480px; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark"></tycho-viewer>
<script>
const viewer = document.querySelector('tycho-viewer');
const n = 200;
const pos = new Float64Array(3 * n), time = new Float64Array(n);
for (let i = 0; i < n; i++) {
  pos[3 * i] = Math.cos((2 * Math.PI * i) / (n - 1));
  pos[3 * i + 1] = Math.sin((2 * Math.PI * i) / (n - 1));
  time[i] = i;
}
const scene = {
  format: 'tycho-scene', version: '0.2', title: 'circle',
  frames: { a: {} },
  trajectory_sets: { s: { frame: 'a', trajectories: 1, offsets: 'off', positions: 'pos', channels: { time: { array: 'time' } } } },
  clock: { mode: 'fraction', channels: ['time'], frame_count: 60 },
  panels: { main: { frame: 'a', camera: { kind: '2d' }, reference: { sets: { set: 's' }, member: { index: 0 } },
    layers: [{ kind: 'trajectories', sets: { set: 's' }, members: 'all', width: 6, color: '#ffffff' }] } },
  initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
};
const halo = {
  kind: 'periodic-orbit',
  recipe: { model: 'cr3bp/1', mass_ratio: 0.01215058560962404, state: [-0.4145618480314011, 0, 0.9075312043329507, 0, 1.4076145460136695, 0], period: 3.123314392276159 },
};
async function measure(blob) {
  const image = await createImageBitmap(blob);
  const g = new OffscreenCanvas(image.width, image.height).getContext('2d');
  g.drawImage(image, 0, 0);
  const data = g.getImageData(0, 0, image.width, image.height).data;
  let bright = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i] > 200 && data[i + 1] > 200 && data[i + 2] > 200) bright++;
  return { type: blob.type, width: image.width, height: image.height, bright: bright / (data.length / 4) };
}
</script></body></html>`;

describe.skipIf(chromePath === null)('the image export of the viewer', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-image-'));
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
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 480, deviceScaleFactor: 2, mobile: false });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(
      `new Promise((r) => { const t = () => (typeof measure === 'function' && customElements.get('tycho-viewer') ? r(1) : setTimeout(t, 30)); t(); })`,
    );
    await chrome.evaluate(`(async () => {
      await viewer.loadArrays(scene, { off: Uint32Array.of(0, n), pos: { data: pos, shape: [n, 3] }, time });
      await document.fonts.ready;
      await new Promise((r) => setTimeout(r, 300));
    })()`);
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  it('draws the panel area and the caption into a PNG at the pixel ratio of the screen, or at the one given', async () => {
    const area = await chrome.evaluate<{ w: number; h: number }>(`(() => {
      const r = viewer.shadowRoot.querySelector('.panel-area').getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    })()`);
    const screen = await chrome.evaluate<{ type: string; width: number; height: number; bright: number }>(`viewer.exportImage().then(measure)`);
    expect(screen.type).toBe('image/png');
    expect(screen.width).toBe(2 * area.w);
    expect(screen.height).toBeGreaterThanOrEqual(2 * area.h);
    expect(screen.bright, 'the white circle is drawn').toBeGreaterThan(0.002);
    const kiosk = await chrome.evaluate<{ width: number; height: number }>(`viewer.exportImage({ kiosk: true, pixelRatio: 1 }).then(measure)`);
    expect(kiosk).toMatchObject({ width: 640, height: 480 });
  });

  it('gives the PNG of the viewer with the files of a contribution', async () => {
    const made = await chrome.evaluate<{ names: string[]; link: string; png: string }>(`tycho.contribute([halo], viewer).then(async (c) => ({
      names: c.files.map((f) => f.name), link: c.link, png: c.files[1].type,
    }))`);
    const stem = await chrome.evaluate<string>(`tycho.identifier(halo)`);
    expect(made.names).toEqual([`${stem}.tyo`, `${stem}.png`]);
    expect(made.png).toBe('image/png');
    expect(made.link).toContain('&object=');
  });
});
