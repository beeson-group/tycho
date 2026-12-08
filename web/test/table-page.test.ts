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
  table.columns = [
    { key: 'name', label: 'transfer', chars: 11 },
    { key: 'tof', label: 'TOF [TU]', format: { decimals: 3, integers: 2 } },
    { key: 'dv', label: 'Δv [km/s]', format: { decimals: 4 } },
    { key: 'rev', label: 'rev', format: { decimals: 0 }, shown: false },
  ];
  table.action = { icon: 'bin', label: 'Delete' };
  table.rows = Array.from({ length: 6 }, (_, k) => ({ id: 't' + k, color: 'hsl(' + (40 + k * 30) + ' 70% 55%)',
    values: { name: 'Transfer 0' + (k + 1), tof: 3 + k * 1.25, dv: 0.5 + k * 0.125, rev: k } }));
  table.addEventListener('tycho-action', (e) => { table.rows = table.rows.filter((r) => r.id !== e.detail.id); });
}
for (const t of ['tycho-select', 'tycho-action', 'tycho-columns']) table.addEventListener(t, (e) => events.push([t, e.detail.id ?? e.detail.shown]));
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
      }, 60000);

      it('deletes a row from its action without moving a part', async () => {
        await open('viewer.html#right', s);
        const shifts = (await moved(click(inTable('tr[data-id="t4"] .act')))) as { element: string }[];
        expect(shifts.filter((e) => !e.element.endsWith('tycho-table'))).toEqual([]);
        expect(await chrome.evaluate('events')).toEqual([['tycho-action', 't4']]);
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
        const blue =
          await chrome.evaluate<string>(`(() => { const b = document.createElement('b'); b.style.color = 'var(--interaction)'; ${inTable('.menu')}.append(b);
          const c = getComputedStyle(b).color; b.remove(); return c; })()`);
        expect(look[0]).toEqual([look[1]![0], blue, blue]);
        expect(look[1]![1]).not.toBe(blue);
        expect(look[1]![2]).not.toBe(blue);
      }, 60000);

      it('docks to the bottom right corner of the panel below the tool strip, grows to the left as columns are shown, and draws only the rows in sight', async () => {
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
      }, 60000);
    });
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
});
