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
new MutationObserver((records, observer) => {
  const member = document.querySelector('#member');
  if (member === null) return;
  window.__sendAtFirst = member.querySelector('.send') !== null;
  observer.disconnect();
}).observe(document, { childList: true, subtree: true });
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
      .filter((e) => !e.closest('dd, option, .count, #settings, #send-menu, .marks, .fill, .bins i') && e.tagName !== 'TYCHO-VIEWER')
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
  let privatePages: string | null = null;
  let answering: Server;
  let hanging: Server;
  const asked: string[] = [];
  const origins = { answering: '', hanging: '', refused: '' };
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
      let body = readFileSync(file);
      if (extname(file) === '.html') {
        const pages = privatePages === null ? '' : ` data-private-pages="${privatePages}"`;
        body = Buffer.from(body.toString('utf8').replace(/ data-private-pages="[^"]*"/, pages));
      }
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
    });
    origin = await listen(server);
    answering = createServer((req, res) => {
      asked.push(req.url ?? '');
      res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>');
    });
    origins.answering = await listen(answering);
    hanging = createServer(() => {});
    origins.hanging = await listen(hanging);
    const closed = createServer();
    origins.refused = await listen(closed);
    await new Promise((resolve) => closed.close(resolve));
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: HOOKS });
  }, 180_000);

  afterAll(async () => {
    await chrome?.close();
    await new Promise((resolve) => server?.close(resolve));
    for (const made of [answering, hanging]) {
      made?.closeAllConnections();
      await new Promise((resolve) => made?.close(resolve));
    }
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

      it('links the current member to its page on the object tool, and offers the single-file page with its size', async () => {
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
        expect(seen.text).toMatch(/^Single-file page, [0-9.]+ MB$/);
        expect(seen.single).toBe(`${origin}${PREFIX}catalog/periodic-orbit-catalog.html`);
        expect(seen.status).toBe(200);
      });

      it('fetches the blob of a branch when the branch is first shown, and not again', async () => {
        const seen = await run<{ after: number; again: number; key: string; count: number }>(`
          const first = blobs().length;
          await set(control('family'), 'lyapunov');
          const after = blobs().length - first;
          await set(control('family'), 'halo');
          await set(control('family'), 'lyapunov');
          return { after, again: blobs().length - first, key: catalogPage.slot.record.key, count: catalogPage.slot.branch.count };`);
        expect(await errors()).toEqual([]);
        expect(seen).toMatchObject({ after: 1, again: 1, key: 'earth-moon/lyapunov/L1' });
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

  describe('the Send button and its menu, which send the current member to the private pages of the group', () => {
    const open = async (pages: string | null, { width, height, phone } = SIZES[0]!) => {
      privatePages = pages;
      await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
      await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
      await chrome.evaluate(READY);
    };
    const shown = () =>
      run<{ row: boolean; parts: number }>(
        `return { row: document.querySelector('#member .send') !== null, parts: document.querySelector('#member').children.length };`,
      );

    it('are not made, and nothing is requested, in a page without data-private-pages', async () => {
      const before = asked.length;
      await open(null);
      const elsewhere = await run<string[]>(
        `return performance.getEntriesByType('resource').map((e) => e.name).filter((name) => !name.startsWith(location.origin) && !name.startsWith('data:'));`,
      );
      expect(await shown()).toEqual({ row: false, parts: 2 });
      expect(elsewhere).toEqual([]);
      expect(asked.length).toBe(before);
      expect(await errors()).toEqual([]);
    }, 60_000);

    for (const outcome of ['refused', 'hanging'] as const) {
      it(`are not made, and nothing is said, when the address of the private pages is ${outcome}`, async () => {
        await open(`${origins[outcome]}/pages/`);
        expect(await shown()).toEqual({ row: false, parts: 2 });
        expect(await errors()).toEqual([]);
      }, 60_000);
    }

    for (const size of SIZES) {
      describe(`on ${size.name}, when the address of the private pages answers`, () => {
        beforeAll(async () => {
          const before = asked.length;
          await open(`${origins.answering}/pages/`, size);
          expect(asked.slice(before)).toEqual(['/pages/']);
        }, 60_000);

        it('are one Send button with a closed menu in the member panel from its first layout, without an error or a sideways scroll', async () => {
          const seen = await run<unknown>(`
            const button = document.querySelector('#member .send button[name=send]');
            const menu = document.querySelector('#member .send [role=menu]');
            return {
              first: window.__sendAtFirst,
              wide: document.documentElement.scrollWidth - innerWidth,
              button: [button.textContent, button.getAttribute('aria-haspopup'), button.getAttribute('aria-expanded'), button.querySelector('.i-send') !== null],
              info: document.querySelector('#member .send .info') !== null,
              menu: menu.hidden,
              items: [...menu.children].map((a) => [a.tagName, a.getAttribute('role'), a.textContent]),
            };`);
          expect(await shown()).toEqual({ row: true, parts: 3 });
          expect(seen).toEqual({
            first: true,
            wide: 0,
            button: ['Send', 'menu', 'false', true],
            info: true,
            menu: true,
            items: [
              ['A', 'menuitem', 'Astrodynamics slingshot'],
              ['A', 'menuitem', 'Periodic orbit sketch'],
            ],
          });
          expect(await errors()).toEqual([]);
        });

        it('link a planar member to both pages with the object that the object tool shows, and are disabled for a spatial member', async () => {
          const seen = await run<{ planar: { href: string }[]; spatial: unknown[]; same: boolean[]; ids: string[][]; button: boolean[] }>(`
            const links = () => [...document.querySelectorAll('#send-menu a')].map((a) => ({
              href: a.getAttribute('href'),
              target: a.getAttribute('target'),
              rel: a.getAttribute('rel'),
              disabled: a.getAttribute('aria-disabled'),
            }));
            const button = document.querySelector('button[name=send]');
            await set(control('family'), 'lyapunov');
            const { catalog, slot } = catalogPage;
            const address = catalog.address(slot.record.key, slot.member);
            const found = await tycho.lookup(address, { catalog: new URL('../catalog/', location.href).href });
            const planar = links();
            const enabled = button.disabled;
            const decoded = await Promise.all(planar.map((link) => tycho.decodeLink(link.href)));
            await set(control('family'), 'halo');
            return {
              planar,
              spatial: links(),
              button: [enabled, button.disabled],
              same: decoded.map((objects) => objects.length === 1 && JSON.stringify(objects[0]) === JSON.stringify(found.object)),
              ids: decoded.map((objects) => [tycho.identifier(objects[0]), address.slice(0, 32)]),
            };`);
          const pages = `${origins.answering}/pages/`;
          expect(seen.planar.map((link) => ({ ...link, href: link.href.slice(0, link.href.indexOf('#tyo=') + 5) }))).toEqual([
            { href: `${pages}astrodynamics-slingshot.html#tyo=`, target: '_blank', rel: 'noopener', disabled: null },
            { href: `${pages}periodic-orbit-sketch.html#tyo=`, target: '_blank', rel: 'noopener', disabled: null },
          ]);
          expect(seen.same).toEqual([true, true]);
          for (const [decoded, address] of seen.ids) expect(decoded).toBe(address);
          expect(seen.spatial).toEqual([
            { href: null, target: '_blank', rel: 'noopener', disabled: 'true' },
            { href: null, target: '_blank', rel: 'noopener', disabled: 'true' },
          ]);
          expect(seen.button).toEqual([false, true]);
          expect(await errors()).toEqual([]);
        });

        it('open the menu below the button with a click, without moving a part, and close it with a click outside or a chosen item', async () => {
          const seen = await run<unknown>(`
            await set(control('family'), 'lyapunov');
            const button = document.querySelector('button[name=send]');
            const menu = document.querySelector('#send-menu');
            const before = places();
            button.click();
            await settle();
            const b = button.getBoundingClientRect();
            const m = menu.getBoundingClientRect();
            const opened = {
              expanded: button.getAttribute('aria-expanded'),
              shown: !menu.hidden,
              focus: document.activeElement.textContent,
              below: m.top >= b.bottom,
              aligned: Math.abs(m.left - b.left) < 0.5 || Math.abs(m.right - b.right) < 0.5,
              inside: m.left >= 0 && m.right <= document.documentElement.clientWidth,
              heights: [...menu.children].map((a) => a.getBoundingClientRect().height >= 36),
              moved: moved(before),
            };
            document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            const outside = [menu.hidden, button.getAttribute('aria-expanded')];
            button.click();
            addEventListener('click', (event) => event.preventDefault(), { once: true });
            menu.children[1].click();
            return { opened, outside, chosen: [menu.hidden, button.getAttribute('aria-expanded')], after: moved(before) };`);
          expect(seen).toEqual({
            opened: {
              expanded: 'true',
              shown: true,
              focus: 'Astrodynamics slingshot',
              below: true,
              aligned: true,
              inside: true,
              heights: [true, true],
              moved: [],
            },
            outside: [true, 'false'],
            chosen: [true, 'false'],
            after: [],
          });
          expect(await errors()).toEqual([]);
        });

        it('open the menu with Enter or Space, move between items with the arrows, and close it with Escape or Tab', async () => {
          const keys: Record<string, [string, number, string?]> = {
            Enter: ['Enter', 13, '\r'],
            Space: [' ', 32, ' '],
            ArrowDown: ['ArrowDown', 40],
            ArrowUp: ['ArrowUp', 38],
            Escape: ['Escape', 27],
            Tab: ['Tab', 9],
          };
          const state = () =>
            run<[string, string]>(`return [document.querySelector('button[name=send]').getAttribute('aria-expanded'), document.activeElement.textContent];`);
          const press = async (code: string) => {
            const [key, windowsVirtualKeyCode, text] = keys[code]!;
            await chrome.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode, text });
            await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
            return state();
          };
          await run(`await set(control('family'), 'lyapunov'); document.querySelector('button[name=send]').focus();`);
          expect(await press('Enter')).toEqual(['true', 'Astrodynamics slingshot']);
          expect(await press('ArrowDown')).toEqual(['true', 'Periodic orbit sketch']);
          expect(await press('ArrowDown')).toEqual(['true', 'Astrodynamics slingshot']);
          expect(await press('ArrowUp')).toEqual(['true', 'Periodic orbit sketch']);
          expect(await press('Escape')).toEqual(['false', 'Send']);
          expect(await press('Space')).toEqual(['true', 'Astrodynamics slingshot']);
          expect((await press('Tab'))[0]).toBe('false');
          expect(await errors()).toEqual([]);
        });

        it('keep every part in its place when a member is picked and when a planar member follows a spatial one', async () => {
          const moves = await run<string[]>(`
            await set(control('family'), 'halo');
            await set(control('libr'), '1');
            await set(control('branch'), 'N');
            const before = places();
            const out = [];
            const check = (what) => out.push(...moved(before).map((place) => what + ': ' + place));
            for (const at of [0, Number(control('member').max)]) {
              await set(control('member'), at);
              check('spatial member ' + at);
            }
            await set(control('family'), 'lyapunov');
            check('a planar family');
            for (const at of [0, Number(control('member').max)]) {
              await set(control('member'), at);
              check('planar member ' + at);
            }
            await set(control('family'), 'halo');
            check('a spatial family');
            return out;`);
          expect(moves).toEqual([]);
          expect(await errors()).toEqual([]);
        });
      });
    }
  });
});
