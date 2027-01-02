import assert from 'node:assert/strict';
import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { SyncServer } from '../server/sync.ts';
import { copied, desktopOf, FAST, retitle, type, until } from './helpers/devices.mjs';
import { count, rows, signedIn, statusOf, syncServer } from './helpers/sync.mjs';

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
