import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const chromePath = findChrome();
if (chromePath === null && process.env.CI)
  throw new Error('the test of a board across arrays from memory needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
html, body { margin: 0; background: #000; }
tycho-viewer { display: block; width: 1000px; height: 600px; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark"></tycho-viewer>
<script>
const viewer = document.querySelector('tycho-viewer');
function scene(title, width = 8, declared = ['main', 'side']) {
  const layers = [{ kind: 'trajectories', sets: { set: 's' }, members: 'all' }, { kind: 'trajectories', sets: { set: 's' }, members: 'all', width, opacity: 0.5 }];
  const panel = { frame: 'a', camera: { kind: '2d' }, reference: { sets: { set: 's' }, member: { index: 0 } }, layers };
  return {
    format: 'tycho-scene', version: '0.2', title,
    frames: { a: {} },
    trajectory_sets: { s: { frame: 'a', trajectories: 1, offsets: 'off', positions: 'pos', channels: { time: { array: 'time' } } } },
    clock: { mode: 'fraction', channels: ['time'], frame_count: 4 },
    panels: Object.fromEntries(declared.map((id) => [id, panel])),
    initial: {
      clock: { channel: 'time' },
      panels: { p1: { panel: declared[0] }, p2: { panel: declared[0] } },
      layout: { kind: 'split', dir: 'row', ratio: 0.5, a: { kind: 'panel', id: 'p1' }, b: { kind: 'panel', id: 'p2' } },
    },
  };
}
function arc(n, turn) {
  const pos = new Float64Array(3 * n), time = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const th = (turn * i) / (n - 1);
    pos[3 * i] = Math.cos(th);
    pos[3 * i + 1] = Math.sin(th);
    time[i] = i;
  }
  return { off: Uint32Array.of(0, n), pos: { data: pos, shape: [n, 3] }, time };
}
function family(count) {
  const n = 150;
  const pos = new Float64Array(3 * n * count), time = new Float64Array(n * count), off = new Uint32Array(count + 1);
  for (let m = 0; m < count; m++) {
    off[m + 1] = n * (m + 1);
    for (let i = 0; i < n; i++) {
      const th = (2 * Math.PI * i) / (n - 1);
      pos[3 * (n * m + i)] = (1 + 0.01 * m) * Math.cos(th);
      pos[3 * (n * m + i) + 1] = (1 + 0.01 * m) * Math.sin(th);
      time[n * m + i] = i;
    }
  }
  const grown = scene('first');
  grown.trajectory_sets.s.trajectories = count;
  return [grown, { off, pos: { data: pos, shape: [n * count, 3] }, time }];
}
const half = () => arc(100, Math.PI);
const whole = () => arc(400, 2 * Math.PI);
const frame = () => new Promise((r) => requestAnimationFrame(r));
async function settle() {
  for (let k = 0; k < 3; k++) await frame();
  await new Promise((r) => setTimeout(r, 250));
  for (let k = 0; k < 2; k++) await frame();
}
const log = [];
for (const type of ['tycho-sketch', 'tycho-pull']) document.addEventListener(type, (e) => log.push({ type, change: e.detail.change, live: e.detail.live, phase: e.detail.phase, vector: e.detail.vector }));
function board(pid) {
  const p = viewer.renderer.panels.get(pid);
  const body = viewer.shadowRoot.querySelector('.panel[data-id=' + pid + '] .pbody');
  return { mode: viewer.board.mode(pid), left: p.controls.mouseButtons.LEFT, one: p.controls.touches.ONE, css: body.classList.contains('board'), sketches: (viewer.sketches[pid] ?? []).length };
}
const view = (pid) => { const v = viewer.panelView(pid); return [v.x0, v.x1, v.y0, v.y1]; };
</script></body></html>`;

interface BoardState {
  mode: string;
  left: number | null;
  one: number | null;
  css: boolean;
  sketches: number;
}

describe.skipIf(chromePath === null)('a board across arrays from memory', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-board-arrays-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'page.html'), PAGE);
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 600, deviceScaleFactor: 1, mobile: false });
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  const mouse = (type: string, [x, y]: [number, number]): Promise<unknown> =>
    chrome.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  const frames = (count = 2): Promise<void> => chrome.evaluate(`(async () => { for (let i = 0; i < ${count}; i++) await frame(); })()`);
  const distance = (a: number[], b: number[]): number => Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));

  async function open(): Promise<{ at: [number, number]; view: number[] }> {
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(
      `new Promise((r) => { const t = () => (typeof settle === 'function' && customElements.get('tycho-viewer') ? r(1) : setTimeout(t, 30)); t(); })`,
    );
    await chrome.evaluate(`(async () => { await viewer.loadArrays(scene('first'), half()); await settle(); viewer.setBoardMode('p1', 'sketch'); })()`);
    const at = await chrome.evaluate<[number, number]>(
      `((p, r) => [r.left + p.left + p.width / 2, r.top + p.top + p.height / 2])(viewer.panelView('p1'), viewer.getBoundingClientRect())`,
    );
    await mouse('mousePressed', [at[0] - 60, at[1]]);
    for (let i = 1; i <= 24; i++) {
      const th = Math.PI + (i / 24) * 2.2;
      await mouse('mouseMoved', [at[0] + 60 * Math.cos(th), at[1] + 60 * Math.sin(th)]);
      if (i % 6 === 0) await frames(1);
    }
    await mouse('mouseReleased', [at[0] + 60 * Math.cos(Math.PI + 2.2), at[1] + 60 * Math.sin(Math.PI + 2.2)]);
    await frames();
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at[0] - 60, y: at[1] + 30, deltaX: 0, deltaY: -300 });
    await chrome.evaluate(`settle()`);
    await chrome.evaluate(`log.splice(0)`);
    return { at, view: await chrome.evaluate<number[]>(`view('p1')`) };
  }

  const ON: BoardState = { mode: 'sketch', left: null, one: null, css: true, sketches: 1 };
  const CALLS: [string, string, boolean][] = [
    ['loadArrays of the scene shown, with keepView', `viewer.loadArrays(scene('first'), whole(), { keepView: true })`, true],
    ['updateArrays', `viewer.updateArrays(whole())`, true],
    ['loadArrays of a scene with other layers, with keepView', `viewer.loadArrays(scene('first', 3), whole(), { keepView: true })`, true],
    ['loadArrays of a scene with another title, with keepView', `viewer.loadArrays(scene('second'), whole(), { keepView: true })`, true],
    ['loadArrays of the scene shown', `viewer.loadArrays(scene('first'), whole())`, false],
    ['loadArrays of a scene with other layers', `viewer.loadArrays(scene('first', 3), whole())`, false],
    ['loadArrays of a scene with another title', `viewer.loadArrays(scene('second'), whole())`, false],
  ];
  const fitted: number[][] = [];

  it.each(CALLS)(
    'keeps the mode and the sketches across %s, and goes on with a stroke and a pull',
    async (_name, call, keepView) => {
      const { at, view } = await open();
      expect(await chrome.evaluate<BoardState>(`board('p1')`)).toEqual(ON);

      await chrome.evaluate(`(async () => { await ${call}; await settle(); })()`);
      expect(await chrome.evaluate<BoardState>(`board('p1')`)).toEqual(ON);
      const after = await chrome.evaluate<number[]>(`view('p1')`);
      if (keepView) expect(distance(after, view)).toBeLessThan(1e-9);
      else {
        expect(distance(after, view)).toBeGreaterThan(0.1);
        fitted.push(after);
        expect(distance(after, fitted[0]!)).toBeLessThan(1e-9);
      }
      expect(await chrome.evaluate<number>(`log.splice(0).length`)).toBe(0);

      await mouse('mousePressed', [at[0] - 80, at[1] + 80]);
      for (let i = 1; i <= 12; i++) {
        await mouse('mouseMoved', [at[0] - 80 + 10 * i, at[1] + 80 + 3 * Math.sin(i)]);
        await chrome.evaluate(`(async () => { await ${call}; await frame(); })()`);
      }
      await mouse('mouseReleased', [at[0] + 40, at[1] + 80]);
      await frames();
      const sketch = await chrome.evaluate<{ change: string; live: boolean }[]>(`log.splice(0)`);
      expect(sketch.filter((e) => e.live).length).toBeGreaterThan(8);
      expect(sketch.filter((e) => !e.live).map((e) => e.change)).toEqual(['add']);
      expect(await chrome.evaluate<number>(`viewer.sketches.p1.length`)).toBe(2);

      await chrome.evaluate(`viewer.setBoardMode('p1', 'pull')`);
      await mouse('mousePressed', at);
      await mouse('mouseMoved', [at[0] + 20, at[1]]);
      await frames();
      await chrome.evaluate(`(async () => { await ${call}; })()`);
      await mouse('mouseMoved', [at[0] + 50, at[1] - 10]);
      await frames();
      await mouse('mouseReleased', [at[0] + 80, at[1] - 40]);
      await frames();
      const pull = await chrome.evaluate<{ phase: string; vector: number[] }[]>(`log.splice(0)`);
      expect(pull.map((e) => e.phase)).toEqual(['start', 'move', 'move', 'end']);
      const scale = await chrome.evaluate<number>(`((p) => p.width / (p.x1 - p.x0))(viewer.panelView('p1'))`);
      const end = pull[pull.length - 1]!.vector;
      expect(end[0]! * scale).toBeCloseTo(80, 6);
      expect(end[1]! * scale).toBeCloseTo(40, 6);
    },
    60000,
  );

  it('keeps the sketches, the mode, the options, and the sketch history of a board across the calls of loadArrays with which a set of every member grows', async () => {
    const { at, view } = await open();
    await chrome.evaluate(`viewer.setBoardMode('p1', 'sketch', { single: true, closingRule: false })`);
    const plain = `JSON.stringify(viewer.sketches.p1.map((s) => [s.id, s.closed, [...s.controlPoints]]))`;
    const kept = await chrome.evaluate<string>(plain);
    const drawn = await chrome.evaluate<number>(`viewer.sketchHistory('p1').at`);
    const marked = await chrome.evaluate<number>(`(viewer.markSketchHistory('p1'), viewer.markSketchHistory('p1'))`);
    await chrome.evaluate(`(viewer.undoSketch('p1'), log.splice(0))`);
    const history = await chrome.evaluate<{ undo: number; redo: number; at: number }>(`viewer.sketchHistory('p1')`);
    expect(history).toMatchObject({ undo: 2, redo: 1 });
    expect(new Set([0, drawn, history.at, marked]).size).toBe(4);
    for (const [mode, options] of [
      ['sketch', '{ keepView: true }'],
      ['show', '{ keepView: true }'],
      ['sketch', '{}'],
    ] as const) {
      await chrome.evaluate(`viewer.setBoardMode('p1', '${mode}')`);
      for (let count = 1; count <= 40; count += 13)
        await chrome.evaluate(`(async () => { await viewer.loadArrays(...family(${count}), ${options}); await frame(); })()`);
      await chrome.evaluate(`settle()`);
      const state = await chrome.evaluate<BoardState>(`board('p1')`);
      expect(state, mode).toMatchObject({ mode, css: mode === 'sketch', sketches: 1 });
      expect(state.left === null, mode).toBe(mode === 'sketch');
      expect(await chrome.evaluate<string>(plain), mode).toBe(kept);
      expect(await chrome.evaluate(`viewer.sketchHistory('p1')`), mode).toEqual(history);
      if (options !== '{}') expect(distance(await chrome.evaluate<number[]>(`view('p1')`), view), mode).toBeLessThan(1e-9);
      expect(await chrome.evaluate<number>(`viewer.scene.trajectory_sets.s.trajectories`)).toBe(40);
    }
    expect(await chrome.evaluate<number>(`log.splice(0).length`)).toBe(0);
    expect(await chrome.evaluate(`(viewer.redoSketch('p1'), viewer.sketchHistory('p1'))`)).toEqual({ undo: 3, redo: 0, at: marked });
    for (const at of [history.at, drawn, 0]) expect(await chrome.evaluate(`(viewer.undoSketch('p1'), viewer.sketchHistory('p1').at)`)).toBe(at);
    expect(await chrome.evaluate<number>(`viewer.sketches.p1.length`)).toBe(0);
    const scale = await chrome.evaluate<number>(`((p) => p.width / (p.x1 - p.x0))(viewer.panelView('p1'))`);
    const radius = Math.min(60, 0.4 * scale);
    for (const turn of [0, 1]) {
      await mouse('mousePressed', [at[0] + radius, at[1]]);
      for (let i = 1; i <= 40; i++) {
        const th = turn + (i / 40) * 6.2;
        await mouse('mouseMoved', [at[0] + radius * Math.cos(th - turn), at[1] + radius * Math.sin(th - turn) + 20 * turn]);
        if (i % 8 === 0) await frames(1);
      }
      await mouse('mouseReleased', [at[0] + radius * Math.cos(6.2), at[1] + radius * Math.sin(6.2) + 20 * turn]);
      await frames();
    }
    expect(await chrome.evaluate(`viewer.sketches.p1.map((s) => s.closed)`)).toEqual([false]);
  }, 60000);

  it.each([
    ['with keepView', `{ keepView: true }`],
    ['without keepView', `{}`],
  ])(
    'drops the board of a panel that the scene of loadArrays does not declare anymore, %s, and gives the left button back to the camera',
    async (_name, options) => {
      const { at } = await open();
      await chrome.evaluate(`(async () => { await viewer.loadArrays(scene('first', 8, ['side']), whole(), ${options}); await settle(); })()`);
      const state = await chrome.evaluate<BoardState>(`board('p1')`);
      expect(state).toMatchObject({ mode: 'off', css: false, sketches: 0 });
      expect(state.left).not.toBeNull();
      expect(state.one).not.toBeNull();
      const told = await chrome.evaluate<{ type: string; change: string }[]>(`log.splice(0)`);
      expect(told.map((e) => [e.type, e.change])).toEqual([['tycho-sketch', 'clear']]);

      const before = await chrome.evaluate<number[]>(`view('p1')`);
      await mouse('mousePressed', [at[0], at[1] + 100]);
      for (let i = 1; i <= 8; i++) await mouse('mouseMoved', [at[0] + 10 * i, at[1] + 100]);
      await mouse('mouseReleased', [at[0] + 80, at[1] + 100]);
      await chrome.evaluate(`settle()`);
      const after = await chrome.evaluate<number[]>(`view('p1')`);
      expect(after[0]! - before[0]!).toBeLessThan(-0.05);
      expect(await chrome.evaluate<number>(`log.splice(0).length`)).toBe(0);
    },
    60000,
  );
});
