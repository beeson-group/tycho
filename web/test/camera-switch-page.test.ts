import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Container } from '../src/container';
import type { PanelView } from '../src/runtime/board';
import type { Scene, State } from '../src/scene';
import { validate } from '../src/validate';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the camera switch test needs Google Chrome, which CI provides at /usr/bin/google-chrome');

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
interface Header {
  panel: Box;
  header: Box;
  parts: { name: string; box: Box; topmost: boolean }[];
  select: Box;
  selectOnTop: boolean;
  label: string;
  labelWhole: boolean;
}

const TOUCH = 36;
const inside = (a: Box, b: Box): boolean => a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;

describe.skipIf(chromePath === null)('the camera switch of a panel', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-camera-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    const corpus = join(root, 'spec/conformance/two-panels');
    const data = new Uint8Array(readFileSync(join(corpus, 'data.tyd')));
    const container = await Container.parse(data);
    const block = (kind: string, bytes: Uint8Array) =>
      `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
    const page = (name: string, attributes: string, change: (scene: Scene) => void) => {
      const scene = JSON.parse(readFileSync(join(corpus, 'scene.tys'), 'utf-8')) as Scene;
      change(scene);
      validate(scene, container);
      writeFileSync(
        join(dir, name),
        `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; height: 100%; background: #000; font-family: "Helvetica Neue", Arial, sans-serif; }
tycho-viewer { display: block; width: 100%; height: 100%; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark" ${attributes}>${block('scene', new TextEncoder().encode(JSON.stringify(scene)))}${block('data', data)}</tycho-viewer>
</body></html>`,
      );
    };
    page('page.html', '', () => undefined);
    page('out.html', '', (scene) => (scene.panels.v!.camera_switch = false));
    page('slide.html', 'minimal', () => undefined);
    page('panels.html', 'minimal="panels"', () => undefined);
    page('pencil.html', 'board="v"', () => undefined);
    page('pencil-3d.html', 'board="v"', (scene) => (scene.panels.v!.camera = { kind: '3d' }));
    page('narrow.html', '', (scene) => ((scene.initial.layout as { ratio: number }).ratio = 0.12));
    page('narrow-pencil.html', 'board="v"', (scene) => ((scene.initial.layout as { ratio: number }).ratio = 0.12));
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const frames = (count = 2): Promise<void> =>
    chrome.evaluate(`(async () => { for (let i = 0; i < ${count}; i++) await new Promise((r) => requestAnimationFrame(r)); })()`);

  async function open(name = 'page.html', { phone = false, keep = false, reduced = false } = {}): Promise<void> {
    await chrome.send(
      'Emulation.setDeviceMetricsOverride',
      phone ? { width: 390, height: 844, deviceScaleFactor: 3, mobile: true } : { width: 1200, height: 675, deviceScaleFactor: 1, mobile: false },
    );
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
    await chrome.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] });
    await chrome.send('Page.navigate', { url: `file://${join(dir, name)}` });
    await chrome.evaluate(`(async () => {
        const t0 = Date.now();
        while (!document.querySelector('tycho-viewer')?.state) {
          if (Date.now() - t0 > 20000) throw new Error('the viewer did not load');
          await new Promise((r) => setTimeout(r, 50));
        }
        window.v = document.querySelector('tycho-viewer');
        if (${!keep}) v.reset();
        window.cam = (pid) => v.shadowRoot.querySelector('.panel[data-id="' + pid + '"] .cam');
        window.choose = (pid, name) => { const s = cam(pid).querySelector('select'); s.value = name; s.dispatchEvent(new Event('change', { bubbles: true })); };
        window.moving = (pid) => v.renderer.panels.get(pid).transition !== null;
        window.board = (pid) => [v.shadowRoot.querySelector('.panel[data-id="' + pid + '"] .pbody').classList.contains('board'), (v.sketches[pid] ?? []).length];
        window.sketches = [];
        document.addEventListener('tycho-sketch', (e) => sketches.push({ change: e.detail.change, live: e.detail.live, points: e.detail.sketch === null ? null : Array.from(e.detail.sketch.controlPoints) }));
        await document.fonts.ready;
      })()`);
    await frames();
  }

  const call = <T>(expression: string): Promise<T> => chrome.evaluate<T>(`(() => { const out = (${expression}); return out === undefined ? null : out; })()`);
  const state = (): Promise<State> => call('JSON.parse(JSON.stringify(v.state))');
  async function choose(pid: string, name: string): Promise<void> {
    await call(`choose('${pid}', '${name}')`);
    await chrome.evaluate(`(async () => { do await new Promise((r) => requestAnimationFrame(r)); while (moving('${pid}')); })()`);
    await frames();
  }
  const view = (pid = 'p1'): Promise<PanelView | null> =>
    call(`((p, r) => p === null ? null : ({ ...p, left: p.left + r.left, top: p.top + r.top }))(v.panelView('${pid}'), v.getBoundingClientRect())`);

  function header(pid = 'p1'): Promise<Header> {
    return call(`(() => {
      const root = v.shadowRoot;
      const box = (e) => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
      const topmost = (e) => {
        const r = e.getBoundingClientRect();
        const hit = root.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
        return hit !== null && (e === hit || e.contains(hit));
      };
      const panel = root.querySelector('.panel[data-id="${pid}"]');
      const header = panel.querySelector('.pheader');
      const select = panel.querySelector('.cam select');
      const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const parts = [...header.children].flatMap((e) => (e.classList.contains('tools') ? [...e.children] : [e])).filter(shown);
      return {
        panel: box(panel),
        header: box(header),
        parts: parts.map((e) => ({ name: e.getAttribute('aria-label') ?? e.className, box: box(e), topmost: topmost(e) })),
        select: box(select),
        selectOnTop: topmost(select),
        label: panel.querySelector('.cam .lbl').textContent,
        labelWhole: [...panel.querySelectorAll('.cam .lbl')].every((e) => e.scrollWidth <= e.clientWidth),
      };
    })()`);
  }

  const mouse = (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', [x, y]: [number, number], pressed = true): Promise<unknown> =>
    chrome.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: pressed && type !== 'mouseReleased' ? 1 : 0, clickCount: 1 });
  async function drag(path: [number, number][]): Promise<void> {
    await mouse('mousePressed', path[0]!);
    for (const at of path.slice(1)) await mouse('mouseMoved', at);
    await mouse('mouseReleased', path[path.length - 1]!);
    await frames();
  }
  const arc = (cx: number, cy: number, radius: number, a0: number, a1: number): [number, number][] =>
    Array.from({ length: 40 }, (_, i) => {
      const a = a0 + ((a1 - a0) * i) / 39;
      return [cx + radius * Math.cos(a), cy + radius * Math.sin(a)];
    });

  it('offers the cameras 3d, xy, xz, and yz in the header of each panel, and shows the one that is picked', async () => {
    await open();
    const offered = await call<{ names: string[]; value: string; label: string | null; tag: string }[]>(
      `['p1', 'p2'].map((pid) => { const s = cam(pid).querySelector('select'); return { names: [...s.options].map((o) => o.value), value: s.value, label: s.getAttribute('aria-label'), tag: s.tagName }; })`,
    );
    expect(offered).toEqual(Array(2).fill({ names: ['3d', 'xy', 'xz', 'yz'], value: 'xy', label: 'Camera', tag: 'SELECT' }));
    const xy = (await view())!;
    await choose('p1', 'xz');
    expect((await state()).panels).toMatchObject({ p1: { panel: 'v', camera: 'xz' }, p2: { panel: 'v' } });
    expect((await state()).panels.p2).not.toHaveProperty('camera');
    expect((await header()).label).toBe('xz');
    const xz = (await view())!;
    expect([xz.x0, xz.x1]).toEqual([expect.closeTo(xy.x0, 6), expect.closeTo(xy.x1, 6)]);
    await choose('p1', '3d');
    expect((await state()).panels.p1).toMatchObject({ camera: '3d' });
    expect(await view()).toBeNull();
    expect(await call(`v.renderer.orbitPanels()`)).toEqual(['p1']);
    expect(await call(`['p1', 'p2'].map((pid) => v.shadowRoot.querySelector('.panel[data-id="' + pid + '"] .hint').hidden)`)).toEqual([false, true]);
    await choose('p1', 'xy');
    expect((await state()).panels.p1).not.toHaveProperty('camera');
    expect(await view()).toEqual(Object.fromEntries(Object.entries(xy).map(([k, x]) => [k, expect.closeTo(x, 6)])));
  }, 60000);

  it('keeps the camera of a panel when the layout changes, when a panel is copied, and when the page is opened again', async () => {
    await open();
    await choose('p1', 'yz');
    await call(`v.shadowRoot.querySelector('.add').click()`);
    const items = await call<string[]>(`[...v.shadowRoot.querySelectorAll('.menu [role=menuitem]')].map((b) => b.textContent)`);
    expect(items).toHaveLength(1);
    await call(`v.shadowRoot.querySelector('.menu [role=menuitem]').click()`);
    await frames();
    const added = await state();
    expect(Object.keys(added.panels)).toHaveLength(3);
    expect(added.panels.p1).toMatchObject({ camera: 'yz' });
    await call(`v.shadowRoot.querySelector('.panel[data-id="p2"] [aria-label="Close panel"]').click()`);
    await frames();
    expect((await state()).panels.p1).toMatchObject({ camera: 'yz' });
    expect((await header()).label).toBe('yz');
    await chrome.evaluate(`new Promise((r) => setTimeout(r, 600))`);
    await open('page.html', { keep: true });
    expect((await state()).panels.p1).toMatchObject({ camera: 'yz' });
    expect((await header()).label).toBe('yz');
    expect(await call(`cam('p1').querySelector('select').value`)).toBe('yz');
  }, 60000);

  it('takes a finger on a phone, at a size of 36 px or more inside the panel', async () => {
    await open('page.html', { phone: true });
    expect(await call(`matchMedia('(pointer: coarse)').matches`)).toBe(true);
    for (const pid of ['p1', 'p2']) {
      const h = await header(pid);
      const at = `${pid}: ${JSON.stringify(h)}`;
      expect(h.select.right - h.select.left, at).toBeGreaterThanOrEqual(TOUCH);
      expect(h.select.bottom - h.select.top, at).toBeGreaterThanOrEqual(TOUCH);
      expect(inside(h.select, h.panel), at).toBe(true);
      expect(h.selectOnTop, at).toBe(true);
    }
    const h = await header();
    await call(`(window.taps = [], cam('p1').querySelector('select').addEventListener('pointerdown', (e) => taps.push(e.pointerType)))`);
    const point = { x: (h.select.left + h.select.right) / 2, y: h.select.bottom - 2 };
    await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await frames();
    expect(await call(`taps`)).toEqual(['touch']);
    expect(await call(`v.shadowRoot.querySelector('.root').classList.contains('dragging')`)).toBe(false);
    await choose('p1', 'xz');
    expect((await state()).panels.p1).toMatchObject({ camera: 'xz' });
  }, 60000);

  const pencilOf = (): string => `v.toolStrip.button('pencil')`;
  const pencil = (): Promise<{ pressed: string | null; disabled: boolean } | null> =>
    call(`((b) => b === null ? null : ({ pressed: b.getAttribute('aria-pressed'), disabled: b.disabled }))(${pencilOf()})`);

  it('adds the stored sketches of a board with a pencil again only on the plane in which they were traced', async () => {
    await open('pencil.html');
    await choose('p1', 'xz');
    await call(`${pencilOf()}.click()`);
    const p = (await view())!;
    await drag(arc(p.left + p.width / 2, p.top + p.height / 2, 80, 3.6, 5.8));
    expect(await call(`board('p1')`)).toEqual([true, 1]);
    const stored = `new Promise((r) => setTimeout(r, 600))`;
    await chrome.evaluate(stored);
    await open('pencil.html', { keep: true });
    expect((await state()).panels.p1).toMatchObject({ camera: 'xz' });
    expect(await call(`board('p1')`)).toEqual([true, 1]);
    expect(await pencil()).toEqual({ pressed: 'true', disabled: false });
    await chrome.evaluate(stored);
    await call(`(() => {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        const s = JSON.parse(localStorage.getItem(key));
        if (s.layout === undefined || s.panels?.p1?.camera !== 'xz') continue;
        delete s.panels.p1.camera;
        localStorage.setItem(key, JSON.stringify(s));
      }
    })()`);
    await open('pencil.html', { keep: true });
    expect((await state()).panels.p1).not.toHaveProperty('camera');
    expect(await call(`board('p1')`)).toEqual([false, 0]);
    expect(await pencil()).toEqual({ pressed: 'false', disabled: false });
  }, 60000);
});
