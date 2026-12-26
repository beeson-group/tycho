import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';
import { encodeTyd } from './helpers';

const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of arrays from memory needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const W = 800;
const H = 600;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
html, body { margin: 0; background: #000; }
tycho-viewer { display: block; width: ${W}px; height: ${H}px; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark"></tycho-viewer>
<script>
const viewer = document.querySelector('tycho-viewer');
function scene(title) {
  const layers = [{ kind: 'trajectories', sets: { set: 's' }, members: 'all' }, { kind: 'trajectories', sets: { set: 's' }, members: 'all', width: 8, opacity: 0.5 }];
  return {
    format: 'tycho-scene', version: '0.2', title,
    frames: { a: {} },
    trajectory_sets: { s: { frame: 'a', trajectories: 1, offsets: 'off', positions: 'pos', channels: { time: { array: 'time' } } } },
    clock: { mode: 'fraction', channels: ['time'], frame_count: 4 },
    panels: { main: { frame: 'a', camera: { kind: '2d' }, reference: { sets: { set: 's' }, member: { index: 0 } }, layers } },
    initial: {
      clock: { channel: 'time' },
      panels: { p1: { panel: 'main' }, p2: { panel: 'main' } },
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
const half = () => arc(100, Math.PI);
const whole = () => arc(400, 2 * Math.PI);
const counts = new WeakMap();
const count = (g) => counts.get(g) ?? counts.set(g, { held: 0, made: new WeakSet() }).get(g);
const { createBuffer, deleteBuffer } = WebGL2RenderingContext.prototype;
WebGL2RenderingContext.prototype.createBuffer = function () {
  const b = createBuffer.call(this);
  if (b !== null) {
    count(this).made.add(b);
    count(this).held++;
  }
  return b;
};
WebGL2RenderingContext.prototype.deleteBuffer = function (b) {
  if (count(this).made.delete(b)) count(this).held--;
  deleteBuffer.call(this, b);
};
const context = (v) => v.shadowRoot.querySelector('canvas[data-engine]').getContext('webgl2');
const held = (v) => count(context(v)).held;
function pose(pid) {
  const p = viewer.renderer.panels.get(pid);
  const { x0, x1, y0, y1 } = p.view;
  return { view: [x0, x1, y0, y1], quaternion: p.camera.quaternion.toArray(), toward: p.camera.getWorldDirection(p.camera.position.clone()).toArray() };
}
const frame = () => new Promise((r) => requestAnimationFrame(r));
async function settle() {
  for (let k = 0; k < 3; k++) await frame();
  while ([...document.querySelectorAll('tycho-viewer')].some((v) => !v.drawn || v.raf !== 0 || v.renderer?.refineTimer != null)) await frame();
  for (let k = 0; k < 2; k++) await frame();
}
function toggled(title) {
  const s = scene(title);
  s.inputs = { shown: { kind: 'toggle', default: true } };
  for (const layer of s.panels.main.layers) layer.visible = { input: 'shown' };
  return s;
}
const show = (v, shown) => v.store.update((s) => ({ ...s, inputs: { shown } }));
async function second(change = () => {}) {
  const v = document.createElement('tycho-viewer');
  v.setAttribute('theme', 'dark');
  v.style.cssText = 'position: absolute; left: 0; top: 0';
  document.body.append(v);
  const s = toggled('second');
  change(s);
  await v.loadArrays(s, half());
  await settle();
  return v;
}
async function swapHidden(v) {
  const before = held(v);
  for (let k = 0; k < 3; k++) {
    show(v, false);
    await frame();
    await v.updateArrays(k % 2 === 0 ? whole() : half());
    show(v, true);
    await frame();
  }
  await v.updateArrays(half());
  await settle();
  return held(v) - before;
}
</script></body></html>`;

describe.skipIf(chromePath === null)('a page that shows arrays from memory', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-arrays-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'page.html'), PAGE);
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'page.html')}` });
    await chrome.evaluate(
      `new Promise((r) => { const t = () => (typeof settle === 'function' && customElements.get('tycho-viewer') ? r(1) : setTimeout(t, 30)); t(); })`,
    );
    await chrome.evaluate(`(async () => {
      await viewer.loadArrays(scene('first'), half());
      await document.fonts.ready;
      await settle();
      viewer.shadowRoot.querySelector('canvas[data-engine]').kept = true;
    })()`);
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  async function after(script: string): Promise<string> {
    const clip = await chrome.evaluate<{ x: number; y: number; width: number; height: number }>(`(async () => {
      ${script};
      await settle();
      const r = viewer.shadowRoot.querySelector('.panel-area').getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    })()`);
    const { data } = (await chrome.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } })) as { data: string };
    return data;
  }

  async function differ(a: string, b: string): Promise<number> {
    return chrome.evaluate<number>(`(async () => {
      const read = async (s) => {
        const image = await createImageBitmap(await (await fetch('data:image/png;base64,' + s)).blob());
        const g = new OffscreenCanvas(image.width, image.height).getContext('2d');
        g.drawImage(image, 0, 0);
        return g.getImageData(0, 0, image.width, image.height).data;
      };
      const [a, b] = await Promise.all([read('${a}'), read('${b}')]);
      if (a.length !== b.length) return 1;
      let far = 0;
      for (let i = 0; i < a.length; i += 4) if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 64) far++;
      return far / (a.length / 4);
    })()`);
  }

  const sameContext = () =>
    chrome.evaluate<boolean>(`(() => {
      const c = viewer.shadowRoot.querySelectorAll('canvas[data-engine]');
      return c.length === 1 && c[0].kept === true && !c[0].getContext('webgl2').isContextLost();
    })()`);

  it('keeps the WebGL context and the cameras, fits the panels when the views are not kept, and displays arrays of another length', async () => {
    const fitted = await after('');
    const at = await chrome.evaluate<{ x: number; y: number }>(`(() => {
      const r = viewer.shadowRoot.querySelector('.panel').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: -300 });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: W - 5, y: 5 });
    const zoomed = await after('');
    expect(await differ(zoomed, fitted), 'the zoom changed the picture').toBeGreaterThan(0.005);

    const longer = await after(`await viewer.loadArrays(scene('first'), whole(), { keepView: true })`);
    expect(await differ(longer, zoomed), 'the arrays of another length are displayed').toBeGreaterThan(0.005);
    expect(await differ(await after(`await viewer.loadArrays(scene('first'), half(), { keepView: true })`), zoomed)).toBeLessThan(0.002);

    expect(await differ(await after(`await viewer.updateArrays(whole())`), longer)).toBeLessThan(0.002);
    expect(await differ(await after(`await viewer.updateArrays(half())`), zoomed)).toBeLessThan(0.002);

    expect(await differ(await after(`await viewer.loadArrays(scene('other'), half(), { keepView: true })`), zoomed)).toBeLessThan(0.002);
    expect(await chrome.evaluate<string>(`viewer.shadowRoot.querySelector('h1').textContent`)).toBe('other');

    expect(await differ(await after(`await viewer.loadArrays(scene('other'), half())`), fitted)).toBeLessThan(0.002);
    const refitted = await after(`await viewer.loadArrays(scene('other'), whole())`);
    expect(await differ(refitted, longer), 'the panels are fitted to the whole circle').toBeGreaterThan(0.005);
    expect(await differ(refitted, fitted)).toBeGreaterThan(0.005);
    expect(await sameContext()).toBe(true);
  }, 120000);

  it('keeps the view of a 2d panel that a person panned and zoomed, and its camera along the normal of the plane, when the headers are built again', async () => {
    await after(`await viewer.loadArrays(scene('first'), half())`);
    type Pose = { view: number[]; quaternion: number[]; toward: number[] };
    const pose = () => chrome.evaluate<Pose>(`pose('p1')`);
    const fitted = await pose();
    const r = await chrome.evaluate<{ x: number; y: number; w: number; h: number }>(`(() => {
      const r = viewer.shadowRoot.querySelector('.panel').getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    })()`);
    const [mx, my] = [r.x + r.w / 2, r.y + r.h / 2];
    await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: mx, y: my, button: 'left', buttons: 1, clickCount: 1 });
    for (const k of [1, 2, 3])
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mx + 23 * k, y: my - 13 * k, button: 'left', buttons: 1 });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: mx + 69, y: my - 39, button: 'left', buttons: 0, clickCount: 1 });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: r.x + 0.25 * r.w, y: r.y + 0.7 * r.h, deltaX: 0, deltaY: -240 });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: W - 5, y: 5 });
    await after('');
    const moved = await pose();
    const width = moved.view[1]! - moved.view[0]!;
    expect(width, 'the wheel zoomed in').toBeLessThan(0.9 * (fitted.view[1]! - fitted.view[0]!));
    expect(Math.abs(moved.view[0]! + moved.view[1]! - fitted.view[0]! - fitted.view[1]!), 'the panel was panned').toBeGreaterThan(0.1 * width);

    await after(`await viewer.loadArrays(scene('panned'), half(), { keepView: true })`);
    expect(await chrome.evaluate<string>(`viewer.shadowRoot.querySelector('h1').textContent`)).toBe('panned');
    const kept = await pose();
    for (const k of [0, 1, 2, 3]) expect(Math.abs(kept.view[k]! - moved.view[k]!), `edge ${k} of the view`).toBeLessThan(1e-12 * width);
    for (const k of [0, 1, 2, 3]) expect(Math.abs(kept.quaternion[k]! - moved.quaternion[k]!), `part ${k} of the quaternion`).toBeLessThan(1e-12);
    expect(kept.toward.map((v, k) => Math.abs(v - [0, 0, -1][k]!) < 1e-12)).toEqual([true, true, true]);
    expect(await sameContext()).toBe(true);
  }, 120000);

  it('deletes the buffers of the arrays that it replaces', async () => {
    await after(`await viewer.loadArrays(scene('first'), half())`);
    const held = await chrome.evaluate<number>('held(viewer)');
    const later = await chrome.evaluate<number>(`(async () => {
      for (let k = 0; k < 40; k++) {
        if (k % 2 === 0) await viewer.updateArrays(k % 4 === 0 ? whole() : half());
        else await viewer.loadArrays(scene('first'), k % 4 === 1 ? whole() : half(), { keepView: true });
        await frame();
      }
      await viewer.loadArrays(scene('first'), half(), { keepView: true });
      await settle();
      return held(viewer);
    })()`);
    expect(later).toBe(held);
    expect(await sameContext()).toBe(true);
  }, 120000);

  it('deletes the buffers of the arrays that it replaces while a toggle hides the layers that displayed them', async () => {
    await after(`await viewer.loadArrays(toggled('toggled'), half())`);
    expect(await chrome.evaluate<number>('swapHidden(viewer)')).toBe(0);
    expect(await sameContext()).toBe(true);
  }, 120000);

  it('deletes the buffers of hidden layers that a panel with opacity 0 built before the panel that displayed them', async () => {
    const grew = await chrome.evaluate<number>(`(async () => {
      const v = await second((s) => {
        s.panels.faded = { ...s.panels.main, opacity: 0 };
        s.initial.panels.p1.panel = 'faded';
      });
      const grew = await swapHidden(v);
      v.remove();
      return grew;
    })()`);
    expect(grew).toBe(0);
  }, 120000);

  it('keeps the buffers that a panel still displays while a toggle hides the layers of the other panel over the same arrays', async () => {
    const grew = await chrome.evaluate<number[]>(`(async () => {
      const v = await second((s) => {
        s.panels.other = scene('').panels.main;
        s.initial.panels.p2.panel = 'other';
      });
      const before = held(v);
      show(v, false);
      await settle();
      const hidden = held(v) - before;
      show(v, true);
      await settle();
      const shown = held(v) - before;
      v.remove();
      return [hidden, shown];
    })()`);
    expect(grew).toEqual([0, 0]);
  }, 120000);

  it('deletes the buffers of layers that were hidden when the renderer released its WebGL context and made another', async () => {
    const result = await chrome.evaluate<{ made: boolean; grew: number; error: number }>(`(async () => {
      const v = await second();
      show(v, false);
      await frame();
      const old = context(v);
      v.renderer.release();
      show(v, true);
      await settle();
      const made = context(v) !== old && !context(v).isContextLost();
      const grew = await swapHidden(v);
      const error = context(v).getError();
      v.remove();
      return { made, grew, error };
    })()`);
    expect(result).toEqual({ made: true, grew: 0, error: 0 });
  }, 120000);

  it('deletes the buffers of layers that were hidden when the browser took the WebGL context and gave it back, without a WebGL error', async () => {
    const result = await chrome.evaluate<{ same: boolean; grew: number; error: number }>(`(async () => {
      const v = await second();
      show(v, false);
      await frame();
      const g = context(v);
      v.style.display = 'none';
      await settle();
      const event = (name) => new Promise((r) => g.canvas.addEventListener(name, r, { once: true }));
      const lose = g.getExtension('WEBGL_lose_context');
      const lost = event('webglcontextlost');
      lose.loseContext();
      await lost;
      await settle();
      const restored = event('webglcontextrestored');
      lose.restoreContext();
      await restored;
      counts.delete(g);
      v.style.display = '';
      show(v, true);
      await settle();
      const same = context(v) === g && !g.isContextLost();
      const grew = await swapHidden(v);
      const error = g.getError();
      v.remove();
      return { same, grew, error };
    })()`);
    expect(result).toEqual({ same: true, grew: 0, error: 0 });
  }, 120000);

  it('takes and gives back the WebGL context between a call of updateArrays and the next frame without a WebGL error', async () => {
    const result = await chrome.evaluate<{ same: boolean; error: number }>(`(async () => {
      const v = await second();
      show(v, false);
      await frame();
      const g = context(v);
      v.style.display = 'none';
      await v.updateArrays(whole());
      const event = (name) => new Promise((r) => g.canvas.addEventListener(name, r, { once: true }));
      const lose = g.getExtension('WEBGL_lose_context');
      const lost = event('webglcontextlost');
      lose.loseContext();
      await lost;
      await settle();
      const restored = event('webglcontextrestored');
      lose.restoreContext();
      await restored;
      v.style.display = '';
      show(v, true);
      await settle();
      const same = context(v) === g && !g.isContextLost();
      const error = g.getError();
      v.remove();
      return { same, error };
    })()`);
    expect(result).toEqual({ same: true, error: 0 });
  }, 120000);

  it('replaces the arrays of shown layers after the browser took the WebGL context and gave it back, without a WebGL error', async () => {
    const result = await chrome.evaluate<{ same: boolean; errors: number[]; picture: boolean }>(`(async () => {
      const v = await second();
      const g = context(v);
      v.style.display = 'none';
      await settle();
      const event = (name) => new Promise((r) => g.canvas.addEventListener(name, r, { once: true }));
      const lose = g.getExtension('WEBGL_lose_context');
      const lost = event('webglcontextlost');
      lose.loseContext();
      await lost;
      await settle();
      const restored = event('webglcontextrestored');
      lose.restoreContext();
      await restored;
      v.style.display = '';
      await settle();
      const same = context(v) === g && !g.isContextLost();
      const errors = [g.getError()];
      await v.updateArrays(whole());
      await settle();
      errors.push(g.getError());
      const w = await second();
      await w.updateArrays(whole());
      await settle();
      const picture = (u) => {
        cancelAnimationFrame(u.raf);
        u.raf = 0;
        u.schedule = () => {};
        u.renderer.coarseDrags = false;
        const h = context(u);
        for (let k = 0; k < 2; k++) u.renderer.renderAt(u.store.state, 0.6, 600, 540, 1);
        const pixels = new Uint8Array(4 * h.drawingBufferWidth * h.drawingBufferHeight);
        h.readPixels(0, 0, h.drawingBufferWidth, h.drawingBufferHeight, h.RGBA, h.UNSIGNED_BYTE, pixels);
        return pixels.join();
      };
      const result = { same, errors, picture: picture(v) === picture(w) };
      v.remove();
      w.remove();
      return result;
    })()`);
    expect(result).toEqual({ same: true, errors: [0, 0], picture: true });
  }, 120000);

  it('displays a dashed trajectory under a free aspect from the same buffers when the width of its panel changes', async () => {
    const result = await chrome.evaluate<{ same: boolean; differ: boolean; grew: number[]; error: number }>(`(async () => {
      const v = await second((s) => {
        s.panels.main.camera = { kind: '2d', aspect: 'free' };
        for (const layer of s.panels.main.layers) layer.dash = [12, 8];
      });
      cancelAnimationFrame(v.raf);
      v.raf = 0;
      v.schedule = () => {};
      const r = v.renderer;
      r.coarseDrags = false;
      const g = context(v);
      const picture = (w) => {
        r.renderAt(v.store.state, 0.6, w, 540, 1);
        const pixels = new Uint8Array(4 * g.drawingBufferWidth * g.drawingBufferHeight);
        g.readPixels(0, 0, g.drawingBufferWidth, g.drawingBufferHeight, g.RGBA, g.UNSIGNED_BYTE, pixels);
        return pixels.join();
      };
      picture(600);
      picture(800);
      const narrow = picture(600);
      const wide = picture(800);
      const before = [held(v), r.gl.info.memory.geometries];
      let same = true;
      for (let k = 0; k < 2; k++) {
        same &&= picture(600) === narrow;
        same &&= picture(800) === wide;
      }
      const grew = [held(v) - before[0], r.gl.info.memory.geometries - before[1]];
      await v.updateArrays(half());
      const result = { same: same && picture(800) === wide, differ: narrow !== wide, grew, error: g.getError() };
      v.remove();
      return result;
    })()`);
    expect(result).toEqual({ same: true, differ: true, grew: [0, 0], error: 0 });
  }, 120000);

  it('displays a dashed trajectory under a free aspect in a paused viewer after it is shown and after the width of its panel changes', async () => {
    const result = await chrome.evaluate<{ shown: number[]; resized: number[] }>(`(async () => {
      const v = await second((s) => {
        s.panels.main.camera = { kind: '2d', aspect: 'free' };
        for (const layer of s.panels.main.layers) layer.dash = [12, 8];
      });
      const shown = () =>
        [...v.renderer.panels.values()].flatMap((p) =>
          [...p.draws.values()].filter((d) => d.passes !== undefined).map((d) => [...d.passes.values()].filter((q) => q.holder.visible && q.holder.parent !== null).length),
        );
      const result = { shown: shown() };
      v.style.width = '600px';
      await settle();
      result.resized = shown();
      v.remove();
      return result;
    })()`);
    expect(result).toEqual({ shown: [1, 1, 1, 1], resized: [1, 1, 1, 1] });
  }, 120000);

  it('keeps the cameras with keepView when the new scene changes the margin of a panel', async () => {
    await after(`await viewer.loadArrays(scene('first'), half())`);
    const middle = () => chrome.evaluate<number>(`(() => { const [x0, x1] = pose('p1').view; return (x0 + x1) / 2; })()`);
    const before = await middle();
    await after(`
      const s = scene('first');
      s.panels.main.margin = { left: 0.2 };
      const a = half();
      a.pos.data = a.pos.data.map((x, i) => (i % 3 === 0 ? x + 100 : x));
      await viewer.loadArrays(s, a, { keepView: true })`);
    expect(Math.abs((await middle()) - before)).toBeLessThan(1e-9);
    expect(await sameContext()).toBe(true);
  }, 120000);

  const imageErrors = (type: string) =>
    chrome.evaluate<(string | null)[]>(`(async () => {
      const s = scene('moon');
      s.version = '0.4';
      s.bodies = { moon: { frame: 'a', position: [0, 0, 0], image: 'moon' } };
      s.panels.main.layers.push({ kind: 'body', body: 'moon' });
      const c = new OffscreenCanvas(8, 8);
      c.getContext('2d').fillRect(0, 0, 8, 8);
      const png = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
      const shared = () => new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }).buffer;
      const moon = new (${type})(shared(), 0, png.length);
      moon.set(png);
      await viewer.loadArrays(s, { ...half(), moon });
      await settle();
      await viewer.renderer.ready();
      await settle();
      return ['p1', 'p2'].map((pid) => viewer.renderer.panels.get(pid).error);
    })()`);

  it('decodes the image of a body from a typed array over shared memory', async () => {
    expect(await imageErrors('Uint8Array')).toEqual([null, null]);
  }, 120000);

  it('decodes the image of a body from a subclass of Uint8Array over shared memory whose slices are over shared memory too', async () => {
    const type = `class extends Uint8Array {
      static get [Symbol.species]() {
        return class extends Uint8Array {
          constructor(length) {
            super(shared(), 0, length);
          }
        };
      }
    }`;
    expect(await imageErrors(type)).toEqual([null, null]);
  }, 120000);

  it('shows a scene that adds a set with only its arrays when keepArrays keeps the arrays shown, and the frame of the clock stays', async () => {
    const got = await chrome.evaluate<{ refused: string; frame: number; sets: string[] }>(`(async () => {
      await viewer.loadArrays(scene('first'), whole(), { keepView: true });
      viewer.seek(0.5);
      const frame = viewer.store.frame;
      const more = scene('first');
      more.trajectory_sets.t = { ...more.trajectory_sets.s, offsets: 't/off', positions: 't/pos', channels: { time: { array: 't/time' } } };
      more.panels.main.layers = [...more.panels.main.layers, { kind: 'trajectories', sets: { set: 't' }, members: 'all' }];
      const { off, pos, time } = half();
      const added = { 't/off': off, 't/pos': pos, 't/time': time };
      const refused = await viewer.loadArrays(more, added, { keepView: true }).then(() => 'shown', (e) => e.rule);
      await viewer.loadArrays(more, added, { keepView: true, keepArrays: true });
      return { refused, frame: viewer.store.frame - frame, sets: Object.keys(viewer.scene.trajectory_sets) };
    })()`);
    expect(got).toEqual({ refused: expect.not.stringMatching(/^shown$/), frame: 0, sets: ['s', 't'] });
    await chrome.evaluate(`viewer.loadArrays(scene('first'), half())`);
  });

  it('displays no error when the buffers of the arrays shown are reused for the next call of updateArrays', async () => {
    const said = await chrome.evaluate<string[]>(`(async () => {
      await viewer.loadArrays(scene('first'), half());
      await settle();
      const said = [];
      const observer = new MutationObserver((changes) => said.push(...changes.map((c) => c.target.textContent)));
      for (const e of viewer.shadowRoot.querySelectorAll('.perror')) observer.observe(e, { childList: true });
      const { off, pos, time } = whole();
      const reused = (n) => {
        off[1] = n;
        return { off, pos: { data: pos.data.subarray(0, 3 * n), shape: [n, 3] }, time: time.subarray(0, n) };
      };
      requestAnimationFrame(() => viewer.updateArrays(reused(400)));
      await viewer.updateArrays(reused(100));
      await settle();
      observer.disconnect();
      await viewer.loadArrays(scene('first'), half());
      return said;
    })()`);
    expect(said).toEqual([]);
  });

  it('displays the arrays of two calls of updateArrays that were made at once, also in a scene that is loaded right after them', async () => {
    const got = await chrome.evaluate<(number | string)[]>(`(async () => {
      const { off, pos, time } = half();
      await viewer.loadArrays(scene('first'), { off, pos, time });
      const scaled = (data, k) => data.map((x) => k * x);
      await Promise.all([viewer.updateArrays({ pos: { ...pos, data: scaled(pos.data, 2) } }), viewer.updateArrays({ time: scaled(time, 3) })]);
      const { data } = viewer.geometry;
      const result = [data.array('pos').data[0], data.array('time').data[1]];
      const late = viewer.updateArrays({ pos: { ...pos, data: scaled(pos.data, 4) } });
      await viewer.loadArrays(scene('next'), {}, { keepArrays: true });
      await late;
      result.push(viewer.scene.title, viewer.geometry.data.array('pos').data[0]);
      await viewer.loadArrays(scene('first'), half());
      return result;
    })()`);
    expect(got).toEqual([2, 3, 'next', 4]);
  });

  it('displays frames while a large data container is parsed', async () => {
    const values = Array.from({ length: 30000 }, (_, i) => i % 97);
    const bytes = encodeTyd(Array.from({ length: 200 }, (_, k) => ({ name: `a${k}`, dtype: 'float64', shape: [10000, 3], values, chunkRows: 10000 })));
    await chrome.send('Emulation.setCPUThrottlingRate', { rate: 6 });
    const got = await chrome.evaluate<{ longest: number; whole: number }>(`(async () => {
      const bytes = Uint8Array.from(atob('${Buffer.from(bytes).toString('base64')}'), (c) => c.charCodeAt(0));
      await frame();
      const from = performance.now();
      let longest = 0, last = from, parsed = false;
      const parse = tycho.Container.parse(bytes).then(() => { parsed = true; });
      while (!parsed) {
        await frame();
        const now = performance.now();
        longest = Math.max(longest, now - last);
        last = now;
      }
      await parse;
      return { longest, whole: last - from };
    })()`);
    await chrome.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    expect(got.longest, JSON.stringify(got)).toBeLessThan(got.whole / 2);
  }, 60000);

  it('keeps the scene shown when a call is rejected', async () => {
    const before = await after(`await viewer.loadArrays(scene('first'), half())`);
    const rules = await chrome.evaluate<string[]>(`(async () => {
      const rule = (p) => p.then(() => 'no error', (e) => (e instanceof tycho.TychoError ? e.rule : String(e)));
      return [
        await rule(viewer.loadArrays('{', half())),
        await rule(viewer.loadArrays(scene('first'), { ...half(), time: new Float64Array(3) })),
        await rule(viewer.updateArrays({ pos: new Float64Array(9) })),
      ];
    })()`);
    expect(rules).toEqual(['scene', 'trajectory-set', 'trajectory-set']);
    expect(await differ(await after(''), before)).toBeLessThan(0.002);
    expect(await sameContext()).toBe(true);
  }, 120000);

  it('exports a video of a scene shown from memory', async () => {
    await after(`await viewer.loadArrays(scene('first'), whole())`);
    const lit = await chrome.evaluate<number>(`(async () => {
      const stop = new AbortController();
      let lit = 0;
      await viewer.exportVideo({
        size: { width: 320, height: 240, pixelRatio: 1 }, signal: stop.signal,
        onFrame: (f) => {
          const d = f.getContext('2d').getImageData(0, 0, f.width, f.height).data;
          for (let i = 0; i < d.length; i += 4) if (Math.max(d[i], d[i + 1], d[i + 2]) > 96) lit++;
          lit /= d.length / 4;
          stop.abort();
        },
      }).catch((e) => { if (e.name !== 'AbortError') throw e; });
      return lit;
    })()`);
    expect(lit).toBeGreaterThan(0.005);
    expect(await sameContext()).toBe(true);
  }, 120000);

  it('ends a drag of a panel header without a drop when the release is missed, the capture is lost, or the panels are built again', async () => {
    await after(`await viewer.loadArrays(scene('first'), half())`);
    const mouse = (type: string, x: number, y: number, buttons: number) =>
      chrome.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 });
    const at = (selector: string, fx: number) =>
      chrome.evaluate<{ x: number; y: number }>(`(() => {
        const r = viewer.shadowRoot.querySelector('${selector}').getBoundingClientRect();
        return { x: r.left + ${fx} * r.width, y: r.top + r.height / 2 };
      })()`);
    const shown = () =>
      chrome.evaluate<{ ghost: boolean; dragging: boolean; marker: boolean; layout: string }>(`({
        ghost: viewer.shadowRoot.querySelector('.ghost') !== null,
        dragging: viewer.shadowRoot.querySelector('.root').classList.contains('dragging'),
        marker: [...viewer.shadowRoot.querySelectorAll('.drop')].some((d) => !d.hidden),
        layout: JSON.stringify(viewer.state.layout),
      })`);
    const layout = (await shown()).layout;
    const still = { ghost: false, dragging: false, marker: false, layout };
    const press = async () => {
      const from = await at('.panel[data-id="p1"] .pheader', 0.02);
      const to = await at('.panel[data-id="p2"]', 0.5);
      await mouse('mousePressed', from.x, from.y, 1);
      await mouse('mouseMoved', from.x + 40, from.y, 1);
      await mouse('mouseMoved', to.x, to.y, 1);
      expect(await shown()).toEqual({ ghost: true, dragging: true, marker: true, layout });
      return to;
    };
    const release = async (to: { x: number; y: number }) => {
      await mouse('mouseReleased', to.x, to.y, 0);
      expect(await shown(), 'a release after the drag ended does not drop').toEqual(still);
    };

    let to = await press();
    await chrome.evaluate(`viewer.shadowRoot.querySelector('.pheader').dispatchEvent(
      new PointerEvent('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 0, clientX: ${to.x}, clientY: ${to.y}, bubbles: true, composed: true }))`);
    expect(await shown(), 'a move without a button down').toEqual(still);
    await release(to);

    to = await press();
    await chrome.evaluate(`viewer.shadowRoot.querySelector('.pheader').releasePointerCapture(1)`);
    await mouse('mouseMoved', to.x + 5, to.y, 1);
    expect(await shown(), 'a lost pointer capture').toEqual(still);
    await release(to);

    to = await press();
    await chrome.evaluate(`viewer.loadArrays(toggled('first'), half(), { keepView: true })`);
    await mouse('mouseMoved', to.x + 5, to.y, 1);
    expect(await shown(), 'panels built again').toEqual(still);
    await release(to);

    await after(`await viewer.loadArrays(scene('first'), half())`);
    to = await press();
    await mouse('mouseReleased', to.x, to.y, 0);
    const swapped = await shown();
    expect({ ...swapped, layout: '' }).toEqual({ ...still, layout: '' });
    expect(swapped.layout).not.toBe(layout);

    await after('');
    const touch = async (type: string, x: number, y: number) => {
      await chrome.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
      await chrome.evaluate('frame().then(frame)');
    };
    const from = await at('.panel[data-id="p2"] .pheader', 0.02);
    to = await at('.panel[data-id="p1"]', 0.5);
    await touch('touchStart', from.x, from.y);
    await touch('touchMove', from.x + 40, from.y);
    await touch('touchMove', to.x, to.y);
    expect(await shown()).toEqual({ ghost: true, dragging: true, marker: true, layout: swapped.layout });
    await touch('touchEnd', to.x, to.y);
    expect(await shown()).toEqual(still);
  }, 120000);
});
