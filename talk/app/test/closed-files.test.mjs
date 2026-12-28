import assert from 'node:assert/strict';
import { subscribe } from 'node:diagnostics_channel';
import { once } from 'node:events';
import fs, { fstatSync, globSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { request } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../server/config.ts';
import { startAppServer } from '../server/http.ts';
import { stage, stageProxy } from '../server/stage.ts';
import { CHECK_MS } from '../server/verify.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LARGE = Buffer.alloc(12 * 1024 * 1024, 'abc');

subscribe('http.server.request.start', ({ request, response, socket }) => {
  if (request.headers['x-ends'] !== 'before its answer') return;
  response.destroy();
  socket.destroy();
});

function openCount(path) {
  const { dev, ino } = statSync(path);
  return readdirSync('/dev/fd').filter((fd) => {
    try {
      const open = fstatSync(Number(fd));
      return open.dev === dev && open.ino === ino;
    } catch {
      return false;
    }
  }).length;
}

async function openCountAfter(file, expected) {
  for (let wait = 0; openCount(file) !== expected && wait < 200; wait++) await new Promise((done) => setTimeout(done, 25));
  return openCount(file);
}

function ask({ host, port, path, headers }) {
  const lines = Object.entries({ Host: `${host}:${port}`, ...headers }).map(([name, value]) => `${name}: ${value}\r\n`);
  const socket = connect(port, host, () => socket.write(`GET ${path} HTTP/1.1\r\n${lines.join('')}\r\n`));
  return socket.on('error', () => {});
}

function drop(address, ends) {
  return new Promise((done) => {
    const socket = ask({ ...address, headers: { ...address.headers, 'x-ends': ends } }).on('close', done);
    if (ends === 'after its first bytes') socket.once('data', () => socket.destroy());
  });
}

const whole = ({ host, port, path, headers }) =>
  new Promise((done, fail) =>
    request({ host, port, path, headers, agent: false }, async (response) => {
      const parts = [];
      for await (const part of response) parts.push(part);
      done({ status: response.statusCode, length: response.headers['content-length'], body: Buffer.concat(parts) });
    })
      .on('error', fail)
      .end(),
  );

function spyOn(t, module, name) {
  const spy = t.mock.method(module, name);
  syncBuiltinESMExports();
  t.after(() => {
    spy.mock.restore();
    syncBuiltinESMExports();
  });
  return spy;
}

async function app(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'slides-closed-files-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  for (const dir of ['web/assets', 'deck/media', 'data']) mkdirSync(join(base, dir), { recursive: true });
  for (const file of ['web/assets/large.bin', 'deck/media/large.mp4']) writeFileSync(join(base, file), LARGE);
  const config = loadConfig({}, { host: '127.0.0.1', port: 0, dataDir: join(base, 'data'), webDistDir: join(base, 'web'), repoRoot: REPO_ROOT, devAuth: true, secureCookies: false, adminLogins: ['alice'] });
  const server = await startAppServer(config, { log: () => {} });
  t.after(() => server.close());

  const { hostname: host, port, origin } = new URL(server.url);
  let cookie = '';
  const send = async (path, method, body, type = 'application/json') => {
    const response = await fetch(`${origin}${path}`, { method, headers: { Origin: origin, 'X-Slides-App': '1', 'Content-Type': type, ...(cookie && { Cookie: cookie }) }, body });
    if (!response.ok) assert.fail(`${path}: ${response.status} ${await response.text()}`);
    return response;
  };
  const signed = await send('/api/auth/dev-login', 'POST', JSON.stringify({ login: 'alice', name: 'Alice' }));
  cookie = signed.headers.get('set-cookie').split(';')[0];
  const { project } = await (await send('/api/projects', 'POST', JSON.stringify({ title: 'Files', template: 'blank' }))).json();
  const api = `/api/projects/${project.id}`;
  await send(`${api}/files/videos/large.mp4`, 'PUT', LARGE, 'video/mp4');
  const { job } = await (await send(`${api}/exports`, 'POST', JSON.stringify({ format: 'zip', mode: 'dark' }))).json();
  for (let made; made?.status !== 'done'; ) {
    assert.notEqual(made?.status, 'failed', made?.message);
    await new Promise((done) => setTimeout(done, 50));
    made = (await (await send(`${api}/exports`, 'GET')).json()).jobs.find(({ id }) => id === job.id);
  }

  const proxy = new URL(await stageProxy());
  const deck = stage(join(base, 'deck'), '<!doctype html>', null, {});
  t.after(() => deck.cleanup());
  let key;
  await deck.open({ send: async (_method, params) => (key = params.headers) });

  const signedIn = { host, port, headers: { Cookie: cookie } };
  const one = (pattern) => {
    const found = globSync(pattern, { cwd: join(base, 'data') });
    assert.equal(found.length, 1, `${pattern}: ${found}`);
    return join(base, 'data', found[0]);
  };
  const downloads = {
    'a file of the web app': [join(base, 'web/assets/large.bin'), { host, port, path: '/assets/large.bin' }],
    'a file of a talk': [one('**/videos/large.mp4'), { ...signedIn, path: `${api}/files/videos/large.mp4?raw=1` }],
    'an export': [one('exports/**/*.zip'), { ...signedIn, path: `${api}/exports/${job.id}/download` }],
    'a file of a staged deck': [join(base, 'deck/media/large.mp4'), { host: proxy.hostname, port: proxy.port, headers: key, path: new URL('media/large.mp4', deck.url).href }],
  };
  return { server, send, api, downloads };
}

test('a file is closed when its download is complete or ends early, and is not opened for a connection that is closed', { timeout: 120_000 }, async (t) => {
  const { downloads } = await app(t);
  const opened = spyOn(t, fs, 'createReadStream');
  const handles = spyOn(t, fsp, 'open');
  for (const [name, [file, address]] of Object.entries(downloads)) {
    const complete = async () => {
      const { status, length, body } = await whole(address);
      assert.deepEqual([status, Number(length), body.length], [200, statSync(file).size, statSync(file).size], name);
    };
    const streams = () => opened.mock.calls.filter(({ arguments: [path] }) => path === file).length;
    opened.mock.resetCalls();
    await complete();
    const perDownload = streams();
    for (const ends of ['after its first bytes', 'before its answer']) {
      opened.mock.resetCalls();
      for (let n = 0; n < 5; n++) await Promise.all(Array.from({ length: 6 }, () => drop(address, ends)));
      await complete();
      if (ends === 'before its answer') assert.equal(streams(), perDownload, `${name} is opened for a connection that is closed`);
      assert.equal(await openCountAfter(file, 0), 0, `${name} stays open when its download ends ${ends}`);
    }
  }
  assert.ok(handles.mock.callCount(), 'the handles are referenced here, since a handle without a reference is closed by the garbage collection');
});

test('a connection on which nothing is read or sent is closed with its file, and a request that is silent for a shorter time is answered', { timeout: 60_000 }, async (t) => {
  const { server, send, api, downloads } = await app(t);
  assert.ok(server.server.timeout >= 2 * CHECK_MS, 'a check that waits until another check is complete is not cut');
  server.server.timeout = 1500;
  server.verifier.check = () => new Promise((done) => setTimeout(done, 500, { slidesChecked: [1] }));
  assert.deepEqual(await (await send(`${api}/check`, 'POST', '{}')).json(), { slidesChecked: [1] });
  const [file, address] = downloads['a file of the web app'];
  const reader = ask(address).pause();
  assert.equal(await openCountAfter(file, 1), 1);
  assert.equal(await openCountAfter(file, 0), 0);
  await Promise.all([once(reader, 'close'), reader.resume()]);
});
