import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DeviceAccount } from '../../desktop/account.ts';
import { patient } from '../../desktop/patient.ts';
import { readRegistration, REGISTRATION, registrationIn } from '../../desktop/registration.ts';
import { PersonKey } from '../../src/sync/seal.ts';
import { DECK, registrationOf, rows, syncServer } from './helpers/sync.mjs';

const FILE = 'tycho.talk.key.json';
const sealed = (text) => `sealed:${Buffer.from(text).toString('base64')}`;
const keychain = {
  seal: async (text) => sealed(text),
  open: async (text) => {
    if (!text.startsWith('sealed:')) throw new Error('this was not encrypted on this device');
    return Buffer.from(text.slice(7), 'base64').toString();
  },
};

function deviceOf(t, server, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tycho-talk-account-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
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
  t.after(() => device.account.close());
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

test('a sign-in that GitHub took back ends on the device', async (t) => {
  const server = await syncServer(t);
  const device = deviceOf(t, server);
  await device.account.signIn();
  let ended = 0;
  device.account.onChange = () => ended++;
  rows(server, 'DELETE FROM sessions');
  server.github.people.clear();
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
  assert.equal(rows(server, 'SELECT * FROM sessions').length, 0);
  assert.equal(server.github.people.size, 0);
  assert.equal(server.github.gists.size, 1);

  await device.account.signIn();
  await server.stop();
  await device.account.signOut();
  assert.equal(device.account.current, null);
  assert.equal(existsSync(device.file), false);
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
  for (const query of ['?code=code-0&state=made-up', '?code=code-0', 'other?state=x']) assert.equal((await fetch(`${to}${query}`)).status, 400);
  await fetch(waiting.opened[1]);
  await second;
  assert.equal(waiting.account.current.id, 1000);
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
