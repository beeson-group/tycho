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
const fullObserver = existsSync(join(built, 'catalog/index.html'));
const buildable = fullObserver || (existsSync(join(root, 'web/dist/tycho.js')) && spawnSync('uv', ['--version']).status === 0);

const PREFIX = '/tycho/';
const TYPES: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json' };

const SIZES = [
  { name: 'a desktop', width: 1280, height: 800, phone: false },
  { name: 'a phone', width: 390, height: 844, phone: true },
];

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
}`;

const OPENER = `<!doctype html><html><head><meta charset="utf-8"></head><body><p id="status">opener</p>
<script>
  const open = window.open.bind(window);
  window.open = (...args) => (window.popup = open(...args));
</script>
<script src="../tycho.js"></script></body></html>`;

const READY = `(async () => {
  const t0 = Date.now();
  while (!window.catalogPage || !document.querySelector('tycho-viewer')?.state) {
    if (Date.now() - t0 > 30000) throw new Error('the page did not load: ' + __errors.join(' | ') + document.body.innerText.slice(0, 300));
    await new Promise((r) => setTimeout(r, 50));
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
  window.control = (name) => document.querySelector('[name=' + name + ']');
  window.cog = () => document.querySelector('tycho-settings').shadowRoot.querySelector('button');
  window.places = () =>
    [...document.querySelectorAll('.observer *, #first *')]
      .filter((e) => !e.closest('dd, option, .count, #settings, .marks, .fill, .bins i') && e.tagName !== 'TYCHO-VIEWER')
      .concat([...catalogPage.ui.readouts.shadowRoot.querySelectorAll('div, dd')])
      .map((e) => {
        const r = e.getBoundingClientRect();
        const box = e.getClientRects().length === 0 ? 'not displayed' : [r.left, r.top + scrollY, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(' ');
        return e.tagName + ' ' + (e.id || e.getAttribute('name') || e.className) + ': ' + box;
      });
  window.moved = (before) => places().filter((place, k) => place !== before[k]);
  window.blobs = () => performance.getEntriesByType('resource').filter((e) => e.name.includes('/blob/')).map((e) => e.name);
  await settle();
})()`;

describe.skipIf(chromePath === null || !buildable)('the catalog tool of tycho.observer, served under a path prefix', () => {
  let chrome: Chrome;
  let server: Server;
  let origin: string;
  let observer: string;
  let scratch: string | null = null;
  const listen = async (made: Server): Promise<string> => {
    await new Promise<void>((resolve) => made.listen(0, '127.0.0.1', resolve));
    const address = made.address();
    return `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
  };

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
      if (path === `${PREFIX}opener/` || path === `${PREFIX}optimizer/`) return void res.writeHead(200, { 'content-type': 'text/html' }).end(OPENER);
      let file = join(observer, path.slice(PREFIX.length));
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
      if (!file.startsWith(observer) || !existsSync(file)) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
    });
    origin = await listen(server);
    chrome = await Chrome.launch(chromePath!, ['--disable-popup-blocking']);
    await chrome.send('Page.enable');
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: HOOKS });
  }, 180_000);

  afterAll(async () => {
    await chrome?.close();
    await new Promise((resolve) => server?.close(resolve));
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  const run = <T>(code: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${code} })()`);
  const errors = (): Promise<string[]> => chrome.evaluate<string[]>(`[...__errors.splice(0), document.querySelector('#status').textContent].filter(Boolean)`);

  for (const { name, width, height, phone } of SIZES) {
    describe(`on ${name}`, () => {
      beforeAll(async () => {
        await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
        await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
        await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
        await chrome.evaluate(READY);
      }, 60_000);

      it('displays the first branch from the blobs of its displayed members and of the branches that it bifurcates into, without an error, a failed request, a sideways scroll, or a request to another origin', async () => {
        const seen = await run<{ drawn: boolean; wide: number; requests: string[]; failed: string[]; blobs: string[]; needed: string[]; box: number[] }>(`
          const v = document.querySelector('tycho-viewer');
          const box = v.getBoundingClientRect();
          const fetched = performance.getEntriesByType('resource');
          const { catalog, slot } = catalogPage;
          const manifest = await (await fetch(catalog.release.name + '/manifest.json')).json();
          const needed = new Set(catalog.drawnWith(slot.record.key).map((key) => manifest.branches.find((b) => b.path === key).drawn.blob + '.tyd'));
          return {
            drawn: v.state !== undefined && catalogPage.drawn.positions.length > 0,
            box: [box.width, box.height],
            wide: document.documentElement.scrollWidth - innerWidth,
            requests: [location.href, ...fetched.map((e) => e.name)],
            failed: fetched.filter((e) => e.responseStatus >= 400).map((e) => e.name),
            blobs: blobs()
              .map((url) => url.split('/').pop())
              .sort(),
            needed: [...needed].sort(),
          };`);
        expect(await errors()).toEqual([]);
        expect(seen.drawn).toBe(true);
        expect(Math.min(...seen.box)).toBeGreaterThan(200);
        expect(seen.wide).toBeLessThanOrEqual(0);
        expect(seen.failed).toEqual([]);
        expect(seen.blobs).toEqual(seen.needed);
        expect(seen.requests.filter((url) => !url.startsWith(`${origin}${PREFIX}`) && !url.startsWith('data:'))).toEqual([]);
      });

      it.skipIf(phone)(
        'plays, pauses, steps, and seeks the clock with the keys of the viewer, with the focus in the viewer or on the clock bar, without a scroll, and leaves the keys of the member slider and of the parameter panel to them',
        async () => {
          const KEYS: Record<string, { code: string; keyCode: number; text?: string }> = {
            ' ': { code: 'Space', keyCode: 32, text: ' ' },
            k: { code: 'KeyK', keyCode: 75, text: 'k' },
            '5': { code: 'Digit5', keyCode: 53, text: '5' },
            '0': { code: 'Digit0', keyCode: 48, text: '0' },
            ArrowRight: { code: 'ArrowRight', keyCode: 39 },
            ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
            Home: { code: 'Home', keyCode: 36 },
          };
          const press = async (key: string): Promise<void> => {
            const { code, keyCode, text } = KEYS[key]!;
            await chrome.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, ...(text ? { text } : {}) });
            await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode });
            await run('await settle();');
          };
          type Seen = { playing: boolean; frame: number; bar: number; label: string; scrolled: number; member: number };
          const look = `
          const v = document.querySelector('tycho-viewer');
          const clock = document.querySelector('#clock tycho-clock');
          return { playing: v.playing, frame: Math.round((v.time / 12) * 720), bar: clock.value, label: clock.shadowRoot.querySelector('button').getAttribute('aria-label'),
            scrolled: scrollY, member: catalogPage.slot.member };`;
          const focus = {
            viewer: `document.querySelector('tycho-viewer').focus();`,
            play: `document.querySelector('#clock tycho-clock').shadowRoot.querySelector('button').focus();`,
            scrubber: `document.querySelector('#clock tycho-clock').shadowRoot.querySelector('input').focus();`,
          };
          for (const [where, code] of Object.entries(focus)) {
            await run(`const v = document.querySelector('tycho-viewer'); v.pause(); v.seek(0); scrollTo(0, 0); ${code} await settle();`);
            const at = (frame: number, playing = false) =>
              expect.objectContaining({ frame, bar: frame, playing, scrolled: 0, label: playing ? 'Pause (k)' : 'Play (k)' });
            expect(await run<Seen>(look), where).toEqual(at(0));
            await press(' ');
            expect((await run<Seen>(look)).playing, `Space with the focus on ${where}`).toBe(true);
            expect((await run<Seen>(look)).scrolled, `Space with the focus on ${where}`).toBe(0);
            await press(' ');
            await press('k');
            expect((await run<Seen>(look)).playing, `k with the focus on ${where}`).toBe(true);
            await press('k');
            await run(`document.querySelector('tycho-viewer').seek(0); ${code} await settle();`);
            await press('ArrowRight');
            await press('ArrowRight');
            expect(await run<Seen>(look), `ArrowRight with the focus on ${where}`).toEqual(at(2));
            await press('ArrowLeft');
            expect(await run<Seen>(look), `ArrowLeft with the focus on ${where}`).toEqual(at(1));
            await press('5');
            expect(await run<Seen>(look), `5 with the focus on ${where}`).toEqual(at(360));
            await press('Home');
            expect(await run<Seen>(look), `Home with the focus on ${where}`).toEqual(at(0));
          }
          await run(`document.querySelector('tycho-viewer').seek(0); await settle();`);
          const before = await run<Seen>(look);
          await run(`catalogPage.ui.member.shadowRoot.querySelector('tycho-slider').shadowRoot.querySelector('.thumb').focus();`);
          await press('ArrowRight');
          const slid = await run<Seen>(look);
          expect(slid.member).not.toBe(before.member);
          expect(slid).toMatchObject({ frame: 0, bar: 0, playing: false });
          await run(`document.querySelector('#look canvas[role=img]').focus();`);
          await press('ArrowRight');
          await press('0');
          const charted = await run<Seen>(look);
          expect(charted.member).not.toBe(slid.member);
          expect(charted).toMatchObject({ frame: 0, bar: 0, playing: false });
          expect(await errors()).toEqual([]);
        },
        60_000,
      );

      it('lists Member, Family, and the libration points, displayed as crosses, in the legend at the bottom left of the panel, each hidden and shown by its hide/show button without moving a part', async () => {
        const seen = await run<{
          labels: string[];
          corner: boolean;
          steps: unknown[];
          moved: string[];
          stacked: boolean;
          samples: string[][];
          glyph: unknown;
          markers: unknown[];
          labelled: unknown[];
        }>(`
          const v = document.querySelector('tycho-viewer');
          const legend = () => v.shadowRoot.querySelector('tycho-legend');
          const samples = legend().entries.map((e) => ['line', 'marker', 'colors', 'colormap'].filter((k) => e[k] !== undefined));
          const rows = () => [...legend().shadowRoot.querySelectorAll('.row')];
          const area = v.shadowRoot.querySelector('.panel-area').getBoundingClientRect();
          const box = legend().getBoundingClientRect();
          const before = places();
          const layers = () => v.scene.panels.rotating.layers.length;
          const all = layers();
          const steps = [];
          const glyph = { ...legend().entries[2].marker };
          const markers = v.scene.panels.rotating.layers.filter((l) => l.kind === 'trajectories' && l.sets?.set === 'points').map((l) => ({ ...l.head, trajectories: v.scene.trajectory_sets.points.trajectories }));
          const labelled = v.scene.panels.rotating.layers.filter((l) => l.kind === 'body' && /^L[1-5]$/.test(l.body)).map((l) => [l.body, l.visible.input, l.opacity]);
          for (const k of [0, 1, 2]) {
            rows()[k].click();
            await settle();
            steps.push([rows()[k].getAttribute('aria-pressed'), v.state.inputs['show-' + ['member', 'family', 'points'][k]], { ...catalogPage.view.shown }]);
          }
          await set(control('color'), 'period');
          steps.push(['kept', v.state.inputs['show-member'], v.state.inputs['show-points'], rows().map((r) => r.classList.contains('off'))]);
          for (const k of [0, 1, 2]) rows()[k].click();
          await settle();
          await set(control('color'), 'jacobi');
          steps.push(['back', { ...catalogPage.view.shown }, layers() === all]);
          const moves = moved(before);
          legend().collapsed = false;
          await settle();
          const boxes = rows().map((r) => r.getBoundingClientRect());
          return {
            stacked: boxes.every((b, i) => i === 0 || (b.top >= boxes[i - 1].bottom - 0.5 && Math.abs(b.left - boxes[0].left) < 0.5)),
            labels: rows().map((r) => r.textContent),
            samples,
            glyph,
            markers,
            labelled,
            corner: box.left - area.left < 40 && box.left >= area.left && area.bottom - box.bottom < 80 && box.bottom <= area.bottom,
            steps,
            moved: moves,
          };`);
        expect(seen.labels).toEqual(['Member', 'Family', 'Libration points']);
        expect(seen.glyph).toMatchObject({ shape: 'cross', size: 7, edgeWidth: 1 });
        expect(seen.markers).toEqual([expect.objectContaining({ shape: 'cross', size: 7, edge_width: 1, trajectories: 5 })]);
        expect(seen.labelled, 'the labels L1 to L5 stay, and their discs are not displayed').toEqual([1, 2, 3, 4, 5].map((k) => [`L${k}`, 'show-points', 0]));
        expect(seen.samples, 'the family is displayed as the colormap bar').toEqual([['line'], ['colormap'], ['marker']]);
        expect(seen.stacked, 'one entry per line').toBe(true);
        expect(seen.corner).toBe(true);
        expect(seen.steps).toEqual([
          ['false', false, { member: false, family: true, points: true }],
          ['false', false, { member: false, family: false, points: true }],
          ['false', false, { member: false, family: false, points: false }],
          ['kept', false, false, [true, true, true]],
          ['back', { member: true, family: true, points: true }, true],
        ]);
        expect(seen.moved).toEqual([]);
        expect(await errors()).toEqual([]);
      });

      it('displays several members with Command or Control in the Table and the chart, a range with Shift, and one member on a plain click, and moves no part', async () => {
        const seen = await run<{
          steps: { what: string; selected: number[]; current: number; drawn: number; colored: boolean; table: string[]; moved: string[]; top: number }[];
          capped: string;
          chart: number[];
        }>(`
          await set(control('family'), 'halo');
          await set(control('libr'), '1');
          await set(control('branch'), 'N');
          const v = document.querySelector('tycho-viewer');
          const table = catalogPage.ui.table;
          v.showTable(true);
          await settle();
          const before = places();
          const ids = [...table.shadowRoot.querySelectorAll('tbody tr[data-id]')].map((r) => r.dataset.id).slice(0, 5);
          const press = async (id, keys) => {
            table.shadowRoot.querySelector('tr[data-id="' + id + '"] td').dispatchEvent(new MouseEvent('click', { bubbles: true, ...keys }));
            await settle();
          };
          const steps = [];
          const step = (what) => {
            const set = v.scene.trajectory_sets.selected;
            const layer = v.scene.panels.rotating.layers.find((l) => l.sets?.set === 'selected');
            steps.push({ what, selected: [...catalogPage.selected], current: catalogPage.slot.member, drawn: set?.trajectories ?? 0,
              colored: layer?.color?.parameter === 'value', table: table.selection, moved: moved(before), top: table.shadowRoot.querySelector('.sc').scrollTop });
          };
          await press(ids[0], {});
          step('a plain click');
          await press(ids[2], { metaKey: true });
          step('Command');
          await press(ids[3], { ctrlKey: true });
          step('Control');
          await press(ids[2], { metaKey: true });
          step('Command again');
          await press(ids[1], { shiftKey: true });
          step('Shift');
          await press(ids[4], {});
          step('a plain click again');
          table.shadowRoot.querySelector('.sc').focus();
          table.shadowRoot.querySelector('.sc').dispatchEvent(new KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true }));
          await settle();
          const capped = document.querySelector('#status').textContent;
          step('every row');
          await press(ids[4], {});
          catalogPage.ui.chart.scrollIntoView({ block: 'center' });
          await settle();
          const { members, px, py } = catalogPage.ui.hits;
          const { left, top, right, bottom } = catalogPage.ui.plot;
          const box = catalogPage.ui.chart.getBoundingClientRect();
          const current = catalogPage.slot.member;
          let k = 0;
          while (k < members.length && (Math.abs(members[k] - current) < 5 || px[k] < left + 10 || px[k] > right - 10 || py[k] < top + 10 || py[k] > bottom - 10)) k++;
          return { steps, capped, chart: [box.left + px[k], box.top + py[k], members[k], current] };`);
        const n = (k: number) => Number(seen.steps[0]!.table[0]) + k;
        expect(seen.steps.map((s) => [s.what, s.selected.length, s.drawn, s.table.length])).toEqual([
          ['a plain click', 0, 0, 1],
          ['Command', 1, 1, 2],
          ['Control', 2, 2, 3],
          ['Command again', 1, 1, 2],
          ['Shift', 2, 2, 3],
          ['a plain click again', 0, 0, 1],
          ['every row', 9, 9, 10],
        ]);
        expect(seen.steps[2]!.current).toBe(n(3));
        expect(seen.steps[2]!.selected).toEqual([n(0), n(2)]);
        expect(seen.steps[2]!.table).toEqual([n(0), n(2), n(3)].map(String));
        expect(seen.steps[4]!.selected).toEqual([n(3), n(2)]);
        expect(seen.steps[4]!.current).toBe(n(1));
        expect(seen.steps.filter((s) => s.drawn > 0).every((s) => s.colored)).toBe(true);
        expect(seen.steps.slice(0, 6).every((s) => s.top === seen.steps[0]!.top)).toBe(true);
        expect(seen.steps.flatMap((s) => s.moved.map((m) => s.what + ': ' + m))).toEqual([]);
        expect(seen.capped).toBe('max 10 members');
        const [x, y, member, current] = seen.chart as [number, number, number, number];
        for (const type of ['mousePressed', 'mouseReleased'])
          await chrome.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, modifiers: 4 });
        await run('await settle();');
        expect(await run('return [catalogPage.slot.member, [...catalogPage.selected], catalogPage.ui.table.selection];')).toEqual([
          member,
          [current],
          [String(current), String(member)],
        ]);
        await run(`document.querySelector('tycho-viewer').showTable(false); await settle();`);
        expect(await errors()).toEqual([]);
      }, 60_000);

      it('keeps every part in its place when a branch is loaded, a member is picked, a filter is set, or the units and the coloring change', async () => {
        const moves = await run<string[]>(`
          await set(control('family'), 'halo');
          await set(control('libr'), '1');
          await set(control('branch'), 'N');
          const before = places();
          const out = [];
          const check = (what) => out.push(...moved(before).map((place) => what + ': ' + place));
          await set(control('branch'), 'S');
          check('the southern branch');
          await set(control('family'), 'vertical');
          check('a family without branches');
          await set(control('family'), 'halo');
          await set(control('libr'), '1');
          await set(control('branch'), 'N');
          for (const at of [0, control('member').count - 1]) {
            await set(control('member'), at);
            check('member ' + at);
          }
          control('member').shadowRoot.querySelector('[name=previous]').click();
          await settle();
          check('the previous member');
          await bound('jacobi', 0, catalogPage.slot.branch.jacobi[2]);
          check('a filter');
          await bound('jacobi', 0, '');
          for (const id of ['km', 'du']) {
            const unit = document.querySelector('#units input[value=' + id + ']');
            unit.checked = true;
            unit.dispatchEvent(new Event('change', { bubbles: true }));
            await settle();
            check('the units ' + id);
          }
          await set(control('color'), 'stability');
          check('the coloring');
          await set(control('color'), 'jacobi');
          return out;`);
        expect(await errors()).toEqual([]);
        expect(moves).toEqual([]);
      }, 60_000);
    });
  }

  describe('the width of the right column', () => {
    interface Columns {
      stage: number;
      column: number;
      value: string | null;
      over: number;
      tops: string[];
    }
    const HELPERS = `
      const divider = document.querySelector('#first > tycho-divider');
      const columns = async () => {
        await new Promise((r) => setTimeout(r, 100));
        await settle();
        const across = (selector) => Math.round(document.querySelector(selector).getBoundingClientRect().width);
        return {
          stage: across('#stage'),
          column: across('#member'),
          value: divider.getAttribute('aria-valuenow'),
          over: document.documentElement.scrollWidth - innerWidth,
          tops: ['.observer', '#stage', '#title', '#menus', '#filters', '#manifolds', '#member', '#chart'].map((selector) => {
            const r = document.querySelector(selector).getBoundingClientRect();
            return selector + ' ' + Math.round(r.top) + ' ' + Math.round(r.height);
          }),
        };
      };`;
    const open = async (width: number) => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: false });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
      await chrome.evaluate(READY);
    };
    const drag = async (from: number, to: number) => {
      const at = (type: string, x: number, buttons: number) =>
        chrome.send('Input.dispatchMouseEvent', { type, x, y: 450, button: 'left', buttons, clickCount: 1 });
      await at('mousePressed', from, 1);
      await at('mouseMoved', (from + to) / 2, 1);
      await at('mouseMoved', to, 1);
      await at('mouseReleased', to, 0);
      return run<Columns>(`${HELPERS} return columns();`);
    };

    it('is changed by a drag of the divider between 440 px and the window less 480 px, keeps the other parts at their heights, and goes back to the width at the opening with Home', async () => {
      await open(1920);
      const first = await run<Columns>(`window.before = places(); ${HELPERS} return columns();`);
      const wider = await drag(first.stage, first.stage - 200);
      expect(wider).toEqual({ ...first, stage: first.stage - 200, column: 872, value: '872' });
      const widest = await drag(wider.stage, 0);
      expect(widest).toEqual({ ...first, stage: 480, column: 1440, value: '1440' });
      const narrowest = await drag(widest.stage, 1919);
      expect(narrowest).toEqual({ ...first, stage: 1480, column: 440, value: '440' });
      const back = await run<Columns & { moved: string[] }>(`${HELPERS}
        divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
        const now = await columns();
        return { ...now, moved: moved(before) };`);
      expect(back).toEqual({ ...first, moved: [] });
      expect(await errors()).toEqual([]);
    }, 60_000);
  });

  for (const { name, width, height, phone } of [
    { name: 'a desktop with the side column at its narrowest', width: 1280, height: 800, phone: false },
    { name: 'a phone 320 px wide', width: 320, height: 640, phone: true },
  ]) {
    it(`keeps each label and value of C, T, source, and μ whole, ${phone ? 'in one column' : 'in two rows of two'}, the page as wide as the window, and the cells in place at the longest period and the largest Jacobi constant of the catalog, in both unit systems, on ${name}`, async () => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
      await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
      await chrome.evaluate(READY);
      if (!phone)
        await run(`
          const divider = document.querySelector('#first > tycho-divider');
          for (let k = 0; k < 40; k++) divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
          await settle();`);
      const seen = await run<{ side: number; rows: number[][]; reached: boolean[]; clipped: string[]; wide: number[]; switched: boolean[]; moves: string[] }>(`
        const { catalog } = catalogPage;
        const records = [...catalog.records.values()].filter((r) => r.limits);
        const days = (r) => catalog.system(r.system).tunit / 86400;
        const strongest = records.reduce((a, b) => (b.limits.stability[1] > a.limits.stability[1] ? b : a));
        const longest = records.reduce((a, b) => (b.limits.period[1] * days(b) > a.limits.period[1] * days(a) ? b : a));
        const largest = records.reduce((a, b) => (Math.abs(b.limits.jacobi[1]) > Math.abs(a.limits.jacobi[1]) ? b : a));
        const unit = async (id) => {
          const input = document.querySelector('#units input[value=' + id + ']');
          input.checked = true;
          input.dispatchEvent(new Event('change', { bubbles: true }));
          await settle();
        };
        const go = async (r, size) => {
          await set(control('system'), r.system);
          await set(control('family'), r.family);
          if (r.libr !== null) await set(control('libr'), String(r.libr));
          if (r.branch !== null) await set(control('branch'), r.branch);
          const { slot } = catalogPage;
          const sizes = slot.members.map((m) => Math.abs(size(slot.branch.member(m))));
          await set(control('member'), sizes.indexOf(Math.max(...sizes)));
          return slot.record.key === r.key;
        };
        const cells = () => [...catalogPage.ui.readouts.shadowRoot.querySelectorAll('.rgrid > div')];
        const clipped = () =>
          cells().flatMap((cell) => {
            const label = cell.querySelector('dt > span');
            const b = cell.querySelector('b');
            const text = document.createRange();
            text.selectNodeContents(b);
            const out = label.scrollWidth > label.clientWidth + 0.5 ? ['the label ' + label.textContent] : [];
            const box = b.getBoundingClientRect();
            if (text.getBoundingClientRect().width > box.width + 0.5 || box.right > cell.getBoundingClientRect().right + 0.5) out.push('the value ' + b.textContent);
            return out;
          });
        const boxes = () =>
          cells().flatMap((cell) => [cell, ...cell.querySelectorAll('dt, dd, b')]).map((e) => {
            const r = e.getBoundingClientRect();
            return [r.left, r.top + scrollY, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(' ');
          });
        const tops = cells().map((c) => Math.round(c.getBoundingClientRect().top));
        const out = {
          side: parseFloat(getComputedStyle(document.querySelector('#first')).getPropertyValue('--side')),
          rows: [...new Set(tops)].map((t) => tops.flatMap((top, k) => (top === t ? [k] : []))),
          reached: [],
          clipped: [],
          wide: [],
          switched: [],
          moves: [],
        };
        let before = null;
        for (const [r, size] of [[longest, (m) => m.period], [largest, (m) => m.jacobi], [strongest, (m) => m.stability]]) {
          out.reached.push(await go(r, size));
          for (const id of ['km', 'du']) {
            await unit(id);
            const where = r.key + ' in ' + id;
            out.clipped.push(...clipped().map((c) => where + ': ' + c));
            out.wide.push(document.documentElement.scrollWidth - document.documentElement.clientWidth);
            const now = boxes();
            if (before !== null) out.moves.push(...now.filter((b, k) => b !== before[k]).map((b) => where + ': ' + b));
            before = now;
          }
        }
        for (const id of new Set(records.map((r) => r.system))) {
          const from = catalogPage.slot.record.system;
          if (id === from) continue;
          const others = places();
          await set(control('system'), id);
          out.switched.push(catalogPage.slot.record.system === id);
          out.moves.push(...moved(others).map((place) => 'from ' + from + ' to ' + id + ', ' + place));
        }
        return out;`);
      expect(await errors()).toEqual([]);
      if (!phone) expect(seen.side).toBe(440);
      expect(seen.rows).toEqual(
        phone
          ? [[0], [1], [2], [3]]
          : [
              [0, 1],
              [2, 3],
            ],
      );
      expect(seen.reached).toEqual([true, true, true]);
      expect(seen.clipped).toEqual([]);
      expect(seen.wide).toEqual([0, 0, 0, 0, 0, 0]);
      if (fullObserver) expect(seen.switched).toContain(true);
      expect(seen.switched).not.toContain(false);
      expect(seen.moves).toEqual([]);
    }, 120_000);
  }

  for (const { name, width, height, phone } of [
    { name: 'a desktop', width: 1440, height: 900, phone: false },
    { name: 'a phone', width: 390, height: 844, phone: true },
    { name: 'a phone 320 px wide', width: 320, height: 640, phone: true },
  ])
    it(`shows the values of 1 DU and 1 TU of the system in the cog in both unit systems, whole and with every other part in place for the largest and the smallest system, on ${name}`, async () => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
      await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
      await chrome.evaluate(READY);
      const seen = await run<{ text: string[]; system: number[]; moves: string[]; outside: string[]; rows: number[] }>(`
        cog().click();
        const panel = document.querySelector('#settings');
        const line = panel.querySelector('tycho-units');
        const spans = [...line.shadowRoot.querySelectorAll('span')];
        const read = () => spans.map((s) => s.textContent.split(/[^!-~]+/).join(' ')).join(' ');
        const boxes = () => [...panel.querySelectorAll('*'), ...spans].map((e) => {
          const r = e.getBoundingClientRect();
          return e.tagName + ' ' + [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(' ');
        });
        const out = { text: [read()], system: [], moves: [], outside: [], rows: [] };
        const s = catalogPage.catalog.system(catalogPage.slot.record.system);
        out.system = [s.lunit, s.tunit / 86400];
        for (const id of ['km', 'du']) {
          const unit = panel.querySelector('#units input[value=' + id + ']');
          unit.checked = true;
          unit.dispatchEvent(new Event('change', { bubbles: true }));
          await settle();
          out.text.push(read());
        }
        const { systems } = catalogPage.catalog;
        const ends = ['lunit', 'tunit'].flatMap((key) => {
          const sorted = [...systems].sort((a, b) => a[key] - b[key]);
          return [sorted[0], sorted.at(-1)];
        });
        ends.push({ lunit: 227939200, tunit: 9446000 });
        for (const spacing of ['', '0.75px']) {
          line.style.letterSpacing = spacing;
          const before = boxes();
          for (const { lunit, tunit } of ends) {
            line.values = { length: lunit, time: tunit };
            out.moves.push(...boxes().filter((b, k) => b !== before[k]));
            const edge = panel.getBoundingClientRect().right;
            for (const s of spans) if (s.getBoundingClientRect().right > edge) out.outside.push(spacing + ' ' + s.textContent);
          }
          out.rows.push(new Set(spans.map((s) => s.getBoundingClientRect().top)).size);
        }
        cog().click();
        return out;`);
      expect(await errors()).toEqual([]);
      expect(seen.text).toHaveLength(3);
      for (const text of seen.text) expect(text).toBe(`1 DU = ${seen.system[0]!.toFixed(1)} km, 1 TU = ${seen.system[1]!.toFixed(6)} days`);
      expect(seen.moves).toEqual([]);
      expect(seen.outside).toEqual([]);
      if (!phone) expect(seen.rows).toEqual([1, 1]);
    }, 60_000);

  describe('colors the current orbit by its local stability, and the members and the member strip by the stability index', () => {
    const ALONG = `
        const v = document.querySelector('tycho-viewer');
        const orbit = catalogPage.drawn.bold.orbit;
        const { alongOrbit } = await import(new URL('parameter-panel.js', location.href).href);
        const values = alongOrbit(orbit, 'local');
        const { time } = orbit;
        const at = (q) => {
          const t = time[0] + q * (time[time.length - 1] - time[0]);
          let k = 1;
          while (k < time.length - 1 && time[k] < t) k++;
          const w = (t - time[k - 1]) / (time[k] - time[k - 1]);
          return (1 - w) * values[k - 1] + w * values[k];
        };
        const [lo, hi] = v.scene.panels.rotating.layers.find((l) => l.sets?.set === 'orbit').color.range;
        const n = v.scene.clock.frame_count;
        const along = Array.from({ length: n }, (_, f) => at(f / n));`;
    const loopDistance = (n: number) => (a: number, b: number) => Math.min((a - b + n) % n, (b - a + n) % n);

    it('moves the clock to the nearest time at which the local stability of the orbit takes the value clicked on its colorbar', async () => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
      await chrome.evaluate(READY);
      const bar = await run<{ x: number; y: number; title: string; along: number[]; clicked: number; start: number }>(`
        await set(control('member'), Math.floor(control('member').count / 2));
        await set(control('color'), 'local');
        ${ALONG}
        const start = Math.round(n / 3);
        v.seekFrame(start);
        await settle();
        const g = v.shadowRoot.querySelector('.panel .cbar-g');
        const r = g.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.bottom - 0.3 * r.height, title: g.title, along, clicked: lo + 0.3 * (hi - lo), start };`);
      expect(bar.title).toBe('Drag or click to move the clock to the nearest time at this value');
      const frames: number[] = [];
      for (let k = 0; k < 2; k++) {
        for (const type of ['mousePressed', 'mouseReleased'] as const)
          await chrome.send('Input.dispatchMouseEvent', { type, x: bar.x, y: bar.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
        const [frame, scrub] = await run<[number, number]>(
          `await settle(); return [document.querySelector('tycho-viewer').store.frame, catalogPage.ui.scrub.value];`,
        );
        expect(scrub, 'the clock bar of the page follows the clock').toBe(frame);
        frames.push(frame);
      }
      const n = bar.along.length;
      const distance = loopDistance(n);
      const landings: number[] = [];
      for (let f = 0; f < n; f++) {
        const [a, b] = [bar.along[f]! - bar.clicked, bar.along[(f + 1) % n]! - bar.clicked];
        if (b === 0 || Math.sign(a) !== Math.sign(b)) landings.push(Math.abs(a) <= Math.abs(b) ? f : (f + 1) % n);
      }
      expect(landings.length, 'the clicked value is taken at more than one time').toBeGreaterThan(1);
      const nearest = Math.min(...landings.map((f) => distance(f, bar.start)));
      expect(Math.min(...landings.map((f) => distance(f, frames[0]!))), 'the local stability takes the clicked value at the frame').toBeLessThanOrEqual(1);
      expect(distance(frames[0]!, bar.start)).toBeLessThanOrEqual(nearest + 1);
      expect(frames[1], 'a second click on the same value keeps the clock').toBe(frames[0]);
      expect(await errors()).toEqual([]);
    }, 120_000);

    it('computes the local stability stepwise, cancels on rapid member changes, and keeps every part in place from computing to ready', async () => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
      await chrome.evaluate(READY);
      const seen = await run<{
        started: boolean;
        canceled: boolean;
        settled: boolean;
        matches: boolean;
        pageMoved: string[];
        panelMoved: string[];
      }>(`
        const v = document.querySelector('tycho-viewer');
        const { alongCached } = await import(new URL('parameter-panel.js', location.href).href);
        await set(control('color'), 'local');
        const panel = () =>
          [...v.shadowRoot.querySelectorAll('.panel *')]
            .filter((e) => !e.closest('.cbar-g'))
            .map((e) => {
              const r = e.getBoundingClientRect();
              return e.tagName + ' ' + e.className + ': ' + [r.left, r.top, r.width, r.height].map((x) => Math.round(x * 10) / 10).join(' ');
            });
        const member = control('member').shadowRoot.querySelector('tycho-slider');
        const pickNow = (pos) => {
          member.value = String(pos);
          member.dispatchEvent(new Event('input', { bubbles: true }));
        };
        const a = Math.min(3, control('member').count - 1);
        const b = Math.min(8, control('member').count - 1);
        pickNow(a);
        const firstJob = catalogPage.local.job;
        const started = firstJob !== null && alongCached(catalogPage.drawn.bold.orbit, 'local') === undefined;
        await new Promise((r) => requestAnimationFrame(r));
        const beforePage = places();
        const beforePanel = panel();
        pickNow(b);
        const canceled = firstJob !== null && catalogPage.local.job !== firstJob;
        await settle();
        const values = alongCached(catalogPage.drawn.bold.orbit, 'local');
        const color = v.scene.panels.rotating.layers.find((l) => l.sets?.set === 'orbit').color;
        const expected = tycho.localStabilityRange(values, catalogPage.view.dimensional ? catalogPage.catalog.system(catalogPage.slot.record.system).tunit / 86400 : 1);
        return {
          started,
          canceled,
          settled: catalogPage.local.job === null && values !== undefined,
          matches: Math.abs(color.range[0] - expected[0]) < 1e-12 && Math.abs(color.range[1] - expected[1]) < 1e-12,
          pageMoved: moved(beforePage),
          panelMoved: panel().filter((p, k) => p !== beforePanel[k]),
        };`);
      expect(seen.started).toBe(true);
      expect(seen.canceled).toBe(true);
      expect(seen.settled).toBe(true);
      expect(seen.matches).toBe(true);
      expect(seen.pageMoved).toEqual([]);
      expect(seen.panelMoved).toEqual([]);
      expect(await errors()).toEqual([]);
    }, 120_000);

    it('keeps the local stability after a reload and an undo', async () => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
      await chrome.evaluate(READY);
      await run(`await set(control('color'), 'local'); window.name = 'kept'; await new Promise((r) => setTimeout(r, 300));`);
      await chrome.send('Page.reload', {});
      await chrome.evaluate(READY);
      const seen = await run<string[]>(`
        window.name = '';
        const out = [catalogPage.view.colormapVariable, control('color').value];
        await set(control('color'), 'jacobi');
        catalogPage.undo.history.undo();
        await settle();
        out.push(catalogPage.view.colormapVariable, control('color').value);
        return out;`);
      expect(await errors()).toEqual([]);
      expect(seen).toEqual(['local', 'local', 'local', 'local']);
    }, 60_000);
  });

  describe('the Object menu of the title row, which saves the member and its family and sends the member to the tools of the header', () => {
    const open = async ({ width, height, phone } = SIZES[0]!) => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
      await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
      await chrome.evaluate(READY);
      await chrome.evaluate(`(() => {
        window.m = document.querySelector('#object-menu');
        window.entries = () => [...m.shadowRoot.querySelectorAll('.menu > *')].map((e) => (e.tagName === 'BUTTON' ? [e.textContent, e.disabled] : [e.tagName, e.textContent]));
        window.opened = [];
        window.open = (url, target, features) => (opened.push([url, target, features]), null);
        window.saved = [];
        HTMLAnchorElement.prototype.click = function () { if (this.download) saved.push([this.download, this.href]); };
      })()`);
    };

    for (const size of SIZES) {
      describe(`on ${size.name}`, () => {
        beforeAll(() => open(size), 60_000);

        it('send a planar member to each tool, with its link in a new tab after a Cmd-click and through the tab store in the same tab otherwise, or with its link of any length when the tab store does not answer, and disable the tools in place for a spatial member', async () => {
          const seen = await run<{
            planar: boolean[];
            spatial: boolean[];
            links: string[];
            same: boolean[];
            object: string[];
            here: unknown[];
            long: unknown[];
            refused: unknown[];
            late: boolean;
            moved: string[];
          }>(`
            await set(control('family'), 'lyapunov');
            await catalogPage.sent;
            const { catalog, slot, ui } = catalogPage;
            const address = catalog.address(slot.record.key, slot.member);
            const found = await tycho.lookup(address, { catalog: new URL('../catalog/', location.href).href });
            const planar = m.targets.map((t) => t.disabled === true);
            opened.length = 0;
            for (const t of m.targets) m.dispatchEvent(new CustomEvent('tycho-object-send', { detail: { id: t.id, object: m.object, newTab: true } }));
            const links = opened.map(([url]) => url);
            const first = opened[0];
            const { send, navigate } = tycho.session;
            const here = [];
            tycho.session.send = async (to, objects) => void here.push(['send', to, objects.length === 1 && JSON.stringify(objects[0]) === JSON.stringify(found.object)]);
            tycho.session.navigate = (to) => here.push(['navigate', to]);
            for (const t of m.targets) m.dispatchEvent(new CustomEvent('tycho-object-send', { detail: { id: t.id, object: m.object, newTab: false } }));
            const long = catalogPage.ui.sends[0];
            long.href += '&padding=' + 'x'.repeat(1800);
            const strip = document.querySelector('tycho-member-strip');
            await set(strip, Number(strip.shadowRoot.querySelector('tycho-slider').value) + 1);
            await catalogPage.sent;
            const enabled = m.targets.map((t) => t.disabled === true);
            opened.length = 0;
            m.dispatchEvent(new CustomEvent('tycho-object-send', { detail: { id: long.id, object: m.object, newTab: true } }));
            tycho.session.send = async () => false;
            const refusedFrom = here.length;
            for (const t of m.targets) {
              m.dispatchEvent(new CustomEvent('tycho-object-send', { detail: { id: t.id, object: m.object, newTab: false } }));
              await new Promise((resolve) => setTimeout(resolve, 0));
            }
            const sentTo = here.slice(refusedFrom).map(([, to]) => to);
            const absolute = (href) => new URL(href, document.baseURI).href;
            const refused = await Promise.all(
              sentTo.slice(0, 4).map(async (to, i) => [
                to.split('#')[0] === absolute(ui.sends[i].href),
                JSON.stringify((await tycho.decodeLink(to))[0]) === JSON.stringify(m.object),
              ]),
            );
            const longLink = [enabled, sentTo.length, sentTo[0].length > 1800, opened.map(([url]) => absolute(url) === sentTo[0])];
            long.href = long.id;
            let answer;
            tycho.session.send = () => new Promise((resolve) => (answer = resolve));
            const pressed = ui.sends[1].link;
            m.dispatchEvent(new CustomEvent('tycho-object-send', { detail: { id: m.targets[1].id, object: m.object, newTab: false } }));
            await set(control('family'), 'halo');
            answer(false);
            await new Promise((resolve) => setTimeout(resolve, 0));
            const late = here.at(-1)[1] === absolute(pressed);
            await set(control('family'), 'lyapunov');
            await catalogPage.sent;
            Object.assign(tycho.session, { send, navigate });
            const before = places();
            await set(control('family'), 'halo');
            await catalogPage.sent;
            return {
              planar,
              spatial: m.targets.map((t) => t.disabled === true),
              links: links.map((l) => (l.includes('#tyo=') ? l.slice(0, l.indexOf('#tyo=') + 5) : l)),
              same: await Promise.all(links.slice(0, 4).map(async (l) => JSON.stringify((await tycho.decodeLink(l))[0]) === JSON.stringify(found.object))),
              object: [links[4], '../o/#' + address, first[1], first[2]],
              here: here
                .slice(0, 5)
                .map(([how, to, same], i) => [how, to === new URL(i < 4 ? links[i].slice(0, links[i].indexOf('#')) : links[i], document.baseURI).href, same ?? true]),
              long: longLink,
              refused,
              late,
              moved: moved(before),
            };`);
          const access = `${origin}${PREFIX}access/?for=`;
          expect(seen.planar).toEqual([false, false, false, false, false]);
          expect(seen.links.slice(0, 4)).toEqual([
            `${access}propagator#tyo=`,
            `${access}corrector#tyo=`,
            `${access}optimizer&role=departure#tyo=`,
            `${access}optimizer&role=arrival#tyo=`,
          ]);
          expect(seen.same).toEqual([true, true, true, true]);
          expect(seen.object).toEqual([seen.object[1], seen.object[1], '_blank', 'noopener']);
          expect(seen.here).toEqual([
            ['send', true, true],
            ['send', true, true],
            ['send', true, true],
            ['send', true, true],
            ['navigate', true, true],
          ]);
          expect(seen.refused).toEqual(Array(4).fill([true, true]));
          expect(seen.late).toBe(true);
          expect(seen.long).toEqual([[false, false, false, false, false], 5, true, [true]]);
          expect(seen.spatial).toEqual([true, true, true, true, false]);
          expect(seen.moved).toEqual([]);
          expect(await errors()).toEqual([]);
        });

        it('save the member as a .tyo file of its periodic orbit, and the family as a .tyo file of kind family, the object of its branch in the catalog', async () => {
          const seen = await run<unknown>(`
            await set(control('family'), 'lyapunov');
            const { catalog, slot } = catalogPage;
            saved.length = 0;
            const save = (id) => m.dispatchEvent(new CustomEvent('tycho-object-save', { detail: { id }, cancelable: true }));
            save('family');
            for (const t0 = Date.now(); saved.length === 0 && Date.now() - t0 < 10000; ) await new Promise((r) => setTimeout(r, 50));
            const [[name, href]] = saved;
            const [family] = await tycho.read(await (await fetch(href)).blob());
            const record = catalog.records.get(slot.record.key);
            return {
              name,
              kind: family.kind,
              identifier: tycho.identifier(family) === record.identifier && name === record.identifier + '.tyo',
              rows: family.recipe.state.shape[1],
              member: [m.object.kind, tycho.identifier(m.object) === catalog.address(slot.record.key, slot.member).split('@')[0]],
              kept: save('member'),
            };`);
          expect(seen).toEqual({
            name: expect.stringMatching(/\.tyo$/),
            kind: 'family',
            identifier: true,
            rows: 6,
            member: ['periodic-orbit', true],
            kept: true,
          });
          expect(await errors()).toEqual([]);
        });
      });
    }
  });

  describe('the pick mode, in which a tool opens the catalog to pick a member in a role', () => {
    const at = async (url: string, { width, height, phone } = SIZES[0]!) => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
      await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
      await chrome.send('Page.navigate', { url });
    };

    for (const size of SIZES) {
      it(`shows Use as <role> at the right end of the footer of the viewer only in the pick mode, leaves room for the scrubber, and keeps every part in place when the clock is played and paused, on ${size.name}`, async () => {
        const look = `
          const use = document.querySelector('button[name=use]');
          const clock = document.querySelector('#clock').getBoundingClientRect();
          const v = document.querySelector('tycho-viewer').getBoundingClientRect();
          const r = use?.getBoundingClientRect();
          const root = document.querySelector('tycho-viewer').shadowRoot;
          const reset = root.querySelector('[aria-label="Reset scene"]').getBoundingClientRect();
          return {
            use: use ? [use.textContent, use.assignedSlot?.name === 'action' && r.right <= v.right && r.left > v.left + v.width / 2, r.height >= 24, r.bottom <= v.bottom && (r.right <= clock.left || r.left >= clock.right || r.bottom <= clock.top || r.top >= clock.bottom)] : null,
            scrubber: document.querySelector('#clock tycho-clock').shadowRoot.querySelector('input').getBoundingClientRect().width / clock.width,
            clear: [use, root.querySelector('tycho-legend')].every((e) => {
              const b = e?.getBoundingClientRect();
              return b === undefined || b.right <= reset.left || b.left >= reset.right || b.bottom <= reset.top || b.top >= reset.bottom;
            }),
            wide: document.documentElement.scrollWidth - innerWidth,
          };`;
        await at(`${origin}${PREFIX}catalog/`, size);
        await chrome.evaluate(READY);
        const plain = await run<{ use: unknown; scrubber: number; clear: boolean; wide: number }>(look);
        await at(`${origin}${PREFIX}catalog/?pick=departure&tool=optimizer`, size);
        await chrome.evaluate(READY);
        const picking = await run<{ use: unknown; scrubber: number; clear: boolean; wide: number }>(look);
        expect(plain.use).toBeNull();
        expect(picking.use).toEqual(['Use as departure', true, true, true]);
        expect(picking.scrubber).toBeGreaterThan(0.3);
        expect(picking.clear).toBe(true);
        expect(picking.wide).toBeLessThanOrEqual(0);
        const moved = await run<string[][]>(`
          const before = places();
          const out = [];
          for (let k = 0; k < 2; k++) {
            document.querySelector('#clock tycho-clock').shadowRoot.querySelector('button').click();
            await settle();
            out.push(moved(before).filter((p) => !/^(SPAN time|path|rect|circle|line|polyline) /.test(p)));
          }
          return out;`);
        expect(moved).toEqual([[], []]);
        expect(await errors()).toEqual([]);
      }, 60_000);
    }

    const opening = `
      const { slot, ui } = catalogPage;
      const family = ui.family;
      return {
        record: [slot.record.system, slot.record.family, slot.record.libr, slot.record.branch],
        member: slot.member,
        middle: slot.members[slot.members.length >> 1],
        locked: [...family.options].filter((o) => o.disabled).map((o) => [o.value, o.textContent, o.title]),
        open: [...family.options].filter((o) => !o.disabled).map((o) => o.value),
        families: [...family.options].map((o) => catalogPage.catalog.families.find((f) => f.id === o.value)).map((f) => [f.id, f.name, f.planar === true]),
      };`;
    type Opening = { record: unknown[]; member: number; middle: number; locked: string[][]; open: string[]; families: [string, string, boolean][] };

    it('opens on the member passed in its address, and on a planar family for the optimizer when a spatial one is passed', async () => {
      await at(`${origin}${PREFIX}catalog/?pick=departure&tool=optimizer&system=earth-moon&family=lyapunov&point=1&member=3`);
      await chrome.evaluate(READY);
      const lyapunov = await run<Opening>(opening);
      await at(`${origin}${PREFIX}catalog/?pick=arrival&tool=corrector&system=earth-moon&family=halo&point=1&branch=S&member=2`);
      await chrome.evaluate(READY);
      const halo = await run<Opening>(opening);
      await at(`${origin}${PREFIX}catalog/?pick=arrival&tool=optimizer&system=earth-moon&family=halo&point=1&branch=S&member=2`);
      await chrome.evaluate(READY);
      const refused = await run<Opening>(opening);
      expect([lyapunov.record, lyapunov.member]).toEqual([['earth-moon', 'lyapunov', 1, null], 3]);
      expect([halo.record, halo.member, halo.locked]).toEqual([['earth-moon', 'halo', 1, 'S'], 2, []]);
      expect(refused.record).toEqual(['earth-moon', 'lyapunov', 1, null]);
      expect(await errors()).toEqual([]);
    }, 60_000);

    it('sends the current member to the opener as an Object and closes its window', async () => {
      await at(`${origin}${PREFIX}opener/`);
      const seen = await run<{ kind: string; same: boolean; closed: boolean; ref: boolean }>(`
        for (const t0 = Date.now(); !window.tycho; await new Promise((r) => setTimeout(r, 50))) {
          if (Date.now() - t0 > 10000) throw new Error('the opener did not load the runtime');
        }
        const picked = tycho.pickFromCatalog('departure', { catalog: '../catalog/', tool: 'optimizer' });
        const t0 = Date.now();
        while (!popup.catalogPage || !popup.document.querySelector('tycho-viewer')?.state) {
          if (Date.now() - t0 > 30000) throw new Error('the catalog did not load in its window');
          await new Promise((r) => setTimeout(r, 50));
        }
        await popup.catalogPage.idle();
        const { catalog, slot } = popup.catalogPage;
        const expected = popup.tycho.identifier(catalog.object(slot.record.key, slot.member));
        const { system, family, libr, branch } = slot.record;
        const ref = { system, family, point: libr, branch, member: slot.member };
        popup.document.querySelector('button[name=use]').click();
        const object = await picked;
        for (const t0 = Date.now(); !popup.closed && Date.now() - t0 < 10000; ) await new Promise((r) => setTimeout(r, 20));
        return { kind: object.kind, same: tycho.identifier(object) === expected, closed: popup.closed, ref: JSON.stringify(tycho.pickedRef(object)) === JSON.stringify(ref) };`);
      expect(seen).toEqual({ kind: 'periodic-orbit', same: true, closed: true, ref: true });
    }, 60_000);

    it('goes to the tool with the role and the member in its address when the catalog has no opener', async () => {
      await at(`${origin}${PREFIX}catalog/?pick=arrival&tool=optimizer`);
      await chrome.evaluate(READY);
      const expected = await run<string>(`
        const { catalog, slot } = catalogPage;
        const id = tycho.identifier(catalog.object(slot.record.key, slot.member));
        document.querySelector('button[name=use]').click();
        return id;`);
      type Back = { path: string; role: string | null; same: boolean; ref: unknown };
      let back: Back | null = null;
      for (let t0 = Date.now(); back === null && Date.now() - t0 < 15000; await new Promise((r) => setTimeout(r, 100))) {
        back = await chrome
          .evaluate<Back | null>(
            `(async () => {
              if (!location.pathname.endsWith('/optimizer/') || !window.tycho) return null;
              const [object] = await tycho.decodeLink(location.hash);
              return { path: location.pathname, role: new URL(location.href).searchParams.get('role'), same: tycho.identifier(object) === ${JSON.stringify(expected)}, ref: tycho.catalogRef() };
            })()`,
          )
          .catch(() => null);
      }
      expect(back).toMatchObject({ path: `${PREFIX}optimizer/`, role: 'arrival', same: true, ref: { system: 'earth-moon', family: 'lyapunov' } });
      expect(typeof (back!.ref as { member?: unknown }).member).toBe('number');
    }, 60_000);
  });
});
