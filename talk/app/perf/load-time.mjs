import { execFileSync, spawn } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { createSecureServer } from 'node:http2';
import { connect, createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { launch } from '../../scripts/chrome.mjs';

const APP_HOST = 'talk.test';
const DECK_HOSTS = '-deck.talk.test';
const APP = `https://${APP_HOST}`;
const TALKS = 6;
const OPENED = 'Talk 4';
const DWELL = 1000;
const LIMIT = 120_000;
const SLICE = 16 * 1024;

export const CONDITIONS = {
  laptop: { rtt: 450, mbit: 20, cpu: 1, width: 1440, height: 900, mobile: false, scale: 1, limit: 1000 },
  phone: { rtt: 150, mbit: 10, cpu: 4, width: 390, height: 844, mobile: true, scale: 3, limit: 2000 },
};

export const VISITS = ['first', 'later'];

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

async function freePort() {
  const server = createTcpServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

function certificate(dir) {
  const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', `/CN=${APP_HOST}`, '-addext', `subjectAltName=DNS:${APP_HOST},DNS:*.${APP_HOST}`], {
    stdio: 'ignore',
  });
  const spki = new X509Certificate(readFileSync(cert)).publicKey.export({ type: 'spki', format: 'der' });
  return { key: readFileSync(key), cert: readFileSync(cert), trust: createHash('sha256').update(spki).digest('base64') };
}

const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'host']);

async function startFront({ key, cert, appPort, deckPort }) {
  const link = { rtt: 0, bytesPerMs: Infinity, free: 0, requests: 0, bytes: 0 };
  const pass = (bytes) => {
    const now = performance.now();
    link.free = Math.max(link.free, now) + bytes / link.bytesPerMs;
    return link.free - now >= 1 ? sleep(link.free - now) : null;
  };
  async function forward(req, res) {
    const host = String(req.headers[':authority'] ?? req.headers.host ?? '');
    const name = host.replace(/:\d+$/, '');
    const port = name === APP_HOST ? appPort : name.endsWith(DECK_HOSTS) ? deckPort : null;
    if (port === null) return void res.writeHead(502).end();
    link.requests++;
    if (link.rtt) await sleep(link.rtt);
    const headers = { host };
    for (const [k, v] of Object.entries(req.headers)) if (!k.startsWith(':') && !HOP.has(k)) headers[k] = v;
    const up = request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers, agent: false });
    up.on('error', () => res.destroy());
    res.on('close', () => up.destroy());
    req.pipe(up);
    try {
      const [answer] = await once(up, 'response');
      res.writeHead(answer.statusCode, Object.fromEntries(Object.entries(answer.headers).filter(([k]) => !HOP.has(k))));
      for await (const chunk of answer) {
        for (let at = 0; at < chunk.length; at += SLICE) {
          const part = chunk.subarray(at, at + SLICE);
          link.bytes += part.length;
          await pass(part.length);
          if (res.destroyed) return;
          if (!res.write(part)) await Promise.race([once(res, 'drain'), once(res, 'close')]);
        }
      }
      res.end();
    } catch {
      res.destroy();
    }
  }
  const front = createSecureServer({ key, cert, allowHTTP1: true }, (req, res) => void forward(req, res));
  front.listen(0, '127.0.0.1');
  await once(front, 'listening');
  const sockets = new Set();
  const proxy = createServer((_, res) => res.writeHead(502).end());
  proxy.on('connect', (_, socket, head) => {
    const up = connect(front.address().port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    for (const [a, b] of [[up, socket], [socket, up]]) {
      sockets.add(a);
      a.on('error', () => b.destroy());
      a.on('close', () => {
        sockets.delete(a);
        b.destroy();
      });
    }
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  return {
    proxy: `http://127.0.0.1:${proxy.address().port}`,
    emulate({ rtt, mbit }) {
      link.rtt = rtt;
      link.bytesPerMs = (mbit * 1e6) / 8 / 1000;
    },
    count() {
      const { requests, bytes } = link;
      link.requests = link.bytes = 0;
      return { requests, bytes };
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      proxy.close();
      front.close();
    },
  };
}

async function startServer({ repo, dataDir, appPort, deckPort }) {
  const env = {
    ...process.env,
    TYCHO_TALK_HOST: '127.0.0.1',
    TYCHO_TALK_PORT: String(appPort),
    TYCHO_TALK_PUBLIC_URL: APP,
    TYCHO_TALK_DECK_PORT: String(deckPort),
    TYCHO_TALK_DECK_ORIGIN: `https://*${DECK_HOSTS}`,
    TYCHO_TALK_DATA_DIR: dataDir,
    TYCHO_TALK_DEV_AUTH: '1',
  };
  const child = spawn(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', join(repo, 'app', 'server', 'main.ts')], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  await new Promise((done, fail) => {
    child.stderr.on('data', (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-4000);
      if (stderr.includes('listening on')) done();
    });
    child.once('exit', (code) => fail(new Error(`the server of ${repo} exited with code ${code}\n${stderr}`)));
  });
  return {
    async stop() {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      await once(child, 'exit');
    },
  };
}

function call(port, path, { method = 'GET', cookie, body } = {}) {
  return new Promise((done, fail) => {
    const headers = { host: APP_HOST, origin: APP, 'x-slides-app': '1', ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) };
    const req = request({ host: '127.0.0.1', port, path, method, headers, agent: false }, async (res) => {
      const chunks = [];
      for await (const chunk of res) chunks.push(chunk);
      const text = Buffer.concat(chunks).toString('utf8');
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {}
      done({ status: res.statusCode, data, setCookie: res.headers['set-cookie'] ?? [] });
    });
    req.on('error', fail);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

const LOGIN = { login: 'claudio', name: 'Claudio', isOrgMember: true };

async function prepare(appPort) {
  const signedIn = await call(appPort, '/api/auth/dev-login', { method: 'POST', body: LOGIN });
  const cookie = signedIn.setCookie.map((c) => c.split(';')[0]).find((c) => /slides_session=/.test(c));
  if (!cookie) throw new Error(`the sign-in was answered with ${signedIn.status}`);
  const ids = [];
  for (let n = 1; n <= TALKS; n++) {
    const made = await call(appPort, '/api/projects', { method: 'POST', cookie, body: { title: `Talk ${n}`, kind: 'talk', template: 'demo' } });
    if (!made.data?.project?.id) throw new Error(`Talk ${n} was not made: ${made.status}`);
    ids.push(made.data.project.id);
  }
  const end = Date.now() + LIMIT;
  for (const address of ids.flatMap((id) => ['light', 'dark'].map((mode) => `/api/projects/${encodeURIComponent(id)}/thumb?mode=${mode}&at=0`))) {
    while ((await call(appPort, address, { cookie })).status !== 200) {
      if (Date.now() > end) throw new Error('the thumbnails of the talks were not made');
      await sleep(500);
    }
  }
}

const TILE = `[...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(`Open ${OPENED}`)})`;

const SLIDE_SHOWN = `async () => {
  const tick = () => new Promise((done) => setTimeout(done, 5));
  while (!window.Reveal?.isReady?.()) await tick();
  const slide = window.Reveal.getCurrentSlide();
  await document.fonts.ready;
  await window.MathJax?.startup?.promise;
  await Promise.all((window.Beeson?.backdrops ?? []).filter((backdrop) => slide.contains(backdrop.el)).map((backdrop) => backdrop.ready));
  while (![...slide.querySelectorAll('[data-figure]')].every((figure) => figure.querySelector(':scope > svg, :scope > .tikz-error'))) await tick();
  await Promise.all([...slide.querySelectorAll('img')].filter((image) => image.getClientRects().length && !image.complete).map((image) => new Promise((done) => {
    image.addEventListener('load', done, { once: true });
    image.addEventListener('error', done, { once: true });
  })));
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
}`;

const within = (settled) => `function () {
  window.__tychoLoadTime ??= (${settled})().then(() => Date.now());
  return Promise.race([window.__tychoLoadTime, new Promise((done) => setTimeout(done, 250))]);
}`;

const EDITOR_USABLE = within(`async () => {
  const tick = () => new Promise((done) => setTimeout(done, 5));
  while (!window.BeesonEditor?.ready) await tick();
  await window.BeesonEditor.ready;
  while (window.BeesonSession?.client?.()?.connection !== 'online') await tick();
  await (${SLIDE_SHOWN})();
}`);

const FIRST_SLIDE = within(SLIDE_SHOWN);

const PRESENT = `function () {
  const at = Date.now();
  void window.BeesonEditor.exec('file.present');
  return at;
}`;

async function inDocument(page, doc, functionDeclaration) {
  const { result, exceptionDetails } = await page.send('Runtime.callFunctionOn', { objectId: doc, functionDeclaration, awaitPromise: true, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}

async function frameDocument(page, frames) {
  let doc = (await page.send('Runtime.evaluate', { expression: 'document' })).result.objectId;
  for (const selector of frames) {
    const { result } = await page.send('Runtime.callFunctionOn', { objectId: doc, functionDeclaration: 'function (selector) { return this.querySelector(selector); }', arguments: [{ value: selector }] });
    if (!result.objectId) return null;
    const { node } = await page.send('DOM.describeNode', { objectId: result.objectId, depth: 0, pierce: true });
    if (!node.contentDocument) return null;
    doc = (await page.send('DOM.resolveNode', { backendNodeId: node.contentDocument.backendNodeId })).object.objectId;
  }
  return doc;
}

async function settled(page, frames, probe, what) {
  const end = Date.now() + LIMIT;
  let last = 'its frame was not found';
  for (;;) {
    try {
      const doc = await frameDocument(page, frames);
      const at = doc && (await inDocument(page, doc, probe));
      if (at) return { at, doc };
      if (!doc) await sleep(20);
    } catch (error) {
      last = error.message.split('\n')[0];
      await sleep(20);
    }
    if (Date.now() > end) throw new Error(`${what} was not reached within ${LIMIT} ms: ${last}\n${page.errors.join('\n')}`);
  }
}

async function visit(browser, front, condition) {
  const page = await browser.newPage({ width: condition.width, height: condition.height, mobile: condition.mobile, scale: condition.scale });
  try {
    if (condition.cpu > 1) await page.send('Emulation.setCPUThrottlingRate', { rate: condition.cpu });
    await page.goto(`${APP}/`);
    await page.waitFor(`!!${TILE}`, LIMIT);
    await sleep(DWELL);
    front.count();
    const clicked = await page.evaluate(`(() => { const tile = ${TILE}; const at = Date.now(); tile.click(); return at; })()`);
    const editor = await settled(page, ['iframe'], EDITOR_USABLE, 'a usable editor');
    const { requests, bytes } = front.count();
    await sleep(DWELL);
    const asked = await inDocument(page, editor.doc, PRESENT);
    const slide = await settled(page, ['iframe', '.beeson-edit-show iframe'], FIRST_SLIDE, 'the first slide of Present');
    return { editor: editor.at - clicked, present: slide.at - asked, requests, bytes, errors: [...page.errors] };
  } finally {
    await page.close().catch(() => {});
  }
}

async function signIn(browser) {
  const page = await browser.newPage({ width: 320, height: 240 });
  await page.goto(`${APP}/api/config`);
  const status = await page.evaluate(`fetch('/api/auth/dev-login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: ${JSON.stringify(JSON.stringify(LOGIN))} }).then((r) => r.status)`);
  if (status !== 200) throw new Error(`the sign-in in the browser was answered with ${status}`);
  await page.close();
}

export async function measure({ repo, runs, conditions, log = () => {} }) {
  const dir = mkdtempSync(join(tmpdir(), 'tycho-talk-load-time-'));
  const [appPort, deckPort] = [await freePort(), await freePort()];
  const { key, cert, trust } = certificate(dir);
  const front = await startFront({ key, cert, appPort, deckPort });
  const settings = { repo, dataDir: join(dir, 'data'), appPort, deckPort };
  let server = await startServer(settings);
  const results = {};
  try {
    await prepare(appPort);
    for (const name of conditions) {
      const condition = CONDITIONS[name];
      results[name] = { first: [], later: [] };
      for (let run = 1; run <= runs; run++) {
        await server.stop();
        server = await startServer(settings);
        front.emulate({ rtt: 0, mbit: Infinity });
        const browser = await launch({ offline: false, proxy: front.proxy, trust });
        try {
          await signIn(browser);
          front.emulate(condition);
          for (const which of VISITS) {
            const result = await visit(browser, front, condition);
            results[name][which].push(result);
            log(`${name}, run ${run} of ${runs}, ${which} visit: editor ${seconds(result.editor)} s, Present ${seconds(result.present)} s, ${result.requests} requests, ${megabytes(result.bytes)} MB`);
            for (const error of result.errors) log(`  error of the page: ${error}`);
          }
        } finally {
          await browser.close();
        }
      }
    }
  } finally {
    await server.stop();
    await front.close();
    rmSync(dir, { recursive: true, force: true });
  }
  return results;
}

const seconds = (ms) => (ms / 1000).toFixed(3);
const megabytes = (bytes) => (bytes / 1e6).toFixed(2);

export function rows(results) {
  const out = [];
  for (const [name, visits] of Object.entries(results)) {
    for (const which of VISITS) {
      const list = visits[which];
      const range = (key) => `${seconds(median(list.map((r) => r[key])))} (${seconds(Math.min(...list.map((r) => r[key])))} to ${seconds(Math.max(...list.map((r) => r[key])))})`;
      out.push([name, which, range('editor'), seconds(CONDITIONS[name].limit), range('present'), String(median(list.map((r) => r.requests))), megabytes(median(list.map((r) => r.bytes)))]);
    }
  }
  return out;
}

const HEAD = ['Condition', 'Visit', 'Editor [s]', 'Limit [s]', 'Present [s]', 'Requests', 'Transferred [MB]'];

export function table(results) {
  const all = [HEAD, ...rows(results)];
  const widths = HEAD.map((_, i) => Math.max(...all.map((row) => row[i].length)));
  return all.map((row) => row.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd()).join('\n');
}

export function markdown(results, title) {
  const line = (row) => `| ${row.join(' | ')} |`;
  return [`### ${title}`, '', line(HEAD), line(HEAD.map(() => '---')), ...rows(results).map(line), ''].join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const { values } = parseArgs({
    options: {
      repo: { type: 'string', default: resolve(import.meta.dirname, '..', '..') },
      runs: { type: 'string', default: '3' },
      only: { type: 'string' },
      json: { type: 'string' },
    },
  });
  const conditions = values.only ? [values.only] : Object.keys(CONDITIONS);
  for (const name of conditions) if (!CONDITIONS[name]) throw new Error(`--only is one of ${Object.keys(CONDITIONS).join(', ')}`);
  const runs = Math.max(1, Math.floor(Number(values.runs)) || 1);
  const results = await measure({ repo: resolve(values.repo), runs, conditions, log: (text) => process.stderr.write(`${text}\n`) });
  const title = `Load time of tycho.talk, the median of ${runs} ${runs === 1 ? 'run' : 'runs'} with the least and the greatest in parentheses`;
  process.stdout.write(`${title}\n${table(results)}\n`);
  if (values.json) writeFileSync(values.json, `${JSON.stringify(results, null, 2)}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown(results, title));
}
