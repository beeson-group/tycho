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
  for (const t0 = Date.now(); (window.__drawn === 0 || v.time === start) && Date.now() - t0 < 20000; ) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 300));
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
  let server: Server;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-previews-'));
    for (const p of PREVIEWS) execFileSync('uv', ['run', 'python', ...p.args, join(dir, p.out)], { cwd: root, stdio: 'pipe' });
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: "window.__drawn = 0; addEventListener('tycho-drawn', () => __drawn++);" });
    writeFileSync(
      join(dir, 'observer', 'stage.html'),
      '<!doctype html><iframe src="catalog/periodic-orbit-catalog.html?preview" width="1024" height="576"></iframe>',
    );
    server = createServer((request, response) => {
      try {
        const body = readFileSync(join(dir, 'observer', new URL(request.url!, 'http://localhost').pathname));
        response.writeHead(200, { 'content-type': request.url!.includes('.html') ? 'text/html' : 'application/octet-stream' }).end(body);
      } catch {
        response.writeHead(404).end();
      }
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  }, 600_000);

  afterAll(async () => {
    await chrome?.close();
    server?.close();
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
    }
  }
});
