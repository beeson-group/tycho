import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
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

  const emulate = async (width: number, height: number, touch: boolean) => {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: touch });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: 5 });
  };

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
      await emulate(width, height, phone);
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
    await emulate(desktop!.width, desktop!.height, false);
    await chrome.send('Page.navigate', { url: `${origin}${PREFIX}` });
    await chrome.evaluate(DRAWN);
    await emulate(phone!.width, phone!.height, false);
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
    await emulate(desktop!.width, desktop!.height, false);
    await chrome.send('Page.navigate', { url: `${origin}${PREFIX}` });
    await chrome.evaluate(DRAWN);
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    const scenes = await chrome.evaluate<string[]>(`(async () => {
      const t0 = Date.now();
      while (!window.__drawnScenes.includes('hero/wide.tys')) {
        if (Date.now() - t0 > 30000) throw new Error('the viewer did not draw the scene of a touch screen');
        await new Promise((r) => setTimeout(r, 50));
      }
      return window.__drawnScenes;
    })()`);
    expect(scenes).toEqual(['hero/tall.tys', 'hero/wide.tys']);
  }, 60_000);
});

const buildable = existsSync(join(root, 'web/dist/tycho.js')) && spawnSync('uv', ['--version']).status === 0;

const PHRASES = ['natural dynamics exploration', 'periodic orbit discovery', 'rigorous stability analysis', 'optimal trajectory design'];
const LOCKED = 'For holders of a DyLAN license.';
const HEADER = '.site-mark, .site-logo, .site-tools li, .site-tools a, .site-elsewhere a, .site-menu';
const LANDING = `${HEADER}, .stage, h1, .tile, .tile .pic, .tile h2, .tile h2 a, .tile p, .install, .pip, .install p, .foot, .foot p`;
const OUTSIDE_MENU = '.site-mark, .site-logo, .site-menu, .stage, h1, .tile, .tile .pic, .tile h2, .tile p, .install, .pip, .foot';
const LABELS = '.site-mark, .site-menu, h1, .lead, .tile h2 a, .tile p, .pip code, .install p, .foot p';
const VIEWS = [
  { name: 'a desktop', width: 1440, height: 900, phone: false },
  { name: 'a phone', width: 390, height: 844, phone: true },
];

const TOOLS = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<script src="../tycho.js" defer></script>
</head>
<body>
<header class="site"></header>
</body>
</html>
`;

const HELPERS = `
window.places = (selector) =>
  [...document.querySelectorAll(selector)].map((e, k) => {
    const r = e.getBoundingClientRect();
    const box = e.getClientRects().length === 0 ? 'not drawn' : [r.left, r.top + scrollY, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(' ');
    return k + ' ' + e.tagName + ': ' + box;
  });
window.texts = (element) => {
  const boxes = [];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement.closest('.sr')) continue;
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
    if (node.parentElement.closest('.sr')) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) if (r.width > 0 && !tops.some((t) => Math.abs(t - r.top) < r.height / 2)) tops.push(r.top);
  }
  return tops.length;
};
window.shown = () => { const tip = document.getElementById('site-tip'); return tip && !tip.hidden ? tip.textContent : null; };
window.center = (selector) => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
`;

describe.skipIf(chromePath === null || !buildable)('the header of the site and the landing page, on a public build and a DyLAN-licensed build', () => {
  let chrome: Chrome;
  let server: Server;
  let origin: string;
  let scratch: string;

  const emulate = async (width: number, height: number, phone: boolean, reduced = false) => {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
    await chrome.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] });
  };
  const open = async (path: string) => {
    await chrome.send('Page.navigate', { url: `${origin}/${path}` });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      while (document.readyState !== 'complete' || !document.querySelector('[data-site-icon] svg')) {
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
    await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await new Promise((r) => setTimeout(r, 100));
  };
  const hover = async ({ x, y }: { x: number; y: number }) => {
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await new Promise((r) => setTimeout(r, 100));
  };

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'tycho-site-header-'));
    for (const folder of ['slingshot', 'orbit']) {
      mkdirSync(join(scratch, 'tools', folder), { recursive: true });
      writeFileSync(join(scratch, 'tools', folder, 'index.html'), TOOLS);
    }
    const build = (out: string, extra: string[]) =>
      new Promise<void>((resolve, reject) =>
        execFile('uv', ['run', 'python', 'site/build.py', '--sample', '--out', join(scratch, out), ...extra], { cwd: root }, (error) =>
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
      if (!file.startsWith(base) || !existsSync(file)) return void res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      res
        .writeHead(200, { 'content-type': { ...types, '.webp': 'image/webp', '.png': 'image/png' }[extname(file)] ?? 'application/octet-stream' })
        .end(readFileSync(file));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
  }, 300_000);

  afterAll(async () => {
    await chrome?.close();
    await new Promise((resolve) => server?.close(resolve));
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  for (const { name, width, height, phone } of VIEWS) {
    for (const reduced of [false, true]) {
      it(`keeps the claim, the bar, the tiles, the pip line, and the footer in place on ${name} while the phrase is ${reduced ? 'replaced at once under reduced motion' : 'typed, held, deleted, and replaced'}`, async () => {
        await emulate(width, height, phone, reduced);
        await open('public/');
        const seen = await run<{ moved: string[]; texts: string[]; lead: string[]; blink: string }>(`
          const before = places(${JSON.stringify(LANDING)});
          const lead = () => { const r = document.querySelector('.lead').getBoundingClientRect(); return [r.left, r.top, r.height].map(Math.round).join(' '); };
          const leadBefore = lead();
          const moved = new Set(), texts = [], leads = new Set();
          const t0 = Date.now();
          while (Date.now() - t0 < 5500) {
            const text = document.querySelector('.typed').textContent;
            if (texts.at(-1) !== text) texts.push(text);
            places(${JSON.stringify(LANDING)}).forEach((place, k) => place !== before[k] && moved.add(place));
            if (lead() !== leadBefore) leads.add(lead());
            await new Promise((r) => setTimeout(r, 20));
          }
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
      }, 60_000);
    }

    it(`keeps every part of the landing page and of the catalog tool in place on ${name} between the locked and the open DyLAN-licensed tools, and between the build without and with the logo`, async () => {
      await emulate(width, height, phone);
      for (const [path, parts] of [
        ['', LANDING],
        ['catalog/', HEADER],
      ] as const) {
        await open(`public/${path}`);
        const locked = await run<{ places: string[]; locks: number; logo: number }>(
          `return { places: places(${JSON.stringify(parts)}), locks: document.querySelectorAll('[data-tip="${LOCKED}"]').length, logo: document.querySelectorAll('.site-logo img').length };`,
        );
        await open(`licensed/${path}`);
        const unlocked = await run<{ places: string[]; locks: number; logo: number[] }>(`
          const img = document.querySelector('.site-logo img');
          await img.decode();
          const [r, slot] = [img.getBoundingClientRect(), img.parentElement.getBoundingClientRect()];
          return { places: places(${JSON.stringify(parts)}), locks: document.querySelectorAll('[data-tip="${LOCKED}"]').length, logo: [r.width, r.height, r.left - slot.left, r.top - slot.top, img.naturalWidth] };`);
        expect(locked.locks).toBe(path === '' ? 4 : 2);
        expect(locked.logo).toBe(0);
        expect(unlocked.locks).toBe(0);
        expect(unlocked.logo.slice(0, 4)).toEqual([28, 28, 0, 0]);
        expect(unlocked.logo[4]).toBeGreaterThan(0);
        expect(unlocked.places).toEqual(locked.places);
      }
    }, 60_000);

    it(`puts the mark and the entries of the header at the same places on the landing page, the catalog tool, and the object tool on ${name}`, async () => {
      await emulate(width, height, phone);
      const at: Record<string, string[]> = {};
      for (const path of ['', 'catalog/', 'o/']) {
        await open(`public/${path}`);
        at[path] = await run<string[]>(`
          document.querySelector('.site-menu').click();
          await new Promise((r) => requestAnimationFrame(r));
          const shown = places(${JSON.stringify(HEADER)});
          document.querySelector('.site-menu').click();
          return shown;`);
      }
      expect(at['catalog/']).toEqual(at['']);
      expect(at['o/']).toEqual(at['']);
    }, 60_000);
  }

  for (const path of ['', 'catalog/']) {
    it(`opens and closes the Tools menu on a phone over ${path === '' ? 'the landing page' : 'the catalog tool'} without moving the other parts`, async () => {
      await emulate(390, 844, true);
      await open(`public/${path}`);
      const seen = await run<{ moved: string[]; menu: string[]; hidden: boolean; expanded: string[] }>(`
        const parts = ${JSON.stringify(path === '' ? OUTSIDE_MENU : '.site-mark, .site-menu, .site-page, tycho-viewer')};
        const before = places(parts);
        const menu = document.querySelector('.site-menu');
        const links = document.querySelector('.site-links');
        const hidden = links.getClientRects().length === 0;
        const expanded = [];
        menu.click();
        expanded.push(menu.getAttribute('aria-expanded'));
        const opened = [...links.querySelectorAll('a')].filter((a) => a.getClientRects().length > 0).map((a) => a.textContent);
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
      expect(seen.menu).toEqual(['Catalog', 'Object', 'Slingshot', 'Orbit', 'Docs', 'GitHub']);
      expect(seen.expanded).toEqual(['true', 'false', 'false']);
      expect(seen.moved).toEqual([]);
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
    await emulate(1440, 900, false);
    await open('public/');
    const tip = (await chrome.evaluate<string>(`document.querySelector('.tile h2 .site-info').dataset.tip`)) as string;
    await hover(await chrome.evaluate(`center('.tile h2 a')`));
    expect(await chrome.evaluate(`shown()`)).toBeNull();
    await hover(await chrome.evaluate(`center('.tile h2 .site-info')`));
    expect(await chrome.evaluate(`shown()`)).toBe(tip);
    await hover({ x: 5, y: 600 });
    expect(await chrome.evaluate(`shown()`)).toBeNull();
    await hover(await chrome.evaluate(`center('.site-locked .site-lock')`));
    expect(await chrome.evaluate(`shown()`)).toBe(LOCKED);
    await hover({ x: 5, y: 600 });
    await chrome.evaluate(`document.querySelector('.site-mark').focus()`);
    let focused = '';
    for (let k = 0; k < 40 && focused !== 'About pytycho'; k++) {
      await key('Tab', 9);
      focused = await chrome.evaluate<string>(`document.activeElement.getAttribute('aria-label') ?? ''`);
    }
    expect(focused).toBe('About pytycho');
    expect(await chrome.evaluate(`shown()`)).toMatch(/^Hand your trajectories to pytycho as NumPy arrays\./);
    await key('Escape', 27);
    expect(await chrome.evaluate(`shown()`)).toBeNull();
  }, 60_000);

  it('opens a tooltip by a tap on its icon, closes it by a second tap, and follows the label instead of opening it', async () => {
    await emulate(390, 844, true);
    await open('public/');
    await chrome.evaluate(`document.querySelector('.install').scrollIntoView({ block: 'center' })`);
    const icon = await chrome.evaluate<{ x: number; y: number }>(`center('.install .site-info')`);
    await tap(icon);
    expect(await chrome.evaluate(`shown()`)).toMatch(/^Hand your trajectories/);
    await tap(icon);
    expect(await chrome.evaluate(`shown()`)).toBeNull();
    await chrome.evaluate(`document.querySelector('.tile.locked').scrollIntoView({ block: 'center' })`);
    await tap(await chrome.evaluate(`center('.tile.locked .site-lock')`));
    expect(await chrome.evaluate(`shown()`)).toBe(LOCKED);
    await tap(await chrome.evaluate(`center('.tile.locked h2 a')`));
    await chrome.evaluate(`new Promise((r) => setTimeout(r, 300))`);
    expect(await chrome.evaluate<string>('location.pathname + location.search')).toBe('/public/access/?for=slingshot');
  }, 60_000);
});
