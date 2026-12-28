import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the image of a body needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const W = 800;
const H = 600;

const page = (camera: string, keyed = true, z = 0): string => `<!doctype html><html><head><meta charset="utf-8">
<style>html, body { margin: 0; height: 100%; background: #000; } tycho-viewer { display: block; width: 100vw; height: 100vh; }</style>
<script src="tycho.js"></script></head><body><tycho-viewer theme="dark"></tycho-viewer><script>
const viewer = document.querySelector('tycho-viewer');
const SAMPLES = 361;
const orbit = (radius) => {
  const positions = new Float64Array(3 * SAMPLES);
  for (let i = 0; i < SAMPLES; i++) {
    const th = (2 * Math.PI * i) / (SAMPLES - 1);
    positions[3 * i] = radius * Math.cos(th);
    positions[3 * i + 1] = radius * Math.sin(th);
  }
  return { data: positions, shape: [SAMPLES, 3] };
};
const time = Float64Array.from({ length: SAMPLES }, (_, i) => i);
const set = (name) => ({ frame: 'a', trajectories: 1, offsets: 'offsets', positions: name + '/positions', channels: { time: { array: 'time' } } });
const camera = ${camera};
if (${keyed}) camera.keyframes = [camera.kind === '2d' ? { at: 0, width: 4, center: [30, 0] } : { at: 0, center: [30, 0, ${z}], width: 4, azimuth: -90, elevation: 20 }];
const scene = {
  format: 'tycho-scene', version: '0.6', title: 'The image of a body',
  frames: { a: {} },
  bodies: { b: { frame: 'a', position: [30, 0, ${z}], color: '#808080', label: 'Body', image: 'b/image' } },
  trajectory_sets: { near: set('near'), far: set('far') },
  inputs: { show: { kind: 'toggle', default: true, scope: 'shared' } },
  clock: { mode: 'fraction', channels: ['time'], frame_count: 120 },
  panels: {
    main: {
      frame: 'a', camera, reference: { sets: { set: 'near' }, member: { index: 0 } },
      layers: [
        { kind: 'trajectories', sets: { set: 'near' }, members: 'all', color: '#ffffff', width: 1 },
        { kind: 'trajectories', sets: { set: 'far' }, members: 'all', color: '#ffffff', width: 1, visible: { input: 'show' } },
        { kind: 'body', body: 'b', size: 24 },
      ],
    },
  },
  initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
};
async function red() {
  const c = new OffscreenCanvas(32, 32);
  const g = c.getContext('2d');
  g.fillStyle = '#ff0000';
  g.fillRect(0, 0, 32, 32);
  return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
}
const frame = () => new Promise((r) => requestAnimationFrame(r));
const body = () => [...viewer.renderer.panels.get('p1').draws.values()].find((d) => d.layer?.body === 'b');
const ready = (async () => {
  await viewer.loadArrays(scene, {
    offsets: Uint32Array.of(0, SAMPLES),
    'near/positions': orbit(1),
    'far/positions': orbit(40),
    time,
    'b/image': await red(),
  });
  viewer.pause();
  while (body() === undefined) await frame();
  await body().ready;
  for (let i = 0; i < 3; i++) await frame();
})();
async function reds(png) {
  const shot = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob());
  const c = new OffscreenCanvas(shot.width, shot.height).getContext('2d');
  c.drawImage(shot, 0, 0);
  const { data } = c.getImageData(0, 0, shot.width, shot.height);
  let n = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i] > 150 && data[i + 1] < 60 && data[i + 2] < 60) n++;
  return n;
}
</script></body></html>`;

describe.skipIf(chromePath === null)('the image of a body', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-body-image-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, '3d.html'), page(`{ kind: '3d', projection: 'orthographic' }`));
    writeFileSync(join(dir, 'perspective.html'), page(`{ kind: '3d' }`));
    writeFileSync(join(dir, 'stretched.html'), page(`{ kind: '3d', stretch: [1, 1, 0.01] }`, true, 50));
    writeFileSync(join(dir, '2d.html'), page(`{ kind: '2d' }`));
    writeFileSync(join(dir, '3d-unkeyed.html'), page(`{ kind: '3d', projection: 'orthographic' }`, false));
    writeFileSync(join(dir, '2d-unkeyed.html'), page(`{ kind: '2d' }`, false));
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const reds = async (): Promise<number> => {
    const { data } = (await chrome.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: W, height: H, scale: 1 } })) as { data: string };
    return chrome.evaluate<number>(`reds('${data}')`);
  };

  it.each(['3d', 'perspective', 'stretched', '2d'])(
    'stays displayed in a %s panel with a keyed camera when a toggle changes the layers shown while the clock is paused',
    async (name) => {
      await chrome.send('Page.navigate', { url: `file://${join(dir, name)}.html` });
      await chrome.evaluate(`new Promise((r) => { const t = () => (typeof ready === 'object' ? r(1) : setTimeout(t, 30)); t(); })`);
      await chrome.evaluate(`ready`);
      expect(await reds()).toBeGreaterThan(100);
      for (const shown of [false, true]) {
        const visible = await chrome.evaluate<boolean>(`(async () => {
          viewer.setInput('show', ${shown});
          for (let i = 0; i < 3; i++) await frame();
          return body().point.visible;
        })()`);
        expect({ shown, visible, red: (await reds()) > 100 }).toEqual({ shown, visible: true, red: true });
      }
    },
    60000,
  );

  it.each(['3d', 'perspective', '2d'])(
    'keeps the camera that the person moved in a %s panel with a keyed camera when a toggle changes the layers shown',
    async (name) => {
      await chrome.send('Page.navigate', { url: `file://${join(dir, name)}.html` });
      await chrome.evaluate(`new Promise((r) => { const t = () => (typeof ready === 'object' ? r(1) : setTimeout(t, 30)); t(); })`);
      await chrome.evaluate(`ready`);
      const button = 'left';
      const path = [
        [W / 2, H / 2],
        [W / 2 + 40, H / 2 + 20],
        [W / 2 + 80, H / 2 + 40],
      ];
      await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: path[0]![0], y: path[0]![1], button, buttons: 1, clickCount: 1 });
      for (const [x, y] of path.slice(1)) await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button, buttons: 1 });
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: path[2]![0], y: path[2]![1], button, buttons: 0, clickCount: 1 });
      const pose = `(async () => {
        for (let i = 0; i < 3; i++) await frame();
        const p = viewer.renderer.panels.get('p1');
        const c = p.camera;
        return { off: viewer.renderer.offKeys('p1'), pose: [...c.position.toArray(), ...c.quaternion.toArray(), c.zoom].map((x) => x.toPrecision(9)).join() };
      })()`;
      const moved = await chrome.evaluate<{ off: boolean; pose: string }>(pose);
      expect(moved.off).toBe(true);
      for (const shown of [false, true]) {
        await chrome.evaluate(`viewer.setInput('show', ${shown})`);
        expect({ shown, ...(await chrome.evaluate<{ off: boolean; pose: string }>(pose)) }).toEqual({ shown, ...moved });
      }
    },
    60000,
  );

  it.each(['3d-unkeyed', '2d-unkeyed'])(
    'keeps the camera of a %s panel that the person did not move when a toggle hides and shows a layer',
    async (name) => {
      await chrome.send('Page.navigate', { url: `file://${join(dir, name)}.html` });
      await chrome.evaluate(`new Promise((r) => { const t = () => (typeof ready === 'object' ? r(1) : setTimeout(t, 30)); t(); })`);
      await chrome.evaluate(`ready`);
      const pose = `(async () => {
        for (let i = 0; i < 3; i++) await frame();
        const c = viewer.renderer.panels.get('p1').camera;
        return [...c.position.toArray(), ...c.quaternion.toArray(), c.zoom, c.top ?? 0].map((x) => x.toPrecision(9)).join();
      })()`;
      const before = await chrome.evaluate<string>(pose);
      for (const shown of [false, true]) {
        await chrome.evaluate(`viewer.setInput('show', ${shown})`);
        expect({ shown, pose: await chrome.evaluate<string>(pose) }).toEqual({ shown, pose: before });
      }
    },
    60000,
  );
});
