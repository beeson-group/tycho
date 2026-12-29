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
  titled: page('', '<button slot="title" style="width: 28px; height: 28px">M</button>'),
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
        ['zoom', 'Zoom to rectangle (right click)', 'Zoom to rectangle (right click)'],
      ],
    });
    await open('plain');
    expect(await call(`return v.toolStrip.toolIds.filter((id) => !tool(id).hidden);`)).toEqual(['reset', 'zoom']);
    await open('chosen');
    expect(await call(`return v.toolStrip.toolIds.filter((id) => !tool(id).hidden);`)).toEqual(['undo', 'redo', 'clear']);
    await open('none');
    expect(await call(`return [v.toolStrip.hidden, v.toolStrip.getClientRects().length];`)).toEqual([true, 0]);
  }, 60000);

  it('fills a pressed tool with the color of the text, with its icon in the color of the background, also under the pointer, in both themes', async () => {
    await open('board');
    const IDS = `['pencil', 'select', 'zoom']`;
    const looks = () =>
      call<{ tools: [string, string][]; fg: string; bg: string; places: string }>(`await frames();
        const probe = document.createElement('i'); document.body.append(probe);
        const as = (name) => { probe.style.color = v.style.getPropertyValue(name); return getComputedStyle(probe).color; };
        const out = { tools: ${IDS}.map((id) => [getComputedStyle(tool(id)).backgroundColor, getComputedStyle(tool(id)).color]), fg: as('--fg'), bg: as('--bg'),
          places: JSON.stringify([...v.toolStrip.shadowRoot.querySelectorAll('button'), ...v.shadowRoot.querySelectorAll('.pheader, footer')].map((e) => e.getBoundingClientRect())) };
        probe.remove(); return out;`);
    for (const theme of ['dark', 'light']) {
      await call(`v.setAttribute('theme', '${theme}');`);
      const before = await looks();
      expect(
        before.tools.map(([fill]) => fill),
        theme,
      ).toEqual(Array.from({ length: 3 }, () => 'rgba(0, 0, 0, 0)'));
      await call(`for (const id of ${IDS}) tool(id).click();`);
      const at = await call<{ x: number; y: number }>(
        `const r = tool('zoom').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };`,
      );
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
      const after = await looks();
      expect(after.tools, theme).toEqual(Array.from({ length: 3 }, () => [after.fg, after.bg]));
      expect(after.places, theme).toBe(before.places);
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
      await call(`for (const id of ${IDS}) tool(id).click();`);
    }
  }, 30000);

  it('displays the focus as a ring in the color of the text that stands off the control', async () => {
    await open('plain');
    const rings = await call<Record<string, [string, string, number]>>(`const clock = v.shadowRoot.querySelector('footer tycho-clock').shadowRoot;
      const parts = { tool: tool('zoom'), play: clock.querySelector('button'), scrub: clock.querySelector('input'), export: v.shadowRoot.querySelector('footer .disclose') };
      return Object.fromEntries(Object.entries(parts).map(([name, part]) => { part.focus(); const s = getComputedStyle(part);
        return [name, [s.outlineStyle + ' ' + s.outlineWidth, s.outlineColor, parseFloat(s.outlineOffset)]]; }));`);
    const fg = await call<string>(`return getComputedStyle(v).color;`);
    for (const [name, [line, color, offset]] of Object.entries(rings)) {
      expect([line, color], name).toEqual(['solid 2px', fg]);
      expect(offset, name).toBeGreaterThan(0);
    }
  }, 30000);

  it('closes the tooltip of a tool when the tool is clicked or tapped, and never opens it by the click or the tap', async () => {
    for (const s of SIZES) {
      await open('board', s);
      const at = await call<{ x: number; y: number }>(
        `const r = tool('zoom').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };`,
      );
      if (s.mobile) {
        await chrome.touchTap(at.x, at.y);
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
    it(`makes a strip of two tools as tall as its two tools, on a ${s.name}`, async () => {
      await open('few', s);
      expect(
        await call(
          `await frames(); const r = v.toolStrip.getBoundingClientRect(); return [v.toolStrip.toolIds.filter((id) => !tool(id).hidden), r.width, r.height];`,
        ),
      ).toEqual([['reset', 'zoom'], 28 + 8, 2 * 28 + 3 + 8]);
    }, 30000);
  }

  it('places a tool that the page adds before the scene is loaded after the built-in tools', async () => {
    await open('early');
    expect(await call(`return [before, v.toolStrip.toolIds.filter((id) => !tool(id).hidden)];`)).toEqual([
      true,
      ['pencil', 'select', 'undo', 'redo', 'clear', 'reset', 'zoom', 'grid'],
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
      ]);
      const legend = v.shadowRoot.querySelector('.panel[data-id="p1"] .preadout > tycho-legend');
      if (legend.collapsed) legend.shadowRoot.querySelector('.head').click();
      await frames(4);`);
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

  it('keeps the collapsed and the open legend of the page below the strip in a viewer 380 px high on a phone', async () => {
    await open('grid', SIZES[1]);
    const seen = await call<{ strip: number; collapsed: number; open: number }>(`v.style.height = '380px';
      await frames(4);
      v.setLegend('p1', ['Sketch', 'Orbit', 'Catalog family', 'Bifurcation'].map((label, i) => ({ id: 'e' + i, label, line: { color: 'var(--fg)', width: 2 } })));
      await frames(4);
      const legend = v.shadowRoot.querySelector('.panel[data-id="p1"] .preadout > tycho-legend');
      const top = () => Math.round(legend.getBoundingClientRect().top);
      const collapsed = top();
      legend.shadowRoot.querySelector('.head').click();
      await frames(4);
      return { strip: Math.round(v.toolStrip.getBoundingClientRect().bottom), collapsed, open: top() };`);
    expect(seen.collapsed).toBeGreaterThanOrEqual(seen.strip);
    expect(seen.open).toBeGreaterThanOrEqual(seen.strip);
  }, 30000);

  it('ends the strip above the collapsed and the open legend of the page in a viewer 460 px high on a phone, in one more column where it does not fit', async () => {
    await open('grid', SIZES[1]);
    const seen = await call<{ strip: number; top: number; width: number }[]>(`v.style.height = '460px';
      await frames(4);
      v.setLegend('p1', ['Sketch', 'Orbit', 'Catalog family', 'Bifurcation'].map((label, i) => ({ id: 'e' + i, label, line: { color: 'var(--fg)', width: 2 } })));
      await frames(4);
      const legend = v.shadowRoot.querySelector('.panel[data-id="p1"] .preadout > tycho-legend');
      const seen = () => ({ strip: v.toolStrip.getBoundingClientRect().bottom, top: legend.getBoundingClientRect().top, width: v.toolStrip.offsetWidth });
      const collapsed = seen();
      legend.shadowRoot.querySelector('.head').click();
      await frames(4);
      return [collapsed, seen()];`);
    for (const { strip, top } of seen) expect(strip).toBeLessThanOrEqual(top);
    expect(seen[1]!.width).toBeGreaterThan(seen[0]!.width);
  }, 30000);

  it('leaves Play out of the strip, and takes a page that still names play in tools or calls the strip with it without an error', async () => {
    await open('few');
    expect(
      await call(`v.toolStrip.setDisabled('play', true); v.toolStrip.setPressed('play', true); v.toolStrip.setIcon('play', 'pause', 'Pause');
      return [v.toolStrip.toolIds.filter((id) => !tool(id).hidden), tool('play'), v.playing];`),
    ).toEqual([['reset', 'zoom'], null, false]);
  }, 30000);

  for (const s of SIZES) {
    it(`plays and pauses the clock with one button left of the scrubber, in the Playback group of the footer, on a ${s.name}`, async () => {
      await open('plain', s);
      const look = `const cap = v.shadowRoot.querySelector('footer .cap.playback');
        const clock = cap.querySelector('tycho-clock');
        const buttons = [...v.shadowRoot.querySelectorAll('footer button, footer tycho-clock')].flatMap((e) => e.localName === 'tycho-clock' ? [...e.shadowRoot.querySelectorAll('button')] : [e]);
        const play = clock.shadowRoot.querySelector('button');
        const scrub = clock.shadowRoot.querySelector('input');
        const a = play.getBoundingClientRect(), b = scrub.getBoundingClientRect();
        return { plays: buttons.filter((e) => /^(Play|Pause)/.test(e.getAttribute('aria-label') ?? '')).length, sliders: v.shadowRoot.querySelectorAll('footer tycho-slider').length,
          scrub: [scrub.type, scrub.getAttribute('aria-label')], left: a.right <= b.left && Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) < 2,
          label: play.getAttribute('aria-label'), playing: v.playing, width: b.width };`;
      type Look = { plays: number; sliders: number; scrub: string[]; left: boolean; label: string; playing: boolean; width: number };
      const before = await call<Look>(look);
      expect(before).toMatchObject({ plays: 1, sliders: 0, scrub: ['range', 'Frame'], left: true, label: 'Play (k)', playing: false });
      expect(before.width).toBeGreaterThanOrEqual(100);
      await call(`v.shadowRoot.querySelector('footer tycho-clock').shadowRoot.querySelector('button').click(); await frames(1);`);
      expect(await call<Look>(look)).toMatchObject({ label: 'Pause (k)', playing: true });
      await call(`v.shadowRoot.querySelector('footer tycho-clock').shadowRoot.querySelector('button').click(); await frames(1);`);
      expect(await call<Look>(look)).toMatchObject({ label: 'Play (k)', playing: false });
    }, 30000);
  }

  it('displays the scrubber of the clock as a filled dot in the foreground color, not in the accent, on a thin track', async () => {
    await open('plain');
    await call(`v.seekFrame(0); await frames();`);
    const at = await call<{
      x: number;
      y: number;
      height: number;
    }>(`const r = v.shadowRoot.querySelector('footer tycho-clock').shadowRoot.querySelector('input').getBoundingClientRect();
      return { x: Math.round(r.left + 7), y: Math.round(r.top + r.height / 2), height: r.height };`);
    expect(at.height).toBeLessThanOrEqual(18);
    const { data } = (await chrome.send('Page.captureScreenshot', { format: 'png', clip: { x: at.x - 2, y: at.y - 2, width: 5, height: 5, scale: 1 } })) as {
      data: string;
    };
    const center = await call<number[]>(`const img = new Image(); img.src = 'data:image/png;base64,${data}'; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      return [...g.getImageData(2, 2, 1, 1).data].slice(0, 3);`);
    const fg = await call<string>(`return v.style.getPropertyValue('--tycho-ui-foreground');`);
    expect(center).toEqual([1, 3, 5].map((i) => parseInt(fg.slice(i, i + 2), 16)));
    expect(center).not.toEqual([255, 128, 0]);
  }, 30000);

  it('displays Play and Pause in the foreground color, not in the accent, on dark and light themes', async () => {
    await open('plain');
    for (const theme of ['dark', 'light']) {
      const looks = await call<{ fg: string; paused: string; playing: string; label: string }>(`v.setAttribute('theme', '${theme}'); v.pause(); await frames(2);
        const clock = v.shadowRoot.querySelector('footer tycho-clock'), button = clock.shadowRoot.querySelector('button');
        const probe = document.createElement('i'); probe.style.color = v.style.getPropertyValue('--tycho-ui-foreground'); document.body.append(probe);
        const fg = getComputedStyle(probe).color; probe.remove();
        const paused = getComputedStyle(button).color; v.play(); await frames(2);
        const out = { fg, paused, playing: getComputedStyle(button).color, label: button.getAttribute('aria-label') }; v.pause(); return out;`);
      expect(looks.paused, theme).toBe(looks.fg);
      expect(looks.playing, theme).toBe(looks.fg);
      expect(looks.label, theme).toBe('Pause (k)');
    }
  }, 30000);

  it('fires tycho-play for a press of Play and for the key k, disables Play with the clock of the viewer, and keeps Space and k', async () => {
    await open('plain');
    await call(`window.plays = []; v.addEventListener('tycho-play', (e) => plays.push([e.detail.playing, v.playing]));
      const key = (k) => v.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k === ' ' ? 'Space' : 'Key' + k.toUpperCase(), bubbles: true, composed: true }));
      v.clock.shadowRoot.querySelector('button').click(); key('k'); key(' '); key(' ');`);
    expect(await call(`return [plays, v.playing];`)).toEqual([
      [
        [true, true],
        [false, false],
        [true, true],
        [false, false],
      ],
      false,
    ]);
    await call(`v.clock.disabled = true; v.clock.shadowRoot.querySelector('button').click();
      v.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', bubbles: true, composed: true }));`);
    expect(await call(`return [v.playing, plays.length, v.clock.shadowRoot.querySelector('button').disabled];`)).toEqual([false, 4, true]);
  }, 30000);

  it('steps and seeks with the keys of the clock, and with none of them while the clock of the viewer is disabled', async () => {
    await open('plain');
    const press = `const key = (k, code = k) => v.dispatchEvent(new KeyboardEvent('keydown', { key: k, code, bubbles: true, composed: true }));
      const seen = []; v.seekFrame(0);
      for (const [k, code] of [['ArrowRight'], ['5', 'Digit5'], ['ArrowLeft'], ['Home']]) { key(k, code); await frames(1); seen.push(v.clock.value); }
      return seen;`;
    const count = await call<number>(`return v.clock.max + 1;`);
    expect(await call(press)).toEqual([1, Math.round(count / 2), Math.round(count / 2) - 1, 0]);
    expect(await call(`v.clock.disabled = true; ${press}`)).toEqual([0, 0, 0, 0]);
  }, 30000);

  it('shows the time of a frame after a scrub back to the frame in which the clock was paused between two frames', async () => {
    await open('plain');
    const [t0, t1, held, back, frame] = await call<number[]>(`const scrub = v.clock.shadowRoot.querySelector('input');
      const to = (f) => { scrub.value = String(f); scrub.dispatchEvent(new Event('input', { bubbles: true })); return v.time; };
      const t0 = to(0), t1 = to(1);
      v.seek((t0 + t1) / 2);
      const held = v.time;
      to(3);
      const back = to(0);
      await frames(1);
      return [t0, t1, held, back, v.clock.value];`);
    expect(held).toBeGreaterThan(t0!);
    expect(held).toBeLessThan(t1!);
    expect([back, frame]).toEqual([t0, 0]);
  }, 30000);

  it('displays the hover of Play only for a pointer that hovers, so that a tap leaves no background on the button', async () => {
    await open('plain');
    expect(
      await call(`const rules = (list) => [...list].flatMap((r) => (r.cssRules ? [r, ...rules(r.cssRules)] : [r]));
      return [...v.clock.shadowRoot.querySelectorAll('style')].flatMap((s) => rules(s.sheet.cssRules))
        .filter((r) => r.selectorText?.includes(':hover')).map((r) => r.parentRule?.conditionText ?? null);`),
    ).toEqual(['(hover: hover)']);
  }, 30000);

  it('leaves no background on a tool that is switched off by a tap', async () => {
    await open('few', SIZES[1]);
    const at = await call<{ x: number; y: number }>(`const b = tool('zoom').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 };`);
    const pressed = [];
    for (let k = 0; k < 2; k++) {
      await chrome.touchTap(at.x, at.y);
      pressed.push(await call(`await frames(2); return tool('zoom').getAttribute('aria-pressed');`));
    }
    expect(pressed).toEqual(['true', 'false']);
    expect(await call(`return getComputedStyle(tool('zoom')).backgroundColor;`)).toBe('rgba(0, 0, 0, 0)');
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

  it.each(SIZES)(
    'puts the menu of a page at the right end of the row of the title, centered on it, without moving the panels, on $name',
    async (size) => {
      const measure = () =>
        call<{
          title: number[];
          menu: number[] | null;
          panels: number[];
        }>(`const box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round); };
      const menu = document.querySelector('[slot=title]');
      return { title: box(v.shadowRoot.querySelector('header h1')), menu: menu && box(menu), panels: box(v.shadowRoot.querySelector('.panels')) };`);
      await open('plain', size);
      const plain = await measure();
      await open('titled', size);
      const got = await measure();
      const [left, top, right, bottom] = got.menu!;
      expect(left - got.title[2]!).toBeGreaterThanOrEqual(4);
      expect(got.panels[2]! - right!).toBeGreaterThanOrEqual(0);
      expect(got.panels[2]! - right!).toBeLessThanOrEqual(16);
      expect(Math.abs(top + bottom - got.title[1]! - got.title[3]!)).toBeLessThanOrEqual(2);
      expect(got.title).toEqual(plain.title);
      expect(got.panels).toEqual(plain.panels);
    },
    30000,
  );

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
