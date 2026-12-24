import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const built = join(root, 'observer/_build');
const chromePath = findChrome();
const fullObserver = existsSync(join(built, 'catalog/index.html')) && existsSync(join(built, 'solar-system-ephemeris/index.html'));
const buildable = fullObserver || (existsSync(join(root, 'web/dist/tycho.js')) && spawnSync('uv', ['--version']).status === 0);

const LONGEST = 80;
const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.tys': 'application/json',
};

const COLLECT = `(() => {
  window.__tips ??= new Map();
  window.collect = (state) => {
    const add = (where, text) => {
      if (text === null || text === undefined || text.trim() === '') return;
      if (!__tips.has(text)) __tips.set(text, where + ', ' + state);
    };
    const walk = (node) => {
      for (const e of node.querySelectorAll('*')) {
        if (e.id === 'tycho-tip') continue;
        add('data-tip', e.getAttribute('data-tip'));
        add('title', e.getAttribute('title'));
        if (e.localName === 'tycho-info') add('tycho-info', e.getAttribute('text'));
        if (e.localName === 'title' && e.namespaceURI === 'http://www.w3.org/2000/svg') add('svg title', e.textContent);
        if (e.shadowRoot) walk(e.shadowRoot);
      }
    };
    walk(document);
  };
  window.tips = () => [...__tips].map(([text, where]) => ({ text, where }));
})()`;

const CATALOG = `(async () => {
  const t0 = Date.now();
  while (!window.catalogPage || !document.querySelector('tycho-viewer')?.state) {
    if (Date.now() - t0 > 30000) throw new Error('the catalog did not load');
    await new Promise((r) => setTimeout(r, 50));
  }
  const settle = async () => {
    await catalogPage.idle();
    for (let k = 0; k < 4; k++) await new Promise((r) => requestAnimationFrame(r));
  };
  const set = async (control, value) => {
    control.value = value;
    control.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  };
  const menu = (name) => document.querySelector('select[name=' + name + ']');
  const options = (name) => (menu(name).disabled ? [null] : [...menu(name).options].filter((o) => !o.disabled).map((o) => o.value));
  const pick = (name, value) => (value === null ? settle() : set(menu(name), value));
  const branches = [];
  document.querySelector('button[name=about]')?.click();
  await settle();
  for (const system of ['earth-moon']) {
    await pick('system', system);
    for (const family of options('family')) {
      await pick('family', family);
      for (const libr of options('libr')) {
        await pick('libr', libr);
        for (const branch of options('branch')) {
          await pick('branch', branch);
          const state = [system, family, libr && 'L' + libr, branch].filter(Boolean).join(' ');
          branches.push(state);
          collect(state);
        }
      }
    }
  }
  document.querySelector('button[name=settings]').click();
  await settle();
  collect('settings open');
  document.querySelector('#units input[value=km]').click();
  await settle();
  collect('settings open, km and days');
  for (const variable of options('color')) {
    await set(menu('color'), variable);
    collect('settings open, colored by ' + variable);
  }
  return branches;
})()`;

const VIEWS = `
  const { views } = v.scene.controls.find((c) => c.kind === 'views');
  const names = (view) => [view.panel, ...(view.views ?? []).map((inner) => inner.panel)];`;

const EPHEMERIS_READY = `
  const t0 = Date.now();
  let v;
  while (!(v = document.querySelector('tycho-viewer[data-arrays]'))?.state || !window.solarSystemEphemerisPage?.history || v.dataset.shown === undefined) {
    if (Date.now() - t0 > 30000) throw new Error('the Solar system ephemeris page did not load');
    await new Promise((r) => setTimeout(r, 50));
  }`;

const SOLAR_SYSTEM_EPHEMERIS = `(async () => {
  ${EPHEMERIS_READY}
  ${VIEWS}
  const settle = async () => {
    await solarSystemEphemerisPage.settled();
    for (let k = 0; k < 4; k++) await new Promise((r) => requestAnimationFrame(r));
    await solarSystemEphemerisPage.settled();
  };
  collect('the first view');
  for (const view of views) {
    for (const name of names(view)) {
      v.showView(name);
      await settle();
      collect('the view ' + name);
    }
    const more = v.shadowRoot.querySelector('.inner .views:not(.off) .more');
    if (more === null) continue;
    more.click();
    await settle();
    collect('the list of the view ' + view.panel);
    more.click();
  }
  document.querySelector('tycho-object-menu').shadowRoot.querySelector('button').click();
  await settle();
  collect('the Objects menu open');
  return views.flatMap(names);
})()`;

const PLACES = `(async () => {
  ${EPHEMERIS_READY}
  ${VIEWS}
  const parts = () => JSON.stringify([...v.shadowRoot.querySelectorAll('header, footer, .pheader, .pheader .tools > *, .readout')].map((e) => {
    const r = e.getBoundingClientRect();
    return [r.left, r.top, r.width, r.height].map(Math.round);
  }));
  const places = {};
  for (const name of views.flatMap(names)) {
    v.showView(name);
    for (let k = 0; k < 3; k++) await new Promise((r) => requestAnimationFrame(r));
    if (v.state.panels[Object.keys(v.state.panels)[0]].panel !== name) throw new Error(name + ' is not shown');
    (places[parts()] ??= []).push(name);
  }
  return Object.values(places);
})()`;

describe.skipIf(chromePath === null || !buildable)('the parts of the catalog tool and of the Solar system ephemeris page', { timeout: 600_000 }, () => {
  let chrome: Chrome;
  let server: Server;
  let origin: string;
  let scratch: string | null = null;

  beforeAll(async () => {
    let observer = built;
    if (!fullObserver) {
      scratch = mkdtempSync(join(tmpdir(), 'tycho-tooltips-'));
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
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: 'sessionStorage.clear(); localStorage.clear();' });
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  }, 300_000);

  afterAll(async () => {
    await chrome?.close();
    await new Promise((resolve) => server?.close(resolve));
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  const sweep = async (path: string, script: string): Promise<{ states: string[]; tips: { text: string; where: string }[] }> => {
    await chrome.send('Page.navigate', { url: `${origin}${path}` });
    await chrome.evaluate(COLLECT);
    const states = await chrome.evaluate<string[]>(script);
    return { states, tips: await chrome.evaluate<{ text: string; where: string }[]>('tips()') };
  };

  const tooLong = (tips: { text: string; where: string }[]) =>
    tips.flatMap((t) =>
      t.text
        .split('\n')
        .filter((line) => [...line].length > LONGEST)
        .map((line) => `${t.where}: ${line}`),
    );

  it(`have tooltips with at most ${LONGEST} characters in each line on the catalog tool, for every branch of every family of Earth and Moon, with the About section and the settings open`, async () => {
    const { states, tips } = await sweep('/catalog/', CATALOG);
    expect(states.length).toBeGreaterThan(3);
    expect(tips.map((t) => t.text)).toEqual(expect.arrayContaining(["DyLAN: continued past the ends of JPL's family", 'Settings']));
    if (fullObserver) expect(tips.some((t) => t.text.includes('bifurcation'))).toBe(true);
    const ends = await chrome.evaluate<string[]>('Object.values(catalogPage.END)');
    expect(ends.length).toBeGreaterThan(5);
    expect(tooLong([...tips, ...ends.map((text) => ({ text, where: 'the end of a family' }))])).toEqual([]);
  });

  it(`have tooltips with at most ${LONGEST} characters in each line on the Solar system ephemeris page, in every view, in every list of views, and with the Objects menu open`, async () => {
    const { states, tips } = await sweep('/solar-system-ephemeris/', SOLAR_SYSTEM_EPHEMERIS);
    expect(states.length).toBeGreaterThan(fullObserver ? 70 : 1);
    expect(tips.length).toBeGreaterThan(5);
    expect(tooLong(tips)).toEqual([]);
  });

  it('stay in place on the Solar system ephemeris page over all views on a phone 320 px wide', async () => {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 844, deviceScaleFactor: 1, mobile: true });
    await chrome.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await chrome.send('Page.navigate', { url: `${origin}/solar-system-ephemeris/` });
    const [together, ...moved] = await chrome.evaluate<string[][]>(PLACES);
    expect(moved).toEqual([]);
    expect(together!.length).toBeGreaterThan(fullObserver ? 70 : 1);
  });
});
