// Tests in a headless Google Chrome what a drag with the middle and the right mouse button does to the camera of a panel. The pages show
// the corpus scene two-panels under a 2d camera, a 3d camera in perspective, and an orthographic 3d camera. The test runs where Chrome is
// found, and fails in CI when it is not.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Container } from '../src/container';
import type { Camera, Scene } from '../src/scene';
import { validate } from '../src/validate';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the mouse buttons needs Google Chrome, which CI provides at /usr/bin/google-chrome');

type Button = 'middle' | 'right';
type Point = [number, number];
/** What panel p1 shows under a 2d camera, as panelView gives it, with its rectangle from the top left corner of the page. */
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
/** What the camera of panel p1 shows: the share of the panel's height that a unit of length at the depth of the target takes, and the target on the page. */
interface Shot {
  scale: number;
  target: Point;
  /** Where the target of the controls before the last call of `remember` is on the page now. */
  kept: Point;
}

describe.skipIf(chromePath === null)('a drag with the middle or the right mouse button on a panel', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-mouse-'));
    await build({
      entryPoints: [join(root, 'web/src/index.ts')],
      bundle: true,
      format: 'iife',
      globalName: 'tycho',
      outfile: join(dir, 'tycho.js'),
      logLevel: 'error',
    });
    const corpus = join(root, 'spec/conformance/two-panels');
    const data = new Uint8Array(readFileSync(join(corpus, 'data.tyd')));
    const container = await Container.parse(data);
    const block = (kind: string, bytes: Uint8Array) =>
      `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
    const page = (name: string, camera: Camera) => {
      const scene = JSON.parse(readFileSync(join(corpus, 'scene.tys'), 'utf-8')) as Scene;
      scene.panels.v!.camera = camera;
      validate(scene, container);
      writeFileSync(
        join(dir, name),
        `<!doctype html><html><head><meta charset="utf-8"><style>
html, body { margin: 0; height: 100%; background: #000; }
tycho-viewer { display: block; width: 100%; height: 100%; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark">${block('scene', new TextEncoder().encode(JSON.stringify(scene)))}${block('data', data)}</tycho-viewer>
</body></html>`,
      );
    };
    page('2d.html', { kind: '2d', plane: 'xy' });
    page('3d.html', { kind: '3d' });
    page('ortho.html', { kind: '3d', projection: 'orthographic' });
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const frames = (count = 2): Promise<void> =>
    chrome.evaluate(`(async () => { for (let i = 0; i < ${count}; i++) await new Promise((r) => requestAnimationFrame(r)); })()`);

  /** Loads a page at 1000 by 600 px, and counts the context menus that the page opened and those that it prevented. */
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
      // the camera, its target, and the panel on the page give where a point of the scene is drawn, as the controls see the panel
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
        // a unit of length at the depth of the target, up the screen, as a share of the panel's height
        const up = p.camera.up.clone().set(0, 1, 0).applyQuaternion(p.camera.quaternion);
        const a = onPage(t.clone()), b = onPage(t.clone().add(up));
        return { scale: Math.hypot(b[0] - a[0], b[1] - a[1]) / p.element.getBoundingClientRect().height, target: a, kept: onPage(kept) };
      };
    })()`);
    await frames(4);
  }

  /** The middle of panel p1 on the page. */
  const middle = (): Promise<Point> =>
    chrome.evaluate<Point>(
      `(() => { const r = v.renderer.panels.get('p1').element.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
    );
  const shot = (): Promise<Shot> => chrome.evaluate<Shot>('shot()');
  /** The view of panel p1 under a 2d camera, with its rectangle from the top left corner of the page. */
  const view = (): Promise<View> =>
    chrome.evaluate<View>(`((p, r) => ({ ...p, left: p.left + r.left, top: p.top + r.top }))(v.panelView('p1'), v.getBoundingClientRect())`);
  const toPlane = (p: View, [x, y]: Point): Point => [p.x0 + ((x - p.left) / p.width) * (p.x1 - p.x0), p.y1 - ((y - p.top) / p.height) * (p.y1 - p.y0)];
  const toPage = (p: View, [a, b]: Point): Point => [p.left + ((a - p.x0) / (p.x1 - p.x0)) * p.width, p.top + ((p.y1 - b) / (p.y1 - p.y0)) * p.height];

  /** Drags with `button` from `from` by `by` in 10 steps, with a frame after each. */
  async function drag(button: Button, from: Point, by: Point): Promise<void> {
    const buttons = button === 'right' ? 2 : 4;
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from[0], y: from[1] });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from[0], y: from[1], button, buttons, clickCount: 1 });
    for (let i = 1; i <= 10; i++) {
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from[0] + (by[0] * i) / 10, y: from[1] + (by[1] * i) / 10, button, buttons });
      await frames(1);
    }
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: from[0] + by[0], y: from[1] + by[1], button, buttons: 0, clickCount: 1 });
    await frames();
  }

  const close = (a: Point, b: Point, px = 0.01) => Math.hypot(a[0] - b[0], a[1] - b[1]) < px;

  for (const page of ['3d.html', 'ortho.html']) {
    describe(`under a 3d camera, on ${page}`, () => {
      it('zooms in by a factor of 2 for each 100 px of a drag up with the right button, about the target of the controls', async () => {
        await open(page);
        const [x, y] = await middle();
        await chrome.evaluate('remember()');
        const before = await shot();
        await drag('right', [x - 120, y + 60], [30, -100]);
        const up = await shot();
        expect(up.scale / before.scale).toBeCloseTo(2, 6);
        expect(close(up.kept, before.target), `the target of the controls moved to ${up.kept}`).toBe(true);
        await drag('right', [x + 80, y - 100], [0, 200]);
        expect((await shot()).scale / up.scale).toBeCloseTo(0.25, 6);
        expect(await chrome.evaluate('menus')).toEqual({ opened: 0, prevented: 2 });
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
      it('zooms in by a factor of 2 for each 100 px of a drag up with the right button, about the point under the press', async () => {
        await open('2d.html');
        if (board) await chrome.evaluate(`v.setBoardMode('p1', 'sketch')`);
        const [x, y] = await middle();
        const press: Point = [x - 120, y + 60];
        const before = await view();
        const under = toPlane(await view(), press);
        await drag('right', press, [30, -100]);
        const zoomed = await view();
        expect((zoomed.x1 - zoomed.x0) / (before.x1 - before.x0)).toBeCloseTo(0.5, 6);
        expect(close(toPage(zoomed, under), press), `the point under the press moved to ${toPage(zoomed, under)}`).toBe(true);
        await drag('right', press, [0, 100]);
        const back = await view();
        expect((back.x1 - back.x0) / (before.x1 - before.x0)).toBeCloseTo(1, 6);
        expect(await chrome.evaluate('menus')).toEqual({ opened: 0, prevented: 2 });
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
});
