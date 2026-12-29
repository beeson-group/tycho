import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Scene } from '../src/scene';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI)
  throw new Error('the test of the controls on a page needs Google Chrome, which CI provides at /usr/bin/google-chrome');

interface Shown {
  panels: Record<string, { panel: string }>;
  layout: unknown;
}

describe.skipIf(chromePath === null)('the controls of a viewer on a page', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-add-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    const corpus = join(root, 'spec/conformance/broucke-mini');
    const scene = JSON.parse(readFileSync(join(corpus, 'scene.tys'), 'utf-8')) as Scene;
    scene.panels.side = { ...structuredClone(scene.panels.main!), label: 'side' };
    scene.controls = [{ kind: 'playback' }];
    scene.initial.panels = { a: { panel: 'main' }, b: { panel: 'main' } };
    scene.initial.layout = { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'a' }, b: { kind: 'panel', id: 'b' } };
    const block = (kind: string, bytes: Uint8Array) =>
      `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
    writeFileSync(
      join(dir, 'page.html'),
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>
html, body { margin: 0; height: 100%; background: #000; }
tycho-viewer { display: block; width: 100%; height: 100%; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark">${block('scene', new TextEncoder().encode(JSON.stringify(scene)))}${block('data', readFileSync(join(corpus, 'data.tyd')))}</tycho-viewer>
</body></html>`,
    );
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  async function open(phone = false): Promise<void> {
    await chrome.send(
      'Emulation.setDeviceMetricsOverride',
      phone ? { width: 390, height: 844, deviceScaleFactor: 3, mobile: true } : { width: 1000, height: 600, deviceScaleFactor: 1, mobile: false },
    );
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      while (!document.querySelector('tycho-viewer')?.state) {
        if (Date.now() - t0 > 20000) throw new Error('the viewer did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      window.v = document.querySelector('tycho-viewer');
      v.pause();
      v.shadowRoot.querySelector('[aria-label="Reset scene"]').click();
      for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
    })()`);
  }

  const shown = () => chrome.evaluate<Shown>('JSON.parse(JSON.stringify(v.state))');
  const grip = (id: string) =>
    chrome.evaluate<[number, number]>(`(() => {
      const r = v.shadowRoot.querySelector('.panel[data-id="${id}"] .pheader .grip').getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    })()`);
  const panel = (id: string) =>
    chrome.evaluate<{ left: number; top: number; width: number; height: number }>(`(() => {
      const r = v.shadowRoot.querySelector('.panel[data-id="${id}"]').getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    })()`);
  const frames = (count = 3): Promise<void> =>
    chrome.evaluate(`(async () => { for (let i = 0; i < ${count}; i++) await new Promise((r) => requestAnimationFrame(r)); })()`);
  const path = (a: [number, number], b: [number, number], steps = 12): [number, number][] =>
    Array.from({ length: steps + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / steps, a[1] + ((b[1] - a[1]) * i) / steps]);
  const mouse = (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', [x, y]: [number, number]) =>
    chrome.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: [number, number][]) =>
    chrome.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });

  it('take a page color written with light-dark() in the color scheme of the page', async () => {
    await open();
    const background = (scheme: string, theme: string) =>
      chrome.evaluate<string>(`(() => {
        document.documentElement.style.setProperty('--tycho-background', 'light-dark(#faf8f3, #0a0b0c)');
        document.documentElement.style.colorScheme = '${scheme}';
        v.setAttribute('theme', '${theme}');
        return v.style.getPropertyValue('--tycho-ui-background');
      })()`);
    expect(await background('dark', 'dark')).toBe('#0a0b0c');
    expect(await background('light', 'light')).toBe('#faf8f3');
  });

  it.each(['light', 'dark'])('have native controls drawn for the theme of the viewer on a page with a %s color scheme', async (page) => {
    await open();
    const schemes = await chrome.evaluate<string[]>(`(() => {
      document.documentElement.style.colorScheme = '${page}';
      return ['dark', 'light', 'dark'].map((theme) => {
        v.setAttribute('theme', theme);
        return getComputedStyle(v.shadowRoot.querySelector('footer')).colorScheme;
      });
    })()`);
    expect(schemes).toEqual(['dark', 'light', 'dark']);
  });

  it('move the panel whose header is dragged with a mouse beside the edge of the panel it is dropped near', async () => {
    await open();
    const before = await shown();
    const r = await panel('a');
    const to: [number, number] = [r.left + r.width * 0.08, r.top + r.height / 2];
    const steps = path(await grip('b'), to);
    await mouse('mousePressed', steps[0]!);
    for (const p of steps.slice(1)) await mouse('mouseMoved', p);
    await frames(1);
    expect(
      await chrome.evaluate(
        '[v.shadowRoot.querySelector(\'.panel[data-id="a"] .drop\').hidden, v.shadowRoot.querySelector(\'.panel[data-id="a"] .drop\').textContent]',
      ),
    ).toEqual([false, 'move left']);
    await mouse('mouseReleased', to);
    await frames();
    const after = await shown();
    expect(after.panels).toEqual(before.panels);
    expect(after.layout).toEqual({ kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'b' }, b: { kind: 'panel', id: 'a' } });
  }, 30000);

  it('swap the panel whose header is dragged with a finger with the panel on whose center it is dropped', async () => {
    await open(true);
    const before = await shown();
    const r = await panel('a');
    const to: [number, number] = [r.left + r.width / 2, r.top + r.height / 2];
    const steps = path(await grip('b'), to);
    await touch('touchStart', [steps[0]!]);
    for (const p of steps.slice(1)) await touch('touchMove', [p]);
    await touch('touchEnd', []);
    await frames();
    const after = await shown();
    expect(after.panels).toEqual(before.panels);
    expect(after.layout).toMatchObject({ a: { kind: 'panel', id: 'b' }, b: { kind: 'panel', id: 'a' } });
  }, 30000);

  it('show the grip of a frame handle without a hover and without the focus, and keep the label of the frame in place at a hover', async () => {
    await open();
    const read = () =>
      chrome.evaluate<{ hover: boolean; focus: boolean; grip: string; label: number }>(`(() => {
        const h = v.shadowRoot.querySelector('.pheader .handle');
        const grip = h.querySelector('.grip');
        return { hover: h.matches(':hover'), focus: h.matches(':focus-within'), grip: getComputedStyle(grip).visibility, label: h.querySelector('.lbl').getBoundingClientRect().left };
      })()`);
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 500, y: 590, buttons: 0 });
    const rest = await read();
    expect(rest).toMatchObject({ hover: false, focus: false, grip: 'visible' });
    const [x, y] = await chrome.evaluate<[number, number]>(`(() => {
      const r = v.shadowRoot.querySelector('.pheader .handle .body').getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    })()`);
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
    expect(await read()).toEqual({ ...rest, hover: true });
  }, 30000);

  it('display the whole name of the frame in each of two panels side by side on a phone', async () => {
    await open(true);
    const cut = await chrome.evaluate<number[]>(`[...v.shadowRoot.querySelectorAll('.pheader .handle')].map((handle) => {
      const label = handle.querySelector('.lbl');
      label.textContent = 'inertial, centered on m₂';
      return label.scrollWidth - label.clientWidth;
    })`);
    expect(cut).toEqual([0, 0]);
  });
  it('display every select with the chevron of the runtime, which the stylesheet turns down while the select is open', async () => {
    await open();
    await chrome.evaluate(`v.shadowRoot.querySelector('.disclose').click()`);
    const selects = await chrome.evaluate<{ label: string; appearance: string; chevron: boolean; turn: string }[]>(`(() =>
      [...v.shadowRoot.querySelectorAll('select')].map((s) => {
        const chev = s.parentElement.querySelector(':scope > .i-chevronRight');
        return { label: s.getAttribute('aria-label'), appearance: getComputedStyle(s).appearance, chevron: chev !== null, turn: getComputedStyle(chev).transform };
      }))()`);
    expect(selects.map((s) => s.label)).toEqual(['frame', 'Camera', 'frame', 'Camera', 'Playback speed', 'Size', 'Frame rate', 'Loops']);
    for (const s of selects) expect([s.label, s.appearance, s.chevron, s.turn]).toEqual([s.label, 'none', true, 'none']);
    const rules = await chrome.evaluate<string[]>(`[...v.shadowRoot.adoptedStyleSheets, ...v.shadowRoot.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules]).map((r) => r.selectorText ?? '').filter((t) => t.includes(':open'))`);
    expect(rules).toEqual([
      '.sel:has(select:open) > .chev',
      '.handle .caret:has(select:open)',
      '.handle .caret:has(select:open) svg',
      '.pheader .cam:has(select:open) .chev',
    ]);
  }, 30000);

  it('keep the text of a compact select in a panel header clear of its chevron', async () => {
    await open();
    const gaps = await chrome.evaluate<{ text: number; chevron: number; right: number }[]>(`(async () => {
      const bytes = (kind) => Uint8Array.from(atob(document.querySelector('script[data-tycho="' + kind + '"]').textContent.trim()), (c) => c.charCodeAt(0));
      const scene = JSON.parse(new TextDecoder().decode(bytes('scene')));
      const data = bytes('data');
      scene.inputs.mode = { kind: 'choice', values: ['one', 'two', 'three', 'four'], default: 'one', scope: 'per_panel' };
      scene.controls = [...scene.controls, { kind: 'tabs', input: 'mode', label: 'mode' }];
      await v.load(JSON.stringify(scene), data);
      for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
      return [...v.shadowRoot.querySelectorAll('.pheader .pc select')].map((s) => {
        const r = s.getBoundingClientRect();
        const cs = getComputedStyle(s);
        const c = s.parentElement.querySelector(':scope > .chev').getBoundingClientRect();
        return { text: r.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth), chevron: c.left, right: c.right - r.right };
      });
    })()`);
    expect(gaps).toHaveLength(2);
    for (const g of gaps) {
      expect(g.chevron).toBeGreaterThanOrEqual(g.text);
      expect(g.right).toBeLessThanOrEqual(0);
    }
  }, 30000);

  it('show the focus ring of a select that is reached with the keyboard', async () => {
    await open();
    const ring = await chrome.evaluate<[boolean, string]>(`(() => {
      const s = v.shadowRoot.querySelector('select[aria-label="Playback speed"]');
      s.focus();
      return [s.matches(':focus-visible'), getComputedStyle(s).outlineStyle];
    })()`);
    expect(ring).toEqual([true, 'solid']);
  }, 30000);
});
