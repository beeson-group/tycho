import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();

const PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><script src="tycho.js"></script><style>body { margin: 0; } #chart { position: absolute; left: 0; top: 0; width: 400px; height: 300px; touch-action: none; }</style></head>
<body>
<div id="chart" tabindex="0"></div>
<script type="module">
MODULE
const surface = document.querySelector('#chart');
const changes = [];
const gestures = new ChartGestures({
  surface,
  limits: { x: [0, 10], y: [0, 5] },
  plot: () => ({ left: 40, top: 0, right: 400, bottom: 260 }),
  onchange: () => changes.push([[...gestures.window.x], [...gestures.window.y]]),
});
const frames = async () => {
  for (let k = 0; k < 3; k++) await new Promise((r) => requestAnimationFrame(r));
};
const wheel = async (x, y, deltaY) => {
  surface.dispatchEvent(new WheelEvent('wheel', { clientX: x, clientY: y, deltaY, bubbles: true, cancelable: true }));
  await frames();
};
Object.assign(globalThis, { gestures, changes, frames, wheel });
</script>
</body>
</html>
`;

type Window = { x: number[]; y: number[] };

describe.skipIf(chromePath === null)('the gestures of a chart, attached to a bare element of a host', { timeout: 60_000 }, () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-chart-gestures-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(
      join(dir, 'index.html'),
      PAGE.replace('MODULE', () => readFileSync(join(root, 'observer/catalog/parameter-panel.js'), 'utf8')),
    );
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'index.html')}` });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      while (!globalThis.gestures) {
        if (Date.now() - t0 > 20000) throw new Error('the page did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
    })()`);
  }, 60_000);

  afterAll(async () => {
    await chrome?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const run = <T>(code: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${code} })()`);
  const shown = () => run<Window>('return { x: [...gestures.window.x], y: [...gestures.window.y] };');
  const mouse = (type: string, x: number, y: number, buttons: number) =>
    chrome.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? (buttons ? 'left' : 'none') : 'left', buttons, clickCount: 1 });

  it('never zooms out past its limits, and comes back to them by a reset, a double click, and the key 0', async () => {
    for (let k = 0; k < 10; k++) await run('await wheel(220, 130, 500);');
    expect(await shown()).toEqual({ x: [0, 10], y: [0, 5] });
    expect(
      await run<boolean>(`const event = new WheelEvent('wheel', { clientX: 220, clientY: 130, deltaY: 500, bubbles: true, cancelable: true });
        document.querySelector('#chart').dispatchEvent(event);
        return event.defaultPrevented;`),
    ).toBe(true);
    await run('await wheel(220, 130, -300); gestures.reset();');
    expect(await shown()).toEqual({ x: [0, 10], y: [0, 5] });
    await run('await wheel(300, 60, -300);');
    await mouse('mousePressed', 200, 100, 1);
    await mouse('mouseReleased', 200, 100, 0);
    await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 200, y: 100, button: 'left', buttons: 1, clickCount: 2 });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 200, y: 100, button: 'left', buttons: 0, clickCount: 2 });
    await run('await frames();');
    expect(await shown()).toEqual({ x: [0, 10], y: [0, 5] });
    await run(`await wheel(300, 60, -300); document.querySelector('#chart').focus();`);
    await chrome.send('Input.dispatchKeyEvent', { type: 'keyDown', key: '0', code: 'Digit0', text: '0' });
    await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key: '0', code: 'Digit0' });
    await run('await frames();');
    expect(await shown()).toEqual({ x: [0, 10], y: [0, 5] });
    expect(await run('return changes.every(([x, y]) => x[0] >= 0 && y[0] >= 0 && x[1] <= 10 && y[1] <= 5);')).toBe(true);
  });
});

const FREE_PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><script src="tycho.js"></script>
<style>body { margin: 0; height: 3000px; } #panel { position: absolute; left: 0; top: 200px; } #chart { position: absolute; left: 60px; top: 0; width: 400px; height: 300px; touch-action: none; } #box { position: absolute; }</style></head>
<body>
<div id="panel"><tycho-tool-strip></tycho-tool-strip><div id="chart" tabindex="-1"></div><div id="box" hidden></div></div>
<script type="module">
MODULE
const surface = document.querySelector('#chart');
const strip = document.querySelector('tycho-tool-strip');
strip.addTool({ id: 'select', icon: 'select', label: 'Select (S)', kind: 'toggle' });
strip.addTool({ id: 'reset', icon: 'house', label: 'Home', disabled: true });
strip.addTool({ id: 'zoom', icon: 'zoomIn', label: 'Zoom to rectangle (right click)', kind: 'toggle' });
const marks = [[100, 100], [150, 120], [300, 200]];
const chosen = new Set();
const boxes = [];
const opened = [];
const gestures = new ChartGestures({
  surface,
  keys: document.querySelector('#panel'),
  zoombox: document.querySelector('#box'),
  strip,
  rightClick: ([x, y]) => marks.some(([mx, my]) => Math.hypot(mx - x, my - y) < 8) && opened.push([x, y]) > 0,
  limits: { x: [1, 11], y: [1, 6] },
  bounds: { x: [0, Infinity], y: [0, Infinity] },
  ease: 200,
  plot: () => ({ left: 40, top: 0, right: 400, bottom: 260 }),
  select: {
    hit: ([x, y]) => marks.some(([mx, my]) => Math.hypot(mx - x, my - y) < 8),
    boxed: (from, to) => {
      boxes.push([from, to]);
      const [x0, x1] = [Math.min(from[0], to[0]), Math.max(from[0], to[0])];
      const [y0, y1] = [Math.min(from[1], to[1]), Math.max(from[1], to[1])];
      marks.forEach(([x, y], k) => x >= x0 && x <= x1 && y >= y0 && y <= y1 && chosen.add(k));
    },
    any: () => chosen.size > 0,
    clear: () => chosen.clear(),
  },
  onchange: () => {},
});
const frames = async () => {
  for (let k = 0; k < 3; k++) await new Promise((r) => requestAnimationFrame(r));
};
const wheel = async (x, y, deltaY) => {
  const event = new WheelEvent('wheel', { clientX: x, clientY: y, deltaY, bubbles: true, cancelable: true });
  surface.dispatchEvent(event);
  await frames();
  return event.defaultPrevented;
};
scrollTo(0, 100);
Object.assign(globalThis, { gestures, strip, chosen, boxes, opened, frames, wheel });
</script>
</body>
</html>
`;

describe.skipIf(chromePath === null)('the gestures of a chart without a cap on its zoom out, with a select tool', { timeout: 60_000 }, () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-chart-gestures-free-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(
      join(dir, 'index.html'),
      FREE_PAGE.replace('MODULE', () => readFileSync(join(root, 'observer/catalog/parameter-panel.js'), 'utf8')),
    );
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'index.html')}` });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      while (!globalThis.gestures) {
        if (Date.now() - t0 > 20000) throw new Error('the page did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
    })()`);
  }, 60_000);

  afterAll(async () => {
    await chrome?.close();
    rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  const run = <T>(code: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${code} })()`);
  const shown = () => run<Window>('return { x: [...gestures.window.x], y: [...gestures.window.y] };');
  const mouse = (type: string, x: number, y: number, buttons: number) =>
    chrome.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? (buttons ? 'left' : 'none') : 'left', buttons, clickCount: 1 });
  const key = async (name: string, code: string) => {
    await chrome.send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code, ...(name.length === 1 ? { text: name } : {}) });
    await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code });
    await run('await frames();');
  };
  const drag = async (from: number[], to: number[], before?: () => Promise<void>) => {
    await mouse('mousePressed', from[0], from[1], 1);
    for (let k = 1; k <= 5; k++) await mouse('mouseMoved', from[0] + ((to[0] - from[0]) * k) / 5, from[1] + ((to[1] - from[1]) * k) / 5, 1);
    if (before) await before();
    await mouse('mouseReleased', to[0], to[1], 0);
    await run('await frames();');
  };
  const at = (x: number, y: number) => [60 + x, 200 - 100 + y];
  const selecting = () => run<boolean>(`return strip.pressed('select');`);
  const count = () => run<number>('return chosen.size;');

  it('in select mode, selects by a box, clears by Esc and by a click on the empty plot, and leaves the mode by Esc with nothing selected', async () => {
    await run(`strip.button('select').click(); document.querySelector('#chart').focus();`);
    expect(await selecting()).toBe(true);
    await drag(at(90, 90), at(160, 130));
    expect(await count()).toBe(2);
    expect(await run<boolean>(`return document.querySelector('#box').hidden;`)).toBe(true);
    await key('Escape', 'Escape');
    expect(await count()).toBe(0);
    expect(await selecting()).toBe(true);
    await drag(at(90, 90), at(160, 130));
    expect(await count()).toBe(2);
    await mouse('mousePressed', ...(at(250, 60) as [number, number]), 1);
    await mouse('mouseReleased', ...(at(250, 60) as [number, number]), 0);
    await run('await frames();');
    expect(await count()).toBe(0);
    expect(await selecting()).toBe(true);
    await drag(at(290, 190), at(310, 210));
    await mouse('mousePressed', ...(at(100, 100) as [number, number]), 1);
    await mouse('mouseReleased', ...(at(100, 100) as [number, number]), 0);
    await run('await frames();');
    expect(await count()).toBe(1);
    await key('Escape', 'Escape');
    expect(await count()).toBe(0);
    await key('Escape', 'Escape');
    expect(await selecting()).toBe(false);
  });

  const right = async (from: number[], by: number[], during?: () => Promise<void>) => {
    const send = (type: string, [x, y]: number[], buttons: number) =>
      chrome.send('Input.dispatchMouseEvent', { type, x, y, button: 'right', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 });
    const to = (k: number) => [from[0] + (by[0] * k) / 5, from[1] + (by[1] * k) / 5];
    await send('mousePressed', from, 2);
    for (let k = 1; k <= 5; k++) await send('mouseMoved', to(k), 2);
    await during?.();
    await send('mouseReleased', to(5), 0);
    await run('await frames();');
  };
  const zoomTool = () => run<[boolean, boolean]>(`return [strip.pressed('zoom'), !document.querySelector('#box').hidden];`);

  it('zooms to the rectangle of a drag with the right button, also from a mark and with the zoom tool on, and Escape ends it', async () => {
    await run('gestures.limits = { x: [1, 11], y: [1, 6] }; gestures.reset(0); await frames();');
    const home = await shown();
    await right(at(100, 100), [90, 65], async () => {
      expect(await zoomTool()).toEqual([true, true]);
      await key('Escape', 'Escape');
      expect(await zoomTool()).toEqual([false, false]);
    });
    expect(await shown()).toEqual(home);
    for (const on of [false, true]) {
      await run(`gestures.reset(0); strip.setPressed('zoom', ${on}); await frames();`);
      await right(at(100, 100), [90, 65], async () => {
        expect(await zoomTool()).toEqual([true, true]);
        expect(await shown()).toEqual(home);
      });
      expect(await zoomTool()).toEqual([false, false]);
      const zoomed = await shown();
      expect(zoomed.x[0]).toBeCloseTo(1 + (10 * 60) / 360, 6);
      expect(zoomed.x[1]).toBeCloseTo(1 + (10 * 150) / 360, 6);
      expect(zoomed.y[1] - zoomed.y[0]).toBeCloseTo(5 / 4, 6);
    }
    expect(await run('return opened.length;')).toBe(0);
  });
});
