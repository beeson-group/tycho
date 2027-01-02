import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Scene } from '../src/scene';
import { AUDIT } from './audit';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the Add panel button needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const SIZES = [
  { name: 'desktop', width: 1280, height: 720, mobile: false },
  { name: 'phone', width: 390, height: 844, mobile: true },
  { name: 'small phone', width: 320, height: 640, mobile: true },
] as const;
type Size = (typeof SIZES)[number];

function sceneWith(count: number): Scene {
  const corpus = join(root, 'spec/conformance/broucke-mini');
  const scene = JSON.parse(readFileSync(join(corpus, 'scene.tys'), 'utf-8')) as Scene;
  scene.title = 'Broucke families';
  const main = scene.panels.main!;
  scene.panels = { main: { ...structuredClone(main), label: 'Main' } };
  for (let i = 1; i < count; i++) scene.panels[`p${i}`] = { ...structuredClone(main), label: `Panel ${i}` };
  scene.controls = [{ kind: 'tabs', input: 'family', label: 'family' }, { kind: 'playback' }];
  scene.initial.panels = { a: { panel: 'main' } };
  scene.initial.layout = { kind: 'panel', id: 'a' };
  return scene;
}

function page(scene: Scene, attributes = ''): string {
  const corpus = join(root, 'spec/conformance/broucke-mini');
  const block = (kind: string, bytes: Uint8Array) =>
    `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; height: 100%; background: #000; font-family: "Helvetica Neue", Arial, sans-serif; }
tycho-viewer { display: block; width: 100%; height: 100%; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark"${attributes}>${block('scene', new TextEncoder().encode(JSON.stringify(scene)))}${block('data', readFileSync(join(corpus, 'data.tyd')))}</tycho-viewer>
</body></html>`;
}

const PAGES: Record<string, [number, string]> = {
  two: [2, ''],
  many: [23, ''],
  one: [1, ''],
  kiosk: [23, ' kiosk'],
  kioskPanels: [23, ' kiosk="panels"'],
  minimal: [23, ' minimal'],
  slide: [23, ' minimal="slide"'],
  panels: [23, ' minimal="panels"'],
};

describe.skipIf(chromePath === null)('the Add panel button of a viewer', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-add-panel-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    for (const [name, [count, attributes]] of Object.entries(PAGES)) writeFileSync(join(dir, `${name}.html`), page(sceneWith(count), attributes));
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  async function open(name: keyof typeof PAGES, s: Size = SIZES[0]): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: s.mobile, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, `${name}.html`)}` });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      while (!document.querySelector('tycho-viewer')?.state) {
        if (Date.now() - t0 > 20000) throw new Error('the viewer did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      window.v = document.querySelector('tycho-viewer');
      window.audit = ${AUDIT};
      localStorage.clear();
      v.pause();
      v.shadowRoot.querySelector('[aria-label="Reset scene"]').click();
      window.button = () => v.shadowRoot.querySelector('button.add');
      window.menu = () => v.shadowRoot.querySelector('.menu');
      window.focused = () => v.shadowRoot.activeElement;
      await document.fonts.ready;
      for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
    })()`);
  }

  const frames = () => chrome.evaluate(`(async () => { for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r)); })()`);
  const center = (expr: string) =>
    chrome.evaluate<[number, number]>(`(() => { const r = (${expr}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  const mouse = async ([x, y]: [number, number]) => {
    await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    await frames();
  };
  const tap = async ([x, y]: [number, number]) => {
    await chrome.touchTap(x, y);
    await frames();
  };
  const press = async (key: string) => {
    const codes: Record<string, [string, number, string?]> = {
      Tab: ['Tab', 9],
      Enter: ['Enter', 13, '\r'],
      Escape: ['Escape', 27],
      ArrowDown: ['ArrowDown', 40],
      End: ['End', 35],
    };
    const [code, windowsVirtualKeyCode, text] = codes[key]!;
    await chrome.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, ...(text ? { text } : {}) });
    await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
    await frames();
  };
  const panels = () => chrome.evaluate<string[]>('Object.values(v.state.panels).map((p) => p.panel)');
  const settled = () =>
    chrome.evaluate(`(async () => {
      await Promise.all([...document.getAnimations(), ...v.shadowRoot.getAnimations()].map((a) => a.finished.catch(() => {})));
      for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
    })()`);
  const others = () => chrome.evaluate(`audit.diff().filter((o) => !o.element.includes('button.icon.add > svg'))`);
  const onButton = () => chrome.evaluate<boolean>('focused() === button() && menu() === null');

  it('opens a menu with one item per declared panel in the declared order, and adds the panel of the item that is pressed', async () => {
    await open('many');
    await mouse(await center('button()'));
    const items = await chrome.evaluate<string[]>(`[...menu().querySelectorAll('[role=menuitem]')].map((b) => b.textContent)`);
    expect(items).toEqual(['Main', ...Array.from({ length: 22 }, (_, i) => `Panel ${i + 1}`)]);
    expect(await chrome.evaluate('button().getAttribute("aria-expanded")')).toBe('true');
    await mouse(await center(`menu().querySelectorAll('[role=menuitem]')[3]`));
    expect(await panels()).toEqual(['main', 'p3']);
    expect(await onButton()).toBe(true);
    expect(await chrome.evaluate('button().getAttribute("aria-expanded")')).toBe('false');
  }, 30000);

  it('is worked by touch: a tap opens the menu and a tap on an item adds its panel', async () => {
    await open('many', SIZES[1]);
    await tap(await center('button()'));
    expect(await chrome.evaluate('menu() !== null')).toBe(true);
    await tap(await center(`menu().querySelectorAll('[role=menuitem]')[1]`));
    expect(await panels()).toEqual(['main', 'p1']);
    expect(await chrome.evaluate('menu() === null')).toBe(true);
  }, 30000);

  for (const s of SIZES) {
    it(`does not move any other part of the viewer while the menu is open and after it is closed, at ${s.width}×${s.height}`, async () => {
      await open('many', s);
      await chrome.evaluate('audit.snap()');
      await chrome.evaluate('button().click()');
      await settled();
      expect(await chrome.evaluate('menu() !== null')).toBe(true);
      expect(await others()).toEqual([]);
      await press('Escape');
      await settled();
      expect(await others()).toEqual([]);
    }, 30000);
  }
});
