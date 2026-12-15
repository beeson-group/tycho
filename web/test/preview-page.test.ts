import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
const buildable = existsSync(join(root, 'src/pytycho/_static/tycho.js')) && spawnSync('uv', ['--version']).status === 0;

const PREVIEWS = [
  { name: 's-to-z', args: ['examples/s-to-z/build.py', '--preview', '--out'], out: '', page: 's-to-z-preview.html', input: null, replay: true },
  {
    name: 'periodic-orbit-catalog',
    args: ['observer/build.py', '--sample', '--out'],
    out: 'observer',
    page: 'observer/catalog/periodic-orbit-catalog.html?preview',
    input: null,
    replay: false,
  },
  {
    name: 'broucke',
    args: ['examples/broucke/build.py', '--preview', '--members', '2', '--out'],
    out: '',
    page: 'broucke-preview.html',
    input: 'examples/broucke/broucke-input.tyd',
    replay: false,
  },
  {
    name: 'manifolds',
    args: ['examples/manifolds/build.py', '--preview', '--arcs', '2', '--out'],
    out: '',
    page: 'manifolds-preview.html',
    input: 'examples/manifolds/manifolds-input.tyd',
    replay: false,
  },
].filter((p) => p.input === null || existsSync(join(root, p.input)));

const SIZES = [
  { name: 'the desktop stage', width: 1024, height: 576, phone: false },
  { name: 'the phone stage', width: 390, height: 219, phone: true },
];

const LOADED = `(async () => {
  const t0 = Date.now();
  let v = document.querySelector('tycho-viewer');
  while (!v?.state) {
    if (Date.now() - t0 > 30000) throw new Error('the page did not load');
    await new Promise((r) => setTimeout(r, 50));
    v = document.querySelector('tycho-viewer');
  }
  return v;
})()`;

const STATE = `(async () => {
  const v = await ${LOADED};
  const start = v.time;
  await new Promise((r) => setTimeout(r, 1500));
  const shown = (e) => e.checkVisibility();
  const parts = [...document.querySelectorAll('body *'), ...v.shadowRoot.querySelectorAll('*')];
  return {
    advanced: v.time !== start,
    drawn: window.__drawn,
    exports: parts.filter((e) => shown(e) && /export/i.test(e.getAttribute('aria-label') ?? e.textContent ?? '') && !e.children.length).length,
    shown: ['.observer', '#title', '#filters', '#clock', '#table', '#about', 'tycho-divider'].filter((s) => document.querySelector(s) && shown(document.querySelector(s))),
    overflow: [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight],
  };
})()`;

describe.skipIf(chromePath === null || !buildable)('the previews for a website', () => {
  let chrome: Chrome;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-previews-'));
    for (const p of PREVIEWS) execFileSync('uv', ['run', 'python', ...p.args, join(dir, p.out)], { cwd: root, stdio: 'pipe' });
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: "window.__drawn = 0; addEventListener('tycho-drawn', () => __drawn++);" });
  }, 600_000);

  afterAll(async () => {
    await chrome?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  for (const { name, page, replay } of PREVIEWS) {
    for (const { name: size, width, height, phone } of SIZES) {
      it.skipIf(replay)(
        `play the ${name} preview on load on ${size}, with one tycho-drawn, without an export, the parts of the full page, or a scroll`,
        async () => {
          await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
          await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
          await chrome.send('Page.navigate', { url: `file://${join(dir, page)}` });
          const at = await chrome.evaluate<{ advanced: boolean; drawn: number; exports: number; shown: string[]; overflow: number[] }>(STATE);
          expect(at.advanced).toBe(true);
          expect(at.drawn).toBe(1);
          expect(at.exports).toBe(0);
          expect(at.shown).toEqual([]);
          expect(at.overflow.every((x) => x <= 0)).toBe(true);
        },
        60_000,
      );

      it.runIf(replay)(
        `keep the ${name} preview on its last frame on ${size}, with one tycho-drawn, and replay it from the start without moving a part`,
        async () => {
          await chrome.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: phone });
          await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: 5 });
          await chrome.send('Page.navigate', { url: `file://${join(dir, page)}` });
          const at = await chrome.evaluate<{
            held: boolean;
            last: boolean;
            button: boolean;
            apart: boolean;
            replayed: boolean;
            still: boolean;
            fits: boolean;
          }>(`(async () => {
          const v = await ${LOADED};
          await new Promise((r) => setTimeout(r, 1000));
          const sr = v.shadowRoot;
          const box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; };
          const meets = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
          const parts = () => [...sr.querySelectorAll('.panel-area, .picker, .cap.replay')].filter((e) => e.checkVisibility()).map(box);
          const button = sr.querySelector('button[aria-label="Replay"]');
          const before = parts();
          const held = !v.playing;
          const last = v.time > v.steps.at(-1).at - 1e-3 && window.__drawn === 1;
          const shown = button !== null && button.checkVisibility();
          const apart = shown && [...sr.querySelectorAll('.panel, .picker')].filter((e) => e.checkVisibility()).every((p) => !meets(box(p), box(button)));
          button?.click();
          await new Promise((r) => setTimeout(r, 500));
          const replayed = v.playing && v.time < 1.5;
          return { held, last, button: shown, apart, replayed, still: JSON.stringify(parts()) === JSON.stringify(before),
            fits: document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight };
        })()`);
          expect(at).toEqual({ held: true, last: true, button: true, apart: true, replayed: true, still: true, fits: true });
        },
        60_000,
      );
    }
  }
});

describe.skipIf(chromePath === null || !buildable)('the saved catalog as the preview of a website', () => {
  let chrome: Chrome;
  let dir: string;
  let server: Server;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-stage-'));
    execFileSync('uv', ['run', 'python', 'observer/build.py', '--sample', '--out', dir], { cwd: root, stdio: 'pipe' });
    writeFileSync(join(dir, 'stage.html'), '<!doctype html><iframe src="catalog/periodic-orbit-catalog.html?preview" width="1024" height="576"></iframe>');
    server = createServer((request, response) => {
      try {
        const body = readFileSync(join(dir, new URL(request.url!, 'http://localhost').pathname));
        response.writeHead(200, { 'content-type': request.url!.includes('.html') ? 'text/html' : 'application/octet-stream' }).end(body);
      } catch {
        response.writeHead(404).end();
      }
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
  }, 300_000);

  afterAll(async () => {
    await chrome?.close();
    server?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('gives the page of the stage the canvas of the viewer through the document of its iframe, in the mode of the preview', async () => {
    const { port } = server.address() as { port: number };
    await chrome.send('Page.navigate', { url: `http://127.0.0.1:${port}/stage.html` });
    const at = await chrome.evaluate<{ canvas: boolean; preview: boolean; observer: boolean; fetched: string[] }>(`(async () => {
      const t0 = Date.now();
      const frame = () => document.querySelector('iframe').contentWindow.document;
      while (!document.querySelector('iframe')?.contentWindow?.document.querySelector('tycho-viewer')?.shadowRoot?.querySelector('canvas')) {
        if (Date.now() - t0 > 30000) throw new Error('the viewer of the iframe has no canvas');
        await new Promise((r) => setTimeout(r, 50));
      }
      return {
        canvas: frame().querySelector('tycho-viewer').shadowRoot.querySelector('canvas').tagName === 'CANVAS',
        preview: frame().documentElement.hasAttribute('data-preview'),
        observer: frame().querySelector('.observer').checkVisibility(),
        fetched: document.querySelector('iframe').contentWindow.performance.getEntriesByType('resource').map((e) => e.name),
      };
    })()`);
    expect(at).toEqual({ canvas: true, preview: true, observer: false, fetched: [] });
  }, 60_000);
});
