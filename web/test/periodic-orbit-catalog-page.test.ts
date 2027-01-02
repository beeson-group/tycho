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
  window.cog = () => document.querySelector('tycho-settings').shadowRoot.querySelector('button');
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
    if (phone) await chrome.touchTap(x, y);
    else {
      await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    }
    await run('await settle();');
  }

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
        expect(seen.tip).toBe('Tangent bifurcation into Halo $\\mathcal{L}_1$ Northern and Halo $\\mathcal{L}_1$ Southern, displayed dashed');
        expect(seen.fold).toBe('Simple fold bifurcation.');
        const tip = () =>
          run<{ hidden: boolean; text: string }>(
            `const t = document.querySelector('#tycho-tip'); return { hidden: t.hidden, text: t.hidden ? '' : t.textContent };`,
          );
        expect(await tip()).toEqual({ hidden: true, text: '' });
        if (phone) {
          await press(seen.x, seen.y, true);
          expect(await tip()).toEqual({ hidden: false, text: 'Tangent bifurcation into Halo ℒ₁ Northern and Halo ℒ₁ Southern, displayed dashed' });
          await press(seen.x, seen.y, true);
        } else {
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: seen.x, y: seen.y });
          expect(await tip()).toEqual({ hidden: false, text: 'Tangent bifurcation into Halo ℒ₁ Northern and Halo ℒ₁ Southern, displayed dashed' });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: seen.x + 60, y: seen.y + 60 });
        }
        expect((await tip()).hidden).toBe(true);
        await run(`scrollTo(0, 0); await set(control('family'), 'halo'); await set(control('libr'), '1');`);
        expect(await errors()).toEqual([]);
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
          const other = await run<{ at: number[]; plot: number[]; caught: boolean[] }>(`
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
            return { at: [box.left + px[k], box.top + py[k]], plot: [p.left, p.top, p.right, p.bottom].map((v, i) => v + (i % 2 ? box.top : box.left)), caught };`);
          expect(other.caught).toEqual([true, true, false]);
          const [mx, my] = other.at as [number, number];
          const [left, top, right, bottom] = other.plot as [number, number, number, number];
          await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: mx, y: my, button: 'middle', buttons: 4, clickCount: 1 });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mx + 30, y: my + 20, button: 'middle', buttons: 4 });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: mx + 30, y: my + 20, button: 'middle', clickCount: 1 });
          const panned = await run<Look>(`await settle(); return look();`);
          expect(panned.member).toBe(dragged.member);
          expect(panned.spot[0]! - dragged.spot[0]!).toBeCloseTo(30, 0);
          expect(panned.spot[1]! - dragged.spot[1]!).toBeCloseTo(20, 0);
          expect(panned.width).toBeCloseTo(dragged.width, 3);
          const [ex, ey] = [mx + 90 < right ? mx + 90 : mx - 90, my + 60 < bottom ? my + 60 : my - 60];
          await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: mx, y: my, button: 'right', buttons: 2, clickCount: 1 });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: ex, y: ey, button: 'right', buttons: 2 });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ex, y: ey, button: 'right', clickCount: 1 });
          const closer = await run<Look>(`await settle(); return look();`);
          expect(closer.member).toBe(dragged.member);
          expect(closer.width / panned.width).toBeCloseTo((right - left) / 90, 3);
          expect(closer.height / panned.height).toBeCloseTo((bottom - top) / 60, 3);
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
            filter: tycho.plainLabel(ui.filters.period.slider.label),
            head: catalogPage.ui.table.columns.map((c) => tycho.plainLabel(c.label)).join(' '),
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
          expect(km.titles.join('')).toContain(title);
        expect(km.moved).toEqual([]);

        const plain = await run<{ unit: string; period: string; head: string }>(`
          const { ui } = catalogPage;
          document.querySelector('#units input[value=du]').click();
          await settle();
          return {
            unit: document.querySelector('tycho-viewer').scene.frames.rotating.unit,
            period: ui.readouts.shadowRoot.querySelector('[data-key=period]').textContent,
            head: catalogPage.ui.table.columns.map((c) => tycho.plainLabel(c.label)).join(' '),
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
              label: tycho.plainLabel(v.scene.trajectory_sets.family.parameters.value.label),
              boldLabel: tycho.plainLabel(v.scene.trajectory_sets.orbit.parameters.value.label),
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
          expect(c.color.colormap).toBe('turbo');
          expect(c.bold).toBeUndefined();
          expect(c.boldLabel).toBe(c.label);
          expect(c.boldValue).toBe(c.value);
          expect(c.bars).toBe(1);
          expect(c.moved).toEqual([]);
        }
        expect(colors.map((c) => c.label.replace('log₁₀ s', 'S'))).toEqual(['T [TU]', 'Stability index', 'C']);
        expect(new Set(colors.map((c) => JSON.stringify(c.color.range))).size).toBe(3);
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
          cog().click();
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
          out.labels = ui.table.columns.map((c) => tycho.plainLabel(c.label));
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
        expect(du).toContain('ℒ₁ (x, y) [DU]');
        expect(km).toContain('ℒ₁ (x, y) [km]');
        expect(du).toContain('Period, T [TU]');
        expect(km).toContain('Period, T [days]');
        expect(du).toContain('DU [km]');
        for (const values of seen.values) for (const value of values) expect(value).not.toMatch(/ (km|s|d|days|TU|DU)$/);
        expect(seen.values[0]!.map((v) => v.length)).toEqual(seen.values[1]!.map((v) => v.length));
        expect(seen.moved).toEqual([]);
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
          symbol: [string, boolean][];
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
          for (const t0 = performance.now(); Number(scrub.value) === 0 && performance.now() - t0 < 10000; ) await new Promise((r) => requestAnimationFrame(r));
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
          out.symbol = [...bar.querySelectorAll('.time > span > span')].map((e) => [e.textContent, getComputedStyle(e).fontFamily.includes('Tycho Math')]);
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
          out.touch = [place.borderTopColor === getComputedStyle(document.body).color, place.backgroundColor];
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
          expect(Math.abs(shown(clock) - clock.expected)).toBeLessThanOrEqual(1e-3 * clock.expected + 0.5e-4);
        }
        expect(scrubbed.playing).toBe(false);
        expect(scrubbed.time).toBeCloseTo(6, 6);
        expect(sought).toMatchObject({ playing: false, scrub: 180 });
        expect(seen.symbol).toEqual([
          ['t', true],
          [' = ', false],
        ]);
        expect(seen.moved).toEqual([]);
        expect(seen.inside).toBe(true);
        expect(seen.below).toBe(true);
        expect(seen.over).toBe(0);
        expect(seen.widths[0]).toBeGreaterThan(120);
        expect(seen.tones).toEqual(seen.tones.map(() => true));
        const [bar, group] = seen.ends as [number[], number[] | undefined];
        if (phone) {
          expect(seen.status).toBe(true);
          expect(group![1]).toBeLessThan(20);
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
});
