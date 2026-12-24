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

  it('cuts the margins in which only the background is displayed with trim, and keeps what is displayed', async () => {
    const full = await chrome.evaluate<{ width: number; height: number; bright: number }>(`viewer.exportImage({ kiosk: true, pixelRatio: 1 }).then(measure)`);
    const cut = await chrome.evaluate<{ width: number; height: number; bright: number }>(
      `viewer.exportImage({ kiosk: true, pixelRatio: 1, trim: true }).then(measure)`,
    );
    expect(cut.width).toBeLessThan(full.width);
    expect(cut.height).toBeLessThan(full.height);
    expect(cut.bright * cut.width * cut.height).toBeCloseTo(full.bright * full.width * full.height, -1);
  });

  const clipboard = (write: string, item = 'window.ClipboardItem') => `(() => {
    window.written = [];
    window.ClipboardItem = ${item};
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: ${write} } });
  })()`;

  it('saves the picture of two panels without the handle of the divider between them', async () => {
    const seen = await chrome.evaluate<{ panels: number; lit: number }>(`(async () => {
      const layout = { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'p1' }, b: { kind: 'panel', id: 'p2' } };
      const two = { ...scene, initial: { ...scene.initial, panels: { p1: { panel: 'main' }, p2: { panel: 'main' } }, layout } };
      const other = document.createElement('tycho-viewer');
      document.body.append(other);
      await other.loadArrays(two, { off: Uint32Array.of(0, n), pos: { data: pos, shape: [n, 3] }, time });
      const image = await createImageBitmap(await other.exportImage({ pixelRatio: 1 }));
      const panels = other.shadowRoot.querySelectorAll('.panel').length;
      other.remove();
      const g = new OffscreenCanvas(image.width, image.height).getContext('2d');
      g.drawImage(image, 0, 0);
      const { data } = g.getImageData(image.width / 2 - 10, 0, 20, 40);
      return { panels, lit: data.filter((value, i) => i % 4 === 0 && value > 80).length };
    })()`);
    expect(seen).toEqual({ panels: 2, lit: 0 });
  });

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

  it('copies the trimmed image from the Copy image button of the export capsule, and tells the person how the copy went', async () => {
    const button = `viewer.shadowRoot.querySelector('.cap.export [aria-label="Copy image"]')`;
    const note = `viewer.shadowRoot.querySelector('.copynote')`;
    const press = `(async () => {
      ${button}.click();
      for (let t = 0; t < 100 && ${note}.textContent === ''; t++) await new Promise((r) => setTimeout(r, 50));
      return { text: ${note}.textContent, role: ${note}.getAttribute('role'), live: written.length };
    })()`;
    expect(await chrome.evaluate<{ title: string; svg: boolean }>(`({ title: ${button}.title, svg: !!${button}.querySelector('svg.i-image') })`)).toEqual({
      title: 'Copy image',
      svg: true,
    });
    await chrome.evaluate(clipboard(`(items) => { written.push(items); return Promise.resolve(); }`, 'saved'));
    expect(await chrome.evaluate(press)).toMatchObject({ text: expect.stringMatching(/^copied the image, \d+×\d+$/), role: 'status', live: 1 });
    await chrome.evaluate(`${note}.textContent = ''`);
    await chrome.evaluate(clipboard(`() => Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'))`, 'saved'));
    expect((await chrome.evaluate<{ text: string }>(press)).text).toBe(
      'copy failed: the browser refused to write the image to the clipboard: Write permission denied.',
    );
  });

  it('shows the whole reason of a failed copy in a viewer as narrow as a phone', async () => {
    const note = `viewer.shadowRoot.querySelector('.copynote')`;
    await chrome.evaluate(clipboard(`() => Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'))`, 'saved'));
    const got = await chrome.evaluate<{ text: string; cut: boolean; inside: boolean }>(`(async () => {
      const width = viewer.style.width;
      viewer.style.width = '360px';
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      ${note}.textContent = '';
      viewer.shadowRoot.querySelector('.cap.export [aria-label="Copy image"]').click();
      for (let t = 0; t < 100 && ${note}.textContent === ''; t++) await new Promise((r) => setTimeout(r, 50));
      const box = ${note}.getBoundingClientRect(), host = viewer.getBoundingClientRect();
      const got = { text: ${note}.textContent, cut: ${note}.scrollWidth > ${note}.clientWidth, inside: box.left >= host.left && box.right <= host.right };
      ${note}.textContent = '';
      viewer.style.width = width;
      return got;
    })()`);
    expect(got).toEqual({ text: 'copy failed: the browser refused to write the image to the clipboard: Write permission denied.', cut: false, inside: true });
  });

  it('rejects with the error of the export, and not with a refusal of the clipboard, when the image is not exported', async () => {
    await chrome.evaluate(
      clipboard(`() => Promise.reject(new DOMException('Failed to read or decode ClipboardItemData for type image/png.', 'DataError'))`, 'saved'),
    );
    const reason = await chrome.evaluate<string>(`(async () => {
      viewer.exportImage = () => Promise.reject(new Error('the browser did not encode the image as a PNG'));
      const reason = await viewer.copyImage().then(() => 'copied', (e) => e.name + ': ' + e.message);
      delete viewer.exportImage;
      return reason;
    })()`);
    expect(reason).toBe('Error: the browser did not encode the image as a PNG');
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
