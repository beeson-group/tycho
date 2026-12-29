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

function mapped(): object {
  const scene = JSON.parse(JSON.stringify(named, (key, value) => (key === 'colormap' ? 'turbo' : value))) as typeof named & {
    panels: { main: { layers: Record<string, unknown>[] } };
  };
  const [first, , third] = scene.panels.main.layers;
  first!.color = { channel: 't', colormap: 'turbo' };
  third!.colorbar = true;
  return scene;
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8">
<style>html, body { margin: 0; } tycho-viewer { display: block; width: 1000px; height: 800px; }</style>
<script src="tycho.js"></script></head><body><tycho-viewer></tycho-viewer><script>
const viewer = document.querySelector('tycho-viewer');
const data = Uint8Array.from(atob('${readFileSync(join(CASE, 'data.tyd')).toString('base64')}'), (c) => c.charCodeAt(0));
async function settledColors() {
  await new Promise((r) => setTimeout(r, 300));
  const styles = [...viewer.shadowRoot.querySelectorAll('*')].map((part) => getComputedStyle(part));
  const box = getComputedStyle(viewer.shadowRoot.querySelector('input[type="checkbox"]'));
  return [box.accentColor, ...styles.map((s) => [s.color, s.backgroundColor, s.backgroundImage].join(' ')).sort()];
}
async function opened(scene, theme) {
  viewer.setAttribute('theme', theme);
  await viewer.load(JSON.stringify(scene), data);
  return settledColors();
}
async function switched(theme) {
  viewer.setAttribute('theme', theme);
  return settledColors();
}
async function pixels(png) {
  const image = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob());
  const g = new OffscreenCanvas(image.width, image.height).getContext('2d');
  g.drawImage(image, 0, 0);
  return g.getImageData(0, 0, image.width, image.height).data;
}
async function differing(first, second) {
  const [a, b] = [await pixels(first), await pixels(second)];
  let count = a.length === b.length ? 0 : -1;
  for (let i = 0; i < a.length; i += 4) if ([0, 1, 2].some((c) => Math.abs(a[i + c] - b[i + c]) > 2)) count++;
  return count;
}
</script></body></html>`;

interface Look {
  parts: string[];
  png: string;
}

describe.skipIf(chromePath === null)('the named colors of a scene', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-colors-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'page.html'), PAGE);
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(`new Promise((r) => { const t = () => (typeof differing === 'function' ? r(1) : setTimeout(t, 30)); t(); })`);
    await chrome.evaluate(`opened(${JSON.stringify(named)}, 'dark')`);
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const look = async (parts: string[]): Promise<Look> => ({
    parts,
    png: ((await chrome.send('Page.captureScreenshot', { format: 'png' })) as { data: string }).data,
  });
  const opened = async (scene: object, theme: string) => look(await chrome.evaluate<string[]>(`opened(${JSON.stringify(scene)}, '${theme}')`));
  const switched = async (theme: string) => look(await chrome.evaluate<string[]>(`switched('${theme}')`));
  const same = async (a: Look, b: Look) => {
    expect(a.parts).toEqual(b.parts);
    expect(await chrome.evaluate<number>(`differing('${a.png}', '${b.png}')`)).toBe(0);
  };

  for (const [theme, other, text] of [
    ['dark', 'light', '#f2f2ef'],
    ['light', 'dark', '#141413'],
  ] as const) {
    it(`are displayed as their codes wherever a color is taken, in the ${theme} theme`, async () => {
      const codes = coded(named, '', text) as object;
      expect(codes).not.toEqual(named);
      await same(await opened(named, theme), await opened(codes, theme));
    }, 60000);

    it(`are displayed after a switch to the ${theme} theme as they are in a page that is opened in it`, async () => {
      await opened(named, other);
      await same(await switched(theme), await opened(named, theme));
    }, 60000);

    it(`are taken from a colormap by the background after a switch to the ${theme} theme, as in a page that is opened in it`, async () => {
      const before = await opened(mapped(), other);
      const after = await switched(theme);
      expect(after.parts.filter((part) => part.includes('gradient'))).not.toEqual(before.parts.filter((part) => part.includes('gradient')));
      await same(after, await opened(mapped(), theme));
    }, 60000);
  }
});
