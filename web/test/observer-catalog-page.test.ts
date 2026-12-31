import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';
import { plain, separators, type Separator } from './separators';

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

      it('displays its separators without a bar, and with the cursor of their direction', async () => {
        expect(await run<Separator[]>(`return ${separators('document')};`)).toEqual(
          (phone ? (['row-resize'] as const) : (['row-resize', 'col-resize'] as const)).map(plain),
        );
      });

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

      it('plays and pauses with one button left of the scrubber of the clock bar, a range input displayed as a filled dot, and keeps Play out of the strip', async () => {
        const look = `
          const v = document.querySelector('tycho-viewer');
          const clock = document.querySelector('#clock tycho-clock');
          const play = clock.shadowRoot.querySelector('button');
          const scrub = clock.shadowRoot.querySelector('input');
          const a = play.getBoundingClientRect(), b = scrub.getBoundingClientRect();
          return { sliders: document.querySelectorAll('#clock tycho-slider').length, plays: document.querySelectorAll('#clock tycho-clock').length,
            scrub: [scrub.type, scrub.getAttribute('aria-label')], left: a.right <= b.left, label: play.getAttribute('aria-label'), playing: v.playing,
            tools: v.toolStrip.toolIds.filter((id) => !v.toolStrip.button(id).hidden && /play|clock/.test(id)), height: b.height };`;
        type Look = { sliders: number; plays: number; scrub: string[]; left: boolean; label: string; playing: boolean; tools: string[]; height: number };
        const before = await run<Look>(look);
        expect(before).toMatchObject({ sliders: 0, plays: 1, scrub: ['range', 'Time'], left: true, label: 'Play (k)', playing: false, tools: [] });
        expect(before.height).toBeLessThanOrEqual(phone ? 28 : 18);
        await run(`document.querySelector('#clock tycho-clock').shadowRoot.querySelector('button').click(); await settle();`);
        expect(await run<Look>(look)).toMatchObject({ label: 'Pause (k)', playing: true });
        await run(`document.querySelector('#clock tycho-clock').shadowRoot.querySelector('button').click(); await settle();`);
        expect(await run<Look>(look)).toMatchObject({ label: 'Play (k)', playing: false });
        expect(await errors()).toEqual([]);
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

      it('links the current member to its page on the object tool, and saves the tool as HTML from a link with the size of the file', async () => {
        const seen = await run<{ link: string; address: string; single: string; text: string; status: number }>(`
          const { catalog, slot, ui } = catalogPage;
          const single = document.querySelector('.observer a[download]');
          return {
            link: ui.objectLink,
            address: catalog.address(slot.record.key, slot.member),
            single: single.href,
            text: single.textContent,
            status: (await fetch(single.href, { method: 'HEAD' })).status,
          };`);
        expect(seen.link).toBe(`../o/#${seen.address}`);
        expect(seen.address).toMatch(/^[0-9a-z]{32}@2026\.12\/earth-moon\/halo\/L1\/N$/);
        expect(seen.text).toMatch(/^Save as HTML, [0-9.]+ MB$/);
        expect(seen.single).toBe(`${origin}${PREFIX}catalog/periodic-orbit-catalog.html`);
        expect(seen.status).toBe(200);
      });

      it('docks the Table to the bottom right corner of the panel, with the chips of Columns in lines of positions, velocities, and the rest, and keeps it off the legend while it is narrower than the room beside the legend', async () => {
        const seen = await run<{ lines: string[][]; right: number; kept: boolean; clear: boolean; grew: boolean }>(`
          const v = document.querySelector('tycho-viewer');
          const table = catalogPage.ui.table;
          v.showTable(true);
          await settle();
          const panel = table.parentElement.getBoundingClientRect();
          const legend = v.shadowRoot.querySelector('tycho-legend').getBoundingClientRect();
          const chip = (key) => table.shadowRoot.querySelector('.chip[data-key="' + key + '"]');
          table.shadowRoot.querySelector('.cols').click();
          const chips = [...table.shadowRoot.querySelectorAll('.chip')];
          const places = () => [...table.shadowRoot.querySelectorAll('.chip')].map((c) => JSON.stringify(c.getBoundingClientRect()));
          const tops = [...new Set(chips.map((c) => Math.round(c.getBoundingClientRect().top)))];
          const lines = tops.map((t) => chips.filter((c) => Math.round(c.getBoundingClientRect().top) === t).map((c) => c.dataset.key));
          const wide = table.getBoundingClientRect();
          const before = places();
          let kept = true;
          const hidden = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'jacobi', 'period', 'stability'];
          for (const key of hidden) {
            chip(key).click();
            await settle();
            kept &&= places().every((p, k) => p === before[k]);
          }
          const narrow = table.getBoundingClientRect();
          const clear = narrow.left >= legend.right || narrow.top >= legend.bottom;
          for (const key of hidden) chip(key).click();
          table.shadowRoot.querySelector('.cols').click();
          v.showTable(false);
          await settle();
          return { lines, right: Math.abs(narrow.right - panel.right) + Math.abs(wide.right - panel.right), kept, clear, grew: narrow.left > wide.left };`);
        expect(seen.lines).toEqual([
          ['x', 'y', 'z'],
          ['vx', 'vy', 'vz'],
          ['jacobi', 'period', 'stability', 'source'],
        ]);
        expect(seen.right).toBeLessThan(1);
        expect(seen.kept).toBe(true);
        expect(seen.grew).toBe(true);
        expect(seen.clear).toBe(true);
        expect(await errors()).toEqual([]);
      });

      it.skipIf(phone)(
        'opens the Table with every column to the right of the legend at 1440x900 and 1280x800, scrolls the columns that do not fit, and moves neither the legend nor the other parts when a column is hidden or shown',
        async () => {
          type Seen = { gap: number; scrolls: boolean; inside: boolean; kept: boolean; legend: boolean; moved: string[] };
          const seen: Record<string, Seen> = {};
          for (const [w, h] of [
            [1440, 900],
            [1280, 800],
          ]) {
            await chrome.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
            seen[`${w}x${h}`] = await run<Seen>(`
              await settle();
              const v = document.querySelector('tycho-viewer');
              const table = catalogPage.ui.table;
              v.showTable(true);
              await settle();
              const legendOf = () => v.shadowRoot.querySelector('tycho-legend');
              const box = (e) => JSON.stringify(e.getBoundingClientRect());
              const legend = legendOf().getBoundingClientRect();
              const at = table.getBoundingClientRect();
              const panel = table.parentElement.getBoundingClientRect();
              const sc = table.shadowRoot.querySelector('.sc');
              const scrolls = sc.scrollWidth > sc.clientWidth;
              const before = places();
              const legendBefore = box(legendOf());
              let kept = true;
              let legendKept = true;
              const chip = (key) => table.shadowRoot.querySelector('.chip[data-key="' + key + '"]');
              table.shadowRoot.querySelector('.cols').click();
              for (const key of ['stability', 'period', 'vz']) {
                chip(key).click();
                await settle();
                kept &&= moved(before).length === 0;
                legendKept &&= box(legendOf()) === legendBefore;
              }
              for (const key of ['vz', 'period', 'stability']) {
                chip(key).click();
                await settle();
                kept &&= moved(before).length === 0;
                legendKept &&= box(legendOf()) === legendBefore;
              }
              table.shadowRoot.querySelector('.cols').click();
              const moves = moved(before);
              v.showTable(false);
              await settle();
              return { gap: at.left - legend.right, scrolls, inside: at.right <= panel.right + 0.5 && at.left >= panel.left - 0.5,
                kept, legend: legendKept, moved: moves };`);
          }
          await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
          await run('await settle();');
          for (const size of Object.keys(seen)) {
            expect(seen[size]!.gap, size).toBeGreaterThanOrEqual(5.5);
            expect(seen[size], size).toMatchObject({ inside: true, kept: true, legend: true, moved: [] });
          }
          expect(seen['1280x800']!.scrolls).toBe(true);
          expect(await errors()).toEqual([]);
        },
      );

      it(`lays the readouts C, T, stability, and source out in ${phone ? 'one column' : 'two rows of two'}, each label and value whole inside its cell`, async () => {
        const seen = await run<{ rows: number[][]; inside: boolean }>(`
          const cells = [...catalogPage.ui.readouts.shadowRoot.querySelectorAll('.rgrid > div')];
          const boxes = cells.map((c) => c.getBoundingClientRect());
          const tops = [...new Set(boxes.map((b) => Math.round(b.top)))];
          return {
            rows: tops.map((t) => boxes.flatMap((b, k) => (Math.round(b.top) === t ? [k] : []))),
            inside: cells.every((c) => {
              const label = c.querySelector('dt > span');
              return c.querySelector('b').getBoundingClientRect().right <= c.getBoundingClientRect().right + 0.5 && label.scrollWidth <= label.clientWidth;
            }),
          };`);
        expect(seen.rows).toEqual(
          phone
            ? [[0], [1], [2], [3]]
            : [
                [0, 1],
                [2, 3],
              ],
        );
        expect(seen.inside).toBe(true);
      });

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

      it('fetches the blobs of the displayed members of a branch and of the branches that it bifurcates into when the branch is first shown, and not again', async () => {
        const seen = await run<{
          after: number;
          again: number;
          missing: number;
          key: string;
          count: number;
          fetched: string[];
          drawn: { blob: string; count: number };
        }>(`
          const first = blobs().length;
          const before = new Set(blobs().map((url) => url.split('/').pop()));
          await set(control('family'), 'lyapunov');
          const after = blobs().length - first;
          await set(control('family'), 'halo');
          await set(control('family'), 'lyapunov');
          const { catalog, slot } = catalogPage;
          const manifest = await (await fetch(catalog.release.name + '/manifest.json')).json();
          const drawn = (key) => manifest.branches.find((b) => b.path === key).drawn;
          const needed = new Set(catalog.drawnWith(slot.record.key).map((key) => drawn(key).blob + '.tyd'));
          return {
            after,
            again: blobs().length - first,
            missing: [...needed].filter((name) => !before.has(name)).length,
            key: slot.record.key,
            count: slot.branch.count,
            fetched: blobs(),
            drawn: drawn(slot.record.key),
          };`);
        expect(await errors()).toEqual([]);
        expect(seen).toMatchObject({ key: 'earth-moon/lyapunov/L1', count: seen.drawn.count });
        expect(seen.after).toBe(seen.missing);
        expect(seen.again).toBe(seen.after);
        expect(seen.fetched.some((url) => url.endsWith(`/blob/${seen.drawn.blob}.tyd`))).toBe(true);
        expect(seen.count).toBeGreaterThan(1);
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

    for (const [width, column] of [
      [1001, 520],
      [1280, 520],
      [1485, 520],
      [1600, 560],
      [1920, 672],
      [2560, 896],
    ] as const) {
      it(`is ${column} px when the page is opened in a window ${width} px wide, i.e. 35 % of the window and at least 520 px`, async () => {
        await open(width);
        expect(await run<Columns>(`${HELPERS} return columns();`)).toMatchObject({ stage: width - column, column, value: String(column), over: 0 });
        expect(await errors()).toEqual([]);
      }, 60_000);
    }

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
      const seen = await run<{ side: number; rows: number[][]; reached: boolean[]; clipped: string[]; wide: number[]; moves: string[] }>(`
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
      expect(seen.moves).toEqual([]);
    }, 120_000);
  }

  for (const { name, width, height, phone, wider } of [
    { name: 'a desktop with wider letters', width: 1440, height: 900, phone: false, wider: true },
    { name: 'a short desktop', width: 1280, height: 720, phone: false, wider: false },
    { name: 'a phone turned sideways', width: 844, height: 390, phone: true, wider: false },
    { name: 'a phone with wider letters', width: 390, height: 844, phone: true, wider: true },
    { name: 'a phone 320 px wide', width: 320, height: 700, phone: true, wider: false },
  ])
    it(`keeps the plot legible with Filters and Manifolds open, and moves the separation above it by a drag and by the keys, with the other parts in place, on ${name}`, async () => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
      await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
      await chrome.evaluate(READY);
      interface Parts {
        top: Record<string, number>;
        height: Record<string, number>;
        scrolled: number;
        wide: number;
        now: number;
        across: string[];
      }
      const parts = (): Promise<Parts> =>
        run(`
          await settle();
          const names = ['#title', '#menus', '#stage', '#member', '#above-chart', '#chart', '.chart-box', '#filters', '#manifolds', '#about', '#sections'];
          const boxes = names.map((s) => [s, document.querySelector(s).getBoundingClientRect()]);
          const sections = document.querySelector('#sections');
          return {
            top: Object.fromEntries(boxes.map(([s, r]) => [s, r.height === 0 && s === '#sections' ? 0 : Math.round(r.top + scrollY)])),
            height: Object.fromEntries(boxes.map(([s, r]) => [s, Math.round(r.height)])),
            scrolled: sections.scrollHeight - sections.clientHeight,
            wide: document.documentElement.scrollWidth - innerWidth,
            now: Number(document.querySelector('#above-chart').getAttribute('aria-valuenow')),
            across: boxes.map(([s, r]) => s + ' ' + Math.round(r.left) + ' ' + Math.round(r.width)),
          };`);
      const drag = async (by: number): Promise<Parts> => {
        const [x, y] = await run<[number, number]>(`
          const d = document.querySelector('#above-chart');
          d.scrollIntoView({ block: 'center' });
          const r = d.getBoundingClientRect();
          return [r.left + r.width / 4, r.top];`);
        if (phone) await chrome.touchDrag(x, y, by);
        else {
          await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
          for (const part of [0.5, 1]) await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: y + by * part, button: 'left', buttons: 1 });
          await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y: y + by, button: 'left', buttons: 0, clickCount: 1 });
        }
        return parts();
      };
      const key = async (name: string): Promise<Parts> => {
        await run(`
          const d = document.querySelector('#above-chart');
          d.focus();
          d.dispatchEvent(new KeyboardEvent('keydown', { key: '${name}', bubbles: true }));`);
        return parts();
      };
      const except = (p: Parts, ...names: string[]) => Object.entries(p.top).filter(([s]) => !names.includes(s));
      const below = ['#member', '#above-chart', '#chart', '.chart-box'];

      if (wider) await run(`document.body.style.letterSpacing = '0.75px'; catalogPage.ui.panel.legend.style.fontFamily = 'Verdana, DejaVu Sans';`);
      const closed = await parts();
      expect(closed.scrolled).toBe(0);
      await run(`control('filters').click(); catalogPage.ui.manifolds.shadowRoot.querySelector('.head').click();`);
      const open = await parts();
      expect(open.height['.chart-box']).toBeGreaterThanOrEqual(height >= 900 ? 190 : 125);
      expect(open.now).toBe(open.height['#chart']);
      if (!phone) {
        expect(open.scrolled).toBeGreaterThan(0);
        expect(open.top['#chart']! + open.height['#chart']!).toBe(Math.max(height, 640 + open.top['#title']! - 12));
        expect(except(open, ...below, '#manifolds')).toEqual(except(closed, ...below, '#manifolds'));
      }

      const fits = phone ? 80 : 32;
      const raised = await drag(-fits);
      expect(raised.top['#chart']).toBe(open.top['#chart']! - fits);
      expect(raised.height['#chart']).toBe(open.height['#chart']! + fits);
      expect(raised.across).toEqual(open.across);
      expect(except(raised, ...below)).toEqual(except(open, ...below));
      expect(raised.height['#stage']).toBe(open.height['#stage']! - (phone ? fits : 0));
      const least = await drag(700);
      expect(least.height['.chart-box']).toBeGreaterThanOrEqual(130);
      expect(least.height['.chart-box']).toBeLessThanOrEqual(131);
      expect(except(least, ...below)).toEqual(except(open, ...below));
      const drawn = await run<{ box: boolean[]; cut: string[]; ticks: number[]; pictures: number }>(`
        const { panel } = catalogPage.ui;
        const toggle = async () => { panel.legend.shadowRoot.querySelector('button').click(); await settle(); };
        const g = panel.canvas.getContext('2d');
        const ticks = () => {
          const count = { right: 0, center: 0 };
          const { fillText } = g;
          g.fillText = function (text, ...at) { if (!Number.isNaN(Number(text))) count[g.textAlign]++; return fillText.call(this, text, ...at); };
          panel.draw();
          delete g.fillText;
          return Math.min(count.right, count.center);
        };
        const out = { box: [], cut: [], ticks: [], pictures: new Set() };
        for (let k = 0; k < 2; k++) {
          await toggle();
          out.box.push(Math.round(panel.box.getBoundingClientRect().height) >= 130);
          const { left, right } = panel.legend.getBoundingClientRect();
          out.cut.push(...[...panel.legend.shadowRoot.querySelectorAll('.row')].filter((r) => r.getBoundingClientRect().right > Math.min(right, innerWidth) || left < 0).map((r) => r.dataset.id));
          for (const id of ['z', 'period', 'x']) {
            panel.menus.y.value = id;
            panel.menus.y.dispatchEvent(new Event('change', { bubbles: true }));
            await settle();
            out.ticks.push(ticks());
            out.pictures.add(panel.canvas.toDataURL());
          }
        }
        return { ...out, pictures: out.pictures.size };`);
      expect(drawn.box).toEqual([true, true]);
      expect(drawn.cut).toEqual([]);
      for (const n of drawn.ticks) expect(n).toBeGreaterThanOrEqual(2);
      expect(drawn.pictures).toBeGreaterThanOrEqual(3);
      expect((await parts()).height['.chart-box']).toBeGreaterThanOrEqual(130);
      await drag(700);
      const most = await drag(-700);
      expect(except(most, ...below)).toEqual(except(open, ...below));
      expect(phone ? most.height['#stage'] : most.height['#sections']).toBe(phone ? 240 : 70);
      const lower = await key('ArrowDown');
      expect(lower.height['#chart']).toBe(most.height['#chart']! - 16);
      expect((await key('ArrowUp')).height).toEqual(most.height);
      const home = await key('Home');
      expect(home).toEqual(open);
      expect(home.wide).toBeLessThanOrEqual(0);

      if (!phone) {
        await key('ArrowUp');
        const held = await parts();
        await run(`control('filters').click(); catalogPage.ui.manifolds.shadowRoot.querySelector('.head').click();`);
        const shut = await parts();
        expect(shut.height['#chart']).toBe(held.height['#chart']);
        expect(shut.top['#chart']).toBe(held.top['#chart']);
        await key('Home');
      }
      expect(await errors()).toEqual([]);
    }, 60_000);

  for (const { name, width, height, low, phone } of [
    { name: 'a desktop', width: 1280, height: 1000, low: 660, phone: false },
    { name: 'a phone', width: 390, height: 844, low: 500, phone: true },
  ])
    it(`returns the plot to its chosen height, with every part in its place, when a low window is enlarged again, on ${name}`, async () => {
      const size = (h: number) => chrome.send('Emulation.setDeviceMetricsOverride', { width, height: h, deviceScaleFactor: 1, mobile: phone });
      await size(height);
      await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
      await chrome.evaluate(READY);
      const plot = () => run<number>(`await settle(); return Math.round(document.querySelector('#chart').getBoundingClientRect().height);`);
      await run(`const d = document.querySelector('#above-chart');
        for (const key of [...Array(60).fill('ArrowUp'), 'ArrowDown', 'ArrowDown']) d.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));`);
      const chosen = await plot();
      await run(`window.kept = places();`);
      await size(low);
      expect(await plot()).toBeLessThan(chosen);
      await size(height);
      expect(await plot()).toBe(chosen);
      expect(await run(`return moved(kept);`)).toEqual([]);
      expect(await errors()).toEqual([]);
    }, 60_000);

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
    for (const { name, width, height, phone } of [
      { name: 'a phone 320 px wide', width: 320, height: 700, phone: true },
      { name: 'a desktop', width: 1280, height: 800, phone: false },
    ]) {
      it(`keeps every part in place and titles the colorbar in both unit systems, on ${name}`, async () => {
        await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
        await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
        await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
        await chrome.evaluate(READY);
        const seen = await run<{
          moves: string[];
          titles: string[];
          strip: boolean;
          colors: number;
          muted: unknown[];
          legend: unknown;
          magma: boolean[];
        }>(`
          await set(control('family'), 'halo');
          await set(control('libr'), '1');
          await set(control('branch'), 'N');
          await set(control('color'), 'stability');
          const v = document.querySelector('tycho-viewer');
          const title = () => [...v.shadowRoot.querySelectorAll('.cbar-t')].map((t) => t.textContent).join(' | ');
          const strip = () => JSON.stringify(control('member').colormap);
          const legendBox = () => {
            const r = v.shadowRoot.querySelector('tycho-legend').getBoundingClientRect();
            return [r.left, r.top, r.width, r.height].map((x) => Math.round(x * 10) / 10).join(' ');
          };
          const before = places();
          const legendBefore = legendBox();
          const colors = strip();
          const out = [];
          const check = (what) => {
            out.push(...moved(before).map((place) => what + ': ' + place));
            if (legendBox() !== legendBefore) out.push(what + ': the legend ' + legendBox());
          };
          await set(control('color'), 'local');
          check('the local stability');
          const titles = [title()];
          const same = strip() === colors;
          const orbit = [...v.renderer.panels.get('p1').draws.values()].filter((d) => d.layer?.sets?.set === 'orbit').map((d) => d.src.coloring);
          const distinct = Math.min(...orbit.map((c) => (c.kind === 'sample' ? new Set(Array.from({ length: c.rgb.length / 3 }, (_, k) => c.rgb.slice(3 * k, 3 * k + 3).join())).size : 1)));
          const layers = v.scene.panels.rotating.layers.filter((l) => ['family', 'selected'].includes(l.sets?.set)).map((l) => l.color);
          const entries = v.scene.overlays.find((o) => o.kind === 'legend').entries;
          const legend = entries.find((e) => e.label === 'Family');
          const hex = (rgb) => '#' + rgb.map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('');
          const member = entries.find((e) => e.label === 'Member').colormap;
          const magma = [member[0] === hex(tycho.colormap('magma', 0.2)), member.at(-1) === hex(tycho.colormap('magma', 1))];
          await set(control('member'), Math.floor(control('member').count / 2));
          check('a member in the local stability');
          const unit = (id) => {
            const input = document.querySelector('#units input[value=' + id + ']');
            input.checked = true;
            input.dispatchEvent(new Event('change', { bubbles: true }));
          };
          unit('km');
          await settle();
          check('the units km in the local stability');
          titles.push(title());
          unit('du');
          await settle();
          await set(control('color'), 'stability');
          check('the stability index');
          return { moves: out, titles, strip: same, colors: distinct, muted: layers, legend, magma };`);
        expect(await errors()).toEqual([]);
        expect(seen.moves).toEqual([]);
        expect(seen.titles).toEqual(['Local stability [TU⁻¹]', 'Local stability [day⁻¹]']);
        expect(seen.strip).toBe(true);
        expect(seen.colors).toBeGreaterThan(20);
        expect(new Set(seen.muted).size).toBe(1);
        expect(typeof seen.muted[0]).toBe('string');
        expect(seen.legend).toMatchObject({ line: { color: seen.muted[0] } });
        expect(seen.magma).toEqual([true, true]);
      }, 120_000);
    }

    for (const { name, width, height, phone } of [
      { name: 'a phone 390 px wide', width: 390, height: 844, phone: true },
      { name: 'a desktop', width: 1440, height: 900, phone: false },
    ]) {
      it(`shows the whole title of the colorbar for every colormap variable in both unit systems, also in letters 20 percent wider, and moves no other part of the viewer, on ${name}`, async () => {
        await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
        await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
        await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
        await chrome.evaluate(READY);
        const seen = await run<{ cut: string[]; moves: string[]; titles: string[] }>(`
          const root = document.querySelector('tycho-viewer').shadowRoot;
          const parts = () =>
            ['.panel', '.pbody', '.pheader', 'canvas', '.cbar-g', 'tycho-legend', 'tycho-tool-strip', 'footer'].map((s) => {
              const r = root.querySelector(s)?.getBoundingClientRect();
              return s + ': ' + [r?.left, r?.top, r?.width, r?.height].map((x) => Math.round(x * 10) / 10).join(' ');
            });
          const title = () => root.querySelector('.cbar-t');
          const before = parts();
          const [cut, moves, titles] = [[], [], []];
          for (const id of ['du', 'km']) {
            const input = document.querySelector('#units input[value=' + id + ']');
            input.checked = true;
            input.dispatchEvent(new Event('change', { bubbles: true }));
            await settle();
            for (const variable of [...control('color').options].map((o) => o.value)) {
              await set(control('color'), variable);
              titles.push(title().textContent);
              for (const wider of [1, 1.2]) {
                title().style.fontSize = 11 * wider + 'px';
                title().style.lineHeight = '15px';
                const text = document.createRange();
                text.selectNodeContents(title());
                const [t, b, p] = [text, title(), root.querySelector('.pbody')].map((e) => e.getBoundingClientRect());
                if (t.left < b.left - 0.5 || t.right > b.right + 0.5 || b.left < p.left) cut.push(wider + ': ' + title().textContent);
              }
              title().style.fontSize = title().style.lineHeight = '';
              const now = parts();
              moves.push(...now.filter((place, k) => place !== before[k]).map((place) => title().textContent + ': ' + place));
            }
          }
          return { cut, moves, titles };`);
        expect(new Set(seen.titles).size).toBeGreaterThan(5);
        expect(seen.cut).toEqual([]);
        expect(seen.moves).toEqual([]);
      }, 120_000);

      it(`writes the clock with four decimals, and keeps its decimal point, its unit, and the scrubber in place through a loop, for another member, and in both unit systems, on ${name}`, async () => {
        await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
        await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
        await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
        await chrome.evaluate(READY);
        const seen = await run<{ texts: string[]; points: Record<string, string[]>; bars: string[]; outside: string[] }>(`
          const v = document.querySelector('tycho-viewer');
          const time = document.querySelector('#clock .time');
          const box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((x) => Math.round(x * 10) / 10).join(' '); };
          const [texts, points, bars, outside] = [[], {}, new Set(), []];
          for (const id of ['du', 'km']) {
            const input = document.querySelector('#units input[value=' + id + ']');
            input.checked = true;
            input.dispatchEvent(new Event('change', { bubbles: true }));
            await settle();
            const at = new Set();
            for (const member of [0, control('member').count - 1]) {
              await set(control('member'), member);
              for (let k = 0; k < 24; k += 4) {
                v.seek(k / 2);
                await new Promise((r) => requestAnimationFrame(r));
                texts.push(time.textContent);
                const range = document.createRange();
                const value = time.querySelector('.now').firstChild;
                const dot = value.data.indexOf('.');
                range.setStart(value, dot);
                range.setEnd(value, dot + 1);
                at.add(String(Math.round(range.getBoundingClientRect().left * 2) / 2));
                bars.add(box(time) + ' | ' + box(document.querySelector('#clock tycho-clock')));
                range.selectNodeContents(time);
                if (range.getBoundingClientRect().left < time.getBoundingClientRect().left - 0.5) outside.push(time.textContent);
              }
            }
            points[id] = [...at];
          }
          return { texts, points, bars: [...bars], outside };`);
        for (const text of seen.texts) expect(text).toMatch(/^t = \u2007*\d+\.\d{4} (TU|days)$/);
        expect(new Set(seen.texts.map((t) => t.replace(/\D/g, '').length)).size, 'the period in days passes 10').toBeGreaterThan(1);
        expect([seen.points.du!.length, seen.points.km!.length]).toEqual([1, 1]);
        expect(seen.bars).toHaveLength(1);
        expect(seen.outside).toEqual([]);
      }, 120_000);
    }

    it('widens the color range of an orbit whose local stability varies by less than 5% to 5% of its mean about its middle, and keeps the own range of an orbit that varies more', async () => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
      await chrome.evaluate(READY);
      const seen = await run<{ flat: number[][] | null; spread: number[][] | null }>(`
        const v = document.querySelector('tycho-viewer');
        const { catalog } = catalogPage;
        const spreadOf = (values) => {
          const lo = Math.min(...values);
          const hi = Math.max(...values);
          const mean = values.reduce((a, b) => a + b, 0) / values.length;
          return [lo, hi, mean, (hi - lo) / mean];
        };
        const found = { flat: null, spread: null };
        for (const record of catalog.branches(catalogPage.slot.record.system, 'lyapunov').slice(0, 1)) {
          await catalog.load(record.key);
          const branch = catalog.branch(record.key);
          const mu = catalog.system(record.system).mass_ratio;
          for (let k = 0; k < 12; k++) {
            const i = Math.round((k * (branch.count - 1)) / 11);
            const m = branch.member(i);
            const [, , , r] = spreadOf(tycho.localStability([m.state, m.period, mu], branch.orbit(i, { maxSamples: 2048, minSamples: 256 }).time));
            if (r < 0.04 && !(found.flat?.r <= r)) found.flat = { record, i, r };
            if (r > 0.2 && !found.spread) found.spread = { record, i, r };
          }
        }
        const look = async (where) => {
          if (where === null) return null;
          const { record, i } = where;
          await set(control('family'), record.family);
          if (record.libr !== null) await set(control('libr'), String(record.libr));
          if (record.branch !== null) await set(control('branch'), record.branch);
          await set(control('member'), catalogPage.slot.members.indexOf(i));
          await set(control('color'), 'local');
          const { alongOrbit } = await import(new URL('parameter-panel.js', location.href).href);
          const values = alongOrbit(catalogPage.drawn.bold.orbit, 'local');
          const color = v.scene.panels.rotating.layers.find((l) => l.sets?.set === 'orbit').color;
          const at = Array.from(values, (x) => (x - color.range[0]) / (color.range[1] - color.range[0]));
          const middle = tycho.colormap('magma', (color.truncate[0] + color.truncate[1]) / 2);
          const drawnColors = [...v.renderer.panels.get('p1').draws.values()].find((d) => d.layer?.sets?.set === 'orbit').src.coloring.rgb;
          let off = 0;
          for (let k = 0; k < drawnColors.length; k++) off = Math.max(off, Math.abs(drawnColors[k] - middle[k % 3]));
          return [spreadOf(values), color.range, [Math.min(...at), Math.max(...at), off], [catalogPage.slot.member, i]];
        };
        return { flat: await look(found.flat), spread: await look(found.spread) };`);
      expect(await errors()).toEqual([]);
      expect(seen.flat, 'the catalog has no orbit whose local stability varies by less than 4%').not.toBeNull();
      expect(seen.spread, 'the catalog has no orbit whose local stability varies by more than 20%').not.toBeNull();
      const [[lo, hi, mean, spread], range, [first, last, off], [member, wanted]] = seen.flat!;
      expect(member).toBe(wanted);
      expect(spread).toBeLessThan(0.05);
      expect(range[1] - range[0]).toBeCloseTo(0.05 * mean, 9);
      expect((range[0] + range[1]) / 2).toBeCloseTo((lo + hi) / 2, 9);
      expect(first).toBeGreaterThan(0.05);
      expect(last).toBeLessThan(0.95);
      expect(off).toBeLessThan(0.45);
      const [[spreadLo, spreadHi, , wide], spreadRange, , [spreadMember, spreadWanted]] = seen.spread!;
      expect(spreadMember).toBe(spreadWanted);
      expect(wide).toBeGreaterThan(0.05);
      expect(spreadRange[0]).toBeCloseTo(spreadLo, 9);
      expect(spreadRange[1]).toBeCloseTo(spreadHi, 9);
    }, 120_000);

    it.skipIf(!fullObserver)(
      'spans the axis, the filter, and the colormap of the stability index over at least 1e-4 of its least value, and keeps the data of JPL',
      async () => {
        await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
        await chrome.evaluate(READY);
        const seen = await run<{ data: number[]; extent: number[]; filter: number[]; range: number[]; wide: number[]; wideData: number[] }>(`
        await set(control('family'), 'short');
        await set(control('libr'), '4');
        await set(control('color'), 'stability');
        const { slot, drawn, coloring } = catalogPage;
        const data = slot.branch.extent('stability');
        const slider = catalogPage.ui.filters.stability.slider;
        const narrow = { data, extent: [...drawn.extents.stability], filter: [slider.min, slider.max], range: coloring().range };
        await set(control('family'), 'halo');
        await set(control('libr'), '1');
        await set(control('branch'), 'N');
        return { ...narrow, wide: [...catalogPage.drawn.extents.stability], wideData: catalogPage.slot.branch.extent('stability') };`);
        expect(await errors()).toEqual([]);
        const [lo, hi] = seen.data;
        expect(hi - lo, 'the stability index of the short period L4 family varies by round-off only').toBeLessThan(1e-9);
        expect(seen.extent[0]).toBe(lo);
        expect(seen.extent[1]).toBeCloseTo(lo * (1 + 1e-4), 12);
        expect(seen.filter[0]).toBeCloseTo(lo, 12);
        expect(seen.filter[1]).toBeCloseTo(lo * (1 + 1e-4), 12);
        expect(seen.range[0]).toBeCloseTo(lo, 12);
        expect(seen.range[1]).toBeCloseTo(lo * (1 + 1e-4), 12);
        expect(seen.wide).toEqual(seen.wideData);
      },
      120_000,
    );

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

    it('follows a drag along the local stability colorbar without a jump past a turning point, stops at the turning points, and returns the way it came', async () => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
      await chrome.evaluate(READY);
      const bar = await run<{ x: number; top: number; height: number; along: number[]; lo: number; hi: number; start: number }>(`
        await set(control('color'), 'local');
        ${ALONG}
        const rising = (f) => along[(f + 1) % n] > along[f];
        let [start, longest] = [0, 0];
        for (let f = 0; f < n; f++) {
          if (!rising(f) || rising((f + n - 1) % n)) continue;
          let length = 0;
          while (length < n && rising((f + length) % n)) length++;
          if (length > longest) [start, longest] = [(f + Math.floor(length / 2)) % n, length];
        }
        v.seekFrame(start);
        await settle();
        const g = v.shadowRoot.querySelector('.panel .cbar-g');
        const r = g.getBoundingClientRect();
        return { x: r.left + r.width / 2, top: r.top + g.clientTop, height: g.clientHeight, along, lo, hi, start };`);
      const { along, start } = bar;
      const n = along.length;
      const steps = 10;
      const begin = (along[start]! - bar.lo) / (bar.hi - bar.lo);
      const ends = [0.01, 0.99];
      const t = (k: number) =>
        k <= steps
          ? begin + ((ends[0]! - begin) * k) / steps
          : k <= 3 * steps
            ? ends[0]! + ((ends[1]! - ends[0]!) * (k - steps)) / (2 * steps)
            : ends[1]! + ((begin - ends[1]!) * (k - 3 * steps)) / steps;
      const frame = () =>
        run<number>(
          `await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return document.querySelector('tycho-viewer').store.frame;`,
        );
      const mouse = (type: string, k: number) =>
        chrome.send('Input.dispatchMouseEvent', {
          type,
          x: bar.x,
          y: bar.top + bar.height * (1 - t(k)),
          button: 'left',
          buttons: type === 'mouseReleased' ? 0 : 1,
          clickCount: 1,
        });
      const frames: number[] = [];
      await mouse('mousePressed', 0);
      frames.push(await frame());
      for (let k = 1; k <= 4 * steps; k++) {
        await mouse('mouseMoved', k);
        frames.push(await frame());
      }
      await mouse('mouseReleased', 4 * steps);
      const tolerance = 0.02 * (Math.max(...along) - Math.min(...along));
      const jumps: string[] = [];
      for (let k = 1; k < frames.length; k++) {
        const [a, b] = [frames[k - 1]!, frames[k]!];
        const forward = (b - a + n) % n;
        const path =
          forward <= n / 2 ? Array.from({ length: forward + 1 }, (_, i) => (a + i) % n) : Array.from({ length: n - forward + 1 }, (_, i) => (a - i + n) % n);
        const [low, high] = [Math.min(along[a]!, along[b]!) - tolerance, Math.max(along[a]!, along[b]!) + tolerance];
        if (path.some((f) => along[f]! < low || along[f]! > high)) jumps.push(`${a} to ${b}`);
      }
      const near = (f: number) => [along[(f + n - 1) % n]!, along[(f + 1) % n]!];
      expect(jumps, 'a step of the drag passes no turning point').toEqual([]);
      expect(loopDistance(n)(frames[0]!, start), 'the press keeps the clock where the value already is').toBeLessThanOrEqual(1);
      expect(along[frames[steps]!]!, 'the drag down stops at a turning point').toBeLessThanOrEqual(Math.min(...near(frames[steps]!)) + tolerance);
      expect(along[frames[3 * steps]!]!, 'the drag up stops at a turning point').toBeGreaterThanOrEqual(Math.max(...near(frames[3 * steps]!)) - tolerance);
      expect(loopDistance(n)(frames[4 * steps]!, start), 'the drag back returns the way it came').toBeLessThanOrEqual(2);
      expect(await errors()).toEqual([]);
    }, 120_000);

    const STRETCHES = `
        const ripple = 0.01 * (Math.max(...along) - Math.min(...along));
        const low = along.indexOf(Math.min(...along));
        const turns = [low];
        let [up, best] = [true, low];
        for (let k = 1; k <= n; k++) {
          const f = (low + k) % n;
          if (up ? along[f] > along[best] : along[f] < along[best]) best = f;
          else if (Math.abs(along[f] - along[best]) > ripple) {
            turns.push(best);
            [up, best] = [!up, f];
          }
        }
        turns.push(low);
        const stretches = turns.slice(1).map((to, i) => ({ from: turns[i], to, up: i % 2 === 0, length: (to - turns[i] + n) % n }));`;

    it('pauses the clock on a press of the local stability colorbar, and turns a fast drag back from a turning point the way it came', async () => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
      await chrome.evaluate(READY);
      const bar = await run<{ x: number; top: number; height: number; along: number[]; lo: number; hi: number; start: number; first: number; last: number }>(`
        await set(control('color'), 'local');
        ${ALONG}
        ${STRETCHES}
        const rising = stretches.filter((s) => s.up).reduce((a, b) => (b.length > a.length ? b : a));
        const start = (rising.from + Math.floor(rising.length / 2)) % n;
        v.seekFrame(start);
        await settle();
        v.play();
        const g = v.shadowRoot.querySelector('.panel .cbar-g');
        const r = g.getBoundingClientRect();
        return { x: r.left + r.width / 2, top: r.top + g.clientTop, height: g.clientHeight, along, lo, hi, start, first: rising.from, last: rising.to };`);
      const { along, first, last } = bar;
      const n = along.length;
      const mouse = (type: string, t: number) =>
        chrome.send('Input.dispatchMouseEvent', {
          type,
          x: bar.x,
          y: bar.top + bar.height * (1 - t),
          button: 'left',
          buttons: type === 'mouseReleased' ? 0 : 1,
          clickCount: 1,
        });
      const read = () =>
        run<[number, boolean]>(
          `await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); const v = document.querySelector('tycho-viewer'); return [v.store.frame, v.playing];`,
        );
      await mouse('mousePressed', (along[bar.start]! - bar.lo) / (bar.hi - bar.lo));
      const [pressed, playing] = await read();
      await mouse('mouseMoved', 1.05);
      const [top] = await read();
      await mouse('mouseMoved', -0.05);
      const [bottom] = await read();
      await mouse('mouseReleased', -0.05);
      const on = (f: number) => (f - first + n) % n <= (last - first + n) % n;
      expect(playing, 'a press on the colorbar pauses the clock').toBe(false);
      expect(on(pressed), 'the press keeps the clock on the rising stretch').toBe(true);
      expect(top, 'the drag up stops at the top of the rising stretch').toBe(last);
      expect(bottom, 'the drag down turns back the way it came, to the bottom of the rising stretch').toBe(first);
      expect(await errors()).toEqual([]);
    }, 120_000);

    it('turns a drag of the local stability colorbar back the way it came after a move over more than half of the loop', async () => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
      await chrome.evaluate(READY);
      const bar = await run<{
        x: number;
        top: number;
        height: number;
        along: number[];
        lo: number;
        hi: number;
        from: number;
        to: number;
        up: boolean;
        length: number;
      }>(`
        await set(control('color'), 'local');
        ${ALONG}
        ${STRETCHES}
        const long = stretches.reduce((a, b) => (b.length > a.length ? b : a));
        v.seekFrame((long.from + 20) % n);
        await settle();
        const g = v.shadowRoot.querySelector('.panel .cbar-g');
        const r = g.getBoundingClientRect();
        return { x: r.left + r.width / 2, top: r.top + g.clientTop, height: g.clientHeight, along, lo, hi, ...long };`);
      const { along, from, to, up, length } = bar;
      const n = along.length;
      const t = (f: number) => (along[f % n]! - bar.lo) / (bar.hi - bar.lo);
      const mouse = (type: string, at: number) =>
        chrome.send('Input.dispatchMouseEvent', {
          type,
          x: bar.x,
          y: bar.top + bar.height * (1 - at),
          button: 'left',
          buttons: type === 'mouseReleased' ? 0 : 1,
          clickCount: 1,
        });
      const frame = () =>
        run<number>(
          `await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return document.querySelector('tycho-viewer').store.frame;`,
        );
      const back = from + Math.floor(length / 2);
      await mouse('mousePressed', t(from + 20));
      const pressed = await frame();
      await mouse('mouseMoved', up ? 1.05 : -0.05);
      const end = await frame();
      await mouse('mouseMoved', t(back));
      const returned = await frame();
      await mouse('mouseReleased', t(back));
      expect(length, 'the longest stretch is longer than half of the loop').toBeGreaterThan(n / 2);
      expect(loopDistance(n)(pressed, (from + 20) % n)).toBeLessThanOrEqual(1);
      expect(end, 'the drag follows the stretch to its end').toBe(to);
      expect((returned - from + n) % n, 'the drag back stays on the stretch').toBeLessThanOrEqual(length);
      expect(loopDistance(n)(returned, back % n)).toBeLessThanOrEqual(2);
      expect(await errors()).toEqual([]);
    }, 120_000);

    it('draws the line of the local stability colorbar at the value of the orbit at the clock, when paused and while playing', async () => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
      await chrome.evaluate(READY);
      const seen = await run<{ hidden: boolean; shown: number; want: number }[]>(`
        await set(control('color'), 'local');
        const v = document.querySelector('tycho-viewer');
        const mark = v.shadowRoot.querySelector('.panel .cbar-g i');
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
        const read = () => ({ hidden: mark.hidden, shown: parseFloat(mark.style.bottom) / 100, want: (at(v.store.frame / n) - lo) / (hi - lo) });
        const along = Array.from({ length: n }, (_, f) => at(f / n));
        const out = [];
        for (const f of [along.indexOf(Math.min(...along)), along.indexOf(Math.max(...along))]) {
          v.seekFrame(f);
          await settle();
          out.push(read());
        }
        v.play();
        await new Promise((r) => setTimeout(r, 600));
        v.pause();
        await settle();
        out.push(read());
        return out;`);
      for (const { hidden, shown, want } of seen) {
        expect(hidden).toBe(false);
        expect(shown).toBeCloseTo(want, 2);
      }
      expect(seen[1]!.want - seen[0]!.want, 'the line spans the bar between the two times').toBeGreaterThan(0.5);
      expect(await errors()).toEqual([]);
    }, 120_000);

    it('keeps every other part of the page and of the panel in place while the line of the local stability colorbar moves', async () => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
      await chrome.evaluate(READY);
      const seen = await run<{ page: string[]; panel: string[]; marks: string[] }>(`
        await set(control('color'), 'local');
        const v = document.querySelector('tycho-viewer');
        const mark = v.shadowRoot.querySelector('.panel .cbar-g i');
        const panel = () =>
          [...v.shadowRoot.querySelectorAll('.panel *')]
            .filter((e) => e !== mark)
            .map((e) => {
              const r = e.getBoundingClientRect();
              return e.tagName + ' ' + e.className + ': ' + [r.left, r.top, r.width, r.height].map((x) => Math.round(x * 10) / 10).join(' ');
            });
        const n = v.scene.clock.frame_count;
        v.seekFrame(Math.round(0.2 * n));
        await settle();
        const before = [places(), panel(), mark.style.bottom];
        v.seekFrame(Math.round(0.65 * n));
        await settle();
        return { page: moved(before[0]), panel: panel().filter((p, k) => p !== before[1][k]), marks: [before[2], mark.style.bottom] };`);
      expect(seen.marks[0]).not.toBe(seen.marks[1]);
      expect(seen.page).toEqual([]);
      expect(seen.panel).toEqual([]);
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

    it('names the local stability colorbar as a slider of the clock, steps the clock with its keys, and keeps the clock bar of the page with the clock from the press on', async () => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
      await chrome.evaluate(READY);
      const bar = await run<{
        x: number;
        y: number;
        n: number;
        along: number[];
        range: number[];
        label: string | null;
        role: string | null;
        tabindex: string | null;
      }>(`
        await set(control('color'), 'local');
        ${ALONG}
        v.seekFrame(Math.round(n / 3));
        await settle();
        const g = v.shadowRoot.querySelector('.panel .cbar-g');
        const r = g.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.bottom - 0.3 * r.height, n, along, range: [lo, hi], label: g.getAttribute('aria-label'), role: g.getAttribute('role'), tabindex: g.getAttribute('tabindex') };`);
      expect([bar.role, bar.tabindex, bar.label]).toEqual(['slider', '0', 'Local stability [TU⁻¹]']);
      const read = `
        await settle();
        const v = document.querySelector('tycho-viewer');
        const g = v.shadowRoot.querySelector('.panel .cbar-g');
        return { frame: v.store.frame, scrub: catalogPage.ui.scrub.value, now: Number(g.getAttribute('aria-valuenow')), focused: v.shadowRoot.activeElement === g, ring: g.matches(':focus-visible') };`;
      type Read = { frame: number; scrub: number; now: number; focused: boolean; ring: boolean };
      await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: bar.x, y: bar.y, button: 'left', buttons: 1, clickCount: 1 });
      const pressed = await run<Read>(read);
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: bar.x, y: bar.y, button: 'left', buttons: 0, clickCount: 1 });
      expect(pressed.scrub, 'the clock bar of the page follows a press before the release').toBe(pressed.frame);
      expect([pressed.focused, pressed.ring]).toEqual([true, false]);
      const seen: Read[] = [];
      const steps: [string, number][] = [
        ['ArrowRight', 39],
        ['ArrowUp', 38],
        ['ArrowDown', 40],
        ['PageUp', 33],
        ['End', 35],
        ['Home', 36],
      ];
      for (const [key, code] of steps) {
        await chrome.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: code });
        await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code });
        seen.push(await run<Read>(read));
      }
      const f = pressed.frame;
      expect(seen.map((s) => s.frame)).toEqual([f + 1, f + 2, f + 1, f + 11, bar.n - 1, 0]);
      for (const s of seen) {
        expect(s.scrub).toBe(s.frame);
        expect(s.focused).toBe(true);
        expect(Math.abs(s.now - bar.along[s.frame]!) / (bar.range[1]! - bar.range[0]!)).toBeLessThan(0.01);
      }
      expect(await errors()).toEqual([]);
    }, 120_000);

    it('takes a tap beside the local stability colorbar on a phone, where the line and its triangle are', async () => {
      const phone = SIZES.find((s) => s.phone)!;
      await chrome.send('Emulation.setDeviceMetricsOverride', { width: phone.width, height: phone.height, deviceScaleFactor: 1, mobile: true });
      await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
      await chrome.evaluate(READY);
      const bar = await run<{ x: number; y: number; start: number; coarse: boolean; hits: boolean[] }>(`
        await set(control('color'), 'local');
        const v = document.querySelector('tycho-viewer');
        v.pause();
        v.seekFrame(0);
        await settle();
        const g = v.shadowRoot.querySelector('.panel .cbar-g');
        const r = g.getBoundingClientRect();
        const y = r.bottom - 0.7 * r.height;
        const hits = [r.left - 12, r.right + 6].map((x) => { const e = v.shadowRoot.elementFromPoint(x, y); return e === g || g.contains(e); });
        return { x: r.left - 12, y, start: v.store.frame, coarse: matchMedia('(pointer: coarse)').matches, hits };`);
      expect([bar.coarse, ...bar.hits]).toEqual([true, true, true]);
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: bar.x, y: bar.y }] });
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      const frame = await run<number>(`await settle(); return document.querySelector('tycho-viewer').store.frame;`);
      await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: false });
      expect(frame, 'the tap moves the clock').not.toBe(bar.start);
      expect(await errors()).toEqual([]);
    }, 120_000);

    it('gives the parameter panel the local stability of the current member in the colors and the range of its colorbar, only while the colors are by the local stability', async () => {
      await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
      await chrome.evaluate(READY);
      const seen = await run<{ before: boolean; given: unknown[]; colorbar: unknown[]; samples: number[]; after: boolean }>(`
        const panel = catalogPage.ui.panel;
        const draw = panel.draw.bind(panel);
        let last = null;
        panel.draw = (data) => {
          if (data !== undefined) last = data;
          return draw(data);
        };
        await set(control('color'), 'jacobi');
        const before = last.local !== undefined;
        await set(control('color'), 'local');
        const v = document.querySelector('tycho-viewer');
        const orbit = v.scene.panels.rotating.layers.find((l) => l.sets?.set === 'orbit' && l.color?.channel !== undefined).color;
        const { values, range, colormap, truncate } = last.local;
        const out = { before, given: [range, colormap, truncate], colorbar: [orbit.range, orbit.colormap, orbit.truncate], samples: [values.length, last.orbit(last.current).time.length] };
        await set(control('color'), 'jacobi');
        panel.draw = draw;
        return { ...out, after: last.local !== undefined };`);
      expect(await errors()).toEqual([]);
      expect(seen.before).toBe(false);
      expect(seen.given).toEqual(seen.colorbar);
      expect(seen.samples[0]).toBe(seen.samples[1]);
      expect(seen.after).toBe(false);
    }, 60_000);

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
    const row = `
      const box = (e) => e.getBoundingClientRect();
      const title = box(document.querySelector('#title'));
      const h1 = box(document.querySelector('#title h1'));
      const menu = box(document.querySelector('#object-menu'));
      const cog = box(document.querySelector('tycho-settings').shadowRoot.querySelector('button'));
      const inRow = (r) => r.top >= title.top && r.bottom <= title.bottom;
      const lines = Math.round(h1.height / parseFloat(getComputedStyle(document.querySelector('#title h1')).lineHeight));
      const fits = { order: h1.right <= menu.left && menu.right <= cog.left, inRow: inRow(h1) && inRow(menu) && inRow(cog), lines };`;
    const TOOLS = ['Astrodynamics propagator', 'Differential corrector', 'Transfer optimizer, departure', 'Transfer optimizer, arrival'];

    it('fit the Object menu between the title and the cog in the title row of a phone 320 px wide', async () => {
      await open({ name: 'a narrow phone', width: 320, height: 640, phone: true });
      const seen = await run<unknown>(`${row}
        const width = document.documentElement.clientWidth;
        return { fits, inside: cog.right <= width, wide: document.documentElement.scrollWidth - width, csv: document.querySelectorAll('button[name^=download]').length };`);
      expect(seen).toEqual({ fits: { order: true, inRow: true, lines: 1 }, inside: true, wide: 0, csv: 0 });
      expect(await errors()).toEqual([]);
    }, 60_000);

    for (const size of SIZES) {
      describe(`on ${size.name}`, () => {
        beforeAll(() => open(size), 60_000);

        it('list Save of the member and of the family, Send to each tool and to Single object, Copy image, and Contribute, without Load', async () => {
          const seen = await run<unknown>(`${row}
            m.open(false);
            const listed = entries();
            m.close(false);
            return { fits, listed };`);
          expect(seen).toEqual({
            fits: { order: true, inRow: true, lines: 1 },
            listed: [
              ['H3', 'Save'],
              ['Member .tyo', false],
              ['Family .tyo', false],
              ['H3', 'Send to'],
              ...TOOLS.map((t) => [t, true]),
              ['Single object', false],
              ['HR', ''],
              ['Copy image', false],
              ['Contribute', false],
            ],
          });
          expect(await errors()).toEqual([]);
        });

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

        it('keep the Object menu and every other part in place when the menu opens and closes, when a member is picked, and when a planar member follows a spatial one', async () => {
          const moves = await run<string[]>(`
            await set(control('family'), 'halo');
            await set(control('libr'), '1');
            await set(control('branch'), 'N');
            const before = places();
            const out = [];
            const check = (what) => out.push(...moved(before).map((place) => what + ': ' + place));
            m.open(false);
            await settle();
            check('the menu open');
            m.close(false);
            check('the menu closed');
            for (const at of [0, control('member').count - 1]) {
              await set(control('member'), at);
              check('spatial member ' + at);
            }
            await set(control('family'), 'lyapunov');
            check('a planar family');
            for (const at of [0, control('member').count - 1]) {
              await set(control('member'), at);
              check('planar member ' + at);
            }
            await set(control('family'), 'halo');
            check('a spatial family');
            return out;`);
          expect(moves).toEqual([]);
          expect(await errors()).toEqual([]);
        });
      });
    }
  });

  it('opens at first on the member of the halo orbits of L1 of the Earth and the Moon whose Jacobi constant is nearest 3.16330141', async () => {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
    await chrome.evaluate(READY);
    const seen = await run<{ record: unknown[]; member: number; nearest: number; shown: string }>(`
      const { slot } = catalogPage;
      const distance = (i) => Math.abs(slot.branch.value('jacobi', i) - 3.16330141);
      const shown = catalogPage.ui.readouts.shadowRoot.querySelector('[data-key=jacobi] dd b').textContent.trim();
      return {
        record: [slot.record.system, slot.record.family, slot.record.libr, slot.record.branch],
        member: slot.member,
        nearest: slot.members.reduce((best, i) => (distance(i) < distance(best) ? i : best), slot.members[0]),
        shown,
      };`);
    expect(await errors()).toEqual([]);
    expect(seen.record).toEqual(['earth-moon', 'halo', 1, 'N']);
    expect(seen.member).toBe(seen.nearest);
    if (fullObserver) expect(seen.shown).toBe('3.16330141');
  }, 60_000);

  it('displays the member and its legend sample in the foreground of tycho.observer, which pins the dark scheme', async () => {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Page.navigate', { url: `${origin}${PREFIX}catalog/` });
    await chrome.evaluate(READY);
    const seen = await run<{ theme: string; observer: string; layers: string[]; legend: string }>(`
      const probe = document.createElement('span');
      document.body.append(probe);
      const rgb = (color) => ((probe.style.color = color), getComputedStyle(probe).color);
      const observer = rgb('var(--tycho-foreground)');
      const v = document.querySelector('tycho-viewer');
      const fg = rgb(v.style.getPropertyValue('--fg'));
      const orbit = Object.values(v.scene.panels).flatMap((p) => p.layers ?? []).filter((l) => l.sets?.set === 'orbit');
      const member = v.scene.overlays.find((o) => o.kind === 'legend').entries.find((e) => e.label === 'Member');
      const out = {
        theme: v.getAttribute('theme'),
        observer,
        layers: orbit.flatMap((l) => [l.color, l.head?.edge].filter((c) => c !== undefined).map(rgb).concat(l.color === undefined ? [fg] : [])),
        legend: member.line.color === undefined ? fg : rgb(member.line.color),
      };
      probe.remove();
      return out;`);
    expect(seen.theme).toBe('dark');
    expect(seen.layers.length).toBeGreaterThan(0);
    expect([...new Set(seen.layers)]).toEqual([seen.observer]);
    expect(seen.legend).toBe(seen.observer);
  }, 60_000);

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

    it('places the clock bar in the footer while the scrubber has room there and in a row of its own otherwise, when the stage is narrowed with the divider or by the window in the pick mode', async () => {
      const look = `
        await settle();
        const clock = document.querySelector('#clock');
        const viewer = document.querySelector('tycho-viewer');
        const footer = [...viewer.shadowRoot.querySelector('footer').children].filter((e) => e.getClientRects().length > 0).map((e) => e.getBoundingClientRect());
        const c = clock.getBoundingClientRect();
        const middle = (r) => (r.top + r.bottom) / 2;
        const row = c.top >= viewer.getBoundingClientRect().bottom - 1;
        return {
          stage: Math.round(document.querySelector('#stage').getBoundingClientRect().width),
          scrubber: Math.round(clock.querySelector('tycho-clock').shadowRoot.querySelector('input').getBoundingClientRect().width),
          clear: footer.every((r) => r.right <= c.left || r.left >= c.right || r.bottom <= c.top || r.top >= c.bottom),
          level: row || Math.max(...footer.map((r) => Math.abs(middle(r) - middle(c)))) <= 1,
          row,
        };`;
      type Look = { stage: number; scrubber: number; clear: boolean; level: boolean; row: boolean };
      const url = `${origin}${PREFIX}catalog/?pick=departure&tool=optimizer`;
      const press = (key: string) =>
        run(
          `for (let k = 0; k < 22; k++) document.querySelector('#first > tycho-divider').dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true }));`,
        );
      await at(url, { ...SIZES[0]!, width: 1001 });
      await chrome.evaluate(READY);
      const fresh = await run<Look>(look);
      await at(url, { ...SIZES[0]!, width: 1600 });
      await chrome.evaluate(READY);
      const wide = await run<Look>(look);
      await press('ArrowLeft');
      const narrowed = await run<Look>(look);
      await press('ArrowRight');
      const back = await run<Look>(look);
      await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1001, height: 800, deviceScaleFactor: 1, mobile: false });
      const resized = await run<Look>(look);
      expect(wide).toMatchObject({ stage: 1600 - 560, clear: true, level: true, row: false });
      expect(narrowed).toMatchObject({ stage: 1600 - 560 - 352, clear: true, level: true });
      expect(back).toEqual(wide);
      expect(resized).toMatchObject({ stage: 480, clear: true, level: true, row: true });
      expect(fresh).toMatchObject({ stage: 1001 - 520, clear: true, row: true });
      for (const seen of [fresh, wide, narrowed]) expect(seen.scrubber).toBeGreaterThanOrEqual(120);
      await press('ArrowLeft');
      expect(await run<Look>(look)).toMatchObject({ stage: 480, clear: true, row: true });
      expect(await errors()).toEqual([]);
    }, 60_000);

    for (const query of ['', '?pick=departure&tool=optimizer']) {
      it(`places the clock bar in a row of its own, clear of the legend, and keeps the footer of the viewer inside the page on a sideways phone, at catalog/${query}`, async () => {
        await at(`${origin}${PREFIX}catalog/${query}`, { name: 'a sideways phone', width: 844, height: 390, phone: true });
        await chrome.evaluate(READY);
        const seen = await run<{ row: boolean; clear: boolean; inside: boolean; wide: number }>(`
          await settle();
          const viewer = document.querySelector('tycho-viewer');
          const c = document.querySelector('#clock').getBoundingClientRect();
          const apart = (r) => r.right <= c.left || r.left >= c.right || r.bottom <= c.top || r.top >= c.bottom;
          const footer = [...viewer.shadowRoot.querySelector('footer').children, document.querySelector('button[name=use]')]
            .filter((e) => e && e.getClientRects().length > 0).map((e) => e.getBoundingClientRect());
          return {
            row: c.top >= viewer.getBoundingClientRect().bottom - 1,
            clear: [viewer.shadowRoot.querySelector('tycho-legend').getBoundingClientRect(), ...footer].every(apart),
            inside: footer.every((r) => r.left >= 0 && r.right <= innerWidth),
            wide: document.documentElement.scrollWidth - innerWidth,
          };`);
        expect(seen).toEqual({ row: true, clear: true, inside: true, wide: 0 });
        expect(await errors()).toEqual([]);
      }, 60_000);
    }

    for (const size of [SIZES[1]!, { name: 'a phone turned sideways', width: 844, height: 390, phone: true }]) {
      it(`shows Reset scene in a corner of the picture on ${size.name}, off the legend and the colorbar, and removes an added panel with it`, async () => {
        await at(`${origin}${PREFIX}catalog/`, size);
        await chrome.evaluate(READY);
        const seen = await run<{ panels: number[]; whole: boolean; inside: boolean; covered: string[] }>(`
          await settle();
          const v = document.querySelector('tycho-viewer');
          const root = v.shadowRoot;
          const count = () => root.querySelectorAll('.panel').length;
          const reset = root.querySelector('[aria-label="Reset scene"]');
          const r = reset.getBoundingClientRect();
          const box = v.getBoundingClientRect();
          const area = root.querySelector('.panel-area').getBoundingClientRect();
          const covered = [...root.querySelectorAll('tycho-legend, .cbar, tycho-tool-strip, .pheader button')].filter((e) => {
            const b = e.getBoundingClientRect();
            return b.width > 0 && b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top;
          }).map((e) => e.tagName + '.' + e.className);
          const panels = [count()];
          root.querySelector('button.add').click();
          await settle();
          root.querySelector('.menu [role=menuitem]').click();
          await settle();
          panels.push(count());
          reset.click();
          await settle();
          panels.push(count());
          return {
            panels,
            whole: Math.abs(area.width - box.width) <= 0.5 && Math.abs(area.height - box.height) <= 0.5,
            inside: r.width > 0 && r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom,
            covered,
          };`);
        expect(await errors()).toEqual([]);
        expect(seen).toEqual({ panels: [1, 2, 1], whole: true, inside: true, covered: [] });
      }, 60_000);
    }

    it('keeps the clock bar level with the footer of the viewer on a tablet, where the controls of the pick mode are taller', async () => {
      await at(`${origin}${PREFIX}catalog/?pick=departure&tool=optimizer`, { name: 'a tablet', width: 1366, height: 1024, phone: true });
      await chrome.evaluate(READY);
      const seen = await run<{ row: boolean; off: number[] }>(`
        await settle();
        const viewer = document.querySelector('tycho-viewer');
        const middle = (e) => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
        const clock = document.querySelector('#clock');
        return {
          row: clock.getBoundingClientRect().top >= viewer.getBoundingClientRect().bottom - 1,
          off: [viewer.shadowRoot.querySelector('footer .cap.view'), document.querySelector('button[name=use]')].map((e) => Math.abs(middle(e) - middle(clock))),
        };`);
      expect(seen.row).toBe(false);
      expect(Math.max(...seen.off)).toBeLessThanOrEqual(0.5);
      expect(await errors()).toEqual([]);
    }, 60_000);

    for (const size of SIZES) {
      it(`shows the status in the status slot of the viewer, beside Use as at the right end of its footer, and keeps every part in place when it is said, on ${size.name}`, async () => {
        await at(`${origin}${PREFIX}catalog/?pick=departure&tool=optimizer`, size);
        await chrome.evaluate(READY);
        const seen = await run<{ slot: string | undefined; said: string[]; beside: boolean; moved: string[] }>(`
          const status = document.querySelector('#status');
          const before = places();
          const settled = async () => {
            for (const t0 = Date.now(); status.textContent === '' && Date.now() - t0 < 10000; ) await new Promise((r) => setTimeout(r, 50));
            return status.textContent + ' ' + getComputedStyle(status).color;
          };
          navigator.clipboard.write = () => Promise.reject(new Error('blocked'));
          document.querySelector('#object-menu').dispatchEvent(new CustomEvent('tycho-object-copy-image'));
          const refused = await settled();
          status.textContent = '';
          navigator.clipboard.write = () => Promise.resolve();
          document.querySelector('#object-menu').dispatchEvent(new CustomEvent('tycho-object-copy-image'));
          const copied = await settled();
          const s = status.getBoundingClientRect();
          const u = document.querySelector('button[name=use]').getBoundingClientRect();
          const v = document.querySelector('tycho-viewer').getBoundingClientRect();
          return {
            slot: status.assignedSlot?.name,
            said: [refused, copied],
            beside: s.right <= u.left + 1 && Math.abs(s.top + s.height / 2 - (u.top + u.height / 2)) < 2 && s.left > v.left && s.bottom <= v.bottom,
            moved: moved(before),
          };`);
        const said = ['the browser refused to write the image to the clipboard: blocked. rgb(239, 68, 68)', 'The image is copied. rgb(233, 230, 223)'];
        expect(seen).toEqual({ slot: 'status', said, beside: true, moved: [] });
      }, 60_000);
    }

    it('removes the message of a failed save of the family and of a failed contribution when the same action succeeds', async () => {
      await at(`${origin}${PREFIX}catalog/`);
      await chrome.evaluate(READY);
      const seen = await run<unknown>(`
          const retried = async (name, result, press) => {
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
            window.tycho = Object.create(real, { [name]: { value: () => Promise.resolve(result) } });
            press();
            const passed = await until(() => status.textContent === '');
            window.tycho = real;
            return [failed, passed];
          };
          const menu = document.querySelector('#object-menu');
          const family = await tycho.get(catalogPage.slot.record.key, { catalog: catalogPage.catalog.release.catalog, release: catalogPage.catalog.release.name });
          const fire = (type, detail) => () => menu.dispatchEvent(new CustomEvent(type, { detail, cancelable: true }));
          return [
            await retried('get', family, fire('tycho-object-save', { id: 'family' })),
            await retried('contribute', { files: [], link: 'about:blank' }, fire('tycho-object-contribute', { object: {} })),
          ];`);
      expect(seen).toEqual([
        [
          ['The family could not be saved: blocked.', true],
          ['', false],
        ],
        [
          ['The contribution could not be prepared: blocked.', true],
          ['', false],
        ],
      ]);
    }, 60_000);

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
    const spatial = (seen: Opening) =>
      seen.families.filter(([, , planar]) => !planar).map(([id, name]) => [id, `🔒 ${name}`, 'The Transfer optimizer fits planar orbits only.']);
    const planar = (seen: Opening) => seen.families.filter(([, , planar]) => planar).map(([id]) => id);

    it('opens on the L1 Lyapunov orbit at the middle of its branch for a departure of the optimizer, and locks the families that leave the plane', async () => {
      await at(`${origin}${PREFIX}catalog/?pick=departure&tool=optimizer`);
      await chrome.evaluate(READY);
      const seen = await run<Opening>(opening);
      expect(seen.record).toEqual(['earth-moon', 'lyapunov', 1, null]);
      expect(seen.member).toBe(seen.middle);
      expect(seen.locked).toEqual(spatial(seen));
      expect(seen.locked.map(([id]) => id)).toEqual(expect.arrayContaining(['halo', 'vertical']));
      expect(seen.open).toEqual(planar(seen));
      expect(seen.open).toContain('lyapunov');
      const chosen = await run<unknown[]>(`
        await set(control('family'), 'halo');
        await set(control('system'), 'earth-moon');
        return [catalogPage.slot.record.family, control('family').value];`);
      expect(chosen).toEqual(['lyapunov', 'lyapunov']);
      expect(await errors()).toEqual([]);
    }, 60_000);

    it('opens on the L2 Lyapunov family for an arrival of the optimizer, or on the nearest branch of the catalog', async () => {
      await at(`${origin}${PREFIX}catalog/?pick=arrival&tool=optimizer`);
      await chrome.evaluate(READY);
      const seen = await run<{ record: unknown[]; expected: unknown[] }>(`
        const { catalog, slot } = catalogPage;
        const r = catalog.find({ system: 'earth-moon', family: 'lyapunov', libr: 2, branch: null });
        return { record: [slot.record.family, slot.record.libr], expected: [r.family, r.libr] };`);
      expect(seen.record).toEqual(seen.expected);
      expect(seen.record[0]).toBe('lyapunov');
    }, 60_000);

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

    it('opens on the L1 Northern halo family with every family open outside the pick mode', async () => {
      await at(`${origin}${PREFIX}catalog/`);
      await chrome.evaluate(READY);
      const seen = await run<Opening>(opening);
      expect(seen.record).toEqual(['earth-moon', 'halo', 1, 'N']);
      expect(seen.locked).toEqual([]);
      expect(seen.open).toEqual(seen.families.map(([id]) => id));
      expect(seen.open).toEqual(expect.arrayContaining(['lyapunov', 'halo', 'vertical']));
    }, 60_000);

    it('keeps the Family menu with its locked families inside the page and every part in place when a member is picked, on a phone', async () => {
      await at(`${origin}${PREFIX}catalog/?pick=departure&tool=optimizer`, SIZES[1]);
      await chrome.evaluate(READY);
      const seen = await run<{ inside: boolean; wide: number; moved: string[] }>(`
        const r = control('family').getBoundingClientRect();
        const before = places();
        await set(catalogPage.ui.member, 2);
        return { inside: r.left >= 0 && r.right <= innerWidth, wide: document.documentElement.scrollWidth - innerWidth, moved: moved(before) };`);
      expect(seen).toEqual({ inside: true, wide: 0, moved: [] });
      expect(await errors()).toEqual([]);
    }, 60_000);

    for (const [width, page] of [
      [320, false],
      [375, true],
      [390, true],
    ] as const) {
      it(`fits every part of the opened About section, with the rows JPL, DyLAN, and mirror of of the family and no row of pieces, inside a phone ${width} px wide${page ? ', without a sideways scroll of the page' : ''}`, async () => {
        await at(`${origin}${PREFIX}catalog/`, { name: 'a phone', width, height: 844, phone: true });
        await chrome.evaluate(READY);
        const seen = await run<{ rows: string[]; outside: string[]; wide: number; clipped: string[]; moved: string[] }>(`
          document.querySelector('button[name=about]').click();
          await settle();
          const family = catalogPage.ui.aboutFamily;
          const parts = [...document.querySelectorAll('#details *'), ...[family, catalogPage.ui.aboutSystem].flatMap((r) => [...r.shadowRoot.querySelectorAll('div, dt, dd')])];
          return {
            rows: [...family.shadowRoot.querySelectorAll('dt')].map((dt) => dt.textContent).filter((t) => ['JPL', 'DyLAN', 'mirror of', 'gaps', 'pieces'].includes(t)),
            outside: parts.filter((e) => e.getClientRects().length > 0 && e.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5).map((e) => e.tagName + ' ' + e.textContent.slice(0, 30)),
            wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            clipped: [...family.shadowRoot.querySelectorAll('dt > span'), ...catalogPage.ui.aboutSystem.shadowRoot.querySelectorAll('dt > span')]
              .filter((e) => e.scrollWidth > e.clientWidth || e.getClientRects().length > 1)
              .map((e) => e.textContent),
            moved: await (async () => {
              const rows = () => [...family.shadowRoot.querySelectorAll('div'), ...document.querySelectorAll('#details > section')].map((e) => JSON.stringify(e.getBoundingClientRect()));
              const before = rows();
              const out = [];
              for (const id of ['km', 'du']) {
                const unit = document.querySelector('#units input[value=' + id + ']');
                unit.checked = true;
                unit.dispatchEvent(new Event('change', { bubbles: true }));
                await settle();
                out.push(...rows().filter((r, k) => r !== before[k]).map((r) => id + ' ' + r));
              }
              return out;
            })(),
          };`);
        expect({ rows: seen.rows, outside: seen.outside, clipped: seen.clipped, moved: seen.moved }).toEqual({
          rows: ['JPL', 'DyLAN', 'mirror of'],
          outside: [],
          clipped: [],
          moved: [],
        });
        if (page) expect(seen.wide).toBe(0);
        expect(await errors()).toEqual([]);
      }, 60_000);
    }

    for (const [width, height, phone, beside] of [
      [1280, 800, false, true],
      [1440, 900, false, true],
      [390, 844, true, false],
      [844, 390, true, true],
    ] as const) {
      it(`places each label of the opened About section ${beside ? 'beside' : 'above'} its value at ${width}×${height}`, async () => {
        await at(`${origin}${PREFIX}catalog/`, { name: 'a size', width, height, phone });
        await chrome.evaluate(READY);
        const seen = await run<{ section: number; rows: { label: string; beside: boolean; cut: boolean }[] }>(`
          document.querySelector('button[name=about]').click();
          await settle();
          const readouts = [catalogPage.ui.aboutSystem, catalogPage.ui.aboutFamily];
          return {
            section: Math.round(readouts[1].parentElement.getBoundingClientRect().width),
            rows: readouts.flatMap((r) => [...r.shadowRoot.querySelectorAll('div')]).filter((d) => d.getClientRects().length > 0).map((d) => ({
              label: d.querySelector('dt').textContent,
              beside: Math.abs(d.querySelector('dt').getBoundingClientRect().top - d.querySelector('dd').getBoundingClientRect().top) < 4,
              cut:
                d.querySelector('dt > span').scrollWidth > d.querySelector('dt > span').clientWidth ||
                d.querySelector('dd').getBoundingClientRect().right > d.getRootNode().host.parentElement.getBoundingClientRect().right + 0.5,
            })),
          };`);
        expect({
          section: seen.section,
          misplaced: seen.rows.filter((r) => r.beside !== beside).map((r) => r.label),
          cut: seen.rows.filter((r) => r.cut).map((r) => r.label),
        }).toEqual({ section: seen.section, misplaced: [], cut: [] });
        expect(seen.rows.length).toBeGreaterThan(4);
        expect(await errors()).toEqual([]);
      }, 60_000);
    }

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
