import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, relative } from 'node:path';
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

  for (const { name, width, height, phone } of SIZES.slice(0, 2)) {
    const gesture = phone ? 'a drag of one finger' : 'the wheel';
    it(`scrolls the page with ${gesture} over each panel of each viewer, and leaves ${gesture} to a panel only after this panel was pressed, on ${name}`, async () => {
      await emulate(width, height, phone);
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}` });
      await chrome.evaluate(DRAWN);
      const panels = `[...document.querySelectorAll('tycho-viewer')].flatMap((v) => [...v.shadowRoot.querySelectorAll('.panel')])`;
      const count = await chrome.evaluate<number>(`${panels}.length`);
      const still = `(async () => {
        for (let same = 0, last = scrollY; same < 6; last = scrollY) {
          await new Promise((r) => requestAnimationFrame(r));
          same = scrollY === last ? same + 1 : 0;
        }
        return { scroll: scrollY, pressed: ${panels}.map((p) => p.classList.contains('pressed')) };
      })()`;
      const scrolled = async (at: { x: number; y: number; down: boolean }) => {
        const before = await chrome.evaluate<{ scroll: number; pressed: boolean[] }>(still);
        if (phone) await chrome.touchDrag(at.x, at.y, at.down ? -100 : 100);
        else await chrome.send('Input.synthesizeScrollGesture', { x: at.x, y: at.y, yDistance: at.down ? -100 : 100, gestureSourceType: 'mouse', speed: 1200 });
        const after = await chrome.evaluate<{ scroll: number; pressed: boolean[] }>(still);
        return { by: Math.abs(after.scroll - before.scroll), pressed: after.pressed };
      };
      expect(count).toBe(previewed ? 3 : 2);
      for (let k = 0; k < count; k++) {
        const at = await chrome.evaluate<{ x: number; y: number; down: boolean }>(`(async () => {
          const body = ${panels}[${k}].querySelector('.pbody');
          body.scrollIntoView({ block: 'center' });
          for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r));
          const r = body.getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), down: scrollY + 100 <= document.documentElement.scrollHeight - innerHeight };
        })()`);
        const idle = await scrolled(at);
        expect(idle.by).toBeGreaterThan(50);
        expect(idle.pressed).toEqual(Array(count).fill(false));
        const again = await chrome.evaluate<{ x: number; y: number; down: boolean }>(`(() => {
          const r = ${panels}[${k}].querySelector('.pbody').getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), down: scrollY + 100 <= document.documentElement.scrollHeight - innerHeight };
        })()`);
        if (phone) await chrome.touchTap(again.x, again.y);
        else
          for (const type of ['mousePressed', 'mouseReleased'])
            await chrome.send('Input.dispatchMouseEvent', {
              type,
              x: again.x,
              y: again.y,
              button: 'left',
              buttons: type === 'mousePressed' ? 1 : 0,
              clickCount: 1,
            });
        const taken = await scrolled(again);
        expect(taken.by).toBe(0);
        expect(taken.pressed).toEqual(Array.from({ length: count }, (_, i) => i === k));
      }
      expect(await chrome.evaluate('window.__errors')).toEqual([]);
    }, 60_000);
  }

  for (const { name, width, height, phone } of SIZES.slice(0, 3)) {
    it(`shows the house icon alone, without the words Timeline view, in each panel of the hero whose view was turned on ${name}, and keeps the panels in place`, async () => {
      await emulate(width, height, phone);
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}` });
      await chrome.evaluate(DRAWN);
      const bodies = `[...document.querySelector('.hero tycho-viewer').shadowRoot.querySelectorAll('.pbody')]`;
      const places = `JSON.stringify(${bodies}.map((b) => b.getBoundingClientRect()))`;
      const before = await chrome.evaluate<string>(places);
      const count = await chrome.evaluate<number>(`${bodies}.length`);
      expect(count).toBe(2);
      for (let k = 0; k < count; k++) {
        const at = await chrome.evaluate<{ x: number; y: number; hidden: boolean }>(`(() => {
          const r = ${bodies}[${k}].getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), hidden: ${bodies}[${k}].querySelector('.follow').hidden };
        })()`);
        expect(at.hidden).toBe(true);
        const mouse = (type: string, x: number, y: number) =>
          chrome.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
        await mouse('mousePressed', at.x, at.y);
        for (let i = 1; i <= 5; i++) await mouse('mouseMoved', at.x + 8 * i, at.y + 4 * i);
        await mouse('mouseReleased', at.x + 40, at.y + 20);
        const button = await chrome.evaluate<{ shown: boolean; text: string; name: string | null; box: number[]; body: number[] }>(`(async () => {
          const body = ${bodies}[${k}], follow = body.querySelector('.follow');
          for (let i = 0; i < 60 && follow.hidden; i++) await new Promise((r) => requestAnimationFrame(r));
          const [r, b] = [follow.getBoundingClientRect(), body.getBoundingClientRect()];
          return { shown: !follow.hidden, text: follow.textContent, name: follow.getAttribute('aria-label'), box: [r.left, r.top, r.right, r.bottom], body: [b.left, b.top, b.right, b.bottom] };
        })()`);
        expect(button).toMatchObject({ shown: true, text: '', name: 'Reset view' });
        const [left, top, right, bottom] = button.box as [number, number, number, number];
        expect(right - left).toBe(bottom - top);
        expect(right - left).toBeGreaterThanOrEqual(28);
        expect(left).toBeGreaterThanOrEqual(button.body[0]!);
        expect(top).toBeGreaterThanOrEqual(button.body[1]!);
        expect(right).toBeLessThanOrEqual(button.body[2]!);
        expect(bottom).toBeLessThanOrEqual(button.body[3]!);
      }
      expect(await chrome.evaluate<string>(places)).toBe(before);
      expect(await chrome.evaluate('window.__errors')).toEqual([]);
    }, 60_000);
  }

  it('shows the scene of the new shape after the window is resized from a desktop to a phone', async () => {
    const [desktop, phone] = SIZES;
    await emulate(desktop!.width, desktop!.height, false);
    await chrome.send('Page.navigate', { url: `${origin}${PREFIX}` });
    await chrome.evaluate(DRAWN);
    await emulate(phone!.width, phone!.height, false);
    const after = await chrome.evaluate<{ viewers: number; drawn: string[]; errors: string[] }>(`(async () => {
      const t0 = Date.now();
      while (!window.__drawnScenes.includes('hero/${phone!.scene}.tys')) {
        if (Date.now() - t0 > 30000) throw new Error('the viewer did not display the scene of the new shape');
        await new Promise((r) => setTimeout(r, 50));
      }
      return { viewers: document.querySelectorAll('.hero tycho-viewer').length, drawn: window.__drawnScenes, errors: window.__errors };
    })()`);
    expect(after.drawn).toEqual([`hero/${desktop!.scene}.tys`, `hero/${phone!.scene}.tys`]);
    expect(after.viewers).toBe(1);
    expect(after.errors).toEqual([]);
  }, 60_000);

  it('shows the scene of a touch screen after a touch screen takes the place of the mouse, without a resize', async () => {
    const [desktop] = SIZES;
    await emulate(desktop!.width, desktop!.height, false);
    await chrome.send('Page.navigate', { url: `${origin}${PREFIX}` });
    await chrome.evaluate(DRAWN);
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    const scenes = await chrome.evaluate<string[]>(`(async () => {
      const t0 = Date.now();
      while (!window.__drawnScenes.includes('hero/wide.tys')) {
        if (Date.now() - t0 > 30000) throw new Error('the viewer did not display the scene of a touch screen');
        await new Promise((r) => setTimeout(r, 50));
      }
      return window.__drawnScenes;
    })()`);
    expect(scenes).toEqual(['hero/tall.tys', 'hero/wide.tys']);
  }, 60_000);
});

const buildable = existsSync(join(root, 'web/dist/tycho.js')) && spawnSync('uv', ['--version']).status === 0;

const PHRASES = ['natural dynamics exploration', 'periodic orbit discovery', 'rigorous stability analysis', 'optimal trajectory design'];
const NAME = 'tycho.observer';
const LOCKED = 'For holders of a DyLAN license.';
const HEADER = '.observer-mark, .observer-logo, .observer-tools li, .observer-tools a, .observer-elsewhere a, .observer-menu';
const PREVIEW = '.preview, .preview h2, .preview h2 a, .preview p, .preview tycho-viewer';
const LANDING = `${HEADER}, .stage, h1, .tile, .tile .pv, .tile h2, .tile h2 a, .tile p, ${PREVIEW}, .install, .pip, .install p, .foot, .foot p`;
const OUTSIDE_MENU = `.observer-mark, .observer-logo, .observer-menu, .stage, h1, .tile, .tile .pv, .tile h2, .tile p, ${PREVIEW}, .install, .pip, .foot`;
const PREVIEWS = `.pv, .pv-pill, .tile, .tile h2, .tile h2 a, .tile p, .observer-lock, ${PREVIEW}, .install`;
const LABELS = '.observer-mark, .observer-menu, h1, .lead, .tile h2 a, .tile p, .preview h2 a, .preview p, .pip code, .install p, .foot p';
const VIEWS = [
  { name: 'a desktop', width: 1440, height: 900, phone: false },
  { name: 'a phone', width: 390, height: 844, phone: true },
];
const ONE_ROW = 1200;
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

    it(`keeps every part of the landing page and of the catalog tool in place on ${name} between the locked and the open DyLAN-licensed tools`, async () => {
      await emulate(width, height, phone);
      for (const [path, parts] of [
        ['', LANDING],
        ['catalog/', HEADER],
      ] as const) {
        await open(`public/${path}`);
        const read = () =>
          run<{ places: string[]; locks: number; logo: number[] }>(`
            const img = document.querySelector('.observer-logo img');
            await img.decode();
            const [r, slot] = [img.getBoundingClientRect(), img.parentElement.getBoundingClientRect()];
            return { places: places(${JSON.stringify(parts)}), locks: document.querySelectorAll('[data-tip="${LOCKED}"]').length, logo: [r.width, r.height, r.left - slot.left, r.top - slot.top] };`);
        const locked = await read();
        await open(`licensed/${path}`);
        const unlocked = await read();
        expect(locked.locks).toBe(path === '' ? 6 : 3);
        expect(unlocked.locks).toBe(0);
        for (const { logo } of [locked, unlocked]) expect(logo).toEqual([28, 28, 0, 0]);
        expect(unlocked.places).toEqual(locked.places);
      }
    }, 60_000);

    it(`displays the logo left of the title on ${name}, and the icon of a house in its place ${phone ? 'on keyboard focus' : 'on hover and on keyboard focus'}, without moving a part of the header`, async () => {
      for (const path of ['public/', 'licensed/access/']) {
        await emulate(width, height, phone);
        await open(path);
        const read = () =>
          run<{ logo: string; house: string; places: string[] }>(`
            const [logo, house] = ['img', '.observer-icon'].map((part) => getComputedStyle(document.querySelector('.observer-logo ' + part)).visibility);
            return { logo, house, places: places('header.observer, header.observer *:not(.observer-mark *), h1, main') };`);
        const ends = await run<{ logo: number; title: number }>(
          `return { logo: document.querySelector('.observer-logo').getBoundingClientRect().right, title: document.querySelector('.observer-mark').getBoundingClientRect().left };`,
        );
        expect(ends.logo).toBeLessThan(ends.title);
        const { places } = await read();
        const [rest, house] = [
          { logo: 'visible', house: 'hidden', places },
          { logo: 'hidden', house: 'visible', places },
        ];
        expect(await read()).toEqual(rest);
        if (!phone) {
          const hovered = (await chrome.evaluate<boolean>(`matchMedia('(hover: hover)').matches`)) ? house : rest;
          for (const part of ['.observer-logo', '.observer-mark']) {
            await hover(await chrome.evaluate(`center('${part}')`));
            expect(await read(), part).toEqual(hovered);
            await hover({ x: 5, y: height - 5 });
            expect(await read(), part).toEqual(rest);
          }
        }
        await run(`document.querySelector('.observer-home').focus({ focusVisible: true });`);
        expect(await read()).toEqual(house);
        expect(await run<string>(`return document.querySelector('.observer-home').href;`)).toBe(`${origin}/${path.split('/')[0]}/`);
      }
    }, 60_000);

    it(`keeps every part of the header in place on ${name} when the fire of the title starts, burns at each level, is paused, and is still`, async () => {
      for (const path of ['', 'solar-system-ephemeris/', 'propagator/']) {
        await emulate(width, height, phone);
        await open(`licensed/${path}`);
        const read = `
          const parts = 'header.observer, header.observer *:not(.observer-mark *), h1, main';
          const read = () => [...places(parts), JSON.stringify(texts(document.querySelector('.observer-mark')).map((r) => [r.left, r.top, r.width, r.height].map(Math.round)))];`;
        const seen = await run<{ burning: number; moved: string[] }>(`${read}
          const burning = fire().length;
          const states = [];
          for (const ms of [0, 750, 1500, 3000, 8000, 13000, 14500, 15999]) { seek(ms); states.push(read()); }
          fire().forEach((a) => a.cancel());
          states.push(read());
          document.querySelector('.observer-mark').textContent = '${NAME}';
          const plain = read();
          return { burning, moved: states.flatMap((state) => state.filter((place, k) => place !== plain[k])) };`);
        expect(seen.burning).toBeGreaterThan(0);
        expect(seen.moved).toEqual([]);
      }
    }, 60_000);

    it(`keeps the part below the header of a DyLAN-licensed tool in place on ${name}, in a window without a scroll, before the fire of the title starts, while it burns, and when it is paused`, async () => {
      await emulate(width, height, phone);
      await open('licensed/propagator/');
      const seen = await run<{ burning: string[]; states: Record<string, unknown> }>(`
        const read = () => {
          const { left, top, right, bottom } = document.querySelector('main').getBoundingClientRect();
          scrollTo(100, 100);
          const scrolled = [scrollX, scrollY];
          scrollTo(0, 0);
          return { box: [left, top, right, bottom], scrolled };
        };
        const states = {};
        seek(1500);
        states.paused = read();
        fire().forEach((a) => a.play());
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const burning = fire().map((a) => a.playState);
        states.burning = read();
        fire().forEach((a) => a.cancel());
        document.querySelector('.observer-mark').textContent = '${NAME}';
        states.before = read();
        return { burning, states };`);
      expect(seen.burning).toEqual(Array(4).fill('running'));
      const filled = { box: [0, 48, width, height], scrolled: [0, 0] };
      expect(seen.states).toEqual({ before: filled, burning: filled, paused: filled });
    }, 60_000);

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

    it(`places the logo in the top left corner of the header on ${name}, with one space to its left, above, and below, and keeps the last entry at the gutter on the right`, async () => {
      for (const at of phone ? [320, width, 640] : [768, 1024, width, 1920]) {
        await emulate(at, height, phone);
        for (const path of ['', 'catalog/', 'o/', 'solar-system-ephemeris/', 'access/']) {
          await open(`${path === 'access/' ? 'licensed' : 'public'}/${path}`);
          const seen = await run<{ logo: number[]; right: number; gutter: number }>(`
            const header = document.querySelector('header.observer').getBoundingClientRect();
            const logo = document.querySelector('.observer-logo img').getBoundingClientRect();
            const ends = [...document.querySelectorAll('.observer-elsewhere a, .observer-menu')].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0);
            return { logo: [logo.left - header.left, logo.top - header.top, header.bottom - logo.bottom],
              right: header.right - Math.max(...ends.map((r) => r.right)), gutter: parseFloat(getComputedStyle(document.querySelector('header.observer')).paddingRight) };`);
          expect(seen.logo, `${path} at ${at}`).toEqual([10, 9.5, 10.5]);
          expect(seen.right, `${path} at ${at}`).toBeCloseTo(seen.gutter, 0);
        }
      }
    }, 90_000);

    it(`shows the preview of the Solar system ephemeris page on the landing page on ${name} with the views control, the sun icon, the Reset view button, and the date, plays its clock, and keeps every part in place while a view is opened and its arrays arrive`, async () => {
      await emulate(width, height, phone);
      await open('public/');
      await solarSystemEphemerisReady();
      const first = await run<{
        kiosk: string | null;
        views: (string | null)[];
        tools: (string | null)[];
        bars: number;
        date: string;
        played: boolean;
        fetched: string[];
        wide: number;
        box: number[];
        apart: boolean;
      }>(`
        const root = solarSystemEphemeris.shadowRoot;
        const seen = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility === 'visible';
        const frame = solarSystemEphemeris.store.frame;
        for (const t0 = Date.now(); solarSystemEphemeris.store.frame === frame && Date.now() - t0 < 10000; ) await new Promise((r) => setTimeout(r, 20));
        const box = solarSystemEphemeris.getBoundingClientRect();
        const kept = [...root.querySelectorAll('.views, .pheader .tools, .readout')].filter(seen).map((e) => e.getBoundingClientRect());
        return {
          kiosk: solarSystemEphemeris.getAttribute('kiosk'),
          views: [...root.querySelectorAll('.views button')].filter(seen).map((b) => b.getAttribute('aria-label')),
          tools: [...root.querySelectorAll('.pheader .tools > *')].filter(seen).map((b) => b.getAttribute('aria-label')),
          bars: ['header', 'footer', '.stats'].map((q) => root.querySelector(q)).filter((e) => e !== null && seen(e)).length,
          date: [...root.querySelectorAll('.readout')].filter(seen).map((e) => e.textContent).join(' '),
          played: solarSystemEphemeris.store.frame !== frame,
          fetched: fetchedOfSolarSystemEphemeris(),
          wide: document.documentElement.scrollWidth - innerWidth,
          box: [box.width, box.height],
          apart: kept.length === 3 && kept.every((a, i) => kept.every((b, j) => i === j || a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)),
        };`);
      expect(first.kiosk).toBe('views camera');
      expect(first.views).toEqual(['Solar system', 'Uranus', 'Neptune']);
      expect(first.tools).toEqual(['Toward the light', 'Reset view']);
      expect(first.bars).toBe(0);
      expect(first.date).toMatch(/^Date \[TDB\]2000-\d\d-\d\d \d\d:\d\d$/);
      expect(first.played).toBe(true);
      expect(first.fetched.sort()).toEqual(['arrays.js', 'home.tyd', 'scene.tys', 'views.json']);
      expect(first.wide).toBeLessThanOrEqual(0);
      expect(Math.min(...first.box)).toBeGreaterThan(150);
      expect(first.apart).toBe(true);
      const opened = await run<{ moved: string[]; fetched: string[]; shown: string; panel: string }>(`
        const before = places(${JSON.stringify(LANDING)});
        const moved = new Set();
        const look = () => places(${JSON.stringify(LANDING)}).forEach((place, k) => place !== before[k] && moved.add(place));
        const buttons = [...solarSystemEphemeris.shadowRoot.querySelectorAll('.views:not(.off) button')];
        buttons[1].click();
        const t0 = Date.now();
        while (!solarSystemEphemeris.dataset.shown.split(' ').includes('uranus.tyd')) {
          if (Date.now() - t0 > 30000) throw new Error('the arrays of the view did not arrive');
          look();
          await new Promise((r) => setTimeout(r, 20));
        }
        for (let k = 0; k < 10; k++) {
          look();
          await new Promise((r) => requestAnimationFrame(r));
        }
        return { moved: [...moved], fetched: fetchedOfSolarSystemEphemeris(), shown: solarSystemEphemeris.dataset.shown, panel: Object.values(solarSystemEphemeris.state.panels)[0].panel };`);
      expect(opened.moved).toEqual([]);
      expect(opened.fetched.sort()).toEqual(['arrays.js', 'home.tyd', 'scene.tys', 'uranus-moons.tyd', 'uranus.tyd', 'views.json']);
      expect(opened.shown).toBe('uranus-moons.tyd uranus.tyd');
      expect(opened.panel).toBe('uranus');
      expect(await run<string[]>('return window.__errors;')).toEqual([]);
    }, 60_000);

    it(`says in the preview of the Solar system ephemeris page on ${name} that a view is loading while its file is slow, and that it did not load when the file is answered with 404, asks for it again, and keeps every part in place`, async () => {
      await emulate(width, height, phone, true);
      const press = (wanted: string) =>
        run<{ said: string[]; moved: string[]; shown: string; status: string | null; line: string[] }>(`
          const parts = () => JSON.stringify([
            places(${JSON.stringify(LANDING)}),
            [...solarSystemEphemeris.shadowRoot.querySelectorAll('.views, .pheader .tools, .readout')].map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); }),
          ]);
          const before = parts();
          const said = [], moved = new Set();
          const look = () => {
            const status = solarSystemEphemeris.getAttribute('status');
            if (status !== null && said.at(-1) !== status) said.push(status);
            if (parts() !== before) moved.add(parts());
          };
          [...solarSystemEphemeris.shadowRoot.querySelectorAll('.views:not(.off) button')][1].click();
          const t0 = Date.now();
          while (!solarSystemEphemeris.dataset.shown.split(' ').includes('uranus.tyd')) {
            if (Date.now() - t0 > 30000) throw new Error('the arrays of the view did not arrive, and the viewer said ' + said.join(', then '));
            look();
            await new Promise((r) => setTimeout(r, 20));
          }
          look();
          if (!said.includes(${JSON.stringify(wanted)})) throw new Error('the viewer said ' + JSON.stringify(said));
          for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
          look();
          const line = [...solarSystemEphemeris.shadowRoot.querySelectorAll('.perror')].map((e) => e.textContent);
          return { said, moved: [...moved], shown: solarSystemEphemeris.dataset.shown, status: solarSystemEphemeris.getAttribute('status'), line };`);
      slow.set('uranus.tyd', 2000);
      await open('public/');
      await solarSystemEphemerisReady();
      const late = await press('Uranus is loading…');
      slow.clear();
      expect(late).toMatchObject({ said: ['Uranus is loading…'], moved: [], shown: 'uranus-moons.tyd uranus.tyd', status: null, line: [''] });
      refused.set('uranus.tyd', 1);
      await open('public/');
      await solarSystemEphemerisReady();
      const again = await press('Uranus did not load. It is asked for again.');
      expect(again).toMatchObject({
        said: expect.arrayContaining(['Uranus did not load. It is asked for again.']),
        moved: [],
        shown: 'uranus-moons.tyd uranus.tyd',
        status: null,
        line: [''],
      });
      expect(await run<string[]>('return window.__errors;')).toEqual([]);
    }, 90_000);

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
    it(`displays the text of the Solar system ephemeris page in the font of the menu on ${name}, and keeps every part in place while the date changes`, async () => {
      await emulate(width, height, phone);
      await open('public/solar-system-ephemeris/');
      await solarSystemEphemerisReady();
      const seen = await run<{ menu: string; fonts: string[]; dates: number; places: number }>(`
        solarSystemEphemeris.pause();
        const root = solarSystemEphemeris.shadowRoot;
        const legend = root.querySelector('tycho-legend').shadowRoot;
        if (${phone}) legend.querySelector('button').click();
        const every = (scope) => [...scope.querySelectorAll('*')].flatMap((e) => [e, ...(e.shadowRoot ? every(e.shadowRoot) : [])]);
        const written = every(document.body).filter((e) => !['SCRIPT', 'STYLE'].includes(e.tagName) && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim() !== ''));
        const font = (e) => getComputedStyle(e).fontFamily;
        const parts = [...root.querySelectorAll('header, header h1, footer, footer .cap, footer .cap > *, .pheader, .pheader > *, .readout'), ...legend.querySelectorAll('button, button > *')];
        const date = document.createRange();
        const places = new Set();
        const dates = new Set();
        for (let k = 0; k < 30; k++) {
          solarSystemEphemeris.seek((k * 60) / 30.7);
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          dates.add(root.querySelector('.readout').textContent);
          date.selectNodeContents(root.querySelector('.readout b'));
          places.add(JSON.stringify([...parts, date].map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })));
        }
        return {
          menu: font(document.querySelector('header.observer')),
          fonts: [...new Set(written.filter((e) => !e.matches('.observer-mark')).map(font))],
          dates: dates.size,
          places: places.size,
        };`);
      expect(seen).toEqual({ menu: seen.menu, fonts: [seen.menu], dates: 30, places: 1 });
    }, 60_000);
  }

  it.each([320, 344, 360, 375])(
    'keeps the tools of the Solar system panel in place on a phone %i px wide when the body of the view has a long name',
    async (width) => {
      await emulate(width, 844, true);
      await open('public/solar-system-ephemeris/');
      await solarSystemEphemerisReady();
      const seen = await run<{ before: number[][]; after: number[][] }>(`
      solarSystemEphemeris.pause();
      const header = solarSystemEphemeris.shadowRoot.querySelector('.pheader');
      const places = () => [header, ...header.querySelectorAll('.tools > *')].map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; });
      const before = places();
      header.querySelector('.t').textContent = 'Prometheus';
      header.querySelector('.handle .lbl').textContent = 'inertial, Prometheus';
      return { before, after: places() };`);
      expect(seen.after).toEqual(seen.before);
    },
    60_000,
  );

  for (const reduced of [false, true]) {
    it(`${reduced ? 'keeps the clock of the Solar system ephemeris page paused on arrival under reduced motion' : 'runs the clock of the Solar system ephemeris page on arrival'}`, async () => {
      await emulate(1440, 900, false, reduced);
      await open('public/solar-system-ephemeris/');
      await solarSystemEphemerisReady();
      const clock = await run<{ playing: boolean; moved: boolean }>(`
        const first = solarSystemEphemeris.store.frame;
        for (const t0 = Date.now(); solarSystemEphemeris.store.frame === first && Date.now() - t0 < ${reduced ? 1000 : 10000}; ) await new Promise((r) => setTimeout(r, 20));
        return { playing: solarSystemEphemeris.playing, moved: solarSystemEphemeris.store.frame !== ${reduced ? '0' : 'first'} };`);
      expect(clock).toEqual({ playing: !reduced, moved: !reduced });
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
    it(`labels an Object of the legend of the Solar system ephemeris page on ${name} by its identifier above its model, both whole, and widens the legend only by as much as the Object is wider than the bodies`, async () => {
      await emulate(width, height, phone);
      await open('public/solar-system-ephemeris/');
      await solarSystemEphemerisReady();
      const settle = 'await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));';
      const legend = `solarSystemEphemeris.shadowRoot.querySelector('tycho-legend')`;
      if (phone) await run(`${legend}.shadowRoot.querySelector('button').click(); ${settle}`);
      await run(`for (let x; (x = ${legend}.shadowRoot.querySelector('.rm')) !== null; ) { x.click(); ${settle} }`);
      const widths = `
        const root = ${legend}.shadowRoot;
        const own = (entry) => entry.querySelector('.lb').getBoundingClientRect().right - entry.getBoundingClientRect().left + (entry.querySelector('.rm')?.getBoundingClientRect().width ?? 0);
        const rows = [...root.querySelectorAll('.rows .row')];
        return { legend: ${legend}.getBoundingClientRect().width,
          scene: Math.max(...rows.map((r) => r.querySelector('.lb').getBoundingClientRect().right)) - Math.min(...rows.map((r) => r.getBoundingClientRect().left)),
          objects: [...root.querySelectorAll('.item')].map(own), labels: [...root.querySelectorAll('.item .row')].map((r) => [...r.querySelectorAll('.lb')].map((l) => l.textContent)),
          cut: [...root.querySelectorAll('.item .lb')].map((l) => [l.scrollWidth > l.clientWidth, l.getClientRects().length]) };`;
      const without = await run<{ legend: number; scene: number }>(widths);
      const object = {
        kind: 'periodic-orbit',
        recipe: { model: 'cr3bp/1', mass_ratio: 4.365e-5, state: [0.95, 0, 0, 0, 0.1, 0], period: 3.1 },
        system: { primary_naif: 10, secondary_naif: 799 },
      };
      await run(`document.querySelector('tycho-object-menu').dispatchEvent(new CustomEvent('tycho-object-load', { bubbles: true, detail: { objects: [${JSON.stringify(object)}], source: 'file' } }));
        const t0 = Date.now();
        while (${legend}.shadowRoot.querySelector('.rm') === null) {
          if (Date.now() - t0 > 30000) throw new Error('the Object was not added to the legend');
          await new Promise((r) => setTimeout(r, 50));
        }
        solarSystemEphemeris.pause();
        ${settle}`);
      const shown = await run<{ legend: number; scene: number; objects: number[]; labels: string[][]; cut: [boolean, number][] }>(widths);
      expect(shown.labels).toEqual([[expect.stringMatching(/^[0-9a-z]{8}$/), 'CR3BP']]);
      expect(shown.legend - without.legend, 'the Object widens the legend only by as much as it is wider than the bodies').toBeCloseTo(
        Math.max(0, shown.objects[0]! - without.scene),
        0,
      );
      expect(shown.cut, 'no line of the Object is cut').toEqual([
        [false, 1],
        [false, 1],
      ]);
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

  const shares = async (): Promise<{ top: number; bottom: number }> => {
    const clip = await run<{ x: number; y: number; width: number; height: number }>(
      `const r = document.querySelector('.observer-mark').getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height };`,
    );
    const { data } = (await chrome.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 4 } })) as { data: string };
    return run(`
      const img = Object.assign(new Image(), { src: 'data:image/png;base64,${data}' });
      await img.decode();
      const canvas = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height });
      const context = canvas.getContext('2d');
      context.drawImage(img, 0, 0);
      const { data } = context.getImageData(0, 0, img.width, img.height);
      const lit = [];
      for (let k = 0; k < data.length; k += 4) {
        const [most, least] = [Math.max(data[k], data[k + 1], data[k + 2]), Math.min(data[k], data[k + 1], data[k + 2])];
        if (most > 120) lit.push({ y: Math.floor(k / 4 / img.width), colored: most - least > 50 });
      }
      const [first, last] = [lit[0].y, lit.at(-1).y];
      const share = (from, to) => {
        const part = lit.filter(({ y }) => (y - first) / (last - first) >= from && (y - first) / (last - first) <= to);
        return part.filter((pixel) => pixel.colored).length / part.length;
      };
      return { top: share(0, 0.2), bottom: share(0.8, 1) };`);
  };

  for (const [path, map] of Object.entries({
    '': 'turbo',
    'catalog/': 'turbo',
    'o/': 'turbo',
    'maps/': 'turbo',
    'access/': 'turbo',
    'solar-system-ephemeris/': null,
    'propagator/': 'batlow',
    'corrector/': 'plasma',
    'optimizer/': 'acton',
  })) {
    it(`displays the title of /${path} in the colormap of the page from left to right in the licensed build, where its contrast against the header is at least 3:1`, async () => {
      await emulate(1440, 900, false);
      await open(`licensed/${path}`);
      const seen = await run<{ map: string; image: string; contrasts: number[]; positions: number[]; ends: number[]; missing: string[] }>(`
        const map = document.documentElement.dataset.colormap;
        const id = map.includes('#') ? map.split(' ') : map;
        const image = getComputedStyle(document.querySelector('.observer-fire-map')).backgroundImage;
        const rgb = (text) => text.match(/[\\d.]+/g).slice(0, 3).map(Number);
        const stops = image.match(/rgb\\([^)]+\\)/g).map(rgb);
        const light = (c) => c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, k) => sum + v * [0.2126, 0.7152, 0.0722][k], 0);
        const ground = light(rgb(getComputedStyle(document.querySelector('header.observer')).backgroundColor));
        const contrast = (c) => (light(c) + 0.05) / (ground + 0.05);
        const whole = Array.from({ length: 1001 }, (_, k) => tycho.colormap(id, k / 1000).map((v) => 255 * v));
        const far = (a, b) => Math.hypot(...a.map((v, k) => v - b[k]));
        const seen = whole.flatMap((c, k) => (contrast(c) >= 3 ? [k / 1000] : []));
        const positions = stops.map((stop) => whole.reduce((best, c, k) => (far(stop, c) < far(stop, whole[best]) ? k : best), 0) / 1000);
        const at = (k) => Math.round((1000 * k) / (id.length - 1));
        return {
          map,
          image,
          contrasts: stops.map(contrast),
          positions,
          ends: [seen[0], seen.at(-1)],
          missing: typeof id === 'string' ? [] : id.filter((_, k) => contrast(whole[at(k)]) >= 3 && !positions.some((t) => Math.abs(t - at(k) / 1000) <= 1 / 48)),
        };`);
      if (map === null) expect(seen.map).toMatch(/^#[0-9a-f]{6}( #[0-9a-f]{6}){4}$/i);
      else expect(seen.map).toBe(map);
      expect(seen.image).toMatch(/^linear-gradient\(to right, /);
      const { result } = (await chrome.send('Runtime.evaluate', { expression: `document.querySelector('.observer-home')` })) as {
        result: { objectId: string };
      };
      const spoken = (await chrome.send('Accessibility.getPartialAXTree', { objectId: result.objectId, fetchRelatives: false })) as {
        nodes: { name: { value: string } }[];
      };
      expect(spoken.nodes[0]!.name.value).toBe(NAME);
      expect(Math.min(...seen.contrasts)).toBeGreaterThanOrEqual(3);
      expect(seen.positions).toEqual([...seen.positions].sort((a, b) => a - b));
      expect(seen.positions[0]! - seen.ends[0]!).toBeLessThan(0.012);
      expect(seen.ends[1]! - seen.positions.at(-1)!).toBeLessThan(0.012);
      expect(seen.missing).toEqual([]);
    }, 60_000);
  }

  it('keeps the sentence below the claim of the landing page between the margins on phones, whichever phrase ends it', async () => {
    for (const width of [305, 320, 360, 390, 430]) {
      await emulate(width, 844, true);
      await open('public/');
      const beyond = await run<number[]>(`
        const lead = document.querySelector('.lead');
        const copy = lead.cloneNode(true);
        copy.querySelector('.sr').remove();
        lead.after(copy);
        const own = document.createRange();
        own.selectNodeContents(copy);
        const edge = copy.parentElement.getBoundingClientRect().right - parseFloat(getComputedStyle(copy.parentElement).paddingRight);
        return ${JSON.stringify(PHRASES)}.map((phrase) => {
          copy.querySelector('.typed').textContent = phrase;
          return Math.max(...[...own.getClientRects()].map((r) => r.right)) - edge;
        });`);
      expect(Math.max(...beyond), `${width} px`).toBeLessThanOrEqual(0);
    }
  }, 60_000);

  it('gives the plate with the letters a layer of its own above the layers of the flames, as is needed in Safari on iOS', async () => {
    await emulate(390, 844, true);
    await open('licensed/');
    const layers = await run<string[]>(
      `return [...document.querySelectorAll('.observer-flame, .observer-fire-plate')].map((part) => getComputedStyle(part).willChange);`,
    );
    expect(layers).toEqual(['transform', 'transform', 'transform']);
  }, 60_000);

  it('cuts each letter of the colored title out at the place of the same letter of the plain title', async () => {
    for (const { width, height, phone } of VIEWS) {
      await emulate(width, height, phone);
      await open('licensed/access/');
      const seen = await run<{ cut: number[]; plain: number[]; listed: number }>(`
        const mark = document.querySelector('.observer-mark');
        const hole = mark.querySelector('mask text');
        for (const t0 = Date.now(); !hole.hasAttribute('x') && Date.now() - t0 < 5000; ) await new Promise((r) => setTimeout(r, 20));
        const cut = [...hole.textContent].map((_, k) => mark.querySelector('svg').getBoundingClientRect().left + hole.getStartPositionOfChar(k).x);
        const listed = hole.getAttribute('x').split(' ').length;
        mark.textContent = '${NAME}';
        const range = document.createRange();
        const plain = [...mark.textContent].map((_, k) => { range.setStart(mark.firstChild, k); range.setEnd(mark.firstChild, k + 1); return range.getBoundingClientRect().left; });
        return { cut, plain, listed };`);
      expect(seen.listed).toBe(NAME.length);
      expect(Math.max(...seen.cut.map((left, k) => Math.abs(left - seen.plain[k]!)))).toBeLessThan(0.05);
    }
  }, 60_000);

  it('cuts each letter of the colored title out at its place and in its size when text is enlarged, on arrival or while the page is open', async () => {
    const gaps = (size: string) =>
      run<number[]>(`
        document.documentElement.style.fontSize = '${size}';
        for (let k = 0; k < 3; k++) await new Promise((r) => requestAnimationFrame(r));
        const mark = document.querySelector('.observer-mark');
        const hole = mark.querySelector('mask text');
        const own = document.createRange();
        const title = mark.querySelector('.observer-fire').lastChild;
        const origin = mark.querySelector('svg').getBoundingClientRect().left;
        return [...title.data].flatMap((_, k) => {
          own.setStart(title, k);
          own.setEnd(title, k + 1);
          const [letter, cut] = [own.getBoundingClientRect(), hole.getExtentOfChar(k)];
          return [origin + cut.x - letter.left, k < title.length - 1 ? 0 : cut.width / letter.width - 1];
        });`);
    const first = chrome;
    for (const settings of [[], ['--blink-settings=minimumFontSize=24']]) {
      if (settings.length) chrome = await Chrome.launch(chromePath!, settings);
      try {
        await chrome.send('Page.enable');
        await emulate(1440, 900, false);
        await open('licensed/propagator/');
        for (const size of ['', '24px', '10px', '']) expect(Math.max(...(await gaps(size)).map(Math.abs)), `${settings} ${size}`).toBeLessThan(0.06);
      } finally {
        if (chrome !== first) await chrome.close();
        chrome = first;
      }
    }
  }, 60_000);

  it('leaves the focus ring of the title, and the line below the header when text is enlarged, whole while the fire burns', async () => {
    await emulate(1440, 900, false);
    await open('licensed/access/');
    const rows = async (ys: string) => {
      const clip = await run<{ x: number; width: number; ys: number[] }>(`
        const mark = document.querySelector('.observer-home').getBoundingClientRect();
        const header = document.querySelector('header.observer').getBoundingClientRect();
        return { x: mark.left + 4, width: mark.width - 8, ys: ${ys} };`);
      const colors: string[][] = [];
      for (const y of clip.ys) {
        const { data } = (await chrome.send('Page.captureScreenshot', { format: 'png', clip: { x: clip.x, y, width: clip.width, height: 1, scale: 1 } })) as {
          data: string;
        };
        colors.push(
          await run<string[]>(`
            const img = Object.assign(new Image(), { src: 'data:image/png;base64,${data}' });
            await img.decode();
            const context = Object.assign(document.createElement('canvas'), { width: img.width, height: 1 }).getContext('2d');
            context.drawImage(img, 0, 0);
            const { data } = context.getImageData(0, 0, img.width, 1);
            return [...new Set(Array.from({ length: img.width }, (_, k) => data.slice(4 * k, 4 * k + 3).join(' ')))];`),
        );
      }
      return colors;
    };
    const color = (name: string) =>
      run<string>(`
        const probe = document.querySelector('header.observer').appendChild(Object.assign(document.createElement('i'), { style: 'color: var(${name})' }));
        const seen = getComputedStyle(probe).color.match(/\\d+/g).join(' ');
        probe.remove();
        return seen;`);
    const [ink, line] = [await color('--fg'), await color('--line')];
    await run(`seek(8000); document.querySelector('.observer-home').focus({ focusVisible: true });`);
    expect(await rows('[Math.round(mark.top) - 3, Math.round(mark.bottom) + 2]')).toEqual([[ink], [ink]]);
    await run('document.activeElement.blur();');
    for (const size of ['24px', '32px', '36px']) {
      await run(`document.documentElement.style.fontSize = '${size}';`);
      expect(await rows('[header.bottom - 1]'), size).toEqual([[line]]);
    }
  }, 60_000);

  it('displays the plain title in print and with forced colors, without an error, and burns in its colors once these are turned off', async () => {
    const picture = async () => {
      const clip = await run<{ x: number; y: number; width: number; height: number }>(
        `const r = document.querySelector('.observer-mark').getBoundingClientRect(); return { x: r.left - 10, y: 0, width: r.width + 20, height: 48 };`,
      );
      return ((await chrome.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } })) as { data: string }).data;
    };
    const look = (media: string, scheme?: string) =>
      chrome.send('Emulation.setEmulatedMedia', {
        media,
        features:
          scheme === undefined ? [] : Object.entries({ 'forced-colors': 'active', 'prefers-color-scheme': scheme }).map(([name, value]) => ({ name, value })),
      });
    const plain = async () => {
      await run(`document.querySelector('.observer-mark').textContent = '${NAME}';`);
      return picture();
    };
    await emulate(1440, 900, false);
    try {
      for (const path of ['access/', 'solar-system-ephemeris/', 'corrector/']) {
        for (const [media, scheme] of [['print'], ['', 'light'], ['', 'dark']] as const) {
          await look('');
          await open(`licensed/${path}`);
          expect(await run<number>('seek(8000); return fire().length;')).toBeGreaterThan(0);
          await look(media, scheme);
          const turnedOn = await picture();
          expect(turnedOn === (await plain()), `${path} ${media} ${scheme}`).toBe(true);
          await open(`licensed/${path}`);
          expect((await picture()) === turnedOn, `${path} ${media} ${scheme} on arrival`).toBe(true);
          await look('');
          const seen = await run<{ fills: string[]; color: string; errors: string[] }>(`
            for (const t0 = Date.now(); fire().length === 0 && Date.now() - t0 < 5000; ) await new Promise((r) => setTimeout(r, 20));
            const fills = flames().map((e) => /fill='([^']+)'/.exec(decodeURIComponent(getComputedStyle(e).backgroundImage))[1]);
            return { fills, color: getComputedStyle(document.querySelector('.observer-mark')).color, errors: window.__errors };`);
          expect(seen, `${path} ${media} ${scheme}`).toEqual({ fills: [seen.color, seen.color], color: seen.color, errors: [] });
        }
      }
    } finally {
      await look('');
    }
  }, 60_000);

  it('gives the text of the title once when it is selected', async () => {
    await emulate(1440, 900, false);
    await open('licensed/access/');
    const text = await run<string>(`
      getSelection().selectAllChildren(document.querySelector('.observer-mark'));
      const text = getSelection().toString();
      getSelection().removeAllRanges();
      return text;`);
    expect(text).toBe(NAME);
  }, 60_000);

  it('displays a plain title in the public build, and on a page that is shown as a preview without its header', async () => {
    await emulate(1440, 900, false);
    for (const path of ['', 'catalog/', 'solar-system-ephemeris/', 'access/']) {
      await open(`public/${path}`);
      const seen = await run<{ html: string; burning: number }>(`return { html: document.querySelector('.observer-mark').innerHTML, burning: fire().length };`);
      expect(seen).toEqual({ html: NAME, burning: 0 });
    }
    await open('licensed/catalog/?preview=earth-moon/halo/L1/N');
    expect(await run<number>(`return fire().length;`)).toBe(0);
  }, 60_000);

  it('keeps the title plain and the menu in use on a phone when the map of a page is unknown, or is too dark for the header', async () => {
    await emulate(390, 844, true);
    for (const [map, error] of [
      ['unknown', 'TypeError'],
      ['#101010 #202020', 'RangeError: no color of data-colormap has a contrast of 3:1 against the header: #101010 #202020'],
    ] as const) {
      const { identifier } = (await chrome.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `document.addEventListener('readystatechange', () => (document.documentElement.dataset.colormap = '${map}'), { once: true });`,
      })) as { identifier: string };
      try {
        await open('licensed/access/');
        const seen = await run<{ map: string; title: string; errors: string[]; open: string }>(`
          const menu = document.querySelector('.observer-menu');
          menu.click();
          const { colormap: map } = document.documentElement.dataset;
          return { map, title: document.querySelector('.observer-mark').innerHTML, errors: window.__errors, open: menu.getAttribute('aria-expanded') };`);
        expect(seen).toEqual({ map, title: NAME, errors: [expect.stringContaining(error)], open: 'true' });
      } finally {
        await chrome.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
      }
    }
  }, 60_000);

  it('raises the color of the title from the middle of the letters to the top in 3 s, lowers it in 3 s, and keeps each of the two levels for 10 s, again and again', async () => {
    await emulate(1440, 900, false);
    await open('licensed/access/');
    const at: Record<number, { top: number; bottom: number }> = {};
    for (const ms of [0, 1500, 3000, 8000, 13_000, 14_500, 15_999]) {
      await run(`seek(${ms});`);
      at[ms] = await shares();
    }
    for (const ms of [0, 15_999]) expect(at[ms], String(ms)).toEqual({ top: 1, bottom: 1 });
    for (const ms of [3000, 8000, 13_000]) {
      expect(at[ms]!.top, String(ms)).toBeLessThan(0.3);
      expect(at[ms]!.bottom, String(ms)).toBeGreaterThan(0.95);
    }
    const { identifier } = (await chrome.send('Page.addScriptToEvaluateOnNewDocument', {
      source: 'const wait = window.setTimeout; window.setTimeout = (act, ms, ...given) => wait(act, ms / 10, ...given);',
    })) as { identifier: string };
    await chrome.send('Animation.enable');
    await chrome.send('Animation.setPlaybackRate', { playbackRate: 10 });
    try {
      await open('licensed/access/');
      const seen = await run<{ at: number; levels: number[] }[]>(`
        const seen = [];
        for (const t0 = performance.now(); performance.now() - t0 < 6500; await new Promise((r) => requestAnimationFrame(r)))
          seen.push({ at: document.timeline.currentTime, levels: levels() });
        return seen;`);
      const [middle, top] = [Math.max(...seen.map((s) => s.levels[0]!)), Math.min(...seen.map((s) => s.levels[0]!))];
      expect(middle).toBeCloseTo(0.325, 2);
      expect(top).toBeCloseTo(-0.7, 2);
      const phases: { name: string; from: number; to: number }[] = [];
      for (const s of seen) {
        const name = Math.abs(s.levels[0]! - middle) < 0.001 ? 'middle' : Math.abs(s.levels[0]! - top) < 0.001 ? 'top' : 'between';
        if (phases.at(-1)?.name === name) phases.at(-1)!.to = s.at;
        else phases.push({ name, from: s.at, to: s.at });
      }
      const whole = phases.slice(1, -1).map(({ name, from, to }) => ({ name, seconds: (to - from) / 1000 }));
      expect(whole.length).toBeGreaterThanOrEqual(4);
      expect(phases.map(({ name }) => name).join(' ')).toContain('middle between top between middle between top');
      for (const { name, seconds } of whole) expect(Math.abs(seconds - (name === 'between' ? 3 : 10)), JSON.stringify(whole)).toBeLessThan(0.7);
    } finally {
      await chrome.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
      await chrome.send('Animation.setPlaybackRate', { playbackRate: 1 });
      await chrome.send('Animation.disable');
    }
  }, 60_000);

  it('gives the fire the flames of the mockup, and moves them without a mask, a blur, or a property other than transform and translate', async () => {
    await emulate(1440, 900, false);
    await open('licensed/access/');
    const seen = await run<{ edges: string[]; sizes: string[]; periods: number[]; moved: string[]; styles: string[] }>(`
      const looks = (e) => { const s = getComputedStyle(e); return [s.maskImage, s.filter, s.backdropFilter, s.clipPath, s.mixBlendMode].join(' '); };
      const parents = (e) => (e.matches('.observer-mark') ? [e] : [e, ...parents(e.parentElement)]);
      const skipped = ['offset', 'computedOffset', 'easing', 'composite'];
      seek(8000);
      const frames = fire().map((a) => ({ keys: Object.keys(a.effect.getKeyframes()[0]).filter((key) => !skipped.includes(key)), timing: a.effect.getTiming() }));
      return {
        edges: flames().map((e) => /<path[^>]* d='([^']+)'/.exec(decodeURIComponent(getComputedStyle(e).backgroundImage))[1]),
        sizes: flames().map((e) => getComputedStyle(e).backgroundSize.split(' ').map((v) => (parseFloat(v) / parseFloat(getComputedStyle(e).fontSize)).toFixed(2)).join(' ')),
        periods: frames.filter(({ keys }) => keys.includes('translate')).map(({ timing }) => timing.duration),
        moved: [...new Set(frames.flatMap(({ keys }) => keys))].sort(),
        styles: [...new Set(flames().flatMap(parents).map(looks))],
      };`);
    expect(seen.edges).toEqual([
      'M0 40 C8 36 12 14 18 2 C22 18 26 30 34 36 C42 30 46 18 50 12 C54 24 58 34 66 38 C76 34 82 10 90 0 C96 16 100 30 112 36 C122 30 128 20 132 16 C136 26 142 34 152 38 C162 32 168 8 176 4 C182 20 190 32 200 38 C208 38 214 40 220 40 V-194 H0Z',
      'M0 42 C10 38 16 20 22 10 C28 24 34 34 46 38 C56 32 62 16 70 6 C76 22 84 34 96 40 C106 34 112 22 118 18 C124 28 132 36 144 40 C154 40 162 42 170 42 V-194 H0Z',
    ]);
    expect(seen.sizes).toEqual(['2.20 2.40', '1.70 2.40']);
    expect(seen.periods).toEqual([1600, 1100]);
    expect(seen.moved).toEqual(['transform', 'translate']);
    expect(seen.styles).toEqual(['none none none none normal']);
  }, 60_000);

  it('shows the title fully colored and still under reduced motion, also when the setting is changed while the page is open', async () => {
    const still = async () => ({ burning: await run<number>('return fire().length;'), ...(await shares()) });
    const reduce = async (value: string, burning: boolean) => {
      await chrome.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
      await run(`
        for (const t0 = Date.now(); fire().length > 0 !== ${burning}; await new Promise((r) => setTimeout(r, 20)))
          if (Date.now() - t0 > 5000) throw new Error('the fire did not ${burning ? 'start' : 'stop'}');`);
    };
    await emulate(1440, 900, false, true);
    await open('licensed/access/');
    expect(await still()).toEqual({ burning: 0, top: 1, bottom: 1 });
    await reduce('no-preference', true);
    await reduce('reduce', false);
    expect(await still()).toEqual({ burning: 0, top: 1, bottom: 1 });
  }, 60_000);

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

  it('asks the server again, and not the cache of the browser, for a file that the viewer refused and that the server lets the browser keep for ten minutes', async () => {
    await emulate(1440, 900, false);
    cached.add('home.tyd');
    swapped.set('home.tyd', 'uranus.tyd');
    answered.delete('home.tyd');
    await open('public/solar-system-ephemeris/');
    await solarSystemEphemerisReady();
    cached.clear();
    expect(answered.get('home.tyd')).toBe(2);
    expect(await run<(string | null)[]>(`return [solarSystemEphemeris.getAttribute('status'), solarSystemEphemeris.dataset.shown];`)).toEqual([null, '']);
    expect(await run<string[]>('return window.__errors;')).toEqual([]);
  }, 60_000);

  it('asks again for the file of a view when its download has stalled for 20 s, and says that the view is loading and then that it did not load', async () => {
    await emulate(1440, 900, false);
    await open('public/solar-system-ephemeris/');
    await solarSystemEphemerisReady();
    stalled.add('uranus.tyd');
    const view = await run<{ said: string[]; stalls: number; status: string | null }>(`
      const said = [];
      const timer = window.setTimeout.bind(window);
      let stalls = 0;
      window.setTimeout = (run, ms, ...rest) => timer(run, ms === 20000 ? (stalls++, 2000) : ms, ...rest);
      [...solarSystemEphemeris.shadowRoot.querySelectorAll('.views:not(.off) button')][1].click();
      const t0 = Date.now();
      while (!solarSystemEphemeris.dataset.shown.split(' ').includes('uranus.tyd')) {
        if (Date.now() - t0 > 40000) throw new Error('the arrays of the view did not arrive, and the viewer said ' + said.join(', then '));
        const status = solarSystemEphemeris.getAttribute('status');
        if (status !== null && said.at(-1) !== status) said.push(status);
        await new Promise((r) => setTimeout(r, 20));
      }
      return { said, stalls, status: solarSystemEphemeris.getAttribute('status') };`);
    expect(view.said).toEqual(['Uranus is loading…', 'Uranus did not load. It is asked for again.']);
    expect(view.stalls).toBeGreaterThan(0);
    expect(view.status).toBeNull();
    expect(await run<string[]>('return window.__errors;')).toEqual([]);
  }, 90_000);

  for (const { name, width, height, phone } of VIEWS) {
    it(`fetches the small moons of a planet on ${name} only when their switch at the end of its list is on, says that they are loading, shows them in a wider view, and keeps the other parts in place`, async () => {
      await emulate(width, height, phone);
      await open('public/solar-system-ephemeris/');
      await solarSystemEphemerisReady();
      slow.set('small-moons-of-uranus.tyd', 2000);
      const file = 'small-moons-of-uranus.tyd';
      const seen = await run<{ early: string[]; said: string[]; dots: number[]; away: number[]; moved: string[]; fetched: string[] }>(`
        const root = solarSystemEphemeris.shadowRoot;
        const later = async (ready, what) => {
          for (const t0 = Date.now(); !ready(); await new Promise((r) => setTimeout(r, 20))) if (Date.now() - t0 > 20000) throw new Error(what);
        };
        const arrived = (name) => later(() => solarSystemEphemeris.dataset.shown.split(' ').includes(name), name + ' did not arrive');
        const panel = () => solarSystemEphemeris.renderer.panels.values().next().value;
        const dots = () => [...panel().draws.values()].filter((d) => d.layer.visible?.input === 'small-moons-of-uranus').flatMap((d) => [0, 1].filter((k) => d.headAt(k) !== null)).length;
        const away = () => panel().camera.position.length();
        const parts = () => [...root.querySelectorAll('.pheader, .pheader .tools > *, header, footer, .views button, .readout')]
          .map((e) => { const r = e.getBoundingClientRect(); return [e.className, r.left, r.top, r.width, r.height].join(' '); });
        const settled = async () => { await new Promise((r) => setTimeout(r, 1500)); };
        [...root.querySelectorAll('.views:not(.off) button')][1].click();
        await arrived('uranus.tyd');
        await settled();
        const early = fetchedOfSolarSystemEphemeris();
        const before = parts();
        const distances = [away()];
        const said = [];
        const flip = () => {
          const more = [...root.querySelectorAll('.inner .views:not(.off) > button')].at(-1);
          more.click();
          [...root.querySelectorAll('.menu label')].find((l) => l.textContent.includes('2 small moons')).click();
          more.click();
        };
        flip();
        await later(() => solarSystemEphemeris.getAttribute('status') !== null, 'the viewer said nothing');
        said.push(solarSystemEphemeris.getAttribute('status'));
        await arrived('${file}');
        await settled();
        const shown = [dots()];
        distances.push(away());
        const moved = parts().filter((part, k) => part !== before[k]);
        flip();
        await settled();
        shown.push(dots());
        return { early, said, dots: shown, away: distances, moved, fetched: fetchedOfSolarSystemEphemeris() };`);
      slow.clear();
      expect(seen.early).not.toContain(file);
      expect(seen.fetched).toContain(file);
      expect(seen.said).toEqual(['The data of the 2 small moons is loading…']);
      expect(seen.dots).toEqual([2, 0]);
      expect(seen.away[1]).toBeGreaterThan(2 * seen.away[0]!);
      expect(seen.moved).toEqual([]);
      expect(await run<string[]>('return window.__errors;')).toEqual([]);
    }, 60_000);
  }

  it('fetches the file of a view that is shown in a second panel of the Solar system ephemeris page', async () => {
    await emulate(1440, 900, false);
    await open('public/solar-system-ephemeris/');
    await solarSystemEphemerisReady();
    const added = await run<{ panels: string[]; shown: string }>(`
      solarSystemEphemeris.shadowRoot.querySelector('button.add').click();
      await new Promise((r) => requestAnimationFrame(r));
      [...solarSystemEphemeris.shadowRoot.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent === 'Uranus').click();
      const t0 = Date.now();
      while (!solarSystemEphemeris.dataset.shown.split(' ').includes('uranus.tyd')) {
        if (Date.now() - t0 > 10000) throw new Error('the arrays of the second panel did not arrive');
        await new Promise((r) => setTimeout(r, 20));
      }
      return { panels: Object.values(solarSystemEphemeris.state.panels).map((p) => p.panel), shown: solarSystemEphemeris.dataset.shown };`);
    expect(added).toEqual({ panels: ['full', 'uranus'], shown: 'uranus-moons.tyd uranus.tyd' });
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

  for (const { name, width, height, phone } of VIEWS) {
    it(`displays every page in black on ${name} that is set to light`, async () => {
      await emulate(width, height, phone);
      await chrome.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
      const pages = ['', 'solar-system-ephemeris/', 'catalog/', 'o/', 'maps/', 'access/'];
      const seen: unknown[] = [];
      for (const path of pages) {
        await open(`public/${path}`);
        seen.push(
          await run(`
            const themes = [...document.querySelectorAll('tycho-viewer')].map((viewer) => viewer.getAttribute('theme'));
            const ground = getComputedStyle(document.body).backgroundColor;
            document.body.style.color = 'light-dark(white, black)';
            return [ground, getComputedStyle(document.body).color, themes.every((theme) => theme === 'dark')];`),
        );
      }
      expect(seen).toEqual(pages.map(() => ['rgb(5, 7, 10)', 'rgb(0, 0, 0)', true]));
    }, 60_000);
  }

  it('sets the size in the link Save as HTML of the header in tabular figures', async () => {
    await emulate(1440, 900, false);
    await open('licensed/propagator/');
    expect(await run<string>(`return getComputedStyle(document.querySelector('[data-bytes]')).fontVariantNumeric;`)).toBe('tabular-nums');
  }, 60_000);

  it('displays the copy button of the landing page as copied only after the text was copied, without an error when the browser refuses', async () => {
    await emulate(1440, 900, false);
    await open('public/');
    const seen = await run<{ refused: boolean; copied: boolean; errors: string[] }>(`
      const button = document.querySelector('.copy');
      const press = async (write) => {
        navigator.clipboard.writeText = write;
        button.click();
        await new Promise((r) => setTimeout(r, 100));
        return button.classList.contains('copied');
      };
      const refused = await press(async () => { throw new DOMException('Write permission denied.', 'NotAllowedError'); });
      const copied = await press(async () => {});
      return { refused, copied, errors: __errors };`);
    expect(seen).toEqual({ refused: false, copied: true, errors: [] });
  }, 60_000);

  it('moves the focus through the header of a page with Save as HTML in the order of its places, before and after the window crosses the width of one row', async () => {
    await emulate(ONE_ROW - 1, 900, false);
    await open('licensed/catalog/');
    await catalogReady();
    const order = () =>
      run<boolean>(`
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const focusable = [...document.querySelectorAll('header.observer a, header.observer button')].filter((e) => e.getClientRects().length);
        const place = (e) => (getComputedStyle(document.querySelector('.observer-menu')).display === 'none' ? e.getBoundingClientRect().left : e.getBoundingClientRect().top);
        const inMenu = focusable.filter((e) => e.closest('.observer-links'));
        const places = inMenu.map(place);
        return places.every((p, k) => k === 0 || p >= places[k - 1]);`);
    await run(`document.querySelector('.observer-menu').click();`);
    const collapsed = await order();
    await emulate(ONE_ROW, 900, false);
    const row = await order();
    await emulate(ONE_ROW - 1, 900, false);
    await run(`if (!document.querySelector('header.observer').hasAttribute('data-open')) document.querySelector('.observer-menu').click();`);
    const again = await order();
    expect([collapsed, row, again]).toEqual([true, true, true]);
  }, 60_000);

  for (const [width, button, list] of [
    [1024, '.observer-menu', '.observer-links'],
    [1440, '.observer-more-button', '.observer-more ul'],
  ] as const) {
    it(`keeps the menu of ${button} open at ${width} px when its focused button loses the focus to no element, as on a click on the padding of the menu or on a link in Safari`, async () => {
      await emulate(width, 900, false);
      await chrome.send('Emulation.setFocusEmulationEnabled', { enabled: true });
      await open('public/');
      const seen = await run<boolean[]>(`
        const button = document.querySelector('${button}');
        button.focus();
        button.click();
        const shown = () => getComputedStyle(document.querySelector('${list}')).display !== 'none';
        const before = shown();
        button.blur();
        return [before, shown()];`);
      await chrome.send('Emulation.setFocusEmulationEnabled', { enabled: false });
      expect(seen).toEqual([true, true]);
    }, 60_000);
  }

  for (const path of ['solar-system-ephemeris/', 'catalog/']) {
    it(`keeps the open Tools menu inside a landscape phone over ${path}, scrolled within itself, without a scroll bar of the page or a move of the header`, async () => {
      await emulate(844, 390, true);
      await open(`public/${path}`);
      const seen = await run<{ moved: string[]; grown: number; bottom: number; last: number; height: number }>(`
        const parts = '.observer-mark, .observer-logo, .observer-menu';
        const before = places(parts);
        const tall = document.documentElement.scrollHeight;
        document.querySelector('.observer-menu').click();
        const links = document.querySelector('.observer-links');
        links.scrollTop = links.scrollHeight;
        const last = [...links.querySelectorAll('a')].at(-1).getBoundingClientRect().bottom;
        return { moved: places(parts).filter((place, k) => place !== before[k]), grown: document.documentElement.scrollHeight - tall, bottom: links.getBoundingClientRect().bottom, last, height: innerHeight };`);
      expect(seen.moved).toEqual([]);
      expect(seen.grown).toBe(0);
      expect(seen.bottom).toBeLessThanOrEqual(seen.height);
      expect(seen.last).toBeLessThanOrEqual(seen.height);
    }, 60_000);
  }

  for (const path of ['public/', 'licensed/catalog/']) {
    for (const width of [305, 320]) {
      it(`ends the Tools button and its open menu at the right gutter at ${width} px over ${path}`, async () => {
        await emulate(width, 667, true);
        await open(path);
        const seen = await run<{ menu: number; links: number; gutter: number }>(`
          const menu = document.querySelector('.observer-menu');
          menu.click();
          const gutter = innerWidth - parseFloat(getComputedStyle(document.querySelector('header.observer')).paddingRight);
          return { menu: menu.getBoundingClientRect().right, links: document.querySelector('.observer-links').getBoundingClientRect().right, gutter };`);
        expect(seen.menu).toBeCloseTo(seen.gutter, 1);
        expect(seen.links).toBeCloseTo(seen.gutter, 1);
      }, 60_000);
    }
  }

  for (const width of [320, 390, 768, 820, 1024, ONE_ROW - 1, ONE_ROW, 1280, 1600]) {
    it(`keeps the labels of the header of a DyLAN-licensed tool apart and inside the window at ${width} px, beside its Save as HTML link, with the Tools menu closed and open`, async () => {
      await emulate(width, 900, width < 500);
      await open('licensed/propagator/');
      const seen = await run<{ over: string[]; outside: string[]; wide: boolean; moved: string[]; open: string[] }>(`
        const read = () => {
          const labels = [...document.querySelectorAll('.observer-mark, .observer-links a, .observer-more-button, .observer-menu')]
            .filter((label) => label.getClientRects().length > 0)
            .map((label) => ({ text: wording(label), boxes: texts(label), lines: lines(label) }));
          const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
          const over = labels.flatMap((a, k) =>
            labels.slice(k + 1).filter((b) => a.boxes.some((p) => b.boxes.some((q) => hit(p, q)))).map((b) => a.text + ' over ' + b.text));
          const outside = labels.filter((l) => l.lines !== 1 || l.boxes.some((b) => b.left < 0 || b.right > innerWidth)).map((l) => l.text);
          return { names: labels.map((l) => l.text), over, outside };
        };
        const parts = '.observer-mark, .observer-logo, .observer-menu';
        const before = places(parts);
        const closed = read();
        const menu = document.querySelector('.observer-menu');
        if (menu.getClientRects().length > 0) menu.click();
        const open = read();
        return {
          over: [...closed.over, ...open.over],
          outside: [...closed.outside, ...open.outside],
          wide: document.documentElement.scrollWidth > innerWidth,
          moved: places(parts).filter((place, k) => place !== before[k]),
          open: open.names.filter((name) => name !== 'Tools'),
        };`);
      expect(seen.over).toEqual([]);
      expect(seen.outside).toEqual([]);
      expect(seen.wide).toBe(false);
      expect(seen.moved).toEqual([]);
      expect(seen.open).toEqual([
        NAME,
        'Solar system',
        'Catalog',
        'Propagator',
        'Corrector',
        'Optimizer',
        ...(width < ONE_ROW ? ['Surface maps', 'Docs', 'GitHub', 'Save as HTML, 27.0 MB'] : ['Save as HTML, 27.0 MB', 'More', 'Docs', 'GitHub']),
      ]);
    }, 60_000);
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

  for (const { name, width, height, phone } of VIEWS) {
    it(`displays every map of the maps page on ${name} at its own size, without moving a part while the maps arrive, without two labels on each other, and with each fact on one line inside its card`, async () => {
      await emulate(width, height, phone);
      slow.set('mars.webp', 1500);
      await open('public/maps/');
      const seen = await run<{ moved: string[]; drawn: string[]; over: string[]; wide: boolean; count: number; facts: string[]; outside: string[] }>(`
        const parts = '.observer-mark, .observer-menu, h1, .count, .count tycho-info, .map, .map h2, .kind, .map tycho-info, .picture, .facts, .source, .foot';
        const before = places(parts);
        for (const picture of document.querySelectorAll('.picture')) {
          picture.scrollIntoView({ block: 'center' });
          await new Promise((r) => setTimeout(r, 30));
        }
        const images = [...document.querySelectorAll('.picture img')];
        const t0 = Date.now();
        while (images.some((img) => !img.complete || img.naturalWidth === 0)) {
          if (Date.now() - t0 > 20000) throw new Error('the maps did not arrive');
          await new Promise((r) => setTimeout(r, 50));
        }
        const drawn = images.filter((img) => img.naturalWidth !== Number(img.getAttribute('width')) || img.naturalHeight !== Number(img.getAttribute('height'))).map((img) => img.src);
        const moved = places(parts).filter((place, k) => place !== before[k]);
        const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
        const over = [...document.querySelectorAll('.map')].flatMap((card) => {
          const labels = [...card.querySelectorAll('h2, .kind, tycho-info, dt, dd'), ...card.querySelector('.facts').shadowRoot.querySelectorAll('dt, dd')];
          return labels.flatMap((a, k) => labels.slice(k + 1).filter((b) => !a.contains(b) && hit(a.getBoundingClientRect(), b.getBoundingClientRect())).map((b) => card.id + ': ' + a.textContent + ' over ' + b.textContent));
        });
        const facts = [...document.querySelectorAll('.map .facts')].map((f) => [...f.shadowRoot.querySelectorAll('dd b')].map((b) => b.textContent).join(' | '));
        const outside = [...document.querySelectorAll('.map')].flatMap((card) => {
          const box = card.getBoundingClientRect();
          return [...card.querySelector('.facts').shadowRoot.querySelectorAll('dt, dd b')]
            .filter((e) => e.getClientRects().length !== 1 || e.getBoundingClientRect().right > box.right + 0.5)
            .map((e) => card.id + ': ' + e.textContent);
        });
        return { moved, drawn, over, wide: document.documentElement.scrollWidth > innerWidth, count: images.length, facts, outside };`);
      slow.delete('mars.webp');
      expect(seen.count).toBe(34);
      expect(seen.drawn).toEqual([]);
      expect(seen.moved).toEqual([]);
      expect(seen.over).toEqual([]);
      expect(seen.wide).toBe(false);
      expect(seen.facts).toHaveLength(34);
      expect(seen.facts[0]).toMatch(/^[\d,]+ × [\d,]+ \| [\d.,]+ \| .+$/);
      expect(seen.outside, 'each fact is on one line inside its card').toEqual([]);
      expect(await run<string[]>('return window.__errors;')).toEqual([]);
    }, 60_000);
  }

  it('sets the claim on one line and the sentence on two lines at 320 px, without a label wider than the screen or two labels on each other', async () => {
    await emulate(320, 640, true);
    await open('public/');
    const seen = await run<{ claim: number; sentence: number[]; wide: number; outside: string[]; overlaps: string[] }>(`
      const typed = document.querySelector('.typed');
      const sentence = [];
      for (const phrase of ${JSON.stringify(PHRASES)}) {
        typed.textContent = phrase;
        sentence.push(lines(document.querySelector('.lead')));
      }
      typed.textContent = ${JSON.stringify(PHRASES.reduce((a, b) => (a.length >= b.length ? a : b)))};
      const labels = [...document.querySelectorAll(${JSON.stringify(LABELS)})];
      const boxes = labels.map(texts);
      const outside = labels.filter((e, k) => boxes[k].some((r) => r.left < 0 || r.right > innerWidth + 0.5)).map((e) => e.className || e.tagName);
      const overlaps = [];
      for (let i = 0; i < labels.length; i++)
        for (let j = i + 1; j < labels.length; j++) {
          if (labels[i].contains(labels[j]) || labels[j].contains(labels[i])) continue;
          if (boxes[i].some((a) => boxes[j].some((b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5)))
            overlaps.push(labels[i].textContent.slice(0, 20) + ' / ' + labels[j].textContent.slice(0, 20));
        }
      return { claim: lines(document.querySelector('h1')), sentence, wide: document.documentElement.scrollWidth - innerWidth, outside, overlaps };`);
    expect(seen.claim).toBe(1);
    expect(seen.sentence).toEqual([2, 2, 2, 2]);
    expect(seen.wide).toBeLessThanOrEqual(0);
    expect(seen.outside).toEqual([]);
    expect(seen.overlaps).toEqual([]);
  }, 60_000);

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

  it('places a tooltip on a phone where a page that is opened on the phone places it, after the tooltip was shown on a desktop', async () => {
    const placed = async () => {
      await chrome.evaluate(`document.querySelector('.install').scrollIntoView({ block: 'center' })`);
      await tap(await chrome.evaluate(`center('.install .observer-info')`));
      return chrome.evaluate<number[]>(
        `(() => { const b = document.getElementById('tycho-tip').getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(Math.round); })()`,
      );
    };
    await emulate(390, 844, true);
    await open('public/');
    const opened = await placed();
    await emulate(1440, 900, false);
    await open('public/');
    await chrome.evaluate(`document.querySelector('.install').scrollIntoView({ block: 'center' })`);
    await hover(await chrome.evaluate(`center('.install .observer-info')`));
    expect(await chrome.evaluate(`shown()`)).toMatch(/^Write trajectories given as NumPy arrays/);
    await hover({ x: 5, y: 600 });
    await emulate(390, 844, true);
    expect(await placed()).toEqual(opened);
  }, 60_000);

  it('moves an open tooltip with its icon when a phone is turned, to the place where the tooltip is opened after the turn', async () => {
    const box = `(() => { const b = document.getElementById('tycho-tip').getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(Math.round); })()`;
    await emulate(390, 844, true);
    await open('public/');
    await chrome.evaluate(`document.querySelector('.tile h2').scrollIntoView({ block: 'center' })`);
    await tap(await chrome.evaluate(`center('.tile h2 .observer-info')`));
    const upright = await chrome.evaluate<number[]>(box);
    await emulate(844, 390, true);
    await chrome.evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    const turned = await chrome.evaluate<number[]>(box);
    await chrome.evaluate(`(() => { const icon = document.querySelector('.tile h2 .observer-info'); icon.click(); icon.click(); })()`);
    expect(await chrome.evaluate(`shown()`)).not.toBeNull();
    expect(turned).not.toEqual(upright);
    expect(turned).toEqual(await chrome.evaluate<number[]>(box));
  }, 60_000);

  it('closes an open tooltip when its icon leaves the window at a resize or at a scroll', async () => {
    const frames = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`;
    const opened = async () => {
      await emulate(390, 844, true);
      await open('public/');
      await chrome.evaluate(`scrollBy(0, document.querySelector('.tile h2 .observer-info').getBoundingClientRect().top - 780)`);
      await chrome.evaluate(frames);
      await tap(await chrome.evaluate(`center('.tile h2 .observer-info')`));
      expect(await chrome.evaluate(`shown()`)).not.toBeNull();
    };
    await opened();
    await emulate(390, 400, true);
    await chrome.evaluate(frames);
    expect(await chrome.evaluate<number>(`document.querySelector('.tile h2 .observer-info').getBoundingClientRect().top`)).toBeGreaterThan(400);
    expect(await chrome.evaluate(`shown()`)).toBeNull();
    await opened();
    await chrome.evaluate(`scrollBy(0, -100)`);
    await chrome.evaluate(frames);
    expect(await chrome.evaluate<number>(`document.querySelector('.tile h2 .observer-info').getBoundingClientRect().top`)).toBeGreaterThan(844);
    expect(await chrome.evaluate(`shown()`)).toBeNull();
  }, 60_000);

  it('gives every entry of the header the same spacing in both builds, and displays a lock inside the space after its entry', async () => {
    await emulate(1440, 900, false);
    const seen: Record<string, { gaps: number[]; inside: boolean[] }> = {};
    for (const build of ['public', 'licensed']) {
      await open(`${build}/`);
      seen[build] = await run(`
        const entries = [...document.querySelectorAll('.observer-tools li')].map((li) => li.getBoundingClientRect());
        const gaps = entries.slice(1).map((r, k) => Math.round((r.left - entries[k].right) * 10) / 10);
        const inside = [...document.querySelectorAll('.observer-tools .observer-lock')].map((lock) => {
          const r = lock.getBoundingClientRect();
          const li = lock.closest('li');
          const after = li.nextElementSibling?.getBoundingClientRect().left ?? li.getBoundingClientRect().right + gaps[0];
          return r.left >= li.querySelector('a').getBoundingClientRect().right && r.right <= after;
        });
        return { gaps, inside };`);
    }
    expect(new Set(seen.public!.gaps).size).toBe(1);
    expect(seen.licensed!.gaps).toEqual(seen.public!.gaps);
    expect(seen.public!.inside).toEqual([true, true, true]);
    expect(seen.licensed!.inside).toEqual([]);
  }, 60_000);

  it('puts the Play button of every shown preview of a tool in its bottom left corner, at one inset, at each width', async () => {
    await emulate(1600, 900, false);
    await open('public/');
    for (const width of [1600, 1440, 1100, 880, 800, 390]) {
      await emulate(width, 900, width < 760);
      const insets = await run<number[][]>(`
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return [...document.querySelectorAll('.pv')].map((pv) => [pv, pv.querySelector('.pv-pill')])
          .filter(([pv, pill]) => pv.getClientRects().length > 0 && getComputedStyle(pill).clipPath === 'none')
          .map(([pv, pill]) => { const [a, b] = [pv.getBoundingClientRect(), pill.getBoundingClientRect()]; return [Math.round(b.left - a.left), Math.round(a.bottom - b.bottom)]; });`);
      expect(insets.length, `${width} px`).toBeGreaterThan(0);
      for (const inset of insets) expect(inset, `${width} px`).toEqual([11, 11]);
    }
  }, 60_000);

  it('keeps each info icon of the landing page on the line of the last word before it at each width of a phone', async () => {
    await emulate(320, 800, true);
    await open('public/');
    for (const width of [320, 360, 390, 414, 760]) {
      await emulate(width, 800, true);
      const apart = await run<string[]>(`
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return [...document.querySelectorAll('.tile h2, .preview h2, .install p')].filter((label) => {
          const last = texts(label).at(-1);
          const icon = label.querySelector('.observer-info').getBoundingClientRect();
          return Math.abs(icon.top + icon.height / 2 - (last.top + last.height / 2)) > last.height / 2;
        }).map((label) => label.textContent);`);
      expect(apart, `${width} px`).toEqual([]);
    }
  }, 60_000);

  for (const { name, width, height, phone } of VIEWS) {
    it(`keeps every part of the DyLAN access verification page in place on ${name} while access is verified, once it is verified, and when it could not be verified`, async () => {
      await emulate(width, height, phone);
      probe = 'hang';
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

  const unknown = `Permissions.prototype.query = () => Promise.reject(new TypeError('the name of the permission is not known'));`;
  const missing = `Object.defineProperty(Navigator.prototype, 'permissions', { value: undefined });`;
  for (const { when, setting, source, within } of [
    { when: '10 s where the question of the browser was answered before', setting: 'granted', source: '', within: 10_000 },
    { when: '10 s in a browser without this question', setting: 'prompt', source: unknown, within: 10_000 },
    { when: '10 s in a browser without permissions, such as the WebView of Android', setting: 'prompt', source: missing, within: 10_000 },
    { when: '40 s where the question of the browser may be open', setting: 'prompt', source: '', within: 40_000 },
  ] as const) {
    it(`tells a person without DyLAN access so within ${when}, and still verifies DyLAN access after a late answer`, async () => {
      await emulate(390, 844, true);
      await localNetwork(setting);
      const { identifier } = (await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source })) as { identifier: string };
      probe = 'hang';
      await open('public/access/?for=propagator');
      await chrome.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
      await stateIs('unverified', within);
      const unverified = await access();
      const [before, seen] = [navigations.length, reports.length];
      await answer();
      await until(() => navigations.length > before && reports.length > seen, 'the forwarding');
      await localNetwork('prompt');
      expect([unverified.said, unverified.open]).toEqual([SAID.unverified, 'visible']);
      expect(reports[seen]!.places).toEqual(unverified.places);
      expect(navigations.slice(before)).toEqual([`${tailnet}propagator/`]);
    }, 60_000);
  }

  it('forwards the role of the Object to the Transfer optimizer, after DyLAN access is verified', async () => {
    await emulate(1440, 900, false);
    const { report, forwarded } = await verify('public/access/?for=optimizer&role=arrival#tyo=sent');
    expect(report.said).toBe(`${SAID.verified} Transfer optimizer is being opened…`);
    expect(forwarded).toEqual([`${tailnet}optimizer/?role=arrival#tyo=sent`]);
  }, 60_000);

  for (const query of ['', '?for=catalog', '?for=https://example.com/', '?for=..%2F..%2Fexample', '?for=__proto__']) {
    it(`forwards a member to the root of the DyLAN-licensed build, without naming a tool, from access/${query}`, async () => {
      await emulate(1440, 900, false);
      const { report, forwarded } = await verify(`public/access/${query}`);
      expect(report.said).toBe(SAID.verified);
      expect(forwarded).toEqual([tailnet]);
    }, 60_000);
  }

  for (const build of ['public', 'licensed']) {
    it(`opens the tool at the tailnet address with the button of the ${build} build, without a new test`, async () => {
      await emulate(390, 844, true);
      probe = 'refuse';
      const [asked, before] = [probes.length, navigations.length];
      await open(`${build}/access/?for=corrector`);
      await stateIs('unverified');
      await run(`document.querySelector('.access-open').click();`);
      await until(() => navigations.length > before, 'the opening');
      await release();
      expect(probes.slice(asked)).toEqual([tailnet]);
      expect(navigations.slice(before)).toEqual([`${tailnet}corrector/`]);
    }, 60_000);
  }

  for (const reduced of [false, true]) {
    it(`fetches no recording before access could not be verified, and then ${reduced ? 'starts none under reduced motion' : 'plays a recording that is in view'}`, async () => {
      await emulate(1440, 900, false, reduced);
      probe = 'hang';
      await open('public/access/?for=propagator');
      const state = `return [...document.querySelectorAll('.recordings video')].map((v) => [v.readyState, v.paused, v.muted, v.playsInline, v.preload]);`;
      const waiting = await run<unknown[][]>(state);
      await release();
      await stateIs('unverified');
      const playing = await run<boolean>(`
        const video = document.querySelector('.recordings video');
        video.scrollIntoView({ block: 'center' });
        const t0 = Date.now();
        while (Date.now() - t0 < ${reduced ? 1000 : 10000} && !(video.currentTime > 0 && !video.paused)) await new Promise((r) => setTimeout(r, 50));
        return video.currentTime > 0 && !video.paused;`);
      expect(waiting).toEqual([
        [0, true, true, true, 'none'],
        [0, true, true, true, 'none'],
        [0, true, true, true, 'none'],
      ]);
      expect(playing).toBe(!reduced);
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

describe.skipIf(chromePath === null || !built || !previewed || !existsSync(join(observer, 'catalog/index.html')))(
  'the hints of each page of tycho.observer',
  () => {
    const WINDOWS = [
      { name: 'a desktop', width: 1440, height: 900, touch: false },
      { name: 'a small window', width: 1100, height: 700, touch: false },
      { name: 'a phone', width: 390, height: 844, touch: true },
    ];
    const pages = !built
      ? []
      : readdirSync(observer, { recursive: true, encoding: 'utf8' })
          .map((file) => file.replaceAll('\\', '/'))
          .filter((file) => /(^|\/)index\.html$/.test(file))
          .map((file) => file.slice(0, -'index.html'.length))
          .sort();
    const HINT = /<link rel="(?:module)?preload"[^>]*>\n?/g;

    const DISPLAYED = `(async () => {
  const displayed = () => {
    const viewers = [...document.querySelectorAll('tycho-viewer')].filter((v) => !v.closest('.preview') && !v.hidden && v.getClientRects().length > 0);
    return document.readyState === 'complete' && document.querySelector('main, #app') !== null && viewers.every((v) => __drawn.has(v));
  };
  const t0 = Date.now();
  while (!displayed()) {
    if (Date.now() - t0 > 30000) throw new Error('the page was not displayed');
    await new Promise((r) => setTimeout(r, 20));
  }
})()`;

    const HINTED = `[...document.querySelectorAll('link[rel=preload], link[rel=modulepreload]')].filter((l) => l.media === '' || matchMedia(l.media).matches).map((l) => l.href)`;
    const LINKED = `[...document.querySelectorAll('script[src], link:not([rel$=preload])[href], img[src], video[src]')].flatMap((e) => (e.poster ? [e.poster, e.src] : [e.src || e.href]))`;
    const PREVIEWED = `[...document.querySelectorAll('.preview tycho-viewer')].map((v) => new URL(v.dataset.arrays, document.baseURI).href)`;

    let chrome: Chrome;
    let server: Server;
    let origin: string;
    let asked: string[] = [];
    let open = 0;
    let visits = 0;

    beforeAll(async () => {
      server = createServer((req, res) => {
        const [, side, visited, path] = /^\/(hinted|plain)-(\d+)\/(.*)$/.exec(decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname)) ?? [];
        let file = join(observer, path ?? '');
        if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
        if (Number(visited) !== visits || !existsSync(file)) return void res.writeHead(404).end();
        asked.push(relative(observer, file).replaceAll('\\', '/'));
        open++;
        res.on('close', () => open--);
        const body = readFileSync(file);
        res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
        res.end(side === 'plain' && file.endsWith('index.html') ? body.toString().replace(HINT, '') : body);
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      origin = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
      chrome = await Chrome.launch(chromePath!);
      await chrome.send('Page.enable');
      chrome.on('Page.javascriptDialogOpening', () => void chrome.send('Page.handleJavaScriptDialog', { accept: true }));
      await chrome.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `window.__drawn = new Set(); addEventListener('tycho-drawn', (e) => __drawn.add(e.target), true);`,
      });
    }, 60_000);

    afterAll(async () => {
      await chrome?.close();
      await new Promise((resolve) => server?.close(resolve));
    });

    const visit = async (side: string, page: string) => {
      await chrome.send('Page.navigate', { url: 'about:blank' });
      while (open > 0) await new Promise((r) => setTimeout(r, 20));
      const root = `${origin}/${side}-${++visits}/`;
      asked = [];
      await chrome.send('Page.navigate', { url: root + page });
      await chrome.evaluate(DISPLAYED);
      for (let quiet = 0, seen = -1; quiet < 25; seen = asked.length) {
        await new Promise((r) => setTimeout(r, 20));
        quiet = open === 0 && seen === asked.length ? quiet + 1 : 0;
      }
      const files = async (expression: string) => (await chrome.evaluate<string[]>(expression)).map((url) => url.replace(root, '').replace(/[?#].*$/, ''));
      const linked = [`${page}index.html`, ...(await files(LINKED))];
      const previewed = await files(PREVIEWED);
      const requests = asked.filter((file) => !previewed.some((folder) => file.startsWith(folder)));
      for (const file of new Set(linked)) if (requests.includes(file)) requests.splice(requests.indexOf(file), 1);
      return { requests: requests.sort(), hinted: (await files(HINTED)).sort() };
    };

    for (const page of pages)
      for (const { name, width, height, touch } of page === '' ? WINDOWS : WINDOWS.filter((w) => w.name !== 'a small window'))
        it(`name each file that the first display of /${page} asks for, and no other file, and no file is asked for twice, on ${name}`, async () => {
          await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: touch });
          await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: 5 });
          const plain = await visit('plain', page);
          const hinted = await visit('hinted', page);
          expect(plain.hinted).toEqual([]);
          expect(hinted.hinted).toEqual(plain.requests);
          expect(hinted.requests).toEqual(plain.requests);
        }, 60_000);
  },
);
