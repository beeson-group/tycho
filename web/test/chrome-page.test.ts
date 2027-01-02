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
});
