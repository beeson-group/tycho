// Tests in a headless Google Chrome that a chip of the Add panel group adds a panel by a click and by Enter or Space, and that a drag of
// the chip with a mouse or a finger splits or replaces the panel it is dropped on. The page shows the corpus scene broucke-mini with
// two declared panels, "main" and "side". The test runs where Chrome is found, and fails in CI when it is not.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Scene } from '../src/scene';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the Add panel test needs Google Chrome, which CI provides at /usr/bin/google-chrome');

interface Shown {
  panels: Record<string, { panel: string }>;
  layout: unknown;
}

describe.skipIf(chromePath === null)('a chip of the Add panel group', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-add-'));
    await build({
      entryPoints: [join(root, 'web/src/index.ts')],
      bundle: true,
      format: 'iife',
      globalName: 'tycho',
      outfile: join(dir, 'tycho.js'),
      logLevel: 'error',
    });
    const corpus = join(root, 'spec/conformance/broucke-mini');
    const scene = JSON.parse(readFileSync(join(corpus, 'scene.tys'), 'utf-8')) as Scene;
    scene.panels.side = { ...structuredClone(scene.panels.main!), label: 'side' };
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

  /** Loads the page in its initial state, at 1000 by 600 px with a mouse, or at 390 by 844 px as a phone with a touch screen. */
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
      // a state stored by an earlier test is dropped
      v.shadowRoot.querySelector('[aria-label="Reset scene"]').click();
      for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
    })()`);
  }

  const shown = () => chrome.evaluate<Shown>('JSON.parse(JSON.stringify(v.state))');
  /** The center of the body of the chip labeled `label`, and the rectangle of the shown panel `id`, on the page. */
  const chip = (label: string) =>
    chrome.evaluate<[number, number]>(`(() => {
      const c = [...v.shadowRoot.querySelectorAll('.add .chip')].find((c) => c.textContent === ${JSON.stringify(label)});
      const r = c.querySelector('.body').getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    })()`);
  const panel = (id: string) =>
    chrome.evaluate<{ left: number; top: number; width: number; height: number }>(`(() => {
      const r = v.shadowRoot.querySelector('.panel[data-id="${id}"]').getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    })()`);
  const frames = (count = 3): Promise<void> =>
    chrome.evaluate(`(async () => { for (let i = 0; i < ${count}; i++) await new Promise((r) => requestAnimationFrame(r)); })()`);
  /** The points of a straight path from `a` to `b` in `steps` moves. */
  const path = (a: [number, number], b: [number, number], steps = 12): [number, number][] =>
    Array.from({ length: steps + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / steps, a[1] + ((b[1] - a[1]) * i) / steps]);
  const mouse = (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', [x, y]: [number, number]) =>
    chrome.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: [number, number][]) =>
    chrome.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const added = (before: Shown, after: Shown) => Object.keys(after.panels).filter((id) => !(id in before.panels));

  it('has a grip and a label, and neither a caret nor a menu', async () => {
    await open();
    const chips = await chrome.evaluate<string[][]>(
      `[...v.shadowRoot.querySelectorAll('.add .chip')].map((c) => [...c.children].map((e) => e.className + ':' + [...e.children].map((x) => x.getAttribute('class')).join(',')))`,
    );
    expect(chips).toEqual([['body:i i-grip grip,lbl'], ['body:i i-grip grip,lbl']]);
    expect(await chrome.evaluate(`v.shadowRoot.querySelectorAll('.add [aria-haspopup]:not([hidden])').length`)).toBe(0);
  }, 30000);

  it('adds its panel where there is most room at a click', async () => {
    await open();
    const before = await shown();
    const at = await chip('side');
    await mouse('mousePressed', at);
    await mouse('mouseReleased', at);
    await frames();
    const after = await shown();
    expect(added(before, after).map((id) => after.panels[id]!.panel)).toEqual(['side']);
  }, 30000);

  it.each(['Enter', ' '])(
    'adds its panel where there is most room at the key %j on the focused chip',
    async (key) => {
      await open();
      const before = await shown();
      await chrome.evaluate(`[...v.shadowRoot.querySelectorAll('.add .chip')].find((c) => c.textContent === 'side').querySelector('.body').focus()`);
      const code = key === 'Enter' ? { code: 'Enter', windowsVirtualKeyCode: 13 } : { code: 'Space', windowsVirtualKeyCode: 32 };
      await chrome.send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key === 'Enter' ? '\r' : ' ', ...code });
      await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key, ...code });
      await frames();
      const after = await shown();
      expect(added(before, after).map((id) => after.panels[id]!.panel)).toEqual(['side']);
    },
    30000,
  );

  it('splits the panel it is dragged onto with a mouse, beside the edge it is dropped near', async () => {
    await open();
    const before = await shown();
    const r = await panel('a');
    const to: [number, number] = [r.left + r.width * 0.92, r.top + r.height / 2];
    const steps = path(await chip('side'), to);
    await mouse('mousePressed', steps[0]!);
    for (const p of steps.slice(1)) await mouse('mouseMoved', p);
    await frames(1);
    expect(await chrome.evaluate('v.shadowRoot.querySelector(\'.panel[data-id="a"] .drop\').hidden')).toBe(false);
    await mouse('mouseReleased', to);
    await frames();
    const after = await shown();
    const [id] = added(before, after);
    expect(after.panels[id!]!.panel).toBe('side');
    expect(after.layout).toEqual({
      kind: 'split',
      dir: 'row',
      ratio: 0.5,
      a: { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'a' }, b: { kind: 'panel', id } },
      b: { kind: 'panel', id: 'b' },
    });
  }, 30000);

  it('replaces the panel it is dragged onto with a finger, when dropped on its center', async () => {
    await open(true);
    const before = await shown();
    const r = await panel('b');
    const to: [number, number] = [r.left + r.width / 2, r.top + r.height / 2];
    const steps = path(await chip('side'), to);
    await touch('touchStart', [steps[0]!]);
    for (const p of steps.slice(1)) await touch('touchMove', [p]);
    await touch('touchEnd', []);
    await frames();
    const after = await shown();
    expect(Object.keys(after.panels)).toHaveLength(Object.keys(before.panels).length);
    expect(Object.values(after.panels).map((p) => p.panel)).toEqual(['main', 'side']);
  }, 30000);
});
