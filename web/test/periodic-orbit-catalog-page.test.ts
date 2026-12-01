// Tests in a headless Google Chrome the page of examples/periodic-orbit-catalog, at the size of a desktop and of a phone. The page is
// built by `build.py --sample` from the sample of JPL's answers, with the runtime in src/pytycho/_static. The test is skipped where
// uv, the built runtime, or Chrome is missing. The web job of CI has no uv, hence the test runs only on a machine with all three.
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

// HOOKS runs before the scripts of the page. It keeps what the page writes to the console and the files that the page offers to save.
const HOOKS = `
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

// READY waits for the page, and then keeps the calls of loadArrays and updateArrays with their arrays.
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
  window.slot = (id) => document.querySelector('.slot[data-slot=' + id + ']');
  window.set = async (control, value) => {
    control.value = String(value);
    control.dispatchEvent(new Event(control.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    await settle();
  };
  window.file = async () => {
    const f = __files.at(-1);
    return { name: f.name, rows: (await f.blob.text()).trim().split('\\n') };
  };
  await settle();
})()`;

interface Menus {
  family: string;
  libr: string | null;
  points: string[] | null;
  branches: string[] | null;
  wrong: string[];
}
interface CsvFile {
  name: string;
  rows: string[];
}

const DEVICES = [
  { name: 'a desktop', width: 1440, height: 900, phone: false },
  { name: 'a phone', width: 390, height: 844, phone: true },
];

describe.skipIf(chromePath === null || !buildable)('the page of the periodic-orbit catalog', () => {
  let chrome: Chrome;
  let dir: string;
  let page: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-catalog-'));
    execFileSync('uv', ['run', 'python', 'examples/periodic-orbit-catalog/build.py', '--sample', dir], { cwd: root, stdio: 'pipe' });
    page = `file://${join(dir, 'periodic-orbit-catalog.html')}`;
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: HOOKS });
  }, 180_000);

  afterAll(async () => {
    await chrome?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function open(width: number, height: number, phone: boolean, query = ''): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: phone ? 3 : 1, mobile: phone });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: page + query });
    await chrome.evaluate(READY);
  }
  const run = <T>(code: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${code} })()`);
  const errors = (): Promise<string[]> => chrome.evaluate<string[]>(`[...__errors.splice(0), document.querySelector('.status').textContent].filter(Boolean)`);
  const tab = (id: string): Promise<void> => run(`document.querySelector('.tabs button[value=${id}]').click(); await settle();`);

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

  it('arranges its panels again when its width crosses the width of a phone', async () => {
    await open(1440, 900, false);
    const resize = async (
      width: number,
      height: number,
    ): Promise<{ panels: string[]; minimal: boolean; colored: boolean; colorbars: boolean; tab: string }> => {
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
          colorbars: [...v.shadowRoot.querySelectorAll('.cbars')].some((e) => e.getClientRects().length > 0),
          tab: document.body.dataset.tab,
        };`);
    };
    expect(await resize(1440, 900)).toEqual({ panels: ['rotating', 'rotating-xy'], minimal: false, colored: true, colorbars: true, tab: 'chart' });
    expect(await resize(390, 844)).toEqual({ panels: ['rotating'], minimal: true, colored: true, colorbars: false, tab: 'chart' });
    expect(await resize(844, 390)).toEqual({ panels: ['rotating', 'rotating-xy'], minimal: false, colored: true, colorbars: true, tab: 'chart' });
    expect(await errors()).toEqual([]);
  });

  for (const { name, width, height, phone } of DEVICES) {
    describe(`on ${name}`, () => {
      beforeAll(() => open(width, height, phone));

      it('loads without an error, fetches nothing, and shows both slots', async () => {
        const at = await run<{ fetched: number; slots: number; sets: string[]; panels: number; overflow: number }>(`
          const v = document.querySelector('tycho-viewer');
          return {
            fetched: performance.getEntriesByType('resource').length,
            slots: document.querySelectorAll('section.slot').length,
            sets: Object.keys(v.scene.trajectory_sets),
            panels: Object.keys(v.state.panels).length,
            overflow: document.documentElement.scrollWidth - innerWidth,
          };`);
        expect(await errors()).toEqual([]);
        expect(at.fetched).toBe(0);
        expect(at.slots).toBe(2);
        expect(at.sets).toEqual(expect.arrayContaining(['family-a', 'family-b', 'orbit-a', 'orbit-b']));
        expect(at.panels).toBe(phone ? 1 : 2);
        expect(at.overflow).toBeLessThanOrEqual(0);
      });

      it('offers in its menus only what the catalog has', async () => {
        const seen = await run<{ systems: string[]; empty: string[]; menus: Menus[] }>(`
          const { catalog, lanes } = catalogPage;
          const records = [...catalog.records.values()];
          const lane = lanes[0];
          const control = (name) => slot('a').querySelector('select[name=' + name + ']');
          const offered = (name) => (control(name).closest('[hidden]') ? null : [...control(name).options].map((o) => o.value));
          const unique = (values) => [...new Set(values.filter((v) => v !== null).map(String))].sort();
          const same = (a, b) => JSON.stringify(a === null ? [] : [...a].sort()) === JSON.stringify(b);
          const systems = [...document.querySelector('select[name=system]').options].map((o) => o.value);
          const menus = [];
          for (const family of offered('family')) {
            await set(control('family'), family);
            for (const libr of offered('libr') ?? [null]) {
              if (libr !== null) await set(control('libr'), libr);
              const { system } = lane.slot.record;
              const inFamily = records.filter((r) => r.system === system && r.family === family);
              const here = inFamily.filter((r) => libr === null || String(r.libr) === libr);
              const wrong = [];
              if (!same(offered('libr'), unique(inFamily.map((r) => r.libr)))) wrong.push('libration points');
              if (!same(offered('branch'), unique(here.map((r) => r.branch)))) wrong.push('branches');
              if (lane.slot.record.family !== family || (libr !== null && String(lane.slot.record.libr) !== libr)) wrong.push('slot');
              menus.push({ family, libr, points: offered('libr'), branches: offered('branch'), wrong });
            }
          }
          return { systems, empty: systems.filter((s) => !records.some((r) => r.system === s)), menus };`);
        expect(await errors()).toEqual([]);
        expect(seen.systems.length).toBeGreaterThan(0);
        expect(seen.empty).toEqual([]);
        expect(seen.menus.filter((m) => m.wrong.length > 0)).toEqual([]);
        // the sample has the halo family at L1 in two branches, the Lyapunov family at L1, and the vertical family at L4 and L5
        const menu = (family: string) => seen.menus.find((m) => m.family === family)!;
        expect(seen.menus.map((m) => `${m.family} ${m.libr}`).sort()).toEqual(['halo 1', 'lyapunov 1', 'vertical 4', 'vertical 5']);
        expect([...menu('halo').branches!].sort()).toEqual(['N', 'S']);
        expect(menu('lyapunov').branches).toBeNull();
        expect(menu('vertical').points).toEqual(['4', '5']);
      });

      it('moves through the members with the slider and the buttons, by updateArrays', async () => {
        const moved = await run<{ calls: string[]; keys: string[]; drawn: number[]; state: number[]; where: string; values: string[]; next: number }>(`
          const lane = catalogPage.lanes[0];
          await set(slot('a').querySelector('select[name=family]'), 'halo');
          await set(slot('a').querySelector('select[name=branch]'), 'N');
          const slider = slot('a').querySelector('input[name=member]');
          await set(slider, 0);
          const values = [slot('a').querySelector('.values').textContent];
          __calls.length = 0;
          await set(slider, 3);
          values.push(slot('a').querySelector('.values').textContent);
          const calls = __calls.map((c) => c.name);
          const arrays = Object.assign({}, ...__calls.map((c) => c.arrays));
          const out = {
            calls,
            keys: Object.keys(arrays),
            drawn: Array.from(arrays['orbit-a/positions'].data.slice(0, 3)),
            state: Array.from(lane.slot.branch.state.slice(18, 21)),
            where: slot('a').querySelector('.where').textContent,
            values,
          };
          slot('a').querySelector('.member button:last-of-type').click();
          await settle();
          return { ...out, next: lane.slot.member };`);
        expect(await errors()).toEqual([]);
        expect(moved.calls.length).toBeGreaterThan(0);
        expect(new Set(moved.calls)).toEqual(new Set(['updateArrays']));
        expect(moved.keys).toEqual(expect.arrayContaining(['orbit-a/positions', 'orbit-a/time', 'family-a/offset']));
        moved.drawn.forEach((v, k) => expect(v).toBeCloseTo(moved.state[k]!, 12));
        expect(moved.where).toMatch(/^Member 4 of \d+, from JPL$/);
        expect(moved.values[1]).not.toBe(moved.values[0]);
        expect(moved.next).toBe(4);
      });

      it('selects the member under a click on the parameter panel', async () => {
        await tab('chart');
        // a member of the arrival slot whose point has no other point within 6 pixels
        const point = await run<{ x: number; y: number; member: number } | null>(`
          const { ui, lanes } = catalogPage;
          ui.chart.scrollIntoView({ block: 'center' });
          await settle();
          const box = ui.chart.getBoundingClientRect();
          const mine = ui.hits.find((h) => h.lane === lanes[1]);
          for (let k = 0; k < mine.members.length; k++) {
            if (mine.members[k] === lanes[1].slot.member) continue;
            const alone = ui.hits.every((h) => h.members.every((_, j) => (h === mine && j === k) || Math.hypot(h.px[j] - mine.px[k], h.py[j] - mine.py[k]) > 6));
            if (alone) return { x: box.left + mine.px[k], y: box.top + mine.py[k], member: mine.members[k] };
          }
          return null;`);
        expect(point).not.toBeNull();
        await run('__calls.length = 0;');
        await press(point!.x, point!.y, phone);
        const picked = await run<{ member: number; calls: string[]; where: string; tableSlot: number }>(`
          const { lanes, view } = catalogPage;
          return { member: lanes[1].slot.member, calls: __calls.map((c) => c.name), where: slot('b').querySelector('.where').textContent, tableSlot: view.tableSlot };`);
        expect(await errors()).toEqual([]);
        expect(picked.member).toBe(point!.member);
        expect(picked.where).toContain(`Member ${point!.member + 1} of`);
        expect(picked.tableSlot).toBe(1);
        expect(new Set(picked.calls)).toEqual(new Set(['updateArrays']));
      });

      it('filters the members by a range of the period', async () => {
        const filtered = await run<{ all: number; left: number; max: string; count: string; inside: boolean; after: number }>(`
          const lane = catalogPage.lanes[0];
          const { branch } = lane.slot;
          const all = lane.slot.members.length;
          const periods = Array.from(branch.period).sort((a, b) => a - b);
          const low = slot('a').querySelector('input[name=period-lowest]');
          slot('a').querySelector('details.filters').open = true;
          await set(low, periods[Math.floor(all / 2)]);
          const out = {
            all,
            left: lane.slot.members.length,
            max: slot('a').querySelector('input[name=member]').max,
            count: slot('a').querySelector('.count').textContent,
            inside: Array.from(lane.slot.members).every((i) => branch.period[i] >= periods[Math.floor(all / 2)]),
          };
          await set(low, '');
          return { ...out, after: lane.slot.members.length };`);
        expect(await errors()).toEqual([]);
        expect(filtered.left).toBeGreaterThan(0);
        expect(filtered.left).toBeLessThan(filtered.all);
        expect(filtered.max).toBe(String(filtered.left - 1));
        expect(filtered.count).toBe(`${filtered.left} of ${filtered.all}`);
        expect(filtered.inside).toBe(true);
        expect(filtered.after).toBe(filtered.all);
      });

      it('keeps the bounds of a filter when the units are switched and another bound is edited', async () => {
        const kept = await run<{ period: number; one: number; shown: string[]; after: number; ranges: number[]; low: number; back: number }>(`
          const lane = catalogPage.lanes[0];
          const { branch } = lane.slot;
          const s = slot('a');
          s.querySelector('details.filters').open = true;
          const input = (name) => s.querySelector('input[name=' + name + ']');
          const units = async (id) => {
            document.querySelector('#units input[value=' + id + ']').click();
            await settle();
          };
          const period = branch.period[Math.floor(branch.count / 3)];
          await set(input('period-lowest'), period);
          await set(input('period-highest'), period);
          const one = lane.slot.members.length;
          await units('km');
          const shown = [input('period-lowest').value, input('period-highest').value];
          await set(input('stability-highest'), 1e9);
          const after = lane.slot.members.length;
          const ranges = Array.from(lane.slot.ranges.period);
          // an edit changes the bound of its field, in the units shown
          await set(input('period-lowest'), 0);
          const low = lane.slot.ranges.period[0];
          await units('lu');
          for (const name of ['period-lowest', 'period-highest', 'stability-highest']) await set(input(name), '');
          return { period, one, shown, after, ranges, low, back: lane.slot.members.length };`);
        expect(await errors()).toEqual([]);
        expect(kept.one).toBe(1);
        // the fields show the period in days, rounded
        expect(Number(kept.shown[0])).not.toBe(kept.period);
        expect(kept.shown[0]).toBe(kept.shown[1]);
        expect(kept.after).toBe(1);
        expect(kept.ranges).toEqual([kept.period, kept.period]);
        expect(kept.low).toBe(0);
        expect(kept.back).toBeGreaterThan(1);
      });

      it('switches the units of the axes, the readouts, the table, and the files', async () => {
        await tab('table');
        const km = await run<{ calls: string[]; unit: string; ratio: number; length: number; values: string; head: string; file: CsvFile; x0: number }>(`
          const { lanes } = catalogPage;
          const v = document.querySelector('tycho-viewer');
          document.querySelector('#table-slot input[value="0"]').click();
          await settle();
          __calls.length = 0;
          document.querySelector('#units input[value=km]').click();
          await settle();
          const { branch, member } = lanes[0].slot;
          const drawn = __calls.at(-1).arrays['orbit-a/positions'].data[0];
          document.querySelector('button[name=download-members]').click();
          return {
            calls: __calls.map((c) => c.name),
            unit: v.scene.frames.rotating.unit,
            ratio: drawn / branch.state[6 * member],
            length: branch.system.lunit,
            values: slot('a').querySelector('.values').textContent,
            head: document.querySelector('#table thead').textContent,
            file: await file(),
            x0: branch.state[0],
          };`);
        expect(await errors()).toEqual([]);
        expect(km.calls.at(-1)).toBe('loadArrays');
        expect(km.unit).toBe('km');
        expect(km.ratio).toBeCloseTo(km.length, 6);
        expect(km.values).toMatch(/Period[\d.]+ d/);
        expect(km.head).toContain('x0 (km)');
        expect(km.file.name).toMatch(/^earth-moon-halo.*\.csv$/);
        expect(km.file.rows[0]).toBe(
          'member,x0 (km),y0 (km),z0 (km),vx0 (km/s),vy0 (km/s),vz0 (km/s),Jacobi constant (LU2/TU2),period (d),stability index,source',
        );
        expect(Number(km.file.rows[1]!.split(',')[1])).toBeCloseTo(km.x0 * km.length, 6);

        const plain = await run<{
          unit: string;
          head: string;
          members: number;
          file: CsvFile;
          first: string;
          states: CsvFile;
          state: number[];
          period: number;
        }>(`
          const { lanes } = catalogPage;
          document.querySelector('#units input[value=lu]').click();
          await settle();
          const { branch, member } = lanes[0].slot;
          const m = branch.member(0);
          document.querySelector('button[name=download-members]').click();
          const members = await file();
          document.querySelector('button[name=download-states]').click();
          return {
            unit: document.querySelector('tycho-viewer').scene.frames.rotating.unit,
            head: document.querySelector('#table thead').textContent,
            members: lanes[0].slot.members.length,
            file: members,
            first: [1, ...branch.state.slice(0, 6), m.jacobi, m.period, m.stability, m.source].join(','),
            states: await file(),
            state: Array.from(branch.state.slice(6 * member, 6 * member + 6)),
            period: branch.period[member],
          };`);
        expect(await errors()).toEqual([]);
        expect(plain.unit).toBe('LU');
        expect(plain.head).toContain('x0 (LU)');
        expect(plain.file.rows[0]).toBe(
          'member,x0 (LU),y0 (LU),z0 (LU),vx0 (LU/TU),vy0 (LU/TU),vz0 (LU/TU),Jacobi constant (LU2/TU2),period (TU),stability index,source',
        );
        expect(plain.file.rows.length).toBe(plain.members + 1);
        expect(plain.file.rows[1]).toBe(plain.first);
        expect(plain.states.rows[0]).toBe('time (TU),x (LU),y (LU),z (LU),vx (LU/TU),vy (LU/TU),vz (LU/TU)');
        expect(plain.states.rows.length).toBeGreaterThan(256);
        expect(plain.states.rows[1]!.split(',').map(Number)).toEqual([0, ...plain.state]);
        const last = plain.states.rows.at(-1)!.split(',').map(Number);
        expect(last[0]).toBeCloseTo(plain.period, 12);
        // the orbit is closed after one period
        plain.state.forEach((v, k) => expect(last[k + 1]).toBeCloseTo(v, 6));
      });

      it('names the source of a member that was added, and shows a member that is checked in the table', async () => {
        const made = await run<{ where: string; row: string; csv: string; sets: string[]; pinned: number; keys: string[] }>(`
          const { lanes } = catalogPage;
          const lane = lanes[0];
          // the sample has members of JPL only, hence one member gets the source DyLAN here
          lane.slot.branch.source[5] = 1;
          await set(slot('a').querySelector('input[name=member]'), 5);
          const row = document.querySelector('#table tr[data-member="5"]');
          document.querySelector('button[name=download-members]').click();
          const csv = (await file()).rows[6];
          __calls.length = 0;
          row.querySelector('input[type=checkbox]').click();
          await settle();
          const scene = document.querySelector('tycho-viewer').scene;
          return {
            where: slot('a').querySelector('.where').textContent,
            row: row.textContent,
            csv,
            sets: Object.keys(scene.trajectory_sets),
            pinned: scene.trajectory_sets['pinned-a']?.trajectories,
            keys: Object.keys(__calls.at(-1).arrays),
          };`);
        expect(await errors()).toEqual([]);
        expect(made.where).toMatch(/^Member 6 of \d+, from DyLAN$/);
        expect(made.row).toMatch(/DyLAN$/);
        expect(made.csv).toMatch(/^6,.*,DyLAN$/);
        expect(made.sets).toContain('pinned-a');
        expect(made.pinned).toBe(1);
        expect(made.keys).toContain('pinned-a/positions');
      });

      it('colors the family by the chosen parameter, with the colorbars of the viewer only on a desktop', async () => {
        const colors = await run<{ by: string; color: { parameter?: string; range?: number[] }; bars: number; cbars: number }[]>(`
          const v = document.querySelector('tycho-viewer');
          const shown = (e) => e.getClientRects().length > 0;
          const out = [];
          for (const by of ['period', 'stability', 'jacobi']) {
            await set(document.querySelector('select[name=color]'), by);
            const layer = Object.values(v.scene.panels)[0].layers.find((l) => l.kind === 'trajectories' && l.sets.set === 'family-a');
            const cbars = [...v.shadowRoot.querySelectorAll('.cbars')];
            out.push({ by, color: layer.color, bars: cbars.filter(shown).length, cbars: cbars.length });
          }
          return out;`);
        expect(await errors()).toEqual([]);
        for (const c of colors) {
          expect(c.color.parameter).toBe('value');
          // the rule that hides the colorbars of a phone depends on this class name of the runtime
          expect(c.cbars).toBeGreaterThan(0);
          expect(c.bars > 0).toBe(!phone);
        }
        expect(new Set(colors.map((c) => JSON.stringify(c.color.range))).size).toBe(3);
      });

      it('repeats only the first revolutions of a much shorter orbit, and says so under the viewer', async () => {
        const rest = await run<{ before: boolean; text: string; shown: boolean; inStage: boolean; samples: number; moving: number; after: boolean }>(`
          const { lanes, ui } = catalogPage;
          const shown = (e) => e.getClientRects().length > 0;
          const before = shown(ui.rest);
          // the sample does not have two periods this far apart. one member of the second slot is given a period 761000 times shorter
          const { slot } = lanes[1];
          const i = slot.members[slot.position + 1];
          const period = slot.branch.period[i];
          slot.branch.period[i] = lanes[0].slot.branch.period[lanes[0].slot.member] / 761000;
          __calls.length = 0;
          await set(document.querySelector('.slot[data-slot=b] input[name=member]'), slot.position + 1);
          const arrays = Object.assign({}, ...__calls.map((c) => c.arrays));
          const positions = arrays['orbit-b/positions'].data;
          const out = {
            before,
            text: ui.rest.textContent,
            shown: shown(ui.rest),
            inStage: ui.rest.parentElement.id === 'stage' && ui.rest.getBoundingClientRect().bottom <= document.querySelector('#stage').getBoundingClientRect().bottom + 1,
            samples: arrays['orbit-b/time'].length,
            moving: new Set(Array.from({ length: positions.length / 3 }, (_, k) => positions[3 * k] + ',' + positions[3 * k + 1])).size,
          };
          slot.branch.period[i] = period;
          await set(document.querySelector('.slot[data-slot=b] input[name=member]'), slot.position - 1);
          return { ...out, after: shown(ui.rest) };`);
        expect(await errors()).toEqual([]);
        expect(rest.before).toBe(false);
        expect(rest.text).toBe('The arrival orbit is repeated 63 times, and its marker then rests until the departure orbit has ended its period.');
        expect(rest.shown).toBe(true);
        expect(rest.inStage).toBe(true);
        expect(rest.samples).toBeLessThanOrEqual(8192);
        expect(rest.samples).toBeGreaterThan(63 * 128);
        expect(rest.moving).toBeGreaterThan(100);
        expect(rest.after).toBe(false);
      });

      it('hides the orbits for a drawing, and names the member that the drawing is nearest to', async () => {
        await tab('orbits');
        const drawing = await run<{
          offered: [string, boolean, boolean][];
          panel: string;
          lines: number;
          hint: string;
          tools: string[];
          member: number;
          sketches: number;
        }>(`
          const { catalog, lanes, view } = catalogPage;
          const v = document.querySelector('tycho-viewer');
          const lane = lanes[0];
          const shown = (e) => e.getClientRects().length > 0;
          // the drawing test is offered for a family that the catalog marks as planar
          const offered = [];
          for (const family of ['halo', 'vertical', 'lyapunov']) {
            await set(slot('a').querySelector('select[name=family]'), family);
            offered.push([family, catalog.families.find((f) => f.id === family).planar === true, shown(lane.ui.draw)]);
          }
          const target = lane.slot.member;
          lane.ui.drawStart.click();
          await settle();
          const key = Object.entries(v.state.panels).find(([, p]) => p.panel === 'rotating-xy')[0];
          // the drawing is another member than the one to draw, with its samples as the control points of the sketch
          const member = target + 4;
          const orbit = lane.slot.branch.orbit(member, { minSamples: 512, maxSamples: 1024 });
          const points = [];
          for (let r = 0; r < orbit.time.length - 1; r++) points.push(orbit.states[6 * r], orbit.states[6 * r + 1], 0);
          v.addSketch(key, points, { closed: true, controlPoints: true });
          await settle();
          return {
            offered,
            panel: v.scene.panels[v.state.panels[key].panel].camera.plane,
            lines: v.scene.panels['rotating-xy'].layers.filter((l) => l.kind === 'trajectories' && l.opacity !== 0 && l.sets.set !== 'surfaces').length,
            hint: lane.ui.drawHint.textContent,
            tools: [...lane.ui.draw.querySelectorAll('button')].filter((b) => shown(b) && !b.disabled).map((b) => b.textContent),
            member,
            sketches: v.sketches[key].length,
          };`);
        expect(await errors()).toEqual([]);
        expect(drawing.offered).toEqual([
          ['halo', false, false],
          ['vertical', false, false],
          ['lyapunov', true, true],
        ]);
        expect(drawing.panel).toBe('xy');
        expect(drawing.lines).toBe(0);
        expect(drawing.hint).toContain(`Draw member ${drawing.member - 3} as one closed curve`);
        expect(drawing.tools).toEqual(['Undo', 'Clear', 'Show the orbits']);
        expect(drawing.sketches).toBe(1);

        const shown = await run<{
          text: string;
          found: number;
          mean: number;
          own: number;
          sets: string[];
          lines: number;
          board: number;
          frames: number;
          compared: number;
          picked: number;
          left: string;
        }>(`
          const { lanes, view } = catalogPage;
          const v = document.querySelector('tycho-viewer');
          const lane = lanes[0];
          const press = async (text) => {
            [...lane.ui.draw.querySelectorAll('button')].find((b) => b.textContent === text && b.getClientRects().length > 0).click();
            await settle();
          };
          // every comparison is made to take 4 ms, and the frames that the browser draws during the search are counted
          let frame = 0;
          const count = () => (frame++, requestAnimationFrame(count));
          count();
          const branch = lane.slot.branch;
          const distance = branch.distance.bind(branch);
          const frames = new Set();
          branch.distance = (...a) => {
            frames.add(frame);
            for (const t0 = performance.now(); performance.now() - t0 < 4; );
            return distance(...a);
          };
          await press('Show the orbits');
          delete branch.distance;
          const key = Object.entries(v.state.panels).find(([, p]) => p.panel === 'rotating-xy')[0];
          const out = {
            text: lane.ui.drawResult.textContent,
            found: view.sketch.found.index,
            mean: view.sketch.found.mean,
            own: view.sketch.own.mean,
            sets: Object.keys(v.scene.trajectory_sets),
            lines: v.scene.panels['rotating-xy'].layers.filter((l) => l.kind === 'trajectories' && l.opacity !== 0).length,
            board: v.sketches[key].length,
            frames: frames.size,
            compared: lane.slot.branch.count,
          };
          await press('Select member ' + (out.found + 1));
          const picked = lane.slot.member;
          await press('Clear');
          return { ...out, picked, left: JSON.stringify([view.sketch, Object.values(v.state.panels).map((p) => p.panel), 'sketch' in v.scene.trajectory_sets]) };`);
        expect(await errors()).toEqual([]);
        expect(shown.found).toBe(drawing.member);
        expect(shown.text).toContain(`from member ${drawing.member - 3}, which you drew`);
        expect(shown.text).toContain(`is member ${drawing.member + 1}, with the Jacobi constant`);
        expect(shown.mean).toBeLessThan(1e-3);
        expect(shown.own).toBeGreaterThan(10 * shown.mean);
        expect(shown.sets).toContain('sketch');
        expect(shown.lines).toBeGreaterThan(4);
        expect(shown.board).toBe(0);
        // the search gives the frame back: the members are compared over several frames
        expect(shown.compared).toBeGreaterThan(8);
        expect(shown.frames).toBeGreaterThan(2);
        expect(shown.picked).toBe(drawing.member);
        expect(shown.left).toBe(JSON.stringify([null, phone ? ['rotating'] : ['rotating', 'rotating-xy'], false]));

        // a branch whose members cannot be propagated has no nearest member
        const none = await run<{ text: string; buttons: string[] }>(`
          const lane = catalogPage.lanes[0];
          const v = document.querySelector('tycho-viewer');
          const shown = (e) => e.getClientRects().length > 0;
          lane.ui.drawStart.click();
          await settle();
          const key = Object.entries(v.state.panels).find(([, p]) => p.panel === 'rotating-xy')[0];
          v.addSketch(key, [0.8, 0, 0, 0.9, 0.1, 0, 0.8, 0.2, 0, 0.7, 0.1, 0], { closed: true, controlPoints: true });
          lane.slot.branch.distance = () => {
            throw new Error('the orbit passes through a body');
          };
          [...lane.ui.draw.querySelectorAll('button')].find((b) => b.textContent === 'Show the orbits').click();
          await settle();
          delete lane.slot.branch.distance;
          const out = { text: [...lane.ui.drawResult.querySelectorAll('p')].filter(shown).map((p) => p.textContent).join(' '), buttons: [...lane.ui.drawResult.querySelectorAll('button')].filter(shown).map((b) => b.textContent) };
          out.buttons.length === 1 && lane.ui.drawResult.querySelector('button:not([hidden])').click();
          await settle();
          return out;`);
        expect(await errors()).toEqual([]);
        expect(none.text).toMatch(/^Your drawing could not be compared with the \d+ members of this branch\./);
        expect(none.text).not.toContain('nearest');
        expect(none.buttons).toEqual(['Clear']);
      });

      if (phone)
        it('has the viewer on top, one pane at a time, and controls of the size of a finger', async () => {
          await tab('orbits');
          const at = await run<{ coarse: boolean; viewer: number; tabs: number; pane: number; panes: number; small: string[] }>(`
            const top = (e) => e.getBoundingClientRect().top + scrollY;
            const shown = (e) => e.getClientRects().length > 0;
            const controls = [...document.querySelectorAll('select, button, input[type=range], input[type=number], .segmented label, label:has(> input[type=checkbox])')];
            return {
              coarse: matchMedia('(pointer: coarse)').matches,
              viewer: top(document.querySelector('tycho-viewer')),
              tabs: top(document.querySelector('.tabs')),
              pane: top(document.querySelector('.pane.active')),
              panes: [...document.querySelectorAll('.pane')].filter(shown).length,
              small: controls.filter((e) => shown(e) && e.getBoundingClientRect().height < 36).map((e) => e.outerHTML.slice(0, 80)),
            };`);
          expect(at.coarse).toBe(true);
          expect(at.viewer).toBeLessThan(at.tabs);
          expect(at.tabs).toBeLessThan(at.pane);
          expect(at.panes).toBe(1);
          expect(at.small).toEqual([]);
        });
      else
        it('shows every pane at once in the arrangement stack', async () => {
          await open(width, height, phone, '?layout=stack');
          const at = await run<{ layout: string; tabs: string; hidden: string[] }>(`
            return {
              layout: document.body.dataset.layout,
              tabs: getComputedStyle(document.querySelector('.tabs')).display,
              hidden: [...document.querySelectorAll('.pane')].filter((e) => e.getBoundingClientRect().height < 40).map((e) => e.id),
            };`);
          expect(await errors()).toEqual([]);
          expect(at.layout).toBe('stack');
          expect(at.tabs).toBe('none');
          expect(at.hidden).toEqual([]);
        });
    });
  }
});
