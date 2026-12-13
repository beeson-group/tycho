import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AUDIT } from './audit';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the table tests need Google Chrome, which CI provides at /usr/bin/google-chrome');

const MEMBERS = 1500;

const VIEWER_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>html, body { margin: 0; height: 100%; background: #000; } tycho-viewer { display: block; width: 100vw; height: 100vh; }</style>
<script src="tycho.js"></script></head><body><tycho-viewer theme="dark"></tycho-viewer>
<script>
const viewer = document.querySelector('tycho-viewer');
const n = 64;
const scene = {
  format: 'tycho-scene', version: '0.2', title: 'A family in a table',
  frames: { a: {} },
  trajectory_sets: { orbit: { frame: 'a', trajectories: 1, offsets: 'o/offsets', positions: 'o/positions', channels: { time: { array: 'o/time' } } } },
  clock: { mode: 'fraction', channels: ['time'], frame_count: n },
  panels: { main: { frame: 'a', camera: { kind: '2d' }, reference: { sets: { set: 'orbit' }, member: { index: 0 } }, layers: [{ kind: 'trajectories', sets: { set: 'orbit' }, members: 'all', color: '#ffffff' }] } },
  initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
};
const positions = new Float64Array(3 * n), time = new Float64Array(n);
for (let i = 0; i < n; i++) {
  positions[3 * i] = Math.cos((2 * Math.PI * i) / n);
  positions[3 * i + 1] = Math.sin((2 * Math.PI * i) / n);
  time[i] = i / 3;
}
const [dock, stripHeight] = (location.hash.slice(1) || 'bottom').split('-');
const table = document.createElement('tycho-table');
window.table = table;
window.events = [];
if (dock === 'bottom') {
  table.setAttribute('dock', 'bottom');
  table.columns = [
    { key: 'member', label: 'member', format: { decimals: 0, integers: 4 } },
    { key: 'x', label: 'x [DU]', format: { decimals: 6, signed: true }, group: 'position' },
    { key: 'z', label: 'z [DU]', format: { decimals: 6, signed: true }, group: 'position' },
    { key: 'vy', label: 'vy [DU/TU]', format: { decimals: 6, signed: true }, group: 'velocity' },
    { key: 'C', label: 'C', format: { decimals: 6 } },
    { key: 'T', label: 'T [TU]', format: { decimals: 5, integers: 2 } },
    { key: 'nu', label: 'stability', format: { digits: 4, exponent: 2 } },
    { key: 'source', label: 'source', chars: 7 },
  ];
  table.caption = '${MEMBERS} members';
  table.rows = Array.from({ length: ${MEMBERS} }, (_, k) => ({ id: 'm' + k, color: 'hsl(' + (200 + (k * 140) / ${MEMBERS}) + ' 70% 55%)',
    values: { member: k + 1, x: 0.8 + k * 1e-4, z: -0.1 + k * 2e-4, vy: 0.2 - k * 3e-4, C: 3.1 - k * 1e-4, T: 2.7 + k * 1e-3, nu: 1 + k * k * 0.01, source: k % 3 ? 'JPL' : 'pydylan' } }));
} else {
  table.maxWidth = 330;
  if (dock === 'multi') {
    table.multiple = true;
    table.setAttribute('hideable', '');
    table.addEventListener('tycho-visibility', (e) => {
      events.push(['tycho-visibility', e.detail.ids, e.detail.hidden]);
      table.rows = table.rows.map((r) => (e.detail.ids.includes(r.id) ? { ...r, hidden: e.detail.hidden } : r));
    });
  }
  table.columns = [
    { key: 'name', label: 'transfer', chars: 11 },
    { key: 'tof', label: 'TOF [TU]', format: { decimals: 3, integers: 2 } },
    { key: 'dv', label: 'Δv [km/s]', format: { decimals: 4 } },
    { key: 'rev', label: 'rev', format: { decimals: 0 }, shown: false },
  ];
  table.action = { icon: 'bin', label: 'Delete' };
  table.rows = Array.from({ length: 6 }, (_, k) => ({ id: 't' + k, color: 'hsl(' + (40 + k * 30) + ' 70% 55%)',
    values: { name: 'Transfer 0' + (k + 1), tof: 3 + k * 1.25, dv: 0.5 + k * 0.125, rev: k } }));
  table.addEventListener('tycho-action', (e) => { table.rows = table.rows.filter((r) => !e.detail.ids.includes(r.id)); });
  if (dock === 'tree') {
    table.multiple = true;
    table.setAttribute('hideable', '');
    table.columns = [
      { key: 'name', label: 'Transfer', chars: 11 },
      { key: 'dv', label: 'Δv [km/s]', format: { decimals: 4 } },
      { key: 'tof', label: 'TOF [TU]', format: { decimals: 4 } },
      { key: 'burns', label: 'Burns', format: { decimals: 0 } },
    ];
    const burns = (k, n) => Array.from({ length: n }, (_, j) => ({ values: { name: 'Burn ' + (j + 1) + ' · t ' + (j * 12.5).toFixed(4), dv: 0.25 + j / 8,
      ...(j < n - 1 ? { tof: 'coast ' + (12.5 + k).toFixed(4) } : {}) } }));
    table.rows = [{ id: 'fit', color: '#5aa2ff', action: false, values: { name: 'Fit', dv: 0.7, tof: 1.05, burns: 3 }, children: burns(0, 3) }]
      .concat(Array.from({ length: 6 }, (_, k) => ({ id: 't' + k, color: 'hsl(' + (40 + k * 30) + ' 70% 55%)',
        values: { name: 'Transfer 0' + (k + 1), dv: 0.5 + k * 0.125, tof: 3 + k * 1.25, burns: 2 + (k % 3) }, children: burns(k, 2 + (k % 3)) })));
  }
}
for (const t of ['tycho-select', 'tycho-action', 'tycho-columns']) table.addEventListener(t, (e) => events.push([t, e.detail.id ?? e.detail.shown]));
for (const t of ['tycho-select', 'tycho-action']) table.addEventListener(t, (e) => events.push([t + ' ids', e.detail.ids]));
viewer.addEventListener('tycho-table', (e) => events.push(['tycho-table', e.detail.panel, e.detail.shown]));
window.strip = (height) => {
  const s = document.createElement('div');
  s.dataset.toolStrip = '';
  s.style.cssText = 'position: absolute; left: 6px; top: 40px; width: 36px; z-index: 4; background: #333; height: ' + height + 'px';
  return s;
};
window.ready = (async () => {
  await viewer.loadArrays(scene, { 'o/offsets': Uint32Array.of(0, n), 'o/positions': { data: positions, shape: [n, 3] }, 'o/time': time });
  viewer.pause();
  viewer.setTable(table);
  if (stripHeight !== undefined) {
    viewer.setAttribute('tools', '');
    const s = strip(Number(stripHeight));
    table.parentElement.prepend(s);
    viewer.setTable(table);
  }
  await document.fonts.ready;
})();
</script></body></html>`;

const SIZES = [
  { size: 'desktop', width: 1200, height: 800, mobile: false },
  { size: 'phone', width: 390, height: 844, mobile: true },
] as const;

const rect = (e: string) => `(({ left, top, right, bottom }) => ({ left, top, right, bottom }))(${e}.getBoundingClientRect())`;
const frames = `for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r)); await new Promise((r) => setTimeout(r, 200));`;
const inTable = (sel: string) => `table.shadowRoot.querySelector('${sel}')`;

describe.skipIf(chromePath === null)('the table', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-table-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'viewer.html'), VIEWER_PAGE);
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  async function open(page: string, s: { width: number; height: number; mobile: boolean }): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: s.mobile, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: 'about:blank' });
    await chrome.send('Page.navigate', { url: `file://${join(dir, page)}` });
    await chrome.evaluate(`(async () => {
      for (let t = 0; t < 200 && document.readyState !== 'complete'; t++) await new Promise((r) => setTimeout(r, 25));
      while (!customElements.get('tycho-table')) await new Promise((r) => setTimeout(r, 20));
      if (window.ready) await window.ready;
      window.audit = ${AUDIT};
      await document.fonts.ready;
      ${frames}
    })()`);
  }

  async function moved(act: string): Promise<unknown[]> {
    await chrome.evaluate(`(async () => { ${frames} audit.snap(); })()`);
    await chrome.evaluate(`(async () => { ${act} })()`);
    return chrome.evaluate(`(async () => { ${frames} return audit.diff(); })()`);
  }

  const click = (sel: string) => `${sel}.click();`;

  for (const s of SIZES) {
    describe(`at the size of a ${s.size}`, () => {
      it('moves only the table when a column is hidden and shown', async () => {
        await open('viewer.html#right', s);
        expect(await chrome.evaluate(`${inTable('table')}.getBoundingClientRect().width`)).toBeLessThanOrEqual(330);
        await chrome.evaluate(click(inTable('.cols')));
        expect(await moved(click(inTable('.chip[data-key="tof"]')))).toEqual([]);
        expect(await chrome.evaluate(`table.shown`)).toEqual(['name', 'dv']);
        const narrow = await chrome.evaluate<number>(`table.getBoundingClientRect().width`);
        expect(await moved(click(inTable('.chip[data-key="tof"]')))).toEqual([]);
        expect(await chrome.evaluate<number>(`table.getBoundingClientRect().width`)).toBeGreaterThan(narrow + 20);
        expect(await chrome.evaluate(`[...${inTable('.menu')}.querySelectorAll('.chip')].map((c) => c.getAttribute('aria-pressed'))`)).toEqual([
          'true',
          'true',
          'false',
        ]);
        expect(await chrome.evaluate('events.filter((e) => e[0] === "tycho-columns").length')).toBe(2);
      }, 60000);

      it('keeps the focus on a chip of Columns that is pressed with Enter and Space', async () => {
        await open('viewer.html#right', s);
        await chrome.evaluate(click(inTable('.cols')));
        await chrome.evaluate(`${inTable('.chip[data-key="tof"]')}.focus()`);
        for (const [key, code, keyCode, text, pressed] of [
          ['Enter', 'Enter', 13, '\r', 'false'],
          [' ', 'Space', 32, ' ', 'true'],
        ] as const) {
          await chrome.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, text });
          await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode });
          expect(
            await chrome.evaluate(
              `(() => { const a = table.shadowRoot.activeElement; return [a?.dataset.key, a?.getAttribute('aria-pressed'), a?.isConnected]; })()`,
            ),
          ).toEqual(['tof', pressed, true]);
        }
      }, 60000);

      it('selects a row on a click without moving a part, gray with the bar in its color', async () => {
        await open('viewer.html#right', s);
        const row = `${inTable('tr[data-id="t2"]')}`;
        expect(await moved(`${row}.querySelector('td').click();`)).toEqual([]);
        expect(await chrome.evaluate('table.selected')).toBe('t2');
        const look = await chrome.evaluate<{ bg: string; bar: string; height: number }>(`(() => {
          const r = ${inTable('tr.sel')};
          return { bg: getComputedStyle(r.children[1]).backgroundColor, bar: getComputedStyle(r.children[0]).boxShadow, height: r.getBoundingClientRect().height };
        })()`);
        expect(look.bar).toContain('rgb(');
        expect(look.bar).not.toBe('none');
        const [r, g, b] = look.bg.match(/[\d.]+/g)!.map(Number);
        expect(Math.max(r!, g!, b!) - Math.min(r!, g!, b!)).toBeLessThan(4);
        expect(look.height).toBeGreaterThanOrEqual(s.mobile ? 24 : 20);
        await chrome.evaluate(`${inTable('.sc')}.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))`);
        expect(await chrome.evaluate('table.selected')).toBe('t3');
        expect(await chrome.evaluate('events.filter((e) => e[0] === "tycho-select").map((e) => e[1])')).toEqual(['t2', 't3']);
        expect(await chrome.evaluate('events.filter((e) => e[0] === "tycho-select ids").map((e) => e[1])')).toEqual([['t2'], ['t3']]);
        await chrome.evaluate(`${inTable('tr[data-id="t1"] td')}.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true, ctrlKey: true }))`);
        expect(await chrome.evaluate('table.selection')).toEqual(['t1']);
        expect(await chrome.evaluate(`${inTable('table')}.hasAttribute('aria-multiselectable')`)).toBe(false);
        expect(await chrome.evaluate(`${inTable('.ey')}`)).toBe(null);
      }, 60000);

      it('selects several rows with Command or Control and with Shift, marks each, tells the primary one apart, and moves no part', async () => {
        await open('viewer.html#multi', s);
        const td = (id: string) => `${inTable(`tr[data-id="${id}"] td:not(.ey)`)}`;
        const press = (id: string, keys: string) => `${td(id)}.dispatchEvent(new MouseEvent('click', { bubbles: true, ${keys} }));`;
        await chrome.evaluate(press('t1', ''));
        expect(await moved(press('t3', 'metaKey: true'))).toEqual([]);
        expect(await moved(press('t4', 'ctrlKey: true'))).toEqual([]);
        expect(await chrome.evaluate('[table.selection, table.selected]')).toEqual([['t1', 't3', 't4'], 't4']);
        await chrome.evaluate(press('t3', 'metaKey: true'));
        expect(await chrome.evaluate('[table.selection, table.selected]')).toEqual([['t1', 't4'], 't4']);
        await chrome.evaluate(press('t4', 'metaKey: true'));
        expect(await chrome.evaluate('[table.selection, table.selected]')).toEqual([['t1'], 't1']);
        await chrome.evaluate(press('t1', 'metaKey: true'));
        expect(await chrome.evaluate('table.selection')).toEqual(['t1']);
        await chrome.evaluate(press('t3', 'shiftKey: true'));
        expect(await chrome.evaluate('[table.selection, table.selected]')).toEqual([['t1', 't2', 't3'], 't3']);
        const marks = await chrome.evaluate<[string, string | null, boolean, string][]>(`[...${inTable('tbody')}.querySelectorAll('tr[data-id]')].map((r) =>
          [r.dataset.id, r.getAttribute('aria-selected'), r.classList.contains('sel'), getComputedStyle(r.children[2]).boxShadow])`);
        expect(marks.map((m) => m.slice(0, 3))).toEqual([
          ['t0', 'false', false],
          ['t1', 'true', true],
          ['t2', 'true', true],
          ['t3', 'true', true],
          ['t4', 'false', false],
          ['t5', 'false', false],
        ]);
        expect(marks[3]![3]).not.toBe('none');
        expect(marks[2]![3]).toBe('none');
        expect(await chrome.evaluate(`${inTable('table')}.getAttribute('aria-multiselectable')`)).toBe('true');
        const bg = await chrome.evaluate<string[]>(
          `['t1', 't3'].map((id) => getComputedStyle(${inTable('tbody')}.querySelector('tr[data-id="' + id + '"]').children[2]).backgroundColor)`,
        );
        expect(bg[0]).toBe(bg[1]);
        expect(await chrome.evaluate('events.filter((e) => e[0] === "tycho-select ids").map((e) => e[1]).at(-1)')).toEqual(['t1', 't2', 't3']);
        const key = (k: string, extra = '') =>
          chrome.evaluate(`${inTable('.sc')}.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, cancelable: true, ${extra} }))`);
        await chrome.evaluate(`${inTable('.sc')}.focus()`);
        await key('ArrowDown', 'shiftKey: true');
        expect(await chrome.evaluate('[table.selection, table.selected]')).toEqual([['t1', 't2', 't3', 't4'], 't4']);
        await key('ArrowUp', 'shiftKey: true');
        await key('ArrowUp', 'shiftKey: true');
        expect(await chrome.evaluate('[table.selection, table.selected]')).toEqual([['t1', 't2'], 't2']);
        await key('a', 'metaKey: true');
        expect(await chrome.evaluate('[table.selection, table.selected]')).toEqual([['t0', 't1', 't3', 't4', 't5', 't2'], 't2']);
        await key('Escape');
        expect(await chrome.evaluate('[table.selection, table.selected]')).toEqual([['t2'], 't2']);
        await chrome.evaluate(`table.selection = ['t5', 't0']`);
        expect(await chrome.evaluate('[table.selection, table.selected]')).toEqual([['t5', 't0'], 't0']);
        await chrome.evaluate(`table.selected = 't0'`);
        expect(await chrome.evaluate('table.selection')).toEqual(['t5', 't0']);
        await chrome.evaluate(`table.selected = 't4'`);
        expect(await chrome.evaluate('table.selection')).toEqual(['t4']);
      }, 60000);

      it('acts on every selected row when the action of one of them is used, and on its own row otherwise', async () => {
        await open('viewer.html#multi', s);
        await chrome.evaluate(`table.selection = ['t1', 't2', 't4']`);
        await chrome.evaluate(click(inTable('tr[data-id="t3"] .ac .act')));
        expect(await chrome.evaluate('events.filter((e) => e[0] === "tycho-action ids").map((e) => e[1])')).toEqual([['t3']]);
        await chrome.evaluate(click(inTable('tr[data-id="t2"] .ac .act')));
        expect(await chrome.evaluate('events.filter((e) => e[0] === "tycho-action ids").map((e) => e[1])')).toEqual([['t3'], ['t1', 't2', 't4']]);
        expect(await chrome.evaluate('events.filter((e) => e[0] === "tycho-action").map((e) => e[1])')).toEqual(['t3', 't2']);
        expect(await chrome.evaluate(`table.rows.map((r) => r.id)`)).toEqual(['t0', 't5']);
      }, 60000);

      it('hides a row, or every selected row, from the eye of a row, dims it as the legend does, and moves no part', async () => {
        await open('viewer.html#multi', s);
        const eye = (id: string) => inTable(`tr[data-id="${id}"] .ey button`);
        const width = await chrome.evaluate<number>(`${inTable('table')}.getBoundingClientRect().width`);
        expect(await moved(click(eye('t2')))).toEqual([]);
        expect(await chrome.evaluate('events.filter((e) => e[0] === "tycho-visibility")')).toEqual([['tycho-visibility', ['t2'], true]]);
        const look = await chrome.evaluate<{
          pressed: string;
          label: string;
          icon: string;
          dim: string;
          color: string;
          shown: string;
          size: number[];
        }>(`(() => {
          const b = ${eye('t2')}, r = b.closest('tr'), d = document.createElement('b');
          d.style.color = 'var(--dim)'; ${inTable('.sc')}.append(d);
          const dim = getComputedStyle(d).color; d.remove();
          const box = ${eye('t3')}.getBoundingClientRect();
          return { pressed: b.getAttribute('aria-pressed'), label: b.getAttribute('aria-label'), icon: b.innerHTML, dim, color: getComputedStyle(r.children[1]).color,
            shown: ${eye('t3')}.getAttribute('aria-label'), size: [box.width, box.height] };
        })()`);
        expect(look.pressed).toBe('false');
        expect(look.label).toBe('Show Transfer 03');
        expect(look.shown).toBe('Hide Transfer 04');
        expect(look.icon).toBe(await chrome.evaluate(`tycho.icon('eyeOff').outerHTML`));
        expect(look.color).toBe(look.dim);
        expect(look.size[0]).toBeGreaterThanOrEqual(24);
        expect(look.size[1]).toBeGreaterThanOrEqual(s.mobile ? 24 : 20);
        expect(await chrome.evaluate('table.selection')).toEqual([]);
        await chrome.evaluate(`table.selection = ['t1', 't3', 't4']`);
        expect(await moved(click(eye('t3')))).toEqual([]);
        expect(await chrome.evaluate('events.filter((e) => e[0] === "tycho-visibility").at(-1)')).toEqual(['tycho-visibility', ['t1', 't3', 't4'], true]);
        expect(await chrome.evaluate(`table.rows.map((r) => r.hidden === true)`)).toEqual([false, true, true, true, true, false]);
        expect(await chrome.evaluate('table.selection')).toEqual(['t1', 't3', 't4']);
        expect(await moved(click(eye('t0')))).toEqual([]);
        expect(await chrome.evaluate('events.filter((e) => e[0] === "tycho-visibility").at(-1)')).toEqual(['tycho-visibility', ['t0'], true]);
        expect(await chrome.evaluate<number>(`${inTable('table')}.getBoundingClientRect().width`)).toBe(width);
        await chrome.evaluate(`${eye('t5')}.focus()`);
        expect(await chrome.evaluate(`table.shadowRoot.activeElement?.closest('tr')?.dataset.id`)).toBe('t5');
      }, 60000);

      it('shows the page the eye as it was before the press in tycho-visibility, and keeps it so when the page prevents the event', async () => {
        await open('viewer.html#multi', s);
        const eye = inTable('tr[data-id="t1"] .ey button');
        const seen = await chrome.evaluate<string[]>(`(() => {
          const seen = [];
          const prevent = (e) => { seen.push(${eye}.getAttribute('aria-label')); e.preventDefault(); e.stopImmediatePropagation(); };
          table.addEventListener('tycho-visibility', prevent, { capture: true });
          ${eye}.click();
          table.removeEventListener('tycho-visibility', prevent, { capture: true });
          seen.push(${eye}.getAttribute('aria-label'), ${eye}.getAttribute('aria-pressed'));
          return seen;
        })()`);
        expect(seen).toEqual(['Hide Transfer 02', 'Hide Transfer 02', 'true']);
      }, 60000);

      it('deletes a row from its action without moving a part', async () => {
        await open('viewer.html#right', s);
        const shifts = (await moved(click(inTable('tr[data-id="t4"] .act')))) as { element: string }[];
        expect(shifts.filter((e) => !e.element.endsWith('tycho-table'))).toEqual([]);
        expect(await chrome.evaluate('events')).toEqual([
          ['tycho-action', 't4'],
          ['tycho-action ids', ['t4']],
        ]);
        expect(await chrome.evaluate(`table.rows.map((r) => r.id)`)).toEqual(['t0', 't1', 't2', 't3', 't5']);
        expect(await chrome.evaluate(`${inTable('tr[data-id="t5"] .act')}.getBoundingClientRect().height`)).toBeGreaterThanOrEqual(s.mobile ? 24 : 20);
      }, 60000);

      it('is shown and hidden through the viewer without moving another part', async () => {
        await open('viewer.html#right', s);
        expect(await chrome.evaluate(`document.querySelector('tycho-viewer').tableShown()`)).toBe(true);
        expect(await moved(`document.querySelector('tycho-viewer').showTable(false);`)).toEqual([]);
        expect(await chrome.evaluate(`table.getBoundingClientRect().width`)).toBe(0);
        expect(await moved(`document.querySelector('tycho-viewer').showTable(true, 'p1');`)).toEqual([]);
        expect(await chrome.evaluate('events')).toEqual([
          ['tycho-table', 'p1', false],
          ['tycho-table', 'p1', true],
        ]);
      }, 60000);

      it('lays the chips of Columns in one line per group, keeps every chip in place when one is clicked, and marks a shown column by its outline and its text', async () => {
        await open('viewer.html#bottom-300', s);
        await chrome.evaluate(click(inTable('.cols')));
        const chips = `[...${inTable('.menu')}.querySelectorAll('.chip')]`;
        const places = `${chips}.map((c) => { const r = c.getBoundingClientRect(); return [c.dataset.key, r.left, r.top, r.width]; })`;
        const lines = await chrome.evaluate<string[][]>(`(() => {
          const tops = [...new Set(${chips}.map((c) => Math.round(c.getBoundingClientRect().top)))];
          return tops.map((t) => ${chips}.filter((c) => Math.round(c.getBoundingClientRect().top) === t).map((c) => c.dataset.key));
        })()`);
        expect(lines).toEqual([['x', 'z'], ['vy'], ['C', 'T', 'nu', 'source']]);
        const before = await chrome.evaluate(places);
        for (const key of ['x', 'vy', 'C', 'x', 'vy', 'C']) {
          await chrome.evaluate(`(async () => { ${click(inTable(`.chip[data-key="${key}"]`))} ${frames} })()`);
          expect(await chrome.evaluate(places)).toEqual(before);
        }
        await chrome.evaluate(`(async () => { ${click(inTable('.chip[data-key="z"]'))} ${frames} })()`);
        const look = await chrome.evaluate<string[][]>(`['x', 'z'].map((key) => {
          const c = getComputedStyle(table.shadowRoot.querySelector('.chip[data-key="' + key + '"]'));
          return [c.backgroundColor, c.borderColor, c.color];
        })`);
        const foreground =
          await chrome.evaluate<string>(`(() => { const b = document.createElement('b'); b.style.color = 'var(--fg)'; ${inTable('.menu')}.append(b);
          const c = getComputedStyle(b).color; b.remove(); return c; })()`);
        expect(look[0]).toEqual([look[1]![0], foreground, foreground]);
        expect(look[1]![1]).not.toBe(foreground);
        expect(look[1]![2]).not.toBe(foreground);
        const button = `(() => { const c = getComputedStyle(table.shadowRoot.querySelector('.cols')); return [c.borderColor, c.color]; })()`;
        expect(await chrome.evaluate(button)).toEqual([foreground, foreground]);
        await chrome.evaluate(`(async () => { ${click(inTable('.cols'))} ${frames} })()`);
        expect((await chrome.evaluate<string[]>(button))[0]).not.toBe(foreground);
      }, 60000);

      it('docks to the bottom right corner of the panel below the tool strip, grows to the left as columns are shown, displays only the rows in sight, and keeps its scroll when it is moved', async () => {
        await open('viewer.html#bottom-300', s);
        const box = await chrome.evaluate<{ panel: DOMRect; table: DOMRect; strip: DOMRect; rows: number; drawn: number; row: number }>(`(() => {
          const panel = ${rect(`table.parentElement`)}, strip = ${rect(`table.parentElement.querySelector('[data-tool-strip]')`)};
          const sc = ${inTable('.sc')}, row = sc.querySelector('tr[data-id]').getBoundingClientRect().height;
          return { panel, table: ${rect(`table`)}, strip, rows: Math.round((sc.clientHeight - ${24}) / row), row,
            drawn: sc.querySelectorAll('tr[data-id]').length };
        })()`);
        expect(Math.abs(box.table.bottom - box.panel.bottom)).toBeLessThan(1);
        expect(Math.abs(box.table.right - box.panel.right)).toBeLessThan(1);
        expect(box.table.top).toBeGreaterThanOrEqual(box.strip.bottom);
        const few = ['x', 'z', 'vy', 'C', 'T', 'nu'].map((key) => click(inTable(`.chip[data-key="${key}"]`))).join(' ');
        await chrome.evaluate(`(async () => { ${click(inTable('.cols'))} ${few} ${frames} })()`);
        const narrow = await chrome.evaluate<DOMRect>(rect('table'));
        expect(Math.abs(narrow.right - box.panel.right)).toBeLessThan(1);
        expect(narrow.left).toBeGreaterThan(box.table.left + 20);
        await chrome.evaluate(`(async () => { ${few} ${click(inTable('.cols'))} ${frames} })()`);
        expect(box.rows).toBe(7);
        expect(box.drawn).toBeLessThan(60);
        await chrome.evaluate(`${inTable('.sc')}.scrollTop = 1000 * ${box.row}`);
        await chrome.evaluate(`(async () => { ${frames} })()`);
        expect(await chrome.evaluate(`${inTable('tr[data-id]')}.dataset.id`)).toMatch(/^m9[0-9]{2}$/);
        const scrolled = await chrome.evaluate<number>(`${inTable('.sc')}.scrollTop`);
        await chrome.evaluate(`(async () => { table.parentElement.append(table); ${frames} })()`);
        expect(await chrome.evaluate(`${inTable('.sc')}.scrollTop`)).toBe(scrolled);
        expect(await chrome.evaluate(`${inTable('tr[data-id]')}.dataset.id`)).toMatch(/^m9[0-9]{2}$/);
      }, 60000);
    });
  }

  it('toggles a row into the selection with a long press on a touch screen, and not when the table is scrolled', async () => {
    await open('viewer.html#multi', SIZES[1]);
    const center = async (id: string) =>
      chrome.evaluate<[number, number]>(
        `(() => { const r = ${inTable(`tr[data-id="${id}"] td:not(.ey)`)}.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
      );
    await chrome.touchTap(...(await center('t1')));
    expect(await chrome.evaluate('table.selection')).toEqual(['t1']);
    const [x, y] = await center('t3');
    await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await chrome.evaluate('new Promise((r) => setTimeout(r, 700))');
    await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await chrome.evaluate('new Promise((r) => setTimeout(r, 100))');
    expect(await chrome.evaluate('[table.selection, table.selected]')).toEqual([['t1', 't3'], 't3']);
    await chrome.touchDrag(...(await center('t4')), -30);
    await chrome.evaluate('new Promise((r) => setTimeout(r, 700))');
    expect(await chrome.evaluate('table.selection')).toEqual(['t1', 't3']);
    await chrome.touchTap(...(await center('t5')));
    expect(await chrome.evaluate('table.selection')).toEqual(['t5']);
  }, 60000);

  for (const s of [...SIZES, { size: 'narrow', width: 1440, height: 900, mobile: false, most: 240 }]) {
    it(`unfolds rows into their sub-rows by the chevron and the arrow keys, moving only the rows below, at the size of a ${s.size}`, async () => {
      await open('viewer.html#tree', s);
      if ('most' in s) await chrome.evaluate(`(async () => { table.maxWidth = ${s.most}; ${frames} })()`);
      const tops = `Object.fromEntries([...${inTable('tbody')}.querySelectorAll('tr[data-id]')].map((r) => [r.dataset.id, r.getBoundingClientRect().top]))`;
      const width = await chrome.evaluate<number>(`${inTable('table')}.getBoundingClientRect().width`);
      const before = await chrome.evaluate<Record<string, number>>(tops);
      const row = await chrome.evaluate<number>(`${inTable('tr[data-id="t0"]')}.getBoundingClientRect().height`);
      const chevron = (id: string) => inTable(`tr[data-id="${id}"] .chev`);
      expect(await chrome.evaluate(`[${chevron('t1')}.getAttribute('aria-expanded'), ${chevron('t1')}.getAttribute('aria-label')]`)).toEqual([
        'false',
        'Unfold Transfer 02',
      ]);
      await chrome.evaluate(`(async () => { ${click(chevron('t1'))} ${frames} })()`);
      const after = await chrome.evaluate<Record<string, number>>(tops);
      for (const id of ['fit', 't0', 't1']) expect(after[id]).toBe(before[id]);
      for (const id of ['t2', 't3']) expect(after[id]! - before[id]!).toBeCloseTo(3 * row, 0);
      expect(await chrome.evaluate(`${inTable('table')}.getBoundingClientRect().width`)).toBe(width);
      expect(await chrome.evaluate('table.unfolded')).toEqual(['t1']);
      expect(await chrome.evaluate('table.selection')).toEqual([]);
      const subs = await chrome.evaluate<string[][]>(
        `[...${inTable('tbody')}.querySelectorAll('tr.sub[data-of="t1"]')].map((r) => [...r.children].filter((c) => !c.matches('.ey, .ac')).map((c) => c.textContent + (c.colSpan > 1 ? ' /' + c.colSpan : '')))`,
      );
      expect(subs).toEqual([
        ['Burn 1 · t 0.0000', '0.2500', 'coast 13.5000 /3'],
        ['Burn 2 · t 12.5000', '0.3750', 'coast 13.5000 /3'],
        ['Burn 3 · t 25.0000', '0.5000', '', ''],
      ]);
      expect(await chrome.evaluate(`[${chevron('t1')}.getAttribute('aria-expanded'), ${inTable('tr[data-id="t1"]')}.getAttribute('aria-expanded')]`)).toEqual([
        'true',
        'true',
      ]);
      await chrome.evaluate(`(async () => { ${click(chevron('fit'))} ${frames} })()`);
      expect(await chrome.evaluate('table.unfolded')).toEqual(['t1', 'fit']);
      const clipped = await chrome.evaluate<string[]>(
        `[...${inTable('tbody')}.querySelectorAll('th, td')].filter((c) => c.scrollWidth > c.clientWidth).map((c) => c.textContent)`,
      );
      expect(clipped).toEqual([]);
      expect(await chrome.evaluate(`[${inTable('tr[data-id="fit"] .ac')}.childElementCount, ${inTable('tr[data-id="t0"] .ac')}.childElementCount]`)).toEqual([
        0, 1,
      ]);
      await chrome.evaluate(`(async () => { ${click(inTable('tr[data-id="t3"] td:not(.ey)'))} ${frames} })()`);
      const key = (k: string) =>
        chrome.evaluate(
          `(async () => { ${inTable('.sc')}.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, cancelable: true })); ${frames} })()`,
        );
      await key('ArrowRight');
      expect(await chrome.evaluate('table.unfolded')).toEqual(['t1', 'fit', 't3']);
      await key('ArrowLeft');
      await key('ArrowUp');
      expect(await chrome.evaluate('[table.selected, table.unfolded]')).toEqual(['t2', ['t1', 'fit']]);
      await chrome.evaluate(`(async () => { table.unfolded = ['t1', 'gone']; ${frames} })()`);
      expect(await chrome.evaluate('table.unfolded')).toEqual(['t1']);
      await chrome.evaluate(`(async () => { table.unfolded = []; ${frames} })()`);
      expect(await chrome.evaluate(tops)).toEqual(before);
      expect(await chrome.evaluate('events.filter((e) => e[0] === "tycho-select").map((e) => e[1])')).toEqual(['t3', 't2']);
    }, 60000);
  }

  for (const s of [
    { size: '320 px phone', width: 320, height: 700, mobile: true },
    { size: '375 px phone', width: 375, height: 812, mobile: true },
    { size: '390 px phone', width: 390, height: 844, mobile: true },
    { size: 'phone in landscape', width: 844, height: 390, mobile: true },
    { size: 'panel as narrow as the board of a phone in landscape', width: 241, height: 390, mobile: true },
  ]) {
    it(`keeps a table docked to the right beside the tool strip and inside the panel, and moves no other part when it is shown, at the size of a ${s.size}`, async () => {
      await open('viewer.html#tree-300', s);
      await chrome.evaluate(`(async () => { table.maxWidth = 400; ${frames} })()`);
      const box = await chrome.evaluate<{ panel: DOMRect; strip: DOMRect; table: DOMRect }>(`({
        panel: ${rect(`table.parentElement`)}, strip: ${rect(`table.parentElement.querySelector('[data-tool-strip]')`)}, table: ${rect(`table`)} })`);
      expect(box.table.left).toBeGreaterThanOrEqual(box.strip.right + 6);
      expect(box.table.right).toBeLessThanOrEqual(box.panel.right);
      expect(Math.abs(box.table.right - (box.panel.right - 6))).toBeLessThan(1);
      expect(await moved(`document.querySelector('tycho-viewer').showTable(false);`)).toEqual([]);
      expect(await moved(`document.querySelector('tycho-viewer').showTable(true);`)).toEqual([]);
    }, 60000);
  }

  it('passes under the tool strip with a gutter where fewer than three rows fit below it', async () => {
    await open('viewer.html#bottom-330', { width: 844, height: 390, mobile: true });
    const box = await chrome.evaluate<{ panel: DOMRect; strip: DOMRect; hd: DOMRect; table: DOMRect }>(`({
      panel: ${rect(`table.parentElement`)}, strip: ${rect(`table.parentElement.querySelector('[data-tool-strip]')`)},
      hd: ${rect(inTable('.hd'))}, table: ${rect(`table`)} })`);
    expect(box.table.top).toBeLessThan(box.strip.bottom);
    expect(box.hd.left).toBeGreaterThanOrEqual(box.strip.right);
    expect(Math.abs(box.table.bottom - box.panel.bottom)).toBeLessThan(1);
    const hit = await chrome.evaluate<string>(`(() => {
      const b = table.parentElement.querySelector('[data-tool-strip]').getBoundingClientRect();
      const e = document.querySelector('tycho-viewer').shadowRoot.elementFromPoint(b.left + b.width / 2, b.bottom - 4);
      return e.dataset.toolStrip === '' ? 'strip' : e.tagName;
    })()`);
    expect(hit).toBe('strip');
  }, 60000);

  it('takes the width it needs, without a horizontal bar beside its vertical scrollbar, where every column fits', async () => {
    const shown = await Chrome.launch(chromePath!, [], true);
    try {
      await shown.send('Emulation.setDeviceMetricsOverride', { width: 2000, height: 900, deviceScaleFactor: 1, mobile: false });
      await shown.send('Page.navigate', { url: `file://${join(dir, 'viewer.html')}#bottom` });
      const sc = await shown.evaluate<{ bar: number; scroll: number; client: number }>(`(async () => {
        while (!customElements.get('tycho-table') || !window.table?.isConnected) await new Promise((r) => setTimeout(r, 20));
        await document.fonts.ready;
        const read = () => {
          const sc = ${inTable('.sc')};
          return { bar: sc.offsetWidth - sc.clientWidth, scroll: sc.scrollWidth, client: sc.clientWidth };
        };
        const until = performance.now() + 5000;
        let r = read();
        while ((r.bar === 0 || r.scroll > r.client) && performance.now() < until) {
          await new Promise((done) => requestAnimationFrame(done));
          r = read();
        }
        ${frames}
        return read();
      })()`);
      expect(sc.bar).toBeGreaterThan(0);
      expect(sc.scroll).toBeLessThanOrEqual(sc.client);
    } finally {
      await shown.close();
    }
  }, 60000);
  it('widens when a column is shown and rows unfold, without a horizontal bar, while the panel has room', async () => {
    const shown = await Chrome.launch(chromePath!, [], true);
    try {
      await shown.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await shown.send('Page.navigate', { url: `file://${join(dir, 'viewer.html')}#tree` });
      const read = `(() => { const sc = ${inTable('.sc')}; return { scroll: sc.scrollWidth, client: sc.clientWidth, width: table.getBoundingClientRect().width }; })()`;
      const before = await shown.evaluate<{ scroll: number; client: number; width: number }>(`(async () => {
        while (!customElements.get('tycho-table') || !window.table?.isConnected) await new Promise((r) => setTimeout(r, 20));
        await window.ready;
        table.maxWidth = Infinity;
        table.rows = Array.from({ length: 5 }, (_, k) => table.rows.map((r) => ({ ...r, id: r.id + '-' + k }))).flat();
        ${inTable('.cols')}.click();
        ${inTable('.chip[data-key="burns"]')}.click();
        ${frames}
        return ${read};
      })()`);
      expect(before.scroll).toBeLessThanOrEqual(before.client);
      const after = await shown.evaluate<{ scroll: number; client: number; width: number }>(`(async () => {
        ${inTable('.chip[data-key="burns"]')}.click();
        table.unfolded = table.rows.map((r) => r.id);
        ${frames}
        return ${read};
      })()`);
      expect(after.width).toBeGreaterThan(before.width);
      expect(after.scroll).toBeLessThanOrEqual(after.client);
    } finally {
      await shown.close();
    }
  }, 60000);
  it('hides every row with the eye of the header while one is shown, and shows every row otherwise', async () => {
    await open('viewer.html#tree', SIZES[0]);
    const eye = inTable('thead .ey .act');
    const state = `[${eye}.getAttribute('aria-label'), ${eye}.getAttribute('aria-pressed'), table.rows.filter((r) => r.hidden).length]`;
    await chrome.evaluate(`table.addEventListener('tycho-visibility', (e) => {
      events.push(['tycho-visibility', e.detail.ids, e.detail.hidden]);
      table.rows = table.rows.map((r) => (e.detail.ids.includes(r.id) ? { ...r, hidden: e.detail.hidden } : r));
    })`);
    expect(await chrome.evaluate(state)).toEqual(['Hide all', 'true', 0]);
    await chrome.evaluate(`(async () => { ${click(inTable('tr[data-id="t1"] .ey .act'))} ${frames} })()`);
    expect(await chrome.evaluate(state)).toEqual(['Hide all', 'true', 1]);
    await chrome.evaluate(`(async () => { ${click(eye)} ${frames} })()`);
    expect(await chrome.evaluate(state)).toEqual(['Show all', 'false', 7]);
    await chrome.evaluate(`(async () => { ${click(eye)} ${frames} })()`);
    expect(await chrome.evaluate(state)).toEqual(['Hide all', 'true', 0]);
    expect(await chrome.evaluate('events.filter((e) => e[0] === "tycho-visibility").slice(1).map((e) => [e[1].length, e[2]])')).toEqual([
      [7, true],
      [7, false],
    ]);
  }, 60000);

  for (const s of SIZES) {
    it(`deletes every row with the bin of the header only after a confirmation, at the size of a ${s.size}`, async () => {
      await open('viewer.html#tree', s);
      const bin = inTable('thead .ac .act');
      const dialog = inTable('dialog');
      const actions = 'events.filter((e) => e[0] === "tycho-action ids").map((e) => e[1])';
      expect(await chrome.evaluate(`[${bin}.getAttribute('aria-label'), ${dialog}.open]`)).toEqual(['Delete all', false]);
      await chrome.evaluate(`(async () => { ${click(bin)} ${frames} })()`);
      expect(await chrome.evaluate(`[${dialog}.open, ${dialog}.querySelector('p').textContent, table.shadowRoot.activeElement?.textContent]`)).toEqual([
        true,
        'Delete all 6 rows?',
        'Cancel',
      ]);
      await chrome.evaluate(`(async () => { ${click(`${dialog}.querySelector('button')`)} ${frames} })()`);
      expect(await chrome.evaluate(`[${dialog}.open, ${actions}]`)).toEqual([false, []]);
      await chrome.evaluate(`(async () => { ${click(bin)} ${frames} })()`);
      await chrome.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      expect(await chrome.evaluate(`(async () => { ${frames} return [${dialog}.open, ${actions}]; })()`)).toEqual([false, []]);
      await chrome.evaluate(`(async () => { ${click(bin)} ${frames} })()`);
      const tap = async (x: number, y: number) => {
        if (s.mobile) return chrome.touchTap(x, y);
        for (const type of ['mousePressed', 'mouseReleased']) await chrome.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      };
      await tap(4, 4);
      expect(await chrome.evaluate(`(async () => { ${frames} return [${dialog}.open, ${actions}]; })()`)).toEqual([false, []]);
      await chrome.evaluate(`(async () => { ${click(bin)} ${frames} })()`);
      const go = await chrome.evaluate<[number, number]>(
        `(() => { const r = ${dialog}.querySelector('.go').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
      );
      await tap(...go);
      expect(await chrome.evaluate(`(async () => { ${frames} return [${dialog}.open, ${actions}, table.rows.length]; })()`)).toEqual([
        false,
        [['t0', 't1', 't2', 't3', 't4', 't5']],
        1,
      ]);
    }, 60000);
  }
});
