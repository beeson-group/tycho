import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { Container } from '../src/container';
import { FLIGHT_MS } from '../src/runtime/renderer';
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
