import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const observer = fileURLToPath(new URL('../../observer/_build', import.meta.url));
const chromePath = findChrome();
const built = existsSync(join(observer, 'solar-system-ephemeris', 'saturn.tyd'));
if (!built) console.warn('the test of the moons is skipped, since observer/_build lacks them. Build it with `uv run python observer/build.py --fetch`');

const types: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };
const SLOWED = 4;
const SIZES = [
  { name: 'a desktop', width: 1440, height: 900, mobile: false },
  { name: 'a phone', width: 390, height: 844, mobile: true },
];

const READY = `(async () => {
  for (const t0 = Date.now(); (window.v = document.querySelector('tycho-viewer[data-arrays]'))?.dataset.shown === undefined || !v.renderer?.panels.size; ) {
    if (Date.now() - t0 > 30000) throw new Error('the page did not load');
    await new Promise((r) => setTimeout(r, 50));
  }
  const [id] = Object.keys(v.state.panels);
  window.next = async () => {
    for (const frame = v.store.frame; v.store.frame === frame; ) await new Promise((r) => requestAnimationFrame(r));
    await new Promise((r) => setTimeout(r));
  };
  window.flight = (planet) => v.shadowRoot.querySelector('.views button[aria-label="' + v.scene.panels[planet].label + '"]');
  window.fly = async (planet, onImage = () => undefined) => {
    flight(planet).click();
    await next();
    const flying = () => v.state.panels[id].panel !== planet || v.renderer.flightOf(id) !== null;
    if (!flying()) throw new Error('the camera did not fly');
    while (flying()) {
      onImage();
      await next();
    }
  };
  window.moonsAt = () => new Map([...v.renderer.panels.get(id).draws.values()]
    .filter((d) => d.layer?.body?.endsWith('-globe') && d.at)
    .map((d) => [d.layer.body.slice(0, -6), d.at.toArray().join(' ')]));
  window.moved = (before) => [...moonsAt()].filter(([moon, at]) => before.has(moon) && before.get(moon) !== at).map(([moon]) => moon);
  window.displayed = (planet) => v.scene.controls.find((c) => c.kind === 'views').views.find((view) => view.panel === planet).views
    .filter((view) => v.scene.inputs[view.toggle].default).map((view) => view.panel);
  window.arrived = async (file) => {
    for (const t0 = Date.now(); !v.dataset.shown.split(' ').includes(file); await new Promise((r) => setTimeout(r, 20)))
      if (Date.now() - t0 > 30000) throw new Error(file + ' did not arrive');
    await next();
  };
  window.places = () => [...document.querySelectorAll('header, main, tycho-viewer'), ...v.shadowRoot.querySelectorAll('header, footer, button, .views, .readout, tycho-legend')]
    .map((e) => [e, e.getBoundingClientRect()])
    .filter(([, r]) => r.width > 0)
    .map(([e, r]) => [e.localName, e.className, r.left, r.top, r.width, r.height].join(' '));
  for (let image = 0; image < 3; image++) await next();
})()`;

describe.skipIf(chromePath === null || !built)('the moons on the Solar system ephemeris page', { timeout: 60_000 }, () => {
  let chrome: Chrome;
  let server: Server;
  let page: string;
  const held = new Map<string, () => void>();
  let holds: (file: string) => boolean = () => false;

  beforeAll(async () => {
    server = createServer((req, res) => {
      let file = join(observer, decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname));
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
      if (!file.startsWith(observer) || !existsSync(file)) return void res.writeHead(404).end();
      const answer = () => void res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
      if (holds(basename(file))) held.set(basename(file), answer);
      else answer();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    page = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}/solar-system-ephemeris/`;
    chrome = await Chrome.launch(chromePath!, ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']);
    await chrome.send('Page.enable');
    await chrome.send('Network.enable');
    await chrome.send('Network.setCacheDisabled', { cacheDisabled: true });
  }, 60_000);

  afterAll(async () => {
    await chrome?.close();
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
  });

  const run = <T>(code: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${code} })()`);
  const slow = (processor: number) => chrome.send('Emulation.setCPUThrottlingRate', { rate: processor });
  const release = async (file: string) => {
    for (const t0 = Date.now(); !held.has(file); await new Promise((r) => setTimeout(r, 20)))
      if (Date.now() - t0 > 10_000) throw new Error(`${file} was not asked for, and ${[...held.keys()].join(', ')} were`);
    held.get(file)!();
    held.delete(file);
  };
  const open = async (size: { width: number; height: number; mobile: boolean }, hold: (file: string) => boolean) => {
    await slow(1);
    held.clear();
    holds = hold;
    await chrome.send('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 1 });
    const loaded = new Promise<void>((resolve) => {
      const off = chrome.on('Page.loadEventFired', () => {
        off();
        resolve();
      });
    });
    await chrome.send('Page.navigate', { url: page });
    await loaded;
    await chrome.evaluate(READY);
  };
  const later = (file: string) => file.endsWith('.tyd') && file !== 'home.tyd';

  for (const { name, ...size } of SIZES) {
    for (const planet of ['jupiter', 'saturn', 'mars']) {
      it(`are all in motion on ${name} in the first image after the flight to ${planet} when their positions arrive before its end, on a slow processor, while the hidden moons and the maps are still on their way`, async () => {
        await open(size, later);
        await slow(SLOWED);
        await run<void>(`flight('${planet}').dispatchEvent(new PointerEvent('pointerover', { bubbles: true, composed: true }));`);
        await release(`${planet}-moons.tyd`);
        const seen = await run<{ displayed: string[]; moving: string[]; files: string }>(`
          await arrived('${planet}-moons.tyd');
          let before;
          await fly('${planet}', () => (before = moonsAt()));
          return { displayed: displayed('${planet}'), moving: moved(before), files: v.dataset.shown };`);
        expect(seen.displayed.length).toBeGreaterThan(1);
        expect(seen.moving).toEqual(expect.arrayContaining(seen.displayed));
        expect(seen.files).toBe(`${planet}-moons.tyd`);
      });

      it(`are all in motion on ${name} in the image after their positions arrive when the flight to ${planet} ends first, on a slow processor, while the hidden moons and the maps are still on their way`, async () => {
        await open(size, later);
        await slow(SLOWED);
        await run<void>(`await fly('${planet}');`);
        await release(`${planet}-moons.tyd`);
        const seen = await run<{ displayed: string[]; moving: string[]; files: string }>(`
          await arrived('${planet}-moons.tyd');
          const before = moonsAt();
          await next();
          return { displayed: displayed('${planet}'), moving: moved(before), files: v.dataset.shown };`);
        expect(seen.displayed.length).toBeGreaterThan(1);
        expect(seen.moving).toEqual(expect.arrayContaining(seen.displayed));
        expect(seen.files).toBe(`${planet}-moons.tyd`);
      });
    }

    it(`leave every other part of the page in place on ${name} when their positions, the hidden moons, and the maps arrive one after the other`, async () => {
      await open(size, later);
      const places = [await run<string[]>(`await fly('saturn'); return places();`)];
      for (const file of ['saturn-moons.tyd', 'saturn-hidden-moons.tyd', 'saturn.tyd']) {
        await release(file);
        places.push(await run<string[]>(`await arrived('${file}'); return places();`));
      }
      expect(places[0]!.length).toBeGreaterThan(10);
      for (const after of places.slice(1)) expect(after).toEqual(places[0]);
    });

    it(`that are hidden at first and switched on by a person on ${name} before their positions arrive are in motion once these arrive, before the maps do`, async () => {
      await open(size, (file) => later(file) && file !== 'saturn-moons.tyd');
      const early = await run<string[]>(`
        await fly('saturn');
        await arrived('saturn-moons.tyd');
        v.setInput('show-hyperion', true);
        await next();
        const before = moonsAt();
        await next();
        return [before.has('hyperion') ? 'drawn' : 'missing', ...moved(before)];`);
      expect(early[0]).toBe('drawn');
      expect(early).toContain('titan');
      expect(early).not.toContain('hyperion');
      await release('saturn-hidden-moons.tyd');
      const late = await run<string[]>(`
        await arrived('saturn-hidden-moons.tyd');
        const before = moonsAt();
        await next();
        return [v.dataset.shown, ...moved(before)];`);
      expect(late[0]).toBe('saturn-moons.tyd saturn-hidden-moons.tyd');
      expect(late).toContain('hyperion');
    });
  }
});
