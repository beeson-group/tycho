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
  { name: 'a desktop', width: 1440, height: 900, phone: false, scene: 'tall' },
  { name: 'a phone', width: 390, height: 844, phone: true, scene: 'narrow' },
  { name: 'a phone held sideways', width: 844, height: 390, phone: true, scene: 'wide' },
  { name: 'a tablet held upright', width: 820, height: 1180, phone: true, scene: 'wide' },
  { name: 'a tablet held sideways', width: 1280, height: 800, phone: true, scene: 'wide' },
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
  const text = document.querySelector('.hero-text').getBoundingClientRect();
  return {
    scenes: fetched.map((e) => e.name).filter((url) => url.endsWith('.tys')).map((url) => url.split('/').pop()),
    textInView: text.bottom <= innerHeight && text.top >= 0,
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
      source: `window.__drawn = 0; window.__errors = []; window.__drawnScenes = [];
        addEventListener('tycho-drawn', (e) => { __drawn++; __drawnScenes.push(e.target.getAttribute('scene')); });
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

  for (const { name, width, height, phone, scene } of SIZES) {
    it(`draws the viewer on ${name}, without moving the text, a sideways scroll, an error, or a request to another origin`, async () => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
      await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}` });
      const at = await chrome.evaluate<{
        scenes: string[];
        textInView: boolean;
        drawn: number;
        box: number[];
        wide: number;
        errors: string[];
        moved: boolean;
        requests: string[];
        failed: string[];
      }>(DRAWN);
      expect(at.scenes).toEqual([`${scene}.tys`]);
      if (scene === 'tall') expect(at.textInView).toBe(true);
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

  it('shows the scene of the new shape after the window is resized from a desktop to a phone', async () => {
    const [desktop, phone] = SIZES;
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: desktop!.width, height: desktop!.height, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await chrome.send('Page.navigate', { url: `${origin}${PREFIX}` });
    await chrome.evaluate(DRAWN);
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: phone!.width, height: phone!.height, deviceScaleFactor: 1, mobile: false });
    const after = await chrome.evaluate<{ viewers: number; drawn: string[]; errors: string[] }>(`(async () => {
      const t0 = Date.now();
      while (!window.__drawnScenes.includes('hero/${phone!.scene}.tys')) {
        if (Date.now() - t0 > 30000) throw new Error('the viewer did not draw the scene of the new shape');
        await new Promise((r) => setTimeout(r, 50));
      }
      return { viewers: document.querySelectorAll('tycho-viewer').length, drawn: window.__drawnScenes, errors: window.__errors };
    })()`);
    expect(after.drawn).toEqual([`hero/${desktop!.scene}.tys`, `hero/${phone!.scene}.tys`]);
    expect(after.viewers).toBe(1);
    expect(after.errors).toEqual([]);
  }, 60_000);

  it('shows the scene of a touch screen after a touch screen takes the place of the mouse, without a resize', async () => {
    const [desktop] = SIZES;
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: desktop!.width, height: desktop!.height, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await chrome.send('Page.navigate', { url: `${origin}${PREFIX}` });
    await chrome.evaluate(DRAWN);
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await chrome.send('Emulation.setEmulatedMedia', {
      features: [
        { name: 'hover', value: 'none' },
        { name: 'pointer', value: 'coarse' },
      ],
    });
    const scenes = await chrome.evaluate<string[]>(`(async () => {
      const t0 = Date.now();
      while (!window.__drawnScenes.includes('hero/wide.tys')) {
        if (Date.now() - t0 > 30000) throw new Error('the viewer did not draw the scene of a touch screen');
        await new Promise((r) => setTimeout(r, 50));
      }
      return window.__drawnScenes;
    })()`);
    await chrome.send('Emulation.setEmulatedMedia', { features: [] });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    expect(scenes).toEqual(['hero/tall.tys', 'hero/wide.tys']);
  }, 60_000);
});
