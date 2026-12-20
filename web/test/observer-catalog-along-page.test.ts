import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const built = join(root, 'observer/_build');
const chromePath = findChrome();
const fullObserver = existsSync(join(built, 'catalog/index.html'));
const buildable = fullObserver || (existsSync(join(root, 'web/dist/tycho.js')) && spawnSync('uv', ['--version']).status === 0);

const PREFIX = '/tycho/';
const TYPES: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json' };
const SIZES = [
  { name: 'a desktop', width: 1280, height: 800, phone: false },
  { name: 'a phone', width: 390, height: 844, phone: true },
];

const HOOKS = `if (window.name !== 'kept') sessionStorage.clear();
window.__errors = [];
addEventListener('error', (e) => __errors.push(String(e.message ?? e.target?.src ?? e.target?.href)), true);
addEventListener('unhandledrejection', (e) => __errors.push(String(e.reason?.message ?? e.reason)));
for (const kind of ['error', 'warn']) {
  const say = console[kind].bind(console);
  console[kind] = (...a) => {
    __errors.push(kind + ': ' + a.map(String).join(' '));
    say(...a);
  };
}`;

const READY = `(async () => {
  const t0 = Date.now();
  while (!window.catalogPage || !document.querySelector('tycho-viewer')?.state) {
    if (Date.now() - t0 > 30000) throw new Error('the page did not load: ' + __errors.join(' | ') + document.body.innerText.slice(0, 300));
    await new Promise((r) => setTimeout(r, 50));
  }
  window.settle = async () => {
    await catalogPage.idle();
    for (let k = 0; k < 4; k++) await new Promise((r) => requestAnimationFrame(r));
  };
  window.set = async (control, value) => {
    if (control.tagName === 'TYCHO-MEMBER-STRIP') control = control.shadowRoot.querySelector('tycho-slider');
    control.value = String(value);
    for (const type of control.tagName === 'SELECT' ? ['change'] : control.type === 'range' ? ['input'] : ['input', 'change']) {
      control.dispatchEvent(new Event(type, { bubbles: true }));
    }
    await settle();
  };
  window.bound = async (parameter, side, value) => {
    const s = document.querySelector('tycho-slider[name=' + parameter + ']');
    const b = s.shadowRoot.querySelector(side ? '.box:not(.low)' : '.box.low');
    b.focus();
    b.value = String(value === '' ? (side ? s.max : s.min) : value);
    b.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle();
  };
  window.control = (name) => document.querySelector('[name=' + name + ']');
  window.places = () =>
    [...document.querySelectorAll('.observer *, #first *')]
      .filter((e) => !e.closest('dd, option, .count, #settings, .marks, .fill, .bins i') && e.tagName !== 'TYCHO-VIEWER')
      .concat([...catalogPage.ui.readouts.shadowRoot.querySelectorAll('div, dd')])
      .map((e) => {
        const r = e.getBoundingClientRect();
        const box = e.getClientRects().length === 0 ? 'not displayed' : [r.left, r.top + scrollY, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(' ');
        return e.tagName + ' ' + (e.id || e.getAttribute('name') || e.className) + ': ' + box;
      });
  window.moved = (before) => places().filter((place, k) => place !== before[k]);
  window.blobs = () => performance.getEntriesByType('resource').filter((e) => e.name.includes('/blob/')).map((e) => e.name);
  await settle();
})()`;

const AXES = `
  window.axis = async (key, id) => {
    const menu = catalogPage.ui.panel.menus[key];
    menu.value = id;
    menu.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    await new Promise((r) => setTimeout(r, 150));
    await settle();
  };
  window.panelModule = await import(new URL('parameter-panel.js', location.href).href);
  window.places = () =>
    [...document.querySelectorAll('.observer *, #first *')]
      .filter((e) => !e.closest('dd, option, .count, #settings, .marks, .fill, .bins i, .mode') && e.tagName !== 'TYCHO-VIEWER')
      .concat([...catalogPage.ui.readouts.shadowRoot.querySelectorAll('div, dd')])
      .map((e) => {
        const r = e.getBoundingClientRect();
        const box = e.getClientRects().length === 0 ? 'not displayed' : [r.left, r.top + scrollY, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(' ');
        return e.tagName + ' ' + (e.id || e.getAttribute('name') || e.className) + ': ' + box;
      });
`;

describe.skipIf(chromePath === null || !buildable)('the quantities along the orbit on the parameter panel of the catalog tool of tycho.observer', () => {
  let chrome: Chrome;
  let server: Server;
  let origin: string;
  let observer: string;
  let scratch: string | null = null;

  beforeAll(async () => {
    observer = built;
    if (!fullObserver) {
      scratch = mkdtempSync(join(tmpdir(), 'tycho-observer-'));
      observer = join(scratch, 'observer');
      execFileSync('uv', ['run', 'python', 'observer/build.py', '--sample', '--out', observer], { cwd: root, stdio: 'pipe' });
    }
    server = createServer((req, res) => {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
      if (!path.startsWith(PREFIX)) return void res.writeHead(404).end();
      let file = join(observer, path.slice(PREFIX.length));
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
      if (!file.startsWith(observer) || !existsSync(file)) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: HOOKS });
  }, 180_000);

  afterAll(async () => {
    await chrome?.close();
    await new Promise((resolve) => server?.close(resolve));
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  const run = <T>(code: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${code} })()`);
  const errors = (): Promise<string[]> => chrome.evaluate<string[]>(`[...__errors.splice(0), document.querySelector('#status').textContent].filter(Boolean)`);
  const open = async ({ width, height, phone }: (typeof SIZES)[number]) => {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
    await chrome.evaluate(READY);
    await run(AXES);
  };

  for (const size of SIZES) {
    describe(`on ${size.name}`, () => {
      it('plots the local stability along the current orbit with the values that color the orbit, and the phase from 0 to 360 deg, and moves no part when an axis switches between a parameter and a quantity along the orbit', async () => {
        await open(size);
        const seen = await run<{ moves: string[]; axes: string[]; phase: number[]; off: number; range: number[]; spread: number[]; icons: string[] }>(`
          await set(control('color'), 'local');
          const { panel } = catalogPage.ui;
          const before = places();
          const icons = [panel.mode.dataset.mode];
          await axis('x', 'phase');
          icons.push(panel.mode.dataset.mode);
          const moves = moved(before).map((p) => 'phase: ' + p);
          const axes = [panel.axes.x, panel.axes.y];
          const orbit = catalogPage.drawn.bold.orbit;
          const local = panelModule.alongOrbit(orbit, 'local');
          const phase = panelModule.alongOrbit(orbit, 'phase');
          const m = catalogPage.slot.branch.member(catalogPage.slot.member);
          const mu = catalogPage.catalog.system(catalogPage.slot.record.system).mass_ratio;
          const wanted = tycho.localStability([m.state, m.period, mu], orbit.time);
          let off = 0;
          for (let k = 0; k < local.length; k++) off = Math.max(off, Math.abs(local[k] - wanted[k]) / wanted[k]);
          const color = document.querySelector('tycho-viewer').scene.panels.rotating.layers.find((l) => l.sets?.set === 'orbit').color;
          await axis('y', 'orbit-x');
          await axis('x', 'orbit-y');
          moves.push(...moved(before).map((p) => 'x against y: ' + p));
          await axis('x', 'jacobi');
          icons.push(panel.mode.dataset.mode);
          moves.push(...moved(before).map((p) => 'back: ' + p));
          return { moves, axes, phase: [phase[0], phase.at(-1)], off, range: color.range, spread: [Math.min(...local), Math.max(...local)], icons };`);
        expect(await errors()).toEqual([]);
        expect(seen.moves).toEqual([]);
        expect(seen.axes).toEqual(['phase', 'local']);
        expect(seen.icons).toEqual(['layers', 'sheet', 'layers']);
        expect(seen.phase).toEqual([0, 360]);
        expect(seen.off).toBeLessThan(1e-9);
        const [lo, hi] = seen.spread;
        const half = Math.max(hi! - lo!, 0) / 2;
        expect((seen.range[0]! + seen.range[1]!) / 2).toBeCloseTo((lo! + hi!) / 2, 9);
        expect(seen.range[1]! - seen.range[0]!).toBeGreaterThanOrEqual(2 * half - 1e-9);
      }, 120_000);

      it('moves the clock of the viewer to the nearest point of the current member on a click of the panel, and moves its marker with the clock while it plays', async () => {
        await open(size);
        const at = await run<{ x: number; y: number; q: number }>(`
          await axis('x', 'phase');
          const { panel } = catalogPage.ui;
          const box = panel.canvas.getBoundingClientRect();
          panel.canvas.scrollIntoView({ block: 'center' });
          await settle();
          const b = panel.canvas.getBoundingClientRect();
          const curve = panel.hits.curve;
          const k = Math.floor(curve.px.length * 0.4);
          return { x: b.left + curve.px[k], y: b.top + curve.py[k], q: (curve.time[k] - curve.time[0]) / (curve.time.at(-1) - curve.time[0]) };`);
        if (size.phone) {
          await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] });
          await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else {
          await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', clickCount: 1 });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', clickCount: 1 });
        }
        const seen = await run<{ clock: number; viewer: number; text: string; playing: number[][]; member: number }>(`
          await settle();
          const v = document.querySelector('tycho-viewer');
          const { panel } = catalogPage.ui;
          const out = { clock: panel.clock, viewer: v.time / 12, text: catalogPage.ui.time.textContent, member: catalogPage.slot.member, playing: [] };
          catalogPage.ui.scrub.shadowRoot.querySelector('button').click();
          for (let k = 0; k < 3; k++) {
            await new Promise((r) => setTimeout(r, 300));
            out.playing.push([panel.clock, v.time / 12, panel.hits.curve.at[0]]);
          }
          catalogPage.ui.scrub.shadowRoot.querySelector('button').click();
          await settle();
          return out;`);
        expect(await errors()).toEqual([]);
        expect(seen.clock).toBeCloseTo(at.q, 2);
        expect(seen.viewer).toBeCloseTo(at.q, 2);
        const xs = seen.playing.map((p) => p[2]!);
        expect(new Set(xs).size).toBe(3);
        for (const [clock, viewer] of seen.playing) expect(Math.abs(clock! - viewer!)).toBeLessThan(0.05);
      }, 120_000);
    });
  }

  it.skipIf(!fullObserver)(
    'gives the axis of the local stability along an orbit of little spread the range of the colorbar of the viewer',
    async () => {
      await open(SIZES[0]!);
      const seen = await run<{ spread: number; width: number; range: number[] }>(`
      await set(control('color'), 'local');
      await set(control('member'), control('member').count - 1);
      await axis('x', 'phase');
      const { panel } = catalogPage.ui;
      const local = panelModule.alongOrbit(catalogPage.drawn.bold.orbit, 'local');
      const [lo, hi] = [Math.min(...local), Math.max(...local)];
      const mean = local.reduce((a, b) => a + b, 0) / local.length;
      const py = panel.hits.curve.py;
      const drawn = (Math.max(...py) - Math.min(...py)) / (panel.plot.bottom - panel.plot.top);
      const range = document.querySelector('tycho-viewer').scene.panels.rotating.layers.find((l) => l.sets?.set === 'orbit').color.range;
      return { spread: (hi - lo) / mean, width: (0.92 * (hi - lo)) / drawn, range };`);
      expect(await errors()).toEqual([]);
      expect(seen.spread).toBeLessThan(0.05);
      expect(seen.width / (seen.range[1]! - seen.range[0]!)).toBeCloseTo(1, 3);
    },
    60_000,
  );

  it('turns off the bifurcation entries of the legend along the orbit, in place, and hides the curves along the orbit with the entry of the family', async () => {
    await open(SIZES[0]!);
    const seen = await run<{ before: string[][]; along: string[][]; after: string[][]; kept: string[]; drawn: boolean[] }>(`
      const { panel } = catalogPage.ui;
      const rows = () => [...panel.legend.shadowRoot.querySelectorAll('.row')].map((r) => {
        const b = r.getBoundingClientRect();
        return [r.dataset.id, r.tagName, r.classList.contains('off') ? 'off' : 'on', [b.left, b.top, b.width, b.height].map(Math.round).join(' ')];
      });
      const press = async (id) => {
        panel.legend.shadowRoot.querySelector('.row[data-id=' + id + ']').click();
        await settle();
      };
      const before = rows();
      await axis('x', 'phase');
      const along = rows();
      const drawn = [panel.hits.curve !== null];
      await press('fold');
      const kept = [...panel.hidden].sort();
      await press('family');
      drawn.push(panel.hits.curve !== null);
      await press('family');
      drawn.push(panel.hits.curve !== null);
      await axis('x', 'jacobi');
      return { before, along, after: rows(), kept, drawn };`);
    expect(await errors()).toEqual([]);
    expect(seen.drawn).toEqual([true, false, true]);
    expect(seen.kept).toEqual(['quadrupling', 'tripling']);
    expect(seen.along.map(([id, tag, off]) => [id, tag, off])).toEqual(
      seen.before.map(([id]) => (id === 'family' ? [id, 'BUTTON', 'on'] : [id, 'DIV', 'off'])),
    );
    expect(seen.along.map((r) => r[3])).toEqual(seen.before.map((r) => r[3]));
    expect(seen.after).toEqual(seen.before);
  }, 60_000);

  it('keeps the quantities along the orbit on the axes after a reload', async () => {
    await open(SIZES[0]!);
    await run(`await axis('x', 'local'); await axis('y', 'orbit-z'); window.name = 'kept'; await new Promise((r) => setTimeout(r, 300));`);
    await chrome.send('Page.reload', {});
    await chrome.evaluate(READY);
    const seen = await run<string[]>(`
      window.name = '';
      const { panel } = catalogPage.ui;
      return [panel.axes.x, panel.axes.y, panel.menus.x.value, panel.menus.y.value, panel.mode.dataset.mode];`);
    expect(await errors()).toEqual([]);
    expect(seen).toEqual(['local', 'orbit-z', 'local', 'orbit-z', 'sheet']);
  }, 60_000);
});
