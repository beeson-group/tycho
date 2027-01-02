import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the Sun button needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const W = 1000;
const H = 500;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
html, body { margin: 0; background: #000; }
tycho-viewer { position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px; }
</style><script src="tycho.js"></script></head><body>
<script>
const N = 17;
function scene(lit) {
  return {
    format: 'tycho-scene', version: '0.6', requires: ['camera.keyframes_3d', 'bodies.radius', 'bodies.trajectory', ...(lit ? ['bodies.light'] : [])], title: 'sun',
    theme: { background: '#000000', foreground: '#ffffff', grid: '#808080' },
    frames: { a: {}, p: { parent: 'a', origin: { body: 'planet' } } },
    bodies: {
      sun: { frame: 'a', position: [0, 0, 0], radius: 0.3, color: '#ffc040' },
      planet: { trajectory: { set: 's', member: 0 }, radius: 0.2, color: '#3c78dc' },
    },
    ...(lit ? { light: 'sun' } : {}),
    trajectory_sets: { s: { frame: 'a', trajectories: 1, offsets: 'off', positions: 'pos', channels: { time: { array: 'time', interp: 'linear' } } } },
    inputs: { far: { kind: 'toggle', default: false } },
    clock: { mode: 'epoch', channels: ['time'], frame_count: 4, range: [0, 1] },
    panels: {
      near: {
        frame: 'p', reference: { sets: { set: 's' }, member: { index: 0 } },
        camera: { kind: '3d', up: 'z', projection: 'perspective', keyframes: [{ at: 0, center: [0, 0, 0], width: 2, azimuth: 30, elevation: 20 }], wide: { input: 'far', width: 20 } },
        layers: [{ kind: 'body', body: 'sun', true_size: true }, { kind: 'body', body: 'planet', true_size: true }],
      },
      full: {
        frame: 'a', reference: { sets: { set: 's' }, member: { index: 0 } },
        camera: { kind: '3d', up: 'z', projection: 'perspective', keyframes: [{ at: 0, center: [0, 0, 0], width: 30, azimuth: -60, elevation: 30 }] },
        layers: [{ kind: 'body', body: 'sun', true_size: true }, { kind: 'body', body: 'planet', true_size: true }],
      },
    },
    initial: {
      clock: { channel: 'time' },
      panels: { near: { panel: 'near' }, full: { panel: 'full' } },
      layout: { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'near' }, b: { kind: 'panel', id: 'full' } },
    },
  };
}
const angles = Array.from({ length: N }, (_, i) => (Math.PI / 2) * (i / (N - 1)));
const arrays = {
  off: Uint32Array.of(0, N),
  pos: { data: Float64Array.from(angles.flatMap((a) => [10 * Math.cos(a), 10 * Math.sin(a), 0])), shape: [N, 3] },
  time: Float64Array.from(angles.map((_, i) => i / (N - 1))),
};
const frame = () => new Promise((r) => requestAnimationFrame(r));
async function settle(ms = 250) {
  for (let k = 0; k < 3; k++) await frame();
  await new Promise((r) => setTimeout(r, ms));
  for (let k = 0; k < 2; k++) await frame();
}
async function show(lit) {
  document.querySelector('tycho-viewer')?.remove();
  const v = document.createElement('tycho-viewer');
  document.body.append(v);
  await v.loadArrays(scene(lit), arrays);
  v.pause();
  await settle();
  return v;
}
const viewer = () => document.querySelector('tycho-viewer');
const host = (pid) => viewer().shadowRoot.querySelector('.panel[data-id="' + pid + '"]');
const button = (pid) => host(pid).querySelector('.pheader button.sun');
async function press(pid, ms) {
  button(pid).click();
  await settle(ms);
}
function measure(pid) {
  const v = viewer();
  const p = v.renderer.panels.get(pid);
  const cam = p.drawn;
  cam.updateMatrixWorld();
  const target = p.controls?.target ?? p.target;
  const light = p.light === null ? null : p.light.clone().project(cam);
  const b = button(pid);
  const parts = [...host(pid).querySelectorAll('.pheader > *, .pheader .tools > *')].map((e) => {
    const r = e.getBoundingClientRect();
    return [e.className, Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
  });
  return {
    sun: light === null ? null : [light.x, light.y, light.z],
    distance: cam.position.distanceTo(target),
    camera: cam.position.toArray(),
    target: target.toArray(),
    transition: p.transition !== null,
    button: b === null ? null : { pressed: b.getAttribute('aria-pressed'), disabled: b.disabled, label: b.getAttribute('aria-label'), title: b.title, next: b.nextElementSibling?.className ?? null },
    parts,
  };
}
</script></body></html>`;

interface Measure {
  sun: [number, number, number] | null;
  distance: number;
  camera: [number, number, number];
  target: [number, number, number];
  transition: boolean;
  button: { pressed: string; disabled: boolean; label: string; title: string; next: string | null } | null;
  parts: [string, number, number, number, number][];
}

const close = (a: number[], b: number[], tolerance: number) => a.every((x, i) => Math.abs(x - b[i]!) <= tolerance);

describe.skipIf(chromePath === null)('the Sun button of a panel header', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-sun-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'page.html'), PAGE);
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(
      `new Promise((r) => { const t = () => (typeof show === 'function' && customElements.get('tycho-viewer') ? r(1) : setTimeout(t, 30)); t(); })`,
    );
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const run = <T>(body: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${body} })()`);

  it('turns the camera at unchanged distance so that the light lies halfway between the center and the right edge, above the center', async () => {
    const before = await run<Measure>(`await show(true); return measure('near');`);
    const after = await run<Measure>(`await press('near'); return measure('near');`);
    expect(after.button!.pressed).toBe('true');
    expect(after.distance).toBeCloseTo(before.distance, 6);
    expect(after.target).toEqual(before.target);
    expect(after.sun![2]).toBeLessThan(1);
    expect(after.sun![0]).toBeCloseTo(0.5, 3);
    expect(after.sun![1]).toBeGreaterThan(0);
    expect(after.parts).toEqual(before.parts);
  });

  it('restores the camera of before the first press when it is pressed again', async () => {
    const before = await run<Measure>(`await show(true); return measure('near');`);
    await run(`await press('near');`);
    const back = await run<Measure>(`await press('near'); return measure('near');`);
    expect(back.button!.pressed).toBe('false');
    expect(close(back.camera, before.camera, 1e-9)).toBe(true);
    expect(back.parts).toEqual(before.parts);
  });
});
