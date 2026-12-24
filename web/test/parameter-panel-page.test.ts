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

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
html, body { margin: 0; height: 100%; background: #000; }
tycho-viewer { display: block; width: 100vw; height: 100vh; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark"></tycho-viewer>
<script>
const viewer = document.querySelector('tycho-viewer');
const [count, dir, panels, color = 'radius', area = ''] = location.hash.slice(1).split(',');
const N = Number(count);
const SAMPLES = 33;
const RADII = Array.from({ length: N }, (_, k) => 0.2 + (0.8 * k) / (N - 1));
const PERIODS = RADII.map((r) => 2 * Math.PI * r ** 1.5);
const parameter = (name, label, unit) => ({ array: 'family/' + name, label, ...(unit ? { unit } : {}) });
const strip = panels === 'strip';
const scene = {
  format: 'tycho-scene', version: '0.6', requires: ['panels.parameters'], title: 'A family and its parameters',
  frames: { a: {} },
  trajectory_sets: {
    family: {
      frame: 'a', trajectories: N, offsets: 'family/offsets', positions: 'family/positions', channels: { time: { array: 'family/time' } },
      parameters: {
        radius: parameter('radius', 'Radius, r', 'DU'), period: parameter('period', 'Period, T', 'TU'), energy: parameter('energy', 'Energy, E'),
        phase: parameter('phase', 'Phase'),
      },
    },
  },
  inputs: {
    r: { kind: 'parameter', parameter: 'radius', default: 0.2, scope: 'shared' },
    xaxis: {
      kind: 'choice', values: ['radius', 'period', 'energy'], labels: strip ? ['eccentricity', 'period', 'closure error'] : ['Radius', 'Period', 'Energy'],
      default: 'radius', scope: 'per_panel',
    },
    yaxis: {
      kind: 'choice', values: ['period', 'energy', 'radius'], labels: strip ? ['closure error', 'period', 'eccentricity'] : ['Period', 'Energy', 'Radius'],
      default: 'period', scope: 'per_panel',
    },
  },
  controls: [{ kind: 'slider', input: 'r', label: 'radius', domain: { set: 'family' } }, { kind: 'playback' }],
  readouts: [{ place: 'caption', parts: ['r = ', { parameter: 'radius', digits: 4 }] }, { place: 'panel', parts: ['T = ', { parameter: 'period', digits: 4 }] }],
  clock: { mode: 'fraction', channels: ['time'], frame_count: 120 },
  panels: {
    chart: {
      kind: 'parameters', label: strip ? 'members' : 'Family', x: { input: 'xaxis' }, y: { input: 'yaxis' }, log: ['period'],
      layers: [{ sets: { set: 'family' }, input: 'r', color: { colormap: 'viridis', parameter: color } }],
    },
    main: {
      frame: 'a', camera: { kind: '2d' }, reference: { sets: { set: 'family' }, member: { input: 'r' } },
      layers: [{ kind: 'trajectories', sets: { set: 'family' }, members: 'all', color: { colormap: 'viridis', parameter: 'radius' }, highlight: { input: 'r' } }],
    },
  },
  initial: { clock: { channel: 'time' }, ...shown() },
};
function shown() {
  const leaf = (id) => ({ kind: 'panel', id });
  const split = (dir, ratio, a, b) => ({ kind: 'split', dir, ratio, a, b });
  const chart = { panel: 'chart' }, main = { panel: 'main' };
  if (panels === 'plot') return { panels: { p1: chart }, layout: leaf('p1') };
  if (panels === 'orbits') return { panels: { p2: main }, layout: leaf('p2') };
  if (panels === 'both') return { panels: { p1: chart, p2: main }, layout: split(dir, 0.5, leaf('p1'), leaf('p2')) };
  const five = split('row', 0.6, split('col', 0.66, split('row', 0.5, leaf('p2'), leaf('p3')), leaf('p4')), split('col', 0.5, leaf('p5'), leaf('p6')));
  return { panels: { p1: chart, p2: main, p3: main, p4: main, p5: main, p6: main }, layout: split('col', 0.67, five, leaf('p1')) };
}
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
    'family/phase': Float64Array.from(RADII, (_, k) => Math.sin(2.4 * k)),
  };
}
const log = [];
document.addEventListener('tycho-input', (ev) => log.push(ev.detail));
const frame = () => new Promise((r) => requestAnimationFrame(r));
const frames = async (n = 2) => { for (let i = 0; i < n; i++) await frame(); };
const plot = () => viewer.shadowRoot.querySelector('canvas.plot');
const q = (selector) => viewer.shadowRoot.querySelector(selector);
function member(k) {
  const c = plot().getBoundingClientRect();
  const header = q('.pheader').offsetHeight;
  const strip = q('tycho-tool-strip');
  const inset = strip !== null && strip.parentElement.contains(plot()) && strip.offsetWidth > 0 ? strip.getBoundingClientRect().right - c.left : 0;
  let box = { left: inset + 80, top: header + 12, right: c.width - 16, bottom: c.height - 40 };
  if (box.right - box.left < 80 || box.bottom - box.top < 40) {
    box = { left: inset + 8, top: c.height - header - 16 >= 24 ? header + 8 : 8, right: c.width - 8, bottom: c.height - 8 };
  }
  const tx = (RADII[k] - RADII[0]) / (RADII[N - 1] - RADII[0]);
  const ty = Math.log10(PERIODS[k] / PERIODS[0]) / Math.log10(PERIODS[N - 1] / PERIODS[0]);
  return { x: c.left + box.left + (0.04 + 0.92 * tx) * (box.right - box.left), y: c.top + box.bottom - (0.04 + 0.92 * ty) * (box.bottom - box.top) };
}
function pixel(x, y) {
  const c = plot(), r = c.getBoundingClientRect(), s = c.width / r.width;
  return [...c.getContext('2d').getImageData(Math.round((x - r.left) * s), Math.round((y - r.top) * s), 1, 1).data];
}
const spent = { work: 0, calls: { pick: 0, draw: 0, syncPlot: 0 }, fills: 0, strokes: 0, rects: 0 };
function measure() {
  const P = tycho.ParameterPlot.prototype;
  for (const [on, name] of [[P, 'pick'], [P, 'draw'], [Object.getPrototypeOf(viewer), 'syncPlot']]) {
    const f = on[name];
    if (typeof f !== 'function') throw new Error('the test times ' + name + ', which is not a method');
    on[name] = function (...args) {
      const t = performance.now();
      try { return f.apply(this, args); } finally { spent.work += performance.now() - t; spent.calls[name]++; }
    };
  }
}
function countPaints() {
  const C = CanvasRenderingContext2D.prototype;
  for (const [name, key] of [['fill', 'fills'], ['stroke', 'strokes'], ['fillRect', 'rects']]) {
    const f = C[name];
    C[name] = function (...args) {
      if (this.canvas === plot() || !this.canvas.isConnected) spent[key]++;
      return f.apply(this, args);
    };
  }
}
const ready = (async () => {
  localStorage.clear();
  await viewer.loadArrays(scene, arrays());
  await document.fonts.ready;
  await frames(3);
  if (area !== '') {
    viewer.style.height = viewer.offsetHeight - q('.panels').offsetHeight + Number(area) + 'px';
    await frames(3);
  }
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
      stdin: { contents: `export * from './index'; export { ParameterPlot } from './runtime/parameters';`, resolveDir: join(root, 'web/src'), loader: 'ts' },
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

  type Size = { width: number; height: number; mobile: boolean; dir: string };
  async function open(s: Size, members = 40, panels = 'both', rest = ''): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: s.mobile, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: 'about:blank' });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}#${members},${s.dir},${panels}${rest}` });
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
  const touch = (type: string, points: { x: number; y: number }[]) =>
    chrome.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, id) => ({ x: p.x, y: p.y, id })) });
  const HOME = `plot().closest('.panel').querySelector('[aria-label="Reset view"]')`;
  const picture = () => chrome.evaluate<string>(`plot().toDataURL()`);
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
        const at = await member(0);
        expect(await chrome.evaluate<number[]>(`pixel(${at.x}, ${at.y})`)).toEqual([0xf2, 0xf2, 0xef, 255]);
        const ring = await chrome.evaluate<number[]>(`pixel(${at.x - 8}, ${at.y})`);
        expect(ring.slice(0, 3).every((v) => v > 230)).toBe(true);
        expect(ring[3]).toBeGreaterThan(150);
        const other = await member(39);
        const [r, g, b, a] = await chrome.evaluate<number[]>(`pixel(${other.x}, ${other.y})`);
        expect(a).toBe(255);
        expect([r, g, b]).not.toEqual([0xf2, 0xf2, 0xef]);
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
        expect(await chrome.evaluate<string[]>(`[q('.stats .readout dt').textContent, q('.stats .readout dd b').textContent]`)).toEqual(['r', '']);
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
        expect(await chrome.evaluate<string>(`q('.vars tycho-slider').shadowRoot.querySelector('.box').value`)).toBe(String(Number(RADIUS(12).toPrecision(6))));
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
        expect(await chrome.evaluate<number[]>(`pixel(${at.x}, ${at.y})`)).not.toEqual([0, 0, 0, 0]);
        const far = await member(39);
        expect(await chrome.evaluate<number[]>(`pixel(${far.x}, ${far.y})`)).toEqual([0, 0, 0, 0]);
        await chrome.evaluate(`${home}.click(); frames(2)`);
        expect(await chrome.evaluate<boolean>(`${home}.disabled`)).toBe(true);
        expect(await chrome.evaluate<number[]>(`pixel(${far.x}, ${far.y})`)).not.toEqual([0, 0, 0, 0]);
      });

      it('zooms the plot to a box dragged with the zoom tool of the strip, by mouse or by touch, and Reset views shows every member again', async () => {
        await open(s);
        const zoom = `viewer.toolStrip.button('zoom')`;
        const [from, to] = [await member(10), await member(20)];
        const box = {
          left: Math.min(from.x, to.x) - 4,
          top: Math.min(from.y, to.y) - 4,
          right: Math.max(from.x, to.x) + 4,
          bottom: Math.max(from.y, to.y) + 4,
        };
        const drag = async () => {
          if (s.mobile) {
            await touch('touchStart', [{ x: box.left, y: box.top }]);
            await touch('touchMove', [{ x: box.right, y: box.bottom }]);
            await touch('touchEnd', []);
          } else {
            await mouse('mousePressed', { x: box.left, y: box.top }, 1);
            await mouse('mouseMoved', { x: box.right, y: box.bottom }, 1);
            await mouse('mouseReleased', { x: box.right, y: box.bottom });
          }
          await settle();
        };
        const whole = await picture();
        await chrome.evaluate(`${zoom}.click(); frames(2)`);
        expect(await chrome.evaluate<string>(`${zoom}.getAttribute('aria-pressed')`)).toBe('true');
        await drag();
        expect(
          await chrome.evaluate<[string, boolean, number]>(`[${zoom}.getAttribute('aria-pressed'), ${HOME}.disabled, viewer.state.inputs?.r ?? 0.2]`),
        ).toEqual(['false', false, 0.2]);
        expect(await picture()).not.toBe(whole);
        await chrome.evaluate(`viewer.toolStrip.button('reset').click(); frames(2)`);
        await settle();
        expect(await chrome.evaluate<boolean>(`${HOME}.disabled`)).toBe(true);
        expect(await picture()).toBe(whole);
        await chrome.evaluate(`${zoom}.click(); frames(2)`);
        await chrome.evaluate(`viewer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true })); frames(2)`);
        expect(await chrome.evaluate<[string, boolean]>(`[${zoom}.getAttribute('aria-pressed'), !!viewer.shadowRoot.querySelector('.zoomveil')]`)).toEqual([
          'false',
          false,
        ]);
      });

      it('plots the parameter that a menu of the header chooses for an axis', async () => {
        await open(s);
        expect(
          await chrome.evaluate<number[]>(`['p1', 'p2'].map((id) => viewer.shadowRoot.querySelectorAll('.panel[data-id="' + id + '"] .cam').length)`),
        ).toEqual([0, 1]);
        const menus = await chrome.evaluate<string[][]>(
          `[...viewer.shadowRoot.querySelectorAll('.panel[data-id="p1"] .pheader select')].map((m) => [m.getAttribute('aria-label'), m.value, ...[...m.options].map((o) => o.textContent)])`,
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
            () => chrome.evaluate(`{ const r = q('.vars tycho-slider'); r.value = r.max; r.dispatchEvent(new Event('input', { bubbles: true })); }`),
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

      it('paints five thousand members whose colors go up and down along the family with a rectangle each and a stroke for each color', async () => {
        await open(s, 5000, 'plot', ',phase');
        const count = (act: string) =>
          chrome.evaluate<{ fills: number; strokes: number; rects: number }>(`(async () => {
            spent.fills = spent.strokes = spent.rects = 0;
            ${act};
            await frames(3);
            return { fills: spent.fills, strokes: spent.strokes, rects: spent.rects };
          })()`);
        await chrome.evaluate(`countPaints()`);
        const whole = await count(`viewer.fitAll()`);
        expect(whole.rects).toBe(5000);
        expect(whole.fills).toBeLessThan(8);
        expect(whole.strokes).toBeLessThan(100);
        for (const k of [1, 2, 2500, 4998]) {
          const at = await member(k);
          expect(await chrome.evaluate<number>(`pixel(${at.x}, ${at.y})[3]`)).toBe(255);
        }
        const moved = await count(`{ const r = q('.vars tycho-slider'); r.value = r.max; r.dispatchEvent(new Event('input', { bubbles: true })); }`);
        expect(moved.fills + moved.strokes).toBeGreaterThan(0);
        expect(moved.fills + moved.strokes + moved.rects).toBeLessThan(8);
        const last = await member(4999);
        expect(await chrome.evaluate<number[]>(`pixel(${last.x}, ${last.y})`)).toEqual([0xf2, 0xf2, 0xef, 255]);
      });

      it('stays fast with five thousand members on a slow machine', { timeout: 30000, retry: 1 }, async () => {
        await open(s, 5000, 'plot', ',phase');
        const [from, to] = [await member(500), await member(4500)];
        const wheel = (deltaY: number) => chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: to.x, y: to.y, deltaX: 0, deltaY });
        await chrome.evaluate(`measure()`);
        const lap = () => chrome.evaluate<number>(`(() => { const work = spent.work; spent.work = 0; return work; })()`);
        const at = (list: number[], part: number) => [...list].sort((a, b) => a - b)[Math.floor(part * list.length)]!;
        const drag: number[] = [];
        const zoom: number[] = [];
        await chrome.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        try {
          await mouse('mousePressed', from, 1);
          await chrome.evaluate(`frames(2)`);
          await lap();
          for (let k = 1; k <= 30; k++) {
            await mouse('mouseMoved', { x: from.x + ((to.x - from.x) * k) / 30, y: from.y + ((to.y - from.y) * k) / 30 }, 1);
            await chrome.evaluate(`frame()`);
            drag.push(await lap());
          }
          await mouse('mouseReleased', to);
          await settle();
          expect(await radius()).toBeCloseTo(RADIUS(4500, 5000), 3);
          const calls = await chrome.evaluate<Record<string, number>>(`spent.calls`);
          expect(Math.min(calls.pick!, calls.syncPlot!, calls.draw!)).toBeGreaterThanOrEqual(30);
          await lap();
          for (let k = 0; k < 5 * 20; k++) {
            await wheel(k % 20 < 10 ? -40 : 40);
            await chrome.evaluate(`frame()`);
            zoom.push(await lap());
          }
        } finally {
          await chrome.send('Emulation.setCPUThrottlingRate', { rate: 1 });
        }
        const frame = 1000 / 60;
        expect(Math.min(...zoom)).toBeGreaterThan(0);
        const views = Array.from({ length: 20 }, (_, view) => zoom.filter((_, k) => k % 20 === view)).map((passes) => at(passes, 0.5));
        const times = `the steps of the drag took ${drag.map((t) => t.toFixed(1)).join(', ')} ms, and those of the zoom ${zoom.map((t) => t.toFixed(1)).join(', ')} ms`;
        expect(at(drag, 0.5), times).toBeLessThan(frame);
        expect(at(drag, 0.9), times).toBeLessThan(frame);
        expect(at(views, 0.5), times).toBeLessThan(2 * frame);
        expect(at(views, 0.9), times).toBeLessThan(2 * frame);
      });
    });
  }

  it('names the member under the pointer of a mouse, and keeps the name after a click', async () => {
    await open(SIZES[0]);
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

  it('is displayed in a video export', async () => {
    await open(SIZES[0], 40, 'plot');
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
    await open({ ...SIZES[1], height: 368 });
    expect(await chrome.evaluate<number>(`plot().getBoundingClientRect().height - q('.pheader').offsetHeight`)).toBeLessThan(108);
    expect(await label()).toContain('Period, T [TU] against Radius, r [DU]');
    const first = await member(0);
    const strip = await chrome.evaluate<number>(`q('tycho-tool-strip').getBoundingClientRect().right`);
    expect(first.x).toBeGreaterThan(strip + 4);
    expect(first.x).toBeLessThan(strip + 40);
    const under = await chrome.evaluate<number[]>(`(() => {
      const r = q('tycho-tool-strip').getBoundingClientRect();
      return Array.from({ length: N }, (_, k) => k).filter((k) => { const p = member(k); return p.x + 4 > r.left && p.x - 4 < r.right && p.y + 4 > r.top && p.y - 4 < r.bottom; });
    })()`);
    expect(under).toEqual([]);
    expect(await chrome.evaluate<number>(`pixel(${first.x}, ${first.y})[3]`)).toBe(255);
    const at = await member(18);
    const tap = async (p: { x: number; y: number }) => {
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y, id: 0 }] });
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await settle();
    };
    await tap(at);
    expect(await radius()).toBeCloseTo(RADIUS(18), 12);
    const last = await member(39);
    await tap(last);
    expect(await radius()).toBeCloseTo(RADIUS(39), 12);
    expect(await chrome.evaluate<number>(`pixel(${last.x}, ${last.y - 8})[3]`)).toBeGreaterThan(200);
  });

  it('makes the member under a tap current, and zooms with two fingers', async () => {
    const s = SIZES[1];
    await open(s);
    const at = await member(18);
    await touch('touchStart', [at]);
    await touch('touchEnd', []);
    await settle();
    expect(await radius()).toBeCloseTo(RADIUS(18), 12);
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
    expect(await chrome.evaluate<boolean>(`${HOME}.disabled`)).toBe(false);
    expect(await radius()).toBeCloseTo(RADIUS(18), 12);
  });

  it('takes the member of the first finger back when a second finger comes down, so that a pinch zooms without a pick', async () => {
    await open(SIZES[1]);
    const [at, other] = [await member(18), await member(30)];
    await touch('touchStart', [at]);
    await settle();
    expect(await radius()).toBeCloseTo(RADIUS(18), 12);
    await touch('touchStart', [at, other]);
    await settle();
    expect(await radius()).toBeCloseTo(0.2, 12);
    for (const d of [10, 20, 30, 40])
      await touch('touchMove', [
        { x: at.x - d, y: at.y + d },
        { x: other.x + d, y: other.y - d },
      ]);
    await touch('touchEnd', []);
    await settle();
    expect(await chrome.evaluate<boolean>(`${HOME}.disabled`)).toBe(false);
    expect(await radius()).toBeCloseTo(0.2, 12);
    expect(await chrome.evaluate<number[]>(`log.map((e) => e.value)`)).toEqual([expect.closeTo(RADIUS(18), 12), expect.closeTo(0.2, 12)]);
  });

  it('moves a zoomed view with one finger that comes down farther than 22 pixels from every member, without a pick', async () => {
    await open(SIZES[1]);
    const [a, m, b] = [await member(19), await member(20), await member(21)];
    const along = Math.hypot(b.x - a.x, b.y - a.y);
    const from = { x: m.x + (32 * (a.y - b.y)) / along, y: m.y + (32 * (b.x - a.x)) / along };
    const nearest = Math.min(...(await Promise.all(Array.from({ length: 40 }, (_, k) => member(k)))).map((p) => Math.hypot(p.x - from.x, p.y - from.y)));
    expect(nearest).toBeGreaterThan(22);
    expect(nearest).toBeLessThan(48);
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: from.x, y: from.y, deltaX: 0, deltaY: -200 });
    await settle();
    expect(await chrome.evaluate<boolean>(`${HOME}.disabled`)).toBe(false);
    const before = await picture();
    await touch('touchStart', [from]);
    for (const d of [10, 20, 30, 40]) await touch('touchMove', [{ x: from.x - d, y: from.y }]);
    await touch('touchEnd', []);
    await settle();
    expect(await picture()).not.toBe(before);
    expect(await chrome.evaluate<number>(`log.length`)).toBe(0);
  });

  it('zooms in with a drag of the right button of a mouse upward, without a pick', async () => {
    await open(SIZES[0]);
    const [first, last] = [await member(0), await member(39)];
    const from = { x: last.x - 90, y: first.y - 40 };
    const before = await picture();
    await mouse('mousePressed', from, 2, 'right');
    for (const d of [10, 20, 30, 40]) await mouse('mouseMoved', { x: from.x, y: from.y - d }, 2, 'right');
    await mouse('mouseReleased', { x: from.x, y: from.y - 40 }, 0, 'right');
    await settle();
    expect(await chrome.evaluate<boolean>(`${HOME}.disabled`)).toBe(false);
    expect(await picture()).not.toBe(before);
    expect(await chrome.evaluate<number>(`log.length`)).toBe(0);
  });

  it('zooms with a finger and the right button of a mouse as with two fingers', async () => {
    await open(SIZES[1]);
    const [first, last] = [await member(0), await member(39)];
    const c = { x: last.x - 90, y: first.y - 4 };
    await touch('touchStart', [{ x: c.x - 20, y: c.y }]);
    await mouse('mousePressed', { x: c.x + 20, y: c.y }, 2, 'right');
    for (const d of [30, 45, 60, 80]) await mouse('mouseMoved', { x: c.x + d, y: c.y }, 2, 'right');
    await mouse('mouseReleased', { x: c.x + 80, y: c.y }, 0, 'right');
    await touch('touchEnd', []);
    await settle();
    expect(await chrome.evaluate<boolean>(`${HOME}.disabled`)).toBe(false);
    expect(await chrome.evaluate<number>(`log.length`)).toBe(0);
  });

  it('ends a quick drag at the member under the pointer, whose pick is made before the pointer is let go', async () => {
    await open(SIZES[0]);
    const [from, to] = [await member(5), await member(25)];
    await mouse('mousePressed', from, 1);
    await settle();
    await Promise.all([mouse('mouseMoved', to, 1), mouse('mouseReleased', to)]);
    await settle();
    expect(await radius()).toBeCloseTo(RADIUS(25), 12);
  });

  for (const [name, width, height, area] of [
    ['portrait', 375, 667, 321],
    ['landscape', 667, 375, 375],
  ] as const) {
    it(`plots the members in the strip of the layout of the Broucke example on a phone in ${name}`, async () => {
      await open({ width, height, mobile: true, dir: 'col' }, 40, 'strip', `,radius,${name === 'portrait' ? area : ''}`);
      const box = await chrome.evaluate<{ area: number; strip: number; header: number; wide: boolean }>(`({
        area: q('.panels').offsetHeight, strip: plot().getBoundingClientRect().height, header: q('.panel[data-id="p1"] .pheader').offsetHeight,
        wide: document.documentElement.scrollWidth > innerWidth,
      })`);
      expect(box).toEqual({ area, strip: expect.any(Number), header: expect.any(Number), wide: false });
      expect(box.strip).toBeGreaterThan(0.31 * area);
      expect(box.strip).toBeLessThan(0.34 * area);
      expect(box.strip - box.header - 16).toBeGreaterThan(24);
      expect(await label()).toContain('Period, T [TU] against Radius, r [DU]. Current member: Radius, r 0.2 DU');
      const at = await member(0);
      expect(await chrome.evaluate<number[]>(`pixel(${at.x}, ${at.y})`)).toEqual([0xf2, 0xf2, 0xef, 255]);
      const far = await member(39);
      expect(await chrome.evaluate<number>(`pixel(${far.x}, ${far.y})[3]`)).toBe(255);
      await chrome.evaluate(`{ const r = q('.vars tycho-slider'); r.value = r.max; r.dispatchEvent(new Event('input', { bubbles: true })); } frames(3)`);
      expect(await chrome.evaluate<number[]>(`pixel(${far.x}, ${far.y})`)).toEqual([0xf2, 0xf2, 0xef, 255]);
      const tapped = await member(12);
      expect(tapped.y).toBeGreaterThan((await chrome.evaluate<number>(`plot().getBoundingClientRect().top`)) + box.header);
      await touch('touchStart', [tapped]);
      await touch('touchEnd', []);
      await settle();
      expect(await radius()).toBeCloseTo(RADIUS(12), 12);
    });
  }

  it('is added, moved, swapped, and closed as any other panel, and shows every member again at the key F and at fitAll', async () => {
    await open(SIZES[0], 40, 'orbits');
    const shown = () => chrome.evaluate<{ panels: Record<string, { panel: string }>; layout: unknown }>(`JSON.parse(JSON.stringify(viewer.state))`);
    const plots = () =>
      chrome.evaluate<(string | null)[]>(
        `[...viewer.shadowRoot.querySelectorAll('.panel')].map((p) => p.querySelector('canvas.plot')?.getAttribute('aria-label')?.slice(0, 15) ?? null)`,
      );
    const errors = () => chrome.evaluate<string>(`[...viewer.shadowRoot.querySelectorAll('.perror')].map((e) => e.textContent).join('')`);
    const center = (selector: string) =>
      chrome.evaluate<{ x: number; y: number; width: number; height: number }>(`(() => {
        const r = q(${JSON.stringify(selector)}).getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height };
      })()`);
    const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      await mouse('mousePressed', from, 1);
      for (let k = 1; k <= 12; k++) await mouse('mouseMoved', { x: from.x + ((to.x - from.x) * k) / 12, y: from.y + ((to.y - from.y) * k) / 12 }, 1);
      await chrome.evaluate(`frame()`);
      await mouse('mouseReleased', to);
      await settle();
    };
    expect(await plots()).toEqual([null]);

    const press = async (selector: string) => {
      const at = await center(selector);
      await mouse('mousePressed', at, 1);
      await mouse('mouseReleased', at);
    };
    await press('button.add');
    const items = await chrome.evaluate<string[]>(`[...viewer.shadowRoot.querySelectorAll('.menu [role=menuitem]')].map((b) => b.textContent)`);
    await press(`.menu [role=menuitem]:nth-child(${items.indexOf('Family') + 1})`);
    await settle();
    const added = await shown();
    const pid = Object.keys(added.panels).find((id) => added.panels[id]!.panel === 'chart')!;
    expect(
      Object.values(added.panels)
        .map((p) => p.panel)
        .sort(),
    ).toEqual(['chart', 'main']);
    expect(await plots()).toContain('Parameter panel');
    expect(await errors()).toBe('');
    const at = await member(12);
    await mouse('mousePressed', at, 1);
    await mouse('mouseReleased', at);
    await settle();
    expect(await radius()).toBeCloseTo(RADIUS(12), 12);

    const zoomed = async () => {
      const m = await member(20);
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: m.x, y: m.y, deltaX: 0, deltaY: -400 });
      await settle();
      expect(await chrome.evaluate<boolean>(`${HOME}.disabled`)).toBe(false);
    };
    await zoomed();
    await chrome.evaluate(`plot().focus()`);
    await chrome.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, text: 'f' });
    await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70 });
    await settle();
    expect(await chrome.evaluate<boolean>(`${HOME}.disabled`)).toBe(true);
    await zoomed();
    await chrome.evaluate(`viewer.fitAll(); frames(3)`);
    expect(await chrome.evaluate<boolean>(`${HOME}.disabled`)).toBe(true);

    await zoomed();
    const first = await shown();
    const other = await center('.panel[data-id="p2"]');
    const header = await center(`.panel[data-id="${pid}"] .pheader .handle .body`);
    const leaves = (layout: unknown): string[] => {
      const n = layout as { kind: string; id: string; a: unknown; b: unknown };
      return n.kind === 'panel' ? [n.id] : [...leaves(n.a), ...leaves(n.b)];
    };
    const edge = leaves(first.layout)[0] === pid ? other.x + 0.45 * other.width : other.x - 0.45 * other.width;
    await drag(header, { x: edge, y: other.y });
    const moved = await shown();
    expect(leaves(moved.layout)).toEqual([...leaves(first.layout)].reverse());
    expect(await plots()).toContain('Parameter panel');
    expect(await chrome.evaluate<boolean>(`${HOME}.disabled`)).toBe(false);
    expect(await errors()).toBe('');

    await drag(await center(`.panel[data-id="${pid}"] .pheader .handle .body`), await center('.panel[data-id="p2"] .pbody'));
    expect(leaves((await shown()).layout)).toEqual(leaves(first.layout));
    expect(await plots()).toContain('Parameter panel');
    expect(await errors()).toBe('');

    await chrome.evaluate(`q('.panel[data-id="p2"] button[aria-label="Close panel"]').click(); frames(3)`);
    expect(Object.keys((await shown()).panels)).toEqual([pid]);
    expect(await plots()).toEqual(['Parameter panel']);
    await chrome.evaluate(`viewer.shadowRoot.querySelector('[aria-label="Reset scene"]').click(); frames(3)`);
    expect(await plots()).toEqual([null]);
    expect(await errors()).toBe('');
  }, 30000);

  it('shows every member after loadArrays and updateArrays, and keeps the part of its axes that it shows with keepView', async () => {
    await open(SIZES[0]);
    const zoom = async () => {
      const m = await member(20);
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: m.x, y: m.y, deltaX: 0, deltaY: -400 });
      await settle();
    };
    const whole = () => chrome.evaluate<boolean>(`${HOME}.disabled`);
    const other = `{ ...scene, controls: [{ kind: 'slider', input: 'r', label: 'r', domain: { set: 'family' } }, { kind: 'playback' }] }`;
    const titled = `{ ...scene, title: 'Another title' }`;
    await zoom();
    expect(await whole()).toBe(false);
    await chrome.evaluate(`(async () => { await viewer.updateArrays({ 'family/energy': Float64Array.from(RADII, (r) => -1 / r) }); await frames(3); })()`);
    expect(await whole()).toBe(false);
    await chrome.evaluate(`(async () => { await viewer.loadArrays(${titled}, arrays(), { keepView: true }); await frames(3); })()`);
    expect(await whole()).toBe(false);
    await chrome.evaluate(`(async () => { await viewer.loadArrays(${other}, arrays(), { keepView: true }); await frames(3); })()`);
    expect(await whole()).toBe(false);
    const far = await member(39);
    expect(await chrome.evaluate<number[]>(`pixel(${far.x}, ${far.y})`)).toEqual([0, 0, 0, 0]);
    await chrome.evaluate(`(async () => { await viewer.loadArrays(${other}, arrays()); await frames(3); })()`);
    expect(await whole()).toBe(true);
    expect(await chrome.evaluate<number>(`pixel(${far.x}, ${far.y})[3]`)).toBe(255);
    await zoom();
    await chrome.evaluate(`(async () => { await viewer.loadArrays(scene, arrays()); await frames(3); })()`);
    expect(await whole()).toBe(true);
  });
});
