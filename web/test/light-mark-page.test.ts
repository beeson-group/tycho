import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI)
  throw new Error('the test of the mark of the light needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const W = 800;
const H = 500;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
html, body { margin: 0; background: #000; }
tycho-viewer { position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px; }
</style><script src="tycho.js"></script></head><body>
<script>
function scene(view, lit) {
  return {
    format: 'tycho-scene', version: '0.6', requires: lit ? ['camera.keyframes_3d', 'bodies.radius', 'bodies.light'] : ['camera.keyframes_3d', 'bodies.radius'], title: 'light mark',
    theme: { background: '#000000', foreground: '#ffffff', grid: '#808080' },
    frames: { a: {} },
    bodies: {
      sun: { frame: 'a', position: [0, 0, 0], radius: 0.3, color: '#ffc040' },
      planet: { frame: 'a', position: [10, 0, 0], radius: 0.2, color: '#3c78dc' },
    },
    ...(lit ? { light: 'sun' } : {}),
    trajectory_sets: { s: { frame: 'a', trajectories: 1, offsets: 'off', positions: 'pos', channels: { time: { array: 'time' } } } },
    clock: { mode: 'fraction', channels: ['time'], frame_count: 4 },
    readouts: [{ place: 'panel', parts: ['time = ', { channel: 'time', digits: 2 }] }],
    panels: { main: {
      frame: 'a', reference: { sets: { set: 's' }, member: { index: 0 } },
      camera: { kind: '3d', up: 'z', projection: 'perspective', keyframes: [{ at: 0, ...view }] },
      layers: [{ kind: 'body', body: 'sun', true_size: true }, { kind: 'body', body: 'planet', true_size: true }],
    } },
    initial: { clock: { channel: 'time' }, panels: { main: { panel: 'main' } }, layout: { kind: 'panel', id: 'main' } },
  };
}
const arrays = { off: Uint32Array.of(0, 2), pos: { data: Float64Array.of(10, 0, 0, 10, 0, 0), shape: [2, 3] }, time: Float64Array.of(0, 1) };
const frame = () => new Promise((r) => requestAnimationFrame(r));
async function show(view, lit = true) {
  document.querySelector('tycho-viewer')?.remove();
  const v = document.createElement('tycho-viewer');
  document.body.append(v);
  await v.loadArrays(scene(view, lit), arrays);
  v.pause();
  for (let k = 0; k < 3; k++) await frame();
  await new Promise((r) => setTimeout(r, 250));
  for (let k = 0; k < 2; k++) await frame();
  return v;
}
function measure() {
  const v = document.querySelector('tycho-viewer');
  const p = v.renderer.panels.get('main');
  const canvas = v.renderer.canvas.getBoundingClientRect();
  const x0 = canvas.left + p.rect.x, y0 = canvas.top + p.rect.y;
  const client = (q) => q === null ? null : [x0 + q[0], y0 + q[1]];
  const host = v.shadowRoot.querySelector('.panel');
  const box = host.getBoundingClientRect();
  const strip = host.querySelector('tycho-tool-strip');
  const band = { left: strip === null || strip.offsetWidth === 0 ? box.left : strip.getBoundingClientRect().right, right: box.right, top: host.querySelector('.pheader').getBoundingClientRect().bottom, bottom: host.querySelector('.preadout').getBoundingClientRect().top };
  const cam = p.camera;
  cam.updateMatrixWorld();
  const k = p.scene.scale;
  const view = (x) => cam.position.clone().set(...x).multiply(k).applyMatrix4(cam.matrixWorldInverse);
  const screen = (x) => { const s = cam.position.clone().set(...x).multiply(k).project(cam); return [x0 + ((s.x + 1) / 2) * p.rect.w, y0 + ((1 - s.y) / 2) * p.rect.h]; };
  const b = [10, 0, 0];
  const step = [10 - 1e-4 * 10, 0, 0];
  const s0 = screen(b), s1 = screen(step);
  const n = Math.hypot(s1[0] - s0[0], s1[1] - s0[1]);
  return {
    mark: client(p.lightMarkAt),
    made: v.renderer.lightMark !== null,
    band,
    body: s0,
    toward: n > 0 ? [(s1[0] - s0[0]) / n, (s1[1] - s0[1]) / n] : null,
    sun: screen([0, 0, 0]),
    sunBehind: view([0, 0, 0]).z > 0,
    camera: cam.position.toArray(),
  };
}
async function pixels(png) {
  const shot = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob());
  const c = new OffscreenCanvas(shot.width, shot.height).getContext('2d');
  c.drawImage(shot, 0, 0);
  return c.getImageData(0, 0, shot.width, shot.height);
}
const warm = (d, i) => d[i] > 60 && d[i + 1] > 35 && d[i + 2] < d[i + 1] - 10;
function warmAround(d, w, x, y, r) {
  let n = 0;
  for (let j = Math.round(y - r); j <= Math.round(y + r); j++)
    for (let i = Math.round(x - r); i <= Math.round(x + r); i++) if (warm(d, 4 * (j * w + i))) n++;
  return n;
}
</script></body></html>`;

interface Measure {
  mark: [number, number] | null;
  made: boolean;
  band: { left: number; right: number; top: number; bottom: number };
  body: [number, number];
  toward: [number, number] | null;
  sun: [number, number];
  sunBehind: boolean;
  camera: [number, number, number];
}

const unit = (a: [number, number], b: [number, number]): [number, number] => {
  const n = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return [(b[0] - a[0]) / n, (b[1] - a[1]) / n];
};

describe.skipIf(chromePath === null)('the mark of the light at the edge of a 3d panel', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-light-mark-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'page.html'), PAGE);
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(
      `new Promise((r) => { const t = () => (typeof show === 'function' && customElements.get('tycho-viewer') ? r(1) : setTimeout(t, 30)); t(); })`,
    );
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const at = async (view: object, lit = true): Promise<Measure> =>
    chrome.evaluate<Measure>(`(async () => { await show(${JSON.stringify(view)}, ${lit}); return measure(); })()`);
  const outside = { center: [10, 0, 0], width: 2, azimuth: -60, elevation: 30 };

  it('is not drawn while the light is inside the panel', async () => {
    const m = await at({ center: [5, 0, 0], width: 16, azimuth: -90, elevation: 30 });
    expect(m.mark, JSON.stringify(m)).toBe(null);
  }, 30000);

  it('lies whole between the header and the readout, at the edge toward the light, while the light is outside the panel', async () => {
    const m = await at(outside);
    const message = JSON.stringify(m);
    expect(m.mark, message).not.toBe(null);
    const [x, y] = m.mark!;
    expect(x - 7, message).toBeGreaterThanOrEqual(m.band.left);
    expect(x + 7, message).toBeLessThanOrEqual(m.band.right);
    expect(y - 7, message).toBeGreaterThanOrEqual(m.band.top);
    expect(y + 7, message).toBeLessThanOrEqual(m.band.bottom);
    expect(Math.min(x - 7 - m.band.left, m.band.right - x - 7, y - 7 - m.band.top, m.band.bottom - y - 7), message).toBeLessThan(6);
    const u = unit(m.body, m.mark!);
    expect(Math.hypot(u[0] - m.toward![0], u[1] - m.toward![1]), message).toBeLessThan(0.01);
  }, 30000);

  it('keeps clear of the tool strip at the size of a phone', async () => {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await chrome.evaluate(`document.head.insertAdjacentHTML('beforeend', '<style id="phone">tycho-viewer { width: 390px; height: 844px; }</style>')`);
    try {
      const m = await at(outside);
      const strip = await chrome.evaluate<{ left: number; right: number; top: number; bottom: number }>(
        `(() => { const r = document.querySelector('tycho-viewer').shadowRoot.querySelector('tycho-tool-strip').getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; })()`,
      );
      const message = JSON.stringify({ m, strip });
      expect(m.mark, message).not.toBe(null);
      const [x, y] = m.mark!;
      expect(strip.right - strip.left, message).toBeGreaterThan(24);
      expect(y + 7 > strip.top && y - 7 < strip.bottom, message).toBe(true);
      expect(x - 7, message).toBeGreaterThanOrEqual(strip.right);
      expect(x - 7 - strip.right, message).toBeLessThan(6);
    } finally {
      await chrome.evaluate(`document.getElementById('phone').remove()`);
      await chrome.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    }
  }, 30000);

  it('is drawn in the color of the light, and no line is drawn from the body to it', async () => {
    const m = await at(outside);
    const { data } = (await chrome.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: W, height: H, scale: 1 } })) as { data: string };
    const lit = await chrome.evaluate<{ mark: number; line: number }>(`(async () => {
      const { data: d } = await pixels('${data}');
      const from = ${JSON.stringify(m.body)};
      const to = ${JSON.stringify(m.mark)};
      const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
      let line = 0;
      for (let s = 30; s < length - 14; s += 1) line += warmAround(d, ${W}, from[0] + (s / length) * (to[0] - from[0]), from[1] + (s / length) * (to[1] - from[1]), 1);
      return { mark: warmAround(d, ${W}, to[0], to[1], 7), line };
    })()`);
    expect(lit.mark, JSON.stringify({ m, lit })).toBeGreaterThan(15);
    expect(lit.line, JSON.stringify({ m, lit })).toBe(0);
  }, 30000);

  it('lies at the edge in the direction that the light lies in while the light is behind the camera', async () => {
    let m: Measure | null = null;
    for (const azimuth of [0, 90, 180, -90]) {
      const r = await at({ center: [10, 0, 0], width: 2, azimuth, elevation: 10 });
      if (r.sunBehind) m = r;
    }
    expect(m).not.toBe(null);
    const message = JSON.stringify(m);
    expect(m!.mark, message).not.toBe(null);
    const u = unit(m!.body, m!.mark!);
    expect(Math.hypot(u[0] - m!.toward![0], u[1] - m!.toward![1]), message).toBeLessThan(0.01);
  }, 60000);

  it('is not drawn while the light lies on the line of sight, before or behind the camera', async () => {
    const seen: Measure[] = [];
    for (const azimuth of [0, 90, 180, -90]) seen.push(await at({ center: [10, 0, 0], width: 2, azimuth, elevation: 0 }));
    const before = seen.find((m) => m.camera[0] > 10 + 1e-6);
    const behind = seen.find((m) => m.camera[0] < 10 - 1e-6);
    expect(before, JSON.stringify(seen)).not.toBe(undefined);
    expect(behind, JSON.stringify(seen)).not.toBe(undefined);
    expect(before!.mark, JSON.stringify(before)).toBe(null);
    expect(behind!.sunBehind, JSON.stringify(behind)).toBe(true);
    expect(behind!.mark, JSON.stringify(behind)).toBe(null);
  }, 60000);

  it('is not made in a scene without a light', async () => {
    const m = await at(outside, false);
    expect(m.made, JSON.stringify(m)).toBe(false);
    expect(m.mark, JSON.stringify(m)).toBe(null);
  }, 30000);

  it('is drawn in a video export as on the page', async () => {
    const m = await at(outside);
    const r = await chrome.evaluate<{ mark: number }>(`(async () => {
      const v = document.querySelector('tycho-viewer');
      const stop = new AbortController();
      let frame = null;
      await v.exportVideo({
        size: { width: ${W}, height: ${H}, pixelRatio: 1 }, start: 0, signal: stop.signal,
        onFrame: (f) => { frame = f; stop.abort(); },
      }).catch((e) => { if (e.name !== 'AbortError') throw e; });
      const g = frame.getContext('2d');
      const d = g.getImageData(0, 0, frame.width, frame.height).data;
      const strip = ${m.band.left} - v.shadowRoot.querySelector('.panel').getBoundingClientRect().left;
      const at = [${m.mark![0]} - strip, ${m.mark![1]}];
      return { mark: warmAround(d, frame.width, at[0], at[1], 9) };
    })()`);
    expect(r.mark, JSON.stringify({ m, r })).toBeGreaterThan(15);
  }, 60000);
});
