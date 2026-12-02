// Tests the parameter panel (rule `parameter-panel`, #97) in a headless Google Chrome, at the size of a desktop and of a phone. The page
// shows a family of circles, with the parameter panel before a panel of the orbits, and a slider over the shared input `r` of kind
// parameter. A click, a drag, a tap, and the arrow keys on the plot set `r`, the menus of the header choose the parameter of each axis,
// and none of these changes moves another part of the page (hard invariant 7). The test runs where Chrome is found, and fails in CI when it
// is not.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AUDIT } from './audit';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the parameter panel test needs Google Chrome, which CI provides at /usr/bin/google-chrome');

// The page reads the count of members and the direction of the split from its hash, as `#<members>,<row or col>,<panels>`, where the
// panels are `both`, or `plot` for the parameter panel alone.
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
html, body { margin: 0; height: 100%; background: #000; }
tycho-viewer { display: block; width: 100vw; height: 100vh; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark"></tycho-viewer>
<script>
const viewer = document.querySelector('tycho-viewer');
const [count, dir, panels] = location.hash.slice(1).split(',');
const N = Number(count);
const SAMPLES = 33;
const RADII = Array.from({ length: N }, (_, k) => 0.2 + (0.8 * k) / (N - 1));
const PERIODS = RADII.map((r) => 2 * Math.PI * r ** 1.5);
const parameter = (name, label, unit) => ({ array: 'family/' + name, label, ...(unit ? { unit } : {}) });
const scene = {
  format: 'tycho-scene', version: '0.6', requires: ['panels.parameters'], title: 'A family and its parameters',
  frames: { a: {} },
  trajectory_sets: {
    family: {
      frame: 'a', trajectories: N, offsets: 'family/offsets', positions: 'family/positions', channels: { time: { array: 'family/time' } },
      parameters: { radius: parameter('radius', 'Radius, r', 'DU'), period: parameter('period', 'Period, T', 'TU'), energy: parameter('energy', 'Energy, E') },
    },
  },
  inputs: {
    r: { kind: 'parameter', parameter: 'radius', default: 0.2, scope: 'shared' },
    xaxis: { kind: 'choice', values: ['radius', 'period', 'energy'], labels: ['Radius', 'Period', 'Energy'], default: 'radius', scope: 'per_panel' },
    yaxis: { kind: 'choice', values: ['period', 'energy', 'radius'], labels: ['Period', 'Energy', 'Radius'], default: 'period', scope: 'per_panel' },
  },
  controls: [{ kind: 'slider', input: 'r', label: 'radius', domain: { set: 'family' } }, { kind: 'playback' }],
  readouts: [{ place: 'caption', parts: ['r = ', { parameter: 'radius', digits: 4 }] }, { place: 'panel', parts: ['T = ', { parameter: 'period', digits: 4 }] }],
  clock: { mode: 'fraction', channels: ['time'], frame_count: 120 },
  panels: {
    chart: {
      kind: 'parameters', label: 'Family', x: { input: 'xaxis' }, y: { input: 'yaxis' }, log: ['period'],
      layers: [{ sets: { set: 'family' }, input: 'r', color: { colormap: 'viridis', parameter: 'radius' } }],
    },
    main: {
      frame: 'a', camera: { kind: '2d' }, reference: { sets: { set: 'family' }, member: { input: 'r' } },
      layers: [{ kind: 'trajectories', sets: { set: 'family' }, members: 'all', color: { colormap: 'viridis', parameter: 'radius' }, highlight: { input: 'r' } }],
    },
  },
  initial: {
    clock: { channel: 'time' },
    panels: panels === 'plot' ? { p1: { panel: 'chart' } } : { p1: { panel: 'chart' }, p2: { panel: 'main' } },
    layout: panels === 'plot' ? { kind: 'panel', id: 'p1' } : { kind: 'split', dir, ratio: 0.5, a: { kind: 'panel', id: 'p1' }, b: { kind: 'panel', id: 'p2' } },
  },
};
function arrays() {
  const n = N * SAMPLES;
  const positions = new Float64Array(3 * n), time = new Float64Array(n), offsets = new Uint32Array(N + 1);
  RADII.forEach((radius, k) => {
    offsets[k + 1] = (k + 1) * SAMPLES;
    for (let i = 0; i < SAMPLES; i++) {
      const at = k * SAMPLES + i, th = (2 * Math.PI * i) / (SAMPLES - 1);
      positions[3 * at] = radius * Math.cos(th);
      positions[3 * at + 1] = radius * Math.sin(th);
      time[at] = i;
    }
  });
  return {
    'family/offsets': offsets, 'family/positions': { data: positions, shape: [n, 3] }, 'family/time': time,
    'family/radius': Float64Array.from(RADII), 'family/period': Float64Array.from(PERIODS), 'family/energy': Float64Array.from(RADII, (r) => -0.5 / r),
  };
}
const log = [];
document.addEventListener('tycho-input', (ev) => log.push(ev.detail));
const frame = () => new Promise((r) => requestAnimationFrame(r));
const frames = async (n = 2) => { for (let i = 0; i < n; i++) await frame(); };
const plot = () => viewer.shadowRoot.querySelector('canvas.plot');
const q = (selector) => viewer.shadowRoot.querySelector(selector);
// the place of member k on the page, with the radius on the horizontal axis and the period, which is logarithmic, on the vertical axis
function member(k) {
  const c = plot().getBoundingClientRect();
  const header = q('.pheader').offsetHeight;
  let box = { left: 64, top: header + 28, right: c.width - 16, bottom: c.height - 40 };
  if (box.right - box.left < 80 || box.bottom - box.top < 40) box = { left: 8, top: header + 8, right: c.width - 8, bottom: c.height - 8 };
  const tx = (RADII[k] - RADII[0]) / (RADII[N - 1] - RADII[0]);
  const ty = Math.log10(PERIODS[k] / PERIODS[0]) / Math.log10(PERIODS[N - 1] / PERIODS[0]);
  return { x: c.left + box.left + (0.04 + 0.92 * tx) * (box.right - box.left), y: c.top + box.bottom - (0.04 + 0.92 * ty) * (box.bottom - box.top) };
}
// the color of the plot at a place of the page, as [r, g, b, a]
function pixel(x, y) {
  const c = plot(), r = c.getBoundingClientRect(), s = c.width / r.width;
  return [...c.getContext('2d').getImageData(Math.round((x - r.left) * s), Math.round((y - r.top) * s), 1, 1).data];
}
const ready = (async () => {
  localStorage.clear();
  await viewer.loadArrays(scene, arrays());
  await document.fonts.ready;
  await frames(3);
  window.audit = ${AUDIT};
})();
</script></body></html>`;

const SIZES = [
  { size: 'desktop', width: 1200, height: 675, mobile: false, dir: 'row' },
  { size: 'phone', width: 390, height: 844, mobile: true, dir: 'col' },
] as const;

describe.skipIf(chromePath === null)('a parameter panel on a page', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-parameters-'));
    await build({
      entryPoints: [join(root, 'web/src/index.ts')],
      bundle: true,
      format: 'iife',
      globalName: 'tycho',
      outfile: join(dir, 'tycho.js'),
      logLevel: 'error',
    });
    writeFileSync(join(dir, 'page.html'), PAGE);
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  async function open(s: Omit<(typeof SIZES)[number], 'height'> & { height: number }, members = 40, panels = 'both'): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: s.mobile, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: 'about:blank' });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}#${members},${s.dir},${panels}` });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      while (typeof ready === 'undefined') {
        if (Date.now() - t0 > 30000) throw new Error('the page did not load');
        await new Promise((r) => setTimeout(r, 20));
      }
      await ready;
    })()`);
  }

  const mouse = (type: string, at: { x: number; y: number }, buttons = 0, button = 'left') =>
    chrome.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button, buttons, clickCount: 1 });
  const member = (k: number) => chrome.evaluate<{ x: number; y: number }>(`member(${k})`);
  const radius = () => chrome.evaluate<number>(`viewer.state.inputs?.r ?? 0.2`);
  const label = () => chrome.evaluate<string>(`plot().getAttribute('aria-label')`);
  const settle = () => chrome.evaluate(`frames(3)`);
  const RADIUS = (k: number, n = 40) => 0.2 + (0.8 * k) / (n - 1);

  for (const s of SIZES) {
    describe(`at the size of a ${s.size}`, () => {
      it('plots the members, titles the axes, and marks the current member', async () => {
        await open(s);
        expect(await label()).toBe('Parameter panel, Period, T [TU] against Radius, r [DU]. Current member: Radius, r 0.2 DU, Period, T 0.561985 TU.');
        // the marker of the current member is drawn in the foreground of the dark palette, and the place of another member in its color
        const at = await member(0);
        expect(await chrome.evaluate<number[]>(`pixel(${at.x}, ${at.y})`)).toEqual([0xf2, 0xf2, 0xef, 255]);
        const other = await member(39);
        const [r, g, b, a] = await chrome.evaluate<number[]>(`pixel(${other.x}, ${other.y})`);
        expect(a).toBe(255);
        expect([r, g, b]).not.toEqual([0xf2, 0xf2, 0xef]);
        // the plot is inside its panel, below the header, and the page does not scroll sideways
        const fit = await chrome.evaluate<{ inside: boolean; wide: boolean; error: string }>(`(() => {
          const c = plot().getBoundingClientRect(), p = q('.panel').getBoundingClientRect();
          return {
            inside: c.left >= p.left && c.right <= p.right + 0.5 && c.top >= p.top && c.bottom <= p.bottom + 0.5 && c.width > 150 && c.height > 150,
            wide: document.documentElement.scrollWidth > innerWidth,
            error: [...viewer.shadowRoot.querySelectorAll('.perror')].map((e) => e.textContent).join(''),
          };
        })()`);
        expect(fit).toEqual({ inside: true, wide: false, error: '' });
      });

      it('reads the caption from the first panel that is not a parameter panel', async () => {
        await open(s);
        expect(await chrome.evaluate<string>(`q('.stats').textContent`)).toContain('0.2000');
      });

      it('keeps the row of the caption while every shown panel is a parameter panel, in which a panel readout is not shown', async () => {
        await open(s);
        expect(await chrome.evaluate<number[]>(`[...viewer.shadowRoot.querySelectorAll('.panel')].map((p) => p.querySelectorAll('.readout').length)`)).toEqual([
          0, 1,
        ]);
        const places = `(() => {
          const rect = (e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height]; };
          return { caption: rect(q('.stats .readout')), tile: rect(q('.stats .readout dt')), area: rect(q('.panels')) };
        })()`;
        const before = await chrome.evaluate(places);
        await chrome.evaluate(`(async () => { viewer.shadowRoot.querySelectorAll('button[aria-label="Close panel"]')[1].click(); await frames(3); })()`);
        expect(await chrome.evaluate<string[]>(`Object.keys(viewer.state.panels)`)).toEqual(['p1']);
        expect(await chrome.evaluate(places)).toEqual(before);
        expect(await chrome.evaluate<string[]>(`[q('.stats .readout dt').textContent, q('.stats .readout dd b').textContent]`)).toEqual(['r', '—']);
      });

      it('makes the member under a click current, as the slider does', async () => {
        await open(s);
        const at = await member(12);
        await mouse('mousePressed', at, 1);
        await mouse('mouseReleased', at);
        await settle();
        expect(await radius()).toBeCloseTo(RADIUS(12), 12);
        expect(await chrome.evaluate<unknown[]>(`log`)).toEqual([{ id: 'r', value: expect.closeTo(RADIUS(12), 12), panel: null }]);
        expect(await label()).toContain(`Current member: Radius, r ${RADIUS(12).toPrecision(6).replace(/0+$/, '')} DU`);
        expect(await chrome.evaluate<string>(`q('.vars output').textContent`)).toBe(String(Number(RADIUS(12).toPrecision(6))));
        const now = await member(12);
        expect(await chrome.evaluate<number[]>(`pixel(${now.x}, ${now.y})`)).toEqual([0xf2, 0xf2, 0xef, 255]);
      });

      it('moves the current member with a drag that starts near a member', async () => {
        await open(s);
        const [from, to] = [await member(5), await member(25)];
        await mouse('mousePressed', from, 1);
        for (let k = 1; k <= 8; k++) {
          await mouse('mouseMoved', { x: from.x + ((to.x - from.x) * k) / 8, y: from.y + ((to.y - from.y) * k) / 8 }, 1);
          await chrome.evaluate(`frame()`);
        }
        await mouse('mouseReleased', to);
        await settle();
        expect(await radius()).toBeCloseTo(RADIUS(25), 12);
        expect(await chrome.evaluate<number>(`log.length`)).toBeGreaterThan(2);
      });

      it('steps the current member with the arrow keys, without a step of the clock', async () => {
        await open(s);
        const key = (k: string) =>
          chrome.evaluate(`plot().dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, composed: true, cancelable: true })); frames(2)`);
        await chrome.evaluate(`viewer.pause(); plot().focus()`);
        await key('ArrowRight');
        await key('ArrowUp');
        expect(await radius()).toBeCloseTo(RADIUS(2), 12);
        await key('ArrowLeft');
        expect(await radius()).toBeCloseTo(RADIUS(1), 12);
        expect(await chrome.evaluate<number>(`viewer.store.frame`)).toBe(0);
        const home = `q('.pheader [aria-label="Reset view"]')`;
        expect(await chrome.evaluate<boolean>(`${home}.disabled`)).toBe(true);
        await key('+');
        expect(await chrome.evaluate<boolean>(`${home}.disabled`)).toBe(false);
        await key('0');
        expect(await chrome.evaluate<boolean>(`${home}.disabled`)).toBe(true);
      });

      it('zooms about the pointer with the wheel, and shows the whole axes again with the home button', async () => {
        await open(s);
        const at = await member(20);
        const home = `q('.pheader [aria-label="Reset view"]')`;
        await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: -400 });
        await settle();
        expect(await chrome.evaluate<boolean>(`${home}.disabled`)).toBe(false);
        // the member under the pointer keeps its place, and a member far from it leaves the plot
        expect(await chrome.evaluate<number[]>(`pixel(${at.x}, ${at.y})`)).not.toEqual([0, 0, 0, 0]);
        const far = await member(39);
        expect(await chrome.evaluate<number[]>(`pixel(${far.x}, ${far.y})`)).toEqual([0, 0, 0, 0]);
        await chrome.evaluate(`${home}.click(); frames(2)`);
        expect(await chrome.evaluate<boolean>(`${home}.disabled`)).toBe(true);
        expect(await chrome.evaluate<number[]>(`pixel(${far.x}, ${far.y})`)).not.toEqual([0, 0, 0, 0]);
      });

      it('plots the parameter that a menu of the header chooses for an axis', async () => {
        await open(s);
        const menus = await chrome.evaluate<string[][]>(
          `[...viewer.shadowRoot.querySelectorAll('.pheader select')].map((m) => [m.getAttribute('aria-label'), m.value, ...[...m.options].map((o) => o.textContent)])`,
        );
        expect(menus).toEqual([
          ['Horizontal axis', 'radius', 'Radius', 'Period', 'Energy'],
          ['Vertical axis', 'period', 'Period', 'Energy', 'Radius'],
        ]);
        await chrome.evaluate(
          `{ const m = q('.pheader select[aria-label="Horizontal axis"]'); m.value = 'energy'; m.dispatchEvent(new Event('change', { bubbles: true })); } frames(2)`,
        );
        expect(await label()).toContain('Parameter panel, Period, T [TU] against Energy, E.');
        expect(await chrome.evaluate<string>(`viewer.state.panels.p1.inputs.xaxis`)).toBe('energy');
      });

      it('does not move any other part when the plot, its marker, or its menus change', async () => {
        const changes: [string, () => Promise<unknown>][] = [
          [
            'a click on a member',
            async () => {
              const at = await member(30);
              await mouse('mousePressed', at, 1);
              await mouse('mouseReleased', at);
            },
          ],
          [
            'a move of the slider',
            () => chrome.evaluate(`{ const r = q('.vars input[type=range]'); r.value = r.max; r.dispatchEvent(new Event('input', { bubbles: true })); }`),
          ],
          [
            'another parameter on an axis',
            () =>
              chrome.evaluate(
                `{ const m = q('.pheader select[aria-label="Vertical axis"]'); m.value = 'energy'; m.dispatchEvent(new Event('change', { bubbles: true })); }`,
              ),
          ],
          [
            'a zoom',
            async () => {
              const at = await member(20);
              await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: -400 });
            },
          ],
        ];
        const found: string[] = [];
        for (const [name, act] of changes) {
          await open(s);
          await chrome.evaluate(`(async () => { viewer.pause(); await frames(3); audit.snap(); })()`);
          await act();
          const out = await chrome.evaluate<{ element: string; dx: number; dy: number; dw: number; dh: number }[]>(
            `(async () => { await frames(3); return audit.diff(); })()`,
          );
          for (const o of out) found.push(`${name}: ${o.element} moved by (${o.dx}, ${o.dy}) and resized by (${o.dw}, ${o.dh})`);
        }
        expect(found).toEqual([]);
      }, 60000);

      it('stays fast with five thousand members', async () => {
        await open(s, 5000, 'plot');
        const [from, to] = [await member(500), await member(4500)];
        await mouse('mousePressed', from, 1);
        const start = await chrome.evaluate<number>(`performance.now()`);
        for (let k = 1; k <= 30; k++) {
          await mouse('mouseMoved', { x: from.x + ((to.x - from.x) * k) / 30, y: from.y + ((to.y - from.y) * k) / 30 }, 1);
          await chrome.evaluate(`frame()`);
        }
        const perFrame = ((await chrome.evaluate<number>(`performance.now()`)) - start) / 30;
        await mouse('mouseReleased', to);
        await settle();
        expect(await radius()).toBeCloseTo(RADIUS(4500, 5000), 3);
        expect(perFrame).toBeLessThan(50);
      });
    });
  }

  it('names the member under the pointer of a mouse, and keeps the name after a click', async () => {
    await open(SIZES[0]);
    // the values of the member are written above it and to its right, on the background at four fifths of its opacity
    const named = () => chrome.evaluate<number>(`pixel(${at.x + 12}, ${at.y - 30})[3]`);
    const at = await member(12);
    expect(await named()).toBe(0);
    await mouse('mouseMoved', { x: at.x + 3, y: at.y + 3 }, 0, 'none');
    await settle();
    expect(await named()).toBe(204);
    await mouse('mousePressed', at, 1);
    await mouse('mouseReleased', at);
    await settle();
    expect(await radius()).toBeCloseTo(RADIUS(12), 12);
    expect(await named()).toBe(204);
  });

  it('is drawn in a video export', async () => {
    await open(SIZES[0], 40, 'plot');
    // the last members of the family are drawn in the yellow end of viridis, which nothing else of the picture has
    const yellow = await chrome.evaluate<number>(`(async () => {
      const stop = new AbortController();
      let count = 0;
      await viewer.exportVideo({
        size: { width: 640, height: 360, pixelRatio: 1 }, start: 0, signal: stop.signal,
        onFrame: (f) => {
          const d = f.getContext('2d').getImageData(0, 0, f.width, f.height).data;
          for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] > 200 && d[i + 2] < 90) count++;
          stop.abort();
        },
      }).catch((e) => { if (e.name !== 'AbortError') throw e; });
      return count;
    })()`);
    expect(yellow).toBeGreaterThan(8);
  }, 30000);

  it('plots the members without the numbers and the titles in a panel that is too small for them, where a tap makes a member current', async () => {
    await open({ ...SIZES[1], height: 400 });
    expect(await chrome.evaluate<number>(`plot().getBoundingClientRect().height - q('.pheader').offsetHeight`)).toBeLessThan(108);
    expect(await label()).toContain('Period, T [TU] against Radius, r [DU]');
    // the plot reaches the left edge of the panel, where the numbers of the vertical axis are otherwise
    const first = await member(0);
    expect(first.x).toBeLessThan(40);
    expect(await chrome.evaluate<number>(`pixel(${first.x}, ${first.y})[3]`)).toBe(255);
    const at = await member(18);
    const tap = async (p: { x: number; y: number }) => {
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y, id: 0 }] });
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await settle();
    };
    await tap(at);
    expect(await radius()).toBeCloseTo(RADIUS(18), 12);
    // the ring of the marker is whole at the top of the plot, where the last member is
    const last = await member(39);
    await tap(last);
    expect(await radius()).toBeCloseTo(RADIUS(39), 12);
    expect(await chrome.evaluate<number>(`pixel(${last.x}, ${last.y - 8})[3]`)).toBeGreaterThan(200);
  });

  it('makes the member under a tap current, and zooms with two fingers', async () => {
    const s = SIZES[1];
    await open(s);
    const at = await member(18);
    const touch = (type: string, points: { x: number; y: number }[]) =>
      chrome.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, id) => ({ x: p.x, y: p.y, id })) });
    await touch('touchStart', [at]);
    await touch('touchEnd', []);
    await settle();
    expect(await radius()).toBeCloseTo(RADIUS(18), 12);
    const home = `q('.pheader [aria-label="Reset view"]')`;
    // the two fingers are at the bottom right of the plot, out of the reach of every member
    const [first, last] = [await member(0), await member(39)];
    const c = { x: last.x - 90, y: first.y - 4 };
    const pair = (d: number) => [
      { x: c.x - d, y: c.y },
      { x: c.x + d, y: c.y },
    ];
    await touch('touchStart', pair(20));
    for (const d of [30, 45, 60, 80]) await touch('touchMove', pair(d));
    await touch('touchEnd', []);
    await settle();
    expect(await chrome.evaluate<boolean>(`${home}.disabled`)).toBe(false);
    expect(await radius()).toBeCloseTo(RADIUS(18), 12);
  });
});
