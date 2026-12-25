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
  window.toggled = async (id) => {
    catalogPage.ui.panel.legend.shadowRoot.querySelector('.row[data-id=' + id + ']').click();
    await settle();
  };
  window.enveloped = async () => {
    const { panel } = catalogPage.ui;
    for (const end = performance.now() + 20000; panel.hits.envelope === null; ) {
      if (performance.now() > end) throw new Error('the envelope is not displayed');
      await new Promise((r) => requestAnimationFrame(r));
    }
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

      it('sets the horizon of the local stability in periods of the current member, for the color of the member, the colorbar, and the panel, and moves no other part', async () => {
        await open(size);
        const seen = await run<
          { horizon: number; view: number; off: number; box: string; range: number[]; wanted: number[]; curve: number; moves: string[] }[]
        >(`
          await set(control('color'), 'local');
          await axis('x', 'phase');
          document.querySelector('tycho-settings').shadowRoot.querySelector('button').click();
          await settle();
          const slider = control('horizon');
          const { panel } = catalogPage.ui;
          const inside = () =>
            [...document.querySelectorAll('#settings, #settings *'), ...slider.shadowRoot.querySelectorAll('.name, .label, .box, .rail, .track, .below, .below span, .dk')].map((e, k) => {
              const r = e.getBoundingClientRect();
              return 'settings ' + k + ' ' + e.tagName + ': ' + [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(' ');
            });
          const all = () => [...places(), ...inside()];
          const before = all();
          const orbit = catalogPage.drawn.bold.orbit;
          const m = catalogPage.slot.branch.member(catalogPage.slot.member);
          const mu = catalogPage.catalog.system(catalogPage.slot.record.system).mass_ratio;
          const out = [];
          for (const horizon of [1, 0.25, 4, 0.0625, 1]) {
            await set(slider, horizon);
            await new Promise((r) => setTimeout(r, 150));
            await settle();
            const local = panelModule.alongOrbit(orbit, 'local');
            const wanted = tycho.localStability([m.state, m.period, mu], orbit.time, horizon === 1 ? {} : { horizon: horizon * m.period });
            let off = 0;
            for (let k = 0; k < wanted.length; k++) off = Math.max(off, Math.abs(local[k] - wanted[k]) / wanted[k]);
            const range = document.querySelector('tycho-viewer').scene.panels.rotating.layers.find((l) => l.sets?.set === 'orbit').color.range;
            const py = panel.hits.curve.py;
            out.push({
              horizon,
              view: catalogPage.view.horizon,
              off,
              box: slider.shadowRoot.querySelector('.box').value,
              range,
              wanted: tycho.localStabilityRange(wanted),
              curve: Math.round(py.reduce((a, b) => a + b, 0)),
              moves: all().filter((place, k) => place !== before[k]),
            });
          }
          return out;`);
        expect(await errors()).toEqual([]);
        expect(seen.map((s) => s.view)).toEqual(seen.map((s) => s.horizon));
        expect(seen.map((s) => s.box)).toEqual(['1.0000', '0.2500', '4.0000', '0.0625', '1.0000']);
        expect(seen.flatMap((s) => s.moves.map((place) => `${s.horizon}: ${place}`))).toEqual([]);
        expect(seen[0]!.off).toBe(0);
        expect(seen.at(-1)!.off).toBe(0);
        for (const s of seen) {
          expect(s.off, `the values at ${s.horizon}`).toBeLessThan(1e-12);
          expect(s.range[0]!, `the colorbar at ${s.horizon}`).toBeCloseTo(s.wanted[0]!, 9);
          expect(s.range[1]!, `the colorbar at ${s.horizon}`).toBeCloseTo(s.wanted[1]!, 9);
        }
        expect(new Set(seen.slice(0, 4).map((s) => s.range.join())).size).toBe(4);
        expect(seen.at(-1)!.range).toEqual(seen[0]!.range);
      }, 120_000);

      it('moves no part of the page and of the settings when the colormap variable, the units, and the member change', async () => {
        await open(size);
        const seen = await run<{ moves: string[]; menus: string[]; left: boolean }>(`
          document.querySelector('tycho-settings').shadowRoot.querySelector('button').click();
          await settle();
          const slider = control('horizon');
          const inside = () =>
            [...document.querySelectorAll('#settings, #settings *'), ...slider.shadowRoot.querySelectorAll('.name, .label, .box, .rail, .track, .below, .below span, .dk')]
              .filter((e) => e.tagName !== 'OPTION')
              .map((e, k) => {
                const r = e.getBoundingClientRect();
                return 'settings ' + k + ' ' + e.tagName + ': ' + [r.left, r.top + scrollY, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(' ');
              });
          const all = () => [...places(), ...inside()];
          const before = all();
          const moves = [];
          const check = (what) => moves.push(...all().filter((place, k) => place !== before[k]).map((place) => what + ': ' + place));
          for (const id of ['period', 'stability', 'jacobi', 'local']) {
            await set(control('color'), id);
            check('colored by ' + id);
          }
          for (const id of ['km', 'du']) {
            document.querySelector('#units input[value=' + id + ']').click();
            await settle();
            check('in ' + id);
          }
          for (const at of [0, Math.floor(control('member').count / 2), control('member').count - 1]) {
            await set(control('member'), at);
            check('member ' + at);
          }
          const { x, y } = catalogPage.ui.panel.menus;
          return { moves, menus: [...document.querySelectorAll('#chart select')].map((e) => e.name), left: y.getBoundingClientRect().right <= x.getBoundingClientRect().left };`);
        expect(await errors()).toEqual([]);
        expect(seen.moves).toEqual([]);
        expect(seen.menus).toEqual(['chart-y', 'chart-x']);
        expect(seen.left).toBe(true);
      }, 120_000);

      it('names the stops of the horizon in one row without an overlap, reaches every sixteenth of a period, and has the color of the sliders of the manifolds', async () => {
        await open(size);
        const seen = await run<{ stops: number[]; gaps: number[]; tops: number; values: number[]; colors: string[] }>(`
          document.querySelector('tycho-settings').shadowRoot.querySelector('button').click();
          await settle();
          const slider = control('horizon');
          const names = [...slider.shadowRoot.querySelectorAll('.below > span')].map((e) => e.getBoundingClientRect()).sort((a, b) => a.left - b.left);
          const thumb = slider.shadowRoot.querySelector('.thumb');
          const press = (key) => thumb.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
          press('Home');
          const values = [slider.value];
          for (let k = 0; k < 63; k++) {
            press('ArrowRight');
            values.push(slider.value);
          }
          const fill = (s) => getComputedStyle(s.shadowRoot.querySelector('.fill')).backgroundColor;
          const colors = [fill(slider), fill(document.querySelector('tycho-manifolds').shadowRoot.querySelector('tycho-slider'))];
          await settle();
          return {
            stops: slider.stops.map((s) => s.value),
            gaps: names.slice(1).map((r, k) => r.left - names[k].right),
            tops: new Set(names.map((r) => Math.round(r.top))).size,
            values,
            colors,
          };`);
        expect(await errors()).toEqual([]);
        expect(seen.stops).toEqual([1 / 16, 1 / 4, 1 / 2, 1, 2, 4]);
        expect(seen.gaps).toHaveLength(5);
        expect(Math.min(...seen.gaps)).toBeGreaterThanOrEqual(6);
        expect(seen.tops).toBe(1);
        expect(seen.values).toEqual(Array.from({ length: 64 }, (_, k) => (k + 1) / 16));
        expect(seen.colors[0]).toBe(seen.colors[1]);
      }, 120_000);

      it('writes the title of the local stability whole on both axes, with its formula where there is room for it', async () => {
        await open(size);
        const seen = await run<Record<string, { text: string; width: number; room: number }>>(`
          const { panel } = catalogPage.ui;
          const titles = {};
          let key = '';
          const fill = CanvasRenderingContext2D.prototype.fillText;
          CanvasRenderingContext2D.prototype.fillText = function (text, x, ...rest) {
            const title = titles[key];
            const end = x + this.measureText(text).width;
            if (this.canvas === panel.canvas && String(text).startsWith('Local stability')) {
              const { left, right, top, bottom } = panel.plot;
              const [center, middle] = [(top + bottom) / 2, (left + right) / 2];
              const room = 2 * (key !== 'x' ? Math.min(center, panel.box.clientHeight - center) : Math.min(middle, panel.box.clientWidth - middle));
              titles[key] = { text: String(text), width: end - x, room, start: x, end };
            } else if (title && Math.abs(title.end - x) < 0.01) {
              Object.assign(title, { text: title.text + text, width: end - title.start, end });
            }
            return fill.call(this, text, x, ...rest);
          };
          for (key of ['y', 'x']) {
            await axis(key, 'local');
            await axis(key, key === 'y' ? 'x' : 'jacobi');
          }
          key = 'low';
          const g = panel.canvas.getContext('2d');
          const [short, shortest] = ['Local stability (FTLE) [TU⁻¹]', 'Local stability [TU⁻¹]'].map((text) => g.measureText(text).width);
          const { top, bottom } = panel.plot;
          Object.assign(panel.box.style, { flex: 'none', minHeight: '0', height: panel.box.clientHeight - bottom - top + (short + shortest) / 2 + 'px' });
          await axis('y', 'local');
          CanvasRenderingContext2D.prototype.fillText = fill;
          return titles;`);
        expect(await errors()).toEqual([]);
        for (const key of ['x', 'y', 'low']) expect(seen[key]!.width, key).toBeLessThanOrEqual(seen[key]!.room);
        expect(seen.x!.text).toContain('Φ(t+Δt, t)');
        if (size.phone) expect(seen.y!.text).not.toContain('Φ(t+Δt, t)');
        expect(seen.low!.text).toBe('Local stability [TU⁻¹]');
      }, 120_000);

      for (const color of size.phone ? ['local', 'jacobi'] : []) {
        it(`keeps the local stability of the horizon that is set when the horizon returns to it before another horizon is computed, colored by ${color}`, async () => {
          await open(size);
          const seen = await run<{ off: number; lost: number; early: boolean; displayed: boolean; range: number[]; wanted: number[] }>(`
          await set(control('color'), '${color}');
          await set(control('member'), 0);
          await axis('x', 'phase');
          await axis('y', 'local');
          await settle();
          const slider = control('horizon');
          const orbit = catalogPage.drawn.bold.orbit;
          const m = catalogPage.slot.branch.member(catalogPage.slot.member);
          const mu = catalogPage.catalog.system(catalogPage.slot.record.system).mass_ratio;
          const computation = tycho.LocalStabilityComputation.prototype;
          const step = computation.step;
          let chunk = 0;
          computation.step = function () {
            this.chunk = chunk;
            step.call(this);
          };
          const shown = catalogPage.ui.panel;
          const move = (horizon) => {
            slider.value = String(horizon);
            for (const type of ['input', 'change']) slider.dispatchEvent(new Event(type, { bubbles: true }));
          };
          const awaited = new Promise((done) => {
            shown.draw = function (data) {
              Object.getPrototypeOf(shown).draw.call(shown, data);
              if (data?.horizon === 4) done();
            };
          });
          move(4);
          await awaited;
          delete shown.draw;
          const early = panelModule.alongCached(orbit, 'local', 4) !== undefined;
          chunk = Infinity;
          move(1);
          shown.clock = 0.5;
          let lost = 0;
          for (const end = performance.now() + 1500; performance.now() < end; ) {
            await new Promise((r) => requestAnimationFrame(r));
            if (panelModule.alongCached(orbit, 'local', 1) === undefined) lost++;
          }
          computation.step = step;
          await settle();
          const wanted = tycho.localStability([m.state, m.period, mu], orbit.time);
          const local = panelModule.alongCached(orbit, 'local');
          let off = 0;
          for (let k = 0; k < wanted.length; k++) off = Math.max(off, Math.abs(local[k] - wanted[k]));
          const range = document.querySelector('tycho-viewer').scene.panels.rotating.layers.find((l) => l.sets?.set === 'orbit').color?.range;
          move(4);
          await settle();
          const curve = [...shown.hits.curve.py];
          shown.draw();
          const displayed = curve.every((y, k) => y === shown.hits.curve.py[k]);
          return { off, lost, early, displayed, range, wanted: tycho.localStabilityRange(wanted) };`);
          expect(await errors()).toEqual([]);
          expect(seen.early).toBe(false);
          expect(seen.lost).toBe(0);
          expect(seen.off).toBe(0);
          expect(seen.displayed).toBe(true);
          if (color === 'local') {
            expect(seen.range[0]!).toBeCloseTo(seen.wanted[0]!, 9);
            expect(seen.range[1]!).toBeCloseTo(seen.wanted[1]!, 9);
          }
        }, 120_000);
      }

      it('displays the envelope of the local stability over the displayed members against a member parameter, with the Floquet exponent dashed, and moves no other part while it is refined or when the horizon is changed', async () => {
        await open(size);
        const seen = await run<{
          moves: string[];
          count: number;
          shown: number;
          ends: boolean;
          below: number;
          off: number[];
          same: boolean;
          legend: string;
          current: boolean;
          hits: number;
          held: string[];
          own: boolean;
          banded: number;
          hidden: boolean;
          fits: boolean;
        }>(`
          catalogPage.ui.panel.constructor.envelopeMembers = 8;
          await set(control('member'), 2);
          const start = places();
          await axis('y', 'local');
          const { panel } = catalogPage.ui;
          const before = places();
          await toggled('envelope');
          const e = panel.envelope;
          const job = e.job;
          const done = async () => {
            while (e.job.computed < e.members.length || (e.currentJob && e.currentJob.computed < 1)) await new Promise((r) => requestAnimationFrame(r));
            await settle();
          };
          const moves = moved(start).filter((p) => !p.startsWith('TYCHO-LEGEND')).map((p) => 'local: ' + p);
          const shown = catalogPage.slot.members;
          for (let k = 0; k < 3; k++) {
            await new Promise((r) => requestAnimationFrame(r));
            moves.push(...moved(before).map((p) => 'refining: ' + p));
          }
          await done();
          moves.push(...moved(before).map((p) => 'refined: ' + p));
          const branch = catalogPage.slot.branch;
          const mu = catalogPage.catalog.system(catalogPage.slot.record.system).mass_ratio;
          const orbitOf = (i) => ({ state: ['x', 'y', 'z', 'vx', 'vy', 'vz'].map((id) => branch.value(id, i)), period: branch.value('period', i), mass_ratio: mu });
          const floquet = (i) => { const nu = branch.value('stability', i); return nu > 1 ? Math.log(nu + Math.sqrt(nu * nu - 1)) / branch.value('period', i) : 0; };
          let below = 0;
          e.members.forEach((i, k) => { below = Math.min(below, e.job.lows[k] - floquet(i)); });
          const probe = e.members.length >> 1;
          const off = [];
          const check = (periods) => {
            const [lo, hi] = tycho.localStabilityEnvelope(orbitOf(e.members[probe]), { periods });
            off.push(Math.abs(e.job.lows[probe] - lo), Math.abs(e.job.highs[probe] - hi));
          };
          check(1);
          const slider = control('horizon');
          const range = () => {
            const j = panel.hits.members.indexOf(catalogPage.slot.member);
            return [panel.hits.top[j], panel.hits.bottom[j]].join();
          };
          const held = [];
          for (const horizon of [4, 0.25]) {
            const kept = range();
            slider.value = String(horizon);
            for (const type of ['input', 'change']) slider.dispatchEvent(new Event(type, { bubbles: true }));
            await new Promise((r) => requestAnimationFrame(r));
            moves.push(...moved(before).map((p) => horizon + ': ' + p));
            while (e.job.computed < e.members.length) {
              if (range() !== kept) held.push(horizon + ': ' + kept + ' became ' + range());
              await new Promise((r) => requestAnimationFrame(r));
            }
            await done();
            moves.push(...moved(before).map((p) => horizon + ', refined: ' + p));
            check(horizon);
          }
          const banded = Array.from(panel.hits.members).filter((i, k) => !e.members.includes(i) && panel.hits.top[k] < panel.hits.py[k] - 1).length;
          const press = async (id) => {
            panel.legend.shadowRoot.querySelector('.row[data-id=' + id + ']').click();
            await settle();
          };
          const same = e.job === job;
          const own = e.currentJob !== null;
          await press('envelope');
          await press('floquet');
          const hidden = !Array.from(panel.hits.top).some(Number.isFinite);
          await press('envelope');
          await press('floquet');
          panel.legend.collapsed = false;
          await settle();
          const rows = panel.legend.shadowRoot.querySelector('.rows');
          const fits = rows.scrollWidth <= rows.clientWidth;
          return {
            held,
            own,
            banded,
            hidden,
            fits,
            moves,
            count: e.members.length,
            shown: shown.length,
            ends: e.members[0] === shown[0] && e.members[1] === shown.at(-1) && e.members.every((i) => shown.includes(i)),
            below,
            off,
            same,
            legend: panel.legend.entries.filter((entry) => !entry.fixed).map((entry) => entry.label).join(),
            current: panel.hits.members.includes(catalogPage.slot.member),
            hits: panel.hits.members.length,
          };`);
        expect(await errors()).toEqual([]);
        expect(seen.moves).toEqual([]);
        expect(seen.count).toBe(Math.min(seen.shown, 8));
        expect(seen.ends).toBe(true);
        expect(seen.below).toBeGreaterThanOrEqual(-1e-12);
        for (const d of seen.off) expect(d).toBeLessThan(1e-12);
        expect(seen.same).toBe(true);
        expect(seen.legend).toBe('Floquet,Envelope');
        expect([seen.held, seen.own]).toEqual([[], true]);
        expect(seen.banded).toBeGreaterThan(seen.shown / 2);
        expect([seen.hidden, seen.fits]).toEqual([true, true]);
        expect([seen.current, seen.hits]).toEqual([true, seen.shown]);
      }, 120_000);

      it('cancels the envelope of a family when the family is changed, and selects the member of the envelope under a click while its Floquet exponent is below the plot', async () => {
        await open(size);
        const seen = await run<{ frozen: boolean; other: boolean; computing: boolean; started: string[] }>(`
          await axis('y', 'local');
          await toggled('envelope');
          const { panel } = catalogPage.ui;
          const old = panel.envelope.job;
          const started = [];
          let members = panel.envelope.members;
          Object.defineProperty(panel.envelope, 'members', { get: () => members, set: (m) => { members = m; if (m.length > 0) started.push(m.join()); } });
          await new Promise((r) => requestAnimationFrame(r));
          await set(control('family'), 'lyapunov');
          const at = old.computed;
          for (let k = 0; k < 20; k++) await new Promise((r) => requestAnimationFrame(r));
          const e = panel.envelope;
          return { frozen: old.computed === at && at < old.lows.length, other: e.job !== old, computing: e.job.computed > 0, started: [...new Set(started)].map((m) => m === e.members.join() ? 'final' : m) };`);
        expect(seen).toEqual({ frozen: true, other: true, computing: true, started: ['final'] });
        const at = await run<{ x: number; y: number; member: number; before: number; below: boolean }>(`
          const { panel } = catalogPage.ui;
          const e = panel.envelope;
          panel.constructor.envelopeMembers = 8;
          panel.draw();
          while (e.job.computed < e.members.length) await new Promise((r) => requestAnimationFrame(r));
          await settle();
          const press = async () => {
            panel.legend.shadowRoot.querySelector('.row[data-id=floquet]').click();
            await settle();
          };
          await press();
          const { plot, hits } = panel;
          const ks = e.members.map((i) => hits.members.indexOf(i)).filter((k) => hits.members[k] !== catalogPage.slot.member);
          const gap = (k) => hits.py[k] - hits.bottom[k];
          const k = ks.reduce((a, b) => (gap(b) > gap(a) ? b : a));
          const fraction = (y) => (plot.bottom - y) / (plot.bottom - plot.top);
          const [floquet, low, high] = [hits.py[k], hits.bottom[k], hits.top[k]].map(fraction);
          const w = [(floquet + low) / 2, Math.max(1, high + 0.05)];
          panel.window.y = w;
          await press();
          panel.canvas.scrollIntoView({ block: 'center' });
          await settle();
          const b = panel.canvas.getBoundingClientRect();
          const j = panel.hits.members.indexOf(hits.members[k]);
          const pixel = (f) => panel.plot.bottom - ((f - w[0]) / (w[1] - w[0])) * (panel.plot.bottom - panel.plot.top);
          const y = (pixel(low) + pixel(high)) / 2;
          return { x: b.left + panel.hits.px[j], y: b.top + y, member: panel.hits.members[j], before: catalogPage.slot.member, below: panel.hits.py[j] > panel.plot.bottom };`);
        if (size.phone) {
          await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] });
          await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else {
          await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', clickCount: 1 });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', clickCount: 1 });
        }
        const member = await run<number>(`await settle(); return catalogPage.slot.member;`);
        expect(at.member).not.toBe(at.before);
        expect(at.below).toBe(true);
        expect(member).toBe(at.member);
        expect(await errors()).toEqual([]);
      }, 120_000);

      it('paints the marked range of the current member in the colors of the orbit in the viewer while the colormap variable is the local stability, and in the color of the text otherwise, and moves no part', async () => {
        await open(size);
        const seen = await run<{
          ink: number[];
          plain: number[][];
          shaded: number[][];
          wanted: number[][];
          back: number[][];
          family: number[][][];
          tall: number;
          spots: string[];
          moves: string[];
        }>(`
          catalogPage.ui.panel.constructor.envelopeMembers = 8;
          await set(control('member'), 2);
          await axis('y', 'local');
          await toggled('envelope');
          const { panel } = catalogPage.ui;
          const e = panel.envelope;
          const done = async () => {
            while (e.job.computed < e.members.length || (e.currentJob && e.currentJob.computed < 1)) await new Promise((r) => requestAnimationFrame(r));
            await settle();
          };
          await done();
          panel.legend.shadowRoot.querySelector('.row[data-id=floquet]').click();
          await settle();
          const g = panel.canvas.getContext('2d');
          const ratio = devicePixelRatio || 1;
          const at = () => {
            const j = panel.hits.members.indexOf(catalogPage.slot.member);
            return [panel.hits.px[j], panel.hits.top[j], panel.hits.bottom[j]];
          };
          const read = (x, y) => [...g.getImageData(Math.floor(x * ratio), Math.floor(y * ratio), 1, 1).data.slice(0, 3)];
          const mark = () => {
            const [x, top, bottom] = at();
            return [read(x - 3, top), read(x, (top + bottom) / 2), read(x - 3, bottom)];
          };
          const other = () => {
            const { members, px } = panel.hits;
            const middle = (Math.min(...px) + Math.max(...px)) / 2;
            const away = [...members.keys()].filter((k) => e.members.includes(members[k]) && Math.abs(px[k] - at()[0]) > 12);
            const j = away.reduce((a, b) => (Math.abs(px[b] - middle) < Math.abs(px[a] - middle) ? b : a));
            return [read(panel.hits.px[j], panel.hits.top[j]), read(panel.hits.px[j], panel.hits.bottom[j])];
          };
          const probe = document.createElement('span');
          probe.style.cssText = 'display: none; color: var(--fg)';
          panel.box.append(probe);
          const ink = getComputedStyle(probe).color.match(/\\d+/g).slice(0, 3).map(Number);
          probe.remove();
          const before = places();
          const spots = [at().join()];
          const plain = mark();
          const family = [other()];
          await set(control('color'), 'local');
          await done();
          const moves = moved(before).map((p) => 'local: ' + p);
          spots.push(at().join());
          const shaded = mark();
          family.push(other());
          const color = document.querySelector('tycho-viewer').scene.panels.rotating.layers.find((l) => l.sets?.set === 'orbit').color;
          const time = catalogPage.view.dimensional ? catalogPage.catalog.system(catalogPage.slot.record.system).tunit / 86400 : 1;
          const k = e.members.indexOf(catalogPage.slot.member);
          const [lo, hi] = e.currentJob ? [e.currentJob.lows[0], e.currentJob.highs[0]] : [e.job.lows[k], e.job.highs[k]];
          const shade = (v) => {
            const part = Math.min(1, Math.max(0, (v / time - color.range[0]) / (color.range[1] - color.range[0])));
            return color.truncate[0] + part * (color.truncate[1] - color.truncate[0]);
          };
          const wanted = [hi, (lo + hi) / 2, lo].map((v) => tycho.colormapCss(color.colormap, shade(v)).match(/\\d+/g).map(Number));
          const tall = at()[2] - at()[1];
          await set(control('color'), 'jacobi');
          await done();
          moves.push(...moved(before).map((p) => 'jacobi: ' + p));
          spots.push(at().join());
          return { ink, plain, shaded, wanted, back: mark(), family, tall, spots, moves };`);
        expect(await errors()).toEqual([]);
        expect(seen.moves).toEqual([]);
        expect(new Set(seen.spots).size).toBe(1);
        expect(seen.tall).toBeGreaterThan(4);
        expect(seen.plain).toEqual([seen.ink, seen.ink, seen.ink]);
        expect(seen.back).toEqual(seen.plain);
        for (const [k, rgb] of seen.family[1]!.entries()) for (const [c, v] of rgb.entries()) expect(Math.abs(v - seen.family[0]![k]![c]!)).toBeLessThan(4);
        expect(seen.wanted[0]).not.toEqual(seen.wanted[2]);
        for (const [k, rgb] of seen.shaded.entries())
          for (const [c, v] of rgb.entries()) expect(Math.abs(v - seen.wanted[k]![c]!)).toBeLessThan(k === 1 ? 24 : 3);
      }, 120_000);

      it('displays the range of the local stability over the 64 horizons along the current orbit once it is switched on, computes it once per orbit, has the curve of each horizon within it, and moves no other part and no entry of the legend', async () => {
        await open(size);
        const seen = await run<{
          first: { along: boolean; family: boolean; started: number };
          off: number;
          outside: Record<string, number>;
          started: number[];
          moves: string[];
          fits: boolean[];
          passes: Record<string, number>;
          canceled: boolean;
          former: number;
          hidden: { envelope: boolean; fits: boolean };
        }>(`
          const { panel } = catalogPage.ui;
          const started = [];
          const canceled = new Set();
          const { step, cancel } = tycho.LocalStabilityHorizonsComputation.prototype;
          tycho.LocalStabilityHorizonsComputation.prototype.step = function () {
            if (!started.includes(this)) started.push(this);
            step.call(this);
          };
          tycho.LocalStabilityHorizonsComputation.prototype.cancel = function () {
            canceled.add(this);
            cancel.call(this);
          };
          let families = 0;
          const family = tycho.LocalStabilityEnvelopeComputation.prototype;
          const familyStep = family.step;
          family.step = function () {
            families++;
            familyStep.call(this);
          };
          await set(control('family'), 'lyapunov');
          panel.legend.collapsed = false;
          await settle();
          const rows = () =>
            [...panel.legend.shadowRoot.querySelectorAll('.row')].map((r) => [r.getBoundingClientRect()].map((b) => [b.left, b.top + scrollY, b.width, b.height].map((v) => Math.round(v * 10) / 10).join(' '))[0]);
          const before = [places(), rows()];
          const moves = [];
          const check = (what) => {
            moves.push(...moved(before[0]).map((p) => what + ': ' + p));
            moves.push(...rows().filter((r, k) => r !== before[1][k]).map((r) => what + ', legend: ' + r));
          };
          await axis('x', 'phase');
          await axis('y', 'local');
          check('along the orbit');
          const first = { along: panel.hits.envelope !== null, family: families > 0, started: started.length };
          const heights = (ys) => [Math.min(...ys), Math.max(...ys)].map((y) => (panel.plot.bottom - y) / (panel.plot.bottom - panel.plot.top));
          const near = ([lo, hi]) => Math.abs(lo - 0.04) < 1e-3 && Math.abs(hi - 0.96) < 1e-3;
          const full = (ys) => near([...heights(ys)].reverse());
          const fits = [full(panel.hits.curve.py)];
          await toggled('envelope');
          check('switched on');
          await enveloped();
          check('displayed');
          const { top, bottom } = panel.hits.envelope;
          fits.push(full([...top, ...bottom]));
          const orbit = catalogPage.drawn.bold.orbit;
          const T = orbit.time.at(-1) - orbit.time[0];
          const mu = catalogPage.catalog.system(catalogPage.slot.record.system).mass_ratio;
          const time = Array.from(orbit.time, (t) => t - orbit.time[0]);
          const f = tycho.factorization([orbit.states.slice(0, 6), T, mu]);
          const values = Array.from({ length: 64 }, (_, k) => tycho.localStability(f, time, { horizon: ((k + 1) / 16) * T }));
          const { lows, highs } = started[0];
          let off = 0;
          for (let r = 0; r < time.length; r++) {
            const at = values.map((v) => v[r]);
            off = Math.max(off, Math.abs(lows[r] - Math.min(...at)), Math.abs(highs[r] - Math.max(...at)));
          }
          const outside = {};
          for (const horizon of [0.0625, 0.25, 1, 2.5, 4]) {
            await set(control('horizon'), horizon);
            while (panelModule.alongCached(orbit, 'local', horizon) === undefined) await new Promise((r) => requestAnimationFrame(r));
            await settle();
            check('horizon ' + horizon);
            const { curve, envelope } = panel.hits;
            outside[horizon] = Math.max(...Array.from(curve.py, (y, r) => Math.max(envelope.top[r] - y, y - envelope.bottom[r])));
          }
          const counts = [started.length];
          const passes = { phase: panel.hits.envelope.passes.length };
          for (const id of ['orbit-x', 'orbit-y', 'orbit-z', 'time', 'phase']) {
            await axis('x', id);
            check(id);
            passes[id] = panel.hits.envelope.passes.length;
          }
          counts.push(started.length);
          await toggled('envelope');
          check('switched off');
          const hidden = { envelope: panel.hits.envelope !== null, fits: full(panel.hits.curve.py) };
          const members = catalogPage.slot.members;
          const go = async (i) => {
            await set(control('member'), i);
            while (started.length < counts.at(-1) + 1) await new Promise((r) => requestAnimationFrame(r));
            counts.push(started.length);
          };
          await toggled('envelope');
          await go(1);
          const former = started.at(-1);
          const unfinished = !former.done;
          await go(members.length - 2);
          const stopped = !unfinished || (canceled.has(former) && former.lows === null);
          await enveloped();
          check('another member');
          await axis('x', 'jacobi');
          check('members, which has its own legend');
          return {
            first, off, outside, started: counts, passes, fits, hidden, canceled: stopped, former: panel.hits.envelope === null ? 0 : 1,
            moves: moves.filter((m) => !m.startsWith('members') || !m.includes('LEGEND') && !m.includes('legend: ')),
          };`);
        expect(await errors()).toEqual([]);
        expect(seen.first).toEqual({ along: false, family: false, started: 0 });
        expect(seen.moves).toEqual([]);
        expect(seen.off).toBe(0);
        for (const [horizon, most] of Object.entries(seen.outside)) expect(most, `outside the envelope at ${horizon}`).toBeLessThan(1e-3);
        expect(seen.fits).toEqual([true, true]);
        expect(seen.hidden).toEqual({ envelope: false, fits: true });
        expect(seen.started).toEqual([1, 1, 2, 3]);
        expect(seen.canceled).toBe(true);
        expect(seen.former).toBe(0);
        expect([seen.passes.phase, seen.passes.time]).toEqual([1, 1]);
        for (const id of ['orbit-x', 'orbit-y', 'orbit-z']) expect(seen.passes[id]! % 2, id).toBe(0);
      }, 120_000);

      it('does not compute the envelope of a family while it is hidden, and stops it when it is switched off', async () => {
        await open(size);
        const seen = await run<{ hidden: boolean; computing: boolean; stopped: number[]; legend: string }>(`
          const { panel } = catalogPage.ui;
          await axis('y', 'local');
          const hidden = panel.envelope.job === null && panel.envelope.currentJob === null;
          await toggled('envelope');
          const { job } = panel.envelope;
          await toggled('envelope');
          const at = job.computed;
          for (let k = 0; k < 20; k++) await new Promise((r) => requestAnimationFrame(r));
          return {
            hidden,
            computing: job !== null,
            stopped: [job.computed - at, panel.envelope.job === null ? 0 : 1],
            legend: panel.legend.entries.filter((e) => !e.fixed).map((e) => e.label + (e.hidden ? ' off' : '')).join(),
          };`);
        expect(await errors()).toEqual([]);
        expect(seen).toEqual({ hidden: true, computing: true, stopped: [0, 0], legend: 'Floquet,Envelope off' });
      }, 120_000);

      it('names the legend entry of the curve along the orbit Member, with a sample in the color of the curve, and moves no entry of the legend and no other part', async () => {
        await open(size);
        const seen = await run<{
          entries: { label: string; line?: object; colormap?: { name: string; range: number[] } }[];
          truncate: number[];
          ends: number[][];
          wanted: number[][];
          moves: string[];
          shown: number;
        }>(`
          const { panel } = catalogPage.ui;
          panel.legend.collapsed = false;
          await settle();
          const rows = () =>
            [panel.legend, ...panel.legend.shadowRoot.querySelectorAll('.row')].map((r) => {
              const b = r.getBoundingClientRect();
              return (r.dataset.id?.replace('envelope', 'hyperbolic').replace('floquet', 'family') ?? 'legend') + ': ' + [b.left, b.top + scrollY, b.width, b.height].map((v) => Math.round(v * 10) / 10).join(' ');
            });
          const entry = () => {
            const { label, line, colormap } = panel.legend.entries[0];
            return { label, line, colormap };
          };
          const before = [places(), rows()];
          const entries = [entry()];
          const moves = [];
          const step = async (name, change) => {
            await change();
            entries.push(entry());
            moves.push(...moved(before[0]).map((p) => name + ': ' + p));
            moves.push(...rows().filter((r, k) => r !== before[1][k]).map((r) => name + ', legend: ' + r));
          };
          await step('phase', () => axis('x', 'phase'));
          await step('local', () => set(control('color'), 'local'));
          const sample = panel.legend.shadowRoot.querySelector('.row[data-id=family] canvas');
          const g = sample.getContext('2d');
          const ends = [3, sample.width - 4].map((x) => [...g.getImageData(x, sample.height >> 1, 1, 1).data.slice(0, 3)]);
          const truncate = tycho.LOCAL_STABILITY.truncate[catalogPage.view.theme];
          const wanted = truncate.map((t) => tycho.colormapCss(tycho.LOCAL_STABILITY.colormap, t).match(/\\d+/g).map(Number));
          const sorted = Array.from(catalogPage.slot.branch.period).sort((a, b) => a - b);
          const gap = sorted.reduce((widest, p, i) => (i > 0 && p - sorted[i - 1] > sorted[widest] - sorted[widest - 1] ? i : widest), 1);
          await step('empty', async () => {
            await bound('period', 0, (sorted[gap - 1] + sorted[gap]) / 2);
            await bound('period', 1, (sorted[gap - 1] + sorted[gap]) / 2);
          });
          const shown = catalogPage.slot.members.length;
          await step('clear', async () => {
            control('clear').click();
            await settle();
          });
          await step('back', () => axis('x', 'jacobi'));
          await step('envelope of the family', () => axis('y', 'local'));
          await step('envelope of the member', () => axis('x', 'phase'));
          return { entries, truncate, ends, wanted, moves, shown };`);
        expect(await errors()).toEqual([]);
        expect(seen.moves).toEqual([]);
        expect(seen.shown).toBe(0);
        expect(seen.entries.map((entry) => entry.label)).toEqual(['Family', 'Member', 'Member', 'Member', 'Member', 'Family', 'Floquet', 'Member']);
        expect(seen.entries[1]).toEqual({ label: 'Member', line: {} });
        expect(seen.entries[2]).toEqual({ label: 'Member', colormap: { name: 'magma', range: seen.truncate } });
        expect(seen.entries[3]).toEqual(seen.entries[1]);
        expect(seen.entries[4]).toEqual(seen.entries[2]);
        expect(seen.entries[5]).toEqual(seen.entries[0]);
        for (const [k, rgb] of seen.ends.entries()) for (const [c, v] of rgb.entries()) expect(Math.abs(v - seen.wanted[k]![c]!)).toBeLessThan(24);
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
            const from = panel.hits.curve.at[0];
            for (const end = performance.now() + 20000; panel.hits.curve.at[0] === from && performance.now() < end; ) await new Promise((r) => requestAnimationFrame(r));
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
    expect(seen.kept).toEqual(['envelope', 'quadrupling', 'tripling']);
    expect(seen.along.map(([id, tag, off]) => [id, tag, off])).toEqual(
      seen.before.map(([id]) => (id === 'family' ? [id, 'BUTTON', 'on'] : id === 'hyperbolic' ? ['envelope', 'BUTTON', 'off'] : [id, 'DIV', 'off'])),
    );
    expect(seen.along.map((r) => r[3])).toEqual(seen.before.map((r) => r[3]));
    expect(seen.after).toEqual(seen.before);
  }, 60_000);

  it('paints each pass of the orbit over x once, without seams, and darker where two passes overlap', async () => {
    await open(SIZES[0]!);
    const seen = await run<{ one: number; two: number; seams: number }>(`
      const { panel } = catalogPage.ui;
      await set(control('family'), 'lyapunov');
      await axis('x', 'orbit-x');
      await axis('y', 'local');
      await toggled('envelope');
      await enveloped();
      const { px, top, bottom, passes } = panel.hits.envelope;
      const g = panel.canvas.getContext('2d');
      const rowsAt = (x) => passes.map((pass) => {
        const r = pass.findIndex((r, k) => k > 0 && Math.min(px[pass[k - 1]], px[r]) <= x && x <= Math.max(px[pass[k - 1]], px[r]));
        return r < 0 ? null : [Math.max(top[pass[r - 1]], top[pass[r]]), Math.min(bottom[pass[r - 1]], bottom[pass[r]])];
      }).filter(Boolean);
      const curves = [panel.hits.curve.py, top, bottom];
      const clear = (x, y) => !curves.some((ys) => ys.some((v, r) => r > 0 && Math.min(px[r - 1], px[r]) <= x + 4 && Math.max(px[r - 1], px[r]) >= x - 4 && Math.min(ys[r - 1], v) <= y + 4 && Math.max(ys[r - 1], v) >= y - 4));
      const found = { 1: new Map(), 2: new Map() };
      for (let x = Math.ceil(panel.plot.left) + 6; x < panel.plot.right - 6; x++)
        for (let y = Math.ceil(panel.plot.top) + 6; y < panel.plot.bottom - 6; y += 2) {
          const n = rowsAt(x + 0.5).filter(([a, b]) => a < y && y < b).length;
          if (n === 0 || n > 2 || !clear(x + 0.5, y + 0.5)) continue;
          const key = g.getImageData(x, y, 1, 1).data[3];
          found[n].set(key, (found[n].get(key) ?? 0) + 1);
        }
      const most = (m) => [...m].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
      const [one, two] = [most(found[1]), most(found[2])];
      let seams = 0;
      for (const [key, n] of found[1]) if (key > one + 2 && key < 250) seams += n;
      return { one, two, seams };`);
    expect(await errors()).toEqual([]);
    expect(seen.two - seen.one).toBeGreaterThan(20);
    expect(seen.seams).toBe(0);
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

  it('takes a typed horizon within 1/16 and 4 periods, undoes it, and keeps it after a reload', async () => {
    await open(SIZES[0]!);
    const typed = await run<number[]>(`
      document.querySelector('tycho-settings').shadowRoot.querySelector('button').click();
      await settle();
      const slider = control('horizon');
      const type = async (text) => {
        const box = slider.shadowRoot.querySelector('.box');
        box.focus();
        box.value = text;
        box.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await settle();
        return catalogPage.view.horizon;
      };
      const out = [slider.value, await type('9'), await type('0.01'), await type('2.5')];
      catalogPage.undo.history.undo();
      await settle();
      out.push(catalogPage.view.horizon, slider.value);
      catalogPage.undo.history.redo();
      await settle();
      out.push(catalogPage.view.horizon, slider.value);
      window.name = 'kept';
      await new Promise((r) => setTimeout(r, 300));
      return out;`);
    expect(typed).toEqual([1, 4, 0.0625, 2.5, 0.0625, 0.0625, 2.5, 2.5]);
    await chrome.send('Page.reload', {});
    await chrome.evaluate(READY);
    const seen = await run<number[]>(`
      window.name = '';
      return [catalogPage.view.horizon, control('horizon').value];`);
    expect(await errors()).toEqual([]);
    expect(seen).toEqual([2.5, 2.5]);
  }, 60_000);
});
