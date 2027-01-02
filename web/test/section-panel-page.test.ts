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
});
