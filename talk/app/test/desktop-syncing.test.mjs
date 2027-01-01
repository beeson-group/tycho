import assert from 'node:assert/strict';
import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { SyncThread } from '../../desktop/sync-thread.ts';
import { copied, desktopOf, FAST, type, until } from './helpers/devices.mjs';
import { count, keychain, rows, statusOf, syncServer } from './helpers/sync.mjs';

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
  await signIn(first);
  await first.close();
  const answers = Promise.withResolvers();
  const again = await desktopOf(t, server, {
    dataDir: first.dataDir,
    keychain: { ...keychain, open: (sealed) => answers.promise.then(() => keychain.open(sealed)) },
  });
  assert.deepEqual([(await again.me()).signedIn, (await again.me()).user.name, (await again.list()).arriving], [true, 'ann Example', true]);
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
  assert.deepEqual([(await desktop.me()).signedIn, desktop.shown], [false, 0]);
  server.github.browser.denies = false;
  await signIn(desktop);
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
