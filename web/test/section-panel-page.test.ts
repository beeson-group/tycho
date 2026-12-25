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
if (chromePath === null && process.env.CI) throw new Error('the section panel test needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
html, body { margin: 0; height: 100%; background: #000; }
tycho-viewer { display: block; width: 100vw; height: 100vh; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark" tools="zoom reset"></tycho-viewer>
<script>
const viewer = document.querySelector('tycho-viewer');
const RANGE = { x: [0, 10], y: [-4, 4] };
const CURVE = { x: [1, 4, 5, 6, 8, 9], upper: [0, 3, Infinity, 3, 2, NaN] };
function make(patch = {}) {
  const { count = 40, bar = [0, 60], input = false, range = RANGE, late = true, split = null, dots = false } = patch;
  const sets = {}, arrays = {};
  const put = (id, x, y, t) => {
    const n = x.length;
    arrays[id + '/offsets'] = Uint32Array.from({ length: n + 1 }, (_, k) => 2 * k);
    arrays[id + '/positions'] = { data: new Float64Array(4 * n), shape: [2 * n, 2] };
    for (const [name, values] of [['x', x], ['v', y], ['t', t]]) arrays[id + '/' + name] = Float64Array.from(values);
    const parameter = (name, label, unit) => ({ array: id + '/' + name, label, unit });
    sets[id] = {
      frame: 'a', trajectories: n, offsets: id + '/offsets', positions: id + '/positions',
      parameters: { x: parameter('x', 'x', 'DU'), v: parameter('v', 'ẋ', 'DU/TU'), t: parameter('t', 'Time, t', 'TU') },
    };
  };
  const list = Array.from({ length: count }, (_, k) => k);
  put('early', list.map((k) => (count === 1 ? -100 : 2 + (k % 8) / 4)), list.map((k) => (Math.floor(k / 8) % 5) / 10), list);
  put('late', [7], [1], [80]);
  put('last', [6], [-1], [0]);
  arrays['curve/x'] = Float64Array.from(CURVE.x);
  arrays['curve/upper'] = Float64Array.from(CURVE.upper);
  arrays['curve/lower'] = Float64Array.from(CURVE.upper, (v) => -v);
  const scene = {
    format: 'tycho-scene', version: '0.6', requires: ['panels.parameters'], frames: { a: {} }, trajectory_sets: sets,
    inputs: { t: { kind: 'parameter', parameter: 't', default: 0 } }, controls: [], clock: { mode: 'fraction', channels: ['@index'], frame_count: 10 },
    panels: {
      section: {
        kind: 'parameters', label: 'Section', x: 'x', y: 'v', ...(range === null ? {} : { range }),
        forbidden_region: { x: 'curve/x', lower: 'curve/lower', upper: 'curve/upper' },
        layers: [
          ...(late ? [{ sets: { set: 'late' }, color: '#808080', line: false }] : []),
          {
            sets: { set: 'early' }, line: false, color: { colormap: 'plasma', parameter: 't', ...(bar === null ? {} : { range: bar }) }, ...(bar === null ? {} : { colorbar: true }),
            ...(input ? { input: 't' } : {}), ...(dots ? { marker: { shape: 'dot' } } : {}),
          },
          { sets: { set: 'last' }, line: false, color: '#00ff00', marker: { shape: 'ring' } },
        ],
      },
    },
    initial: {
      clock: { channel: '@index' },
      panels: { p1: { panel: 'section' }, ...(split === null ? {} : { p2: { panel: 'section' } }) },
      layout: split === null ? { kind: 'panel', id: 'p1' } : { kind: 'split', dir: split, ratio: 0.5, a: { kind: 'panel', id: 'p1' }, b: { kind: 'panel', id: 'p2' } },
    },
  };
  return [scene, arrays];
}
const taps = [];
document.addEventListener('tycho-tap', (ev) => taps.push({ ...ev.detail, bubbles: ev.bubbles, composed: ev.composed }));
const views = [];
document.addEventListener('tycho-view', (ev) => views.push(ev.detail));
const frames = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); };
const q = (selector) => viewer.shadowRoot.querySelector(selector);
const inner = () => viewer.panelDom.get('p1').plot;
function at(x, y) {
  const c = q('canvas.plot').getBoundingClientRect(), { box, window: w } = inner();
  const place = (v, [lo, hi], [a, b]) => ((v - lo) / (hi - lo) - a) / (b - a);
  return { x: c.left + box.left + place(x, RANGE.x, w.x) * (box.right - box.left), y: c.top + box.bottom - place(y, RANGE.y, w.y) * (box.bottom - box.top) };
}
function pixel(x, y) {
  const c = q('canvas.plot'), r = c.getBoundingClientRect(), s = c.width / r.width;
  return [...c.getContext('2d').getImageData(Math.floor((x - r.left) * s), Math.floor((y - r.top) * s), 1, 1).data];
}
const shade = (x, y) => { const p = at(x, y); return pixel(p.x, p.y)[3]; };
const rect = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; };
const fillText = CanvasRenderingContext2D.prototype.fillText;
let written = null;
CanvasRenderingContext2D.prototype.fillText = function (text, x, y, most = Infinity) {
  if (written !== null) {
    const m = this.measureText(text), k = Math.min(1, most / m.width), to = this.getTransform();
    const [p, r] = [[x - k * m.actualBoundingBoxLeft, y - m.actualBoundingBoxAscent], [x + k * m.actualBoundingBoxRight, y + m.actualBoundingBoxDescent]].map((c) => to.transformPoint(new DOMPoint(...c)));
    written.push({ text, left: Math.min(p.x, r.x), right: Math.max(p.x, r.x), top: Math.min(p.y, r.y), bottom: Math.max(p.y, r.y) });
  }
  return most === Infinity ? fillText.call(this, text, x, y) : fillText.call(this, text, x, y, most);
};
function look(pid) {
  const { plot, body } = viewer.panelDom.get(pid), c = plot.canvas.getBoundingClientRect();
  written = [];
  plot.stale = plot.repaint = true;
  plot.draw(1);
  const texts = written;
  written = null;
  const slots = [...viewer.children].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
  const within = (r) => r.left >= c.left && r.right <= c.right && r.top >= c.top && r.bottom <= c.bottom;
  const over = (t, r) => c.left + t.left < r.right && r.left < c.left + t.right && c.top + t.top < r.bottom && r.top < c.top + t.bottom;
  return {
    box: plot.box,
    foot: body.clientHeight - plot.box.bottom,
    slots: slots.filter(within).length,
    texts: texts.map((t) => t.text),
    written: texts,
    covered: texts.filter((t) => slots.some((r) => over(t, r))).map((t) => t.text),
    picture: plot.canvas.toDataURL(),
  };
}
function fill(...names) {
  viewer.replaceChildren(...names.map((name) => {
    const e = document.createElement(name === 'action' ? 'button' : 'span');
    e.slot = name;
    e.textContent = name === 'action' ? 'Propagate' : '';
    return e;
  }));
}
const say = async (text) => { viewer.querySelector('[slot=status]').textContent = text; await frames(4); };
const load = async (patch, options) => { await viewer.loadArrays(...make(patch), options); await frames(); };
const ready = (async () => {
  localStorage.clear();
  await load(JSON.parse(decodeURIComponent(location.hash.slice(1)) || '{}'));
  await document.fonts.ready;
  await frames();
  window.audit = ${AUDIT};
})();
</script></body></html>`;

const SIZES = [
  { size: 'desktop', width: 1200, height: 675, mobile: false },
  { size: 'phone', width: 390, height: 844, mobile: true },
] as const;

interface Point {
  x: number;
  y: number;
}
interface Look {
  box: Record<string, number>;
  foot: number;
  slots: number;
  texts: string[];
  written: { text: string; left: number; right: number; top: number; bottom: number }[];
  covered: string[];
  picture: string;
}
type Hit = { set: string; member: number } | null;
type Tap = { panel: string; x: number; y: number; hit: Hit; bubbles: boolean; composed: boolean };

describe.skipIf(chromePath === null)('a parameter panel of the crossings of a section on a page', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-section-'));
    await build({
      stdin: { contents: `export * from './index';`, resolveDir: join(root, 'web/src'), loader: 'ts' },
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

  async function open(s: { width: number; height: number; mobile: boolean }, patch = '{}', first = ''): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: s.mobile, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: 'about:blank' });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}${first}` });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      while (typeof ready === 'undefined') {
        if (Date.now() - t0 > 30000) throw new Error('the page did not load');
        await new Promise((r) => setTimeout(r, 20));
      }
      await ready;
      await load(${patch});
    })()`);
  }

  const settle = () => chrome.evaluate(`frames(3)`);
  const at = (x: number, y: number) => chrome.evaluate<Point>(`at(${x}, ${y})`);
  const taps = () => chrome.evaluate<Tap[]>(`taps`);
  const mouse = (type: string, p: Point, buttons = 0, button = 'left', pointerType = 'mouse') =>
    chrome.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button, buttons, clickCount: 1, pointerType });
  const touch = (type: string, points: Point[]) =>
    chrome.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, id) => ({ x: p.x, y: p.y, id })) });
  const key = (name: string, shiftKey = false) =>
    chrome.evaluate(
      `q('canvas.plot').dispatchEvent(new KeyboardEvent('keydown', { key: '${name}', shiftKey: ${shiftKey}, bubbles: true, composed: true, cancelable: true })); frames(2)`,
    );
  const press = async (p: Point, how: 'mouse' | 'touch' | 'pen', wobble = 0) => {
    if (how === 'touch') {
      await touch('touchStart', [p]);
      if (wobble > 0) await touch('touchMove', [{ x: p.x + wobble, y: p.y }]);
      await touch('touchEnd', []);
    } else {
      await mouse('mousePressed', p, 1, 'left', how);
      if (wobble > 0) await mouse('mouseMoved', { x: p.x + wobble, y: p.y }, 1, 'left', how);
      await mouse('mouseReleased', { x: p.x + wobble, y: p.y }, 0, 'left', how);
    }
    await settle();
  };
  const near = (x: number, y: number, digits = 1, hit: Hit = null): Tap => ({
    panel: 'p1',
    hit,
    x: expect.closeTo(x, digits),
    y: expect.closeTo(y, digits),
    bubbles: true,
    composed: true,
  });

  for (const s of SIZES) {
    describe(`at the size of a ${s.size}`, () => {
      for (const how of s.mobile ? (['touch', 'pen'] as const) : (['mouse', 'pen'] as const)) {
        it(`tells the page the values at a place tapped with ${how}, also beside a member of a layer without an input, and after a zoom`, async () => {
          await open(s);
          await press(await at(7.5, -2), how);
          await press(await at(6, -1), how, 2);
          expect(await taps()).toEqual([near(7.5, -2), near(6, -1, 0, { set: 'last', member: 0 })]);
          await chrome.evaluate(`inner().show({ x: [0.6, 0.8], y: [0.1, 0.3] }); frames()`);
          await press(await at(7, -2.5), how);
          const last = (await taps())[2]!;
          expect(last.x).toBeCloseTo(7, 1);
          expect(last.y).toBeCloseTo(-2.5, 1);
        });
      }

      it('names the nearest member at a tap, up to 4 px away with a mouse and 8 px with a finger, and none farther away', async () => {
        await open(s);
        const reach = s.mobile ? 8 : 4;
        const p = await at(2 + 3 / 4, 0.4);
        for (const far of [reach - 2, reach + 2]) await press({ x: p.x, y: p.y - far }, s.mobile ? 'touch' : 'mouse');
        const [hit, empty] = await taps();
        expect(hit!.hit).toEqual({ set: 'early', member: 35 });
        expect(empty!.hit).toBeNull();
      });

      it.skipIf(s.mobile)(
        'names the member at the place of a resting mouse after the members are replaced, also after a pan, and none after the mouse has left',
        async () => {
          await open(s);
          const named = async () => (await chrome.evaluate<Look>(`look('p1')`)).written.map((t) => t.text).filter((t) => t.includes(' DU'));
          const rest = await at(2.75, 0.2);
          await mouse('mouseMoved', rest);
          await settle();
          const before = await named();
          expect(before).toEqual(['x 2.75 DU', 'ẋ 0.2 DU/TU']);
          await chrome.evaluate(`load({ late: false }, { keepView: true })`);
          expect(await named()).toEqual(before);
          await chrome.evaluate(`load({ count: 8 }, { keepView: true })`);
          expect(await named()).toEqual([]);
          await chrome.evaluate(`load({}, { keepView: true })`);
          expect(await named()).toEqual(before);
          await chrome.evaluate(`viewer.setPanelView('p1', { x0: 1, x1: 6, y0: -1, y1: 2 }); frames()`);
          const [from, away] = [await at(2.75, 0.2), await at(3.5, 0.5)];
          await mouse('mouseMoved', from);
          await mouse('mousePressed', from, 1);
          await mouse('mouseMoved', { x: (from.x + away.x) / 2, y: (from.y + away.y) / 2 }, 1);
          await mouse('mouseMoved', away, 1);
          await settle();
          await chrome.evaluate(`load({ late: false }, { keepView: true })`);
          expect(await named()).toEqual(before);
          await mouse('mouseReleased', away);
          await mouse('mouseMoved', { x: 2, y: 2 });
          await settle();
          expect(await named()).toEqual([]);
        },
      );

      it('writes the title of the vertical axis upward along the axis, left of its numbers', async () => {
        await open(s);
        const { box, written } = await chrome.evaluate<Look>(`look('p1')`);
        const title = written.find((t) => t.text === 'ẋ [DU/TU]')!;
        const numbers = written.filter((t) => /^−?\d/.test(t.text) && t.right < box.left!);
        expect(numbers.length).toBeGreaterThan(2);
        expect(title.bottom - title.top).toBeGreaterThan(2 * (title.right - title.left));
        expect((title.top + title.bottom) / 2).toBeCloseTo((box.top! + box.bottom!) / 2, -0.5);
        expect(title.left).toBeGreaterThanOrEqual(0);
        expect(title.right).toBeLessThan(Math.min(...numbers.map((n) => n.left)));
      });

      it('draws the dots smaller in the whole plot than in a view zoomed in 4 times', async () => {
        await open(s, `{ dots: true }`);
        const width = async () => {
          const p = await at(2 + 3 / 4, 0.4);
          return chrome.evaluate<number>(
            `(() => { let n = 0; for (let d = -4; d <= 4; d++) { const [r, g, , a] = pixel(${p.x} + d, ${p.y}); if (r > g + 60) n += a / 255; } return n; })()`,
          );
        };
        const whole = await width();
        await chrome.evaluate(`viewer.setPanelView('p1', { x0: 2, x1: 4.5, y0: -0.5, y1: 1.5 }); frames()`);
        expect(whole).toBeLessThan(2.5);
        expect(await width()).toBeGreaterThan(whole + 0.5);
      });

      it('shows the values of a view that is set, and refuses one that is not a box', async () => {
        await open(s);
        await chrome.evaluate(`viewer.setPanelView('p1', { x0: 2, x1: 4, y0: -1, y1: 3 }); frames()`);
        const { x0, x1, y0, y1 } = await chrome.evaluate<Record<string, number>>(`viewer.panelView('p1')`);
        expect([x0, x1, y0, y1]).toEqual([2, 4, -1, 3].map((v) => expect.closeTo(v, 9)));
        expect(
          await chrome.evaluate<string>(
            `(() => { try { viewer.setPanelView('p1', { x0: 4, x1: 2, y0: -1, y1: 3 }); return ''; } catch (e) { return e.name; } })()`,
          ),
        ).toBe('RangeError');
      });

      it('keeps a view that is set within the ends of the axes', async () => {
        await open(s);
        const view = async (box: string) => {
          await chrome.evaluate(`viewer.setPanelView('p1', ${box}); frames()`);
          return chrome.evaluate<Record<string, number>>(`viewer.panelView('p1')`);
        };
        const cut = await view('{ x0: -5, x1: 4, y0: -1, y1: 30 }');
        expect([cut.x0, cut.x1, cut.y0, cut.y1]).toEqual([0, 4, -1, 4].map((v) => expect.closeTo(v, 9)));
        const beyond = await view('{ x0: 12, x1: 14, y0: -9, y1: -6 }');
        expect(beyond.x0).toBeLessThan(beyond.x1!);
        expect(beyond.x1).toBeCloseTo(10, 9);
        expect(beyond.y0).toBeCloseTo(-4, 9);
        expect(beyond.y0).toBeLessThan(beyond.y1!);
      });

      it('does not take a pan, a pinch, the right button, a box of the zoom tool, or a press outside the axes for a tap', async () => {
        await open(s);
        const [from, to] = [await at(3, -2), await at(7, -3)];
        if (s.mobile) {
          await touch('touchStart', [from]);
          await touch('touchMove', [to]);
          await touch('touchMove', [from]);
          await touch('touchEnd', []);
          await touch('touchStart', [from]);
          await touch('touchStart', [from, to]);
          await touch('touchEnd', [from]);
          await touch('touchEnd', []);
        } else {
          await mouse('mousePressed', from, 1);
          await mouse('mouseMoved', to, 1);
          await mouse('mouseMoved', from, 1);
          await mouse('mouseReleased', from);
          await mouse('mousePressed', from, 2, 'right');
          await mouse('mouseReleased', from, 0, 'right');
        }
        const how = s.mobile ? 'touch' : 'mouse';
        const corner = await chrome.evaluate<Point>(
          `(() => { const r = q('canvas.plot').getBoundingClientRect(), b = inner().box; return { x: r.left + b.right - 20, y: r.top + b.bottom + 12 }; })()`,
        );
        await press(corner, how);
        await chrome.evaluate(`viewer.toolStrip.button('zoom').click(); frames()`);
        await press(from, how);
        await chrome.evaluate(`viewer.toolStrip.button('zoom').click(); frames()`);
        await press(from, how, 60);
        expect(await taps()).toEqual([]);
      });

      it('selects the member beside a press, without a tap, in a layer with an input', async () => {
        await open(s, '{ input: true }');
        await press(await at(2, 0), s.mobile ? 'touch' : 'mouse');
        expect(await taps()).toEqual([]);
        await press(await at(7.5, -3), s.mobile ? 'touch' : 'mouse');
        expect(await taps()).toEqual([near(7.5, -3)]);
      });

      it('keeps a zoomed view on two quick taps, and resets it on a double click only in a panel with a layer that has an input', async () => {
        const quick = async (p: Point) => {
          for (const clickCount of [1, 2]) {
            const place = { x: p.x + 2 * (clickCount - 1), y: p.y };
            for (const [type, buttons] of [
              ['mousePressed', 1],
              ['mouseReleased', 0],
            ] as const)
              await chrome.send('Input.dispatchMouseEvent', { type, ...place, button: 'left', buttons, clickCount });
          }
          await settle();
        };
        const zoom = () =>
          chrome.evaluate<number>(
            `(async () => { window.doubles = 0; q('.pbody').addEventListener('dblclick', () => doubles++); inner().show({ x: [0.6, 0.8], y: [0.1, 0.3] }); await frames(); return views.length; })()`,
          );
        const view = () => chrome.evaluate<number[]>(`[...inner().window.x, ...inner().window.y]`);
        await open(s);
        const told = await zoom();
        await quick(await at(7, -2.5));
        expect(await chrome.evaluate<number>(`doubles`)).toBe(1);
        expect(await taps()).toHaveLength(2);
        expect(await view()).toEqual([0.6, 0.8, 0.1, 0.3]);
        expect(await chrome.evaluate<number>(`views.length`)).toBe(told);
        if (s.mobile) {
          const p = await at(7, -2.5);
          for (const x of [p.x, p.x + 6]) {
            await touch('touchStart', [{ x, y: p.y }]);
            await touch('touchEnd', []);
          }
          await settle();
          expect(await taps()).toHaveLength(4);
          expect(await view()).toEqual([0.6, 0.8, 0.1, 0.3]);
        }
        await key('0');
        expect(await view()).toEqual([0, 1, 0, 1]);
        await zoom();
        await chrome.evaluate(`q('.pheader [aria-label="Reset view"]').click(); frames()`);
        expect(await view()).toEqual([0, 1, 0, 1]);
        await open(s, '{ input: true }');
        await zoom();
        await quick(await at(7, -2.5));
        expect(await chrome.evaluate<number>(`doubles`)).toBe(1);
        expect(await view()).toEqual([0, 1, 0, 1]);
      });

      it('taps at a cursor that is moved with the arrow keys', async () => {
        await open(s);
        await chrome.evaluate(`q('canvas.plot').focus()`);
        await key('Enter');
        expect(await taps()).toEqual([]);
        await key('ArrowRight');
        await key('ArrowUp', true);
        await key('Enter');
        const box = await chrome.evaluate<{ w: number; h: number }>(
          `(() => { const b = inner().box; return { w: b.right - b.left, h: b.bottom - b.top }; })()`,
        );
        const [tap] = await taps();
        expect(tap!.x).toBeCloseTo(5 + 100 / box.w, 6);
        expect(tap!.y).toBeCloseTo(8 / box.h, 6);
        const label = () => chrome.evaluate<string>(`q('canvas.plot').getAttribute('aria-label')`);
        const width = (text: string) => /Cursor: (.*)\.$/.exec(text)![1]!.length;
        const shown = width(await label());
        expect(await label()).toMatch(/Cursor: x \u20075\.\d{3} DU, ẋ \u20070\.\d{4} DU\/TU\.$/);
        for (let k = 0; k < 4; k++) await key('ArrowDown');
        expect(await label()).toMatch(/ẋ ‒0\.\d{4} DU\/TU\.$/);
        expect(width(await label())).toBe(shown);
        await press(await at(8, 3), s.mobile ? 'touch' : 'mouse');
        expect(await label()).not.toContain('Cursor');
      });

      it('shades the values that cannot be reached, also after a zoom', async () => {
        await open(s);
        const reach = (x: number, y: number) => chrome.evaluate<boolean>(`shade(${x}, ${y}) < 20`);
        const free: [number, number][] = [
          [3.53, 1.45],
          [3.53, -1.45],
          [4.53, 3.65],
          [5.53, -3.65],
          [7.53, 1.55],
        ];
        const shaded: [number, number][] = [
          [3.53, 3.45],
          [3.53, -3.45],
          [0.53, 0.45],
          [7.53, 3.45],
          [8.53, 0.45],
          [9.53, 0.45],
        ];
        for (const [x, y] of free) expect([x, y, await reach(x, y)]).toEqual([x, y, true]);
        for (const [x, y] of shaded) expect([x, y, await reach(x, y)]).toEqual([x, y, false]);
        await chrome.evaluate(`inner().show({ x: [0.25, 0.3], y: [0.65, 0.7] }); frames()`);
        expect(await reach(2.76, 1.543)).toBe(true);
        expect(await reach(2.76, 1.569)).toBe(true);
        expect(await reach(2.57, 1.563)).toBe(true);
        expect(await reach(2.54, 1.557)).toBe(false);
      });

      it('marks a member with a ring and without lines', async () => {
        await open(s);
        const p = await at(6, -1);
        const green = (dx: number, dy: number) =>
          chrome.evaluate<number>(`[-1, 0, 1].reduce((sum, d) => {
            const [r, g, , a] = pixel(${p.x + dx} + ${dx === 0 ? 0 : 1} * d, ${p.y + dy} + ${dx === 0 ? 1 : 0} * d);
            return sum + ((g - r) * a) / 255 ** 2;
          }, 0)`);
        for (const [dx, dy] of [
          [-4, 0],
          [4, 0],
          [0, -4],
        ] as const)
          expect(await green(dx, dy), `the ring at ${dx}, ${dy}`).toBeGreaterThan(1);
        for (const [dx, dy] of [
          [0, 0],
          [-8, 0],
          [0, 8],
        ] as const)
          expect(await green(dx, dy), `beside the ring at ${dx}, ${dy}`).toBeLessThan(0.05);
      });

      it('keeps the range of the scene when members are added, and returns to it with Reset views', async () => {
        await open(s);
        const view = () =>
          chrome.evaluate<number[]>(`(() => { const d = inner().data, w = inner().window; return [d.x.lo, d.x.hi, d.y.lo, d.y.hi, ...w.x, ...w.y]; })()`);
        const whole = [0, 10, -4, 4, 0, 1, 0, 1];
        expect(await view()).toEqual(whole);
        const before = await at(7, 1);
        await chrome.evaluate(`load({ count: 240 }, { keepView: true })`);
        expect(await view()).toEqual(whole);
        expect(await at(7, 1)).toEqual(before);
        await chrome.evaluate(`inner().show({ x: [0.6, 0.8], y: [0.1, 0.3] }); load({ count: 440 }, { keepView: true })`);
        expect((await view()).slice(4)).toEqual([0.6, 0.8, 0.1, 0.3]);
        await chrome.evaluate(`viewer.toolStrip.button('reset').click(); frames()`);
        expect(await view()).toEqual(whole);
      });

      it('tells the page the values at the edges of the plot after a zoom and a pan, as the event and as the view of the panel', async () => {
        await open(s);
        type View = { x0: number; x1: number; y0: number; y1: number; left: number; top: number; width: number; height: number };
        const last = () => chrome.evaluate<{ panel: string; view: View }>(`views[views.length - 1]`);
        const read = () => chrome.evaluate<View>(`viewer.panelView('p1')`);
        expect(await last()).toEqual({ panel: 'p1', view: await read() });
        expect(await read()).toMatchObject({ x0: 0, x1: 10, y0: -4, y1: 4 });
        const from = await at(7, -2);
        await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: from.x, y: from.y, deltaX: 0, deltaY: -400 });
        await settle();
        const zoomed = await read();
        expect(await last()).toEqual({ panel: 'p1', view: zoomed });
        expect(zoomed.x1 - zoomed.x0).toBeCloseTo(10 * Math.exp(-0.8), 6);
        const to = { x: from.x + 30, y: from.y + 20 };
        if (s.mobile) {
          await touch('touchStart', [from]);
          await touch('touchMove', [to]);
          await touch('touchEnd', []);
        } else {
          await mouse('mousePressed', from, 1);
          await mouse('mouseMoved', to, 1);
          await mouse('mouseReleased', to);
        }
        await settle();
        const panned = await read();
        expect(await last()).toEqual({ panel: 'p1', view: panned });
        expect(panned.x0).toBeCloseTo(zoomed.x0 - (30 * (zoomed.x1 - zoomed.x0)) / zoomed.width, 6);
        expect(panned.y0).toBeCloseTo(zoomed.y0 + (20 * (zoomed.y1 - zoomed.y0)) / zoomed.height, 6);
        const corner = await at(panned.x0, panned.y1);
        expect([corner.x, corner.y]).toEqual([expect.closeTo(panned.left, 4), expect.closeTo(panned.top, 4)]);
        const count = await chrome.evaluate<number>(`views.length`);
        await chrome.evaluate(`viewer.invalidate(); frames()`);
        expect(await chrome.evaluate<number>(`views.length`)).toBe(count);
      });

      it('has one colorbar beside the plot, with the points outside its range in a gray color', async () => {
        await open(s);
        const shown = await chrome.evaluate<{ bars: string[]; right: number; left: number; gray: number[] }>(`(() => {
          const c = q('canvas.plot').getBoundingClientRect(), p = at(7, 1);
          return {
            bars: [...viewer.shadowRoot.querySelectorAll('.cbar')].map((b) => [...b.querySelectorAll('.cbar-t, .cbar-n span')].map((e) => e.textContent).join(' ')),
            right: c.left + inner().box.right, left: q('.cbar-b').getBoundingClientRect().left, gray: pixel(p.x, p.y),
          };
        })()`);
        expect(shown.bars).toEqual(['Time, t [TU] 60.00 0.00']);
        expect(shown.right).toBeLessThan(shown.left);
        expect(shown.gray).toEqual([128, 128, 128, 255]);
        await chrome.evaluate(`load({ bar: [0, 259200] }, { keepView: true })`);
        await settle();
        const long = await chrome.evaluate<{ text: string; cut: boolean; left: number; plot: { left: number; right: number } }>(`(() => {
          const c = q('canvas.plot').getBoundingClientRect(), n = q('.cbar-n'), box = inner().box;
          return { text: n.firstChild.textContent, cut: n.scrollWidth > n.clientWidth, left: n.getBoundingClientRect().left, plot: { left: c.left + box.left, right: c.left + box.right } };
        })()`);
        expect([long.text, long.cut]).toEqual(['259200.00', false]);
        expect(long.plot.right).toBeLessThan(long.left);
        expect(long.plot.right - long.plot.left).toBeGreaterThan(0.4 * s.width);
        await chrome.evaluate(`load({ bar: null }, { keepView: true })`);
        expect(
          await chrome.evaluate<[number, number, number]>(`[viewer.shadowRoot.querySelectorAll('.cbar').length, inner().box.right, q('.pbody').clientWidth]`),
        ).toEqual([0, s.width - 16, s.width]);
      });

      it('does not display a member outside the range, with which the colorbar is in its place before the first crossing', async () => {
        await open(s, '{ count: 1, late: false }');
        const places = () => chrome.evaluate<number[][]>(`[[...Object.values(inner().box)], rect(q('.cbar-g')), rect(q('.cbar-t'))]`);
        const before = await places();
        expect(await chrome.evaluate<string>(`q('.perror').textContent`)).toBe('');
        expect(await chrome.evaluate<number>(`inner().hits.length`)).toBe(2);
        const painted = () =>
          chrome.evaluate<number>(`(() => {
            const c = q('canvas.plot'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
            let n = 0;
            for (let i = 0; i < d.length; i += 4) if (d[i + 3] === 255 && d[i] > d[i + 1] + 60) n++;
            return n;
          })()`);
        expect(await painted()).toBe(0);
        await chrome.evaluate(`load({ count: 40, late: false }, { keepView: true })`);
        expect(await painted()).toBeGreaterThan(50);
        expect(await places()).toEqual(before);
      });

      it('does not move any part when the numbers of the colorbar change, when members are added, on a tap, or with the cursor', async () => {
        await open(s);
        const places = () => chrome.evaluate<number[][]>(`[[...Object.values(inner().box)], rect(q('.cbar-g')), rect(q('.cbar-t'))]`);
        const found: string[] = [];
        const before = await places();
        const acts: [string, () => Promise<unknown>][] = [
          ['another range of the colors', () => chrome.evaluate(`load({ bar: [0.125, 7.25] }, { keepView: true })`)],
          ['a range up to 1000', () => chrome.evaluate(`load({ bar: [0, 1000] }, { keepView: true })`)],
          ['a range of a time in seconds', () => chrome.evaluate(`load({ bar: [-86400, 259200] }, { keepView: true })`)],
          ['more members', () => chrome.evaluate(`load({ count: 240 }, { keepView: true })`)],
          ['no late members', () => chrome.evaluate(`load({ late: false }, { keepView: true })`)],
          ['a tap', async () => press(await at(8, 3), s.mobile ? 'touch' : 'mouse')],
          [
            'the cursor',
            async () => {
              await key('ArrowLeft');
              await key('ArrowLeft');
            },
          ],
        ];
        for (const [name, act] of acts) {
          await chrome.evaluate(`audit.snap()`);
          await act();
          await settle();
          const moved = await chrome.evaluate<{ element: string }[]>(`audit.diff()`);
          for (const m of moved) if (!/cbar-n/.test(m.element)) found.push(`${name}: ${JSON.stringify(m)}`);
          expect(await places(), name).toEqual(before);
        }
        expect(found).toEqual([]);
      });
    });
  }

  for (const s of [
    { width: 390, height: 844, mobile: true },
    { width: 844, height: 390, mobile: true },
  ])
    for (const split of s.width < 400 ? ['col'] : ['col', 'row'])
      it(`ends above the status and the action, which cover no number or label of its axes, in a ${split === 'col' ? 'column' : 'row'} of two panels at ${s.width} by ${s.height} px`, async () => {
        const patch = JSON.stringify({ split });
        await open(s, patch, `#${encodeURIComponent(patch)}`);
        await chrome.evaluate(`viewer.setAttribute('minimal', ''); frames(4)`);
        const look = () => chrome.evaluate<Record<'p1' | 'p2', Look>>(`({ p1: look('p1'), p2: look('p2') })`);
        const bare = await look();
        for (const l of Object.values(bare)) expect(l).toMatchObject({ foot: 40, slots: 0, texts: expect.arrayContaining(['x [DU]']), covered: [] });
        for (const names of [['status', 'action'], ['status']]) {
          await chrome.evaluate(`fill(...${JSON.stringify(names)}); frames(4)`);
          const quiet = await look();
          for (const text of ['Done', 'Converged after 12 iterations, with 1234 crossings of the section', '']) {
            await chrome.evaluate(`say('${text}')`);
            const said = await look();
            const host = said.p2.slots > 0 ? 'p2' : 'p1';
            const other = host === 'p2' ? 'p1' : 'p2';
            if (split === 'col') expect(host === 'p2' || text === '').toBe(true);
            if (text !== '') expect(said[host].slots).toBe(names.length);
            for (const pid of ['p1', 'p2'] as const) {
              expect(said[pid].covered, `${names.join(' and ')}: ${text}`).toEqual([]);
              expect(said[pid].texts).toContain('x [DU]');
              expect(said[pid].box, `${names.join(' and ')}: ${text}`).toEqual(quiet[pid].box);
              expect(said[pid].picture === quiet[pid].picture).toBe(true);
            }
            if (text !== '') expect(said[other].foot).toBe(40);
          }
        }
        await chrome.evaluate(`fill(); frames(4)`);
        const after = await look();
        for (const pid of ['p1', 'p2'] as const) expect(after[pid].picture === bare[pid].picture).toBe(true);
      });

  it('writes twenty thousand points into one picture when they are loaded and when the view is moved, inside the axes and below the ring, and a few as rectangles', async () => {
    await open(SIZES[0]);
    const rects = (act: string) =>
      chrome.evaluate<number>(`(async () => {
        const { fillRect } = CanvasRenderingContext2D.prototype;
        let calls = 0;
        CanvasRenderingContext2D.prototype.fillRect = function (...a) { calls++; fillRect.apply(this, a); };
        await ${act};
        CanvasRenderingContext2D.prototype.fillRect = fillRect;
        return calls;
      })()`);
    expect(await rects('load({ count: 400, bar: [0, 400] })')).toBeGreaterThanOrEqual(400);
    const color = async (x: number, y: number) => {
      const p = await at(x, y);
      return chrome.evaluate<number[]>(`pixel(${p.x}, ${p.y})`);
    };
    const few = await color(2, 0.4);
    expect(await rects('load({ count: 20000, bar: [0, 20000] })')).toBeLessThan(10);
    const many = await color(2, 0.4);
    for (let c = 0; c < 4; c++) expect(Math.abs(many[c]! - few[c]!)).toBeLessThan(8);
    expect(await rects('(inner().show({ x: [0.2, 0.9], y: [0, 1] }), frames())')).toBeLessThan(10);
    const edge = await at(2, 0.4);
    expect(await chrome.evaluate<number[]>(`[pixel(${edge.x - 3}, ${edge.y})[3], pixel(${edge.x + 1}, ${edge.y})[3]]`)).toEqual([0, 255]);
  });
});
