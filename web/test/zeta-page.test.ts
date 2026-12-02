// Tests in a headless Google Chrome the page of examples/zeta, at the size of a desktop and of a phone: the morph is drawn, and the
// tooltip of the info icon opens by the pointer of a mouse, by the keyboard, and by a tap, without moving another part of the page. The
// page is built by `build.py` with the runtime in src/pytycho/_static. The test is skipped where uv, the built runtime, or Chrome is
// missing. The web job of CI has no uv, hence the test runs only on a machine with all three.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
const buildable = existsSync(join(root, 'src/pytycho/_static/tycho.js')) && spawnSync('uv', ['--version']).status === 0;

const HOOKS = `
window.__errors = [];
addEventListener('error', (e) => __errors.push(String(e.message)));
addEventListener('unhandledrejection', (e) => __errors.push(String(e.reason?.message ?? e.reason)));
for (const kind of ['error', 'warn']) {
  const say = console[kind];
  console[kind] = (...a) => {
    __errors.push(kind + ': ' + a.map(String).join(' '));
    say.apply(console, a);
  };
}`;

const READY = `(async () => {
  const t0 = Date.now();
  while (!document.querySelector('tycho-viewer')?.shadowRoot?.querySelector('input.scrub')) {
    if (Date.now() - t0 > 30000) throw new Error('the page did not load: ' + __errors.join(' | ') + document.body.innerText.slice(0, 300));
    await new Promise((r) => setTimeout(r, 50));
  }
  // the place and the size of every part of the page but the tooltip
  window.places = () =>
    [...document.querySelectorAll('header, header *, tycho-viewer')]
      .map((e) => [e.tagName, e.className, ...Object.values(e.getBoundingClientRect().toJSON()).map((v) => Math.round(v * 10) / 10)].join(' '));
  window.seek = async (fraction) => {
    const scrub = document.querySelector('tycho-viewer').shadowRoot.querySelector('input.scrub');
    scrub.value = String(Math.floor(Number(scrub.max) * fraction));
    scrub.dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 800));
  };
})()`;

const DEVICES = [
  { name: 'a desktop', width: 1440, height: 900, phone: false },
  { name: 'a phone', width: 390, height: 844, phone: true },
];

describe.skipIf(chromePath === null || !buildable)('the page of the Riemann zeta function', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-zeta-'));
    execFileSync('uv', ['run', 'python', 'examples/zeta/build.py', '--out', dir], { cwd: root, stdio: 'pipe' });
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: HOOKS });
  }, 180_000);

  afterAll(async () => {
    await chrome?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const run = <T>(code: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${code} })()`);
  const tip = () => run<{ hidden: boolean; text: string }>(`const t = document.querySelector('#tip'); return { hidden: t.hidden, text: t.textContent };`);

  async function press(x: number, y: number, phone: boolean): Promise<void> {
    if (phone) {
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    }
  }

  const iconCenter = () =>
    run<[number, number]>(`const r = document.querySelector('.info').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2];`);

  for (const { name, width, height, phone } of DEVICES) {
    describe(`on ${name}`, () => {
      beforeAll(async () => {
        await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
        await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
        await chrome.send('Page.navigate', { url: `file://${join(dir, 'zeta.html')}` });
        await chrome.evaluate(READY);
      }, 60_000);

      it('shows the viewer with a zeta morph, the label of the truncation order, and no error', async () => {
        const at = await run<{ maps: unknown[]; label: string; value: string; overflow: number; errors: string[] }>(`
          const v = document.querySelector('tycho-viewer');
          const layers = Object.values(v.scene.panels).flatMap((p) => p.layers);
          return {
            maps: layers.filter((l) => l.kind === 'morph').map((l) => [l.map, l.terms]),
            label: document.querySelector('.terms span').textContent,
            value: document.querySelector('.terms output').textContent,
            overflow: document.documentElement.scrollWidth - innerWidth,
            errors: __errors,
          };`);
        expect(at.maps).toEqual([['zeta', 40]]);
        expect(at.label).toBe('Truncation order, n [terms]');
        expect(at.value).toBe('40');
        expect(at.overflow).toBeLessThanOrEqual(0);
        expect(at.errors).toEqual([]);
      });

      it('draws the critical line of the image in cyan at the end of the morph, and not at its start', async () => {
        // the horizontal extent in px of the cyan pixels of the screenshot at a fraction of the loop, and 0 where there are none
        const cyan = async (fraction: number): Promise<number> => {
          await run(`await seek(${fraction})`);
          const shot = (await chrome.send('Page.captureScreenshot', { format: 'png' })) as { data: string };
          return run<number>(`
            const blob = await (await fetch('data:image/png;base64,${shot.data}')).blob();
            const bitmap = await createImageBitmap(blob);
            const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
            const context = canvas.getContext('2d');
            context.drawImage(bitmap, 0, 0);
            const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
            let left = Infinity;
            let right = -Infinity;
            for (let i = 0; i < data.length; i += 4) {
              if (Math.abs(data[i] - 0x38) < 24 && Math.abs(data[i + 1] - 0xd0) < 24 && Math.abs(data[i + 2] - 0xe8) < 24) {
                const x = (i / 4) % bitmap.width;
                left = Math.min(left, x);
                right = Math.max(right, x);
              }
            }
            return right < left ? 0 : right - left + 1;`);
        };
        const start = await cyan(0.2);
        const end = await cyan(0.98);
        // the critical line is a stripe of a few px of the plane at first, and a spiral of the image, which is much wider, at the end
        expect(start).toBeGreaterThan(0);
        expect(start).toBeLessThan(12);
        expect(end).toBeGreaterThan(50);
        expect(await run<string[]>(`return __errors`)).toEqual([]);
      });

      it('opens the explanation from the info icon only, by the pointer, by the keyboard, and by a tap, and keeps every part in its place', async () => {
        const before = await run<string[]>(`return places()`);
        const [x, y] = await iconCenter();
        expect((await tip()).hidden).toBe(true);
        // the label is not the target of the explanation
        const label = await run<[number, number]>(
          `const r = document.querySelector('.terms span').getBoundingClientRect(); return [r.left + 4, r.top + r.height / 2];`,
        );
        await press(label[0], label[1], phone);
        expect((await tip()).hidden).toBe(true);
        await press(x, y, phone);
        const open = await tip();
        expect(open.hidden).toBe(false);
        expect(open.text).toContain('Borwein');
        expect(open.text).toContain('absolute value of the imaginary part of s');
        expect(await run<string[]>(`return places()`)).toEqual(before);
        const box = await run<number[]>(`const r = document.querySelector('#tip').getBoundingClientRect(); return [r.left, r.right, innerWidth];`);
        expect(box[0]).toBeGreaterThanOrEqual(0);
        expect(box[1]).toBeLessThanOrEqual(box[2]!);
        await chrome.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        expect((await tip()).hidden).toBe(true);
        expect(await run<string[]>(`return places()`)).toEqual(before);
        // a left edge that an earlier place left near the right of the page does not squeeze the tooltip, which is measured when it opens
        await run(`document.querySelector('#tip').style.left = innerWidth - 30 + 'px'`);
        if (!phone) await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: height - 5 });
        await press(x, y, phone);
        expect((await tip()).hidden).toBe(false);
        const reopened = await run<number[]>(`const r = document.querySelector('#tip').getBoundingClientRect(); return [r.width, r.height];`);
        expect(reopened).toEqual([box[1]! - box[0]!, reopened[1]!]);
        expect(reopened[1]).toBe(await run<number>(`return document.querySelector('#tip').getBoundingClientRect().height`));
        await chrome.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        if (!phone) {
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: height - 5 });
          await run(`document.activeElement.blur()`);
          for (const type of ['rawKeyDown', 'keyUp']) await chrome.send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
          expect(await run<string>(`return document.activeElement.className`)).toBe('info');
          expect((await tip()).hidden).toBe(false);
          await chrome.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
          expect((await tip()).hidden).toBe(true);
          expect(await run<string[]>(`return places()`)).toEqual(before);
        }
      });
    });
  }
});
