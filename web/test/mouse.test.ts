import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Container } from '../src/container';
import type { Camera, Scene } from '../src/scene';
import { validate } from '../src/validate';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the mouse buttons needs Google Chrome, which CI provides at /usr/bin/google-chrome');

type Button = 'middle' | 'right';
type Point = [number, number];
interface View {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  left: number;
  top: number;
  width: number;
  height: number;
}
interface Shot {
  scale: number;
  target: Point;
  kept: Point;
}

describe.skipIf(chromePath === null)('the middle and the right mouse button on a panel', { timeout: 60_000 }, () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-mouse-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    const corpus = join(root, 'spec/conformance/two-panels');
    const data = new Uint8Array(readFileSync(join(corpus, 'data.tyd')));
    const container = await Container.parse(data);
    const block = (kind: string, bytes: Uint8Array) =>
      `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
    const page = (name: string, camera: Camera, attributes = '') => {
      const scene = JSON.parse(readFileSync(join(corpus, 'scene.tys'), 'utf-8')) as Scene;
      scene.panels.v!.camera = camera;
      validate(scene, container);
      writeFileSync(
        join(dir, name),
        `<!doctype html><html><head><meta charset="utf-8"><style>
html, body { margin: 0; height: 100%; background: #000; }
tycho-viewer { display: block; width: 100%; height: 100%; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark"${attributes}>${block('scene', new TextEncoder().encode(JSON.stringify(scene)))}${block('data', data)}</tycho-viewer>
</body></html>`,
      );
    };
    page('2d.html', { kind: '2d', plane: 'xy' });
    page('3d.html', { kind: '3d' });
    page('ortho.html', { kind: '3d', projection: 'orthographic' });
    page('kiosk.html', { kind: '3d' }, ' kiosk');
    page('no-tools.html', { kind: '3d' }, ' tools=""');
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const frames = (count = 2): Promise<void> =>
    chrome.evaluate(`(async () => { for (let i = 0; i < ${count}; i++) await new Promise((r) => requestAnimationFrame(r)); })()`);

  async function open(name: string): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 600, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Page.navigate', { url: `file://${join(dir, name)}` });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      while (!document.querySelector('tycho-viewer')?.state) {
        if (Date.now() - t0 > 20000) throw new Error('the viewer did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      window.v = document.querySelector('tycho-viewer');
      window.menus = { opened: 0, prevented: 0 };
      window.addEventListener('contextmenu', (e) => menus[e.defaultPrevented ? 'prevented' : 'opened']++);
      const panel = () => v.renderer.panels.get('p1');
      while (panel()?.controls == null || panel().rect.w < 1) await new Promise((r) => requestAnimationFrame(r));
      window.onPage = (q) => {
        const p = panel();
        const r = p.element.getBoundingClientRect();
        p.camera.updateMatrixWorld();
        const n = q.clone().project(p.camera);
        return [r.left + ((n.x + 1) / 2) * r.width, r.top + ((1 - n.y) / 2) * r.height];
      };
      window.remember = () => (window.kept = panel().controls.target.clone());
      window.shot = () => {
        const p = panel();
        const t = p.controls.target;
        const up = p.camera.up.clone().set(0, 1, 0).applyQuaternion(p.camera.quaternion);
        const a = onPage(t.clone()), b = onPage(t.clone().add(up));
        return { scale: Math.hypot(b[0] - a[0], b[1] - a[1]) / p.element.getBoundingClientRect().height, target: a, kept: onPage(kept) };
      };
    })()`);
    await frames(4);
  }

  const middle = (): Promise<Point> =>
    chrome.evaluate<Point>(
      `(() => { const r = v.renderer.panels.get('p1').element.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
    );
  const shot = (): Promise<Shot> => chrome.evaluate<Shot>('shot()');
  const view = (): Promise<View> =>
    chrome.evaluate<View>(`((p, r) => ({ ...p, left: p.left + r.left, top: p.top + r.top }))(v.panelView('p1'), v.getBoundingClientRect())`);
  const toPlane = (p: View, [x, y]: Point): Point => [p.x0 + ((x - p.left) / p.width) * (p.x1 - p.x0), p.y1 - ((y - p.top) / p.height) * (p.y1 - p.y0)];
  const toPage = (p: View, [a, b]: Point): Point => [p.left + ((a - p.x0) / (p.x1 - p.x0)) * p.width, p.top + ((p.y1 - b) / (p.y1 - p.y0)) * p.height];

  const send = (type: string, [x, y]: Point, button: 'none' | 'left' | Button, buttons: number, modifiers = 0) =>
    chrome.send('Input.dispatchMouseEvent', { type, x, y, button, buttons, modifiers, clickCount: type === 'mouseMoved' ? 0 : 1 });

  async function drag(button: 'left' | Button, from: Point, by: Point, during?: () => Promise<void>, modifiers = 0): Promise<void> {
    const buttons = { left: 1, right: 2, middle: 4 }[button];
    await send('mouseMoved', from, 'none', 0, modifiers);
    await send('mousePressed', from, button, buttons, modifiers);
    for (let i = 1; i <= 10; i++) {
      await send('mouseMoved', [from[0] + (by[0] * i) / 10, from[1] + (by[1] * i) / 10], button, buttons, modifiers);
      await frames(1);
    }
    await during?.();
    await send('mouseReleased', [from[0] + by[0], from[1] + by[1]], button, 0, modifiers);
    await frames();
  }

  const click = (button: 'left' | Button, at: Point, modifiers = 0) => drag(button, at, [2, 1], undefined, modifiers);

  async function escape(modifiers = 0): Promise<void> {
    for (const type of ['keyDown', 'keyUp'])
      await chrome.send('Input.dispatchKeyEvent', { type, modifiers, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await frames();
  }

  interface Lens {
    lit: boolean;
    box: number[] | null;
  }
  const lens = (): Promise<Lens> =>
    chrome.evaluate<Lens>(`(() => {
      const box = v.shadowRoot.querySelector('.zoombox');
      const r = box?.getBoundingClientRect();
      return { lit: v.toolStrip.pressed('zoom'), box: box == null || box.hidden ? null : [r.left, r.top, r.width, r.height].map(Math.round) };
    })()`);
  const OFF: Lens = { lit: false, box: null };
  const ON: Lens = { lit: true, box: null };
  const pose = (): Promise<number[]> =>
    chrome.evaluate<number[]>(
      `(() => { const p = v.renderer.panels.get('p1'); return [...p.camera.quaternion.toArray(), ...p.camera.position.toArray(), p.camera.zoom, ...p.controls.target.toArray()]; })()`,
    );
  const settled = async () => {
    await chrome.evaluate(`(async () => { while (v.renderer.panels.get('p1').transition != null) await new Promise((r) => requestAnimationFrame(r)); })()`);
    await frames();
  };

  const close = (a: Point, b: Point, px = 0.01) => Math.hypot(a[0] - b[0], a[1] - b[1]) < px;

  for (const page of ['3d.html', 'ortho.html']) {
    describe(`under a 3d camera, on ${page}`, () => {
      it('zooms to the rectangle of a drag with the right button, without a turn or a pan before the release', async () => {
        await open(page);
        const [x, y] = await middle();
        await chrome.evaluate('remember()');
        const before = [await shot(), await pose()] as const;
        const from: Point = [x - 60, y - 40];
        await drag('right', from, [120, 80], async () => {
          expect(await lens()).toEqual({ lit: true, box: [from[0], from[1], 120, 80].map(Math.round) });
          expect(await pose()).toEqual(before[1]);
        });
        await settled();
        expect(await lens()).toEqual(OFF);
        expect((await shot()).scale / before[0].scale).toBeGreaterThan(2);
        const turn = (await pose()).slice(0, 4);
        before[1].slice(0, 4).forEach((q, k) => expect(turn[k]).toBeCloseTo(q, 6));
        expect(await chrome.evaluate('menus')).toEqual({ opened: 0, prevented: 1 });
      });

      it('pans by a drag with the middle button, moving the depth of the target as far as the pointer', async () => {
        await open(page);
        const [x, y] = await middle();
        await chrome.evaluate('remember()');
        const before = await shot();
        await drag('middle', [x - 50, y + 20], [90, -40]);
        const after = await shot();
        expect(after.scale / before.scale).toBeCloseTo(1, 6);
        expect(close(after.kept, [before.target[0] + 90, before.target[1] - 40]), `the target moved to ${after.kept}`).toBe(true);
      });
    });
  }

  for (const board of [false, true]) {
    describe(`under a 2d camera${board ? ' on a board' : ''}`, () => {
      it('zooms to the rectangle of a drag with the right button, and leaves the sketches as they are', async () => {
        await open('2d.html');
        if (board) await chrome.evaluate(`v.setBoardMode('p1', 'sketch')`);
        const [x, y] = await middle();
        const from: Point = [x - 120, y + 60];
        const before = await view();
        const [a, b] = [toPlane(before, from), toPlane(before, [from[0] + 100, from[1] - 70])];
        await drag('right', from, [100, -70], async () => {
          expect(await lens()).toEqual({ lit: true, box: [from[0], from[1] - 70, 100, 70].map(Math.round) });
          expect(await view()).toEqual(before);
        });
        expect(await lens()).toEqual(OFF);
        const zoomed = await view();
        expect((zoomed.x0 + zoomed.x1) / 2).toBeCloseTo((a[0] + b[0]) / 2, 3);
        expect((zoomed.y0 + zoomed.y1) / 2).toBeCloseTo((a[1] + b[1]) / 2, 3);
        expect((zoomed.x1 - zoomed.x0) / (before.x1 - before.x0)).toBeLessThan(0.5);
        expect(await chrome.evaluate('menus')).toEqual({ opened: 0, prevented: 1 });
        expect(await chrome.evaluate(`v.sketches.p1 ?? []`)).toEqual([]);
      });

      it('pans by a drag with the middle button as far as the pointer moves', async () => {
        await open('2d.html');
        if (board) await chrome.evaluate(`v.setBoardMode('p1', 'sketch')`);
        const [x, y] = await middle();
        const before = await view();
        const under = toPlane(before, [x, y]);
        await drag('middle', [x, y], [90, -40]);
        const after = await view();
        expect((after.x1 - after.x0) / (before.x1 - before.x0)).toBeCloseTo(1, 6);
        expect(close(toPage(after, under), [x + 90, y - 40]), `the point under the press moved to ${toPage(after, under)}`).toBe(true);
        expect(await chrome.evaluate(`v.sketches.p1 ?? []`)).toEqual([]);
      });
    });
  }

  for (const page of ['2d.html', '3d.html']) {
    describe(`a right click on ${page}`, () => {
      const PLACES = `[...v.shadowRoot.querySelectorAll('*'), ...v.toolStrip.shadowRoot.querySelectorAll('button')].filter((e) => !e.closest('.zoomveil'))
        .map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].join(); }).join(' ')`;

      it('turns the zoom tool on and off, without moving a part', async () => {
        await open(page);
        const at = await middle();
        const [places, before] = [await chrome.evaluate<string>(PLACES), await pose()];
        await click('right', at);
        expect(await lens()).toEqual(ON);
        expect(await chrome.evaluate(PLACES)).toBe(places);
        await click('right', at);
        expect(await lens()).toEqual(OFF);
        expect(await chrome.evaluate(PLACES)).toBe(places);
        expect(await pose()).toEqual(before);
        expect(await chrome.evaluate('menus')).toEqual({ opened: 0, prevented: 2 });
      });

      it('gives the rectangle to the next drag with the left button, and Escape turns the tool off, also during a drag', async () => {
        await open(page);
        const [x, y] = await middle();
        const before = await pose();
        await click('right', [x, y]);
        await escape();
        expect(await lens()).toEqual(OFF);
        for (const button of ['left', 'right'] as const) {
          await click('right', [x, y]);
          await drag(button, [x - 50, y - 50], [100, 100], async () => {
            expect(await lens()).toEqual({ lit: true, box: [x - 50, y - 50, 100, 100].map(Math.round) });
            await escape();
            expect(await lens()).toEqual(OFF);
          });
          expect(await lens()).toEqual(OFF);
          expect(await pose()).toEqual(before);
        }
        await click('right', [x, y]);
        await drag('left', [x - 50, y - 50], [100, 100]);
        await settled();
        expect(await lens()).toEqual(OFF);
        expect(await pose()).not.toEqual(before);
      });

      it('is not told by a press with the right button during a drag with the left button', async () => {
        await open(page);
        const [x, y] = await middle();
        await send('mousePressed', [x, y], 'left', 1);
        await send('mouseMoved', [x + 20, y], 'left', 1);
        await send('mousePressed', [x + 20, y], 'right', 3);
        await send('mouseMoved', [x + 60, y + 60], 'left', 3);
        await frames();
        expect(await lens()).toEqual(OFF);
        const during = await pose();
        await send('mouseReleased', [x + 60, y + 60], 'right', 1);
        await send('mouseMoved', [x + 90, y + 60], 'left', 1);
        await frames();
        expect(await pose()).not.toEqual(during);
        await send('mouseReleased', [x + 90, y + 60], 'left', 0);
        await frames();
        expect(await lens()).toEqual(OFF);
        expect(await chrome.evaluate('menus.opened')).toBe(0);
      });

      it('is a press with Control on macOS, and not on Windows', async () => {
        for (const [platform, after] of [
          ['MacIntel', ON],
          ['Win32', OFF],
        ] as const) {
          await open(page);
          await chrome.evaluate(`Object.defineProperty(navigator, 'platform', { configurable: true, get: () => '${platform}' })`);
          await click('left', await middle(), 2);
          expect(await lens(), platform).toEqual(after);
        }
      });
    });
  }

  it('keeps the menu of the browser closed when it is asked for on the release, also outside the plot, until the next press', async () => {
    await open('2d.html');
    const prevented = () =>
      chrome.evaluate<boolean>(
        `(() => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); document.body.dispatchEvent(e); return e.defaultPrevented; })()`,
      );
    const [x, y] = await middle();
    expect(await prevented()).toBe(false);
    await drag('right', [x, y], [40, -2000]);
    expect(await lens()).toEqual(OFF);
    expect(await prevented()).toBe(true);
    await drag('right', [x, y], [40, 40], escape);
    expect(await prevented()).toBe(true);
    await click('left', [x, y]);
    expect(await prevented()).toBe(false);
  });

  it('leaves a right click on a control over the plot to this control', async () => {
    await open('2d.html');
    const at = await chrome.evaluate<Point>(
      `(() => { const r = v.toolStrip.button('reset').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
    );
    await click('right', at);
    await drag('right', at, [80, 80]);
    expect(await lens()).toEqual(OFF);
  });

  for (const page of ['kiosk.html', 'no-tools.html']) {
    it(`does not turn on a zoom tool that is not displayed, on ${page}`, async () => {
      await open(page);
      const [x, y] = await middle();
      const before = await pose();
      await click('right', [x, y]);
      expect(await lens()).toEqual(OFF);
      expect(await pose()).toEqual(before);
      await drag('right', [x - 50, y - 50], [100, 100], async () => expect((await lens()).box).not.toBeNull());
      await settled();
      expect(await lens()).toEqual(OFF);
      expect(await pose()).not.toEqual(before);
    });
  }

  it('ends a drag with Control on macOS by Escape while Control is down', async () => {
    await open('3d.html');
    await chrome.evaluate(`Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'MacIntel' })`);
    const [x, y] = await middle();
    const before = await pose();
    await drag('left', [x - 50, y - 50], [100, 100], () => escape(2), 2);
    await settled();
    expect(await lens()).toEqual(OFF);
    expect(await pose()).toEqual(before);
  });

  it('forgets a press whose release was not sent to the page', async () => {
    await open('3d.html');
    const [x, y] = await middle();
    await chrome.evaluate(`addEventListener('pointerup', (e) => e.stopImmediatePropagation(), { capture: true, once: true })`);
    await click('right', [x, y]);
    await send('mouseMoved', [x + 60, y + 60], 'none', 0);
    await frames();
    expect(await lens()).toEqual(OFF);
    await drag('right', [x - 50, y - 50], [100, 100], async () => expect((await lens()).lit).toBe(true));
    expect(await lens()).toEqual(OFF);
  });
});
