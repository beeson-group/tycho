import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromeArgs, closeChrome } from './chrome.mjs';

const [page, out, size = '1920x1080', at = 'middle'] = process.argv.slice(2);
const [width, height] = size.split('x').map(Number);
if (page === undefined || out === undefined || !(width > 0 && height > 0) || !(at === 'middle' || Number(at) >= 0)) {
  console.error(
    'usage: node web/scripts/poster.mjs <page.html> <poster.png> [WIDTHxHEIGHT, by default 1920x1080] [SECONDS, by default the middle of the loop]',
  );
  process.exit(2);
}
const MAC = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const executable = process.env.CHROME ?? (existsSync(MAC) ? MAC : 'google-chrome');
const profile = mkdtempSync(join(tmpdir(), 'tycho-poster-'));
const port = 9300 + Math.floor(Math.random() * 600);
const chrome = spawn(
  executable,
  [
    ...chromeArgs(profile, port),
    '--disable-extensions',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    ...(process.env.CI ? ['--no-sandbox'] : []),
    'about:blank',
  ],
  { stdio: 'ignore' },
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, async () => {
    await closeChrome(chrome, port);
    rmSync(profile, { recursive: true, force: true });
    process.exit(1);
  });

try {
  let target;
  for (let i = 0; i < 100 && target === undefined; i++) {
    try {
      target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
    } catch {
      await sleep(100);
    }
  }
  if (target === undefined) throw new Error(`Chrome did not start: ${executable}`);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  let id = 0;
  const pending = new Map();
  let loaded;
  const load = new Promise((r) => (loaded = r));
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.method === 'Page.loadEventFired') loaded();
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  };
  const send = (method, params = {}) =>
    new Promise((r) => {
      pending.set(++id, r);
      ws.send(JSON.stringify({ id, method, params }));
    });
  await send('Page.enable');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: pathToFileURL(resolve(page)).href });
  await load;
  const seek = `(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let v = null;
    for (let i = 0; i < 600 && !v?.state; i++) {
      v = document.querySelector('tycho-viewer');
      await sleep(100);
    }
    if (!v?.state) throw new Error('a <tycho-viewer> of the page did not load a scene within 60 s');
    v.seek(1e9);
    const length = v.time;
    v.seek(${at === 'middle' ? '(length / 2) * (1 + 1e-6)' : `Math.min(${Number(at)}, length)`});
    await sleep(1500);
    return Math.round(v.time * 1000) / 1000 + ' s of ' + Math.round(length * 1e6) / 1e6 + ' s';
  })()`;
  const res = await send('Runtime.evaluate', { expression: seek, awaitPromise: true, returnByValue: true });
  if (res.result.exceptionDetails !== undefined) throw new Error(JSON.stringify(res.result.exceptionDetails));
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
  console.log(`wrote ${out} at ${res.result.result.value}`);
  ws.close();
} finally {
  await closeChrome(chrome, port);
  rmSync(profile, { recursive: true, force: true });
}
