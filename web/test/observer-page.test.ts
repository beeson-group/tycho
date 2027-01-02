import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const observer = join(root, 'observer/_build');
const built = existsSync(join(observer, 'index.html')) && existsSync(join(observer, 'tycho.js'));
const previewed = existsSync(join(observer, 'solar-system-ephemeris', 'scene.tys'));
const chromePath = findChrome();
if (!built) console.warn('the test of tycho.observer is skipped, since observer/_build is missing. Build it with `uv run python observer/build.py`');

const PREFIX = '/tycho/';
const types: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.tys': 'application/json' };

const SIZES = [
  { name: 'a desktop', width: 1440, height: 900, phone: false, scene: 'tall' },
  { name: 'a phone', width: 390, height: 844, phone: true, scene: 'narrow' },
  { name: 'a sideways phone', width: 844, height: 390, phone: true, scene: 'wide' },
  { name: 'an upright tablet', width: 820, height: 1180, phone: true, scene: 'wide' },
  { name: 'a sideways tablet', width: 1280, height: 800, phone: true, scene: 'wide' },
];

const DRAWN = `(async () => {
  const t0 = Date.now();
  const preview = () => document.querySelector('.preview tycho-viewer');
  while (document.readyState === 'loading' || window.__drawn === 0 || (preview() !== null && (window.__previews === 0 || preview().dataset.shown === undefined))) {
    if (Date.now() - t0 > 30000) throw new Error('the viewer did not display a frame');
    if (window.__drawn > 0) preview()?.scrollIntoView();
    await new Promise((r) => setTimeout(r, 50));
  }
  scrollTo(0, 0);
  for (let k = 0; k < 2; k++) await new Promise((r) => requestAnimationFrame(r));
  const v = document.querySelector('.hero tycho-viewer');
  const box = v.getBoundingClientRect();
  const fetched = performance.getEntriesByType('resource');
  const text = document.querySelector('.hero-text').getBoundingClientRect();
  return {
    scenes: fetched.map((e) => e.name).filter((url) => url.includes('/hero/') && url.endsWith('.tys')).map((url) => url.split('/').pop()),
    previews: window.__previews,
    arrays: fetched.map((e) => e.name).filter((url) => url.includes('/solar-system-ephemeris/') && url.endsWith('.tyd')).map((url) => url.split('/').pop()),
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

describe.skipIf(chromePath === null || !built)('the landing page of tycho.observer, served under a path prefix', () => {
  let chrome: Chrome;
  let server: Server;
  let origin: string;

  const emulate = async (width: number, height: number, touch: boolean) => {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: touch });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: 5 });
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
      if (!path.startsWith(PREFIX)) return void res.writeHead(404).end();
      let file = join(observer, path.slice(PREFIX.length));
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
      if (!file.startsWith(observer) || !existsSync(file)) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__drawn = 0; window.__previews = 0; window.__errors = []; window.__drawnScenes = [];
        addEventListener('tycho-drawn', (e) => {
          const scene = e.target.getAttribute('scene');
          if (scene === null) return void __previews++;
          __drawn++;
          __drawnScenes.push(scene);
        });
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
    it(`displays the viewer, and the preview of the Solar system ephemeris page when it is built, on ${name}, without moving the text, a sideways scroll, an error, or a request to another origin`, async () => {
      await emulate(width, height, phone);
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}` });
      const at = await chrome.evaluate<{
        scenes: string[];
        previews: number;
        arrays: string[];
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
      expect(at.previews).toBe(previewed ? 1 : 0);
      expect(at.arrays).toEqual(previewed ? ['home.tyd'] : []);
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

const buildable = existsSync(join(root, 'web/dist/tycho.js')) && spawnSync('uv', ['--version']).status === 0;

const PHRASES = ['natural dynamics exploration', 'periodic orbit discovery', 'rigorous stability analysis', 'optimal trajectory design'];
const LOCKED = 'For holders of a DyLAN license.';
const HEADER = '.observer-mark, .observer-logo, .observer-tools li, .observer-tools a, .observer-elsewhere a, .observer-menu';
const PREVIEW = '.preview, .preview h2, .preview h2 a, .preview p, .preview tycho-viewer';
const LANDING = `${HEADER}, .stage, h1, .tile, .tile .pv, .tile h2, .tile h2 a, .tile p, ${PREVIEW}, .install, .pip, .install p, .foot, .foot p`;
const PREVIEWS = `.pv, .pv-pill, .tile, .tile h2, .tile h2 a, .tile p, .observer-lock, ${PREVIEW}, .install`;
const OUTSIDE_MENU = `.observer-mark, .observer-logo, .observer-menu, .stage, h1, .tile, .tile .pv, .tile h2, .tile p, ${PREVIEW}, .install, .pip, .foot`;
const VIEWS = [
  { name: 'a desktop', width: 1440, height: 900, phone: false },
  { name: 'a phone', width: 390, height: 844, phone: true },
];
const ACCESS_PARTS =
  '.observer-mark, .observer-tools li, .observer-elsewhere a, .observer-menu, .access h1, .access-lead, .access-status, .access-dot, .access-said, .access-open, ' +
  '.recordings li, .recordings video, .recordings h2, .recordings p, .foot';
const SAID = {
  verifying: 'Verifying DyLAN access…',
  verified: 'DyLAN access is verified.',
  unverified: 'DyLAN access could not be verified. Turn Tailscale on, on a device that is shared with beeson-server.',
};
const EXAMPLE = 'p15hh57n9yv9yfjb9k1y17bx05b9ab22@2026.12/earth-moon/halo/L1/N';

const TOOL_MAPS = { propagator: 'batlow', corrector: 'plasma', optimizer: 'acton' };
const TOOLS = `<!doctype html>
<html lang="en" data-colormap="">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body { margin: 0; }
main { height: calc(100vh - 48px); }
</style>
<script src="../tycho.js" defer></script>
</head>
<body>
<header class="observer"><a class="single" href="saved.html" download>Save as HTML<span data-bytes>, 27.0 MB</span></a></header>
<main></main>
</body>
</html>
`;

const TOOL_STUB = Buffer.from('<!doctype html><title>A DyLAN-licensed tool</title><link rel="icon" href="data:,">').toString('base64');
const HELPERS = `
window.places = (selector) =>
  [...document.querySelectorAll(selector)].map((e, k) => {
    const r = e.getBoundingClientRect();
    const box = e.getClientRects().length === 0 ? 'not displayed' : [r.left, r.top + scrollY, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(' ');
    return k + ' ' + e.tagName + ': ' + box;
  });
window.texts = (element) => {
  const boxes = [];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement.closest('.sr, svg')) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    boxes.push(...[...range.getClientRects()].filter((r) => r.width > 0));
  }
  return boxes;
};
window.lines = (element) => {
  const tops = [];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement.closest('.sr, svg')) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) if (r.width > 0 && !tops.some((t) => Math.abs(t - r.top) < r.height / 2)) tops.push(r.top);
  }
  return tops.length;
};
window.flames = () => [...document.querySelectorAll('.observer-flame')];
window.fire = () => document.querySelector('.observer-mark').getAnimations({ subtree: true });
window.seek = (ms) => fire().forEach((a) => { a.pause(); a.currentTime = ms; });
window.levels = () => flames().map((e) => new DOMMatrix(getComputedStyle(e).transform).m42 / parseFloat(getComputedStyle(e).fontSize));
window.wording = (element) => { const copy = element.cloneNode(true); copy.querySelectorAll('svg').forEach((svg) => svg.remove()); return copy.textContent; };
window.shown = () => { const tip = document.getElementById('tycho-tip'); return tip && !tip.hidden ? tip.textContent : null; };
window.center = (selector) => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
`;
const REPORTER = `${HELPERS}
window.__errors = [];
addEventListener('error', (e) => __errors.push(String(e.message ?? e.target?.src ?? e.target?.href)), true);
addEventListener('unhandledrejection', (e) => __errors.push(String(e.reason)));
addEventListener('tycho-drawn', (e) => e.target.hasAttribute('data-arrays') && (window.__solarSystemEphemerisDrawn = true));
addEventListener('DOMContentLoaded', () => {
  const page = document.querySelector('.access');
  if (!page) return;
  new MutationObserver(() => {
    if (page.dataset.state !== 'verified') return;
    reportVerified(JSON.stringify({ said: document.querySelector('.access-now').textContent, places: places(${JSON.stringify(ACCESS_PARTS)}) }));
  }).observe(page, { attributes: true, attributeFilter: ['data-state'] });
});`;

describe.skipIf(chromePath === null || !buildable)('the header of tycho.observer and the landing page, on a public build and a DyLAN-licensed build', () => {
  let chrome: Chrome;
  let server: Server;
  let origin: string;
  let scratch: string;
  let tailnet = '';
  let probe: 'answer' | 'refuse' | 'hang' = 'refuse';
  const probes: string[] = [];
  const navigations: string[] = [];
  const held: string[] = [];
  const refused = new Map<string, number>();
  const slow = new Map<string, number>();
  const swapped = new Map<string, string>();
  const stalled = new Set<string>();
  const cached = new Set<string>();
  const answered = new Map<string, number>();
  const reports: { said: string; places: string[] }[] = [];

  const release = async () => {
    for (const requestId of held.splice(0)) await chrome.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' }).catch(() => {});
  };
  const answer = async () => {
    for (const requestId of held.splice(0)) await chrome.send('Fetch.fulfillRequest', { requestId, responseCode: 200, body: '' }).catch(() => {});
  };
  const until = async (done: () => boolean, what: string) => {
    for (const t0 = Date.now(); !done(); await new Promise((r) => setTimeout(r, 50))) if (Date.now() - t0 > 10_000) throw new Error(`${what} did not happen`);
  };
  const localNetwork = (setting: 'prompt' | 'granted') => chrome.send('Browser.setPermission', { origin, permission: { name: 'local-network' }, setting }, '');
  const stateIs = (state: string, within = 10_000) =>
    run(`
      const t0 = Date.now();
      while (document.querySelector('.access').dataset.state !== '${state}') {
        if (Date.now() - t0 > ${within}) throw new Error('the page did not reach the state ${state}');
        await new Promise((r) => setTimeout(r, 50));
      }`);
  const access = () =>
    run<{ state: string; said: string; places: string[]; open: string; href: string }>(`
      const open = document.querySelector('.access-open');
      return {
        state: document.querySelector('.access').dataset.state,
        said: document.querySelector('.access-now').textContent,
        places: places(${JSON.stringify(ACCESS_PARTS)}),
        open: getComputedStyle(open).visibility,
        href: open.href,
      };`);
  const verify = async (path: string) => {
    probe = 'answer';
    const [before, seen] = [navigations.length, reports.length];
    await chrome.send('Page.navigate', { url: 'about:blank' });
    await chrome.send('Page.navigate', { url: `${origin}/${path}` });
    await until(() => navigations.length > before && reports.length > seen, 'the forwarding');
    return { report: reports[seen]!, forwarded: navigations.slice(before) };
  };
  const solarSystemEphemerisReady = () =>
    run(`
      const t0 = Date.now();
      const viewer = () => document.querySelector('tycho-viewer[data-arrays]');
      while (viewer()?.dataset.shown === undefined || !viewer().state || !window.__solarSystemEphemerisDrawn) {
        if (Date.now() - t0 > 30000) throw new Error('the solar system did not load');
        viewer()?.scrollIntoView({ block: 'center' });
        await new Promise((r) => setTimeout(r, 50));
      }
      window.solarSystemEphemeris = viewer();
      window.fetchedOfSolarSystemEphemeris = () =>
        performance.getEntriesByType('resource').map((e) => e.name).filter((url) => url.includes('/solar-system-ephemeris/')).map((url) => url.split('/').pop());`);
  const catalogReady = () =>
    run(`
      const t0 = Date.now();
      while (!window.catalogPage || !document.querySelector('tycho-viewer')?.state) {
        if (Date.now() - t0 > 30000) throw new Error('the catalog tool did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      await catalogPage.idle();`);

  const emulate = async (width: number, height: number, phone: boolean, reduced = false) => {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
    await chrome.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] });
  };
  const open = async (path: string) => {
    await chrome.send('Page.navigate', { url: `${origin}/${path}` });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      while (document.readyState !== 'complete' || !document.querySelector('[data-observer-icon] svg')) {
        if (Date.now() - t0 > 30000) throw new Error('the page did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      await document.fonts.ready;
      ${HELPERS}
    })()`);
  };
  const run = <T>(code: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${code} })()`);
  const key = async (name: string, code: number) => {
    for (const type of ['keyDown', 'keyUp']) await chrome.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code });
  };
  const tap = async ({ x, y }: { x: number; y: number }) => {
    await chrome.touchTap(x, y);
  };
  const hover = async ({ x, y }: { x: number; y: number }) => {
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await new Promise((r) => setTimeout(r, 100));
  };

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'tycho-observer-header-'));
    for (const [folder, map] of Object.entries(TOOL_MAPS)) {
      mkdirSync(join(scratch, 'tools', folder), { recursive: true });
      writeFileSync(join(scratch, 'tools', folder, 'index.html'), TOOLS.replace('data-colormap=""', `data-colormap="${map}"`));
    }
    const build = (out: string, extra: string[]) =>
      new Promise<void>((resolve, reject) =>
        execFile('uv', ['run', 'python', 'observer/build.py', '--sample', '--out', join(scratch, out), ...extra], { cwd: root }, (error) =>
          error ? reject(error) : resolve(),
        ),
      );
    await Promise.all([build('public', []), build('licensed', ['--tools', join(scratch, 'tools')])]);
    server = createServer((req, res) => {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
      const [, build, ...rest] = path.split('/');
      if (build !== 'public' && build !== 'licensed') return void res.writeHead(404).end();
      const base = join(scratch, build);
      let file = join(base, ...rest);
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
      const name = rest.at(-1)!;
      const left = refused.get(name) ?? 0;
      refused.set(name, left - 1);
      if (!file.startsWith(base) || !existsSync(file) || left > 0) return void res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      const other = swapped.get(name);
      swapped.delete(name);
      const bytes = readFileSync(other === undefined ? file : join(base, ...rest.slice(0, -1), other));
      answered.set(name, (answered.get(name) ?? 0) + 1);
      res.writeHead(200, {
        'content-type': { ...types, '.webp': 'image/webp', '.png': 'image/png' }[extname(file)] ?? 'application/octet-stream',
        ...(cached.has(name) ? { 'cache-control': 'max-age=600' } : {}),
      });
      if (stalled.delete(name)) return void res.write(bytes.subarray(0, 4));
      setTimeout(() => res.end(bytes), slow.get(name) ?? 0);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
    tailnet = /<main class="access" data-address="([^"]+)">/.exec(readFileSync(join(scratch, 'public', 'access', 'index.html'), 'utf8'))![1]!;
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
    await chrome.send('Runtime.enable');
    await chrome.send('Runtime.addBinding', { name: 'reportVerified' });
    chrome.on('Runtime.bindingCalled', (called) => {
      if (called.name === 'reportVerified') reports.push(JSON.parse(called.payload as string));
    });
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: REPORTER });
    chrome.on('Fetch.requestPaused', (paused) => {
      const requestId = paused.requestId as string;
      const { url, urlFragment } = paused.request as { url: string; urlFragment?: string };
      if (paused.resourceType === 'Document') {
        navigations.push(url + (urlFragment ?? ''));
        void chrome.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: 200,
          responseHeaders: [{ name: 'content-type', value: 'text/html' }],
          body: TOOL_STUB,
        });
      } else {
        probes.push(url);
        if (probe === 'answer')
          void chrome
            .evaluate(`new Promise((r) => (document.readyState === 'complete' ? r() : addEventListener('load', () => r())))`)
            .then(() => chrome.send('Fetch.fulfillRequest', { requestId, responseCode: 200, body: '' }))
            .catch(() => {});
        else if (probe === 'refuse') void chrome.send('Fetch.failRequest', { requestId, errorReason: 'NameNotResolved' });
        else held.push(requestId);
      }
    });
    await chrome.send('Fetch.enable', { patterns: [{ urlPattern: `${tailnet}*` }] });
  }, 300_000);

  afterAll(async () => {
    await chrome?.close();
    await new Promise((resolve) => server?.close(resolve));
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  for (const { name, width, height, phone } of VIEWS) {
    for (const reduced of phone ? [false, true] : [false]) {
      it(`keeps the claim, the bar, the tiles, the pip line, and the footer in place on ${name} while the phrase is ${reduced ? 'replaced at once under reduced motion' : 'typed, kept, deleted, and replaced'}`, async () => {
        await emulate(width, height, phone, reduced);
        await open('public/');
        const seen = await run<{ moved: string[]; texts: string[]; lead: string[]; blink: string }>(`
          const before = places(${JSON.stringify(LANDING)});
          const lead = () => { const r = document.querySelector('.lead').getBoundingClientRect(); return [r.left, r.top, r.height].map(Math.round).join(' '); };
          const leadBefore = lead();
          const moved = new Set(), texts = [], leads = new Set();
          const typed = document.querySelector('.typed');
          const look = () => {
            const text = typed.textContent;
            if (texts.at(-1) !== text) texts.push(text);
            places(${JSON.stringify(LANDING)}).forEach((place, k) => place !== before[k] && moved.add(place));
            if (lead() !== leadBefore) leads.add(lead());
          };
          const everyChange = new MutationObserver(look);
          everyChange.observe(typed, { childList: true, characterData: true, subtree: true });
          const t0 = Date.now();
          while (typed.textContent !== ${JSON.stringify(PHRASES[1])} && Date.now() - t0 < 45000) {
            look();
            await new Promise((r) => setTimeout(r, 20));
          }
          look();
          everyChange.disconnect();
          return { moved: [...moved], texts, lead: [...leads], blink: getComputedStyle(document.querySelector('.caret')).animationName };`);
        expect(seen.moved).toEqual([]);
        expect(seen.lead).toEqual([]);
        expect(seen.texts[0]).toBe(PHRASES[0]);
        expect(seen.texts).toContain(PHRASES[1]);
        if (reduced) {
          expect(seen.texts).toEqual([PHRASES[0], PHRASES[1]]);
          expect(seen.blink).toBe('none');
        } else {
          expect(seen.texts).toContain('');
          expect(seen.texts).toContain(PHRASES[0].slice(0, 10));
          expect(seen.texts).toContain(PHRASES[1].slice(0, 10));
          expect(seen.blink).toBe('blink');
        }
      }, 120_000);
    }

    it(`plays one preview of a tool at a time on ${name}, only after a ${phone ? 'tap' : 'click'}, and keeps the tiles and the preview of the Solar system ephemeris page in place while the preview keeps playing`, async () => {
      await emulate(width, height, phone);
      await open('public/');
      await solarSystemEphemerisReady();
      const press = async (selector: string) => {
        const { x, y } = await chrome.evaluate<{ x: number; y: number }>(`center(${JSON.stringify(selector)})`);
        if (phone) return tap({ x, y });
        for (const type of ['mousePressed', 'mouseReleased']) await chrome.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      };
      const state = () =>
        run<{ places: string[]; playing: string[]; media: string[]; solarSystemEphemeris: number; pressed: string[] }>(`
          const t0 = Date.now();
          while (document.querySelector('.pv.loading') !== null) {
            if (Date.now() - t0 > 20000) throw new Error('a preview did not start');
            await new Promise((r) => setTimeout(r, 50));
          }
          await new Promise((r) => setTimeout(r, 300));
          return {
            places: places(${JSON.stringify(PREVIEWS)}),
            playing: [...document.querySelectorAll('.pv.playing')].map((pv) => (pv.classList.contains('pv-stage') ? 'stage ' : '') + pv.dataset.tool),
            media: [...document.querySelectorAll('.pv iframe.on, .pv video.on')].map((m) => m.tagName + ' ' + (m.paused ?? false)),
            solarSystemEphemeris: solarSystemEphemeris.time,
            pressed: [...document.querySelectorAll('.pv-pill[aria-pressed="true"]')].map((p) => p.textContent),
          };`);
      await run(`document.querySelector('.tools').scrollIntoView({ block: 'start' });`);
      const still = await state();
      expect(still.playing).toEqual([]);
      expect(still.media).toEqual([]);
      const first = phone ? '.tile:nth-child(1) .pv-cover' : '.tile:nth-child(1) .pv-pill';
      const second = '.tile:nth-child(2) .pv-cover';
      await press(first);
      const catalog = await state();
      await press(second);
      const propagator = await state();
      expect(await run<boolean>(`return document.activeElement.closest('[aria-hidden="true"]') === null;`)).toBe(true);
      await press(second);
      const stopped = await state();
      await press(first);
      await key('Escape', 27);
      const escaped = await state();
      expect([catalog.playing, propagator.playing, stopped.playing, escaped.playing]).toEqual(
        phone ? [['stage catalog'], ['stage propagator'], [], []] : [['catalog'], ['propagator'], [], []],
      );
      expect([catalog.media, propagator.media]).toEqual([['IFRAME false'], ['VIDEO false']]);
      expect([catalog.pressed, propagator.pressed, stopped.pressed]).toEqual([['Stop'], ['Stop'], []]);
      for (const seen of [catalog, propagator, stopped, escaped]) expect(seen.places).toEqual(still.places);
      expect(propagator.solarSystemEphemeris).toBeGreaterThan(catalog.solarSystemEphemeris);
      expect(escaped.solarSystemEphemeris).toBeGreaterThan(propagator.solarSystemEphemeris);
      await press(second);
      await state();
      await run(`scrollTo(0, document.documentElement.scrollHeight);`);
      expect((await state()).playing).toEqual([]);
    }, 90_000);

    it(`puts the mark and the entries of the header at the same places on the landing page, the catalog tool, the object tool, and the Solar system ephemeris page on ${name}`, async () => {
      await emulate(width, height, phone);
      const at: Record<string, string[]> = {};
      for (const path of ['', 'catalog/', 'o/', 'solar-system-ephemeris/']) {
        await open(`public/${path}`);
        at[path] = await run<string[]>(`
          document.querySelector('.observer-menu').click();
          await new Promise((r) => requestAnimationFrame(r));
          const shown = places(${JSON.stringify(HEADER)});
          document.querySelector('.observer-menu').click();
          return shown;`);
      }
      expect(at['catalog/']).toEqual(at['']);
      expect(at['o/']).toEqual(at['']);
      expect(at['solar-system-ephemeris/']).toEqual(at['']);
    }, 60_000);

    it(`opens the Solar system ephemeris page on its own on ${name}, with every bar of the viewer, below the header and without a scroll`, async () => {
      await emulate(width, height, phone);
      await open('public/solar-system-ephemeris/');
      await solarSystemEphemerisReady();
      const at = await run<{ title: string; kiosk: boolean; current: string | null; bars: number; around: number[]; scroll: number[]; fetched: string[] }>(`
        const root = solarSystemEphemeris.shadowRoot;
        const seen = (e) => e.getClientRects().length > 0;
        const [box, header] = [solarSystemEphemeris.getBoundingClientRect(), document.querySelector('header.observer').getBoundingClientRect()];
        return {
          title: document.title,
          kiosk: solarSystemEphemeris.hasAttribute('kiosk'),
          current: document.querySelector('.observer-tools [aria-current="page"]')?.textContent ?? null,
          bars: ['header', 'footer'].map((q) => root.querySelector(q)).filter((e) => e !== null && seen(e)).length,
          around: [box.left, box.top - header.bottom, innerWidth - box.right, innerHeight - box.bottom].map(Math.round),
          scroll: [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight],
          fetched: fetchedOfSolarSystemEphemeris(),
        };`);
      expect(at.title).toBe('Solar system ephemeris');
      expect(at.kiosk).toBe(false);
      expect(at.current).toBe('Solar system');
      expect(at.bars).toBe(2);
      expect(at.around).toEqual([0, 0, 0, 0]);
      expect(at.scroll).toEqual([0, 0]);
      expect(at.fetched.sort()).toEqual(['arrays.js', 'home.tyd', 'page.css', 'scene.tys', 'views.json']);
      const played = await run<{ before: string; after: string; dates: string[] }>(`
        const root = solarSystemEphemeris.shadowRoot;
        const parts = () => JSON.stringify([...root.querySelectorAll('.readout, .readout .line, .pheader, .pheader .tools > *, header, footer')].map((e) => {
          const r = e.getBoundingClientRect();
          return [r.left, r.top, r.width, r.height].map(Math.round);
        }));
        const date = () => root.querySelector('.readout').textContent;
        solarSystemEphemeris.pause();
        const before = parts();
        const dates = [date()];
        solarSystemEphemeris.play();
        for (const t0 = Date.now(); date() === dates[0] && Date.now() - t0 < 20000; ) await new Promise((r) => setTimeout(r, 20));
        solarSystemEphemeris.pause();
        dates.push(date());
        return { before, after: parts(), dates };`);
      expect(played.dates[1], 'the date changes while the clock plays').not.toBe(played.dates[0]);
      expect(played.after, 'the date and the other parts stay in place while the date changes').toBe(played.before);
      expect(await run<string[]>('return window.__errors;')).toEqual([]);
    }, 60_000);
  }

  for (const { name, width, height, phone } of VIEWS) {
    it(`shows Reset views, the zoom tool, and Play on the Solar system ephemeris page on ${name}, a legend entry per toggle of a body, and keeps the camera and the other parts in place when they are used`, async () => {
      await emulate(width, height, phone);
      await open('public/solar-system-ephemeris/');
      await solarSystemEphemerisReady();
      const parts = `
        const root = solarSystemEphemeris.shadowRoot;
        const strip = solarSystemEphemeris.toolStrip;
        const legend = root.querySelector('tycho-legend');
        const rows = [...legend.shadowRoot.querySelectorAll('button')];
        const all = [...strip.shadowRoot.querySelectorAll('button:not([hidden])'), ...rows, ...root.querySelectorAll('.readout, .pheader, .pheader .tools > *, header, footer')];
        const box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round).join(' '); };
        const stripBox = strip.getBoundingClientRect();
        const legendBox = legend.getBoundingClientRect();
        return {
          tools: [...strip.shadowRoot.querySelectorAll('button:not([hidden])')].map((b) => b.dataset.tool),
          labels: rows.slice(1).filter((b) => getComputedStyle(b).visibility === 'visible').map((b) => b.textContent),
          frame: root.querySelector('.pheader .handle').textContent,
          apart: stripBox.bottom <= legendBox.top || stripBox.right <= legendBox.left,
          places: all.map(box),
          camera: JSON.stringify(solarSystemEphemeris.state.panels),
        };`;
      type Parts = { tools: string[]; labels: string[]; frame: string; apart: boolean; places: string[]; camera: string };
      await run('solarSystemEphemeris.pause();');
      const others = `const root = solarSystemEphemeris.shadowRoot;
        const all = [...solarSystemEphemeris.toolStrip.shadowRoot.querySelectorAll('button:not([hidden])'), ...root.querySelectorAll('.readout, .pheader, .pheader .tools > *, header, footer')];
        return all.map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round).join(' '); });`;
      const closed = await run<string[]>(others);
      expect(
        await run<boolean>(`return solarSystemEphemeris.shadowRoot.querySelector('tycho-legend').collapsed;`),
        'the legend starts collapsed on a phone only',
      ).toBe(phone);
      if (phone) {
        await run(
          `solarSystemEphemeris.shadowRoot.querySelector('tycho-legend').shadowRoot.querySelector('button').click(); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));`,
        );
        expect(await run<boolean>(`return solarSystemEphemeris.shadowRoot.querySelector('tycho-legend').collapsed;`)).toBe(false);
        expect(await run<string[]>(others), 'opening the legend moves no other part').toEqual(closed);
      }
      const before = await run<Parts>(parts);
      expect(before.tools).toEqual(['reset', 'zoom']);
      expect(before.labels).toEqual(['Sun', 'Uranus', 'Neptune', 'Spacecraft', 'Halley']);
      expect(before.frame).toContain('inertial, Sun');
      expect(before.apart, 'the tool strip and the legend do not overlap').toBe(true);
      const press = (expression: string) => run(`${expression}.click(); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));`);
      const row = `solarSystemEphemeris.shadowRoot.querySelector('tycho-legend').shadowRoot.querySelectorAll('button')[1]`;
      await press(row);
      expect(await run<boolean>(`return solarSystemEphemeris.state.inputs['show-sun'];`)).toBe(false);
      const hidden = await run<Parts>(parts);
      expect(hidden.places).toEqual(before.places);
      expect(hidden.camera, 'hiding an entry does not move the camera').toBe(before.camera);
      await press(row);
      expect(await run<boolean>(`return solarSystemEphemeris.state.inputs['show-sun'];`)).toBe(true);
      for (const tool of ['zoom', 'zoom', 'reset']) {
        await press(`solarSystemEphemeris.toolStrip.shadowRoot.querySelector('[data-tool="${tool}"]')`);
        expect((await run<Parts>(parts)).places, tool).toEqual(before.places);
      }
      for (const label of ['Play', 'Pause']) {
        await press(`solarSystemEphemeris.clock.shadowRoot.querySelector('button')`);
        expect((await run<Parts>(parts)).places, label).toEqual(before.places);
      }
      expect(await run<string[]>('return window.__errors;')).toEqual([]);
    }, 60_000);
  }

  for (const { name, width, height, phone } of VIEWS) {
    it(`keeps every part of the Solar system ephemeris page in place on ${name} while a refusal is shown below the Object menu, and keeps every part outside the legend, and the corner of the legend, in place when an Object is removed`, async () => {
      await emulate(width, height, phone);
      await open('public/solar-system-ephemeris/');
      await solarSystemEphemerisReady();
      const settle = 'await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));';
      const legend = `solarSystemEphemeris.shadowRoot.querySelector('tycho-legend')`;
      if (phone) await run(`${legend}.shadowRoot.querySelector('button').click(); ${settle}`);
      const orbit = (kind: string) => ({
        kind,
        recipe: { model: 'cr3bp/1', mass_ratio: 4.365e-5, state: [0.95, 0, 0, 0, 0.1, 0], period: 3.1 },
        system: { primary_naif: 10, secondary_naif: 799 },
      });
      const load = (object: object) =>
        `document.querySelector('tycho-object-menu').dispatchEvent(new CustomEvent('tycho-object-load', { bubbles: true, detail: { objects: [${JSON.stringify(object)}], source: 'file' } }));`;
      await run(`${load(orbit('periodic-orbit'))}
        const t0 = Date.now();
        while (${legend}.shadowRoot.querySelector('.rm') === null) {
          if (Date.now() - t0 > 30000) throw new Error('the Object was not added to the legend');
          await new Promise((r) => setTimeout(r, 50));
        }
        solarSystemEphemeris.pause();
        ${settle}`);
      const places = (inLegend = '') => `
        const root = solarSystemEphemeris.shadowRoot;
        const legend = root.querySelector('tycho-legend');
        const all = [...solarSystemEphemeris.toolStrip.shadowRoot.querySelectorAll('button:not([hidden])'), ...root.querySelectorAll('.readout, .pheader, .pheader .tools > *, header, footer'),
          document.querySelector('tycho-object-menu'), document.querySelector('header.observer'), ...(${JSON.stringify(inLegend)} ? legend.shadowRoot.querySelectorAll(${JSON.stringify(inLegend)}) : [])];
        const corner = legend.getBoundingClientRect();
        return [...all.map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round).join(' '); }),
          'the corner of the legend ' + Math.round(corner.right) + ' ' + Math.round(corner.bottom)];`;
      const everything = places('.rows button, .grp, .item');
      const others = places();
      const before = await run<string[]>(everything);
      await run(`${load(orbit('family'))} ${settle}`);
      expect(await run<string | null>(`return document.querySelector('tycho-object-menu').refusal;`)).toBe(
        'This page supports systems, equilibrium points, periodic orbits, and transfers, but not periodic orbit families.',
      );
      expect(await run<string[]>(everything), 'the refusal below the Object menu moves no part').toEqual(before);
      const kept = await run<string[]>(others);
      await run(`${legend}.shadowRoot.querySelector('.rm').click();
        const t0 = Date.now();
        while (${legend}.shadowRoot.querySelector('.rm') !== null) {
          if (Date.now() - t0 > 30000) throw new Error('the Object was not removed from the legend');
          await new Promise((r) => setTimeout(r, 50));
        }
        ${settle}`);
      expect(await run<string[]>(others), 'removing an Object moves no part outside the legend, and keeps the legend at its corner').toEqual(kept);
      expect(await run<string[]>('return window.__errors;')).toEqual([]);
    }, 90_000);
  }

  for (const { name, width, height, phone } of VIEWS) {
    it(`displays an ephemeris trajectory sent to the Solar system ephemeris page on ${name} beside its model, with two lines of one color in the legend, keeps every part outside the legend in place, keeps both after a reload, and forgets the samples when the model is removed`, async () => {
      await emulate(width, height, phone);
      await open('public/solar-system-ephemeris/');
      await solarSystemEphemerisReady();
      const settle = 'await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));';
      const legend = `solarSystemEphemeris.shadowRoot.querySelector('tycho-legend')`;
      const opened = phone ? `if (${legend}.collapsed) ${legend}.shadowRoot.querySelector('button').click(); ${settle}` : settle;
      await run(`${opened} for (let x; (x = ${legend}.shadowRoot.querySelector('.rm')) !== null; ) { x.click(); ${settle} }`);
      const items = (count: number) => `
        const t0 = Date.now();
        while (${legend}.shadowRoot.querySelectorAll('.item').length !== ${count}) {
          if (Date.now() - t0 > 30000) throw new Error('the legend does not have ${count} Objects: ' + document.querySelector('tycho-object-menu').refusal);
          await new Promise((r) => setTimeout(r, 50));
        }
        solarSystemEphemeris.pause();
        ${settle}`;
      const places = (inLegend = '') => `
        const root = solarSystemEphemeris.shadowRoot;
        const legend = root.querySelector('tycho-legend');
        const all = [...solarSystemEphemeris.toolStrip.shadowRoot.querySelectorAll('button:not([hidden])'), ...root.querySelectorAll('.readout, .pheader, .pheader .tools > *, header, footer'),
          document.querySelector('tycho-object-menu'), document.querySelector('header.observer'), ...(${JSON.stringify(inLegend)} ? legend.shadowRoot.querySelectorAll(${JSON.stringify(inLegend)}) : [])];
        const corner = legend.getBoundingClientRect();
        return [...all.map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round).join(' '); }),
          'the corner of the legend ' + Math.round(corner.right) + ' ' + Math.round(corner.bottom)];`;
      const without = await run<string[]>(places());
      const identifier = await run<string>(`
        const { kernels } = await (await fetch('pairs.json')).json();
        const model = { kind: 'periodic-orbit', recipe: { model: 'cr3bp/1', mass_ratio: 4.365e-5, state: [0.95, 0, 0, 0, 0.1, 0], period: 3.1 }, system: { primary_naif: 10, secondary_naif: 799 } };
        const start = 100.5 * 86400;
        const time = Float64Array.from({ length: 41 }, (_, k) => start + k * 86400);
        const state = Float64Array.from([...time].flatMap((_, k) => [1.4e8 * Math.cos(k / 8), 1.4e8 * Math.sin(k / 8), 0, -200 * Math.sin(k / 8), 200 * Math.cos(k / 8), 0]), (x) => x + 0);
        const samples = { time: tycho.arrayReference(time), state: tycho.arrayReference({ data: state, shape: [41, 6] }) };
        const trajectory = { kind: 'trajectory', recipe: { model: 'ephemeris/1', kernels, frame: 'ECLIPJ2000', center: 10, bodies: [10, 799], epoch: start, state: [...state.subarray(0, 6)], duration: 40 * 86400 },
          samples, source: { name: 'test', version: '0', from: tycho.identifier(model) } };
        const identifier = tycho.identifier(trajectory);
        const { keep } = await import('../carry.js');
        await keep(identifier, { object: await tycho.write([model, trajectory]).text(), arrays: { [samples.time.sha256]: time.buffer, [samples.state.sha256]: state.buffer } });
        location.hash = '#tyk=' + identifier;
        return identifier;`);
      const lines = `
        ${items(2)}
        const root = ${legend}.shadowRoot;
        return { hash: location.hash, labels: [...root.querySelectorAll('.item .row')].map((r) => [...r.querySelectorAll('.lb')].map((l) => l.textContent)), lines: [...root.querySelectorAll('.item .lb')].map((l) => l.getClientRects().length),
          ids: [...root.querySelectorAll('.item .row')].map((r) => r.dataset.id.split('\\n').pop()), date: solarSystemEphemeris.shadowRoot.querySelector('.readout')?.textContent };`;
      type Lines = { hash: string; labels: string[][]; lines: number[]; ids: string[] };
      const shown = await run<Lines>(lines);
      expect(shown.hash).toBe('');
      expect(shown.labels).toEqual([
        [expect.stringMatching(/^[0-9a-z]{8}$/), 'CR3BP'],
        [expect.stringMatching(/^[0-9a-z]{8}$/), 'ephemeris'],
      ]);
      expect(shown.labels[1]![0], 'both lines are labeled by the identifier of the model').toBe(shown.labels[0]![0]);
      expect(shown.lines).toEqual([1, 1, 1, 1]);
      expect(shown.ids[1]).toBe(identifier);
      expect(await run<string[]>(places()), 'the Objects move no part outside the legend, and keep the legend at its corner').toEqual(without);
      const everything = places('.rows button, .grp, .item');
      const before = await run<string[]>(everything);
      for (const hidden of [true, false]) {
        await run(`${legend}.shadowRoot.querySelector('.item .row[data-id$="${identifier}"]').click(); ${settle} ${settle}`);
        expect(await run<string[]>(everything), `${hidden ? 'hiding' : 'showing'} the ephemeris trajectory moves no part`).toEqual(before);
      }
      expect(await run<boolean>('return solarSystemEphemeris.playing;'), 'a clock that was paused stays paused while Objects are hidden and shown').toBe(false);
      await open('public/solar-system-ephemeris/');
      await solarSystemEphemerisReady();
      expect(await run<boolean>('return solarSystemEphemeris.playing;'), 'the clock runs after a reload with kept Objects').toBe(true);
      await run(opened);
      expect((await run<Lines>(lines)).ids).toEqual(shown.ids);
      await run(`${legend}.shadowRoot.querySelector('.rm[data-id$="${shown.ids[0]}"]').click(); ${items(0)}`);
      expect(await run<unknown>(`const { take } = await import('../carry.js'); return (await take(${JSON.stringify(identifier)})) ?? null;`)).toBeNull();
      expect(await run<string[]>('return window.__errors;')).toEqual([]);
    }, 120_000);
  }

  it('asks again for the first files of the Solar system ephemeris page, and for the file of a view, when the viewer refuses their arrays, and says so', async () => {
    await emulate(1440, 900, false, true);
    swapped.set('home.tyd', 'uranus.tyd');
    await open('public/solar-system-ephemeris/');
    const said = await run<string>(`
      const viewer = document.querySelector('tycho-viewer[data-arrays]');
      const t0 = Date.now();
      while (viewer.getAttribute('status') === null) {
        if (Date.now() - t0 > 10000) throw new Error('the viewer said nothing');
        await new Promise((r) => setTimeout(r, 20));
      }
      return viewer.shadowRoot.querySelector('.status').textContent;`);
    expect(said).toBe('The solar system did not load. It is asked for again.');
    await solarSystemEphemerisReady();
    const view = await run<{ said: string[]; shown: string; status: string | null }>(`
      const update = solarSystemEphemeris.updateArrays.bind(solarSystemEphemeris);
      let refusals = 1;
      solarSystemEphemeris.updateArrays = (arrays) => (refusals-- > 0 ? Promise.reject(new Error('the viewer refuses these arrays')) : update(arrays));
      const said = [];
      [...solarSystemEphemeris.shadowRoot.querySelectorAll('.views:not(.off) button')][1].click();
      const t0 = Date.now();
      while (!solarSystemEphemeris.dataset.shown.split(' ').includes('uranus.tyd')) {
        if (Date.now() - t0 > 20000) throw new Error('the arrays of the view did not arrive, and the viewer said ' + said.join(', then '));
        const status = solarSystemEphemeris.getAttribute('status');
        if (status !== null && said.at(-1) !== status) said.push(status);
        await new Promise((r) => setTimeout(r, 20));
      }
      return { said, shown: solarSystemEphemeris.dataset.shown, status: solarSystemEphemeris.getAttribute('status') };`);
    expect(view).toEqual({ said: expect.arrayContaining(['Uranus did not load. It is asked for again.']), shown: 'uranus-moons.tyd uranus.tyd', status: null });
    expect(await run<string[]>('return window.__errors;')).toEqual([]);
  }, 60_000);

  for (const path of ['', 'catalog/']) {
    it(`opens and closes the Tools menu on a phone over ${path === '' ? 'the landing page' : 'the catalog tool'} without moving the other parts`, async () => {
      await emulate(390, 844, true);
      await open(`public/${path}`);
      const seen = await run<{ moved: string[]; menu: string[]; hidden: boolean; expanded: string[] }>(`
        const parts = ${JSON.stringify(path === '' ? OUTSIDE_MENU : '.observer-mark, .observer-menu, tycho-viewer')};
        const before = places(parts);
        const menu = document.querySelector('.observer-menu');
        const links = document.querySelector('.observer-links');
        const hidden = links.getClientRects().length === 0;
        const expanded = [];
        menu.click();
        expanded.push(menu.getAttribute('aria-expanded'));
        const opened = [...links.querySelectorAll('a')].filter((a) => a.getClientRects().length > 0).map((a) => a.scrollWidth <= a.clientWidth ? a.textContent : 'cut: ' + a.textContent);
        const moved = places(parts).filter((place, k) => place !== before[k]);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expanded.push(menu.getAttribute('aria-expanded'));
        moved.push(...places(parts).filter((place, k) => place !== before[k]));
        menu.click();
        document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        expanded.push(menu.getAttribute('aria-expanded'));
        moved.push(...places(parts).filter((place, k) => place !== before[k]));
        return { moved, menu: opened, hidden, expanded };`);
      expect(seen.hidden).toBe(true);
      const saved = path === '' ? [] : [expect.stringMatching(/^Save as HTML, [0-9.]+ MB$/)];
      expect(seen.menu).toEqual(['Solar system', 'Catalog', 'Propagator', 'Corrector', 'Optimizer', 'Surface maps', 'Docs', 'GitHub', ...saved]);
      expect(seen.expanded).toEqual(['true', 'false', 'false']);
      expect(seen.moved).toEqual([]);
    }, 60_000);
  }

  for (const [width, height, phone] of [
    [1024, 768, false],
    [390, 844, true],
  ] as const) {
    for (const [path, page] of [
      ['public/maps/', []],
      ['licensed/catalog/', ['Save as HTML']],
    ] as const) {
      it(`moves the focus by Tab from the Tools button through its open menu over ${path} at ${width} px, from top to bottom, and closes the menu when the focus leaves the header`, async () => {
        await emulate(width, height, phone);
        await open(path);
        if (page.length) await catalogReady();
        await run(`const menu = document.querySelector('.observer-menu'); menu.focus(); menu.click();`);
        const reached: { tag: string; text: string; top: number; inHeader: boolean; open: boolean }[] = [];
        for (let k = 0; k < 20; k++) {
          await key('Tab', 9);
          const now = await chrome.evaluate<{ tag: string; text: string; top: number; inHeader: boolean; open: boolean }>(`(() => {
            const e = document.activeElement;
            const links = document.querySelector('.observer-links');
            return { tag: e.tagName, text: e.textContent.trim().replace(/,.*$/, ''), top: e.getBoundingClientRect().top + links.scrollTop, inHeader: !!e.closest('header.observer'), open: document.querySelector('header.observer').hasAttribute('data-open') };
          })()`);
          reached.push(now);
          if (!now.inHeader) break;
        }
        expect(reached.filter((r) => r.tag === 'A').map((r) => r.text)).toEqual([
          'Solar system',
          'Catalog',
          'Propagator',
          'Corrector',
          'Optimizer',
          'Surface maps',
          'Docs',
          'GitHub',
          ...page,
        ]);
        const tops = reached.slice(0, -1).map((r) => r.top);
        expect(tops).toEqual([...tops].sort((a, b) => a - b));
        expect(reached.slice(0, -1).every((r) => r.inHeader && r.open)).toBe(true);
        expect(reached.at(-1)).toMatchObject({ inHeader: false, open: false });
      }, 60_000);
    }
  }

  for (const path of ['', 'maps/']) {
    it(`opens the More menu of the header on a desktop over ${path === '' ? 'the landing page' : 'the maps page'}, and closes it by a second click, by Escape, by a press outside, and when the focus leaves it, without moving the other parts`, async () => {
      await emulate(1440, 900, false);
      await open(`public/${path}`);
      const seen = await run<{ moved: string[]; closed: string[]; opened: string[]; expanded: string[]; focused: boolean; current: string[] }>(`
        const parts = '.observer-mark, .observer-tools li, .observer-more-button, .observer-elsewhere a, main, h1';
        const before = places(parts);
        const button = document.querySelector('.observer-more-button');
        const visible = () => [...document.querySelectorAll('.observer-more a')].filter((a) => a.getClientRects().length > 0).map((a) => a.textContent);
        const closed = visible();
        const expanded = [];
        button.click();
        const opened = visible();
        expanded.push(button.getAttribute('aria-expanded'));
        const moved = places(parts).filter((place, k) => place !== before[k]);
        button.click();
        expanded.push(button.getAttribute('aria-expanded'));
        button.click();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expanded.push(button.getAttribute('aria-expanded'));
        const focused = document.activeElement === button;
        button.click();
        document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        expanded.push(button.getAttribute('aria-expanded'));
        button.click();
        document.querySelector('.observer-more a').focus();
        expanded.push(button.getAttribute('aria-expanded'));
        document.querySelector('.observer-elsewhere a').focus();
        expanded.push(button.getAttribute('aria-expanded'));
        moved.push(...places(parts).filter((place, k) => place !== before[k]));
        const current = [...document.querySelectorAll('.observer-more [aria-current="page"], .observer-more-button[data-current]')].map((e) => e.textContent);
        return { moved, closed, opened, expanded, focused, current };`);
      expect(seen.closed).toEqual([]);
      expect(seen.opened).toEqual(['Surface maps']);
      expect(seen.expanded).toEqual(['true', 'false', 'false', 'false', 'true', 'false']);
      expect(seen.focused).toBe(true);
      expect(seen.moved).toEqual([]);
      expect(seen.current).toEqual(path === '' ? [] : ['More', 'Surface maps']);
    }, 60_000);
  }

  it('opens a tooltip by a hover over its icon and by the focus of the keyboard, but not by a hover over the label', async () => {
    await emulate(1440, 900, false, true);
    await open('public/');
    const tip = (await chrome.evaluate<string>(`document.querySelector('.tile h2 .observer-info').dataset.tip`)) as string;
    await hover(await chrome.evaluate(`center('.tile h2 a')`));
    expect(await chrome.evaluate(`shown()`)).toBeNull();
    await hover(await chrome.evaluate(`center('.tile h2 .observer-info')`));
    expect(await chrome.evaluate(`shown()`)).toBe(tip);
    await hover({ x: 5, y: 600 });
    expect(await chrome.evaluate(`shown()`)).toBeNull();
    await hover(await chrome.evaluate(`center('.observer-locked .observer-lock')`));
    expect(await chrome.evaluate(`shown()`)).toBe(LOCKED);
    await hover({ x: 5, y: 600 });
    await chrome.evaluate(`document.querySelector('.observer-home').focus()`);
    let focused = '';
    for (let k = 0; k < 60 && focused !== 'About pytycho'; k++) {
      await key('Tab', 9);
      focused = await chrome.evaluate<string>(`document.activeElement.getAttribute('aria-label') ?? ''`);
    }
    expect(focused).toBe('About pytycho');
    expect(await chrome.evaluate(`shown()`)).toMatch(/^Write trajectories given as NumPy arrays/);
    await key('Escape', 27);
    expect(await chrome.evaluate(`shown()`)).toBeNull();
  }, 60_000);

  it('opens a tooltip by a tap on its icon, closes it by a second tap, and follows the label instead of opening it', async () => {
    await emulate(390, 844, true);
    await open('public/');
    await chrome.evaluate(`document.querySelector('.install').scrollIntoView({ block: 'center' })`);
    const icon = await chrome.evaluate<{ x: number; y: number }>(`center('.install .observer-info')`);
    await tap(icon);
    expect(await chrome.evaluate(`shown()`)).toMatch(/^Write trajectories given as NumPy arrays/);
    await tap(icon);
    expect(await chrome.evaluate(`shown()`)).toBeNull();
    await chrome.evaluate(`document.querySelector('.tile.locked').scrollIntoView({ block: 'center' })`);
    await tap(await chrome.evaluate(`center('.tile.locked .observer-lock')`));
    expect(await chrome.evaluate(`shown()`)).toBe(LOCKED);
    await tap(await chrome.evaluate(`center('.tile.locked h2 a')`));
    await chrome.evaluate(`new Promise((r) => setTimeout(r, 300))`);
    expect(await chrome.evaluate<string>('location.pathname + location.search')).toBe('/public/access/?for=propagator');
  }, 60_000);

  for (const { name, width, height, phone } of VIEWS) {
    it(`keeps every part of the DyLAN access verification page in place on ${name} while access is verified, once it is verified, and when it could not be verified`, async () => {
      await emulate(width, height, phone);
      probe = 'hang';
      await chrome.send('Page.navigate', { url: 'about:blank' });
      await open('public/access/?for=propagator#tyo=sent');
      const verifying = await access();
      await release();
      await stateIs('unverified');
      const unverified = await access();
      const { report, forwarded } = await verify('public/access/?for=propagator#tyo=sent');
      expect([verifying.state, verifying.said, verifying.open]).toEqual(['verifying', SAID.verifying, 'hidden']);
      expect([unverified.state, unverified.said, unverified.open]).toEqual(['unverified', SAID.unverified, 'visible']);
      expect(unverified.href).toBe(`${tailnet}propagator/#tyo=sent`);
      expect(report.said).toBe(`${SAID.verified} Astrodynamics propagator is being opened…`);
      expect(forwarded).toEqual([`${tailnet}propagator/#tyo=sent`]);
      expect(unverified.places).toEqual(verifying.places);
      expect(report.places).toEqual(verifying.places);
    }, 60_000);
  }

  it('waits for more than 4 s for the answer to the question of the browser on the local network, and then verifies DyLAN access', async () => {
    await emulate(390, 844, true);
    await localNetwork('prompt');
    probe = 'hang';
    await open('public/access/?for=propagator');
    const [before, seen] = [navigations.length, reports.length];
    await new Promise((r) => setTimeout(r, 6000));
    const waiting = await access();
    expect([waiting.state, waiting.said, waiting.open]).toEqual(['verifying', SAID.verifying, 'hidden']);
    await answer();
    await until(() => navigations.length > before && reports.length > seen, 'the forwarding');
    expect(reports[seen]!.places).toEqual(waiting.places);
    expect(navigations.slice(before)).toEqual([`${tailnet}propagator/`]);
  }, 60_000);

  for (const query of ['', '?for=catalog', '?for=https://example.com/', '?for=..%2F..%2Fexample', '?for=__proto__']) {
    it(`forwards a member to the root of the DyLAN-licensed build, without naming a tool, from access/${query}`, async () => {
      await emulate(1440, 900, false);
      const { report, forwarded } = await verify(`public/access/${query}`);
      expect(report.said).toBe(SAID.verified);
      expect(forwarded).toEqual([tailnet]);
    }, 60_000);
  }

  it('offers the DyLAN-licensed tools of the header under Send to of the Object menu of the catalog tool, at the access page in the public build and at the tools in the licensed build', async () => {
    await emulate(1440, 900, false);
    const seen: Record<string, unknown> = {};
    for (const build of ['public', 'licensed']) {
      await open(`${build}/catalog/`);
      await catalogReady();
      seen[build] = await run(`
        const family = document.querySelector('[name=family]');
        family.value = 'lyapunov';
        family.dispatchEvent(new Event('change', { bubbles: true }));
        await catalogPage.idle();
        const { catalog, slot } = catalogPage;
        await catalogPage.sent;
        const { sends, menu } = catalogPage.ui;
        const decoded = await tycho.decodeLink(sends[0].link);
        return {
          items: sends.map((s) => [s.label, s.link.slice(0, s.link.indexOf('#tyo=') + 5), menu.targets.find((t) => t.id === s.id).disabled]),
          same: JSON.stringify(decoded) === JSON.stringify([catalog.object(slot.record.key, slot.member)]),
        };`);
    }
    expect(seen.public).toEqual({
      items: [
        ['Astrodynamics propagator', `${origin}/public/access/?for=propagator#tyo=`, false],
        ['Differential corrector', `${origin}/public/access/?for=corrector#tyo=`, false],
        ['Transfer optimizer, departure', `${origin}/public/access/?for=optimizer&role=departure#tyo=`, false],
        ['Transfer optimizer, arrival', `${origin}/public/access/?for=optimizer&role=arrival#tyo=`, false],
      ],
      same: true,
    });
    expect(seen.licensed).toEqual({
      items: [
        ['Astrodynamics propagator', `${origin}/licensed/propagator/#tyo=`, false],
        ['Differential corrector', `${origin}/licensed/corrector/#tyo=`, false],
        ['Transfer optimizer, departure', `${origin}/licensed/optimizer/?role=departure#tyo=`, false],
        ['Transfer optimizer, arrival', `${origin}/licensed/optimizer/?role=arrival#tyo=`, false],
      ],
      same: true,
    });
  }, 60_000);

  for (const build of ['public', 'licensed']) {
    it(`copies the link of an object with the address of tycho.observer from the object tool of the ${build} build`, async () => {
      await emulate(1440, 900, false);
      const copied: string[] = [];
      for (const fragment of [EXAMPLE, 'system']) {
        await open(`${build}/o/`);
        copied.push(
          await run<string>(`
            const fragment = ${JSON.stringify(fragment)} === 'system' ? await tycho.encodeLink([{ kind: 'system', recipe: { model: 'cr3bp/1', mass_ratio: 0.1 } }]) : '#' + ${JSON.stringify(EXAMPLE)};
            location.hash = fragment;
            const button = document.getElementById('copy-link');
            const t0 = Date.now();
            while (button.disabled || !objectPage.drawn) {
              if (Date.now() - t0 > 30000) throw new Error('the object was not displayed');
              await new Promise((r) => setTimeout(r, 50));
            }
            let written = null;
            navigator.clipboard.writeText = async (text) => { written = text; };
            button.click();
            while (written === null) await new Promise((r) => setTimeout(r, 50));
            return written;`),
        );
      }
      expect(copied[0]).toBe(`https://tycho.observer/o/#${EXAMPLE}`);
      expect(copied[1]).toMatch(/^https:\/\/tycho\.observer\/o\/#tyo=/);
    }, 60_000);
  }
});
