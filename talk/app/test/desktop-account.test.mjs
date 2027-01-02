import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { DeviceAccount } from '../../desktop/account.ts';
import { patient } from '../../desktop/patient.ts';
import { readRegistration, REGISTRATION, registrationIn } from '../../desktop/registration.ts';
import { PersonKey } from '../../src/sync/seal.ts';
import { until } from './helpers/devices.mjs';
import { DECK, keychain, registrationOf, rows, statusOf, syncServer } from './helpers/sync.mjs';

const FILE = 'tycho.talk.key.json';

function deviceOf(t, server, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tycho-talk-account-'));
  const device = { file: join(dir, 'account'), opened: [], pages: [], log: [] };
  const visit = async (url) => {
    device.opened.push(url);
    const page = await fetch(url);
    device.pages.push(await page.text());
  };
  device.start = () =>
    (device.account = new DeviceAccount({
      file: device.file,
      registration: registrationOf(server),
      keychain,
      openBrowser: (url) => void visit(url),
      log: (message) => device.log.push(message),
      ...options,
    }));
  device.start();
  t.after(async () => {
    await device.account.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return device;
}

const keysIn = ({ github }) => [...github.gists.values()].map((gist) => JSON.parse(gist.files[FILE].content));

test('the first sign-in makes a key, keeps it in a secret gist, and sends a token without the scope gist to the server', async (t) => {
  const server = await syncServer(t);
  const device = deviceOf(t, server);
  const { profile } = await device.account.signIn();
  assert.deepEqual(profile, { id: 1000, login: 'ann', name: 'ann Example', email: 'ann@example.org', avatarUrl: 'https://avatars.example/1000' });
  assert.equal(device.opened.length, 1);
  const asked = new URL(device.opened[0]).searchParams;
  assert.deepEqual(asked.get('scope').split(' '), ['read:user', 'user:email', 'read:org', 'gist']);
  assert.match(asked.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.equal(asked.get('code_challenge_method'), 'S256');
  assert.match(device.pages[0], /<title>tycho\.talk<\/title>/);

  const [gist] = server.github.gists.values();
  assert.equal(gist.public, false);
  assert.deepEqual(Object.keys(gist.files), [FILE]);
  assert.deepEqual(Object.keys(JSON.parse(gist.files[FILE].content)).sort(), ['crv', 'd', 'kty', 'x', 'y']);
  assert.equal(rows(server, 'SELECT public_key FROM accounts')[0].public_key, device.account.current.key.publicKey);

  const [gists, session] = [...server.github.people].map(([token, { scopes }]) => ({ token, scopes }));
  assert.ok(gists.scopes.includes('gist') && !session.scopes.includes('gist'));
  const file = readFileSync(device.file, 'utf8');
  assert.equal(statSync(device.file).mode & 0o777, 0o600);
  for (const secret of [gists.token, session.token, device.account.current.session, keysIn(server)[0].d]) assert.ok(!file.includes(secret));
});

test('a second device reads the key from the gist, and opens the talks', async (t) => {
  const server = await syncServer(t);
  const [first, second] = [deviceOf(t, server), deviceOf(t, server)];
  await first.account.signIn();
  const talk = await first.account.current.create(DECK);
  await second.account.signIn();
  assert.equal(server.github.gists.size, 1);
  assert.equal((await second.account.current.open(talk.id)).text, DECK);
});

test('two devices that sign in for the first time at once have one key and one gist', async (t) => {
  const server = await syncServer(t);
  const devices = [deviceOf(t, server), deviceOf(t, server)];
  await Promise.all(devices.map(({ account }) => account.signIn()));
  assert.equal(server.github.gists.size, 1);
  assert.equal(devices[0].account.current.key.publicKey, devices[1].account.current.key.publicKey);
});

const isSent = (path, method, [url, init]) => init?.method === method && String(url).endsWith(path);

function onFirst(t, method, path, answer) {
  const { fetch } = globalThis;
  let left = 1;
  t.mock.method(globalThis, 'fetch', (...request) => (isSent(path, method, request) && left-- > 0 ? answer(() => fetch(...request)) : fetch(...request)));
}

function held() {
  const [reached, released] = [Promise.withResolvers(), Promise.withResolvers()];
  return { reached: reached.promise, release: released.resolve, pass: () => (reached.resolve(), released.promise) };
}

const keptKeys = ({ file }) => readdirSync(dirname(file)).filter((name) => name !== basename(file));

for (const [what, isStored] of [
  ['the answer to its key is lost', true],
  ['the request with its key does not reach the server', false],
])
  test(`a first sign-in is done again with the same key after ${what}, also without the gist`, async (t) => {
    const server = await syncServer(t);
    const device = deviceOf(t, server);
    const kept = [];
    const look = () => kept.push(keptKeys(device).length);
    const answer = async (send) => {
      look();
      if (isStored) await send();
      throw new TypeError('fetch failed');
    };
    onFirst(t, 'POST', '/gists', (send) => (look(), send()));
    onFirst(t, 'PUT', '/account/key', answer);
    await assert.rejects(device.account.signIn(), /fetch failed/);
    assert.deepEqual(kept, [1, 1], 'the key was not in the keychain before it was sent');
    assert.equal(device.account.current, null);
    const [key] = keysIn(server);
    assert.equal(server.github.gists.size, 1);
    const [sealed] = keptKeys(device).map((name) => join(dirname(device.file), name));
    assert.equal(statSync(sealed).mode & 0o777, 0o600);
    assert.ok(!readFileSync(sealed, 'utf8').includes(key.d));

    server.github.gists.clear();
    device.start();
    await device.account.signIn();
    assert.deepEqual(keysIn(server), [key]);
    assert.equal(rows(server, 'SELECT public_key FROM accounts')[0].public_key, device.account.current.key.publicKey);
    assert.equal(JSON.parse(device.account.current.key.text).d, key.d);
    assert.deepEqual(keptKeys(device), []);
  });

test('a device whose key comes second takes the key of the first device, and removes its own gist', async (t) => {
  const server = await syncServer(t);
  const [first, second] = [deviceOf(t, server), deviceOf(t, server)];
  onFirst(t, 'POST', '/gists', async (send) => {
    await first.account.signIn();
    return send();
  });
  const refused = [];
  onFirst(t, 'PUT', '/account/key', async (send) => {
    onFirst(t, 'PUT', '/account/key', async (again) => {
      const answer = await again();
      refused.push(answer.status, server.github.gists.size);
      return answer;
    });
    return send();
  });
  await second.account.signIn();
  assert.deepEqual(refused, [409, 2]);
  assert.equal(second.account.current.key.publicKey, first.account.current.key.publicKey);
  assert.deepEqual(keysIn(server), [JSON.parse(first.account.current.key.text)]);
  assert.deepEqual(keptKeys(second), []);
});

test('the key that one person did not finish with is not given to another person', async (t) => {
  const server = await syncServer(t);
  const device = deviceOf(t, server);
  onFirst(t, 'PUT', '/account/key', async () => Promise.reject(new TypeError('fetch failed')));
  await assert.rejects(device.account.signIn(), /fetch failed/);
  const [key] = keysIn(server);
  server.github.browser.login = 'bob';
  await device.account.signIn();
  assert.notEqual(JSON.parse(device.account.current.key.text).d, key.d);
  await device.account.signOut();
  server.github.gists.clear();
  server.github.browser.login = 'ann';
  await device.account.signIn();
  assert.equal(JSON.parse(device.account.current.key.text).d, key.d);
});

test('a new device without the gist of the key ends the sign-in without effect, and the gist is put back by a signed-in device', async (t) => {
  const server = await syncServer(t);
  const [first, second] = [deviceOf(t, server), deviceOf(t, server)];
  await first.account.signIn();
  const { github } = server;
  const kept = [...github.gists.values()][0];
  const others = [
    { public: false, files: { [FILE]: { content: 'not a key' } } },
    { public: false, files: { [FILE]: { content: (await PersonKey.make()).text } } },
    { public: true, files: { 'notes.md': { content: 'notes' } } },
  ];
  github.gists.clear();
  others.forEach((gist, i) => github.gists.set(`other${i}`, { owner: 1000, id: `other${i}`, created_at: new Date(i).toISOString(), ...gist }));
  await assert.rejects(second.account.signIn(), /key/);
  assert.equal(second.account.current, null);
  assert.equal(existsSync(second.file), false);
  assert.equal(github.gists.size, 3);

  await first.start().start();
  assert.equal(github.gists.size, 4);
  assert.equal([...github.gists.values()][3].files[FILE].content, kept.files[FILE].content);
  await first.start().start();
  assert.equal(github.gists.size, 4);
  await second.account.signIn();
  assert.equal(second.account.current.key.publicKey, first.account.current.key.publicKey);
});

test('a key is found behind more than 100 other gists', async (t) => {
  const server = await syncServer(t);
  const { gists } = server.github;
  const key = await PersonKey.make();
  gists.set('key', { owner: 1000, id: 'key', created_at: new Date(0).toISOString(), public: false, files: { [FILE]: { content: key.text } } });
  for (let i = 0; i < 120; i++)
    gists.set(`n${i}`, { owner: 1000, id: `n${i}`, created_at: new Date(1000 + i).toISOString(), public: true, files: { 'a.md': {} } });
  const device = deviceOf(t, server);
  await device.account.signIn();
  assert.equal(device.account.current.key.publicKey, key.publicKey);
  assert.equal(gists.size, 121);
});

test('the person is still signed in after a restart, also without a connection, and an ended session is renewed without the browser', async (t) => {
  const server = await syncServer(t);
  const device = deviceOf(t, server);
  await device.account.signIn();
  const { session } = device.account.current;
  await server.stop();
  await device.start().start();
  assert.equal(device.account.current.session, session);
  await server.start();
  rows(server, 'DELETE FROM sessions');
  const [talks, account] = await Promise.all([device.account.current.talks(), device.account.current.account()]);
  assert.deepEqual([talks, account.login], [[], 'ann']);
  assert.equal(rows(server, 'SELECT * FROM sessions').length, 1);
  assert.equal(device.opened.length, 1);
  const renewed = device.account.current.session;
  await device.start().start();
  assert.equal(device.account.current.session, renewed);
});

test('a session is renewed with itself before its 30 days end, at the start and while the app is open', async (t) => {
  const DAY = 86_400_000;
  const server = await syncServer(t);
  const device = deviceOf(t, server, { lookEvery: 10 });
  await device.account.signIn();
  const sessionNow = () => device.account.current.session;
  const restart = async () => {
    await device.account.close();
    await device.start().start();
  };
  const first = sessionNow();
  const signIns = [];
  const { fetch } = globalThis;
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (`${url}`.endsWith('/sign-in')) signIns.push(init.headers.authorization);
    return fetch(url, init);
  });
  const begin = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: begin + 19 * DAY });
  await restart();
  assert.deepEqual([sessionNow(), signIns], [first, []]);
  await device.account.close();
  t.mock.timers.setTime(begin + 21 * DAY);
  await device.start().start();
  const second = sessionNow();
  assert.notEqual(second, first);
  t.mock.timers.setTime(begin + 42 * DAY);
  await until(() => sessionNow() !== second, 'the renewal in an open app');
  assert.deepEqual(signIns, [`Bearer ${first}`, `Bearer ${second}`]);
  const third = sessionNow();
  await restart();
  assert.deepEqual([sessionNow(), device.opened.length, signIns.length], [third, 1, 2]);
});

test('a sign-in that GitHub took back ends on the device', async (t) => {
  const server = await syncServer(t);
  const device = deviceOf(t, server);
  await device.account.signIn();
  let ended = 0;
  device.account.onChange = () => ended++;
  rows(server, 'DELETE FROM sessions');
  server.github.people.clear();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 11 * 60_000 });
  await assert.rejects(device.account.current.talks(), { status: 403 });
  assert.deepEqual([device.account.current, ended, existsSync(device.file)], [null, 1, false]);
});

const loseAnswer = (t) =>
  onFirst(t, 'POST', '/sign-in', async (send) => {
    await send();
    throw new TypeError('fetch failed');
  });

for (const isRestarted of [false, true])
  test(`a person whose renewed session did not arrive is signed in again without the browser${isRestarted ? ', also after a restart' : ''}`, async (t) => {
    const server = await syncServer(t);
    const device = deviceOf(t, server);
    await device.account.signIn();
    const { session } = device.account.current;
    const [{ hash }] = rows(server, 'SELECT hash FROM sessions');
    loseAnswer(t);
    await assert.rejects(device.account.current.renewSession(), { message: 'fetch failed' });
    const [lost] = rows(server, 'SELECT hash FROM sessions');
    assert.notEqual(lost.hash, hash);
    assert.equal(device.account.current.session, session);
    if (isRestarted) {
      await device.account.close();
      await device.start().start();
    }
    assert.deepEqual(await device.account.current.talks(), []);
    assert.notEqual(device.account.current.session, session);
    assert.equal(device.opened.length, 1);
    const renewed = device.account.current.session;
    await device.start().start();
    assert.equal(device.account.current.session, renewed);
  });

test('a person whose renewed session did not arrive is signed out on the device when GitHub took the sign-in back', async (t) => {
  const server = await syncServer(t);
  const device = deviceOf(t, server);
  await device.account.signIn();
  let ended = 0;
  device.account.onChange = () => ended++;
  loseAnswer(t);
  await assert.rejects(device.account.current.renewSession(), { message: 'fetch failed' });
  assert.deepEqual([ended, existsSync(device.file)], [0, true]);
  server.github.people.clear();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 11 * 60_000 });
  await assert.rejects(device.account.current.talks(), { status: 403 });
  assert.deepEqual([device.account.current, ended, existsSync(device.file)], [null, 1, false]);
});

test('Sign Out ends the session, removes both tokens at GitHub, and leaves the gist', async (t) => {
  const server = await syncServer(t);
  const device = deviceOf(t, server);
  await device.account.signIn();
  await device.account.signOut();
  assert.equal(device.account.current, null);
  assert.equal(existsSync(device.file), false);
  await device.account.close();
  assert.equal(rows(server, 'SELECT * FROM sessions').length, 0);
  assert.equal(server.github.people.size, 0);
  assert.equal(server.github.gists.size, 1);

  await device.account.signIn();
  await server.stop();
  await device.account.signOut();
  assert.equal(device.account.current, null);
  assert.equal(existsSync(device.file), false);
});

for (const when of ['the server answers', 'the renewed session is written'])
  test(`Sign Out while a session is renewed, before ${when}, leaves no sign-in on the device and no session on the server`, async (t) => {
    const server = await syncServer(t);
    const hold = held();
    let isWrite = false;
    const seal = async (text) => (isWrite && (await hold.pass()), keychain.seal(text));
    const device = deviceOf(t, server, { keychain: { ...keychain, seal } });
    await device.account.signIn();
    if (when === 'the server answers')
      onFirst(t, 'POST', '/sign-in', async (send) => {
        const answer = await send();
        await hold.pass();
        return answer;
      });
    else isWrite = true;
    const renewed = device.account.current.renewSession().catch(() => {});
    await hold.reached;
    const signedOut = device.account.signOut();
    if (when === 'the server answers') await signedOut;
    hold.release();
    await Promise.all([signedOut, renewed]);
    await device.account.close();
    const sessions = rows(server, 'SELECT * FROM sessions').length;
    assert.deepEqual([existsSync(device.file), sessions, server.github.people.size], [false, 0, 0]);
    await device.start().start();
    assert.equal(device.account.current, null);
  });

test('Sign Out before the keychain has answered ends the sign-in', async (t) => {
  const server = await syncServer(t);
  const hold = held();
  let isHeld = false;
  const open = async (sealed) => (isHeld && (await hold.pass()), keychain.open(sealed));
  const device = deviceOf(t, server, { keychain: { ...keychain, open } });
  await device.account.signIn();
  await device.account.close();
  isHeld = true;
  const started = device.start().start();
  await hold.reached;
  const signedOut = device.account.signOut();
  hold.release();
  await Promise.all([signedOut, started]);
  await device.account.close();
  assert.deepEqual([device.account.current, existsSync(device.file)], [null, false]);
  assert.deepEqual([rows(server, 'SELECT * FROM sessions').length, server.github.people.size], [0, 0]);
});

for (const [what, method, path] of [
  ['its session', 'POST', '/sign-in'],
  ['its account', 'GET', '/account'],
])
  test(`a sign-in that was replaced while it asked for ${what} changes nothing for the newer one`, async (t) => {
    const server = await syncServer(t);
    const device = deviceOf(t, server);
    const hold = held();
    onFirst(t, method, path, async (send) => {
      const answer = await send();
      await hold.pass();
      return answer;
    });
    const older = assert.rejects(device.account.signIn(), /another sign-in/);
    await hold.reached;
    await device.account.signIn();
    const { session } = device.account.current;
    hold.release();
    await older;
    assert.equal(device.account.current?.session, session);
    assert.deepEqual([keptKeys(device), server.github.gists.size], [[], 1]);
    await device.account.close();
    await device.start().start();
    assert.equal(device.account.current.session, session);
  });

test('a sign-in ends without effect when it is refused, when the second token has the scope gist, and when another one begins', async (t) => {
  const server = await syncServer(t);
  const { browser, people, gists } = server.github;
  const device = deviceOf(t, server);
  const nothing = () => assert.deepEqual([device.account.current, existsSync(device.file), gists.size, people.size], [null, false, 0, 0]);
  browser.denies = true;
  await assert.rejects(device.account.signIn(), /access_denied/);
  nothing();
  browser.denies = false;
  browser.scopes = () => ['read:user', 'user:email', 'read:org', 'gist'];
  await assert.rejects(device.account.signIn(), /gist/);
  nothing();
  assert.ok(!server.github.asked.includes('GET /user'));
  browser.scopes = (scopes) => scopes;

  const waiting = deviceOf(t, server, { openBrowser: (url) => waiting.opened.push(url) });
  const first = assert.rejects(waiting.account.signIn(), /another sign-in/);
  while (!waiting.opened.length) await new Promise((done) => setTimeout(done, 5));
  const second = waiting.account.signIn();
  await first;
  while (waiting.opened.length < 2) await new Promise((done) => setTimeout(done, 5));
  await assert.rejects(fetch(new URL(waiting.opened[0]).searchParams.get('redirect_uri')));
  const to = new URL(waiting.opened[1]).searchParams.get('redirect_uri');
  for (const path of ['/?code=code-0&state=made-up', '/?code=code-0', '/other?state=x']) assert.equal(await statusOf(to, path), 400, path);
  await fetch(waiting.opened[1]);
  await second;
  assert.equal(waiting.account.current.id, 1000);
});

test('the address of the sign-in is only on this device, and refuses every visit that is not the answer of GitHub', async (t) => {
  const server = await syncServer(t);
  const listeners = [];
  const { listen } = Server.prototype;
  t.mock.method(Server.prototype, 'listen', function (...given) {
    listeners.push(this);
    return listen.apply(this, given);
  });
  const during = [];
  const { fetch } = globalThis;
  t.mock.method(globalThis, 'fetch', async (...request) => {
    if (isSent('/login/oauth/access_token', 'POST', request)) {
      const to = JSON.parse(request[1].body).redirect_uri;
      for (const path of ['/', '/?code=made-up', '/?code=made-up&state=', '/?code=made-up&state=null']) during.push(await statusOf(to, path));
    }
    return fetch(...request);
  });
  const device = deviceOf(t, server, { openBrowser: (url) => device.opened.push(url) });
  const signedIn = device.account.signIn();
  await until(() => device.opened.length, 'the page of GitHub');
  const to = new URL(device.opened[0]).searchParams.get('redirect_uri');
  assert.deepEqual(
    listeners.map((listener) => listener.address().address),
    ['127.0.0.1'],
  );
  for (const path of ['//[', 'http://[', '/?code=made-up', '/?code=made-up&state=made-up', '/other']) assert.equal(await statusOf(to, path), 400, path);
  await (await fetch(device.opened[0])).text();
  await signedIn;
  assert.deepEqual(during, Array(8).fill(400));
});

test('a sign-in that nobody finishes ends by itself', async (t) => {
  const server = await syncServer(t);
  const device = deviceOf(t, server, { openBrowser: () => {}, patience: 30 });
  await assert.rejects(device.account.signIn(), /in time/);
});

test('a request ends when the server is silent, and goes on while the answer still arrives', async (t) => {
  const server = createServer((req, res) => {
    if (req.url === '/silent') return;
    res.writeHead(200);
    let left = 6;
    const timer = setInterval(() => (left-- ? res.write('x') : (clearInterval(timer), req.url === '/slow' ? res.end() : null)), 30);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => (server.closeAllConnections(), server.close()));
  const read = async (path) => (await patient(`http://127.0.0.1:${server.address().port}/${path}`, { method: 'GET' }, 100)).text();
  assert.equal(await read('slow'), 'xxxxxx');
  await assert.rejects(read('silent'), /in time/);
  await assert.rejects(read('stuck'), /in time/);
});

test('the registration is read from the built app, then from the environment, and is missing without one of its values', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tycho-talk-registration-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = {
    TYCHO_TALK_GITHUB_DESKTOP_CLIENT_ID: 'id',
    TYCHO_TALK_GITHUB_DESKTOP_CLIENT_SECRET: 'secret',
    TYCHO_TALK_DESKTOP_SERVER: 'https://talk.example/',
  };
  const github = { github: 'https://github.com', githubApi: 'https://api.github.com' };
  assert.deepEqual(readRegistration(dir, env), { clientId: 'id', clientSecret: 'secret', server: 'https://talk.example', ...github });
  for (const name of Object.keys(env)) assert.equal(registrationIn({ ...env, [name]: '' }), null);
  assert.equal(readRegistration(dir, {}), null);

  const built = { clientId: 'built', clientSecret: 'kept', server: 'https://talk.example' };
  writeFileSync(join(dir, REGISTRATION), JSON.stringify({ ...built, github: 'https://other.example' }));
  assert.deepEqual(readRegistration(dir, { ...env, TYCHO_TALK_GITHUB_HOST: 'https://other.example' }), { ...built, ...github });
});
