import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();

const PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><style>body { margin: 0; } #chart { position: absolute; left: 0; top: 0; width: 400px; height: 300px; touch-action: none; }</style></head>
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
    writeFileSync(
      join(dir, 'index.html'),
      PAGE.replace('MODULE', () => readFileSync(join(root, 'site/catalog/parameter-panel.js'), 'utf8')),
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
  const inside = (w: Window) => {
    expect(w.x[0]).toBeGreaterThanOrEqual(0);
    expect(w.x[1]).toBeLessThanOrEqual(10);
    expect(w.y[0]).toBeGreaterThanOrEqual(0);
    expect(w.y[1]).toBeLessThanOrEqual(5);
  };

  it('starts at its limits, zooms in at the pointer by the wheel, and zooms one axis alone over that axis', async () => {
    expect(await shown()).toEqual({ x: [0, 10], y: [0, 5] });
    expect(await run('return gestures.atHome;')).toBe(true);
    await run('await wheel(220, 130, -300);');
    const zoomed = await shown();
    inside(zoomed);
    expect(zoomed.x[1] - zoomed.x[0]).toBeLessThan(10);
    expect(zoomed.y[1] - zoomed.y[0]).toBeLessThan(5);
    expect((zoomed.x[0] + zoomed.x[1]) / 2).toBeCloseTo(5, 6);
    expect((zoomed.y[0] + zoomed.y[1]) / 2).toBeCloseTo(2.5, 6);
    expect(await run('return gestures.atHome;')).toBe(false);
    await run('await wheel(20, 130, -300);');
    const ordinate = await shown();
    expect(ordinate.x).toEqual(zoomed.x);
    expect(ordinate.y[1] - ordinate.y[0]).toBeLessThan(zoomed.y[1] - zoomed.y[0]);
  });

  it('pans by a drag away from the marks, and no pan leaves the lower bounds of 0', async () => {
    const before = await shown();
    await mouse('mousePressed', 220, 130, 1);
    for (let k = 1; k <= 10; k++) await mouse('mouseMoved', 220 + 30 * k, 130 - 30 * k, 1);
    await mouse('mouseReleased', 520, 0, 0);
    await run('await frames();');
    const panned = await shown();
    inside(panned);
    expect(panned.x[0]).toBeLessThan(before.x[0]);
    expect(panned.y[0]).toBeLessThan(before.y[0]);
    for (let k = 1; k <= 20; k++) await mouse(k === 1 ? 'mousePressed' : 'mouseMoved', 60 + 15 * k, 250 - 10 * k, 1);
    await mouse('mouseReleased', 360, 50, 0);
    await run('await frames();');
    const far = await shown();
    inside(far);
    expect(far.x[0]).toBe(0);
    expect(far.y[0]).toBe(0);
    expect(far.x[1] - far.x[0]).toBeCloseTo(panned.x[1] - panned.x[0], 9);
  });

  it('never zooms out past its limits, and comes back to them by a reset, a double click, and the key 0', async () => {
    for (let k = 0; k < 10; k++) await run('await wheel(220, 130, 500);');
    expect(await shown()).toEqual({ x: [0, 10], y: [0, 5] });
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
