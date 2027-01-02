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
const spent = { fills: 0, strokes: 0, rects: 0 };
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
    });
  }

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
