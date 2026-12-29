import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome } from './chrome-driver';
import { CHANGES, chromePath, describeLayout, DESKTOP, FOOTER_STATUS, frames, page, PHONE, PHONE_IN_LANDSCAPE, SLOTTED, testScene, tool } from './layout-shift';

describeLayout((layout) => {
  const STRIP = `(() => {
    const strip = v.toolStrip;
    const panel = strip.parentElement.getBoundingClientRect();
    const header = strip.parentElement.querySelector('.pheader').getBoundingClientRect();
    const buttons = strip.toolIds.map((id) => strip.button(id)).filter((b) => !b.hidden);
    const faults = [];
    const boxes = buttons.map((b) => ({ name: b.getAttribute('aria-label'), r: b.getBoundingClientRect() }));
    boxes.forEach((a, i) => {
      if (a.r.left < panel.left || a.r.right > panel.right || a.r.top < header.bottom || a.r.bottom > panel.bottom) faults.push(a.name + ' leaves its panel');
      if (a.r.width < 24 || a.r.height < 24) faults.push(a.name + ' is smaller than 24 px');
      for (const b of boxes.slice(i + 1)) {
        if (a.r.left < b.r.right && b.r.left < a.r.right && a.r.top < b.r.bottom && b.r.top < a.r.bottom) faults.push(a.name + ' overlaps ' + b.name);
      }
    });
    return { panel: strip.parentElement.dataset.id, tools: boxes.map((b) => b.name), faults };
  })()`;

  for (const s of [PHONE, { size: 'wide desktop', width: 1440, height: 900, mobile: false }] as const) {
    it(`keeps the status of the footer on one line beside the action, at the size of a ${s.size}`, async () => {
      const { found } = await layout.offenders(join(layout.dir, 'footer.html'), s, FOOTER_STATUS);
      expect(found).toEqual([]);
    }, 120000);
  }

  for (const s of [DESKTOP, PHONE, PHONE_IN_LANDSCAPE]) {
    it(`keeps the tools of the strip in the top left panel, below its header, without an overlap, at the size of a ${s.size}`, async () => {
      await layout.open(layout.pages[0]!.path, s);
      const first = await layout.chrome.evaluate<string>(`Object.keys(v.state.panels)[0]`);
      const sound = {
        panel: first,
        tools: ['Sketch (E)', 'Select', 'Undo', 'Redo', 'Clear', 'Reset views (F)', 'Zoom to rectangle (right click)'],
        faults: [],
      };
      expect(await layout.chrome.evaluate(`(async () => { ${frames} return ${STRIP}; })()`)).toEqual(sound);
      await layout.chrome.evaluate(`${tool('pencil')}.click()`);
      expect(await layout.chrome.evaluate(`(async () => { ${frames} return ${STRIP}; })()`)).toEqual(sound);
    }, 60000);
  }

  for (const s of [
    { size: 'desktop of 1440 by 900', width: 1440, height: 900, mobile: false },
    { size: 'phone of 390 by 844', width: 390, height: 844, mobile: true },
  ]) {
    it(`does not move any part of the page when the undo and redo buttons beside the title of the viewer are enabled or disabled, at the size of a ${s.size}`, async () => {
      const history = CHANGES.filter((c) => SLOTTED.slice(3).includes(c.name));
      expect(await layout.offenders(join(layout.dir, 'titled.html'), s, history)).toEqual({ found: [], skipped: [] });
    }, 120000);
  }
});

describe.skipIf(chromePath === null)('the parts that a kiosk page keeps', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-kiosk-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    const { scene, data } = await testScene();
    writeFileSync(join(dir, 'kiosk.html'), page(scene, data, ' kiosk'));
    writeFileSync(join(dir, 'parts.html'), page(scene, data, ' kiosk="panels picker gradients"'));
    writeFileSync(join(dir, 'phone.html'), page(scene, data, ' minimal="slide" kiosk-phone="gradients"'));
    writeFileSync(join(dir, 'parted.html'), page(scene, data, ' kiosk').replace('</style>', 'tycho-viewer::part(colorbars) { display: none; }\n</style>'));
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  interface Parts {
    playing: boolean;
    bars: boolean[];
    headers: boolean[];
    tools: boolean;
    picker: boolean;
    collapsed: boolean;
    overlap: boolean;
    inside: boolean;
    barText: boolean;
    gradient: boolean;
    scroll: boolean;
    parts: (string | null)[];
  }

  async function parts(name: string, width: number, height: number, mobile: boolean): Promise<Parts> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, name)}` });
    return chrome.evaluate<Parts>(`(async () => {
      const t0 = Date.now();
      while (!document.querySelector('tycho-viewer')?.state) {
        if (Date.now() - t0 > 30000) throw new Error('the viewer did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      const v = document.querySelector('tycho-viewer');
      const playing = v.playing;
      v.pause();
      v.store.setFrame(5);
      for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
      await new Promise((r) => setTimeout(r, 300));
      const q = (sel) => v.shadowRoot.querySelector(sel);
      const all = (sel) => [...v.shadowRoot.querySelectorAll(sel)];
      const shown = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
      const box = (e) => e.getBoundingClientRect();
      const picker = q('.picker');
      const area = box(q('.panel-area'));
      const p = box(picker);
      const host = box(v);
      return {
        playing,
        bars: ['header', '.stats', 'footer'].map((sel) => shown(q(sel))),
        headers: all('.pheader').map(shown),
        tools: all('.pheader [aria-label="Reset view"], .pheader [aria-label="Close panel"], .pheader .handle select').every(shown),
        picker: shown(picker),
        collapsed: picker.classList.contains('collapsed'),
        overlap: p.left < area.right && area.left < p.right && p.top < area.bottom && area.top < p.bottom,
        inside: p.left >= host.left && p.right <= host.right && p.top >= host.top && p.bottom <= host.bottom,
        barText: all('.cbar-t, .cbar-n').some(shown),
        gradient: all('.cbar-g').some(shown),
        scroll: document.documentElement.scrollHeight > innerHeight,
        parts: all('.cbars').map((e) => e.getAttribute('part')),
      };
    })()`);
  }

  it('hides every part but the panels on a plain kiosk page, and plays at once', async () => {
    const got = await parts('kiosk.html', 1024, 576, false);
    expect([got.playing, got.bars, got.headers, got.picker, got.barText, got.gradient]).toEqual([
      true,
      [false, false, false],
      [false, false],
      false,
      true,
      true,
    ]);
  });

  it('keeps the panel headers, the picker beside the panels, and the bare gradients of the colorbars named by its tokens on a desktop', async () => {
    const got = await parts('parts.html', 1024, 576, false);
    expect(got).toMatchObject({ playing: true, bars: [false, false, false], headers: [true, true], tools: true, picker: true, collapsed: false });
    expect([got.overlap, got.inside, got.barText, got.gradient]).toEqual([false, true, false, true]);
  });

  it('keeps the picker collapsed over the panels in the 16:9 frame of a phone', async () => {
    const got = await parts('parts.html', 390, 219, true);
    expect(got).toMatchObject({ playing: true, bars: [false, false, false], headers: [true, true], picker: true, collapsed: true, inside: true });
  });

  it('names the colorbars of each panel after its declared panel, so that the page hides them with ::part', async () => {
    expect((await parts('kiosk.html', 1024, 576, false)).parts).toEqual(['colorbars colorbars-main', 'colorbars colorbars-main']);
    expect((await parts('parted.html', 1024, 576, false)).gradient).toBe(false);
  });

  it('is a kiosk with the parts named by kiosk-phone on a phone, and keeps its minimal bars elsewhere', async () => {
    const desk = await parts('phone.html', 1024, 576, false);
    expect([desk.bars[0], desk.bars[2], desk.headers, desk.barText]).toEqual([true, true, [true, true], true]);
    const phone = await parts('phone.html', 390, 219, true);
    expect(phone).toMatchObject({
      playing: true,
      bars: [false, false, false],
      headers: [false, false],
      picker: false,
      barText: false,
      gradient: true,
      scroll: false,
    });
  });
});
