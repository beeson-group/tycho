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
  while (!page() || (page().shown.some((s) => !s.refused) && !page().drawn) || (page().shown.length === 0 && document.getElementById('status').textContent === '' && location.hash !== '')) {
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
    wide: document.documentElement.scrollWidth - innerWidth,
  };
})()`;

const CLOSURE = `new Promise((r) => { const t = setInterval(() => document.getElementById('facts').shadowRoot.querySelector('[data-key="closure"] b').textContent !== '' && (clearInterval(t), r()), 50); })`;
const SCIENTIFIC = /^\d\.\d{3}e[−+]\d{2}$/;
const valueOf = (text: string) => Number(text.replace('−', '-'));

const PLACES = `(() => {
  const cells = [...document.getElementById('facts').shadowRoot.querySelectorAll('dt, dd')];
  const parts = [...document.querySelectorAll('.site, .stage, .side h1, tycho-object-menu, .pick, .facts, .actions button, .open, .open input, .status, .foot'), ...cells];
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
      expect(at.model).toBe('CR3BP');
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
    expect(at.release).toBe('');
    expect(at.contribute).toBe(true);
    expect(at.errors).toEqual([]);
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
    ['#tyo=not-a-link', 'The link could not be read, since the text after #tyo= is not a link of objects.'],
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

  it.each([
    [
      'a periodic orbit of the model cr3bp/2',
      `(async () => { const o = ${member}; return { kind: 'periodic-orbit', recipe: { ...o.recipe, model: 'cr3bp/2', secondary_parameter: 0.5 } }; })()`,
      'periodic orbit',
      'CR3BP with σ',
      'This periodic orbit was computed in the CR3BP with the secondary parameter σ, but this page only supports the CR3BP.',
    ],
    [
      'a trajectory of the model cr3bp/1',
      `(async () => { const o = ${member}; return { kind: 'trajectory', recipe: { model: 'cr3bp/1', mass_ratio: o.recipe.mass_ratio, state: o.recipe.state, duration: 1 } }; })()`,
      'trajectory',
      'CR3BP',
      'This page supports systems, equilibrium points, periodic orbits, and periodic orbit families, but not trajectory arcs.',
    ],
  ])(
    'lists %s with its identifier and refuses to draw it, with a note below the Object menu that says why',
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

  for (const size of SIZES)
    it(`keeps the other parts, the footer included, in place on ${size.name} when an orbit of cr3bp/2 opened with a system is refused`, async () => {
      await open('', size);
      const empty = await places();
      const refused = `await (async () => { const o = ${member}; return { kind: 'periodic-orbit', recipe: { ...o.recipe, model: 'cr3bp/2', secondary_parameter: 0.5 } }; })()`;
      const at = await go(await linkOf(`${refused}, ${SYSTEM}`));
      expect(at.refusal).toContain('computed in the CR3BP with the secondary parameter σ');
      expect(await places()).toEqual(empty);
    }, 60_000);

  const SOLAR_REFUSALS = [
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
        const texts = [...${JSON.stringify(SOLAR_REFUSALS)}, tycho.LINK_REFUSAL, tycho.fileRefusal('periodic-orbit-catalog-export.tyo')];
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

  it('saves every object shown as one .tyo file from the Object menu, and draws the objects that the menu loads', async () => {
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
      expect(before.labels).toEqual([`Periodic orbit ${ORBIT.slice(0, 8)}`, expect.stringMatching(/^Periodic orbit /)]);
      const scene = await chrome.evaluate<{ frame: string; main: unknown; second: unknown }>(`(() => {
        const s = globalThis.objectPage.scene;
        const orbit = s.panels.rotating.layers.filter((l) => l.sets?.set === 'orbit');
        return { frame: s.panels.rotating.label, main: orbit[0].color ?? null, second: [orbit[2].color, orbit[2].dash] };
      })()`);
      expect(scene).toEqual({ frame: 'rotating, barycenter', main: null, second: ['#8d8d88', [5, 4]] });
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
      expect(await places()).toEqual(empty);
      await go('#zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz');
      expect(await places()).toEqual(empty);
    }, 90_000);
  }
});
