import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const observer = fileURLToPath(new URL('../../observer/_build', import.meta.url));
const chromePath = findChrome();
const folder = join(observer, 'solar-system-ephemeris');
const built = existsSync(join(folder, 'saturn.tyd'));
if (!built) console.warn('the test of the moons is skipped, since observer/_build lacks them. Build it with `uv run python observer/build.py --fetch`');

const types: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };
const SLOWED = 4;
const ERROR_PX = 1;
const JUMP_PX = 0.01;
const SIZES = [
  { name: 'a desktop', width: 1440, height: 900, mobile: false },
  { name: 'a phone', width: 390, height: 844, mobile: true },
];

const READY = `(async () => {
  for (const t0 = Date.now(); (window.v = document.querySelector('tycho-viewer[data-arrays]'))?.dataset.shown === undefined || !v.renderer?.panels.size; ) {
    if (Date.now() - t0 > 30000) throw new Error('the page did not load');
    await new Promise((r) => setTimeout(r, 50));
  }
  window.id = Object.keys(v.state.panels)[0];
  v.play();
  window.next = async () => {
    for (const frame = v.store.frame; v.store.frame === frame; ) await new Promise((r) => requestAnimationFrame(r));
    await new Promise((r) => setTimeout(r));
  };
  window.image = async () => {
    v.invalidate();
    for (let count = 0; count < 3; count++) await new Promise((r) => requestAnimationFrame(r));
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
  window.onScreen = () => {
    const view = v.renderer.panels.get(id);
    const { width, height } = v.shadowRoot.querySelector('canvas').getBoundingClientRect();
    return Object.fromEntries([...view.draws.values()].filter((d) => d.layer?.body?.endsWith('-globe') && d.at).map((d) => {
      const seen = d.at.clone().project(view.drawn);
      return [d.layer.body.slice(0, -6), [(seen.x * width) / 2, (seen.y * height) / 2]];
    }));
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
  const motion = (value: string) => chrome.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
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
    for (const planet of ['jupiter', 'saturn', 'mars'])
      it(`are never at rest on ${name} from the press of the button of ${planet} to the end of the flight, on a slow processor, while every file of the planet is still on its way`, async () => {
        await open(size, later);
        await slow(SLOWED);
        const seen = await run<{ shown: string[]; images: number; still: string[]; files: string }>(`
          const images = [];
          await fly('${planet}', () => images.push(moonsAt()));
          images.push(moonsAt());
          const shown = displayed('${planet}');
          const still = images.slice(1).flatMap((at, i) => shown.filter((moon) => images[i].has(moon) && at.get(moon) === images[i].get(moon)));
          return { shown: shown.filter((moon) => images.at(-1).has(moon) && images.at(-2).has(moon)), images: images.length, still, files: v.dataset.shown };`);
        expect(seen.shown.length).toBeGreaterThan(1);
        expect(seen.images).toBeGreaterThan(1);
        expect(seen.still).toEqual([]);
        expect(seen.files).toBe('');
      });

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

    it(`that are hidden at first and switched on by a person on ${name} are in motion before a file of the planet has arrived`, async () => {
      await open(size, later);
      await run(`
        await fly('saturn');
        v.shadowRoot.querySelector('.views button[aria-label="18 more of Saturn"]').click();
        await next();
        v.shadowRoot.querySelector('button[aria-label="Hyperion"]').focus();`);
      for (const type of ['keyDown', 'keyUp'])
        await chrome.send('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', text: type === 'keyDown' ? ' ' : undefined });
      const seen = await run<string[]>(`
        for (const t0 = Date.now(); !moonsAt().has('hyperion'); await next()) if (Date.now() - t0 > 10000) throw new Error('Hyperion is not displayed');
        const before = moonsAt();
        await next();
        return [v.dataset.shown, ...moved(before)];`);
      expect(seen[0]).toBe('');
      expect(seen).toContain('hyperion');
    });

    it(`are in motion from the first image of a panel that is added on ${name}, before a file of the planet has arrived`, async () => {
      await open(size, later);
      const seen = await run<{ files: string; moons: number; still: string[] }>(`
        v.shadowRoot.querySelector('button[aria-label="Add panel"]').click();
        [...v.shadowRoot.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.trim() === 'Saturn').click();
        const added = () => Object.keys(v.state.panels).find((panel) => panel !== id);
        for (const t0 = Date.now(); !v.renderer.panels.has(added()); await next()) if (Date.now() - t0 > 10000) throw new Error('the panel was not added');
        id = added();
        while (moonsAt().size < 2) await next();
        const first = moonsAt();
        await next();
        const moving = moved(first);
        const moons = [...first.keys()].filter((moon) => moon !== 'saturn');
        return { files: v.dataset.shown, moons: moons.length, still: moons.filter((moon) => !moving.includes(moon)) };`);
      expect(seen.files).toBe('');
      expect(seen.moons).toBeGreaterThan(1);
      expect(seen.still).toEqual([]);
    });

    for (const view of ['Saturn', 'Titan'])
      it(`do not jump on ${name} in the view of ${view} when the positions in the files replace the sums, at first near the clock and then everywhere`, async () => {
        await open(size, later);
        const before = await run<Record<string, [number, number]>>(`
          await fly('saturn');
          if ('${view}' === 'Titan') await fly('titan');
          v.pause();
          await image();
          window.day = () => v.scene.clock.range[0] + (v.time / v.scene.clock.seconds) * (v.scene.clock.range[1] - v.scene.clock.range[0]);
          window.paths = () => new Map(['titan', 'rhea', 'iapetus'].map((moon) => [moon, v.geometry.data.array(moon + '/positions').data]));
          window.summed = paths();
          return onScreen();`);
        await release('saturn-moons.tyd');
        const joined = await run<{ after: Record<string, [number, number]>; exact: number[] }>(`
          for (const t0 = Date.now(); !v.dataset.shown.includes('saturn-moons.tyd'); await new Promise((r) => setTimeout(r, 20)))
            if (Date.now() - t0 > 30000) throw new Error('the positions did not arrive');
          await image();
          window.joined = paths();
          const steps = [];
          const { start, step } = v.scene.trajectory_sets.titan.channels.t;
          const row = Math.floor((day() - start) / step);
          const share = (k) => [0, 1, 2].reduce((most, axis) => Math.max(most, Math.abs(joined.get('titan')[3 * k + axis] - summed.get('titan')[3 * k + axis])), 0);
          for (let k = row - 4; k <= row + 4; k++) steps.push(share(k));
          return { after: onScreen(), exact: steps };`);
        expect(Object.keys(before).length).toBeGreaterThan(1);
        const shift = (moon: string) => Math.hypot(joined.after[moon]![0] - before[moon]![0], joined.after[moon]![1] - before[moon]![1]);
        for (const moon of Object.keys(before)) expect(shift(moon), moon).toBeLessThan(JUMP_PX);
        expect(joined.exact.every((distance) => distance === 0)).toBe(true);
        holds = () => false;
        const exact = await run<boolean[][]>(`
          const file = await tycho.Container.parse(await (await fetch('saturn-moons.tyd')).arrayBuffer());
          const same = () => [...paths()].map(([moon, data]) => { const exact = file.array(moon + '/positions').data; return data.every((x, at) => x === exact[at]); });
          const seen = [same()];
          const start = v.time;
          for (const [days, expected] of [[60, 'true,true,false'], [600, 'true,true,true']]) {
            v.seek(start + (days * v.scene.clock.seconds) / (v.scene.clock.range[1] - v.scene.clock.range[0]));
            for (const t0 = Date.now(); String(same()) !== expected && Date.now() - t0 < 10000; ) await new Promise((r) => setTimeout(r, 100));
            seen.push(same());
          }
          return seen;`);
        expect(exact, 'Titan, Rhea, and Iapetus when their file arrives, 60 days later, and 600 days later').toEqual([
          [false, false, false],
          [true, true, false],
          [true, true, true],
        ]);
      });
  }

  it(`are at most ${ERROR_PX} px away from the positions in the files, on a desktop and on a phone, at every sample of each of the 67 moons in the view of its planet`, async () => {
    await motion('reduce');
    await open(SIZES[0]!, later);
    await motion('no-preference');
    holds = () => false;
    const worst: Record<string, number> = {};
    const planets = await run<string[]>(`
      v.pause();
      window.sums = await (await fetch('moons.json')).json();
      window.files = await (await fetch('views.json')).json();
      window.planets = v.scene.controls.find((c) => c.kind === 'views').views.filter((view) => view.views);
      return planets.map((view) => view.panel);`);
    for (const planet of planets) {
      await run(`
        v.showView('${planet}');
        for (const t0 = Date.now(); v.state.panels[id].panel !== '${planet}' || v.renderer.flightOf(id) !== null; await new Promise((r) => setTimeout(r, 20)))
          if (Date.now() - t0 > 10000) throw new Error('no view of ${planet}');`);
      const cameras: { away: number; focal: number }[] = [];
      for (const { width, height, mobile } of SIZES) {
        await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, mobile, deviceScaleFactor: 1 });
        cameras.push(
          await run(`
          await image();
          const { drawn } = v.renderer.panels.get(id);
          return { away: drawn.position.length(), focal: (drawn.projectionMatrix.elements[5] * v.shadowRoot.querySelector('canvas').getBoundingClientRect().height) / 2 };`),
        );
      }
      Object.assign(
        worst,
        await run<Record<string, number>>(`
          const worst = {};
          for (const file of files['${planet}'].filter((name) => name.includes('-moons'))) {
            const exact = await tycho.Container.parse(await (await fetch(file)).arrayBuffer());
            for (const { panel: moon } of planets.find((view) => view.panel === '${planet}').views) {
              const { positions } = v.scene.trajectory_sets[moon];
              if (!exact.names().includes(positions)) continue;
              const [x, y] = [exact.array(positions).data, positionsOf(sums[moon])];
              if (x.length !== y.length) throw new Error(moon + ' has ' + y.length / 3 + ' samples in place of ' + x.length / 3);
              worst[moon] = 0;
              for (let at = 0; at < x.length; at += 3) {
                const error = Math.hypot(x[at] - y[at], x[at + 1] - y[at + 1], x[at + 2] - y[at + 2]);
                const distance = Math.hypot(x[at], x[at + 1], x[at + 2]);
                for (const { away, focal } of ${JSON.stringify(cameras)}) worst[moon] = Math.max(worst[moon], (focal * error) / (away - distance));
              }
            }
          }
          return worst;`),
      );
    }
    expect(Object.keys(worst)).toHaveLength(67);
    expect(Math.max(...Object.values(worst))).toBeLessThan(ERROR_PX);
    expect(Math.min(...Object.values(worst))).toBeGreaterThanOrEqual(0);
  });
});
