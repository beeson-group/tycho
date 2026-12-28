import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Scene } from '../src/scene';
import { AUDIT } from './audit';
import { Chrome, findChrome } from './chrome-driver';
import { DESKTOP, frames, page, PHONE, type Size } from './layout-shift';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of insets needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const corpus = fileURLToPath(new URL('../../spec/conformance/follow-camera/', import.meta.url));

interface Shown {
  inset: { visible: boolean; side: number; within: boolean; buttons: number };
  boxes: number[][];
  body: { text: string; opacity: string; left: number; right: number }[];
  view: { center: number[]; elevation: number };
}

describe.skipIf(chromePath === null)('a page with an inset, a readout on the panel, and a camera that follows a target', () => {
  let chrome: Chrome;
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-inset-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    const scene = JSON.parse(readFileSync(join(corpus, 'scene.tys'), 'utf-8')) as Scene;
    scene.clock.keyframes = [
      [0, 0],
      [8, 4],
    ];
    scene.controls = [{ kind: 'playback' }];
    scene.theme = { ...scene.theme!, font: 'Verdana, sans-serif' };
    scene.panels.main!.layers = scene.panels.main!.layers.filter((l) => l.kind !== 'label' || l.text !== 'Network');
    const record = `<script>
      window.boxes = [];
      const { arcTo } = CanvasRenderingContext2D.prototype;
      CanvasRenderingContext2D.prototype.arcTo = function (...corner) { window.boxes.push(corner); return arcTo.apply(this, corner); };
    </script>`;
    const html = page(scene, new Uint8Array(readFileSync(join(corpus, 'data.tyd'))), '');
    writeFileSync(join(dir, 'page.html'), html.replace('<script src="tycho.js">', `${record}<script src="tycho.js">`));
    chrome = await Chrome.launch(chromePath!);
  }, 60000);
  afterAll(async () => {
    await chrome?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const open = async (s: Size): Promise<void> => {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.mobile });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      while (!document.querySelector('tycho-viewer')?.state) {
        if (Date.now() - t0 > 30000) throw new Error('the viewer did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      window.v = document.querySelector('tycho-viewer');
      window.audit = ${AUDIT};
      v.pause();
      await document.fonts.ready;
      ${frames}
    })()`);
  };

  const at = (frame: number): Promise<Shown> =>
    chrome.evaluate<Shown>(`(async () => {
      window.boxes.length = 0;
      v.store.setFrame(${frame});
      ${frames}
      const root = v.shadowRoot;
      const inset = root.querySelector('.panel.floating');
      const main = root.querySelector('.panel:not(.floating)').getBoundingClientRect();
      const r = inset.getBoundingClientRect();
      const labels = [...root.querySelectorAll('.panel:not(.floating) span')].filter((e) => e.textContent.trim() === 'planet' && e.checkVisibility());
      const p = v.renderer.panels.get('main');
      return {
        inset: {
          visible: getComputedStyle(inset).visibility === 'visible',
          side: r.width,
          within: r.left >= main.left && r.top >= main.top && r.right <= main.right && r.bottom <= main.bottom && r.width === r.height,
          buttons: [...inset.querySelectorAll('button')].filter((b) => b.checkVisibility({ visibilityProperty: true })).length,
        },
        boxes: window.boxes.slice(-4),
        body: labels.map((e) => ({ text: e.textContent, opacity: getComputedStyle(e).opacity, left: e.getBoundingClientRect().left, right: main.right - e.getBoundingClientRect().right })),
        view: { center: p.controls.target.toArray(), elevation: Math.round((Math.asin(p.camera.position.clone().sub(p.controls.target).normalize().z) * 180) / Math.PI) },
      };
    })()`);

  it.each([DESKTOP, PHONE])('does not move any other part while the inset, the body, and the readout change, at the size of a $size', async (size) => {
    await open(size);
    const first = await at(2);
    await chrome.evaluate('audit.snap()');
    expect(first.inset).toMatchObject({ visible: false, within: true, buttons: 0 });
    expect(first.boxes).toHaveLength(4);
    for (const frame of [1, 5, 7, 11, 13, 15]) {
      const now = await at(frame);
      expect(await chrome.evaluate('audit.diff()')).toEqual([]);
      expect(now.boxes).toEqual(first.boxes);
      expect(now.inset).toEqual({ ...first.inset, visible: frame > 4 });
    }
  });

  it('writes the names of bodies in the font of the theme, as in a video, and the controls in the font of the page', async () => {
    await open(DESKTOP);
    await at(0);
    const fonts = await chrome.evaluate<string[]>(
      `[v.shadowRoot.querySelector('.panel:not(.floating) .labels > span'), v.shadowRoot.querySelector('button'), v].map((e) => getComputedStyle(e).fontFamily)`,
    );
    expect(fonts[0]).toBe('Verdana, sans-serif');
    expect(fonts[1]).toBe(fonts[2]);
    expect(fonts[1]).not.toBe(fonts[0]);
  });

  it('names a body only as long as the body is shown, and turns to the side at the angles of the keyframes', async () => {
    await open(DESKTOP);
    const shown = await at(0);
    expect(shown.body.map((b) => b.opacity)).toEqual(['1']);
    expect(shown.view.elevation).toBe(90);
    expect((await at(8)).view.elevation).toBe(5);
    expect(Number((await at(11)).body[0]!.opacity)).toBeCloseTo(0.5, 6);
    expect((await at(13)).body).toEqual([]);
  });

  it('names a point that is not drawn itself, when its opacity is one number', async () => {
    await open(DESKTOP);
    await chrome.evaluate(`[...v.renderer.panels.get('main').draws.values()].find((d) => d.layer?.kind === 'body').layer.opacity = 0`);
    expect((await at(13)).body.map((b) => b.opacity)).toEqual(['1']);
  });
});
