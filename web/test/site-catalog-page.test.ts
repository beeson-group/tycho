import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const built = join(root, 'site/_build');
const chromePath = findChrome();
const fullSite = existsSync(join(built, 'catalog/index.html'));
const buildable = fullSite || (existsSync(join(root, 'web/dist/tycho.js')) && spawnSync('uv', ['--version']).status === 0);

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
    if (Date.now() - t0 > 30000) throw new Error('the page did not load: ' + __errors.join(' | ') + document.body.innerText.slice(0, 300));
    await new Promise((r) => setTimeout(r, 50));
  }
  window.settle = async () => {
    await catalogPage.idle();
    for (let k = 0; k < 4; k++) await new Promise((r) => requestAnimationFrame(r));
  };
  window.set = async (control, value) => {
    control.value = String(value);
    for (const type of control.tagName === 'SELECT' ? ['change'] : control.type === 'range' ? ['input'] : ['input', 'change']) {
      control.dispatchEvent(new Event(type, { bubbles: true }));
    }
    await settle();
  };
  window.control = (name) => document.querySelector('[name=' + name + ']');
  window.places = () =>
    [...document.querySelectorAll('.site *, #first *')]
      .filter((e) => !e.closest('dd, option, .count, #settings, .marks, .fill, .bins i') && e.tagName !== 'TYCHO-VIEWER')
      .map((e) => {
        const r = e.getBoundingClientRect();
        const box = e.getClientRects().length === 0 ? 'not drawn' : [r.left, r.top + scrollY, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(' ');
        return e.tagName + ' ' + (e.id || e.getAttribute('name') || e.className) + ': ' + box;
      });
  window.moved = (before) => places().filter((place, k) => place !== before[k]);
  window.blobs = () => performance.getEntriesByType('resource').filter((e) => e.name.includes('/blob/')).map((e) => e.name);
  await settle();
})()`;

describe.skipIf(chromePath === null || !buildable)('the catalog tool of the site, served under a path prefix', () => {
  let chrome: Chrome;
  let server: Server;
  let origin: string;
  let site: string;
  let scratch: string | null = null;
  const listen = async (made: Server): Promise<string> => {
    await new Promise<void>((resolve) => made.listen(0, '127.0.0.1', resolve));
    const address = made.address();
    return `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
  };

  beforeAll(async () => {
    site = built;
    if (!fullSite) {
      scratch = mkdtempSync(join(tmpdir(), 'tycho-site-'));
      site = join(scratch, 'site');
      execFileSync('uv', ['run', 'python', 'site/build.py', '--sample', '--out', site], { cwd: root, stdio: 'pipe' });
    }
    server = createServer((req, res) => {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
      if (!path.startsWith(PREFIX)) return void res.writeHead(404).end();
      let file = join(site, path.slice(PREFIX.length));
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
      if (!file.startsWith(site) || !existsSync(file)) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
    });
    origin = await listen(server);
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

  for (const { name, width, height, phone } of SIZES) {
    describe(`on ${name}`, () => {
      beforeAll(async () => {
        await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
        await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
        await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
        await chrome.evaluate(READY);
      }, 60_000);

      it('draws the first branch from its one blob, without an error, a failed request, a sideways scroll, or a request to another origin', async () => {
        const seen = await run<{ drawn: boolean; wide: number; requests: string[]; failed: string[]; blobs: string[]; box: number[] }>(`
          const v = document.querySelector('tycho-viewer');
          const box = v.getBoundingClientRect();
          const fetched = performance.getEntriesByType('resource');
          return {
            drawn: v.state !== undefined && catalogPage.drawn.positions.length > 0,
            box: [box.width, box.height],
            wide: document.documentElement.scrollWidth - innerWidth,
            requests: [location.href, ...fetched.map((e) => e.name)],
            failed: fetched.filter((e) => e.responseStatus >= 400).map((e) => e.name),
            blobs: blobs(),
          };`);
        expect(await errors()).toEqual([]);
        expect(seen.drawn).toBe(true);
        expect(Math.min(...seen.box)).toBeGreaterThan(200);
        expect(seen.wide).toBeLessThanOrEqual(0);
        expect(seen.failed).toEqual([]);
        expect(seen.blobs.length).toBe(1);
        expect(seen.requests.filter((url) => !url.startsWith(`${origin}${PREFIX}`) && !url.startsWith('data:'))).toEqual([]);
      });

      it('links the current member to its page on the object tool, and saves the tool as HTML from a link with the size of the file', async () => {
        const seen = await run<{ link: string; address: string; single: string; text: string; status: number }>(`
          const { catalog, slot } = catalogPage;
          const single = document.querySelector('.site a[download]');
          return {
            link: document.querySelector('#member [data-value=object] a').getAttribute('href'),
            address: catalog.address(slot.record.key, slot.member),
            single: single.href,
            text: single.textContent,
            status: (await fetch(single.href, { method: 'HEAD' })).status,
          };`);
        expect(seen.link).toBe(`../o/#${seen.address}`);
        expect(seen.address).toMatch(/^[0-9a-z]{32}@2026\.12\/earth-moon\/halo\/L1\/N$/);
        expect(seen.text).toMatch(/^Save as HTML, [0-9.]+ MB$/);
        expect(seen.single).toBe(`${origin}${PREFIX}catalog/periodic-orbit-catalog.html`);
        expect(seen.status).toBe(200);
      });

      it('fetches the blobs of the drawn members of a branch and of the branches that it bifurcates into when the branch is first shown, and not again', async () => {
        const seen = await run<{
          after: number;
          again: number;
          missing: number;
          key: string;
          count: number;
          fetched: string[];
          drawn: { blob: string; count: number };
        }>(`
          const first = blobs().length;
          const before = new Set(blobs().map((url) => url.split('/').pop()));
          await set(control('family'), 'lyapunov');
          const after = blobs().length - first;
          await set(control('family'), 'halo');
          await set(control('family'), 'lyapunov');
          const { catalog, slot } = catalogPage;
          const manifest = await (await fetch(catalog.release.name + '/manifest.json')).json();
          const drawn = (key) => manifest.branches.find((b) => b.path === key).drawn;
          const needed = new Set(catalog.drawnWith(slot.record.key).map((key) => drawn(key).blob + '.tyd'));
          return {
            after,
            again: blobs().length - first,
            missing: [...needed].filter((name) => !before.has(name)).length,
            key: slot.record.key,
            count: slot.branch.count,
            fetched: blobs().slice(first),
            drawn: drawn(slot.record.key),
          };`);
        expect(await errors()).toEqual([]);
        expect(seen).toMatchObject({ key: 'earth-moon/lyapunov/L1', count: seen.drawn.count });
        expect(seen.after).toBe(seen.missing);
        expect(seen.again).toBe(seen.after);
        expect(seen.fetched.some((url) => url.endsWith(`/blob/${seen.drawn.blob}.tyd`))).toBe(true);
        expect(seen.count).toBeGreaterThan(1);
      });

      it('keeps every part in its place when a branch is loaded, a member is picked, a filter is set, or the units and the coloring change', async () => {
        const moves = await run<string[]>(`
          await set(control('family'), 'halo');
          await set(control('libr'), '1');
          await set(control('branch'), 'N');
          const before = places();
          const out = [];
          const check = (what) => out.push(...moved(before).map((place) => what + ': ' + place));
          await set(control('branch'), 'S');
          check('the southern branch');
          await set(control('family'), 'vertical');
          check('a family without branches');
          await set(control('family'), 'halo');
          await set(control('libr'), '1');
          await set(control('branch'), 'N');
          for (const at of [0, Number(control('member').max)]) {
            await set(control('member'), at);
            check('member ' + at);
          }
          control('previous').click();
          await settle();
          check('the previous member');
          await set(control('jacobi-lowest'), catalogPage.slot.branch.jacobi[2]);
          check('a filter');
          await set(control('jacobi-lowest'), '');
          for (const id of ['km', 'du']) {
            const unit = document.querySelector('#units input[value=' + id + ']');
            unit.checked = true;
            unit.dispatchEvent(new Event('change', { bubbles: true }));
            await settle();
            check('the units ' + id);
          }
          await set(control('color'), 'stability');
          check('the coloring');
          await set(control('color'), 'jacobi');
          return out;`);
        expect(await errors()).toEqual([]);
        expect(moves).toEqual([]);
      });
    });
  }
});
