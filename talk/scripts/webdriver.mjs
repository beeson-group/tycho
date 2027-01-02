import { isUtf8 } from 'node:buffer';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { extname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream';
import { MIME } from '../src/mime.mjs';
import { withoutDrafts } from './chrome.mjs';

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const decoded = (path) => {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};

export const refuse = (response, status) => (response.headersSent ? response.destroy() : response.writeHead(status).end());

export async function sendFile(request, response, path, most = Infinity) {
  const info = await stat(path);
  if (!info.isFile()) throw new Error(`${path} is not a file`);
  const { size } = info;
  let type = MIME[extname(path).toLowerCase()];
  if (type?.includes('charset') && !isUtf8(await readFile(path))) type = type.replace(/;.*/, '');
  if (response.destroyed) return;
  const headers = { ...(type ? { 'Content-Type': type } : {}), 'Accept-Ranges': 'bytes' };
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? '');
  if (!range || (!range[1] && !range[2])) {
    response.writeHead(200, { ...headers, 'Content-Length': size });
    pipeline(createReadStream(path), response, () => {});
    return;
  }
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = Math.min(range[1] && range[2] ? Number(range[2]) : size - 1, size - 1, start + most - 1);
  if (start > end) {
    response.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
    return;
  }
  response.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
  pipeline(createReadStream(path, { start, end }), response, () => {});
}

export async function serve(folder, { delay = () => 0, writable = false, placed = (path) => path } = {}) {
  const root = resolve(folder);
  const server = createHttpServer(async (request, response) => {
    try {
      const path = join(root, decoded(new URL(request.url, 'http://localhost').pathname));
      if (!path.startsWith(root + sep)) throw new Error(`${path} is outside ${root}`);
      if (writable && request.method === 'PUT') {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        await writeFile(path, Buffer.concat(chunks));
        response.writeHead(204).end();
        return;
      }
      const hold = delay(path);
      await (typeof hold === 'number' ? sleep(hold) : hold);
      await sendFile(request, response, placed(path));
    } catch {
      refuse(response, request.url.split('?')[0] === '/favicon.ico' ? 204 : 404);
    }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

export const safariSkip = (env = process.env) => env.SAFARI !== '1' && 'Safari opens a window, hence it is tested only with SAFARI=1';

export function driverOf(browser, env, proxy = null) {
  if (browser === 'safari') {
    const refused = safariSkip(env);
    if (refused) throw new Error(refused);
    return { command: '/usr/bin/safaridriver', capabilities: { browserName: 'safari' } };
  }
  if (browser !== 'firefox') throw new Error(`unknown browser ${browser}, use chrome, firefox, or safari`);
  const prefs = { 'network.proxy.type': 1, 'network.proxy.http': '127.0.0.1', 'network.proxy.http_port': 9, 'network.proxy.ssl': '127.0.0.1', 'network.proxy.ssl_port': 9 };
  if (proxy) Object.assign(prefs, { 'network.proxy.http_port': Number(new URL(proxy).port), 'network.proxy.allow_hijacking_localhost': true });
  const options = { args: env.DISPLAY ? [] : ['-headless'], prefs, ...(env.FIREFOX_PATH ? { binary: env.FIREFOX_PATH } : {}) };
  return {
    command: env.GECKOWEBDRIVER ? join(env.GECKOWEBDRIVER, 'geckodriver') : 'geckodriver',
    capabilities: { browserName: 'firefox', 'moz:firefoxOptions': options },
  };
}

const evaluator = `const done = arguments[arguments.length - 1];
Promise.resolve().then(() => (0, eval)(arguments[0])).then(
  (value) => done({ value }),
  (error) => done({ error: String(error) + '\\n' + (error?.stack ?? ''), refused: error instanceof EvalError }),
);`;
const withoutEval = (expression) => evaluator.replace('(0, eval)(arguments[0])', () => `(${expression}\n)`);

export async function launch(browser, { env = process.env, timeout = 120000, proxy = null, starts = 3 } = {}) {
  const { command, capabilities } = driverOf(browser, env, proxy);
  const port = await freePort();
  const child = spawn(command, ['--port', String(port)], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr = `${stderr}${chunk}`.slice(-2000);
  });
  const exited = new Promise((done) => {
    child.once('exit', done);
    child.once('error', done);
  });

  async function request(method, path, body) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    const { value } = await response.json();
    if (!response.ok) throw new Error(`${browser}: ${value.error}: ${value.message}\n${stderr}`);
    return value;
  }

  let id;
  try {
    for (let attempt = 0; ; attempt++) {
      const ready = await request('GET', '/status').then((status) => status.ready, () => false);
      if (ready) break;
      if (attempt === 100 || child.exitCode !== null) throw new Error(`${command} did not start\n${stderr}`);
      await sleep(100);
    }
    ({ sessionId: id } = await request('POST', '/session', { capabilities: { alwaysMatch: capabilities } }));
    await request('POST', `/session/${id}/timeouts`, { script: timeout, pageLoad: timeout });
    await request('POST', `/session/${id}/window/rect`, { width: 1920, height: 1080 });
  } catch (error) {
    const ended = child.exitCode !== null;
    child.kill();
    await exited;
    if (browser !== 'safari' || !ended || starts === 1) throw error;
    await sleep(1000);
    return launch(browser, { env, timeout, proxy, starts: starts - 1 });
  }

  async function evaluate(expression) {
    const run = (script, args) => request('POST', `/session/${id}/execute/async`, { script, args });
    let result = await run(evaluator, [expression]);
    if (result.refused) result = await run(withoutEval(expression), []);
    if (result.error) throw new Error(result.error);
    return result.value;
  }

  function newPage({ drafts = false } = {}) {
    return {
      errors: [],
      evaluate,
      async goto(url) {
        await request('POST', `/session/${id}/url`, { url });
        if (!drafts) await evaluate(withoutDrafts);
        const start = Date.now();
        while ((await evaluate('document.visibilityState')) === 'hidden') {
          if (Date.now() - start < 5000) await sleep(100);
          else throw new Error(`${browser}: the page is hidden, e.g. minimized or behind a locked screen, and it displays no frames`);
        }
      },
      async waitFor(expression, wait = 15000) {
        const start = Date.now();
        const lost = (error) => {
          if (browser !== 'safari' || !error.message.includes('no such window') || Date.now() - start > wait) throw error;
        };
        while (!(await evaluate(expression).catch(lost))) {
          if (Date.now() - start > wait) throw new Error(`timed out waiting for ${expression}`);
          await sleep(50);
        }
      },
      screenshot: async () => Buffer.from(await request('GET', `/session/${id}/screenshot`), 'base64'),
      close: () => request('POST', `/session/${id}/url`, { url: 'about:blank' }),
    };
  }

  async function close() {
    try {
      await request('DELETE', `/session/${id}`);
    } finally {
      child.kill();
      await exited;
    }
  }

  const session = (method, path, body) => request(method, `/session/${id}${path}`, body);

  return { newPage, close, session };
}
