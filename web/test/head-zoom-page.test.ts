import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI)
  throw new Error('the test of the head under a zoom needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const HEAD = 7;
const EDGE = 1;
const SMALLEST_HEAD = 3;
const AT_HOME = HEAD + EDGE;
const ZOOMED_OUT_FAR = (AT_HOME * SMALLEST_HEAD) / HEAD;

const page = (camera: string): string => `<!doctype html><html><head><meta charset="utf-8">
<style>html, body { margin: 0; height: 100%; background: #000; } tycho-viewer { display: block; width: 100vw; height: 100vh; }</style>
<script src="tycho.js"></script></head><body><tycho-viewer theme="dark"></tycho-viewer><script>
const viewer = document.querySelector('tycho-viewer');
const SAMPLES = 181;
const positions = new Float64Array(3 * SAMPLES), time = new Float64Array(SAMPLES);
for (let i = 0; i < SAMPLES; i++) {
  const th = (2 * Math.PI * i) / (SAMPLES - 1);
  positions[3 * i] = Math.cos(th);
  positions[3 * i + 1] = Math.sin(th);
  positions[3 * i + 2] = 0.3 * Math.sin(2 * th);
  time[i] = i;
}
const scene = {
  format: 'tycho-scene', version: '0.2', title: 'A circle with a head',
  frames: { a: {} },
  trajectory_sets: { orbit: { frame: 'a', trajectories: 1, offsets: 'orbit/offsets', positions: 'orbit/positions', channels: { time: { array: 'orbit/time' } } } },
  clock: { mode: 'fraction', channels: ['time'], frame_count: 120 },
  panels: {
    main: {
      frame: 'a', camera: ${camera}, reference: { sets: { set: 'orbit' }, member: { index: 0 } },
      layers: [{ kind: 'trajectories', sets: { set: 'orbit' }, members: 'all', color: '#ffffff', head: { size: ${HEAD}, edge: '#ff0000', edge_width: ${EDGE} } }],
    },
  },
  initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
};
const frame = () => new Promise((r) => requestAnimationFrame(r));
const headSprite = () => [...viewer.renderer.panels.get('p1').draws.values()].find((d) => d.heads)?.heads.material.size ?? null;
const ready = (async () => {
  await viewer.loadArrays(scene, { 'orbit/offsets': Uint32Array.of(0, SAMPLES), 'orbit/positions': { data: positions, shape: [SAMPLES, 3] }, 'orbit/time': time });
  while (headSprite() === null) await frame();
  await frame();
})();
</script></body></html>`;

describe.skipIf(chromePath === null)('the head of a trajectory under a zoom', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-head-zoom-'));
    await build({
      entryPoints: [join(root, 'web/src/index.ts')],
      bundle: true,
      format: 'iife',
      globalName: 'tycho',
      outfile: join(dir, 'tycho.js'),
      logLevel: 'error',
    });
    writeFileSync(join(dir, '2d.html'), page(`{ kind: '2d' }`));
    writeFileSync(join(dir, '3d.html'), page(`{ kind: '3d' }`));
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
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
  const wheel = async (steps: number, deltaY: number): Promise<void> => {
    for (let i = 0; i < steps; i++) await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 400, y: 300, deltaX: 0, deltaY });
    await chrome.evaluate(`(async () => { for (let i = 0; i < 3; i++) await frame(); })()`);
  };
  const sprite = (): Promise<number> => chrome.evaluate<number>(`headSprite()`);

  for (const camera of ['2d', '3d']) {
    it(`keeps its size at the home view and when zoomed in, and shrinks with the zoom down to ${SMALLEST_HEAD} px when zoomed out, under a ${camera} camera`, async () => {
      await open(`${camera}.html`);
      expect(await sprite()).toBeCloseTo(AT_HOME, 5);
      await wheel(3, -120);
      expect(await sprite()).toBeCloseTo(AT_HOME, 5);
      await wheel(6, 120);
      const zoomedOutALittle = await sprite();
      expect(zoomedOutALittle).toBeLessThan(AT_HOME - 0.1);
      expect(zoomedOutALittle).toBeGreaterThan(ZOOMED_OUT_FAR + 0.1);
      await wheel(60, 120);
      expect(await sprite()).toBeCloseTo(ZOOMED_OUT_FAR, 5);
      await wheel(80, -120);
      expect(await sprite()).toBeCloseTo(AT_HOME, 5);
    }, 60000);
  }
});
