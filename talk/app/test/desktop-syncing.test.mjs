import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { LARGE } from '../../desktop/sync-files.ts';
import { SyncThread } from '../../desktop/sync-thread.ts';
import { SyncAccount, SyncError } from '../../src/sync/talk.ts';
import { SyncServer } from '../server/sync.ts';
import { copied, desktopOf, FAST, retitle, type, until } from './helpers/devices.mjs';
import { appWith, count, edit, keychain, rows, signedIn, statusOf, syncServer } from './helpers/sync.mjs';

const signIn = async (desktop) => {
  await desktop.ask('/api/device/sign-in', 'POST');
  await until(async () => (await desktop.me()).signedIn, `the sign-in: ${desktop.logs.join('\n')}`);
};

test('a person signs in on two devices, has all talks on both, and keeps them after Sign Out', async (t) => {
  const server = await syncServer(t);
  const [a, b] = [await desktopOf(t, server), await desktopOf(t, server)];
  await a.ask('/api/projects', 'POST', { title: 'Before' });
  const before = await a.me();
  assert.deepEqual([before.signedIn, before.user.name, before.user.avatarUrl], [false, 'Device', undefined]);
  assert.ok(!(await a.list()).arriving);
  await signIn(a);
  const { user } = await a.me();
  assert.deepEqual([user.id, user.name, user.email], [before.user.id, 'ann Example', 'ann@example.org']);
  await until(() => a.shown === 1, 'the window to be displayed');
  await signIn(b);
  await until(async () => (await b.titles()).includes('Before'), 'the talk of the other device');
  await until(async () => !(await b.list()).arriving, 'the end of the arrival');
  await b.ask('/api/projects', 'POST', { title: 'After' });
  await until(async () => (await a.titles()).length === 2, 'the talk of the second device');

  await a.ask('/api/device/sign-out', 'POST');
  const after = await a.me();
  assert.deepEqual([after.signedIn, after.user.name, after.user.email, after.user.avatarUrl], [false, 'Device', undefined, undefined]);
  assert.deepEqual(await a.titles(), ['After', 'Before']);
  assert.equal(existsSync(join(a.dataDir, 'account')), false);
  assert.equal((await a.list()).arriving, false);
  await b.ask('/api/projects', 'POST', { title: 'Alone' });
  await until(() => b.isSettled(), 'the third talk to be sent');
  assert.equal(a.syncing.sync, null);
  assert.deepEqual(await a.titles(), ['After', 'Before']);
  assert.deepEqual([...a.logs, ...b.logs], []);
});

test('the account is displayed from the first request after a restart, before the keychain answers', async (t) => {
  const server = await syncServer(t);
  const first = await desktopOf(t, server);
  await first.ask('/api/projects', 'POST', { title: 'Sent' });
  await signIn(first);
  await until(async () => first.isSettled() && !(await first.marks()).Sent, 'the talk to be sent');
  await first.close();
  const answers = Promise.withResolvers();
  const again = await desktopOf(t, server, {
    dataDir: first.dataDir,
    keychain: { ...keychain, open: (sealed) => answers.promise.then(() => keychain.open(sealed)) },
  });
  assert.deepEqual([(await again.me()).signedIn, (await again.me()).user.name, (await again.list()).arriving], [true, 'ann Example', true]);
  assert.deepEqual(await again.marks(), { Sent: undefined });
  answers.resolve();
  await until(async () => !(await again.list()).arriving, 'the end of the arrival');
  await again.close();

  const broken = await desktopOf(t, server, {
    dataDir: first.dataDir,
    keychain: { ...keychain, open: async () => Promise.reject(new Error('the keychain is locked')) },
  });
  await broken.starting;
  assert.deepEqual([(await broken.me()).signedIn, (await broken.me()).user.name], [false, 'Device']);
  assert.match(broken.logs.join(), /the keychain is locked/);
});

test('a sign-in that is refused in the browser changes nothing, and the next one works', async (t) => {
  const server = await syncServer(t);
  const desktop = await desktopOf(t, server);
  server.github.browser.denies = true;
  await desktop.ask('/api/device/sign-in', 'POST');
  await until(() => desktop.logs.length, 'the refusal');
  assert.match(desktop.logs[0], /the sign-in was not finished: .*access_denied/);
  assert.deepEqual([(await desktop.me()).signedIn, desktop.shown, desktop.failed], [false, 0, [true]]);
  server.github.browser.denies = false;
  await signIn(desktop);
  assert.deepEqual(desktop.failed, [true]);
});

test('a sign-in that is not finished in time has failed, and one that is replaced or ends with the app has not', async (t) => {
  const server = await syncServer(t);
  const late = await desktopOf(t, server, { openBrowser: () => {}, patience: 1 });
  await late.ask('/api/device/sign-in', 'POST');
  await until(() => late.failed.length, 'the end of the time');
  assert.deepEqual(late.failed, [false]);

  const opened = [];
  const desktop = await desktopOf(t, server, { openBrowser: (url) => opened.push(url) });
  for (const n of [1, 2]) {
    await desktop.ask('/api/device/sign-in', 'POST');
    await until(() => opened.length === n, 'the page of GitHub');
  }
  await until(() => desktop.logs.length, 'the end of the first sign-in');
  await desktop.close();
  await until(() => desktop.logs.length === 2, 'the end of the second sign-in');
  assert.deepEqual(desktop.failed, []);
});

test('the device server goes on after a visit with a broken address', async (t) => {
  const server = await syncServer(t);
  const opened = [];
  const desktop = await desktopOf(t, server, { openBrowser: (url) => opened.push(url) });
  await desktop.ask('/api/device/sign-in', 'POST');
  await until(() => opened.length, 'the page of GitHub');
  assert.equal(await statusOf(new URL(opened[0]).searchParams.get('redirect_uri'), '//['), 400);
  assert.equal((await desktop.me()).signedIn, false);
  await fetch(opened[0]);
  await until(async () => (await desktop.me()).signedIn, 'the sign-in');
});

test('the sync begins again when its thread ends', async (t) => {
  const server = await syncServer(t);
  const [a, b] = [await desktopOf(t, server), await desktopOf(t, server)];
  await signIn(a);
  await signIn(b);
  await until(async () => !(await a.list()).arriving, 'the first round');
  await a.syncing.sync.thread.worker.terminate();
  await b.ask('/api/projects', 'POST', { title: 'Later' });
  await until(async () => (await a.titles()).includes('Later'), 'the talk after the restart of the thread');
});

test('the sync waits twice as long after each end of its thread, and not after a sync that ended well', async (t) => {
  const all = [7, 14, 28, 41];
  const waits = [];
  const wait = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (work, ms, ...more) => (all.includes(ms) && waits.push(ms), wait(work, ms, ...more)));
  let ends = true;
  const { call } = SyncThread.prototype;
  t.mock.method(SyncThread.prototype, 'call', function (name, given) {
    if (ends && name === 'open') void this.worker.terminate();
    return call.call(this, name, given);
  });
  const server = await syncServer(t);
  const desktop = await desktopOf(t, server, { times: { ...FAST, opened: 211, again: all[0], most: all.at(-1) } });
  const { project } = await desktop.ask('/api/projects', 'POST', { title: 'Open' });
  await signIn(desktop);
  await desktop.running.pool.get(project.id, project.slug, project.themeVersion);
  await until(() => waits.length >= 5, 'the sync to begin again and again');
  ends = false;
  assert.deepEqual(waits.slice(0, 5), [...all, 41]);
  await until(() => !desktop.syncing.wait, 'a sync that ends well');
  waits.length = 0;
  await desktop.syncing.sync.thread.worker.terminate();
  await until(() => waits.length, 'the next begin');
  assert.deepEqual(waits, all.slice(0, 1));
});

const recordOf = ({ store }, title) => store.records().find((record) => record.title === title);
const openIn = (desktop, title) => {
  const { id, slug, themeVersion } = recordOf(desktop, title);
  return desktop.running.pool.get(id, slug, themeVersion);
};
const fileIn = (desktop, title) => readFileSync(join(desktop.device.dirOf(recordOf(desktop, title).id), 'index.html'), 'utf8');

async function twoDesktops(t, titles, options = {}) {
  const server = await syncServer(t);
  const a = await desktopOf(t, server, { times: { ...FAST, ...options } });
  for (const title of titles) await a.ask('/api/projects', 'POST', { title });
  await signIn(a);
  await until(() => a.isSettled(), 'the talks to be sent');
  const b = await desktopOf(t, server);
  await signIn(b);
  await until(() => titles.every((title) => recordOf(b, title)) && b.isSettled(), 'the talks on the second device');
  const startAgain = async (desktop, isKilled) => {
    const { dataDir } = desktop;
    const copy = `${dataDir}-copy`;
    if (isKilled) copied(dataDir, copy);
    await desktop.close();
    if (isKilled) {
      rmSync(dataDir, { recursive: true });
      renameSync(copy, dataDir);
    }
    return desktopOf(t, server, { dataDir, times: { ...FAST, ...options } });
  };
  return { server, a, b, startAgain };
}

for (const [how, isKilled] of [
  ['quits', false],
  ['is killed', true],
])
  test(`edits of a time without the server are on the server and on a second device after the app ${how} twice, each of them once`, async (t) => {
    const titles = ['Open', 'Closed'];
    const { server, a, b, startAgain } = await twoDesktops(t, titles);
    await server.stop();
    const words = [];
    const write = (session, word, before) => (type(session, ` ${word}`, before), words.push(` ${word}`));
    for (const title of titles) {
      const [here, there] = [await openIn(a, title), await openIn(b, title)];
      for (let i = 0; i < 4; i++) {
        write(here, `a${title}${i}`, i % 2 ? '</h1>' : '</p>');
        write(there, `b${title}${i}`);
      }
    }
    await until(() => a.logs.length && b.logs.length, 'both devices to miss the server');
    const second = await startAgain(a, isKilled);
    write(await openIn(second, 'Open'), 'aOpenAgain');
    const third = await startAgain(second, isKilled);
    const open = await openIn(third, 'Open');
    await server.start();
    const isWhole = (title) => (text) => words.every((word) => count(text, word) === (word.slice(2).startsWith(title) ? 1 : 0));
    const isOn = (desktop) => titles.every((title) => isWhole(title)(fileIn(desktop, title)));
    await until(() => isOn(third) && isOn(b), 'the words on both devices');
    assert.ok(isWhole('Open')(open.authority.text));
    const c = await desktopOf(t, server);
    await signIn(c);
    await until(() => titles.every((title) => recordOf(c, title)), 'the talks on a new device');
    await until(() => isOn(c), 'the words on a new device');
    assert.equal(rows(server, 'SELECT id FROM talks').length, 2);
  });

test('an edit that was only in the journal when the app was killed is sent after the next start, also while the talk stays closed', async (t) => {
  const { a, b, startAgain } = await twoDesktops(t, ['Quick'], { opened: 60_000, walk: 3_600_000 });
  type(await openIn(a, 'Quick'), ' quick');
  await startAgain(a, true);
  await until(() => fileIn(b, 'Quick').includes(' quick'), 'the edit on the second device');
});

test('after a conflict the text of the device is kept over a Sign Out and a restart, until it is removed', async (t) => {
  const { server, a, b, startAgain } = await twoDesktops(t, ['Both']);
  const { id } = recordOf(b, 'Both');
  await b.ask('/api/device/sign-out', 'POST');
  const sent = () => rows(server, 'SELECT n FROM talks')[0].n;
  const before = sent();
  retitle(await openIn(a, 'Both'), 'One title');
  await until(() => sent() > before, 'the title on the server');
  const session = await openIn(b, 'Both');
  retitle(session, 'Another title');
  await signIn(b);
  await until(() => session.authority.text.includes('One title'), 'the title of the other device');
  await until(() => b.syncing.asides(id).length, 'the kept text');
  const kept = b.syncing.asides(id);
  assert.deepEqual([kept.length, kept[0].mine.includes('Another title'), kept[0].base.includes('Another title')], [1, true, false]);
  await b.ask('/api/device/sign-out', 'POST');
  assert.deepEqual(b.syncing.asides(id), kept);
  const second = await startAgain(b, true);
  assert.deepEqual(second.syncing.asides(id), kept);
  second.syncing.removeAside(id, kept[0].id);
  const third = await startAgain(second, false);
  assert.deepEqual(third.syncing.asides(id), []);
  assert.equal(existsSync(join(third.dataDir, 'synced', kept[0].id)), false);
});

for (const isOpen of [true, false])
  test(`of two edits without the server, only the one with a conflict is set aside, in ${isOpen ? 'an open' : 'a closed'} talk after a restart`, async (t) => {
    const { server, a, b, startAgain } = await twoDesktops(t, ['Both']);
    const { id } = recordOf(b, 'Both');
    await b.ask('/api/device/sign-out', 'POST');
    const sent = () => rows(server, 'SELECT n FROM talks')[0].n;
    const before = sent();
    retitle(await openIn(a, 'Both'), 'One title');
    await until(() => sent() > before, 'the title on the server');
    const session = await openIn(b, 'Both');
    retitle(session, 'Another title');
    for (const letter of ' typed') type(session, letter, '</p>');
    const again = await startAgain(b, true);
    if (isOpen) await openIn(again, 'Both');
    await signIn(again);
    await until(() => again.syncing.asides(id).length, 'the kept text');
    await until(() => fileIn(a, 'Both').includes(' typed</p>'), 'the letters on the other device');
    const asides = again.syncing.asides(id);
    assert.deepEqual([asides.length, asides[0].mine.includes('Another title')], [1, true]);
    for (const desktop of [a, again]) assert.ok(fileIn(desktop, 'Both').includes('<h1>One title</h1>'));
  });

test('an edit that the server refuses is taken out of the open talk, and its text is kept, also after a restart', async (t) => {
  const { server, a, b, startAgain } = await twoDesktops(t, ['Open']);
  const { id } = recordOf(a, 'Open');
  let isRefused = true;
  const { handle } = SyncServer.prototype;
  t.mock.method(SyncServer.prototype, 'handle', async function (req, res, url) {
    if (!isRefused || req.method !== 'POST' || !url.pathname.endsWith('/changes')) return handle.call(this, req, res, url);
    req.resume();
    res.writeHead(413, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 'too-large', error: 'too large' }));
  });
  const session = await openIn(a, 'Open');
  type(session, ' refused');
  await until(() => a.syncing.asides(id).length, 'the kept text');
  const kept = a.syncing.asides(id);
  assert.deepEqual([kept.length, kept[0].mine.includes(' refused'), kept[0].base.includes(' refused')], [1, true, false]);
  await until(() => !session.authority.text.includes(' refused'), 'the edit to be taken out');
  isRefused = false;
  type(session, ' later');
  await until(() => fileIn(b, 'Open').includes(' later'), 'the next edit on the second device');
  assert.ok(!fileIn(b, 'Open').includes(' refused'));
  await until(async () => !(await a.marks()).Open, 'the mark to be gone');
  const again = await startAgain(a, true);
  assert.deepEqual(again.syncing.asides(id), kept);
  assert.ok(!(await openIn(again, 'Open')).authority.text.includes(' refused'));
});

test('an edit is sent without the browser after the answer to a renewal was lost', async (t) => {
  const server = await syncServer(t);
  let [opened, renewals] = [0, 0];
  const { fetch } = globalThis;
  const a = await desktopOf(t, server, { openBrowser: (url) => (opened++, void fetch(url).then((page) => page.text())) });
  await a.ask('/api/projects', 'POST', { title: 'Edited' });
  await signIn(a);
  await until(() => a.isSettled(), 'the talk to be sent');
  t.mock.method(globalThis, 'fetch', async (...request) => {
    const answer = await fetch(...request);
    if (`${request[0]}`.endsWith('/sign-in') && !renewals++) throw new TypeError('fetch failed');
    return answer;
  });
  const sent = () => rows(server, 'SELECT n FROM talks')[0].n;
  const before = sent();
  rows(server, 'DELETE FROM sessions');
  type(await openIn(a, 'Edited'), ' typed');
  await until(() => sent() > before, 'the edit on the server');
  assert.deepEqual([opened, renewals, (await a.me()).signedIn], [1, 2, true]);
});

test('a talk with edits that were not sent has the mark of the device while the server is not reached, also after a restart', async (t) => {
  const { server, a, startAgain } = await twoDesktops(t, ['Edited', 'Other']);
  const session = await openIn(a, 'Edited');
  const sent = () => rows(server, 'SELECT max(n) AS n FROM talks')[0].n;
  const before = sent();
  type(session, ' sent');
  await until(() => sent() > before, 'the word on the server');
  assert.deepEqual(await a.marks(), { Edited: undefined, Other: undefined });
  const told = [];
  a.syncing.options.onNews = () => told.push(a.syncing.mark(recordOf(a, 'Edited').id));
  await server.stop();
  type(session, ' alone');
  await until(async () => (await a.marks()).Edited === 'device', 'the mark of the edit');
  await until(() => told.at(-1) === 'device', 'the home page to be told');
  assert.deepEqual(await a.marks(), { Edited: 'device', Other: undefined });
  const again = await startAgain(a, true);
  assert.deepEqual(await again.marks(), { Edited: 'device', Other: undefined });
  const { news } = again;
  await server.start();
  await until(async () => !(await again.marks()).Edited, 'the edit to be sent');
  await until(() => again.news > news, 'the home page to be told');
  assert.deepEqual(await again.marks(), { Edited: undefined, Other: undefined });
});

for (const isOpen of [false, true])
  test(`${isOpen ? 'an open' : 'a closed'} talk with edits that were not sent has the mark of the device while the server answers only for the others`, async (t) => {
    const { a } = await twoDesktops(t, ['Edited', 'Other']);
    const { id } = recordOf(a, 'Edited');
    const told = [];
    a.syncing.options.onNews = () => told.push(a.syncing.mark(id));
    const session = await openIn(a, 'Edited');
    let [isDown, rounds] = [true, 0];
    const { call } = SyncThread.prototype;
    t.mock.method(SyncThread.prototype, 'call', function (name, given) {
      if (isDown && given.project === id && ['send', 'sync'].includes(name)) return Promise.reject(new SyncError(503, 'failed', 'the server is busy'));
      return call.call(this, name, given);
    });
    const { talks } = SyncAccount.prototype;
    t.mock.method(SyncAccount.prototype, 'talks', function () {
      if (this === a.syncing.account.current) rounds++;
      return talks.call(this);
    });
    type(session, ' alone');
    if (!isOpen) await a.running.pool.evict(id);
    await until(() => a.logs.some((line) => line.includes('the server is busy')), 'the talk to be refused');
    rounds = 0;
    await until(() => {
      assert.equal(a.syncing.mark(id), 'device', `after ${rounds} rounds`);
      return rounds > 3;
    }, 'some rounds');
    await until(() => told.at(-1) === 'device', 'the home page to be told of the mark');
    assert.deepEqual(await a.marks(), { Edited: 'device', Other: undefined });
    isDown = false;
    await until(() => !a.syncing.mark(id), 'the edit to be sent');
    await until(() => told.at(-1) === undefined, 'the home page to be told that the mark is gone');
  });

test('news are told at most once a second, and the last of them is not lost', async (t) => {
  const server = await syncServer(t);
  const desktop = await desktopOf(t, server);
  await signIn(desktop);
  await until(() => desktop.news > 0, 'the news');
  const { news } = desktop;
  for (let i = 0; i < 20; i++) desktop.syncing.tell();
  assert.ok(desktop.news <= news + 1);
  await until(() => desktop.news > news, 'the news that were held back');
});

const sendsFilm = (t) => {
  const { promise, resolve } = Promise.withResolvers();
  const { call } = SyncThread.prototype;
  t.mock.method(SyncThread.prototype, 'call', async function (name, given) {
    if (name === 'write' && given.name === 'files/film.mp4') await promise;
    return call.call(this, name, given);
  });
  return resolve;
};
const addFilm = (desktop, title) => writeFileSync(join(desktop.device.dirOf(recordOf(desktop, title).id), 'film.mp4'), randomBytes(LARGE + 1));

for (const isOpen of [false, true])
  test(`${isOpen ? 'an open' : 'a closed'} talk has the mark of the device until all of it is on the server, and again after Sign Out`, async (t) => {
    const send = sendsFilm(t);
    const server = await syncServer(t);
    const [a, b] = [await desktopOf(t, server), await desktopOf(t, server)];
    for (const title of ['Small', 'Large']) await a.ask('/api/projects', 'POST', { title });
    addFilm(a, 'Large');
    if (isOpen) for (const title of ['Small', 'Large']) await openIn(a, title);
    assert.deepEqual(await a.marks(), { Small: 'device', Large: 'device' });
    await signIn(a);
    await signIn(b);
    await until(() => recordOf(b, 'Large'), 'the text of the large talk on the second device');
    await until(async () => !(await a.marks()).Small, 'the small talk to be sent');
    assert.equal((await a.marks()).Large, 'device');
    const { news } = a;
    send();
    await until(async () => !(await a.marks()).Large, 'the film to be sent');
    await until(() => a.news > news, 'the home page to be told');
    await until(async () => Object.values(await b.marks()).join('') === '', 'both talks without a mark on the second device');
    await a.ask('/api/device/sign-out', 'POST');
    assert.deepEqual(await a.marks(), { Small: 'device', Large: 'device' });
  });

test('a talk that does not fit has the mark of a full storage until it fits, also without the server and after a restart', async (t) => {
  const server = await syncServer(t, { adminExternalIds: ['github:1001'] });
  const a = await desktopOf(t, server);
  await a.ask('/api/projects', 'POST', { title: 'Fits' });
  await signIn(a);
  await until(async () => !(await a.marks()).Fits, 'the first talk to be sent');
  const admin = await server.person('ben');
  assert.equal(admin.id, 1001);
  const [{ id, used, max }] = rows(server, "SELECT id, used, max FROM accounts WHERE login = 'ann'");
  await admin.setLimit(id, used + 20_000);
  const session = await openIn(a, 'Fits');
  addFilm(a, 'Fits');
  const { news } = a;
  await until(async () => (await a.marks()).Fits === 'full', 'the mark of an open talk');
  await until(() => a.news > news, 'the home page to be told');
  const sent = () => rows(server, 'SELECT n FROM talks')[0].n;
  const before = sent();
  type(session, ' more');
  await until(() => sent() > before, 'the word on the server');
  assert.equal((await a.marks()).Fits, 'full');
  await server.stop();
  await a.close();
  const again = await desktopOf(t, server, { dataDir: a.dataDir });
  assert.deepEqual(await again.marks(), { Fits: 'full' });
  await server.start();
  await until(() => again.logs.some((line) => line.includes('is full')), 'the closed talk to be refused');
  assert.deepEqual(await again.marks(), { Fits: 'full' });
  await admin.setLimit(id, max);
  await until(async () => !(await again.marks()).Fits, 'the film to be sent');
});

test('a talk that a newer version of the app wrote has the mark of an update until the app is updated, also without the server', async (t) => {
  const newer = await appWith(t, { 'sync/protocol.ts': ['FORMAT = 1', 'FORMAT = 2'] });
  const server = await syncServer(t, {}, { start: newer.start });
  const a = await desktopOf(t, server);
  for (const title of ['Newer', 'Other']) await a.ask('/api/projects', 'POST', { title });
  await signIn(a);
  await until(async () => Object.values(await a.marks()).join('') === '', 'both talks to be sent');
  const [{ files }] = server.github.gists.values();
  const key = await newer.PersonKey.from(files['tycho.talk.key.json'].content);
  const ann = await signedIn(server.url, server.github, 'ann', { app: { ...newer, PersonKey: { make: async () => key } } });
  const { id } = a.syncing.sync.synced.row(recordOf(a, 'Newer').id);
  const talk = await ann.open(id);
  const { news } = a;
  edit(talk, talk.text.replace('</h1>', ' newer</h1>'));
  await talk.sync();
  await until(async () => (await a.marks()).Newer === 'update', 'the mark of the newer talk');
  await until(() => a.news > news, 'the home page to be told');
  assert.deepEqual(await a.marks(), { Newer: 'update', Other: undefined });
  const folder = (title) => a.device.dirOf(recordOf(a, title).id);
  assert.deepEqual(await a.ask('/api/device/open', 'POST', { folder: folder('Newer') }), { id: recordOf(a, 'Newer').id, mark: 'update' });
  assert.deepEqual(await a.ask('/api/device/open', 'POST', { folder: folder('Other') }), { id: recordOf(a, 'Other').id });

  await server.stop();
  await a.close();
  const again = await desktopOf(t, server, { dataDir: a.dataDir });
  assert.deepEqual(await again.marks(), { Newer: 'update', Other: undefined });
  again.syncing.synced.change(recordOf(again, 'Newer').id, { refused: { mark: 'update', format: 0 } });
  assert.deepEqual(await again.marks(), { Newer: undefined, Other: undefined });
});
