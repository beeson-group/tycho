import { execFileSync, spawn } from 'node:child_process';
import { createCipheriv, createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { cpSync, appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { createSecureServer } from 'node:http2';
import { connect, createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { crc32, deflateSync } from 'node:zlib';
import { launch } from '../../scripts/chrome.mjs';

const APP_HOST = 'talk.test';
const DECK_HOSTS = '-deck.talk.test';
const APP = `https://${APP_HOST}`;
const TALKS = 4;
const OPENED = 'Talk 1';
const DWELL = 1000;
const LIMIT = 120_000;
const SLICE = 16 * 1024;

const SLIDES = 116;
const VIEWERS = 29;
const LARGEST_BLOCK = 7_000_000;
const BLOCK_RATIO = 0.74;
const FIGURES = 35;
const FIGURE = { width: 640, height: 460 };
const TRAJECTORIES = { path: 'src/backdrops/large.js', count: 400, points: 1950 };

const LINK = { rtt: 170, streamMbit: 50, mbit: 100 };

export const CONDITIONS = {
  laptop: { cpu: 1, width: 1440, height: 900, mobile: false, scale: 1, loads: ['dashboard', 'editor', 'present'] },
  phone: { cpu: 4, width: 390, height: 844, mobile: true, scale: 3, loads: ['show'] },
};

export const VISITS = ['first', 'later'];
export const LIMITS = { first: 2000, later: 1000 };
const LOADS = { dashboard: 'Dashboard', editor: 'Editor', present: 'Present', show: 'Show link' };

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
  const link = { rtt: 0, bytesPerMs: Infinity, streamBytesPerMs: Infinity, free: 0, requests: 0, bytes: 0 };
  const pass = (stream, bytes) => {
    const now = performance.now();
    link.free = Math.max(link.free, now) + bytes / link.bytesPerMs;
    stream.free = Math.max(stream.free, now) + bytes / link.streamBytesPerMs;
    const wait = Math.max(link.free, stream.free) - now;
    return wait >= 1 ? sleep(wait) : null;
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
      const stream = { free: 0 };
      for await (const chunk of answer) {
        for (let at = 0; at < chunk.length; at += SLICE) {
          const part = chunk.subarray(at, at + SLICE);
          link.bytes += part.length;
          await pass(stream, part.length);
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
  const proxy = await startProxy(() => ['127.0.0.1', front.address().port]);
  return {
    proxy: proxy.url,
    emulate({ rtt, streamMbit, mbit }) {
      link.rtt = rtt;
      link.bytesPerMs = (mbit * 1e6) / 8 / 1000;
      link.streamBytesPerMs = (streamMbit * 1e6) / 8 / 1000;
    },
    count() {
      const { requests, bytes } = link;
      link.requests = link.bytes = 0;
      return { requests, bytes };
    },
    async close() {
      await proxy.close();
      front.close();
    },
  };
}

const named = (authority) => [authority.slice(0, authority.lastIndexOf(':')), Number(authority.slice(authority.lastIndexOf(':') + 1))];

async function startProxy(target) {
  const sockets = new Set();
  let bytes = 0;
  const proxy = createServer((_, res) => res.writeHead(502).end());
  proxy.on('connect', (req, socket, head) => {
    const [host, port] = target(req.url);
    const up = connect(port, host, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on('data', (chunk) => (bytes += chunk.length));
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
    url: `http://127.0.0.1:${proxy.address().port}`,
    count() {
      const passed = bytes;
      bytes = 0;
      return { requests: null, bytes: passed };
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      proxy.close();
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
    stderr: () => stderr,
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
      done({ status: res.statusCode, data, text, setCookie: res.headers['set-cookie'] ?? [] });
    });
    req.on('error', fail);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

const LOGIN = { login: 'claudio', name: 'Claudio', isOrgMember: true };

function noise(seed, length) {
  const key = createHash('sha256').update(seed).digest();
  return createCipheriv('aes-256-ctr', key, Buffer.alloc(16)).update(Buffer.alloc(length));
}

function pngOf(seed) {
  const { width, height } = FIGURE;
  const row = width * 3;
  const pixels = noise(seed, (row + 1) * height);
  for (let y = 0; y < height; y++) pixels[y * (row + 1)] = 0;
  const chunk = (type, data) => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)), data.length + 8);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(pixels, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}

export function largeDeck(demo) {
  const viewer = /<tycho-viewer[\s\S]*?<\/tycho-viewer>/.exec(demo)?.[0];
  const end = demo.lastIndexOf('</section>') + '</section>'.length;
  if (!viewer || end < 20) throw new Error('the demo deck has no viewer or no slide');
  const [, container] = /data-tycho="data"[^>]*>([^<]*)</.exec(viewer);
  const large = (n) => {
    const own = Buffer.from(container, 'base64');
    const padding = Math.max(0, Math.round((LARGEST_BLOCK * BLOCK_RATIO ** n * 3) / 4) - own.length);
    return viewer.replace(container, () => Buffer.concat([own, noise(`block ${n}`, padding)]).toString('base64'));
  };
  const own = demo.match(/<\/section>/g).length;
  const ownViewers = demo.match(/<tycho-viewer/g).length;
  const added = [];
  for (let n = 0; n < SLIDES - own; n++) {
    const [turn, at] = [n % 3, Math.floor(n / 3)];
    const figure = n === SLIDES - own - 1
      ? `<div class="backdrop" data-trajectories="${TRAJECTORIES.path}"></div>`
      : turn === 0 && at < VIEWERS - ownViewers
      ? large(at)
      : turn === 1 && at < FIGURES
        ? `<figure class="figure-box"><img class="for-dark" src="figures/large-${at}-dark.png" alt="Figure ${at}, for dark mode"><img class="for-light" src="figures/large-${at}-light.png" alt="Figure ${at}, for light mode"></figure>`
        : `<ul><li class="fragment" data-fragment-index="1">A trajectory of period \\(T = ${n}\\).</li></ul>`;
    added.push(`\n\n<section>\n  <h2>Slide ${own + n + 1}</h2>\n  <p>One paragraph of the slide.</p>\n  ${figure}\n  <aside class="notes">The notes of the slide.</aside>\n</section>`);
  }
  return demo.slice(0, end) + added.join('') + demo.slice(end);
}

function largeTrajectories() {
  const { count, points } = TRAJECTORIES;
  const values = noise('trajectories', count * points * 8);
  const at = (n) => (values.readUInt32LE(n * 4) / 2 ** 31 - 1).toFixed(9);
  const families = Array.from({ length: count }, (_, k) => `{"points":[${Array.from({ length: points }, (__, i) => `[${at(2 * (k * points + i))},${at(2 * (k * points + i) + 1)}]`).join(',')}]}`);
  return `Beeson.trajectories({"families":[${families.join(',')}]});\n`;
}

function enlarge(dir) {
  const index = join(dir, 'index.html');
  writeFileSync(index, largeDeck(readFileSync(index, 'utf8')));
  mkdirSync(join(dir, 'figures'), { recursive: true });
  mkdirSync(dirname(join(dir, TRAJECTORIES.path)), { recursive: true });
  writeFileSync(join(dir, TRAJECTORIES.path), largeTrajectories());
  for (let n = 0; n < FIGURES; n++) for (const mode of ['dark', 'light']) writeFileSync(join(dir, 'figures', `large-${n}-${mode}.png`), pngOf(`figure ${n} ${mode}`));
}

function folderOf(dataDir, id) {
  const found = readdirSync(join(dataDir, 'projects')).filter((name) => name.includes(id) && existsSync(join(dataDir, 'projects', name, 'index.html')));
  if (found.length !== 1) throw new Error(`the folder of the project ${id} was not found`);
  return join(dataDir, 'projects', found[0]);
}

async function coversOf(settings, server, cookie, ids, log) {
  const began = Date.now();
  const waiting = new Map(
    ids.flatMap((id, i) => {
      const count = readFileSync(join(folderOf(settings.dataDir, id), 'index.html'), 'utf8').match(/<\/section>/g).length;
      return ['light', 'dark'].map((mode) => [`/api/projects/${encodeURIComponent(id)}/thumb?mode=${mode}&at=0`, `Talk ${i + 1} (${count} slides, ${mode})`]);
    }),
  );
  while (waiting.size) {
    for (const [address, name] of waiting) {
      const { status, text } = await call(settings.appPort, address, { cookie });
      if (status !== 200 && status !== 204) throw new Error(`the cover of ${name} was answered with ${status}: ${text.slice(0, 500)}\n${server.stderr()}`);
      if (status === 204) continue;
      waiting.delete(address);
      log(`the cover of ${name} was there after ${seconds(Date.now() - began)} s`);
    }
    if (waiting.size && Date.now() - began > LIMIT) throw new Error(`no cover of ${[...waiting.values()].join(', ')} within ${LIMIT} ms\n${server.stderr()}`);
    if (waiting.size) await sleep(200);
  }
}

async function prepare(settings, log) {
  const { appPort, dataDir } = settings;
  let server = await startServer(settings);
  try {
    const signedIn = await call(appPort, '/api/auth/dev-login', { method: 'POST', body: LOGIN });
    const cookie = signedIn.setCookie.map((c) => c.split(';')[0]).find((c) => /slides_session=/.test(c));
    if (!cookie) throw new Error(`the sign-in was answered with ${signedIn.status}`);
    const ids = [];
    for (let n = 1; n <= TALKS; n++) {
      const made = await call(appPort, '/api/projects', { method: 'POST', cookie, body: { title: `Talk ${n}`, kind: 'talk', template: 'demo' } });
      if (!made.data?.project?.id) throw new Error(`Talk ${n} was not made: ${made.status}`);
      ids.push(made.data.project.id);
    }
    await server.stop();
    enlarge(folderOf(dataDir, ids[0]));
    server = await startServer(settings);
    const shown = await call(appPort, `/api/projects/${encodeURIComponent(ids[0])}/show-link`, { method: 'POST', cookie, body: { enabled: true } });
    if (!shown.data?.url) throw new Error(`the show link was not made: ${shown.status}`);
    await coversOf(settings, server, cookie, ids, log);
    return { session: cookie.slice(cookie.indexOf('=') + 1), show: shown.data.url };
  } finally {
    await server.stop();
  }
}

const tileOf = (talk) => `[...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(`Open ${talk}`)})`;

const SLIDE_SHOWN = `async () => {
  const tick = () => new Promise((done) => setTimeout(done, 5));
  while (!window.Reveal?.isReady?.() || document.body.hasAttribute('data-unfinished')) await tick();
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

const DASHBOARD_SHOWN = `async () => {
  const tick = () => new Promise((done) => setTimeout(done, 5));
  for (;;) {
    const tiles = [...document.querySelectorAll('button[aria-label^="Open "]')];
    const images = tiles.flatMap((tile) => [...tile.querySelectorAll('img')]);
    if (tiles.length && images.length && images.every((image) => image.complete && image.naturalWidth)) return;
    await tick();
  }
}`;

const fromStart = (shown) => `if (window === top && location.protocol === 'https:') window.__tychoLoadTime = (${shown})().then(() => performance.now());`;
const SINCE_START = `window.__tychoLoadTime ? Promise.race([window.__tychoLoadTime, new Promise((done) => setTimeout(done, 250))]) : null`;

async function openPage(browser, condition, shown) {
  const page = await browser.newPage({ width: condition.width, height: condition.height, mobile: condition.mobile, scale: condition.scale });
  if (condition.cpu > 1) await page.send('Emulation.setCPUThrottlingRate', { rate: condition.cpu });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: fromStart(shown) });
  return page;
}

async function loadOf(page, url, count, what) {
  count();
  await page.goto(url);
  const end = Date.now() + LIMIT;
  for (;;) {
    const ms = await page.evaluate(SINCE_START);
    if (ms) return { ms, ...count() };
    if (Date.now() > end) throw new Error(`${what} was not reached within ${LIMIT} ms\n${page.errors.join('\n')}`);
  }
}

async function visitTalk(browser, { origin, talk, condition, count }) {
  const page = await openPage(browser, condition, DASHBOARD_SHOWN);
  const tile = tileOf(talk);
  try {
    const dashboard = await loadOf(page, `${origin}/`, count, 'the dashboard with its thumbnails');
    await page.waitFor(`!!${tile}`, LIMIT);
    await sleep(DWELL);
    count();
    const clicked = await page.evaluate(`(() => { const tile = ${tile}; const at = Date.now(); tile.click(); return at; })()`);
    const editor = await settled(page, ['iframe'], EDITOR_USABLE, 'a usable editor');
    const opened = { ms: editor.at - clicked, ...count() };
    await sleep(DWELL);
    count();
    const asked = await inDocument(page, editor.doc, PRESENT);
    const slide = await settled(page, ['iframe', '.beeson-edit-show iframe'], FIRST_SLIDE, 'the first slide of Present');
    return { dashboard, editor: opened, present: { ms: slide.at - asked, ...count() }, errors: [...page.errors] };
  } finally {
    await page.close().catch(() => {});
  }
}

async function visitShow(browser, { show, condition, count }) {
  const page = await openPage(browser, condition, SLIDE_SHOWN);
  try {
    return { show: await loadOf(page, show, count, 'the first slide of the show link'), errors: [...page.errors] };
  } finally {
    await page.close().catch(() => {});
  }
}

async function signIn(browser, origin, session) {
  const page = await browser.newPage({ width: 320, height: 240 });
  const { success } = await page.send('Network.setCookie', { name: '__Host-slides_session', value: session, url: `${origin}/`, path: '/', secure: true, httpOnly: true, sameSite: 'Lax' });
  if (!success) throw new Error('the cookie of the sign-in was not set in the browser');
  await page.close();
}

async function run({ origin, session, talk, show, name, label, proxy, trust, count, ready = () => {} }, results, log) {
  const condition = CONDITIONS[name];
  const browser = await launch({ offline: false, proxy, trust });
  try {
    if (name === 'laptop') await signIn(browser, origin, session);
    ready();
    for (const which of VISITS) {
      const result = name === 'laptop' ? await visitTalk(browser, { origin, talk, condition, count }) : await visitShow(browser, { show, condition, count });
      results[name][which].push(result);
      log(`${name}, ${label}, ${which} visit: ${condition.loads.map((load) => `${LOADS[load]} ${seconds(result[load].ms)} s, ${megabytes(result[load].bytes)} MB`).join(', ')}`);
      for (const error of result.errors) log(`  error of the page: ${error}`);
    }
  } finally {
    await browser.close();
  }
}

const empty = (conditions) => Object.fromEntries(conditions.map((name) => [name, { first: [], later: [] }]));

async function showLinkOf(origin, session, talk) {
  const headers = { authorization: `Bearer ${session}` };
  const answer = await fetch(`${origin}/api/projects`, { headers });
  if (!answer.ok) throw new Error(`the list of the talks was answered with ${answer.status}`);
  const { projects, launches } = await answer.json();
  const found = projects.filter((project) => project.title === talk);
  if (found.length !== 1) throw new Error(`${found.length} talks have the title given with --talk`);
  return launches[found[0].id]?.showLinkUrl ?? null;
}

export async function measureLive({ url, session, talk, runs, conditions, log = () => {} }) {
  const origin = new URL(url).origin;
  const show = conditions.includes('phone') ? await showLinkOf(origin, session, talk) : null;
  if (conditions.includes('phone') && !show) log('the show link is not timed, since the talk has none that this account can read');
  const timed = conditions.filter((name) => name !== 'phone' || show);
  const proxy = await startProxy(named);
  const results = empty(timed);
  try {
    for (let n = 1; n <= runs; n++) {
      for (const name of timed) await run({ origin, session, talk, show, name, label: `run ${n} of ${runs}`, proxy: proxy.url, count: proxy.count }, results, log);
    }
  } finally {
    await proxy.close();
  }
  return results;
}

export async function measure({ repo, runs, conditions, log = () => {} }) {
  const dir = mkdtempSync(join(tmpdir(), 'tycho-talk-load-time-'));
  const [appPort, deckPort] = [await freePort(), await freePort()];
  const { key, cert, trust } = certificate(dir);
  const front = await startFront({ key, cert, appPort, deckPort });
  const settings = { repo, dataDir: join(dir, 'data'), appPort, deckPort };
  const variants = (process.env.VARIANTS ?? 'off,plain,low,both').split(',');
  const all = Object.fromEntries(variants.map((variant) => [variant, empty(conditions)]));
  try {
    const { session, show } = await prepare(settings, log);
    const [pictures, covers] = [join(settings.dataDir, 'thumbs'), join(dir, 'covers')];
    cpSync(pictures, covers, { recursive: true });
    for (let n = 1; n <= runs; n++) for (const variant of n % 2 ? variants : variants.toReversed()) {
      const results = all[variant];
      process.env.PICTURES = variant;
      rmSync(pictures, { recursive: true });
      cpSync(covers, pictures, { recursive: true });
      for (const name of conditions) {
        const server = await startServer(settings);
        try {
          front.emulate({ rtt: 0, streamMbit: Infinity, mbit: Infinity });
          await run({ origin: APP, session, talk: OPENED, show, name, label: `${variant}, run ${n} of ${runs}`, proxy: front.proxy, trust, count: front.count, ready: () => front.emulate(LINK) }, results, log);
        } finally {
          await server.stop();
        }
      }
      log(`${variant}: ${readdirSync(pictures).length - readdirSync(covers).length} pictures were rendered`);
    }
  } finally {
    await front.close();
    rmSync(dir, { recursive: true, force: true });
  }
  for (const [variant, results] of Object.entries(all)) process.stdout.write(`\n${variant}\n${table(results)}\n`);
  return all[variants.at(-1)];
}

const seconds = (ms) => (ms / 1000).toFixed(3);
const megabytes = (bytes) => (bytes / 1e6).toFixed(2);

export function rows(results) {
  const out = [];
  for (const [name, visits] of Object.entries(results)) {
    for (const load of CONDITIONS[name].loads) {
      for (const which of VISITS) {
        const list = visits[which].map((result) => result[load]);
        const times = list.map((r) => r.ms);
        const range = `${seconds(median(times))} (${seconds(Math.min(...times))} to ${seconds(Math.max(...times))})`;
        out.push([LOADS[load], which, name, range, seconds(LIMITS[which]), list[0].requests === null ? '-' : String(median(list.map((r) => r.requests))), megabytes(median(list.map((r) => r.bytes)))]);
      }
    }
  }
  return out;
}

const HEAD = ['Load', 'Visit', 'Condition', 'Time [s]', 'Limit [s]', 'Requests', 'Transferred [MB]'];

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
      runs: { type: 'string', default: '5' },
      only: { type: 'string' },
      json: { type: 'string' },
      url: { type: 'string' },
      'token-file': { type: 'string' },
      'token-stdin': { type: 'boolean', default: false },
      talk: { type: 'string' },
    },
  });
  const conditions = values.only ? [values.only] : Object.keys(CONDITIONS);
  for (const name of conditions) if (!Object.hasOwn(CONDITIONS, name)) throw new Error(`--only is one of ${Object.keys(CONDITIONS).join(', ')}`);
  const runs = Math.max(1, Math.floor(Number(values.runs)) || 1);
  const log = (text) => process.stderr.write(`${text}\n`);
  const tokenFrom = values['token-stdin'] ? 0 : values['token-file'];
  if (values.url && (tokenFrom === undefined || !values.talk)) throw new Error('--url needs a CLI token of the app, on stdin with --token-stdin or in the file given by --token-file, and --talk, the title of the talk to open');
  const results = values.url
    ? await measureLive({ url: values.url, session: readFileSync(tokenFrom, 'utf8').trim(), talk: values.talk, runs, conditions, log })
    : await measure({ repo: resolve(values.repo), runs, conditions, log });
  const title = `Load time of tycho.talk, the median of ${runs} ${runs === 1 ? 'run' : 'runs'} with the least and the greatest in parentheses`;
  process.stdout.write(`${title}\n${table(results)}\n`);
  if (values.json) writeFileSync(values.json, `${JSON.stringify(results, null, 2)}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown(results, title));
}
