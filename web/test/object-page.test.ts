import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';
import { plain, separators, type Separator } from './separators';

const root = fileURLToPath(new URL('../..', import.meta.url));
const observer = join(root, 'observer/_build');
const fixture = join(root, 'spec/catalog/fixture');
const built = existsSync(join(observer, 'o/index.html')) && existsSync(join(observer, 'tycho.js'));
const chromePath = findChrome();
if (!built) console.warn('the test of the object tool is skipped, since observer/_build/o is missing. Build it with `uv run python observer/build.py`');

const PREFIX = '/tycho/';
const FAKE_PROPAGATOR = join(root, 'web/test/fake-propagator.js');
const KERNELS = createHash('sha256')
  .update(readFileSync(join(root, 'examples/solar-system-ephemeris/kernels.json')))
  .digest('hex');
const pairsFile = join(observer, 'solar-system-ephemeris/pairs.json');
const EARTH_MOON =
  existsSync(pairsFile) && (JSON.parse(readFileSync(pairsFile, 'utf-8')) as { pairs: { naif: number[] }[] }).pairs.some((p) => p.naif.join() === '399,301');
const ORBIT = 'p15hh57n9yv9yfjb9k1y17bx05b9ab22';
const ADDRESS = `${ORBIT}@2026.12/earth-moon/halo/L1/N`;
const FAMILY = 'earth-moon/halo/L1/N';
const types: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json' };

const SIZES = [
  { name: 'a desktop', width: 1280, height: 800, phone: false },
  { name: 'a phone', width: 390, height: 844, phone: true },
];

interface Shown {
  drawn: number;
  identifier: string;
  kind: string;
  model: string;
  members: string;
  release: string;
  path: string;
  status: string;
  refusal: string | null;
  closure: string;
  viewer: boolean;
  contribute: boolean;
  download: boolean;
  errors: string[];
  failed: string[];
  outside: string[];
  wide: number;
}

const SETTLED = `(async () => {
  const t0 = Date.now();
  const page = () => globalThis.objectPage;
  const pending = () => {
    const { shown, drawn } = page();
    if (shown.some((s) => !s.refused)) return !drawn || window.__drawn === 0;
    return shown.length > 0 ? document.getElementById('menu').refusal === null : document.getElementById('status').textContent === '' && location.hash !== '';
  };
  while (!page() || pending()) {
    if (Date.now() - t0 > 30000) throw new Error('the page did not settle');
    await new Promise((r) => setTimeout(r, 50));
  }
  await new Promise((r) => setTimeout(r, 300));
  const text = (id) => document.getElementById(id).textContent;
  const fact = (key) => document.getElementById('facts').shadowRoot.querySelector('[data-key="' + key + '"] b').textContent;
  const menu = document.getElementById('menu');
  const fetched = performance.getEntriesByType('resource');
  return {
    drawn: window.__drawn,
    identifier: fact('identifier'),
    kind: fact('kind'),
    model: fact('model'),
    members: fact('members'),
    release: fact('release'),
    path: fact('path'),
    status: text('status'),
    refusal: menu.refusal,
    closure: fact('closure'),
    viewer: !document.getElementById('viewer').hidden,
    contribute: menu.object !== null && !menu.disabled.includes('contribute'),
    download: menu.object !== null && !menu.disabled.includes('save'),
    errors: window.__errors,
    failed: fetched.filter((e) => e.responseStatus >= 400).map((e) => e.name),
    outside: fetched.map((e) => e.name).filter((u) => !u.startsWith(location.origin + '${PREFIX}') && !u.startsWith('data:')),
    wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
})()`;

const CLOSURE = `new Promise((r) => { const t = setInterval(() => document.getElementById('facts').shadowRoot.querySelector('[data-key="closure"] b').textContent !== '' && (clearInterval(t), r()), 50); })`;
const SCIENTIFIC = /^\d\.\d{3}e[−+]\d{2}$/;
const valueOf = (text: string) => Number(text.replace('−', '-'));

const PLACES = `(() => {
  const cells = [...document.getElementById('facts').shadowRoot.querySelectorAll('dt, dd')];
  const parts = [...document.querySelectorAll('.observer, .stage, .side h1, tycho-object-menu, .pick, .facts, .actions button, .open, .open input, .status, .foot, .send label, .send input, .send button, .send tycho-info'), ...cells];
  return parts.map((p) => { const r = p.getBoundingClientRect(); return [p.className || p.tagName, Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join(' '); });
})()`;

const fake = (query: Record<string, string> = {}) =>
  `../ephemeris/worker.js?${new URLSearchParams({ kernels: KERNELS, from: ORBIT, ...query }).toString().replace(/&/g, '&amp;')}`;

describe.skipIf(chromePath === null || !built)('the object tool of tycho.observer, served under a path prefix with the fixture catalog', () => {
  let chrome: Chrome;
  let server: Server;
  let origin: string;
  let delay = 0;
  let answered = 0;
  let propagator: string | null = null;
  let pairsRefused = 0;
  let late = 0;

  const open = async (fragment: string, size = SIZES[0]!): Promise<Shown> => {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: size.phone });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: size.phone, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: 'about:blank' });
    await chrome.send('Page.navigate', { url: `${origin}${PREFIX}o/${fragment}` });
    await chrome.evaluate(`new Promise((r) => document.readyState === 'complete' ? r() : addEventListener('load', r))`);
    return chrome.evaluate<Shown>(SETTLED);
  };
  const go = async (fragment: string): Promise<Shown> => {
    await chrome.evaluate(
      `(location.hash = ${JSON.stringify(fragment)}, globalThis.objectPage.drawn = false, document.getElementById('status').textContent = '', 0)`,
    );
    return chrome.evaluate<Shown>(SETTLED);
  };
  const places = () => chrome.evaluate<string[]>(PLACES);
  const statusColor = () => chrome.evaluate<string>(`getComputedStyle(document.getElementById('status')).color`);
  const linkOf = (expression: string) => chrome.evaluate<string>(`(async () => tycho.encodeLink([${expression}]))()`);
  const member = `await tycho.get(${JSON.stringify(ORBIT)}, { catalog: '../catalog/' })`;
  const SYSTEM = `{ kind: 'system', recipe: { model: 'cr3bp/1', mass_ratio: 0.1 } }`;
  const landed = async (path: string): Promise<void> => {
    const t0 = Date.now();
    for (;;) {
      const at = await chrome.evaluate<string>(`document.readyState === 'complete' ? location.pathname : ''`).catch(() => '');
      if (at.endsWith(path)) return;
      if (Date.now() - t0 > 20000) {
        const state = `[location.href, document.readyState, (sessionStorage.sends ?? 0) + ' sends'].join(', ')`;
        throw new Error(`the page did not move to ${path}: ${await chrome.evaluate<string>(state).catch(String)}`);
      }
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const sendFromMaps = async (object: string, minimum = 0): Promise<Shown> => {
    await chrome.send('Page.navigate', { url: 'about:blank' });
    await chrome.send('Page.navigate', { url: `${origin}${PREFIX}maps/` });
    await landed('/maps/');
    await chrome.evaluate(`(async () => { while (!window.tycho) await new Promise((r) => setTimeout(r, 20)); })()`);
    expect(
      await chrome.evaluate<number>(`(async () => { globalThis.__object = ${object}; return (await tycho.encodeLink([__object])).length; })()`),
    ).toBeGreaterThan(minimum);
    await chrome.evaluate(`void (async () => {
      for (sessionStorage.sends = 1; !(await tycho.session.send('../o/', [__object])) && sessionStorage.sends < 5; sessionStorage.sends++) await new Promise((r) => setTimeout(r, 1000));
    })()`);
    await landed('/o/');
    await chrome.evaluate(
      `(async () => { const t0 = Date.now(); while (!(globalThis.objectPage?.shown.length > 0 || document.getElementById('status').textContent !== '') && Date.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 50)); })()`,
    );
    return chrome.evaluate<Shown>(SETTLED);
  };
  const drop = (content: string, late: number) =>
    chrome.evaluate(`(async () => {
      const content = ${content};
      const file = new File([content], 'dropped.tyo');
      file.arrayBuffer = () => new Promise((resolve) => setTimeout(resolve, ${late})).then(() => content.arrayBuffer());
      const drop = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(drop, 'dataTransfer', { value: { files: [file] } });
      document.dispatchEvent(drop);
      globalThis.objectPage.drawn = false;
    })()`);

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
      if (!path.startsWith(PREFIX)) return void res.writeHead(404).end();
      const licensed = path.startsWith(`${PREFIX}licensed/`);
      const inner = path.slice(PREFIX.length).replace(/^licensed\//, '');
      if (inner === 'solar-system-ephemeris/pairs.json' && pairsRefused > 0) {
        pairsRefused--;
        return void res.writeHead(503).end();
      }
      if (inner === 'late/')
        return void setTimeout(() => res.writeHead(404, { 'content-type': 'text/html', 'cache-control': 'no-store' }).end('<!doctype html>late'), late);
      if (inner === 'ephemeris/worker.js') return void res.writeHead(200, { 'content-type': 'text/javascript' }).end(readFileSync(FAKE_PROPAGATOR));
      if (inner === 'o/' || inner === 'o/index.html') {
        const worker = licensed ? fake({ hold: '0.42' }) : propagator;
        const page = readFileSync(join(observer, 'o/index.html'), 'utf-8')
          .replace(/data-licensed="[^"]*"/, `data-licensed="${origin}${PREFIX}licensed/o/"`)
          .replace('<main class="object"', worker === null ? '<main class="object"' : `<main class="object" data-propagator="${worker}"`);
        return void res.writeHead(200, { 'content-type': 'text/html' }).end(page);
      }
      const base = inner.startsWith('catalog/') ? fixture : observer;
      let file = join(base, inner.startsWith('catalog/') ? inner.slice('catalog/'.length) : inner);
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
      if (!file.startsWith(base) || !existsSync(file)) return void res.writeHead(404).end();
      const answer = () => {
        answered = Date.now();
        res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
      };
      if (!inner.startsWith('catalog/') || delay === 0) return void answer();
      answered = Date.now();
      setTimeout(answer, delay);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__drawn = 0; window.__errors = [];
        addEventListener('tycho-drawn', () => __drawn++);
        addEventListener('error', (e) => __errors.push(String(e.message ?? e.target?.src ?? e.target?.href)), true);
        addEventListener('unhandledrejection', (e) => __errors.push(String(e.reason)));
        window.__sent = [];
        const post = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (message, ...rest) { __sent.push(message); return post.call(this, message, ...rest); };
        const error = console.error.bind(console);
        console.error = (...args) => { __errors.push(args.map(String).join(' ')); error(...args); };`,
    });
  }, 60_000);

  afterAll(async () => {
    await chrome?.close();
    await new Promise((resolve) => server?.close(resolve));
  });

  for (const size of SIZES) {
    it(`displays an orbit of the catalog by its address on ${size.name}, without an error, a failed request, or a sideways scroll`, async () => {
      const at = await open(`#${ADDRESS}`, size);
      expect(at.drawn).toBeGreaterThan(0);
      expect(at.viewer).toBe(true);
      expect(at.identifier).toBe(ORBIT);
      expect(at.kind).toBe('periodic orbit');
      expect([at.release, at.path]).toEqual(['2026.12', 'earth-moon/halo/L1/N']);
      expect(at.model).toBe('CR3BP');
      expect(at.contribute).toBe(false);
      expect(at.download).toBe(true);
      expect(at.status).toBe('');
      expect(at.errors).toEqual([]);
      expect(at.failed).toEqual([]);
      expect(at.outside).toEqual([]);
      expect(at.wide).toBeLessThanOrEqual(0);
    }, 60_000);

    it(`shows the longest kind, low-thrust transfer, whole in Helvetica or Arial on ${size.name}`, async () => {
      await open('', size);
      await go(await linkOf(member));
      const whole = await chrome.evaluate<boolean>(`(() => {
        document.documentElement.style.setProperty('--tycho-font', 'Helvetica, Arial, sans-serif');
        const facts = document.getElementById('facts');
        facts.set('kind', 'low-thrust transfer');
        const b = facts.shadowRoot.querySelector('[data-key="kind"] b');
        const range = document.createRange();
        range.selectNodeContents(b);
        return range.getBoundingClientRect().width <= b.getBoundingClientRect().width + 0.5;
      })()`);
      expect(whole).toBe(true);
    }, 60_000);

    it(`ends a source longer than its cell with an ellipsis inside the side column on ${size.name}, keeps its full text in the title, and moves no part`, async () => {
      await open('', size);
      const empty = await places();
      for (const source of [{ name: 'Astrodynamics propagator' }, { name: 'Astrodynamics propagator', continued: 'Astrodynamics propagator' }]) {
        const full = source.continued === undefined ? source.name : `${source.name} and ${source.continued}`;
        const at = await go(await linkOf(`{ ...${member}, source: ${JSON.stringify(source)} }`));
        expect(at.errors).toEqual([]);
        expect(at.wide, 'no sideways scroll').toBeLessThanOrEqual(0);
        const fact = await chrome.evaluate<{ text: string; title: string; lines: number; past: number; whole: boolean }>(`(() => {
          const b = document.getElementById('facts').shadowRoot.querySelector('[data-key="source"] b');
          const range = document.createRange();
          range.selectNodeContents(b);
          const box = b.getBoundingClientRect();
          const drawn = getComputedStyle(b).overflowX === 'visible' ? range.getBoundingClientRect().right : box.right;
          return {
            text: b.textContent,
            title: b.title,
            lines: Math.round(box.height / parseFloat(getComputedStyle(b).lineHeight)),
            past: drawn - document.querySelector('.side').getBoundingClientRect().right,
            whole: range.getBoundingClientRect().width <= box.width + 0.5,
          };
        })()`);
        expect(fact.past, 'the source ends inside the side column').toBeLessThanOrEqual(0.5);
        expect([fact.text, fact.title, fact.lines]).toEqual([full, full, 1]);
        if (source.continued === undefined) expect(fact.whole, 'a source of one name is shown whole').toBe(true);
        expect(await places()).toEqual(empty);
      }
    }, 60_000);
  }

  for (const size of [SIZES[0]!, { name: 'a phone turned sideways', width: 844, height: 390, phone: true }])
    it(`displays its separator without a bar, and with the cursor of its direction, on ${size.name}`, async () => {
      await open(`#${ADDRESS}`, size);
      expect(await chrome.evaluate<Separator[]>(separators('document'))).toEqual([plain('col-resize')]);
    });

  it('moves the separation between the viewer and the side column by a drag and by the keys, keeps every part inside its column, and hides it in the one column of a phone', async () => {
    const seen = () =>
      chrome.evaluate<{ line: number; stage: number[]; side: number[]; send: number[]; cut: string[]; wide: number }>(`(async () => {
        for (let k = 0; k < 4; k++) await new Promise((r) => requestAnimationFrame(r));
        const box = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.left, r.right].map(Math.round); };
        const side = document.querySelector('.side');
        const cut = [...document.querySelectorAll('.side *, .send *')].filter((e) => {
          const column = e.closest('.side') ?? e.closest('.send');
          return e.getBoundingClientRect().right > column.getBoundingClientRect().right + 0.5;
        });
        return { line: box('#divider')[0], stage: box('.stage'), side: box('.side'), send: box('.send'), cut: cut.map((e) => e.tagName + ' ' + e.id), wide: document.documentElement.scrollWidth - innerWidth };
      })()`);
    const drag = async (from: number, to: number) => {
      await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from, y: 500, button: 'left', buttons: 1, clickCount: 1 });
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: to, y: 500, button: 'left', buttons: 1 });
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to, y: 500, button: 'left', buttons: 0, clickCount: 1 });
      return seen();
    };
    await open(`#${ADDRESS}`);
    const first = await seen();
    expect(first.side[1]! - first.side[0]!).toBe(352);
    expect(Math.abs(first.line - (first.stage[1]! + first.side[0]!) / 2)).toBeLessThanOrEqual(1);
    const moved = await drag(first.line, first.line - 100);
    expect(moved).toEqual({
      ...first,
      line: first.line - 100,
      stage: [first.stage[0], first.stage[1]! - 100],
      side: [first.side[0]! - 100, first.side[1]],
      send: [first.send[0], first.send[1]! - 100],
    });
    const widest = await drag(moved.line, 0);
    expect(Math.abs(widest.stage[1]! - widest.stage[0]! - 560)).toBeLessThanOrEqual(1);
    expect(widest.cut).toEqual([]);
    const narrowest = await drag(widest.line, 1279);
    expect(narrowest.side[1]! - narrowest.side[0]!).toBe(300);
    expect(narrowest.cut).toEqual([]);
    expect(narrowest.wide).toBeLessThanOrEqual(0);
    await chrome.evaluate(`document.querySelector('#divider').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))`);
    expect(await seen()).toEqual(first);
    await open(`#${ADDRESS}`, SIZES[1]);
    expect(await chrome.evaluate(`document.querySelector('#divider').getClientRects().length`)).toBe(0);
  }, 60_000);

  for (const size of [
    ...SIZES,
    { name: 'a phone turned sideways', width: 844, height: 390, phone: true },
    { name: 'a phone 320 px wide', width: 320, height: 640, phone: true },
  ])
    it(`shows the label of Send to ephemeris whole and the button beside its info icon on ${size.name}`, async () => {
      await open(`#${ADDRESS}`, size);
      const seen = await chrome.evaluate<{ cut: number; apart: number; fields: number; inside: boolean; text: string[] }>(`(() => {
        const box = (s) => document.querySelector(s).getBoundingClientRect();
        const label = document.querySelector('#send-label');
        return {
          cut: label.scrollWidth - label.clientWidth,
          apart: box('#send-info').left - box('#send-button').right,
          fields: Math.min(box('#start').width, box('#duration').width),
          inside: box('#send-info').right <= box('.stage').right + 0.5,
          text: ['#duration', '#address', '#start'].map((s) => getComputedStyle(document.querySelector(s)).fontSize),
        };
      })()`);
      expect(seen.cut).toBeLessThanOrEqual(0);
      expect(seen.apart).toBeGreaterThanOrEqual(0);
      expect(seen.fields).toBeGreaterThanOrEqual(128);
      expect(seen.inside).toBe(true);
      if (size.phone) expect(seen.text, 'Safari zooms the page on a tap below 16 px').toEqual(['16px', '16px', '15px']);
    }, 60_000);

  it('shows how an object is opened without a fragment', async () => {
    const at = await open('');
    expect(at.viewer).toBe(false);
    expect(at.identifier).toBe('');
    expect(at.download).toBe(false);
    expect(
      await chrome.evaluate<boolean>(
        `!document.getElementById('drop').hidden && document.getElementById('address').placeholder === '' && !document.querySelector('.open').textContent.includes('Example') && document.querySelectorAll('.open a').length === 0`,
      ),
    ).toBe(true);
    expect(
      await chrome.evaluate<boolean>(`(async () => {
        const menu = document.getElementById('menu');
        menu.shadowRoot.querySelector('.open').click();
        await new Promise((r) => setTimeout(r, 50));
        return menu.shadowRoot.querySelector('[data-entry="save"]').disabled;
      })()`),
      'Save is disabled while no object is shown',
    ).toBe(true);
    expect(at.errors).toEqual([]);
  }, 60_000);

  it('says that an address with a malformed percent escape is not found, without an uncaught error', async () => {
    await open('');
    const at = await go('#%E0%A4%A');
    expect(at.viewer).toBe(false);
    expect(at.status).toContain('%E0%A4%A');
    expect(at.errors).toEqual([]);
  }, 60_000);

  it('marks every field that a password manager reads to be skipped, before and after an orbit is shown', async () => {
    const UNMARKED = `(() => {
      const scanned = 'input:not([type="submit" i]):not([type="button" i]):not([type="checkbox" i]):not([type="radio" i]):not([type="color" i]):not([type="file" i]):not([type="image" i]):not([type="reset" i]):not([type="hidden" i]):not([type="range" i]), textarea';
      const found = [], walk = (root) => {
        for (const f of root.querySelectorAll(scanned)) found.push(f);
        for (const e of root.querySelectorAll('*')) if (e.shadowRoot) walk(e.shadowRoot);
      };
      walk(document);
      return [found.length, found.filter((f) => !f.hasAttribute('data-np-skip') || f.getAttribute('autocomplete') !== 'off').map((f) => f.outerHTML.slice(0, 80))];
    })()`;
    await open('');
    const before = await chrome.evaluate<[number, string[]]>(UNMARKED);
    expect(before[0]).toBeGreaterThan(0);
    expect(before[1]).toEqual([]);
    await go(await linkOf(member));
    const after = await chrome.evaluate<[number, string[]]>(UNMARKED);
    expect(after[1]).toEqual([]);
  }, 60_000);

  it('displays an orbit of a #tyo= link, finds it in the catalog, and follows a change of the fragment without a reload', async () => {
    await open('');
    await chrome.evaluate('window.__kept = true');
    const at = await go(await linkOf(member));
    expect(at.identifier).toBe(ORBIT);
    expect(at.release).toBe('2026.12');
    expect(at.contribute).toBe(false);
    expect(await chrome.evaluate<boolean>('window.__kept === true')).toBe(true);
  }, 60_000);

  const pressAt = async (part: string): Promise<void> => {
    const at = await chrome.evaluate<{ x: number; y: number }>(`(() => {
      const { left, top, width, height } = document.querySelector(${JSON.stringify(part)}).getBoundingClientRect();
      return { x: left + width / 2, y: top + height / 2 };
    })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await chrome.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  };
  const enterAddress = async (address: string, by: 'Enter' | 'Open'): Promise<void> => {
    await chrome.evaluate(`void (document.getElementById('address').value = '')`);
    await pressAt('#address');
    await chrome.send('Input.insertText', { text: address });
    if (by === 'Open') return pressAt('#open button');
    const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
    await chrome.send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...key });
    await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  };
  const travel = async (by: number): Promise<void> => {
    const { currentIndex, entries } = (await chrome.send('Page.getNavigationHistory')) as { currentIndex: number; entries: { id: number }[] };
    await chrome.send('Page.navigateToHistoryEntry', { entryId: entries[currentIndex + by]!.id });
  };
  const at = async (address: string, kind: string): Promise<void> => {
    const seen = () =>
      chrome.evaluate<string[]>(`[
        decodeURIComponent(location.hash.slice(1)),
        document.getElementById('facts').shadowRoot.querySelector('[data-key="kind"] b').textContent,
      ]`);
    const t0 = Date.now();
    while ((await seen()).join() !== [address, kind].join() && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 300));
    expect(await seen()).toEqual([address, kind]);
  };

  for (const by of ['Enter', 'Open'] as const)
    it(`opens the address of the form after a real press of ${by}, goes Back and Forward between the objects, and is left by Back from the first one`, async () => {
      await open(`#${ADDRESS}`);
      await enterAddress(FAMILY, by);
      await at(FAMILY, 'family');
      const entries = await chrome.evaluate<number>('history.length');
      await enterAddress(FAMILY, by);
      await at(FAMILY, 'family');
      expect(await chrome.evaluate<number>('history.length')).toBe(entries);
      await enterAddress(ADDRESS, by);
      await at(ADDRESS, 'periodic orbit');
      await travel(-1);
      await at(FAMILY, 'family');
      await travel(-1);
      await at(ADDRESS, 'periodic orbit');
      await travel(1);
      await at(FAMILY, 'family');
      await chrome.send('Page.reload');
      await landed('/o/');
      await at(FAMILY, 'family');
      await pressAt('#address');
      await travel(-1);
      await at(ADDRESS, 'periodic orbit');
      await pressAt('#address');
      await travel(1);
      await at(FAMILY, 'family');
      await travel(-1);
      await at(ADDRESS, 'periodic orbit');
      expect(await chrome.evaluate<string[]>('window.__errors')).toEqual([]);
      await travel(-1);
      const t0 = Date.now();
      while ((await chrome.evaluate<string>('location.href').catch(() => '')) !== 'about:blank') {
        if (Date.now() - t0 > 5000) throw new Error('the page was not left by one Back');
        await new Promise((r) => setTimeout(r, 50));
      }
    }, 60_000);

  it('offers an orbit that is not in the catalog for a contribution', async () => {
    await open('');
    const shifted = `await (async () => {
      const o = ${member};
      const { states } = tycho.propagate(o.recipe.state, o.recipe.mass_ratio, o.recipe.period / 3, { maxSamples: 2 });
      return { kind: 'periodic-orbit', recipe: { ...o.recipe, state: Array.from(states.slice(-6)) }, source: { name: 'test' } };
    })()`;
    const at = await go(await linkOf(shifted));
    expect(at.release).toBe('');
    expect(at.contribute).toBe(true);
    expect(at.errors).toEqual([]);
    const seen = await chrome.evaluate<unknown>(`(async () => {
          const retried = async (name, press) => {
            const real = tycho;
            const status = document.querySelector('#status');
            const until = async (done) => {
              for (const t0 = Date.now(); !done() && Date.now() - t0 < 10000; ) await new Promise((r) => setTimeout(r, 20));
              return [status.textContent, 'error' in status.dataset];
            };
            window.open = () => null;
            window.tycho = Object.create(real, { [name]: { value: () => Promise.reject(new Error('blocked')) } });
            press();
            const failed = await until(() => status.textContent !== '');
            window.tycho = Object.create(real, { [name]: { value: () => Promise.resolve({ files: [], link: 'about:blank' }) } });
            press();
            const passed = await until(() => status.textContent === '');
            window.tycho = real;
            return [failed, passed];
          };
          return retried('contribute', () => document.getElementById('menu').dispatchEvent(new CustomEvent('tycho-object-contribute')));
        })()`);
    expect(seen).toEqual([
      ['The contribution could not be prepared: blocked.', true],
      ['', false],
    ]);
  }, 60_000);

  it('shows the closure of an orbit of the catalog as small, and of an orbit whose state is perturbed as large, with a fixed count of digits', async () => {
    const closed = await open(`#${ADDRESS}`);
    await chrome.evaluate(CLOSURE);
    const small = await chrome.evaluate<Shown>(SETTLED);
    expect(small.closure).toMatch(SCIENTIFIC);
    expect(valueOf(small.closure)).toBeLessThan(1e-8);
    expect(closed.errors).toEqual([]);
    await open('');
    const perturbed = `await (async () => {
      const o = ${member};
      return { kind: 'periodic-orbit', recipe: { ...o.recipe, state: o.recipe.state.map((v, i) => (i === 0 ? v + 1e-4 : v)) } };
    })()`;
    await go(await linkOf(perturbed));
    await chrome.evaluate(CLOSURE);
    const at = await chrome.evaluate<Shown>(SETTLED);
    expect(at.closure).toMatch(SCIENTIFIC);
    expect(valueOf(at.closure)).toBeGreaterThan(1e-6);
    expect(at.errors).toEqual([]);
  }, 60_000);

  it('displays a family by its name, with its members', async () => {
    const at = await open('#earth-moon/halo/L1/N');
    expect(at.kind).toBe('family');
    expect(at.members).toBe('41');
    expect(at.path).toBe('earth-moon/halo/L1/N');
    expect(at.drawn).toBeGreaterThan(0);
    expect(at.errors).toEqual([]);
  }, 60_000);

  for (const size of SIZES) {
    it(`displays a periodic orbit sent to it through the tab store from another page on ${size.name}, and goes back to that page in one step`, async () => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: size.phone });
      await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: size.phone, maxTouchPoints: 5 });
      const at = await sendFromMaps(member);
      expect(at.identifier).toBe(ORBIT);
      expect(at.kind).toBe('periodic orbit');
      expect(at.model).toBe('CR3BP');
      expect(at.drawn).toBeGreaterThan(0);
      expect(at.status).toBe('');
      expect(at.errors).toEqual([]);
      expect(at.wide).toBeLessThanOrEqual(0);
      expect(await chrome.evaluate<string>('location.hash')).toMatch(/^#tyo=/);
      await chrome.evaluate('history.back()');
      await landed('/maps/');
    }, 60_000);
  }

  it('goes back to the page that sent an object in one step after a reload, also when a press came before the object was displayed', async () => {
    const { identifier } = (await chrome.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `const add = window.addEventListener;
        window.addEventListener = function (type, ...rest) {
          add.call(window, type, ...rest);
          if (type === 'popstate') queueMicrotask(() => window.dispatchEvent(new Event('pointerdown')));
        };`,
    })) as { identifier: string };
    try {
      expect((await sendFromMaps(member)).identifier).toBe(ORBIT);
      expect(await chrome.evaluate<string>('location.hash')).toMatch(/^#tyo=/);
      await chrome.send('Page.reload');
      await landed('/o/');
      expect((await chrome.evaluate<Shown>(SETTLED)).identifier).toBe(ORBIT);
      await chrome.evaluate('void setTimeout(() => history.back(), 0)');
      await landed('/maps/');
    } finally {
      await chrome.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    }
  }, 60_000);

  it.each([
    ['keeps the object opened by a link', (link: string) => `location.hash = ${JSON.stringify(link)};`, false],
    [
      'keeps the object of a dropped file',
      () => `const drop = new Event('drop', { bubbles: true, cancelable: true });
        Object.defineProperty(drop, 'dataTransfer', { value: { files: [new File([tycho.write([${SYSTEM}])], 'dropped.tyo')] } });
        document.dispatchEvent(drop);`,
      false,
    ],
    ['displays the sent object when a link that cannot be read was opened', () => `location.hash = '#tyo=unreadable';`, true],
  ])(
    '%s while a sent object waits for the tab store',
    async (_, opening, replaced) => {
      await open('');
      const system = await linkOf(SYSTEM);
      const { identifier } = (await chrome.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `if (location.pathname.endsWith('/o/')) {
        const open = indexedDB.open.bind(indexedDB);
        indexedDB.open = (...asked) => {
          const answer = {};
          setTimeout(() => {
            const real = open(...asked);
            for (const type of ['onupgradeneeded', 'onsuccess', 'onerror']) real[type] = () => { answer.result = real.result; answer[type]?.(); };
          }, 1800);
          return answer;
        };
        addEventListener('load', () => setTimeout(() => { ${opening(system)} }, 300));
      }`,
      })) as { identifier: string };
      try {
        await sendFromMaps(member);
        await chrome.evaluate(
          `(async () => { while (!tycho.session.usable()) await new Promise((r) => setTimeout(r, 50)); await new Promise((r) => setTimeout(r, 1000)); })()`,
        );
        const at = await chrome.evaluate<Shown>(SETTLED);
        expect(at.identifier === ORBIT).toBe(replaced);
        expect(at.status).toBe('');
        expect(await chrome.evaluate<string>('location.hash')).toBe(replaced ? await linkOf(member) : system);
      } finally {
        await chrome.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
      }
    },
    60_000,
  );

  it('displays an object sent to it through the tab store whose link is too long for the address, and keeps the address without a fragment', async () => {
    const long = `{ ...${member}, source: { name: 'a test', note: Array.from({ length: 600 }, () => Math.random()).join() } }`;
    const at = await sendFromMaps(long, 1800);
    expect(at.identifier).toBe(ORBIT);
    expect(at.kind).toBe('periodic orbit');
    expect(at.drawn).toBeGreaterThan(0);
    expect(at.status).toBe('');
    expect(at.errors).toEqual([]);
    expect(await chrome.evaluate<string>('location.pathname + location.hash')).toBe(`${PREFIX}o/`);
    await chrome.evaluate('history.back()');
    await landed('/maps/');
  }, 60_000);

  it('displays a system with its five libration points', async () => {
    const at = await open('#earth-moon');
    expect(at.kind).toBe('system');
    expect(await chrome.evaluate<number>(`Object.keys(globalThis.objectPage.scene.bodies).length`)).toBe(7);
    expect(at.errors).toEqual([]);
  }, 60_000);

  it.each([
    ['#tyo=not-a-link', 'The link could not be read, since the text after #tyo= is not a link of objects.'],
    ['#tyo=eNqrVkrLL8pNLFGyUiqpTM7I181PykpNLilW0lEqSy0qzszPA8oY6hkA-TAZq-jYWgAP5BJR', 'No object is in the link.'],
    ['#zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', 'is not in the catalog'],
    ['#earth-moon/halo/L9/N', 'is neither a system nor a family of the catalog'],
  ])(
    'names what failed for the fragment %s in one sentence, and stays usable',
    async (fragment, sentence) => {
      const at = await open(fragment);
      expect(at.status).toContain(sentence);
      expect(await statusColor()).toBe('rgb(239, 68, 68)');
      expect(at.viewer).toBe(false);
      expect(at.errors).toEqual([]);
      const next = await go(`#${ADDRESS}`);
      expect(next.identifier).toBe(ORBIT);
      expect(next.status).toBe('');
    },
    60_000,
  );

  it.each([
    ['an address of the catalog', `#${ADDRESS}`],
    ['an address that is not in the catalog', '#zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'],
  ])(
    'shows the object of the fragment when the catalog answers %s late, after a newer link was opened',
    async (_, older) => {
      await open('');
      const system = await linkOf(SYSTEM);
      delay = 500;
      try {
        await chrome.evaluate(`(location.hash = ${JSON.stringify(older)}, 0)`);
        await new Promise((resolve) => setTimeout(resolve, 100));
        await go(system);
        while (Date.now() - answered < 1000) await new Promise((resolve) => setTimeout(resolve, 100));
      } finally {
        delay = 0;
      }
      const at = await chrome.evaluate<Shown>(SETTLED);
      expect(await chrome.evaluate<string>('location.hash')).toBe(system);
      expect(at.kind).toBe('system');
      expect(at.viewer).toBe(true);
      expect(at.status).toBe('');
      expect(at.errors).toEqual([]);
    },
    60_000,
  );

  it('displays an orbit of a dropped file, and writes its link into the address', async () => {
    await open('');
    await drop(`tycho.write([${member}])`, 0);
    await chrome.evaluate(`new Promise((r) => { const t = setInterval(() => globalThis.objectPage.shown.length > 0 && (clearInterval(t), r()), 50); })`);
    const at = await chrome.evaluate<Shown>(SETTLED);
    expect(at.identifier).toBe(ORBIT);
    expect(at.viewer).toBe(true);
    expect(await chrome.evaluate<string>('location.hash')).toBe(await linkOf(member));
    expect(at.errors).toEqual([]);
  }, 60_000);

  it.each([
    ['a file of an orbit', `tycho.write([${member}])`],
    ['a file without objects', `new Blob(['{'])`],
  ])(
    'shows the object of the fragment when %s is read late, after a newer link was opened',
    async (_, content) => {
      await open('');
      const system = await linkOf(SYSTEM);
      await drop(content, 500);
      await go(system);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const at = await chrome.evaluate<Shown>(SETTLED);
      expect(await chrome.evaluate<string>('location.hash')).toBe(system);
      expect(at.kind).toBe('system');
      expect(at.viewer).toBe(true);
      expect(at.status).toBe('');
      expect(at.errors).toEqual([]);
    },
    60_000,
  );

  it.each([
    [
      'a periodic orbit of the model cr3bp/2',
      `(async () => { const o = ${member}; return { kind: 'periodic-orbit', recipe: { ...o.recipe, model: 'cr3bp/2', secondary_parameter: 0.5 } }; })()`,
      'periodic orbit',
      'CR3BP with σ',
      'This periodic orbit was computed in the CR3BP with the secondary parameter σ, but this page only supports the CR3BP.',
    ],
    [
      'a periodic orbit of the model s2bp/1',
      `(async () => { const o = ${member}; return { kind: 'periodic-orbit', recipe: { ...o.recipe, model: 's2bp/1' } }; })()`,
      'periodic orbit',
      'S2BP',
      'This periodic orbit was computed in the S2BP, but this page only supports the CR3BP.',
    ],
  ])(
    'lists %s with its identifier and refuses to display it, with a note below the Object menu that says why',
    async (_, object, kind, model, message) => {
      await open('');
      const refused = `await ${object}`;
      const id = await chrome.evaluate<string>(`(async () => tycho.identifier(${refused}))()`);
      const at = await go(await linkOf(`${refused}, ${SYSTEM}`));
      expect([at.kind, at.model]).toEqual(['system', 'CR3BP']);
      expect(at.viewer).toBe(true);
      expect([at.status, at.refusal]).toEqual(['', message]);
      expect(await chrome.evaluate<string[]>(`[...document.getElementById('pick').options].map((o) => o.textContent)`)).toEqual([
        `1. ${kind} ${id.slice(0, 8)}`,
        expect.stringMatching(/^2\. system /),
      ]);
      expect(at.errors).toEqual([]);
      const alone = await go(await linkOf(refused));
      expect([alone.identifier, alone.model, alone.viewer]).toEqual([id, model, false]);
      expect([alone.status, alone.refusal]).toEqual(['', message]);
      expect(alone.errors).toEqual([]);
    },
    60_000,
  );

  const TRANSFER = `await (async () => {
    const o = ${member};
    const arrival = { kind: 'periodic-orbit', recipe: { ...o.recipe, state: o.recipe.state.map((v, i) => (i === 0 ? v + 0.02 : v)) } };
    return {
      kind: 'transfer',
      recipe: {
        model: 'cr3bp/1',
        mass_ratio: o.recipe.mass_ratio,
        departure: { kind: 'periodic-orbit', recipe: o.recipe },
        arrival,
        burns: [{ time: 0.5, dv: [0, 0.05, 0] }, { time: 1.5, dv: [0.02, -0.03, 0] }],
        time_of_flight: 2,
      },
    };
  })()`;
  const TRAJECTORY = `await (async () => {
    const o = ${member};
    return { kind: 'trajectory', recipe: { model: 'cr3bp/1', mass_ratio: o.recipe.mass_ratio, state: o.recipe.state, duration: 1.5 } };
  })()`;
  const fact = (key: string) => chrome.evaluate<string>(`document.getElementById('facts').shadowRoot.querySelector('[data-key="${key}"] b').textContent`);

  it('displays a transfer of the CR3BP with its arcs, its orbits, and its burns, and shows its time of flight and its total Δv', async () => {
    await open('');
    const at = await go(await linkOf(TRANSFER));
    expect(at.refusal).toBeNull();
    expect(at.viewer).toBe(true);
    expect([at.kind, at.model]).toEqual(['transfer', 'CR3BP']);
    expect(await fact('time-of-flight')).toBe('\u2007\u20072.000000');
    expect(await fact('dv')).toBe('\u20070.086056');
    expect([await fact('period'), await fact('jacobi')]).toEqual(['', '']);
    const layers = await chrome.evaluate<string[]>(`globalThis.objectPage.scene.panels.rotating.layers.map((l) => l.kind + ':' + (l.sets?.set ?? l.body))`);
    expect(layers).toEqual(expect.arrayContaining(['trajectories:orbit', 'trajectories:ends-0', 'points:burns-0', 'arrow:burns-0']));
    expect(at.errors).toEqual([]);
  }, 60_000);

  it('displays a trajectory of the CR3BP propagated from its state, and shows its kind and its model', async () => {
    await open('');
    const at = await go(await linkOf(TRAJECTORY));
    expect(at.refusal).toBeNull();
    expect([at.kind, at.model, at.viewer]).toEqual(['trajectory', 'CR3BP', true]);
    expect(at.drawn).toBeGreaterThan(0);
    expect(at.errors).toEqual([]);
  }, 60_000);

  for (const size of SIZES)
    it(`keeps the other parts in place on ${size.name} when a periodic orbit is switched to a transfer and back`, async () => {
      await open('', size);
      await go(`#${ADDRESS}`);
      const orbit = await places();
      await go(await linkOf(TRANSFER));
      expect(await places()).toEqual(orbit);
      await go(`#${ADDRESS}`);
      expect(await places()).toEqual(orbit);
    }, 60_000);

  for (const size of SIZES)
    it(`keeps the other parts, the footer included, in place on ${size.name} when an orbit of cr3bp/2 opened with a system is refused`, async () => {
      await open('', size);
      const empty = await places();
      const refused = `await (async () => { const o = ${member}; return { kind: 'periodic-orbit', recipe: { ...o.recipe, model: 'cr3bp/2', secondary_parameter: 0.5 } }; })()`;
      const at = await go(await linkOf(`${refused}, ${SYSTEM}`));
      expect(at.refusal).toContain('computed in the CR3BP with the secondary parameter σ');
      expect(await places()).toEqual(empty);
    }, 60_000);

  const SOLAR_SYSTEM_EPHEMERIS_REFUSALS = [
    'This periodic orbit was computed for Saturn and Mimas, a pair of bodies not shown on this page.',
    'This system was computed for a pair of bodies not shown on this page.',
    'This periodic orbit was computed with a mass ratio more than 5% away from the one of Earth and Moon on this page.',
    'This periodic orbit was computed with a mass ratio more than 5% away from the one of every pair of bodies on this page.',
  ];
  for (const size of SIZES)
    it(`fits every refusal of the Object pages into the note below the Object menu and into the status on ${size.name}, inside the window and without moving a part`, async () => {
      await open('', size);
      const empty = await places();
      const kinds = ['system', 'equilibrium-point', 'periodic-orbit', 'family', 'trajectory', 'transfer'];
      const models = ['cr3bp/1', 'cr3bp/2', 's2bp/1', 'er3bp/1', 'bcr4bp/1', 'hr4bp/1'];
      const { outside, overflow, moved } = await chrome.evaluate<{ outside: string[]; overflow: string[]; moved: string[] }>(`(async () => {
        const menu = document.getElementById('menu');
        const status = document.getElementById('status');
        const height = status.getBoundingClientRect().height;
        const texts = [...${JSON.stringify(SOLAR_SYSTEM_EPHEMERIS_REFUSALS)}, tycho.LINK_REFUSAL, tycho.fileRefusal('periodic-orbit-catalog-export.tyo')];
        for (const drawn of [undefined, ['system', 'equilibrium-point', 'periodic-orbit']])
          for (const kind of ${JSON.stringify(kinds)})
            for (const model of ${JSON.stringify(models)}) {
              const refusal = tycho.objectRefusal({ kind, recipe: { model } }, drawn);
              if (refusal !== null) texts.push(refusal);
            }
        const outside = [];
        const overflow = [];
        const moved = [];
        for (const text of texts) {
          menu.refuse(text);
          status.textContent = text;
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const note = menu.shadowRoot.querySelector('.note');
          const r = note.getBoundingClientRect();
          if (r.left < 0 || r.right > innerWidth || r.bottom > innerHeight || note.scrollHeight > note.clientHeight || note.scrollWidth > note.clientWidth) outside.push(text);
          if (status.scrollHeight > status.clientHeight || status.getBoundingClientRect().height !== height) overflow.push(text);
          status.textContent = '';
          if (JSON.stringify(${PLACES}) !== ${JSON.stringify(JSON.stringify(empty))}) moved.push(text);
        }
        menu.refuse(null);
        return { outside, overflow, moved };
      })()`);
      expect(outside, 'the note').toEqual([]);
      expect(overflow, 'the status').toEqual([]);
      expect(moved).toEqual([]);
    }, 60_000);

  it('saves every object shown as one .tyo file from the Object menu, and displays the objects that the menu loads', async () => {
    await open(`#${ADDRESS}`);
    const saved = await chrome.evaluate<{ prevented: boolean; names: string[] }>(`(async () => {
      const names = [];
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () { names.push(this.download); };
      const menu = document.getElementById('menu');
      let prevented = false;
      addEventListener('tycho-object-save', (e) => setTimeout(() => (prevented = e.defaultPrevented)), { once: true });
      menu.shadowRoot.querySelector('.open').click();
      menu.shadowRoot.querySelector('[data-entry="save"]').click();
      await new Promise((r) => setTimeout(r, 100));
      HTMLAnchorElement.prototype.click = click;
      return { prevented, names };
    })()`);
    expect(saved).toEqual({ prevented: true, names: [`${ORBIT}.tyo`] });
    await chrome.evaluate(`(async () => {
      globalThis.objectPage.drawn = false;
      const objects = [${SYSTEM}];
      document.getElementById('menu').dispatchEvent(new CustomEvent('tycho-object-load', { bubbles: true, composed: true, detail: { objects, source: 'file' } }));
    })()`);
    await chrome.evaluate(`new Promise((r) => { const t = setInterval(() => globalThis.objectPage.drawn && (clearInterval(t), r()), 50); })`);
    const at = await chrome.evaluate<Shown>(SETTLED);
    expect(at.kind).toBe('system');
    expect(await chrome.evaluate<string>('location.hash')).toBe(await linkOf(SYSTEM));
    expect(at.errors).toEqual([]);
  }, 60_000);

  const sampleOrbit = (family: string, row: number) => {
    const { system, fields, data } = JSON.parse(readFileSync(join(root, `observer/catalog/sample/earth-moon_${family}.json`), 'utf-8')) as {
      system: { mass_ratio: string };
      fields: string[];
      data: string[][];
    };
    const [x, y, z, vx, vy, vz, period] = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'period'].map((name) => Number(data[row]![fields.indexOf(name)]));
    return JSON.stringify({
      kind: 'periodic-orbit',
      recipe: { model: 'cr3bp/1', mass_ratio: Number(system.mass_ratio), state: [x, y, z, vx, vy, vz], period },
    });
  };
  const equilibriumPoint = (point: number) => {
    const { mass_ratio } = (JSON.parse(sampleOrbit('lyapunov_L1', 0)) as { recipe: { mass_ratio: number } }).recipe;
    return JSON.stringify({ kind: 'equilibrium-point', recipe: { model: 'cr3bp/1', mass_ratio, point } });
  };
  const FARTHEST = `(() => {
    const { group } = globalThis.objectPage;
    const { arrays } = tycho.objectScene(group, { frame: 'rotating' });
    const mu = group[0].object.recipe.mass_ratio;
    const libration = tycho.librationPoints(mu);
    const kinds = group.map((s) => s.object.kind);
    const points = group.filter((s) => s.object.kind === 'equilibrium-point').map((s) => libration[s.object.recipe.point - 1]);
    if (kinds.includes('system')) points.push([-mu, 0, 0], [1 - mu, 0, 0], ...libration);
    for (const [id, array] of Object.entries(arrays))
      if (/^(orbit|ends-\\d+|family-\\d+)\\/positions$/.test(id)) for (let k = 0; k < array.data.length; k += 3) points.push([...array.data.subarray(k, k + 3)]);
    const { camera } = document.getElementById('viewer').renderer.panels.get('p1');
    camera.updateMatrixWorld();
    return Math.max(...points.map((p) => {
      const seen = camera.position.clone().set(...p).project(camera);
      return Math.max(Math.abs(seen.x), Math.abs(seen.y));
    }));
  })()`;
  const RENDERED = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))))`;

  for (const size of SIZES)
    it(`displays every object whole when it is opened on ${size.name}, after Reset views, and in a panel of another shape`, async () => {
      const cases: Record<string, string> = {
        'the largest Lyapunov orbit': sampleOrbit('lyapunov_L1', 0),
        'a Lyapunov orbit': sampleOrbit('lyapunov_L1', 20),
        'the smallest Lyapunov orbit': sampleOrbit('lyapunov_L1', 40),
        'the first halo orbit': sampleOrbit('halo_L1_N', 0),
        'a halo orbit': sampleOrbit('halo_L1_N', 20),
        'the last halo orbit': sampleOrbit('halo_L1_N', 40),
        'a vertical orbit about L4': sampleOrbit('vertical_L4', 20),
        'a trajectory': TRAJECTORY,
        'a transfer': TRANSFER,
        'two orbits': `${sampleOrbit('halo_L1_N', 20)}, ${sampleOrbit('lyapunov_L1', 20)}`,
        'a system': SYSTEM,
        'an equilibrium point': equilibriumPoint(4),
        'an orbit and an equilibrium point far from it': `${sampleOrbit('lyapunov_L1', 40)}, ${equilibriumPoint(3)}`,
        'an equilibrium point and an orbit far from it': `${equilibriumPoint(5)}, ${sampleOrbit('halo_L1_N', 40)}`,
      };
      const shapes = [
        size,
        ...SIZES,
        { width: 1000, height: 800, phone: false },
        { width: 320, height: 568, phone: true },
        { width: 844, height: 390, phone: true },
      ];
      const cut: Record<string, number> = {};
      const look = async (when: string) => {
        const farthest = await chrome.evaluate<number>(FARTHEST);
        if (!(farthest <= 1)) cut[when] = farthest;
      };
      await open('', size);
      const opened = async (name: string, fragment: string) => {
        await go(fragment);
        await look(`${name}, opened`);
        await chrome.evaluate(
          `(async () => { document.getElementById('viewer').toolStrip.shadowRoot.querySelector('[data-tool="reset"]').click(); await ${RENDERED}; })()`,
        );
        await look(`${name}, after Reset views`);
        for (const { width, height, phone } of shapes.slice(1)) {
          await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
          await chrome.evaluate(RENDERED);
          await look(`${name}, at ${width} x ${height} px`);
        }
        await chrome.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: size.phone });
        await chrome.evaluate(RENDERED);
      };
      for (const [name, objects] of Object.entries(cases)) await opened(name, await linkOf(objects));
      await opened('a family', '#earth-moon/halo/L1/N');
      expect(cut).toEqual({});
    }, 90_000);

  for (const size of SIZES) {
    it(`shows Reset views, the zoom tool, and Play, a hide/show legend entry per object, and keeps the parts in place on ${size.name} when they are used`, async () => {
      await open('', size);
      const perturbed = `await (async () => {
        const o = ${member};
        return { kind: 'periodic-orbit', recipe: { ...o.recipe, state: o.recipe.state.map((v, i) => (i === 0 ? v + 1e-4 : v)) } };
      })()`;
      await go(await linkOf(`${member}, ${perturbed}`));
      const parts = `(() => {
        const root = document.getElementById('viewer').shadowRoot;
        const strip = document.getElementById('viewer').toolStrip;
        const legend = root.querySelector('tycho-legend');
        const rows = [...legend.shadowRoot.querySelectorAll('button')];
        const all = [...strip.shadowRoot.querySelectorAll('button:not([hidden])'), ...rows, ...document.querySelectorAll('.side > *')];
        return {
          tools: [...strip.shadowRoot.querySelectorAll('button:not([hidden])')].map((b) => b.dataset.tool),
          labels: rows.slice(1).map((b) => b.textContent),
          apart: (() => {
            const [t, l] = [strip.getBoundingClientRect(), legend.getBoundingClientRect()];
            return t.bottom <= l.top || t.right <= l.left;
          })(),
          places: all.map((p) => { const r = p.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join(' '); }),
        };
      })()`;
      const before = await chrome.evaluate<{ tools: string[]; apart: boolean; labels: string[]; places: string[] }>(parts);
      expect(before.tools).toEqual(['reset', 'zoom']);
      expect(before.apart, 'the tool strip and the legend do not overlap').toBe(true);
      expect(before.labels).toEqual([`Periodic orbit ${ORBIT.slice(0, 8)}`, expect.stringMatching(/^Periodic orbit /), 'Libration points']);
      const scene = await chrome.evaluate<{ frame: string; main: unknown; second: unknown }>(`(() => {
        const s = globalThis.objectPage.scene;
        const orbit = s.panels.rotating.layers.filter((l) => l.sets?.set === 'orbit');
        return { frame: s.panels.rotating.label, main: orbit[0].color ?? null, second: [orbit[2].color, orbit[2].dash] };
      })()`);
      expect(scene).toEqual({ frame: 'rotating, barycenter', main: null, second: ['gray', [5, 4]] });
      const press = (expression: string) =>
        chrome.evaluate(`(async () => { ${expression}.click(); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); })()`);
      const row = `document.getElementById('viewer').shadowRoot.querySelector('tycho-legend').shadowRoot.querySelectorAll('button')[2]`;
      await press(row);
      expect(await chrome.evaluate<boolean>(`document.getElementById('viewer').state.inputs['show-1']`)).toBe(false);
      expect((await chrome.evaluate<{ places: string[] }>(parts)).places).toEqual(before.places);
      await press(row);
      expect(await chrome.evaluate<boolean>(`document.getElementById('viewer').state.inputs['show-1']`)).toBe(true);
      for (const tool of ['zoom', 'zoom', 'reset']) {
        await press(`document.getElementById('viewer').toolStrip.shadowRoot.querySelector('[data-tool="${tool}"]')`);
        expect((await chrome.evaluate<{ places: string[] }>(parts)).places, tool).toEqual(before.places);
      }
      for (const label of ['Pause', 'Play']) {
        await press(`document.getElementById('viewer').clock.shadowRoot.querySelector('button')`);
        expect((await chrome.evaluate<{ places: string[] }>(parts)).places, label).toEqual(before.places);
      }
    }, 90_000);
  }

  for (const size of SIZES) {
    it(`keeps the other parts in place on ${size.name} when an object, a closure, an error, or a copy changes the text, and keeps every fact on one line inside the side column`, async () => {
      await chrome.send('Browser.grantPermissions', { origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] }, '');
      await open('', size);
      const empty = await places();
      await go(`#${ADDRESS}`);
      expect(await places()).toEqual(empty);
      const perturbed = `await (async () => {
        const o = ${member};
        return { kind: 'periodic-orbit', recipe: { ...o.recipe, state: o.recipe.state.map((v, i) => (i === 0 ? v + 1e-4 : v)) } };
      })()`;
      await go(await linkOf(perturbed));
      await chrome.evaluate(CLOSURE);
      expect(await places()).toEqual(empty);
      const shown = await chrome.evaluate<{ wide: boolean; lines: number }>(`(() => {
        const facts = document.getElementById('facts');
        const values = [...facts.shadowRoot.querySelectorAll('dd b')];
        return {
          wide: facts.getBoundingClientRect().right > document.querySelector('.side').getBoundingClientRect().right + 1,
          lines: Math.max(...values.map((b) => Math.round(b.getBoundingClientRect().height / parseFloat(getComputedStyle(b).lineHeight)))),
        };
      })()`);
      expect(shown.wide, 'the facts end inside the side column').toBe(false);
      expect(shown.lines, 'no value of the facts is wrapped').toBe(1);
      await chrome.evaluate(`(async () => {
        const button = document.getElementById('copy-link');
        button.click();
        for (let t = 0; t < 100 && button.textContent !== 'Copied' && button.textContent !== 'Failed'; t++) await new Promise((r) => setTimeout(r, 50));
      })()`);
      expect(await chrome.evaluate<string>(`document.getElementById('copy-link').textContent`)).toBe('Copied');
      expect(await places()).toEqual(empty);
      await chrome.evaluate(`(async () => {
        document.getElementById('menu').dispatchEvent(new CustomEvent('tycho-object-copy-image', { bubbles: true, composed: true, detail: {} }));
        for (let t = 0; t < 100 && document.getElementById('status').textContent === ''; t++) await new Promise((r) => setTimeout(r, 50));
      })()`);
      expect(await chrome.evaluate<string>(`document.getElementById('status').textContent`)).toBe('The image is copied.');
      expect(await statusColor()).toBe(await chrome.evaluate<string>(`getComputedStyle(document.body).color`));
      expect(await places()).toEqual(empty);
      await go('#zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz');
      expect(await places()).toEqual(empty);
    }, 90_000);
  }
  describe.skipIf(!EARTH_MOON)('Send to ephemeris', () => {
    const DAY = 86400;
    const secondsOf = (date: string) => (Date.parse(`${date}T00:00:00Z`) - Date.UTC(2000, 0, 1, 12)) / 1000;
    const TEXT = {
      duration:
        'The duration is the time in days over which the object is propagated in the ephemeris model from the start date. A negative duration propagates it backward in time. By default, the duration is four periods of a periodic orbit, the time of flight of a trajectory, or the time from the departure state of a transfer to its arrival.',
      about:
        'The object is propagated from the start date over the duration in the ephemeris model. The positions of the Sun, the planets, and the moons are read from the SPICE kernels of the Solar system ephemeris page. The Solar system ephemeris page is then opened with the ephemeris trajectory.',
      locked: 'The object is opened on the Single object page of the licensed build, for holders of a DyLAN license, and can be propagated there.',
      none: 'An object has not been opened.',
      kind: 'Only periodic orbits, trajectories, and transfers of the CR3BP are sent to the ephemeris model.',
      pair: 'The pair of bodies of this object is not one of the pairs of the Solar system ephemeris page.',
      kernels: 'The ephemeris model of this build of tycho.observer was built with other SPICE kernels than the Solar system ephemeris page.',
      start: 'The ephemeris model could not be started in this browser.',
      ready: 'The ephemeris trajectory is ready. The Solar system ephemeris page is being opened.',
      from: 'The ephemeris model returned the ephemeris trajectory of another object, hence the Solar system ephemeris page is not opened.',
    };
    interface Row {
      run: string;
      label: string;
      disabled: boolean;
      start: string;
      startMin: string;
      startMax: string;
      duration: string;
      durationMin: string;
      durationMax: string;
      durationLabel: string;
      startLabel: string;
      durationInfo: string;
      fields: boolean;
      info: string;
      icon: string;
      done: string;
      width: number;
      status: string;
      sent: { type: string; id: string; object: string; arrays: object; pair: object; epoch: number; duration: number }[];
    }
    const ROW = `(() => {
      const $ = (id) => document.getElementById(id);
      const button = $('send-button');
      const icon = button.querySelector('.send-icon').innerHTML;
      return {
        run: $('send').dataset.run,
        label: $('send-label').textContent,
        disabled: button.disabled,
        start: $('start').value,
        startMin: $('start').min,
        startMax: $('start').max,
        duration: $('duration').value,
        durationMin: $('duration').min,
        durationMax: $('duration').max,
        durationLabel: document.querySelector('label[for=duration]').textContent,
        startLabel: document.querySelector('label[for=start]').textContent,
        durationInfo: $('duration-info').getAttribute('text'),
        fields: $('start').disabled || $('duration').disabled,
        info: $('send-info').getAttribute('text'),
        icon: icon === tycho.icon('lock').outerHTML ? 'lock' : icon === tycho.icon('send').outerHTML ? 'send' : icon,
        done: $('send').style.getPropertyValue('--done'),
        width: Math.round(button.getBoundingClientRect().width),
        status: $('status').textContent,
        sent: window.__sent,
      };
    })()`;
    const row = () => chrome.evaluate<Row>(ROW);
    const until = (condition: string) =>
      chrome.evaluate(`(async () => {
        const t0 = Date.now();
        while (!(${condition})) {
          if (Date.now() - t0 > 20000) throw new Error(${JSON.stringify(`timed out on ${condition}`)});
          await new Promise((r) => setTimeout(r, 20));
        }
      })()`);
    const enabled = () => until(`!document.getElementById('send-button').disabled`);
    const fetchedAhead = () =>
      until(`['views.json', 'scene.tys', 'home.tyd', 'earth.tyd', 'earth-moons.tyd'].every((file) =>
        performance.getEntriesByType('resource').some((entry) => entry.name.endsWith('/solar-system-ephemeris/' + file)))`);
    const today = () => chrome.evaluate<string>(`new Date().toISOString().slice(0, 10)`);
    const fourPeriods = () =>
      chrome.evaluate<string>(`(async () => {
        const o = await tycho.get(${JSON.stringify(ORBIT)}, { catalog: '../catalog/' });
        const pair = (await (await fetch('../solar-system-ephemeris/pairs.json')).json()).pairs.find((p) => p.naif.join() === '399,301');
        return String(Math.round(((4 * o.recipe.period * pair.time_s) / 86400) * 100) / 100);
      })()`);
    const press = () => chrome.evaluate(`document.getElementById('send-button').click()`);
    const click = async () => {
      const at = await chrome.evaluate<{ x: number; y: number; top: boolean }>(`(() => {
        const button = document.getElementById('send-button');
        const { left, top, width, height } = button.getBoundingClientRect();
        const [x, y] = [left + width / 2, top + height / 2];
        return { x, y, top: button.contains(document.elementFromPoint(x, y)) };
      })()`);
      expect(at.top, 'the button is in sight without scrolling').toBe(true);
      for (const type of ['mousePressed', 'mouseReleased'])
        await chrome.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
    };
    const waits = async () => {
      await enabled();
      await new Promise((r) => setTimeout(r, 500));
      expect(await row()).toMatchObject({
        run: 'idle',
        label: 'Send to ephemeris',
        start: '2030-01-01',
        duration: '12',
        disabled: false,
        fields: false,
        status: '',
        sent: [],
      });
      expect(await chrome.evaluate<string>('location.pathname')).toMatch(/\/o\/$/);
    };
    const enter = (id: string, value: string) =>
      chrome.evaluate(`(async () => {
        const input = document.getElementById(${JSON.stringify(id)});
        input.value = ${JSON.stringify(value)};
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      })()`);

    beforeEach(() => {
      propagator = null;
      pairsRefused = 0;
    });

    for (const size of SIZES)
      it(`lines up the boxes and the labels of Start date and Duration [days], side by side without overlap, on ${size.name}`, async () => {
        await open(`#${ADDRESS}`, size);
        const box = (selector: string) =>
          chrome.evaluate<{ top: number; left: number; right: number; height: number }>(
            `(({ top, left, right, height }) => ({ top, left, right, height }))(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect())`,
          );
        const [start, duration] = [await box('#start'), await box('#duration')];
        const [startLabel, durationLabel] = [await box('label[for=start]'), await box('label[for=duration]')];
        expect(duration.top).toBeCloseTo(start.top, 1);
        expect(duration.height).toBeCloseTo(start.height, 1);
        expect(start.right).toBeLessThanOrEqual(duration.left);
        expect(durationLabel.top).toBeCloseTo(startLabel.top, 1);
        expect(durationLabel.height).toBeCloseTo(startLabel.height, 1);
      }, 60_000);

    for (const size of SIZES)
      it(`offers an orbit of the catalog with today and four periods in days, and starts with the start date and the duration of the link on ${size.name}`, async () => {
        propagator = fake();
        await open(`#${ADDRESS}`, size);
        await enabled();
        const arrived = await row();
        expect(arrived).toMatchObject({ run: 'idle', label: 'Send to ephemeris', icon: 'send', fields: false, info: TEXT.about, status: '' });
        expect(arrived).toMatchObject({ startLabel: 'Start date', durationLabel: 'Duration [days]', durationInfo: TEXT.duration });
        expect([arrived.start, arrived.duration]).toEqual([await today(), await fourPeriods()]);
        const keyed = await open(`#${ADDRESS}&epoch=2030-01-01&duration=-10.5`, size);
        expect(keyed.identifier).toBe(ORBIT);
        await enabled();
        expect(await row()).toMatchObject({ start: '2030-01-01', duration: '-10.5' });
        expect(keyed.errors).toEqual([]);
      }, 60_000);

    it('offers a transfer of the CR3BP with the time from its departure state to its arrival in days, and sends the transfer to the worker', async () => {
      propagator = fake({ from: '' });
      const transfer = `await (async () => {
        const o = ${member};
        const end = { kind: o.kind, recipe: o.recipe };
        return { kind: 'transfer', recipe: { model: 'cr3bp/1', mass_ratio: o.recipe.mass_ratio, departure: end, arrival: end,
          burns: [{ time: 0.25, dv: [0, 0.01, 0] }, { time: 1, dv: [0, -0.01, 0] }], time_of_flight: 1.5 }, system: o.system };
      })()`;
      await open('');
      await go(await linkOf(transfer));
      await enabled();
      const unit = await chrome.evaluate<number>(
        `(async () => (await (await fetch('../solar-system-ephemeris/pairs.json')).json()).pairs.find((p) => p.naif.join() === '399,301').time_s / 86400)()`,
      );
      expect(await row()).toMatchObject({ disabled: false, fields: false, info: TEXT.about, duration: String(Math.round(1.75 * unit * 100) / 100) });
      await press();
      await until(`window.__sent.length === 1`);
      const sent = await chrome.evaluate<{ kind: string; burns: number; unit: number }>(
        `(() => { const [o] = JSON.parse(window.__sent[0].object).objects; return { kind: o.kind, burns: o.recipe.burns.length, unit: window.__sent[0].unit }; })()`,
      );
      expect(sent).toEqual({ kind: 'transfer', burns: 2, unit: unit * DAY });
    }, 60_000);

    it('takes a decimal number for the duration from a text field without arrows, and sets any other text back to the duration at the start', async () => {
      propagator = fake();
      await open(`#${ADDRESS}`);
      await enabled();
      const { duration: atStart } = await row();
      expect(
        await chrome.evaluate(
          `(() => { const d = document.getElementById('duration'); return [d.type, d.inputMode, getComputedStyle(d).fontVariantNumeric]; })()`,
        ),
      ).toEqual(['text', 'decimal', 'tabular-nums']);
      for (const [typed, kept] of [
        ['12.5', '12.5'],
        [' -10 ', '-10'],
        ['\u221210,25', '-10.25'],
        ['1e1', '1e1'],
        ['', atStart],
        ['ten', atStart],
        ['0x10', atStart],
        ['Infinity', atStart],
        ['0', atStart],
      ] as const) {
        await enter('duration', typed);
        expect((await row()).duration, typed).toBe(kept);
      }
    });

    it('keeps the start date and the duration inside the span of the worker, so that the epoch and its end both lie in it', async () => {
      propagator = fake({ span: JSON.stringify([secondsOf('2026-01-01'), secondsOf('2027-01-01')]) });
      await open(`#${ADDRESS}&epoch=2026-06-01&duration=30`);
      await enabled();
      expect(await row()).toMatchObject({
        start: '2026-06-01',
        duration: '30',
        startMin: '2026-01-01',
        startMax: '2026-12-02',
        durationMin: '-151',
        durationMax: '214',
      });
      await enter('start', '2031-01-01');
      expect(await row()).toMatchObject({ start: '2026-12-02', durationMax: '30' });
      await enter('duration', '1000');
      expect((await row()).duration).toBe('30');
      await enter('start', '2025-01-01');
      expect((await row()).start).toBe('2026-01-01');
      await open(`#${ADDRESS}&epoch=2050-01-01&duration=-9000`);
      await enabled();
      const late = await row();
      expect(secondsOf(late.start) + Number(late.duration) * DAY).toBeGreaterThanOrEqual(secondsOf('2026-01-01'));
      expect(secondsOf(late.start)).toBeLessThanOrEqual(secondsOf('2027-01-01'));
    }, 60_000);

    for (const size of SIZES)
      it(`fills the button as a bar while the worker runs, without moving a part or changing the width of the button, on ${size.name}`, async () => {
        propagator = fake({ hold: '0.42' });
        await open(`#${ADDRESS}`, size);
        await enabled();
        const empty = await places();
        const { width } = await row();
        await enter('start', '2031-03-04');
        expect(await places(), 'a change of the date').toEqual(empty);
        await enter('duration', '1234.56');
        expect(await places(), 'a change of the duration').toEqual(empty);
        await chrome.evaluate(`(() => {
          window.__labels = [];
          new MutationObserver(() => __labels.push(document.getElementById('send-label').textContent)).observe(document.getElementById('send-label'), { childList: true, characterData: true, subtree: true });
        })()`);
        await press();
        await until(`document.getElementById('send-label').textContent === 'Propagation 042 %'`);
        const running = await row();
        expect(running).toMatchObject({ run: 'propagation', done: '0.42', disabled: true, fields: true, width });
        expect(await chrome.evaluate<string[]>('window.__labels')).toEqual([
          'SPICE kernels 000 %',
          'SPICE kernels 025 %',
          'SPICE kernels 050 %',
          'SPICE kernels 075 %',
          'SPICE kernels 100 %',
          'Propagation 000 %',
          'Propagation 025 %',
          'Propagation 042 %',
        ]);
        const [request] = running.sent;
        expect(request).toMatchObject({ type: 'propagate', arrays: {}, pair: { primary: 399, secondary: 301 }, epoch: secondsOf('2031-03-04') });
        expect(request!.duration).toBeCloseTo(1234.56 * DAY, 6);
        expect(JSON.parse(request!.object).objects[0].recipe.period).toBeGreaterThan(0);
        expect(await chrome.evaluate<string>(`getComputedStyle(document.getElementById('send-label')).fontVariantNumeric`)).toBe('tabular-nums');
        expect(await places(), 'the running bar').toEqual(empty);
      }, 60_000);

    for (const size of SIZES)
      it(`shows the message of an error of the worker as it is, and can be pressed again, without moving a part, on ${size.name}`, async () => {
        const message = 'The trajectory met the surface of the Moon before the end of the duration.';
        propagator = fake({ fail: message, step: '5' });
        await open(`#${ADDRESS}`, size);
        await enabled();
        const empty = await places();
        await press();
        await until(`document.getElementById('send').dataset.run === 'error'`);
        expect(await row()).toMatchObject({ run: 'error', label: 'Send to ephemeris', status: message, disabled: false, fields: false });
        expect(await places()).toEqual(empty);
        await press();
        await until(`window.__sent.length === 2 && document.getElementById('send').dataset.run === 'error'`);
      }, 60_000);

    it('refuses an ephemeris trajectory propagated from another object, keeps nothing, and stays on the page', async () => {
      propagator = fake({ from: 'another', step: '5' });
      await open(`#${ADDRESS}`);
      await enabled();
      await press();
      await until(`document.getElementById('send').dataset.run === 'error'`);
      expect(await row()).toMatchObject({ run: 'error', label: 'Send to ephemeris', status: TEXT.from, disabled: false });
      expect(await chrome.evaluate<string>('location.pathname')).toMatch(/\/o\/$/);
      expect(await chrome.evaluate<string[]>('window.__errors')).toEqual([]);
    }, 60_000);

    it('keeps the object and its ephemeris trajectory in IndexedDB, asks for the view of the primary, ignores a later message of the worker, and moves to the Solar system ephemeris page, which shelves both and drops #tyk= from the address', async () => {
      propagator = fake({ step: '5', late: '0.5', gate: 'asked' });
      await open(`#${ADDRESS}`);
      await enabled();
      await chrome.evaluate(`(() => {
        const asked = [];
        const original = window.fetch;
        window.fetch = (input, init) => {
          asked.push(new URL(String(input), location.href).pathname);
          if (asked.at(-1).endsWith('/home.tyd')) new BroadcastChannel('asked').postMessage('home.tyd');
          return original(input, init);
        };
        addEventListener('pagehide', () => sessionStorage.setItem('said', JSON.stringify({
          status: document.getElementById('status').textContent,
          label: document.getElementById('send-label').textContent,
          asked,
        })));
      })()`);
      await press();
      await landed('/tycho/solar-system-ephemeris/');
      const moved = await chrome.evaluate<{
        hash: string;
        shelf: string[];
        said: { status: string; label: string; asked: string[] };
        kept: { object: string; arrays: Record<string, number> };
        identifier: string;
        view: string[];
      }>(`(async () => {
        const said = JSON.parse(sessionStorage.getItem('said'));
        const shelved = () => JSON.parse(localStorage.getItem('tycho.solar-system-ephemeris.objects') ?? '[]');
        for (let waited = 0; shelved().length < 2 && waited < 10000; waited += 50) await new Promise((r) => setTimeout(r, 50));
        const shelf = shelved();
        const identifier = tycho.identifier(shelf[1].object);
        const { take } = await import('../carry.js');
        const carried = await take(identifier);
        const views = await (await fetch('views.json')).json();
        return {
          hash: location.hash,
          shelf: shelf.map((item) => item.object.recipe.model),
          said,
          identifier: tycho.identifier(JSON.parse(carried.object).objects[1]),
          kept: { object: carried.object, arrays: Object.fromEntries(Object.entries(carried.arrays).map(([k, v]) => [k, v.byteLength])) },
          view: views.earth,
        };
      })()`);
      expect(moved.hash).toBe('');
      expect(moved.shelf).toEqual(['cr3bp/1', 'ephemeris/1']);
      expect(moved.said).toMatchObject({ status: TEXT.ready, label: 'Propagation 100 %' });
      expect(moved.said.asked).toEqual(expect.arrayContaining(['home.tyd', ...moved.view].map((file) => `${PREFIX}solar-system-ephemeris/${file}`)));
      const [propagated, object] = JSON.parse(moved.kept.object).objects;
      expect(propagated.recipe.model).toBe('cr3bp/1');
      expect(object.recipe).toMatchObject({ model: 'ephemeris/1', kernels: KERNELS, center: 399 });
      expect(object.source.from).toBe(ORBIT);
      expect(Object.values(moved.kept.arrays).sort((a, b) => a - b)).toEqual([241 * 8, 241 * 48]);
      expect(await chrome.evaluate<string[]>('window.__errors')).toEqual([]);
    }, 60_000);

    const holdStore = () =>
      chrome.evaluate(`new Promise((held) => {
        const request = indexedDB.open('tycho', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('objects');
        request.onsuccess = () => {
          const store = request.result.transaction('objects', 'readwrite').objectStore('objects');
          let released = false;
          window.__release = () => (released = true);
          const wait = () => (released ? request.result.close() : (store.get('none').onsuccess = wait));
          wait();
          held();
        };
      })`);
    const storing = async () => {
      await holdStore();
      await click();
      await until(`document.getElementById('status').textContent === ${JSON.stringify(TEXT.ready)}`);
    };
    const idle = { run: 'idle', label: 'Send to ephemeris', disabled: false, fields: false, done: '0', status: '' };

    for (const size of SIZES)
      it(`stays on the page with the object before when Back is pressed while the ephemeris trajectory is stored, without moving a part, on ${size.name}`, async () => {
        propagator = fake({ step: '5' });
        await open(`#${ADDRESS}&duration=20`, size);
        await go(`#${ADDRESS}&duration=10`);
        await enabled();
        const empty = await places();
        await storing();
        delay = 1000;
        try {
          await travel(-1);
          await until(`location.hash.endsWith('duration=20')`);
          await chrome.evaluate('__release()');
          await new Promise((r) => setTimeout(r, 1500));
          expect(await chrome.evaluate<string>('location.pathname + location.hash')).toBe(`${PREFIX}o/#${ADDRESS}&duration=20`);
        } finally {
          delay = 0;
        }
        await enabled();
        expect(await row()).toMatchObject({ ...idle, duration: '20' });
        expect(await places()).toEqual(empty);
        await click();
        await landed('/tycho/solar-system-ephemeris/');
      }, 60_000);

    const holdCall = (name: 'read' | 'write', refused: boolean) =>
      chrome.evaluate(`(() => {
        const own = tycho;
        const released = new Promise((resolve) => (window.__release = resolve));
        const held = async (answer) => {
          window.__waiting = true;
          await released;
          globalThis.tycho = own;
          if (${refused}) throw new Error('refused');
          return answer();
        };
        const calls = {
          read: (text) => held(() => own.read(text)),
          write: (objects) => (objects.length < 2 ? own.write(objects) : { text: () => held(() => own.write(objects).text()) }),
        };
        globalThis.tycho = Object.create(own, { ${name}: { value: calls.${name} } });
      })()`);
    const holdPut = (refused: boolean) =>
      chrome.evaluate(`(() => {
        const { put } = IDBObjectStore.prototype;
        IDBObjectStore.prototype.put = function (...args) {
          IDBObjectStore.prototype.put = put;
          let released = false;
          window.__waiting = true;
          window.__release = () => (released = true);
          const wait = () => (!released ? (this.get('none').onsuccess = wait) : ${refused} && this.transaction.abort());
          wait();
          return put.apply(this, args);
        };
      })()`);
    const holds = { read: (refused: boolean) => holdCall('read', refused), written: (refused: boolean) => holdCall('write', refused), stored: holdPut };

    for (const [step, hold] of Object.entries(holds))
      for (const refused of [false, true])
        it(`ends the run and can be pressed again when Back is pressed while the ephemeris trajectory is ${step}, and this step then ${refused ? 'fails' : 'succeeds'}`, async () => {
          propagator = fake({ step: '5' });
          await open(`#${ADDRESS}&duration=20`);
          await go(`#${ADDRESS}&duration=10`);
          await enabled();
          await hold(refused);
          await click();
          await until('window.__waiting === true');
          const { sent } = await row();
          await travel(-1);
          await until(`location.hash.endsWith('duration=20')`);
          await enabled();
          expect(await row()).toMatchObject({ ...idle, duration: '20', sent: [...sent, { type: 'cancel', id: sent[0]!.id }] });
          await chrome.evaluate('void __release()');
          await new Promise((r) => setTimeout(r, 500));
          expect(await chrome.evaluate<string>('location.pathname')).toBe(`${PREFIX}o/`);
          expect(await row()).toMatchObject({ ...idle, duration: '20' });
          expect(await chrome.evaluate<string[]>('window.__errors')).toEqual([]);
          await click();
          await landed('/tycho/solar-system-ephemeris/');
        }, 60_000);

    for (const refused of [false, true])
      it(`offers the object again when Back and Forward are pressed while the ephemeris trajectory is read, and this step then ${refused ? 'fails' : 'succeeds'}`, async () => {
        propagator = fake({ step: '5' });
        await chrome.send('Page.navigate', { url: `${origin}${PREFIX}maps/` });
        await landed('/maps/');
        await chrome.send('Page.navigate', { url: `${origin}${PREFIX}o/#${ADDRESS}` });
        await landed('/o/');
        await enabled();
        await chrome.evaluate(`addEventListener('pageshow', (event) => (window.__persisted = event.persisted))`);
        await holds.read(refused);
        await press();
        await until('window.__waiting === true');
        await fetchedAhead();
        await travel(-1);
        await landed('/maps/');
        await travel(1);
        await landed('/o/');
        expect(await chrome.evaluate<boolean>('window.__persisted'), 'the page is restored from the back/forward cache').toBe(true);
        await chrome.evaluate('void __release()');
        await new Promise((r) => setTimeout(r, 500));
        expect(await chrome.evaluate<string>('location.pathname')).toBe(`${PREFIX}o/`);
        expect(await row()).toMatchObject(idle);
        await click();
        await landed('/tycho/solar-system-ephemeris/');
      }, 60_000);

    for (const size of SIZES)
      it(`goes on with the propagation while each other control of the page is pressed, and ends it when an address is opened, on ${size.name}`, async () => {
        propagator = fake({ step: '5', gate: 'controls' });
        await chrome.send('Browser.setDownloadBehavior', { behavior: 'deny' });
        await open(`#${ADDRESS}`, size);
        await enabled();
        await click();
        await until(`document.getElementById('send-label').textContent === 'Propagation 100 %'`);
        const pressed = await chrome.evaluate<string[]>(`(async () => {
          const controls = 'button, input:not([type=file]), select, summary, a[href^="#"]';
          const all = (root) => [...root.querySelectorAll('*')].flatMap((e) => [...(e.matches(controls) ? [e] : []), ...(e.shadowRoot ? all(e.shadowRoot) : [])]);
          const nameOf = (e) => e.id || e.name || e.getAttribute('aria-label') || e.textContent.trim();
          const pressed = new Set();
          for (let next; (next = all(document).find((e) => !pressed.has(nameOf(e)) && !e.disabled && !e.closest('#open') && e.checkVisibility())); ) {
            pressed.add(nameOf(next));
            next.click();
            for (const type of ['input', 'change']) if (next.matches('input, select')) next.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
            await new Promise((r) => setTimeout(r, 30));
          }
          return [...pressed];
        })()`);
        expect(pressed).toEqual(expect.arrayContaining(['copy-link', 'figure', 'play']));
        const at = await row();
        expect(at).toMatchObject({ run: 'propagation', label: 'Propagation 100 %' });
        expect(at.sent.map((message) => message.type)).toEqual(['propagate']);
        await chrome.evaluate(`document.getElementById('address').value = ${JSON.stringify(FAMILY)}, document.querySelector('#open button').click()`);
        await until(`document.getElementById('send').dataset.run === 'idle'`);
        expect((await row()).sent.map((message) => message.type)).toEqual(['propagate', 'cancel']);
      }, 60_000);

    for (const [steps, how] of [
      [1, 'Back is pressed'],
      [2, 'it is chosen in the list of the button Back'],
    ] as const)
      it(`goes back to a page that is answered late when ${how} while the ephemeris trajectory is stored`, async () => {
        propagator = fake({ step: '5' });
        await chrome.send('Page.navigate', { url: `${origin}${PREFIX}late/` });
        await landed('/late/');
        await chrome.send('Page.navigate', { url: `${origin}${PREFIX}o/#${ADDRESS}` });
        await landed('/o/');
        await enabled();
        await storing();
        await chrome.evaluate(`addEventListener('beforeunload', () => __release())`);
        late = 1000;
        try {
          await travel(-steps);
          await landed('/late/');
          expect(
            await chrome.evaluate<number>(`performance.getEntriesByType('navigation')[0].responseStart`),
            'the page is not restored from a cache',
          ).toBeGreaterThan(late / 2);
          await new Promise((r) => setTimeout(r, 500));
          expect(await chrome.evaluate<string>('location.pathname')).toBe(`${PREFIX}late/`);
        } finally {
          late = 0;
        }
      }, 60_000);

    it('offers the object again when Back restores the page from the back/forward cache after the propagation', async () => {
      propagator = fake({ step: '5', gate: 'fetched' });
      await open(`#${ADDRESS}`);
      await enabled();
      const before = await row();
      const places = await chrome.evaluate<string[]>(PLACES);
      await chrome.evaluate(`addEventListener('pageshow', (event) => (window.__persisted = event.persisted))`);
      await click();
      await fetchedAhead();
      await chrome.evaluate(`new BroadcastChannel('fetched').postMessage('')`);
      await landed('/tycho/solar-system-ephemeris/');
      const { entries } = (await chrome.send('Page.getNavigationHistory')) as { entries: { id: number; url: string }[] };
      await chrome.send('Page.navigateToHistoryEntry', { entryId: entries.filter((entry) => entry.url.includes('/o/#')).at(-1)!.id });
      await landed('/o/');
      expect(await chrome.evaluate<boolean>('window.__persisted'), 'the page is restored from the back/forward cache').toBe(true);
      expect(await row()).toMatchObject({
        run: 'idle',
        label: 'Send to ephemeris',
        disabled: false,
        fields: false,
        start: before.start,
        duration: before.duration,
        done: '0',
        width: before.width,
        status: '',
      });
      expect(await chrome.evaluate<string[]>(PLACES)).toEqual(places);
      await click();
      await landed('/tycho/solar-system-ephemeris/');
    }, 60_000);

    for (const size of SIZES)
      it(`fills in the start date and the duration of an old link with send, and waits for a press of the button in sight, on ${size.name}`, async () => {
        propagator = fake({ hold: '0.42' });
        await open(`#${ADDRESS}&epoch=2030-01-01&duration=12&send`, size);
        await waits();
        await click();
        await until(`document.getElementById('send-label').textContent === 'Propagation 042 %'`);
        const { sent } = await row();
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ type: 'propagate', epoch: secondsOf('2030-01-01'), duration: 12 * DAY });
      }, 60_000);

    for (const size of SIZES)
      it(`opens the object, its start date, and its duration on the licensed build from the public build, and waits there for a second press, on ${size.name}`, async () => {
        await open(`#${ADDRESS}&epoch=2030-01-01&duration=12`, size);
        await enabled();
        expect(await row()).toMatchObject({ icon: 'lock', info: TEXT.locked, label: 'Send to ephemeris' });
        await click();
        await landed('/tycho/licensed/o/');
        await chrome.evaluate(SETTLED);
        expect(await chrome.evaluate<string>('location.hash')).toBe(`#${ADDRESS}&epoch=2030-01-01&duration=12`);
        await waits();
        await click();
        await until(`document.getElementById('send-label').textContent === 'Propagation 042 %'`);
        expect(await row()).toMatchObject({ icon: 'send', start: '2030-01-01', duration: '12' });
      }, 60_000);

    it('opens only the picked object on the licensed build from the public build, when the page shows several', async () => {
      await open('');
      await go(await linkOf(`${SYSTEM}, ${member}`));
      await chrome.evaluate(`(() => {
        const pick = document.getElementById('pick');
        pick.value = '1';
        pick.dispatchEvent(new Event('change'));
      })()`);
      await enabled();
      await press();
      await landed('/tycho/licensed/o/');
      await enabled();
      expect(await chrome.evaluate<number>(`document.getElementById('pick').options.length`)).toBe(1);
      await press();
      await until(`window.__sent.length === 1`);
      expect(await chrome.evaluate<string>(`tycho.identifier(JSON.parse(window.__sent[0].object).objects[0])`)).toBe(ORBIT);
    }, 60_000);

    it('fetches the pairs again for the next object after a failed fetch', async () => {
      propagator = fake();
      pairsRefused = 1;
      await open(`#${ADDRESS}`);
      await until(`document.getElementById('send-info').getAttribute('text') === ${JSON.stringify(TEXT.pair)}`);
      await go(`#${ADDRESS}&epoch=2030-01-01`);
      await enabled();
      expect(await row()).toMatchObject({ info: TEXT.about, start: '2030-01-01' });
    }, 60_000);

    it('disables the button in its place, and gives the reason in its info icon, for each object that is not sent and for a worker that cannot be used', async () => {
      propagator = fake();
      await open('');
      expect(await row()).toMatchObject({ disabled: true, fields: true, info: TEXT.none, start: '', duration: '' });
      const empty = await places();
      const refused = `await (async () => { const o = ${member}; return { kind: 'periodic-orbit', recipe: { ...o.recipe, model: 'cr3bp/2', secondary_parameter: 0.5 } }; })()`;
      const mimas = `await (async () => { const o = ${member}; return { ...o, system: { primary: 'Saturn', secondary: 'Mimas', primary_naif: 699, secondary_naif: 601 } }; })()`;
      for (const [object, reason] of [
        [refused, await chrome.evaluate<string>(`(async () => tycho.objectRefusal(${refused}))()`)],
        [SYSTEM, TEXT.kind],
        [mimas, TEXT.pair],
      ] as const) {
        await go(await linkOf(object));
        await until(`document.getElementById('send-info').getAttribute('text') === ${JSON.stringify(reason)}`);
        expect(await row(), reason).toMatchObject({ disabled: true, fields: true, info: reason });
        expect(await places()).toEqual(empty);
      }
      propagator = fake({ kernels: '0'.repeat(64) });
      await open(`#${ADDRESS}`);
      await until(`document.getElementById('send-info').getAttribute('text') === ${JSON.stringify(TEXT.kernels)}`);
      expect(await row()).toMatchObject({ disabled: true, status: TEXT.kernels });
      propagator = '../ephemeris/missing.js';
      await open(`#${ADDRESS}`);
      await until(`document.getElementById('send-info').getAttribute('text') === ${JSON.stringify(TEXT.start)}`);
      expect(await row()).toMatchObject({ disabled: true, status: TEXT.start });
    }, 60_000);
  });
});
