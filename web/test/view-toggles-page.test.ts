import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Container } from '../src/container';
import { DOUBLE_PRESS_MS } from '../src/runtime/element';
import { FLIGHT_MS } from '../src/runtime/renderer';
import type { Scene } from '../src/scene';
import { validate } from '../src/validate';
import { AUDIT } from './audit';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the view toggles test needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const HEX: Record<string, string> = { sun: '#fac83c', planet: '#3c78dc', moon: '#c85050', moon2: '#50c878' };
const COLORS: Record<string, string> = { sun: 'rgb(250, 200, 60)', planet: 'rgb(60, 120, 220)', moon: 'rgb(200, 80, 80)', moon2: 'rgb(80, 200, 120)' };
const NAMES: Record<string, string> = { full: 'Home', planet: 'Planet', moon: 'Moon', moon2: 'Moon two' };
const BODY: Record<string, string> = { full: 'sun', planet: 'planet', moon: 'moon', moon2: 'moon2' };

async function viewToggles(corpus = 'view-toggles'): Promise<{ scene: Scene; data: Uint8Array }> {
  const dir = join(root, `spec/conformance/${corpus}`);
  const scene = JSON.parse(readFileSync(join(dir, 'scene.tys'), 'utf-8')) as Scene;
  const data = new Uint8Array(readFileSync(join(dir, 'data.tyd')));
  scene.title = 'View toggles';
  scene.clock = { ...scene.clock, frame_count: 100000, seconds: 100 };
  for (const [id, label] of Object.entries(NAMES)) scene.panels[id] = { ...scene.panels[id]!, label };
  for (const [id, color] of Object.entries(HEX)) scene.bodies![id] = { ...scene.bodies![id]!, color };
  validate(scene, await Container.parse(data));
  return { scene, data };
}

function page(scene: Scene, data: Uint8Array): string {
  const block = (kind: string, bytes: Uint8Array) =>
    `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; height: 100%; background: #000; color: #ddd; font-family: "Helvetica Neue", Arial, sans-serif; }
tycho-viewer { display: block; width: 100%; height: 100%; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark">${block('scene', new TextEncoder().encode(JSON.stringify(scene)))}${block('data', data)}</tycho-viewer>
</body></html>`;
}

const SIZES = [
  { size: 'desktop', width: 1280, height: 720, mobile: false },
  { size: 'phone', width: 390, height: 844, mobile: true },
  { size: 'small phone', width: 320, height: 640, mobile: true },
] as const;

const frames = `for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));`;

const LOGS = `window.logs = [];
for (const k of ['error', 'warn']) {
  const write = console[k];
  console[k] = (...a) => (window.logs.push(k + ': ' + a.join(' ')), write.apply(console, a));
}`;

const HELPERS = `
window.audit = ${AUDIT};
const visible = (b) => b.getClientRects().length > 0 && getComputedStyle(b).visibility === 'visible';
window.buttons = () => [...v.shadowRoot.querySelectorAll('.views button')].filter(visible);
window.button = (name) => buttons().find((b) => b.getAttribute('aria-label') === name);
window.drawn = (body) => {
  const p = [...v.renderer.panels.values()][0];
  return [...p.draws.values()].some((d) => d.layer?.body === body && d.group.visible);
};
window.marks = () => Object.fromEntries(buttons().map((b) => {
  const after = getComputedStyle(b, '::after'), before = getComputedStyle(b, '::before');
  return [b.getAttribute('aria-label'), {
    ring: after.content !== 'none' && after.boxShadow !== 'none' ? after.boxShadow : null,
    image: getComputedStyle(b.querySelector('img')).opacity,
    view: before.content !== 'none' && before.borderTopStyle !== 'none' ? before.borderTopStyle + ' ' + before.borderTopColor : null,
    pressed: b.getAttribute('aria-pressed'),
    current: b.getAttribute('aria-current'),
    description: b.getAttribute('aria-description'),
    box: (({ left, top, width, height }) => [left, top, width, height].join())(b.getBoundingClientRect()),
  }];
}));
window.toggles = () => Object.fromEntries(Object.keys(v.scene.inputs).map((k) => [k, v.state.inputs?.[k] ?? v.scene.inputs[k].default]));
window.shown = () => v.state.panels[Object.keys(v.state.panels)[0]].panel;
`;

interface Marks {
  ring: string | null;
  image: string;
  view: string | null;
  pressed: string | null;
  current: string | null;
  description: string | null;
  box: string;
}

const pause = () => new Promise((r) => setTimeout(r, DOUBLE_PRESS_MS + 100));

describe.skipIf(chromePath === null)('the toggles of the views of a views control', () => {
  let chrome: Chrome;
  let dir: string;
  let opened = 0;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-view-toggles-'));
    await build({
      entryPoints: [join(root, 'web/src/index.ts')],
      bundle: true,
      format: 'iife',
      globalName: 'tycho',
      outfile: join(dir, 'tycho.js'),
      logLevel: 'error',
    });
    const { scene, data } = await viewToggles();
    writeFileSync(join(dir, 'toggles.html'), page(scene, data));
    const values = await viewToggles('view-values');
    writeFileSync(join(dir, 'values.html'), page(values.scene, values.data));
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: LOGS });
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: `if (!location.search.endsWith('k')) localStorage.clear();` });
  }, 60000);

  afterEach(async () => {
    expect(await chrome.evaluate<string[]>('window.logs')).toEqual([]);
  });

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  async function open(s: (typeof SIZES)[number], reduce = true, keep = false, file = 'toggles.html'): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: s.mobile, maxTouchPoints: 5 });
    await chrome.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }] });
    const search = `?${++opened}${keep ? 'k' : ''}`;
    await chrome.send('Page.navigate', { url: `file://${join(dir, file)}${search}` });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      while (location.search !== '${search}' || !document.querySelector('tycho-viewer')?.state) {
        if (Date.now() - t0 > 30000) throw new Error('the viewer did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      window.v = document.querySelector('tycho-viewer');
      v.pause();
      v.store.setFrame(0);
      await document.fonts.ready;
      ${HELPERS}
      ${frames}
    })()`);
  }

  const center = (name: string) =>
    chrome.evaluate<{ x: number; y: number }>(
      `(() => { const r = button(${JSON.stringify(name)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
    );

  const key = async (key: 'Enter' | ' ') => {
    for (const type of ['keyDown', 'keyUp'])
      await chrome.send('Input.dispatchKeyEvent', {
        type,
        key,
        code: key === ' ' ? 'Space' : 'Enter',
        windowsVirtualKeyCode: key === ' ' ? 32 : 13,
        text: type === 'keyDown' ? (key === ' ' ? ' ' : '\r') : undefined,
      });
  };

  async function press(how: 'click' | 'tap', name: string, times: 1 | 2): Promise<void> {
    const at = await center(name);
    for (let n = 1; n <= times; n++) {
      if (how === 'click')
        for (const type of ['mousePressed', 'mouseReleased']) await chrome.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: n });
      else {
        await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
        await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      }
    }
    await chrome.evaluate(`(async () => { ${frames} })()`);
  }

  for (const how of ['click', 'tap'] as const)
    it(`flips the toggle with one ${how} and shows the view with two, with the toggle as it was`, async () => {
      await open(how === 'click' ? SIZES[0] : SIZES[1]);
      expect(await chrome.evaluate('drawn("planet")')).toBe(true);
      await press(how, 'Planet', 1);
      expect(await chrome.evaluate('[shown(), toggles().show_planet, drawn("planet")]')).toEqual(['full', false, false]);
      await pause();
      await press(how, 'Planet', 1);
      expect(await chrome.evaluate('[shown(), toggles().show_planet, drawn("planet")]')).toEqual(['full', true, true]);
      await pause();
      await press(how, 'Planet', 2);
      expect(await chrome.evaluate('[shown(), toggles().show_planet]')).toEqual(['planet', true]);
      await pause();
      await press(how, 'Moon', 1);
      expect(await chrome.evaluate('[shown(), toggles().show_moon, drawn("moon")]')).toEqual(['planet', false, false]);
      await pause();
      await press(how, 'Moon', 2);
      expect(await chrome.evaluate('[shown(), toggles().show_moon]')).toEqual(['moon', false]);
      await pause();
      await press(how, 'Moon', 2);
      expect(await chrome.evaluate('[shown(), toggles().show_moon]')).toEqual(['moon', false]);
      expect(await chrome.evaluate('visualViewport.scale')).toBe(1);
    });

  it('flips the toggle with Space and shows the view with Enter', async () => {
    await open(SIZES[0]);
    await chrome.evaluate(`button('Planet').focus()`);
    await key(' ');
    expect(await chrome.evaluate('[shown(), toggles().show_planet]')).toEqual(['full', false]);
    await key(' ');
    expect(await chrome.evaluate('[shown(), toggles().show_planet]')).toEqual(['full', true]);
    await key('Enter');
    await chrome.evaluate(`(async () => { ${frames} })()`);
    expect(await chrome.evaluate('[shown(), toggles().show_planet]')).toEqual(['planet', true]);
    await chrome.evaluate(`button('Moon two').focus()`);
    await key('Enter');
    await chrome.evaluate(`(async () => { ${frames} })()`);
    expect(await chrome.evaluate('[shown(), toggles().show_moon2]')).toEqual(['moon2', true]);
  });

  it('marks a shown body with a ring of its color, a hidden body with a dimmed image, and the shown view with a ring of its own, for a screen reader too', async () => {
    await open(SIZES[0]);
    await chrome.evaluate(`(async () => { button('Planet').click(); button('Planet').click(); ${frames} })()`);
    await chrome.evaluate(`(async () => { await new Promise((r) => setTimeout(r, ${DOUBLE_PRESS_MS + 100})); button('Planet').click(); ${frames} })()`);
    await chrome.evaluate(
      `(async () => { await new Promise((r) => setTimeout(r, ${DOUBLE_PRESS_MS + 100})); button('Moon').click(); button('Moon').click(); ${frames} })()`,
    );
    const m = await chrome.evaluate<Record<string, Marks>>('marks()');
    expect(await chrome.evaluate('[shown(), toggles().show_planet, toggles().show_moon]')).toEqual(['moon', false, true]);
    expect(m.Home!.ring).toContain(COLORS.sun);
    expect(m.Home!.image).toBe('1');
    expect(m.Planet!.ring).toBe(null);
    expect(Number(m.Planet!.image)).toBeLessThan(0.6);
    expect(m.Moon!.ring).toContain(COLORS.moon);
    expect(m['Moon two']!.ring).toContain(COLORS.moon2);
    expect(m.Moon!.view).toMatch(/^solid /);
    expect(m.Planet!.view).toMatch(/^dashed /);
    expect([m.Home!.view, m['Moon two']!.view]).toEqual([null, null]);
    expect(Object.fromEntries(Object.entries(m).map(([k, x]) => [k, [x.pressed, x.current]]))).toEqual({
      Home: ['true', null],
      Planet: ['false', null],
      Moon: ['true', 'true'],
      'Moon two': ['true', null],
    });
    for (const x of Object.values(m)) expect(x.description).toContain('Enter');
    expect(m.Planet!.description).toContain('Moon');
    expect(await chrome.evaluate(`v.shadowRoot.querySelector('.views').getAttribute('aria-label')`)).toBe('View');
  });

  it('draws the rings of a button 1 px wide', async () => {
    await open(SIZES[0]);
    await chrome.evaluate(`(async () => { button('Planet').click(); button('Planet').click(); ${frames} })()`);
    const m = await chrome.evaluate<Record<string, Marks>>('marks()');
    expect(m.Planet!.ring).toMatch(/ 1px inset$|^inset .* 1px$/);
    expect(m.Planet!.view).toMatch(/^solid /);
    expect(await chrome.evaluate(`getComputedStyle(button('Planet'), '::before').borderTopWidth`)).toBe('1px');
  });

  it('marks as on and does not flip with one press a button whose toggle no layer of the shown panel reads, and shows its view with two', async () => {
    await open(SIZES[0]);
    await press('click', 'Planet', 2);
    await pause();
    await press('click', 'Moon two', 1);
    await pause();
    expect(await chrome.evaluate('[shown(), toggles().show_moon2, marks()["Moon two"].pressed]')).toEqual(['planet', false, 'false']);
    await press('click', 'Moon', 2);
    await pause();
    expect(await chrome.evaluate('[shown(), toggles().show_moon2, marks()["Moon two"].pressed]')).toEqual(['moon', false, 'true']);
    const before = await chrome.evaluate<Marks>('marks()["Moon two"]');
    await press('click', 'Moon two', 1);
    await pause();
    expect(await chrome.evaluate('[shown(), toggles().show_moon2]')).toEqual(['moon', false]);
    expect(await chrome.evaluate<Marks>('marks()["Moon two"]')).toEqual(before);
    await chrome.evaluate(`button('Moon two').focus()`);
    await key(' ');
    expect(await chrome.evaluate('[shown(), toggles().show_moon2, marks()["Moon two"].pressed]')).toEqual(['moon', false, 'true']);
    await press('click', 'Moon two', 2);
    expect(await chrome.evaluate('shown()')).toBe('moon2');
  });

  it('keeps the values of the toggles per view, from the off of each view, when a view names off', async () => {
    await open(SIZES[0], true, false, 'values.html');
    const state = 'Object.entries(toggles()).filter(([k, x]) => !x).map(([k]) => k).sort().join()';
    expect(await chrome.evaluate(state)).toBe('');
    await press('click', 'Planet', 1);
    await pause();
    expect(await chrome.evaluate(state)).toBe('show_planet');
    await press('click', 'Planet', 2);
    await pause();
    expect(await chrome.evaluate(`[shown(), ${state}, drawn('sun'), drawn('moon2')]`)).toEqual(['planet', 'show_moon2,show_sun', false, false]);
    expect(await chrome.evaluate('[marks().Home.pressed, marks()["Moon two"].pressed, marks().Moon.pressed]')).toEqual(['false', 'false', 'true']);
    await press('click', 'Moon', 1);
    await pause();
    await press('click', 'Home', 2);
    await pause();
    expect(await chrome.evaluate(`[shown(), ${state}]`)).toEqual(['full', 'show_planet']);
    await press('click', 'Planet', 2);
    await pause();
    expect(await chrome.evaluate(`[shown(), ${state}]`)).toEqual(['planet', 'show_moon,show_moon2,show_sun']);
    await press('click', 'Moon two', 2);
    await pause();
    expect(await chrome.evaluate(`[shown(), ${state}]`)).toEqual(['moon2', '']);
  });

  it('does not print the label of the control, and the row keeps its height of one button', async () => {
    await open(SIZES[0]);
    const got = await chrome.evaluate<{ text: string; height: number }>(
      `(() => { const f = v.shadowRoot.querySelector('.views').closest('.field'); return { text: f.textContent, height: f.getBoundingClientRect().height }; })()`,
    );
    expect(got).toEqual({ text: '', height: 32 });
  });

  for (const s of SIZES)
    it(`does not move the other parts or resize the buttons over a press, a double press, and a flight, at the size of a ${s.size}`, async () => {
      await open(s, false);
      const found: string[] = [];
      const step = async (what: string, code: string, wait: number) => {
        const moved = await chrome.evaluate<{ element: string; dx: number; dy: number; dw: number; dh: number }[]>(`(async () => {
          audit.snap();
          ${code}
          ${frames}
          await new Promise((r) => setTimeout(r, ${wait}));
          ${frames}
          return audit.diff();
        })()`);
        for (const o of moved) found.push(`${what}: ${o.element} moved by (${o.dx}, ${o.dy}) and resized by (${o.dw}, ${o.dh})`);
      };
      const boxes = await chrome.evaluate<Record<string, Marks>>('marks()');
      await step('press', `button('Planet').click()`, DOUBLE_PRESS_MS + 100);
      await step('press back', `button('Planet').click()`, DOUBLE_PRESS_MS + 100);
      await step('double press and flight', `button('Planet').click(); button('Planet').click()`, FLIGHT_MS + 300);
      await step('press of an inner view', `button('Moon').click()`, DOUBLE_PRESS_MS + 100);
      await step('double press and flight to an inner view', `button('Moon two').click(); button('Moon two').click()`, 2 * FLIGHT_MS + 600);
      expect(await chrome.evaluate('shown()')).toBe('moon2');
      expect(found).toEqual([]);
      const after = await chrome.evaluate<Record<string, Marks>>('marks()');
      for (const name of ['Home', 'Planet']) expect(after[name]!.box).toBe(boxes[name]!.box);
      expect(await chrome.evaluate('innerWidth >= document.documentElement.scrollWidth')).toBe(true);
    }, 60000);

  it('stores the toggles of the views with the state of the page and restores them after a reload', async () => {
    await open(SIZES[0]);
    await chrome.evaluate(
      `(async () => { button('Planet').click(); await new Promise((r) => setTimeout(r, ${DOUBLE_PRESS_MS + 100})); button('Home').click(); ${frames} })()`,
    );
    expect(await chrome.evaluate('toggles()')).toEqual({ show_sun: false, show_planet: false, show_moon: true, show_moon2: true });
    await open(SIZES[0], true, true);
    expect(await chrome.evaluate('toggles()')).toEqual({ show_sun: false, show_planet: false, show_moon: true, show_moon2: true });
    expect(await chrome.evaluate('[drawn("sun"), drawn("planet")]')).toEqual([false, false]);
    const m = await chrome.evaluate<Record<string, Marks>>('marks()');
    expect([m.Home!.ring, m.Planet!.ring]).toEqual([null, null]);
  });
});
