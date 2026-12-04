import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const site = join(root, 'site/_build');
const built = existsSync(join(site, 'index.html')) && existsSync(join(site, 'tycho.js'));
const chromePath = findChrome();
if (!built) console.warn('the test of the site is skipped, since site/_build is missing. Build it with `uv run python site/build.py`');

const PREFIX = '/tycho/';
const types: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.tys': 'application/json' };

const SIZES = [
  { name: 'a desktop', width: 1440, height: 900, phone: false },
  { name: 'a phone', width: 390, height: 844, phone: true },
];

const DRAWN = `(async () => {
  const t0 = Date.now();
  while (window.__drawn === 0) {
    if (Date.now() - t0 > 30000) throw new Error('the viewer did not draw a frame');
    await new Promise((r) => setTimeout(r, 50));
  }
  const v = document.querySelector('tycho-viewer');
  const box = v.getBoundingClientRect();
  const fetched = performance.getEntriesByType('resource');
  return {
    drawn: window.__drawn,
    box: [box.width, box.height],
    wide: document.documentElement.scrollWidth - innerWidth,
    errors: window.__errors,
    moved: window.__before !== JSON.stringify(document.querySelector('h1').getBoundingClientRect()),
    requests: [location.href, ...fetched.map((e) => e.name)],
    failed: fetched.filter((e) => e.responseStatus >= 400).map((e) => e.name),
  };
})()`;

describe.skipIf(chromePath === null || !built)('the landing page of the site, served under a path prefix', () => {
  let chrome: Chrome;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
      if (!path.startsWith(PREFIX)) return void res.writeHead(404).end();
      let file = join(site, path.slice(PREFIX.length));
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
      if (!file.startsWith(site) || !existsSync(file)) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__drawn = 0; window.__errors = [];
        addEventListener('tycho-drawn', () => __drawn++);
        addEventListener('DOMContentLoaded', () => { window.__before = JSON.stringify(document.querySelector('h1').getBoundingClientRect()); });
        addEventListener('error', (e) => __errors.push(String(e.message ?? e.target?.src ?? e.target?.href)), true);
        addEventListener('unhandledrejection', (e) => __errors.push(String(e.reason)));
        const error = console.error.bind(console);
        console.error = (...args) => { __errors.push(args.map(String).join(' ')); error(...args); };`,
    });
  }, 60_000);

  afterAll(async () => {
    await chrome?.close();
    await new Promise((resolve) => server?.close(resolve));
  });

  for (const { name, width, height, phone } of SIZES) {
    it(`draws the viewer on ${name}, without moving the text, a sideways scroll, an error, or a request to another origin`, async () => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
      await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}` });
      const at = await chrome.evaluate<{ drawn: number; box: number[]; wide: number; errors: string[]; moved: boolean; requests: string[]; failed: string[] }>(
        DRAWN,
      );
      expect(at.drawn).toBe(1);
      expect(Math.min(...at.box)).toBeGreaterThan(200);
      expect(at.wide).toBeLessThanOrEqual(0);
      expect(at.errors).toEqual([]);
      expect(at.moved).toBe(false);
      expect(at.failed).toEqual([]);
      expect(at.requests.length).toBeGreaterThan(3);
      expect(at.requests.filter((url) => !url.startsWith(`${origin}${PREFIX}`) && !url.startsWith('data:'))).toEqual([]);
    }, 60_000);
  }
});
