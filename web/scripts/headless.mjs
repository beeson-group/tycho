import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { chromeArgs, closeChrome, findChrome } from './chrome.mjs';

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.css': 'text/css',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.svg': 'image/svg+xml',
};

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function serve(folder) {
  const root = resolve(folder);
  const served = [];
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = resolve(root, '.' + path);
    if (!file.startsWith(root + sep) || !existsSync(file) || statSync(file).isDirectory()) {
      served.push({ path, bytes: 0, status: 404 });
      res.writeHead(404).end();
      return;
    }
    const body = readFileSync(file);
    served.push({ path, bytes: body.length, status: 200 });
    res
      .writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        'cache-control': 'no-store',
        'cross-origin-opener-policy': 'same-origin',
        'cross-origin-embedder-policy': 'require-corp',
      })
      .end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const url = (file) =>
    `${origin}/${resolve(root, file)
      .slice(root.length + 1)
      .split(sep)
      .join('/')}`;
  return { root, origin, url, served, close: () => new Promise((r) => server.close(r)) };
}

export async function startChrome(extra = []) {
  const executable = process.env.CHROME ?? findChrome() ?? 'google-chrome';
  const profile = mkdtempSync(join(tmpdir(), 'tycho-profile-'));
  const port = 9300 + Math.floor(Math.random() * 600);
  const chrome = spawn(executable, [...chromeArgs(profile, port), '--disable-extensions', ...extra, 'about:blank'], { stdio: 'ignore' });

  let browser = null;
  async function connectBrowser() {
    let version = null;
    for (let i = 0; i < 600 && version === null; i++) {
      await sleep(100);
      version = await fetch(`http://127.0.0.1:${port}/json/version`)
        .then((r) => r.json())
        .catch(() => null);
    }
    if (version === null) throw new Error('Chrome did not open its debugging port');
    return connect(version.webSocketDebuggerUrl);
  }

  async function openTab() {
    browser ??= await connectBrowser();
    const { browserContextId } = await browser.send('Target.createBrowserContext');
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const tab = await connect(`ws://127.0.0.1:${port}/devtools/page/${targetId}`);
    const close = async () => {
      tab.disconnect();
      await browser.send('Target.closeTarget', { targetId }).catch(() => {});
      await browser.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
    };
    return { ...tab, close };
  }

  const close = async () => {
    browser?.disconnect();
    await closeChrome(chrome, port);
    rmSync(profile, { recursive: true, force: true });
  };
  return { port, openTab, close };
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((r, j) => {
    ws.onopen = r;
    ws.onerror = j;
  });
  let id = 0;
  const pending = new Map();
  const listeners = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method !== undefined) for (const listen of listeners.get(msg.method) ?? []) listen(msg.params);
  };
  const send = (method, params = {}) =>
    new Promise((r, j) => {
      const i = ++id;
      pending.set(i, (msg) => (msg.error ? j(new Error(`${method}: ${JSON.stringify(msg.error)}`)) : r(msg.result)));
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? JSON.stringify(res.exceptionDetails));
    return res.result.value;
  };
  const on = (method, listen) => listeners.set(method, [...(listeners.get(method) ?? []), listen]);
  return { send, evaluate, on, disconnect: () => ws.close() };
}

export async function waitFor(tab, expression, what, tries = 600) {
  for (let i = 0; i < tries; i++) {
    if (await tab.evaluate(expression).catch(() => false)) return;
    await sleep(100);
  }
  throw new Error(`${what} within ${tries / 10} s`);
}
