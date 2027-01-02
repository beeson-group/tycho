import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Scene } from '../src/scene';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the divider needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const SIZES = [
  { name: 'desktop', width: 1200, height: 700, mobile: false },
  { name: 'phone', width: 390, height: 844, mobile: true },
] as const;
type Size = { name: string; width: number; height: number; mobile: boolean };

const ALONE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; background: #000; color: #fff; }
#rows { display: grid; grid-template-rows: var(--top) auto 1fr; height: 600px; }
#cols { display: flex; height: 100%; }
#left { width: var(--left); background: #222; }
#right { flex: 1; background: #333; }
#below { background: #444; }
</style><script src="tycho.js"></script></head><body>
<div id="rows">
  <div id="cols"><div id="left"></div><tycho-divider id="v" property="--left" min="100" max="300" default="200"></tycho-divider><div id="right"></div></div>
  <tycho-divider id="h" orientation="horizontal" property="--top" min="120" max="480" default="300"></tycho-divider>
  <div id="below"></div>
</div>
<script>
window.frames = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); };
window.events = [];
for (const d of document.querySelectorAll('tycho-divider')) for (const type of ['input', 'change']) d.addEventListener(type, (e) => events.push(d.id + ' ' + type + ' ' + e.detail));
window.box = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); };
</script>
</body></html>`;

function viewer(dir: 'row' | 'col' = 'row', attributes = ''): string {
  const corpus = join(root, 'spec/conformance/broucke-mini');
  const scene = JSON.parse(readFileSync(join(corpus, 'scene.tys'), 'utf-8')) as Scene;
  if (!(scene.controls ?? []).some((c) => c.kind === 'playback')) scene.controls = [...(scene.controls ?? []), { kind: 'playback' }];
  scene.initial = {
    ...scene.initial,
    panels: { p1: { panel: 'main', inputs: { frame: 'rotating-pulsating' } }, p2: { panel: 'main', inputs: { frame: 'barycentric-inertial' } } },
    layout: { kind: 'split', dir, ratio: 0.5, a: { kind: 'panel', id: 'p1' }, b: { kind: 'panel', id: 'p2' } },
  };
  const block = (kind: string, bytes: Uint8Array) =>
    `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; height: 100%; background: #000; }
tycho-viewer { display: block; width: 100%; height: 100%; }
</style><script>
window.drawn = false;
addEventListener('tycho-drawn', () => (window.drawn = true));
window.frames = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); };
</script><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark"${attributes}>${block('scene', new TextEncoder().encode(JSON.stringify(scene)))}${block('data', readFileSync(join(corpus, 'data.tyd')))}</tycho-viewer>
</body></html>`;
}

describe.skipIf(chromePath === null)('the divider of the runtime', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-divider-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'alone.html'), ALONE);
    writeFileSync(join(dir, 'viewer.html'), viewer());
    writeFileSync(join(dir, 'viewer-col.html'), viewer('col'));
    writeFileSync(join(dir, 'collapsible-row.html'), viewer('row', ' collapsible minimal'));
    writeFileSync(join(dir, 'collapsible-col.html'), viewer('col', ' collapsible minimal'));
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const call = <T>(expr: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${expr} })()`);

  async function open(name: string, s: Size = SIZES[0]): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: s.mobile, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, `${name}.html`)}` });
    await call(`
      const t0 = Date.now();
      while (!customElements.get('tycho-divider') || window.drawn === false) {
        if (Date.now() - t0 > 20000) throw new Error('the page did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));`);
  }

  async function mouse(from: [number, number], to: [number, number]): Promise<void> {
    const [x0, y0] = from;
    const [x1, y1] = to;
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: y0 });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', buttons: 1, clickCount: 1 });
    for (const k of [1, 2, 3, 4]) {
      await chrome.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: x0 + ((x1 - x0) * k) / 4,
        y: y0 + ((y1 - y0) * k) / 4,
        button: 'left',
        buttons: 1,
      });
      await call('await frames(1);');
    }
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', buttons: 0, clickCount: 1 });
    await call('await frames();');
  }

  async function finger(from: [number, number], to: [number, number]): Promise<void> {
    await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from[0], y: from[1] }] });
    for (const k of [1, 2, 3, 4]) {
      const point = { x: from[0] + ((to[0] - from[0]) * k) / 4, y: from[1] + ((to[1] - from[1]) * k) / 4 };
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] });
      await call('await frames(1);');
    }
    await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await call('await frames();');
  }

  async function key(name: string, code: number): Promise<void> {
    await chrome.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: name, code: name, windowsVirtualKeyCode: code });
    await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code });
    await call('await frames();');
  }

  it('follows a drag of the mouse, writing at most once per frame, clamps to its bounds, and fires change once at the end', async () => {
    await open('alone');
    await mouse([200, 150], [260, 150]);
    expect(await call(`return [box('#left')[2], document.getElementById('v').value];`)).toEqual([260, 260]);
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 600, y: 500 });
    expect(
      await call(
        `const d = document.getElementById('v'); return [document.activeElement === d, d.matches(':focus-visible'), getComputedStyle(d.shadowRoot.querySelector('.line')).opacity];`,
      ),
    ).toEqual([true, false, '0']);
    const seen = await call<string[]>(`return events;`);
    expect(seen.at(-1)).toBe('v change 260');
    expect(seen.filter((e) => e.endsWith('change 260'))).toHaveLength(1);
    expect(seen.filter((e) => e.startsWith('v input')).length).toBeLessThanOrEqual(4);
    await mouse([260, 150], [900, 150]);
    expect(await call(`return box('#left')[2];`)).toBe(300);
    await mouse([300, 450], [300, 500]);
    expect(await call(`return box('#left')[2];`)).toBe(300);
    await mouse([600, 300], [600, 200]);
    expect(await call(`return [box('#cols')[3], box('#below')[1]];`)).toEqual([200, 200]);
  });

  it('catches a finger within 28 px around its edge on a touch screen, and a drag of the finger does not scroll the page', async () => {
    await open('alone', SIZES[1]);
    expect(
      await call(
        `return [...document.querySelectorAll('tycho-divider')].map((d) => { const r = d.shadowRoot.querySelector('.hit').getBoundingClientRect(); return Math.round(Math.min(r.width, r.height)); });`,
      ),
    ).toEqual([28, 28]);
    expect(await call(`return getComputedStyle(document.getElementById('h')).touchAction;`)).toBe('none');
    await finger([190, 300], [190, 400]);
    expect(await call(`return [box('#cols')[3], scrollY];`)).toEqual([400, 0]);
  });

  for (const s of SIZES)
    it(`resizes the two panels of a viewer on a ${s.name} by a drag of the border between them and by the keys, and keeps every other part, the camera, and the clock`, async () => {
      await open('viewer', s);
      await call(`
        window.v = document.querySelector('tycho-viewer');
        localStorage.clear();
        v.shadowRoot.querySelector('[aria-label="Reset scene"]').click();
        await frames();
        v.pause();
        v.seek(1.5);
        await frames();
        window.panel = (id) => v.shadowRoot.querySelector('.panel[data-id=' + id + ']').getBoundingClientRect();
        window.parts = () => [...v.shadowRoot.querySelectorAll('*')]
          .filter((e) => !e.closest('.panels') && e.tagName !== 'CANVAS')
          .map((e) => { const r = e.getBoundingClientRect(); return e.tagName + '.' + e.className + ' ' + [r.left, r.top, r.width, r.height].map(Math.round).join(' '); });
        window.before = parts();`);
      const p1 = await call<{ x: number; width: number; both: number }>(
        `const r = panel('p1'); return { x: Math.round(r.right), width: Math.round(r.width), both: Math.round(r.width + panel('p2').width) };`,
      );
      const y = s.height / 2;
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p1.x / 2, y, deltaX: 0, deltaY: -240 });
      await call('await frames(10);');
      const view = () =>
        call<number[]>(
          `const w = v.panelView('p1'); return w === null ? [] : [(w.x0 + w.x1) / 2, (w.y0 + w.y1) / 2, (w.x1 - w.x0) / w.width].map((n) => Number(n.toPrecision(6)));`,
        );
      const zoomed = await view();
      const divider = await call<{ x: number; role: string; label: string; hit: number }>(`
        const d = v.shadowRoot.querySelector('.gutter tycho-divider');
        const r = d.getBoundingClientRect();
        return { x: Math.round(r.left), role: d.getAttribute('role'), label: d.getAttribute('aria-label'), hit: Math.round(d.shadowRoot.querySelector('.hit').getBoundingClientRect().width) };`);
      expect(divider).toMatchObject({ role: 'separator', label: 'Size of the panels', hit: s.mobile ? 28 : 12 });
      if (s.mobile) await finger([divider.x, y], [divider.x - 60, y]);
      else await mouse([divider.x, y], [divider.x - 60, y]);
      await call('await frames(5);');
      const after = await call<{ p1: number; p2: number; moved: string[]; time: number }>(`
        return { p1: Math.round(panel('p1').width), p2: Math.round(panel('p2').width), moved: parts().filter((p, k) => p !== before[k]), time: v.time };`);
      expect(after.p1).toBe(p1.width - 60);
      expect(after.p1 + after.p2).toBe(p1.both);
      expect(after.moved).toEqual([]);
      expect(after.time).toBeCloseTo(1.5, 6);
      const moved = await view();
      expect(moved.slice(0, 2)).toEqual(zoomed.slice(0, 2));
      expect(moved[2]).toBe(zoomed[2]);
      await call(`v.shadowRoot.querySelector('.gutter tycho-divider').focus();`);
      await key('ArrowRight', 39);
      expect(await call(`return [Math.round(panel('p1').width), v.time];`)).toEqual([p1.width - 44, 1.5]);
      await key('Home', 36);
      expect(await call(`return [Math.round(panel('p1').width), v.time];`)).toEqual([p1.width, 1.5]);
      await mouse([divider.x, y], [0, y]);
      const least = await call<number>(`return Math.round(panel('p1').width);`);
      expect(least).toBeGreaterThanOrEqual(Math.floor(0.1 * p1.both));
    }, 60000);

  for (const [s, dir] of [
    [SIZES[0], 'row'],
    [SIZES[1], 'col'],
  ] as const)
    it(`removes the second panel of a collapsible viewer on a ${s.name} by a drag of its border to the end, and + brings it back at its size`, async () => {
      await open(`collapsible-${dir}`, s);
      await call(`
        window.v = document.querySelector('tycho-viewer');
        localStorage.clear();
        v.shadowRoot.querySelector('[aria-label="Reset scene"]')?.click();
        await frames();
        window.heard = [];
        for (const type of ['tycho-panel-removed', 'tycho-panel-added']) v.addEventListener(type, () => heard.push(type));
        window.panel = (id) => v.shadowRoot.querySelector('.panel[data-id=' + id + ']').getBoundingClientRect();
        window.add = () => v.shadowRoot.querySelector('[aria-label="Add panel"]');
        window.parts = () => [...v.shadowRoot.querySelectorAll('*')]
          .filter((e) => !e.closest('.panels') && e.tagName !== 'CANVAS')
          .map((e) => { const r = e.getBoundingClientRect(); return e.tagName + '.' + e.className + ' ' + [r.left, r.top, r.width, r.height].map(Math.round).join(' '); });
        window.before = parts();`);
      const row = dir === 'row';
      const first = await call<{ p1: number; both: number; at: number; last: number }>(`
        const a = panel('p1'), b = panel('p2'), d = v.shadowRoot.querySelector('.gutter tycho-divider').getBoundingClientRect();
        return ${row} ? { p1: Math.round(a.width), both: Math.round(b.right - a.left), at: Math.round(d.left), last: b.right } : { p1: Math.round(a.height), both: Math.round(b.bottom - a.top), at: Math.round(d.top), last: b.bottom };`);
      expect(await call(`return getComputedStyle(add()).display;`)).toBe('none');
      const end = first.last - 20;
      const from: [number, number] = row ? [first.at, s.height / 2] : [s.width / 2, first.at];
      const to: [number, number] = row ? [end, s.height / 2] : [s.width / 2, end];
      if (s.mobile) await finger(from, to);
      else await mouse(from, to);
      await call('await frames(5);');
      const removed = await call<{ p1: number; p2: string; heard: string[]; ratio: number; gutters: number; add: string; inP1: boolean; moved: string[] }>(`
        const a = panel('p1'), plus = add(), r = plus.getBoundingClientRect();
        return { p1: Math.round(${row} ? a.width : a.height), p2: getComputedStyle(v.shadowRoot.querySelector('.panel[data-id=p2]')).display, heard,
          ratio: v.state.layout.ratio, gutters: v.shadowRoot.querySelectorAll('.gutter').length, add: getComputedStyle(plus).display,
          inP1: plus.closest('.panel').dataset.id === 'p1' && r.right <= a.right && r.top >= a.top && r.top < a.top + 60, moved: parts().filter((p, k) => p !== before[k]) };`);
      expect(removed).toMatchObject({ p1: first.both, p2: 'none', heard: ['tycho-panel-removed'], ratio: 1, gutters: 0, inP1: true, moved: [] });
      expect(removed.add).not.toBe('none');
      await call(`add().click(); await frames(5);`);
      const back = await call<{ p1: number; heard: string[]; add: string; gutters: number; moved: string[] }>(`
        const a = panel('p1');
        return { p1: Math.round(${row} ? a.width : a.height), heard, add: getComputedStyle(add()).display, gutters: v.shadowRoot.querySelectorAll('.gutter').length,
          moved: parts().filter((p, k) => p !== before[k]) };`);
      expect(back).toEqual({ p1: first.p1, heard: ['tycho-panel-removed', 'tycho-panel-added'], add: 'none', gutters: 1, moved: [] });
    }, 60000);
});
