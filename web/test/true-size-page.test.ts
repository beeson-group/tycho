import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { MAP_FADE_MS } from '../src/runtime/sphere';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI)
  throw new Error('the test of bodies at their true size needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const W = 800;
const H = 600;
const RADIUS = 0.5;
const DOT = 8;

interface Page {
  camera: string;
  width: number;
  center?: [number, number];
  guides?: boolean;
  frozen?: boolean;
  enters?: boolean;
  dot?: number;
  orbit?: boolean;
  attributes?: string;
  layer?: string;
}

const page = ({
  camera,
  width,
  center = [0, 0],
  guides = false,
  frozen = false,
  enters = false,
  dot = DOT,
  orbit = true,
  attributes = '',
  layer = ', true_size: true',
}: Page): string => `<!doctype html><html><head><meta charset="utf-8">
<style>html, body { margin: 0; height: 100%; background: #000; } tycho-viewer { display: block; width: 100vw; height: 100vh; }</style>
<script>${frozen ? 'window.fake = 1000; const realNow = performance.now.bind(performance); performance.now = () => window.fake ?? realNow();' : ''}</script>
<script src="tycho.js"></script></head><body><tycho-viewer theme="dark"${attributes}></tycho-viewer><script>
const viewer = document.querySelector('tycho-viewer');
const SAMPLES = 361;
const positions = new Float64Array(3 * SAMPLES), time = new Float64Array(SAMPLES);
for (let i = 0; i < SAMPLES; i++) {
  const th = (2 * Math.PI * i) / (SAMPLES - 1);
  positions[3 * i] = Math.cos(th);
  positions[3 * i + 1] = Math.sin(th);
  time[i] = i;
}
const camera = ${camera};
camera.keyframes = [camera.kind === '2d' ? { at: 0, width: ${width}, center: ${JSON.stringify(center)} } : { at: 0, center: [0, 0, 0], width: ${width}, azimuth: -90, elevation: 20 }];
${enters ? `camera.keyframes.push({ at: 1, width: ${width}, center: [0, 0], ease: 'hold' });` : ''}
const scene = {
  format: 'tycho-scene', version: '0.6', title: 'A body at its true size', requires: ['bodies.radius'],
  frames: { a: {} },
  bodies: { b: { frame: 'a', position: [0, 0, 0], color: '#808080', label: 'Body', radius: ${RADIUS}, texture: 'b/texture', portrait: { longitude: Math.PI / 2, latitude: 0 } } },
  trajectory_sets: { orbit: { frame: 'a', trajectories: 1, offsets: 'orbit/offsets', positions: 'orbit/positions', channels: { time: { array: 'orbit/time' } } } },
  clock: { mode: 'fraction', channels: ['time'], frame_count: 120 },
  panels: {
    main: {
      frame: 'a', camera, reference: { sets: { set: 'orbit' }, member: { index: 0 } },
      layers: [
        ${orbit ? `{ kind: 'trajectories', sets: { set: 'orbit' }, members: 'all', color: '#ffffff', width: 3, head: { size: 7 } },` : ''}
        { kind: 'body', body: 'b', size: ${dot}${layer} },
        ${guides ? `{ kind: 'axes' }, { kind: 'grid' },` : ''}
      ],
    },
  },
  initial: { clock: { channel: 'time' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
};
async function quadrants() {
  const c = new OffscreenCanvas(64, 32);
  const g = c.getContext('2d');
  for (const [x, y, color] of [[0, 0, '#ff0000'], [32, 0, '#00ff00'], [0, 16, '#0000ff'], [32, 16, '#ffff00']]) {
    g.fillStyle = color;
    g.fillRect(x, y, 32, 16);
  }
  return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
}
const frame = () => new Promise((r) => requestAnimationFrame(r));
const body = () => [...viewer.renderer.panels.get('p1').draws.values()].find((d) => d.label === 'Body');
const ready = (async () => {
  await viewer.loadArrays(scene, {
    'orbit/offsets': Uint32Array.of(0, SAMPLES),
    'orbit/positions': { data: positions, shape: [SAMPLES, 3] },
    'orbit/time': time,
    'b/texture': await quadrants(),
  });
  while (body() === undefined) await frame();
  await body().ready;
  ${frozen ? '' : 'while (body().sphere?.sphere.visible && body().sphere.uniforms.textured.value < 1) await frame();'}
  for (let i = 0; i < 3; i++) await frame();
})();
async function pixels(png) {
  const shot = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob());
  const c = new OffscreenCanvas(shot.width, shot.height).getContext('2d');
  c.drawImage(shot, 0, 0);
  return c.getImageData(0, 0, shot.width, shot.height);
}
</script></body></html>`;

type Rgb = [number, number, number];

describe.skipIf(chromePath === null)('a body at its true size', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-true-size-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    const pages: Record<string, Page> = {
      '2d': { camera: `{ kind: '2d' }`, width: 3 },
      frozen: { camera: `{ kind: '2d' }`, width: 3, frozen: true },
      '3d': { camera: `{ kind: '3d', projection: 'orthographic' }`, width: 3, guides: true },
      far: { camera: `{ kind: '2d' }`, width: 300 },
      fading: { camera: `{ kind: '2d' }`, width: (2 * RADIUS * W) / (1.5 * DOT) },
      near: { camera: `{ kind: '2d' }`, width: 0.5 },
      edge: { camera: `{ kind: '2d' }`, width: 3, center: [-1.05, 0] },
      farther: { camera: `{ kind: '2d' }`, width: (2 * RADIUS * W) / 0.8, orbit: false },
      'mark farther': { camera: `{ kind: '2d' }`, width: (2 * RADIUS * W) / 0.8, orbit: false, layer: '' },
      'mark near': { camera: `{ kind: '2d' }`, width: 3, layer: '' },
      'mark between': { camera: `{ kind: '2d' }`, width: (2 * RADIUS * W) / 20, orbit: false, layer: '', dot: 40 },
      loaded: { camera: `{ kind: '2d' }`, width: 3, layer: '', attributes: ' true-size' },
      thin: { camera: `{ kind: '2d' }`, width: 3, layer: '', dot: 0.5 },
      outside: { camera: `{ kind: '2d' }`, width: 3, center: [-2.1, 0], enters: true },
    };
    for (const [name, p] of Object.entries(pages)) writeFileSync(join(dir, `${name}.html`), page(p));
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const open = async (name: string): Promise<void> => {
    await chrome.send('Page.navigate', { url: `file://${join(dir, name)}.html` });
    await chrome.evaluate(`new Promise((r) => { const t = () => (typeof ready === 'object' ? r(1) : setTimeout(t, 30)); t(); })`);
    await chrome.evaluate(`ready`);
  };
  const colors = async (points: [number, number][]): Promise<Rgb[]> => {
    const { data } = (await chrome.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: W, height: H, scale: 1 } })) as { data: string };
    return chrome.evaluate<Rgb[]>(`(async () => {
      const { data } = await pixels('${data}');
      return ${JSON.stringify(points)}.map(([x, y]) => { const i = 4 * (y * ${W} + x); return [data[i], data[i + 1], data[i + 2]]; });
    })()`);
  };
  const labels = (): Promise<{ text: string; x: number; y: number; align?: string }[]> => chrome.evaluate(`viewer.renderer.labels('p1')`);
  const state = (): Promise<{ sphere: boolean; dot: number; extent: number; covers: boolean }> =>
    chrome.evaluate(
      `(() => { const d = body(); return { sphere: d.sphere?.sphere.visible ?? false, dot: d.point.visible ? d.point.material.opacity : 0, extent: d.extent, covers: d.covers }; })()`,
    );
  const panel = (): Promise<{ cx: number; cy: number; lx: number; ly: number }> =>
    chrome.evaluate(`(() => {
      const p = viewer.renderer.panels.get('p1');
      const c = viewer.renderer.canvas.getBoundingClientRect();
      return { cx: Math.round(c.left + p.rect.x + p.rect.w / 2), cy: Math.round(c.top + p.rect.y + p.rect.h / 2), lx: p.rect.x - p.outer.x + p.rect.w / 2, ly: p.rect.y - p.outer.y + p.rect.h / 2 };
    })()`);
  const red = ([r, g, b]: Rgb) => r > 120 && g < 60 && b < 60;
  const green = ([r, g, b]: Rgb) => g > 120 && r < 60 && b < 60;
  const yellow = ([r, g, b]: Rgb) => r > 120 && g > 120 && b < 60;
  const white = ([r, g, b]: Rgb) => r > 200 && g > 200 && b > 200;
  const lit = ([r, g, b]: Rgb) => r > 150 && g > 150 && b > 150;

  it('shows the portrait in a 2d panel, with the portrait longitude at the center and north up', async () => {
    await open('2d');
    const px = W / 3;
    const { cx, cy } = await panel();
    const [above, below] = await colors([
      [cx + 10, Math.round(cy - 0.3 * RADIUS * px)],
      [cx + 10, Math.round(cy + 0.3 * RADIUS * px)],
    ]);
    expect(green(above!), `above the center ${above}`).toBe(true);
    expect(yellow(below!), `below the center ${below}`).toBe(true);
  }, 60000);

  it('hides the part of the live orbit, the axes, and the grid behind or inside the sphere in a 3d panel, and displays the part of the orbit in front over it', async () => {
    await open('3d');
    const px = W / 3;
    const lift = Math.round(Math.sin((20 * Math.PI) / 180) * px);
    const { cx, cy } = await panel();
    const off = (5 * Math.PI) / 180;
    const column = (x: number, y: number) => [-2, -1, 0, 1, 2].map((dy) => [x, y + dy] as [number, number]);
    const behind = await colors(column(cx, cy - lift));
    const front = await colors(column(cx + Math.round(Math.sin(off) * px), cy + Math.round(Math.cos(off) * lift)));
    expect(behind.some(white), `behind ${JSON.stringify(behind)}`).toBe(false);
    expect(behind.every(red), `behind ${JSON.stringify(behind)}`).toBe(true);
    expect(front.some(lit), `in front ${JSON.stringify(front)}`).toBe(true);
  }, 60000);

  it('displays the sphere in the color of its body until its map is decoded, and then fades the map in over MAP_FADE_MS without a pop', async () => {
    await open('frozen');
    await chrome.evaluate(`(async () => { while (body().fadeFrom === null) await frame(); })()`);
    const { cx, cy } = await panel();
    const at: [number, number] = [cx + 10, Math.round(cy - 0.3 * RADIUS * (W / 3))];
    const seen: Rgb[] = [];
    for (let k = 0; k <= 12; k++) {
      seen.push((await colors([at]))[0]!);
      await chrome.evaluate(`(async () => { window.fake += ${MAP_FADE_MS / 10}; for (let i = 0; i < 2; i++) await frame(); })()`);
    }
    const gray = ([r, g, b]: Rgb) => Math.abs(r - g) < 4 && Math.abs(g - b) < 4 && r > 100;
    expect(gray(seen[0]!), `first ${seen[0]}`).toBe(true);
    expect(green(seen.at(-1)!), `last ${seen.at(-1)}`).toBe(true);
    for (let k = 1; k < seen.length; k++) {
      const [[r0, g0, b0], [r1, g1, b1]] = [seen[k - 1]!, seen[k]!];
      expect(r1 <= r0 + 1 && g1 >= g0 - 1 && b1 <= b0 + 1, `step ${k}: ${JSON.stringify(seen)}`).toBe(true);
    }
    expect(new Set(seen.map((c) => c.join())).size).toBeGreaterThan(8);
  }, 60000);

  it('decodes the map only once the projected disk of the sphere meets the panel', async () => {
    await open('outside');
    const held = () => chrome.evaluate<boolean>(`body().holding`);
    expect(await held()).toBe(false);
    expect(await chrome.evaluate<boolean>(`body().sphere.sphere.visible`)).toBe(false);
    await chrome.evaluate(`(async () => { viewer.store.setFrame(119); for (let i = 0; i < 3; i++) await frame(); })()`);
    expect(await chrome.evaluate<boolean>(`body().sphere.sphere.visible`)).toBe(true);
    expect(await held()).toBe(true);
  }, 60000);

  it('puts the label 3 px beyond the limb of the sphere', async () => {
    await open('2d');
    const rs = (RADIUS * W) / 3;
    const { lx, ly } = await panel();
    const [l] = await labels();
    expect(l!.text).toBe('Body');
    expect(l!.x).toBeCloseTo(lx + rs + 3, 0);
    expect(l!.y).toBeCloseTo(ly, 0);
    expect((await state()).extent).toBeCloseTo(rs, 3);
  }, 60000);

  it('flips the label to the left of the limb when its right side would leave the panel', async () => {
    await open('edge');
    const rs = (RADIUS * W) / 3;
    const { lx } = await panel();
    const [l] = await labels();
    expect(l!.align).toBe('end');
    expect(l!.x).toBeCloseTo(lx + (1.05 * W) / 3 - rs - 3, 0);
  }, 60000);

  it('displays only the dot while the sphere is smaller than the dot, with the label beside the dot', async () => {
    await open('far');
    const s = await state();
    expect(s.sphere).toBe(false);
    expect(s.dot).toBe(1);
    expect(s.extent).toBe(DOT / 2);
    expect((await labels())[0]!.x).toBeCloseTo((await panel()).lx + DOT / 2 + 3, 0);
  }, 60000);

  it('fades the dot out while the sphere grows from one to two dot sizes', async () => {
    await open('fading');
    const s = await state();
    expect(s.sphere).toBe(true);
    expect(s.dot).toBeCloseTo(0.5, 3);
  }, 60000);

  it('gives the dot the outline of the sphere while the two are crossfaded, so that no second disc is seen inside the sphere', async () => {
    await open('fading');
    const { cx, cy } = await panel();
    const at = (inner: number): [number, number][] => [inner, -inner - 1].flatMap((x) => [inner, -inner - 1].map((y): [number, number] => [cx + x, cy + y]));
    const inside = await colors(at(3));
    for (const c of inside) expect(Math.min(...c), JSON.stringify(inside)).toBeGreaterThan(40);
    const outside = await colors(at(5));
    for (const c of outside) expect(Math.max(...c), JSON.stringify(outside)).toBeLessThan(40);
    await open('far');
    expect(await chrome.evaluate<number>(`body().point.material.size`)).toBe(DOT);
  }, 60000);

  const switchTo = (on: boolean) =>
    chrome.evaluate(`(async () => {
      viewer.toggleAttribute('true-size', ${on});
      for (let i = 0; i < 3; i++) await frame();
      await body().ready;
      while (body().sphere?.sphere.visible && body().sphere.uniforms.textured.value < 1) await frame();
      for (let i = 0; i < 3; i++) await frame();
    })()`);

  for (const name of ['farther', 'mark farther'])
    it(`with the attribute true-size leaves only the label of a body smaller than 1 px, and shows its dot again without the attribute, on the page ${name}`, async () => {
      await open(name);
      const { cx, cy } = await panel();
      const center = async () => Math.max(...(await colors([[cx, cy]]))[0]!);
      const off = await state();
      expect([off.sphere, off.dot, off.extent]).toEqual([false, 1, DOT / 2]);
      expect(await center()).toBeGreaterThan(80);
      await switchTo(true);
      const on = await state();
      expect([on.sphere, on.dot]).toEqual([false, 0]);
      expect(on.extent).toBeLessThan(0.5);
      expect(await center()).toBeLessThan(40);
      const [l] = await labels();
      expect(l!.text).toBe('Body');
      expect(l!.x).toBeCloseTo((await panel()).lx + 3, 0);
      await switchTo(false);
      expect(await state()).toEqual(off);
    }, 60000);

  it('with the attribute true-size shows a body between 1 px and the size of its dot at its true diameter', async () => {
    await open('mark between');
    expect((await state()).extent).toBe(20);
    await switchTo(true);
    const s = await state();
    expect([s.sphere, s.dot]).toEqual([false, 1]);
    expect(s.extent).toBeCloseTo(10, 3);
    const { cx, cy } = await panel();
    const [inside, outside] = await colors([
      [cx + 8, cy],
      [cx + 12, cy],
    ]);
    expect(Math.min(...inside!), `${inside}`).toBeGreaterThan(80);
    expect(Math.max(...outside!), `${outside}`).toBeLessThan(40);
  }, 60000);

  it('shows the sphere of a layer without true_size only with the attribute true-size', async () => {
    await open('mark near');
    expect(await state()).toMatchObject({ sphere: false, dot: 1, extent: DOT / 2 });
    await switchTo(true);
    const s = await state();
    expect([s.sphere, s.dot]).toEqual([true, 0]);
    expect(s.extent).toBeCloseTo((RADIUS * W) / 3, 3);
    await switchTo(false);
    expect(await state()).toMatchObject({ sphere: false, dot: 1, extent: DOT / 2 });
  }, 60000);

  it('shows the sphere from the start when the page has the attribute true-size as it loads', async () => {
    await open('loaded');
    expect(await state()).toMatchObject({ sphere: true, dot: 0 });
  }, 60000);

  it('exports a picture with the body at the size it has on the page', async () => {
    await open('mark near');
    const besideTheDot = `(async () => {
      const shot = await createImageBitmap(await viewer.exportImage());
      const c = new OffscreenCanvas(shot.width, shot.height).getContext('2d');
      c.drawImage(shot, 0, 0);
      const { rect } = viewer.renderer.panels.get('p1');
      const scale = shot.width / viewer.renderer.canvas.getBoundingClientRect().width;
      const [x, y] = [rect.x + rect.w / 2 + 40, rect.y + rect.h / 2 + 40].map((q) => Math.round(q * scale));
      return Math.max(...c.getImageData(x, y, 1, 1).data.slice(0, 3));
    })()`;
    expect(await chrome.evaluate<number>(besideTheDot)).toBeLessThan(60);
    await switchTo(true);
    expect(await chrome.evaluate<number>(besideTheDot)).toBeGreaterThan(200);
  }, 60000);

  it('does not show a dot whose size is below 1 px', async () => {
    await open('thin');
    expect((await state()).dot).toBe(0);
  }, 60000);

  it('hides the label when the body covers the panel', async () => {
    await open('near');
    expect((await state()).covers).toBe(true);
    expect(await labels()).toEqual([]);
  }, 60000);
});
