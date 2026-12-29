import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { chromeArgs } from '../scripts/chrome.mjs';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const built = join(root, 'observer/_build');
const chromePath = findChrome();
const fullObserver = existsSync(join(built, 'catalog/index.html'));
const buildable = fullObserver || (existsSync(join(root, 'web/dist/tycho.js')) && spawnSync('uv', ['--version']).status === 0);

const PREFIX = '/tycho/';
const TYPES: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json' };

const HOOKS = `window.__beforeunload = 0;
const add = window.addEventListener.bind(window);
window.addEventListener = (type, ...rest) => {
  if (type === 'beforeunload') __beforeunload++;
  return add(type, ...rest);
};
add('pageshow', (event) => {
  window.__persisted = event.persisted;
  sessionStorage.setItem('shows', String(Number(sessionStorage.getItem('shows') ?? 0) + 1));
});
if (sessionStorage.getItem('late') !== null) {
  const wait = window.setTimeout.bind(window);
  window.setTimeout = (run, ms, ...rest) => wait(run, ms === 10000 ? 500 : ms, ...rest);
  indexedDB.open = () => ({});
}`;

const READY = `(async () => {
  const t0 = Date.now();
  while (!window.catalogPage || !document.querySelector('tycho-viewer')?.state) {
    if (Date.now() - t0 > 30000) throw new Error('the page did not load: ' + document.body.innerText.slice(0, 300));
    await new Promise((r) => setTimeout(r, 50));
  }
  await catalogPage.idle();
})()`;

const STATE = `(() => {
  const { slot, view } = catalogPage;
  const value = (name) => document.querySelector('[name=' + name + ']').value;
  return {
    key: slot.record.key,
    member: slot.member,
    count: view.count,
    colormapVariable: view.colormapVariable,
    controls: [value('family'), value('preview'), value('color')],
    position: document.querySelector('tycho-member-strip').shadowRoot.querySelector('tycho-slider').value,
  };
})()`;

const disabled = (feature: string) => {
  const features = chromeArgs('', 0).find((arg: string) => arg.startsWith('--disable-features='));
  return `${features === undefined ? '--disable-features=' : `${features},`}${feature}`;
};

describe.skipIf(chromePath === null || !buildable)('the state of the catalog tool in the tab store', { timeout: 60_000 }, () => {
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
    const bundle = readFileSync(inject('tychoBundle'));
    server = createServer((req, res) => {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
      if (!path.startsWith(PREFIX)) return void res.writeHead(404).end();
      if (path === `${PREFIX}tycho.js`) return void res.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle);
      let file = join(observer, path.slice(PREFIX.length));
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
      if (!file.startsWith(observer) || !existsSync(file)) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
  }, 180_000);

  afterAll(async () => {
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }, 30_000);

  for (const cache of [false, true]) {
    it(`restores the controls after another page of tycho.observer and Back, with the back-forward cache ${cache ? 'enabled' : 'disabled'}`, async () => {
      const chrome = await Chrome.launch(chromePath!, cache ? [] : [disabled('BackForwardCache')]);
      try {
        await chrome.send('Page.enable');
        await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: HOOKS });
        await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        const shows = () => chrome.evaluate<number>(`Number(sessionStorage.getItem('shows') ?? 0)`).catch(() => -1);
        const moved = async (action: string) => {
          const before = await shows();
          await chrome.evaluate(`setTimeout(() => { ${action} }, 0)`);
          const t0 = Date.now();
          while ((await shows()) <= before) {
            if (Date.now() - t0 > 20_000) throw new Error(`the page was not shown again after ${action}`);
            await new Promise((r) => setTimeout(r, 30));
          }
        };
        await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
        await chrome.evaluate(READY);
        const first = await chrome.evaluate<{ controls: string[] }>(STATE);
        const changed = await chrome.evaluate(`(async () => {
          const pick = async (name, value) => {
            const control = document.querySelector('[name=' + name + ']');
            control.value = value ?? [...control.options].find((o) => !o.selected).value;
            control.dispatchEvent(new Event('change', { bubbles: true }));
            await catalogPage.idle();
          };
          await pick('family');
          await pick('preview', '50');
          await pick('color', 'period');
          const strip = document.querySelector('tycho-member-strip').shadowRoot.querySelector('tycho-slider');
          strip.value = String(Math.round(Number(strip.max) / 4));
          strip.dispatchEvent(new Event('input', { bubbles: true }));
          await catalogPage.idle();
          return ${STATE};
        })()`);
        expect(changed).not.toEqual(first);
        await moved(`location.href = '../'`);
        expect(await chrome.evaluate('location.pathname')).toBe(PREFIX);
        await moved('history.back()');
        await chrome.evaluate(READY);
        expect(await chrome.evaluate(STATE)).toEqual(changed);
        expect(await chrome.evaluate(`[window.__persisted, window.__beforeunload, localStorage.length]`)).toEqual([cache, 0, 0]);
        if (cache) return;
        const reloaded = async (late: boolean) => {
          await new Promise((r) => setTimeout(r, 1000));
          await chrome.evaluate(late ? `sessionStorage.setItem('late', '')` : `sessionStorage.removeItem('late')`);
          await moved('location.reload()');
          await chrome.evaluate(READY);
          return chrome.evaluate(STATE);
        };
        expect(await reloaded(true)).toEqual(first);
        expect(await reloaded(false)).toEqual(changed);
        expect(await reloaded(true)).toEqual(first);
        const again = await chrome.evaluate(`(async () => {
          const control = document.querySelector('[name=preview]');
          control.value = '20';
          control.dispatchEvent(new Event('change', { bubbles: true }));
          await catalogPage.idle();
          return ${STATE};
        })()`);
        expect(again).not.toEqual(first);
        expect(await reloaded(false)).toEqual(again);
      } finally {
        await chrome.close();
      }
    });
  }
});
