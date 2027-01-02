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

const STEPS = 10;

const ROUND = ['a', 'b', 'c', 'd', 'e', 'f'];
const LISTED = ['g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r'];

async function innerViews(): Promise<{ scene: Scene; data: Uint8Array; plain: Scene; ten: Scene }> {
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
  const { image: _, ...dust } = scene.bodies!.moon2!;
  scene.bodies!.dust = { ...dust, color: '#a08c78' };
  const fourth: InnerView[] = [...ROUND, ...LISTED].map((k, i) => {
    p[`m4${k}`] = { ...p.moon!, label: `Fourth ${k}` };
    const view = { panel: `m4${k}`, body: i % 2 === 0 ? 'moon' : 'dust' };
    return i < ROUND.length ? view : { ...view, listed: true, ...(k === 'h' ? { note: 'until 2050' } : {}) };
  });
  scene.inputs = { belt: { kind: 'toggle', default: false, scope: 'shared' }, small: { kind: 'toggle', default: false, scope: 'shared' } };
  const views: View[] = [
    { panel: 'full', body: 'sun', list_toggle: { input: 'belt', label: 'Asteroid belt' } },
    {
      panel: 'planet',
      body: 'planet',
      views: [
        { panel: 'moon', body: 'moon' },
        { panel: 'moon2', body: 'moon2' },
      ],
    },
    { panel: 'p3', body: 'planet', views: third as [InnerView, ...InnerView[]] },
    { panel: 'p4', body: 'planet', views: fourth as [InnerView, ...InnerView[]], list_toggle: { input: 'small', label: '268 small moons' } },
  ];
  scene.controls = [{ kind: 'views', label: 'View', views: views as [View, View, ...View[]] }, { kind: 'playback' }];
  validate(scene, await Container.parse(data));
  const plain = structuredClone(scene);
  plain.controls = [
    { kind: 'views', label: 'View', views: views.map(({ panel, body }) => ({ panel, body })) as [View, View, ...View[]] },
    { kind: 'playback' },
  ];
  const ten = structuredClone(scene);
  const outer = Array.from({ length: 9 }, (_, i) => {
    ten.panels[`o${i}`] = { ...p.planet!, label: `Outer ${i}` };
    return { panel: `o${i}`, body: 'planet' };
  });
  ten.controls = [{ kind: 'views', label: 'View', views: [...outer, views[3]!] as unknown as [View, View, ...View[]] }, { kind: 'playback' }];
  return { scene, data, plain, ten };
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
const SIDEWAYS = { size: 'phone in landscape', width: 844, height: 390, mobile: true } as const;
type Size = (typeof SIZES)[number] | typeof SIDEWAYS;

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
  ...Object.fromEntries([...ROUND, ...LISTED].map((k) => [`m4${k}`, `Fourth ${k}`])),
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
window.inner = () => [...v.shadowRoot.querySelectorAll('.inner button:not(.more)')].filter(visible);
window.more = () => [...v.shadowRoot.querySelectorAll('.inner .more')].find(visible) ?? null;
window.menu = () => v.shadowRoot.querySelector('.menu');
window.entries = () => [...(menu()?.querySelectorAll('.views button') ?? [])];
window.flip = () => menu().querySelector('input');
window.button = (name) => {
  const find = () => [...outer(), ...inner(), ...entries()].find((b) => b.getAttribute('aria-label') === name);
  if (find() === undefined) more().click();
  find().scrollIntoView({ block: 'nearest' });
  return find();
};
window.outside = () => audit.diff().filter((o) => !o.element.includes('menu') && !o.element.includes('list'));
window.control = () => ({
  shown: ${shown},
  outer: outer().map((b) => b.getAttribute('aria-label') + ':' + b.getAttribute('aria-pressed')),
  inner: inner().map((b) => b.getAttribute('aria-label') + ':' + b.getAttribute('aria-pressed')),
  more: more() && more().textContent + ':' + more().classList.contains('holds'),
  open: menu() !== null,
  group: (() => { const g = inner()[0]?.parentElement; return g ? g.getAttribute('role') + ':' + g.getAttribute('aria-label') : null; })(),
  drawn: v.renderer.panels.size + ([...v.renderer.panels.values()][0].flight === null ? 0 : 1),
  flight: v.renderer.flightOf(Object.keys(v.state.panels)[0]) !== null,
});
window.overlaps = () => {
  const boxes = [...outer(), ...inner(), more()].filter(Boolean).map((b) => b.getBoundingClientRect());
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
  more: string | null;
  open: boolean;
  group: string | null;
  drawn: number;
  flight: boolean;
}

function expected(panel: string): Omit<ControlState, 'drawn' | 'flight'> {
  const listed = LISTED.some((k) => panel === `m4${k}`);
  const groups: Record<string, string[]> = { planet: ['moon', 'moon2'], p3: ['m3a', 'm3b', 'm3c', 'm3d'], p4: ROUND.map((k) => `m4${k}`) };
  const owner = listed ? 'p4' : (Object.keys(groups).find((g) => g === panel || groups[g]!.includes(panel)) ?? null);
  const own = owner === null ? [] : groups[owner]!;
  return {
    shown: panel,
    outer: ['full', 'planet', 'p3', 'p4'].map((o) => `${NAMES[o]}:${o === panel ? 'true' : o === owner && panel !== owner ? 'mixed' : 'false'}`),
    inner: own.map((i) => `${NAMES[i]}:${i === panel}`),
    more: owner === 'p4' ? `+12:${listed}` : panel === 'full' ? '+:false' : null,
    open: false,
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
    const { scene, data, plain, ten } = await innerViews();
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
    writeFileSync(join(dir, 'plain.html'), page(plain, data));
    writeFileSync(join(dir, 'ten.html'), page(ten, data));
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

  async function open(name: string, s: Omit<Size, 'size'>, reduce = true, keep = false): Promise<void> {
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

  const settle = () => chrome.evaluate(`(async () => { ${frames} })()`);

  async function pressOn(how: 'click' | 'tap', element: string): Promise<void> {
    const at = await chrome.evaluate<{ x: number; y: number }>(
      `(() => { const r = ${element}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
    );
    if (how === 'tap') await chrome.touchTap(at.x, at.y);
    else for (const type of ['mousePressed', 'mouseReleased']) await chrome.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
    await settle();
  }

  const landed = (panel: string) => expect.poll(() => chrome.evaluate('control()'), { timeout: 10000 }).toMatchObject({ ...expected(panel), flight: false });

  const TOUR = ['planet', 'moon', 'moon2', 'planet', 'p3', 'm3a', 'm3d', 'p4', 'm4b', 'm4h', 'm4r', 'p4', 'full', 'p3', 'm3d', 'planet', 'moon', 'p4', 'full'];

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
  }

  for (const s of [...SIZES, SIDEWAYS])
    it(`opens the list of the other inner views inside the window and clear of its button, and does not move the other parts while the list is opened, scrolled, and used, at the size of a ${s.size}`, async () => {
      const how = s.mobile ? 'tap' : 'click';
      await open('inner.html', s);
      await chrome.evaluate(`(async () => { v.showView('p4'); ${frames} more().scrollIntoView({ block: 'nearest' }); audit.snap(); })()`);
      await pressOn(how, 'more()');
      const list = await chrome.evaluate<Record<string, unknown>>(`(() => {
        const box = (e) => e.getBoundingClientRect();
        const m = box(menu()), b = box(more());
        return {
          button: [more().textContent, more().getAttribute('aria-label'), more().getAttribute('aria-expanded')],
          names: entries().map((e) => e.innerText.split('\\n').join(' | ')),
          last: menu().lastElementChild.textContent,
          inside: m.left >= 0 && m.top >= 0 && m.right <= innerWidth && m.bottom <= innerHeight,
          clear: m.top >= b.bottom || m.bottom <= b.top,
          held: box(menu().lastElementChild).top >= m.top && box(menu().lastElementChild).bottom <= m.bottom,
          low: Math.min(...[...entries(), menu().lastElementChild].map((e) => box(e).height)) >= 36,
          discs: [...new Set(entries().map((e) => { const d = box(e.querySelector('img, .disc')); return d.width + 'x' + d.height; }))],
          moved: outside(),
        };
      })()`);
      expect(list).toEqual({
        button: ['+12', '12 more of Fourth', 'true'],
        names: LISTED.map((k) => (k === 'h' ? 'Fourth h | until 2050' : `Fourth ${k}`)),
        last: '268 small moons',
        inside: true,
        clear: true,
        held: true,
        low: true,
        discs: ['28x28'],
        moved: [],
      });
      const at = await chrome.evaluate<{ x: number; y: number }>(
        `(() => { const r = menu().getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
      );
      if (s.mobile) await chrome.touchDrag(at.x, at.y, -90);
      else await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...at, deltaX: 0, deltaY: 90 });
      const scrolls = await chrome.evaluate<boolean>('menu().scrollHeight > menu().clientHeight');
      if (scrolls) await expect.poll(() => chrome.evaluate<number>('menu().scrollTop')).toBeGreaterThan(20);
      const covered = await chrome.evaluate<number>(
        `(() => { menu().scrollTop = 0; const last = entries().at(-1); last.focus(); return last.getBoundingClientRect().bottom - menu().lastElementChild.getBoundingClientRect().top; })()`,
      );
      expect(covered, 'the last entry with the focus is not behind the switch').toBeLessThanOrEqual(0);
      await pressOn(how, 'flip()');
      expect(await chrome.evaluate('[v.state.inputs.small, menu() !== null, outside()]')).toEqual([true, true, []]);
      await pressOn(how, `button('Fourth k')`);
      expect(await chrome.evaluate('control()')).toMatchObject(expected('m4k'));
      await pressOn(how, 'more()');
      const current = `(() => { const r = entries().find((e) => e.getAttribute('aria-pressed') === 'true').getBoundingClientRect(), m = menu().getBoundingClientRect(); return r.top >= m.top && r.bottom <= m.bottom; })()`;
      expect(await chrome.evaluate(current)).toBe(true);
      await pressOn(how, 'more()');
      expect(await chrome.evaluate('[menu(), outside()]')).toEqual([null, []]);
    }, 60000);

  it('flies from a view to its inner view in one leg, and back', async () => {
    await open('inner.html', SIZES[0], false);
    await chrome.evaluate(`fly('Planet', ${STEPS * 2 + 4})`);
    const there = await chrome.evaluate<ControlState[]>(`fly('Moon', ${STEPS + 4})`);
    expect(order(there)).toEqual(['moon']);
    expect(there.some((x) => x.flight)).toBe(true);
    await landed('moon');
    const back = await chrome.evaluate<ControlState[]>(`fly('Planet', ${STEPS + 4})`);
    expect(order(back)).toEqual(['planet']);
    expect([...there, ...back].every((x) => x.drawn <= 2)).toBe(true);
  }, 60000);

  it('restores a shown inner view of the list and the switch with the state of the page after a reload, and keeps them through loadArrays with keepView and updateArrays', async () => {
    await open('inner.html', SIZES[0]);
    await chrome.evaluate(`(async () => { button('Fourth').click(); button('Fourth k').click(); v.setInput('small', true); ${frames} })()`);
    await open('inner.html', SIZES[0], true, true);
    const kept = `(() => { const c = control(); more().click(); const on = flip().checked; more().click(); return { ...c, on }; })()`;
    expect(await chrome.evaluate(kept)).toMatchObject({ ...expected('m4k'), on: true });
    await chrome.evaluate(`(async () => {
      await v.loadArrays(JSON.parse(JSON.stringify(v.scene)), ${arrays}, { keepView: true });
      ${frames}
      await v.updateArrays(${arrays});
      ${frames}
    })()`);
    expect(await chrome.evaluate(kept)).toMatchObject({ ...expected('m4k'), on: true });
  });
});
