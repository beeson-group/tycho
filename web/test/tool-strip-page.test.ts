import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Scene } from '../src/scene';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the tool strip needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const SIZES = [
  { name: 'desktop', width: 1200, height: 675, mobile: false },
  { name: 'phone', width: 390, height: 844, mobile: true },
] as const;
type Size = (typeof SIZES)[number];

function page(attributes: string, extra = '', grid = false, camera?: NonNullable<Scene['panels'][string]>['camera']): string {
  const corpus = join(root, 'spec/conformance/broucke-mini');
  const scene = JSON.parse(readFileSync(join(corpus, 'scene.tys'), 'utf-8')) as Scene;
  scene.title = 'Broucke families';
  if (!(scene.controls ?? []).some((c) => c.kind === 'playback')) scene.controls = [...(scene.controls ?? []), { kind: 'playback' }];
  if (grid) scene.panels.main!.layers.push({ kind: 'grid' });
  if (camera !== undefined) scene.panels.main!.camera = camera;
  scene.initial = {
    ...scene.initial,
    panels: { p1: { panel: 'main', inputs: { frame: 'rotating-pulsating' } }, p2: { panel: 'main', inputs: { frame: 'barycentric-inertial' } } },
    layout: { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'p1' }, b: { kind: 'panel', id: 'p2' } },
  };
  const block = (kind: string, bytes: Uint8Array) =>
    `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; height: 100%; background: #000; font-family: "Helvetica Neue", Arial, sans-serif; }
tycho-viewer { display: block; width: 100%; height: 100%; --tycho-interaction: rgb(0, 128, 255); --tycho-accent: rgb(255, 128, 0); }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark"${attributes}>${block('scene', new TextEncoder().encode(JSON.stringify(scene)))}${block('data', readFileSync(join(corpus, 'data.tyd')))}${extra}</tycho-viewer>
</body></html>`;
}

const PAGES: Record<string, string> = {
  board: page(' board="main"'),
  plain: page(''),
  chosen: page(' board="main" tools="undo redo clear"'),
  none: page(' board="main" tools=""'),
  minimal: page(' board="main" minimal'),
  slotted: page('', '<span slot="status">Converged</span><button slot="action">Optimize</button>'),
  few: page(' tools="reset zoom play"'),
  grid: page(' board="main"', '', true),
  orthographic: page(' board="main"', '', false, { kind: '3d', projection: 'orthographic' }),
  early: page(' board="main"').replace(
    '</body>',
    `<script>const early = document.querySelector('tycho-viewer'); window.before = early.state == null;
early.toolStrip.addTool({ id: 'grid', icon: 'table', label: 'Grid', kind: 'toggle' });</script></body>`,
  ),
};

describe.skipIf(chromePath === null)('the tool strip of a viewer', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-strip-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    for (const [name, html] of Object.entries(PAGES)) writeFileSync(join(dir, `${name}.html`), html);
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  async function open(name: keyof typeof PAGES, s: Size = SIZES[0]): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: s.mobile, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, `${name}.html`)}` });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      while (!document.querySelector('tycho-viewer')?.state) {
        if (Date.now() - t0 > 20000) throw new Error('the viewer did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      window.v = document.querySelector('tycho-viewer');
      localStorage.clear();
      v.pause();
      v.shadowRoot.querySelector('[aria-label="Reset scene"]').click();
      window.tool = (id) => v.toolStrip.button(id);
      window.frames = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); };
      window.used = [];
      v.addEventListener('tycho-tool', (e) => used.push(e.detail));
      await frames();
    })()`);
  }

  const call = <T>(expr: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${expr} })()`);

  it('shows the built-in tools, each with its tooltip, in a vertical toolbar in the top left panel', async () => {
    await open('board');
    expect(
      await call(`const s = v.toolStrip;
      return { panel: s.parentElement.dataset.id, role: s.getAttribute('role'), orientation: s.getAttribute('aria-orientation'), marked: s.hasAttribute('data-tool-strip'),
        tools: s.toolIds.filter((id) => !tool(id).hidden).map((id) => [id, tool(id).getAttribute('aria-label'), tool(id).dataset.tip]) };`),
    ).toEqual({
      panel: 'p1',
      role: 'toolbar',
      orientation: 'vertical',
      marked: true,
      tools: [
        ['pencil', 'Sketch (E)', 'Sketch (E)'],
        ['select', 'Select', 'Select'],
        ['undo', 'Undo', 'Undo'],
        ['redo', 'Redo', 'Redo'],
        ['clear', 'Clear', 'Clear'],
        ['reset', 'Reset views (F)', 'Reset views (F)'],
        ['zoom', 'Zoom to a box', 'Zoom to a box'],
        ['play', 'Play (k)', 'Play (k)'],
      ],
    });
    await open('plain');
    expect(await call(`return v.toolStrip.toolIds.filter((id) => !tool(id).hidden);`)).toEqual(['reset', 'zoom', 'play']);
    await open('chosen');
    expect(await call(`return v.toolStrip.toolIds.filter((id) => !tool(id).hidden);`)).toEqual(['undo', 'redo', 'clear']);
    await open('none');
    expect(await call(`return [v.toolStrip.hidden, v.toolStrip.getClientRects().length];`)).toEqual([true, 0]);
  }, 60000);

  it('draws the pressed pencil, Select, and Play in the color of interaction, and never in the accent', async () => {
    await open('board');
    const colors = () => call<string[]>(`await frames(); return ['pencil', 'select', 'play'].map((id) => getComputedStyle(tool(id)).color);`);
    const [pencil, select, play] = await colors();
    expect([pencil, play]).not.toContain('rgb(0, 128, 255)');
    expect(select).not.toBe('rgb(0, 128, 255)');
    await call(`tool('pencil').click(); tool('select').click(); tool('play').click();`);
    expect(await colors()).toEqual(['rgb(0, 128, 255)', 'rgb(0, 128, 255)', 'rgb(0, 128, 255)']);
    expect(await call(`return ['pencil', 'select', 'play'].map((id) => tool(id).getAttribute('aria-pressed'));`)).toEqual(['true', 'true', 'true']);
  }, 30000);

  it('closes the tooltip of a tool when the tool is clicked or tapped, and never opens it by the click or the tap', async () => {
    for (const s of SIZES) {
      await open('board', s);
      const at = await call<{ x: number; y: number }>(
        `const r = tool('zoom').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };`,
      );
      if (s.mobile) {
        await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
        await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
        await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', clickCount: 1 });
        await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button: 'left', clickCount: 1 });
      }
      expect(await call(`await frames(); return [tool('zoom').getAttribute('aria-pressed'), document.getElementById('tycho-tip')?.hidden ?? true];`)).toEqual([
        'true',
        true,
      ]);
    }
  }, 60000);

  it('disables Undo, Redo, and Clear in place while there is nothing to undo, redo, or clear, and calls the board of the viewer', async () => {
    await open('board');
    const state = () => call<boolean[]>(`await frames(1); return ['undo', 'redo', 'clear'].map((id) => tool(id).disabled);`);
    expect(await state()).toEqual([true, true, true]);
    await call(`v.addSketch('p1', [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], { controlPoints: true }); v.markSketchHistory('p1');`);
    expect(await state()).toEqual([false, true, false]);
    await call(`tool('undo').click();`);
    expect([await state(), await call(`return v.sketches.p1.length;`)]).toEqual([[true, false, true], 0]);
    await call(`tool('redo').click();`);
    expect([await state(), await call(`return v.sketches.p1.length;`)]).toEqual([[false, true, false], 1]);
    await call(`tool('clear').click();`);
    expect(await call(`return v.sketches.p1.length;`)).toBe(0);
  }, 30000);

  it('keeps a built-in tool that the page disables disabled through the changes of the board, until the page enables it', async () => {
    await open('board');
    const state = () => call<boolean[]>(`await frames(1); return ['undo', 'redo', 'clear'].map((id) => tool(id).disabled);`);
    await call(`v.toolStrip.setDisabled('clear', true);`);
    await call(`v.addSketch('p1', [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], { controlPoints: true }); v.markSketchHistory('p1');`);
    expect(await state()).toEqual([false, true, true]);
    await call(`tool('undo').click(); tool('redo').click();`);
    expect(await state()).toEqual([false, true, true]);
    await call(`v.toolStrip.setDisabled('clear', false); v.toolStrip.setDisabled('undo', true);`);
    expect(await state()).toEqual([true, true, false]);
    await call(`v.toolStrip.setDisabled('undo', false); tool('undo').click();`);
    expect(await state()).toEqual([true, false, true]);
  }, 30000);

  for (const s of SIZES) {
    it(`makes a strip of three tools as tall as its three tools, on a ${s.name}`, async () => {
      await open('few', s);
      expect(
        await call(
          `await frames(); const r = v.toolStrip.getBoundingClientRect(); return [v.toolStrip.toolIds.filter((id) => !tool(id).hidden), r.width, r.height];`,
        ),
      ).toEqual([['reset', 'zoom', 'play'], 28 + 8, 3 * 28 + 2 * 3 + 8]);
    }, 30000);
  }

  it('places a tool that the page adds before the scene is loaded after the built-in tools', async () => {
    await open('early');
    expect(await call(`return [before, v.toolStrip.toolIds.filter((id) => !tool(id).hidden)];`)).toEqual([
      true,
      ['pencil', 'select', 'undo', 'redo', 'clear', 'reset', 'zoom', 'play', 'grid'],
    ]);
  }, 30000);

  for (const s of SIZES) {
    it(`keeps the tick labels and the axis titles of a 2d panel clear of the strip, and moves none when a tool is shown or hidden, on a ${s.name}`, async () => {
      await open('grid', s);
      const look = `await frames(4);
        const strip = v.toolStrip.getBoundingClientRect();
        const labels = [...v.shadowRoot.querySelectorAll('.panel[data-id="p1"] .labels > span')].filter((e) => !e.hidden && e.getBoundingClientRect().width > 0);
        const box = (e) => { const r = e.getBoundingClientRect(); return [e.textContent, Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]; };
        return { tools: v.toolStrip.toolIds.filter((id) => !tool(id).hidden).length, labels: labels.map(box),
          over: labels.filter((e) => { const r = e.getBoundingClientRect(); return r.left < strip.right && r.right > strip.left && r.top < strip.bottom && r.bottom > strip.top; }).map(box) };`;
      type Look = { tools: number; labels: (string | number)[][]; over: (string | number)[][] };
      const before = await call<Look>(look);
      expect(before.tools).toBeGreaterThanOrEqual(7);
      expect(before.labels.length).toBeGreaterThan(2);
      expect(before.over).toEqual([]);
      await call(`v.toolStrip.setShown('zoom', false);`);
      const hidden = await call<Look>(look);
      expect(hidden.tools).toBe(before.tools - 1);
      expect(hidden.labels).toEqual(before.labels);
      await call(`v.toolStrip.setShown('zoom', true);`);
      expect((await call<Look>(look)).labels).toEqual(before.labels);
    }, 60000);

    it(`covers the tick labels behind the legend of the page, on a ${s.name}`, async () => {
      await open('grid', s);
      await call(`v.setLegend('p1', [
        { id: 'sketch', label: 'Sketch', line: { color: 'rgb(0, 128, 255)', width: 2 } },
        { id: 'orbit', label: 'Orbit', line: { color: 'var(--fg)', width: 2 } },
        { id: 'family', label: 'Catalog family, Distant retrograde, #765', line: { color: '#808080', dash: [4, 3] } },
      ]); await frames(4);`);
      const behind = await call<{ x: number; y: number; width: number; height: number }[]>(`
        const box = v.shadowRoot.querySelector('.panel[data-id="p1"] .preadout > tycho-legend').getBoundingClientRect();
        window.behind = [...v.shadowRoot.querySelectorAll('.panel[data-id="p1"] .labels > span')].filter((e) => {
          const r = e.getBoundingClientRect();
          return r.width > 0 && r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom;
        });
        return behind.map((e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; });`);
      expect(behind.length).toBeGreaterThan(0);
      const shot = async (clip: (typeof behind)[number]) =>
        ((await chrome.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } })) as { data: string }).data;
      for (const [i, clip] of behind.entries()) {
        const shown = await shot(clip);
        await call(`behind[${i}].style.visibility = 'hidden'; await frames(1);`);
        const hidden = await shot(clip);
        await call(`behind[${i}].style.visibility = ''; await frames(1);`);
        expect(shown === hidden, `the tick label ${i} is seen through the legend`).toBe(true);
      }
    }, 60000);
  }

  it('plays and pauses the clock with one button of two states, the one Play of the page', async () => {
    await open('plain');
    expect(await call(`return v.shadowRoot.querySelectorAll('footer [aria-label^="Play ("], footer [aria-label^="Pause ("]').length;`)).toBe(0);
    await call(`tool('play').click();`);
    expect(await call(`return [v.playing, tool('play').getAttribute('aria-label'), tool('play').getAttribute('aria-pressed')];`)).toEqual([
      true,
      'Pause (k)',
      'true',
    ]);
    await call(`tool('play').click();`);
    expect(await call(`return [v.playing, tool('play').getAttribute('aria-label')];`)).toEqual([false, 'Play (k)']);
  }, 30000);

  it('adds a tool of the page, sends tycho-tool for each use, and switches a toggle back when the event is cancelled', async () => {
    await open('plain');
    await call(`v.toolStrip.addTool({ id: 'grid', icon: 'table', label: 'Grid', kind: 'toggle' });
      v.toolStrip.addTool({ id: 'go', icon: 'play', label: 'Go' });`);
    expect(await call(`return v.toolStrip.toolIds.slice(-2);`)).toEqual(['grid', 'go']);
    await call(`tool('grid').click(); tool('go').click();`);
    expect(await call(`return [used, tool('grid').getAttribute('aria-pressed')];`)).toEqual([
      [
        { id: 'grid', pressed: true },
        { id: 'go', pressed: null },
      ],
      'true',
    ]);
    await call(`v.addEventListener('tycho-tool', (e) => e.preventDefault(), { once: true }); tool('grid').click();`);
    expect(await call(`return tool('grid').getAttribute('aria-pressed');`)).toBe('true');
    await call(`v.addEventListener('tycho-tool', (e) => e.preventDefault(), { once: true }); tool('play').click();`);
    expect(await call(`return v.playing;`)).toBe(false);
  }, 30000);

  it('moves the focus along the strip with the arrow keys', async () => {
    await open('board');
    await call(`tool('reset').focus();
      tool('reset').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, composed: true }));`);
    expect(await call(`return v.toolStrip.shadowRoot.activeElement?.dataset.tool;`)).toBe('zoom');
  }, 30000);

  it('keeps only the frame handle in the panel headers of a minimal viewer, and its tool strip', async () => {
    await open('minimal');
    expect(
      await call(`const shown = (e) => !!e && e.getClientRects().length > 0;
      return [...v.shadowRoot.querySelectorAll('.pheader')].map((h) => [...h.querySelectorAll('.handle, .t, .cam, .icon, .add')].filter(shown).map((e) => e.className));`),
    ).toEqual([['handle'], ['handle']]);
    expect(await call(`return v.toolStrip.getClientRects().length > 0;`)).toBe(true);
  }, 30000);

  it('puts the status and the main action of a page at the right end of the footer', async () => {
    await open('slotted');
    const got = await call<{ shown: boolean; right: number; footer: number }>(`const end = v.shadowRoot.querySelector('footer > .end');
      const action = document.querySelector('[slot=action]').getBoundingClientRect();
      return { shown: !end.hidden && action.width > 0, right: Math.round(action.right), footer: Math.round(v.shadowRoot.querySelector('footer').getBoundingClientRect().right) };`);
    expect(got.shown).toBe(true);
    expect(got.footer - got.right).toBeLessThan(24);
  }, 30000);

  it('centers an orthographic 3d panel on the center of an off-center box', async () => {
    await open('orthographic');
    const box = await call<{ x0: number; y0: number; x1: number; y1: number; nx: number; ny: number }>(`
      const r = v.shadowRoot.querySelector('.panel[data-id="p1"] .pbody').getBoundingClientRect();
      const b = { x0: r.left + r.width * 0.6, y0: r.top + r.height * 0.2, x1: r.left + r.width * 0.85, y1: r.top + r.height * 0.4 };
      return { ...b, nx: (b.x0 + b.x1 - 2 * r.left) / r.width - 1, ny: 1 - (b.y0 + b.y1 - 2 * r.top) / r.height };`);
    const point = `const p = v.renderer.panels.get('p1'), cam = p.camera;`;
    expect(await call(`${point} return cam.isOrthographicCamera;`)).toBe(true);
    await call(`${point}
      const at = new cam.position.constructor(${box.nx}, ${box.ny}, 0).unproject(cam);
      const toward = p.controls.target.clone().sub(cam.position).normalize();
      window.picked = at.addScaledVector(toward, p.controls.target.clone().sub(at).dot(toward));`);
    await call(`tool('zoom').click(); await frames();`);
    await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x0, y: box.y0, button: 'left', buttons: 1, clickCount: 1 });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x1, y: box.y1, button: 'left', buttons: 1 });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x1, y: box.y1, button: 'left', buttons: 0, clickCount: 1 });
    const ndc = await call<number[]>(`await frames(); ${point} cam.updateMatrixWorld(); const q = picked.clone().project(cam); return [q.x, q.y];`);
    expect(Math.hypot(ndc[0]!, ndc[1]!)).toBeLessThan(0.02);
  }, 30000);

  for (const s of SIZES) {
    it(`zooms a panel to a dragged box, brings the tool before it back, cancels at Escape, and is undone by Reset views, on a ${s.name}`, async () => {
      await open('board', s);
      const view = () => call<{ x0: number; x1: number; y0: number; y1: number }>(`return v.panelView('p1');`);
      const before = await view();
      const box = await call<{
        x0: number;
        y0: number;
        x1: number;
        y1: number;
      }>(`const r = v.shadowRoot.querySelector('.panel[data-id="p1"] .pbody').getBoundingClientRect();
        return { x0: r.left + r.width * 0.45, y0: r.top + r.height * 0.4, x1: r.left + r.width * 0.75, y1: r.top + r.height * 0.6 };`);
      await call(`tool('pencil').click(); tool('zoom').click(); await frames();`);
      expect(await call(`return [tool('zoom').getAttribute('aria-pressed'), tool('pencil').getAttribute('aria-pressed')];`)).toEqual(['true', 'true']);
      if (s.mobile) {
        await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x0, y: box.y0, id: 0 }] });
        await chrome.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: box.x1, y: box.y1, id: 0 }] });
        await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x0, y: box.y0, button: 'left', buttons: 1, clickCount: 1 });
        await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x1, y: box.y1, button: 'left', buttons: 1 });
        await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x1, y: box.y1, button: 'left', buttons: 0, clickCount: 1 });
      }
      await call(`await frames();`);
      const zoomed = await view();
      expect(zoomed.x1 - zoomed.x0).toBeLessThan(0.6 * (before.x1 - before.x0));
      expect(
        await call(`return [tool('zoom').getAttribute('aria-pressed'), tool('pencil').getAttribute('aria-pressed'), v.sketches.p1?.length ?? 0];`),
      ).toEqual(['false', 'true', 0]);
      await call(`tool('zoom').click(); await frames();
        v.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true })); await frames();`);
      expect(await call(`return [tool('zoom').getAttribute('aria-pressed'), !!v.shadowRoot.querySelector('.zoomveil')];`)).toEqual(['false', false]);
      await call(`tool('reset').click(); await frames(4);`);
      const back = await view();
      expect(back.x1 - back.x0).toBeCloseTo(before.x1 - before.x0, 6);
    }, 30000);
  }
});
