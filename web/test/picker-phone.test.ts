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
if (chromePath === null && process.env.CI) throw new Error('the picker test needs Google Chrome, which CI provides at /usr/bin/google-chrome');

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
interface Pad {
  coarse: boolean;
  collapsed: boolean;
  area: Box;
  pad: Box;
  toggle: Box;
  toggleOnTop: boolean;
  controls: { name: string; box: Box; topmost: boolean }[];
  canvas: Box;
}

const TOUCH = 36;
const inside = (a: Box, b: Box): boolean => a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;

describe.skipIf(chromePath === null)('the pole-zero pad', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-picker-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    const corpus = join(root, 'spec/conformance/complex-domains');
    const data = new Uint8Array(readFileSync(join(corpus, 'data.tyd')));
    const scene = JSON.parse(readFileSync(join(corpus, 'scene.tys'), 'utf-8')) as Scene;
    scene.controls = [
      {
        kind: 'points_2d',
        input: 'poles',
        secondary_input: 'zeros',
        gain_input: 'gain',
        period_input: 'T',
        show_time_domain: 'extra',
        label: 'Poles and zeros',
      },
      { kind: 'slider', input: 'T', label: 'T' },
      { kind: 'playback' },
    ];
    validate(scene, await Container.parse(data));
    const block = (kind: string, bytes: Uint8Array) =>
      `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
    writeFileSync(
      join(dir, 'page.html'),
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; height: 100%; background: #000; }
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

  async function open(width: number, height: number, phone: boolean): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: phone ? 3 : 1, mobile: phone });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      let v;
      while (!(v = document.querySelector('tycho-viewer'))?.state) {
        if (Date.now() - t0 > 20000) throw new Error('the viewer did not load');
        await new Promise((r) => setTimeout(r, 50));
      }
      await document.fonts.ready;
      for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r));
    })()`);
  }

  function pad(): Promise<Pad> {
    return chrome.evaluate(`(async () => {
      const root = document.querySelector('tycho-viewer').shadowRoot;
      const box = (e) => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
      const topmost = (e) => {
        const r = e.getBoundingClientRect();
        const hit = root.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
        return hit !== null && (e === hit || e.contains(hit));
      };
      const picker = root.querySelector('.picker');
      const toggle = picker.querySelector('.picker-toggle');
      const controls = [];
      for (const e of picker.querySelectorAll('.pz-btn, .pz-lock, .pz-snap')) {
        if (picker.classList.contains('collapsed')) break;
        e.scrollIntoView({ block: 'nearest' });
        controls.push({ name: e.textContent, box: box(e), topmost: topmost(e) });
      }
      const canvas = picker.querySelector('.pz-canvas');
      canvas.scrollIntoView({ block: 'nearest' });
      return {
        coarse: matchMedia('(pointer: coarse)').matches,
        collapsed: picker.classList.contains('collapsed'),
        area: box(root.querySelector('.panel-area')),
        pad: box(picker),
        toggle: box(toggle),
        toggleOnTop: topmost(toggle),
        controls,
        canvas: box(canvas),
      };
    })()`);
  }

  async function tap(box: Box): Promise<void> {
    await chrome.touchTap((box.left + box.right) / 2, (box.top + box.bottom) / 2);
    await chrome.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
  }

  it.each([
    [844, 390],
    [390, 844],
  ])(
    'starts collapsed on a phone of %i by %i, its toggle opens and collapses it inside the panel area, and the open pad shows its whole canvas with every button and checkbox in reach of a finger',
    async (width, height) => {
      await open(width, height, true);
      const start = await pad();
      expect(start.coarse).toBe(true);
      const opened = await tap(start.toggle).then(pad);
      const closed = await tap(opened.toggle).then(pad);
      expect([start.collapsed, opened.collapsed, closed.collapsed]).toEqual([true, false, true]);
      for (const p of [start, opened, closed]) {
        const at = JSON.stringify(p);
        expect(inside(p.pad, p.area), at).toBe(true);
        expect(inside(p.toggle, p.area), at).toBe(true);
        expect(p.toggleOnTop, at).toBe(true);
        expect(Math.min(p.toggle.right - p.toggle.left, p.toggle.bottom - p.toggle.top), at).toBeGreaterThanOrEqual(TOUCH);
      }
      const at = JSON.stringify(opened);
      expect(inside(opened.canvas, opened.area), at).toBe(true);
      expect((opened.canvas.right - opened.canvas.left) / (opened.canvas.bottom - opened.canvas.top)).toBeCloseTo(224 / 172, 2);
      expect(opened.controls.map((c) => c.name)).toEqual(['Conjugate', 'Snap', '+Pole', '+Zero', 'Del']);
      for (const c of opened.controls) {
        expect(inside(c.box, opened.area), `${c.name} of ${at}`).toBe(true);
        expect(c.topmost, `${c.name} of ${at}`).toBe(true);
        expect(c.box.bottom - c.box.top, `${c.name} of ${at}`).toBeGreaterThanOrEqual(TOUCH);
      }
    },
    60000,
  );
});
