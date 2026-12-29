import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { COLORS, hexRgb } from '../src/runtime/colors.js';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the readout tests need Google Chrome, which CI provides at /usr/bin/google-chrome');

const SAMPLES = 64;
const VALUES = [-0.000123456, 5.5, -1.23456e-7, 0.5, -123.456, 0, 98765.4, 0.0012, -7, 1e-9];

const VIEWER_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>html, body { margin: 0; height: 100%; background: #000; } tycho-viewer { display: block; width: 100vw; height: 100vh; }</style>
<script src="tycho.js"></script></head><body><tycho-viewer theme="dark"></tycho-viewer>
<script>
const viewer = document.querySelector('tycho-viewer');
const VALUES = ${JSON.stringify(VALUES)};
const scene = {
  format: 'tycho-scene', version: '0.2', title: 'A readout of a channel',
  frames: { a: {} },
  trajectory_sets: { orbit: { frame: 'a', trajectories: 1, offsets: 'o/offsets', positions: 'o/positions',
    channels: { time: { array: 'o/time' }, x: { array: 'o/x', interp: 'hold' } } } },
  clock: { mode: 'fraction', channels: ['time'], frame_count: ${SAMPLES} },
  panels: { main: { frame: 'a', camera: { kind: '2d' }, reference: { sets: { set: 'orbit' }, member: { index: 0 } },
    layers: [{ kind: 'trajectories', sets: { set: 'orbit' }, members: 'all', color: '#ffffff' }] } },
  readouts: [
    { place: 'caption', parts: ['x = ', { channel: 'x', digits: 3 }, ' DU, y = ', { channel: 'x', decimals: 2 }, ' DU'] },
    { place: 'panel', parts: ['x = ', { channel: 'x', digits: 3 }, ' DU, t = ', { channel: 'time' }, ' TU'] },
  ],
  initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
};
const n = ${SAMPLES};
const positions = new Float64Array(3 * n), time = new Float64Array(n), x = new Float64Array(n);
for (let i = 0; i < n; i++) {
  positions[3 * i] = Math.cos((2 * Math.PI * i) / n);
  positions[3 * i + 1] = Math.sin((2 * Math.PI * i) / n);
  time[i] = i / 3;
  x[i] = VALUES[i % VALUES.length];
}
window.ready = (async () => {
  await viewer.loadArrays(scene, { 'o/offsets': Uint32Array.of(0, n), 'o/positions': { data: positions, shape: [n, 3] }, 'o/time': time, 'o/x': x });
  while (!viewer.shadowRoot.querySelector('.preadout b')) await new Promise((r) => requestAnimationFrame(r));
  await document.fonts.ready;
  viewer.pause();
})();
</script></body></html>`;

const GRID_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body { margin: 0; padding: 8px; background: #05070a; color: #e9e6df; font-family: system-ui, sans-serif; }
.card { box-sizing: border-box; max-width: 100%; padding: 10px 14px; border: 1px solid #1f242b; } .after { height: 20px; background: #333; }</style>
<script src="tycho.js"></script></head><body>
<div class="card" style="width: 687px"><tycho-readouts id="wide"></tycho-readouts><div class="after"></div></div>
<div class="card" style="width: 358px"><tycho-readouts id="narrow"></tycho-readouts><div class="after"></div></div>
<div class="card" style="width: 358px"><tycho-readouts id="text" stack></tycho-readouts><div class="after"></div></div>
<div class="card" style="width: 358px; container-type: inline-size"><tycho-readouts id="column" stack></tycho-readouts><div class="after"></div></div>
<script>
const ITEMS = [
  { key: 'closure', label: 'Closure', format: { digits: 2 }, info: 'Distance between the state at the start and the state after one period.' },
  { key: 'stability', label: 'Stability index', format: { digits: 4, exponent: 3 } },
  { key: 'jacobi', label: 'Jacobi constant', format: { decimals: 5, signed: true } },
  { key: 'period', label: 'Period', unit: 'TU', format: { decimals: 4, integers: 3 } },
  { key: 'mu', label: 'Mass ratio', format: { digits: 4 } },
  { key: 'impact', label: 'Impact', chars: 9 },
];
for (const id of ['wide', 'narrow']) document.getElementById(id).items = ITEMS;
const TEXTS = ['text', 'column'].map((id) => document.getElementById(id));
for (const grid of TEXTS)
  grid.items = [{ key: 'source', label: 'Source', chars: 16 }, { key: 'path', label: 'Path', chars: 60 }, ITEMS[3], { key: 'zeros', label: 'Jacobi constant, C', chars: 30 }];
window.setTexts = (keys, value) => { for (const grid of TEXTS) for (const key of keys) grid.set(key, value); };
window.texts = () => TEXTS.flatMap((grid) => [...grid.shadowRoot.querySelectorAll('dl > div')].map((cell) => {
  const b = cell.querySelector('b'), range = document.createRange();
  range.selectNodeContents(b);
  const box = b.getBoundingClientRect(), drawn = range.getBoundingClientRect();
  const right = getComputedStyle(b).overflowX === 'visible' ? Math.max(box.right, drawn.right) : box.right;
  return { grid: grid.id, key: cell.dataset.key, spare: cell.getBoundingClientRect().width - box.width, text: b.textContent, title: b.title, lines: b.getClientRects().length, past: right - grid.getBoundingClientRect().right, whole: drawn.width <= box.width + 0.5 };
}));
window.fill = (values) => {
  for (const id of ['wide', 'narrow']) for (const [k, v] of Object.entries(values)) document.getElementById(id).set(k, v);
};
window.boxes = () => {
  const out = [];
  for (const e of document.querySelectorAll('.card, .after, tycho-readouts')) out.push(e);
  for (const r of document.querySelectorAll('tycho-readouts')) for (const i of r.shadowRoot.querySelectorAll('tycho-info')) out.push(i);
  for (const r of document.querySelectorAll('tycho-readouts')) out.push(...r.shadowRoot.querySelectorAll('dl, dl > div, dt, dd, b'));
  return out.map((e) => { const b = e.getBoundingClientRect(); return [e.tagName, b.left, b.top, b.width, b.height].join(' '); });
};
window.center = (sel) => { const b = sel.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; };
window.icon = (id) => document.getElementById(id).shadowRoot.querySelector('tycho-info');
window.shown = () => { const t = document.getElementById('tycho-tip'); return t && !t.hidden ? t.textContent : null; };
window.tipBox = () => { const b = document.getElementById('tycho-tip').getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: innerWidth, height: innerHeight }; };
window.lines = () => [...document.querySelectorAll('tycho-readouts')].flatMap((r) => [...r.shadowRoot.querySelectorAll('dl > div')].map((cell) => {
  const dt = cell.querySelector('dt').getBoundingClientRect(), b = cell.querySelector('b').getBoundingClientRect();
  return { lines: cell.querySelector('b').getClientRects().length, tall: b.height, overlap: dt.right > b.left + 0.5 && b.right > dt.left && dt.bottom > b.top + 0.5 && b.bottom > dt.top };
}));
</script></body></html>`;

describe.skipIf(chromePath === null)('the readouts of a page', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-readouts-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'viewer.html'), VIEWER_PAGE);
    writeFileSync(join(dir, 'grid.html'), GRID_PAGE);
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  async function open(file: string, width: number, height: number, mobile: boolean): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    await chrome.send('Page.navigate', { url: `file://${join(dir, file)}` });
    await chrome.evaluate(`(async () => {
      for (let t = 0; t < 200 && document.readyState !== 'complete'; t++) await new Promise((r) => setTimeout(r, 25));
      if (window.ready) await window.ready;
      await document.fonts.ready;
    })()`);
  }

  const PARTS = `(() => {
    const v = document.querySelector('tycho-viewer');
    const parts = [...v.shadowRoot.querySelectorAll('.stats, .readout, .readout dl, .readout dl > div, .readout dt, .readout b, .preadout, .panels, footer')];
    return parts.map((e) => { const b = e.getBoundingClientRect(); return [e.className, b.left, b.top, b.width, b.height].join(' '); });
  })()`;
  const frames = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`;

  for (const [size, width, height, mobile] of [
    ['desktop', 1200, 675, false],
    ['phone', 390, 844, true],
  ] as const) {
    it(`keeps the readouts of the viewer in place while the clock is stepped through its frames, at the size of a ${size} (#255)`, async () => {
      await open('viewer.html', width, height, mobile);
      await chrome.evaluate(`(async () => { const v = document.querySelector('tycho-viewer'); v.store.setFrame(0); await ${frames}; })()`);
      const first = await chrome.evaluate<string[]>(PARTS);
      const texts = new Set<string>();
      for (const f of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 29, 30, 31, SAMPLES - 1]) {
        const now = await chrome.evaluate<string[]>(`(async () => {
          const v = document.querySelector('tycho-viewer');
          v.store.setFrame(${f});
          await ${frames};
          return ${PARTS};
        })()`);
        texts.add(await chrome.evaluate<string>(`document.querySelector('tycho-viewer').shadowRoot.querySelector('.preadout b').textContent`));
        expect([f, now]).toEqual([f, first]);
      }
      expect(texts.size).toBeGreaterThan(5);
    }, 120_000);

    it(`keeps the readouts of the viewer in place while the clock is played, at the size of a ${size}`, async () => {
      await open('viewer.html', width, height, mobile);
      const first = await chrome.evaluate<string[]>(PARTS);
      const seen = await chrome.evaluate<string[][]>(`(async () => {
        const v = document.querySelector('tycho-viewer');
        v.play();
        const out = [];
        for (let k = 0; k < 40; k++) { await new Promise((r) => setTimeout(r, 25)); out.push(${PARTS}); }
        v.pause();
        return out;
      })()`);
      for (const now of seen) expect(now).toEqual(first);
    }, 60_000);
  }

  for (const [size, width, height, mobile] of [
    ['desktop', 1200, 800, false],
    ['phone', 390, 844, true],
  ] as const) {
    it(`keeps every cell of a tycho-readouts grid in place, on one line, and apart from its label, at the extremes of the values, at the size of a ${size}`, async () => {
      await open('grid.html', width, height, mobile);
      const first = await chrome.evaluate<string[]>('boxes()');
      for (const values of [
        { closure: 1.6e-14, stability: 1, jacobi: 3.14205, period: 6.2832, mu: 0.012155, impact: 'none' },
        { closure: 9.4e99, stability: 9.999e-300, jacobi: -9.99999, period: 999.9999, mu: 1e-6, impact: 'secondary' },
        { closure: NaN, stability: Infinity, jacobi: -0, period: 0, mu: 0.5, impact: '' },
        { closure: 1e-99, stability: 1234.5, jacobi: 0.00001, period: 12.5, mu: 1.21e-5, impact: 'primary' },
      ]) {
        await chrome.evaluate(`fill(${JSON.stringify(values)})`);
        expect(await chrome.evaluate<string[]>('boxes()')).toEqual(first);
        for (const cell of await chrome.evaluate<{ lines: number; tall: number; overlap: boolean }[]>('lines()')) {
          expect(cell.lines).toBe(1);
          expect(cell.tall).toBeLessThan(24);
          expect(cell.overlap).toBe(false);
        }
      }
    }, 60_000);
  }

  for (const [size, width, height, mobile] of [
    ['desktop', 1200, 800, false],
    ['phone', 390, 844, true],
  ] as const) {
    it(`cuts off a text wider than its cell with an ellipsis inside the grid, shows the whole text in its tooltip, and moves nothing, at the size of a ${size}`, async () => {
      await open('grid.html', width, height, mobile);
      await chrome.evaluate(`setTexts(['zeros'], '0'.repeat(30))`);
      const first = await chrome.evaluate<string[]>('boxes()');
      for (const text of ['Astrodynamics propagator', 'Astrodynamics propagator and Astrodynamics propagator', 'none', '']) {
        await chrome.evaluate(`setTexts(['source', 'path', 'period'], ${JSON.stringify(text)})`);
        expect(await chrome.evaluate<string[]>('boxes()')).toEqual(first);
        for (const cell of await chrome.evaluate<
          { grid: string; key: string; spare: number; text: string; title: string; lines: number; past: number; whole: boolean }[]
        >('texts()')) {
          const shown = cell.key === 'zeros' ? '0'.repeat(30) : text;
          expect([cell.key, cell.text, cell.title, cell.lines]).toEqual([cell.key, shown, shown, 1]);
          expect(cell.past).toBeLessThanOrEqual(0.5);
          if (cell.key === 'zeros') expect(cell.whole, 'a text that fits its reserved width beside a long label is not cut').toBe(true);
          if (cell.key === 'path' && text.length > 30)
            expect(cell.spare, 'a cut text spans its cell, less the gap beside the label in a row').toBeCloseTo(cell.grid === 'column' ? 0 : 12, 0);
        }
      }
      await chrome.evaluate(`setTexts(['period'], 6.2832)`);
      expect(await chrome.evaluate<string[]>('boxes()')).toEqual(first);
      expect(await chrome.evaluate<string[]>(`texts().filter((c) => c.key === 'period').map((c) => c.title)`)).toEqual(['', '']);
      expect(await chrome.evaluate<number>('document.documentElement.scrollWidth - document.documentElement.clientWidth')).toBeLessThanOrEqual(0);
    }, 60_000);
  }

  it('shows nothing in a cell without a value, before its first value and for a value that is not finite, and keeps its place and width', async () => {
    await open('grid.html', 1200, 800, false);
    const values = `[...document.querySelectorAll('tycho-readouts')].flatMap((g) => [...g.shadowRoot.querySelectorAll('dd b')].map((b) => b.textContent))`;
    const first = await chrome.evaluate<string[]>('boxes()');
    const empty = await chrome.evaluate<string[]>(values);
    await chrome.evaluate(`fill({ closure: NaN, stability: Infinity, jacobi: NaN, period: NaN, mu: NaN, impact: '' })`);
    const unknown = await chrome.evaluate<string[]>(values);
    expect(empty.length).toBeGreaterThan(5);
    for (const text of [...empty, ...unknown]) expect(text.trim()).toBe('');
    expect(await chrome.evaluate<string[]>('boxes()')).toEqual(first);
  }, 60_000);

  it('writes only a value set as an error in the color of errors, and keeps the places of the cells', async () => {
    await open('grid.html', 1200, 800, false);
    const color = `(() => { const b = document.getElementById('wide').shadowRoot.querySelector('[data-key="impact"] b'); return getComputedStyle(b).color; })()`;
    await chrome.evaluate(`document.getElementById('wide').set('impact', 'failed')`);
    const [plain, first] = [await chrome.evaluate<string>(color), await chrome.evaluate<string[]>('boxes()')];
    await chrome.evaluate(`document.getElementById('wide').set('impact', 'failed', true)`);
    expect(await chrome.evaluate<string>(color)).toBe(
      `rgb(${hexRgb(COLORS.error)
        .map((c) => Math.round(255 * c))
        .join(', ')})`,
    );
    expect(await chrome.evaluate<string[]>('boxes()')).toEqual(first);
    await chrome.evaluate(`document.getElementById('wide').set('impact', 'none')`);
    expect(await chrome.evaluate<string>(color)).toBe(plain);
  }, 60_000);

  const INFO = 'Distance between the state at the start and the state after one period.';
  const pause = () => chrome.evaluate(frames);
  const hover = async (at: { x: number; y: number }) => {
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
    await pause();
  };
  const tap = async (at: { x: number; y: number }) => {
    await chrome.touchTap(at.x, at.y);
    await pause();
  };
  const key = async (name: string, code: number) => {
    for (const type of ['keyDown', 'keyUp']) await chrome.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code });
    await pause();
  };
  const inside = async () => {
    const b = await chrome.evaluate<{ left: number; top: number; right: number; bottom: number; width: number; height: number }>('tipBox()');
    expect([b.left >= 8, b.top >= 8, b.right <= b.width - 8, b.bottom <= b.height - 8]).toEqual([true, true, true, true]);
  };

  it('opens the tooltip of an info icon by a hover over the icon and by the focus of the keyboard, but not by a hover over its label, and moves nothing', async () => {
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await open('grid.html', 1200, 800, false);
    await chrome.evaluate(`fill({ closure: 1.6e-14, stability: 1, jacobi: 3.14205, period: 6.2832, mu: 0.012155, impact: 'none' })`);
    const before = await chrome.evaluate<string[]>('boxes()');
    await hover({ x: 1000, y: 700 });
    await hover(await chrome.evaluate(`center(document.getElementById('wide').shadowRoot.querySelector('dt span'))`));
    expect(await chrome.evaluate('shown()')).toBeNull();
    await hover(await chrome.evaluate(`center(icon('wide'))`));
    expect(await chrome.evaluate('shown()')).toBe(INFO);
    await inside();
    expect(await chrome.evaluate<string[]>('boxes()')).toEqual(before);
    await hover({ x: 1000, y: 700 });
    expect(await chrome.evaluate('shown()')).toBeNull();
    let focused = '';
    for (let k = 0; k < 10 && focused !== 'About Closure'; k++) {
      await key('Tab', 9);
      focused = await chrome.evaluate<string>(`document.activeElement?.shadowRoot?.activeElement?.shadowRoot?.activeElement?.getAttribute('aria-label') ?? ''`);
    }
    expect(focused).toBe('About Closure');
    expect(await chrome.evaluate('shown()')).toBe(INFO);
    await key('Escape', 27);
    expect(await chrome.evaluate('shown()')).toBeNull();
  }, 60_000);

  it('keeps the tooltip of an info icon that has the focus of the keyboard while the page is scrolled under a mouse at rest, and closes it when the mouse is moved', async () => {
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await open('grid.html', 1200, 300, false);
    await chrome.evaluate(`(() => {
      const space = document.createElement('div');
      space.style.cssText = 'height: 1200px; background: linear-gradient(#222, #444)';
      document.body.prepend(space);
      document.body.append(space.cloneNode());
    })()`);
    await hover({ x: 1000, y: 150 });
    await chrome.evaluate(
      `window.entered = new Promise((r) => document.addEventListener('pointerover', (e) => r(e.target.localName + ' ' + (e.movementX || e.movementY)))); 0`,
    );
    await key('Tab', 9);
    expect(await chrome.evaluate('entered')).toBe('body 0');
    expect(await chrome.evaluate('scrollY')).toBeGreaterThan(900);
    expect(await chrome.evaluate('shown()')).toBe(INFO);
    await hover({ x: 1010, y: 160 });
    expect(await chrome.evaluate('shown()')).toBeNull();
  }, 60_000);

  it('opens the tooltip of an info icon by a tap, closes it by a second tap and by a tap elsewhere, keeps it inside the window, and moves nothing, on a phone', async () => {
    await open('grid.html', 390, 844, true);
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await chrome.evaluate(`fill({ closure: 1.6e-14, stability: 1, jacobi: 3.14205, period: 6.2832, mu: 0.012155, impact: 'none' })`);
    const before = await chrome.evaluate<string[]>('boxes()');
    for (const id of ['wide', 'narrow']) {
      const at = await chrome.evaluate<{ x: number; y: number }>(`center(icon('${id}'))`);
      await tap(at);
      expect(await chrome.evaluate('shown()')).toBe(INFO);
      await inside();
      expect(await chrome.evaluate<string[]>('boxes()')).toEqual(before);
      await tap(at);
      expect(await chrome.evaluate('shown()')).toBeNull();
      await tap(at);
      expect(await chrome.evaluate('shown()')).toBe(INFO);
      await tap({ x: 200, y: 800 });
      expect(await chrome.evaluate('shown()')).toBeNull();
      const edge = await chrome.evaluate<{ x: number; y: number }>(
        `(() => { const b = icon('${id}').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top - 4 }; })()`,
      );
      await tap(edge);
      expect(await chrome.evaluate('shown()')).toBe(INFO);
      await tap({ x: 200, y: 800 });
    }
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  }, 60_000);

  it('closes the tooltip of an info icon when the icon is scrolled out of a scrolling box', async () => {
    await open('grid.html', 390, 844, true);
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await chrome.evaluate(`(() => {
      const box = document.createElement('div');
      box.id = 'scroller';
      box.style.cssText = 'height: 80px; overflow-y: auto';
      const grid = document.createElement('tycho-readouts');
      grid.id = 'scrolled';
      grid.setAttribute('stack', '');
      const below = document.createElement('div');
      below.style.height = '400px';
      box.append(grid, below);
      document.body.prepend(box);
      grid.items = ITEMS;
    })()`);
    await chrome.evaluate(frames);
    await tap(await chrome.evaluate(`center(icon('scrolled'))`));
    expect(await chrome.evaluate('shown()')).toBe(INFO);
    await chrome.evaluate(`document.getElementById('scroller').scrollTop = 8`);
    await pause();
    expect(await chrome.evaluate('shown()')).toBe(INFO);
    await chrome.evaluate(`document.getElementById('scroller').scrollTop = 120`);
    await pause();
    expect(await chrome.evaluate('shown()')).toBeNull();
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  }, 60_000);

  it('places the tooltip of an info icon above the icon when the space below it is too small', async () => {
    await open('grid.html', 390, 160, true);
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await chrome.evaluate(`scrollBy(0, icon('narrow').getBoundingClientRect().top - 130)`);
    await chrome.evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    const at = await chrome.evaluate<{ x: number; y: number }>(`center(icon('narrow'))`);
    expect(at.y).toBeGreaterThan(120);
    await tap(at);
    expect(await chrome.evaluate('shown()')).toBe(INFO);
    const b = await chrome.evaluate<{ top: number; bottom: number }>('tipBox()');
    expect(b.bottom).toBeLessThan(at.y);
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  }, 60_000);
});
