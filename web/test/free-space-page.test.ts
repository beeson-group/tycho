import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';
import { FREE_SPACE } from './free-space';

const root = fileURLToPath(new URL('../..', import.meta.url));
const built = join(root, 'observer/_build');
const chromePath = findChrome();
const fullObserver = existsSync(join(built, 'catalog/index.html')) && existsSync(join(built, 'solar-system-ephemeris/index.html'));
const buildable = fullObserver || (existsSync(join(root, 'web/dist/tycho.js')) && spawnSync('uv', ['--version']).status === 0);

const TYPES: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json' };
const SIZES = [
  { name: 'a desktop', width: 1440, height: 900, phone: false },
  { name: 'a phone', width: 390, height: 844, phone: true },
];
const PAGES = ['catalog/', 'solar-system-ephemeris/'];

const LOADED = `(async () => {
  const t0 = Date.now();
  const viewers = () => [...document.querySelectorAll('tycho-viewer')];
  while (document.readyState !== 'complete' || viewers().length === 0 || viewers().some((v) => !v.state)) {
    if (Date.now() - t0 > 30000) throw new Error('the page did not load');
    await new Promise((r) => setTimeout(r, 50));
  }
  await document.fonts.ready;
  if (window.catalogPage) await catalogPage.idle();
  for (let k = 0; k < 4; k++) await new Promise((r) => requestAnimationFrame(r));
})()`;

describe.skipIf(chromePath === null || !buildable)('the landing view of the pages of tycho.observer', () => {
  let chrome: Chrome;
  let server: Server;
  let origin: string;
  let scratch: string | null = null;

  beforeAll(async () => {
    let observer = built;
    if (!fullObserver) {
      scratch = mkdtempSync(join(tmpdir(), 'tycho-free-space-'));
      observer = join(scratch, 'observer');
      execFileSync('uv', ['run', 'python', 'observer/build.py', '--sample', '--out', observer], { cwd: root, stdio: 'pipe' });
    }
    server = createServer((req, res) => {
      let file = join(observer, decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname));
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
      if (!file.startsWith(observer) || !existsSync(file)) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
  }, 180_000);

  afterAll(async () => {
    await chrome?.close();
    await new Promise((resolve) => server?.close(resolve));
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  for (const { name, width, height, phone } of SIZES) {
    for (const page of PAGES) {
      it(`leaves no empty band across a column and no wide hole in a row of controls in the landing view of ${page} on ${name}, outside a part marked with data-gap`, async () => {
        await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
        await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
        await chrome.send('Page.navigate', { url: `${origin}/${page}` });
        await new Promise((r) => setTimeout(r, 200));
        await chrome.evaluate(LOADED);
        expect(await chrome.evaluate<string[]>(FREE_SPACE)).toEqual([]);
      }, 90_000);
    }
  }
});
