import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, get } from 'node:http';
import { connect } from 'node:net';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { startRelay } from '../scripts/relay.mjs';
import { RelayLink } from '../src/edit/relay.ts';
import { DECK, guestKey, raw, startEdit, stopEdit, talkFolder, until } from './helpers/session.mjs';

const SECRET = 'the secret of the group for this test';

test('a guest edits a deck through the relay', { timeout: 120_000 }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET, idleMs: 5000, pullMs: 1000, guestMs: 5000, bodyBytes: 1024 * 1024 });
  t.after(() => relay.close());
  assert.equal(await (await fetch(`${relay.url}/`)).text(), 'relay');

  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { args: ['--relay', relay.url], env: { TYCHO_TALK_RELAY_SECRET: SECRET, XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const key = await guestKey(edit);
  const guest = (path, init) => fetch(`${relay.url}/${key}/${path}`, init);

  await t.test('the guest loads index.html, says hello, and sends an operation', async () => {
    const navigate = { 'sec-fetch-mode': 'navigate' };
    const page = await raw(relay.port, 'GET', `/${key}/index.html?edit&session`, { headers: navigate });
    assert.equal(page.status, 302);
    const location = page.headers.location;
    assert.match(location, /^index\.html\?edit&session&v=/);
    const loaded = await raw(relay.port, 'GET', `/${key}/${location}`, { headers: navigate });
    assert.equal(loaded.status, 200);
    assert.equal(loaded.text, DECK);
    const json = { 'content-type': 'application/json' };
    const hello = await (await guest('.session/hello', { method: 'POST', headers: json, body: JSON.stringify({ name: 'Guest' }) })).json();
    assert.equal(hello.host, false);
    const at = DECK.indexOf('First slide');
    const op = { token: hello.token, seq: 1, base: hello.v, patches: [{ start: at, end: at + 5, text: 'Opening' }] };
    const answer = await (await guest('.session/op', { method: 'POST', headers: json, body: JSON.stringify(op) })).json();
    assert.equal(answer.ok, true);
    await until(() => readFileSync(join(talk, 'index.html'), 'utf8').includes('Opening slide'), 'the operation of the guest to be written');
    assert.equal((await guest('.session/share')).status, 403);
  });

  await t.test('a wrong secret, an unknown key, and a body over the limit are refused', async () => {
    const wrong = await fetch(`${relay.url}/host/${'k'.repeat(22)}`, { method: 'POST', headers: { authorization: 'Bearer not the secret of the group' } });
    assert.equal(wrong.status, 401);
    const pull = await fetch(`${relay.url}/host/${key}/pull`, { method: 'POST', headers: { authorization: `Bearer ${SECRET}`, 'x-relay-token': 'a guess' } });
    assert.equal(pull.status, 401);
    assert.equal((await fetch(`${relay.url}/${'u'.repeat(22)}/index.html`)).status, 502);
    assert.equal((await fetch(`${relay.url}/short/index.html`)).status, 404);
    const big = await guest('media/big.png', { method: 'PUT', body: Buffer.alloc(1024 * 1024 + 1) });
    assert.equal(big.status, 413);
  });

  await t.test('a session without pulls is dropped', async () => {
    const key = 'd'.repeat(22);
    const registered = await fetch(`${relay.url}/host/${key}`, { method: 'POST', headers: { authorization: `Bearer ${SECRET}` } });
    assert.equal(registered.status, 200);
    assert.equal(typeof (await registered.json()).token, 'string');
    const count = relay.sessions();
    await until(() => relay.sessions() === count - 1, 'the session without pulls to be dropped');
    assert.equal((await fetch(`${relay.url}/${key}/index.html`)).status, 502);
    assert.equal((await guest('index.html')).status, 200);
  });
});

test('a guest loads and edits a deck of 24 MB through the relay', { timeout: 180_000 }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET, idleMs: 5000, pullMs: 1000 });
  t.after(() => relay.close());
  const MB = 1024 * 1024;
  const deck = DECK.replace('</body>', `<script type="application/json">"${'A'.repeat(24 * MB)}"</script>\n</body>`);
  const { root, talk, config } = talkFolder(t, deck);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { args: ['--relay', relay.url], env: { TYCHO_TALK_RELAY_SECRET: SECRET, XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const key = await guestKey(edit);
  const guest = (path, init) => fetch(`${relay.url}/${key}/${path}`, init);

  const navigate = { 'sec-fetch-mode': 'navigate' };
  const page = await raw(relay.port, 'GET', `/${key}/index.html?edit&session`, { headers: navigate });
  assert.equal(page.status, 302);
  const loaded = await raw(relay.port, 'GET', `/${key}/${page.headers.location}`, { headers: navigate });
  assert.equal(loaded.status, 200, loaded.text.slice(0, 80));
  assert.ok(loaded.text === deck, `the guest reads ${loaded.text.length} characters of ${deck.length}`);

  const json = { 'content-type': 'application/json' };
  const hello = await (await guest('.session/hello', { method: 'POST', headers: json, body: JSON.stringify({ name: 'Guest' }) })).json();
  const at = deck.indexOf('First slide');
  const op = { token: hello.token, seq: 1, base: hello.v, patches: [{ start: at, end: at + 5, text: 'Opening' }] };
  assert.equal((await (await guest('.session/op', { method: 'POST', headers: json, body: JSON.stringify(op) })).json()).ok, true);
  await until(() => readFileSync(join(talk, 'index.html'), 'utf8').includes('Opening slide'), 'the operation of the guest to be written');
  assert.equal(relay.held(), 0, 'the relay holds no body once the guest has read the deck');

  const big = await guest('media/big.png', { method: 'PUT', body: Buffer.alloc(16 * MB + 1) });
  assert.equal(big.status, 413);
});

test('the relay refuses to start without a secret of 16 or more characters', () => {
  const env = { ...process.env, TYCHO_TALK_RELAY_SECRET: 'short' };
  const run = spawnSync(process.execPath, [resolve('scripts/relay.mjs'), '--port', '0'], { env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /TYCHO_TALK_RELAY_SECRET/);
});

test('a second registration of the key of a live session is refused', { timeout: 120_000 }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET, guestMs: 5000 });
  t.after(() => relay.close());
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { TYCHO_TALK_RELAY_SECRET: SECRET, XDG_CONFIG_HOME: config, APPDATA: config };
  const first = await startEdit(talk, { args: ['--relay', relay.url], env });
  t.after(() => stopEdit(first));
  const key = await guestKey(first);
  const guest = () => fetch(`${relay.url}/${key}/index.html`);

  const taken = await fetch(`${relay.url}/host/${key}`, { method: 'POST', headers: { authorization: `Bearer ${SECRET}` } });
  assert.equal(taken.status, 409);

  const copy = join(root, 'copy');
  cpSync(talk, copy, { recursive: true });
  writeFileSync(join(copy, 'index.html'), DECK.replace('One', 'Copy'));
  const second = await startEdit(copy, { args: ['--relay', relay.url], env });
  t.after(() => stopEdit(second));
  assert.equal(second.key, first.key);
  await until(() => second.stderr.includes('already shared from another edit command'), 'the second edit command to be refused');
  for (let i = 0; i < 6; i++) assert.equal(await (await guest()).text(), DECK);
});

const rawHeaders = (url) =>
  new Promise((done, fail) => {
    get(url, (res) => {
      res.resume();
      const pairs = [];
      for (let i = 0; i < res.rawHeaders.length; i += 2) pairs.push([res.rawHeaders[i].toLowerCase(), res.rawHeaders[i + 1]]);
      done(pairs);
    }).on('error', fail);
  });

test('the relay does not forward Service-Worker-Allowed or Set-Cookie', { timeout: 60_000 }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET });
  t.after(() => relay.close());
  const key = 'h'.repeat(22);
  const auth = { authorization: `Bearer ${SECRET}` };
  const { token } = await (await fetch(`${relay.url}/host/${key}`, { method: 'POST', headers: auth })).json();
  const host = { ...auth, 'x-relay-token': token };
  const pulled = fetch(`${relay.url}/host/${key}/pull`, { method: 'POST', headers: host }).then((r) => r.json());
  const answered = rawHeaders(`${relay.url}/${key}/index.html`);
  const [item] = await pulled;
  const forwarded = { 'content-type': 'text/html', 'service-worker-allowed': '/', 'set-cookie': 'a=1', 'clear-site-data': '"storage"', 'x-session-version': 'e.1' };
  const push = await fetch(`${relay.url}/host/${key}/push/${item.id}`, { method: 'POST', headers: { ...host, 'x-relay-status': '200', 'x-relay-headers': JSON.stringify(forwarded) }, body: 'deck' });
  assert.equal(push.status, 204);
  const names = (await answered).map(([k]) => k);
  assert.ok(names.includes('x-session-version'));
  for (const name of ['service-worker-allowed', 'set-cookie', 'clear-site-data']) assert.ok(!names.includes(name), name);
});

test('the relay keeps the bodies of slow uploads and slow readers within its memory cap', { timeout: 60_000 }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET, memoryBytes: 24 * 1024 * 1024, bodyBytes: 16 * 1024 * 1024, sessionShare: 1 });
  t.after(() => relay.close());
  const key = 'm'.repeat(22);
  const auth = { authorization: `Bearer ${SECRET}` };
  const { token } = await (await fetch(`${relay.url}/host/${key}`, { method: 'POST', headers: auth })).json();
  const host = { ...auth, 'x-relay-token': token };
  const sockets = [];
  t.after(() => sockets.forEach((s) => s.destroy()));
  const open = (head, ...chunks) => {
    const socket = connect(relay.port, '127.0.0.1');
    sockets.push(socket);
    socket.got = '';
    socket.on('data', (d) => (socket.got += d.toString('latin1')));
    socket.on('error', () => {});
    socket.write(head);
    for (const c of chunks) socket.write(c);
    return socket;
  };
  const chunk = (n) => `${n.toString(16)}\r\n${'x'.repeat(n)}\r\n`;
  const MB = 1024 * 1024;

  await t.test('a chunked upload counts against the cap while it is read', async () => {
    const head = `PUT /${key}/media/a.png HTTP/1.1\r\nHost: relay\r\nTransfer-Encoding: chunked\r\n\r\n`;
    const first = open(head, chunk(13 * MB));
    await until(() => relay.held() >= 13 * MB, 'the relay to count the body that it reads');
    const second = open(head, chunk(13 * MB), '0\r\n\r\n');
    await until(() => second.got.startsWith('HTTP/1.1 503'), 'the second upload to be refused');
    assert.equal(relay.held(), 13 * MB, 'the relay holds the first upload alone');
    first.destroy();
    await until(() => relay.held() === 0, 'the place of the closed upload to be given back');
  });

  await t.test('an answer is counted until the guest has read it, also on Windows, where a write of any size is copied into the kernel at once', async () => {
    const guest = open(`GET /${key}/big.mp4 HTTP/1.1\r\nHost: relay\r\n\r\n`);
    guest.pause();
    const [item] = await (await fetch(`${relay.url}/host/${key}/pull`, { method: 'POST', headers: host })).json();
    const push = await fetch(`${relay.url}/host/${key}/push/${item.id}`, { method: 'POST', headers: { ...host, 'x-relay-status': '200', 'x-relay-headers': '{}' }, body: Buffer.alloc(15 * MB) });
    assert.equal(push.status, 204);
    assert.ok(relay.held() >= 15 * MB, `the relay holds ${relay.held()} bytes for a guest that does not read`);
    const other = await fetch(`${relay.url}/${key}/media/b.png`, { method: 'PUT', body: Buffer.alloc(10 * MB) });
    assert.equal(other.status, 503);
    guest.destroy();
    await until(() => relay.held() === 0, 'the answer to be given back at the close');
  });
});

const MB = 1024 * 1024;

async function fakeHost(relay, key) {
  const auth = { authorization: `Bearer ${SECRET}` };
  const { token, label } = await (await fetch(`${relay.url}/host/${key}`, { method: 'POST', headers: auth })).json();
  const headers = { ...auth, 'x-relay-token': token };
  const queue = [];
  return {
    token,
    label,
    async next(n = 1) {
      while (queue.length < n) queue.push(...(await (await fetch(`${relay.url}/host/${key}/pull`, { method: 'POST', headers })).json()));
      return queue.splice(0, n);
    },
    push: async (id, body, status = 200, answered = {}) =>
      (await fetch(`${relay.url}/host/${key}/push/${id}`, { method: 'POST', headers: { ...headers, 'x-relay-status': String(status), 'x-relay-headers': JSON.stringify(answered) }, body })).status,
    partial(id, length, sent) {
      const socket = connect(relay.port, '127.0.0.1');
      socket.got = '';
      socket.on('data', (d) => (socket.got += d.toString('latin1')));
      socket.on('error', () => {});
      socket.write(`POST /host/${key}/push/${id} HTTP/1.1\r\nHost: relay\r\nAuthorization: Bearer ${SECRET}\r\nx-relay-token: ${token}\r\nx-relay-status: 200\r\nx-relay-headers: {}\r\nContent-Length: ${length}\r\n\r\n`);
      socket.write(Buffer.alloc(sent));
      socket.rest = () => socket.write(Buffer.alloc(length - sent));
      return socket;
    },
  };
}

function rawGuest(t, relay, head, ...chunks) {
  const socket = connect(relay.port, '127.0.0.1');
  t.after(() => socket.destroy());
  socket.got = '';
  socket.on('data', (d) => (socket.got += d.toString('latin1')));
  socket.on('error', () => {});
  socket.write(head);
  for (const c of chunks) socket.write(c);
  return socket;
}

const hex = (n) => `${n.toString(16)}\r\n${'x'.repeat(n)}\r\n`;
const status = (socket) => Number(/^HTTP\/1\.1 (\d+)/.exec(socket.got)?.[1] ?? 0);

test('a push that is cut off gives its place in the memory of the relay back', { timeout: 60_000 }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET });
  t.after(() => relay.close());
  const key = 'c'.repeat(22);
  const host = await fakeHost(relay, key);
  rawGuest(t, relay, `GET /${key}/clip.mp4 HTTP/1.1\r\nHost: relay\r\n\r\n`);
  const [item] = await host.next();
  const push = host.partial(item.id, 4 * MB, 3 * MB);
  t.after(() => push.destroy());
  await until(() => relay.held() >= 3 * MB, 'the relay to hold the push that it reads');
  push.destroy();
  await until(() => relay.held() === 0, 'the place of the cut push to be given back', 5000);
});

test('one session cannot fill the memory of the relay, and small answers pass when large ones fill it', { timeout: 60_000 }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET, memoryBytes: 32 * MB });
  t.after(() => relay.close());
  const keys = ['a', 'b', 'c', 'd', 'e'].map((c) => c.repeat(22));
  const hosts = await Promise.all(keys.map((key) => fakeHost(relay, key)));
  const upload = (key, size) => rawGuest(t, relay, `PUT /${key}/media/v.mp4 HTTP/1.1\r\nHost: relay\r\nTransfer-Encoding: chunked\r\n\r\n`, hex(size));

  upload(keys[0], 7 * MB);
  upload(keys[0], MB);
  await until(() => relay.held() === 8 * MB, 'the relay to hold the uploads of the first session');
  const second = rawGuest(t, relay, `PUT /${keys[0]}/media/w.mp4 HTTP/1.1\r\nHost: relay\r\nTransfer-Encoding: chunked\r\n\r\n`, hex(7 * MB), '0\r\n\r\n');
  await until(() => status(second), 'the second upload of the session to be answered');
  assert.equal(status(second), 503, 'a session holds a quarter of the memory at most');
  assert.equal(relay.held(), 8 * MB);
  const own = raw(relay.port, 'GET', `/${keys[0]}/index.html`, { host: 'relay' });
  const [item] = await hosts[0].next();
  assert.equal(await hosts[0].push(item.id, 'deck'), 204, 'a small answer passes in a session that holds its share');
  assert.equal((await own).text, 'deck');

  for (const [key, size] of [[keys[1], 7 * MB], [keys[2], 7 * MB], [keys[3], 6 * MB]]) upload(key, size);
  await until(() => relay.held() === 28 * MB, 'the relay to hold the uploads of three more sessions');
  const [big, small] = [rawGuest(t, relay, `GET /${keys[4]}/clip.mp4 HTTP/1.1\r\nHost: relay\r\n\r\n`), rawGuest(t, relay, `GET /${keys[4]}/index.html HTTP/1.1\r\nHost: relay\r\n\r\n`)];
  const items = await hosts[4].next(2);
  const id = (path) => items.find((item) => item.path.endsWith(path)).id;
  assert.equal(await hosts[4].push(id('clip.mp4'), Buffer.alloc(MB)), 503, 'a large answer does not take the place kept for small ones');
  assert.equal(await hosts[4].push(id('index.html'), 'deck'), 204, 'a small answer passes when large ones fill the cap');
  await until(() => status(small) && status(big), 'the guests to be answered');
  assert.equal(status(small), 200);
  assert.match(small.got, /\r\n\r\ndeck$/);
});

test('a registration without the token is refused right after the pulls of the session were answered', { timeout: 60_000 }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET });
  t.after(() => relay.close());
  const key = 't'.repeat(22);
  const host = await fakeHost(relay, key);
  const register = () => fetch(`${relay.url}/host/${key}`, { method: 'POST', headers: { authorization: `Bearer ${SECRET}` } }).then((r) => r.status);
  const guest = raw(relay.port, 'GET', `/${key}/index.html`, { host: 'relay' });
  const [item] = await host.next();
  assert.equal(await register(), 409, 'a registration between two pulls takes the session');
  assert.equal(await host.push(item.id, 'deck'), 204, 'the host keeps its token');
  assert.equal((await guest).text, 'deck');
});

test('an edit command started again after it was killed gets its session back at once, by the token that it kept', { timeout: 120_000, skip: process.platform === 'win32' && 'signals' }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET, guestMs: 5000 });
  t.after(() => relay.close());
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { TYCHO_TALK_RELAY_SECRET: SECRET, XDG_CONFIG_HOME: config, APPDATA: config };
  const first = await startEdit(talk, { args: ['--relay', relay.url], env });
  const key = await guestKey(first);
  const guest = () => fetch(`${relay.url}/${key}/index.html`);
  assert.equal((await guest()).status, 200);
  first.child.kill('SIGKILL');
  await until(() => first.child.exitCode !== null || first.child.signalCode !== null, 'the edit command to be killed');
  const second = await startEdit(talk, { args: ['--relay', relay.url], env });
  t.after(() => stopEdit(second));
  assert.equal(second.key, first.key);
  await until(async () => (await guest()).status === 200, 'the second edit command to take the session', 20_000);
  assert.ok(!second.stderr.includes('already shared'), second.stderr);
});

test('a session ended with a record answers the requests of its guests under .session/ with 410 and the record', { timeout: 60_000 }, async (t) => {
  const record = JSON.stringify({ ended: { by: 'Ann' } });
  const end = (key, token, body = record) => fetch(`${relay.url}/host/${key}`, { method: 'DELETE', headers: { authorization: `Bearer ${SECRET}`, 'x-relay-token': token, 'content-type': 'application/json' }, body }).then((r) => r.status);
  const guest = (key, path = '.session/events?token=t&since=v') => raw(relay.port, 'GET', `/${key}/${path}`, { host: 'relay' });
  const key = (c) => c.repeat(22);
  let relay = await startRelay({ host: '127.0.0.1', secret: SECRET, endedSessions: 2 });
  t.after(() => relay.close());

  await t.test('the record is answered under .session/, and every other path gets 502', async () => {
    const host = await fakeHost(relay, key('a'));
    assert.equal(await end(key('a'), host.token), 200);
    const events = await guest(key('a'));
    assert.deepEqual({ status: events.status, type: events.headers['content-type'], text: events.text }, { status: 410, type: 'application/json', text: record });
    const hello = await raw(relay.port, 'POST', `/${key('a')}/.session/hello`, { host: 'relay', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(hello.status, 410);
    assert.equal((await guest(key('a'), 'index.html')).status, 502);
  });

  await t.test('a new registration of the key deletes the kept end', async () => {
    const host = await fakeHost(relay, key('a'));
    const waiting = guest(key('a'));
    const [item] = await host.next();
    assert.equal(item.path, `/${key('a')}/.session/events`);
    assert.equal(await host.push(item.id, '{"v":"x"}'), 204);
    assert.equal((await waiting).status, 200);
    assert.equal(await end(key('a'), host.token), 200);
  });

  await t.test('the relay keeps the newest ends up to its limit', async () => {
    for (const c of ['b', 'c']) assert.equal(await end(key(c), (await fakeHost(relay, key(c))).token), 200);
    assert.equal((await guest(key('a'))).status, 502, 'the oldest end is not kept');
    assert.equal((await guest(key('b'))).status, 410);
    assert.equal((await guest(key('c'))).status, 410);
  });

  await t.test('a record over the limit is refused, and the session ends without it', async () => {
    const host = await fakeHost(relay, key('d'));
    assert.equal(await end(key('d'), host.token, JSON.stringify({ ended: { by: 'x'.repeat(1024) } })), 413);
    assert.equal((await guest(key('d'))).status, 502);
    assert.equal(relay.sessions(), 0);
  });

  await t.test('an end is kept for endedMs', async () => {
    await relay.close();
    relay = await startRelay({ host: '127.0.0.1', secret: SECRET, endedMs: 200 });
    assert.equal(await end(key('e'), (await fakeHost(relay, key('e'))).token), 200);
    await until(async () => (await guest(key('e'))).status === 502, 'the end to be forgotten after endedMs');
  });
});

test('the relay refuses a session over its limit of sessions, and a request over the limit of waiting requests of a session', { timeout: 60_000 }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET, sessions: 2, waiting: 2 });
  t.after(() => relay.close());
  const key = 'f'.repeat(22);
  const host = await fakeHost(relay, key);
  await fakeHost(relay, 'g'.repeat(22));
  const third = await fetch(`${relay.url}/host/${'h'.repeat(22)}`, { method: 'POST', headers: { authorization: `Bearer ${SECRET}` } });
  assert.deepEqual({ status: third.status, text: await third.text() }, { status: 503, text: 'the relay has too many sessions' });
  const guest = () => raw(relay.port, 'GET', `/${key}/index.html`, { host: 'relay' });
  const waiting = [guest(), guest()];
  const items = await host.next(2);
  const over = await guest();
  assert.deepEqual({ status: over.status, text: over.text }, { status: 503, text: 'the session has too many waiting requests' });
  for (const item of items) assert.equal(await host.push(item.id, 'deck'), 204);
  assert.deepEqual((await Promise.all(waiting)).map((a) => a.text), ['deck', 'deck']);
});

test('a guest request for the key without a slash after it is refused and never reaches the host', { timeout: 60_000 }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET, guestMs: 2000 });
  t.after(() => relay.close());
  const key = 'w'.repeat(22);
  const host = await fakeHost(relay, key);
  for (const path of [`/${key}`, `/${key}?scope=/`]) assert.equal((await raw(relay.port, 'GET', path, { host: 'relay' })).status, 404, path);
  const guest = raw(relay.port, 'GET', `/${key}/sw.js`, { host: 'relay' });
  const [item] = await host.next();
  assert.equal(item.path, `/${key}/sw.js`);
  assert.equal(await host.push(item.id, 'ok'), 204);
  assert.equal((await guest).status, 200);
});

test('the relay forwards to guests only the answer headers of its allowlist', { timeout: 60_000 }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET });
  t.after(() => relay.close());
  const key = 'n'.repeat(22);
  const host = await fakeHost(relay, key);
  const kept = {
    'content-type': 'video/mp4',
    'cache-control': 'no-cache, no-transform',
    etag: 'W/"a-b"',
    'last-modified': 'Sun, 20 Dec 2026 10:00:00 GMT',
    'accept-ranges': 'bytes',
    'content-range': 'bytes 0-3/10',
    'x-content-type-options': 'nosniff',
    location: 'index.html',
    vary: 'accept',
    'content-security-policy': "object-src 'none'",
    'x-edit-command': '1',
    'x-session-version': 'e.1',
    'x-slides-managed': '1',
    'x-slides-role': 'edit',
  };
  const dropped = {
    nel: '{"report_to":"g","max_age":2592000,"success_fraction":1}',
    'report-to': '{"group":"g","max_age":2592000,"endpoints":[{"url":"https://reports.example/r"}]}',
    'reporting-endpoints': 'g="https://reports.example/r"',
    'access-control-allow-origin': '*',
    'strict-transport-security': 'max-age=0',
    link: '<https://reports.example/>; rel=preconnect',
    refresh: '0; url=https://reports.example/',
    'service-worker-allowed': '/',
    'set-cookie': 'a=1',
    'clear-site-data': '"storage"',
    'x-anything': '1',
  };
  const guest = raw(relay.port, 'GET', `/${key}/clip.mp4`, { host: 'relay' });
  const [item] = await host.next();
  assert.equal(await host.push(item.id, 'abcd', 206, { ...kept, ...dropped }), 204);
  const answer = await guest;
  assert.equal(answer.status, 206);
  for (const [name, value] of Object.entries(kept)) assert.equal(answer.headers[name], value, name);
  for (const name of Object.keys(dropped)) assert.equal(answer.headers[name], undefined, name);
});

const labelOf = (key) => createHash('sha256').update(key).digest('hex').slice(0, 32);

test('without session hosts, the relay gives no label and serves a session under any hostname', { timeout: 60_000 }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET });
  t.after(() => relay.close());
  const key = 'v'.repeat(22);
  const host = await fakeHost(relay, key);
  assert.equal(host.label, undefined);
  const guest = raw(relay.port, 'GET', `/${key}/index.html`, { host: `${labelOf('x'.repeat(22))}.relay.example.org` });
  const [item] = await host.next();
  assert.equal(await host.push(item.id, 'deck'), 204);
  assert.equal((await guest).text, 'deck');
});

test('with session hosts, a guest reaches a session only under the hostname of its label', { timeout: 60_000 }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET, sessionHosts: true, guestMs: 5000 });
  t.after(() => relay.close());
  const [a, b] = ['p'.repeat(22), 'q'.repeat(22)];
  const host = await fakeHost(relay, a);
  const other = await fakeHost(relay, b);
  assert.equal(host.label, labelOf(a));
  assert.equal(other.label, labelOf(b));
  const refused = [
    `${labelOf(b)}.relay.example.org`,
    'relay.example.org',
    `127.0.0.1:${relay.port}`,
    `${labelOf(a)}0.relay.example.org`,
    `0${labelOf(a)}.relay.example.org`,
    `x.${labelOf(a)}.relay.example.org`,
  ];
  for (const name of refused) {
    for (const path of [`/${a}/index.html`, `/${a}/.session/hello`]) {
      const answer = await raw(relay.port, 'GET', path, { host: name });
      assert.equal(answer.status, 421, `${name}${path}`);
      assert.match(answer.text, /link that the host sent/, `${name}${path}`);
    }
  }
  const guest = raw(relay.port, 'GET', `/${a}/index.html`, { host: `${labelOf(a).toUpperCase()}.relay.example.org:8443` });
  const [item] = await host.next();
  assert.equal(item.path, `/${a}/index.html`, 'no refused request reached the host');
  assert.equal(await host.push(item.id, 'deck'), 204);
  assert.equal((await guest).text, 'deck');
  assert.equal((await fetch(`${relay.url}/`)).status, 200);
});

test('with session hosts, the edit command shares a link under the label of its key, and guests reach it only there', { timeout: 120_000 }, async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET, sessionHosts: true, guestMs: 5000 });
  t.after(() => relay.close());
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { args: ['--relay', relay.url], env: { TYCHO_TALK_RELAY_SECRET: SECRET, XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const key = await guestKey(edit);
  const label = labelOf(key);
  const expected = `http://${label}.127.0.0.1:${relay.port}/${key}/index.html?edit&session`;
  const logged = await until(() => /shared at (\S+)/.exec(edit.stderr), 'the edit command to register with the relay');
  assert.equal(logged[1], expected);
  assert.equal((await raw(edit.port, 'GET', `${edit.base}.session/share`)).json().link, expected);
  const page = await raw(relay.port, 'GET', `/${key}/index.html`, { host: `${label}.127.0.0.1:${relay.port}` });
  assert.equal(page.status, 200);
  assert.equal(page.text, DECK);
  for (const name of [`127.0.0.1:${relay.port}`, `${labelOf('y'.repeat(22))}.127.0.0.1:${relay.port}`])
    assert.equal((await raw(relay.port, 'GET', `/${key}/index.html`, { host: name })).status, 421, name);
});

test('the link of the edit command carries the label of the relay only when it is 32 hexadecimal characters', { timeout: 60_000 }, async (t) => {
  const key = 'm'.repeat(22);
  const valid = labelOf(key);
  for (const label of [valid, undefined, valid.toUpperCase(), valid.slice(1), `${valid}.example.org`, 42]) {
    const held = [];
    const server = createServer((req, res) => {
      req.resume();
      if (req.url === `/host/${key}/pull`) return held.push(res);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(req.method === 'POST' ? { token: 'a token', label } : {}));
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const port = server.address().port;
    const handle = async () => ({ status: 404, headers: {} });
    const link = new RelayLink(`http://127.0.0.1:${port}`, SECRET, key, handle, () => {});
    await link.start();
    await link.stop();
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    const host = label === valid ? `${valid}.127.0.0.1` : '127.0.0.1';
    assert.equal(link.link, `http://${host}:${port}/${key}/index.html?edit&session`, String(label));
  }
});
