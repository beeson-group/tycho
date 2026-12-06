import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of lit rings needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const W = 800;
const H = 600;
const RING: Rgb = [200, 180, 150];

const page = (elevation: number, light: boolean, projection = 'orthographic'): string => `<!doctype html><html><head><meta charset="utf-8">
<style>html, body { margin: 0; height: 100%; background: #000; } tycho-viewer { display: block; width: 100vw; height: 100vh; }</style>
<script src="tycho.js"></script></head><body><tycho-viewer theme="dark"></tycho-viewer><script>
const viewer = document.querySelector('tycho-viewer');
const SAMPLES = 3;
const positions = new Float64Array(3 * SAMPLES), time = Float64Array.of(0, 1, 2);
const scene = {
  format: 'tycho-scene', version: '0.6', title: 'Lit rings', requires: ['bodies.radius', 'bodies.light'],
  frames: { a: {} },
  bodies: {
    sun: { frame: 'a', position: [100, 0, 30], color: '#ffff00' },
    b: { frame: 'a', position: [0, 0, 0], color: '#808080', radius: 0.5, rings: { inner: 0.75, outer: 1.25, texture: 'b/rings' } },
  },
  ${light ? "light: 'sun'," : ''}
  trajectory_sets: { orbit: { frame: 'a', trajectories: 1, offsets: 'orbit/offsets', positions: 'orbit/positions', channels: { time: { array: 'orbit/time' } } } },
  clock: { mode: 'fraction', channels: ['time'], frame_count: 10 },
  panels: {
    main: {
      frame: 'a',
      camera: { kind: '3d', projection: '${projection}', keyframes: [{ at: 0, center: [0, 0, 0], width: 3, azimuth: -90, elevation: ${elevation} }] },
      reference: { sets: { set: 'orbit' }, member: { index: 0 } },
      layers: [{ kind: 'body', body: 'b', size: 8, true_size: true }],
    },
  },
  initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
};
async function strip() {
  const c = new OffscreenCanvas(64, 4);
  const g = c.getContext('2d');
  g.fillStyle = 'rgb(${RING.join(', ')})';
  g.fillRect(0, 0, 64, 4);
  return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
}
const frame = () => new Promise((r) => requestAnimationFrame(r));
const body = () => [...viewer.renderer.panels.get('p1').draws.values()].find((d) => d.trueSize);
const ready = (async () => {
  await viewer.loadArrays(scene, {
    'orbit/offsets': Uint32Array.of(0, SAMPLES),
    'orbit/positions': { data: positions, shape: [SAMPLES, 3] },
    'orbit/time': time,
    'b/rings': await strip(),
  });
  while (body() === undefined) await frame();
  await body().ready;
  while (!body().sphere.rings[0].visible || body().sphere.ringUniforms.alpha.value < 1) await frame();
  for (let i = 0; i < 3; i++) await frame();
})();
async function pose(camera, target) {
  const p = viewer.renderer.panels.get('p1');
  const k = p.scene.scale;
  p.camera.position.set(camera[0] * k.x, camera[1] * k.y, camera[2] * k.z);
  p.controls.target.set(target[0] * k.x, target[1] * k.y, target[2] * k.z);
  p.controls.update();
  viewer.renderer.onChange();
  for (let i = 0; i < 4; i++) await frame();
}
function project(q) {
  const p = viewer.renderer.panels.get('p1');
  const c = viewer.renderer.canvas.getBoundingClientRect();
  const v = p.camera.position.clone().set(q[0], q[1], q[2]).multiply(p.scene.scale).project(p.camera);
  return [Math.round(c.left + ((v.x + 1) / 2) * p.rect.w + p.rect.x), Math.round(c.top + ((1 - v.y) / 2) * p.rect.h + p.rect.y)];
}
async function pixels(png) {
  const shot = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob());
  const c = new OffscreenCanvas(shot.width, shot.height).getContext('2d');
  c.drawImage(shot, 0, 0);
  return c.getImageData(0, 0, shot.width, shot.height);
}
</script></body></html>`;

type Rgb = [number, number, number];
type Point = [number, number, number];

const R = 0.5;
const onSphere = (latitude: number, longitude: number): Point => {
  const [la, lo] = [(latitude * Math.PI) / 180, (longitude * Math.PI) / 180];
  return [R * Math.cos(la) * Math.cos(lo), R * Math.cos(la) * Math.sin(lo), R * Math.sin(la)];
};
const LIT_SIDE: Point = [1, 0, 0];
const IN_SHADOW: Point = [-1, 0, 0];
const BESIDE_SHADOW: Point = [-0.6, -0.8, 0];
const UNDER_RINGS = onSphere(-20, -40);
const BELOW_SHADOW_OF_RINGS = onSphere(-45, -40);

const gray = ([r, g, b]: Rgb) => (r + g + b) / 3;

describe.skipIf(chromePath === null)('the rings of a sphere under a light (light)', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-ring-light-'));
    await build({
      entryPoints: [join(root, 'web/src/index.ts')],
      bundle: true,
      format: 'iife',
      globalName: 'tycho',
      outfile: join(dir, 'tycho.js'),
      logLevel: 'error',
    });
    for (const [name, elevation, light] of [
      ['above', 30, true],
      ['below', -30, true],
      ['unlit-above', 30, false],
      ['unlit-below', -30, false],
    ] as const)
      writeFileSync(join(dir, `${name}.html`), page(elevation, light));
    writeFileSync(join(dir, 'perspective.html'), page(30, false, 'perspective'));
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const colors = async (name: string, points: Point[], from: [Point, Point] | null = null): Promise<Rgb[]> => {
    await chrome.send('Page.navigate', { url: `file://${join(dir, name)}.html` });
    await chrome.evaluate(`new Promise((r) => { const t = () => (typeof ready === 'object' ? r(1) : setTimeout(t, 30)); t(); })`);
    await chrome.evaluate(`ready`);
    if (from !== null) await chrome.evaluate(`pose(${JSON.stringify(from[0])}, ${JSON.stringify(from[1])})`);
    const { data } = (await chrome.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: W, height: H, scale: 1 } })) as { data: string };
    return chrome.evaluate<Rgb[]>(`(async () => {
      const { data } = await pixels('${data}');
      return ${JSON.stringify(points)}.map((q) => { const [x, y] = project(q); const i = 4 * (y * ${W} + x); return [data[i], data[i + 1], data[i + 2]]; });
    })()`);
  };

  it('draws the rings in the shadow of the sphere at the night level, and the rest of the face toward the light at full brightness', async () => {
    const [lit, shadow, beside] = await colors('above', [LIT_SIDE, IN_SHADOW, BESIDE_SHADOW]);
    expect(lit, 'on the side of the light').toEqual(RING);
    expect(beside, 'beside the shadow').toEqual(RING);
    expect(gray(shadow!), `in the shadow ${shadow}`).toBeLessThan(0.2 * gray(RING));
  }, 60000);

  it('draws the face of the rings away from the light dimmer', async () => {
    const [above] = await colors('above', [LIT_SIDE]);
    const [below] = await colors('below', [LIT_SIDE]);
    expect(gray(below!), `below ${below}, above ${above}`).toBeLessThan(0.6 * gray(above!));
    expect(gray(below!)).toBeGreaterThan(0.2 * gray(above!));
  }, 60000);

  it('darkens the day side of the sphere under the shadow of the rings', async () => {
    const [under, outside] = await colors('below', [UNDER_RINGS, BELOW_SHADOW_OF_RINGS]);
    expect(gray(under!), `under the rings ${under}, outside ${outside}`).toBeLessThan(0.6 * gray(outside!));
  }, 60000);

  it('draws the rings in front of a perspective camera while their sphere lies wholly behind it', async () => {
    const [ring] = await colors(
      'perspective',
      [[1, 0, 0]],
      [
        [0.55, 0, 0.05],
        [0.56, 0, 0.049],
      ],
    );
    expect(ring).toEqual(RING);
  }, 60000);

  it('draws the rings on the panel of a perspective camera while their sphere lies beside the panel', async () => {
    const [ring] = await colors(
      'perspective',
      [[1.1, 0, 0]],
      [
        [1.1, -1, 0.3],
        [1.1, 0, 0],
      ],
    );
    expect(ring).toEqual(RING);
  }, 60000);

  it('draws the rings of a scene without a light in the colors of their map on both faces', async () => {
    for (const name of ['unlit-above', 'unlit-below']) for (const c of await colors(name, [LIT_SIDE, IN_SHADOW, BESIDE_SHADOW])) expect(c, name).toEqual(RING);
  }, 60000);
});
