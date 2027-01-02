import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI)
  throw new Error('the test of the head under a zoom needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const HEAD = 7;
const EDGE = 1;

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

const MOONS = 30;
const HIDDEN_MOON = MOONS - 1;
const moonsPage = (
  panels: string,
  layout: string,
) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>html, body { margin: 0; height: 100%; background: #000; } tycho-viewer { display: block; width: 100vw; height: 100vh; }</style>
<script src="tycho.js"></script></head><body><tycho-viewer theme="dark"></tycho-viewer><script>
const viewer = document.querySelector('tycho-viewer');
const SAMPLES = 181;
const positions = new Float64Array(3 * SAMPLES * ${MOONS}), time = new Float64Array(SAMPLES * ${MOONS});
for (let m = 0; m < ${MOONS}; m++)
  for (let i = 0; i < SAMPLES; i++) {
    const at = m * SAMPLES + i;
    const angle = 2 * Math.PI * (m / 8 + 0.03 * m + i / (SAMPLES - 1) / 4);
    const radius = 1.2 + 0.09 * m;
    positions.set(m === ${HIDDEN_MOON} ? [0, 4, 0] : [radius * Math.cos(angle), 0.4 * Math.sin(angle), radius * Math.sin(angle)], 3 * at);
    time[at] = i;
  }
const names = Array.from({ length: ${MOONS} }, (_, m) => 'S/2004 S ' + String(m + 1));
const moons = { frame: 'a', trajectories: ${MOONS}, labels: names, offsets: 'offsets', positions: 'positions', channels: { time: { array: 'time' } } };
const scene = {
  format: 'tycho-scene', version: '0.6', requires: ['camera.keyframes_3d'], title: 'Moons',
  frames: { a: {} },
  bodies: { planet: { label: 'Planet', frame: 'a', position: [0, 0, 0], radius: 0.6, color: '#c0a060' } },
  trajectory_sets: { moons },
  inputs: { shown: { kind: 'toggle', default: true } },
  controls: [{ kind: 'playback' }, { kind: 'toggle', input: 'shown', label: 'Moons' }],
  clock: { mode: 'fraction', channels: ['time'], frame_count: 600 },
  panels: {
    main: {
      frame: 'a', reference: { sets: { set: 'moons' }, member: { index: 0 } },
      camera: { kind: '3d', keyframes: [{ at: 0, center: [0, 0, 0], width: 9, azimuth: -90, elevation: 0 }] },
      layers: [
        { kind: 'body', body: 'planet', size: 8, true_size: true },
        { kind: 'trajectories', sets: { set: 'moons' }, members: 'all', color: '#ffffff', line: false, head: { size: 4 }, fit: false, visible: { input: 'shown' } },
      ],
    },
  },
  initial: { clock: { channel: 'time' }, panels: ${panels}, layout: ${layout} },
};
const frame = () => new Promise((r) => requestAnimationFrame(r));
const panel = (pid = 'p1') => viewer.renderer.panels.get(pid);
const layer = (pid) => [...panel(pid).draws.values()].find((d) => d.labels);
const body = (pid = 'p1') => viewer.shadowRoot.querySelector('.panel[data-id="' + pid + '"] .pbody');
function place(m, pid) {
  const at = layer(pid).headAt(m).project(panel(pid).drawn);
  const { left, top } = body(pid).getBoundingClientRect();
  return [left + ((at.x + 1) / 2) * panel(pid).rect.w, top + ((1 - at.y) / 2) * panel(pid).rect.h];
}
const shown = (pid) => [...body(pid).querySelectorAll('.labels > span')].filter((s) => !s.hidden && names.includes(s.textContent)).map((s) => s.textContent);
function besideBy(m) {
  const box = [...body().querySelectorAll('.labels > span')].find((s) => s.textContent === names[m]).getBoundingClientRect();
  const [x, y] = place(m);
  return [Math.min(Math.abs(box.left - x), Math.abs(box.right - x)), Math.abs((box.top + box.bottom) / 2 - y)];
}
const hand = () => getComputedStyle(body()).cursor === 'pointer';
const eye = () => panel().camera.position.toArray();
const parts = () => [...viewer.shadowRoot.querySelectorAll('*')].filter((e) => e.closest('.labels') === null && e.closest('.fps') === null)
  .map((e) => e.getBoundingClientRect()).map((r) => [r.left, r.top, r.width, r.height].join());
function apart() {
  const at = names.map((_, m) => (m === ${HIDDEN_MOON} ? [-1e4, -1e4] : place(m)));
  const clear = (m) => Math.min(...at.map((o, k) => (k === m ? Infinity : Math.hypot(o[0] - at[m][0], o[1] - at[m][1]))));
  const { width, height } = body().getBoundingClientRect();
  const inside = ([x, y]) => x > 60 && x < width - 60 && y > 120 && y < height - 160 && body().getRootNode().elementFromPoint(x, y) === body();
  return names.map((_, m) => m).filter((m) => m !== ${HIDDEN_MOON} && inside(at[m])).sort((a, b) => clear(b) - clear(a));
}
const ready = (async () => {
  await viewer.loadArrays(scene, { offsets: Uint32Array.from({ length: ${MOONS} + 1 }, (_, m) => m * SAMPLES), positions: { data: positions, shape: [SAMPLES * ${MOONS}, 3] }, time });
  viewer.pause();
  await document.fonts.ready;
  while (!layer()?.headAt(0)) await frame();
  for (let i = 0; i < 3; i++) await frame();
})();
</script></body></html>`;

describe.skipIf(chromePath === null)('the head of a trajectory', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-head-zoom-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, '2d.html'), page(`{ kind: '2d' }`));
    writeFileSync(join(dir, '3d.html'), page(`{ kind: '3d' }`));
    const one = `{ kind: 'panel', id: 'p1' }`;
    writeFileSync(join(dir, 'moons.html'), moonsPage(`{ p1: { panel: 'main' } }`, one));
    const two = `{ p1: { panel: 'main' }, p2: { panel: 'main' } }`;
    writeFileSync(join(dir, 'two-moons.html'), moonsPage(two, `{ kind: 'split', dir: 'row', ratio: 0.5, a: ${one}, b: { kind: 'panel', id: 'p2' } }`));
    chrome = await Chrome.launch(chromePath!);
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const open = async (name: string, [width, height] = [800, 600], phone = false): Promise<void> => {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: phone ? 3 : 1, mobile: phone });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
    await chrome.send('Page.navigate', { url: `file://${join(dir, name)}` });
    await chrome.evaluate(`new Promise((r) => { const t = () => (typeof ready === 'object' ? r(1) : setTimeout(t, 30)); t(); })`);
    await chrome.evaluate(`ready`);
  };

  type Point = [number, number];
  const settled = () => chrome.evaluate<void>(`(async () => { for (let i = 0; i < 3; i++) await frame(); })()`);
  const seen = async (): Promise<string[]> => {
    await settled();
    return chrome.evaluate<string[]>('shown()');
  };
  const touch = (type: string, ...points: Point[]) =>
    chrome.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const place = (m: number) => chrome.evaluate<Point>(`place(${m})`);
  const eye = () => chrome.evaluate<number[]>('eye()');
  const parts = () => chrome.evaluate<string[]>('parts()');
  const name = (m: number) => `S/2004 S ${m + 1}`;

  it('shows its name for a tap, and not for a drag, a long press, or a pinch, at 390x844', async () => {
    await open('moons.html', [390, 844], true);
    const still = await parts();
    const [one, other] = await chrome.evaluate<[number, number]>('apart()');
    const tap = async (at: Point) => {
      await chrome.touchTap(...at);
      await wait(50);
      return seen();
    };
    const [x, y] = await place(one);
    const home = await eye();
    await touch('touchStart', [x, y]);
    for (let k = 1; k <= 8; k++) await touch('touchMove', [x + 8 * k, y]);
    await touch('touchEnd');
    expect(await seen()).toEqual([]);
    expect(await eye(), 'the drag turns the camera').not.toEqual(home);
    await chrome.evaluate(`viewer.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }))`);
    await settled();

    await touch('touchStart', [x, y]);
    await wait(700);
    await touch('touchEnd');
    expect(await seen()).toEqual([]);
    await touch('touchStart', [x, y]);
    await touch('touchStart', [x, y], [x + 60, y + 60]);
    await touch('touchEnd', [x, y]);
    await touch('touchEnd');
    expect(await seen()).toEqual([]);

    expect(await tap(await place(one))).toEqual([name(one)]);
    expect(await tap(await place(other))).toEqual([name(other)]);
    expect(await parts(), 'the other parts stay in place').toEqual(still);
    const at = await place(other);
    await chrome.touchDrag(200, 600, 60);
    await settled();
    const turned = await eye();
    expect(turned).not.toEqual(home);
    expect(await place(other)).not.toEqual(at);
    expect(await tap(await place(other))).toEqual([]);
    const [dot] = await chrome.evaluate<[number]>('apart()');
    const quick = await place(dot);
    for (const type of ['touchStart', 'touchEnd', 'touchStart', 'touchEnd']) await touch(type, ...(type === 'touchStart' ? [quick] : []));
    await wait(50);
    expect(await seen()).toEqual([]);
    expect(await eye(), 'a double tap on a dot does not reset the view').toEqual(turned);
    expect(await tap(await place(dot))).toEqual([name(dot)]);
    expect(await tap([30, 200])).toEqual([]);
  }, 90000);
});
