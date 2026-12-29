import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { plainLabel } from '../src/runtime/math';
import type { Scene } from '../src/scene';
import { AUDIT } from './audit';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the tests of the symbols need Google Chrome, which CI provides at /usr/bin/google-chrome');

function corpus(name: string): { scene: Scene; data: Uint8Array } {
  const file = (part: string) => readFileSync(fileURLToPath(new URL(`../../spec/conformance/${name}/${part}`, import.meta.url)));
  return { scene: JSON.parse(file('scene.tys').toString()) as Scene, data: new Uint8Array(file('data.tyd')) };
}

function withNamedViews(scene: Scene): Scene {
  for (const [i, panel] of Object.values(scene.panels).entries()) panel!.label = `Moon $m_${i}$`;
  for (const view of scene.controls!.flatMap((c) => (c.kind === 'views' ? c.views : []))) if (view.list_toggle) view.list_toggle.label = 'Small moons, $\\mu$';
  scene.initial.panels = { p1: { panel: 'planet' } };
  return scene;
}

function withPicker(scene: Scene): Scene {
  scene.inputs!.poles = { kind: 'points_2d', default: [[-0.7, 0]], scope: 'shared' };
  scene.controls!.push({ kind: 'points_2d', input: 'poles', label: 'Poles, $\\sigma$' });
  scene.inputs!.T = { kind: 'number', min: 0.25, max: 2, default: 1, scope: 'shared' };
  const roc = { roc_status: { poles: { input: 'poles' }, period: { input: 'T' } } };
  const parts = ['Phase = ', { timed_text: [[0, '$\\omega$ = 0']] }, ', T = ', { input: 'T', decimals: 2 }, ' s, ROC: ', roc];
  scene.readouts = [{ place: 'caption', parts } as NonNullable<Scene['readouts']>[number]];
  return scene;
}

function inPlainText<T>(value: T): T {
  if (typeof value === 'string') return plainLabel(value) as T;
  if (Array.isArray(value)) return value.map(inPlainText) as T;
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, inPlainText(v)])) as T;
  return value;
}

function page(scene: Scene, data: Uint8Array): string {
  const block = (kind: string, bytes: Uint8Array) =>
    `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${scene.title}</title><style>
html, body { margin: 0; height: 100%; font-family: "Helvetica Neue", Arial, sans-serif; }
tycho-viewer { display: block; width: 100%; height: 100%; }
</style><script>addEventListener('tycho-drawn', () => (window.drawn = true));</script><script src="tycho.js"></script></head><body>
<tycho-viewer theme="light">${block('scene', new TextEncoder().encode(JSON.stringify(scene)))}${block('data', data)}</tycho-viewer>
</body></html>`;
}

const PARTS = `(() => {
  const root = document.querySelector('tycho-viewer').shadowRoot;
  const all = (selector, within = root) => [...within.querySelectorAll(selector)].filter((e) => e.getClientRects().length > 0);
  return {
    title: all('header h1'),
    panels: all('.pheader .t, .pheader .handle .lbl, .pheader .m'),
    legend: all('tycho-legend').flatMap((e) => all('.lb', e.shadowRoot)),
    sliders: all('tycho-slider').flatMap((e) => all('.label', e.shadowRoot)),
    controls: all('.vars .k, .vars .seg button, .vars .btn'),
    clock: all('footer .seg button'),
    colorbar: all('.cbar-t'),
    picture: all('.labels > span'),
    readouts: all('.readout .line, .readout dt'),
    picker: all('.picker-title'),
  };
})()`;

const RUNS = `(e) => {
  const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
  let out = '';
  while (walk.nextNode()) out += getComputedStyle(walk.currentNode.parentElement).fontFamily.includes('Tycho Math') ? '<' + walk.currentNode.data + '>' : walk.currentNode.data;
  return out;
}`;

describe.skipIf(chromePath === null)('the symbols of the labels of a scene', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-symbols-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    const { scene, data } = corpus('symbols');
    const views = corpus('view-list');
    writeFileSync(join(dir, 'symbols.html'), page(scene, data));
    writeFileSync(join(dir, 'plain.html'), page(inPlainText(scene), data));
    writeFileSync(join(dir, 'picker.html'), page(withPicker(scene), data));
    writeFileSync(join(dir, 'views.html'), page(withNamedViews(views.scene), views.data));
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
  }, 60_000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const open = async (name: string, width: number) => {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 2, mobile: width < 700 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, name)}` });
    await chrome.evaluate(`(async () => {
      window.frames2 = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      while (!window.drawn) await new Promise((r) => setTimeout(r, 20));
      window.v = document.querySelector('tycho-viewer');
      localStorage.clear();
      v.shadowRoot.querySelectorAll('tycho-legend').forEach((legend) => (legend.collapsed = false));
      v.pause();
      v.seek(0);
      await document.fonts.ready;
      await frames2();
    })()`);
  };

  const written = () => chrome.evaluate<Record<string, string[]>>(`Object.fromEntries(Object.entries(${PARTS}).map(([k, list]) => [k, list.map(${RUNS})]))`);

  it.each([390, 1440])('are set in the embedded font in each kind of label in a window of %i px', async (width) => {
    await open('symbols.html', width);
    const seen = await written();
    expect(seen).toEqual({
      title: ['Orbits about <ℒ><₁>'],
      panels: ['Plane of <x> and <ẏ>', 'Frame, <ξ>', 'Frame, <ξ>', 'Frame, <θ>', 'Family of <ℒ><₁>'],
      legend: ['Shown <m><₁>', 'Orbit <ẋ>0'],
      sliders: ['Constant, <C>', 'Angle, <θ>'],
      controls: ['Show <m><₁>', 'Side of <Σ>', 'Side <α>', 'Side <β>', 'Go to <t><₁>'],
      clock: ['Time, <t>', 'Sample, <k>'],
      colorbar: ['Velocity, <ẋ><₀> [VU]'],
      picture: expect.arrayContaining(['Initial <x><₀> [DU]', '<ẏ>0 [DU]', 'Body, <m><₁>']),
      readouts: ['Speed <v>', 'Time <t> [TU]'],
      picker: [],
    });
  });

  it('are plain Unicode text in menus, in names for a screen reader, in tooltips, and in the title of the document', async () => {
    await open('symbols.html', 1440);
    const seen = await chrome.evaluate<Record<string, string[]>>(`(() => {
      const root = v.shadowRoot;
      const every = (r) => [...r.querySelectorAll('*')].flatMap((e) => [e, ...(e.shadowRoot ? every(e.shadowRoot) : [])]);
      const all = every(root);
      return {
        document: [document.title],
        options: all.filter((e) => e.tagName === 'OPTION').map((e) => e.textContent),
        names: all.flatMap((e) => ['aria-label', 'title', 'aria-description', 'aria-valuetext'].map((a) => e.getAttribute(a)).filter((t) => t !== null)),
      };
    })()`);
    expect(seen.document).toEqual(['Orbits about ℒ₁']);
    expect(seen.options).toEqual(expect.arrayContaining(['Frame, ξ', 'Frame, θ', '1/1 · First, t₁']));
    expect(seen.names).toEqual(expect.arrayContaining(['Constant, C', 'Angle, θ', 'Side of Σ', 'Hide Shown m₁']));
    expect(
      Object.values(seen)
        .flat()
        .filter((text) => text.includes('$')),
    ).toEqual([]);
  });

  it.each([390, 1440])('take the same lines as plain text, and no part moves with the clock or a control in a window of %i px', async (width) => {
    const heights = async (name: string) => {
      await open(name, width);
      return chrome.evaluate<Record<string, number[]>>(
        `Object.fromEntries(Object.entries(${PARTS}).filter(([k]) => k !== 'picture').map(([k, list]) => [k, list.map((e) => e.getBoundingClientRect().height)]))`,
      );
    };
    const plain = await heights('plain.html');
    expect(await heights('symbols.html')).toEqual(plain);
    const moved = await chrome.evaluate<string[]>(`(async () => {
      const audit = ${AUDIT};
      audit.snap();
      v.seek(5);
      await frames2();
      const byClock = audit.diff().map((o) => JSON.stringify(o));
      audit.snap();
      const angle = [...v.shadowRoot.querySelectorAll('tycho-slider')].at(-1);
      angle.value = 1;
      angle.dispatchEvent(new Event('input'));
      await frames2();
      return [...byClock, ...audit.diff().map((o) => JSON.stringify(o))];
    })()`);
    expect(moved).toEqual([]);
  });

  it('are set in the embedded font in the header of the pole picker, also when it is collapsed', async () => {
    await open('picker.html', 1440);
    const header = () => written().then((seen) => seen.picker);
    expect(await header()).toEqual(['Poles, <σ>']);
    await chrome.evaluate(`v.shadowRoot.querySelector('.picker [aria-label="Collapse pole-zero pad"]').click()`);
    expect(await header()).toEqual(['Poles, <σ> (1P)']);
  });

  it.each([320, 350, 390, 1280])(
    'are set in the embedded font in the values of a readout, which is whole and moves no part in a window of %i px',
    async (width) => {
      await open('picker.html', width);
      const seen = await chrome.evaluate<{ values: string[][]; beyond: number[]; wrapped: boolean[]; moved: string[] }>(`(async () => {
      const audit = ${AUDIT};
      const values = [...v.shadowRoot.querySelectorAll('.stats b:not([aria-hidden])')];
      const seen = { values: [], beyond: [], wrapped: [], moved: [] };
      audit.snap();
      for (const [pole, T] of [[-0.8, 1], [0.2, 1], [2, 2], [-3, 0.25]]) {
        v.setInput('poles', [[pole, 0]]);
        v.setInput('T', T);
        await frames2();
        const range = document.createRange();
        range.selectNodeContents(values[2]);
        seen.values.push(values.map(${RUNS}));
        seen.beyond.push(range.getBoundingClientRect().right - innerWidth, document.documentElement.scrollWidth - innerWidth);
        seen.wrapped.push(range.getBoundingClientRect().height > 24);
        seen.moved.push(...audit.diff().map((o) => JSON.stringify(o)));
      }
      return seen;
    })()`);
      const roc = (sigma: string, z: string, end: string) => `Causal ROC: <σ> > ${sigma}, <|><z><|> > ${z} (FT\u00a0&\u00a0DTFT\u00a0${end}`;
      expect(seen.values).toEqual([
        ['<ω> = 0', '1.00', roc('−0.80', '0.45', 'converge)')],
        ['<ω> = 0', '1.00', roc('0.20', '1.22', 'diverge)\u00a0⚠')],
        ['<ω> = 0', '2.00', roc('2.00', '54.60', 'diverge)\u00a0⚠')],
        ['<ω> = 0', '0.25', roc('−3.00', '0.47', 'converge)')],
      ]);
      expect(Math.max(...seen.beyond)).toBeLessThanOrEqual(0);
      expect(seen.wrapped).toEqual(Array(4).fill(width < 380));
      expect(seen.moved).toEqual([]);
    },
  );

  it('are set in the embedded font in the list of the views, whose buttons are named in plain text', async () => {
    await open('views.html', 1440);
    const seen = await chrome.evaluate<{ names: (string | null)[]; list: string[]; toggle: string }>(`(async () => {
      const root = v.shadowRoot;
      [...root.querySelectorAll('.views .more')].find((b) => b.checkVisibility({ visibilityProperty: true })).click();
      await frames2();
      const runs = ${RUNS};
      return {
        names: [...root.querySelectorAll('.views button, .views[aria-label], .menu')].flatMap((e) => [e.getAttribute('aria-label'), e.title, e.getAttribute('aria-description')]).filter(Boolean),
        list: [...root.querySelectorAll('.menu .name')].map(runs),
        toggle: [...root.querySelectorAll('.menu .field .k')].map(runs).join(),
      };
    })()`);
    expect(seen.names.filter((name) => name!.includes('$'))).toEqual([]);
    expect(seen.names.some((name) => name === 'Moon m₁')).toBe(true);
    expect(seen.list.length).toBeGreaterThan(0);
    for (const name of seen.list) expect(name).toMatch(/^Moon <m><[₀-₉]>$/);
    expect(seen.toggle).toBe('Small moons, <μ>');
  });

  it('have a larger and lower subscript in the label of a body or a point than in every other label, on the page and in a picture', async () => {
    await open('symbols.html', 1440);
    const seen = await chrome.evaluate<{ page: Record<string, number[]>; picture: Record<string, number[]> }>(`(async () => {
      const px = (e) => parseFloat(getComputedStyle(e).fontSize);
      const page = {};
      for (const label of v.shadowRoot.querySelectorAll('.labels > span')) {
        const [letter, sub] = [...label.querySelectorAll('span')].filter((e) => getComputedStyle(e).fontFamily.includes('Tycho Math'));
        if (sub) page[letter.textContent + sub.textContent] = [px(sub) / px(letter), parseFloat(getComputedStyle(sub).top) / px(label)];
      }
      const proto = CanvasRenderingContext2D.prototype;
      const { fillText } = proto;
      const drawn = [];
      proto.fillText = function (text, x, y, ...rest) {
        if (this.font.includes('Tycho Math')) drawn.push({ text, y, size: parseFloat(this.font.match(/([\\d.]+)px/)[1]) });
        return fillText.call(this, text, x, y, ...rest);
      };
      await v.exportImage();
      proto.fillText = fillText;
      const picture = {};
      for (const [i, sub] of drawn.entries()) {
        const letter = drawn[i - 1];
        if (/^[₀-₉ₘ]/.test(sub.text) && letter.text.length === 1) picture[letter.text + sub.text] ??= [sub.size / letter.size, ((sub.y - letter.y) / letter.size) * 1.15];
      }
      return { page, picture };
    })()`);
    const round = (sizes: Record<string, number[]>) => Object.fromEntries(Object.entries(sizes).map(([k, list]) => [k, list.map((x) => +x.toFixed(2))]));
    expect(round(seen.page)).toEqual({ 'x₀': [0.7, 0.18], 'm₁': [0.88, 0.2] });
    expect(round(seen.picture)).toMatchObject({ 'x₀': [0.7, expect.any(Number)], 'm₁': [0.88, expect.any(Number)], λₘₐₓ: [0.88, 0.2] });
  });

  it('are not written again while the clock runs', async () => {
    await open('symbols.html', 1440);
    const changed = await chrome.evaluate<string[]>(`(async () => {
      const nodes = () => Object.entries(${PARTS}).flatMap(([k, list]) => (k === 'readouts' ? [] : list.map((e) => [e, e.firstChild])));
      const before = nodes();
      for (let i = 1; i < 5; i++) {
        v.seek(i);
        await frames2();
      }
      return before.filter(([e, first]) => e.firstChild !== first).map(([e]) => e.className + ' ' + e.textContent);
    })()`);
    expect(changed).toEqual([]);
  });
});
