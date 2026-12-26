import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { Container } from '../src/container';
import { FLIGHT_MS } from '../src/runtime/renderer';
import { MAP_GRACE_MS } from '../src/runtime/sphere';
import type { Layer, Scene } from '../src/scene';
import { validate } from '../src/validate';
import { AUDIT } from './audit';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the flight test needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const FRAME_COUNT = 100000;
const SECONDS = 100;
const STEPS = (10 * FLIGHT_MS) / 1000;

async function flightScene(): Promise<{ scene: Scene; data: Uint8Array }> {
  const dir = join(root, 'spec/conformance/views');
  const scene = JSON.parse(readFileSync(join(dir, 'scene.tys'), 'utf-8')) as Scene;
  const data = new Uint8Array(readFileSync(join(dir, 'data.tyd')));
  scene.title = 'Flight';
  scene.clock = { ...scene.clock, frame_count: FRAME_COUNT, seconds: SECONDS };
  scene.bodies!.planet = { ...scene.bodies!.planet!, radius: 2e-5, texture: 'planet/image' };
  scene.light = 'sun';
  scene.bodies!.moon = { frame: 'planet_c', position: [1e-4, 0, 0], image: 'sun/image' };
  const layers: Layer[] = [
    { kind: 'body', body: 'planet', true_size: true },
    { kind: 'body', body: 'moon' },
  ];
  scene.frames!.planet_m = { parent: 'planet_c', scale: 149597870700, unit: 'm', rotation: { axis: 'x', angle: -0.0345 } };
  scene.panels.planet = { ...scene.panels.planet!, frame: 'planet_m', layers };
  scene.panels.planet2 = { ...scene.panels.planet!, label: 'Second planet', speed: 4 / 3 };
  scene.controls = [
    {
      kind: 'views',
      label: 'View',
      views: [
        { panel: 'full', body: 'sun' },
        { panel: 'planet', body: 'planet' },
        { panel: 'planet2', body: 'planet' },
      ],
    },
    { kind: 'playback' },
  ];
  validate(scene, await Container.parse(data));
  return { scene, data };
}

function page(scene: Scene, data: Uint8Array): string {
  const block = (kind: string, bytes: Uint8Array) =>
    `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${Buffer.from(bytes).toString('base64')}</script>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
html, body { margin: 0; height: 100%; background: #000; color: #ddd; font-family: "Helvetica Neue", Arial, sans-serif; }
tycho-viewer { display: block; width: 100%; height: 100%; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark">${block('scene', new TextEncoder().encode(JSON.stringify(scene)))}${block('data', data)}</tycho-viewer>
</body></html>`;
}

const SIZES = [
  { size: 'desktop', width: 1280, height: 720, mobile: false },
  { size: 'phone', width: 390, height: 844, mobile: true },
] as const;

const frames = `for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));`;
const press = (i: number) => `[...v.shadowRoot.querySelectorAll('.views button')][${i}].click();`;
const shown = `v.state.panels[Object.keys(v.state.panels)[0]].panel`;

const LOGS = `window.logs = [];
for (const k of ['error', 'warn']) {
  const write = console[k];
  console[k] = (...a) => (window.logs.push(k + ': ' + a.join(' ')), write.apply(console, a));
}`;

const HELPERS = `
window.decodes = 0;
const decode = window.createImageBitmap;
window.createImageBitmap = (...a) => (window.decodes++, decode(...a));
window.audit = ${AUDIT};
window.fake = null;
const realNow = performance.now.bind(performance);
performance.now = () => window.fake ?? realNow();
window.where = () => {
  const r = v.renderer;
  const p = r.panels.get(Object.keys(v.state.panels)[0]);
  const at = (q) => {
    const d = [...q.draws.values()].find((d) => d.layer?.body === 'planet' && d.at !== null);
    if (d === undefined) return null;
    const n = d.at.clone().project(q.drawn);
    return [((n.x + 1) / 2) * q.rect.w + q.rect.x, ((1 - n.y) / 2) * q.rect.h + q.rect.y];
  };
  return { b: at(p), a: p.flight === null ? null : at(p.flight.from), s: p.flight?.s ?? null, marks: [p.flight?.from.lightMarkAt ?? null, p.lightMarkAt], drawn: r.panels.size + (p.flight === null ? 0 : 1) };
};
window.fly = async (button, steps, stride = 1) => {
  window.fake = realNow();
  const samples = [];
  ${press(0).replace('[0]', '[button]')}
  for (let k = 0; k <= steps; k++) {
    if (k > 0) window.fake += stride * ${FLIGHT_MS / STEPS};
    ${frames}
    samples.push({ ...where(), shown: ${shown} });
  }
  return samples;
};
window.pixels = async (png) => {
  const shot = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob());
  const c = new OffscreenCanvas(shot.width, shot.height).getContext('2d');
  c.drawImage(shot, 0, 0);
  return c.getImageData(0, 0, shot.width, shot.height).data;
};
`;

interface Sample {
  b: [number, number] | null;
  a: [number, number] | null;
  s: number | null;
  marks: [[number, number] | null, [number, number] | null];
  drawn: number;
  shown: string;
}

const dist = (p: [number, number], q: [number, number]) => Math.hypot(p[0] - q[0], p[1] - q[1]);

function maxStep(samples: Sample[]): number {
  let most = 0;
  for (let i = 1; i < samples.length; i++) most = Math.max(most, dist(samples[i]!.b!, samples[i - 1]!.b!));
  return most;
}

describe.skipIf(chromePath === null)('the flight between two views', () => {
  let chrome: Chrome;
  let dir: string;
  let opened = 0;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-flight-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    const { scene, data } = await flightScene();
    writeFileSync(join(dir, 'flight.html'), page(scene, data));
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: 'localStorage.clear(); Storage.prototype.setItem = () => undefined;' });
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: LOGS });
  }, 60000);

  afterEach(async () => {
    expect(await chrome.evaluate<string[]>('window.logs')).toEqual([]);
  });

  afterAll(async () => {
    await chrome?.close();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  async function open(s: (typeof SIZES)[number], reduce = false): Promise<void> {
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.mobile });
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: s.mobile, maxTouchPoints: 5 });
    await chrome.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }] });
    await chrome.send('Page.navigate', { url: `file://${join(dir, 'flight.html')}?${++opened}` });
    await chrome.evaluate(`(async () => {
      const t0 = Date.now();
      const drawn = (v) => v?.state && v.renderer?.panels.get(Object.keys(v.state.panels)[0])?.plan;
      while (!location.search.endsWith('?${opened}') || !drawn(document.querySelector('tycho-viewer'))) {
        if (Date.now() - t0 > 30000) throw new Error('the viewer did not display a frame');
        await new Promise((r) => setTimeout(r, 50));
      }
      window.v = document.querySelector('tycho-viewer');
      v.pause();
      v.store.setFrame(0);
      await document.fonts.ready;
      ${HELPERS}
      ${frames}
    })()`);
  }

  const shot = async (s: (typeof SIZES)[number]): Promise<string> =>
    ((await chrome.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: s.width, height: s.height, scale: 1 } })) as { data: string })
      .data;

  const differing = (a: string, b: string): Promise<number> =>
    chrome.evaluate<number>(`(async () => {
      const [x, y] = [await pixels('${a}'), await pixels('${b}')];
      let n = 0;
      for (let i = 0; i < x.length; i += 4) if (Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2])) > 24) n++;
      return n / (x.length / 4);
    })()`);

  for (const s of SIZES) {
    it(`moves the target along a straight line by at most the peak rate of the ease per image at 60 images per second, and ends on the camera of the cut, at the size of a ${s.size}`, async () => {
      await open(s, true);
      await chrome.evaluate(`(async () => { ${press(1)} ${frames} })()`);
      const cut = await shot(s);
      const cutAt = (await chrome.evaluate<Sample>('where()')).b!;
      await open(s);
      const before = (await chrome.evaluate<Sample>('where()')).b!;
      const samples = await chrome.evaluate<Sample[]>(`fly(1, ${6 * STEPS + 1}, 1 / 6)`);
      const flying = samples.filter((x) => x.s !== null);
      expect(flying.length).toBeGreaterThanOrEqual(30);
      expect(samples.every((x) => x.b !== null && x.drawn <= 2)).toBe(true);
      const [p0, p1] = [samples[0]!.b!, samples.at(-1)!.b!];
      const span = dist(p0, p1);
      const off = (p: [number, number]) => Math.abs((p1[0] - p0[0]) * (p0[1] - p[1]) - (p0[0] - p[0]) * (p1[1] - p0[1])) / span;
      expect(Math.max(...samples.map((x) => off(x.b!)))).toBeLessThan(1);
      expect(maxStep(samples)).toBeLessThan((1.55 * span) / (6 * STEPS));
      expect(dist(samples[0]!.b!, before)).toBeLessThan(0.5);
      expect(Math.max(...flying.map((x) => dist(x.a!, x.b!)))).toBeLessThan(0.5);
      expect(samples.at(-1)!.s).toBe(null);
      expect(dist(samples.at(-1)!.b!, cutAt)).toBeLessThan(1e-6);
      expect(await differing(await shot(s), cut)).toBeLessThan(0.001);
    }, 120000);
  }

  for (const s of SIZES)
    it(`displays the mark of the light at one place while both views are displayed, at the size of a ${s.size}`, async () => {
      await open(s, true);
      await chrome.evaluate(`(async () => { ${press(1)} ${frames} })()`);
      await chrome.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
      await chrome.evaluate(`(async () => { v.renderer.transitions = true; ${frames} })()`);
      const both = (await chrome.evaluate<Sample[]>(`fly(2, ${STEPS})`)).filter((x) => x.s !== null && x.marks.every((m) => m !== null));
      expect(both.length).toBeGreaterThan(0);
      expect(Math.max(...both.map((x) => dist(x.marks[0]!, x.marks[1]!)))).toBeLessThan(0.5);
    }, 60000);

  it('starts from a camera that was orbited before the press, without a jump', async () => {
    const s = SIZES[0];
    await open(s);
    const drag = async (type: string, x: number, y: number) =>
      chrome.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await drag('mousePressed', 600, 400);
    for (let k = 1; k <= 10; k++) await drag('mouseMoved', 600 + 8 * k, 400 + 3 * k);
    await drag('mouseReleased', 680, 430);
    await chrome.evaluate(`(async () => { ${frames} })()`);
    const before = (await chrome.evaluate<Sample>('where()')).b!;
    const start = await chrome.evaluate<Sample[]>(`(async () => { window.fake = performance.now(); ${press(1)} ${frames} return [where()]; })()`);
    expect(start[0]!.s).toBe(0);
    expect(dist(start[0]!.b!, before)).toBeLessThan(0.5);
    expect(dist(start[0]!.a!, before)).toBeLessThan(0.5);
  }, 60000);

  it('blends the speed of the clock, which keeps playing without a jump, and a paused clock stays paused', async () => {
    await open(SIZES[0]);
    const got = await chrome.evaluate<{ most: number; least: number; playing: boolean; rates: [number, number][]; paused: number[] }>(`(async () => {
      v.store.setFrame(1000);
      v.play();
      await new Promise((r) => setTimeout(r, 300));
      const seen = [];
      const rates = [];
      let last = null;
      const watch = (t) => {
        const f = v.renderer.flightOf(Object.keys(v.state.panels)[0]);
        if (last !== null) seen.push((v.store.frame - last.frame) / (t - last.t));
        last = { frame: v.store.frame, t };
        if (f !== null) rates.push([f.s, v.rate()]);
        if (seen.length < 240) requestAnimationFrame(watch);
      };
      requestAnimationFrame(watch);
      ${press(1)}
      while (seen.length < 240) await new Promise((r) => setTimeout(r, 20));
      const playing = v.store.playing;
      v.pause();
      ${press(0)}
      const paused = [];
      for (let k = 0; k < 20; k++) { ${frames} paused.push(v.store.frame); }
      return { most: Math.max(...seen), least: Math.min(...seen), playing, rates, paused };
    })()`);
    const perMs = FRAME_COUNT / SECONDS / 1000;
    expect(got.playing).toBe(true);
    expect(got.most).toBeLessThan(1.5 * perMs);
    expect(got.least).toBeGreaterThan(0.25 * perMs * 0.5);
    expect(got.rates.length).toBeGreaterThan(10);
    for (const [s, rate] of got.rates) expect(rate).toBeCloseTo(0.25 ** s, 6);
    expect(new Set(got.paused).size).toBe(1);
  }, 60000);

  it('flies from one planet to another through the home view, with at most two panels displayed, and queues a press made during a flight', async () => {
    await open(SIZES[0]);
    await chrome.evaluate(`fly(1, ${STEPS + 2})`);
    const legs = await chrome.evaluate<Sample[]>(`(async () => {
      const all = await fly(2, ${STEPS + STEPS / 2});
      ${press(1)}
      for (let k = 0; k <= ${3 * STEPS + 6}; k++) {
        window.fake += ${FLIGHT_MS / STEPS};
        ${frames}
        all.push({ ...where(), shown: ${shown} });
      }
      return all;
    })()`);
    const order = legs.map((x) => x.shown).filter((x, i, all) => i === 0 || all[i - 1] !== x);
    expect(order).toEqual(['full', 'planet2', 'full', 'planet']);
    expect(legs.every((x) => x.drawn <= 2)).toBe(true);
    const span = Math.max(...legs.map((x) => dist(x.b!, legs[0]!.b!)));
    expect(maxStep(legs)).toBeLessThan((1.55 * span) / STEPS);
    const seams = legs.flatMap((x, i) => (i > 0 && legs[i - 1]!.shown !== x.shown ? [dist(x.b!, legs[i - 1]!.b!)] : []));
    expect(Math.max(...seams)).toBeLessThan(0.01 * span);
  }, 120000);

  it('decodes the map of the planet once over two flights there and back, and frees its texture MAP_GRACE_MS after its sphere was last larger than its dot', async () => {
    await open(SIZES[0]);
    const stride = 2.5;
    const steps = STEPS / stride + 2;
    const got = await chrome.evaluate<Record<string, number>>(`(async () => {
      const maps = new Set();
      const textures = () => {
        for (const p of v.renderer.panels.values())
          for (const d of [...p.draws.values(), ...(p.flight?.from.draws.values() ?? [])]) {
            const map = d.sphere?.sphere.material.uniforms.map.value;
            if (map) maps.add(map);
          }
        return [...maps].filter((t) => v.renderer.gl.properties.get(t).__webglInit === true).length;
      };
      await v.renderer.ready();
      ${frames}
      const first = decodes;
      const out = { home: textures() };
      await fly(1, ${steps}, ${stride});
      await v.renderer.ready();
      ${frames}
      out.there = textures();
      out.thereDecodes = decodes - first;
      await fly(0, ${steps}, ${stride});
      out.back = textures();
      await fly(1, ${steps}, ${stride});
      await v.renderer.ready();
      ${frames}
      out.again = textures();
      const later = window.setTimeout;
      let free;
      window.setTimeout = (run, ms, ...a) => (ms === ${MAP_GRACE_MS} ? ((free = run), 0) : later(run, ms, ...a));
      await fly(0, ${steps}, ${stride});
      out.decodes = decodes - first;
      out.kept = textures();
      window.setTimeout = later;
      free();
      ${frames}
      out.left = textures();
      return out;
    })()`);
    expect(got).toEqual({ home: 0, there: 1, thereDecodes: 1, back: 1, again: 1, decodes: 1, kept: 1, left: 0 });
  }, 120000);

  it('writes the rate of the export info to six significant digits once, when the flight ends, and does not move the other parts', async () => {
    await open(SIZES[0]);
    const got = await chrome.evaluate<{ during: number; after: number; text: string; moved: unknown[] }>(`(async () => {
      const q = (s) => v.shadowRoot.querySelector(s);
      if (q('.exportbar').hidden) q('.disclose').click();
      await new Promise((r) => setTimeout(r, 500));
      const info = q('.exportbar .info');
      let writes = 0;
      new MutationObserver((records) => (writes += records.length)).observe(info, { childList: true, characterData: true, subtree: true, attributes: true });
      audit.snap();
      window.fake = performance.now();
      ${press(2)}
      const flying = () => v.renderer.flightOf(Object.keys(v.state.panels)[0]) !== null;
      let during = 0;
      for (let k = 0; k < 400 && flying(); k++) {
        window.fake += ${FLIGHT_MS / STEPS};
        await new Promise((r) => requestAnimationFrame(r));
        if (flying()) during = writes;
      }
      ${frames}
      return { during, after: writes, text: info.textContent, moved: audit.diff() };
    })()`);
    expect(got.during).toBe(0);
    expect(got.after).toBeGreaterThan(0);
    expect(got.text).toMatch(/ at 1\.33333× speed$/);
    expect(got.moved).toEqual([]);
  }, 60000);

  it('lights the sphere of the planet from the evaluated direction in both panels during a flight', async () => {
    await open(SIZES[0]);
    const got = await chrome.evaluate<{ s: number; panel: string; lit: boolean; drawn: number[]; want: number[] }[]>(`(async () => {
      const sid = Object.keys(v.state.panels)[0];
      const seen = [];
      const look = (q) => {
        const d = [...q.draws.values()].find((d) => d.layer?.kind === 'body' && d.layer.body === 'planet' && d.at !== null);
        if (d === undefined) return;
        const sphere = d.group.children[2];
        if (!sphere?.visible) return;
        const basis = new tycho.THREE.Matrix3().setFromMatrix4(sphere.matrix);
        const drawn = sphere.material.uniforms.sun.value.clone().applyMatrix3(basis).normalize().toArray();
        const state = { ...v.state, panels: { [sid]: { panel: q.plan.declaredId } } };
        const layers = tycho.evaluate(v.scene, d.geometry.data, state, v.store.frame).panels[sid].layers;
        const want = layers.find((l) => l.kind === 'body' && l.body === 'planet').light;
        seen.push({ s: p.flight?.s ?? 1, panel: q.plan.declaredId, lit: sphere.material.uniforms.lit.value === 1, drawn, want });
      };
      const p = v.renderer.panels.get(sid);
      window.fake = performance.now();
      ${press(1)}
      for (let k = 0; k < 400 && v.renderer.flightOf(sid) !== null; k++) {
        window.fake += ${FLIGHT_MS / STEPS};
        await new Promise((r) => requestAnimationFrame(r));
      }
      ${press(2)}
      for (let k = 0; k < 800 && v.renderer.flightOf(sid) !== null; k++) {
        window.fake += ${FLIGHT_MS / STEPS};
        await new Promise((r) => requestAnimationFrame(r));
        if (p.flight === null) continue;
        look(p);
        look(p.flight.from);
      }
      return seen;
    })()`);
    const during = got.filter((x) => x.s > 0 && x.s < 1);
    expect(new Set(during.map((x) => x.panel))).toEqual(new Set(['planet', 'planet2']));
    for (const x of during) {
      expect(x.lit, `${x.panel} at ${x.s}`).toBe(true);
      x.drawn.forEach((c, k) => expect(c, `${x.panel} at ${x.s}`).toBeCloseTo(x.want[k]!, 5));
    }
  }, 60000);

  const REPLACE = `
      const d = v.geometry.data;
      const arrays = Object.fromEntries(d.names().map((n) => { const a = d.array(n); return [n, a.shape.length > 1 ? { data: a.data, shape: a.shape } : a.data]; }));
      await v.loadArrays(v.scene, arrays);
      v.pause();
      ${frames}
      const bytes = (name) => v.geometry.data.array(name).data.slice();
      const sum = (name) => bytes(name).reduce((a, b) => a + b, 0);
      const first = Object.keys(v.state.panels)[0];
      const state = () => ({ sun: sum('sun/image'), s: v.renderer.flightOf(first)?.s ?? null, from: v.renderer.flightOf(first)?.from ?? null, shown: ${shown} });
      const step = async (ms) => { window.fake += ms; ${frames} };`;

  it('replaces the arrays of updateArrays during a flight, whose path and end stay, also in a flight through the home view', async () => {
    await open(SIZES[0]);
    interface At {
      sun: number;
      s: number | null;
      from: string | null;
      shown: string;
    }
    const got = await chrome.evaluate<{ wanted: [number, number]; during: At[]; places: unknown[]; landed: At; between: At[]; after: At }>(`(async () => {
      ${REPLACE}
      const [sun, planet] = [bytes('sun/image'), bytes('planet/image')];
      const wanted = [sum('sun/image'), sum('planet/image')];
      window.fake = performance.now();
      ${press(1)}
      await step(0);
      await step(${FLIGHT_MS / 2});
      const during = [state()];
      const places = [where()];
      await v.updateArrays({ 'sun/image': planet });
      await step(0);
      during.push(state());
      places.push(where());
      await step(${FLIGHT_MS / 2 + 20});
      const landed = state();
      ${press(2)}
      await step(0);
      await step(${FLIGHT_MS / 2});
      const between = [state()];
      await v.updateArrays({ 'sun/image': sun });
      await step(0);
      between.push(state());
      await step(${FLIGHT_MS / 2 + 20});
      await step(${FLIGHT_MS / 2});
      between.push(state());
      await step(${FLIGHT_MS});
      return { wanted, during, places, landed, between, after: state() };
    })()`);
    const [sun, planet] = got.wanted;
    expect(sun).not.toBe(planet);
    expect(got.during[0]).toEqual({ sun, s: expect.closeTo(0.5, 2) as number, from: 'full', shown: 'planet' });
    expect(got.during[1]).toEqual({ ...got.during[0], sun: planet });
    expect(got.places[1]).toEqual(got.places[0]);
    expect(got.landed).toEqual({ sun: planet, s: null, from: null, shown: 'planet' });
    expect(got.between[0]).toEqual({ sun: planet, s: expect.closeTo(0.5, 2) as number, from: 'planet', shown: 'full' });
    expect(got.between[1]).toEqual({ ...got.between[0], sun });
    expect(got.between[2]).toMatchObject({ sun, from: 'full', shown: 'planet2' });
    expect(got.after).toEqual({ sun, s: null, from: null, shown: 'planet2' });
  }, 60000);

  it('starts a flight whose arrays are replaced between the press and the next frame', async () => {
    await open(SIZES[0]);
    const got = await chrome.evaluate<{ from: string | null; drawn: number; a: unknown }>(`(async () => {
      ${REPLACE}
      window.fake = performance.now();
      ${press(1)}
      await v.updateArrays({ 'sun/image': bytes('planet/image') });
      await step(0);
      await step(${FLIGHT_MS / 4});
      return { from: state().from, drawn: v.renderer.panels.get(first).flight?.from.draws.size ?? 0, a: where().a };
    })()`);
    expect(got.from).toBe('full');
    expect(got.drawn).toBeGreaterThan(0);
    expect(got.a).not.toBeNull();
  }, 60000);

  it('starts a flight whose scene is replaced between the press and the next frame', async () => {
    await open(SIZES[0]);
    const got = await chrome.evaluate<{ title: string; from: string | null; a: number; errors: string[] }>(`(async () => {
      ${REPLACE}
      const errors = [];
      addEventListener('error', (event) => errors.push(event.message));
      window.fake = performance.now();
      await v.loadArrays({ ...v.scene, title: 'Another scene' }, arrays, { keepView: true });
      ${press(1)}
      await step(0);
      await step(${FLIGHT_MS / 4});
      const from = v.renderer.panels.get(first).flight?.from;
      return { title: v.scene.title, from: state().from, a: from?.draws.size ?? 0, errors };
    })()`);
    expect(got).toEqual({ title: 'Another scene', from: 'full', a: 0, errors: [] });
  }, 60000);

  it('displays a map that arrives during a flight on the frame of the landing without a fade, and decodes it before its sphere is displayed', async () => {
    await open(SIZES[0]);
    const got = await chrome.evaluate<{ early: boolean[]; decoded: number; landed: { mix: number; pending: boolean; map: boolean } }>(`(async () => {
      ${REPLACE}
      const body = () => [...v.renderer.panels.get(first).draws.values()].find((d) => d.layer?.body === 'planet');
      window.fake = performance.now();
      ${press(1)}
      await step(0);
      const before = decodes;
      await v.updateArrays({ 'planet/image': bytes('sun/image') });
      await step(1);
      const early = [body().sphere.sphere.visible];
      await v.renderer.ready();
      const decoded = decodes - before;
      early.push(body().sphere.sphere.visible);
      await step(${FLIGHT_MS / 2});
      await step(${FLIGHT_MS / 2 - 20});
      await step(40);
      const u = body().sphere.sphere.material.uniforms;
      return { early, decoded, landed: { mix: u.textured.value, pending: v.renderer.mapsPending, map: u.map.value !== null, s: state().s } };
    })()`);
    expect(got).toEqual({ early: [false, false], decoded: expect.any(Number) as number, landed: { mix: 1, pending: false, map: true, s: null } });
    expect(got.decoded).toBeGreaterThan(0);
  }, 60000);

  it('releases the maps that were decoded ahead for a flight when its arrays or its scene are replaced', async () => {
    await open(SIZES[0]);
    const got = await chrome.evaluate<boolean[]>(`(async () => {
      ${REPLACE}
      const holding = () => [...v.renderer.panels.get(first).draws.values()].filter((d) => d.holding);
      window.fake = performance.now();
      ${press(1)}
      await step(0);
      const ahead = holding();
      await v.updateArrays({ 'sun/image': bytes('planet/image') });
      await step(0);
      const replaced = holding();
      const kept = ahead.some((d) => d.holding);
      await v.loadArrays({ ...v.scene, title: 'Another scene' }, arrays);
      await step(0);
      return [ahead.length > 0, kept, replaced.length > 0, replaced.some((d) => d.holding)];
    })()`);
    expect(got).toEqual([true, false, true, false]);
  }, 60000);

  it('cuts in place of the flight under reduced motion', async () => {
    await open(SIZES[0], true);
    const got = await chrome.evaluate<{ shown: string; flight: unknown }>(
      `(() => { ${press(1)} return { shown: ${shown}, flight: v.renderer.flightOf(Object.keys(v.state.panels)[0]) }; })()`,
    );
    expect(got).toEqual({ shown: 'planet', flight: null });
  });

  for (const s of SIZES)
    it(`does not move the other parts during and after a flight, at the size of a ${s.size}`, async () => {
      await open(s);
      const moved = await chrome.evaluate<{ element: string }[][]>(`(async () => {
        audit.snap();
        window.fake = performance.now();
        ${press(1)}
        const found = [];
        for (let k = 1; k <= 4; k++) {
          window.fake += ${FLIGHT_MS} / 4 - 1;
          ${frames}
          found.push(audit.diff());
        }
        window.fake += 10;
        ${frames}
        found.push(audit.diff());
        return found;
      })()`);
      expect(moved.flat().map((o) => JSON.stringify(o))).toEqual([]);
    }, 60000);
});
