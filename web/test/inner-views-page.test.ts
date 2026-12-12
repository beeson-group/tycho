import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { Container } from '../src/container';
import { FLIGHT_MS } from '../src/runtime/renderer';
import type { InnerView, Scene, View } from '../src/scene';
import { validate } from '../src/validate';
import { AUDIT } from './audit';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the inner views test needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const STEPS = (60 * FLIGHT_MS) / 1000;

async function innerViews(): Promise<{ scene: Scene; data: Uint8Array; plain: Scene }> {
  const dir = join(root, 'spec/conformance/inner-views');
  const scene = JSON.parse(readFileSync(join(dir, 'scene.tys'), 'utf-8')) as Scene;
  const data = new Uint8Array(readFileSync(join(dir, 'data.tyd')));
  scene.title = 'Inner views';
  scene.clock = { ...scene.clock, frame_count: 100000, seconds: 100 };
  const p = scene.panels;
  for (const [id, label] of Object.entries({ full: 'Home', planet: 'Planet', moon: 'Moon', moon2: 'Moon two' })) p[id] = { ...p[id]!, label };
  p.p3 = { ...p.planet!, label: 'Third', speed: 0.5 };
  p.p4 = { ...p.planet!, label: 'Fourth', speed: 0.75 };
  const third: InnerView[] = [];
  for (const k of ['a', 'b', 'c', 'd']) {
    p[`m3${k}`] = { ...(k === 'a' || k === 'c' ? p.moon! : p.moon2!), label: `Third ${k}` };
    third.push({ panel: `m3${k}`, body: k === 'a' || k === 'c' ? 'moon' : 'moon2' });
  }
  const views: View[] = [
    { panel: 'full', body: 'sun' },
    {
      panel: 'planet',
      body: 'planet',
      views: [
        { panel: 'moon', body: 'moon' },
        { panel: 'moon2', body: 'moon2' },
      ],
    },
    { panel: 'p3', body: 'planet', views: third as [InnerView, ...InnerView[]] },
    { panel: 'p4', body: 'planet' },
  ];
  scene.controls = [{ kind: 'views', label: 'View', views: views as [View, View, ...View[]] }, { kind: 'playback' }];
  validate(scene, await Container.parse(data));
  const plain = structuredClone(scene);
  plain.controls = [
    { kind: 'views', label: 'View', views: views.map(({ panel, body }) => ({ panel, body })) as [View, View, ...View[]] },
    { kind: 'playback' },
  ];
  return { scene, data, plain };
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

const NAMES: Record<string, string> = {
  full: 'Home',
  planet: 'Planet',
  moon: 'Moon',
  moon2: 'Moon two',
  p3: 'Third',
  m3a: 'Third a',
  m3b: 'Third b',
  m3c: 'Third c',
  m3d: 'Third d',
  p4: 'Fourth',
};

const frames = `for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));`;
const shown = `v.state.panels[Object.keys(v.state.panels)[0]].panel`;

const LOGS = `window.logs = [];
for (const k of ['error', 'warn']) {
  const write = console[k];
  console[k] = (...a) => (window.logs.push(k + ': ' + a.join(' ')), write.apply(console, a));
}`;

const HELPERS = `
window.audit = ${AUDIT};
window.fake = null;
const realNow = performance.now.bind(performance);
performance.now = () => window.fake ?? realNow();
const visible = (b) => b.getClientRects().length > 0 && getComputedStyle(b).visibility === 'visible';
window.outer = () => [...v.shadowRoot.querySelectorAll('.viewrows > .views > button')];
window.inner = () => [...v.shadowRoot.querySelectorAll('.inner button')].filter(visible);
window.button = (name) => [...outer(), ...inner()].find((b) => b.getAttribute('aria-label') === name);
window.control = () => ({
  shown: ${shown},
  outer: outer().map((b) => b.getAttribute('aria-label') + ':' + b.getAttribute('aria-pressed')),
  inner: inner().map((b) => b.getAttribute('aria-label') + ':' + b.getAttribute('aria-pressed')),
  group: (() => { const g = inner()[0]?.parentElement; return g ? g.getAttribute('role') + ':' + g.getAttribute('aria-label') : null; })(),
  drawn: v.renderer.panels.size + ([...v.renderer.panels.values()][0].flight === null ? 0 : 1),
  flight: v.renderer.flightOf(Object.keys(v.state.panels)[0]) !== null,
});
window.overlaps = () => {
  const boxes = [...outer(), ...inner()].map((b) => b.getBoundingClientRect());
  let n = 0;
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i], boxes[j]];
      if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) n++;
    }
  return n;
};
window.fly = async (name, steps, panel) => {
  window.fake = realNow();
  if (panel === undefined) button(name).click();
  else v.showView(panel);
  const seen = [];
  for (let k = 0; k <= steps; k++) {
    if (k > 0) window.fake += ${FLIGHT_MS / STEPS};
    ${frames}
    seen.push(control());
  }
  return seen;
};
`;

interface ControlState {
  shown: string;
  outer: string[];
  inner: string[];
  group: string | null;
  drawn: number;
  flight: boolean;
}

function expected(panel: string): Omit<ControlState, 'drawn' | 'flight'> {
  const groups: Record<string, string[]> = { planet: ['moon', 'moon2'], p3: ['m3a', 'm3b', 'm3c', 'm3d'] };
  const owner = Object.keys(groups).find((g) => g === panel || groups[g]!.includes(panel)) ?? null;
  const own = owner === null ? [] : groups[owner]!;
  return {
    shown: panel,
    outer: ['full', 'planet', 'p3', 'p4'].map((o) => `${NAMES[o]}:${o === panel ? 'true' : o === owner && panel !== owner ? 'mixed' : 'false'}`),
    inner: own.map((i) => `${NAMES[i]}:${i === panel}`),
    group: owner === null ? null : `group:${NAMES[owner]}`,
  };
}

const order = (seen: ControlState[]) => seen.map((x) => x.shown).filter((x, i, all) => i === 0 || all[i - 1] !== x);

describe.skipIf(chromePath === null)('the inner views of a views control', () => {
  let chrome: Chrome;
  let dir: string;
  let opened = 0;
  let arrays = '';

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-inner-views-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    const { scene, data, plain } = await innerViews();
    const store = await Container.parse(data);
    arrays = `({${store
      .names()
      .map((n) => {
        const a = store.array(n);
        return `${JSON.stringify(n)}: { data: ${a.data.constructor.name}.from(${JSON.stringify([...a.data])}), shape: ${JSON.stringify(a.shape)} }`;
      })
      .join(', ')}})`;
    writeFileSync(join(dir, 'inner.html'), page(scene, data));
    writeFileSync(join(dir, 'kiosk-views.html'), page(scene, data, ' kiosk="views"'));
    writeFileSync(join(dir, 'kiosk.html'), page(scene, data, ' kiosk'));
    writeFileSync(join(dir, 'plain.html'), page(plain, data));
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

  async function open(name: string, s: (typeof SIZES)[number], reduce = true, keep = false): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: s.mobile, maxTouchPoints: 5 });
    await chrome.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }] });
    const search = `?${++opened}${keep ? 'k' : ''}`;
    await chrome.send('Page.navigate', { url: `file://${join(dir, name)}${search}` });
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

  const key = async (key: string, shift = false) => {
    const codes: Record<string, [string, number, string | undefined]> = {
      Tab: ['Tab', 9, undefined],
      Enter: ['Enter', 13, '\r'],
      ' ': ['Space', 32, ' '],
    };
    const [code, vk, text] = codes[key]!;
    for (const type of ['keyDown', 'keyUp'])
      await chrome.send('Input.dispatchKeyEvent', {
        type,
        key,
        code,
        windowsVirtualKeyCode: vk,
        modifiers: shift ? 8 : 0,
        text: type === 'keyDown' ? text : undefined,
      });
  };

  async function press(how: 'click' | 'tap' | 'key', panel: string, n: number): Promise<void> {
    const name = NAMES[panel]!;
    if (how === 'click') {
      const at = await chrome.evaluate<{ x: number; y: number }>(
        `(() => { const r = button(${JSON.stringify(name)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
      );
      for (const type of ['mousePressed', 'mouseReleased']) await chrome.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
    } else if (how === 'tap') {
      const at = await chrome.evaluate<{ x: number; y: number }>(
        `(() => { const r = button(${JSON.stringify(name)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
      );
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      const tabbable = await chrome.evaluate<string[]>(`[...outer(), ...inner()].map((b) => b.getAttribute('aria-label'))`);
      const at = tabbable.indexOf(name);
      expect(at).toBeGreaterThanOrEqual(0);
      await chrome.evaluate(`button(${JSON.stringify(tabbable[at === 0 ? 1 : at - 1])}).focus()`);
      await key('Tab', at === 0);
      expect(await chrome.evaluate<string>(`v.shadowRoot.activeElement?.getAttribute('aria-label')`)).toBe(name);
      await key(n % 2 === 0 ? 'Enter' : ' ');
    }
    await chrome.evaluate(`(async () => { ${frames} })()`);
  }

  const TOUR = ['planet', 'moon', 'moon2', 'planet', 'p3', 'm3a', 'm3b', 'm3c', 'm3d', 'p4', 'full', 'p3', 'm3d', 'planet', 'moon', 'p4', 'full'];

  for (const s of SIZES) {
    for (const name of ['inner.html', 'kiosk-views.html'])
      it(`shows the inner views of the shown view, marks both rows, and does not move the other parts of ${name}, at the size of a ${s.size}`, async () => {
        await open(name, s);
        expect(await chrome.evaluate('control()')).toMatchObject(expected('full'));
        const found: string[] = [];
        for (const panel of TOUR) {
          const moved = await chrome.evaluate<{ element: string; dx: number; dy: number; dw: number; dh: number }[]>(
            `(async () => { audit.snap(); button(${JSON.stringify(NAMES[panel])}).click(); ${frames} return audit.diff(); })()`,
          );
          for (const o of moved) found.push(`${panel}: ${o.element} moved by (${o.dx}, ${o.dy}) and resized by (${o.dw}, ${o.dh})`);
          expect(await chrome.evaluate('control()')).toMatchObject(expected(panel));
          expect(await chrome.evaluate('overlaps()')).toBe(0);
        }
        expect(found).toEqual([]);
        expect(await chrome.evaluate('innerWidth >= document.documentElement.scrollWidth')).toBe(true);
      }, 120000);

    it(`has buttons of 32 px in both rows that are pressed by a click, by a tap, and from the keyboard, at the size of a ${s.size}`, async () => {
      await open('inner.html', s);
      const sizes = await chrome.evaluate<number[][]>(
        `(async () => { button('Third').click(); ${frames} return [...outer(), ...inner()].map((b) => { const r = b.getBoundingClientRect(); return [r.width, r.height]; }); })()`,
      );
      expect(sizes).toEqual(Array.from({ length: 8 }, () => [32, 32]));
      const ways = s.mobile ? (['tap', 'key'] as const) : (['click', 'key'] as const);
      for (const how of ways) {
        await open('inner.html', s);
        for (const [n, panel] of TOUR.entries()) {
          await press(how, panel, n);
          expect((await chrome.evaluate<ControlState>('control()')).shown, `${how} on ${panel}`).toBe(panel);
        }
      }
    }, 180000);
  }

  it('is hidden with the control on a kiosk page and kept with the word views', async () => {
    const all = `[...v.shadowRoot.querySelectorAll('.views button')].filter((b) => b.getClientRects().length > 0).length`;
    await open('kiosk.html', SIZES[0]);
    expect(await chrome.evaluate(all)).toBe(0);
    await open('kiosk-views.html', SIZES[0]);
    await chrome.evaluate(`(async () => { button('Planet').click(); ${frames} })()`);
    expect(await chrome.evaluate('control()')).toMatchObject(expected('planet'));
  });

  it('displays a control without inner views without the row of the inner views', async () => {
    await open('plain.html', SIZES[0]);
    expect(await chrome.evaluate(`v.shadowRoot.querySelectorAll('.inner, .viewrows').length`)).toBe(0);
    expect(await chrome.evaluate(`[...v.shadowRoot.querySelectorAll('.views button')].length`)).toBe(4);
  });

  it('keeps the row of the inner views at its place and its size in every view', async () => {
    for (const s of SIZES) {
      await open('inner.html', s);
      const boxes = new Set<string>();
      for (const panel of ['full', 'planet', 'moon', 'p3', 'm3c', 'p4'])
        boxes.add(
          await chrome.evaluate<string>(
            `(async () => { button(${JSON.stringify(NAMES[panel])}).click(); ${frames} const r = v.shadowRoot.querySelector('.inner').getBoundingClientRect(); return [r.left, r.top, r.width, r.height].join(); })()`,
          ),
        );
      expect(boxes.size).toBe(1);
      const [, , w, h] = [...boxes][0]!.split(',').map(Number);
      expect(w).toBeGreaterThanOrEqual(4 * 32);
      expect(h).toBeGreaterThanOrEqual(32);
    }
  }, 60000);

  it('flies from a view to its inner view in one leg, and back', async () => {
    await open('inner.html', SIZES[0], false);
    await chrome.evaluate(`fly('Planet', ${STEPS * 2 + 4})`);
    const there = await chrome.evaluate<ControlState[]>(`fly('Moon', ${STEPS + 4})`);
    expect(order(there)).toEqual(['moon']);
    expect(there.some((x) => x.flight)).toBe(true);
    expect(there.at(-1)).toMatchObject({ ...expected('moon'), flight: false });
    const back = await chrome.evaluate<ControlState[]>(`fly('Planet', ${STEPS + 4})`);
    expect(order(back)).toEqual(['planet']);
    expect([...there, ...back].every((x) => x.drawn <= 2)).toBe(true);
  }, 60000);

  it('flies to a view and to an inner view that the page opens with showView, as a press of their buttons does, and refuses a panel of no views control', async () => {
    await open('inner.html', SIZES[0], false);
    const there = await chrome.evaluate<ControlState[]>(
      `(async () => { await fly('', ${STEPS * 2 + 4}, 'planet'); return fly('', ${2 * STEPS + 8}, 'moon2'); })()`,
    );
    expect(there.at(-1)).toMatchObject({ ...expected('moon2'), flight: false });
    expect(await chrome.evaluate(`(() => { try { v.showView('nowhere'); return 'shown'; } catch (e) { return e.name; } })()`)).toBe('RangeError');
  }, 60000);

  it('flies from an inner view to another inner view of its view through this view', async () => {
    await open('inner.html', SIZES[0], false);
    await chrome.evaluate(`(async () => { await fly('Planet', ${STEPS * 2 + 4}); await fly('Moon', ${STEPS + 4}); })()`);
    const seen = await chrome.evaluate<ControlState[]>(`fly('Moon two', ${2 * STEPS + 8})`);
    expect(order(seen)).toEqual(['planet', 'moon2']);
    expect(seen.every((x) => x.drawn <= 2)).toBe(true);
    expect(seen.at(-1)).toMatchObject({ ...expected('moon2'), flight: false });
  }, 60000);

  it('flies from an inner view to another view through the home view, without a stop at its own view', async () => {
    await open('inner.html', SIZES[0], false);
    await chrome.evaluate(`(async () => { await fly('Planet', ${STEPS * 2 + 4}); await fly('Moon', ${STEPS + 4}); })()`);
    const seen = await chrome.evaluate<ControlState[]>(`fly('Third', ${2 * STEPS + 8})`);
    expect(order(seen)).toEqual(['full', 'p3']);
    expect(seen.every((x) => x.drawn <= 2)).toBe(true);
    expect(seen.at(-1)).toMatchObject({ ...expected('p3'), flight: false });
  }, 60000);

  it('queues a press made during a flight to an inner view', async () => {
    await open('inner.html', SIZES[0], false);
    await chrome.evaluate(`fly('Third', ${STEPS * 2 + 4})`);
    const seen = await chrome.evaluate<ControlState[]>(`(async () => {
      const all = await fly('Third c', ${STEPS / 2});
      button('Third d').click();
      for (let k = 0; k <= ${3 * STEPS + 8}; k++) {
        window.fake += ${FLIGHT_MS / STEPS};
        ${frames}
        all.push(control());
      }
      return all;
    })()`);
    expect(order(seen)).toEqual(['m3c', 'p3', 'm3d']);
    expect(seen.every((x) => x.drawn <= 2)).toBe(true);
    expect(seen.at(-1)).toMatchObject({ ...expected('m3d'), flight: false });
  }, 60000);

  it('fades the buttons of the inner views with a flight, and changes them at once under reduced motion', async () => {
    await open('inner.html', SIZES[0], false);
    const fading = await chrome.evaluate<string[]>(`(async () => {
      window.fake = performance.now();
      button('Planet').click();
      ${frames}
      return [...v.shadowRoot.querySelectorAll('.inner > .views')].map((g) => getComputedStyle(g).transitionDuration);
    })()`);
    expect(fading.every((d) => d === `${FLIGHT_MS / 1000}s, ${FLIGHT_MS / 1000}s`)).toBe(true);
    await open('inner.html', SIZES[0], true);
    const cut = await chrome.evaluate<{ durations: string[]; opacity: string[] }>(`(async () => {
      button('Planet').click();
      return {
        durations: [...v.shadowRoot.querySelectorAll('.inner > .views')].map((g) => getComputedStyle(g).transitionDuration),
        opacity: [...v.shadowRoot.querySelectorAll('.inner > .views')].map((g) => getComputedStyle(g).opacity),
      };
    })()`);
    expect(cut.durations.every((d) => /^0s(, 0s)?$/.test(d))).toBe(true);
    expect(cut.opacity).toEqual(['1', '0']);
  }, 60000);

  it('cuts to an inner view and between inner views under reduced motion', async () => {
    await open('inner.html', SIZES[0], true);
    for (const panel of ['planet', 'moon', 'moon2', 'p3', 'm3b', 'm3a', 'planet']) {
      const got = await chrome.evaluate<ControlState>(`(() => { button(${JSON.stringify(NAMES[panel])}).click(); return control(); })()`);
      expect(got).toMatchObject({ shown: panel, flight: false });
    }
  });

  it('restores a shown inner view with the state of the page after a reload, and keeps it through loadArrays with keepView', async () => {
    await open('inner.html', SIZES[0]);
    await chrome.evaluate(`(async () => { button('Third').click(); button('Third c').click(); ${frames} })()`);
    await open('inner.html', SIZES[0], true, true);
    expect(await chrome.evaluate('control()')).toMatchObject(expected('m3c'));
    await chrome.evaluate(`(async () => {
      await v.loadArrays(JSON.parse(JSON.stringify(v.scene)), ${arrays}, { keepView: true });
      ${frames}
    })()`);
    expect(await chrome.evaluate('control()')).toMatchObject(expected('m3c'));
  });
});
