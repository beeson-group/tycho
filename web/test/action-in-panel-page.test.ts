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
  throw new Error('the test of the action in the panel needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const SIZES = [
  { name: 'a wide desktop', width: 1707, height: 960, mobile: false },
  { name: 'a desktop', width: 1100, height: 800, mobile: false },
  { name: 'an upright phone', width: 390, height: 844, mobile: true },
  { name: 'a phone held sideways', width: 844, height: 390, mobile: true },
] as const;
type Size = (typeof SIZES)[number];

const LAYOUTS = {
  one: { kind: 'panel', id: 'p1' },
  'side by side': { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'p1' }, b: { kind: 'panel', id: 'p2' } },
  stacked: { kind: 'split', dir: 'column', ratio: 0.5, a: { kind: 'panel', id: 'p1' }, b: { kind: 'panel', id: 'p2' } },
} as const;
type Layout = keyof typeof LAYOUTS;

const corpus = join(root, 'spec/conformance/broucke-mini');

function scene(layout: Layout, clock: boolean): Scene {
  const s = JSON.parse(readFileSync(join(corpus, 'scene.tys'), 'utf-8')) as Scene;
  s.title = 'Broucke families';
  const main = s.panels.main!;
  main.layers[0] = { ...main.layers[0], color: { channel: 'rho', colormap: 'viridis' } } as (typeof main.layers)[number];
  main.layers.push({ kind: 'grid' });
  s.readouts = [{ place: 'panel', parts: ['e = ', { input: 'e', decimals: 4 }] }];
  if (clock) s.controls = [{ kind: 'playback' }];
  s.initial = { ...s.initial, panels: { p1: { panel: 'main' }, p2: { panel: 'main' } }, layout: LAYOUTS[layout] as Scene['initial']['layout'] };
  if (layout === 'one') delete (s.initial.panels as Record<string, unknown>).p2;
  return s;
}

function page(layout: Layout, attributes = 'minimal'): string {
  const block = (kind: string, bytes: Uint8Array) =>
    `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
  const data = readFileSync(join(corpus, 'data.tyd'));
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; height: 100%; background: #000; font-family: "Helvetica Neue", Arial, sans-serif; }
tycho-viewer { display: block; width: 100%; height: 100%; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark" ${attributes}>${block('scene', new TextEncoder().encode(JSON.stringify(scene(layout, false))))}${block('data', data)}<span slot="status" role="status"></span><button slot="action" type="button">Propagate</button></tycho-viewer>
<script>
window.scenes = { clockless: ${JSON.stringify(JSON.stringify(scene(layout, false)))}, clocked: ${JSON.stringify(JSON.stringify(scene(layout, true)))} };
window.bytes = Uint8Array.from(atob('${data.toString('base64')}'), (c) => c.charCodeAt(0));
</script></body></html>`;
}

const LOOK = `
const sr = v.shadowRoot;
const rect = (e) => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
const action = document.querySelector('[slot=action]');
const status = document.querySelector('[slot=status]');
const end = action.assignedSlot.parentElement;
const footer = sr.querySelector('footer');
const hosts = [...sr.querySelectorAll('.panel')].filter((e) => e.getClientRects().length > 0).map((e) => ({ id: e.dataset.id, ...rect(e) }));
const last = hosts.reduce((a, b) => (b.bottom > a.bottom + 0.5 || (Math.abs(b.bottom - a.bottom) <= 0.5 && b.left < a.left) ? b : a));
const lastHost = sr.querySelector('.panel[data-id="' + last.id + '"]');
const legend = lastHost.querySelector('.preadout > tycho-legend');
const box = rect(end);
const overlaps = (a, b) => a.width > 0 && b.width > 0 && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
const others = [...lastHost.querySelectorAll('.preadout > *, .cbar, .follow, tycho-tool-strip, .pheader')]
  .map((e) => [e.localName + '.' + e.className, e])
  .filter(([, e]) => e.getClientRects().length > 0);
const inside = (a, b) => a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;
return {
  footer: footer.getClientRects().length > 0 && rect(footer).height > 0,
  inPanel: end.parentElement !== footer && inside(rect(end), rect(lastHost)),
  opaque: getComputedStyle(status).backgroundColor.startsWith('rgb(') && Number(getComputedStyle(end).zIndex) > Number(getComputedStyle(lastHost.querySelector('.labels')).zIndex),
  host: last,
  hosts,
  box,
  action: rect(action),
  status: rect(status),
  viewer: rect(v),
  legend: legend === null ? null : rect(legend),
  under: [...lastHost.querySelectorAll('.labels > span')]
    .filter((e) => !e.hidden && e.style.display !== 'none' && getComputedStyle(e).visibility !== 'hidden' && e.getClientRects().length > 0)
    .filter((e) => [action, status].some((p) => p.textContent !== '' && overlaps(rect(e), rect(p))))
    .map((e) => e.textContent),
  covered: others.filter(([, e]) => overlaps(rect(e), box)).map(([name]) => name),
};`;

type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number };
type Look = {
  footer: boolean;
  inPanel: boolean;
  opaque: boolean;
  host: Box & { id: string };
  hosts: Box[];
  box: Box;
  action: Box;
  status: Box;
  viewer: Box;
  legend: Box | null;
  covered: string[];
  under: string[];
};

const LEGEND = `[
  { id: 'sketch', label: 'Sketch', line: { color: 'rgb(0, 128, 255)', width: 2 } },
  { id: 'orbit', label: 'Orbit', line: { color: 'var(--fg)', width: 2 } },
  { id: 'family', label: 'Catalog family, Distant retrograde, #765', line: { color: '#808080', dash: [4, 3] } },
]`;

describe.skipIf(chromePath === null)('the status and the action of a viewer without other parts in its footer', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-action-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    for (const layout of Object.keys(LAYOUTS) as Layout[]) writeFileSync(join(dir, `${layout.replace(/ /g, '-')}.html`), page(layout));
    writeFileSync(join(dir, 'kiosk.html'), page('side by side', 'minimal kiosk'));
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const call = <T>(expr: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${expr} })()`);

  async function open(layout: Layout | 'kiosk', s: Size): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: s.mobile, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, `${layout.replace(/ /g, '-')}.html`)}` });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      while (!document.querySelector('tycho-viewer')?.state) {
        if (Date.now() - t0 > 20000) throw new Error('the viewer did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      window.v = document.querySelector('tycho-viewer');
      v.pause();
      window.frames = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); };
      await document.fonts.ready;
      await frames(4);
    })()`);
  }

  const look = () => call<Look>(`await frames(4); ${LOOK}`);

  for (const s of SIZES)
    for (const layout of Object.keys(LAYOUTS) as Layout[]) {
      it(`has no footer row and shows the action at the bottom right of the first panel of the bottom row, covering nothing, with ${layout === 'one' ? 'one panel' : `two panels ${layout}`}, on ${s.name}`, async () => {
        await open(layout, s);
        await call(
          `v.setLegend(v.shadowRoot.querySelector('.panel').dataset.id, ${LEGEND}); for (const p of Object.keys(v.state.panels)) v.setLegend(p, ${LEGEND});`,
        );
        const got = await look();
        expect(got.footer, 'the footer takes no row').toBe(false);
        expect(Math.max(...got.hosts.map((h) => h.bottom)), 'the panels reach the bottom of the viewer').toBeCloseTo(got.viewer.bottom, 0);
        expect(got.inPanel, 'the status and the action lie in the first panel of the bottom row').toBe(true);
        expect(got.host.right - got.box.right, 'the box keeps the inset of the legend from the right edge').toBeCloseTo(8, 0);
        expect(got.box.left).toBeGreaterThanOrEqual(got.host.left + 8 - 0.5);
        expect(got.action.right).toBeLessThanOrEqual(got.box.right + 0.5);
        expect(got.action.bottom).toBeLessThanOrEqual(got.host.bottom - 6 + 0.5);
        const lifted = got.legend !== null && got.box.bottom <= got.legend.top - 6 + 0.5;
        if (!lifted) expect(got.host.bottom - got.box.bottom, 'the box keeps the inset of the legend from the bottom edge, or sits above it').toBeCloseTo(6, 0);
        if (got.legend !== null && got.legend.right + 8 + 200 > got.host.right - 8)
          expect(lifted, 'the box sits above a legend that leaves too little room beside it').toBe(true);
        expect(got.covered, 'the box covers no legend, readout, colorbar, panel header, or tool strip').toEqual([]);
        expect(got.under, 'the tick labels under the action are hidden').toEqual([]);
        expect(got.opaque, 'the box covers the tick labels behind it as the legend does').toBe(true);

        const places = `const shown = [...v.shadowRoot.querySelectorAll('.panel, .preadout, .cbar, tycho-tool-strip, .pheader')].filter((e) => e.getClientRects().length > 0);
          const action = document.querySelector('[slot=action]').getBoundingClientRect();
          const end = document.querySelector('[slot=action]').assignedSlot.parentElement.getBoundingClientRect();
          return [...shown.map((e) => { const r = e.getBoundingClientRect(); return [e.className, r.left, r.top, r.width, r.height].join(' '); }),
            ['action', action.left, action.top, action.width, action.height].join(' '), ['box', end.left, end.right, end.top, end.bottom].join(' ')];`;
        const before = await call<string[]>(`await frames(2); ${places}`);
        await call(`document.querySelector('[slot=status]').textContent = 'Converged after 12 iterations'; await frames(4);`);
        expect(await call<string[]>(places), 'the status says something without moving a part').toEqual(before);
        const said = await look();
        expect(said.covered).toEqual([]);
        expect(said.under, 'the tick labels under the status and the action are hidden').toEqual([]);
        await call(`document.querySelector('[slot=action]').disabled = true; await frames(4);`);
        expect(await call<string[]>(places), 'the action is disabled without moving a part').toEqual(before);
        await call(`document.querySelector('[slot=action]').textContent = 'Propagating'; await frames(4);`);
        expect(
          (await call<string[]>(places)).filter((p) => !p.startsWith('action')),
          'the action is relabeled without moving another part',
        ).toEqual(before.filter((p) => !p.startsWith('action')));
        await call(`document.querySelector('[slot=action]').textContent = 'Propagate'; await frames(4);`);
        await call(`document.querySelector('[slot=status]').textContent = ''; document.querySelector('[slot=action]').disabled = false; await frames(4);`);
        expect(await call<string[]>(places), 'the status is cleared without moving a part').toEqual(before);
      }, 60000);
    }

  for (const s of [SIZES[0], SIZES[2]])
    it(`moves the status and the action back to the end of the footer for a scene with a clock, and into the panel again, on ${s.name}`, async () => {
      await open('side by side', s);
      const clockless = await look();
      await call(`await v.load(scenes.clocked, bytes);`);
      const clocked = await look();
      expect(clocked.footer).toBe(true);
      expect(clocked.inPanel).toBe(false);
      expect(
        await call<boolean>(
          `const end = document.querySelector('[slot=action]').assignedSlot.parentElement; return end.parentElement === v.shadowRoot.querySelector('footer');`,
        ),
      ).toBe(true);
      expect(clocked.action.bottom).toBeGreaterThan(Math.max(...clocked.hosts.map((h) => h.bottom)));
      await call(`await v.load(scenes.clockless, bytes);`);
      const again = await look();
      expect(again.footer).toBe(false);
      expect(again.inPanel).toBe(true);
      expect(again.action).toEqual(clockless.action);
    }, 60000);

  it('stops observing the size of a status that left its slot', async () => {
    await open('side by side', SIZES[0]);
    const left = await call<boolean>(`
      const status = document.querySelector('[slot=status]');
      const dropped = [];
      const unobserve = ResizeObserver.prototype.unobserve;
      ResizeObserver.prototype.unobserve = function (e) { dropped.push(e); return unobserve.call(this, e); };
      status.removeAttribute('slot');
      await frames(4);
      ResizeObserver.prototype.unobserve = unobserve;
      status.setAttribute('slot', 'status');
      await frames(4);
      return dropped.includes(status);`);
    expect(left).toBe(true);
  }, 60000);

  it('hides the box in kiosk mode, keeps role="status" of the status, and focuses the action after the panels', async () => {
    await open('side by side', SIZES[0]);
    const seen = await call<{ role: string | null; live: boolean; order: string[] }>(`
      const status = document.querySelector('[slot=status]');
      const action = document.querySelector('[slot=action]');
      const focusables = [...v.shadowRoot.querySelectorAll('.panel canvas[tabindex], .panel [tabindex="0"], .panel button, slot[name=action]')];
      const order = focusables.map((e) => e.localName === 'slot' ? 'action' : 'panel');
      return { role: status.getAttribute('role'), live: status.assignedSlot !== null, order };`);
    expect(seen.role).toBe('status');
    expect(seen.live).toBe(true);
    expect(seen.order.at(-1), 'the action comes after the parts of the panels').toBe('action');
    await open('kiosk', SIZES[0]);
    expect(await call<number>(`return document.querySelector('[slot=action]').getClientRects().length;`), 'the box is hidden in kiosk mode').toBe(0);
  }, 60000);
});
