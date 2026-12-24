import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
const buildable = existsSync(join(root, 'src/pytycho/_static/tycho.js')) && spawnSync('uv', ['--version']).status === 0;

const HOOKS = `
sessionStorage.clear();
window.__errors = [];
addEventListener('error', (e) => __errors.push(String(e.message)));
addEventListener('unhandledrejection', (e) => __errors.push(String(e.reason?.message ?? e.reason)));
for (const kind of ['error', 'warn']) {
  const say = console[kind];
  console[kind] = (...a) => {
    __errors.push(kind + ': ' + a.map(String).join(' '));
    say.apply(console, a);
  };
}
window.__files = [];
const make = URL.createObjectURL;
URL.createObjectURL = (blob) => {
  __files.push({ blob, name: '' });
  return make.call(URL, blob);
};
const click = HTMLAnchorElement.prototype.click;
HTMLAnchorElement.prototype.click = function () {
  if (this.download) __files.at(-1).name = this.download;
  else click.call(this);
};`;

const READY = `(async () => {
  const t0 = Date.now();
  while (!window.catalogPage || !document.querySelector('tycho-viewer')?.state) {
    if (Date.now() - t0 > 30000) throw new Error('the page did not load: ' + __errors.join(' | ') + document.body.innerText.slice(0, 300));
    await new Promise((r) => setTimeout(r, 50));
  }
  const v = document.querySelector('tycho-viewer');
  window.__calls = [];
  for (const name of ['loadArrays', 'updateArrays']) {
    const call = v[name].bind(v);
    v[name] = (...a) => {
      __calls.push({ name, arrays: a[name === 'loadArrays' ? 1 : 0] });
      return call(...a);
    };
  }
  window.settle = async () => {
    await catalogPage.idle();
    for (let k = 0; k < 4; k++) await new Promise((r) => requestAnimationFrame(r));
  };
  window.set = async (control, value) => {
    if (control.tagName === 'TYCHO-MEMBER-STRIP') control = control.shadowRoot.querySelector('tycho-slider');
    control.value = String(value);
    for (const type of control.tagName === 'SELECT' ? ['change'] : control.type === 'range' ? ['input'] : ['input', 'change']) {
      control.dispatchEvent(new Event(type, { bubbles: true }));
    }
    await settle();
  };
  window.bound = async (parameter, side, value) => {
    const s = document.querySelector('tycho-slider[name=' + parameter + ']');
    const b = s.shadowRoot.querySelector(side ? '.box:not(.low)' : '.box.low');
    b.focus();
    b.value = String(value === '' ? (side ? s.max : s.min) : value);
    b.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle();
  };
  window.control = (name) => document.querySelector('#first [name=' + name + ']');
  window.toggleHollow = () => {
    for (const id of ['tripling', 'quadrupling']) catalogPage.ui.panel.legend.shadowRoot.querySelector('button.row[data-id=' + id + ']').click();
  };
  window.openTable = async () => {
    const toggle = document.querySelector('tycho-viewer').toolStrip.button('table');
    if (toggle.getAttribute('aria-pressed') !== 'true') toggle.click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
  };
  window.places = () =>
    [...document.querySelectorAll('#first *')]
      .filter((e) => !e.closest('dd, option, .count, #settings, .marks, .fill, .bins i') && e.tagName !== 'TYCHO-VIEWER')
      .concat([...catalogPage.ui.readouts.shadowRoot.querySelectorAll('div, dd')])
      .map((e) => {
        const r = e.getBoundingClientRect();
        return e.tagName + ' ' + (e.id || e.getAttribute('name') || e.className) + ': ' + [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(' ');
      });
  window.moved = (before) => places().filter((place, k) => place !== before[k]);
  await settle();
})()`;

interface Menus {
  family: string;
  libr: string | null;
  points: string[] | null;
  branches: string[] | null;
  wrong: string[];
}

function lines(tips: string[]): string[] {
  return tips
    .flatMap((tip) => tip.split('\n'))
    .flatMap((line) => {
      const repeat = /^(\d+) × (.*)$/.exec(line);
      return repeat ? Array<string>(Number(repeat[1])).fill(repeat[2]!) : [line];
    });
}

const WITH_EVERY_MEMBER_DRAWN = `
import hashlib, importlib.util, json, sys
from pathlib import Path

def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

out = Path(sys.argv[1])
observer = load("observer_build", Path("observer/build.py"))
folder = out / "catalog"
listed = json.loads((folder / "releases.json").read_text())
release = listed["releases"][-1]
manifest = json.loads((folder / release["release"] / "manifest.json").read_text())
for branch in manifest["branches"]:
    branch["drawn"] = {"blob": branch["blob"], "count": branch["count"]}
text = json.dumps(manifest).encode()
(folder / release["release"] / "manifest.json").write_bytes(text)
release["manifest"] = hashlib.sha256(text).hexdigest()
(folder / "releases.json").write_text(json.dumps(listed))
observer.save_as_html(out, "catalog", "periodic-orbit-catalog.html", observer.catalog_data(folder, families=True))
`;

const DEVICES = [
  { name: 'a desktop', width: 1440, height: 900, phone: false },
  { name: 'a phone', width: 390, height: 844, phone: true },
];

describe.skipIf(chromePath === null || !buildable)('the page of the periodic orbit catalog', { timeout: 60_000 }, () => {
  let chrome: Chrome;
  let dir: string;
  let page: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-catalog-'));
    execFileSync('uv', ['run', 'python', 'observer/build.py', '--sample', '--out', dir], { cwd: root, stdio: 'pipe' });
    execFileSync('uv', ['run', 'python', '-c', WITH_EVERY_MEMBER_DRAWN, dir], { cwd: root, stdio: 'pipe' });
    page = `file://${join(dir, 'catalog', 'periodic-orbit-catalog.html')}`;
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: HOOKS });
  }, 180_000);

  afterAll(async () => {
    await chrome?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function open(width: number, height: number, phone: boolean): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: phone ? 3 : 1, mobile: phone });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: page });
    await chrome.evaluate(READY);
  }
  const run = <T>(code: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${code} })()`);
  const errors = (): Promise<string[]> => chrome.evaluate<string[]>(`[...__errors.splice(0), document.querySelector('#status').textContent].filter(Boolean)`);

  async function press(x: number, y: number, phone: boolean): Promise<void> {
    if (phone) {
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    }
    await run('await settle();');
  }

  it.each([
    [1440, 900, false],
    [390, 844, true],
    [320, 700, true],
    [844, 390, true],
  ])(
    'at %i by %i px shows the whole name of each picked parameter in the menus of the chart, and moves no other part when another is picked',
    async (width, height, phone) => {
      await open(width, height, phone);
      const seen = await run<{ cut: string[]; moved: string[]; outside: string[]; wide: number }>(`
      const parts = () =>
        [...document.querySelectorAll('#chart header *, #chart .chart-box')]
          .filter((e) => e.tagName !== 'SELECT' && !e.closest('select, .mode svg'))
          .map((e) => { const r = e.getBoundingClientRect(); return e.tagName + ' ' + [r.left, r.top, r.width, r.height].map(Math.round).join(' '); });
      const before = parts();
      const cut = [];
      const moved = [];
      for (const key of ['x', 'y']) {
        const menu = control('chart-' + key);
        for (const option of [...menu.options]) {
          await set(menu, option.value);
          const alone = menu.cloneNode(false);
          alone.removeAttribute('id');
          alone.removeAttribute('name');
          alone.style.cssText = 'position: absolute; visibility: hidden; width: auto; min-width: 0';
          alone.append(new Option(option.textContent));
          menu.parentElement.append(alone);
          if (menu.getBoundingClientRect().width + 0.5 < alone.getBoundingClientRect().width) cut.push(key + ' ' + option.textContent);
          alone.remove();
          if (parts().some((p, k) => p !== before[k])) moved.push(key + ' ' + option.textContent);
        }
      }
      const header = document.querySelector('#chart header');
      const edge = header.getBoundingClientRect().right;
      const outside = [...header.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > edge + 0.5).map((e) => e.tagName);
      return { cut, moved, outside, wide: document.documentElement.scrollWidth - innerWidth };`);
      expect(await errors()).toEqual([]);
      expect(seen).toEqual({ cut: [], moved: [], outside: [], wide: 0 });
    },
  );

  it('hides the controls that a phone does not have when its width crosses the width of a phone', async () => {
    await open(1440, 900, false);
    interface Viewer {
      panels: string[];
      minimal: boolean;
      colored: boolean;
      colorbars: number;
      capsules: (string | null)[];
    }
    const resize = async (width: number, height: number): Promise<Viewer> => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      return run(`
        await new Promise((r) => setTimeout(r, 200));
        while (!document.querySelector('tycho-viewer').state) await new Promise((r) => setTimeout(r, 50));
        await settle();
        const v = document.querySelector('tycho-viewer');
        return {
          panels: Object.values(v.state.panels).map((p) => p.panel),
          minimal: v.hasAttribute('minimal'),
          colored: v.scene.panels.rotating.layers[0].color.parameter === 'value',
          colorbars: [...v.shadowRoot.querySelectorAll('.cbars')].filter((e) => e.getClientRects().length > 0).length,
          capsules: [...v.shadowRoot.querySelectorAll('.cap')].filter((e) => e.getClientRects().length > 0).map((e) => e.getAttribute('aria-label')),
        };`);
    };
    const wide = { panels: ['rotating'], minimal: false, colored: true, colorbars: 1, capsules: ['View'] };
    expect(await resize(1440, 900)).toEqual(wide);
    expect(await resize(390, 844)).toEqual({ ...wide, minimal: true, capsules: [] });
    expect(await resize(844, 390)).toEqual(wide);
    expect(await errors()).toEqual([]);
  });

  it('keeps the chosen inertial panel, a panel added beside it, the clock, and the table when a phone is rotated, and puts every part back in its place when it is rotated back', async () => {
    await open(390, 844, true);
    interface Kept {
      same: boolean;
      panels: string[];
      time: number;
      table: boolean;
      minimal: boolean;
    }
    const kept = (): Promise<Kept> =>
      run(`
        const v = document.querySelector('tycho-viewer');
        return {
          same: v === window.first,
          panels: Object.values(v.state.panels).map((p) => p.panel),
          time: Math.round(v.time * 100) / 100,
          table: v.toolStrip.button('table').getAttribute('aria-pressed') === 'true',
          minimal: v.shadowRoot.querySelector('.root').classList.contains('minimal'),
        };`);
    const rotate = async (width: number, height: number): Promise<Kept> => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 3, mobile: true });
      await run(`
        await new Promise((r) => setTimeout(r, 200));
        while (!document.querySelector('tycho-viewer').state) await new Promise((r) => setTimeout(r, 50));
        await settle();`);
      return kept();
    };
    const parts = () =>
      run<string[]>(`
        scrollTo(0, 0);
        const v = document.querySelector('tycho-viewer');
        return [...places(), ...[...v.shadowRoot.querySelectorAll('.panel, .pheader, tycho-legend, footer')].map((e) => {
          const r = e.getBoundingClientRect();
          return e.className + ' ' + [r.left, r.top, r.width, r.height].map(Math.round).join(' ');
        })];`);
    await run(`
      const v = (window.first = document.querySelector('tycho-viewer'));
      v.shadowRoot.querySelector('.add').click();
      await settle();
      [...v.shadowRoot.querySelectorAll('.menu button')].find((b) => b.textContent.startsWith('inertial, Moon')).click();
      await settle();
      v.store.update((s) => ({ ...s, panels: { ...s.panels, p1: { ...s.panels.p1, panel: 'inertial-primary' } } }));
      v.seek(2);
      await openTable();`);
    const before = await kept();
    expect(before.panels).toEqual(['inertial-primary', 'inertial-secondary']);
    expect(before).toMatchObject({ same: true, minimal: true, table: true, time: 2 });
    const placed = await parts();
    expect(await rotate(844, 390)).toEqual(before);
    const buttons = `return [...document.querySelector('tycho-viewer').shadowRoot.querySelectorAll('footer *')].map((e) => {
      const r = e.getBoundingClientRect();
      return e.tagName + ' ' + [r.left, r.width, r.height].map(Math.round).join(' ');
    });`;
    const turned = await run<string[]>(buttons);
    expect(
      await run<number[]>(`
        const v = document.querySelector('tycho-viewer');
        return [v, v.shadowRoot.querySelector('.panel-area')].map((e) => e.getBoundingClientRect().width);`),
    ).toEqual([844, 844]);
    expect(await rotate(390, 844)).toEqual(before);
    expect(await parts()).toEqual(placed);
    expect(await errors()).toEqual([]);
    await open(844, 390, true);
    expect(turned).toEqual(await run<string[]>(buttons));
  });

  it.each([
    [390, 844],
    [320, 700],
  ])('at %i by %i px lays out the labels of the settings on one line each, apart from each other and from the controls', async (width, height) => {
    await open(width, height, true);
    const seen = await run<{ overlaps: string[]; wrapped: string[]; inside: boolean; covered: string[] }>(`
      control('settings').click();
      await settle();
      const panel = document.querySelector('#settings');
      const box = (e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect(); };
      const lines = (e) => {
        const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
        const rects = [];
        for (let t = walk.nextNode(); t; t = walk.nextNode()) {
          const r = document.createRange();
          r.selectNodeContents(t);
          rects.push(...[...r.getClientRects()].filter((q) => q.width > 0));
        }
        const tops = [];
        for (const q of rects) if (!tops.some((top) => Math.abs(top - q.top) < q.height / 2)) tops.push(q.top);
        return tops.length;
      };
      const names = [...panel.querySelectorAll('.name')].map((e) => ({ text: e.textContent, r: box(e), lines: lines(e) }));
      const controls = [...panel.querySelectorAll('select, .segmented, .check, input')].map((e) => ({ text: e.getAttribute('name') ?? e.id ?? e.className, r: e.getBoundingClientRect() }));
      const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
      const overlaps = [];
      names.forEach((a, i) => [...names.slice(i + 1), ...controls].forEach((b) => { if (hit(a.r, b.r)) overlaps.push(a.text + ' / ' + b.text); }));
      const p = panel.getBoundingClientRect();
      const inside = names.every(({ r }) => r.left >= p.left && r.right <= p.right);
      const covered = [...names, ...controls].filter(({ r }) => !panel.contains(document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2))).map((n) => n.text);
      control('settings').click();
      return { overlaps, wrapped: names.filter((n) => n.lines > 1).map((n) => n.text), inside, covered };`);
    expect(await errors()).toEqual([]);
    expect(seen).toEqual({ overlaps: [], wrapped: [], inside: true, covered: [] });
  });

  for (const { name, width, height, phone } of DEVICES) {
    describe(`on ${name}`, () => {
      beforeAll(() => open(width, height, phone));

      it('loads without an error, fetches nothing, and shows one family in the rotating panel', async () => {
        const at = await run<{
          fetched: number;
          title: string[];
          sets: string[];
          shown: string[];
          declared: Record<string, string>;
          cameras: string[];
          frames: string[];
          overflow: number;
        }>(`
          const v = document.querySelector('tycho-viewer');
          return {
            fetched: performance.getEntriesByType('resource').length,
            title: [document.title, document.querySelector('h1').textContent],
            sets: Object.keys(v.scene.trajectory_sets),
            shown: Object.values(v.state.panels).map((p) => p.panel),
            declared: Object.fromEntries(Object.entries(v.scene.panels).map(([id, p]) => [id, p.label])),
            cameras: [...new Set(Object.values(v.scene.panels).map((p) => p.camera.kind))],
            frames: Object.values(v.scene.frames).map((f) => f.label),
            overflow: document.documentElement.scrollWidth - innerWidth,
          };`);
        expect(await errors()).toEqual([]);
        expect(at.fetched).toBe(0);
        expect(at.title).toEqual(['Periodic orbit catalog', 'Periodic orbit catalog']);
        expect(at.sets).toEqual(['family', 'orbit', 'points']);
        expect(at.shown).toEqual(['rotating']);
        expect(at.declared).toEqual({ rotating: 'rotating, barycenter', 'inertial-primary': 'inertial, Earth', 'inertial-secondary': 'inertial, Moon' });
        expect(at.cameras).toEqual(['3d']);
        expect(at.frames).toEqual(['rotating, barycenter', 'inertial', 'inertial, Earth', 'inertial, Moon', 'Moon-fixed']);
        expect(at.overflow).toBeLessThanOrEqual(0);
      });

      it('plots x₀ against the Jacobi constant on the parameter panel at first', async () => {
        const seen = await run<{ axes: string[]; titles: string[] }>(`
          const { ui } = catalogPage;
          const axes = [control('chart-x').value, control('chart-y').value];
          const texts = [];
          const fill = CanvasRenderingContext2D.prototype.fillText;
          CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) {
            if (this.canvas === ui.chart) texts.push(String(text));
            return fill.call(this, text, ...rest);
          };
          await set(control('chart-x'), axes[0]);
          CanvasRenderingContext2D.prototype.fillText = fill;
          return { axes, titles: texts.slice(-2) };`);
        expect(await errors()).toEqual([]);
        expect(seen.axes).toEqual(['jacobi', 'x']);
        expect(seen.titles).toEqual(['Jacobi constant, C', 'Initial x, x₀ [DU]']);
      });

      it('starts a planar family above its plane, with its displayed orbits, the secondary, and its libration point in view, and a spatial family as before', async () => {
        interface Look {
          requires: string[];
          cameras: Record<string, { kind: string; keyframes?: { at: number; center: number[]; width: number; azimuth: number; elevation: number }[] }>;
          reach: Record<string, number>;
        }
        const seen = await run<{ planar: Look; km: Look; spatial: Look; lunit: number }>(`
          const { catalog, slot } = catalogPage;
          const v = document.querySelector('tycho-viewer');
          const area = v.shadowRoot.querySelector('.panel-area').getBoundingClientRect();
          const aspect = area.width / area.height;
          const look = async (family, unit) => {
            __calls.length = 0;
            document.querySelector('#units input[value=' + unit + ']').click();
            await set(control('family'), family);
            const arrays = __calls.findLast((c) => c.name === 'loadArrays').arrays;
            const { mass_ratio: mu, L, lunit } = catalog.system(slot.record.system);
            const length = unit === 'km' ? lunit : 1;
            const points = [[(1 - mu) * length, 0]];
            if (slot.record.libr !== null) points.push(L[slot.record.libr - 1].map((c) => c * length));
            for (const set of ['family', 'selected', 'orbit'])
              if (arrays[set + '/positions']) {
                const p = arrays[set + '/positions'].data;
                for (let k = 0; k < p.length; k += 3) points.push([p[k], p[k + 1]]);
              }
            const reach = {};
            for (const [id, panel] of Object.entries(v.scene.panels)) {
              const key = panel.camera.keyframes?.[0];
              if (!key) continue;
              const origin = { rotating: null, 'inertial-primary': -mu * length, 'inertial-secondary': (1 - mu) * length }[id];
              const half = [key.width / 2, key.width / 2 / aspect];
              reach[id] = Math.max(
                ...points.map(([x, y]) =>
                  origin === null
                    ? Math.max(Math.abs(x - key.center[0]) / half[0], Math.abs(y - key.center[1]) / half[1])
                    : Math.hypot(x - origin, y) / Math.min(...half),
                ),
              );
            }
            return { requires: v.scene.requires, cameras: Object.fromEntries(Object.entries(v.scene.panels).map(([id, p]) => [id, p.camera])), reach };
          };
          const out = { planar: await look('lyapunov', 'du'), km: await look('lyapunov', 'km'), spatial: await look('halo', 'du') };
          document.querySelector('#units input[value=du]').click();
          await settle();
          return { ...out, lunit: catalog.system(slot.record.system).lunit };`);
        expect(await errors()).toEqual([]);
        for (const look of [seen.planar, seen.km]) {
          expect(look.requires).toContain('camera.keyframes_3d');
          expect(Object.keys(look.reach)).toEqual(['rotating', 'inertial-primary', 'inertial-secondary']);
          for (const [id, camera] of Object.entries(look.cameras)) {
            expect(camera.kind).toBe('3d');
            expect(camera.keyframes).toHaveLength(1);
            expect(camera.keyframes![0]).toMatchObject({ at: 0, azimuth: -90, elevation: 90 });
            expect(camera.keyframes![0]!.center[2]).toBe(0);
            if (id !== 'rotating') expect(camera.keyframes![0]!.center).toEqual([0, 0, 0]);
            expect(look.reach[id]).toBeGreaterThan(0.8);
            expect(look.reach[id]).toBeLessThan(1);
          }
        }
        const width = (look: Look) => look.cameras.rotating!.keyframes![0]!.width;
        expect(width(seen.km) / width(seen.planar) / seen.lunit).toBeCloseTo(1, 9);
        expect(seen.spatial.requires).not.toContain('camera.keyframes_3d');
        expect(Object.values(seen.spatial.cameras)).toEqual([{ kind: '3d' }, { kind: '3d' }, { kind: '3d' }]);
      });

      it('explains only from info icons, of which the first screen has five, and keeps its sentences for the credits', async () => {
        const text = await run<{ sentences: string[]; untold: string[]; elsewhere: number; first: string[]; icons: number; lu: string[] }>(`
          const infos = [...document.querySelectorAll('.info')];
          return {
            sentences: [...document.querySelectorAll('p')].filter((p) => !p.closest('.credits') && p.id !== 'status').map((p) => p.textContent),
            untold: infos.filter((i) => i.style.visibility !== 'hidden' && !i.dataset.tip).map((i) => i.getAttribute('aria-label')),
            elsewhere: document.querySelectorAll('[data-tip]:not(.info, tycho-info, .mark, .observer *), [title]:not([name=settings], [name=home], [name=play])').length,
            first: [...infos.filter((i) => i.closest('#first')), ...catalogPage.ui.readouts.shadowRoot.querySelectorAll('tycho-info')].map((i) => i.getAttribute('aria-label') ?? i.getAttribute('label')),
            icons: infos.filter((i) => i.querySelector('svg.i-info') && i.textContent === '').length - infos.length,
            lu: [...document.querySelectorAll('body *')].filter((e) => e.children.length === 0 && /\\bLU\\b|property|properties/i.test(e.textContent) && !e.closest('.credits, script')).map((e) => e.textContent),
          };`);
        expect(text).toEqual({
          sentences: [],
          untold: [],
          elsewhere: 0,
          first: ['About local stability', 'About the horizon', 'About C', 'About stability', 'About source'],
          icons: 0,
          lu: [],
        });
      });

      it('keeps the readouts of a family in place when an end of its branch gains or loses its explanation', async () => {
        const seen = await run<{ before: string[]; after: string[]; shown: (string | null)[] }>(`
          const g = catalogPage.ui.aboutFamily.shadowRoot;
          const places = () => [...g.querySelectorAll('dt, dd, tycho-info')].map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round).join(' '); });
          const r = catalogPage.slot.record, stored = r.ends;
          r.ends = [null, null];
          catalogPage.syncAbout();
          const before = places();
          r.ends = [{ reason: 'member cap', detail: 'An explanation.' }, null];
          catalogPage.syncAbout();
          const after = places();
          const shown = [0, 1].map((k) => { const i = g.querySelector('[data-key=end-' + k + '] tycho-info'); return getComputedStyle(i).visibility === 'hidden' ? null : i.getAttribute('text'); });
          r.ends = stored;
          catalogPage.syncAbout();
          return { before, after, shown };`);
        expect(seen.after).toEqual(seen.before);
        expect(seen.shown).toEqual(['The continuation stopped at its cap of new members', null]);
      });

      it('offers in its menus only what the catalog has, and disables a menu that does not apply', async () => {
        const seen = await run<{ systems: string[]; empty: string[]; menus: Menus[]; disabled: string[]; moved: string[] }>(`
          const { catalog, slot } = catalogPage;
          const records = [...catalog.records.values()];
          const offered = (name) => (control(name).disabled ? null : [...control(name).options].map((o) => o.value));
          const unique = (values) => [...new Set(values.filter((v) => v !== null).map(String))].sort();
          const same = (a, b) => JSON.stringify(a === null ? [] : [...a].sort()) === JSON.stringify(b);
          const systems = [...control('system').options].map((o) => o.value);
          const before = places();
          const menus = [];
          const moves = [];
          for (const family of offered('family')) {
            await set(control('family'), family);
            moves.push(...moved(before));
            for (const libr of offered('libr') ?? [null]) {
              if (libr !== null) await set(control('libr'), libr);
              const { system } = slot.record;
              const inFamily = records.filter((r) => r.system === system && r.family === family);
              const here = inFamily.filter((r) => libr === null || String(r.libr) === libr);
              const wrong = [];
              if (!same(offered('libr'), unique(inFamily.map((r) => r.libr)))) wrong.push('libration points');
              if (!same(offered('branch'), unique(here.map((r) => r.branch)))) wrong.push('branches');
              if (slot.record.family !== family || (libr !== null && String(slot.record.libr) !== libr)) wrong.push('slot');
              menus.push({ family, libr, points: offered('libr'), branches: offered('branch'), wrong });
            }
          }
          await set(control('family'), 'lyapunov');
          const disabled = [control('branch').disabled, control('branch').textContent, control('branch').getClientRects().length > 0].map(String);
          return { systems, empty: systems.filter((s) => !records.some((r) => r.system === s)), menus, disabled, moved: moves };`);
        expect(await errors()).toEqual([]);
        expect(seen.systems.length).toBeGreaterThan(0);
        expect(seen.empty).toEqual([]);
        expect(seen.menus.filter((m) => m.wrong.length > 0)).toEqual([]);
        const menu = (family: string) => seen.menus.find((m) => m.family === family)!;
        expect(seen.menus.map((m) => `${m.family} ${m.libr}`).sort()).toEqual(['halo 1', 'lyapunov 1', 'vertical 4', 'vertical 5']);
        expect([...menu('halo').branches!].sort()).toEqual(['N', 'S']);
        expect(menu('lyapunov').branches).toBeNull();
        expect(menu('vertical').points).toEqual(['4', '5']);
        expect(seen.disabled).toEqual(['true', '–', 'true']);
        expect(seen.moved).toEqual([]);
      });

      it('moves the marker of the colorbar to the member that the slider makes current, and to its value in a new color', async () => {
        const bar = await run<{
          role: string | null;
          now: number;
          input: number;
          value: number;
          marker: string;
          before: string;
          moved: string[];
          colored: number[];
        }>(`
          const { slot } = catalogPage;
          const v = document.querySelector('tycho-viewer');
          await set(control('family'), 'halo');
          await set(control('member'), 2);
          const g = () => v.shadowRoot.querySelector('.cbar-g');
          const before = g().querySelector('i').style.bottom;
          const was = places();
          await set(control('member'), Math.floor(slot.members.length * 0.8));
          return {
            role: g().getAttribute('role'),
            now: Number(g().getAttribute('aria-valuenow')),
            input: v.state.inputs.member,
            value: catalogPage.coloring().value(slot.member),
            marker: g().querySelector('i').style.bottom,
            before,
            moved: moved(was),
            colored: await (async () => {
              await set(control('color'), 'stability');
              const out = [v.state.inputs.member, Math.log10(slot.branch.value('stability', slot.member))];
              await set(control('color'), 'jacobi');
              return out;
            })(),
          };`);
        expect(await errors()).toEqual([]);
        expect(bar.role).toBe('slider');
        expect(bar.input).toBe(bar.value);
        expect(bar.now).toBe(bar.value);
        expect(bar.marker).not.toBe(bar.before);
        expect(bar.moved).toEqual([]);
        expect(bar.colored[0]).toBeCloseTo(bar.colored[1]!, 12);
      });

      it('makes current the member nearest the current one at which a click on the colorbar is taken, by updateArrays and without an event loop', async () => {
        const at = await run<{ x: number; y: number; member: number }>(`
          scrollTo(0, 0);
          await set(control('family'), 'halo');
          await set(control('color'), 'stability');
          await set(control('member'), Math.floor((catalogPage.slot.members.length * 3) / 4));
          const r = document.querySelector('tycho-viewer').shadowRoot.querySelector('.cbar-g').getBoundingClientRect();
          __calls.length = 0;
          window.__inputs = [];
          document.querySelector('tycho-viewer').addEventListener('tycho-input', (e) => e.detail.id === 'member' && __inputs.push(e.detail.value));
          return { x: r.left + r.width / 2, y: r.top + r.height * 0.3, member: catalogPage.slot.member };`);
        await press(at.x, at.y, phone);
        const picked = await run<{ member: number; values: number[]; members: number[]; clicked: number[]; calls: string[]; shown: number }>(`
          const { slot } = catalogPage;
          const value = catalogPage.coloring().value;
          const out = {
            member: slot.member,
            values: Array.from(slot.members, value),
            members: Array.from(slot.members),
            clicked: __inputs,
            calls: __calls.map((c) => c.name),
            shown: slot.members[Number(control('member').value)],
          };
          await set(control('color'), 'jacobi');
          return out;`);
        expect(await errors()).toEqual([]);
        expect(picked.clicked).toHaveLength(1);
        const [clicked] = picked.clicked as [number];
        const index = (member: number) => picked.members.indexOf(member);
        const landings: number[] = [];
        for (let k = 0; k + 1 < picked.values.length; k++) {
          const [a, b] = [picked.values[k]! - clicked, picked.values[k + 1]! - clicked];
          if (b === 0 || Math.sign(a) !== Math.sign(b)) landings.push(Math.abs(a) <= Math.abs(b) ? k : k + 1);
        }
        expect(landings.length, 'the clicked value is taken by more than one stretch of the family').toBeGreaterThan(1);
        const nearest = Math.min(...landings.map((k) => Math.abs(k - index(at.member))));
        expect(landings).toContain(index(picked.member));
        expect(Math.abs(index(picked.member) - index(at.member))).toBe(nearest);
        expect(new Set(picked.calls)).toEqual(new Set(['updateArrays']));
        expect(picked.shown).toBe(picked.member);
      });

      it('follows a drag along the colorbar from member to member without a jump past a turning point, stops at the turning points, and returns the way it came', async () => {
        const at = await run<{ x: number; top: number; height: number; values: number[]; members: number[]; lo: number; hi: number; start: number }>(`
          scrollTo(0, 0);
          await set(control('family'), 'halo');
          await set(control('color'), 'stability');
          const { slot } = catalogPage;
          const values = Array.from(slot.members, (i) => catalogPage.coloring().value(i));
          let [start, longest] = [0, 0];
          for (let k = 0; k + 1 < values.length; k++) {
            if (!(values[k + 1] > values[k]) || (k > 0 && values[k] > values[k - 1])) continue;
            let length = 0;
            while (k + length + 1 < values.length && values[k + length + 1] > values[k + length]) length++;
            if (length > longest) [start, longest] = [k + Math.floor(length / 2), length];
          }
          await set(control('member'), start);
          const [lo, hi] = catalogPage.coloring().range;
          const g = document.querySelector('tycho-viewer').shadowRoot.querySelector('.cbar-g');
          const r = g.getBoundingClientRect();
          window.__followed = [];
          window.__apart = [];
          const v = document.querySelector('tycho-viewer');
          v.addEventListener('tycho-input', (e) => {
            if (e.detail.id !== 'member') return;
            __followed.push(slot.members.indexOf(slot.member));
            __apart.push(Math.abs(v.state.inputs.member - catalogPage.coloring().value(slot.member)));
          });
          return { x: r.left + r.width / 2, top: r.top + g.clientTop, height: g.clientHeight, values, members: Array.from(slot.members), lo, hi, start };`);
        const { values, start } = at;
        const steps = 30;
        const begin = (values[start]! - at.lo) / (at.hi - at.lo);
        const t = (k: number) =>
          k <= steps
            ? begin + ((0.01 - begin) * k) / steps
            : k <= 3 * steps
              ? 0.01 + (0.98 * (k - steps)) / (2 * steps)
              : 0.99 + ((begin - 0.99) * (k - 3 * steps)) / steps;
        const point = (k: number) => ({ x: at.x, y: at.top + at.height * (1 - t(k)) });
        const pointer = (type: string, k: number) =>
          phone
            ? chrome.send('Input.dispatchTouchEvent', { type: `touch${type}`, touchPoints: type === 'End' ? [] : [point(k)] })
            : chrome.send('Input.dispatchMouseEvent', {
                type: `mouse${{ Start: 'Pressed', Move: 'Moved', End: 'Released' }[type]}`,
                ...point(k),
                button: 'left',
                buttons: type === 'End' ? 0 : 1,
                clickCount: 1,
              });
        const picks: number[][] = [];
        const settled = () => run<number[]>(`await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return __followed.splice(0);`);
        await pointer('Start', 0);
        picks.push(await settled());
        for (let k = 1; k <= 4 * steps; k++) {
          await pointer('Move', k);
          picks.push(await settled());
        }
        await pointer('End', 4 * steps);
        const apart = await run<number[]>(`await settle(); await set(control('color'), 'jacobi'); return __apart;`);
        expect(await errors()).toEqual([]);
        expect(Math.max(...apart), 'the line on the colorbar shows the value of the current member at once').toBeLessThan(1e-12);
        const path = [start, ...picks.flat()];
        const at3 = (k: number) => [start, ...picks.slice(0, k + 1).flat()].at(-1)!;
        const jumps: string[] = [];
        for (let k = 1; k < path.length; k++) {
          const [a, b] = [path[k - 1]!, path[k]!];
          const between = values.slice(Math.min(a, b), Math.max(a, b) + 1);
          const [low, high] = [Math.min(values[a]!, values[b]!), Math.max(values[a]!, values[b]!)];
          if (between.some((v) => v < low || v > high)) jumps.push(`${a} to ${b}`);
        }
        const near = (k: number) => [values[Math.max(0, k - 1)]!, values[Math.min(values.length - 1, k + 1)]!];
        expect(jumps, 'a step of the drag passes no turning point').toEqual([]);
        expect(new Set(path).size, 'the drag moves the member').toBeGreaterThan(3);
        expect(values[at3(steps)]!, 'the drag down stops at a turning point').toBeLessThanOrEqual(Math.min(...near(at3(steps))));
        expect(values[at3(3 * steps)]!, 'the drag up stops at a turning point').toBeGreaterThanOrEqual(Math.max(...near(at3(3 * steps))));
        expect(Math.abs(at3(4 * steps) - start), 'the drag back returns the way it came').toBeLessThanOrEqual(1);
      });

      it('steps the member past a turning point of the colorbar with the arrow keys', async () => {
        const top = await run<number>(`
          scrollTo(0, 0);
          await set(control('family'), 'halo');
          await set(control('color'), 'stability');
          const { slot } = catalogPage;
          const values = Array.from(slot.members, (i) => catalogPage.coloring().value(i));
          const top = values.findIndex((v, k) => k > 0 && k + 1 < values.length && v > values[k - 1] && v > values[k + 1] && v < Math.max(...values));
          await set(control('member'), top);
          document.querySelector('tycho-viewer').shadowRoot.querySelector('.cbar-g').focus();
          return top;`);
        expect(top).toBeGreaterThan(0);
        const key = { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 };
        await chrome.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
        await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
        const stepped = await run<{ from: number; to: number }>(`
          await settle();
          const { slot } = catalogPage;
          const value = catalogPage.coloring().value;
          const out = { from: value(slot.members[${top}]), to: value(slot.member) };
          await set(control('color'), 'jacobi');
          return out;`);
        expect(await errors()).toEqual([]);
        expect(stepped.to).toBeGreaterThan(stepped.from);
      });

      it('turns a fast drag along the colorbar back from a turning point the way it came', async () => {
        const at = await run<{
          x: number;
          top: number;
          height: number;
          values: number[];
          lo: number;
          hi: number;
          start: number;
          first: number;
          longest: number;
        }>(`
          scrollTo(0, 0);
          await set(control('family'), 'halo');
          await set(control('color'), 'stability');
          const { slot } = catalogPage;
          const values = Array.from(slot.members, (i) => catalogPage.coloring().value(i));
          let [first, longest] = [0, 0];
          for (let k = 0; k + 1 < values.length; k++) {
            if (!(values[k + 1] > values[k]) || (k > 0 && values[k] > values[k - 1])) continue;
            let length = 0;
            while (k + length + 1 < values.length && values[k + length + 1] > values[k + length]) length++;
            if (length > longest) [first, longest] = [k, length];
          }
          const start = first + Math.floor(longest / 2);
          await set(control('member'), start);
          const [lo, hi] = catalogPage.coloring().range;
          const g = document.querySelector('tycho-viewer').shadowRoot.querySelector('.cbar-g');
          const r = g.getBoundingClientRect();
          return { x: r.left + r.width / 2, top: r.top + g.clientTop, height: g.clientHeight, values, lo, hi, start, first, longest };`);
        const point = (t: number) => ({ x: at.x, y: at.top + at.height * (1 - t) });
        const pointer = (type: string, t: number) =>
          phone
            ? chrome.send('Input.dispatchTouchEvent', { type: `touch${type}`, touchPoints: type === 'End' ? [] : [point(t)] })
            : chrome.send('Input.dispatchMouseEvent', {
                type: `mouse${{ Start: 'Pressed', Move: 'Moved', End: 'Released' }[type]}`,
                ...point(t),
                button: 'left',
                buttons: type === 'End' ? 0 : 1,
                clickCount: 1,
              });
        const member = () =>
          run<number>(
            `await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return catalogPage.slot.members.indexOf(catalogPage.slot.member);`,
          );
        await pointer('Start', (at.values[at.start]! - at.lo) / (at.hi - at.lo));
        const pressed = await member();
        await pointer('Move', 0.99);
        const top = await member();
        await pointer('Move', 0.01);
        const bottom = await member();
        await pointer('End', 0.01);
        await run(`await settle(); await set(control('color'), 'jacobi');`);
        expect(await errors()).toEqual([]);
        expect(Math.abs(pressed - at.start)).toBeLessThanOrEqual(1);
        expect(top, 'the drag up stops at the top of the rising stretch').toBe(at.first + at.longest);
        expect(bottom, 'the drag down turns back the way it came, to the bottom of the rising stretch').toBe(at.first);
      });

      it('steps the member down a steep stretch of the colorbar with the arrow keys', async () => {
        const start = await run<number>(`
          scrollTo(0, 0);
          await set(control('family'), 'halo');
          await set(control('color'), 'stability');
          const values = Array.from(catalogPage.slot.members, (i) => catalogPage.coloring().value(i));
          let start = 0;
          for (let k = 0; k + 1 < values.length; k++) if (values[k] - values[k + 1] > values[start] - values[start + 1]) start = k;
          await set(control('member'), start);
          document.querySelector('tycho-viewer').shadowRoot.querySelector('.cbar-g').focus();
          return start;`);
        const key = { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 };
        const seen: number[] = [];
        for (let k = 0; k < 3; k++) {
          await chrome.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
          await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
          seen.push(await run<number>(`await settle(); return catalogPage.coloring().value(catalogPage.slot.member);`));
        }
        const before = await run<number>(
          `const v = catalogPage.coloring().value(catalogPage.slot.members[${start}]); await set(control('color'), 'jacobi'); return v;`,
        );
        expect(await errors()).toEqual([]);
        expect(seen[0]!, 'the first step leaves the member').toBeLessThan(before);
        expect(seen[1]!).toBeLessThan(seen[0]!);
        expect(seen[2]!).toBeLessThan(seen[1]!);
      });

      it('steps the member to its neighbor along the colorbar with the arrow keys, over the members that the viewer does not display', async () => {
        const at = await run<{ start: number; low: number; drawn: number; members: number }>(`
          scrollTo(0, 0);
          await set(control('family'), 'halo');
          await set(control('color'), 'stability');
          await set(document.querySelector('[name=preview]'), 10);
          const values = Array.from(catalogPage.slot.members, (i) => catalogPage.coloring().value(i));
          const start = values.indexOf(Math.max(...values));
          await set(control('member'), start);
          document.querySelector('tycho-viewer').shadowRoot.querySelector('.cbar-g').focus();
          return { start, low: values.indexOf(Math.min(...values)), drawn: catalogPage.view.count, members: values.length };`);
        const key = { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 };
        const seen: [number, number][] = [];
        for (let k = 0; k < 12; k++) {
          await chrome.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
          await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
          seen.push(
            await run<[number, number]>(
              `await settle(); const { slot } = catalogPage; return [slot.members.indexOf(slot.member), catalogPage.coloring().value(slot.member)];`,
            ),
          );
        }
        await run(`await set(document.querySelector('[name=preview]'), 30); await set(control('color'), 'jacobi');`);
        expect(await errors()).toEqual([]);
        expect(at.members).toBeGreaterThan(at.drawn);
        const path = [at.start, ...seen.map(([m]) => m)];
        expect(
          path.every((m, i) => i === 0 || Math.abs(m - path[i - 1]!) <= 1),
          `each step moves to a neighbor: ${path}`,
        ).toBe(true);
        expect(seen.every(([, v], i) => i === 0 || v <= seen[i - 1]![1])).toBe(true);
        expect(seen.at(-1)![0], 'the steps end at the lowest member').toBe(at.low);
      });

      it('keeps the member on a press of the line of the colorbar at a turning point', async () => {
        const at = await run<{ x: number; y: number; peak: number }>(`
          scrollTo(0, 0);
          await set(control('family'), 'halo');
          await set(control('color'), 'stability');
          const values = Array.from(catalogPage.slot.members, (i) => catalogPage.coloring().value(i));
          const top = Math.max(...values);
          const peak = values.findIndex((v, k) => k > 0 && v > values[k - 1] && v > values[k + 1] && v < top);
          await set(control('member'), peak);
          const g = document.querySelector('tycho-viewer').shadowRoot.querySelector('.cbar-g');
          const r = g.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: g.querySelector('i').getBoundingClientRect().top, peak };`);
        const press = async (y: number) => {
          const point = { x: at.x, y };
          if (phone) {
            await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
            await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          } else {
            await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 });
            await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: 1 });
          }
          return run<number>(`await settle(); return catalogPage.slot.members.indexOf(catalogPage.slot.member);`);
        };
        const seen = [await press(at.y), await press(at.y - 1), await press(at.y + 1)];
        await run(`await set(control('color'), 'jacobi');`);
        expect(await errors()).toEqual([]);
        expect(at.peak).toBeGreaterThan(0);
        expect(seen).toEqual([at.peak, at.peak, at.peak]);
      });

      it('reaches more members by a drag along the colorbar than the viewer displays', async () => {
        const at = await run<{ x: number; top: number; bottom: number; members: number; drawn: number; before: number }>(`
          scrollTo(0, 0);
          await set(control('family'), 'halo');
          const before = catalogPage.view.count;
          await set(document.querySelector('[name=preview]'), 10);
          const r = document.querySelector('tycho-viewer').shadowRoot.querySelector('.cbar-g').getBoundingClientRect();
          window.__picked = new Set();
          document.querySelector('tycho-viewer').addEventListener('tycho-input', (e) => e.detail.id === 'member' && __picked.add(catalogPage.slot.member));
          return { x: r.left + r.width / 2, top: r.top + 2, bottom: r.bottom - 2, members: catalogPage.slot.members.length, drawn: catalogPage.view.count, before };`);
        expect(at.members).toBeGreaterThan(at.drawn);
        const steps = 80;
        const point = (k: number) => ({ x: at.x, y: at.bottom - ((at.bottom - at.top) * k) / steps });
        const pointer = (type: string, k: number) =>
          phone
            ? chrome.send('Input.dispatchTouchEvent', { type: `touch${type}`, touchPoints: type === 'End' ? [] : [point(k)] })
            : chrome.send('Input.dispatchMouseEvent', {
                type: `mouse${{ Start: 'Pressed', Move: 'Moved', End: 'Released' }[type]}`,
                ...point(k),
                button: 'left',
                clickCount: 1,
              });
        await pointer('Start', 0);
        for (let k = 1; k <= steps; k++) await pointer('Move', k);
        await pointer('End', steps);
        const picked = await run<number>(`await settle(); await set(document.querySelector('[name=preview]'), ${at.before}); return __picked.size;`);
        expect(await errors()).toEqual([]);
        expect(picked).toBeGreaterThan(at.drawn);
      });

      it('moves through the members with the slider and the buttons, by updateArrays', async () => {
        const moved = await run<{ calls: string[]; keys: string[]; drawn: number[]; state: number[]; member: string; values: string[]; next: number }>(`
          const { slot, ui } = catalogPage;
          await set(control('family'), 'halo');
          await set(control('branch'), 'N');
          await set(control('member'), 0);
          const values = [catalogPage.ui.readouts.shadowRoot.textContent];
          __calls.length = 0;
          await set(control('member'), 3);
          values.push(catalogPage.ui.readouts.shadowRoot.textContent);
          const calls = __calls.map((c) => c.name);
          const arrays = Object.assign({}, ...__calls.map((c) => c.arrays));
          const out = {
            calls,
            keys: Object.keys(arrays),
            drawn: Array.from(arrays['orbit/positions'].data.slice(0, 3)),
            state: Array.from(slot.branch.state.slice(18, 21)),
            member: slot.members[Number(control('member').value)] + ', ' + ui.readouts.shadowRoot.querySelector('[data-key=source] b').textContent,
            values,
          };
          control('member').shadowRoot.querySelector('[name=next]').click();
          await settle();
          return { ...out, next: slot.member };`);
        expect(await errors()).toEqual([]);
        expect(moved.calls.length).toBeGreaterThan(0);
        expect(new Set(moved.calls)).toEqual(new Set(['updateArrays']));
        expect(moved.keys).toEqual(expect.arrayContaining(['orbit/positions', 'orbit/time', 'family/offset']));
        moved.drawn.forEach((v, k) => expect(v).toBeCloseTo(moved.state[k]!, 12));
        expect(moved.member).toBe('3, JPL');
        expect(moved.values[1]).not.toBe(moved.values[0]);
        expect(moved.next).toBe(4);
      });

      it('makes the member under a click on the parameter panel current', async () => {
        const point = await run<{ x: number; y: number; member: number } | null>(`
          const { ui, slot } = catalogPage;
          await set(control('chart-x'), 'jacobi');
          await set(control('chart-y'), 'stability');
          ui.chart.scrollIntoView({ block: 'center' });
          await settle();
          const box = ui.chart.getBoundingClientRect();
          const { members, px, py } = ui.hits;
          for (let k = 0; k < members.length; k++) {
            if (members[k] === slot.member) continue;
            if (members.every((_, j) => j === k || Math.hypot(px[j] - px[k], py[j] - py[k]) > 6)) return { x: box.left + px[k], y: box.top + py[k], member: members[k] };
          }
          return null;`);
        expect(point).not.toBeNull();
        await run('__calls.length = 0;');
        await press(point!.x, point!.y, phone);
        const picked = await run<{ member: number; calls: string[]; shown: number; row: string | undefined }>(`
          const { slot } = catalogPage;
          const calls = __calls.map((c) => c.name);
          await openTable();
          const out = { member: slot.member, calls, shown: slot.members[Number(control('member').value)], row: catalogPage.ui.table.selected };
          scrollTo(0, 0);
          return out;`);
        expect(await errors()).toEqual([]);
        expect(picked.member).toBe(point!.member);
        expect(picked.shown).toBe(point!.member);
        expect(picked.row).toBe(String(point!.member));
        expect(new Set(picked.calls)).toEqual(new Set(['updateArrays']));
      });

      it('titles each axis of the parameter panel with the name of its parameter in words, and keeps the menus short', async () => {
        const seen = await run<{ texts: string[]; options: string[] }>(`
          const texts = [];
          const fill = CanvasRenderingContext2D.prototype.fillText;
          CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) {
            texts.push(String(text));
            return fill.call(this, text, ...rest);
          };
          for (const [x, y] of [['y', 'z'], ['vx', 'vy'], ['vz', 'period'], ['jacobi', 'stability'], ['member', 'period'], ['x', 'jacobi']]) {
            await set(control('chart-x'), x);
            await set(control('chart-y'), y);
          }
          CanvasRenderingContext2D.prototype.fillText = fill;
          return { texts, options: [...control('chart-y').options].map((o) => o.textContent) };`);
        expect(await errors()).toEqual([]);
        for (const title of [
          'Initial x, x₀ [DU]',
          'Initial y, y₀ [DU]',
          'Initial z, z₀ [DU]',
          'Initial x-velocity, ẋ₀ [DU/TU]',
          'Initial y-velocity, ẏ₀ [DU/TU]',
          'Initial z-velocity, ż₀ [DU/TU]',
          'Period, T [TU]',
          'Jacobi constant, C',
          'Stability index, ½(|λₘₐₓ| + 1/|λₘₐₓ|)',
          'Member, n',
        ])
          expect(seen.texts).toContain(title);
        for (const short of ['stability', 'C', 'T [TU]', 'ẋ₀ [DU/TU]']) expect(seen.texts).not.toContain(short);
        expect(seen.options).toEqual([
          'C',
          'T',
          'stability',
          'x₀',
          'y₀',
          'z₀',
          'ẋ₀',
          'ẏ₀',
          'ż₀',
          'member',
          'phase',
          'local stability',
          't',
          'x',
          'y',
          'z',
          'ẋ',
          'ẏ',
          'ż',
        ]);
      });

      it('marks the bifurcations of the family on the parameter panel, and names each in a tooltip on hover or on a tap', async () => {
        const seen = await run<{ tips: string[]; stored: string[]; marked: number; fold: string; off: number[]; x: number; y: number; tip: string }>(`
          const { ui, slot } = catalogPage;
          await set(control('chart-y'), 'stability');
          await set(control('family'), 'lyapunov');
          await set(control('libr'), '1');
          const stored = slot.branch.bifurcations;
          slot.branch.bifurcations = [...stored, { at: 2.5, type: 'fold', into: [] }];
          await set(control('chart-x'), 'jacobi');
          const fold = [...document.querySelectorAll('#chart .mark:not(.covered)')].flatMap((m) => m.dataset.tip.split('\\n')).find((tip) => tip.startsWith('Simple fold'));
          slot.branch.bifurcations = stored;
          await set(control('chart-x'), 'jacobi');
          ui.chart.scrollIntoView({ block: 'center' });
          await settle();
          const box = ui.chart.getBoundingClientRect();
          const marks = [...document.querySelectorAll('#chart .mark')];
          const marked = stored.filter((b) => ['tangent', 'fold', 'doubling'].includes(b.type));
          const off = marks.map((m, k) => {
            const at = marked[k].at;
            const [i, j] = [Math.floor(at), Math.ceil(at)].map((n) => ui.hits.members.indexOf(n));
            const f = at - Math.floor(at);
            const r = m.getBoundingClientRect();
            const x = ui.hits.px[i] + f * (ui.hits.px[j] - ui.hits.px[i]);
            const y = ui.hits.py[i] + f * (ui.hits.py[j] - ui.hits.py[i]);
            return Math.hypot(r.left + r.width / 2 - box.left - x, r.top + r.height / 2 - box.top - y);
          });
          const halo = marks.find((m) => /Halo/.test(m.dataset.tip ?? ''));
          const r = halo.getBoundingClientRect();
          return {
            tips: marks.filter((m) => !m.classList.contains('covered')).map((m) => m.dataset.tip),
            stored: stored.map((b) => b.type),
            marked: marked.length,
            fold,
            off,
            x: r.left + r.width / 2,
            y: r.top + r.height / 2,
            tip: halo.dataset.tip,
          };`);
        expect(await errors()).toEqual([]);
        expect(seen.stored).toContain('tripling');
        expect(lines(seen.tips)).toHaveLength(seen.marked);
        expect(seen.off).toHaveLength(seen.marked);
        expect(seen.marked).toBeGreaterThan(1);
        for (const text of lines(seen.tips)) expect(text).toMatch(/^(Tangent|Period-doubling) bifurcation/);
        seen.off.forEach((d) => expect(d).toBeLessThan(1.5));
        expect(seen.tip).toBe('Tangent bifurcation into Halo L1 Northern and Halo L1 Southern, displayed dashed');
        expect(seen.fold).toBe('Simple fold bifurcation.');
        const tip = () =>
          run<{ hidden: boolean; text: string }>(
            `const t = document.querySelector('#tycho-tip'); return { hidden: t.hidden, text: t.hidden ? '' : t.textContent };`,
          );
        expect(await tip()).toEqual({ hidden: true, text: '' });
        if (phone) {
          await press(seen.x, seen.y, true);
          expect(await tip()).toEqual({ hidden: false, text: seen.tip });
          await press(seen.x, seen.y, true);
        } else {
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: seen.x, y: seen.y });
          expect(await tip()).toEqual({ hidden: false, text: seen.tip });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: seen.x + 60, y: seen.y + 60 });
        }
        expect((await tip()).hidden).toBe(true);
        await run(`scrollTo(0, 0); await set(control('family'), 'halo'); await set(control('libr'), '1');`);
        expect(await errors()).toEqual([]);
      });

      it('marks the tangents with a square, the period-doublings with a diamond, the period-triplings with a circle, and the period-quadruplings with a star while their entries of the legend are shown', async () => {
        interface Marker {
          tip: string | null;
          hollow: boolean;
          shape: string;
          glyph: number;
          size: number;
        }
        const seen = await run<{ off: Marker[]; on: Marker[]; ghosts: string[][]; calls: number; matched: string }>(`
          const { ui, slot } = catalogPage;
          const axes = [control('chart-x').value, control('chart-y').value];
          await set(control('family'), 'lyapunov');
          await set(control('libr'), '1');
          await set(control('chart-y'), 'stability');
          await set(control('chart-x'), 'jacobi');
          const read = () =>
            [...document.querySelectorAll('#chart .mark')].map((m) => ({
              tip: m.dataset.tip ?? null,
              hollow: m.classList.contains('hollow'),
              shape: m.dataset.shape,
              glyph: m.querySelector('svg').getBoundingClientRect().width,
              size: m.getBoundingClientRect().width,
            }));
          const out = { off: read(), ghosts: [] };
          const stored = slot.branch.bifurcations;
          slot.branch.bifurcations = [...stored, { at: 2.5, type: 'tripling', into: ['earth-moon/vertical/L4'] }];
          await set(control('chart-x'), 'jacobi');
          out.ghosts.push([...ui.ghosts]);
          __calls.length = 0;
          toggleHollow();
          await settle();
          out.calls = __calls.length;
          out.on = read();
          out.ghosts.push([...ui.ghosts]);
          toggleHollow();
          await settle();
          slot.branch.bifurcations = [...stored, { at: 2.5, type: 'doubling', into: ['earth-moon/vertical/L4'] }];
          await set(control('chart-x'), 'jacobi');
          out.ghosts.push([...ui.ghosts]);
          out.matched = read().flatMap((m) => (m.tip ?? '').split('\\n')).find((tip) => tip.includes('Vertical L4'));
          slot.branch.bifurcations = stored;
          await set(control('family'), 'halo');
          await set(control('libr'), '1');
          await set(control('chart-x'), axes[0]);
          await set(control('chart-y'), axes[1]);
          return out;`);
        expect(await errors()).toEqual([]);
        const doubling = 'Period-doubling bifurcation: a family of period 2T starts here.';
        const tripling = 'Period-tripling bifurcation: a family of period 3T starts here.';
        const quadrupling = 'Period-quadrupling bifurcation: a family of period 4T starts here.';
        const tangents = ['Tangent bifurcation.', 'Tangent bifurcation into Halo L1 Northern and Halo L1 Southern, displayed dashed'];
        expect(seen.off.map((m) => m.tip)).toEqual([doubling, ...tangents]);
        expect([...new Set(lines(seen.on.flatMap((m) => (m.tip === null ? [] : [m.tip]))))].sort()).toEqual(
          [doubling, tripling, quadrupling, ...tangents, 'Period-tripling bifurcation into Vertical L4, displayed dashed'].sort(),
        );
        expect(seen.matched).toBe('Period-doubling bifurcation into Vertical L4, displayed dashed');
        expect(seen.calls).toBe(0);
        expect(seen.ghosts).toEqual([
          ['earth-moon/halo/L1/N'],
          ['earth-moon/halo/L1/N', 'earth-moon/vertical/L4'],
          ['earth-moon/halo/L1/N', 'earth-moon/vertical/L4'],
        ]);
        expect(seen.on).toHaveLength(6);
        expect(seen.on.filter((m) => m.hollow).map((m) => m.shape)).toEqual(['ring', 'star', 'ring']);
        expect(seen.off.map((m) => m.shape).sort()).toEqual(['diamond', 'square', 'square']);
        expect(seen.on.map((m) => m.shape).sort()).toEqual(['diamond', 'ring', 'ring', 'square', 'square', 'star']);
        for (const m of seen.on) expect(m).toMatchObject({ size: phone ? 42 : 18, glyph: 12 });
      });

      it('marks the Krein collisions with a plus and the collisions of two hyperbolic pairs with a cross, whichever the legend shows', async () => {
        const seen = await run<{ off: string[][]; on: string[][]; sizes: number[] }>(`
          const { slot } = catalogPage;
          const axes = [control('chart-x').value, control('chart-y').value];
          await set(control('family'), 'lyapunov');
          await set(control('libr'), '1');
          await set(control('chart-y'), 'stability');
          await set(control('chart-x'), 'jacobi');
          const stored = slot.branch.bifurcations;
          slot.branch.bifurcations = [...stored, { at: 2.5, type: 'krein', into: [] }, { at: 30.5, type: 'hyperbolic', into: [] }];
          await set(control('chart-x'), 'jacobi');
          const read = () =>
            [...document.querySelectorAll('#chart .mark')].filter((m) => !m.hidden && m.classList.contains('collision')).map((m) => [m.dataset.tip, m.getAttribute('aria-label'), m.dataset.shape]);
          const out = { off: read() };
          toggleHollow();
          await settle();
          out.on = read();
          toggleHollow();
          await settle();
          out.sizes = [...new Set([...document.querySelectorAll('#chart .mark')].map((m) => m.getBoundingClientRect().width))];
          slot.branch.bifurcations = stored;
          await set(control('family'), 'halo');
          await set(control('libr'), '1');
          await set(control('chart-x'), axes[0]);
          await set(control('chart-y'), axes[1]);
          return out;`);
        expect(await errors()).toEqual([]);
        const krein = 'Krein collision: complex unstable on one side.';
        const hyperbolic = 'Collision of two hyperbolic pairs: complex unstable on one side.';
        expect(seen.off).toEqual([
          [krein, krein, 'plus'],
          [hyperbolic, hyperbolic, 'cross'],
        ]);
        expect(seen.on).toEqual(seen.off);
        expect(seen.sizes).toEqual([phone ? 42 : 18]);
      });

      it('displays each kind of bifurcation with a shape of its own, the same on the chart and in its legend', async () => {
        const seen = await run<{ chart: [string, string][]; legend: [string, string][] }>(`
          const { slot } = catalogPage;
          const axes = [control('chart-x').value, control('chart-y').value];
          await set(control('family'), 'lyapunov');
          await set(control('libr'), '1');
          await set(control('chart-x'), 'jacobi');
          const stored = slot.branch.bifurcations;
          const kinds = ['tangent', 'fold', 'doubling', 'tripling', 'quadrupling', 'krein', 'hyperbolic'];
          slot.branch.bifurcations = kinds.map((type, k) => ({ at: 2.5 + 4 * k, type, into: [] }));
          toggleHollow();
          await set(control('chart-x'), 'jacobi');
          const chart = [...document.querySelectorAll('#chart .mark')].map((m) => [m.dataset.shape, m.querySelector('path').getAttribute('d')]);
          const legend = catalogPage.ui.panel.legend.entries.filter((e) => e.id !== 'family').map((e) => [e.id, e.marker.shape]);
          toggleHollow();
          slot.branch.bifurcations = stored;
          await set(control('family'), 'halo');
          await set(control('libr'), '1');
          await set(control('chart-x'), axes[0]);
          await set(control('chart-y'), axes[1]);
          return { chart, legend };`);
        expect(await errors()).toEqual([]);
        expect(seen.legend).toEqual([
          ['tangent', 'square'],
          ['fold', 'triangle'],
          ['doubling', 'diamond'],
          ['tripling', 'ring'],
          ['quadrupling', 'star'],
          ['krein', 'plus'],
          ['hyperbolic', 'cross'],
        ]);
        expect(seen.chart.map(([shape]) => shape)).toEqual(seen.legend.map(([, shape]) => shape));
        expect(new Set(seen.chart.map(([, d]) => d)).size).toBe(7);
      });

      it('displays a collision beside a bifurcation over its marker, and names both in the tooltip of the button of the bifurcation', async () => {
        const seen = await run<{
          before: number;
          after: number;
          covered: boolean[];
          tips: string[];
          label: string;
          reached: boolean;
          over: string[];
          x: number;
          y: number;
        }>(`
          const { slot } = catalogPage;
          window.axes = [control('chart-x').value, control('chart-y').value];
          await set(control('family'), 'lyapunov');
          await set(control('libr'), '1');
          await set(control('chart-x'), 'jacobi');
          const before = document.querySelectorAll('#chart .mark').length;
          const stored = slot.branch.bifurcations;
          const bifurcation = stored.find((b) => b.type === 'fold' || b.type === 'doubling' || b.type === 'tangent');
          slot.branch.bifurcations = [...stored, { at: bifurcation.at - 0.01, type: 'krein', into: [] }].sort((a, b) => a.at - b.at);
          await set(control('chart-x'), 'jacobi');
          const marks = [...document.querySelectorAll('#chart .mark')];
          const cross = marks.find((m) => m.classList.contains('collision'));
          const marker = marks[marks.indexOf(cross) + 1];
          marker.scrollIntoView({ block: 'center' });
          await settle();
          const center = (m) => {
            const r = m.getBoundingClientRect();
            return [r.x + r.width / 2, r.y + r.height / 2];
          };
          const [x, y] = center(marker);
          window.restoreMarks = () => (slot.branch.bifurcations = stored);
          return {
            before,
            after: marks.length,
            covered: [cross, marker].map((m) => m.classList.contains('covered')),
            tips: marker.dataset.tip.split('\\n'),
            label: marker.getAttribute('aria-label'),
            reached: document.elementFromPoint(...center(cross)) === marker,
            over: [cross, marker].map((m) => getComputedStyle(m).zIndex),
            x,
            y,
          };`);
        expect(await errors()).toEqual([]);
        const krein = 'Krein collision: complex unstable on one side.';
        expect(seen.after).toBe(seen.before + 1);
        expect(seen.covered).toEqual([true, false]);
        expect(seen.over).toEqual(['2', 'auto']);
        expect(seen.reached).toBe(true);
        expect(seen.tips).toHaveLength(2);
        expect(seen.tips[0]).toMatch(/^(Simple fold|Period-doubling|Tangent) bifurcation/);
        expect(seen.tips[1]).toBe(krein);
        expect(seen.label).toBe(seen.tips.join('\n'));
        const tip = () =>
          run<{ hidden: boolean; text: string; lines: string }>(
            `const t = document.querySelector('#tycho-tip'); return { hidden: t.hidden, text: t.textContent, lines: getComputedStyle(t).whiteSpace };`,
          );
        if (phone) await press(seen.x, seen.y, true);
        else await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: seen.x, y: seen.y });
        expect(await tip()).toEqual({ hidden: false, text: seen.tips.join('\n'), lines: 'pre-line' });
        if (phone) await press(seen.x, seen.y, true);
        else await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: seen.x + 60, y: seen.y + 60 });
        expect((await tip()).hidden).toBe(true);
        await run(`
          scrollTo(0, 0);
          restoreMarks();
          await set(control('family'), 'halo');
          await set(control('libr'), '1');
          await set(control('chart-x'), axes[0]);
          await set(control('chart-y'), axes[1]);`);
        expect(await errors()).toEqual([]);
      });

      it('gives a button to each marker whose center lies under no other button, and reaches every marker by a button that names it', async () => {
        interface Look {
          marks: number;
          covered: number;
          size: number;
          apart: number;
          reached: number[];
          pairs: number;
          tips: string[];
        }
        const seen = await run<Look[]>(`
          const { ui } = catalogPage;
          const axes = [control('chart-x').value, control('chart-y').value];
          const look = () => {
            ui.chart.scrollIntoView({ block: 'center' });
            const marks = [...document.querySelectorAll('#chart .mark')];
            const buttons = marks.filter((m) => !m.classList.contains('covered'));
            const center = (m) => {
              const r = m.getBoundingClientRect();
              return [r.x + r.width / 2, r.y + r.height / 2];
            };
            const size = buttons[0].getBoundingClientRect().width;
            const distance = (a, b) => Math.max(Math.abs(center(a)[0] - center(b)[0]), Math.abs(center(a)[1] - center(b)[1]));
            const apart = Math.min(Infinity, ...buttons.flatMap((a, i) => buttons.slice(i + 1).map((b) => distance(a, b))));
            const reached = marks.map((m) => {
              const hit = document.elementFromPoint(...center(m))?.closest('#chart .mark');
              return hit && buttons.includes(hit) ? distance(hit, m) : -1;
            });
            const pairs = buttons.reduce((n, b) => n + marks.filter((m) => distance(b, m) < size / 2).length, 0);
            return { marks: marks.length, covered: marks.length - buttons.length, size, apart, reached, pairs, tips: buttons.map((b) => b.dataset.tip) };
          };
          const out = [look()];
          await set(control('family'), 'lyapunov');
          await set(control('libr'), '1');
          await set(control('chart-y'), 'stability');
          await set(control('chart-x'), 'jacobi');
          toggleHollow();
          await settle();
          out.push(look());
          toggleHollow();
          await settle();
          scrollTo(0, 0);
          await set(control('family'), 'halo');
          await set(control('libr'), '1');
          await set(control('chart-x'), axes[0]);
          await set(control('chart-y'), axes[1]);
          return out;`);
        expect(await errors()).toEqual([]);
        expect(seen.some((look) => look.covered > 0)).toBe(true);
        for (const look of seen) {
          expect(look.size).toBe(phone ? 42 : 18);
          expect(look.apart).toBeGreaterThanOrEqual(look.size / 2);
          for (const d of look.reached) {
            expect(d).toBeGreaterThanOrEqual(0);
            expect(d).toBeLessThan(look.size / 2);
          }
          expect(lines(look.tips)).toHaveLength(look.pairs);
          expect(look.pairs).toBeGreaterThanOrEqual(look.marks);
        }
      });

      it('displays the families born at the bifurcations as dashed ghosts, without changing the axes of the parameter panel', async () => {
        const seen = await run<{ ghosts: string[]; dashed: number; texts: string[]; bare: string[] }>(`
          const { ui, slot } = catalogPage;
          await set(control('chart-y'), 'stability');
          await set(control('family'), 'lyapunov');
          await set(control('libr'), '1');
          const g = CanvasRenderingContext2D.prototype;
          const [dash, fill] = [g.setLineDash, g.fillText];
          let dashed = 0;
          let texts = [];
          g.setLineDash = function (segments) {
            if (segments.length > 0) dashed++;
            return dash.call(this, segments);
          };
          g.fillText = function (text, ...rest) {
            texts.push(String(text));
            return fill.call(this, text, ...rest);
          };
          await set(control('chart-x'), 'jacobi');
          const out = { ghosts: [...ui.ghosts], dashed, texts };
          const stored = slot.branch.bifurcations;
          slot.branch.bifurcations = [];
          texts = [];
          await set(control('chart-x'), 'jacobi');
          out.bare = texts;
          slot.branch.bifurcations = stored;
          [g.setLineDash, g.fillText] = [dash, fill];
          await set(control('chart-x'), 'jacobi');
          await set(control('family'), 'halo');
          await set(control('libr'), '1');
          return out;`);
        expect(await errors()).toEqual([]);
        expect(seen.ghosts).toEqual(['earth-moon/halo/L1/N']);
        expect(seen.dashed).toBeGreaterThan(0);
        expect(seen.texts).toEqual(seen.bare);
      });

      it('displays the ghosts of both mirror images born at a bifurcation where an axis is a component that the mirror changes in sign', async () => {
        const seen = await run<{ ghosts: string[][]; shown: number[] }>(`
          const { ui } = catalogPage;
          const axes = [control('chart-x').value, control('chart-y').value];
          await set(control('family'), 'lyapunov');
          await set(control('libr'), '1');
          const g = CanvasRenderingContext2D.prototype;
          const [dash, line] = [g.setLineDash, g.lineTo];
          let dashed = false;
          let points = [];
          g.setLineDash = function (segments) {
            dashed = segments.length > 0;
            return dash.call(this, segments);
          };
          g.lineTo = function (x, y) {
            if (this.canvas === ui.chart && dashed) points.push([x, y]);
            return line.call(this, x, y);
          };
          const out = { ghosts: [], shown: [] };
          for (const [x, y] of [['jacobi', 'z'], ['period', 'jacobi']]) {
            await set(control('chart-x'), x);
            points = [];
            await set(control('chart-y'), y);
            out.ghosts.push([...ui.ghosts]);
            if (y === 'z') {
              const p = ui.plot;
              const inside = points.filter(([px, py]) => px > p.left && px < p.right && py > p.top && py < p.bottom);
              const middle = (p.top + p.bottom) / 2;
              out.shown = [inside.filter(([, py]) => py < middle - 1).length, inside.filter(([, py]) => py > middle + 1).length];
            }
          }
          [g.setLineDash, g.lineTo] = [dash, line];
          await set(control('family'), 'halo');
          await set(control('libr'), '1');
          await set(control('chart-x'), axes[0]);
          await set(control('chart-y'), axes[1]);
          return out;`);
        expect(await errors()).toEqual([]);
        expect(seen.ghosts).toEqual([['earth-moon/halo/L1/N', 'earth-moon/halo/L1/S'], ['earth-moon/halo/L1/N']]);
        expect(seen.shown[0]).toBeGreaterThan(0);
        expect(seen.shown[1]).toBeGreaterThan(0);
      });

      it('zooms the parameter panel about the pointer, moves it by a drag, and resets it from its home button', async () => {
        interface Look {
          spot: number[];
          width: number;
          height: number;
          home: boolean;
          member: number;
          marks: number[];
          outside: number;
        }
        await run(`
          const { ui, slot } = catalogPage;
          window.look = () => {
            const { px, py, members } = ui.hits;
            const k = members.indexOf(slot.member);
            const p = ui.plot;
            const box = ui.chart.getBoundingClientRect();
            const marks = [...document.querySelectorAll('#chart .mark')].map((m) => {
              const r = m.getBoundingClientRect();
              return [m.hidden, r.left + r.width / 2 - box.left, r.top + r.height / 2 - box.top];
            });
            return {
              spot: [px[k], py[k]],
              width: px.at(-1) - px[0],
              height: py.at(-1) - py[0],
              home: ui.home.disabled,
              member: slot.member,
              marks: [marks.length, marks.filter((m) => m[0]).length],
              outside: marks.filter(([hidden, x, y]) => !hidden && (x < p.left || x > p.right || y < p.top || y > p.bottom)).length,
            };
          };
          window.wheel = async (x, y, deltaY) => {
            const box = ui.chart.getBoundingClientRect();
            const event = new WheelEvent('wheel', { deltaY, clientX: Math.round(box.left + x), clientY: Math.round(box.top + y), bubbles: true, cancelable: true });
            ui.chartBox.dispatchEvent(event);
            await settle();
            return { caught: event.defaultPrevented, at: [event.clientX - box.left, event.clientY - box.top] };
          };
          scrollTo(0, 0);
          await set(control('chart-x'), 'jacobi');
          await set(control('chart-y'), 'stability');
          await set(control('family'), 'lyapunov');
          await set(control('libr'), '1');
          const p = ui.plot;
          const far = (k) => Math.hypot(ui.hits.px[k] - (p.left + p.right) / 2, ui.hits.py[k] - (p.top + p.bottom) / 2);
          let best = 0;
          for (let k = 1; k < ui.hits.members.length; k++) if (far(k) < far(best)) best = k;
          await set(control('member'), best);
          ui.chart.scrollIntoView({ block: 'center' });
          await settle();`);
        const seen = await run<{
          icon: (string | number | null)[];
          first: Look;
          scrolls: boolean;
          zoomed: Look;
          caught: boolean;
          pointer: number[];
          abscissa: Look;
          moved: string[];
          at: number[];
        }>(`
          const { ui } = catalogPage;
          const before = places();
          const out = { icon: [ui.home.querySelectorAll('svg.i-house').length, ui.home.textContent, ui.home.getAttribute('aria-label')], first: look() };
          const first = [ui.hits.px[0], ui.hits.py[0]];
          out.scrolls = !(await wheel(...first, 400)).caught;
          const turned = await wheel(...first, -400);
          out.caught = turned.caught;
          out.pointer = turned.at;
          out.zoomed = look();
          await wheel(out.zoomed.spot[0], ui.plot.bottom + 12, -400);
          out.abscissa = look();
          out.moved = moved(before);
          const { px, py } = ui.hits;
          const p = ui.plot;
          const places_ = [0.15, 0.5, 0.85].flatMap((u) => [0.15, 0.5, 0.85].map((v) => [p.left + u * (p.right - p.left), p.top + v * (p.bottom - p.top)]));
          const near = ([a, b]) => Math.min(...Array.from(px, (q, k) => Math.hypot(q - a, py[k] - b)));
          const empty = places_.reduce((a, b) => (near(b) > near(a) ? b : a));
          const box = ui.chart.getBoundingClientRect();
          out.at = [box.left + empty[0], box.top + empty[1], near(empty)];
          return out;`);
        expect(await errors()).toEqual([]);
        expect(seen.icon).toEqual([1, '', 'Reset view']);
        expect(seen.first.home).toBe(true);
        expect(seen.scrolls).toBe(false);
        expect(seen.caught).toBe(true);
        expect(seen.zoomed.home).toBe(false);
        for (const k of [0, 1]) expect(seen.zoomed.spot[k]! - seen.pointer[k]!).toBeCloseTo(Math.exp(0.8) * (seen.first.spot[k]! - seen.pointer[k]!), 1);
        expect(seen.zoomed.width / seen.first.width).toBeCloseTo(Math.exp(0.8), 3);
        expect(seen.zoomed.height / seen.first.height).toBeCloseTo(Math.exp(0.8), 3);
        expect(seen.abscissa.width / seen.zoomed.width).toBeCloseTo(Math.exp(0.8), 3);
        expect(seen.abscissa.height).toBeCloseTo(seen.zoomed.height, 3);
        expect(seen.abscissa.outside).toBe(0);
        expect(seen.moved).toEqual([]);
        expect(seen.at[2]).toBeGreaterThan(48);

        const [x, y] = seen.at as [number, number, number];
        if (phone) {
          await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
          await chrome.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 30, y: y + 20 }] });
          await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else {
          await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 30, y: y + 20, button: 'left', buttons: 1 });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + 30, y: y + 20, button: 'left', clickCount: 1 });
        }
        const dragged = await run<Look>(`await settle(); return look();`);
        expect(dragged.member).toBe(seen.abscissa.member);
        expect(dragged.spot[0]! - seen.abscissa.spot[0]!).toBeCloseTo(30, 0);
        expect(dragged.spot[1]! - seen.abscissa.spot[1]!).toBeCloseTo(20, 0);
        expect(dragged.width).toBeCloseTo(seen.abscissa.width, 3);

        if (!phone) {
          const other = await run<{ at: number[]; caught: boolean[] }>(`
            const { ui, slot } = catalogPage;
            const { px, py, members } = ui.hits;
            const p = ui.plot;
            const [a, b] = look().spot;
            const k = members.findIndex((m, k) => m !== slot.member && Math.hypot(px[k] - a, py[k] - b) > 60 && px[k] > p.left + 10 && px[k] < p.right - 10 && py[k] > p.top + 10 && py[k] < p.bottom - 10);
            const box = ui.chart.getBoundingClientRect();
            const caught = [['contextmenu', 2], ['mousedown', 1], ['mousedown', 0]].map(([type, button]) => {
              const event = new MouseEvent(type, { button, bubbles: true, cancelable: true });
              ui.chart.dispatchEvent(event);
              return event.defaultPrevented;
            });
            return { at: [box.left + px[k], box.top + py[k], box.left, box.top], caught };`);
          expect(other.caught).toEqual([true, true, false]);
          const [mx, my, left, top] = other.at as [number, number, number, number];
          await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: mx, y: my, button: 'middle', buttons: 4, clickCount: 1 });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mx + 30, y: my + 20, button: 'middle', buttons: 4 });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: mx + 30, y: my + 20, button: 'middle', clickCount: 1 });
          const panned = await run<Look>(`await settle(); return look();`);
          expect(panned.member).toBe(dragged.member);
          expect(panned.spot[0]! - dragged.spot[0]!).toBeCloseTo(30, 0);
          expect(panned.spot[1]! - dragged.spot[1]!).toBeCloseTo(20, 0);
          expect(panned.width).toBeCloseTo(dragged.width, 3);
          const right = async (dy: number): Promise<Look> => {
            await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: mx, y: my, button: 'right', buttons: 2, clickCount: 1 });
            await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mx + 25, y: my + dy, button: 'right', buttons: 2 });
            await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: mx + 25, y: my + dy, button: 'right', clickCount: 1 });
            return run<Look>(`await settle(); return look();`);
          };
          const closer = await right(-100);
          expect(closer.member).toBe(dragged.member);
          expect(closer.width / panned.width).toBeCloseTo(2, 3);
          expect(closer.height / panned.height).toBeCloseTo(2, 3);
          for (const [k, from] of [mx - left, my - top].entries()) expect(closer.spot[k]! - from).toBeCloseTo(2 * (panned.spot[k]! - from), 1);
          const farther = await right(100);
          expect(farther.width).toBeCloseTo(panned.width, 3);
          for (const k of [0, 1]) expect(farther.spot[k]!).toBeCloseTo(panned.spot[k]!, 1);
          expect(await errors()).toEqual([]);
        }

        if (phone) {
          const pinch = (d: number) => [
            { x: x - d, y, id: 0 },
            { x: x + d, y, id: 1 },
          ];
          await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pinch(30) });
          await chrome.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pinch(60) });
          await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          const pinched = await run<Look>(`await settle(); return look();`);
          expect(pinched.width / dragged.width).toBeCloseTo(2, 1);
          expect(pinched.height / dragged.height).toBeCloseTo(2, 1);
          expect(pinched.member).toBe(dragged.member);
        }

        const after = await run<{ deep: Look; keys: Look[]; home: Look; twice: boolean; family: boolean[] }>(`
          const { ui, view } = catalogPage;
          const key = async (k) => {
            ui.chart.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
            await settle();
            return look();
          };
          const out = {};
          await wheel(...look().spot, -2400);
          out.deep = look();
          out.keys = [await key('-'), await key('+')];
          ui.home.click();
          await settle();
          out.home = look();
          await key('+');
          ui.chart.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
          await settle();
          out.twice = ui.home.disabled;
          await key('+');
          out.family = [ui.home.disabled];
          await set(control('family'), 'halo');
          await set(control('libr'), '1');
          out.family.push(ui.home.disabled, JSON.stringify(view.window) === '{"x":[0,1],"y":[0,1]}');
          scrollTo(0, 0);
          return out;`);
        expect(await errors()).toEqual([]);
        expect(after.deep.marks[0]).toBeLessThan(seen.first.marks[0]!);
        expect(after.deep.outside).toBe(0);
        expect(after.keys[0]!.width / after.deep.width).toBeCloseTo(2 / 3, 3);
        expect(after.keys[1]!.width / after.keys[0]!.width).toBeCloseTo(3 / 2, 3);
        expect(after.home.home).toBe(true);
        expect(after.home.width).toBeCloseTo(seen.first.width, 3);
        expect(after.home.spot[0]).toBeCloseTo(seen.first.spot[0]!, 3);
        expect(after.home.marks[0]).toBe(seen.first.marks[0]);
        expect(after.twice).toBe(true);
        expect(after.family).toEqual([false, true, true]);
      });

      it('displays the family on the parameter panel as a line through its members, broken at a gap of the family and at a member left out by a filter', async () => {
        const seen = await run<{ apart: number; inside: boolean; clear: number; line: number; gap: number; filtered: number }>(`
          const { ui, slot } = catalogPage;
          await set(control('family'), 'halo');
          await set(control('libr'), '1');
          await set(control('branch'), 'N');
          await set(control('member'), 0);
          await set(control('chart-x'), 'x');
          await set(control('chart-y'), 'jacobi');
          ui.chart.scrollIntoView({ block: 'center' });
          await settle();
          const all = slot.members;
          const pieces = slot.branch.pieces;
          const spot = (i) => {
            const k = ui.hits.members.indexOf(i);
            return [ui.hits.px[k], ui.hits.py[k]];
          };
          const middle = (i, j) => [0, 1].map((n) => (spot(i)[n] + spot(j)[n]) / 2);
          const apart = (i, j) => Math.hypot(spot(i)[0] - spot(j)[0], spot(i)[1] - spot(j)[1]);
          const p = ui.plot;
          const far = (k) => Math.hypot(middle(all[k], all[k + 1])[0] - (p.left + p.right) / 2, middle(all[k], all[k + 1])[1] - (p.top + p.bottom) / 2);
          let k = 1;
          for (let n = 2; n < all.length - 3; n++) if (far(n) < far(k)) k = n;
          slot.branch.pieces = [all[k]];
          slot.members = all.filter((i) => i !== all[k + 2]);
          await set(control('chart-x'), 'x');
          const wheel = async (x, y) => {
            const box = ui.chart.getBoundingClientRect();
            ui.chartBox.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, clientX: Math.round(box.left + x), clientY: Math.round(box.top + y), bubbles: true, cancelable: true }));
            await settle();
          };
          for (let t = 0; t < 20 && apart(all[k], all[k + 1]) < 24; t++) await wheel(...middle(all[k], all[k + 1]));
          const g = ui.chart.getContext('2d');
          const around = ([x, y]) => {
            const data = g.getImageData(Math.floor(x * devicePixelRatio) - 1, Math.floor(y * devicePixelRatio) - 1, 3, 3).data;
            return Array.from({ length: 9 }, (_, n) => data.slice(4 * n, 4 * n + 4));
          };
          const painted = (i, j) => {
            const colors = [i, j].map((m) => around(spot(m))[4]);
            const opaque = around(middle(i, j)).filter((q) => q[3] >= 160);
            return Math.min(999, ...opaque.flatMap((q) => colors.map((c) => Math.hypot(q[0] - c[0], q[1] - c[1], q[2] - c[2]))));
          };
          const looked = [[all[k], all[k + 1]], [all[k - 1], all[k]], [all[k + 1], all[k + 3]]];
          const now = spot(slot.member);
          const out = {
            apart: apart(all[k], all[k + 1]),
            inside: looked.flat().every((i) => spot(i)[0] > p.left + 2 && spot(i)[0] < p.right - 2 && spot(i)[1] > p.top + 2 && spot(i)[1] < p.bottom - 2),
            clear: Math.min(...looked.map(([i, j]) => middle(i, j)).flatMap(([x, y]) => [Math.abs(x - now[0]), Math.abs(y - now[1]), Math.hypot(x - now[0], y - now[1]) - 10])),
            line: painted(...looked[0]),
            gap: painted(...looked[1]),
            filtered: painted(...looked[2]),
          };
          slot.branch.pieces = pieces;
          slot.members = all;
          ui.home.click();
          await set(control('chart-x'), 'x');
          scrollTo(0, 0);
          return out;`);
        expect(await errors()).toEqual([]);
        expect(seen.inside).toBe(true);
        expect(seen.clear).toBeGreaterThan(3);
        expect(seen.apart).toBeGreaterThan(12);
        expect(seen.line).toBeLessThan(40);
        expect(seen.gap).toBeGreaterThan(40);
        expect(seen.filtered).toBeGreaterThan(40);
      });

      it('displays a component of the initial state that differs only by round-off as one value, in the middle of its axis, under short ticks', async () => {
        const seen = await run<{ spots: number[][]; middle: number[]; ticks: string[][] }>(`
          const { ui } = catalogPage;
          const axes = [control('chart-x').value, control('chart-y').value];
          await set(control('family'), 'halo');
          await set(control('libr'), '1');
          await set(control('branch'), 'N');
          await set(control('chart-x'), 'vz');
          const g = CanvasRenderingContext2D.prototype;
          const fill = g.fillText;
          const texts = [];
          g.fillText = function (text, x, y, ...rest) {
            if (this.canvas === ui.chart) texts.push({ text: String(text), align: this.textAlign, y });
            return fill.call(this, text, x, y, ...rest);
          };
          await set(control('chart-y'), 'y');
          g.fillText = fill;
          const p = ui.plot;
          const out = {
            spots: Array.from(ui.hits.members, (_, k) => [ui.hits.px[k], ui.hits.py[k]]),
            middle: [(p.left + p.right) / 2, (p.top + p.bottom) / 2],
            ticks: [texts.filter((t) => t.align === 'center' && t.y === p.bottom + 6), texts.filter((t) => t.align === 'right')].map((ts) => ts.map((t) => t.text)),
          };
          await set(control('chart-x'), axes[0]);
          await set(control('chart-y'), axes[1]);
          return out;`);
        expect(await errors()).toEqual([]);
        expect(seen.spots.length).toBeGreaterThan(1);
        for (const spot of seen.spots) [0, 1].forEach((n) => expect(Math.abs(spot[n]! - seen.middle[n]!)).toBeLessThan(0.5));
        for (const texts of seen.ticks) {
          expect(texts.length).toBeGreaterThan(1);
          expect(new Set(texts).size).toBe(texts.length);
          for (const text of texts) expect(text.length).toBeLessThanOrEqual(6);
        }
      });

      it('shows no member in the readouts, the chart, the table, and the viewer while no member is in range, without moving a part', async () => {
        const seen = await run<{ before: unknown; empty: unknown; moved: string[]; after: unknown }>(`
          const { ui } = catalogPage;
          await openTable();
          const v = document.querySelector('tycho-viewer');
          let current = null;
          const draw = ui.panel.draw.bind(ui.panel);
          ui.panel.draw = (data) => { if (data !== undefined) current = data.current; return draw(data); };
          const shown = (id) => v.state.inputs?.[id] ?? v.scene.inputs[id].default;
          const look = () => ({
            readouts: ['jacobi', 'period', 'stability', 'source'].map((k) => ui.readouts.shadowRoot.querySelector('[data-key=' + k + '] b').textContent !== ''),
            current: current >= 0,
            selected: ui.table.selected !== null,
            viewer: [shown('show-member'), shown('show-family')],
          });
          catalogPage.ui.panel.draw();
          await settle();
          const before = look();
          const places0 = places();
          const sorted = Array.from(catalogPage.slot.branch.period).sort((a, b) => a - b);
          const gap = sorted.findIndex((p, i) => i > 0 && p > sorted[i - 1]);
          await bound('period', 0, (sorted[gap - 1] + sorted[gap]) / 2);
          await bound('period', 1, (sorted[gap - 1] + sorted[gap]) / 2);
          const empty = look();
          const moved = window.moved(places0);
          control('clear').click();
          await settle();
          return { before, empty, moved, after: look() };`);
        expect(await errors()).toEqual([]);
        const all = { readouts: [true, true, true, true], current: true, selected: true, viewer: [true, true] };
        expect(seen.before).toEqual(all);
        expect(seen.empty).toEqual({ readouts: [false, false, false, false], current: false, selected: false, viewer: [false, false] });
        expect(seen.moved).toEqual([]);
        expect(seen.after).toEqual(all);
      });

      it('filters the members by a range of the period', async () => {
        const filtered = await run<{ all: number; left: number; max: string; count: string; table: string; inside: boolean; after: number }>(`
          const { slot, ui } = catalogPage;
          const { branch } = slot;
          const all = slot.members.length;
          const periods = Array.from(branch.period).sort((a, b) => a - b);
          await bound('period', 0, periods[Math.floor(all / 2)]);
          const out = {
            all,
            left: slot.members.length,
            max: control('member').count - 1,
            count: ui.count.textContent,
            table: [ui.table.caption, ui.table.rows.length],
            inside: Array.from(slot.members).every((i) => branch.period[i] >= periods[Math.floor(all / 2)]),
          };
          control('clear').click();
          await settle();
          return { ...out, after: slot.members.length };`);
        expect(await errors()).toEqual([]);
        expect(filtered.left).toBeGreaterThan(0);
        expect(filtered.left).toBeLessThan(filtered.all);
        expect(filtered.max).toBe(filtered.left - 1);
        expect(filtered.count).toBe(`${filtered.left}/${filtered.all} in range`);
        expect(filtered.table).toEqual([`${filtered.left} members`, filtered.left]);
        expect(filtered.inside).toBe(true);
        expect(filtered.after).toBe(filtered.all);
      });

      it('keeps the boxes, the tracks, and the histograms of the filters in place when the units are switched, and applies the value that a box shows', async () => {
        const seen = await run<{ before: number[][]; after: number[][]; shown: string; applied: number; widths: string[] }>(`
          const { slot } = catalogPage;
          control('filters').click();
          await settle();
          const sliders = [...document.querySelectorAll('#filters tycho-slider')];
          const look = () => sliders.flatMap((s) => [...s.shadowRoot.querySelectorAll('.box, .rail'), s.querySelector('.bins')].map((e) => {
            const r = e.getBoundingClientRect();
            return [Math.round(r.left * 100) / 100, Math.round(r.width * 100) / 100];
          }));
          const before = look();
          document.querySelector('#units input[value=km]').click();
          await settle();
          const after = look();
          document.querySelector('#units input[value=du]').click();
          await settle();
          const [lo, hi] = slot.branch.extent('jacobi');
          await bound('jacobi', 0, lo + (hi - lo) * 0.123456);
          const box = document.querySelector('tycho-slider[name=jacobi]').shadowRoot.querySelector('.box.low');
          const out = { before, after, shown: box.value, applied: slot.ranges.jacobi[0] };
          control('clear').click();
          await settle();
          const start = control('family').value;
          const texts = [];
          for (const family of [...control('family').options].map((o) => o.value)) {
            await set(control('family'), family);
            for (const name of ['period', 'jacobi', 'stability'])
              texts.push(name + ' ' + [...document.querySelector('tycho-slider[name=' + name + ']').shadowRoot.querySelectorAll('.box')].map((b) => b.value.replace(/[^0-9]/g, '').replace(/^0+/, '').length).join(' '));
          }
          await set(control('family'), start);
          out.widths = [...new Set(texts)].sort();
          return out;`);
        expect(await errors()).toEqual([]);
        expect(seen.after).toEqual(seen.before);
        expect(seen.applied).toBe(Number(seen.shown.replace('−', '-')));
        for (const w of seen.widths) expect(new Set(w.split(' ').slice(1)).size, w).toBe(1);
      });

      it('keeps the bounds of a filter when the units are switched and another bound is edited', async () => {
        const kept = await run<{
          period: number;
          one: number;
          all: number;
          set: number[];
          shown: string[];
          after: number;
          ranges: number[];
          low: number | null;
          back: number;
        }>(`
          const { slot } = catalogPage;
          const { branch } = slot;
          const units = async (id) => {
            document.querySelector('#units input[value=' + id + ']').click();
            await settle();
          };
          const period = branch.period[Math.floor(branch.count / 3)];
          await bound('period', 0, period);
          await bound('period', 1, period);
          const one = slot.members.length;
          const set = Array.from(slot.ranges.period);
          await units('km');
          const shown = [...document.querySelector('tycho-slider[name=period]').shadowRoot.querySelectorAll('.box')].map((b) => b.value);
          await bound('stability', 1, 1e9);
          const after = slot.members.length;
          const ranges = Array.from(slot.ranges.period);
          await bound('period', 0, 0);
          const low = slot.ranges.period?.[0] ?? null;
          await units('du');
          for (const [parameter, side] of [['period', 0], ['period', 1], ['stability', 1]]) await bound(parameter, side, '');
          return { period, one, all: branch.count, set, shown, after, ranges, low, back: slot.members.length };`);
        expect(await errors()).toEqual([]);
        expect(kept.one).toBeLessThan(kept.all);
        expect(kept.set[0]).toBe(kept.set[1]);
        expect(Math.abs(kept.set[0] - kept.period)).toBeLessThan(1e-3 * kept.period);
        expect(Number(kept.shown[0])).not.toBe(kept.period);
        expect(kept.shown[0]).toBe(kept.shown[1]);
        expect(kept.after).toBe(kept.one);
        expect(kept.ranges).toEqual(kept.set);
        expect(kept.low).toBeNull();
        expect(kept.back).toBeGreaterThan(1);
      });

      it('switches the units of the axes, the readouts, the filters, the table, and the files', async () => {
        const km = await run<{
          calls: string[];
          unit: string;
          ratio: number;
          length: number;
          period: string;
          filter: string;
          head: string;
          x0: number;
          moved: string[];
          titles: string[];
        }>(`
          const { slot, ui } = catalogPage;
          const v = document.querySelector('tycho-viewer');
          const before = places();
          __calls.length = 0;
          document.querySelector('#units input[value=km]').click();
          await settle();
          const { branch, member } = slot;
          const drawn = __calls.at(-1).arrays['orbit/positions'].data[0];
          const out = {
            calls: __calls.map((c) => c.name),
            unit: v.scene.frames.rotating.unit,
            ratio: drawn / branch.state[6 * member],
            length: branch.system.lunit,
            period: ui.readouts.shadowRoot.querySelector('[data-key=period]').textContent,
            filter: ui.filters.period.slider.label,
            head: catalogPage.ui.table.columns.map((c) => c.label).join(' '),
            x0: branch.state[0],
            moved: moved(before),
            titles: [],
          };
          const fill = CanvasRenderingContext2D.prototype.fillText;
          CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) {
            out.titles.push(String(text));
            return fill.call(this, text, ...rest);
          };
          const axes = [control('chart-x').value, control('chart-y').value];
          for (const [x, y] of [['x', 'vx'], ['z', 'vz'], axes]) {
            await set(control('chart-x'), x);
            await set(control('chart-y'), y);
          }
          CanvasRenderingContext2D.prototype.fillText = fill;
          return out;`);
        expect(await errors()).toEqual([]);
        expect(km.calls.at(-1)).toBe('loadArrays');
        expect(km.unit).toBe('km');
        expect(km.ratio).toBeCloseTo(km.length, 6);
        expect(km.period).toMatch(/^T \[days\]\s*[\d.]+$/);
        expect(km.filter).toBe('Period, T [days]');
        expect(km.head).toContain('x₀ [km]');
        for (const title of ['Initial x, x₀ [km]', 'Initial x-velocity, ẋ₀ [km/s]', 'Initial z, z₀ [km]', 'Initial z-velocity, ż₀ [km/s]'])
          expect(km.titles).toContain(title);
        expect(km.moved).toEqual([]);

        const plain = await run<{ unit: string; period: string; head: string }>(`
          const { ui } = catalogPage;
          document.querySelector('#units input[value=du]').click();
          await settle();
          return {
            unit: document.querySelector('tycho-viewer').scene.frames.rotating.unit,
            period: ui.readouts.shadowRoot.querySelector('[data-key=period]').textContent,
            head: catalogPage.ui.table.columns.map((c) => c.label).join(' '),
          };`);
        expect(await errors()).toEqual([]);
        expect(plain.unit).toBe('DU');
        expect(plain.period).toMatch(/^T \[TU\]\s*[\d.]+$/);
        expect(plain.head).toContain('x₀ [DU]');
      });

      it('names the source of a member that was added, and makes the member of a row of the Table current when the row is clicked', async () => {
        const made = await run<{ source: string; current: number; selected: string | null; gray: boolean }>(`
          const { slot, ui } = catalogPage;
          slot.branch.source[5] = 1;
          await openTable();
          await set(control('member'), 5);
          const source = ui.readouts.shadowRoot.querySelector('[data-key=source] b').textContent;
          const id = String(slot.members[2]);
          ui.table.shadowRoot.querySelector('tr[data-id="' + id + '"] td:nth-child(2)').click();
          await settle();
          const row = ui.table.shadowRoot.querySelector('tr[data-id="' + id + '"]');
          slot.branch.source[5] = 0;
          return {
            source,
            current: slot.member,
            selected: ui.table.selected,
            gray: row.classList.contains('sel') && getComputedStyle(row.firstElementChild).boxShadow.includes('inset'),
          };`);
        expect(await errors()).toEqual([]);
        expect(made.source).toBe('DyLAN');
        expect(String(made.current)).toBe(made.selected);
        expect(made.gray).toBe(true);
      });

      it('colors the family and the chosen orbit by the chosen parameter, with one colorbar that is titled as the parameter', async () => {
        interface Color {
          parameter?: string;
          colormap?: string[];
          range?: number[];
        }
        const colors = await run<
          { by: string; color: Color; bold: Color; label: string; boldLabel: string; value: number; boldValue: number; bars: number; moved: string[] }[]
        >(`
          const v = document.querySelector('tycho-viewer');
          const shown = (e) => e.getClientRects().length > 0;
          const before = places();
          const out = [];
          for (const by of ['period', 'stability', 'jacobi']) {
            await set(control('color'), by);
            const layer = v.scene.panels.rotating.layers.find((l) => l.kind === 'trajectories' && l.sets.set === 'family');
            const bold = v.scene.panels.rotating.layers.find((l) => l.kind === 'trajectories' && l.sets.set === 'orbit' && l.reveal === undefined);
            const sent = __calls.findLast((c) => c.arrays['orbit/value']).arrays['orbit/value'];
            out.push({
              by,
              color: layer.color,
              bold: bold.color,
              label: v.scene.trajectory_sets.family.parameters.value.label,
              boldLabel: v.scene.trajectory_sets.orbit.parameters.value.label,
              value: catalogPage.coloring().value(catalogPage.slot.member),
              boldValue: sent[0],
              bars: [...v.shadowRoot.querySelectorAll('.cbars')].filter(shown).length,
              moved: moved(before),
            });
          }
          return out;`);
        expect(await errors()).toEqual([]);
        for (const c of colors) {
          expect(c.color.parameter).toBe('value');
          expect(c.color.colormap).toEqual(['#30123b', '#4662d7', '#36aaf9', '#1ae4b6', '#72fe5e', '#c7ef34', '#fabb39', '#f66b19', '#cb2a04', '#7a0403']);
          expect(c.bold).toBeUndefined();
          expect(c.boldLabel).toBe(c.label);
          expect(c.boldValue).toBe(c.value);
          expect(c.bars).toBe(1);
          expect(c.moved).toEqual([]);
        }
        expect(colors.map((c) => c.label.replace('log₁₀ s', 'S'))).toEqual(['T [TU]', 'Stability index', 'C']);
        expect(new Set(colors.map((c) => JSON.stringify(c.color.range))).size).toBe(3);
      });

      it('opens the units, the coloring, the number of orbits, and the bodies over the page from the cog, without moving the page', async () => {
        const seen = await run<{
          closed: boolean;
          open: boolean;
          inside: boolean;
          moved: string[];
          outside: boolean;
          escaped: boolean;
          expanded: string[];
          cog: (string | number | null)[];
          labels: string[];
        }>(`
          scrollTo(0, 0);
          const panel = document.querySelector('#settings');
          const toggle = control('settings');
          const shown = () => panel.getClientRects().length > 0;
          const closed = !shown();
          const before = places();
          const expanded = [toggle.getAttribute('aria-expanded')];
          toggle.click();
          await settle();
          const r = panel.getBoundingClientRect();
          const out = {
            closed,
            open: shown(),
            inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
            moved: moved(before),
            cog: [toggle.querySelectorAll('svg.i-settings').length, toggle.textContent, toggle.getAttribute('aria-label')],
            labels: [...panel.querySelectorAll('.name')].map((e) => e.textContent),
          };
          expanded.push(toggle.getAttribute('aria-expanded'));
          document.querySelector('#stage').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
          out.outside = !shown();
          toggle.click();
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
          out.escaped = !shown();
          return { ...out, expanded };`);
        expect(await errors()).toEqual([]);
        expect(seen).toEqual({
          closed: true,
          open: true,
          inside: true,
          moved: [],
          outside: true,
          escaped: true,
          expanded: ['false', 'true'],
          cog: [1, '', 'Settings'],
          labels: ['Units', 'Colormap variable', 'Number of orbits', 'Bodies'],
        });
      });

      it('displays the Earth and the Moon at their true size with their maps, and the near side of the Moon toward the Earth, until a switch in the settings turns them off, which moves nothing', async () => {
        const seen = await run<{
          checked: boolean[];
          trueSize: string[][];
          spheres: number[][];
          moved: string[][];
          label: string;
          maps: string[];
          textures: string[];
          primary: (string | number)[];
          secondary: (string | number)[];
          fixed: { parent: string; origin: number[]; rotation: { axis: string; angle: number } };
          radii: number[];
        }>(`
          scrollTo(0, 0);
          const v = document.querySelector('tycho-viewer');
          control('settings').click();
          await settle();
          const bodies = control('bodies');
          const row = bodies.closest('label');
          const trueSize = () => v.scene.panels.rotating.layers.filter((l) => l.true_size).map((l) => l.body);
          const spheres = async () => {
            const draws = [...v.renderer.panels.values()].flatMap((p) => [...p.draws.values()].filter((d) => d.trueSize));
            await Promise.all(draws.map((d) => d.ready.then(() => d.mapsReady())));
            return [draws.length, draws.filter((d) => d.sphere.sphere.visible && d.sphere.uniforms.map.value === null).length];
          };
          const before = places();
          const out = { checked: [bodies.checked], trueSize: [trueSize()], spheres: [await spheres()], moved: [] };
          for (let k = 0; k < 2; k++) {
            row.click();
            await settle();
            out.checked.push(bodies.checked);
            out.trueSize.push(trueSize());
            out.spheres.push(await spheres());
            out.moved.push(moved(before));
          }
          out.label = row.textContent;
          out.maps = Object.keys(__calls.filter((c) => c.name === 'loadArrays').at(-1).arrays).filter((n) => /^[0-9a-f]{64}$/.test(n));
          out.textures = ['Earth', 'Moon'].map((name) => catalogPage.catalog.meta.bodies[name].texture);
          const { primary, secondary } = v.scene.bodies;
          out.primary = [primary.frame, primary.texture, primary.portrait.longitude];
          out.secondary = [secondary.frame, secondary.texture, ...secondary.position];
          out.fixed = v.scene.frames[secondary.frame];
          const s = catalogPage.catalog.system(catalogPage.slot.record.system);
          out.radii = [primary.radius * s.lunit / s.radius_primary, secondary.radius * s.lunit / s.radius_secondary, s.mass_ratio];
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
          await settle();
          return out;`);
        expect(await errors()).toEqual([]);
        expect(seen.checked).toEqual([true, false, true]);
        expect(seen.trueSize).toEqual([['primary', 'secondary'], [], ['primary', 'secondary']]);
        expect(seen.spheres).toEqual([
          [2, 0],
          [0, 0],
          [2, 0],
        ]);
        expect(seen.moved).toEqual([[], []]);
        expect(seen.label).toBe('Show bodies');
        expect(seen.maps).toEqual(seen.textures);
        expect(seen.primary).toEqual(['rotating', seen.textures[0], -Math.PI / 2]);
        expect(seen.secondary).toEqual(['secondary-fixed', seen.textures[1], 0, 0, 0]);
        const mu = seen.radii[2]!;
        expect(seen.fixed.parent).toBe('rotating');
        expect(seen.fixed.origin[0]).toBeCloseTo(1 - mu, 12);
        expect(seen.fixed.rotation).toEqual({ axis: 'z', angle: Math.PI });
        expect(seen.radii[0]).toBeCloseTo(1, 12);
        expect(seen.radii[1]).toBeCloseTo(1, 12);
      });

      it('has no setting for the bifurcations under the cog, and hides the period-triplings and -quadruplings in the legend of the chart at first', async () => {
        const seen = await run<{ setting: boolean; hidden: string[] }>(`
          return {
            setting: control('tripling') !== null || document.querySelector('#settings [data-field=tripling]') !== null,
            hidden: catalogPage.ui.panel.legend.entries.filter((e) => e.hidden).map((e) => e.id),
          };`);
        expect(seen).toEqual({ setting: false, hidden: ['tripling', 'quadrupling'] });
      });

      it('closes the filters at first, and opens them from their title, with the count beside it only while they are open', async () => {
        await open(width, height, phone);
        const seen = await run<{
          shown: number[];
          clear: string[];
          count: string[];
          counted: string[];
          expanded: (string | null)[];
          labels: string[];
          axes: string[];
          moved: string[];
        }>(`
          const toggle = control('filters');
          const visible = () => [...document.querySelectorAll('#filters tycho-slider')].flatMap((s) => [...s.shadowRoot.querySelectorAll('.box, .thumb')]).filter((e) => e.getClientRects().length > 0).length;
          const clear = () => getComputedStyle(control('clear')).visibility;
          const counted = () => getComputedStyle(catalogPage.ui.count).visibility;
          const head = () => JSON.stringify([...document.querySelectorAll('#filters header > *')].map((e) => e.getBoundingClientRect()));
          const out = { shown: [visible()], clear: [clear()], counted: [counted()], count: [catalogPage.ui.count.textContent], expanded: [toggle.getAttribute('aria-expanded')] };
          const before = head();
          toggle.click();
          await settle();
          out.moved = head() === before ? [] : ['head'];
          out.shown.push(visible());
          out.clear.push(clear());
          out.counted.push(counted());
          out.count.push(catalogPage.ui.count.textContent);
          out.expanded.push(toggle.getAttribute('aria-expanded'));
          out.labels = [...document.querySelectorAll('#filters tycho-slider')].map((s) => s.shadowRoot.querySelector('.label').textContent);
          out.axes = [...document.querySelectorAll('#chart label')].map((e) => e.textContent);
          return out;`);
        expect(await errors()).toEqual([]);
        expect(seen.shown).toEqual([0, 12]);
        expect(seen.clear).toEqual(['hidden', 'visible']);
        expect(seen.counted).toEqual(['hidden', 'visible']);
        expect(seen.moved).toEqual([]);
        expect(seen.count[0]).toMatch(/^(\d+)\/\1 in range$/);
        expect(seen.count[1]).toBe(seen.count[0]);
        expect(seen.expanded).toEqual(['false', 'true']);
        expect(seen.labels).toEqual(['Period, T [TU]', 'Jacobi constant, C', 'Stability index']);
        expect(seen.axes).toEqual(['Ordinate', 'Abscissa']);
      });

      it('hides the Table at first, and docks it at the bottom right corner of the viewer at the current member from the Table button, which moves nothing', async () => {
        await open(width, height, phone);
        const seen = await run<{
          shown: (boolean | null)[];
          pressed: (string | null)[];
          labels: string[];
          selected: string | null;
          member: number;
          inSight: boolean;
          docked: boolean;
          rows: number;
          number: (string | undefined)[];
          moved: string[][];
        }>(`
          const { slot, ui } = catalogPage;
          const v = document.querySelector('tycho-viewer');
          await set(control('member'), Math.floor(slot.members.length * 0.7));
          const toggle = document.querySelector('tycho-viewer').toolStrip.button('table');
          const before = places();
          const out = { shown: [v.tableShown()], pressed: [toggle.getAttribute('aria-pressed')], moved: [] };
          toggle.click();
          await settle();
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          out.shown.push(v.tableShown());
          out.pressed.push(toggle.getAttribute('aria-pressed'));
          out.moved.push(moved(before));
          out.labels = ui.table.columns.map((c) => c.label);
          out.selected = ui.table.selected;
          out.member = slot.member;
          const t = ui.table.getBoundingClientRect();
          const area = v.shadowRoot.querySelector('.panel-area').getBoundingClientRect();
          const end = document.querySelector('#status').assignedSlot.parentElement;
          const floor = end.parentElement === v.shadowRoot.querySelector('.panel-area') ? end.getBoundingClientRect().top - 6 : area.bottom;
          out.docked = ui.table.getAttribute('dock') === 'bottom' && Math.abs(t.bottom - floor) < 2 && Math.abs(t.right - area.right) < 2 && t.left >= area.left - 1;
          const row = ui.table.shadowRoot.querySelector('tr.sel')?.getBoundingClientRect();
          const scroller = ui.table.shadowRoot.querySelector('.sc').getBoundingClientRect();
          out.inSight = row !== undefined && row.top >= scroller.top - 1 && row.bottom <= scroller.bottom + 1;
          out.rows = ui.table.shadowRoot.querySelectorAll('tbody tr[data-id]').length;
          out.number = [ui.table.shadowRoot.querySelector('tr.sel > :first-child')?.textContent, control('member').shadowRoot.querySelector('.count').shadowRoot.querySelector('span').textContent.split(' ')[1]];
          toggle.click();
          await settle();
          out.shown.push(v.tableShown());
          out.pressed.push(toggle.getAttribute('aria-pressed'));
          out.moved.push(moved(before));
          return out;`);
        expect(await errors()).toEqual([]);
        expect(seen.shown).toEqual([false, true, false]);
        expect(seen.pressed).toEqual(['false', 'true', 'false']);
        expect(seen.number[0]).toBe(seen.number[1]);
        expect(seen.number[0]).toMatch(/^\d+$/);
        expect(seen.labels).toEqual([
          'member',
          'x₀ [DU]',
          'y₀ [DU]',
          'z₀ [DU]',
          'ẋ₀ [DU/TU]',
          'ẏ₀ [DU/TU]',
          'ż₀ [DU/TU]',
          'C',
          'T [TU]',
          'stability',
          'source',
        ]);
        expect(seen.selected).toBe(String(seen.member));
        expect(seen.inSight).toBe(true);
        expect(seen.docked).toBe(true);
        expect(seen.rows).toBeGreaterThan(0);
        expect(seen.moved).toEqual([[], []]);
      });

      it('writes the detailed information with tycho-readouts in fixed formats, with each unit in square brackets after its label, and keeps every part in place when the units change', async () => {
        const seen = await run<{ grids: number; terms: string[][]; values: string[][]; moved: string[]; dashes: string[] }>(`
          const about = document.querySelector('button[name=about]');
          if (about.getAttribute('aria-expanded') !== 'true') about.click();
          await set(control('family'), 'halo');
          await set(control('libr'), '1');
          await settle();
          const grids = [...document.querySelectorAll('#details tycho-readouts')];
          const cells = () => grids.flatMap((g) => [...g.shadowRoot.querySelectorAll('div, dt, dd, b')]);
          const box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top + scrollY, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(' '); };
          const parts = () =>
            [...document.querySelectorAll('#about *:not(tycho-readouts *)'), ...cells()].map((e, k) => k + ' ' + e.tagName + (e.tagName === 'DT' ? ' ' + e.textContent : '') + ': ' + box(e));
          const labelChanged = (p, k) => p.startsWith(k + ' DT ') && p.split(': ')[0] !== before[k].split(': ')[0];
          const terms = () => grids.flatMap((g) => [...g.shadowRoot.querySelectorAll('dt')].map((e) => e.textContent.trim()));
          const values = () => grids.flatMap((g) => [...g.shadowRoot.querySelectorAll('dd')].map((e) => e.textContent));
          const units = async (id) => {
            document.querySelector('#units input[value=' + id + ']').click();
            await settle();
          };
          const before = parts();
          const out = { grids: grids.length, terms: [terms()], values: [values()], moved: [] };
          await units('km');
          out.terms.push(terms());
          out.values.push(values());
          out.moved.push(...parts().filter((p, k) => p !== before[k] && !labelChanged(p, k)).map((p) => 'km ' + p));
          await units('du');
          out.moved.push(...parts().filter((p, k) => p !== before[k]).map((p) => 'du ' + p));
          out.dashes = [...document.querySelectorAll('#details dd')].map((e) => e.textContent);
          return out;`);
        expect(await errors()).toEqual([]);
        expect(seen.grids).toBe(2);
        expect(seen.dashes).toEqual([]);
        const [du, km] = seen.terms as [string[], string[]];
        expect(du).toContain('L1 (x, y) [DU]');
        expect(km).toContain('L1 (x, y) [km]');
        expect(du).toContain('Period, T [TU]');
        expect(km).toContain('Period, T [days]');
        expect(du).toContain('DU [km]');
        for (const values of seen.values) for (const value of values) expect(value).not.toMatch(/ (km|s|d|days|TU|DU)$/);
        expect(seen.values[0]!.map((v) => v.length)).toEqual(seen.values[1]!.map((v) => v.length));
        expect(seen.moved).toEqual([]);
      });

      it('closes the detailed information at first, and points the chevron of a title right while its part is closed and down while it is open', async () => {
        await open(width, height, phone);
        const seen = await run<{
          names: string[];
          label: string | null;
          shown: boolean[];
          expanded: (string | null)[];
          turns: string[][];
          sizes: boolean[];
          credits: string[];
          links: (string | null)[][];
        }>(`
          const toggles = [...document.querySelectorAll('.disclosure')];
          const about = document.querySelector('button[name=about]');
          const details = document.querySelector('#details');
          const turn = (t) => getComputedStyle(t.querySelector('svg.i-chevronRight')).transform;
          const box = (t) => JSON.stringify(t.getBoundingClientRect().toJSON(), ['width', 'height']);
          const out = { names: toggles.map((t) => t.name), label: about.textContent, shown: [details.getClientRects().length > 0], expanded: [about.getAttribute('aria-expanded')], turns: [toggles.map(turn)] };
          const before = toggles.map(box);
          for (const t of toggles) t.click();
          await settle();
          out.shown.push(details.getClientRects().length > 0);
          out.expanded.push(about.getAttribute('aria-expanded'));
          out.turns.push(toggles.map(turn));
          out.sizes = toggles.map((t, k) => box(t) === before[k]);
          out.credits = [...details.querySelectorAll('.credits p')].map((p) => p.textContent);
          out.links = [...details.querySelectorAll('.credits a')].map((a) => [a.textContent, a.getAttribute('href')]);
          for (const t of toggles) t.click();
          await settle();
          out.shown.push(details.getClientRects().length > 0);
          return out;`);
        expect(await errors()).toEqual([]);
        expect(seen.names).toEqual(['filters', 'about']);
        expect(seen.label).toBe('Detailed information');
        expect(seen.shown).toEqual([false, true, false]);
        expect(seen.expanded).toEqual(['false', 'true']);
        expect(seen.turns).toEqual([Array(2).fill('none'), Array(2).fill('matrix(0, 1, -1, 0, 0, 0)')]);
        expect(seen.sizes).toEqual([true, true]);
        expect(seen.credits).toHaveLength(4);
        expect(seen.credits[0]).toBe('The data are taken from the Three-Body Periodic Orbit Catalog of NASA/JPL Solar System Dynamics.');
        const continued = ' Some families were continued beyond the limits of the JPL database using pydylan.';
        const added = seen.credits[1]!.endsWith(continued);
        expect(seen.credits[1]!.slice(0, added ? -continued.length : undefined)).toMatch(
          /^The data of JPL are changed in this page\. The members are those of release \d{4}\.\d{2} of the catalog of TyCHO, in which the members that do not close are left out\.$/,
        );
        expect(seen.credits[2]).toBe(
          'The maps of the bodies are made from works of NASA, JPL, the USGS, and the PDS, credited in the third-party notices of TyCHO.',
        );
        expect(seen.credits[3]).toBe('NASA, Caltech, and JPL do not endorse this page.');
        expect(seen.links).toEqual([
          ['Three-Body Periodic Orbit Catalog', 'https://ssd.jpl.nasa.gov/tools/periodic_orbits.html'],
          ...(added ? [['pydylan', 'https://github.com/beeson-group/pydylan']] : []),
          ['third-party notices of TyCHO', 'https://github.com/beeson-group/tycho/blob/main/THIRD_PARTY_NOTICES.md#maps-of-bodies'],
        ]);
      });

      it('writes C, T, the stability index, and the source under the slider and the mass ratio in the detailed information in fixed formats, and the libration points without subscripts', async () => {
        const seen = await run<{
          terms: string[];
          mu: string;
          system: string[];
          nu: string;
          stability: number;
          c: string;
          ratio: number;
          about: string;
          points: string[];
          x: string;
          head: string;
        }>(`
          const { slot } = catalogPage;
          await set(control('family'), 'halo');
          await set(control('libr'), '1');
          return {
            terms: [...catalogPage.ui.readouts.shadowRoot.querySelectorAll('dt')].map((e) => e.textContent.trim()),
            mu: catalogPage.ui.aboutSystem.shadowRoot.querySelector('[data-key=mu] dd').textContent,
            system: [...catalogPage.ui.aboutSystem.shadowRoot.querySelectorAll('dt')].map((e) => e.textContent.trim()),
            nu: catalogPage.ui.readouts.shadowRoot.querySelector('[data-key=stability] dd').textContent,
            stability: slot.branch.member(slot.member).stability,
            c: catalogPage.ui.readouts.shadowRoot.querySelector('[data-key=jacobi] dd').textContent,
            ratio: slot.branch.system.mass_ratio,
            about: [document.querySelector('#about'), ...[...document.querySelectorAll('#about tycho-readouts')].map((g) => g.shadowRoot)].map((e) => e.textContent).join(' '),
            points: [...control('libr').options].map((o) => o.textContent),
            x: [...control('chart-x').options].find((o) => o.value === 'x').textContent,
            head: catalogPage.ui.table.columns.map((c) => c.label).join(' '),
          };`);
        expect(await errors()).toEqual([]);
        expect(seen.terms).toEqual(['C', 'T [TU]', 'stability', 'source']);
        expect(seen.system[0]).toBe('μ');
        expect(seen.nu).toMatch(/^\d\.\d{4}e[+−]\d{2}$/);
        expect(Number(seen.nu) / seen.stability).toBeCloseTo(1, 4);
        expect(Number(seen.mu)).toBeCloseTo(seen.ratio, 10);
        expect(seen.mu).toMatch(/^0\.\d{10}$/);
        expect(seen.c).toMatch(/^[\u2007\u2012]\d\.\d{8}$/);
        expect(seen.about).not.toContain('mass ratio');
        expect(seen.about).toContain('L1 (x, y)');
        expect(seen.points.length).toBeGreaterThan(0);
        for (const point of seen.points) expect(point).toMatch(/^L[1-5]$/);
        expect(seen.x).toBe('x₀');
        expect(seen.head).toContain('ẋ₀ [DU/TU]');
      });

      it('keeps every part of the first screen in its place when the family or the member changes', async () => {
        const moves = await run<string[]>(`
          const before = places();
          const out = [];
          for (const [family, libr] of [['vertical', '5'], ['lyapunov', '1'], ['halo', '1']]) {
            await set(control('family'), family);
            await set(control('libr'), libr);
            for (const at of [0, control('member').count - 1]) {
              await set(control('member'), at);
              out.push(...moved(before).map((place) => family + ' ' + at + ': ' + place));
            }
          }
          return out;`);
        expect(await errors()).toEqual([]);
        expect(moves).toEqual([]);
      });

      it('shows the source DyLAN of a member whole', async () => {
        const whole = await run<boolean>(`
          const g = catalogPage.ui.readouts;
          g.set('source', 'DyLAN');
          const b = g.shadowRoot.querySelector('[data-key=source] b');
          const range = document.createRange();
          range.selectNodeContents(b);
          return range.getBoundingClientRect().width <= b.getBoundingClientRect().width + 0.5;`);
        expect(whole).toBe(true);
      });

      if (phone)
        it('opens an explanation by a tap on its info icon, which is a target of at least 24 px', async () => {
          const info = await run<{ coarse: boolean; x: number; y: number; tip: string }>(`
            const i = catalogPage.ui.readouts.shadowRoot.querySelector('[data-key=source] tycho-info');
            i.scrollIntoView({ block: 'center' });
            const r = i.getBoundingClientRect();
            return { coarse: matchMedia('(pointer: coarse)').matches, x: r.left + r.width / 2, y: r.top + r.height / 2, tip: i.getAttribute('text') };`);
          expect(info.coarse).toBe(true);
          expect(info.tip).toContain('DyLAN');
          const tip = () =>
            run<{ hidden: boolean; text: string; inside: boolean }>(`
            const t = document.querySelector('#tycho-tip');
            const r = t.getBoundingClientRect();
            return { hidden: t.hidden, text: t.textContent, inside: t.hidden || (r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight) };`);
          await press(info.x + 10, info.y, true);
          expect(await tip()).toEqual({ hidden: false, text: info.tip, inside: true });
          await press(info.x, info.y, true);
          expect((await tip()).hidden).toBe(true);
          expect(await errors()).toEqual([]);
        });
      else
        it('shows an explanation while the pointer of a mouse is over its info icon, and not over the label beside it', async () => {
          const at = await run<{ icon: number[]; label: number[]; tip: string; away: number[] }>(`
            scrollTo(0, 0);
            const pair = catalogPage.ui.readouts.shadowRoot.querySelector('[data-key=source]');
            const middle = (e) => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
            return { icon: middle(pair.querySelector('tycho-info')), label: middle(pair.querySelector('dt span')), tip: pair.querySelector('tycho-info').getAttribute('text'), away: middle(document.querySelector('#stage')) };`);
          const tip = () =>
            run<{ hidden: boolean; text: string }>(
              `const t = document.querySelector('#tycho-tip'); return { hidden: t.hidden, text: t.hidden ? '' : t.textContent };`,
            );
          const move = (to: number[]) => chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: to[0], y: to[1] });
          await move(at.label);
          expect((await tip()).hidden).toBe(true);
          await move(at.icon);
          expect(await tip()).toEqual({ hidden: false, text: at.tip });
          await press(at.icon[0]!, at.icon[1]!, false);
          expect((await tip()).hidden).toBe(false);
          await move(at.away);
          expect((await tip()).hidden).toBe(true);
          const below = await run<number[]>(`
            const toggle = document.querySelector('button[name=about]');
            if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
            const i = document.querySelector('#about [aria-label=Family] tycho-readouts').shadowRoot.querySelector('tycho-info');
            i.scrollIntoView({ block: 'center' });
            await settle();
            const r = i.getBoundingClientRect();
            return [r.left + r.width / 2, r.top + r.height / 2];`);
          await move(below);
          expect((await tip()).text).toContain('Members displayed');
          await move(at.away);
          expect(await errors()).toEqual([]);
        });

      if (phone)
        it('has the viewer under the menus in one column, and controls of the size of a finger', async () => {
          const at = await run<{ order: number[]; wide: string[]; small: string[] }>(`
            const top = (s) => document.querySelector(s).getBoundingClientRect().top + scrollY;
            const shown = (e) => e.getClientRects().length > 0;
            const controls = [...document.querySelectorAll('select, button:not(.info), input[type=range], input[type=number], .segmented label')].filter((e) => !e.closest('tbody'));
            return {
              order: ['#title', '#menus', '#stage', '#member', '#chart', '#filters', '#about'].map(top),
              wide: ['#title', '#menus', '#stage', '#member', '#chart', '#filters'].filter((s) => document.querySelector(s).getBoundingClientRect().width < innerWidth - 1),
              small: controls.filter((e) => shown(e) && e.getBoundingClientRect().height < 36).map((e) => e.outerHTML.slice(0, 80)),
            };`);
          expect(at.order).toEqual([...at.order].sort((a, b) => a - b));
          expect(at.wide).toEqual([]);
          expect(at.small).toEqual([]);
        });
      else
        it('has the viewer on the left under the header of tycho.observer, and the form, the member, and the parameter panel in one column on its right, in the first screen', async () => {
          await open(width, height, phone);
          const at = await run<{
            outside: string[];
            table: number;
            left: Record<string, number>;
            top: Record<string, number>;
            viewer: number[];
            observer: number;
            overflow: number;
          }>(`
            const r = (s) => document.querySelector(s).getBoundingClientRect();
            const parts = ['#title', '#menus', '#filters', '#stage', '#member', '#chart'];
            return {
              outside: parts.filter((s) => r(s).top < 0 || r(s).bottom > innerHeight + 1 || r(s).left < 0 || r(s).right > innerWidth + 1 || r(s).height < 30),
              table: r('#about').top,
              left: Object.fromEntries([...parts, '#choose'].map((s) => [s, Math.round(r(s).left)])),
              top: Object.fromEntries(parts.map((s) => [s, Math.round(r(s).top)])),
              viewer: [r('#stage').width, r('#stage').height, r('#stage').top, r('#stage').bottom],
              observer: r('.observer').bottom,
              overflow: document.documentElement.scrollWidth - innerWidth,
            };`);
          expect(await errors()).toEqual([]);
          expect(at.outside).toEqual([]);
          expect(at.table).toBeGreaterThanOrEqual(height);
          expect(at.overflow).toBeLessThanOrEqual(0);
          expect(at.viewer[0]).toBeGreaterThan(900);
          expect(at.viewer[2]).toBe(at.observer);
          expect(at.viewer[3]).toBe(height);
          const { left, top } = at;
          expect(left['#stage']).toBe(0);
          expect(left['#choose']).toBe(Math.round(at.viewer[0]!));
          expect(left['#member']).toBe(left['#choose']);
          expect(left['#member']).toBe(left['#chart']);
          expect(
            top['#title']! < top['#menus']! && top['#menus']! < top['#filters']! && top['#filters']! < top['#member']! && top['#member']! < top['#chart']!,
          ).toBe(true);
        });

      if (phone)
        it('has no line to drag between columns in its one column', async () => {
          expect(await run(`return document.querySelector('#first > tycho-divider').getClientRects().length;`)).toBe(0);
        });
      else
        it('sets the widths of its two columns by a drag of the line between them and by the arrow keys, and paints the viewer and the parameter panel again', async () => {
          await open(width, height, phone);
          interface Columns {
            line: number;
            stage: number;
            look: number;
            viewer: number;
            chart: number;
            focused: boolean;
            label: string | null;
            heights: string[];
          }
          const columns = (): Promise<Columns> =>
            run(`
              await new Promise((r) => setTimeout(r, 100));
              await settle();
              const r = (e) => e.getBoundingClientRect();
              const divider = document.querySelector('#first > tycho-divider');
              return {
                line: Math.round(r(divider).left + r(divider).width / 2),
                stage: Math.round(r(document.querySelector('#stage')).width),
                look: Math.round(r(document.querySelector('#member')).left),
                viewer: Math.round(r(document.querySelector('tycho-viewer').shadowRoot.querySelector('canvas')).width),
                chart: Math.round(r(document.querySelector('#chart canvas')).width),
                focused: document.activeElement === divider,
                label: divider.getAttribute('aria-label'),
                heights: places().map((p) => p.split(': ')[0] + ' ' + p.split(': ')[1].split(' ').filter((_, k) => k % 2).join(' ')),
              };`);
          const drag = async (from: number, to: number): Promise<Columns> => {
            const y = height / 2;
            await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from, y });
            await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from, y, button: 'left', buttons: 1, clickCount: 1 });
            for (const x of [from + (to - from) / 2, to])
              await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
            await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to, y, button: 'left', buttons: 0, clickCount: 1 });
            return columns();
          };
          const first = await columns();
          expect(first.label).toBeTruthy();
          expect(first.line).toBe(first.look);
          expect(first.stage).toBe(first.look);
          expect(width - first.look).toBe(520);
          const wider = await drag(first.line, first.line - 200);
          expect(wider.heights).toEqual(first.heights);
          expect(wider.look).toBe(first.look - 200);
          expect(wider.stage).toBe(wider.look);
          expect(wider.line).toBe(wider.look);
          expect(wider.chart).toBe(first.chart + 200);
          expect(wider.viewer).toBeLessThan(first.viewer - 150);
          expect(wider.focused).toBe(true);
          await chrome.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
          await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
          const keyed = await columns();
          expect(keyed.look).toBeGreaterThan(wider.look);
          expect(keyed.stage).toBe(keyed.look);
          const narrowest = await drag(keyed.line, width);
          expect(width - narrowest.look).toBeGreaterThanOrEqual(360);
          const widest = await drag(narrowest.line, 0);
          expect(widest.stage).toBeGreaterThanOrEqual(480);
          expect(await run(`return document.documentElement.scrollWidth - innerWidth;`)).toBeLessThanOrEqual(0);
          expect(await errors()).toEqual([]);
          await open(width, height, phone);
        });

      it('sets a bound of a filter from a thumb, from its field, and from the arrow keys of the field, under a histogram of the members', async () => {
        await open(width, height, phone);
        interface Filter {
          ends: number[];
          values: number[];
          boxes: string[];
          lit: number;
          range: (number | null)[];
          left: number;
          inside: boolean;
        }
        const seen = await run<{
          all: number;
          bars: number[];
          tall: number;
          keypad: (string | null)[];
          slid: Filter;
          up: Filter;
          pushed: Filter;
          crossed: Filter;
          cleared: Filter;
          moved: string[];
        }>(`
          const { slot, ui } = catalogPage;
          control('filters').click();
          await settle();
          const f = ui.filters.jacobi;
          const s = f.slider;
          const read = () => {
            const [lo, hi] = slot.ranges.jacobi ?? [];
            return {
              ends: [s.min, s.max],
              values: s.values,
              boxes: [...s.shadowRoot.querySelectorAll('.box')].map((b) => b.value),
              lit: f.bars.filter((b) => b.classList.contains('in')).length,
              range: [lo ?? null, hi ?? null],
              left: slot.members.length,
              inside: Array.from(slot.members).every((i) => slot.branch.value('jacobi', i) >= (lo ?? -1e99) && slot.branch.value('jacobi', i) <= (hi ?? 1e99)),
            };
          };
          const key = (sel, name, shiftKey = false) =>
            s.shadowRoot.querySelector(sel).dispatchEvent(new KeyboardEvent('keydown', { key: name, shiftKey, bubbles: true, composed: true, cancelable: true }));
          const out = { all: slot.branch.count, bars: Object.values(ui.filters).map((g) => g.bars.length), tall: Math.max(...f.bars.map((b) => b.getBoundingClientRect().height)) };
          out.keypad = [s.shadowRoot.querySelector('.box').getAttribute('inputmode')];
          await set(control('family'), 'vertical');
          out.keypad.push(slot.branch.extent('jacobi')[0] < 0 ? s.shadowRoot.querySelector('.box').getAttribute('inputmode') : 'no negative value');
          await set(control('family'), 'halo');
          await set(control('branch'), 'N');
          const before = places();
          for (let i = 0; i < 6; i++) key('.thumb.low', 'ArrowRight', true);
          await settle();
          out.slid = read();
          out.moved = moved(before);
          key('.thumb.low', 'ArrowRight');
          await settle();
          out.up = read();
          for (let i = 0; i < 10; i++) key('.thumb:not(.low)', 'ArrowLeft', true);
          await settle();
          out.pushed = read();
          await bound('jacobi', 1, out.up.range[0] - 0.25);
          out.crossed = read();
          control('clear').click();
          await settle();
          out.cleared = read();
          return out;`);
        expect(await errors()).toEqual([]);
        expect(seen.bars).toEqual([40, 40, 40]);
        expect(seen.keypad).toEqual(['decimal', 'text']);
        expect(seen.tall).toBeGreaterThan(12);
        expect(seen.moved).toEqual([]);
        const { slid, up, pushed, crossed, cleared } = seen;
        expect(slid.range[1]).toBeNull();
        expect(slid.range[0]).toBe(slid.values[0]);
        expect(slid.values[1]).toBe(slid.ends[1]);
        expect(slid.boxes).toHaveLength(2);
        expect(slid.left).toBeGreaterThan(0);
        expect(slid.left).toBeLessThan(seen.all);
        expect(slid.lit).toBeGreaterThan(0);
        expect(slid.lit).toBeLessThan(40);
        expect(up.range[0]).toBeGreaterThan(slid.range[0]!);
        expect(pushed.range).toEqual([up.range[0], up.range[0]]);
        expect(pushed.boxes[0]).toBe(pushed.boxes[1]);
        expect(crossed.range).toEqual(pushed.range);
        for (const state of [slid, up, pushed, crossed]) expect(state.inside).toBe(true);
        expect(cleared).toMatchObject({ values: cleared.ends, lit: 40, range: [null, null], left: seen.all, inside: true });

        const at = await run<number[]>(`
          const thumb = catalogPage.ui.filters.jacobi.slider.shadowRoot.querySelector('.thumb.low');
          thumb.scrollIntoView({ block: 'center' });
          await settle();
          const r = thumb.getBoundingClientRect();
          return [r.left + r.width / 2, r.top + r.height / 2];`);
        const [x, y] = at as [number, number];
        if (phone) {
          await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
          await chrome.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 40, y }] });
          await chrome.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 80, y }] });
          await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else {
          await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 40, y, button: 'left', buttons: 1 });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 80, y, button: 'left', buttons: 1 });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + 80, y, button: 'left', clickCount: 1 });
        }
        const dragged = await run<{ low: number | null; high: number | null; moved: boolean }>(`
          await settle();
          const [low, high] = catalogPage.slot.ranges.jacobi ?? [];
          const s = catalogPage.ui.filters.jacobi.slider;
          return { low: low ?? null, high: high ?? null, moved: s.low > s.min };`);
        expect(await errors()).toEqual([]);
        expect(dragged.low).not.toBeNull();
        expect(dragged.high).toBeNull();
        expect(dragged.moved).toBe(true);
      });

      it('plays, pauses, and scrubs the clock from a bar of the page, with the time on its right, and shows the viewer without its Playback capsule and its readouts', async () => {
        await open(width, height, phone);
        interface Clock {
          playing: boolean;
          label: string | null;
          title: string;
          icons: number[];
          time: number;
          scrub: number;
          t: string;
          tone: string;
          expected: number;
        }
        const seen = await run<{
          capsules: number;
          readouts: number;
          states: Clock[];
          moved: string[];
          inside: boolean;
          below: boolean;
          over: number;
          ends: number[][];
          gap: number | null;
          status: number | boolean;
          widths: number[];
          tones: boolean[];
          touch: (boolean | string)[];
          tools: string[];
        }>(`
          const v = document.querySelector('tycho-viewer');
          const bar = document.querySelector('#stage #clock');
          const clock = bar.querySelector('tycho-clock');
          const button = clock.shadowRoot.querySelector('button');
          const scrub = clock.shadowRoot.querySelector('input');
          const read = () => {
            const time = catalogPage.drawn.bold.orbit.time;
            return {
              playing: v.playing,
              label: button.getAttribute('aria-label'),
              title: button.title,
              tone: getComputedStyle(button).color,
              icons: ['play', 'pause'].map((n) => button.querySelectorAll('svg.i-' + n).length),
              time: v.time,
              scrub: Number(scrub.value),
              t: bar.querySelector('.time').textContent,
              expected: time[0] + (v.time / 12) * (time[time.length - 1] - time[0]),
            };
          };
          const before = places();
          const visible = (e) => e.getClientRects().length > 0;
          const out = {
            capsules: v.shadowRoot.querySelectorAll('.cap.playback').length,
            readouts: [...v.shadowRoot.querySelectorAll('.stats *')].filter((e) => visible(e) && e.children.length === 0 && e.textContent.trim() !== '').length,
            states: [read()],
          };
          button.click();
          await new Promise((r) => setTimeout(r, 400));
          out.states.push(read());
          await set(control('member'), 3);
          await set(control('branch'), 'S');
          out.states.push(read());
          button.click();
          await settle();
          out.states.push(read());
          await set(scrub, 360);
          out.states.push(read());
          v.seek(3);
          await settle();
          out.states.push(read());
          out.moved = moved(before);
          const [b, s, p] = [bar, document.querySelector('#stage'), v.shadowRoot.querySelector('.panel-area')].map((e) => e.getBoundingClientRect());
          out.inside = b.left >= s.left && b.right <= s.right && b.top >= s.top && b.bottom <= s.bottom && b.width > 0;
          out.below = b.top >= p.bottom - 0.5;
          const hit = (r) => r.width > 0 && r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top;
          out.over = [...v.shadowRoot.querySelectorAll('.cap')].filter((e) => hit(e.getBoundingClientRect())).length;
          const ends = (r) => [Math.round(r.left - s.left), Math.round(s.right - r.right)];
          const group = [...v.shadowRoot.querySelectorAll('.cap.view')].filter(visible);
          out.ends = [ends(b), ...group.map((e) => ends(e.getBoundingClientRect()))];
          out.gap = group.length > 0 ? b.left - group[0].getBoundingClientRect().right : null;
          const said = document.querySelector('#status').getBoundingClientRect();
          out.status = ${phone} ? said.bottom <= b.top && said.right <= b.right : said.left - b.right;
          out.widths = [scrub.getBoundingClientRect().width];
          out.tones = out.states.map((state) => state.tone === getComputedStyle(document.body).color);
          out.tools = v.toolStrip.toolIds.filter((id) => !v.toolStrip.button(id).hidden);
          const place = getComputedStyle(v.shadowRoot.querySelector('.drop'));
          out.touch = [place.borderTopColor === getComputedStyle(control('member')).accentColor, place.backgroundColor];
          return out;`);
        expect(await errors()).toEqual([]);
        expect(seen.capsules).toBe(0);
        expect(seen.readouts).toBe(0);
        const [first, played, changed, paused, scrubbed, sought] = seen.states as [Clock, Clock, Clock, Clock, Clock, Clock];
        const shown = (clock: Clock): number => Number(/^t = \s*(\S+) TU$/.exec(clock.t)![1]);
        expect(first).toMatchObject({
          playing: false,
          label: 'Play (k)',
          title: 'Play (k)',
          icons: [1, 0],
          time: 0,
          scrub: 0,
          t: expect.stringMatching(/^t = \s*0\.0000 TU$/),
          expected: 0,
        });
        expect(seen.tools).not.toContain('clock');
        expect(seen.tools).not.toContain('play');
        expect(played).toMatchObject({ playing: true, label: 'Pause (k)', title: 'Pause (k)', icons: [0, 1] });
        expect(played.time).toBeGreaterThan(0);
        expect(played.scrub).toBeGreaterThan(0);
        expect(changed.playing).toBe(true);
        expect(changed.label).toBe('Pause (k)');
        expect(paused).toMatchObject({ playing: false, label: 'Play (k)', title: 'Play (k)', icons: [1, 0] });
        for (const clock of [paused, scrubbed, sought]) {
          expect(clock.scrub).toBe(Math.round((clock.time / 12) * 720));
          expect(Math.abs(shown(clock) - clock.expected)).toBeLessThanOrEqual(1e-3 * clock.expected);
        }
        expect(scrubbed.playing).toBe(false);
        expect(scrubbed.time).toBeCloseTo(6, 6);
        expect(sought).toMatchObject({ playing: false, scrub: 180 });
        expect(seen.moved).toEqual([]);
        expect(seen.inside).toBe(true);
        expect(seen.below).toBe(true);
        expect(seen.over).toBe(0);
        expect(seen.widths[0]).toBeGreaterThan(120);
        expect(seen.tones).toEqual(seen.tones.map(() => true));
        const [bar, group] = seen.ends as [number[], number[] | undefined];
        if (phone) {
          expect(seen.status).toBe(true);
          expect(group).toBeUndefined();
          expect(bar[0]).toBeLessThan(20);
        } else {
          expect(group![0]).toBeLessThan(20);
          expect(seen.status).toBeGreaterThanOrEqual(8);
          expect(seen.status).toBeLessThanOrEqual(24);
          expect(seen.gap).toBeGreaterThanOrEqual(8);
          expect(seen.gap).toBeLessThanOrEqual(24);
        }
        expect(seen.touch[0]).toBe(true);
        expect(seen.touch[1]).toMatch(/0\.16\)$/);
      });
    });
  }

  it('shows the page and its preview in the dark theme on a system set to light', async () => {
    await chrome.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    const themes: string[] = [];
    try {
      for (const url of [`${page}?preview`, page]) {
        await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
        await chrome.send('Page.navigate', { url });
        await chrome.evaluate(READY);
        themes.push(await run<string>(`return document.documentElement.dataset.theme + ' ' + document.querySelector('tycho-viewer').getAttribute('theme');`));
      }
    } finally {
      await chrome.send('Emulation.setEmulatedMedia', { features: [] });
    }
    expect(themes).toEqual(['dark dark', 'dark dark']);
    expect(await errors()).toEqual([]);
  }, 60_000);

  for (const [wanted, shown] of [
    ['earth-moon/lyapunov/L1', 'earth-moon/lyapunov/L1'],
    ['saturn-titan/resonant/41', 'earth-moon/halo/L1/N'],
  ])
    it(`opens ${wanted === shown ? 'the branch' : 'the first branch, for a branch that the release does not have,'} of ?preview=${wanted} as a tile, paused on its first frame until it is played`, async () => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 500, deviceScaleFactor: 1, mobile: false });
      await chrome.send('Page.navigate', { url: `${page}?preview=${wanted}` });
      await chrome.evaluate(READY);
      const tile = await run<{ branch: string; kiosk: string | null; choose: string; box: number[]; before: [boolean, number]; after: boolean }>(`
        const play = await TychoPreview.ready;
        const viewer = document.querySelector('tycho-viewer');
        const before = [viewer.playing, viewer.time];
        await play();
        const box = viewer.getBoundingClientRect();
        return {
          branch: catalogPage.catalog.find(catalogPage.slot.record).key,
          kiosk: viewer.getAttribute('kiosk'),
          choose: getComputedStyle(document.getElementById('choose')).display,
          box: [box.x, box.y, box.width, box.height],
          before,
          after: viewer.playing,
        };`);
      expect(tile).toEqual({ branch: shown, kiosk: '', choose: 'none', box: [0, 0, 800, 500], before: [false, 0], after: true });
      expect(await errors()).toEqual([]);
    }, 60_000);

  it('saves the family of the current branch as a .tyo file of kind family from the files that the saved page contains', async () => {
    await open(1440, 900, false);
    const seen = await run<{ kind: string; same: boolean; name: string }>(`
      await set(control('family'), 'lyapunov');
      const { catalog, slot, ui } = catalogPage;
      __files.length = 0;
      ui.menu.dispatchEvent(new CustomEvent('tycho-object-save', { detail: { id: 'family' }, cancelable: true }));
      for (const t0 = Date.now(); !__files.at(-1)?.name && Date.now() - t0 < 10000; ) await new Promise((r) => setTimeout(r, 50));
      const [family] = await tycho.read(__files.at(-1).blob);
      const identifier = catalog.records.get(slot.record.key).identifier;
      return { kind: family.kind, same: tycho.identifier(family) === identifier, name: __files.at(-1).name === identifier + '.tyo' ? 'identifier.tyo' : __files.at(-1).name };`);
    expect(seen).toEqual({ kind: 'family', same: true, name: 'identifier.tyo' });
    expect(await errors()).toEqual([]);
  }, 60_000);

  it('sends a planar member to the access page of each DyLAN-licensed tool on tycho.observer, through the base of the saved page', async () => {
    await open(1440, 900, false);
    const items = await run<[string, string, string | null][]>(`
      await set(control('family'), 'lyapunov');
      await catalogPage.sent;
      const { ui } = catalogPage;
      return ui.sends.map((t) => [t.label, t.link.slice(0, t.link.indexOf('#tyo=') + 5), ui.menu.targets.find((m) => m.id === t.id).disabled ? 'true' : null]);`);
    expect(items).toEqual([
      ['Astrodynamics propagator', 'https://tycho.observer/access/?for=propagator#tyo=', null],
      ['Differential corrector', 'https://tycho.observer/access/?for=corrector#tyo=', null],
      ['Transfer optimizer, departure', 'https://tycho.observer/access/?for=optimizer&role=departure#tyo=', null],
      ['Transfer optimizer, arrival', 'https://tycho.observer/access/?for=optimizer&role=arrival#tyo=', null],
    ]);
    expect(await errors()).toEqual([]);
  }, 60_000);
});
