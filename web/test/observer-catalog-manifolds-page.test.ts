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
const THEMES = ['dark', 'light'] as const;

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
window.__longest = 0;
new PerformanceObserver((list) => {
  for (const e of list.getEntries()) if (window.__measure) window.__longest = Math.max(window.__longest, e.duration);
}).observe({ type: 'longtask', buffered: false });
window.__chunk = 0;
window.__frames = [];
const raf = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (cb) =>
  raf((t) => {
    window.__t = t;
    cb(t);
    if (window.__measure && String(cb).startsWith('async function flush')) __frames.push({ t, kind: 'flush' });
  });
window.__gap = 0;
let last = 0;
const tick = (t) => {
  if (window.__measure && last) window.__gap = Math.max(window.__gap, t - last);
  last = t;
  requestAnimationFrame(tick);
};
requestAnimationFrame(tick);`;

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
    const [starts, integrations, t0] = [this.starts, this.integrations, performance.now()];
    step.call(this);
    if (!window.__measure) return;
    window.__chunk = Math.max(window.__chunk, performance.now() - t0);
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
    for (let k = 0; k < slot.members.length; k++) {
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
      return { row: r, label: r.querySelector('.lb').textContent, off: r.classList.contains('off'), box: [b.left, b.top, b.width, b.height] };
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
  let theme: string = 'dark';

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
      const body =
        file === join(observer, 'catalog/index.html') ? readFileSync(file, 'utf8').replace('data-theme="dark"', `data-theme="${theme}"`) : readFileSync(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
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

  async function open(size: (typeof SIZES)[number], pinned: string): Promise<void> {
    theme = pinned;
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

  for (const size of SIZES) {
    for (const pinned of THEMES) {
      it(`moves only what is below the section when it is opened, and no part when the arcs are computed, a branch is toggled, N, δ, or the duration is changed, an arc is picked, or the units change, on ${size.name} in the ${pinned} theme`, async () => {
        await open(size, pinned);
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
    }
  }

  for (const size of SIZES)
    it(`draws no manifold before the section is first opened, keeps the arcs drawn after it is closed, shows the manifolds in the legend only while their arcs are drawn, and keeps the other entries and the parts of the viewer in place when they come and go, on ${size.name}`, async () => {
      await open(size, 'dark');
      const seen = await run<Record<string, string[]>>(`
        await hyperbolic();
        const out = { 'not yet opened': entries() };
        let before = places();
        part('.head').click();
        await settle();
        await computed();
        out.drawn = entries();
        out['moved when drawn'] = moved(before);
        before = places();
        await press('duration', 'Home');
        out['duration 0'] = entries();
        out['moved at duration 0'] = moved(before);
        await press('duration', 'ArrowRight');
        if (${!size.phone}) {
          before = places();
          part('.head').click();
          await settle();
          out.closed = entries();
          out['moved when closed'] = moved(before);
          part('.head').click();
          await settle();
          await computed();
        }
        return out;`);
      expect(seen).toEqual({
        'not yet opened': ['Member', 'Family', 'Libration points'],
        drawn: ['stable manifold', 'unstable manifold', 'Member', 'Family', 'Libration points'],
        'moved when drawn': [],
        'duration 0': ['Member', 'Family', 'Libration points'],
        'moved at duration 0': [],
        ...(size.phone
          ? {}
          : {
              closed: ['stable manifold', 'unstable manifold', 'Member', 'Family', 'Libration points'],
              'moved when closed': [],
            }),
      });
      const at = await run<[number, number] | null>(`return findArc('manifold-unstable');`);
      expect(at).not.toBeNull();
      await run('window.kept = places();');
      await tap(size, at!);
      const picked = await run<Record<string, string[]>>(`
        const out = { picked: entries(), 'moved when picked': moved(kept) };
        const before = places();
        part('.chip[data-branch="' + man.arcs[man.picked].branch + '"]').click();
        await settle();
        out.cleared = entries();
        out['moved when cleared'] = moved(before);
        return out;`);
      expect(picked.picked).toEqual(['selected manifold arc', 'stable manifold', 'unstable manifold', 'Member', 'Family', 'Libration points']);
      expect(picked['moved when picked']).toEqual([]);
      expect(picked.cleared).toEqual(['stable manifold', 'unstable manifold', 'Member', 'Family', 'Libration points']);
      expect(picked['moved when cleared']).toEqual([]);
      expect(await errors()).toEqual([]);
    }, 120_000);

  for (const size of SIZES)
    it(`leaves the manifolds and the selected manifold arc out of the legend while no panel on screen displays them, and keeps the other entries and the parts of the viewer in place, on ${size.name}`, async () => {
      await open(size, 'dark');
      await run(opened);
      const at = await run<[number, number] | null>(`legend(); await settle(); return findArc('manifold-unstable');`);
      expect(at).not.toBeNull();
      await tap(size, at!);
      const seen = await run<Record<string, string[]>>(`
        const v = document.querySelector('tycho-viewer');
        const show = async (panel) => {
          v.store.update((s) => ({ ...s, panels: { ...s.panels, p1: { ...s.panels.p1, panel } } }));
          await new Promise((r) => setTimeout(r, 1200));
          await settle();
        };
        const out = { rotating: entries() };
        let before = places();
        await show('inertial-secondary');
        out.inertial = entries();
        out['moved in the inertial panel'] = moved(before);
        await show('rotating');
        out.back = entries();
        out['moved back'] = moved(before);
        const other = man.arcs[man.picked].branch[1] === 's' ? 'unstable manifold' : 'stable manifold';
        await entry(other);
        out.hidden = [other];
        await show('inertial-primary');
        out['inertial with a hidden manifold'] = entries();
        out['errors before a panel is added'] = __errors.splice(0);
        v.shadowRoot.querySelector('.add').click();
        await settle();
        [...v.shadowRoot.querySelectorAll('.menu button')].find((b) => b.textContent.startsWith('rotating')).click();
        await settle();
        out['beside the rotating panel'] = entries();
        return out;`);
      const rest = ['Member', 'Family', 'Libration points'];
      const all = ['selected manifold arc', 'stable manifold', 'unstable manifold', ...rest];
      expect(seen).toEqual({
        rotating: all,
        inertial: rest,
        'moved in the inertial panel': [],
        back: all,
        'moved back': [],
        'inertial with a hidden manifold': rest,
        hidden: seen.hidden,
        'errors before a panel is added': [],
        'beside the rotating panel': all.map((label) => (label === seen.hidden![0] ? `${label} (off)` : label)),
      });
    }, 120_000);

  it('shows and hides both branches of a kind from its legend entry, in sync with the chips, through undo and redo, and on the sheets of a Möbius member', async () => {
    await open(SIZES[0], 'light');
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

  for (const size of SIZES)
    it(`lays out the readouts of the selected manifold arc in the readout grid, in ${size.phone ? 'one column' : 'two columns'}, whose cells keep their places when an arc is selected, cleared, or shown in other units, on ${size.name}`, async () => {
      await open(size, 'dark');
      await run(`${opened}
        window.cells = () =>
          [...part('tycho-readouts').shadowRoot.querySelectorAll('.rgrid > div')].map((c) => {
            const r = c.getBoundingClientRect();
            return [c.dataset.key, ...[r.left, r.top, r.width, r.height].map((x) => (Math.round(2 * x) / 2).toFixed(1))].join(' ');
          });
        window.blank = cells();`);
      const layout = await run<{ keys: string[]; columns: number }>(`
        const cells = [...part('tycho-readouts').shadowRoot.querySelectorAll('.rgrid > div')];
        return { keys: cells.map((c) => c.dataset.key), columns: new Set(cells.map((c) => Math.round(c.getBoundingClientRect().left))).size };`);
      expect(layout).toEqual({ keys: ['phase', 'stop', 'x', 'vx', 'y', 'vy', 'z', 'vz'], columns: size.phone ? 1 : 2 });
      const at = await run<[number, number] | null>(`return findArc('manifold-unstable');`);
      expect(at).not.toBeNull();
      await tap(size, at!);
      const seen = await run<Record<string, string[]>>(`
        const out = { picked: man.picked === null ? ['none'] : cells() };
        if (man.picked === null) return out;
        window.blank = cells();
        await units('km');
        const km = cells();
        out.km = km.map((c, i) => c === blank[i] ? 'kept' : c + ' from ' + blank[i]);
        part('.chip[data-branch="' + man.arcs[man.picked].branch + '"]').click();
        await settle();
        out.cleared = cells().map((c, i) => c === km[i] ? 'kept' : c + ' from ' + km[i]);
        out.values = [...part('tycho-readouts').shadowRoot.querySelectorAll('dd b')].filter((b) => b.scrollWidth > b.clientWidth).map((b) => b.textContent);
        return out;`);
      expect(seen.picked).not.toEqual(['none']);
      expect(seen.km).toEqual(Array(8).fill('kept'));
      expect(seen.cleared).toEqual(Array(8).fill('kept'));
      expect(seen.values).toEqual([]);
      expect(await errors()).toEqual([]);
    }, 120_000);

  it('trims the arcs when the duration changes, without integrating them again', async () => {
    await open(SIZES[0], 'dark');
    await run(opened);
    const before = await run<[number, number]>(`return [man.job.integrations, man.drawn.packed.arrays['manifold-stable/time'].length];`);
    expect(before[0]).toBe(96);
    await drag('duration', 0.33, 0.9, 12);
    await run(`await press('duration', 'End');`);
    const after = await run<[number, number, number]>(
      `return [man.job.integrations, man.drawn.packed.arrays['manifold-stable/time'].length, m.value.duration];`,
    );
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBeGreaterThan(before[1]);
    expect(after[2]).toBeCloseTo(6, 9);
    await drag('duration', 0.9, 0.1, 12);
    const trimmed = await run<[number, number]>(`return [man.job.integrations, man.drawn.packed.arrays['manifold-stable/time'].length];`);
    expect(trimmed[0]).toBe(before[0]);
    expect(trimmed[1]).toBeLessThan(before[1]);
    expect(await errors()).toEqual([]);
  }, 120_000);

  it('sets the longest duration from the growth of the arcs per period, clamps the duration to it, and gives a longer one back on an undo and after a reload', async () => {
    await open(SIZES[0], 'dark');
    const seen = await run<Record<string, number[]>>(`
      const now = () => [m.periods, m.value.duration, catalogPage.view.manifolds.duration].map((v) => Math.round(v * 1e6) / 1e6);
      part('.head').click();
      await settle();
      await choose('L3');
      await computed();
      await press('duration', 'End');
      await new Promise((r) => setTimeout(r, 1000));
      const out = { L3: now() };
      out.reach = [...man.arcs.map((a) => Math.round(Math.abs(a.time.at(-1)) / man.period))];
      await choose('L1');
      await computed();
      out.L1 = now();
      catalogPage.undo.history.undo();
      await computed();
      out.undone = now();
      catalogPage.undo.history.redo();
      await computed();
      catalogPage.undo.history.undo();
      await computed();
      await press('count', 'ArrowRight');
      await new Promise((r) => setTimeout(r, 300));
      return out;`);
    expect(seen).toEqual({ L3: [11, 11, 11], reach: [11, 11, 11, 11], L1: [6, 6, 6], undone: [11, 11, 11] });
    await run(`window.name = 'kept';`);
    await chrome.send('Page.reload', {});
    await chrome.evaluate(READY);
    expect(await run<number[]>(`window.name = ''; await computed(); return [m.periods, m.value.duration];`)).toEqual([11, expect.closeTo(11, 9)]);
    expect(await errors()).toEqual([]);
  }, 120_000);

  it('exports a picked arc with a duration within the one set, and draws no arc and clears the picked arc at a duration of 0', async () => {
    await open(SIZES[0], 'dark');
    await run(opened);
    const at = await run<[number, number] | null>(`return findArc('manifold-unstable');`);
    expect(at).not.toBeNull();
    await click(at!);
    const picked = await run<{ duration: number; limit: number }>(`return { duration: m.object.recipe.duration, limit: m.value.duration * man.period };`);
    expect(picked.duration).toBeGreaterThan(0);
    expect(picked.duration).toBeLessThanOrEqual(picked.limit);
    const zero = await run<{ duration: number; sets: string[]; picked: number | null; arc: unknown; object: unknown }>(`
      await press('duration', 'Home');
      return { duration: m.value.duration, sets: Object.keys(man.drawn?.packed.sets ?? {}), picked: man.picked, arc: m.arc, object: m.object };`);
    expect(zero).toEqual({ duration: 0, sets: [], picked: null, arc: null, object: null });
    expect(await errors()).toEqual([]);
  }, 120_000);

  it('tells in the status line how many arcs the integrator failed on', async () => {
    await open(SIZES[0], 'dark');
    const seen = await run<{ label: string; tip: string; shown: number }>(`
      await hyperbolic();
      part('.head').click();
      let starts = null;
      Object.defineProperty(man.job, 'starts', {
        get: () => starts,
        set: (found) => {
          starts = found.map((start, k) => (k % 16 === 5 ? { ...start, state: Float64Array.of(Infinity, 0, 0, 0, 0, 0) } : start));
        },
      });
      await computed();
      const tip = part('.status tycho-info');
      return { label: part('.status span').textContent, tip: tip.hidden ? '' : tip.getAttribute('text'), shown: man.arcs.filter((a) => a.stop !== null).length };`);
    expect(seen).toEqual({ label: 'Failed 006/096', tip: 'The step of the integrator became too small away from both bodies.', shown: 90 });
    expect(await errors()).toEqual([]);
  }, 120_000);

  it('cancels a computation when the member changes, and leaves only arcs of the new member, with each monodromy in frames without an arc or a flush of the scene, and without a step of the computation above 50 ms', async () => {
    await open(SIZES[0], 'dark');
    const seen = await run<{
      kind: string;
      stale: number;
      done: number;
      total: number;
      chunk: number;
      longest: number;
      gap: number;
      faults: string[];
      parent: boolean;
      monodromies: { arcs: number; flushed: boolean; done: boolean }[];
    }>(`
      await hyperbolic();
      window.__measure = true;
      window.__chunk = 0;
      window.__longest = 0;
      window.__gap = 0;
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
        chunk: __chunk,
        longest: __longest,
        gap: __gap,
        faults: [...faults],
        parent: man.parent === catalog.address(slot.record.key, slot.member),
        monodromies: __frames
          .filter((f) => f.kind === 'monodromy')
          .map((f) => ({ arcs: f.arcs, flushed: __frames.some((g) => g.kind === 'flush' && g.t === f.t), done: f.done })),
      };`);
    console.info(
      `longest step ${seen.chunk.toFixed(0)} ms, longest task ${seen.longest.toFixed(0)} ms, largest frame gap ${seen.gap.toFixed(0)} ms during the computation`,
    );
    expect(seen).toMatchObject({ faults: [], kind: 'orbit', stale: 0, done: 96, total: 96, parent: true });
    expect(seen.monodromies.filter((f) => f.done)).toHaveLength(2);
    expect(seen.monodromies.filter((f) => f.arcs > 0 || f.flushed)).toEqual([]);
    expect(seen.chunk).toBeGreaterThan(0);
    expect(seen.chunk).toBeLessThan(50);
    expect(await errors()).toEqual([]);
  }, 120_000);

  it.skipIf(!fullObserver)(
    'spreads the monodromy and the arcs of the first northern dragonfly of Jupiter-Europa over many frames, without a step above 25 ms, and shows Computing meanwhile',
    async () => {
      await open(SIZES[0], 'dark');
      const seen = await run<{ kind: string; frames: number; done: number; arcs: number; chunk: number; same: boolean; waiting: string[] }>(`
      await record({ system: 'jupiter-europa', family: 'dragonfly', branch: 'N' });
      await member(0);
      window.__measure = true;
      window.__chunk = 0;
      window.__frames = [];
      part('.head').click();
      const waiting = new Set();
      while (man.job?.starts === null) {
        waiting.add(part('.status span').textContent);
        await frame();
      }
      await computed();
      window.__measure = false;
      const { slot, catalog } = catalogPage;
      const { state, period } = slot.branch.member(slot.member);
      const fresh = tycho.manifoldStarts([state, period, catalog.system(slot.record.system).mass_ratio], { count: m.value.count, offset: m.value.offset }).starts;
      const monodromies = __frames.filter((f) => f.kind === 'monodromy');
      return {
        kind: m.kind,
        frames: monodromies.length,
        done: monodromies.filter((f) => f.done).length,
        arcs: monodromies.reduce((n, f) => n + f.arcs, 0),
        chunk: __chunk,
        same: man.arcs.length === fresh.length && man.arcs.every((a, i) => a.state.every((x, c) => x === fresh[i].state[c])),
        waiting: [...waiting],
      };`);
      console.info(`monodromy over ${seen.frames} frames, longest step ${seen.chunk.toFixed(0)} ms`);
      expect(seen).toMatchObject({ kind: 'orbit', done: 1, arcs: 0, same: true, waiting: ['Computing'] });
      expect(seen.frames).toBeGreaterThan(10);
      expect(seen.chunk).toBeLessThan(25);
      expect(await errors()).toEqual([]);
    },
    180_000,
  );

  it('keeps the member strip, the parameter panel, and the local stability working while the manifolds are shown', async () => {
    await open(SIZES[0], 'dark');
    const seen = await run<{ before: string; after: string; local: boolean; chart: number }>(`
      await hyperbolic();
      part('.head').click();
      await computed();
      const before = man.key;
      const c = document.querySelector('[name=color]');
      c.value = 'local';
      c.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
      catalogPage.ui.member.shadowRoot.querySelector('[name=previous]').click();
      await settle();
      await computed();
      return { before, after: man.key, local: catalogPage.view.colormapVariable === 'local', chart: catalogPage.ui.panel.canvas.width };`);
    expect(seen.after).not.toBe(seen.before);
    expect(seen.local).toBe(true);
    expect(seen.chart).toBeGreaterThan(0);
    expect(await run<string[]>(`return Object.keys(man.drawn.packed.sets);`)).toEqual(['manifold-stable', 'manifold-unstable']);
    expect(await errors()).toEqual([]);
  }, 120_000);

  for (const pinned of THEMES)
    it(`displays the sliders of the section in the blue of interaction, as the filters, in the ${pinned} theme`, async () => {
      await open(SIZES[0], pinned);
      const seen = await run<{ filter: string; sliders: string[]; interaction: string }>(`
        ${opened}
        const thumb = (s) => getComputedStyle(s.shadowRoot.querySelector('.thumb')).borderColor;
        const probe = document.createElement('i');
        probe.style.color = 'var(--interaction)';
        document.body.append(probe);
        const interaction = getComputedStyle(probe).color;
        probe.remove();
        return { filter: thumb(document.querySelector('#filters tycho-slider')), sliders: [...m.shadowRoot.querySelectorAll('tycho-slider')].map(thumb), interaction };`);
      expect(seen.sliders).toHaveLength(3);
      expect(seen.sliders).toEqual(seen.sliders.map(() => seen.interaction));
      expect(seen.filter).toBe(seen.interaction);
    }, 120_000);

  for (const [name, wish] of [
    ['a planar family', `{ family: 'resonant', branch: '11' }`],
    ['a family in 3d', `{ family: 'halo', libr: '1', branch: 'N' }`],
  ] as const)
    it(`keeps the labels, the colorbar, the legend, and the camera in every frame while the members of ${name} are dragged in the local stability with the manifolds open`, async () => {
      await open(SIZES[0], 'dark');
      const seen = await run<{
        frames: { labels: string; bars: number; legend: number; pose: number[] }[];
        first: number[];
        last: number[];
        reloads: number;
        steps: number;
      }>(`
        await record(${wish});
        const c = document.querySelector('[name=color]');
        c.value = 'local';
        c.dispatchEvent(new Event('change', { bubbles: true }));
        await settle();
        part('.head').click();
        await settle();
        await computed();
        const v = document.querySelector('tycho-viewer');
        const pose = () => {
          const cam = v.renderer.panels.get('p1').camera;
          return [...cam.position.toArray(), ...cam.quaternion.toArray(), cam.zoom];
        };
        const look = () => {
          const panel = v.shadowRoot.querySelector('.panel[data-id="p1"]');
          return {
            labels: panel?.querySelector('.labels')?.textContent ?? '',
            bars: panel?.querySelectorAll('.cbar').length ?? 0,
            legend: v.shadowRoot.querySelectorAll('tycho-legend').length,
            pose: pose(),
          };
        };
        const first = pose();
        const frames = [];
        let on = true;
        const watch = () => {
          frames.push(look());
          if (on) requestAnimationFrame(watch);
        };
        watch();
        let reloads = 0;
        const load = v.loadArrays.bind(v);
        v.loadArrays = (...a) => (reloads++, load(...a));
        const s = catalogPage.ui.member.shadowRoot.querySelector('tycho-slider');
        const start = Number(s.value);
        const steps = 12;
        for (let k = 1; k <= steps; k++) {
          s.value = String(Math.max(0, start - k));
          s.dispatchEvent(new Event('input', { bubbles: true }));
          await frame();
          await frame();
        }
        s.dispatchEvent(new Event('change', { bubbles: true }));
        await settle();
        await computed();
        on = false;
        v.loadArrays = load;
        return { frames, first, last: pose(), reloads, steps };`);
      expect(seen.frames.length).toBeGreaterThan(2 * seen.steps);
      for (const [k, f] of seen.frames.entries()) {
        expect(f.labels, `the labels in frame ${k}`).toMatch(/L1.*L2/);
        expect(f.bars, `the colorbar in frame ${k}`).toBe(1);
        expect(f.legend, `the legend in frame ${k}`).toBe(1);
        f.pose.forEach((x, j) => expect(x, `the camera in frame ${k}`).toBeCloseTo(seen.first[j]!, 9));
      }
      seen.last.forEach((x, j) => expect(x).toBeCloseTo(seen.first[j]!, 9));
      expect(seen.reloads, 'at most one reload of the scene per step').toBeLessThanOrEqual(seen.steps + 1);
      expect(await errors()).toEqual([]);
    }, 120_000);

  it('disables L4 and L5 at a mass ratio below the Routh mass ratio, and shows their spirals with the ± toggles disabled above it', async () => {
    await open(SIZES[0], 'dark');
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
    await open(SIZES[0], 'dark');
    await run(`${opened} for (const b of ['Wu+', 'Wu-']) part('.chip[data-branch="' + b + '"]').click(); await settle();`);
    const at = await run<[number, number] | null>(`return findArc('manifold-stable');`);
    expect(at).not.toBeNull();
    await click(at!);
    const seen = await run<{ kind: string; branch: string; parent: boolean; phase: boolean; far: number; back: number; duration: number; single: boolean }>(`
      await catalogPage.sent;
      await new Promise((r) => setTimeout(r, 200));
      const o = m.object;
      const arc = man.arcs[man.picked];
      const n = arc.time.findLastIndex((t) => Math.abs(t) <= o.recipe.duration);
      const far = Math.max(...o.recipe.state.map((x, c) => Math.abs(x - arc.states[6 * n + c])));
      const p = tycho.propagate(o.recipe.state, o.recipe.mass_ratio, o.recipe.duration, { rtol: 1e-11, atol: 1e-11 });
      const end = p.states.slice(-6);
      const back = Math.max(...end.map((x, c) => Math.abs(x - arc.state[c])));
      const { slot, catalog } = catalogPage;
      return {
        kind: o.kind,
        branch: o.source.branch,
        parent: o.source.parent === catalog.address(slot.record.key, slot.member),
        phase: o.source.phase === arc.phase && m.arc.phase === arc.phase,
        far,
        back,
        duration: o.recipe.duration,
        single: m.targets.find((t) => t.id === 'object')?.disabled === false,
      };`);
    expect(seen).toMatchObject({ kind: 'trajectory', parent: true, phase: true, far: 0, single: true });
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

  it('hides both halves of each sheet of a Möbius member when its toggles are turned off, and shows the disabled minus chips with their sign, pressed only while their sheet is shown', async () => {
    await open(SIZES[0], 'dark');
    const seen = await run<{ kind: string; on: string[]; off: string[]; chips: string[][] }>(`
      await mobius();
      part('.head').click();
      await settle();
      await computed();
      const chips = () =>
        [...m.shadowRoot.querySelectorAll('.chip')].map((c) => [c.textContent.replace(/\\s/g, ''), c.getAttribute('aria-label'), c.getAttribute('aria-pressed'), String(c.disabled)].join(' | '));
      const before = chips();
      const on = Object.keys(man.drawn?.packed.sets ?? {});
      for (const b of ['Ws+', 'Wu+']) part('.chip[data-branch="' + b + '"]').click();
      await settle();
      return { kind: m.kind, on, off: Object.keys(man.drawn?.packed.sets ?? {}), chips: [before, chips()] };`);
    expect(seen).toEqual({
      kind: 'mobius',
      on: ['manifold-stable', 'manifold-unstable'],
      off: [],
      chips: [
        [
          'Ws | Stable manifold | true | false',
          'Ws− | Stable manifold, minus side | true | true',
          'Wu | Unstable manifold | true | false',
          'Wu− | Unstable manifold, minus side | true | true',
        ],
        [
          'Ws | Stable manifold | false | false',
          'Ws− | Stable manifold, minus side | false | true',
          'Wu | Unstable manifold | false | false',
          'Wu− | Unstable manifold, minus side | false | true',
        ],
      ],
    });
    expect(await errors()).toEqual([]);
  }, 120_000);

  it('does not pick an arc behind the table, its column chips, or the panel header', async () => {
    await open(SIZES[0], 'dark');
    await run(`${opened} document.querySelector('tycho-viewer').showTable(true); await settle();`);
    const spots = await run<[number, number, string][]>(`
      const v = document.querySelector('tycho-viewer');
      const table = catalogPage.ui.table;
      table.shadowRoot.querySelector('.cols').click();
      await settle();
      const parts = [...table.shadowRoot.querySelectorAll('.cols, .chip'), table, v.shadowRoot.querySelector('.pheader')];
      const out = [];
      for (const e of parts) {
        const r = e.getBoundingClientRect();
        let found = null;
        for (let i = 1; i < 12 && found === null; i++)
          for (let j = 1; j < 6 && found === null; j++) {
            const x = r.left + (i / 12) * r.width;
            const y = r.top + (j / 6) * r.height;
            const top = v.shadowRoot.elementFromPoint(x, y);
            if (top?.tagName !== 'CANVAS' && v.trajectoryAt(x, y, ['manifold-stable', 'manifold-unstable']) !== null) found = [x, y, e.className || e.tagName];
          }
        if (found !== null) out.push(found);
      }
      return out;`);
    expect(spots.length).toBeGreaterThan(0);
    for (const [x, y, name] of spots) {
      await click([x, y]);
      expect(await run<number | null>('return man.picked;'), name).toBeNull();
    }
    expect(await errors()).toEqual([]);
  }, 120_000);

  it('clears the picked arc when its branch is hidden', async () => {
    await open(SIZES[0], 'dark');
    await run(opened);
    const at = await run<[number, number] | null>(`return findArc('manifold-unstable');`);
    expect(at).not.toBeNull();
    await click(at!);
    const seen = await run<{ picked: boolean; after: (number | null)[] }>(`
      const picked = man.picked !== null && m.arc !== null && m.object !== null;
      const branch = man.arcs[man.picked].branch;
      part('.chip[data-branch="' + branch + '"]').click();
      await settle();
      return { picked, after: [man.picked, m.arc, m.object] };`);
    expect(seen).toEqual({ picked: true, after: [null, null, null] });
    expect(await errors()).toEqual([]);
  }, 120_000);

  it('trims the picked arc on an undo of the duration, and clears it on an undo that hides its branch', async () => {
    await open(SIZES[0], 'dark');
    await run(`${opened}
      for (const b of ['Ws+', 'Ws-', 'Wu+', 'Wu-', 'Wu-']) { part('.chip[data-branch="' + b + '"]').click(); await settle(); }`);
    const at = await run<[number, number] | null>(`return findArc('manifold-unstable');`);
    expect(at).not.toBeNull();
    await click(at!);
    const seen = await run<{ branch: string; longer: boolean; undone: boolean; hidden: (number | null)[] }>(`
      const branch = man.arcs[man.picked].branch;
      const first = m.object.recipe.duration;
      await press('duration', 'ArrowRight');
      const longer = m.object.recipe.duration > first;
      catalogPage.undo.history.undo();
      await settle();
      const undone = m.object?.recipe.duration === first;
      catalogPage.undo.history.undo();
      await settle();
      return { branch, longer, undone, hidden: [man.picked, m.arc, m.object] };`);
    expect(seen).toEqual({ branch: 'Wu-', longer: true, undone: true, hidden: [null, null, null] });
    expect(await errors()).toEqual([]);
  }, 120_000);

  for (const size of SIZES)
    it.skipIf(!fullObserver)(
      `fits every value of the picked arc and the duration in km and days on Sun-Mars and Sun-Earth, on ${size.name}`,
      async () => {
        await open(size, 'dark');
        const found = await run<string[]>(`
        await units('km');
        part('.head').click();
        await settle();
        const out = [];
        const look = (name) => out.push(...fits().map((f) => name + ': ' + f));
        for (const system of ['sun-mars', 'sun-earth']) {
          await record({ system });
          for (const wish of system === 'sun-mars' ? [{ family: 'resonant', branch: '13' }, { family: 'longp', libr: '4' }] : [{}]) {
            await record(wish);
            await choose('member');
            await computed();
            m.value = { ...m.value, duration: 6 };
            await settle();
            look(catalogPage.slot.record.key + ' at 6T');
          }
          await choose('L1');
          await computed();
          const at = findArc('manifold-unstable');
          if (at === null) throw new Error('no arc of L1 on ' + system);
          man.down = at;
          document.querySelector('tycho-viewer').shadowRoot.querySelector('.panel .pbody').dispatchEvent(new MouseEvent('click', { clientX: at[0], clientY: at[1], bubbles: true, composed: true }));
          await settle();
          if (m.arc === null) throw new Error('no arc was picked on ' + system);
          look(system + ' with an arc of L1');
        }
        return out;`);
        expect(found).toEqual([]);
        expect(await errors()).toEqual([]);
      },
      240_000,
    );

  for (const size of SIZES)
    it(`fits a start at the escape radius moving at the escape speed of the surface of the primary, in every system and both units, on ${size.name}`, async () => {
      await open(size, 'dark');
      const found = await run<string[]>(`
        part('.head').click();
        await settle();
        const out = [];
        for (const id of ['du', 'km']) {
          await units(id);
          for (const s of catalogPage.catalog.systems) {
            await record({ system: s.id });
            const v = Math.sqrt((2 * (1 - s.mass_ratio) * s.lunit) / s.radius_primary);
            const r = tycho.MANIFOLD_ESCAPE;
            m.arc = { phase: 0, state: Float64Array.of(-r, r, -r, -v, v, -v), stop: 'time' };
            await settle();
            out.push(...fits().map((f) => id + ' ' + s.id + ': ' + f));
          }
        }
        return out;`);
      expect(found).toEqual([]);
      expect(await errors()).toEqual([]);
    }, 240_000);

  it.skipIf(!fullObserver)(
    'moves no part of the section when the system changes from Earth-Moon to Sun-Mars in km',
    async () => {
      await open(SIZES[0], 'dark');
      const moved = await run<string[]>(`
      await units('km');
      part('.head').click();
      await settle();
      await computed();
      const all = [];
      const walk = (root) => { for (const e of root.querySelectorAll('*')) { all.push(e); if (e.shadowRoot) walk(e.shadowRoot); } };
      walk(m.shadowRoot);
      const own = (e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join('') + '|' + e.hidden + '|' + e.getAttribute('style');
      const before = new Map(all.map((e) => [e, [e.getBoundingClientRect(), own(e)]]));
      await record({ system: 'sun-mars' });
      await computed();
      const out = [];
      for (const [e, [r, text]] of before) {
        if (!e.isConnected || own(e) !== text) continue;
        const n = e.getBoundingClientRect();
        const d = [n.left - r.left, n.top - r.top, n.width - r.width, n.height - r.height];
        if (d.some((x) => Math.abs(x) > 0.5)) out.push(e.tagName + '.' + e.className + ' ' + d.map((x) => x.toFixed(1)).join(' '));
      }
      return [catalogPage.slot.record.system, ...out];`);
      expect(moved).toEqual(['sun-mars']);
      expect(await errors()).toEqual([]);
    },
    120_000,
  );

  it('shows the status in the visible box of the sections right after the section is opened, and keeps the values of Selected manifold arc 14 px clear of the right edge of the scrolling sections, on a desktop', async () => {
    await open(SIZES[0], 'dark');
    const seen = await run<{ text: string; inside: boolean; scrolls: boolean; clear: number }>(`
      part('.head').click();
      await settle();
      const sections = document.querySelector('#sections');
      const s = part('.status span').getBoundingClientRect();
      const r = sections.getBoundingClientRect();
      const values = [...part('tycho-readouts').shadowRoot.querySelectorAll('dd b')].map((b) => b.getBoundingClientRect().right);
      return {
        text: part('.status span').textContent,
        inside: s.width > 0 && s.top >= r.top && s.bottom <= r.bottom && s.left >= r.left && s.right <= r.right,
        scrolls: sections.scrollHeight > sections.clientHeight,
        clear: Math.min(...values.map((right) => r.right - right)),
      };`);
    expect(seen.text).not.toBe('');
    expect(seen.inside).toBe(true);
    expect(seen.scrolls).toBe(true);
    expect(seen.clear).toBeGreaterThanOrEqual(14);
    expect(await errors()).toEqual([]);
  }, 120_000);

  it('keeps the open state, the source, the branches, N, δ, and the duration after a reload and an undo', async () => {
    await open(SIZES[0], 'dark');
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
