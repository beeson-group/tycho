import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { EarlierTexts } from '../../src/edit/earlier.ts';
import { mergeTexts } from '../../src/session/patch.ts';
import { parseVersion } from '../../src/session/protocol.ts';
import { PersonKey, randomBytes, TalkKey, toBase64Url } from '../../src/sync/seal.ts';
import { SyncAccount } from '../../src/sync/talk.ts';
import { random } from '../../test/helpers/devices.mjs';
import { startDeviceServer } from '../server/device-server.ts';
import { FileStore } from '../server/store.ts';
import { SyncServer } from '../server/sync.ts';
import {
  bytes,
  childServer,
  code,
  connection,
  count,
  DECK,
  edit,
  filesIn,
  newWord,
  REPO_ROOT,
  rows,
  settle,
  signedIn,
  syncServer,
  textOf,
  together,
  until,
  writeWord,
} from './helpers/sync.mjs';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

test('a sealed text is opened only with the key, the talk, and the label with which it was sealed', async () => {
  const key = await TalkKey.make('talk-one');
  const box = await key.seal('a label', bytes('Halo orbits'));
  assert.equal(textOf(await key.open('a label', box)), 'Halo orbits');
  assert.notDeepEqual(await key.seal('a label', bytes('Halo orbits')), box);
  await assert.rejects(key.open('another label', box));
  await assert.rejects((await TalkKey.from('talk-two', key.raw)).open('a label', box));
  await assert.rejects((await TalkKey.make('talk-one')).open('a label', box));
  const changed = box.slice();
  changed[changed.length - 1] ^= 1;
  await assert.rejects(key.open('a label', changed));
  const later = box.slice();
  later[0] = 2;
  await assert.rejects(key.open('a label', later), /newer version of tycho.talk/);
  later[0] = 0;
  await assert.rejects(key.open('a label', later));
  assert.equal(await key.partId('notes.txt'), await key.partId('notes.txt'));
  assert.notEqual(await key.partId('notes.txt'), await (await TalkKey.make('talk-one')).partId('notes.txt'));
});

test('the key of a talk is opened only with the key of the person for whom it was wrapped', async () => {
  const [ann, ben] = [await PersonKey.make(), await PersonKey.make()];
  const key = await TalkKey.make('talk-one');
  const wrapped = await key.wrapFor(ben.publicKey);
  const onAnotherDevice = await PersonKey.from(ben.text);
  assert.equal(onAnotherDevice.publicKey, ben.publicKey);
  assert.deepEqual((await onAnotherDevice.unwrap('talk-one', wrapped)).raw, key.raw);
  await assert.rejects(ann.unwrap('talk-one', wrapped));
  await assert.rejects(ben.unwrap('talk-two', wrapped));
});

test('two devices sync a talk, and a word of it is not found on the disk of the server', async (t) => {
  const server = await syncServer(t);
  const ann = await server.person('ann');
  const first = await ann.create(DECK.replace('Words of slide 0', 'Libration points'));
  await first.write('name', bytes('Mission Zanzibar'));
  await first.write('cover/dark', bytes('Coverpicture'));
  await first.write('comments', bytes('{"text":"Remarkable"}'));
  await first.write('versions/1', bytes('Yesterdaytext'));
  await first.write('files/halofigure.svg', bytes('<svg>Figurewords</svg>'));

  const laptop = new SyncAccount({ url: server.url, session: ann.session, key: await PersonKey.from(ann.key.text) });
  const [listed] = await laptop.talks();
  assert.deepEqual([listed.id, listed.role], [first.id, 'owner']);
  const second = await laptop.open(first.id);
  assert.equal(second.text, first.text);
  edit(second, second.text.replace('Words of slide 1', 'Manifoldword'));
  edit(first, first.text.replace('Words of slide 2', 'Resonanceword'));
  await settle(first, second);
  assert.equal(second.text, first.text);
  for (const word of ['Libration points', 'Manifoldword', 'Resonanceword']) assert.ok(first.text.includes(word));
  assert.deepEqual([...second.parts.keys()].sort(), ['comments', 'cover/dark', 'files/halofigure.svg', 'index.html', 'name', 'versions/1']);
  assert.equal(textOf(await second.read('name')), 'Mission Zanzibar');
  assert.equal(textOf(await second.read('files/halofigure.svg')), '<svg>Figurewords</svg>');

  await second.write('files/halofigure.svg', null);
  await first.sync();
  assert.equal(first.parts.get('files/halofigure.svg').gone, true);
  assert.equal(await first.read('files/halofigure.svg'), null);

  await server.stop();
  const words = [
    'Libration',
    'Manifoldword',
    'Resonanceword',
    'Words of',
    '<section>',
    'Zanzibar',
    'Coverpicture',
    'Remarkable',
    'Yesterdaytext',
    'halofigure',
    'Figurewords',
    'index.html',
    'comments',
    'cover',
    'versions/',
  ];
  const secrets = [ann.session, 'gho_', Buffer.from(first.key.raw).toString('base64url'), JSON.parse(ann.key.text).d];
  const files = filesIn(server.dir);
  assert.ok(files.length > 5);
  for (const { path, bytes: data } of files) {
    for (const word of [...words, ...secrets]) {
      for (const encoding of ['utf8', 'utf16le']) assert.equal(data.includes(Buffer.from(word, encoding)), false, `${word} is in ${path}`);
      assert.equal(path.slice(server.root.length).includes(word), false, `${word} is in the path ${path}`);
    }
  }
});

test('a person with a GitHub account signs in, and only the agreed facts are stored', async (t) => {
  const server = await syncServer(t);
  const emails = [
    { email: 'other@example.org', primary: false, verified: true },
    { email: 'first@example.org', primary: true, verified: true },
  ];
  const session = await SyncAccount.signIn(server.url, server.github.token('ann', { email: null, emails }));
  const account = await new SyncAccount({ url: server.url, session, key: await PersonKey.make() }).account();
  assert.deepEqual(account, {
    id: 1000,
    login: 'ann',
    name: 'ann Example',
    avatarUrl: 'https://avatars.example/1000',
    email: 'first@example.org',
    used: 0,
    limit: 1_000_000_000,
    publicKey: null,
  });
  await SyncAccount.signIn(server.url, server.github.token('ann', { name: 'Ann New' }));
  assert.deepEqual(
    rows(server, 'SELECT id, name FROM accounts').map((row) => ({ ...row })),
    [{ id: 1000, name: 'Ann New' }],
  );
  for (const unknown of ['x'.repeat(43), '']) {
    await assert.rejects(new SyncAccount({ url: server.url, session: unknown, key: null }).account(), code(401, 'signed-out'));
  }
});

test('a token with the scope gist, or of another app, is refused', async (t) => {
  const server = await syncServer(t);
  const signIn = (token) => SyncAccount.signIn(server.url, token);
  await assert.rejects(signIn(server.github.token('ann', { scopes: ['read:org', 'read:user', 'user:email', 'gist'] })), code(403, 'scope'));
  await assert.rejects(signIn(server.github.token('ann', { scopes: ['repo'] })), code(403, 'scope'));
  await assert.rejects(signIn(server.github.token('ann', { app: 'another-app' })), code(403, 'token'));
  await assert.rejects(signIn('gho_unknown'), code(403, 'token'));
  await assert.rejects(signIn(7), code(400, 'invalid'));
  assert.equal(server.github.asked.includes('GET /user'), false);
  assert.deepEqual(rows(server, 'SELECT * FROM accounts'), []);
});

test('a sign-in during an outage of GitHub is told apart from a token that is refused', async (t) => {
  const server = await syncServer(t, { githubApiBase: 'http://127.0.0.1:1' });
  await assert.rejects(SyncAccount.signIn(server.url, 'gho_ann'), code(502, 'github'));
});

test('a sign-in is refused while the desktop app is not registered at GitHub', async (t) => {
  const server = await syncServer(t, { githubDesktopClientId: '', githubDesktopClientSecret: '' });
  await assert.rejects(SyncAccount.signIn(server.url, server.github.token('ann')), code(503, 'closed'));
  assert.deepEqual(server.github.asked, []);
});

test('each sign-in is kept with its address and time for 30 days, and a session ends 30 days after the sign-in, also while it is used', async (t) => {
  const server = await syncServer(t);
  const from = Date.now();
  const ann = await server.person('ann');
  await fetch(`${server.url}/api/sync/sign-in`, {
    method: 'POST',
    headers: { 'cf-connecting-ip': '203.0.113.7' },
    body: JSON.stringify({ token: server.github.token('ann') }),
  });
  const kept = rows(server, 'SELECT account, address, time FROM sign_ins ORDER BY rowid');
  assert.deepEqual(
    kept.map(({ account, address }) => [account, address]),
    [
      [ann.id, '127.0.0.1'],
      [ann.id, '203.0.113.7'],
    ],
  );
  assert.ok(kept[0].time >= from && kept[0].time <= Date.now());
  await server.stop();
  rows(server, 'UPDATE sign_ins SET time = ? WHERE address = ?', Date.now() - 30 * DAY - 1000, '203.0.113.7');
  rows(server, 'UPDATE sessions SET time = ? WHERE rowid = 1', Date.now() - 29 * DAY);
  await server.start();
  await ann.account();
  rows(server, 'UPDATE sessions SET time = time - ? WHERE rowid = 1', DAY);
  assert.deepEqual(
    rows(server, 'SELECT address FROM sign_ins').map((row) => row.address),
    ['127.0.0.1'],
  );
  await assert.rejects(ann.account(), code(401, 'signed-out'));
  server.purge();
  assert.equal(rows(server, 'SELECT * FROM sessions').length, 1);
});

test('a session is ended by its device, and the other sessions of the account go on', async (t) => {
  const server = await syncServer(t);
  const laptop = await server.person('ann');
  const desktop = new SyncAccount({ url: server.url, session: await SyncAccount.signIn(server.url, server.github.token('ann')), key: laptop.key });
  await laptop.signOut();
  await assert.rejects(laptop.talks(), code(401, 'signed-out'));
  await assert.rejects(laptop.signOut(), code(401, 'signed-out'));
  assert.deepEqual(await desktop.talks(), []);
});

async function signsIn(t) {
  const server = await syncServer(t);
  let unknown = 0;
  const signIn = async (address, token = `gho_unknown${unknown++}`, session = '') => {
    const headers = { 'cf-connecting-ip': address, ...(session && { authorization: `Bearer ${session}` }) };
    const answer = await fetch(`${server.url}/api/sync/sign-in`, { method: 'POST', headers, body: JSON.stringify({ token }) });
    const { code, ...signedIn } = await answer.json();
    if (signedIn.session) signIn.session = signedIn.session;
    return signedIn.session ? 'session' : code;
  };
  const later = () => t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 10 * MINUTE });
  return { server, signIn, later, checks: () => server.github.asked.filter((one) => one.includes('/token')).length };
}

test('ten failed sign-ins of one network are checked at GitHub in ten minutes, and the next is refused', async (t) => {
  const { signIn, later, checks } = await signsIn(t);
  for (const [first, last, other] of [
    ['203.0.113.7', '203.0.113.7', '203.0.113.8'],
    ['2001:db8:1:2::1', '2001:db8:1:2:3:4:5:6', '2001:db8:1:3::1'],
  ]) {
    const before = checks();
    for (let i = 0; i < 10; i++) assert.equal(await signIn(first), 'token');
    assert.equal(await signIn(last), 'too-many');
    assert.equal(checks() - before, 10);
    assert.equal(await signIn(other), 'token');
  }
  later();
  assert.equal(await signIn('203.0.113.7'), 'token');
});

test('a hundred people sign in at once from a known network, in which others have failed before', async (t) => {
  const { server, signIn } = await signsIn(t);
  assert.equal(await signIn('203.0.113.7', server.github.token('ann')), 'session');
  for (let i = 0; i < 9; i++) await signIn('203.0.113.7');
  const tokens = Array.from({ length: 100 }, (_, i) => server.github.token(`person${i}`));
  const answers = await Promise.all(tokens.map((token) => signIn('203.0.113.7', token)));
  assert.deepEqual(new Set(answers), new Set(['session']));
  assert.equal(await signIn('203.0.113.7'), 'token');
  assert.equal(await signIn('203.0.113.7', server.github.token('ben')), 'too-many');
});

test('failed sign-ins that are sent at once are counted before the next ones are checked', async (t) => {
  const { signIn, checks } = await signsIn(t);
  const answers = await Promise.all(Array.from({ length: 100 }, () => signIn('203.0.113.7')));
  assert.ok(answers.includes('too-many'));
  assert.ok(checks() < 30, `${checks()} sign-ins were checked`);
});

test('many addresses do not close the sign-in for a known network or for a person with a valid session, and the checks at GitHub are bounded', async (t) => {
  const { server, signIn, later, checks } = await signsIn(t);
  const { token } = server.github;
  const known = Array.from({ length: 22 }, (_, i) => `198.51.100.${i}`);
  for (const [i, address] of known.entries()) assert.equal(await signIn(address, token(`person${i}`)), 'session');
  const { session } = signIn;
  const flood = async (addresses) => {
    for (let i = 0; i < addresses.length; i += 50) await Promise.all(addresses.slice(i, i + 50).map((address) => signIn(address)));
  };
  await flood(Array.from({ length: 600 }, (_, i) => `2001:db8:${i}::1`));
  assert.equal(checks(), 100);
  assert.equal(await signIn('203.0.113.7', token('ann')), 'too-many');
  assert.equal(await signIn(known[0], token('ann')), 'session');
  assert.equal(await signIn('203.0.113.7', token('person21'), session), 'session');
  assert.equal(await signIn('203.0.113.9', token('person21'), session), 'too-many');

  await flood(known.slice(1, 21).flatMap((address) => Array(10).fill(address)));
  assert.equal(checks(), 301);
  assert.equal(await signIn(known[21], token('ben')), 'too-many');
  later();
  for (const address of [known[21], '203.0.113.9']) assert.equal(await signIn(address, token('ben')), 'session');
});

test('a valid session is renewed from a network in which too many sign-ins have failed', async (t) => {
  const { server, signIn } = await signsIn(t);
  assert.equal(await signIn('203.0.113.7', server.github.token('ann')), 'session');
  const { session } = signIn;
  for (let i = 0; i < 10; i++) await signIn('203.0.113.7');
  assert.equal(await signIn('203.0.113.7', server.github.token('ann')), 'too-many');
  assert.equal(await signIn('203.0.113.7', server.github.token('ann'), 'another session'), 'too-many');
  assert.equal(await signIn('203.0.113.7', server.github.token('ann'), session), 'session');
});

test('a token is checked at GitHub once in ten minutes, also when it is sent at once, and is not on the disk', async (t) => {
  const { server, signIn, later, checks } = await signsIn(t);
  const good = server.github.token('ann');
  for (const [token, answer] of [
    [good, 'session'],
    ['gho_refused', 'token'],
  ]) {
    const before = checks();
    const answers = await Promise.all(Array.from({ length: 15 }, () => signIn('203.0.113.7', token)));
    answers.push(await signIn('203.0.113.8', token));
    assert.deepEqual(new Set(answers), new Set([answer]));
    assert.equal(checks() - before, 1);
  }
  assert.equal(await signIn('203.0.113.7', server.github.token('ben')), 'session');
  for (const token of [good, 'gho_refused']) {
    const hash = createHash('sha256').update(token).digest('hex');
    for (const { bytes } of filesIn(server.dir)) assert.ok(!bytes.includes(token) && !bytes.includes(hash));
  }
  later();
  const before = checks();
  assert.equal(await signIn('203.0.113.7', good), 'session');
  assert.equal(checks() - before, 1);
});

test('20 sign-ins are checked at GitHub at once, and the others wait for their turn', async (t) => {
  const { server, signIn } = await signsIn(t);
  const tokens = Array.from({ length: 50 }, (_, i) => server.github.token(`person${i}`));
  const { promise, resolve } = Promise.withResolvers();
  const { fetch } = globalThis;
  let checked = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.startsWith(server.github.url) && url.endsWith('/token')) {
      checked++;
      await promise;
    }
    return fetch(url, init);
  });
  const answers = Promise.all(tokens.map((token, i) => signIn(`203.0.113.${i}`, token)));
  for (let i = 0; checked < 20 || i < 20; i++) await (await fetch(`${server.url}/api/sync/account`)).text();
  const atOnce = checked;
  resolve();
  assert.deepEqual(new Set(await answers), new Set(['session']));
  assert.equal(atOnce, 20);
  assert.equal(checked, 50);
});

test('at most 100 sign-ins wait for GitHub, and one that is over its budget does not wait', { timeout: 20_000 }, async (t) => {
  const { server, signIn } = await signsIn(t);
  for (let i = 0; i < 10; i++) await signIn('203.0.113.7');
  const { promise, resolve } = Promise.withResolvers();
  const { fetch } = globalThis;
  let checked = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.startsWith(server.github.url)) {
      checked++;
      await promise;
    }
    return fetch(url, init);
  });
  const answered = [];
  const send = (from, to) => Array.from({ length: to - from }, (_, i) => signIn(`2001:db8:${from + i}::1`).then((answer) => answered.push(answer)));
  const answers = send(0, 60);
  await until(() => checked === 20);
  assert.equal(await signIn('203.0.113.7'), 'too-many');
  answers.push(...send(60, 130));
  await until(() => answered.length === 10);
  assert.deepEqual([checked, ...new Set(answered)], [20, 'too-many']);
  resolve();
  await Promise.all(answers);
});

test('a token that was checked signs in 20 more times in ten minutes, and does not close the sign-in for others', async (t) => {
  const { server, signIn, later } = await signsIn(t);
  const token = server.github.token('ann');
  for (let i = 0; i <= 20; i++) assert.equal(await signIn('203.0.113.7', token), 'session');
  const before = rows(server, 'SELECT * FROM sessions').length;
  for (let i = 0; i < 300; i++) assert.equal(await signIn('203.0.113.7', token), 'too-many');
  assert.equal(rows(server, 'SELECT * FROM sessions').length, before);
  assert.equal(await signIn('203.0.113.7', server.github.token('ben')), 'session');
  later();
  assert.equal(await signIn('203.0.113.7', token), 'session');
});

test('a session that is renewed ends with the sign-in that carried it, and the other sessions stay valid', async (t) => {
  const { server, signIn } = await signsIn(t);
  const isValid = async (session) => (await fetch(`${server.url}/api/sync/account`, { headers: { authorization: `Bearer ${session}` } })).status === 200;
  const sessions = [];
  for (const [login, carried] of [['ann'], ['ann'], ['ben'], ['ann', 0], ['ann', 2], ['ann', 0]]) {
    assert.equal(await signIn('203.0.113.7', server.github.token(login), sessions[carried]), 'session');
    sessions.push(signIn.session);
  }
  assert.deepEqual(await Promise.all(sessions.map(isValid)), [false, true, true, true, true, true]);
});

test('a sign-in is not counted as failed while GitHub does not answer, and its token is checked again', async (t) => {
  const { server, signIn, checks } = await signsIn(t);
  const token = server.github.token('ann', { scopes: undefined, down: true });
  for (let i = 0; i < 30; i++) assert.equal(await signIn('203.0.113.7', token), 'github');
  assert.equal(checks(), 30);
  assert.equal(await signIn('203.0.113.7', server.github.token('ann')), 'session');
});

test('a talk is reached only by the people with whom it is shared, in their role, and by nobody whose account is disabled', async (t) => {
  const store = new FileStore();
  const server = await syncServer(t, { adminExternalIds: ['local:head'] }, { store });
  const [ann, ben, cy] = [await server.person('ann'), await server.person('ben'), await server.person('cy')];
  const talk = await ann.create(DECK);
  await assert.rejects(ben.open(talk.id), code(404, 'not-found'));
  await assert.rejects(ann.open('A'.repeat(22)), code(404, 'not-found'));
  await assert.rejects(ann.request('GET', `talks/${talk.id}/parts/notes.png`), code(400, 'invalid'));
  await talk.share(ben.id, 'viewer', ben.key.publicKey);
  const seen = await ben.open(talk.id);
  assert.equal(seen.text, talk.text);
  assert.equal(seen.role, 'viewer');
  await assert.rejects(seen.write('comments', bytes('x')), code(403, 'forbidden'));
  edit(seen, `${seen.text}\n`);
  await assert.rejects(seen.sync(), code(403, 'forbidden'));
  await assert.rejects(seen.share(cy.id, 'editor', cy.key.publicKey), code(403, 'forbidden'));
  await assert.rejects(talk.share(ann.id, 'viewer', ann.key.publicKey), code(409, 'owner'));
  await assert.rejects(talk.share(999_999, 'viewer', ann.key.publicKey), code(404, 'not-found'));
  await talk.share(ben.id, 'editor', ben.key.publicKey);
  await settle(seen, talk);
  assert.equal(talk.text, seen.text);

  const web = (path, body, cookie = '') =>
    fetch(`${server.url}${path}`, {
      method: 'POST',
      headers: { cookie, origin: server.url, 'x-slides-app': '1', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const [cookie] = (await web('/api/auth/dev-login', { login: 'head', name: 'Head' })).headers.getSetCookie()[0].split(';');
  const inWeb = { provider: 'github', externalId: String(ben.id), login: 'ben', name: 'Ben', sessionTokenHash: 'ben', sessionExpiresAt: Infinity };
  const { user } = await store.authenticateOAuth(inWeb);
  const setStatus = async (status) => assert.equal((await web(`/api/admin/users/${user.id}/status`, { status }, cookie)).status, 200);
  const own = await ben.create(DECK);
  const waits = t.mock.method(SyncServer.prototype, 'changedIn');
  const waiting = assert.rejects(seen.receive(50_000));
  await until(() => waits.mock.callCount());
  await setStatus('disabled');
  await waiting;
  await assert.rejects(ben.talks(), code(401, 'signed-out'));
  await assert.rejects(SyncAccount.signIn(server.url, server.github.token('ben')), code(403, 'disabled'));
  assert.equal((await ann.talks()).length, 1);
  await setStatus('active');
  assert.deepEqual((await ben.talks()).map(({ id }) => id).sort(), [talk.id, own.id].sort());
  await SyncAccount.signIn(server.url, server.github.token('ben'));
  await settle(seen, talk);

  await talk.unshare(ben.id);
  await assert.rejects(seen.sync(), code(404, 'not-found'));
  assert.deepEqual((await ben.talks()).map(({ id }) => id), [own.id]);
});

test('a talk of another person is not taken over by its identifier', async (t) => {
  const server = await syncServer(t);
  const [ann, ben] = [await server.person('ann'), await server.person('ben')];
  const talk = await ann.create(DECK);
  await assert.rejects(
    ben.request('PUT', `talks/${talk.id}?deck=${talk.id}&file=${talk.id}`, undefined, { 'x-key': 'key', 'x-head': 'head' }),
    code(409, 'taken'),
  );
  assert.deepEqual(await ben.talks(), []);
});

test('the public key of an account is set once', async (t) => {
  const server = await syncServer(t);
  const ann = await server.person('ann');
  await ann.publish();
  const other = new SyncAccount({ url: server.url, session: ann.session, key: await PersonKey.make() });
  await assert.rejects(other.publish(), code(409, 'another-key'));
  assert.equal((await ann.account()).publicKey, ann.key.publicKey);
});

test('an edit does not wait for the server, and what was written without a connection is synced later', async (t) => {
  const server = await syncServer(t);
  const [first, second] = await together(await server.person('ann'), await server.person('ben'));
  await server.stop();
  edit(first, first.text.replace('Words of slide 0', 'Offline words'));
  assert.ok(first.text.includes('Offline words'));
  await assert.rejects(first.sync());
  edit(first, first.text.replace('Words of slide 1', 'More words'));
  edit(second, second.text.replace('Words of slide 2', 'Words of Ben'));
  await assert.rejects(second.sync());
  await server.start();
  await settle(first, second);
  assert.equal(first.text, second.text);
  for (const words of ['Offline words', 'More words', 'Words of Ben']) assert.equal(count(first.text, words), 1);
});

test('a change is given to a waiting device at once', { timeout: 60_000 }, async (t) => {
  const server = await syncServer(t);
  const [first, second] = await together(await server.person('ann'), await server.person('ben'));
  await settle(first, second);
  const wait = 20_000;
  const { setTimeout } = globalThis;
  t.mock.method(globalThis, 'setTimeout', (end, ms, ...rest) => setTimeout(end, ms === wait ? DAY : ms, ...rest));
  const waiting = second.receive(wait);
  edit(first, first.text.replace('Words of slide 0', 'New words'));
  await first.send();
  await waiting;
  assert.ok(second.text.includes('New words'));
});

test('two people who replace the same words at the same time have the words of one of them, and the words of the other are held for them', async (t) => {
  const server = await syncServer(t);
  const people = [await server.person('ann'), await server.person('ben')];
  for (const order of [
    [0, 1],
    [1, 0],
  ])
    for (const isReceived of [true, false]) {
      const talks = await together(...people);
      await settle(...talks);
      const words = ['Words of Ann', 'Words of Ben'];
      for (const [i, talk] of talks.entries()) {
        edit(talk, talk.text.replace('Words of slide 0', words[i]));
        edit(talk, talk.text.replace(`Slide ${i + 2}`, `Title ${i}`));
      }
      const [first, second] = order.map((i) => talks[i]);
      await first.send();
      await (isReceived ? second.receive() : second.send());
      await settle(first, second);
      const text = DECK.replace('Words of slide 0', words[order[0]]).replace('Slide 2', 'Title 0').replace('Slide 3', 'Title 1');
      for (const talk of [...talks, await people[0].open(first.id)]) assert.equal(talk.text, text);
      assert.deepEqual([first.asides.length, second.asides.map(({ base }) => base)], [0, [DECK]]);
      assert.ok(second.asides[0].mine.includes(words[order[1]]));
    }
});

test('several people type at the same time, and each word is in the talk of everybody once', async (t) => {
  const server = await syncServer(t);
  const people = [await server.person('ann'), await server.person('ben'), await server.person('cy')];
  for (const seed of [1, 2, 3, 4]) {
    const r = random(seed);
    const talks = await together(...people);
    for (const talk of talks) talk.foldAfter = 25;
    const words = [];
    for (let i = 0; i < 150; i++) {
      words.push(newWord());
      writeWord(talks[r.int(3)], r, words.at(-1));
      const steps = talks.filter(() => r.chance(0.4)).map((talk) => () => (r.chance(0.5) ? talk.send() : talk.sync()));
      if (r.chance(0.5)) await Promise.all(steps.map((step) => step()));
      else for (const step of steps) await step();
    }
    await settle(...talks);
    const opened = await people[0].open(talks[0].id);
    for (const talk of [...talks, opened]) assert.equal(talk.text, talks[0].text, `seed ${seed}`);
    assert.deepEqual(
      words.filter((word) => count(talks[0].text, word) !== 1),
      [],
      `seed ${seed}`,
    );
    const [{ n }] = rows(server, 'SELECT count(*) AS n FROM changes WHERE talk = ?', talks[0].id);
    assert.ok(n <= 75, `${n} changes are kept`);
  }
});

test('a device that was away while changes were removed loses nothing', async (t) => {
  const server = await syncServer(t);
  const [first, second] = await together(await server.person('ann'), await server.person('ben'));
  first.foldAfter = 10;
  await settle(first, second);
  edit(second, second.text.replace('Words of slide 5', 'Words from the plane'));
  for (let i = 0; i < 40; i++) {
    edit(first, first.text.replace('.</p>', ` w${i}.</p>`));
    await first.sync();
  }
  await settle(first, second);
  assert.equal(first.text, second.text);
  assert.equal(count(first.text, 'Words from the plane'), 1);
  for (let i = 0; i < 40; i++) assert.match(first.text, new RegExp(` w${i}[ .]`));
  assert.deepEqual(second.asides, []);
});

test('a change whose answer was lost is sent again, and is in the talk once', async (t) => {
  const server = await syncServer(t);
  const link = connection();
  const [first, second] = await together(await server.person('ann', link), await server.person('ben'));
  edit(first, first.text.replace('Words of slide 0', 'Words sent twice'));
  link.lost = /./;
  await assert.rejects(first.send());
  link.lost = null;
  assert.equal(await first.send(), true);
  assert.equal(await first.send(), false);
  await settle(first, second);
  assert.equal(count(second.text, 'Words sent twice'), 1);
  assert.equal(rows(server, 'SELECT * FROM changes').length, 1);
});

test('a change with an older base is stored after another device could not write the talk as a whole', async (t) => {
  const server = await syncServer(t);
  let broken = false;
  const unreliable = (url, init) =>
    broken && init.method === 'PUT' && url.includes('/parts/') ? Promise.reject(new TypeError('fetch failed')) : fetch(url, init);
  const [first, second] = await together(await server.person('ann', { fetch: unreliable }), await server.person('ben'));
  await settle(first, second);
  first.foldAfter = 1;
  broken = true;
  edit(first, first.text.replace('Words of slide 0', 'Words of Ann'));
  await assert.rejects(first.sync(), /fetch failed/);
  broken = false;
  edit(second, second.text.replace('Words of slide 1', 'Words of Ben'));
  assert.equal(await second.send(), true);
  await settle(first, second);
  assert.equal(first.text, DECK.replace('Words of slide 0', 'Words of Ann').replace('Words of slide 1', 'Words of Ben'));
  assert.equal(first.text, second.text);
});

for (const stored of [true, false]) {
  test(`a change that was ${stored ? 'stored without an answer' : 'not stored'} is in the talk once after its row could have been removed by two folds`, async (t) => {
    const server = await syncServer(t);
    const link = connection();
    const [first, second] = await together(
      await server.person(
        'ann',
        stored ? link : { fetch: async (...request) => (link.lost ? Promise.reject(new TypeError('fetch failed')) : fetch(...request)) },
      ),
      await server.person('ben'),
    );
    second.foldAfter = 10;
    edit(first, first.text.replace('Words of slide 0', 'Words sent twice'));
    link.lost = /./;
    await assert.rejects(first.send());
    link.lost = null;
    for (let i = 0; i < 30; i++) {
      edit(second, second.text.replace('.</p>', ` w${i}.</p>`));
      await second.sync();
    }
    assert.equal(rows(server, 'SELECT * FROM changes WHERE n <= 10').length, 0);
    await settle(first, second);
    assert.equal(first.text, second.text);
    const words = Array.from({ length: 30 }, (_, i) => ` w${i}`).join('');
    assert.equal(first.text, DECK.replace('Words of slide 0', `Words sent twice${words}`));
  });
}

test('an agent that saves a text it read earlier does not remove the edits of others (#940)', async (t) => {
  const server = await syncServer(t);
  const [first, second] = await together(await server.person('ann'), await server.person('ben'));
  const earlier = new EarlierTexts(first.text);
  const read = first.text;
  for (let i = 0; i < 5; i++) {
    edit(second, second.text.replace(`Words of slide ${i}`, `Edit ${i} of Ben`));
    await settle(first, second);
    earlier.remember(first.text);
  }
  const saved = read.replace('Words of slide 5', 'Words of the agent');
  const search = earlier.nearest(saved);
  let step = search.next();
  while (!step.done) step = search.next();
  edit(first, mergeTexts(step.value.text, first.text, saved));
  await settle(first, second);
  assert.equal(first.text, second.text);
  assert.ok(second.text.includes('Words of the agent'));
  for (let i = 0; i < 5; i++) assert.ok(second.text.includes(`Edit ${i} of Ben`));
});

test('every confirmed letter is in the talk after the server was killed (#941)', async (t) => {
  const server = await childServer(t);
  const { url, github } = server;
  const people = [await signedIn(url, github, 'ann'), await signedIn(url, github, 'ben')];
  let letters = 0;
  for (let round = 0; round < 3; round++) {
    const talks = await together(...people);
    const confirmed = [0, 0];
    const authors = talks.map(async (talk, author) => {
      for (let i = 1; ; i++) {
        edit(talk, talk.text.replace(`slide ${author}`, `slide ${author} ${'ab'[author]}${i}x`));
        try {
          if (await talk.send()) confirmed[author] = i;
          await talk.receive();
        } catch {
          return;
        }
      }
    });
    await until(() => Math.min(...confirmed) >= 10 * (round + 1));
    await server.kill();
    await Promise.all(authors);
    letters += confirmed[0] + confirmed[1];
    await server.start();
    assert.equal(server.url, url);
    const { text } = await people[0].open(talks[0].id);
    for (const author of [0, 1]) for (let i = 1; i <= confirmed[author]; i++) assert.ok(text.includes(`${'ab'[author]}${i}x`), `${'ab'[author]}${i}`);
    await settle(...talks);
    assert.equal(talks[0].text, talks[1].text);
  }
  t.diagnostic(`${letters} confirmed letters`);
});

test('no device has a change that the server lost when it was ended between the commit and the flush', { timeout: 60_000 }, async (t) => {
  const server = await childServer(t);
  const [ann, ben] = [await signedIn(server.url, server.github, 'ann'), await signedIn(server.url, server.github, 'ben')];
  const [first, second] = await together(ann, ben);
  await settle(first, second);
  server.copy();
  server.hold();
  const stored = () => rows(server, 'SELECT count(*) AS n FROM changes')[0].n;
  const before = stored();
  edit(first, first.text.replace('Words of slide 0', 'Words that were lost'));
  const answered = [];
  const asked = [
    ['the feed that waited', () => second.receive(20_000)],
    ['the author', () => first.send()],
  ].map(([who, ask]) => ask().then(() => answered.push(who)));
  await until(() => stored() > before);
  asked.push(ben.open(second.id).then(() => answered.push('a new device')));
  asked.push(second.receive().then(() => answered.push('a new feed')));
  await new Promise((next) => setTimeout(next, 300));
  assert.deepEqual(answered, []);
  const ended = Promise.allSettled(asked);
  await server.kill();
  await ended;
  assert.deepEqual(answered, []);
  assert.equal(second.text, DECK);
  assert.equal(first.unsent, true);
  server.putBack();
  await server.start();
  await settle(first, second);
  for (const talk of [first, second]) assert.equal(talk.text, DECK.replace('Words of slide 0', 'Words that were lost'));
});

test('the server stops at its start below the release of Node.js that package.json names, with one message', async () => {
  const { engines } = JSON.parse(readFileSync(join(REPO_ROOT, 'app', 'package.json'), 'utf8'));
  const [, major, minor] = /^>=(\d+)\.(\d+)\.0$/.exec(engines.node);
  const release = `${major}.${minor - 1}.9`;
  const older = `data:text/javascript,Object.defineProperty(process, 'versions', { value: { ...process.versions, node: '${release}' } })`;
  const child = spawn(
    process.execPath,
    ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', '--import', older, join(REPO_ROOT, 'app', 'server', 'main.ts')],
    { env: { PATH: process.env.PATH } },
  );
  let said = '';
  child.stderr.on('data', (data) => (said += data));
  const [status] = await once(child, 'close');
  assert.equal(status, 1);
  assert.equal(
    said,
    `The server of tycho.talk needs Node.js ${major}.${minor}.0 or later, and this is Node.js ${release}. Install a newer one from https://nodejs.org\n`,
  );
});

test('a change that cannot be opened is passed over by every device, and the edits after it are kept', async (t) => {
  const server = await syncServer(t);
  const ann = await server.person('ann');
  const [first, second] = await together(ann, await server.person('ben'));
  const { n } = parseVersion(first.version);
  await ann.request(
    'POST',
    `talks/${first.id}/changes?client=${toBase64Url(randomBytes(12))}&seq=1&base=${first.version}`,
    await (await TalkKey.make(first.id)).seal('change', bytes('[]')),
  );
  edit(second, second.text.replace('Words of slide 1', 'Words after it'));
  await settle(first, second);
  assert.equal(first.text, DECK.replace('Words of slide 1', 'Words after it'));
  assert.equal(second.text, first.text);
  assert.equal((await ann.open(first.id)).text, first.text);
  assert.equal(parseVersion(first.version).n, n + 2);
});

test('after an older copy was put back, every device has the text of the server, and keeps its own text beside it (#942)', async (t) => {
  const server = await syncServer(t);
  const [first, second] = await together(await server.person('ann'), await server.person('ben'));
  edit(first, first.text.replace('Words of slide 0', 'Words before the copy'));
  await settle(first, second);
  await first.write('comments', bytes('older comment'));
  const older = await server.copy();
  edit(second, second.text.replace('Words of slide 1', 'Words after the copy'));
  await settle(first, second);
  const { text } = first;
  await first.write('comments', bytes('newer comment'));
  const { version } = first.parts.get('comments');
  edit(second, second.text.replace('Words of slide 2', 'Words not yet sent'));
  const unsent = second.text;
  await server.putBack(older);
  await settle(first, second);
  for (const talk of [first, second])
    assert.equal(talk.text, DECK.replace('Words of slide 0', 'Words before the copy').replace('Words of slide 2', 'Words not yet sent'));
  assert.deepEqual(first.asides, [{ base: text, mine: text }]);
  assert.deepEqual(second.asides, [{ base: text, mine: unsent }]);
  assert.equal(first.knows(version), false);
  assert.equal(first.knows(first.parts.get('comments').version), true);
  await first.write('comments', bytes('newer comment'));
  await second.sync();
  assert.equal(textOf(await second.read('comments')), 'newer comment');
});

test('a change that was stored and is not in the older copy is sent again when its device has not received it', async (t) => {
  const server = await syncServer(t);
  const [first, second] = await together(await server.person('ann'), await server.person('ben'));
  await settle(first, second);
  const older = await server.copy();
  edit(first, first.text.replace('Words of slide 0', 'Words of Ann'));
  assert.equal(await first.send(), true);
  await server.putBack(older);
  await settle(first, second);
  for (const talk of [first, second]) assert.equal(talk.text, DECK.replace('Words of slide 0', 'Words of Ann'));
  assert.deepEqual(first.asides, []);
});

test('a device whose changes were all lost with an older copy has the text of the server and its own beside it', async (t) => {
  const server = await syncServer(t);
  const ann = await server.person('ann');
  const talk = await ann.create(DECK);
  const older = await server.copy();
  talk.foldAfter = 5;
  for (let i = 0; i < 12; i++) {
    edit(talk, DECK.replace('Words of slide 0', `Words ${i}`));
    await talk.sync();
  }
  const { text } = talk;
  await server.putBack(older);
  const other = await ann.open(talk.id);
  other.foldAfter = 5;
  for (let i = 0; i < 20; i++) {
    edit(other, other.text.replace('.</p>', ` v${i}.</p>`));
    await other.sync();
  }
  edit(talk, talk.text.replace('Words of slide 1', 'Words not yet sent'));
  await settle(talk, other);
  assert.equal(talk.text, other.text);
  assert.equal(count(talk.text, 'Words not yet sent'), 1);
  assert.equal(count(talk.text, 'Words 11'), 0);
  assert.deepEqual(talk.asides, [{ base: text, mine: text.replace('Words of slide 1', 'Words not yet sent') }]);
});

test('a viewer whose device is ahead of the server follows the text of the server', async (t) => {
  const server = await syncServer(t);
  const [ann, ben] = [await server.person('ann'), await server.person('ben')];
  const talk = await ann.create(DECK);
  await talk.share(ben.id, 'viewer', ben.key.publicKey);
  const older = await server.copy();
  const seen = await ben.open(talk.id);
  edit(talk, talk.text.replace('Words of slide 0', 'Words after the copy'));
  await talk.sync();
  await seen.receive();
  assert.ok(seen.text.includes('Words after the copy'));
  await server.putBack(older);
  await seen.receive();
  assert.equal(seen.text, DECK);
  edit(talk, talk.text.replace('Words of slide 1', 'Words of Ann'));
  await settle(talk);
  await seen.receive();
  assert.equal(seen.text, DECK.replace('Words of slide 1', 'Words of Ann'));
});

test('the desktop app does not open the store of the server', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tycho-talk-device-'));
  const { running } = await startDeviceServer({ dataDir, repoRoot: REPO_ROOT, userName: 'Ann', log: () => {} });
  t.after(async () => {
    await running.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  assert.equal(existsSync(join(dataDir, 'sync')), false);
});
