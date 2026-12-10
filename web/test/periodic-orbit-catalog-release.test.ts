import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const built = join(root, 'site/_build');
const saved = join(built, 'catalog/periodic-orbit-catalog.html');
const chromePath = findChrome();
const fullSite = existsSync(join(built, 'catalog/index.html')) && existsSync(saved);

const PREFIX = '/tycho/';
const TYPES: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json' };

const SIZES = [
  { name: 'a desktop', width: 1280, height: 800, phone: false },
  { name: 'a phone', width: 390, height: 844, phone: true },
];

const HOOKS = `window.__errors = [];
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
    if (Date.now() - t0 > 60000) throw new Error('the page did not load: ' + __errors.join(' | ') + document.body.innerText.slice(0, 300));
    await new Promise((r) => setTimeout(r, 50));
  }
  window.settle = async () => {
    await catalogPage.idle();
    for (let k = 0; k < 4; k++) await new Promise((r) => requestAnimationFrame(r));
  };
  window.set = async (control, value) => {
    control.value = String(value);
    control.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  };
  window.control = (name) => document.querySelector('[name=' + name + ']');
  window.show = async (family, libr, branch) => {
    await set(control('system'), 'earth-moon');
    await set(control('family'), family);
    if (libr !== undefined) await set(control('libr'), libr);
    if (branch !== undefined) await set(control('branch'), branch);
  };
  window.places = () =>
    [...document.querySelectorAll('.site *, #first *')]
      .filter((e) => !e.closest('dd, option, .count, #settings, .marks, .fill, .bins i') && e.tagName !== 'TYCHO-VIEWER')
      .map((e) => {
        const r = e.getBoundingClientRect();
        const box = e.getClientRects().length === 0 ? 'not drawn' : [r.left, r.top + scrollY, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(' ');
        return e.tagName + ' ' + (e.id || e.getAttribute('name') || e.className) + ': ' + box;
      });
  window.moved = (before) => places().filter((place, k) => place !== before[k]);
  window.readout = (term) => {
    const cells = [...document.querySelectorAll('#details tycho-readouts')].flatMap((g) => [...g.shadowRoot.querySelectorAll('div')]);
    const cell = cells.find((c) => c.querySelector('dt span')?.textContent === term);
    const info = cell.querySelector('tycho-info');
    const tip = info && getComputedStyle(info).visibility !== 'hidden' ? info.getAttribute('text') : null;
    const box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round).join(' '); };
    return { value: cell.querySelector('dd').textContent.trim(), tip, place: box(cell.querySelector('dt')) + ' / ' + box(cell.querySelector('dd')) };
  };
  await settle();
})()`;

describe.skipIf(chromePath === null || !fullSite)('the bifurcations, the pieces, the ends, and the maps of release 2026.12 in the catalog tool', () => {
  let chrome: Chrome;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
      if (!path.startsWith(PREFIX)) return void res.writeHead(404).end();
      let file = join(built, path.slice(PREFIX.length));
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
      if (!file.startsWith(built) || !existsSync(file)) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
    await chrome.send('Network.enable');
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: HOOKS });
  }, 60_000);

  afterAll(async () => {
    await chrome?.close();
    await new Promise((resolve) => server?.close(resolve));
  });

  const run = <T>(code: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${code} })()`);
  const errors = (): Promise<string[]> => chrome.evaluate<string[]>(`[...__errors.splice(0), document.querySelector('#status').textContent].filter(Boolean)`);

  async function press(x: number, y: number, phone: boolean): Promise<void> {
    if (phone) {
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    }
    await run('await settle();');
  }

  const PAGES = [
    { name: 'the tool served under a path prefix', offline: false, url: () => `${origin}${PREFIX}catalog/` },
    { name: 'the tool saved as HTML and opened offline', offline: true, url: () => `file://${saved}` },
  ];

  for (const page of PAGES) {
    for (const { name, width, height, phone } of SIZES) {
      describe(`${page.name}, on ${name}`, () => {
        beforeAll(async () => {
          await chrome.send('Network.emulateNetworkConditions', { offline: page.offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
          await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
          await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
          await chrome.send('Page.navigate', { url: page.url() });
          await chrome.evaluate(READY);
        }, 120_000);

        afterAll(async () => {
          await chrome.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
        });

        it('marks the bifurcations of a branch on the parameter panel, and a mark opens its explanation', async () => {
          const seen = await run<{ count: number; marks: number; tips: string[]; x: number; y: number; tip: string }>(`
            await show('halo', '1', 'N');
            catalogPage.ui.chart.scrollIntoView({ block: 'center' });
            await settle();
            const marks = [...document.querySelectorAll('.marks .mark')].filter((m) => !m.classList.contains('covered') && m.getClientRects().length > 0);
            const box = (m) => m.getBoundingClientRect();
            const inside = marks.filter((m) => box(m).left >= 0 && box(m).right <= innerWidth && box(m).top >= 0 && box(m).bottom <= innerHeight);
            const mark = inside[0];
            return {
              count: catalogPage.slot.branch.bifurcations.length,
              marks: marks.length,
              tips: marks.map((m) => m.dataset.tip),
              x: box(mark).left + box(mark).width / 2,
              y: box(mark).top + box(mark).height / 2,
              tip: mark.dataset.tip,
            };`);
          expect(seen.count).toBeGreaterThan(0);
          expect(seen.marks).toBeGreaterThan(0);
          for (const tip of seen.tips) expect(tip).toMatch(/bifurcation|collision/i);
          const before = await run<string[]>('return places();');
          await press(seen.x, seen.y, phone);
          const tip = await run<{ hidden: boolean; text: string; moved: string[] }>(
            `const t = document.querySelector('#tycho-tip'); return { hidden: t.hidden, text: t.textContent, moved: moved(${JSON.stringify(before)}) };`,
          );
          expect(tip).toEqual({ hidden: false, text: seen.tip, moved: [] });
          await run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); scrollTo(0, 0); await settle();`);
          expect(await errors()).toEqual([]);
        });

        it('draws a branch of more than one piece on the parameter panel as separate lines, without a line across a gap', async () => {
          const seen = await run<{ pieces: number[]; readout: string; across: number; within: number }>(`
            await show('dpo');
            const { ui, slot } = catalogPage;
            ui.chart.scrollIntoView({ block: 'center' });
            await settle();
            const g = ui.chart.getContext('2d');
            const lines = [];
            let pen = null;
            const moveTo = g.moveTo, lineTo = g.lineTo;
            g.moveTo = function (x, y) { pen = [x, y]; return moveTo.call(this, x, y); };
            g.lineTo = function (x, y) { if (pen) lines.push([...pen, x, y]); pen = [x, y]; return lineTo.call(this, x, y); };
            await set(control('chart-x'), control('chart-x').value);
            delete g.moveTo;
            delete g.lineTo;
            const spot = (i) => { const k = ui.hits.members.indexOf(i); return [ui.hits.px[k], ui.hits.py[k]]; };
            const joined = (i, j) => lines.filter(([a, b, c, d]) => a === spot(i)[0] && b === spot(i)[1] && c === spot(j)[0] && d === spot(j)[1]).length;
            const pieces = slot.branch.pieces;
            scrollTo(0, 0);
            return {
              pieces,
              readout: readout('gaps').value,
              across: pieces.reduce((n, p) => n + joined(p - 1, p), 0),
              within: pieces.filter((p) => !pieces.includes(p + 1)).reduce((n, p) => n + Math.min(1, joined(p, p + 1)), 0),
            };`);
          expect(seen.pieces.length).toBeGreaterThan(0);
          expect(seen.readout).toBe(String(seen.pieces.length));
          expect(seen.across).toBe(0);
          expect(seen.within).toBe(seen.pieces.filter((p) => !seen.pieces.includes(p + 1)).length);
          expect(await errors()).toEqual([]);
        });

        it('has a tip in END for the reason of every end of every branch', async () => {
          const seen = await run<{ reasons: string[]; missing: string[] }>(`
            const reasons = [...new Set([...catalogPage.catalog.records.values()].flatMap((r) => r.ends ?? []).filter(Boolean).map((e) => e.reason))];
            return { reasons, missing: reasons.filter((reason) => !(reason in catalogPage.END)) };`);
          expect(seen.reasons.length).toBeGreaterThan(5);
          expect(seen.missing).toEqual([]);
        });

        it('shows how a branch ends, with its explanation when the data give one, and keeps the place of the info icon when they do not', async () => {
          const seen = await run<Record<string, { value: string; tip: string | null; place: string }[]>>(`
            await show('halo', '1', 'N');
            const halo = [readout('first member'), readout('last member')];
            await show('axial', '1');
            const axial = [readout('first member'), readout('last member')];
            return { halo, axial };`);
          expect(seen.halo![0]!.value).toBe('surface of the secondary');
          expect(seen.halo![0]!.tip).toBe("JPL's end member passes below the surface of the secondary");
          expect(seen.halo![1]!.value).toBe('returned to the family');
          expect(seen.axial!.map(({ value, tip }) => ({ value, tip }))).toEqual([
            { value: '', tip: null },
            { value: '', tip: null },
          ]);
          expect(seen.axial!.map((x) => x.place)).toEqual(seen.halo!.map((x) => x.place));
          expect(await errors()).toEqual([]);
        });

        it('draws the Earth and the Moon with their maps when the camera is near them', async () => {
          const seen = await run<{ textured: number[]; maps: string[]; textures: string[] }>(`
            await show('halo', '1', 'N');
            const v = document.querySelector('tycho-viewer');
            const frame = () => new Promise((r) => requestAnimationFrame(r));
            const panel = [...v.renderer.panels.values()].find((p) => [...p.draws.values()].some((d) => d.trueSize));
            const draws = [...panel.draws.values()].filter((d) => d.trueSize);
            await Promise.all(draws.map((d) => d.ready));
            const textured = [];
            for (const d of draws) {
              const at = d.at.clone().multiply(panel.scene.scale);
              panel.controls.target.copy(at);
              panel.camera.position.copy(at).x += 4 * Math.hypot(...d.axes[0]);
              panel.controls.update();
              v.renderer.onChange();
              await frame();
              await d.mapsReady();
              for (let k = 0; k < 240 && d.sphere.uniforms.textured.value < 1; k++) await frame();
              textured.push(d.sphere.uniforms.textured.value);
            }
            return {
              textured,
              maps: [...catalogPage.catalog.maps.keys()].sort(),
              textures: catalogPage.catalog.textures('earth-moon').sort(),
            };`);
          expect(seen.textured).toEqual([1, 1]);
          expect(seen.textures.length).toBe(2);
          expect(seen.maps).toEqual(expect.arrayContaining(seen.textures));
          expect(await errors()).toEqual([]);
        });

        it('keeps every part in its place when a branch with marks and ends gives way to one without, and to one of more than one piece', async () => {
          const moves = await run<string[]>(`
            await show('halo', '1', 'N');
            const before = places();
            const out = [];
            const check = (what) => out.push(...moved(before).map((place) => what + ': ' + place));
            await show('axial', '1');
            check('a branch without marks or ends');
            await show('dpo');
            check('a branch of two pieces');
            await show('halo', '1', 'N');
            check('the branch again');
            return out;`);
          expect(moves).toEqual([]);
          expect(await errors()).toEqual([]);
        });

        if (page.offline)
          it('fetches nothing from the network', async () => {
            const requests = await run<string[]>(
              `return performance.getEntriesByType('resource').map((e) => e.name).filter((n) => !n.startsWith('data:') && !n.startsWith('blob:'));`,
            );
            expect(requests).toEqual([]);
          });
      });
    }
  }
});
