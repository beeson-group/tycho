// Tests in a headless Google Chrome that loadArrays and updateArrays of a viewer keep the WebGL context and, when asked, the cameras, draw
// arrays of another length, and delete the buffers of the arrays they replace, and that a drag of a panel by its header ends without a
// drop when its release is missed. The page shows one viewer with two panels over one
// trajectory set. The test runs where Chrome is found, and fails in CI when it is not.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of arrays from memory needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const W = 800;
const H = 600;

// The upper half of the unit circle has 100 samples, and the whole circle has 400. A camera fitted to the half shows only a part of the lower half.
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
// counts the buffers that each WebGL context holds, which are those that it made and did not delete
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
// what the camera of a shown panel shows in the plane of its 2d camera, how the camera is turned, and the direction in which it looks
function pose(pid) {
  const p = viewer.renderer.panels.get(pid);
  const { x0, x1, y0, y1 } = p.view;
  return { view: [x0, x1, y0, y1], quaternion: p.camera.quaternion.toArray(), toward: p.camera.getWorldDirection(p.camera.position.clone()).toArray() };
}
const frame = () => new Promise((r) => requestAnimationFrame(r));
async function settle() {
  for (let k = 0; k < 3; k++) await frame();
  // the static layers of a panel drawn again shortly after a draw are refined 150 ms later
  await new Promise((r) => setTimeout(r, 250));
  for (let k = 0; k < 2; k++) await frame();
}
// a scene whose trajectory layers are drawn while its toggle is on
function toggled(title) {
  const s = scene(title);
  s.inputs = { shown: { kind: 'toggle', default: true } };
  for (const layer of s.panels.main.layers) layer.visible = { input: 'shown' };
  return s;
}
const show = (v, shown) => v.store.update((s) => ({ ...s, inputs: { shown } }));
// a second viewer over the first one, which shows toggled() after change() changed it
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
// replaces the arrays of a viewer while its toggle hides the layers, three times, and returns by how many buffers its WebGL context grew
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
    await build({
      entryPoints: [join(root, 'web/src/index.ts')],
      bundle: true,
      format: 'iife',
      globalName: 'tycho',
      outfile: join(dir, 'tycho.js'),
      logLevel: 'error',
    });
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

  /** Runs `script` in the page, waits for the viewer to draw, and returns a screenshot of the panel area as a PNG in base64. */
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

  /** The fraction of the pixels of two screenshots that differ by more than 64 in a channel. */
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

  /** Whether the viewer still draws on the canvas and the WebGL context that it had after its first scene. */
  const sameContext = () =>
    chrome.evaluate<boolean>(`(() => {
      const c = viewer.shadowRoot.querySelectorAll('canvas[data-engine]');
      return c.length === 1 && c[0].kept === true && !c[0].getContext('webgl2').isContextLost();
    })()`);

  it('keeps the WebGL context and the cameras, fits the panels when the views are not kept, and draws arrays of another length', async () => {
    const fitted = await after('');
    // the left panel is zoomed in at its middle
    const at = await chrome.evaluate<{ x: number; y: number }>(`(() => {
      const r = viewer.shadowRoot.querySelector('.panel').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: -300 });
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: W - 5, y: 5 });
    const zoomed = await after('');
    expect(await differ(zoomed, fitted), 'the zoom changed the picture').toBeGreaterThan(0.005);

    // the whole circle has four times the samples, and the cameras stay on the half
    const longer = await after(`await viewer.loadArrays(scene('first'), whole(), { keepView: true })`);
    expect(await differ(longer, zoomed), 'the arrays of another length are drawn').toBeGreaterThan(0.005);
    expect(await differ(await after(`await viewer.loadArrays(scene('first'), half(), { keepView: true })`), zoomed)).toBeLessThan(0.002);

    expect(await differ(await after(`await viewer.updateArrays(whole())`), longer)).toBeLessThan(0.002);
    expect(await differ(await after(`await viewer.updateArrays(half())`), zoomed)).toBeLessThan(0.002);

    // a scene with another title has its controls and the headers of its panels built again, and the cameras stay
    expect(await differ(await after(`await viewer.loadArrays(scene('other'), half(), { keepView: true })`), zoomed)).toBeLessThan(0.002);
    expect(await chrome.evaluate<string>(`viewer.shadowRoot.querySelector('h1').textContent`)).toBe('other');

    // without the views kept, both panels are fitted, to the half and then to the whole circle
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
    // a drag from the middle of the left panel pans it, and a turn of the wheel away from its middle zooms about the pointer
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

    // another title builds the top bar and the headers of the panels again, with new controls on the cameras that are kept
    await after(`await viewer.loadArrays(scene('panned'), half(), { keepView: true })`);
    expect(await chrome.evaluate<string>(`viewer.shadowRoot.querySelector('h1').textContent`)).toBe('panned');
    const kept = await pose();
    for (const k of [0, 1, 2, 3]) expect(Math.abs(kept.view[k]! - moved.view[k]!), `edge ${k} of the view`).toBeLessThan(1e-12 * width);
    for (const k of [0, 1, 2, 3]) expect(Math.abs(kept.quaternion[k]! - moved.quaternion[k]!), `part ${k} of the quaternion`).toBeLessThan(1e-12);
    // the camera of the plane xy looks down the z axis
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

  it('deletes the buffers of the arrays that it replaces while a toggle hides the layers that drew them', async () => {
    await after(`await viewer.loadArrays(toggled('toggled'), half())`);
    expect(await chrome.evaluate<number>('swapHidden(viewer)')).toBe(0);
    expect(await sameContext()).toBe(true);
  }, 120000);

  it('deletes the buffers of hidden layers that a panel with opacity 0 built before the panel that drew them', async () => {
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

  it('keeps the buffers that a panel still draws while a toggle hides the layers of the other panel over the same arrays', async () => {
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
      // a viewer that is not displayed does not draw, hence it does not make another context in place of the one taken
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
      // the context given back does not hold the buffers that it made before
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

  it('takes and gives back the WebGL context between a call of updateArrays and the next draw without a WebGL error', async () => {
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
      // v must draw the same picture as a viewer w that drew the same arrays without a loss of its context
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

  it('draws a dashed trajectory under a free aspect from the same buffers when the width of its panel changes', async () => {
    const result = await chrome.evaluate<{ same: boolean; differ: boolean; grew: number[]; error: number }>(`(async () => {
      const v = await second((s) => {
        s.panels.main.camera = { kind: '2d', aspect: 'free' };
        for (const layer of s.panels.main.layers) layer.dash = [12, 8];
      });
      // the viewer is drawn by hand from here on, once per width
      cancelAnimationFrame(v.raf);
      v.raf = 0;
      v.schedule = () => {};
      const r = v.renderer;
      // static layers that are drawn twice within 100 ms are drawn without antialiasing the second time, hence the pictures would depend on the clock
      r.coarseDrags = false;
      const g = context(v);
      const picture = (w) => {
        r.renderAt(v.store.state, 0.6, w, 540, 1);
        const pixels = new Uint8Array(4 * g.drawingBufferWidth * g.drawingBufferHeight);
        g.readPixels(0, 0, g.drawingBufferWidth, g.drawingBufferHeight, g.RGBA, g.UNSIGNED_BYTE, pixels);
        return pixels.join();
      };
      // in SwiftShader, the first picture after the draws of the viewer at its own size differs by one level of a color in the first panel
      picture(600);
      picture(800);
      // the arclengths of a dash are computed for the aspect of the panel, hence they change with its width
      const narrow = picture(600);
      const wide = picture(800);
      const before = [held(v), r.gl.info.memory.geometries];
      let same = true;
      for (let k = 0; k < 20; k++) {
        same &&= picture(600) === narrow;
        same &&= picture(800) === wide;
      }
      const grew = [held(v) - before[0], r.gl.info.memory.geometries - before[1]];
      // the draws of new arrays compute their arclengths for the width of their first draw
      await v.updateArrays(half());
      const result = { same: same && picture(800) === wide, differ: narrow !== wide, grew, error: g.getError() };
      v.remove();
      return result;
    })()`);
    expect(result).toEqual({ same: true, differ: true, grew: [0, 0], error: 0 });
  }, 120000);

  it('draws a dashed trajectory under a free aspect in a paused viewer after it is shown and after the width of its panel changes', async () => {
    const result = await chrome.evaluate<{ shown: number[]; resized: number[] }>(`(async () => {
      const v = await second((s) => {
        s.panels.main.camera = { kind: '2d', aspect: 'free' };
        for (const layer of s.panels.main.layers) layer.dash = [12, 8];
      });
      // the number of shown passes of each trajectory layer at the last draw. a paused viewer is not drawn again until something changes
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
    // the trajectory moves 100 along x, which a fit would follow
    await after(`
      const s = scene('first');
      s.panels.main.margin = { left: 0.2 };
      const a = half();
      a.pos.data = a.pos.data.map((x, i) => (i % 3 === 0 ? x + 100 : x));
      await viewer.loadArrays(s, a, { keepView: true })`);
    expect(Math.abs((await middle()) - before)).toBeLessThan(1e-9);
    expect(await sameContext()).toBe(true);
  }, 120000);

  /** The errors of the two panels that draw a body whose image is a PNG in an instance of `type`, a class of the page, over shared memory. */
  const imageErrors = (type: string) =>
    chrome.evaluate<(string | null)[]>(`(async () => {
      const s = scene('moon');
      s.version = '0.4';
      s.bodies = { moon: { frame: 'a', position: [0, 0, 0], image: 'moon' } };
      s.panels.main.layers.push({ kind: 'body', body: 'moon' });
      const c = new OffscreenCanvas(8, 8);
      c.getContext('2d').fillRect(0, 0, 8, 8);
      const png = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
      // the memory of a WebAssembly module that threads share is a SharedArrayBuffer, also on a page that is not cross-origin isolated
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
    // the share of the pixels of the first frame that are lit, which are those of the trajectories and of the text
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
    // a point of an element, at `fx` of its width from the left and halfway down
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
    // the header of the left panel is pressed, and the mouse is moved 40 px and then to the center of the right panel, where a release swaps them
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

    // a browser moves a mouse without a button down after a release outside the window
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

    // a scene with an input builds the controls and the panels again
    to = await press();
    await chrome.evaluate(`viewer.loadArrays(toggled('first'), half(), { keepView: true })`);
    await mouse('mouseMoved', to.x + 5, to.y, 1);
    expect(await shown(), 'panels built again').toEqual(still);
    await release(to);

    // a release over the right panel swaps the two
    await after(`await viewer.loadArrays(scene('first'), half())`);
    to = await press();
    await mouse('mouseReleased', to.x, to.y, 0);
    const swapped = await shown();
    expect({ ...swapped, layout: '' }).toEqual({ ...still, layout: '' });
    expect(swapped.layout).not.toBe(layout);

    // a touch, whose buttons stay 1 while the finger is down, drags the panel back
    await after('');
    // touch events are dispatched to the page at its next frame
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
