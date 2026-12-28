import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { COLORS } from '../src/runtime/colors';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the named colors needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const CASE = fileURLToPath(new URL('../../spec/conformance/colors/', import.meta.url));
const named = JSON.parse(readFileSync(join(CASE, 'scene.tys'), 'utf8')) as object;
const COLOR_KEYS = ['color', 'edge', 'fill', 'colors', 'colormap', 'divergent_color'];

function coded(node: unknown, key: string, text: string): unknown {
  if (typeof node === 'string') return !COLOR_KEYS.includes(key) ? node : node === 'text' ? text : ((COLORS as Record<string, string>)[node] ?? node);
  if (Array.isArray(node)) return node.map((entry) => coded(entry, key, text));
  if (node === null || typeof node !== 'object') return node;
  return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, coded(v, k, text)]));
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8">
<style>html, body { margin: 0; } tycho-viewer { display: block; width: 1000px; height: 600px; }</style>
<script src="tycho.js"></script></head><body><tycho-viewer></tycho-viewer><script>
const viewer = document.querySelector('tycho-viewer');
const data = Uint8Array.from(atob('${readFileSync(join(CASE, 'data.tyd')).toString('base64')}'), (c) => c.charCodeAt(0));
const settled = () => new Promise((r) => setTimeout(r, 300));
async function picture() {
  const image = await createImageBitmap(await viewer.exportImage({ pixelRatio: 1 }));
  const g = new OffscreenCanvas(image.width, image.height).getContext('2d');
  g.drawImage(image, 0, 0);
  const { data: pixels } = g.getImageData(0, 0, image.width, image.height);
  const styles = [...viewer.shadowRoot.querySelectorAll('*')].map((part) => getComputedStyle(part));
  const box = getComputedStyle(viewer.shadowRoot.querySelector('input[type="checkbox"]'));
  return { pixels, parts: [box.accentColor, ...styles.map((s) => [s.color, s.backgroundColor, s.backgroundImage].join(' ')).sort()] };
}
async function loaded(scene, theme) {
  viewer.setAttribute('theme', theme);
  await viewer.load(JSON.stringify(scene), data);
  await settled();
}
const fresh = async (scene, theme) => (await loaded(scene, theme), picture());
async function switched(scene, theme) {
  await loaded(scene, theme === 'dark' ? 'light' : 'dark');
  viewer.setAttribute('theme', theme);
  await settled();
  return picture();
}
async function apart(first, second) {
  const [x, y] = [await first(), await second()];
  let pixels = x.pixels.length === y.pixels.length ? 0 : -1;
  for (let i = 0; i < x.pixels.length; i += 4) if ([0, 1, 2].some((c) => Math.abs(x.pixels[i + c] - y.pixels[i + c]) > 2)) pixels++;
  return { pixels, parts: [x.parts, y.parts] };
}
</script></body></html>`;

interface Apart {
  pixels: number;
  parts: string[][];
}

describe.skipIf(chromePath === null)('the named colors of a scene', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-colors-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'page.html'), PAGE);
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 600, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(`new Promise((r) => { const t = () => (typeof apart === 'function' ? r(1) : setTimeout(t, 30)); t(); })`);
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  for (const [theme, text] of [
    ['dark', '#f2f2ef'],
    ['light', '#141413'],
  ]) {
    const equal = ({ pixels, parts }: Apart) => {
      expect(parts[0]).toEqual(parts[1]);
      expect(pixels).toBe(0);
    };

    it(`are displayed as their codes wherever a color is taken, in the ${theme} theme`, async () => {
      const codes = coded(named, '', text!) as object;
      expect(codes).not.toEqual(named);
      equal(await chrome.evaluate<Apart>(`apart(() => fresh(${JSON.stringify(named)}, '${theme}'), () => fresh(${JSON.stringify(codes)}, '${theme}'))`));
    }, 60000);

    it(`are displayed after a switch to the ${theme} theme as they are in a page that is opened in it`, async () => {
      equal(await chrome.evaluate<Apart>(`apart(() => switched(${JSON.stringify(named)}, '${theme}'), () => fresh(${JSON.stringify(named)}, '${theme}'))`));
    }, 60000);
  }
});
