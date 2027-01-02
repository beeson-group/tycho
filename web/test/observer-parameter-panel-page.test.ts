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
const COLORMAP = 'turbo';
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

      if (width > STACKED)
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
        expect(start.labels).toEqual(['Reset view', 'Zoom to rectangle (right click)']);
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
    });
  }
});
