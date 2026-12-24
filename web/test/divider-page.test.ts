import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { PALETTES } from '../src/runtime/colors';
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
    writeFileSync(join(dir, 'viewer-kiosk.html'), viewer('row', ' kiosk'));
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

  it('starts at its default, is a separator with its value and its bounds, and writes the property on its parent', async () => {
    await open('alone');
    expect(
      await call(`return ['v', 'h'].map((id) => {
        const d = document.getElementById(id);
        return [d.getAttribute('role'), d.getAttribute('aria-orientation'), d.getAttribute('aria-valuenow'), d.getAttribute('aria-valuemin'), d.getAttribute('aria-valuemax'),
          d.tabIndex, d.parentElement.style.getPropertyValue(d.getAttribute('property'))];
      });`),
    ).toEqual([
      ['separator', 'vertical', '200', '100', '300', 0, '200px'],
      ['separator', 'horizontal', '300', '120', '480', 0, '300px'],
    ]);
    expect(await call(`return [box('#left')[2], box('#cols')[3], box('#v')[2], box('#h')[3]];`)).toEqual([200, 300, 0, 0]);
  });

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

  it('moves by 16 px with the arrow keys of its orientation, goes back to its default with Home and a double click, and keeps the keys from the page', async () => {
    await open('alone');
    await call(`window.heard = []; document.addEventListener('keydown', (e) => heard.push(e.key)); document.getElementById('v').focus();`);
    await key('ArrowRight', 39);
    await key('ArrowRight', 39);
    await key('ArrowUp', 38);
    expect(await call(`return box('#left')[2];`)).toBe(232);
    await key('ArrowLeft', 37);
    expect(await call(`return box('#left')[2];`)).toBe(216);
    await key('Home', 36);
    expect(await call(`return box('#left')[2];`)).toBe(200);
    expect(await call(`return heard;`)).toEqual(['ArrowUp']);
    await call(`document.getElementById('h').focus();`);
    await key('ArrowDown', 40);
    expect(await call(`return box('#cols')[3];`)).toBe(316);
    await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 600, y: 316, button: 'left', buttons: 1, clickCount: 2 });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 600, y: 316, button: 'left', buttons: 0, clickCount: 2 });
    await call('await frames();');
    expect(await call(`return box('#cols')[3];`)).toBe(300);
  });

  it('measures the part after it with side="after", and clamps its value again when the page lowers its max', async () => {
    await open('alone');
    await call(`const d = document.getElementById('v'); d.setAttribute('side', 'after'); d.focus();`);
    await key('ArrowLeft', 37);
    expect(await call(`return box('#left')[2];`)).toBe(216);
    await call(`document.getElementById('v').max = 150; await frames();`);
    expect(await call(`const d = document.getElementById('v'); return [box('#left')[2], d.value, d.getAttribute('aria-valuemax')];`)).toEqual([
      150,
      150,
      '150',
    ]);
  });

  it('keeps the chosen length while a bound cuts what is displayed, and displays it again with every part in its place when the bound allows it', async () => {
    await open('alone');
    const cut = (max: number) =>
      call<number[]>(`document.getElementById('v').max = ${max}; await frames(); return [box('#left')[2], document.getElementById('v').value];`);
    const places = () => call<string>(`return ['#left', '#right', '#below'].map(box).join();`);
    await mouse([200, 150], [280, 150]);
    const chosen = await places();
    expect(await cut(150)).toEqual([150, 150]);
    await key('ArrowRight', 39);
    await mouse([150, 150], [150, 150]);
    expect(await cut(300)).toEqual([280, 280]);
    expect(await places()).toBe(chosen);
    await cut(150);
    await mouse([150, 150], [130, 150]);
    expect(await cut(300)).toEqual([130, 130]);
    await cut(150);
    await key('Home', 36);
    expect(await cut(300)).toEqual([200, 200]);
  });

  it('leaves the length to the page with default="auto" until it is moved, measures the part beside it, and gives the length back with Home, a double click, and a cancel', async () => {
    await open('alone');
    await call(`
      const d = document.getElementById('h');
      const style = document.createElement('style');
      style.textContent = '#rows { grid-template-rows: var(--top, 250px) auto 1fr }';
      document.head.append(style);
      d.remove();
      d.setAttribute('default', 'auto');
      document.getElementById('rows').style.removeProperty('--top');
      window.made = d.cloneNode();
      for (const type of ['input', 'change']) made.addEventListener(type, (e) => events.push(type + ' ' + e.detail));
      document.getElementById('below').before(made);
      document.addEventListener('pointerdown', (e) => (window.pointer = e.pointerId), true);
      window.seen = () => [made.value, made.getAttribute('aria-valuenow'), document.getElementById('rows').style.getPropertyValue('--top'), box('#cols')[3]];
      await frames();`);
    const seen = () => call<unknown[]>(`return seen();`);
    const free = [250, '250', '', 250];
    expect(await seen()).toEqual(free);
    await mouse([600, 250], [600, 250]);
    expect(await seen()).toEqual(free);
    await mouse([600, 250], [600, 290]);
    expect(await seen()).toEqual([290, '290', '290px', 290]);
    await key('Home', 36);
    expect(await seen()).toEqual(free);
    await key('ArrowDown', 40);
    expect(await seen()).toEqual([266, '266', '266px', 266]);
    await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 600, y: 266, button: 'left', buttons: 1, clickCount: 2 });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 600, y: 266, button: 'left', buttons: 0, clickCount: 2 });
    await call('await frames();');
    expect(await seen()).toEqual(free);
    expect(await call(`return events;`)).toEqual(expect.arrayContaining(['input 290', 'change 290', 'input 250', 'change 250', 'change 266']));
    await press([600, 250], [600, 330]);
    expect(await call(`return made.value;`)).toBe(330);
    await call(`made.shadowRoot.querySelector('.hit').dispatchEvent(new PointerEvent('pointercancel', { pointerId: pointer })); await frames();`);
    expect(await seen()).toEqual(free);
    await release([600, 330]);
  });

  it('displays a handle of 36 by 4 px at its middle with grip, without a change of the parts', async () => {
    await open('alone');
    const seen = await call<unknown[]>(`
      const d = document.getElementById('h');
      const parts = () => ['#left', '#right', '#below'].map(box).join();
      const before = parts();
      d.toggleAttribute('grip', true);
      const s = getComputedStyle(d.shadowRoot.querySelector('.hit'), '::before');
      return [s.width, s.height, parts() === before];`);
    expect(seen).toEqual(['36px', '4px', true]);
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

  it('displays its line in the highlight, the foreground of the scheme of the page, while it is dragged or focused', async () => {
    await open('alone');
    const line = (scheme: string) =>
      call<[string, string]>(`
        document.documentElement.style.colorScheme = '${scheme}';
        const d = document.getElementById('v');
        d.toggleAttribute('dragged', true);
        const s = getComputedStyle(d.shadowRoot.querySelector('.line'));
        const out = [s.backgroundColor, s.opacity];
        d.removeAttribute('dragged');
        return out;`);
    const rgb = (hex: string) => `rgb(${[1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16)).join(', ')})`;
    expect(await line('dark')).toEqual([rgb(PALETTES.dark.foreground), '1']);
    expect(await line('light')).toEqual([rgb(PALETTES.light.foreground), '1']);
  });

  it('keeps its line hidden while it is dragged when the page sets --tycho-divider-active to 0, as the landing page of tycho.observer does', async () => {
    await open('alone');
    const opacity = await call<string>(`
      const d = document.getElementById('v');
      d.style.setProperty('--tycho-divider-active', '0');
      d.toggleAttribute('dragged', true);
      const out = getComputedStyle(d.shadowRoot.querySelector('.line')).opacity;
      d.removeAttribute('dragged');
      d.style.removeProperty('--tycho-divider-active');
      return out;`);
    expect(opacity).toBe('0');
  });

  for (const s of SIZES)
    it(`displays the border between the panels of a viewer on a ${s.name} as a 1 px line in the color of lines, and its highlight only on hover and focus`, async () => {
      await open('viewer', s);
      for (const theme of ['dark', 'light']) {
        const look = await call<{ width: number; band: string; line: string; hit: number; centered: boolean; grip: string }>(`
          const v = document.querySelector('tycho-viewer');
          v.setAttribute('theme', '${theme}');
          await frames();
          const band = v.shadowRoot.querySelector('.gutter');
          const d = band.querySelector('tycho-divider');
          const probe = document.createElement('i');
          probe.style.color = getComputedStyle(band).getPropertyValue('--line');
          band.append(probe);
          const line = getComputedStyle(probe).color;
          probe.remove();
          const b = band.getBoundingClientRect();
          const h = d.shadowRoot.querySelector('.hit').getBoundingClientRect();
          return { width: b.width, band: getComputedStyle(band).backgroundColor, line, hit: Math.round(h.width),
            centered: Math.abs(h.left + h.width / 2 - (b.left + b.width / 2)) <= 0.5, grip: getComputedStyle(d.shadowRoot.querySelector('.line')).opacity };`);
        expect(look).toMatchObject({ width: 1, band: look.line, centered: true, grip: '0' });
        expect(look.hit).toBeGreaterThanOrEqual(s.mobile ? 24 : 12);
      }
      const grip = () =>
        call<string>(
          `return getComputedStyle(document.querySelector('tycho-viewer').shadowRoot.querySelector('.gutter tycho-divider').shadowRoot.querySelector('.line')).opacity;`,
        );
      expect(
        await call(`const d = document.querySelector('tycho-viewer').shadowRoot.querySelector('.gutter tycho-divider');
          const rules = (list) => [...list].flatMap((r) => (r.cssRules ? [r, ...rules(r.cssRules)] : [r]));
          return [...d.shadowRoot.querySelectorAll('style')].flatMap((s) => rules(s.sheet.cssRules))
            .filter((r) => r.selectorText?.includes(':hover')).map((r) => [r.parentRule?.conditionText ?? null, r.selectorText, r.style.opacity]);`),
      ).toEqual([['(hover: hover)', '.hit:hover .line', 'var(--tycho-divider-active, 1)']]);
      if (!s.mobile && (await call<boolean>(`return matchMedia('(hover: hover)').matches;`))) {
        const x = await call<number>(
          `const r = document.querySelector('tycho-viewer').shadowRoot.querySelector('.gutter').getBoundingClientRect(); return r.left + r.width / 2;`,
        );
        await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + 4, y: s.height / 2 });
        await call('await frames();');
        expect(await grip()).toBe('1');
        await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: 10 });
        await call('await frames();');
        expect(await grip()).toBe('0');
      }
      await call(`document.querySelector('tycho-viewer').shadowRoot.querySelector('.gutter tycho-divider').focus({ focusVisible: true }); await frames();`);
      expect(await grip()).toBe('1');
    }, 60000);

  for (const s of [...SIZES, { name: 'phone turned sideways', width: 844, height: 390, mobile: true }])
    for (const page of ['viewer', 'viewer-col'])
      it(`displays the handle of the other dividers at the middle of the border of ${page} on a ${s.name}, off the labels, colorbars, and tools, with every part in its place`, async () => {
        await open(page, s);
        const seen = await call<{ grip: string; middle: number; covered: string[]; moved: string[]; parts: number }>(`
          const root = document.querySelector('tycho-viewer').shadowRoot;
          const d = root.querySelector('.gutter tycho-divider');
          const hit = d.shadowRoot.querySelector('.hit');
          const row = d.getAttribute('orientation') === 'vertical';
          const { width, height } = getComputedStyle(hit, '::before');
          const grip = width + ' ' + height;
          const h = hit.getBoundingClientRect();
          const [w, t] = row ? [4, 36] : [36, 4];
          const g = { left: h.left + (h.width - w) / 2, top: h.top + (h.height - t) / 2 };
          const b = d.parentElement.getBoundingClientRect();
          const parts = [...root.querySelectorAll('.labels > span, .cbar, .cbar *, .preadout, tycho-tool-strip, .pheader button, .pheader select, .pheader .handle')]
            .filter((e) => e.getClientRects().length > 0);
          const covered = parts.filter((e) => {
            const r = e.getBoundingClientRect();
            return r.width > 0 && r.left < g.left + w && r.right > g.left && r.top < g.top + t && r.bottom > g.top;
          }).map((e) => e.tagName + '.' + e.className + ' ' + e.textContent);
          const places = () => [...root.querySelectorAll('*')].map((e) => { const r = e.getBoundingClientRect(); return e.tagName + ' ' + [r.left, r.top, r.width, r.height].join(' '); });
          const withGrip = places();
          d.removeAttribute('grip');
          await frames();
          const without = places();
          return { grip, middle: Math.abs(row ? g.top + 18 - b.top - b.height / 2 : g.left + 18 - b.left - b.width / 2),
            covered, moved: withGrip.filter((p, k) => p !== without[k]), parts: parts.length };`);
        expect(seen.grip).toBe(page === 'viewer' ? '4px 36px' : '36px 4px');
        expect(seen.middle).toBeLessThanOrEqual(0.5);
        expect(seen.parts).toBeGreaterThan(5);
        expect(seen.covered).toEqual([]);
        expect(seen.moved).toEqual([]);
      }, 60000);

  it('displays a handle between the panels of a kiosk viewer, where the divider can be moved as well', async () => {
    await open('viewer-kiosk');
    expect(await call(`return document.querySelector('tycho-viewer').shadowRoot.querySelector('.gutter tycho-divider').hasAttribute('grip');`)).toBe(true);
  });

  it('prints the panels of a viewer without the handle between them', async () => {
    await open('viewer-kiosk');
    const handle = () =>
      call<string>(`
        const divider = document.querySelector('tycho-viewer').shadowRoot.querySelector('.gutter tycho-divider');
        return getComputedStyle(divider.shadowRoot.querySelector('.hit'), '::before').display;`);
    expect(await handle()).toBe('block');
    await chrome.send('Emulation.setEmulatedMedia', { media: 'print' });
    const printed = await handle();
    await chrome.send('Emulation.setEmulatedMedia', { media: '' });
    expect(printed).toBe('none');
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

  it('keeps the part after it when a drag of a finger near the end is cancelled rather than released', async () => {
    await open('alone', SIZES[1]);
    await call(`const d = document.getElementById('v'); d.setAttribute('collapsible', 'end'); d.extent = 330;
      document.addEventListener('tycho-panel-removed', () => events.push('removed'));`);
    await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 150 }] });
    for (const x of [240, 280, 300]) {
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: 150 }] });
      await call('await frames(1);');
    }
    await chrome.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await call('await frames();');
    expect(await call(`const d = document.getElementById('v'); return [d.removed, getComputedStyle(d).display, events.includes('removed')];`)).toEqual([
      false,
      'block',
      false,
    ]);
  });

  it('removes the part after it with collapsible="end" on a release within 48 px of the end, and shows it again at the length before the drag', async () => {
    await open('alone');
    await call(`const d = document.getElementById('v'); d.setAttribute('collapsible', 'end'); d.extent = 330;
      for (const type of ['tycho-panel-removed', 'tycho-panel-added']) document.addEventListener(type, (e) => events.push(type + ' ' + e.detail));`);
    await mouse([200, 150], [250, 150]);
    expect(await call(`return [document.getElementById('v').removed, box('#left')[2]];`)).toEqual([false, 250]);
    await mouse([250, 150], [300, 150]);
    expect(
      await call(`const d = document.getElementById('v'); return [d.removed, d.value, box('#left')[2], getComputedStyle(d).display, events.at(-1)];`),
    ).toEqual([true, 250, 250, 'none', 'tycho-panel-removed 250']);
    await call(`document.getElementById('v').removed = false;`);
    expect(await call(`const d = document.getElementById('v'); return [d.removed, d.value, getComputedStyle(d).display, events.at(-1)];`)).toEqual([
      false,
      250,
      'block',
      'tycho-panel-added 250',
    ]);
  });

  async function press(from: [number, number], to: [number, number]): Promise<void> {
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from[0], y: from[1] });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from[0], y: from[1], button: 'left', buttons: 1, clickCount: 1 });
    for (const k of [1, 2, 3, 4]) {
      const [x, y] = [from[0] + ((to[0] - from[0]) * k) / 4, from[1] + ((to[1] - from[1]) * k) / 4];
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
      await call('await frames(1);');
    }
    await call('await frames();');
  }

  async function release(at: [number, number]): Promise<void> {
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at[0], y: at[1], button: 'left', buttons: 0, clickCount: 1 });
    await call('await frames();');
  }

  it('shrinks the part after it below min during a drag with collapsible="end", removes it below half of min, and snaps it back to min above', async () => {
    await open('alone');
    await call(`const d = document.getElementById('v'); d.setAttribute('collapsible', 'end'); d.setAttribute('side', 'after');
      Object.assign(d, { min: 200, max: 600, default: 400 }); d.value = 400; await frames();
      for (const type of ['tycho-panel-removed', 'tycho-panel-added']) document.addEventListener(type, (e) => events.push(type + ' ' + e.detail));`);
    await press([400, 150], [650, 150]);
    expect(await call(`const d = document.getElementById('v'); return [d.value, box('#left')[2]];`)).toEqual([150, 150]);
    await release([650, 150]);
    expect(await call(`const d = document.getElementById('v'); return [d.removed, d.value, events.at(-1)];`)).toEqual([false, 200, 'v change 200']);
    await call(`document.getElementById('v').value = 400; await frames();`);
    await press([400, 150], [750, 150]);
    expect(await call(`return document.getElementById('v').value;`)).toBe(50);
    await release([750, 150]);
    expect(
      await call(`const d = document.getElementById('v'); return [d.removed, d.value, box('#left')[2], getComputedStyle(d).display, events.at(-1)];`),
    ).toEqual([true, 400, 400, 'none', 'tycho-panel-removed 400']);
  });

  it('ends a drag of a collapsible divider on a lost capture like a release, and puts the length back on a cancel', async () => {
    await open('alone');
    await call(`const d = document.getElementById('v'); d.setAttribute('collapsible', 'end'); d.setAttribute('side', 'after');
      Object.assign(d, { min: 200, max: 600, default: 400 }); d.value = 400;
      document.addEventListener('pointerdown', (e) => (window.pointer = e.pointerId), true); await frames();`);
    await press([400, 150], [750, 150]);
    await call(`document.getElementById('v').shadowRoot.querySelector('.hit').releasePointerCapture(pointer); await frames();`);
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 760, y: 150, button: 'left', buttons: 1 });
    await call('await frames();');
    expect(await call(`const d = document.getElementById('v'); return [d.removed, d.value];`)).toEqual([true, 400]);
    await release([750, 150]);
    await call(`const d = document.getElementById('v'); d.removed = false; d.value = 400; await frames();`);
    await press([400, 150], [650, 150]);
    await call(
      `document.getElementById('v').shadowRoot.querySelector('.hit').dispatchEvent(new PointerEvent('pointercancel', { pointerId: pointer })); await frames();`,
    );
    expect(await call(`const d = document.getElementById('v'); return [d.removed, d.value, box('#left')[2]];`)).toEqual([false, 400, 400]);
    await release([650, 150]);
  });

  it('shrinks the second panel of a collapsible viewer below its least share while its border is dragged', async () => {
    await open('collapsible-row');
    await call(`window.v = document.querySelector('tycho-viewer'); localStorage.clear();
      v.shadowRoot.querySelector('[aria-label="Reset scene"]')?.click(); await frames();`);
    const at = await call<{ x: number; end: number }>(`const d = v.shadowRoot.querySelector('.gutter tycho-divider').getBoundingClientRect(),
      b = v.shadowRoot.querySelector('.panel[data-id=p2]').getBoundingClientRect(); return { x: Math.round(d.left), end: Math.round(b.right) };`);
    await press([at.x, 350], [at.end - 90, 350]);
    const share = await call<number>(`return v.state.layout.ratio;`);
    await release([at.end - 90, 350]);
    expect(share).toBeGreaterThan(0.91);
    expect(await call(`return v.state.layout.ratio;`)).toBeCloseTo(0.9, 2);
  });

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
