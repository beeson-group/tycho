import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Scene } from '../src/scene';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI)
  throw new Error('the test of the Timeline view button needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const SIZES = [
  { name: 'desktop', width: 1440, height: 900, mobile: false },
  { name: 'phone', width: 390, height: 844, mobile: true },
  { name: 'phone in landscape', width: 844, height: 390, mobile: true },
] as const;

const PLANETS = ['Sun', 'Mercury', 'Venus', 'Earth', 'Mars', 'Jupiter', 'Saturn', 'Uranus', 'Neptune', 'Pluto'];

function page(entries: string[], panels: 1 | 2, attributes: string): string {
  const corpus = join(root, 'spec/conformance/broucke-mini');
  const scene = JSON.parse(readFileSync(join(corpus, 'scene.tys'), 'utf-8')) as Scene;
  scene.title = 'Broucke families';
  scene.panels.main!.camera = { kind: '2d', keyframes: [{ at: 0, center: [0, 0], width: 4 }] };
  scene.overlays = [
    {
      kind: 'legend',
      at: [0.99, 0.99],
      align: 'end',
      baseline: 'bottom',
      columns: 1,
      entries: entries.map((label) => ({ label, marker: { shape: 'disc', color: '#d0a060' } })),
    },
  ];
  if (panels === 2)
    scene.initial = {
      ...scene.initial,
      panels: { p1: { panel: 'main' }, p2: { panel: 'main' } },
      layout: { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'p1' }, b: { kind: 'panel', id: 'p2' } },
    };
  const block = (kind: string, bytes: Uint8Array) =>
    `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; height: 100%; background: #000; font-family: "Helvetica Neue", Arial, sans-serif; }
tycho-viewer { display: block; width: 100%; height: 100%; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark"${attributes}>${block('scene', new TextEncoder().encode(JSON.stringify(scene)))}${block('data', readFileSync(join(corpus, 'data.tyd')))}</tycho-viewer>
</body></html>`;
}

const PAGES = {
  long: page(PLANETS, 1, ''),
  short: page(PLANETS.slice(0, 2), 1, ''),
  split: page(PLANETS, 2, ''),
  kiosk: page(PLANETS, 1, ' kiosk'),
};

describe.skipIf(chromePath === null)('the Timeline view button of a panel', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-follow-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    for (const [name, html] of Object.entries(PAGES)) writeFileSync(join(dir, `${name}.html`), html);
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const CLEAR = `(async () => {
    const frames = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r)); };
    const v = document.querySelector('tycho-viewer');
    const s = v.shadowRoot;
    const out = [];
    for (const collapsed of [false, true]) {
      for (const legend of s.querySelectorAll('tycho-legend')) legend.collapsed = collapsed;
      await frames();
      const box = (e) => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
      const shown = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
      const parts = [
        ...[...s.querySelectorAll('tycho-legend')].map((e) => ['legend', e]),
        ...[...s.querySelectorAll('.cbars > *, .preadout > *, .pheader')].map((e) => [e.className || e.tagName, e]),
        ...(v.toolStrip ? v.toolStrip.toolIds.map((id) => v.toolStrip.button(id)).filter((b) => b && !b.hidden).map((b) => ['tool ' + b.getAttribute('aria-label'), b]) : []),
      ].filter(([, e]) => shown(e));
      const buttons = [...s.querySelectorAll('.pbody .follow')].filter(shown);
      out.push({ collapsed, buttons: buttons.length, panels: Object.keys(v.state.panels).length });
      for (const b of buttons) {
        const a = box(b);
        const panel = box(b.closest('.panel'));
        if (a.left < panel.left || a.right > panel.right || a.top < panel.top || a.bottom > panel.bottom) out.push('the button leaves its panel');
        for (const [name, e] of parts) {
          const c = box(e);
          if (a.left < c.right && c.left < a.right && a.top < c.bottom && c.top < a.bottom) out.push((collapsed ? 'collapsed: ' : 'open: ') + 'the button overlaps ' + name);
        }
      }
    }
    return out;
  })()`;

  for (const size of SIZES)
    for (const name of Object.keys(PAGES) as (keyof typeof PAGES)[])
      it(`is clear of the legend, the readouts, the colorbars, the header, and the tool strip on the ${name} page at the size of a ${size.name}`, async () => {
        await chrome.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: size.mobile });
        await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: size.mobile, maxTouchPoints: 5 });
        await chrome.send('Page.navigate', { url: `file://${join(dir, `${name}.html`)}` });
        await chrome.evaluate(`(async () => {
          const t0 = Date.now();
          while (!document.querySelector('tycho-viewer')?.state) {
            if (Date.now() - t0 > 30000) throw new Error('the viewer did not load');
            await new Promise((r) => setTimeout(r, 50));
          }
          const v = document.querySelector('tycho-viewer');
          localStorage.clear();
          v.pause();
          v.setLegend('p1', [{ id: 'a', label: 'Member', line: {} }, { id: 'b', label: 'Family', line: {} }]);
          for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
          const bodies = [...v.shadowRoot.querySelectorAll('.panel .pbody')];
          const shown = () => [...v.shadowRoot.querySelectorAll('.pbody .follow')].filter((e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden');
          const t1 = Date.now();
          while (shown().length < bodies.length && Date.now() - t1 < 10000) {
            for (const body of bodies) body.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, bubbles: true }));
            await new Promise((r) => setTimeout(r, 300));
          }
        })()`);
        const panels = name === 'split' ? 2 : 1;
        expect(await chrome.evaluate(CLEAR)).toEqual([
          { collapsed: false, buttons: panels, panels },
          { collapsed: true, buttons: panels, panels },
        ]);
      }, 30000);
});
