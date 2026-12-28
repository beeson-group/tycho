import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Container } from '../src/container';
import type { Scene } from '../src/scene';
import { validate } from '../src/validate';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the panel layout test needs Google Chrome, which CI provides at /usr/bin/google-chrome');

async function testScene(): Promise<{ scene: Scene; data: Uint8Array }> {
  const dir = join(root, 'spec/conformance/broucke-mini');
  const scene = JSON.parse(readFileSync(join(dir, 'scene.tys'), 'utf-8')) as Scene;
  const data = new Uint8Array(readFileSync(join(dir, 'data.tyd')));
  const view = scene.panels.main!;
  view.camera = { kind: '2d', plane: 'xy' };
  const layers = view.layers;
  layers[0] = { ...layers[0]!, color: { colormap: 'viridis', parameter: 'eccentricity' }, highlight: { input: 'e' } } as (typeof layers)[0];
  layers.push({ kind: 'axes' } as (typeof layers)[0], { kind: 'grid' } as (typeof layers)[0]);
  const frames = ['rotating-pulsating', 'barycentric-inertial', 'rotating', 'inertial-m1', 'inertial-m2'];
  scene.initial.panels = Object.fromEntries(frames.map((f, i) => [`p${i}`, { panel: 'main', inputs: { frame: f } }]));
  const leaf = (i: number) => ({ kind: 'panel' as const, id: `p${i}` });
  const split = (dir: 'row' | 'col', ratio: number, a: unknown, b: unknown) => ({ kind: 'split', dir, ratio, a, b });
  scene.initial.layout = split(
    'row',
    0.6,
    split('col', 0.66, split('row', 0.5, leaf(0), leaf(1)), leaf(2)),
    split('col', 0.5, leaf(3), leaf(4)),
  ) as Scene['initial']['layout'];
  validate(scene, await Container.parse(data));
  return { scene, data };
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
interface PanelBoxes {
  panel: string;
  body: Box;
  head: Box;
  bars: Box[];
  parts: { title: Box; bar: Box; ends: Box; mark: Box }[];
  labels: { text: string; kind: string; box: Box }[];
}

const PAGE_SCRIPT = `
function measure() {
  const box = (e) => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
  return [...document.querySelector('tycho-viewer').shadowRoot.querySelectorAll('.panel')].map((p, i) => ({
    panel: 'p' + i,
    body: box(p.querySelector('.pbody')),
    head: box(p.querySelector('.pheader')),
    bars: [...p.querySelectorAll('.cbar')].map(box),
    parts: [...p.querySelectorAll('.cbar')].map((c) => ({
      title: box(c.querySelector('.cbar-t')),
      bar: box(c.querySelector('.cbar-g')),
      ends: box(c.querySelector('.cbar-n')),
      mark: box(c.querySelector('.cbar-g i')),
    })),
    labels: [...p.querySelectorAll('.labels > span')].filter((s) => !s.hidden).map((s) => ({
      text: s.textContent,
      kind: s.style.fontSize === '13px' ? 'title' : /^[−\\d.]+$/.test(s.textContent) ? 'tick' : 'body',
      box: box(s),
    })),
  }));
}
addEventListener('tycho-drawn', (e) => {
  e.target.pause();
  window.drawn = measure();
});`;

const overlap = (a: Box, b: Box): boolean => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

describe.skipIf(chromePath === null)('the overlay of a panel', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-layout-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    const { scene, data } = await testScene();
    const block = (kind: string, bytes: Uint8Array) =>
      `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
    writeFileSync(
      join(dir, 'page.html'),
      `<!doctype html><html><head><meta charset="utf-8"><style>
html, body { margin: 0; height: 100%; background: #000; }
tycho-viewer { display: block; width: 100%; height: 100%; }
</style><script>${PAGE_SCRIPT}</script><script src="tycho.js"></script></head><body>
<tycho-viewer minimal theme="dark">${block('scene', new TextEncoder().encode(JSON.stringify(scene)))}${block('data', data)}</tycho-viewer>
</body></html>`,
    );
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  async function open(width: number, height: number): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
  }

  const settled = (index: number | null): Promise<{ first: PanelBoxes[]; now: PanelBoxes[] }> =>
    chrome.evaluate(`(async () => {
      const t0 = Date.now();
      while (!window.drawn) {
        if (Date.now() - t0 > 20000) throw new Error('the viewer was not drawn');
        await new Promise((r) => setTimeout(r, 50));
      }
      await document.fonts.ready;
      const index = ${index};
      if (index !== null) document.querySelector('tycho-viewer').seek(index / 64 * 8);
      let before;
      let now = measure();
      do {
        before = JSON.stringify(now);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        now = measure();
      } while (JSON.stringify(now) !== before);
      return { first: window.drawn, now };
    })()`);

  async function measured(width: number, height: number, index: number): Promise<PanelBoxes[]> {
    await open(width, height);
    return (await settled(index)).now;
  }

  const cache = new Map<string, Promise<PanelBoxes[]>>();
  const boxes = (...at: [width: number, height: number, index: number]): Promise<PanelBoxes[]> => {
    if (!cache.has(String(at))) cache.set(String(at), measured(...at));
    return cache.get(String(at))!;
  };

  const sizes: [number, number][] = [
    [1200, 675],
    [1200, 480],
    [390, 844],
  ];

  it.each(sizes)(
    'keeps every colorbar under the head and inside the panel, at %i by %i',
    async (width, height) => {
      for (const index of [0, 16, 40]) {
        for (const p of await boxes(width, height, index)) {
          for (const b of p.bars) {
            const at = `${p.panel} at frame index ${index}: bar ${JSON.stringify(b)}, head ${JSON.stringify(p.head)}, body ${JSON.stringify(p.body)}`;
            expect(b.top, at).toBeGreaterThanOrEqual(p.head.bottom);
            expect(b.bottom, at).toBeLessThanOrEqual(p.body.bottom);
          }
        }
      }
    },
    60000,
  );

  it.each(sizes)(
    'writes the end numbers of every colorbar on the left of its bar and clear of its marker, under a title over the bar, at %i by %i',
    async (width, height) => {
      let seen = 0;
      for (const p of await boxes(width, height, 16)) {
        p.parts.forEach((c, i) => {
          const at = `${p.panel}: colorbar ${JSON.stringify(c)}, whole ${JSON.stringify(p.bars[i])}`;
          expect(c.bar.right, at).toBeGreaterThanOrEqual(p.bars[i]!.right - 0.5);
          expect(c.ends.right, at).toBeLessThanOrEqual(c.mark.left);
          expect(c.title.bottom, at).toBeLessThanOrEqual(c.bar.top);
          expect(c.title.left < c.bar.right && c.bar.left < c.title.right, at).toBe(true);
          seen++;
        });
      }
      expect(seen).toBeGreaterThan(0);
    },
    60000,
  );

  it.each(sizes)(
    'keeps every tick number clear of the head, at %i by %i',
    async (width, height) => {
      for (const index of [0, 16, 40]) {
        for (const p of await boxes(width, height, index)) {
          for (const l of p.labels.filter((l) => l.kind === 'tick')) {
            const at = `${p.panel} at frame index ${index}: tick ${l.text} at ${JSON.stringify(l.box)}, head ${JSON.stringify(p.head)}`;
            expect(l.box.top, at).toBeGreaterThanOrEqual(p.head.bottom);
          }
        }
      }
    },
    60000,
  );

  it.each(sizes)(
    'keeps tick numbers, axis titles, and body labels clear of the colorbars, at %i by %i',
    async (width, height) => {
      for (const index of [0, 16, 40]) {
        for (const p of await boxes(width, height, index)) {
          for (const l of p.labels) {
            for (const b of p.bars) {
              const at = `${p.panel} at frame index ${index}: ${l.kind} ${l.text} at ${JSON.stringify(l.box)}, bar ${JSON.stringify(b)}`;
              expect(overlap(l.box, b), at).toBe(false);
            }
          }
        }
      }
    },
    60000,
  );

  it.each([
    [1280, 720],
    [390, 844],
  ])(
    'places the body labels clear of the colorbars in the first frame and does not move them afterwards, at %i by %i',
    async (width, height) => {
      await open(width, height);
      const { first, now } = await settled(null);
      const bodies = (panels: PanelBoxes[]) => panels.map((p) => p.labels.filter((l) => l.kind === 'body'));
      expect(bodies(first).flat().length).toBeGreaterThan(0);
      for (const p of first)
        for (const l of p.labels)
          for (const b of p.bars) expect(overlap(l.box, b), `${p.panel}: ${l.text} at ${JSON.stringify(l.box)}, bar ${JSON.stringify(b)}`).toBe(false);
      expect(bodies(first)).toEqual(bodies(now));
      expect(first.map((p) => p.bars)).toEqual(now.map((p) => p.bars));
    },
    60000,
  );
});
