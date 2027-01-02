import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AUDIT } from './audit';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const built = join(root, 'observer/_build');
const chromePath = findChrome();
const fullObserver = existsSync(join(built, 'catalog/index.html'));
const buildable = fullObserver || (existsSync(join(root, 'web/dist/tycho.js')) && spawnSync('uv', ['--version']).status === 0);

const PREFIX = '/tycho/';
const TYPES: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json' };

const SIZES = [
  { name: 'a desktop', width: 1280, height: 800, phone: false },
  { name: 'a phone 320 px wide', width: 320, height: 640, phone: true },
] as const;

const HOOKS = `if (window.name !== 'kept') sessionStorage.clear();
window.__errors = [];
addEventListener('error', (e) => __errors.push(String(e.message ?? e.target?.src ?? e.target?.href)), true);
addEventListener('unhandledrejection', (e) => __errors.push(String(e.reason?.message ?? e.reason)));
for (const kind of ['error', 'warn']) {
  const say = console[kind].bind(console);
  console[kind] = (...a) => {
    __errors.push(kind + ': ' + a.map(String).join(' '));
    say(...a);
  };
}
window.__frames = [];
const raf = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (cb) =>
  raf((t) => {
    window.__t = t;
    cb(t);
    if (window.__measure && String(cb).startsWith('async function flush')) __frames.push({ t, kind: 'flush' });
  });`;

const READY = `(async () => {
  const t0 = Date.now();
  while (!window.catalogPage || !document.querySelector('tycho-viewer')?.state) {
    if (Date.now() - t0 > 30000) throw new Error('the page did not load: ' + __errors.join(' | ') + document.body.innerText.slice(0, 300));
    await new Promise((r) => setTimeout(r, 50));
  }
  window.frame = () => new Promise((r) => requestAnimationFrame(r));
  window.settle = async () => {
    await catalogPage.idle();
    for (let k = 0; k < 4; k++) await frame();
  };
  window.m = catalogPage.ui.manifolds;
  window.man = catalogPage.manifolds;
  window.busy = () => man.job !== null && !man.job.done;
  const prototype = tycho.ManifoldComputation.prototype;
  const step = prototype.step;
  prototype.step = function () {
    const [starts, integrations] = [this.starts, this.integrations];
    step.call(this);
    if (!window.__measure) return;
    if (starts === null && this.monodromy) __frames.push({ t: window.__t, kind: 'monodromy', arcs: this.integrations - integrations, done: this.starts !== null });
  };
  window.part = (selector) => m.shadowRoot.querySelector(selector);
  window.computed = async () => {
    const t0 = Date.now();
    while (busy()) {
      if (Date.now() - t0 > 60000) throw new Error('the manifolds were not computed');
      await frame();
    }
    await settle();
  };
  window.press = async (key, name) => {
    part('tycho-slider[data-key=' + key + ']').shadowRoot.querySelector('.thumb').dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, composed: true, cancelable: true }));
    await settle();
  };
  window.choose = async (source) => {
    const s = part('select');
    s.value = source;
    s.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  };
  window.member = async (at) => {
    const s = catalogPage.ui.member.shadowRoot.querySelector('tycho-slider');
    s.value = String(at);
    for (const type of ['input', 'change']) s.dispatchEvent(new Event(type, { bubbles: true }));
    await settle();
  };
  window.units = async (id) => {
    const unit = document.querySelector('#units input[value=' + id + ']');
    unit.checked = true;
    unit.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  };
  window.findArc = (set) => {
    const v = document.querySelector('tycho-viewer');
    const r = v.shadowRoot.querySelector('.panel .pbody').getBoundingClientRect();
    for (let k = 0; k < 4000; k++) {
      const x = r.left + 20 + ((k * 37) % 97) / 97 * (r.width - 40);
      const y = r.top + 20 + ((k * 61) % 89) / 89 * (r.height - 40);
      if (v.shadowRoot.elementFromPoint(x, y)?.closest('tycho-legend')) continue;
      const hit = v.trajectoryAt(x, y, [set], 3);
      if (hit !== null && hit.set === set) return [x, y];
    }
    return null;
  };
  window.hyperbolic = async (least = 50) => {
    const { slot, catalog } = catalogPage;
    const mu = catalog.system(slot.record.system).mass_ratio;
    for (let k = slot.members.length - 1; k >= 0; k--) {
      const { state, period } = slot.branch.member(slot.members[k]);
      const found = tycho.manifoldStarts([state, period, mu], { count: 4 });
      if (found.status === 'hyperbolic' && found.multiplier >= least) return member(k);
    }
    throw new Error('the branch does not have a hyperbolic member');
  };
  window.mobius = async () => {
    const { slot, catalog } = catalogPage;
    const mu = catalog.system(slot.record.system).mass_ratio;
    for (let k = 0; k < slot.members.length; k += Math.ceil(slot.members.length / 41)) {
      const { state, period } = slot.branch.member(slot.members[k]);
      if (tycho.manifoldStarts([state, period, mu], { count: 4 }).status === 'mobius') return member(k);
    }
    throw new Error('the branch does not have a Möbius member');
  };
  window.record = async (wish) => {
    for (const [key, value] of Object.entries(wish)) {
      const s = catalogPage.ui[key];
      s.value = value;
      s.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
    }
  };
  window.fits = () => {
    const values = [...part('tycho-readouts').shadowRoot.querySelectorAll('dd b')];
    const box = part('tycho-slider[data-key=duration]').shadowRoot.querySelector('input.box:not(.low)');
    const sections = document.querySelector('#sections');
    return [
      ...values.filter((b) => b.scrollWidth > b.clientWidth).map((b) => 'readout ' + b.textContent),
      ...(box.scrollWidth > box.clientWidth ? ['duration ' + box.value] : []),
      ...(sections.scrollWidth > sections.clientWidth ? ['#sections ' + sections.scrollWidth + ' > ' + sections.clientWidth] : []),
    ];
  };
  window.legend = () => {
    const lg = [...document.querySelector('tycho-viewer').shadowRoot.querySelectorAll('tycho-legend')].find((l) => l.shadowRoot.textContent.includes('Member'));
    if (lg.collapsed) lg.collapsed = false;
    return [...lg.shadowRoot.querySelectorAll('.row')].map((r) => {
      const b = r.getBoundingClientRect();
      return { row: r, label: r.querySelector('.lb').innerText.trim(), off: r.classList.contains('off'), box: [b.left, b.top, b.width, b.height] };
    });
  };
  window.entries = () => legend().map((r) => r.label + (r.off ? ' (off)' : ''));
  window.entry = async (label) => {
    legend().find((r) => r.label === label).row.click();
    await settle();
  };
  window.places = () => {
    const boxes = new Map();
    const walk = (root) => {
      for (const e of root.querySelectorAll('*')) {
        if (['TYCHO-LEGEND', 'STYLE', 'SCRIPT'].includes(e.tagName)) continue;
        const r = e.getBoundingClientRect();
        boxes.set(e, [r.left, r.top, r.width, r.height]);
        if (e.shadowRoot) walk(e.shadowRoot);
      }
    };
    walk(document.querySelector('tycho-viewer').shadowRoot);
    return { boxes, rows: new Map(legend().map((r) => [r.label, r.box])) };
  };
  window.moved = (before) => {
    const now = places();
    const far = (a, b) => a.some((x, i) => Math.abs(x - b[i]) > 0.5);
    const out = [];
    for (const [e, b] of before.boxes) if (now.boxes.has(e) && far(b, now.boxes.get(e))) out.push(e.tagName.toLowerCase() + '.' + e.className);
    for (const [label, b] of before.rows) if (now.rows.has(label) && far(b.slice(0, 2), now.rows.get(label))) out.push('the entry ' + label);
    return out;
  };
  window.audit = ${AUDIT};
  await settle();
})()`;

describe.skipIf(chromePath === null || !buildable)('the section Manifolds of the catalog tool of tycho.observer', () => {
  let chrome: Chrome;
  let server: Server;
  let origin: string;
  let observer: string;
  let scratch: string | null = null;

  beforeAll(async () => {
    observer = built;
    if (!fullObserver) {
      scratch = mkdtempSync(join(tmpdir(), 'tycho-observer-'));
      observer = join(scratch, 'observer');
      execFileSync('uv', ['run', 'python', 'observer/build.py', '--sample', '--out', observer], { cwd: root, stdio: 'pipe' });
    }
    server = createServer((req, res) => {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
      if (!path.startsWith(PREFIX)) return void res.writeHead(404).end();
      let file = join(observer, path.slice(PREFIX.length));
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
      if (!file.startsWith(observer) || !existsSync(file)) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: HOOKS });
  }, 180_000);

  afterAll(async () => {
    await chrome?.close();
    await new Promise((resolve) => server?.close(resolve));
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  const run = <T>(code: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${code} })()`);
  const errors = (): Promise<string[]> => chrome.evaluate<string[]>(`__errors.splice(0)`);

  async function open(size: (typeof SIZES)[number]): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: size.phone });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: size.phone, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
    await chrome.evaluate(READY);
  }

  async function click([x, y]: [number, number]): Promise<void> {
    await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    await run('await settle();');
  }

  const opened = `await hyperbolic(); part('.head').click(); await settle(); await computed();`;

  async function tap(size: (typeof SIZES)[number], at: [number, number]): Promise<void> {
    if (size.phone) {
      await chrome.touchTap(at[0], at[1]);
      await run('await settle();');
    } else await click(at);
  }

  async function drag(key: string, from: number, to: number, steps = 8): Promise<void> {
    const [left, right, y] = await run<[number, number, number]>(`
      part('tycho-slider[data-key=${key}]').scrollIntoView({ block: 'nearest' });
      await frame();
      const r = part('tycho-slider[data-key=${key}]').shadowRoot.querySelector('.rail').getBoundingClientRect();
      return [r.left, r.right, r.top + r.height / 2];`);
    const x = (f: number) => left + f * (right - left);
    await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x(from), y, button: 'left', buttons: 1, clickCount: 1 });
    for (let k = 1; k <= steps; k++)
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x(from + ((to - from) * k) / steps), y, button: 'left', buttons: 1 });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x(to), y, button: 'left', buttons: 0, clickCount: 1 });
    await run('await new Promise((r) => setTimeout(r, 50)); await settle();');
  }

  for (const size of SIZES)
    it(`moves only what is below the section when it is opened, and no part when the arcs are computed, a branch is toggled, N, δ, or the duration is changed, an arc is picked, or the units change, on ${size.name}`, async () => {
      await open(size);
      const opening = await run<string[]>(`
        await hyperbolic();
        const below = part('.head').getBoundingClientRect().bottom;
        const all = [];
        const walk = (root) => { for (const e of root.querySelectorAll('*')) { all.push(e); if (e.shadowRoot) walk(e.shadowRoot); } };
        walk(document.body);
        const before = new Map(all.map((e) => [e, e.getBoundingClientRect()]));
        part('.head').click();
        await settle();
        const out = [];
        for (const [e, r] of before) {
          if (!e.isConnected) continue;
          const n = e.getBoundingClientRect();
          const d = [n.left - r.left, n.top - r.top, n.width - r.width, n.height - r.height];
          if (!d.some((x) => Math.abs(x) > 0.5) || (r.width === 0 && r.height === 0) || r.top >= below - 0.5) continue;
          if (d.slice(0, 3).every((x) => Math.abs(x) <= 0.5)) continue;
          out.push(e.tagName + '.' + e.className + '#' + e.id + ' ' + d.map((x) => x.toFixed(1)).join(' '));
        }
        return out;`);
      expect(opening).toEqual([]);
      const found: string[] = [];
      const check = async (name: string, act: () => Promise<void>) => {
        await run(`await settle(); audit.snap();`);
        await act();
        const out = await run<{ element: string; dx: number; dy: number; dw: number; dh: number }[]>(`await settle(); return audit.diff();`);
        found.push(...out.map((o) => `${name}: ${o.element} moved by (${o.dx}, ${o.dy}) and resized by (${o.dw}, ${o.dh})`));
      };
      await check('the computation', () => run(`await press('count', 'ArrowRight'); await computed();`));
      const statuses = await run<string[]>(`
        const seen = new Set();
        await press('count', 'ArrowLeft');
        while (busy()) { seen.add(part('.status span').textContent); await frame(); }
        await computed();
        seen.add(part('.status span').textContent);
        return [...seen];`);
      expect(statuses.some((s) => /^Computing \d{3}\/096$/.test(s))).toBe(true);
      expect(statuses.at(-1)).toBe('');
      for (const b of ['Ws+', 'Ws-', 'Wu+', 'Wu-'])
        await check(`toggle ${b}`, () =>
          run(`part('.chip[data-branch="${b}"]').click(); await settle(); part('.chip[data-branch="${b}"]').click(); await settle();`),
        );
      await check('step δ', () => run(`await press('offset', 'ArrowLeft'); await computed();`));
      await check('step the duration', () => run(`await press('duration', 'ArrowRight');`));
      if (!size.phone) {
        const reveal = (key: string) => run(`part('tycho-slider[data-key=${key}]').scrollIntoView({ block: 'nearest' }); await settle();`);
        await reveal('count');
        await check('drag N', async () => {
          await drag('count', 0.3, 0.35);
          await run('await computed();');
        });
        await reveal('duration');
        await check('drag the duration', () => drag('duration', 0.2, 0.7));
      }
      const at = await run<[number, number] | null>(`return findArc('manifold-unstable');`);
      expect(at).not.toBeNull();
      await check('pick an arc', () => tap(size, at!));
      expect(await run<number | null>('return man.picked;')).not.toBeNull();
      for (const id of ['km', 'du']) await check(`the units ${id}`, () => run(`await units('${id}');`));
      expect(found).toEqual([]);
      expect(await errors()).toEqual([]);
    }, 240_000);

  it('shows and hides both branches of a kind from its legend entry, in sync with the chips, through undo and redo, and on the sheets of a Möbius member', async () => {
    await open(SIZES[0]);
    const seen = await run<Record<string, unknown>>(`
      await hyperbolic();
      part('.head').click();
      await settle();
      await computed();
      const chips = () => ['Ws+', 'Ws-', 'Wu+', 'Wu-'].map((b) => b + ' ' + part('.chip[data-branch="' + b + '"]').getAttribute('aria-pressed'));
      const sets = () => Object.keys(man.drawn?.packed.sets ?? {});
      const colors = Object.fromEntries(
        legend()
          .filter((r) => r.label.includes('manifold'))
          .map((r) => [r.label, [...r.row.querySelectorAll('canvas')].length]),
      );
      const out = { colors };
      await entry('stable manifold');
      out.off = [entries(), chips(), sets()];
      part('.chip[data-branch="Ws-"]').click();
      await settle();
      out.minus = [entries(), chips(), sets()];
      part('.chip[data-branch="Ws-"]').click();
      await settle();
      out.none = [entries(), chips()];
      await entry('stable manifold');
      out.on = [entries(), chips(), sets()];
      catalogPage.undo.history.undo();
      await settle();
      out.undone = [entries(), chips()];
      catalogPage.undo.history.redo();
      await settle();
      out.redone = [entries(), chips()];
      await mobius();
      await computed();
      await entry('unstable manifold');
      out.mobius = [m.kind, entries(), chips(), sets()];
      await entry('unstable manifold');
      out.back = [entries(), chips()];
      return out;`);
    const all = ['Ws+ true', 'Ws- true', 'Wu+ true', 'Wu- true'];
    const rest = ['Member', 'Family', 'Libration points'];
    expect(seen).toEqual({
      colors: { 'stable manifold': 1, 'unstable manifold': 1 },
      off: [['stable manifold (off)', 'unstable manifold', ...rest], ['Ws+ false', 'Ws- false', 'Wu+ true', 'Wu- true'], ['manifold-unstable']],
      minus: [
        ['stable manifold', 'unstable manifold', ...rest],
        ['Ws+ false', 'Ws- true', 'Wu+ true', 'Wu- true'],
        ['manifold-stable', 'manifold-unstable'],
      ],
      none: [
        ['stable manifold (off)', 'unstable manifold', ...rest],
        ['Ws+ false', 'Ws- false', 'Wu+ true', 'Wu- true'],
      ],
      on: [['stable manifold', 'unstable manifold', ...rest], all, ['manifold-stable', 'manifold-unstable']],
      undone: [
        ['stable manifold (off)', 'unstable manifold', ...rest],
        ['Ws+ false', 'Ws- false', 'Wu+ true', 'Wu- true'],
      ],
      redone: [['stable manifold', 'unstable manifold', ...rest], all],
      mobius: ['mobius', ['stable manifold', 'unstable manifold (off)', ...rest], ['Ws+ true', 'Ws- true', 'Wu+ false', 'Wu- false'], ['manifold-stable']],
      back: [['stable manifold', 'unstable manifold', ...rest], all],
    });
    expect(await errors()).toEqual([]);
  }, 120_000);

  it('cancels a computation when the member changes, and leaves only arcs of the new member, with each monodromy in frames without an arc or a flush of the scene', async () => {
    await open(SIZES[0]);
    const seen = await run<{
      kind: string;
      stale: number;
      done: number;
      total: number;
      faults: string[];
      parent: boolean;
      monodromies: { arcs: number; flushed: boolean; done: boolean }[];
    }>(`
      await hyperbolic();
      window.__measure = true;
      window.__frames = [];
      part('.head').click();
      const faults = new Set();
      const look = () => {
        const walk = (root) => {
          for (const m of (root.textContent ?? '').matchAll(/clock channel[^.]*/g)) faults.add(m[0]);
          for (const e of root.querySelectorAll('*')) if (e.shadowRoot) walk(e.shadowRoot);
        };
        walk(document.body);
      };
      while (man.job === null || man.job.next < 10) {
        look();
        await frame();
      }
      const { slot, catalog } = catalogPage;
      const position = slot.position;
      await member(position > 0 ? position - 1 : position + 1);
      while (busy()) {
        look();
        await frame();
      }
      await computed();
      window.__measure = false;
      const mu = catalog.system(slot.record.system).mass_ratio;
      const { state, period } = slot.branch.member(slot.member);
      const fresh = tycho.manifoldStarts([state, period, mu], { count: m.value.count, offset: m.value.offset }).starts;
      const stale = man.arcs.filter((a, i) => a.state.some((x, c) => x !== fresh[i].state[c])).length;
      return {
        kind: m.kind,
        stale,
        done: man.arcs.filter((a) => a.stop !== null).length,
        total: fresh.length,
        faults: [...faults],
        parent: man.parent === catalog.address(slot.record.key, slot.member),
        monodromies: __frames
          .filter((f) => f.kind === 'monodromy')
          .map((f) => ({ arcs: f.arcs, flushed: __frames.some((g) => g.kind === 'flush' && g.t === f.t), done: f.done })),
      };`);
    expect(seen).toMatchObject({ faults: [], kind: 'orbit', stale: 0, done: 96, total: 96, parent: true });
    expect(seen.monodromies.filter((f) => f.done)).toHaveLength(2);
    expect(seen.monodromies.filter((f) => f.arcs > 0 || f.flushed)).toEqual([]);
    expect(await errors()).toEqual([]);
  }, 120_000);

  it('disables L4 and L5 at a mass ratio below the Routh mass ratio, and shows their spirals with the ± toggles disabled above it', async () => {
    await open(SIZES[0]);
    const seen = await run<{ below: boolean[]; systems: number; above: boolean[]; kind: string; chips: boolean[]; arcs: string[] }>(`
      part('.head').click();
      await settle();
      const options = () => [...part('select').options].map((o) => o.disabled);
      const below = options();
      const systems = catalogPage.catalog.systems.filter((s) => s.mass_ratio > tycho.ROUTH_MASS_RATIO).length;
      catalogPage.catalog.system(catalogPage.slot.record.system).mass_ratio = 0.10878;
      await units('km');
      const above = options();
      await choose('L4');
      await computed();
      return {
        below,
        systems,
        above,
        kind: m.kind,
        chips: [...m.shadowRoot.querySelectorAll('.chip')].map((c) => c.disabled),
        arcs: [...new Set(man.arcs.map((a) => a.branch + ' ' + (a.stop === null ? 'pending' : 'done')))],
      };`);
    expect(seen.below).toEqual([false, false, false, false, true, true]);
    expect(seen.systems).toBe(0);
    expect(seen.above).toEqual([false, false, false, false, false, false]);
    expect(seen.kind).toBe('spiral');
    expect(seen.chips).toEqual([false, true, false, true]);
    expect(seen.arcs).toEqual(['Ws+ done', 'Wu+ done']);
    expect(await errors()).toEqual([]);
  }, 120_000);

  it('exports a picked stable arc as a trajectory forward in time from its far end, named after its parent, branch, and phase, and sends it to Single object', async () => {
    await open(SIZES[0]);
    await run(`${opened} for (const b of ['Wu+', 'Wu-']) part('.chip[data-branch="' + b + '"]').click(); await settle();`);
    const at = await run<[number, number] | null>(`return findArc('manifold-stable');`);
    expect(at).not.toBeNull();
    await click(at!);
    const seen = await run<{
      kind: string;
      branch: string;
      parent: boolean;
      phase: boolean;
      far: number;
      back: number;
      duration: number;
      single: boolean;
      refused: boolean;
    }>(`
      await catalogPage.sent;
      for (const end = performance.now() + 10000; m.targets.find((t) => t.id === 'object')?.disabled !== false && performance.now() < end; ) await frame();
      const o = m.object;
      const arc = man.arcs[man.picked];
      const n = arc.time.findLastIndex((t) => Math.abs(t) <= o.recipe.duration);
      const far = Math.max(...o.recipe.state.map((x, c) => Math.abs(x - arc.states[6 * n + c])));
      const p = tycho.propagate(o.recipe.state, o.recipe.mass_ratio, o.recipe.duration, { rtol: 1e-11, atol: 1e-11 });
      const end = p.states.slice(-6);
      const back = Math.max(...end.map((x, c) => Math.abs(x - arc.state[c])));
      const { slot, catalog } = catalogPage;
      const { send, navigate } = tycho.session;
      const moves = [];
      Object.assign(tycho.session, { send: async () => false, navigate: (to) => moves.push(to) });
      m.shadowRoot.querySelector('tycho-object-menu').dispatchEvent(new CustomEvent('tycho-object-send', { detail: { id: 'object', object: o, newTab: false }, bubbles: true, composed: true }));
      await frame();
      Object.assign(tycho.session, { send, navigate });
      const linked = moves.length === 1 && new URL(moves[0]).pathname.endsWith('/o/') && (await tycho.decodeLink(moves[0]))[0];
      return {
        refused: JSON.stringify(linked) === JSON.stringify(o),
        kind: o.kind,
        branch: o.source.branch,
        parent: o.source.parent === catalog.address(slot.record.key, slot.member),
        phase: o.source.phase === arc.phase && m.arc.phase === arc.phase,
        far,
        back,
        duration: o.recipe.duration,
        single: m.targets.find((t) => t.id === 'object')?.disabled === false,
      };`);
    expect(seen).toMatchObject({ kind: 'trajectory', parent: true, phase: true, far: 0, single: true, refused: true });
    expect(seen.branch).toMatch(/^Ws[+-]$/);
    expect(seen.duration).toBeGreaterThan(0);
    expect(seen.back).toBeLessThan(1e-4);
    await run(
      `setTimeout(() => m.shadowRoot.querySelector('tycho-object-menu').dispatchEvent(new CustomEvent('tycho-object-send', { detail: { id: 'object', object: m.object, newTab: false }, bubbles: true, composed: true })), 0);`,
    );
    let path = '';
    for (let t0 = Date.now(); !path.endsWith('/o/') && Date.now() - t0 < 10000; await new Promise((r) => setTimeout(r, 100)))
      path = await chrome.evaluate<string>('location.pathname').catch(() => '');
    expect(path).toBe(`${PREFIX}o/`);
  }, 120_000);

  it('keeps the open state, the source, the branches, N, δ, and the duration after a reload and an undo', async () => {
    await open(SIZES[0]);
    const value = await run<Record<string, unknown>>(`
      await hyperbolic();
      part('.head').click();
      await settle();
      await choose('L2');
      part('.chip[data-branch="Ws-"]').click();
      await settle();
      await press('offset', 'ArrowLeft');
      await press('duration', 'ArrowRight');
      await choose('member');
      await press('count', 'ArrowRight');
      window.name = 'kept';
      await new Promise((r) => setTimeout(r, 300));
      return m.value;`);
    await chrome.send('Page.reload', {});
    await chrome.evaluate(READY);
    const kept = await run<Record<string, unknown>[]>(`window.name = ''; return [m.value, catalogPage.view.manifolds];`);
    expect(kept[0]).toEqual(value);
    expect(kept[1]).toEqual(value);
    const undone = await run<number[]>(`
      await press('count', 'ArrowRight');
      const stepped = m.value.count;
      catalogPage.undo.history.undo();
      await settle();
      return [stepped, m.value.count, catalogPage.view.manifolds.count];`);
    expect(undone).toEqual([(value.count as number) + 1, value.count, value.count]);
    expect(await errors()).toEqual([]);
  }, 120_000);
});
