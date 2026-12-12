import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI)
  throw new Error('the test of the head on the clock of a pair needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const W = 400;
const H = 400;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin: 0; background: #000">
<script src="tycho.js"></script>
<script>
const N = 721;
const STEP = 0.05;
function arrays() {
  const still = new Float64Array(3 * N), circ = new Float64Array(3 * N);
  for (let i = 0; i < N; i++) {
    const th = i * STEP;
    circ[3 * i] = SCALE * Math.cos(th);
    circ[3 * i + 1] = SCALE * Math.sin(th);
  }
  const M = 200, orbit = new Float64Array(3 * M), time = new Float64Array(M);
  for (let i = 0; i < M; i++) {
    const th = (2 * Math.PI * i) / (M - 1);
    orbit[3 * i] = 0.85 + 0.03 * Math.cos(th);
    orbit[3 * i + 1] = 0.03 * Math.sin(th);
    time[i] = (2 * Math.PI * i) / (M - 1);
  }
  return {
    'still/offsets': Uint32Array.of(0, N), 'still/positions': { data: still, shape: [N, 3] },
    'circ/offsets': Uint32Array.of(0, N), 'circ/positions': { data: circ, shape: [N, 3] },
    'orbit/offsets': Uint32Array.of(0, M), 'orbit/positions': { data: orbit, shape: [M, 3] }, 'orbit/time': time,
  };
}
let SCALE = 1;
function scene(center, width) {
  const uniform = { t: { start: 0, step: STEP } };
  return {
    format: 'tycho-scene', version: '0.6', title: 'pair', theme: { background: '#000000' },
    frames: {
      ecl: {},
      c: { parent: 'ecl', pair: { primary: 'p', secondary: 's', mu: 0.1 } },
      view: { parent: 'ecl', origin: { body: center } },
    },
    bodies: { p: { trajectory: { set: 'still', member: 0 } }, s: { trajectory: { set: 'circ', member: 0 } } },
    trajectory_sets: {
      still: { frame: 'ecl', trajectories: 1, offsets: 'still/offsets', positions: 'still/positions', channels: uniform, interpolation: 'lagrange-8' },
      circ: { frame: 'ecl', trajectories: 1, offsets: 'circ/offsets', positions: 'circ/positions', channels: uniform, interpolation: 'lagrange-8' },
      orbit: { frame: 'c', trajectories: 1, offsets: 'orbit/offsets', positions: 'orbit/positions', channels: { time: { array: 'orbit/time' } } },
    },
    clock: { mode: 'epoch', channels: ['t'], frame_count: 100, range: [1, 30] },
    panels: {
      main: {
        frame: 'view',
        camera: { kind: '3d', keyframes: [{ at: 0, center: [0, 0, 0], width, azimuth: 0, elevation: 90 }] },
        reference: { sets: { set: 'circ' }, member: { index: 0 } },
        layers: [{
          kind: 'trajectories', sets: { set: 'orbit' }, members: { index: 0 }, color: '#ff0000', width: 0.001, opacity: 0,
          read_from: 'reference', fit: false, head: { size: 12, color: '#ff0000' }, clock: { channel: 'time', frame: 'c' },
        }],
      },
    },
    initial: { clock: { channel: 't' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
  };
}
async function red(center, width, scale) {
  SCALE = scale;
  const v = document.createElement('tycho-viewer');
  v.setAttribute('theme', 'dark');
  v.setAttribute('minimal', '');
  v.style.cssText = 'position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px';
  document.body.append(v);
  await v.loadArrays(scene(center, width), arrays());
  for (let k = 0; k < 4; k++) await new Promise((r) => requestAnimationFrame(r));
  await new Promise((r) => setTimeout(r, 200));
  cancelAnimationFrame(v.raf);
  v.raf = 0;
  v.schedule = () => {};
  const g = v.shadowRoot.querySelector('canvas[data-engine]').getContext('webgl2');
  v.renderer.renderAt(v.store.state, 0.3, ${W}, ${H}, 1);
  const pixels = new Uint8Array(4 * g.drawingBufferWidth * g.drawingBufferHeight);
  g.readPixels(0, 0, g.drawingBufferWidth, g.drawingBufferHeight, g.RGBA, g.UNSIGNED_BYTE, pixels);
  let on = 0;
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 128 && pixels[i + 1] < 80) on++;
  v.remove();
  return on;
}
</script></body></html>`;

describe.skipIf(chromePath === null)('the head of a trajectory on the clock of a pair frame', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-pair-head-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'page.html'), PAGE);
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(
      `new Promise((r) => { const t = () => (typeof red === 'function' && customElements.get('tycho-viewer') ? r(1) : setTimeout(t, 30)); t(); })`,
    );
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  for (const scale of [1, 384400])
    for (const [center, width] of [
      ['p', 3],
      ['s', 3],
      ['s', 0.5],
    ] as const)
      it(`is displayed in a view centered on body ${center}, ${width} wide, at a scale of ${scale}`, async () => {
        const on = await chrome.evaluate<number>(`red('${center}', ${width * scale}, ${scale})`);
        expect(on).toBeGreaterThan(20);
      }, 60000);
});
