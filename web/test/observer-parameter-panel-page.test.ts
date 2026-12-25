import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();

const STACKED = 760;

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
:root { --bg: #05070a; --fg: #e9e6df; --dim: #8d8d88; --line: #1f242b; --control: 30px; }
@media (pointer: coarse) { :root { --control: 42px; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 13px/1.4 system-ui, sans-serif; }
select, button { font: inherit; min-height: var(--control); }
select { width: 100%; min-width: 0; }
.field { display: grid; gap: 3px; min-width: 0; }
p { margin: 0; padding: 4px 14px; }
#page { display: flex; }
#viewer { flex: 1; min-width: 0; height: 600px; }
#side { width: var(--side); }
#chart { height: 400px; }
#chart header { padding: 8px 14px 4px; }
@media (max-width: ${STACKED}px) {
  #page { flex-direction: column; }
  tycho-divider { display: none; }
  #viewer { flex: none; height: 300px; }
  #side { width: auto; }
}
</style>
<script src="tycho.js"></script>
</head>
<body>
<div id="page"><div id="viewer"></div><tycho-divider side="after" property="--side" min="200" default="420"></tycho-divider><div id="side"><p id="above">Members</p><section id="chart"></section><p id="below">Continued</p></div></div>
<script type="module">
MODULE
const COLORMAP = ['#30123b', '#4662d7', '#36aaf9', '#1ae4b6', '#72fe5e', '#c7ef34', '#fabb39', '#f66b19', '#cb2a04', '#7a0403'];
const UNITS = { length: 1, velocity: 1, time: 1, lengthUnit: 'DU', velocityUnit: 'DU/TU', timeUnit: 'TU' };
const PARAMETERS = [
  ...axisParameters(UNITS, ['jacobi', 'period', 'stability', 'x', 'vy']),
  { id: 'mu', name: 'μ', title: 'Mass ratio, μ' },
  { id: 'homotopy', name: 'ε', title: 'Homotopy parameter, ε' },
];
const column = (n, f) => Float64Array.from({ length: n }, (_, i) => f(i / 499));
const family = (n) => ({
  jacobi: column(n, (s) => 3.2 - 1.4 * s),
  period: column(n, (s) => 2.7 + 4 * s * s),
  stability: column(n, (s) => 3 * s ** 3),
  x: column(n, (s) => 0.82 - 0.4 * s + 0.05 * Math.sin(9 * s)),
  vy: column(n, (s) => 0.1 + 1.6 * s),
  mu: column(n, () => 0.01215),
  homotopy: column(n, (s) => s),
});
const given = (n, more = {}) => ({
  parameters: PARAMETERS,
  members: family(n),
  color: { parameter: 'jacobi', colormap: COLORMAP, truncate: [0.1, 0.92] },
  marks: [],
  current: n - 1,
  ...more,
});
const picked = [];
const clocks = [];
const MU = 0.01215;
const orbits = new Map();
const orbitOf = (i) => {
  if (!orbits.has(i)) orbits.set(i, tycho.propagate([0.8234 - 0.0004 * i, 0, 0, 0, 0.1263 + 0.0008 * i, 0], MU, 2.69 + 0.004 * i, { maxSamples: 2048, minSamples: 256 }));
  return orbits.get(i);
};
const along = (more = {}) => ({ parameters: axisParameters(UNITS), orbit: orbitOf, massRatio: MU, ...more });
const panel = new ParameterPanel(document.querySelector('#chart'), {
  x: 'jacobi',
  y: 'period',
  onpick: (i) => picked.push(i),
  onclock: (q) => {
    clocks.push(q);
    panel.clock = q;
  },
});
const divider = document.querySelector('tycho-divider');
const frames = async () => {
  for (let k = 0; k < 3; k++) await new Promise((r) => requestAnimationFrame(r));
};
const places = () =>
  [...document.querySelectorAll('#page *')]
    .filter((e) => !e.closest('.marks, option') && !e.matches('.mode *'))
    .map((e) => {
      const r = e.getBoundingClientRect();
      return e.tagName + ' ' + (e.id || e.getAttribute('name') || e.className) + ': ' + [r.left, r.top + scrollY, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(' ');
    });
const moved = (before) => places().filter((place, k) => place !== before[k]);
const entry = (id) => panel.legend.shadowRoot.querySelector('button.row[data-id="' + id + '"]');
const set = async (control, value) => {
  control.value = value;
  control.dispatchEvent(new Event('change', { bubbles: true }));
  await frames();
};
Object.assign(globalThis, { COLORMAP, UNITS, column, axisParameters, PARAMETERS, ParameterPanel, divider, family, given, picked, panel, frames, places, moved, entry, set, bifurcations, scaleOf, stabilityExtent });
Object.assign(globalThis, { clocks, MU, orbitOf, along, alongOrbit, alongCached, atClock, PARAMETER });
</script>
</body>
</html>
`;

const DEVICES = [
  { name: 'a desktop', width: 1280, height: 800, phone: false },
  { name: 'a phone', width: 390, height: 844, phone: true },
  { name: 'a sideways phone', width: 844, height: 390, phone: true },
];

const MARKS = `[{ type: 'doubling', at: 12.25 }, { type: 'quadrupling', at: 30 }, { type: 'hyperbolic', at: 47.5, into: ['Halo L1', 'Axial L1'] }]`;

describe.skipIf(chromePath === null)('the parameter panel of tycho.observer, alone on a page', { timeout: 60_000 }, () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-observer-parameter-panel-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(
      join(dir, 'index.html'),
      PAGE.replace('MODULE', () => readFileSync(join(root, 'observer/catalog/parameter-panel.js'), 'utf8')),
    );
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
  }, 60_000);

  afterAll(async () => {
    await chrome?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const run = <T>(code: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${code} })()`);

  for (const { name, width, height, phone } of DEVICES) {
    describe(`on ${name}`, () => {
      beforeAll(async () => {
        await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: phone ? 3 : 1, mobile: phone });
        await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
        await chrome.send('Page.navigate', { url: `file://${join(dir, 'index.html')}` });
        await chrome.evaluate(`(async () => {
          const t0 = Date.now();
          while (!globalThis.panel) {
            if (Date.now() - t0 > 20000) throw new Error('the page did not load');
            await new Promise((r) => setTimeout(r, 50));
          }
          await frames();
        })()`);
      });

      async function press(x: number, y: number): Promise<void> {
        if (phone) await chrome.touchTap(x, y);
        else {
          await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
        }
        await run('await frames();');
      }

      it('keeps the place of its menus before the first members are given, and takes its height from its container', async () => {
        const seen = await run<{
          menus: { disabled: boolean; options: string[] }[];
          home: boolean;
          box: number[];
          chart: number[];
          wide: number;
          legend: number;
          header: number;
          labels: string[];
        }>(`
          const r = (e) => { const b = e.getBoundingClientRect(); return [b.width, b.height]; };
          return {
            menus: [panel.menus.x, panel.menus.y].map((m) => ({ disabled: m.disabled, options: [...m.options].map((o) => o.textContent) })),
            home: panel.home.disabled,
            box: r(panel.box),
            chart: r(document.querySelector('#chart')),
            wide: document.documentElement.scrollWidth - innerWidth,
            legend: panel.legend.getBoundingClientRect().height + parseFloat(getComputedStyle(panel.legend).marginTop),
            header: document.querySelector('#chart header').getBoundingClientRect().height,
            labels: [...document.querySelectorAll('#chart label')].map((l) => l.textContent + ' for ' + document.getElementById(l.htmlFor).name),
          };`);
        expect(seen.menus).toEqual([
          { disabled: true, options: ['–'] },
          { disabled: true, options: ['–'] },
        ]);
        expect(seen.home).toBe(true);
        expect(seen.labels).toEqual(['Ordinate for chart-y', 'Abscissa for chart-x']);
        expect(seen.chart).toEqual([Math.min(width, 420), 400]);
        expect(seen.box[0]).toBe(seen.chart[0]);
        if (phone) expect(seen.legend).toBeLessThan(36);
        else expect(seen.legend).toBeGreaterThan(48);
        expect(seen.box[1]).toBeCloseTo(400 - seen.header - seen.legend, 1);
        expect(seen.wide).toBe(0);
      });

      it('keeps every other part in place while the members grow, and while the axes, the colors, the marks, and the list of parameters change', async () => {
        const seen = await run<{ moved: Record<string, string[]>; drawn: number[]; menus: string[][]; axes: string[]; home: boolean[] }>(`
          const out = { moved: {}, drawn: [], menus: [], axes: [], home: [] };
          panel.draw(given(1));
          await frames();
          const before = places();
          for (const n of [2, 3, 7, 40, 180, 500]) {
            panel.draw(given(n));
            await frames();
            out.drawn.push(panel.hits.members.length);
            out.moved['members ' + n] = moved(before);
          }
          out.menus.push([...panel.menus.x.options].map((o) => o.textContent));
          for (const [x, y] of [['stability', 'x'], ['mu', 'homotopy'], ['vy', 'jacobi']]) {
            await set(panel.menus.x, x);
            await set(panel.menus.y, y);
            out.moved['axes ' + x + ' ' + y] = moved(before);
          }
          out.axes.push(panel.axes.x, panel.axes.y);
          panel.draw(given(500, { color: { parameter: 'stability', colormap: ['#000000', '#ffffff'], truncate: [0, 1] } }));
          await frames();
          out.moved.colors = moved(before);
          panel.draw(given(500, { color: undefined }));
          await frames();
          out.moved.uncolored = moved(before);
          panel.draw(given(500, { marks: [{ type: 'tangent', at: 120.4 }, { type: 'tripling', at: 300 }, { type: 'krein', at: 410.5 }], current: 250 }));
          await frames();
          out.moved.marks = moved(before);
          const box = panel.canvas.getBoundingClientRect();
          panel.box.dispatchEvent(new WheelEvent('wheel', { deltaY: -300, clientX: box.left + 200, clientY: box.top + 150, bubbles: true, cancelable: true }));
          await frames();
          out.home.push(panel.home.disabled);
          out.moved.zoomed = moved(before);
          panel.home.click();
          await frames();
          out.home.push(panel.home.disabled);
          out.moved.home = moved(before);
          panel.draw(given(500, { parameters: PARAMETERS.slice(0, 5) }));
          await frames();
          out.menus.push([...panel.menus.y.options].map((o) => o.textContent));
          out.axes.push(panel.axes.x, panel.axes.y, panel.menus.x.value, panel.menus.y.value);
          out.moved.parameters = moved(before);
          panel.draw(given(0, { parameters: [...PARAMETERS].reverse(), members: {} }));
          await frames();
          out.axes.push(panel.axes.x, panel.axes.y);
          out.moved.empty = moved(before);
          await set(panel.menus.x, 'jacobi');
          await set(panel.menus.y, 'period');
          return out;`);
        expect(seen.drawn).toEqual([2, 3, 7, 40, 180, 500]);
        expect(seen.moved).toEqual(Object.fromEntries(Object.keys(seen.moved).map((change) => [change, []])));
        expect(Object.keys(seen.moved)).toHaveLength(16);
        expect(seen.menus).toEqual([
          ['C', 'T', 'stability', 'x₀', 'ẏ₀', 'μ', 'ε'],
          ['C', 'T', 'stability', 'x₀', 'ẏ₀'],
        ]);
        expect(seen.axes).toEqual(['vy', 'jacobi', 'vy', 'jacobi', 'vy', 'jacobi', 'vy', 'jacobi']);
        expect(seen.home).toEqual([false, true]);
      });

      it('lists the name of each parameter in its menus and writes its long name and its unit as the title of an axis', async () => {
        const seen = await run<{ options: string[]; titles: string[] }>(`
          panel.draw(given(40));
          await frames();
          return { options: [...panel.menus.x.options].map((o) => o.textContent), titles: PARAMETERS.map((p) => tycho.plainLabel(p.title)) };`);
        expect(seen.options).toEqual(['C', 'T', 'stability', 'x₀', 'ẏ₀', 'μ', 'ε']);
        expect(seen.titles.slice(0, 5)).toEqual([
          'Jacobi constant, C',
          'Period, T [TU]',
          'Stability index, ½(|λₘₐₓ| + 1/|λₘₐₓ|)',
          'Initial x, x₀ [DU]',
          'Initial y-velocity, ẏ₀ [DU/TU]',
        ]);
      });

      if (width <= STACKED)
        it('has no line to drag between its columns while they are stacked', async () => {
          expect(await run(`return divider.getClientRects().length;`)).toBe(0);
        });
      else if (!phone)
        it('sets the width of the column beside the line by a drag of the mouse or a finger and by the arrow keys, and moves no part up or down', async () => {
          interface Seen {
            line: number;
            side: number;
            viewer: number;
            chart: number;
            valuenow: string | null;
            focused: boolean;
            role: string | null;
            cursor: string;
            heights: string[];
          }
          const seen = (): Promise<Seen> =>
            run(`
              panel.draw(given(40));
              await frames();
              const r = (s) => document.querySelector(s).getBoundingClientRect();
              const d = divider.getBoundingClientRect();
              return {
                line: Math.round(d.left + d.width / 2),
                side: Math.round(r('#side').width),
                viewer: Math.round(r('#viewer').width),
                chart: Math.round(panel.canvas.getBoundingClientRect().width),
                valuenow: divider.getAttribute('aria-valuenow'),
                focused: document.activeElement === divider,
                role: divider.getAttribute('role'),
                cursor: getComputedStyle(divider.shadowRoot.querySelector('.hit')).cursor,
                heights: places().map((p) => p.split(': ')[0] + ' ' + p.split(': ')[1].split(' ').filter((_, k) => k % 2).join(' ')),
              };`);
          const y = 300;
          const mouse = async (from: number, to: number): Promise<Seen> => {
            await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from, y });
            await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from, y, button: 'left', buttons: 1, clickCount: 1 });
            for (const x of [from + (to - from) / 2, to])
              await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
            await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to, y, button: 'left', buttons: 0, clickCount: 1 });
            return seen();
          };
          const finger = async (from: number, to: number): Promise<Seen> => {
            await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
            await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from, y }] });
            for (const x of [from + (to - from) / 2, to]) await chrome.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
            await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: false });
            return seen();
          };
          const key = async (name: string, code: number): Promise<Seen> => {
            await chrome.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: name, code: name, windowsVirtualKeyCode: code });
            await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code });
            return seen();
          };
          const first = await seen();
          expect(first).toMatchObject({ line: width - 420, side: 420, viewer: width - 420, role: 'separator', cursor: 'col-resize' });
          const wider = await mouse(first.line, first.line - 100);
          expect(wider).toMatchObject({ line: width - 520, side: 520, viewer: width - 520, chart: first.chart + 100, focused: true });
          expect(wider.valuenow).toBe('520');
          expect(wider.heights).toEqual(first.heights);
          expect((await key('ArrowRight', 39)).side).toBe(504);
          expect((await key('ArrowLeft', 39)).side).toBe(520);
          const touched = await finger(wider.line, wider.line + 60);
          expect(touched).toMatchObject({ side: 460, viewer: width - 460 });
          expect(touched.heights).toEqual(first.heights);
          await run(`divider.value = divider.default; divider.blur(); await frames();`);
        });

      it('takes the first two parameters for its axes when the page names none, and when a named one leaves the list', async () => {
        const seen = await run<string[][]>(`
          const section = document.createElement('section');
          section.id = 'second';
          section.style.height = '300px';
          document.querySelector('#side').append(section);
          const other = new ParameterPanel(section);
          other.draw(given(20));
          await frames();
          const out = [[other.axes.x, other.axes.y, other.menus.x.name, other.menus.y.id]];
          await set(other.menus.x, 'homotopy');
          await set(other.menus.y, 'mu');
          other.window.x = [0.2, 0.4];
          other.window.y = [0.1, 0.3];
          other.draw(given(20, { parameters: PARAMETERS.slice(0, 5) }));
          await frames();
          out.push([other.axes.x, other.axes.y, other.menus.x.value, other.menus.y.value]);
          out.push([other.window.x, other.window.y].map(String));
          section.remove();
          return out;`);
        expect(seen).toEqual([
          ['jacobi', 'period', 'second-x', 'f-second-y'],
          ['jacobi', 'period', 'jacobi', 'period'],
          ['0,1', '0,1'],
        ]);
      });

      it('spans the axis and the colors of the stability index over at least 1e-4 of its least value when no extents are given, and of no other quantity', async () => {
        const seen = await run<{
          rule: number[][];
          noise: [number, string][];
          real: [number, string][];
          given: [number, string][];
          period: [number, string][];
          height: number;
        }>(`
          const proto = CanvasRenderingContext2D.prototype;
          const { fillRect } = proto;
          const drawn = (y, column, more = {}) => {
            const points = [];
            proto.fillRect = function (x, top, w, h) {
              if (w === 3) points.push([top + 1.5, this.fillStyle]);
              return fillRect.call(this, x, top, w, h);
            };
            panel.axes.y = y;
            const members = { ...family(3), [y]: Float64Array.from(column) };
            panel.draw({ ...given(3), members, color: { parameter: y, colormap: COLORMAP, truncate: [0, 1] }, current: -1, ...more });
            proto.fillRect = fillRect;
            return points;
          };
          const noise = [1, 1 + 7e-12, 1 + 1.4e-11];
          const out = {
            rule: [stabilityExtent(1, 1 + 1.4e-11), stabilityExtent(1, 1), stabilityExtent(2, 2.1), stabilityExtent(500, 500)],
            noise: drawn('stability', noise),
            real: drawn('stability', [1, 1.5, 2]),
            given: drawn('stability', noise, { extents: { stability: [1, 1 + 1.4e-11] } }),
            period: drawn('period', noise),
            height: panel.plot.bottom - panel.plot.top,
          };
          panel.axes.y = 'period';
          panel.draw(given(500));
          return out;`);
        expect(seen.rule).toEqual([
          [1, 1 + 1e-4],
          [1, 1 + 1e-4],
          [2, 2.1],
          [500, 500 + 500 * 1e-4],
        ]);
        const rise = (points: [number, string][]) => Math.abs(points[0]![0] - points.at(-1)![0]) / seen.height;
        const colors = (points: [number, string][]) => new Set(points.map(([, color]) => color)).size;
        expect(seen.noise.length).toBeGreaterThanOrEqual(3);
        expect([rise(seen.noise) < 1e-3, colors(seen.noise)]).toEqual([true, 1]);
        for (const points of [seen.real, seen.given, seen.period]) expect([rise(points) > 0.8, colors(points)]).toEqual([true, 3]);
      });

      it('displays each member once, colored by the parameter of the colors with the truncated colormap, and marks the current member', async () => {
        const seen = await run<{ points: [number, number, string][]; rings: number[][]; hits: number[][]; ends: string[]; texts: string[] }>(`
          const points = [];
          const rings = [];
          const texts = [];
          const proto = CanvasRenderingContext2D.prototype;
          const { fillRect, arc, fillText } = proto;
          proto.fillRect = function (x, y, w, h) {
            if (w === 3) points.push([x + 1.5, y + 1.5, this.fillStyle]);
            return fillRect.call(this, x, y, w, h);
          };
          proto.arc = function (x, y, radius, ...rest) {
            rings.push([x, y, radius]);
            return arc.call(this, x, y, radius, ...rest);
          };
          proto.fillText = function (text, ...rest) {
            texts.push(String(text));
            return fillText.call(this, text, ...rest);
          };
          panel.draw(given(60, { current: 17 }));
          Object.assign(proto, { fillRect, arc, fillText });
          const probe = document.createElement('canvas').getContext('2d');
          const css = (color) => ((probe.fillStyle = color), probe.fillStyle);
          return {
            points,
            rings,
            hits: Array.from(panel.hits.members, (i, k) => [i, panel.hits.px[k], panel.hits.py[k]]),
            ends: [css(tycho.colormapCss(COLORMAP, 0.92)), css(tycho.colormapCss(COLORMAP, 0.1))],
            texts,
          };`);
        expect(seen.points).toHaveLength(60);
        expect(seen.hits.map(([i]) => i)).toEqual(Array.from({ length: 60 }, (_, i) => i));
        seen.points.forEach(([x, y], k) => {
          expect(x).toBeCloseTo(seen.hits[k]![1]!, 3);
          expect(y).toBeCloseTo(seen.hits[k]![2]!, 3);
        });
        expect([seen.points[0]![2], seen.points[59]![2]]).toEqual(seen.ends);
        expect(new Set(seen.points.map((p) => p[2])).size).toBeGreaterThan(20);
        expect(seen.rings.map(([, , radius]) => radius)).toEqual([3, 8]);
        for (const [x, y] of seen.rings) {
          expect(x).toBeCloseTo(seen.hits[17]![1]!, 3);
          expect(y).toBeCloseTo(seen.hits[17]![2]!, 3);
        }
        expect(seen.texts.join('')).toContain('Jacobi constant, C');
        expect(seen.texts.join('')).toContain('Period, T [TU]');
      });

      it('reports a click as the nearest member, and an arrow key as the member beside the current one', async () => {
        const spot = await run<{ x: number; y: number }>(`
          picked.length = 0;
          panel.draw(given(60, { current: 17 }));
          await frames();
          panel.canvas.scrollIntoView({ block: 'center' });
          await frames();
          const box = panel.canvas.getBoundingClientRect();
          return { x: box.left + panel.hits.px[41] + 3, y: box.top + panel.hits.py[41] - 2 };`);
        await press(spot.x, spot.y);
        const seen = await run<number[]>(`
          for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowUp']) panel.canvas.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
          return picked.splice(0);`);
        expect(seen).toEqual([41, 18, 16, 18]);
      });

      it('displays a diamond, a hollow circle, and a cross at their fractional places among the members, and opens the tooltip of a mark from the mark', async () => {
        const seen = await run<{ marks: { classes: string; tip: string; label: string; off: number; size: number }[]; spot: number[]; tip: boolean }>(`
          entry('quadrupling').click();
          panel.draw(given(60, { marks: [...${MARKS}, { type: 'unknown', at: 3 }] }));
          await frames();
          panel.canvas.scrollIntoView({ block: 'center' });
          await frames();
          const box = panel.canvas.getBoundingClientRect();
          const { px, py } = panel.hits;
          const nodes = [...document.querySelectorAll('#chart .mark')];
          const marks = nodes.map((m, k) => {
            const at = [12.25, 30, 47.5][k];
            const [i, f] = [Math.floor(at), at - Math.floor(at)];
            const r = m.getBoundingClientRect();
            const [x, y] = [px[i] + f * (px[i + 1] - px[i]), py[i] + f * (py[i + 1] - py[i])];
            return {
              classes: m.className,
              tip: tycho.plainLabel(m.dataset.tip),
              label: m.getAttribute('aria-label'),
              off: Math.hypot(r.left + r.width / 2 - box.left - x, r.top + r.height / 2 - box.top - y),
              size: r.width,
            };
          });
          const r = nodes[2].getBoundingClientRect();
          return { marks, spot: [r.left + r.width / 2, r.top + r.height / 2], tip: document.querySelector('#tycho-tip')?.hidden ?? true };`);
        expect(seen.marks.map((m) => m.classes)).toEqual(['mark', 'mark hollow', 'mark collision']);
        expect(seen.marks.map((m) => m.tip)).toEqual([
          'Period-doubling bifurcation: a family of period 2T starts here.',
          'Period-quadrupling bifurcation: a family of period 4T starts here.',
          'Collision of two hyperbolic pairs into Halo L1 and Axial L1, displayed dashed',
        ]);
        expect(seen.marks.map((m) => m.label)).toEqual(seen.marks.map((m) => m.tip));
        for (const mark of seen.marks) {
          expect(mark.off).toBeLessThan(0.05);
          expect(mark.size).toBe(phone ? 42 : 18);
        }
        expect(seen.tip).toBe(true);
        const before = await run<string[]>(`return places();`);
        if (phone) await press(seen.spot[0]!, seen.spot[1]!);
        else await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: seen.spot[0]!, y: seen.spot[1]! });
        const shown = await run<{ hidden: boolean; text: string; role: string | null; inside: boolean; moved: string[] }>(`
          await frames();
          const t = document.querySelector('#tycho-tip');
          const r = t.getBoundingClientRect();
          return { hidden: t.hidden, text: t.textContent, role: t.getAttribute('role'), inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, moved: moved(${JSON.stringify(before)}) };`);
        expect(shown).toEqual({ hidden: false, text: seen.marks[2]!.tip, role: 'tooltip', inside: true, moved: [] });
        const redrawn = await run<boolean>(`
          panel.draw(given(61, { marks: ${MARKS} }));
          await frames();
          return document.querySelector('#tycho-tip').hidden;`);
        expect(redrawn).toBe(false);
        const gone = await run<{ hidden: boolean; picked: number }>(`
          entry('quadrupling').click();
          panel.draw(given(62));
          await frames();
          return { hidden: document.querySelector('#tycho-tip').hidden, picked: picked.splice(0).length };`);
        expect(gone).toEqual({ hidden: true, picked: 0 });
      });

      it('writes the title of the ordinate turned upward and centered on the axis, left of the numbers of its ticks', async () => {
        const seen = await run<{ title: { text: string; x: number; y: number; turn: number[] }; ticks: number; plot: number[] }>(`
          const turned = [];
          let ticks = Infinity;
          const proto = CanvasRenderingContext2D.prototype;
          const { fillText } = proto;
          proto.fillText = function (text, x, y, most, ...rest) {
            const t = this.getTransform();
            const ratio = devicePixelRatio;
            if (t.b !== 0) {
              const end = x + Math.min(this.measureText(text).width, most ?? Infinity);
              const [from, to] = [x, end].map((u) => new DOMPoint(u, y).matrixTransform(t));
              turned.push({ text, x: from.x / ratio, from: from.y / ratio, to: to.y / ratio, turn: [t.a, t.b].map((v) => Math.round(v / ratio)) });
            } else if (this.textAlign === 'right') ticks = Math.min(ticks, x - Math.min(this.measureText(text).width, most ?? Infinity));
            return fillText.call(this, text, x, y, most, ...rest);
          };
          panel.draw(given(60));
          proto.fillText = fillText;
          const p = panel.plot;
          const title = { text: turned.map((r) => r.text).join(''), x: turned[0].x, y: (turned[0].from + turned.at(-1).to) / 2, turn: turned[0].turn };
          return { title, ticks, plot: [p.left, p.top, p.right, p.bottom] };`);
        const [left, top, , bottom] = seen.plot as [number, number, number, number];
        expect(seen.title.turn).toEqual([0, -1]);
        expect(seen.title.text).toBe('Period, T [TU]');
        expect(Math.abs(seen.title.y - (top + bottom) / 2)).toBeLessThan(1);
        expect(seen.title.x).toBeGreaterThan(0);
        expect(seen.title.x + 8).toBeLessThanOrEqual(seen.ticks);
        expect(seen.ticks).toBeLessThan(left);
      });

      it('has the home tool and the zoom tool of the runtime in a strip of tools, and zooms to a box dragged with the zoom tool', async () => {
        const start = await run<{ strip: string; tools: string[]; labels: string[]; home: boolean; zoom: number[]; corner: number[] }>(`
          panel.draw(given(500));
          await frames();
          panel.canvas.scrollIntoView({ block: 'center' });
          await frames();
          const tool = (id) => panel.strip.button(id);
          const r = tool('zoom').getBoundingClientRect();
          const box = panel.canvas.getBoundingClientRect();
          const p = panel.plot;
          return {
            strip: panel.strip.tagName,
            tools: panel.strip.toolIds,
            labels: panel.strip.toolIds.map((id) => tool(id).getAttribute('aria-label')),
            home: tool('reset') === panel.home && panel.home.disabled,
            zoom: [r.left + r.width / 2, r.top + r.height / 2],
            corner: [0.1, 0.6, 0.4, 0.9].map((f, k) => (k % 2 === 0 ? box.left + p.left + f * (p.right - p.left) : box.top + p.top + f * (p.bottom - p.top))),
          };`);
        expect(start.strip).toBe('TYCHO-TOOL-STRIP');
        expect(start.tools).toEqual(['reset', 'zoom']);
        expect(start.labels).toEqual(['Reset view', 'Zoom to a box']);
        expect(start.home).toBe(true);
        const before = await run<string[]>(`return places();`);
        await press(start.zoom[0]!, start.zoom[1]!);
        expect(await run<boolean>(`return panel.strip.pressed('zoom');`)).toBe(true);
        const [x0, y0, x1, y1] = start.corner as [number, number, number, number];
        if (phone) {
          await run(`globalThis.canceled = []; addEventListener('touchmove', (e) => canceled.push(e.defaultPrevented));`);
          await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
          await chrome.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: (x0 + x1) / 2, y: (y0 + y1) / 2 }] });
          await chrome.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x1, y: y1 }] });
          await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          const canceled = await run<boolean[]>('return canceled;');
          expect(canceled.length).toBeGreaterThan(0);
          expect(canceled, 'the browser starts no scroll from a drag of the chart').not.toContain(false);
        } else {
          await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', clickCount: 1 });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: (x0 + x1) / 2, y: (y0 + y1) / 2, button: 'left', buttons: 1 });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1, button: 'left', buttons: 1 });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', clickCount: 1 });
        }
        const zoomed = await run<{ window: number[][]; pressed: boolean; home: boolean; picked: number; box: boolean; moved: string[] }>(`
          await frames();
          const out = {
            window: [panel.window.x, panel.window.y],
            pressed: panel.strip.pressed('zoom'),
            home: panel.home.disabled,
            picked: picked.splice(0).length,
            box: panel.box.querySelector('.zoombox')?.hidden ?? true,
            moved: moved(${JSON.stringify(before)}),
          };
          panel.home.click();
          await frames();
          out.reset = [panel.window.x, panel.window.y, panel.home.disabled];
          return out;`);
        expect(zoomed.window[0]![0]).toBeCloseTo(0.1, 2);
        expect(zoomed.window[0]![1]).toBeCloseTo(0.4, 2);
        expect(zoomed.window[1]![0]).toBeCloseTo(0.1, 2);
        expect(zoomed.window[1]![1]).toBeCloseTo(0.4, 2);
        expect(zoomed).toMatchObject({ pressed: false, home: false, picked: 0, box: true, moved: [], reset: [[0, 1], [0, 1], true] });
      });

      it('keeps the legend collapsed at first on a phone and open on a wider window, and gives the plot less height only when the legend is opened on a phone', async () => {
        const seen = await run<{ collapsed: boolean; plot: number; toggled: number; back: number }>(`
          const collapsed = panel.legend.collapsed;
          const plot = panel.box.getBoundingClientRect().height;
          const head = () => panel.legend.shadowRoot.querySelector('[aria-expanded]');
          head().click();
          await frames();
          const toggled = panel.box.getBoundingClientRect().height;
          head().click();
          await frames();
          return { collapsed, plot, toggled, back: panel.box.getBoundingClientRect().height };`);
        expect(seen.collapsed).toBe(phone);
        expect(seen.back).toBe(seen.plot);
        if (phone) expect(seen.toggled).toBeLessThan(seen.plot);
        else expect(seen.toggled).toBeGreaterThan(seen.plot);
      });

      it('has a legend below the plot with the family and each kind of bifurcation, whose entries hide and show them, with the tripling and the quadrupling hidden at first', async () => {
        const seen = await run<{
          legend: string;
          entries: [string, string, boolean][];
          marks: string[][];
          members: number[];
          inside: boolean;
          moved: string[];
        }>(`
          const kinds = ['tangent', 'fold', 'doubling', 'tripling', 'quadrupling', 'krein', 'hyperbolic'];
          const wasCollapsed = panel.legend.collapsed;
          panel.legend.collapsed = false;
          panel.draw(given(500, { marks: kinds.map((type, k) => ({ type, at: 30 + 70 * k })) }));
          await frames();
          const before = places();
          const shown = () => [...document.querySelectorAll('#chart .mark')].map((m) => m.dataset.tip?.split(' ')[0] ?? '');
          const out = {
            legend: panel.legend.tagName,
            entries: panel.legend.entries.map((e) => [e.id, e.label, e.hidden === true]),
            marks: [shown()],
            members: [panel.hits.members.length],
          };
          for (const id of ['tripling', 'quadrupling', 'doubling', 'family']) {
            entry(id).click();
            await frames();
            out.marks.push(shown());
            out.members.push(panel.hits.members.length);
          }
          for (const id of ['doubling', 'family', 'tripling', 'quadrupling']) entry(id).click();
          await frames();
          out.marks.push(shown());
          out.members.push(panel.hits.members.length);
          const l = panel.legend.getBoundingClientRect();
          const b = panel.box.getBoundingClientRect();
          const c = document.querySelector('#chart').getBoundingClientRect();
          out.inside = l.left >= c.left && l.right <= c.right && l.top >= b.bottom && l.bottom <= c.bottom;
          out.moved = moved(before);
          panel.legend.collapsed = wasCollapsed;
          await frames();
          return out;`);
        expect(seen.legend).toBe('TYCHO-LEGEND');
        expect(seen.entries).toEqual([
          ['family', 'Family', false],
          ['tangent', 'Tangent', false],
          ['fold', 'Fold', false],
          ['doubling', 'Doubling', false],
          ['tripling', 'Tripling', true],
          ['quadrupling', 'Quadrupling', true],
          ['krein', 'Krein', false],
          ['hyperbolic', 'Hyperbolic', false],
        ]);
        const all = ['Tangent', 'Simple', 'Period-doubling', 'Period-tripling', 'Period-quadrupling', 'Krein', 'Collision'];
        const without = (...gone: string[]) => all.filter((k) => !gone.includes(k));
        expect(seen.marks).toEqual([
          without('Period-tripling', 'Period-quadrupling'),
          without('Period-quadrupling'),
          all,
          without('Period-doubling'),
          without('Period-doubling'),
          without('Period-tripling', 'Period-quadrupling'),
        ]);
        expect(seen.members).toEqual([500, 500, 500, 500, 0, 500]);
        expect(seen.inside).toBe(true);
        expect(seen.moved).toEqual([]);
      });

      it('places a parameter of one value at the middle of its axis, with its ticks spread along the axis', async () => {
        const seen = await run<{ middle: number; spread: number[]; back: number[] }[]>(`
          return [[3, 3], [0, 0], [2, 2 + 1e-15], [-7, -7]].map(([lo, hi]) => {
            const scale = scaleOf(false, lo, hi);
            const ends = [scale.from(0), scale.from(1)];
            return {
              middle: scale.to(lo),
              spread: [scale.to(ends[0]), scale.to(ends[1])],
              back: [0.1, 0.9].map((t) => scale.to(scale.from(t))),
            };
          });`);
        for (const { middle, spread, back } of seen) {
          expect(middle).toBeCloseTo(0.5, 6);
          expect(spread[0]).toBeCloseTo(0, 6);
          expect(spread[1]).toBeCloseTo(1, 6);
          expect(back[0]).toBeCloseTo(0.1, 6);
          expect(back[1]).toBeCloseTo(0.9, 6);
        }
      });

      it('keeps its menus at the width of their longest entry inside its header, also in a narrow column, and moves no other part when another entry is picked', async () => {
        const seen = await run<{ outside: string[][]; moved: string[] }>(`
          const parameters = [...axisParameters(UNITS), ...PARAMETERS.slice(5)];
          const header = document.querySelector('#chart header');
          const outside = [];
          const moved = [];
          for (const width of [320, 420]) {
            document.querySelector('#side').style.width = width + 'px';
            panel.draw(given(20, { parameters }));
            await frames();
            const before = places().filter((p) => !p.startsWith('SELECT'));
            for (const id of ['jacobi', 'stability']) {
              await set(panel.menus.x, id);
              if (places().filter((p) => !p.startsWith('SELECT')).some((p, k) => p !== before[k])) moved.push(width + ' ' + id);
            }
            const edge = header.getBoundingClientRect().right;
            outside.push(
              [...header.querySelectorAll('*')]
                .filter((e) => e.getBoundingClientRect().right > edge + 0.5 || (!e.closest('.mode') && e.scrollWidth > e.clientWidth + 1))
                .map((e) => width + ' ' + e.tagName),
            );
          }
          document.querySelector('#side').style.width = '';
          await set(panel.menus.x, 'jacobi');
          panel.draw(given(20));
          await frames();
          return { outside, moved };`);
        expect(seen).toEqual({ outside: [[], []], moved: [] });
      });

      it('displays the whole ring of the current member at the ends of both axes of a low plot, and not of a member outside a zoomed plot', async () => {
        const seen = await run<{ height: number; dark: Record<string, number>; zoomed: number[]; outside: number }>(`
          const section = document.createElement('section');
          section.style.height = '300px';
          document.querySelector('#side').append(section);
          const low = new ParameterPanel(section, { x: 'jacobi', y: 'period' });
          const dark = {};
          const look = (name) => {
            const [x, y] = [low.hits.px, low.hits.py].map((all) => all[low.hits.members.indexOf(current)]);
            const g = low.canvas.getContext('2d');
            const ratio = low.canvas.width / low.canvas.getBoundingClientRect().width;
            dark[name] = Array.from({ length: 24 }, (_, k) => ((k + 0.5) * Math.PI) / 12).filter((angle) => {
              const at = [x + 8 * Math.cos(angle), y + 8 * Math.sin(angle)].map((v) => Math.floor(v * ratio));
              const [red, , , alpha] = g.getImageData(...at, 1, 1).data;
              return (red * alpha) / 255 < 110;
            }).length;
          };
          let current = 0;
          const members = family(60);
          const show = async (more = {}) => { low.draw({ ...given(60), members, current, ...more }); await frames(); };
          for (current of [0, 59]) { await show(); look('period ' + current); }
          const height = low.plot.bottom - low.plot.top;
          const rings = [];
          const { arc } = CanvasRenderingContext2D.prototype;
          CanvasRenderingContext2D.prototype.arc = function (x, y, radius, ...rest) {
            if (this.canvas === low.canvas) rings.push(radius);
            return arc.call(this, x, y, radius, ...rest);
          };
          low.window.x = [0.3, 0.6];
          await show();
          const zoomed = rings.splice(0);
          low.window.x = [0, 1];
          await show();
          const outside = rings.filter((radius) => radius === 8).length;
          CanvasRenderingContext2D.prototype.arc = arc;
          low.axes.y = 'local';
          const stability = members.stability.map((v) => v + 1);
          for (current of [0, 59]) {
            await show({ parameters: axisParameters(UNITS), members: { ...members, stability }, orbit: orbitOf, massRatio: MU });
            look('local ' + current);
          }
          section.remove();
          return { height, dark, zoomed, outside };`);
        expect(seen.height).toBeLessThan(225);
        expect(seen.dark).toEqual({ 'period 0': 0, 'period 59': 0, 'local 0': 0, 'local 59': 0 });
        expect(seen.zoomed).toEqual([]);
        expect(seen.outside).toBe(1);
      });

      it('writes the numbers of an axis without commas, with a minus sign, and with every power of ten of a logarithmic axis', async () => {
        const seen = await run<{ linear: string[]; log: string[] }>(`
          const section = document.createElement('section');
          section.style.height = '400px';
          document.querySelector('#side').append(section);
          const other = new ParameterPanel(section, { x: 'x', y: 'stability' });
          const texts = [];
          const fill = CanvasRenderingContext2D.prototype.fillText;
          CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) {
            if (this.canvas === other.canvas) texts.push(String(text));
            return fill.call(this, text, ...rest);
          };
          const numbers = async (log, x, stability) => {
            const parameters = axisParameters({ ...UNITS, length: 389703, lengthUnit: 'km' }, ['x', 'stability']).map((p) => (p.id === 'stability' ? { ...p, log } : p));
            texts.length = 0;
            other.draw({ parameters, members: { ...family(5), x, stability }, current: 0 });
            await frames();
            return texts.filter((t) => /^[-−]?[0-9.,e−]+$/.test(t));
          };
          const out = {
            linear: await numbers(true, column(5, (s) => -0.6 + 212 * s), column(5, (s) => 1 + s)),
            log: await numbers(true, column(5, () => 0.8), column(5, (s) => 10 ** (-4.2 + 1000 * s))),
          };
          CanvasRenderingContext2D.prototype.fillText = fill;
          section.remove();
          return out;`);
        expect(seen.linear).toEqual(expect.arrayContaining(['−200000', '0', '200000', '400000']));
        expect(seen.log).toEqual(expect.arrayContaining(['0.0001', '0.001', '0.01', '1', '1000']));
        for (const t of [...seen.linear, ...seen.log]) expect(t).not.toMatch(/[,-]/);
      });

      it('offers the member as an axis, numbered from 1 in the order of the family without a column of its own, with integer ticks', async () => {
        const seen = await run<{ options: string[]; title: string; spacing: number[]; ticks: string[][]; one: number }>(`
          const section = document.createElement('section');
          section.id = 'members';
          section.style.height = '300px';
          document.querySelector('#side').append(section);
          const other = new ParameterPanel(section, { x: 'member', y: 'member' });
          const parameters = axisParameters(UNITS, ['member', 'period']);
          const texts = [];
          const fill = CanvasRenderingContext2D.prototype.fillText;
          CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) {
            if (this.canvas === other.canvas) texts.push(String(text));
            return fill.call(this, text, ...rest);
          };
          const ticks = [];
          other.draw({ parameters, members: family(5), current: 0 });
          await frames();
          ticks.push(texts.splice(0));
          const px = Array.from(other.hits.px);
          other.draw({ parameters, members: family(1), current: 0 });
          await frames();
          ticks.push(texts.splice(0));
          CanvasRenderingContext2D.prototype.fillText = fill;
          const out = {
            options: [...other.menus.x.options].map((o) => o.textContent),
            title: tycho.plainLabel(parameters[0].title),
            spacing: px.slice(1).map((x, k) => x - px[k]),
            ticks: ticks.map((all) => all.filter((t) => /^[-−]?[0-9.,]+$/.test(t))),
            one: other.hits.members.length,
          };
          section.remove();
          return out;`);
        expect(seen.options).toEqual(['member', 'T']);
        expect(seen.title).toBe('Member, n');
        expect(seen.spacing).toHaveLength(4);
        expect(seen.spacing[0]).toBeGreaterThan(0);
        for (const gap of seen.spacing) expect(gap).toBeCloseTo(seen.spacing[0], 3);
        expect(seen.ticks[0].length).toBeGreaterThan(0);
        for (const t of seen.ticks[0]) expect(Number(t)).toBeGreaterThanOrEqual(1);
        for (const t of seen.ticks[0]) expect(Number(t)).toBeLessThanOrEqual(5);
        expect(seen.ticks[1]).toContain('1');
        for (const t of seen.ticks.flat()) expect(t).toMatch(/^[0-9]+$/);
        expect(seen.one).toBe(1);
      });

      it('finds the marks of a family from its two stability indices with the rule that it exports', async () => {
        const seen = await run<{ found: { at: number; type: string; outOfPlane: boolean }[]; marks: string[] }>(`
          const s = Float64Array.from({ length: 80 }, (_, i) => i / 79);
          const found = bifurcations({ inPlane: s.map((v) => 1.6 - 3.2 * v), outOfPlane: s.map((v) => 0.4 + 0.3 * v), jacobi: s.map((v) => 3 - v) });
          panel.draw(given(80, { marks: found }));
          await frames();
          return { found, marks: [...document.querySelectorAll('#chart .mark')].map((m) => m.dataset.tip ?? '') };`);
        expect(seen.found.map((b) => b.type)).toEqual(['tangent', 'quadrupling', 'tripling', 'doubling']);
        expect(seen.found.every((b) => !b.outOfPlane)).toBe(true);
        expect(seen.found[0]!.at).toBeCloseTo(0.1875 * 79, 2);
        expect(seen.marks).toHaveLength(2);
      });

      it('lists the quantities along the orbit when the page gives the orbits, titles them with their units, and disables in the ordinate each entry that does not pair with the abscissa', async () => {
        const seen = await run<{
          names: string[];
          titles: string[];
          days: string[];
          without: string[];
          steps: { axes: string[]; disabled: string[][]; icon: string }[];
        }>(`
          panel.draw(given(20, along()));
          await set(panel.menus.x, 'jacobi');
          await set(panel.menus.y, 'period');
          const state = () => ({
            axes: [panel.axes.x, panel.axes.y],
            disabled: [panel.menus.x, panel.menus.y].map((m) => [...m.options].filter((o) => o.disabled).map((o) => o.value)),
            icon: panel.mode.dataset.mode,
          });
          const steps = [state()];
          for (const [key, id] of [['x', 'phase'], ['y', 'orbit-x'], ['x', 'orbit-y'], ['x', 'jacobi'], ['x', 'local']]) {
            await set(panel.menus[key], id);
            steps.push(state());
          }
          const names = [...panel.menus.x.options].map((o) => o.textContent);
          const ids = ['phase', 'local', 'time', 'orbit-x', 'orbit-vz'];
          const titles = axisParameters(UNITS, ids).map((p) => tycho.plainLabel(p.title));
          const days = axisParameters({ ...UNITS, dimensional: true, time: 2, timeUnit: 'days', length: 3, lengthUnit: 'km' }, ['local', 'time', 'orbit-y']).map((p) => tycho.plainLabel(p.title) + ' ×' + p.factor);
          await set(panel.menus.x, 'jacobi');
          panel.draw(given(20, { parameters: axisParameters(UNITS) }));
          await frames();
          const without = [...panel.menus.x.options].map((o) => o.value);
          panel.draw(given(20));
          await frames();
          return { names, titles, days, without, steps };`);
        const along = ['phase', 'local', 'time', 'orbit-x', 'orbit-y', 'orbit-z', 'orbit-vx', 'orbit-vy', 'orbit-vz'];
        const perOrbit = ['jacobi', 'period', 'stability', 'x', 'y', 'z', 'vx', 'vy', 'vz', 'member'];
        const alongOnly = along.filter((id) => id !== 'local');
        expect(seen.names.slice(-9)).toEqual(['phase', 'local stability', 't', 'x', 'y', 'z', 'ẋ', 'ẏ', 'ż']);
        expect(seen.titles).toEqual([
          'Phase along the orbit, θ [deg]',
          'Local stability (FTLE), ln σₘₐₓ(Φ(t+Δt, t))/Δt [TU⁻¹]',
          'Time along the orbit, t [TU]',
          'Position along the orbit, x [DU]',
          'Velocity along the orbit, ż [DU/TU]',
        ]);
        expect(seen.days).toEqual([
          'Local stability (FTLE), ln σₘₐₓ(Φ(t+Δt, t))/Δt [day⁻¹] ×0.5',
          'Time along the orbit, t [days] ×2',
          'Position along the orbit, y [km] ×3',
        ]);
        expect(seen.without).toEqual(perOrbit);
        expect(seen.steps).toEqual([
          { axes: ['jacobi', 'period'], disabled: [[], alongOnly], icon: 'layers' },
          { axes: ['phase', 'local'], disabled: [[], perOrbit], icon: 'sheet' },
          { axes: ['phase', 'orbit-x'], disabled: [[], perOrbit], icon: 'sheet' },
          { axes: ['orbit-y', 'orbit-x'], disabled: [[], perOrbit], icon: 'sheet' },
          { axes: ['jacobi', 'period'], disabled: [[], alongOnly], icon: 'layers' },
          { axes: ['local', 'orbit-x'], disabled: [[], perOrbit], icon: 'sheet' },
        ]);
      });

      it('disables the local stability against a member parameter when the spatial state is not among the parameters, and keeps it along the orbit', async () => {
        const seen = await run<{ axes: string[]; disabled: string[] }[]>(`
          panel.draw(given(20, along({ parameters: axisParameters(UNITS, ['jacobi', 'period', 'stability', 'x', 'y', 'vx', 'vy', 'member', 'phase', 'time', 'local']) })));
          const steps = [];
          for (const [key, id] of [['x', 'jacobi'], ['y', 'period'], ['x', 'phase'], ['y', 'local'], ['x', 'jacobi']]) {
            await set(panel.menus[key], id);
            steps.push({ axes: [panel.axes.x, panel.axes.y], disabled: [...panel.menus.y.options].filter((o) => o.disabled).map((o) => o.value) });
          }
          panel.draw(given(20));
          await frames();
          return [steps[1], steps[3], steps[4]];`);
        const [along, perOrbit] = [
          ['phase', 'time', 'local'],
          ['jacobi', 'period', 'stability', 'x', 'y', 'vx', 'vy', 'member'],
        ];
        expect(seen).toEqual([
          { axes: ['jacobi', 'period'], disabled: along },
          { axes: ['phase', 'local'], disabled: perOrbit },
          { axes: ['jacobi', 'period'], disabled: along },
        ]);
      });

      it('has neither an envelope along the orbit nor its legend entry on a page that gives no horizons', async () => {
        const seen = await run<{ ids: string[]; alternates: number; envelope: boolean }>(`
          panel.draw(given(20, along({ current: 7 })));
          await set(panel.menus.x, 'phase');
          await set(panel.menus.y, 'local');
          panel.hidden.delete('envelope');
          while (alongCached(orbitOf(7), 'local', 1) === undefined) await new Promise((r) => setTimeout(r, 50));
          panel.draw();
          await frames();
          const { entries } = panel.legend;
          const out = { ids: entries.map((e) => e.id), alternates: entries.filter((e) => e.id !== 'family' && e.alternate).length, envelope: panel.hits.envelope !== null };
          panel.hidden.add('envelope');
          panel.draw(given(20));
          await set(panel.menus.x, 'jacobi');
          await set(panel.menus.y, 'period');
          return out;`);
        expect(seen).toEqual({
          ids: ['family', 'tangent', 'fold', 'doubling', 'tripling', 'quadrupling', 'krein', 'hyperbolic'],
          alternates: 0,
          envelope: false,
        });
      });

      it('computes the phase from 0 to 360 deg over one period, the time, the state, and the local stability along an orbit once, and reads them at the clock', async () => {
        const seen = await run<{ ends: number[]; rising: boolean; off: number; state: boolean; local: number; cached: boolean; at: number[] }>(`
          const o = orbitOf(3);
          const phase = alongOrbit(o, 'phase');
          const time = alongOrbit(o, 'time');
          const period = o.time.at(-1) - o.time[0];
          let off = 0;
          let rising = true;
          for (let k = 0; k < phase.length; k++) {
            off = Math.max(off, Math.abs(phase[k] - (360 * time[k]) / period));
            if (k > 0 && phase[k] < phase[k - 1]) rising = false;
          }
          const vy = alongOrbit(o, 'orbit-vy');
          const state = Array.from(vy).every((v, k) => v === o.states[6 * k + 4]);
          const local = alongOrbit(o, 'local', MU);
          const wanted = tycho.localStability([o.states.slice(0, 6), period, MU], time);
          const localOff = Math.max(...Array.from(local, (v, k) => Math.abs(v - wanted[k])));
          return {
            ends: [phase[0], phase.at(-1), time[0], time.at(-1) - period],
            rising,
            off,
            state,
            local: localOff,
            cached: alongOrbit(o, 'local', MU) === local && alongOrbit(orbitOf(3), 'phase') === phase,
            at: [atClock(time, phase, 0), atClock(time, phase, 0.25), atClock(time, phase, 0.5), atClock(time, time, 0.75) / period],
          };`);
        expect(seen.ends).toEqual([0, 360, 0, 0]);
        expect(seen.rising).toBe(true);
        expect(seen.off).toBeLessThan(1e-9);
        expect(seen.state).toBe(true);
        expect(seen.local).toBe(0);
        expect(seen.cached).toBe(true);
        expect(seen.at[0]).toBe(0);
        expect(seen.at[1]).toBeCloseTo(90, 9);
        expect(seen.at[2]).toBeCloseTo(180, 9);
        expect(seen.at[3]).toBeCloseTo(0.75, 9);
      });

      it('draws the current member and the selected members as curves along the orbit, with a marker at the clock that follows the clock, and moves the clock by a click or a drag to the nearest point of the current member', async () => {
        const drawn = await run<{
          samples: number[];
          marks: number;
          markers: number[][];
          px: number[];
          py: number[];
          left: number;
          top: number;
          T: number;
          time: number[];
        }>(`
          panel.draw(given(20, along({ current: 7, selected: [2, 12] })));
          await set(panel.menus.x, 'phase');
          await set(panel.menus.y, 'local');
          panel.clock = 0;
          while ([2, 7, 12].some((i) => alongCached(orbitOf(i), 'local', 1) === undefined)) await new Promise((r) => setTimeout(r, 50));
          await frames();
          const curve = panel.hits.curve;
          const markers = [];
          for (const q of [0.25, 0.5, 0.75]) {
            panel.clock = q;
            markers.push([...panel.hits.curve.at, atClock(panel.hits.curve.time, panel.hits.curve.px, q), atClock(panel.hits.curve.time, panel.hits.curve.py, q)]);
          }
          const box = panel.canvas.getBoundingClientRect();
          const k = [Math.floor(curve.px.length * 0.3), Math.floor(curve.px.length * 0.6)];
          clocks.length = 0;
          return {
            samples: [panel.hits.curve.px.length, orbitOf(7).time.length],
            marks: panel.marks.children.length,
            markers,
            px: k.map((i) => box.left + panel.hits.curve.px[i]),
            py: k.map((i) => box.top + panel.hits.curve.py[i]),
            left: box.left,
            top: box.top,
            T: panel.hits.curve.time.at(-1),
            time: k.map((i) => panel.hits.curve.time[i]),
          };`);
        expect(drawn.samples[0]).toBe(drawn.samples[1]);
        expect(drawn.marks).toBe(0);
        for (const [x, y, wx, wy] of drawn.markers) {
          expect(x).toBeCloseTo(wx!, 3);
          expect(y).toBeCloseTo(wy!, 3);
        }
        expect(new Set(drawn.markers.map((m) => Math.round(m[0]!))).size).toBe(3);
        await press(drawn.px[0]!, drawn.py[0]!);
        const clicked = await run<number[]>('return [...clocks];');
        expect(clicked.length).toBe(1);
        expect(clicked[0]).toBeCloseTo(drawn.time[0]! / drawn.T, 2);
        if (!phone) {
          await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: drawn.px[0], y: drawn.py[0], button: 'left', clickCount: 1 });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: drawn.px[1], y: drawn.py[1], button: 'left', buttons: 1 });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: drawn.px[1], y: drawn.py[1], button: 'left', clickCount: 1 });
          await run('await frames();');
          const dragged = await run<number[]>('return [...clocks];');
          expect(dragged.at(-1)).toBeCloseTo(drawn.time[1]! / drawn.T, 2);
        }
        const after = await run<{ picked: number; at: number[]; clock: number }>(`
          const at = panel.hits.curve.at;
          const out = { picked: picked.length, at, clock: panel.clock };
          await set(panel.menus.x, 'jacobi');
          panel.clock = 0;
          panel.draw(given(20));
          await frames();
          return out;`);
        expect(after.clock).toBeCloseTo(drawn.time[phone ? 0 : 1]! / drawn.T, 2);
      });

      it('draws the current member along the orbit in the colors of its local stability when the page gives them, and in the color of the text otherwise', async () => {
        const seen = await run<{ plain: number[][]; shaded: number[][]; wanted: number[][] }>(`
          const values = alongOrbit(orbitOf(7), 'local', MU);
          const local = { values, ...tycho.localStabilityColor(tycho.localStabilityRange(values), 'dark') };
          panel.draw(given(20, along({ current: 7 })));
          await set(panel.menus.x, 'phase');
          await set(panel.menus.y, 'orbit-x');
          panel.clock = 0.5;
          await frames();
          const { px, py, at } = panel.hits.curve;
          const far = [...values.keys()].filter((r) => r > 2 && r < values.length - 3 && Math.hypot(px[r] - at[0], py[r] - at[1]) > 12);
          const ends = [far.reduce((a, r) => (values[r] < values[a] ? r : a)), far.reduce((a, r) => (values[r] > values[a] ? r : a))];
          const ratio = devicePixelRatio || 1;
          const g = panel.canvas.getContext('2d');
          const read = () => ends.map((r) => [...g.getImageData(Math.floor(px[r] * ratio), Math.floor(py[r] * ratio), 1, 1).data.slice(0, 3)]);
          const plain = read();
          panel.draw(given(20, along({ current: 7, local })));
          await frames();
          const shaded = read();
          const [lo, hi] = local.range;
          const shade = (v) => local.truncate[0] + ((v - lo) / (hi - lo)) * (local.truncate[1] - local.truncate[0]);
          const wanted = ends.map((r) => tycho.colormapCss('magma', shade(values[r])).match(/\\d+/g).map(Number));
          panel.draw(given(20));
          await set(panel.menus.x, 'jacobi');
          await set(panel.menus.y, 'period');
          return { plain, shaded, wanted };`);
        expect(seen.plain[0]).toEqual(seen.plain[1]);
        expect(seen.wanted[0]).not.toEqual(seen.wanted[1]);
        for (const [k, rgb] of seen.shaded.entries()) for (const [c, v] of rgb.entries()) expect(Math.abs(v - seen.wanted[k]![c]!)).toBeLessThan(24);
      });

      it('marks the panel with a stack of sheets while it plots the members and with one sheet while it plots along the orbit, with no tooltip, at the left of the header and centered on the menus of the axes, and moves no other part when an axis switches between them or the clock moves', async () => {
        const seen = await run<{ moves: string[]; marks: string[][]; spots: number[][]; tips: number; buttons: number }>(`
          panel.draw(given(20, along({ current: 7, selected: [2] })));
          await set(panel.menus.x, 'jacobi');
          await set(panel.menus.y, 'period');
          await frames();
          const mark = () => [panel.mode.dataset.mode, panel.mode.getAttribute('role'), panel.mode.getAttribute('aria-label'), panel.mode.querySelectorAll('path').length];
          const spot = () => {
            const m = panel.mode.getBoundingClientRect();
            const s = panel.menus.x.getBoundingClientRect();
            const header = panel.mode.parentElement;
            const edge = header.getBoundingClientRect().left + parseFloat(getComputedStyle(header).paddingLeft);
            return [Math.round(m.left - edge), Math.round(m.top + m.height / 2 - (s.top + s.height / 2))];
          };
          const before = places();
          const moves = [];
          const marks = [mark()];
          const spots = [spot()];
          for (const [key, id] of [['x', 'phase'], ['y', 'orbit-z'], ['x', 'orbit-x'], ['x', 'stability'], ['x', 'time']]) {
            await set(panel.menus[key], id);
            moves.push(...moved(before).map((p) => id + ': ' + p));
            marks.push(mark());
            spots.push(spot());
          }
          for (const q of [0.1, 0.6, 0.99]) {
            panel.clock = q;
            await frames();
            moves.push(...moved(before).map((p) => 'clock ' + q + ': ' + p));
          }
          await set(panel.menus.x, 'jacobi');
          moves.push(...moved(before).map((p) => 'back: ' + p));
          const tips = panel.mode.parentElement.querySelectorAll('tycho-info').length;
          const buttons = panel.mode.querySelectorAll('button').length;
          panel.draw(given(20));
          await frames();
          return { moves, marks, spots, tips, buttons };`);
        expect(seen.moves).toEqual([]);
        const stack = ['layers', 'img', 'One point per member', 3];
        const sheet = ['sheet', 'img', 'Along the orbit', 1];
        expect(seen.marks).toEqual([stack, sheet, sheet, sheet, stack, sheet]);
        expect(seen.spots).toEqual(seen.marks.map(() => [0, 0]));
        expect(seen.tips).toBe(0);
        expect(seen.buttons).toBe(0);
      });

      it('draws the members along the orbit without computing their local stability within a draw while they change quickly, and draws it once they settle', async () => {
        const seen = await run<{ computed: number; settled: boolean }>(`
          panel.draw(given(500, along({ current: 400 })));
          await set(panel.menus.x, 'phase');
          await set(panel.menus.y, 'local');
          let computed = 0;
          for (let k = 0; k < 20; k++) {
            panel.draw(given(500, along({ current: 200 + k })));
            if (alongCached(orbitOf(200 + k), 'local', 1) !== undefined) computed++;
            await new Promise((r) => setTimeout(r, 10));
          }
          const drawn = () => panel.hits.curve?.time === alongOrbit(orbitOf(219), 'time');
          for (const end = performance.now() + 20000; !drawn() && performance.now() < end; ) await frames();
          const settled = drawn();
          await set(panel.menus.x, 'jacobi');
          panel.draw(given(20));
          await frames();
          return { computed, settled };`);
        expect(seen).toEqual({ computed: 0, settled: true });
      });

      if (!phone)
        it('paints 500 members with one square each and one stroke per shade, and moves the marker of the clock with one stroke per orbit', async () => {
          const seen = await run<Record<'members' | 'clock', Record<'stroke' | 'lineTo' | 'fillRect', number>> & { samples: number }>(`
            const canvas = CanvasRenderingContext2D.prototype;
            const { stroke, lineTo, fillRect } = canvas;
            const calls = (step) => {
              const count = { stroke: 0, lineTo: 0, fillRect: 0 };
              for (const [name, call] of Object.entries({ stroke, lineTo, fillRect }))
                canvas[name] = function (...args) {
                  count[name]++;
                  return call.apply(this, args);
                };
              step();
              Object.assign(canvas, { stroke, lineTo, fillRect });
              return count;
            };
            const data = given(500, { marks: [{ type: 'tangent', at: 120.4 }, { type: 'doubling', at: 200.2 }] });
            panel.draw(data);
            const members = calls(() => panel.draw({ ...data, current: 250 }));
            const shown = [7, 1, 2, 3, 4, 5, 6, 8, 9, 10];
            panel.draw(given(500, along({ current: shown[0], selected: shown.slice(1) })));
            await set(panel.menus.x, 'phase');
            await set(panel.menus.y, 'orbit-x');
            const clock = calls(() => (panel.clock = 0.4));
            await set(panel.menus.x, 'jacobi');
            panel.clock = 0;
            panel.draw(given(20));
            await frames();
            return { members, clock, samples: shown.reduce((sum, i) => sum + alongOrbit(orbitOf(i), 'time').length, 0) };`);
          const grid = 30;
          expect(seen.members.fillRect).toBe(500);
          expect(seen.members.lineTo).toBeLessThan(500 + grid);
          expect(seen.members.stroke).toBeLessThan(129 + grid);
          expect(seen.clock.lineTo).toBeGreaterThanOrEqual(seen.samples);
          expect(seen.clock.lineTo).toBeLessThan(seen.samples + grid);
          expect(seen.clock.stroke).toBeLessThan(10 + grid);
        });

      it('computes the local stability of 10 members one member per task, and draws them once all are computed', async () => {
        const seen = await run<{ cold: number; shown: boolean }>(`
          globalThis.splits = (globalThis.splits ?? 0) + 1;
          const fresh = Array.from({ length: 10 }, (_, k) => 20 + 30 * globalThis.splits + k);
          panel.draw(given(500, along({ current: fresh[9], selected: fresh.slice(0, 9) })));
          await set(panel.menus.x, 'phase');
          await set(panel.menus.y, 'orbit-x');
          await new Promise((r) => setTimeout(r, 150));
          const before = panel.hits.curve;
          panel.menus.y.value = 'local';
          panel.menus.y.dispatchEvent(new Event('change', { bubbles: true }));
          const cold = fresh.filter((i) => alongCached(orbitOf(i), 'local', 1) === undefined).length;
          for (const end = performance.now() + 20000; panel.hits.curve === before && performance.now() < end; ) await frames();
          const shown = panel.hits.curve !== before && fresh.every((i) => alongCached(orbitOf(i), 'local', 1) !== undefined);
          await set(panel.menus.x, 'jacobi');
          panel.draw(given(20));
          await frames();
          return { cold, shown };`);
        expect(seen.cold).toBeGreaterThanOrEqual(9);
        expect(seen.shown).toBe(true);
      });
    });
  }
});
