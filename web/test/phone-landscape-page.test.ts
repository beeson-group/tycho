// Tests in a headless Google Chrome the layout of a viewer with five panels on a phone in landscape, at 667 by 375 px with a touch
// screen (#155). The page shows the corpus scene broucke-mini in the layout of the Broucke example, with its controls, a caption
// readout, and playback. The test runs where Chrome is found, and fails in CI when it is not.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Container } from '../src/container';
import type { Scene } from '../src/scene';
import { validate } from '../src/validate';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the phone landscape test needs Google Chrome, which CI provides at /usr/bin/google-chrome');

/** The corpus scene broucke-mini with the title, the controls, the caption readout, and the five panels of the Broucke example. */
async function testScene(): Promise<{ scene: Scene; data: Uint8Array }> {
  const dir = join(root, 'spec/conformance/broucke-mini');
  const scene = JSON.parse(readFileSync(join(dir, 'scene.tys'), 'utf-8')) as Scene;
  const data = new Uint8Array(readFileSync(join(dir, 'data.tyd')));
  scene.title = 'Broucke families in the elliptic restricted three-body problem';
  scene.controls = [
    { kind: 'tabs', input: 'family', label: 'family' },
    { kind: 'tabs', input: 'branch', label: 'branch' },
    { kind: 'slider', input: 'e', label: 'eccentricity', domain: { tags: { family: { input: 'family' }, branch: { input: 'branch' } } } },
    { kind: 'playback' },
  ];
  scene.readouts = [{ place: 'caption', parts: ['e = ', { parameter: 'eccentricity', digits: 4 }, ', mu = ', { attr: 'mu', digits: 6 }] }];
  const shown = (frame: string) => ({ panel: 'main', inputs: { frame } });
  scene.initial = {
    inputs: {},
    clock: { channel: 'true_anomaly' },
    panels: {
      p1: shown('rotating-pulsating'),
      p2: shown('barycentric-inertial'),
      p3: shown('rotating'),
      p4: shown('inertial-m1'),
      p5: shown('inertial-m2'),
    },
    layout: {
      kind: 'split',
      dir: 'row',
      ratio: 0.6,
      a: {
        kind: 'split',
        dir: 'col',
        ratio: 0.66,
        a: { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'p1' }, b: { kind: 'panel', id: 'p2' } },
        b: { kind: 'panel', id: 'p3' },
      },
      b: { kind: 'split', dir: 'col', ratio: 0.5, a: { kind: 'panel', id: 'p4' }, b: { kind: 'panel', id: 'p5' } },
    },
  };
  validate(scene, await Container.parse(data));
  return { scene, data };
}

/** A box in CSS pixels of the page. */
interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

describe.skipIf(chromePath === null)('a viewer on a phone in landscape', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-landscape-'));
    await build({
      entryPoints: [join(root, 'web/src/index.ts')],
      bundle: true,
      format: 'iife',
      globalName: 'tycho',
      outfile: join(dir, 'tycho.js'),
      logLevel: 'error',
    });
    const { scene, data } = await testScene();
    const block = (kind: string, bytes: Uint8Array) =>
      `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
    writeFileSync(
      join(dir, 'page.html'),
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; height: 100%; background: #000; font-family: "Helvetica Neue", Arial, sans-serif; }
tycho-viewer { display: block; width: 100%; height: 100%; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark">${block('scene', new TextEncoder().encode(JSON.stringify(scene)))}${block('data', data)}</tycho-viewer>
</body></html>`,
    );
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  /** Loads the page at `width` by `height` px, with a touch screen or a mouse, and with its stored state dropped. */
  async function open(width: number, height: number, touch: boolean): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: touch });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      while (!document.querySelector('tycho-viewer')?.state) {
        if (Date.now() - t0 > 20000) throw new Error('the viewer did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      window.v = document.querySelector('tycho-viewer');
      v.reset();
      await document.fonts.ready;
      for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
    })()`);
  }

  const box = (sel: string) =>
    `(() => { const r = v.shadowRoot.querySelector('${sel}').getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })()`;

  it('gives at least two thirds of its height to the panel area, and at most a third of each panel to its header', async () => {
    await open(667, 375, true);
    const { viewer, area, panels } = await chrome.evaluate<{ viewer: number; area: number; panels: { id: string; height: number; header: number }[] }>(`({
      viewer: v.getBoundingClientRect().height,
      area: v.shadowRoot.querySelector('.panel-area').getBoundingClientRect().height,
      panels: [...v.shadowRoot.querySelectorAll('.panel')].map((p) => ({
        id: p.dataset.id,
        height: p.getBoundingClientRect().height,
        header: p.querySelector('.pheader').getBoundingClientRect().height,
      })),
    })`);
    expect(panels).toHaveLength(5);
    expect(area / viewer).toBeGreaterThanOrEqual(2 / 3);
    for (const p of panels) expect({ id: p.id, share: p.header / p.height <= 1 / 3 }).toEqual({ id: p.id, share: true });
  }, 60000);

  it('lets every control outside the panel area be scrolled into view and pressed', async () => {
    await open(667, 375, true);
    const unreachable = await chrome.evaluate<string[]>(`(async () => {
      const sr = v.shadowRoot;
      const out = [];
      const viewer = v.getBoundingClientRect();
      for (const c of sr.querySelectorAll('header button, header select, header input, .stats button, footer button, footer select, footer input')) {
        if (c.getClientRects().length === 0 || getComputedStyle(c).opacity === '0') continue;
        c.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        await new Promise((r) => requestAnimationFrame(r));
        const r = c.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        const top = sr.elementFromPoint(x, y);
        const inside = x > viewer.left && x < viewer.right && y > viewer.top && y < viewer.bottom;
        if (!inside || top === null || !(c === top || c.contains(top) || top.contains(c)))
          out.push((c.getAttribute('aria-label') ?? c.textContent.trim()) || c.tagName);
      }
      return out;
    })()`);
    expect(unreachable).toEqual([]);
  }, 60000);

  it('keeps the panel area in place while the controls beside it are scrolled', async () => {
    await open(667, 375, true);
    const before = await chrome.evaluate<Box>(box('.panel-area'));
    const scrolled = await chrome.evaluate<number>(`(async () => {
      v.shadowRoot.querySelector('footer').scrollIntoView({ block: 'end' });
      for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
      return v.shadowRoot.querySelector('.root').scrollTop;
    })()`);
    expect(scrolled).toBeGreaterThan(0);
    // a sticky box at a fractional scroll offset may be placed a fraction of a device pixel away, which the layout shift test allows as well
    const after = await chrome.evaluate<Box>(box('.panel-area'));
    for (const side of ['left', 'top', 'right', 'bottom'] as const) expect(Math.abs(after[side] - before[side])).toBeLessThanOrEqual(0.5);
  }, 60000);

  it('keeps the header above the panel area on a phone in portrait and on a desktop of the same height', async () => {
    for (const [width, height, touch] of [
      [390, 844, true],
      [667, 375, false],
    ] as const) {
      await open(width, height, touch);
      const header = await chrome.evaluate<Box>(box('header'));
      const area = await chrome.evaluate<Box>(box('.panel-area'));
      expect(header.bottom).toBeLessThanOrEqual(area.top + 0.5);
    }
  }, 60000);
});
