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
if (chromePath === null && process.env.CI) throw new Error('the phone landscape test needs Google Chrome, which CI provides at /usr/bin/google-chrome');

async function testScene(): Promise<{ scene: Scene; data: Uint8Array }> {
  const dir = join(root, 'spec/conformance/broucke-mini');
  const scene = JSON.parse(readFileSync(join(dir, 'scene.tys'), 'utf-8')) as Scene;
  const data = new Uint8Array(readFileSync(join(dir, 'data.tyd')));
  scene.title = 'Broucke families in the elliptic restricted three-body problem';
  scene.inputs = {
    ...scene.inputs,
    k1: { kind: 'number', min: 0, max: 1, default: 0.5, scope: 'shared' },
    k2: { kind: 'number', min: 0, max: 1, default: 0.5, scope: 'shared' },
  } as Scene['inputs'];
  scene.controls = [
    { kind: 'tabs', input: 'family', label: 'family' },
    { kind: 'tabs', input: 'branch', label: 'branch' },
    { kind: 'slider', input: 'e', label: 'eccentricity', domain: { tags: { family: { input: 'family' }, branch: { input: 'branch' } } } },
    { kind: 'slider', input: 'k1', label: 'k1' },
    { kind: 'slider', input: 'k2', label: 'k2' },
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

describe.skipIf(chromePath === null)('a viewer on a phone in landscape', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-landscape-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    const { scene, data } = await testScene();
    const block = (kind: string, bytes: Uint8Array) =>
      `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
    const write = (name: string, shown: Scene, attributes = '', inside = '') =>
      writeFileSync(
        join(dir, `${name}.html`),
        `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; height: 100%; background: #000; font-family: "Helvetica Neue", Arial, sans-serif; }
tycho-viewer { display: block; width: 100%; height: 100%; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark"${attributes}>${block('scene', new TextEncoder().encode(JSON.stringify(shown)))}${block('data', data)}${inside}</tycho-viewer>
</body></html>`,
      );
    write('page', scene);
    const bare: Scene = { ...scene, title: '', controls: [], readouts: [] };
    const status = '<span slot="status" role="status"></span>';
    write('bare', bare, ' minimal="panels" noexport');
    write('status', bare, ' minimal="panels" noexport', status);
    write('titled', { ...bare, title: scene.title! }, ' minimal="panels" noexport');
    write('slotted', bare, ' minimal="panels" noexport', '<button slot="title">Undo</button>');
    write('controls', { ...bare, controls: scene.controls!.filter((c) => c.kind !== 'playback') }, ' minimal="panels" noexport');
    write('readouts', { ...bare, readouts: scene.readouts! }, ' minimal="panels" noexport');
    write('clock', { ...bare, controls: [{ kind: 'playback' }] }, ' minimal="panels" noexport', status);
    write('footer', bare, ' noexport', status);
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  async function open(width: number, height: number, touch: boolean, page = 'page'): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: touch });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, `${page}.html`)}` });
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

  const PLACES = `[...v.shadowRoot.querySelectorAll('*')].map((e) => { const r = e.getBoundingClientRect(); return e.tagName + '.' + e.className + ' ' + [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 10) / 10).join(' '); })`;
  const settle = `for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r));`;

  for (const page of ['status', 'readouts', 'clock'])
    it(`keeps every part in its place when a value or the text of the status is changed, or the clock is moved, in the page ${page}`, async () => {
      await open(844, 390, true, page);
      const { moved, area } = await chrome.evaluate<{ moved: string[]; area: number[] }>(`(async () => {
        const area = () => v.shadowRoot.querySelector('.panel-area').getBoundingClientRect().width;
        const places = () => ${PLACES}.filter((p) => !/^(SPAN|DIV.end |FOOTER)/.test(p));
        const status = v.querySelector('[slot=status]');
        ${settle}
        const before = places();
        const widths = [area()];
        const moved = [];
        for (const text of ['computing', 'a status with a text that is long', '']) {
          if (status) status.textContent = text;
          v.setInput('e', 0.4 + text.length / 1000);
          v.seek(text.length / 20);
          ${settle}
          widths.push(area());
          moved.push(...places().filter((p, k) => p !== before[k]));
        }
        return { moved, area: widths };
      })()`);
      expect(new Set(area).size).toBe(1);
      expect(moved).toEqual([]);
    }, 60000);
});
