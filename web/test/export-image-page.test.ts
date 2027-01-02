import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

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
const saved = window.ClipboardItem;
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
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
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

  it('renders the panel area and the caption into a PNG at the pixel ratio of the screen, or at the one given', async () => {
    const area = await chrome.evaluate<{ w: number; h: number }>(`(() => {
      const r = viewer.shadowRoot.querySelector('.panel-area').getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    })()`);
    const screen = await chrome.evaluate<{ type: string; width: number; height: number; bright: number }>(`viewer.exportImage().then(measure)`);
    expect(screen.type).toBe('image/png');
    expect(screen.width).toBe(2 * area.w);
    expect(screen.height).toBeGreaterThanOrEqual(2 * area.h);
    expect(screen.bright, 'the white circle is displayed').toBeGreaterThan(0.002);
    const kiosk = await chrome.evaluate<{ width: number; height: number }>(`viewer.exportImage({ kiosk: true, pixelRatio: 1 }).then(measure)`);
    expect(kiosk).toMatchObject({ width: 640, height: 480 });
  });

  const clipboard = (write: string, item = 'window.ClipboardItem') => `(() => {
    window.written = [];
    window.ClipboardItem = ${item};
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: ${write} } });
  })()`;

  it('writes the PNG to the clipboard as the promise of a ClipboardItem, made before the call returns', async () => {
    await chrome.evaluate(clipboard(`(items) => { written.push(items); return Promise.resolve(); }`, 'saved'));
    const got = await chrome.evaluate<{
      sync: number;
      types: string[];
      png: { type: string; width: number };
      full: { width: number };
      resolved: string;
    }>(`(async () => {
      const copied = viewer.copyImage({ kiosk: true, pixelRatio: 1, trim: true });
      const sync = written.length;
      const blob = await copied;
      const item = written[0][0];
      return {
        sync,
        types: item.types,
        png: await measure(await item.getType('image/png')),
        full: await viewer.exportImage({ kiosk: true, pixelRatio: 1 }).then(measure),
        resolved: blob.type,
      };
    })()`);
    expect(got.sync).toBe(1);
    expect(got.types).toEqual(['image/png']);
    expect(got.png.type).toBe('image/png');
    expect(got.png.width).toBeLessThan(got.full.width);
    expect(got.resolved).toBe('image/png');
  });

  it('rejects with a TychoError when the browser cannot write an image to the clipboard, or refuses to', async () => {
    const reason = `viewer.copyImage().then(() => 'copied', (e) => e.name + ': ' + e.message)`;
    await chrome.evaluate(clipboard(`() => Promise.resolve()`, 'undefined'));
    expect(await chrome.evaluate<string>(reason)).toMatch(/^TychoError: \[clipboard\] this browser cannot write an image to the clipboard/);
    await chrome.evaluate(clipboard(`() => Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'))`, 'saved'));
    expect(await chrome.evaluate<string>(reason)).toMatch(
      /^TychoError: \[clipboard\] the browser refused to write the image to the clipboard: Write permission denied/,
    );
  });
});
