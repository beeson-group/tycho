import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { SyncThread } from '../../desktop/sync-thread.ts';
import { desktopOf, FAST, until } from './helpers/devices.mjs';
import { keychain, statusOf, syncServer } from './helpers/sync.mjs';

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
