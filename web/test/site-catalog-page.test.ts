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

const LATE = 3000;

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
      .filter((e) => !e.closest('dd, option, .count, #settings, .send, .marks, .fill, .bins i') && e.tagName !== 'TYCHO-VIEWER')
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
  let late: Server;
  const asked: string[] = [];
  const origins = { answering: '', late: '', hanging: '', refused: '' };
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
    late = createServer((req, res) => void setTimeout(() => res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>'), LATE));
    origins.late = await listen(late);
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
    for (const made of [answering, late, hanging]) {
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
    const appeared = (wait: number) =>
      run<boolean>(`
        const t0 = Date.now();
        while (document.querySelector('#title .send') === null) {
          if (Date.now() - t0 > ${wait}) return false;
          await new Promise((r) => setTimeout(r, 50));
        }
        await settle();
        return true;`);
    const usable = () =>
      run<boolean>(`
        const at = catalogPage.slot.position;
        await set(control('member'), at === 0 ? 1 : 0);
        return catalogPage.slot.position !== at && document.querySelector('tycho-viewer').state !== undefined;`);
    const row = `
      const box = (e) => e.getBoundingClientRect();
      const title = box(document.querySelector('#title'));
      const h1 = box(document.querySelector('#title h1'));
      const send = box(document.querySelector('#title .send'));
      const cog = box(document.querySelector('button[name=settings]'));
      const inRow = (r) => r.top >= title.top && r.bottom <= title.bottom;
      const lines = Math.round(h1.height / parseFloat(getComputedStyle(document.querySelector('#title h1')).lineHeight));
      const fits = { order: h1.right <= send.left && send.right <= cog.left, inRow: inRow(h1) && inRow(send) && inRow(cog), lines };`;
    const keys: Record<string, [string, number, string?]> = {
      Enter: ['Enter', 13, '\r'],
      Space: [' ', 32, ' '],
      ArrowDown: ['ArrowDown', 40],
      ArrowUp: ['ArrowUp', 38],
      Escape: ['Escape', 27],
      Tab: ['Tab', 9],
    };
    const press = async (code: string, modifiers = 0) => {
      const [key, windowsVirtualKeyCode, text] = keys[code]!;
      await chrome.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode, text, modifiers });
      await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode, modifiers });
    };

    it('are not made, and nothing is requested, in a page without data-private-pages', async () => {
      const before = asked.length;
      await open(null);
      const elsewhere = await run<string[]>(
        `return performance.getEntriesByType('resource').map((e) => e.name).filter((name) => !name.startsWith(location.origin) && !name.startsWith('data:'));`,
      );
      expect(await appeared(500)).toBe(false);
      expect(elsewhere).toEqual([]);
      expect(asked.length).toBe(before);
      expect(await errors()).toEqual([]);
    }, 60_000);

    it('are not made, and nothing is said, when the address of the private pages refuses the request', async () => {
      await open(`${origins.refused}/pages/`);
      expect(await appeared(1000)).toBe(false);
      expect(await errors()).toEqual([]);
    }, 60_000);

    it('are not made, and the page is drawn and usable, while the address of the private pages never answers', async () => {
      await open(`${origins.hanging}/pages/`);
      expect(await usable()).toBe(true);
      expect(await appeared(LATE + 1000)).toBe(false);
      expect(await errors()).toEqual([]);
    }, 60_000);

    for (const size of SIZES) {
      it(`on ${size.name}, appear in the title row when the answer comes after the page is drawn, without moving another part`, async () => {
        const start = Date.now();
        await open(`${origins.late}/pages/`, size);
        const early = await run<boolean>(`return document.querySelector('#title .send') === null;`);
        expect(early).toBe(true);
        expect(await usable()).toBe(true);
        await run(`window.__before = places();`);
        expect(await appeared(LATE + 10_000)).toBe(true);
        expect(Date.now() - start).toBeGreaterThanOrEqual(LATE);
        const seen = await run<{ moved: string[]; fits: unknown }>(`${row} return { moved: moved(__before), fits };`);
        expect(seen).toEqual({ moved: [], fits: { order: true, inRow: true, lines: 1 } });
        expect(await errors()).toEqual([]);
      }, 60_000);
    }

    it('fit the Send button with its text and its info icon into the title row of a phone 320 px wide', async () => {
      await open(`${origins.answering}/pages/`, { name: 'a narrow phone', width: 320, height: 640, phone: true });
      expect(await appeared(5000)).toBe(true);
      const seen = await run<unknown>(`${row}
        const button = document.querySelector('button[name=send]');
        return { fits, text: button.textContent, wide: document.documentElement.scrollWidth - innerWidth };`);
      expect(seen).toEqual({ fits: { order: true, inRow: true, lines: 1 }, text: 'Send', wide: 0 });
      expect(await errors()).toEqual([]);
    }, 60_000);

    it('disable a page whose link would be longer than LINK_LIMIT', async () => {
      await open(`${origins.answering}/${'x'.repeat(1800)}/`);
      expect(await appeared(5000)).toBe(true);
      const seen = await run<unknown>(`
        await set(control('family'), 'lyapunov');
        return {
          items: [...document.querySelectorAll('#send-menu a')].map((a) => [a.getAttribute('href'), a.getAttribute('aria-disabled')]),
          button: document.querySelector('button[name=send]').disabled,
        };`);
      expect(seen).toEqual({
        items: [
          [null, 'true'],
          [null, 'true'],
        ],
        button: true,
      });
      expect(await errors()).toEqual([]);
    }, 60_000);

    for (const size of SIZES) {
      describe(`on ${size.name}, when the address of the private pages answers`, () => {
        beforeAll(async () => {
          const before = asked.length;
          await open(`${origins.answering}/pages/`, size);
          expect(await appeared(5000)).toBe(true);
          expect(asked.slice(before)).toEqual(['/pages/']);
        }, 60_000);

        it('are one Send button with its info icon left of the cog, with a closed menu, a one-line title, and no sideways scroll', async () => {
          const seen = await run<unknown>(`${row}
            const button = document.querySelector('#title .send button[name=send]');
            const menu = document.querySelector('#title .send [role=menu]');
            return {
              fits,
              wide: document.documentElement.scrollWidth - innerWidth,
              before: document.querySelector('#title .send').nextElementSibling.getAttribute('name'),
              button: [button.textContent, button.getAttribute('aria-haspopup'), button.getAttribute('aria-expanded'), button.querySelector('.i-send') !== null],
              info: document.querySelector('#title .send .info') !== null,
              menu: menu.hidden,
              items: [...menu.children].map((a) => [a.tagName, a.getAttribute('role'), a.textContent]),
            };`);
          expect(seen).toEqual({
            fits: { order: true, inRow: true, lines: 1 },
            wide: 0,
            before: 'settings',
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

        it('open the menu below the button and inside the window with a click, without moving a part, and close it with a click outside or a chosen item', async () => {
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
              across: m.left >= 0 && m.right <= document.documentElement.clientWidth,
              down: m.top >= 0 && m.bottom <= document.documentElement.clientHeight,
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
              across: true,
              down: true,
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
          const state = () =>
            run<[string, string]>(
              `return [document.querySelector('button[name=send]').getAttribute('aria-expanded'), document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent];`,
            );
          await run(`await set(control('family'), 'lyapunov'); document.querySelector('button[name=send]').focus();`);
          await press('Enter');
          expect(await state()).toEqual(['true', 'Astrodynamics slingshot']);
          await press('ArrowDown');
          expect(await state()).toEqual(['true', 'Periodic orbit sketch']);
          await press('ArrowDown');
          expect(await state()).toEqual(['true', 'Astrodynamics slingshot']);
          await press('ArrowUp');
          expect(await state()).toEqual(['true', 'Periodic orbit sketch']);
          await press('Escape');
          expect(await state()).toEqual(['false', 'Send']);
          await press('Space');
          expect(await state()).toEqual(['true', 'Astrodynamics slingshot']);
          await press('Tab');
          expect((await state())[0]).toBe('false');
          expect(await errors()).toEqual([]);
        });

        it('keep one popup open at a time, and close only the open one with Escape, returning the focus to its button', async () => {
          const state = () =>
            run<[string, string, string]>(`return [
              document.querySelector('button[name=settings]').getAttribute('aria-expanded'),
              document.querySelector('button[name=send]').getAttribute('aria-expanded'),
              document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent,
            ];`);
          await run(`await set(control('family'), 'lyapunov'); document.querySelector('button[name=settings]').focus();`);
          await press('Enter');
          expect(await state()).toEqual(['true', 'false', 'Settings']);
          await press('Tab', 8);
          expect((await state())[2]).toBe('About sending');
          await press('Tab', 8);
          expect((await state())[2]).toBe('Send');
          await press('Enter');
          expect(await state()).toEqual(['false', 'true', 'Astrodynamics slingshot']);
          await press('Escape');
          expect(await state()).toEqual(['false', 'false', 'Send']);
          await run(`document.querySelector('button[name=send]').click(); document.querySelector('button[name=settings]').click();`);
          expect((await state()).slice(0, 2)).toEqual(['true', 'false']);
          await press('Escape');
          expect(await state()).toEqual(['false', 'false', 'Settings']);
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
