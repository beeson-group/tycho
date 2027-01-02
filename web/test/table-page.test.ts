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
if (location.search === '?bars') {
  const style = document.createElement('style');
  style.textContent = '.sc::-webkit-scrollbar { width: 15px; height: 15px; }';
  table.shadowRoot.append(style);
}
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
const frames = `for (let i = 0; i < 6; i++) await new Promise((r) => requestAnimationFrame(r));`;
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

  for (const s of [SIZES[1], { size: 'narrow', width: 1440, height: 900, mobile: false, most: 240 }]) {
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
});
