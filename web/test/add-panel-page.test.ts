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
    await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 0 }] });
    await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await chrome.evaluate('new Promise((r) => setTimeout(r, 300))');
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

  for (const s of SIZES) {
    it.each(['two', 'many'] as const)(
      `shows one Add panel button, and no handles, in the header with %s declared panels at ${s.width}×${s.height}`,
      async (name) => {
        await open(name, s);
        const got = await chrome.evaluate<{
          count: number;
          label: string;
          tip: string;
          inHeader: boolean;
          shown: boolean;
          inside: boolean;
          groups: number;
        }>(`(() => {
        const b = button();
        const r = b.getBoundingClientRect();
        return {
          count: v.shadowRoot.querySelectorAll('button.add').length,
          label: b.getAttribute('aria-label'),
          tip: b.dataset.tip,
          inHeader: b.closest('.pheader') !== null && b.closest('header') === null,
          shown: b.getClientRects().length > 0,
          inside: r.left >= 0 && r.right <= innerWidth,
          groups: v.shadowRoot.querySelectorAll('.handles').length,
        };
      })()`);
        expect(got).toEqual({ count: 1, label: 'Add panel', tip: 'Add panel', inHeader: true, shown: true, inside: true, groups: 0 });
      },
      30000,
    );
  }

  const corner = `(() => {
    const hosts = [...v.shadowRoot.querySelectorAll('.panel')].filter((p) => p.querySelector('.pheader'));
    const box = (p) => p.getBoundingClientRect();
    const top = Math.min(...hosts.map((p) => box(p).top));
    const right = hosts.filter((p) => Math.abs(box(p).top - top) <= 0.5).sort((a, b) => box(b).right - box(a).right)[0];
    const tools = button().parentElement;
    return { inCorner: right.contains(button()), last: tools.classList.contains('tools') && tools.lastElementChild === button() };
  })()`;

  it('places the button at the right end of the tools of the header of the top right panel, and moves it there when a panel is added', async () => {
    await open('many');
    expect(await chrome.evaluate(corner)).toEqual({ inCorner: true, last: true });
    await mouse(await center('button()'));
    await mouse(await center(`menu().querySelectorAll('[role=menuitem]')[1]`));
    await settled();
    expect(await panels()).toEqual(['main', 'p1']);
    expect(await chrome.evaluate(corner)).toEqual({ inCorner: true, last: true });
  }, 30000);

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

  it('closes the menu at Escape, with the focus on the button', async () => {
    await open('two');
    await mouse(await center('button()'));
    expect(await chrome.evaluate('menu() !== null')).toBe(true);
    await press('Escape');
    expect(await onButton()).toBe(true);
    expect(await panels()).toEqual(['main']);
  }, 30000);

  it.each([
    ['the picture', `v.shadowRoot.querySelector('.panel-area')`],
    ['the title', `v.shadowRoot.querySelector('header h1')`],
  ])(
    'closes the menu at a press outside it, on %s, with the focus on the button',
    async (_, target) => {
      await open('two');
      await mouse(await center('button()'));
      expect(await chrome.evaluate('menu() !== null')).toBe(true);
      await mouse(await center(target));
      expect(await onButton()).toBe(true);
      expect(await panels()).toEqual(['main']);
    },
    30000,
  );

  it('closes the menu at a tap outside it, with the focus on the button', async () => {
    await open('two', SIZES[1]);
    await tap(await center('button()'));
    expect(await chrome.evaluate('menu() !== null')).toBe(true);
    await tap(await center(`v.shadowRoot.querySelector('.panel-area')`));
    expect(await onButton()).toBe(true);
    expect(await panels()).toEqual(['main']);
  }, 30000);

  it('leaves the focus on a control outside the menu that is pressed while the menu is open', async () => {
    await open('two');
    await mouse(await center('button()'));
    await mouse(await center(`v.shadowRoot.querySelector('[aria-label="Playback speed"]')`));
    expect(await chrome.evaluate(`menu() === null && focused() === v.shadowRoot.querySelector('[aria-label="Playback speed"]')`)).toBe(true);
  }, 30000);

  it('is worked with the keyboard alone: Tab to the button, Enter, the arrow keys, and Enter add a panel', async () => {
    await open('many');
    await chrome.evaluate('v.focus()');
    for (let i = 0; i < 30 && !(await chrome.evaluate<boolean>('focused() === button()')); i++) await press('Tab');
    expect(await chrome.evaluate('focused() === button()')).toBe(true);
    await press('Enter');
    expect(await chrome.evaluate('focused()?.textContent')).toBe('Main');
    await press('ArrowDown');
    await press('ArrowDown');
    expect(await chrome.evaluate('focused()?.textContent')).toBe('Panel 2');
    await press('Enter');
    expect(await panels()).toEqual(['main', 'p2']);
    expect(await onButton()).toBe(true);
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

  it('fits the menu of twenty-three panels into a phone 320 pixels wide, and scrolls inside it to the last item', async () => {
    await open('many', SIZES[2]);
    await chrome.evaluate('button().click()');
    await frames();
    const box = await chrome.evaluate<{ left: number; right: number; top: number; bottom: number; scrolls: boolean }>(`(() => {
      const m = menu();
      const r = m.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, scrolls: m.scrollHeight > m.clientHeight };
    })()`);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(320);
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.bottom).toBeLessThanOrEqual(640);
    expect(box.scrolls).toBe(true);
    await press('End');
    const last = await chrome.evaluate<{ text: string; within: boolean }>(`(() => {
      const m = menu().getBoundingClientRect();
      const r = focused().getBoundingClientRect();
      return { text: focused().textContent, within: r.top >= m.top - 0.5 && r.bottom <= m.bottom + 0.5 };
    })()`);
    expect(last).toEqual({ text: 'Panel 22', within: true });
  }, 30000);

  it.each([
    ['one', true],
    ['kiosk', false],
    ['kioskPanels', false],
    ['minimal', false],
    ['slide', false],
    ['panels', true],
  ] as const)(
    'shows the button on the page %s: %s',
    async (name, shown) => {
      await open(name);
      expect(await chrome.evaluate(`!!button() && button().getClientRects().length > 0`)).toBe(shown);
    },
    30000,
  );
});
