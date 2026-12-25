import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI)
  throw new Error('the test of the glow of the light needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const W = 800;
const H = 500;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
html, body { margin: 0; background: #000; }
tycho-viewer { position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px; }
</style><script src="tycho.js"></script></head><body>
<script>
function scene(view, lit, background, sunRadius) {
  return {
    format: 'tycho-scene', version: '0.6', requires: lit ? ['camera.keyframes_3d', 'bodies.radius', 'bodies.light'] : ['camera.keyframes_3d', 'bodies.radius'], title: 'light glow',
    theme: { background, foreground: background === '#000000' ? '#ffffff' : '#000000', grid: '#808080' },
    frames: { a: {} },
    bodies: {
      sun: { frame: 'a', position: [0, 0, 0], radius: sunRadius, color: '#ffc040' },
      planet: { frame: 'a', position: [10, 0, 0], radius: 0.2, color: '#3c78dc' },
    },
    ...(lit ? { light: 'sun' } : {}),
    trajectory_sets: { s: { frame: 'a', trajectories: 1, offsets: 'off', positions: 'pos', channels: { time: { array: 'time' } } } },
    clock: { mode: 'fraction', channels: ['time'], frame_count: 4 },
    panels: { main: {
      frame: 'a', reference: { sets: { set: 's' }, member: { index: 0 } },
      camera: { kind: '3d', up: 'z', projection: 'perspective', keyframes: [{ at: 0, ...view }] },
      layers: [{ kind: 'body', body: 'sun', true_size: true, size: 14 }, { kind: 'body', body: 'planet', true_size: true }],
    } },
    initial: { clock: { channel: 'time' }, panels: { main: { panel: 'main' } }, layout: { kind: 'panel', id: 'main' } },
  };
}
const arrays = { off: Uint32Array.of(0, 2), pos: { data: Float64Array.of(10, 0, 0, 10, 0, 0), shape: [2, 3] }, time: Float64Array.of(0, 1) };
const frame = () => new Promise((r) => requestAnimationFrame(r));
async function show(view, lit = true, background = '#000000', sunRadius = 0.3) {
  document.querySelector('tycho-viewer')?.remove();
  const v = document.createElement('tycho-viewer');
  document.body.append(v);
  await v.loadArrays(scene(view, lit, background, sunRadius), arrays);
  v.pause();
  for (let k = 0; k < 3; k++) await frame();
  while (!v.drawn || v.raf !== 0 || v.renderer.refineTimer !== null) await frame();
  for (let k = 0; k < 2; k++) await frame();
  return v;
}
function measure() {
  const v = document.querySelector('tycho-viewer');
  const p = v.renderer.panels.get('main');
  const canvas = v.renderer.canvas.getBoundingClientRect();
  const x0 = canvas.left + p.rect.x, y0 = canvas.top + p.rect.y;
  const cam = p.camera;
  cam.updateMatrixWorld();
  const k = p.scene.scale;
  const at = (x) => cam.position.clone().set(...x).multiply(k);
  const screen = (x) => { const s = at(x).project(cam); return [x0 + ((s.x + 1) / 2) * p.rect.w, y0 + ((1 - s.y) / 2) * p.rect.h]; };
  const sun = [...p.draws.values()].find((d) => d.isLight === true);
  const disc = sun?.disc ?? null;
  return {
    sun: screen([0, 0, 0]),
    mirrored: [2 * (x0 + p.rect.w / 2) - screen([0, 0, 0])[0], 2 * (y0 + p.rect.h / 2) - screen([0, 0, 0])[1]],
    sunBehind: at([0, 0, 0]).applyMatrix4(cam.matrixWorldInverse).z > 0,
    planetBehind: at([10, 0, 0]).applyMatrix4(cam.matrixWorldInverse).z > 0,
    radius: disc === null ? null : disc.radius,
    least: sun === undefined ? null : sun.size / 2,
    disc: disc === null ? null : [x0 + p.rect.w / 2 + disc.x, y0 + p.rect.h / 2 - disc.y],
    planet: screen([10, 0, 0]),
    panel: [x0, y0, x0 + p.rect.w, y0 + p.rect.h],
    mark: p.lightMarkAt === null ? null : [x0 + p.lightMarkAt[0], y0 + p.lightMarkAt[1]],
    camera: cam.position.toArray(),
  };
}
async function pose(camera, target) {
  const v = document.querySelector('tycho-viewer');
  const p = v.renderer.panels.get('main');
  const k = p.scene.scale;
  p.camera.position.set(camera[0] * k.x, camera[1] * k.y, camera[2] * k.z);
  p.controls.target.set(target[0] * k.x, target[1] * k.y, target[2] * k.z);
  p.controls.update();
  v.renderer.onChange();
  for (let i = 0; i < 4; i++) await frame();
}
async function pixels(png) {
  const shot = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob());
  const c = new OffscreenCanvas(shot.width, shot.height).getContext('2d');
  c.drawImage(shot, 0, 0);
  return c.getImageData(0, 0, shot.width, shot.height);
}
function spread(d, w, x, y, r) {
  const low = [255, 255, 255], high = [0, 0, 0];
  for (let j = Math.ceil(y - r); j <= Math.floor(y + r); j++)
    for (let i = Math.ceil(x - r); i <= Math.floor(x + r); i++) {
      if (Math.hypot(i + 0.5 - x, j + 0.5 - y) > r) continue;
      for (let c = 0; c < 3; c++) {
        const q = d[4 * (j * w + i) + c];
        low[c] = Math.min(low[c], q);
        high[c] = Math.max(high[c], q);
      }
    }
  return Math.max(...high.map((q, c) => q - low[c]));
}
async function withoutGlow() {
  const v = document.querySelector('tycho-viewer');
  v.renderer.lightGlow.set = () => false;
  v.renderer.onChange();
  for (let k = 0; k < 4; k++) await frame();
}
function limb(glowing, bare, w, panel) {
  const sum = (d, q) => d[4 * q] + d[4 * q + 1] + d[4 * q + 2];
  const [x0, y0, x1, y1] = [Math.ceil(panel[0]) + 4, Math.ceil(panel[1]) + 40, Math.floor(panel[2]) - 4, Math.floor(panel[3]) - 4];
  const within = (i, j, reach, sphere) => {
    for (let dj = -reach; dj <= reach; dj++)
      for (let di = -reach; di <= reach; di++) {
        if (di * di + dj * dj > reach * reach) continue;
        const [x, y] = [i + di, j + dj];
        if (x < x0 || y < y0 || x >= x1 || y >= y1) continue;
        if (sum(bare, y * w + x) > 24 === sphere) return true;
      }
    return false;
  };
  const found = { inside: 0, covered: 0, beside: 0, dark: 0, firstCovered: null, firstDark: null };
  for (let j = y0; j < y1; j++)
    for (let i = x0; i < x1; i++) {
      const q = j * w + i;
      if (sum(bare, q) > 24) {
        if (within(i, j, 4, false)) {
          if (sum(glowing, q) > 300) continue;
          found.dark++;
          found.firstDark ??= [i, j];
          continue;
        }
        found.inside++;
        if ([0, 1, 2].every((c) => Math.abs(glowing[4 * q + c] - bare[4 * q + c]) <= 8)) continue;
        found.covered++;
        found.firstCovered ??= [i, j];
      } else if (within(i, j, 3, true) && !within(i, j, 1, true)) {
        found.beside++;
        if (sum(glowing, q) > 300) continue;
        found.dark++;
        found.firstDark ??= [i, j];
      }
    }
  return found;
}
function ring(d, w, h, x, y, r, channel = 0) {
  let sum = 0, n = 0;
  for (let k = 0; k < 72; k++) {
    const i = Math.round(x + r * Math.cos((k * Math.PI) / 36)), j = Math.round(y + r * Math.sin((k * Math.PI) / 36));
    if (i < 0 || j < 0 || i >= w || j >= h) continue;
    sum += d[4 * (j * w + i) + channel];
    n++;
  }
  return n === 0 ? null : sum / n;
}
async function hideText() {
  const style = document.createElement('style');
  style.textContent = '* { color: transparent !important; } tycho-tool-strip { visibility: hidden !important; }';
  document.querySelector('tycho-viewer').shadowRoot.append(style);
  for (let k = 0; k < 3; k++) await frame();
}
function warmOutside(d, w, area, boxes) {
  let n = 0, first = null, last = null;
  for (let j = Math.ceil(area[1]); j < Math.floor(area[3]); j++)
    for (let i = Math.ceil(area[0]); i < Math.floor(area[2]); i++) {
      if (boxes.some(([x, y, r]) => Math.abs(i - x) <= r && Math.abs(j - y) <= r)) continue;
      const q = 4 * (j * w + i);
      if (d[q] > 12 && d[q] > d[q + 2] + 6) {
        n++;
        first ??= [i, j, d[q], d[q + 1], d[q + 2]];
        last = [i, j, d[q], d[q + 1], d[q + 2]];
      }
    }
  return { n, first, last };
}
</script></body></html>`;

interface Measure {
  sun: [number, number];
  mirrored: [number, number];
  sunBehind: boolean;
  planetBehind: boolean;
  radius: number | null;
  least: number | null;
  disc: [number, number] | null;
  planet: [number, number];
  panel: [number, number, number, number];
  mark: [number, number] | null;
  camera: [number, number, number];
}

describe.skipIf(chromePath === null)('the glow of the light in a 3d panel', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-light-glow-'));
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

  const at = async (view: object, lit = true, background = '#000000', sunRadius = 0.3): Promise<Measure> =>
    chrome.evaluate<Measure>(`(async () => { await show(${JSON.stringify(view)}, ${lit}, '${background}', ${sunRadius}); return measure(); })()`);
  const shot = async (): Promise<string> =>
    ((await chrome.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: W, height: H, scale: 1 } })) as { data: string }).data;
  const red = async (m: Measure, pixels: number): Promise<number | null> =>
    chrome.evaluate<number | null>(
      `(async () => { const { data: d } = await pixels('${await shot()}'); return ring(d, ${W}, ${H}, ${m.sun[0]}, ${m.sun[1]}, ${pixels}); })()`,
    );
  let warm = '';
  const warmOutside = async (m: Measure, boxes: [number, number, number][]): Promise<number> => {
    await chrome.evaluate('hideText()');
    const found = await chrome.evaluate<{ n: number }>(
      `(async () => { const { data: d } = await pixels('${await shot()}'); return warmOutside(d, ${W}, ${JSON.stringify(m.panel)}, ${JSON.stringify(boxes)}); })()`,
    );
    warm = JSON.stringify({ found, m });
    return found.n;
  };

  const near = { center: [0, 0, 0], width: 6, azimuth: -60, elevation: 30 };
  const far = { center: [0, 0, 0], width: 6000, azimuth: -60, elevation: 30 };
  const fromPlanet = (azimuth: number, elevation: number): object => ({ center: [10, 0, 0], width: 2, azimuth, elevation });

  it('is displayed around the body that is the light, and not around the same body in a scene without a light', async () => {
    const lit = await at(near);
    expect(lit.radius, JSON.stringify(lit)).toBeGreaterThan(20);
    const glow = await red(lit, 1.5 * lit.radius!);
    const unlit = await at(near, false);
    const none = await red(unlit, 1.5 * lit.radius!);
    expect(none, JSON.stringify(unlit)).toBe(0);
    expect(glow, JSON.stringify(lit)).toBeGreaterThan(80);
  }, 60000);

  it('is not displayed with the attribute true-size around a light smaller than 1 px, and is displayed at the size of a larger one', async () => {
    const trueSize = `(async () => {
      document.querySelector('tycho-viewer').setAttribute('true-size', '');
      for (let k = 0; k < 4; k++) await frame();
      return measure();
    })()`;
    const small = await at(far);
    expect(await red(small, 3)).toBeGreaterThan(200);
    const hidden = await chrome.evaluate<Measure>(trueSize);
    expect(hidden.radius).toBeNull();
    for (const r of [1, 3, 10, 40]) expect(await red(hidden, r), `${r} px`).toBeLessThan(12);
    const large = await at(near);
    const before = await red(large, 1.5 * large.radius!);
    const shown = await chrome.evaluate<Measure>(trueSize);
    expect(shown.radius).toBeCloseTo(large.radius!, 6);
    expect(await red(shown, 1.5 * shown.radius!)).toBeCloseTo(before!, 0);
  }, 60000);

  it('displays the light as an emitter, bright up to its limb', async () => {
    const lit = await at(near);
    const limb = await red(lit, 0.9 * lit.radius!);
    const unlit = await at(near, false);
    const shaded = await red(unlit, 0.9 * lit.radius!);
    expect(limb, JSON.stringify({ limb, shaded })).toBeGreaterThan(shaded! * 1.3);
  }, 60000);

  it.each([240, 80, 48, 36, 30, 24, 18, 15.5])(
    'makes one even bright disc of the light and of its dot, with no ring and no second disc inside, in a view %f wide',
    async (width) => {
      const m = await at({ center: [0, 0, 0], width, azimuth: -60, elevation: 30 });
      const radius = Math.max(m.radius!, m.least!);
      expect(m.radius, JSON.stringify(m)).toBeLessThan(16);
      const [spread, green] = await chrome.evaluate<[number, number]>(
        `(async () => { const { data: d } = await pixels('${await shot()}'); return [spread(d, ${W}, ${m.sun[0]}, ${m.sun[1]}, ${radius - 1.5}), ring(d, ${W}, ${H}, ${m.sun[0]}, ${m.sun[1]}, ${0.5 * radius}, 1)]; })()`,
      );
      expect(spread, JSON.stringify({ m, spread, green })).toBeLessThanOrEqual(6);
      expect(green, JSON.stringify({ m, spread, green })).toBeGreaterThan(225);
    },
    60000,
  );

  it.each([10, 5, 2.4, 1])(
    'does not display a bright line on the limb of the light in a view %f wide',
    async (width) => {
      const m = await at({ center: [0, 0, 0], width, azimuth: -60, elevation: 30 });
      expect(m.radius, JSON.stringify(m)).toBeGreaterThan(20);
      const [inside, limb, outside] = await chrome.evaluate<number[]>(
        `(async () => { const { data: d } = await pixels('${await shot()}'); return [-4, -0.75, 2].map((by) => ring(d, ${W}, ${H}, ${m.sun[0]}, ${m.sun[1]}, ${m.radius} + by, 1)); })()`,
      );
      expect(limb, JSON.stringify({ m, inside, limb, outside })).toBeLessThanOrEqual(Math.max(inside!, outside!) + 4);
    },
    60000,
  );

  it.each([10, 2.4, 1])(
    'starts at the outline of the sphere of the light, which the perspective widens from near, in a view %f wide',
    async (width) => {
      const view = { center: [0, 0, 0], width, azimuth: -60, elevation: 30 };
      const unlit = await at(view, false);
      const outline = await chrome.evaluate<number>(`(async () => {
        const { data: d } = await pixels('${await shot()}');
        const j = Math.round(${unlit.sun[1]});
        let i = Math.round(${unlit.sun[0]});
        while (i < ${W} && d[4 * (j * ${W} + i)] + d[4 * (j * ${W} + i) + 1] + d[4 * (j * ${W} + i) + 2] > 24) i++;
        return i - ${unlit.sun[0]};
      })()`);
      const lit = await at(view);
      expect(outline, JSON.stringify({ lit, outline })).toBeGreaterThan(20);
      expect(Math.abs(lit.radius! - outline), JSON.stringify({ lit, outline })).toBeLessThanOrEqual(1.5);
    },
    60000,
  );

  it.each([
    { center: [0, 0, 0], width: 1, azimuth: -60, elevation: 30 },
    { center: [0.22, 0, 0], width: 1, azimuth: -90, elevation: 0 },
    { center: [-0.15, 0, 0.03], width: 1, azimuth: -90, elevation: 0 },
    { center: [0.2, 0.24, 0.05], width: 1, azimuth: 40, elevation: 10 },
    { center: [0.3, 0, 0.02], width: 0.6, azimuth: -90, elevation: 0 },
    { center: [0.165, 0.0729, 0], width: 0.3, azimuth: -90, elevation: 0 },
    { center: [0.15, 0.03, 0.05], width: 0.3, azimuth: -90, elevation: 0 },
    { center: [0.19264, 0.2197, 0], width: 0.3, azimuth: -90, elevation: 0 },
    { center: [-0.19264, 0.2197, 0.01], width: 0.3, azimuth: -90, elevation: 0 },
    { center: [0.186, 0.2479, 0], width: 0.3, azimuth: -90, elevation: 0 },
    { center: [-0.19, 0.2522, 0.03], width: 0.3, azimuth: -90, elevation: 0 },
  ])(
    'starts at the outline of the sphere of the light, with no dark pixel on the limb or beside it and no glow over the sphere, in the view %j',
    async (view) => {
      const m = await at(view, true, '#000000', 0.18);
      await chrome.evaluate('hideText()');
      const glowing = await shot();
      await chrome.evaluate('withoutGlow()');
      const found = await chrome.evaluate<{ inside: number; covered: number; beside: number; dark: number }>(`(async () => {
        const [{ data: glowing }, { data: bare }] = [await pixels('${glowing}'), await pixels('${await shot()}')];
        return limb(glowing, bare, ${W}, ${JSON.stringify(m.panel)});
      })()`);
      expect(found.inside, JSON.stringify({ m, found })).toBeGreaterThan(2000);
      expect(found.beside, JSON.stringify({ m, found })).toBeGreaterThan(200);
      expect(found.covered, JSON.stringify({ m, found })).toBe(0);
      expect(found.dark, JSON.stringify({ m, found })).toBe(0);
    },
    60000,
  );

  const SUN_AU = 0.00465047;
  const fromAu = (x: number[]): number[] => x.map((c) => (c * 0.3) / SUN_AU);
  const closeUp = async (target: number[]): Promise<Measure> => {
    await at(near);
    return chrome.evaluate<Measure>(
      `(async () => { await pose(${JSON.stringify(fromAu([0.004651, 0, 0]))}, ${JSON.stringify(fromAu(target))}); return measure(); })()`,
    );
  };

  it('displays a smooth limb of the light, with no dark pixel between it and the glow, from 1.0001 radii from its center', async () => {
    const m = await closeUp([0.00465435035168344, 0.0000959415193938332, 0]);
    const belowTheReadout = [m.panel[0], m.panel[1] + 30, m.panel[2], m.panel[3]];
    await chrome.evaluate('hideText()');
    const glowing = await shot();
    await chrome.evaluate('withoutGlow()');
    const found = await chrome.evaluate<{ inside: number; beside: number; dark: number }>(`(async () => {
      const [{ data: glowing }, { data: bare }] = [await pixels('${glowing}'), await pixels('${await shot()}')];
      return limb(glowing, bare, ${W}, ${JSON.stringify(belowTheReadout)});
    })()`);
    expect(found.inside, JSON.stringify({ m, found })).toBeGreaterThan(2000);
    expect(found.beside, JSON.stringify({ m, found })).toBeGreaterThan(200);
    expect(found.dark, JSON.stringify({ m, found })).toBe(0);
  }, 60000);

  it('displays the sphere of the light whole, uncut by the near plane, from 1.0001 radii from its center with a far target', async () => {
    const m = await closeUp([0.004818517584172003, 0.00479707596969166, 0]);
    await chrome.evaluate('hideText()');
    const dark = await chrome.evaluate<number[][]>(`(async () => {
      const { data: d } = await pixels('${await shot()}');
      const [x0, y0, x1, y1] = ${JSON.stringify(m.panel)};
      const out = [];
      for (let j = Math.ceil(y0) + 40; j < y1 - 4; j += 4)
        for (let i = Math.ceil(x0) + 4; i < x0 + 0.3 * (x1 - x0); i += 4) {
          const q = 4 * (j * ${W} + i);
          if (d[q] + d[q + 1] + d[q + 2] <= 24) out.push([i, j]);
        }
      return out;
    })()`);
    expect(dark.slice(0, 5), JSON.stringify({ m, dark: dark.length })).toEqual([]);
  }, 60000);

  it('is dimmer from far away than from within 215.03 radii, and the light is still a bright disc there', async () => {
    const close = await at(near);
    const full = await red(close, 1.5 * close.radius!);
    const away = await at(far);
    expect(away.radius, JSON.stringify(away)).toBeLessThan(1);
    const dim = await red(away, 1.5 * away.least!);
    const core = await red(away, 2);
    expect(dim, JSON.stringify({ full, dim })).toBeLessThan(full! / 3);
    expect(dim, JSON.stringify({ full, dim })).toBeGreaterThan(0);
    expect(core, JSON.stringify({ core })).toBeGreaterThan(200);
  }, 60000);

  it('is found by the count of warm pixels of the panel, in which the text of the page is not displayed', async () => {
    const m = await at(near);
    expect(await warmOutside(m, []), warm).toBeGreaterThan(1000);
  }, 60000);

  it('is not displayed while the light is behind the camera', async () => {
    let m: Measure | null = null;
    for (const azimuth of [0, 90, 180, -90]) {
      const r = await at(fromPlanet(azimuth, 10));
      if (r.sunBehind) {
        m = r;
        break;
      }
    }
    expect(m).not.toBe(null);
    expect(m!.radius, JSON.stringify(m)).toBe(null);
    expect(m!.mark, JSON.stringify(m)).not.toBe(null);
    expect(await warmOutside(m!, [[m!.mark![0], m!.mark![1], 10]]), warm).toBe(0);
  }, 90000);

  it('does not display a line across the panel while the light straddles the plane of the camera off the panel', async () => {
    const camera = [10, -2, 0.5];
    const target = [12.1, 8, 0.5];
    const m = await chrome.evaluate<Measure>(
      `(async () => { await show(${JSON.stringify(near)}); await pose(${JSON.stringify(camera)}, ${JSON.stringify(target)}); await hideText(); return measure(); })()`,
    );
    expect(m.sunBehind, JSON.stringify(m)).toBe(true);
    expect(m.radius, JSON.stringify(m)).toBeGreaterThan(m.least!);
    const bright = await chrome.evaluate<number>(
      `(async () => { const { data: d } = await pixels('${await shot()}'); const p = ${JSON.stringify(m.panel)}; const k = ${JSON.stringify(m.mark ?? [-99, -99])}; let n = 0;
      for (let j = Math.ceil(p[1]); j < Math.floor(p[3]); j++) for (let i = Math.ceil(p[0]); i < Math.floor(p[2]); i++) {
        if (Math.abs(i - k[0]) <= 10 && Math.abs(j - k[1]) <= 10) continue;
        if (Math.abs(i - ${m.planet[0]}) <= 20 && Math.abs(j - ${m.planet[1]}) <= 20) continue;
        const q = 4 * (j * ${W} + i); if (Math.min(d[q], d[q + 1], d[q + 2]) > 80) n++; }
      return n; })()`,
    );
    expect(bright, JSON.stringify(m)).toBe(0);
  }, 90000);

  it('is not displayed while a nearer body covers the light', async () => {
    let m: Measure | null = null;
    for (const azimuth of [0, 90, 180, -90]) {
      const r = await at(fromPlanet(azimuth, 0));
      if (r.camera[0] > 10 + 1e-6) {
        m = r;
        break;
      }
    }
    expect(m).not.toBe(null);
    expect(m!.radius, JSON.stringify(m)).toBeGreaterThan(0);
    expect(await warmOutside(m!, []), warm).toBe(0);
  }, 90000);

  it('is not displayed while the light is below the horizon of a sphere whose center is behind the camera, and is displayed above it', async () => {
    const PLANET_RADIUS = 0.2;
    const ALTITUDE = 0.005;
    const from = async (degreesFromTheLight: number): Promise<Measure> => {
      const a = (degreesFromTheLight * Math.PI) / 180;
      const camera = [10 + (PLANET_RADIUS + ALTITUDE) * Math.cos(a), (PLANET_RADIUS + ALTITUDE) * Math.sin(a), 0];
      const sight = a + Math.PI - (92 * Math.PI) / 180;
      const target = [camera[0]! + 0.01 * Math.cos(sight), camera[1]! + 0.01 * Math.sin(sight), 0];
      await at(fromPlanet(0, 0));
      return chrome.evaluate<Measure>(`(async () => { await pose(${JSON.stringify(camera)}, ${JSON.stringify(target)}); return measure(); })()`);
    };
    const below = await from(70);
    expect(below.planetBehind, JSON.stringify(below)).toBe(true);
    expect(below.radius, JSON.stringify(below)).toBeGreaterThan(0);
    expect(below.sun[0], JSON.stringify(below)).toBeGreaterThan(below.panel[0]);
    expect(below.sun[0], JSON.stringify(below)).toBeLessThan(below.panel[2]);
    expect(await warmOutside(below, []), warm).toBe(0);
    const above = await from(85);
    expect(above.planetBehind, JSON.stringify(above)).toBe(true);
    expect(await warmOutside(above, []), warm).toBeGreaterThan(1000);
  }, 90000);

  it('hides the dot of the light behind a nearer sphere, and displays it in front of a farther one', async () => {
    const small = 0.03;
    let behind: Measure | null = null;
    for (const azimuth of [0, 90, 180, -90]) {
      const r = await at(fromPlanet(azimuth, 0), true, '#000000', small);
      if (r.camera[0] > 10 + 1e-6) {
        behind = r;
        break;
      }
    }
    expect(behind).not.toBe(null);
    expect(behind!.radius, JSON.stringify(behind)).toBeLessThan(behind!.least! / 2);
    expect(await warmOutside(behind!, []), warm).toBe(0);
    let before: Measure | null = null;
    for (const azimuth of [0, 90, 180, -90]) {
      const r = await at({ center: [0, 0, 0], width: 6, azimuth, elevation: 0 }, true, '#000000', small);
      if (r.camera[0] < -1) {
        before = r;
        break;
      }
    }
    expect(before).not.toBe(null);
    expect(Math.hypot(before!.planet[0] - before!.sun[0], before!.planet[1] - before!.sun[1]), JSON.stringify(before)).toBeLessThan(1);
    expect(await red(before!, 2), JSON.stringify(before)).toBeGreaterThan(200);
  }, 90000);

  it('is not displayed on a light background', async () => {
    const m = await at(near, true, '#ffffff');
    const { data } = { data: await shot() };
    const ringColor = await chrome.evaluate<number[]>(`(async () => {
      const { data: d } = await pixels('${data}');
      const i = Math.round(${m.sun[0]} + ${m.radius! * 1.5}), j = Math.round(${m.sun[1]});
      return [...d.slice(4 * (j * ${W} + i), 4 * (j * ${W} + i) + 3)];
    })()`);
    expect(ringColor, JSON.stringify(m)).toEqual([255, 255, 255]);
  }, 60000);

  it('is displayed in a video export as on the page', async () => {
    const m = await at(near);
    const r = await chrome.evaluate<number | null>(`(async () => {
      const v = document.querySelector('tycho-viewer');
      const stop = new AbortController();
      let frame = null;
      await v.exportVideo({
        size: { width: ${W}, height: ${H}, pixelRatio: 1 }, start: 0, signal: stop.signal,
        onFrame: (f) => { frame = f; stop.abort(); },
      }).catch((e) => { if (e.name !== 'AbortError') throw e; });
      const d = frame.getContext('2d').getImageData(0, 0, frame.width, frame.height).data;
      return ring(d, frame.width, frame.height, ${m.sun[0]}, ${m.sun[1]}, ${m.radius! * 1.5});
    })()`);
    expect(r, JSON.stringify(m)).toBeGreaterThan(80);
  }, 60000);
});
