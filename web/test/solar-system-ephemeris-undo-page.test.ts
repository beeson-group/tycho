import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
const buildable = existsSync(join(root, 'src/pytycho/_static/tycho.js')) && spawnSync('uv', ['--version']).status === 0;

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BEFORE = 'data:text/html,<title>before</title>';
const types: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.tys': 'application/json' };

const READY = `(async () => {
  const t0 = Date.now();
  while (!(window.v = document.querySelector('tycho-viewer[data-arrays]'))?.state || !window.solarSystemEphemerisPage?.history || v.dataset.shown === undefined) {
    if (Date.now() - t0 > 30000) throw new Error('the page did not load');
    await new Promise((r) => setTimeout(r, 50));
  }
  window.settle = async () => {
    await solarSystemEphemerisPage.settled();
    for (let k = 0; k < 4; k++) await new Promise((r) => requestAnimationFrame(r));
    await solarSystemEphemerisPage.settled();
  };
  window.snap = () => {
    const buttons = document.querySelector('tycho-history-buttons').shadowRoot;
    const legend = [...v.shadowRoot.querySelectorAll('tycho-legend')].map((l) => [...l.shadowRoot.querySelectorAll('button.row')].map((r) => r.getAttribute('aria-pressed')).join(' '));
    return {
      view: v.state.panels[Object.keys(v.state.panels)[0]].panel,
      legend: legend.join(' | '),
      undo: !buttons.querySelector('[name=undo]').disabled,
      redo: !buttons.querySelector('[name=redo]').disabled,
      trueSize: document.querySelector('input[name=true-size]').checked && v.hasAttribute('true-size'),
    };
  };
  await settle();
})()`;

const META = 4;
const SHIFT = 8;

describe.skipIf(chromePath === null || !buildable)('undo, redo, and the steps on the Solar system ephemeris page', { timeout: 120_000 }, () => {
  let chrome: Chrome;
  let dir: string;
  let server: Server;
  let page: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-solar-system-ephemeris-undo-'));
    execFileSync('uv', ['run', 'python', 'observer/build.py', '--sample', '--out', dir], { cwd: root, stdio: 'pipe' });
    server = createServer((req, res) => {
      let file = join(dir, decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname));
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
      if (!file.startsWith(dir) || !existsSync(file)) return void res.writeHead(404).end();
      res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    page = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}/solar-system-ephemeris/`;
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
  }, 300_000);

  afterAll(async () => {
    await chrome?.close();
    await new Promise((resolve) => server?.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });

  interface Snap {
    view: string;
    legend: string;
    undo: boolean;
    redo: boolean;
    trueSize: boolean;
  }
  const run = <T>(code: string): Promise<T> => chrome.evaluate<T>(`(async () => { ${code} })()`);
  const snap = (): Promise<Snap> => run('await settle(); return snap();');

  async function open(reduced = false): Promise<void> {
    await chrome.send('Emulation.setUserAgentOverride', { userAgent: MAC });
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await chrome.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] });
    await chrome.send('Page.navigate', { url: BEFORE });
    expect(await address()).toBe(BEFORE);
    await chrome.send('Page.navigate', { url: page });
    await chrome.evaluate(`localStorage.clear()`);
    await chrome.send('Page.reload', {});
    await chrome.evaluate(READY);
  }

  const hideNeptune = () => run(`v.shadowRoot.querySelector('tycho-legend').shadowRoot.querySelectorAll('button.row')[2].click(); await settle();`);
  const showView = (label: string) => run(`v.shadowRoot.querySelector('.views button[aria-label=${label}]').click(); await settle();`);

  async function key(text: string, modifiers: number): Promise<void> {
    const code = `Key${text.toUpperCase()}`;
    const keyCode = text.toUpperCase().charCodeAt(0);
    const key = modifiers & SHIFT ? text.toUpperCase() : text;
    await chrome.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, modifiers });
    await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, modifiers });
  }

  async function travel(by: number): Promise<void> {
    const { currentIndex, entries } = (await chrome.send('Page.getNavigationHistory')) as { currentIndex: number; entries: { id: number }[] };
    await chrome.send('Page.navigateToHistoryEntry', { entryId: entries[currentIndex + by]!.id });
  }

  async function address(): Promise<string> {
    for (let t = 0; t < 100; t++) {
      try {
        const href = await chrome.evaluate<string>('location.href');
        if (href.startsWith('data:')) return href;
      } catch {}
      await new Promise((r) => setTimeout(r, 50));
    }
    return chrome.evaluate<string>('location.href');
  }

  it('undoes a legend entry turned off and a view chosen, each in one step with Cmd+Z, and redoes the first with Cmd+Shift+Z', async () => {
    await open();
    const first = await snap();
    expect([first.view, first.undo, first.redo]).toEqual(['full', false, false]);
    await hideNeptune();
    const hidden = await snap();
    expect(hidden.legend).not.toBe(first.legend);
    expect([hidden.undo, hidden.redo]).toEqual([true, false]);
    await showView('Uranus');
    const viewed = await snap();
    expect(viewed.view).toBe('uranus');
    await key('z', META);
    expect(await snap()).toEqual({ ...hidden, redo: true });
    await key('z', META);
    expect(await snap()).toEqual({ ...first, redo: true });
    await key('z', META | SHIFT);
    expect(await snap()).toEqual({ ...hidden, redo: true });
  });

  it('undoes with Back until nothing is left, redoes with Forward, and then leaves the page with Back', async () => {
    await open(true);
    const first = await snap();
    await hideNeptune();
    await showView('Uranus');
    const viewed = await snap();
    await travel(-1);
    expect((await snap()).view).toBe('full');
    await travel(1);
    expect(await snap()).toEqual(viewed);
    await travel(-1);
    await snap();
    await travel(-1);
    expect(await snap()).toEqual({ ...first, redo: true });
    await travel(-1);
    expect(await address()).toBe(BEFORE);
  });

  const STEPS = `
    const list = v.shadowRoot.querySelector('.step-select');
    const button = (name) => v.shadowRoot.querySelector('.cap.steps button[aria-label="' + name + ' step"]');
    const row = (label) => [...v.shadowRoot.querySelector('tycho-legend').shadowRoot.querySelectorAll('button.row')].find((r) => r.textContent === label);
    const on = () => ['Sun', 'Uranus', 'Neptune', 'Spacecraft', 'Halley'].filter((label) => row(label).getAttribute('aria-pressed') === 'true').slice(3).join(' ');
    const choose = async (id) => {
      list.value = id;
      list.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
    };
    const shows = (body) => [...v.renderer.panels.values()].some((p) => [...p.draws.values()].some((d) => d.layer?.body === body && d.group.visible && d.at !== null));
    const until = async (done) => {
      for (const t0 = Date.now(); !done(); await new Promise((r) => setTimeout(r, 20))) if (Date.now() - t0 > 10000) throw new Error('waited too long for ' + done);
    };`;

  for (const [name, width, height] of [
    ['a desktop', 1440, 900],
    ['a phone', 390, 844],
  ] as const) {
    const openAt = async (): Promise<void> => {
      await open(true);
      await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 700 });
      await chrome.send('Page.reload', {});
      await chrome.evaluate(READY);
    };
    const press = async (key: string, code: number): Promise<void> => {
      const text = key === 'Enter' ? '\r' : key;
      await chrome.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key === ' ' ? 'Space' : key, text, windowsVirtualKeyCode: code });
      await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: code });
    };

    it(`turns on the legend entry of a step chosen in the list, with the buttons, or by keyboard on ${name}, keeps the view and every part in place, and leaves the entry on until it is pressed`, async () => {
      await openAt();
      const seen = await run<Record<string, unknown>>(`${STEPS}
        const head = v.shadowRoot.querySelector('tycho-legend').shadowRoot.querySelector('button.head');
        if (head.getAttribute('aria-expanded') === 'false') head.click();
        await settle();
        const parts = () => [
          ...v.shadowRoot.querySelectorAll('header, header h1, footer, footer .cap, footer button, footer select, .views button, .pheader, .pheader .tools > *, .readout, .panel-area, tycho-legend'),
          ...v.shadowRoot.querySelector('tycho-legend').shadowRoot.querySelectorAll('button, .row > *'),
        ].map((e) => {
          const r = e.getBoundingClientRect();
          return [e.tagName, r.left, r.top, r.width, r.height].join(' ');
        });
        const places = parts();
        const said = [];
        const say = async (what) => {
          await settle();
          said.push([what, on(), parts().every((place, k) => place === places[k])]);
        };
        await say('first');
        await choose('equinox');
        await say('equinox');
        const drawn = [shows('voyager-2')];
        await choose('voyager-2-launch');
        await say('voyager-2-launch');
        drawn.push(shows('voyager-2'));
        row('Spacecraft').click();
        await say('pressed');
        await choose('voyager-2-uranus');
        await say('voyager-2-uranus');
        button('Previous').click();
        await say('previous');
        row('Spacecraft').click();
        row('Halley').click();
        await settle();
        button('Next').click();
        await say('next');
        const playing = v.playing;
        v.pause();
        return { said, drawn, playing, view: snap().view, step: v.currentStep };`);
      expect(seen).toEqual({
        said: [
          ['first', '', true],
          ['equinox', '', true],
          ['voyager-2-launch', 'Spacecraft', true],
          ['pressed', '', true],
          ['voyager-2-uranus', 'Spacecraft', true],
          ['previous', 'Spacecraft Halley', true],
          ['next', 'Spacecraft', true],
        ],
        drawn: [false, true],
        playing: true,
        view: 'full',
        step: 'halley-2000',
      });
      for (const [key, code] of [
        ['Enter', 13],
        [' ', 32],
      ] as const) {
        await run(
          `${STEPS} await choose('voyager-2-uranus'); if (row('Halley').getAttribute('aria-pressed') === 'true') row('Halley').click(); await settle(); button('Previous').focus();`,
        );
        expect(await run(`${STEPS} return on();`), key).toBe('Spacecraft');
        await press(key, code);
        expect(await run(`${STEPS} await settle(); return [on(), v.currentStep];`), key).toEqual(['Spacecraft Halley', 'halley-2000']);
      }
    });
  }
});
