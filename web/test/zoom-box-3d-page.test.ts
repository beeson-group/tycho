import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the box zoom test in 3D needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const W = 800;
const H = 600;
const BOX_HALF = 40;
const WHEEL_STEPS = 30;
const GROWTH = 4;
const CENTERED = 4;

const page = (projection: string): string => `<!doctype html><html><head><meta charset="utf-8">
<style>html, body { margin: 0; background: #000; } tycho-viewer { position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px; }</style>
<script src="tycho.js"></script></head><body><tycho-viewer theme="dark"></tycho-viewer><script>
const viewer = document.querySelector('tycho-viewer');
const SAMPLES = 181;
const positions = new Float64Array(3 * SAMPLES), time = new Float64Array(SAMPLES);
for (let i = 0; i < SAMPLES; i++) {
  const th = (2 * Math.PI * i) / (SAMPLES - 1);
  positions[3 * i] = 10 * Math.cos(th);
  positions[3 * i + 1] = 10 * Math.sin(th);
  time[i] = i;
}
const scene = {
  format: 'tycho-scene', version: '0.6', requires: ['camera.keyframes_3d', 'bodies.radius'], title: 'A body behind the target plane',
  frames: { a: {} },
  bodies: { planet: { frame: 'a', position: [-6, 6, 0], radius: 0.2, color: '#3c78dc' } },
  trajectory_sets: { orbit: { frame: 'a', trajectories: 1, offsets: 'off', positions: 'pos', channels: { time: { array: 'time' } } } },
  clock: { mode: 'fraction', channels: ['time'], frame_count: 120 },
  panels: {
    main: {
      frame: 'a', reference: { sets: { set: 'orbit' }, member: { index: 0 } },
      camera: { kind: '3d', up: 'z', projection: '${projection}', keyframes: [{ at: 0, center: [0, 0, 0], width: 30, azimuth: 0, elevation: 15 }] },
      layers: [{ kind: 'trajectories', sets: { set: 'orbit' }, members: 'all', color: '#ffffff' }, { kind: 'body', body: 'planet', true_size: true }],
    },
  },
  initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
};
const frame = () => new Promise((r) => requestAnimationFrame(r));
const panel = () => viewer.renderer.panels.get('p1');
const planet = () => [...panel().draws.values()].find((d) => d.trueSize);
function onScreen() {
  const p = panel();
  const d = planet();
  p.camera.updateMatrixWorld();
  const s = d.at.clone().multiply(p.scene.scale).project(p.camera);
  return { x: p.rect.x + ((s.x + 1) / 2) * p.rect.w, y: p.rect.y + ((1 - s.y) / 2) * p.rect.h, r: d.extent, cx: p.rect.x + p.rect.w / 2, cy: p.rect.y + p.rect.h / 2 };
}
const ready = (async () => {
  await viewer.loadArrays(scene, { off: Uint32Array.of(0, SAMPLES), pos: { data: positions, shape: [SAMPLES, 3] }, time });
  viewer.pause();
  while (planet()?.at == null) await frame();
  for (let k = 0; k < 3; k++) await frame();
  await new Promise((r) => setTimeout(r, 250));
  for (let k = 0; k < 2; k++) await frame();
})();
</script></body></html>`;

describe.skipIf(chromePath === null)('the box zoom of a 3D panel', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-zoom-box-3d-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    for (const projection of ['perspective', 'orthographic']) writeFileSync(join(dir, `${projection}.html`), page(projection));
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const open = async (name: string): Promise<void> => {
    await chrome.send('Page.navigate', { url: `file://${join(dir, name)}` });
    await chrome.evaluate(`new Promise((r) => { const t = () => (typeof ready === 'object' ? r(1) : setTimeout(t, 30)); t(); })`);
    await chrome.evaluate(`ready`);
  };
  const settle = (): Promise<unknown> =>
    chrome.evaluate(`(async () => { for (let i = 0; i < 4 || panel().transition !== null; i++) await frame(); for (let i = 0; i < 2; i++) await frame(); })()`);
  const planet = (): Promise<{ x: number; y: number; r: number; cx: number; cy: number }> => chrome.evaluate(`onScreen()`);

  for (const projection of ['perspective', 'orthographic']) {
    it(`lets the wheel zoom in toward a body behind the old target plane after a box zoom around it, under a ${projection} camera`, async () => {
      await open(`${projection}.html`);
      const before = await planet();
      await chrome.evaluate(`viewer.renderer.zoomBox('p1', ${before.x - BOX_HALF}, ${before.y - BOX_HALF}, ${before.x + BOX_HALF}, ${before.y + BOX_HALF})`);
      await settle();
      const boxed = await planet();
      expect(Math.abs(boxed.x - boxed.cx)).toBeLessThan(CENTERED);
      expect(Math.abs(boxed.y - boxed.cy)).toBeLessThan(CENTERED);
      for (let i = 0; i < WHEEL_STEPS; i++)
        await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Math.round(boxed.x), y: Math.round(boxed.y), deltaX: 0, deltaY: -120 });
      await settle();
      const zoomed = await planet();
      expect(zoomed.r).toBeGreaterThan(GROWTH * boxed.r);
    }, 60000);
  }

  it('takes the pivot of a box zoom from a trajectory under the box when no body is inside it', async () => {
    await open('perspective.html');
    const target = await chrome.evaluate<number[]>(`(() => {
      const p = panel();
      const s = new p.camera.position.constructor(10, 0, 0).multiply(p.scene.scale).project(p.camera);
      viewer.renderer.zoomBox('p1', p.rect.x + ((s.x + 1) / 2) * p.rect.w - ${BOX_HALF}, p.rect.y + ((1 - s.y) / 2) * p.rect.h - ${BOX_HALF}, p.rect.x + ((s.x + 1) / 2) * p.rect.w + ${BOX_HALF}, p.rect.y + ((1 - s.y) / 2) * p.rect.h + ${BOX_HALF});
      return panel().controls.target.toArray();
    })()`);
    expect(Math.hypot(target[0] - 10, target[1], target[2])).toBeLessThan(1);
  }, 60000);
});
