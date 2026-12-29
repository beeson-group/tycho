import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { apartness, FLIGHT_MS } from '../src/runtime/renderer';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the marks beside a body needs Google Chrome, which CI provides');

const STEPS = 50;
const SIZE = 7;
const DISTANCE = 1e-3;
const NEAR = 2.4e-5;
const WIDTH = 4 * DISTANCE;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin: 0; background: #000">
<script src="tycho.js"></script>
<script>
const N = 200;
const STEP = 0.05;
const circ = new Float64Array(3 * N);
for (let i = 0; i < N; i++) circ.set([Math.cos(i * STEP / 50), Math.sin(i * STEP / 50), 0], 3 * i);
const places = [[${DISTANCE + NEAR}, 0, 0], [${DISTANCE / 2}, ${0.87 * DISTANCE}, 0]];
const arrays = {
  'circ/offsets': Uint32Array.of(0, N), 'circ/positions': { data: circ, shape: [N, 3] },
  'marks/offsets': Uint32Array.of(0, 2, 4), 'marks/positions': { data: Float64Array.from([...places[0], ...places[0], ...places[1], ...places[1]]), shape: [4, 3] },
  'marks/t': Float64Array.of(0, 9, 0, 9),
};
const reference = { sets: { set: 'circ' }, member: { index: 0 } };
const camera = (width) => ({ kind: '3d', keyframes: [{ at: 0, center: [0, 0, 0], width, azimuth: 0, elevation: 90 }] });
const shown = { input: 'show_moon' };
const mark = (body) => ({ kind: 'body', body, size: ${SIZE}, opacity: 0, beside: 'moon', visible: { input: 'show_points' } });
const scene = {
  format: 'tycho-scene', version: '0.6', title: 'beside', theme: { background: '#000000' },
  frames: { ecl: {}, c: { parent: 'ecl', origin: { body: 'planet' } } },
  bodies: {
    sun: { frame: 'ecl', position: [0, 0, 0] }, planet: { trajectory: { set: 'circ', member: 0 } }, moon: { frame: 'c', position: [${DISTANCE}, 0, 0] },
    near: { frame: 'c', position: places[0], label: 'near' }, far: { frame: 'c', position: places[1], label: 'far' },
  },
  trajectory_sets: {
    circ: { frame: 'ecl', trajectories: 1, offsets: 'circ/offsets', positions: 'circ/positions', channels: { t: { start: 0, step: STEP } }, interpolation: 'lagrange-8' },
    marks: { frame: 'c', trajectories: 2, offsets: 'marks/offsets', positions: 'marks/positions', channels: { t: { array: 'marks/t' } } },
  },
  inputs: { show_moon: { kind: 'toggle', default: true, scope: 'shared' }, show_points: { kind: 'toggle', default: true, scope: 'shared' } },
  overlays: [{ kind: 'legend', at: [0.99, 0.99], align: 'end', baseline: 'bottom', columns: 1, entries: [
    { label: 'Moon', marker: { color: '#ffffff' }, toggle: 'show_moon' },
    { label: 'Libration points', marker: { shape: 'cross', size: ${SIZE}, color: '#808080' }, toggle: 'show_points', with_layers: true },
  ] }],
  clock: { mode: 'epoch', channels: ['t'], frame_count: 100, range: [1, 8] },
  panels: {
    full: { frame: 'ecl', camera: camera(3), reference, layers: [{ kind: 'body', body: 'sun' }, { kind: 'body', body: 'planet' }] },
    planet: { frame: 'c', camera: camera(${WIDTH}), reference, layers: [
      { kind: 'body', body: 'planet' }, { kind: 'body', body: 'moon', visible: shown }, mark('near'), mark('far'),
      { kind: 'trajectories', sets: { set: 'marks' }, members: 'all', reveal: 'none', line: false, read_from: 'reference', fit: false,
        head: { shape: 'cross', size: ${SIZE}, edge_width: 1, color: '#808080' }, beside: 'moon', visible: { input: 'show_points' } },
    ] },
  },
  controls: [{ kind: 'views', label: 'View', views: [{ panel: 'full', body: 'sun' }, { panel: 'planet', body: 'planet' }] }, { kind: 'playback' }],
  initial: { clock: { channel: 't' }, panels: { p1: { panel: 'full' } }, layout: { kind: 'panel', id: 'p1' } },
};
const realNow = performance.now.bind(performance);
let fake = null;
performance.now = () => fake ?? realNow();
const frames = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r)); };
let v;
async function open(initial = scene.initial, theme = 'dark', doc = scene, data = arrays) {
  v?.remove();
  v = document.createElement('tycho-viewer');
  v.setAttribute('theme', theme);
  v.style.cssText = 'position: absolute; inset: 0';
  document.body.append(v);
  await v.loadArrays({ ...doc, initial }, data);
  v.pause();
  v.store.setFrame(0);
  do await frames();
  while (!panel().draws.size);
}
async function openMarks(camera, offsets, head = {}) {
  const at = offsets.map(([x, y]) => [${DISTANCE} + x, y, 0]);
  const n = at.length;
  const planet = scene.panels.planet;
  const layers = planet.layers.filter((l) => l.beside === undefined || l.kind === 'trajectories');
  const last = layers.pop();
  await open(
    { ...scene.initial, panels: { p1: { panel: 'planet' } } },
    'dark',
    {
      ...scene,
      controls: [{ kind: 'playback' }],
      trajectory_sets: { ...scene.trajectory_sets, marks: { ...scene.trajectory_sets.marks, trajectories: n, labels: at.map((_, i) => 'mark ' + i) } },
      panels: { ...scene.panels, planet: { ...planet, camera, layers: [...layers, { ...last, head: { ...last.head, ...head } }] } },
    },
    {
      ...arrays,
      'marks/offsets': Uint32Array.from({ length: n + 1 }, (_, i) => 2 * i),
      'marks/positions': { data: Float64Array.from(at.flatMap((p) => [...p, ...p])), shape: [2 * n, 3] },
      'marks/t': Float64Array.from({ length: 2 * n }, (_, i) => 9 * (i % 2)),
    },
  );
  const q = v.renderer.panels.get('p1');
  const draws = [...q.draws.values()];
  const { points } = draws.find((d) => d.heads != null).heads;
  const place = (p) => { const n = p.clone().project(q.drawn); return [q.rect.x + ((n.x + 1) * q.rect.w) / 2, q.rect.y + ((1 - n.y) * q.rect.h) / 2]; };
  const moon = place(draws.find((d) => d.layer?.body === 'moon').at);
  return at.map((p, i) => {
    const [x, y] = place(draws.find((d) => d.layer?.body === 'moon').at.clone().set(...p).multiply(q.scene.scale));
    return {
      pixels: Math.hypot(x - moon[0], y - moon[1]),
      opacity: points.visible ? points.geometry.getAttribute('color').getW(i) : 0,
      edge: Math.min(moon[0] - q.rect.x, q.rect.x + q.rect.w - moon[0]) / q.rect.w,
      tapped: v.renderer.tapDot('p1', x, y, 3),
      named: (v.renderer.pointDot('p1', { x, y, reach: 3 }), v.renderer.onDot('p1')),
    };
  });
}
function marksOf(q) {
  const draws = [...q.draws.values()];
  const heads = draws.find((d) => d.heads != null)?.heads;
  const moon = draws.find((d) => d.layer?.body === 'moon');
  if (heads === undefined || moon?.at == null) return null;
  const at = (p) => { const n = p.clone().project(q.drawn); return [(n.x * q.rect.w) / 2, (n.y * q.rect.h) / 2]; };
  const m = at(moon.at);
  const color = heads.points.geometry.getAttribute('color');
  return {
    size: heads.points.material.size,
    marks: ['near', 'far'].map((body, i) => {
      const p = at(draws.find((d) => d.layer?.body === body).at);
      const opacity = color.itemSize === 4 ? color.getW(i) : 1;
      return { pixels: Math.hypot(p[0] - m[0], p[1] - m[1]), opacity: heads.points.visible && heads.points.parent.visible ? opacity : 0 };
    }),
  };
}
const panel = () => v.renderer.panels.get('p1');
const texts = () => [...v.shadowRoot.querySelectorAll('.labels > span')].filter((s) => !s.hidden && s.style.opacity !== '0').map((s) => s.textContent);
const legend = () => v.shadowRoot.querySelector('.panel-area > tycho-legend');
const rows = () => [...legend().shadowRoot.querySelectorAll('.row')];
const listed = () => rows().filter((r) => getComputedStyle(r).visibility === 'visible').map((r) => r.textContent);
const box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].join(' '); };
const spots = () => [legend(), rows()[0], ...v.shadowRoot.querySelectorAll('footer, footer button, .views, .panel-area')].map(box);
const seenRows = [];
async function fly(to, side) {
  seenRows.length = 0;
  fake = realNow();
  const out = [];
  v.showView(to);
  for (let k = 0; k < ${STEPS}; k++) {
    await frames();
    const f = panel().flight;
    seenRows.push(listed().join(', '));
    if (f !== null) out.push(marksOf(side === 'to' ? panel() : f.from));
    fake += ${FLIGHT_MS / STEPS};
  }
  fake += ${FLIGHT_MS};
  await frames();
  fake = null;
  await frames();
  return out;
}
</script></body></html>`;

interface Marks {
  size: number;
  marks: { pixels: number; opacity: number }[];
}

describe.skipIf(chromePath === null)('the marks beside a body', () => {
  let chrome: Chrome;
  let dir: string;
  const run = <T>(code: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${code} })()`);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-beside-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'page.html'), PAGE);
    chrome = await Chrome.launch(chromePath!);
  }, 60000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const open = async (width: number, height: number, mobile: boolean) => {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    await chrome.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(
      `new Promise((r) => { const t = () => (typeof open === 'function' && typeof fly === 'function' && customElements.get('tycho-viewer') ? r(1) : setTimeout(t, 30)); t(); })`,
    );
    await run('await open();');
  };

  const follows = (samples: Marks[], rest: Marks) => {
    expect(samples.length).toBeGreaterThan(STEPS / 2);
    expect(Math.max(...samples.map((s) => s.size))).toBeLessThanOrEqual(rest.size + 1e-6);
    for (const s of samples) {
      const room = Math.min(1, Math.max(...s.marks.map((m) => m.pixels)) / (10 * SIZE));
      if (room > 0.5) expect(s.size, `room ${room}`).toBeLessThanOrEqual(room * rest.size + 0.01);
      for (const { pixels, opacity } of s.marks) {
        const at = `${pixels} px, room ${room}`;
        expect(opacity, at).toBeCloseTo(apartness(pixels, SIZE) * apartness(2 * room, 1), 2);
        if (pixels < 0.99 * SIZE || room < 0.49) expect(opacity, at).toBe(0);
        else if (pixels > 2.1 * SIZE && room === 1) expect(opacity, at).toBeCloseTo(1, 5);
      }
    }
    expect(samples.some(({ marks: [, far] }) => far!.pixels > 5 * SIZE && far!.pixels < 10 * SIZE && far!.opacity > 0 && far!.opacity < 1)).toBe(true);
    expect(samples.some((s) => s.marks.some((m) => m.opacity > 0 && m.opacity < 1))).toBe(true);
  };

  for (const [name, width, height, mobile] of [
    ['a desktop', 1280, 720, false],
    ['a phone', 390, 844, true],
  ] as const)
    it(`are hidden far from the body, fade in as they stand apart from it, and are never larger in a flight than at rest, there and back, on ${name}`, async () => {
      await open(width, height, mobile);
      const there = await run<Marks[]>(`return fly('planet', 'to');`);
      const rest = await run<Marks>('return marksOf(panel());');
      expect(rest.marks[1]!.opacity).toBe(1);
      if (mobile) expect(rest.marks[0]!.opacity).toBe(0);
      else expect(rest.marks[0]!.opacity).toBeGreaterThan(0);
      const texts = await run<string[]>('return texts();');
      expect(texts).toContain('far');
      if (mobile) expect(texts).not.toContain('near');
      follows(there, rest);
      const last = there.at(-1)!;
      expect(rest.size - last.size, 'the landing does not change the size at once').toBeLessThan(0.05 * rest.size);
      const back = await run<Marks[]>(`return fly('full', 'from');`);
      follows(back, rest);
      expect(rest.size - back[0]!.size, 'the start does not change the size at once').toBeLessThan(0.05 * rest.size);
    }, 60000);

  for (const [name, width, height, mobile] of [
    ['a desktop', 1280, 720, false],
    ['a phone', 390, 844, true],
  ] as const)
    it.each(['dark', 'light'])(
      `have an entry in the legend only while a displayed panel has them, and move no part when it comes or goes, on ${name} in the %s theme`,
      async (theme) => {
        await open(width, height, mobile);
        await run(`await open(scene.initial, '${theme}'); legend().collapsed = false; await frames();`);
        const listed = () => run<string[]>('return listed();');
        const places = await run<string[]>('return spots();');
        const both = ['Moon', 'Libration points'];
        expect(await listed()).toEqual(['Moon']);
        await run(`await fly('planet', 'to');`);
        expect(await run<string[]>('return [...new Set(seenRows)];'), 'the entry comes once, as the flight starts').toEqual([both.join(', ')]);
        expect(await run<string[]>('return spots();')).toEqual(places);
        await run(`v.setInput('show_moon', false); await frames();`);
        expect(await listed(), 'the entry stays while the body of the marks is hidden').toEqual(both);
        await run(`v.setInput('show_moon', true); rows()[1].click(); await frames();`);
        expect(await run<boolean>('return v.state.inputs.show_points;')).toBe(false);
        expect(await listed(), 'the entry stays while its own toggle is off').toEqual(both);
        await run(`await fly('full', 'from');`);
        expect(await run<string[]>('return [...new Set(seenRows)];'), 'the entry goes once, as the flight starts').toEqual(['Moon']);
        expect(await run<string[]>('return spots();')).toEqual(places);
        await run(`rows()[1].focus();`);
        expect(await run<boolean>('return legend().shadowRoot.activeElement === rows()[1];'), 'the keyboard does not reach an entry that is not listed').toBe(
          false,
        );
        await run(`await fly('planet', 'to');`);
        expect(await run<(string | null)[]>(`return rows().map((r) => r.getAttribute('aria-pressed'));`)).toEqual(['true', 'false']);
        const split = `{ ...scene.initial, panels: { p1: { panel: 'full' }, p2: { panel: 'planet' } }, layout: { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'p1' }, b: { kind: 'panel', id: 'p2' } } }`;
        await run(`await open(${split}, '${theme}'); legend().collapsed = false; await frames();`);
        expect(await listed(), 'one of the two panels has the marks').toEqual(both);
      },
      60000,
    );

  interface Head {
    pixels: number;
    opacity: number;
    edge: number;
    tapped: boolean;
    named: boolean;
  }
  const window = (width: number, height: number) =>
    `{ kind: '2d', aspect: 'free', keyframes: [{ at: 0, center: [${DISTANCE}, 0], width: ${width}, height: ${height} }] }`;

  it('are neither hovered, tapped, nor named while they are hidden and another one is displayed', async () => {
    await open(1280, 720, false);
    const [hidden, displayed, half] = await run<Head[]>(
      `return openMarks(camera(${WIDTH}), [[${NEAR / 4}, 0], [0, ${DISTANCE / 2}], [0, ${(-1.5 * SIZE * WIDTH) / 1280}]]);`,
    );
    expect(hidden).toMatchObject({ opacity: 0, tapped: false, named: false });
    expect(displayed).toMatchObject({ opacity: 1, tapped: true, named: true });
    expect(half!.pixels).toBeCloseTo(1.5 * SIZE, 1);
    expect(half!.opacity, 'half way between once and twice its size').toBeCloseTo(0.5, 1);
  }, 60000);

  it('are hidden by their distance in pixels under a 2d camera whose axes are scaled separately', async () => {
    await open(1280, 720, false);
    const [across, up] = await run<Head[]>(`return openMarks(${window(4, 200)}, [[0.11, 0], [0, 0.5], [1, 0]]);`);
    expect(across!.pixels).toBeGreaterThan(2 * SIZE);
    expect(across!.opacity).toBe(1);
    expect(up!.pixels).toBeLessThan(SIZE);
    expect(up!.opacity).toBe(0);
    const [near, far] = await run<Head[]>(`return openMarks(${window(200, 4)}, [[0.3, 0], [0, 0.3], [0, 1]]);`);
    expect(near!.pixels).toBeLessThan(SIZE);
    expect(near!.opacity).toBe(0);
    expect(far!.pixels).toBeGreaterThan(2 * SIZE);
    expect(far!.opacity).toBe(1);
  }, 60000);

  it('are displayed in full at the edge of a wide and low panel of a perspective camera', async () => {
    await open(1280, 300, false);
    const wide = `{ kind: '3d', projection: 'perspective', keyframes: [{ at: 0, center: [${DISTANCE + 0.45}, 0, 0], width: 1, azimuth: -90, elevation: 90 }] }`;
    const [mark] = await run<Head[]>(`return openMarks(${wide}, [[0, 0.0125], [0.5, 0]]);`);
    expect(mark!.edge).toBeLessThan(0.1);
    expect(mark!.edge).toBeGreaterThan(0);
    expect(mark!.pixels).toBeGreaterThan(2 * SIZE);
    expect(mark!.pixels).toBeLessThan(2.6 * SIZE);
    expect(mark!.opacity).toBe(1);
  }, 60000);

  it('are hidden by their keyframed size', async () => {
    await open(1280, 720, false);
    const [mark] = await run<Head[]>(
      `return openMarks(camera(${WIDTH}), [[0, ${(25 * WIDTH) / 1280}], [0, ${DISTANCE}]], { size: { keyframes: [[0, 30]] } });`,
    );
    expect(mark!.pixels).toBeGreaterThan(18);
    expect(mark!.pixels).toBeLessThan(30);
    expect(mark!.opacity).toBe(0);
  }, 60000);

  it('keep their size as a flight leaves a body whose distance from the camera is large', async () => {
    await open(1280, 720, false);
    const large = 1e6;
    const [rest, first, distance] = await run<number[]>(`
      const big = (p) => p.map((x) => x * ${large});
      const doc = {
        ...scene,
        bodies: Object.fromEntries(Object.entries(scene.bodies).map(([id, b]) => [id, b.position ? { ...b, position: big(b.position) } : b])),
        panels: { full: { ...scene.panels.full, camera: camera(3e6) }, planet: { ...scene.panels.planet, camera: camera(${WIDTH * 1e6}) } },
      };
      const data = { ...arrays };
      for (const id of ['circ', 'marks']) data[id + '/positions'] = { ...arrays[id + '/positions'], data: arrays[id + '/positions'].data.map((x) => x * ${large}) };
      await open({ ...scene.initial, panels: { p1: { panel: 'planet' } } }, 'dark', doc, data);
      const rest = marksOf(panel()).size;
      const distance = panel().camera.position.distanceTo(panel().target);
      fake = realNow();
      v.showView('full');
      await frames();
      const first = marksOf(panel().flight.from).size;
      fake = null;
      return [rest, first, distance];`);
    expect(distance).toBeGreaterThan(1000);
    expect(first).toBeCloseTo(rest!, 5);
  }, 60000);

  it('are omitted with their labels while the body is not displayed', async () => {
    await open(1280, 720, false);
    await run(`await fly('planet', 'to'); v.setInput('show_moon', false); await frames();`);
    expect(await run<Marks | null>('return marksOf(panel());')).toBe(null);
    expect(await run<string[]>('return texts();')).toEqual([]);
    expect(await run<boolean>(`return [...panel().draws.values()].some((d) => d.heads != null && d.group.visible);`)).toBe(false);
  }, 60000);
});
