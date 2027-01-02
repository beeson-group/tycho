import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Scene } from '../src/scene';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the tool strip needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const SIZES = [
  { name: 'desktop', width: 1200, height: 675, mobile: false },
  { name: 'phone', width: 390, height: 844, mobile: true },
] as const;
type Size = (typeof SIZES)[number];

function page(attributes: string, extra = '', grid = false, camera?: NonNullable<Scene['panels'][string]>['camera']): string {
  const corpus = join(root, 'spec/conformance/broucke-mini');
  const scene = JSON.parse(readFileSync(join(corpus, 'scene.tys'), 'utf-8')) as Scene;
  scene.title = 'Broucke families';
  if (!(scene.controls ?? []).some((c) => c.kind === 'playback')) scene.controls = [...(scene.controls ?? []), { kind: 'playback' }];
  if (grid) scene.panels.main!.layers.push({ kind: 'grid' });
  if (camera !== undefined) scene.panels.main!.camera = camera;
  scene.initial = {
    ...scene.initial,
    panels: { p1: { panel: 'main', inputs: { frame: 'rotating-pulsating' } }, p2: { panel: 'main', inputs: { frame: 'barycentric-inertial' } } },
    layout: { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'p1' }, b: { kind: 'panel', id: 'p2' } },
  };
  const block = (kind: string, bytes: Uint8Array) =>
    `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; height: 100%; background: #000; font-family: "Helvetica Neue", Arial, sans-serif; }
tycho-viewer { display: block; width: 100%; height: 100%; --tycho-interaction: rgb(0, 128, 255); --tycho-accent: rgb(255, 128, 0); }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark"${attributes}>${block('scene', new TextEncoder().encode(JSON.stringify(scene)))}${block('data', readFileSync(join(corpus, 'data.tyd')))}${extra}</tycho-viewer>
</body></html>`;
}

const PAGES: Record<string, string> = {
  board: page(' board="main"'),
  plain: page(''),
  chosen: page(' board="main" tools="undo redo clear"'),
  none: page(' board="main" tools=""'),
  minimal: page(' board="main" minimal'),
  slotted: page('', '<span slot="status">Converged</span><button slot="action">Optimize</button>'),
  titled: page('', '<button slot="title" style="width: 28px; height: 28px">M</button>'),
  few: page(' tools="reset zoom play"'),
  grid: page(' board="main"', '', true),
  orthographic: page(' board="main"', '', false, { kind: '3d', projection: 'orthographic' }),
  early: page(' board="main"').replace(
    '</body>',
    `<script>const early = document.querySelector('tycho-viewer'); window.before = early.state == null;
early.toolStrip.addTool({ id: 'grid', icon: 'table', label: 'Grid', kind: 'toggle' });</script></body>`,
  ),
};

describe.skipIf(chromePath === null)('the tool strip of a viewer', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-strip-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    for (const [name, html] of Object.entries(PAGES)) writeFileSync(join(dir, `${name}.html`), html);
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
      localStorage.clear();
      v.pause();
      v.shadowRoot.querySelector('[aria-label="Reset scene"]').click();
      window.tool = (id) => v.toolStrip.button(id);
      window.frames = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); };
      window.used = [];
      v.addEventListener('tycho-tool', (e) => used.push(e.detail));
      await frames();
    })()`);
  }

  const call = <T>(expr: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${expr} })()`);

  it('disables Undo, Redo, and Clear in place while there is nothing to undo, redo, or clear, and calls the board of the viewer', async () => {
    await open('board');
    const state = () => call<boolean[]>(`await frames(1); return ['undo', 'redo', 'clear'].map((id) => tool(id).disabled);`);
    expect(await state()).toEqual([true, true, true]);
    await call(`v.addSketch('p1', [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], { controlPoints: true }); v.markSketchHistory('p1');`);
    expect(await state()).toEqual([false, true, false]);
    await call(`tool('undo').click();`);
    expect([await state(), await call(`return v.sketches.p1.length;`)]).toEqual([[true, false, true], 0]);
    await call(`tool('redo').click();`);
    expect([await state(), await call(`return v.sketches.p1.length;`)]).toEqual([[false, true, false], 1]);
    await call(`tool('clear').click();`);
    expect(await call(`return v.sketches.p1.length;`)).toBe(0);
  }, 30000);

  for (const s of SIZES) {
    it(`keeps the tick labels and the axis titles of a 2d panel clear of the strip, and moves none when a tool is shown or hidden, on a ${s.name}`, async () => {
      await open('grid', s);
      const look = `await frames(4);
        const strip = v.toolStrip.getBoundingClientRect();
        const labels = [...v.shadowRoot.querySelectorAll('.panel[data-id="p1"] .labels > span')].filter((e) => !e.hidden && e.getBoundingClientRect().width > 0);
        const box = (e) => { const r = e.getBoundingClientRect(); return [e.textContent, Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]; };
        return { tools: v.toolStrip.toolIds.filter((id) => !tool(id).hidden).length, labels: labels.map(box),
          over: labels.filter((e) => { const r = e.getBoundingClientRect(); return r.left < strip.right && r.right > strip.left && r.top < strip.bottom && r.bottom > strip.top; }).map(box) };`;
      type Look = { tools: number; labels: (string | number)[][]; over: (string | number)[][] };
      const before = await call<Look>(look);
      expect(before.tools).toBeGreaterThanOrEqual(7);
      expect(before.labels.length).toBeGreaterThan(2);
      expect(before.over).toEqual([]);
      await call(`v.toolStrip.setShown('zoom', false);`);
      const hidden = await call<Look>(look);
      expect(hidden.tools).toBe(before.tools - 1);
      expect(hidden.labels).toEqual(before.labels);
      await call(`v.toolStrip.setShown('zoom', true);`);
      expect((await call<Look>(look)).labels).toEqual(before.labels);
    }, 60000);
  }

  for (const s of SIZES) {
    it(`plays and pauses the clock with one button left of the scrubber, in the Playback group of the footer, on a ${s.name}`, async () => {
      await open('plain', s);
      const look = `const cap = v.shadowRoot.querySelector('footer .cap.playback');
        const clock = cap.querySelector('tycho-clock');
        const buttons = [...v.shadowRoot.querySelectorAll('footer button, footer tycho-clock')].flatMap((e) => e.localName === 'tycho-clock' ? [...e.shadowRoot.querySelectorAll('button')] : [e]);
        const play = clock.shadowRoot.querySelector('button');
        const scrub = clock.shadowRoot.querySelector('input');
        const a = play.getBoundingClientRect(), b = scrub.getBoundingClientRect();
        return { plays: buttons.filter((e) => /^(Play|Pause)/.test(e.getAttribute('aria-label') ?? '')).length, sliders: v.shadowRoot.querySelectorAll('footer tycho-slider').length,
          scrub: [scrub.type, scrub.getAttribute('aria-label')], left: a.right <= b.left && Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) < 2,
          label: play.getAttribute('aria-label'), playing: v.playing, width: b.width };`;
      type Look = { plays: number; sliders: number; scrub: string[]; left: boolean; label: string; playing: boolean; width: number };
      const before = await call<Look>(look);
      expect(before).toMatchObject({ plays: 1, sliders: 0, scrub: ['range', 'Frame'], left: true, label: 'Play (k)', playing: false });
      expect(before.width).toBeGreaterThanOrEqual(100);
      await call(`v.shadowRoot.querySelector('footer tycho-clock').shadowRoot.querySelector('button').click(); await frames(1);`);
      expect(await call<Look>(look)).toMatchObject({ label: 'Pause (k)', playing: true });
      await call(`v.shadowRoot.querySelector('footer tycho-clock').shadowRoot.querySelector('button').click(); await frames(1);`);
      expect(await call<Look>(look)).toMatchObject({ label: 'Play (k)', playing: false });
    }, 30000);
  }

  it('fires tycho-play for a press of Play and for the key k, disables Play with the clock of the viewer, and keeps Space and k', async () => {
    await open('plain');
    await call(`window.plays = []; v.addEventListener('tycho-play', (e) => plays.push([e.detail.playing, v.playing]));
      const key = (k) => v.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k === ' ' ? 'Space' : 'Key' + k.toUpperCase(), bubbles: true, composed: true }));
      v.clock.shadowRoot.querySelector('button').click(); key('k'); key(' '); key(' ');`);
    expect(await call(`return [plays, v.playing];`)).toEqual([
      [
        [true, true],
        [false, false],
        [true, true],
        [false, false],
      ],
      false,
    ]);
    await call(`v.clock.disabled = true; v.clock.shadowRoot.querySelector('button').click();
      v.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', bubbles: true, composed: true }));`);
    expect(await call(`return [v.playing, plays.length, v.clock.shadowRoot.querySelector('button').disabled];`)).toEqual([false, 4, true]);
  }, 30000);

  it('steps and seeks with the keys of the clock, and with none of them while the clock of the viewer is disabled', async () => {
    await open('plain');
    const press = `const key = (k, code = k) => v.dispatchEvent(new KeyboardEvent('keydown', { key: k, code, bubbles: true, composed: true }));
      const seen = []; v.seekFrame(0);
      for (const [k, code] of [['ArrowRight'], ['5', 'Digit5'], ['ArrowLeft'], ['Home']]) { key(k, code); await frames(1); seen.push(v.clock.value); }
      return seen;`;
    const count = await call<number>(`return v.clock.max + 1;`);
    expect(await call(press)).toEqual([1, Math.round(count / 2), Math.round(count / 2) - 1, 0]);
    expect(await call(`v.clock.disabled = true; ${press}`)).toEqual([0, 0, 0, 0]);
  }, 30000);

  it('adds a tool of the page, sends tycho-tool for each use, and switches a toggle back when the event is cancelled', async () => {
    await open('plain');
    await call(`v.toolStrip.addTool({ id: 'grid', icon: 'table', label: 'Grid', kind: 'toggle' });
      v.toolStrip.addTool({ id: 'go', icon: 'play', label: 'Go' });`);
    expect(await call(`return v.toolStrip.toolIds.slice(-2);`)).toEqual(['grid', 'go']);
    await call(`tool('grid').click(); tool('go').click();`);
    expect(await call(`return [used, tool('grid').getAttribute('aria-pressed')];`)).toEqual([
      [
        { id: 'grid', pressed: true },
        { id: 'go', pressed: null },
      ],
      'true',
    ]);
    await call(`v.addEventListener('tycho-tool', (e) => e.preventDefault(), { once: true }); tool('grid').click();`);
    expect(await call(`return tool('grid').getAttribute('aria-pressed');`)).toBe('true');
  }, 30000);

  for (const s of SIZES) {
    it(`zooms a panel to a dragged box, brings the tool before it back, cancels at Escape, and is undone by Reset views, on a ${s.name}`, async () => {
      await open('board', s);
      const view = () => call<{ x0: number; x1: number; y0: number; y1: number }>(`return v.panelView('p1');`);
      const before = await view();
      const box = await call<{
        x0: number;
        y0: number;
        x1: number;
        y1: number;
      }>(`const r = v.shadowRoot.querySelector('.panel[data-id="p1"] .pbody').getBoundingClientRect();
        return { x0: r.left + r.width * 0.45, y0: r.top + r.height * 0.4, x1: r.left + r.width * 0.75, y1: r.top + r.height * 0.6 };`);
      await call(`tool('pencil').click(); tool('zoom').click(); await frames();`);
      expect(await call(`return [tool('zoom').getAttribute('aria-pressed'), tool('pencil').getAttribute('aria-pressed')];`)).toEqual(['true', 'true']);
      if (s.mobile) {
        await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x0, y: box.y0, id: 0 }] });
        await chrome.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: box.x1, y: box.y1, id: 0 }] });
        await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x0, y: box.y0, button: 'left', buttons: 1, clickCount: 1 });
        await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x1, y: box.y1, button: 'left', buttons: 1 });
        await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x1, y: box.y1, button: 'left', buttons: 0, clickCount: 1 });
      }
      await call(`await frames();`);
      const zoomed = await view();
      expect(zoomed.x1 - zoomed.x0).toBeLessThan(0.6 * (before.x1 - before.x0));
      expect(
        await call(`return [tool('zoom').getAttribute('aria-pressed'), tool('pencil').getAttribute('aria-pressed'), v.sketches.p1?.length ?? 0];`),
      ).toEqual(['false', 'true', 0]);
      await call(`tool('zoom').click(); await frames();
        v.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true })); await frames();`);
      expect(await call(`return [tool('zoom').getAttribute('aria-pressed'), !!v.shadowRoot.querySelector('.zoomveil')];`)).toEqual(['false', false]);
      await call(`tool('reset').click(); await frames(4);`);
      const back = await view();
      expect(back.x1 - back.x0).toBeCloseTo(before.x1 - before.x0, 6);
    }, 30000);
  }
});
