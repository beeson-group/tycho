import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const site = join(root, 'site/_build');
const fixture = join(root, 'spec/catalog/fixture');
const built = existsSync(join(site, 'o/index.html')) && existsSync(join(site, 'tycho.js'));
const chromePath = findChrome();
if (!built) console.warn('the test of the object tool is skipped, since site/_build/o is missing. Build it with `uv run python site/build.py`');

const PREFIX = '/tycho/';
const ORBIT = 'p15hh57n9yv9yfjb9k1y17bx05b9ab22';
const ADDRESS = `${ORBIT}@2026.12/earth-moon/halo/L1/N`;
const types: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json' };

const SIZES = [
  { name: 'a desktop', width: 1280, height: 800, phone: false },
  { name: 'a phone', width: 390, height: 844, phone: true },
];

interface Shown {
  drawn: number;
  identifier: string;
  kind: string;
  members: string;
  release: string;
  path: string;
  status: string;
  candidate: boolean;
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
  while (!page() || (page().shown.length > 0 && !page().drawn) || (page().shown.length === 0 && document.getElementById('status').textContent === '' && location.hash !== '')) {
    if (Date.now() - t0 > 30000) throw new Error('the page did not settle');
    await new Promise((r) => setTimeout(r, 50));
  }
  await new Promise((r) => setTimeout(r, 300));
  const text = (id) => document.getElementById(id).textContent;
  const fetched = performance.getEntriesByType('resource');
  return {
    drawn: window.__drawn,
    identifier: text('identifier'),
    kind: text('kind'),
    members: text('members'),
    release: text('release'),
    path: text('path'),
    status: text('status'),
    candidate: !document.getElementById('candidate').hidden,
    viewer: !document.getElementById('viewer').hidden,
    contribute: !document.getElementById('contribute').disabled,
    download: !document.getElementById('download').disabled,
    errors: window.__errors,
    failed: fetched.filter((e) => e.responseStatus >= 400).map((e) => e.name),
    outside: fetched.map((e) => e.name).filter((u) => !u.startsWith(location.origin + '${PREFIX}') && !u.startsWith('data:')),
    wide: document.documentElement.scrollWidth - innerWidth,
  };
})()`;

const PLACES = `(() => {
  const parts = [...document.querySelectorAll('.site, .stage, .side h1, .pick, .facts > div, .facts dt, .facts .small, .actions button, .open, .open input, .example, .status, .foot')];
  return parts.map((p) => { const r = p.getBoundingClientRect(); return [p.className || p.tagName, Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join(' '); });
})()`;

describe.skipIf(chromePath === null || !built)('the object tool of the site, served under a path prefix with the fixture catalog', () => {
  let chrome: Chrome;
  let server: Server;
  let origin: string;
  let delay = 0;
  let answered = 0;

  const open = async (fragment: string, size = SIZES[0]!): Promise<Shown> => {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: size.phone });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: size.phone, maxTouchPoints: 5 });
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
  const linkOf = (expression: string) => chrome.evaluate<string>(`(async () => tycho.encodeLink([${expression}]))()`);
  const member = `await tycho.get(${JSON.stringify(ORBIT)}, { catalog: '../catalog/' })`;
  const SYSTEM = `{ kind: 'system', recipe: { model: 'cr3bp/1', mass_ratio: 0.1 } }`;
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
      const inner = path.slice(PREFIX.length);
      const base = inner.startsWith('catalog/') ? fixture : site;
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
        const error = console.error.bind(console);
        console.error = (...args) => { __errors.push(args.map(String).join(' ')); error(...args); };`,
    });
  }, 60_000);

  afterAll(async () => {
    await chrome?.close();
    await new Promise((resolve) => server?.close(resolve));
  });

  for (const size of SIZES) {
    it(`draws an orbit of the catalog by its address on ${size.name}, without an error, a failed request, or a sideways scroll`, async () => {
      const at = await open(`#${ADDRESS}`, size);
      expect(at.drawn).toBeGreaterThan(0);
      expect(at.viewer).toBe(true);
      expect(at.identifier).toBe(ORBIT);
      expect(at.kind).toBe('periodic orbit');
      expect([at.release, at.path]).toEqual(['2026.12', 'earth-moon/halo/L1/N']);
      expect(at.candidate).toBe(false);
      expect(at.contribute).toBe(false);
      expect(at.download).toBe(true);
      expect(at.status).toBe('');
      expect(at.errors).toEqual([]);
      expect(at.failed).toEqual([]);
      expect(at.outside).toEqual([]);
      expect(at.wide).toBeLessThanOrEqual(0);
    }, 60_000);
  }

  it('shows how an object is opened without a fragment', async () => {
    const at = await open('');
    expect(at.viewer).toBe(false);
    expect(at.identifier).toBe('–');
    expect(at.download).toBe(false);
    expect(
      await chrome.evaluate<boolean>(
        `!document.getElementById('drop').hidden && document.getElementById('example').getAttribute('href') === ${JSON.stringify(`#${ADDRESS}`)}`,
      ),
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

  it('draws an orbit of a #tyo= link, finds it in the catalog, and follows a change of the fragment without a reload', async () => {
    await open('');
    await chrome.evaluate('window.__kept = true');
    const at = await go(await linkOf(member));
    expect(at.identifier).toBe(ORBIT);
    expect(at.release).toBe('2026.12');
    expect(at.contribute).toBe(false);
    expect(await chrome.evaluate<boolean>('window.__kept === true')).toBe(true);
  }, 60_000);

  it('offers an orbit that is not in the catalog for a contribution', async () => {
    await open('');
    const shifted = `await (async () => {
      const o = ${member};
      const { states } = tycho.propagate(o.recipe.state, o.recipe.mass_ratio, o.recipe.period / 3, { maxSamples: 2 });
      return { kind: 'periodic-orbit', recipe: { ...o.recipe, state: Array.from(states.slice(-6)) }, source: { name: 'test' } };
    })()`;
    const at = await go(await linkOf(shifted));
    expect(at.release).toBe('–');
    expect(at.candidate).toBe(false);
    expect(at.contribute).toBe(true);
    expect(at.errors).toEqual([]);
  }, 60_000);

  it('marks an orbit whose state is perturbed as a candidate', async () => {
    await open('');
    const perturbed = `await (async () => {
      const o = ${member};
      return { kind: 'periodic-orbit', recipe: { ...o.recipe, state: o.recipe.state.map((v, i) => (i === 0 ? v + 1e-4 : v)) } };
    })()`;
    const at = await go(await linkOf(perturbed));
    await chrome.evaluate(`new Promise((r) => { const t = setInterval(() => !document.getElementById('candidate').hidden && (clearInterval(t), r()), 50); })`);
    expect(await chrome.evaluate<boolean>(`!document.getElementById('candidate').hidden`)).toBe(true);
    expect(at.errors).toEqual([]);
  }, 60_000);

  it('draws a family by its name, with its members', async () => {
    const at = await open('#earth-moon/halo/L1/N');
    expect(at.kind).toBe('family');
    expect(at.members).toBe('41');
    expect(at.path).toBe('earth-moon/halo/L1/N');
    expect(at.drawn).toBeGreaterThan(0);
    expect(at.errors).toEqual([]);
  }, 60_000);

  it('draws a system with its five libration points', async () => {
    const at = await open('#earth-moon');
    expect(at.kind).toBe('system');
    expect(await chrome.evaluate<number>(`Object.keys(globalThis.objectPage.scene.bodies).length`)).toBe(7);
    expect(at.errors).toEqual([]);
  }, 60_000);

  it.each([
    ['#tyo=not-a-link', 'The link could not be read'],
    ['#tyo=eNqrVkrLL8pNLFGyUiqpTM7I181PykpNLilW0lEqSy0qzszPA8oY6hkA-TAZq-jYWgAP5BJR', 'No object is in the link.'],
    ['#zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', 'is not in the catalog'],
    ['#earth-moon/halo/L9/N', 'is neither a system nor a family of the catalog'],
  ])(
    'names what failed for the fragment %s in one sentence, and stays usable',
    async (fragment, sentence) => {
      const at = await open(fragment);
      expect(at.status).toContain(sentence);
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
      delay = 1000;
      try {
        await chrome.evaluate(`(location.hash = ${JSON.stringify(older)}, 0)`);
        await new Promise((resolve) => setTimeout(resolve, 100));
        await go(system);
        while (Date.now() - answered < 2000) await new Promise((resolve) => setTimeout(resolve, 100));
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

  it('draws an orbit of a dropped file, and writes its link into the address', async () => {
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
      await drop(content, 1500);
      await go(system);
      await new Promise((resolve) => setTimeout(resolve, 2500));
      const at = await chrome.evaluate<Shown>(SETTLED);
      expect(await chrome.evaluate<string>('location.hash')).toBe(system);
      expect(at.kind).toBe('system');
      expect(at.viewer).toBe(true);
      expect(at.status).toBe('');
      expect(at.errors).toEqual([]);
    },
    60_000,
  );

  for (const size of SIZES) {
    it(`keeps the other parts in place on ${size.name} when an object, a candidate, an error, or a copy changes the text, and shows the whole candidate mark`, async () => {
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
      await chrome.evaluate(
        `new Promise((r) => { const t = setInterval(() => !document.getElementById('candidate').hidden && (clearInterval(t), r()), 50); })`,
      );
      expect(await places()).toEqual(empty);
      const row = await chrome.evaluate<{ kind: number; mark: number; left: number; right: number }>(`(() => {
        const mark = document.getElementById('candidate').getBoundingClientRect();
        const row = document.getElementById('candidate').parentElement.getBoundingClientRect();
        return { kind: document.getElementById('kind').getBoundingClientRect().right, mark: mark.left, left: row.left, right: row.right - mark.right };
      })()`);
      expect(row.right, 'the candidate mark ends inside its row').toBeGreaterThanOrEqual(0);
      expect(row.mark, 'the candidate mark begins after the kind').toBeGreaterThanOrEqual(row.kind);
      for (const id of ['copy-identifier', 'copy-link', 'copy-figure']) {
        await chrome.evaluate(`(async () => {
          const button = document.getElementById('${id}');
          button.click();
          for (let t = 0; t < 100 && button.textContent !== 'Copied' && button.textContent !== 'Failed'; t++) await new Promise((r) => setTimeout(r, 50));
        })()`);
        expect(await chrome.evaluate<string>(`document.getElementById('${id}').textContent`)).toBe('Copied');
        expect(await places()).toEqual(empty);
      }
      await go('#zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz');
      expect(await places()).toEqual(empty);
    }, 90_000);
  }
});
