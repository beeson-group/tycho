import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { Container } from '../src/container';
import { HOLD_MS } from '../src/runtime/element';
import { FLIGHT_MS } from '../src/runtime/renderer';
import type { Scene } from '../src/scene';
import { validate } from '../src/validate';
import { AUDIT } from './audit';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the view toggles test needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const HEX: Record<string, string> = { sun: '#fac83c', planet: '#3c78dc', moon: '#c85050', moon2: '#50c878' };
const NAMES: Record<string, string> = { full: 'Home', planet: 'Planet', moon: 'Moon', moon2: 'Moon two' };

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

function page(scene: Scene, data: Uint8Array, attributes = ''): string {
  const block = (kind: string, bytes: Uint8Array) =>
    `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; height: 100%; background: #000; color: #ddd; font-family: "Helvetica Neue", Arial, sans-serif; }
tycho-viewer { display: block; width: 100%; height: 100%; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark"${attributes}>${block('scene', new TextEncoder().encode(JSON.stringify(scene)))}${block('data', data)}</tycho-viewer>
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
    image: getComputedStyle(b.querySelector('img, .disc') ?? b).opacity,
    view: before.content !== 'none' && before.borderTopStyle !== 'none' ? before.borderTopStyle + ' ' + before.borderTopColor : null,
    pressed: b.getAttribute('aria-pressed'),
    current: b.getAttribute('aria-current'),
    description: b.getAttribute('aria-description'),
    title: b.title,
    box: (({ left, top, width, height }) => [left, top, width, height].join())(b.getBoundingClientRect()),
  }];
}));
window.toggles = () => Object.fromEntries(Object.keys(v.scene.inputs).map((k) => [k, v.state.inputs?.[k] ?? v.scene.inputs[k].default]));
window.shown = () => v.state.panels[Object.keys(v.state.panels)[0]].panel;
window.charging = (name) => button(name).classList.contains('charging');
window.menus = [];
document.addEventListener('contextmenu', (e) => menus.push(e.defaultPrevented));
window.watch = (name) => {
  const b = button(name);
  const circle = b.querySelector('.hold circle');
  window.watched = new Promise((done) => {
    b.addEventListener('pointerdown', () => {
      const t0 = performance.now();
      const samples = [];
      audit.snap();
      const sample = () => {
        const t = performance.now() - t0;
        const style = getComputedStyle(circle);
        samples.push({ t, opacity: style.opacity, offset: parseFloat(style.strokeDashoffset), moved: audit.diff() });
        if (t > ${HOLD_MS + 100}) done(samples);
        else requestAnimationFrame(sample);
      };
      sample();
    }, { once: true });
  });
};
`;

interface Marks {
  ring: string | null;
  image: string;
  view: string | null;
  pressed: string | null;
  current: string | null;
  description: string | null;
  title: string;
  box: string;
}

interface Sample {
  t: number;
  opacity: string;
  offset: number;
  moved: { element: string; dx: number; dy: number; dw: number; dh: number }[];
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(chromePath === null)('the toggles of the views of a views control', () => {
  let chrome: Chrome;
  let dir: string;
  let opened = 0;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-view-toggles-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    const { scene, data } = await viewToggles();
    writeFileSync(join(dir, 'toggles.html'), page(scene, data));
    writeFileSync(join(dir, 'kiosk.html'), page(scene, data, ' kiosk="views camera"'));
    const values = await viewToggles('view-values');
    writeFileSync(join(dir, 'values.html'), page(values.scene, values.data));
    const list = await viewToggles('view-list');
    writeFileSync(join(dir, 'list.html'), page(list.scene, list.data));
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

  type How = 'click' | 'tap';
  type At = { x: number; y: number };

  const settle = () => chrome.evaluate(`(async () => { ${frames} })()`);

  const mouse = (type: 'mousePressed' | 'mouseReleased' | 'mouseMoved', at: At, more: object = {}) =>
    chrome.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...more });

  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', at?: At) =>
    chrome.send('Input.dispatchTouchEvent', { type, touchPoints: at === undefined ? [] : [at] });

  const down = (how: How, at: At) => (how === 'click' ? mouse('mousePressed', at) : touch('touchStart', at));
  const up = (how: How, at: At) => (how === 'click' ? mouse('mouseReleased', at) : touch('touchEnd'));

  async function press(how: How, name: string): Promise<void> {
    const at = await center(name);
    if (how === 'tap') await chrome.touchTap(at.x, at.y);
    else {
      await down(how, at);
      await up(how, at);
    }
    await settle();
  }

  async function hold(how: How, name: string, ms = HOLD_MS + 150): Promise<void> {
    const at = await center(name);
    await down(how, at);
    await wait(ms);
    await up(how, at);
    await settle();
  }

  const device = (how: How) => (how === 'click' ? SIZES[0] : SIZES[1]);
  const pointer = (how: How) => (how === 'click' ? 'the mouse' : 'a finger');

  for (const how of ['click', 'tap'] as const)
    it(`flips the toggle during a long press of ${pointer(how)} on the button, shows no view at the release, and shows it with a later ${how}`, async () => {
      await open(device(how));
      const at = await center('Planet');
      await down(how, at);
      await wait(HOLD_MS + 150);
      await settle();
      expect(await chrome.evaluate('[shown(), toggles().show_planet, drawn("planet")]')).toEqual(['full', false, false]);
      await up(how, at);
      await settle();
      expect(await chrome.evaluate('[shown(), toggles().show_planet]')).toEqual(['full', false]);
      await hold(how, 'Planet');
      expect(await chrome.evaluate('[shown(), toggles().show_planet, drawn("planet")]')).toEqual(['full', true, true]);
      await press(how, 'Planet');
      expect(await chrome.evaluate('[shown(), toggles().show_planet]')).toEqual(['planet', true]);
    });

  it('flips the toggle with Space and shows the view with Enter', async () => {
    await open(SIZES[0]);
    await chrome.evaluate(`button('Planet').focus()`);
    await key(' ');
    expect(await chrome.evaluate('[shown(), toggles().show_planet]')).toEqual(['full', false]);
    await key(' ');
    expect(await chrome.evaluate('[shown(), toggles().show_planet]')).toEqual(['full', true]);
    await key('Enter');
    await settle();
    expect(await chrome.evaluate('[shown(), toggles().show_planet]')).toEqual(['planet', true]);
    await chrome.evaluate(`button('Moon two').focus()`);
    await key('Enter');
    await settle();
    expect(await chrome.evaluate('[shown(), toggles().show_moon2]')).toEqual(['moon2', true]);
  });

  it('keeps the values of the toggles per view, from the off of each view, when a view names off', async () => {
    await open(SIZES[0], true, false, 'values.html');
    const state = 'Object.entries(toggles()).filter(([k, x]) => !x).map(([k]) => k).sort().join()';
    expect(await chrome.evaluate(state)).toBe('');
    await hold('click', 'Planet');
    expect(await chrome.evaluate(state)).toBe('show_planet');
    await press('click', 'Planet');
    expect(await chrome.evaluate(`[shown(), ${state}, drawn('sun'), drawn('moon2')]`)).toEqual(['planet', 'show_moon2,show_sun', false, false]);
    expect(await chrome.evaluate('[marks().Home.pressed, marks()["Moon two"].pressed, marks().Moon.pressed]')).toEqual(['false', 'false', 'true']);
    await hold('click', 'Moon');
    await press('click', 'Home');
    expect(await chrome.evaluate(`[shown(), ${state}]`)).toEqual(['full', 'show_planet']);
    await press('click', 'Planet');
    expect(await chrome.evaluate(`[shown(), ${state}]`)).toEqual(['planet', 'show_moon,show_moon2,show_sun']);
    await press('click', 'Moon two');
    expect(await chrome.evaluate(`[shown(), ${state}]`)).toEqual(['moon2', '']);
  });

  for (const s of SIZES)
    it(`does not move the other parts or resize the buttons over a long press with its filling ring, a press, and a flight, at the size of a ${s.size}`, async () => {
      await open(s, false);
      const how = s.mobile ? 'tap' : 'click';
      const found: string[] = [];
      const note = (what: string, moved: Sample['moved']) => {
        for (const o of moved) found.push(`${what}: ${o.element} moved by (${o.dx}, ${o.dy}) and resized by (${o.dw}, ${o.dh})`);
      };
      const moved = () => chrome.evaluate<Sample['moved']>(`(async () => { ${frames} return audit.diff(); })()`);
      const held = async (what: string, name: string) => {
        await chrome.evaluate(`watch(${JSON.stringify(name)})`);
        await hold(how, name);
        const samples = await chrome.evaluate<Sample[]>('watched');
        expect(samples.some((x) => x.opacity === '1' && x.offset > 0)).toBe(true);
        for (const x of samples) note(`${what}, ${Math.round(x.t)} ms into it`, x.moved);
        note(`${what}, after its release`, await moved());
      };
      const pressed = async (what: string, name: string, ms: number) => {
        await chrome.evaluate('audit.snap()');
        await press(how, name);
        await chrome.evaluate(`void (performance.now = ((now) => () => now() + ${ms})(performance.now.bind(performance)))`);
        note(what, await moved());
      };
      const boxes = await chrome.evaluate<Record<string, Marks>>('marks()');
      await held('long press', 'Planet');
      expect(await chrome.evaluate('toggles().show_planet')).toBe(false);
      await held('long press back', 'Planet');
      await pressed('press and flight', 'Planet', FLIGHT_MS + 300);
      await held('long press of an inner view', 'Moon');
      expect(await chrome.evaluate('[shown(), toggles().show_planet, toggles().show_moon]')).toEqual(['planet', true, false]);
      await pressed('press and flight to an inner view', 'Moon two', 2 * FLIGHT_MS + 600);
      expect(await chrome.evaluate('shown()')).toBe('moon2');
      expect(found).toEqual([]);
      const after = await chrome.evaluate<Record<string, Marks>>('marks()');
      for (const name of ['Home', 'Planet']) expect(after[name]!.box).toBe(boxes[name]!.box);
      expect(await chrome.evaluate('innerWidth >= document.documentElement.scrollWidth')).toBe(true);
    }, 60000);

  it('stores the toggles of the views with the state of the page and restores them after a reload', async () => {
    await open(SIZES[0]);
    await hold('click', 'Planet');
    await hold('click', 'Home');
    expect(await chrome.evaluate('toggles()')).toEqual({ show_sun: false, show_planet: false, show_moon: true, show_moon2: true });
    await open(SIZES[0], true, true);
    expect(await chrome.evaluate('toggles()')).toEqual({ show_sun: false, show_planet: false, show_moon: true, show_moon2: true });
    expect(await chrome.evaluate('[drawn("sun"), drawn("planet")]')).toEqual([false, false]);
    const m = await chrome.evaluate<Record<string, Marks>>('marks()');
    expect([m.Home!.ring, m.Planet!.ring]).toEqual([null, null]);
  });
});
