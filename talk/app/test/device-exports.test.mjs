import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { launch } from '../../scripts/chrome.mjs';
import { withoutEncoder } from '../../test/helpers/without-encoder.mjs';
import { deliver } from '../server/deliver.ts';
import { startDeviceServer } from '../server/device-server.ts';
import { LEFT_OUT, leftOutOf } from '../../src/left-out.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');

const folder = (t) => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-device-exports-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

async function boot(t, { html, ...options } = {}) {
  const dir = folder(t);
  const [dataDir, place] = [join(dir, 'data'), join(dir, 'place')];
  mkdirSync(place);
  const { running, origin, key, session } = await startDeviceServer({ dataDir, repoRoot: REPO_ROOT, userName: 'Ann', log: () => {}, ...options });
  let closed;
  const close = () => (closed ??= running.close());
  t.after(close);
  const { host, port } = new URL(origin);
  const ask = async (path, body) => {
    const headers = { host, origin, 'x-slides-app': '1', 'x-tycho-app': key, cookie: `slides_session=${session}`, 'content-type': 'application/json' };
    const answer = await fetch(`http://127.0.0.1:${port}${path}`, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) });
    return { status: answer.status, ...(await answer.json()) };
  };
  const { project } = await ask('/api/projects', { title: 'Low Energy', template: 'blank' });
  if (html) writeFileSync(join(dataDir, 'talks', 'talk-low-energy', 'index.html'), html);
  const exportsOf = `/api/projects/${project.id}/exports`;
  const start = (body) => ask(exportsOf, { mode: 'dark', ...body });
  const jobOf = async (id) => (await ask(exportsOf)).jobs.find((job) => job.id === id);
  const until = async (id, states, limit = 90_000) => {
    for (const end = Date.now() + limit; ; await new Promise((done) => setTimeout(done, 50))) {
      const job = await jobOf(id);
      if (states.includes(job.status)) return job;
      assert.ok(Date.now() < end, `the export is still ${job.status}`);
    }
  };
  const left = () => (existsSync(join(dataDir, 'exports')) ? readdirSync(join(dataDir, 'exports')) : []);
  return { start, until, close, left, place, dataDir, store: running.store, verifier: running.verifier };
}

const DONE = ['done', 'expired', 'failed'];
const SENTENCE = 'Some of the media could not be exported.';
const DISK_FULL = 'There is not enough disk space.';
const fullDisk = () => Promise.reject(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }));

test('an export on the device is written to the chosen place, and nothing is left in the data folder', { timeout: 120_000 }, async (t) => {
  const { start, until, left, place } = await boot(t);
  const to = join(place, 'Low Energy.pdf');
  writeFileSync(to, 'an earlier export');
  const { status, job } = await start({ format: 'pdf', to });
  assert.equal(status, 202);
  const { error } = await until(job.id, DONE);
  assert.equal(error, undefined);
  assert.equal(readFileSync(to).subarray(0, 5).toString(), '%PDF-');
  assert.deepEqual(readdirSync(place), ['Low Energy.pdf']);
  assert.deepEqual(left(), []);
});

test('an export is not written to a place that is no full path, or whose extension is not the one of the format', async (t) => {
  const { start, place, left } = await boot(t);
  for (const name of ['Low Energy.pptx', 'Low Energy', 'index.html', '.pdf']) assert.equal((await start({ format: 'pdf', to: join(place, name) })).status, 400, name);
  assert.deepEqual(left(), []);
  assert.equal((await start({ format: 'pdf', to: 'Low Energy.pdf' })).status, 400);
  assert.equal((await start({ format: 'zip', to: join(place, 'Low Energy.zip') })).status, 400);
});

test('an export into a folder that is gone or cannot be written fails at once, with the error of the system', async (t) => {
  let launched = 0;
  const { start, place } = await boot(t, { launchExport: async (options) => (launched++, launch(options)) });
  const gone = await start({ format: 'pdf', to: join(place, 'gone', 'Low Energy.pdf') });
  assert.equal(gone.status, 400);
  assert.match(gone.error, /ENOENT/);
  if (process.platform !== 'win32') {
    const locked = join(place, 'locked');
    mkdirSync(locked, { mode: 0o500 });
    const refused = await start({ format: 'pdf', to: join(locked, 'Low Energy.pdf') });
    assert.equal(refused.status, 400);
    assert.match(refused.error, /EACCES/);
  }
  assert.equal(launched, 0);
});

test('an export whose chosen folder is removed while it is made fails, and leaves no file behind', { timeout: 120_000 }, async (t) => {
  const { start, until, left, place } = await boot(t);
  const folder = join(place, 'removed');
  mkdirSync(folder);
  const { job } = await start({ format: 'pdf', to: join(folder, 'Low Energy.pdf') });
  rmSync(folder, { recursive: true });
  const { status, error } = await until(job.id, DONE);
  assert.equal(status, 'failed');
  assert.match(error, /ENOENT/);
  assert.deepEqual(readdirSync(place), []);
  assert.deepEqual(left(), []);
});

test('an export is stopped before the end of the app waits for anything else', { timeout: 60_000 }, async (t) => {
  const launched = Promise.withResolvers();
  const stopped = Promise.withResolvers();
  let isStopped = false;
  const launchExport = async (options) => {
    const browser = await launch(options);
    const close = browser.close.bind(browser);
    browser.close = () => ((isStopped = true), stopped.resolve(), close());
    browser.newPage = () => (launched.resolve(), stopped.promise.then(() => Promise.reject(new Error('the browser was closed'))));
    return browser;
  };
  const { start, close, left, place, verifier } = await boot(t, { launchExport });
  const closeVerifier = verifier.close.bind(verifier);
  let isStoppedFirst;
  verifier.close = () => ((isStoppedFirst = isStopped), closeVerifier());
  await start({ format: 'pdf', to: join(place, 'Low Energy.pdf') });
  await launched.promise;
  await close();
  assert.ok(isStoppedFirst);
  assert.deepEqual([readdirSync(place), left()], [[], []]);
});

test('a PowerPoint export without an H.264 encoder is made without recordings, and its message says so', { timeout: 240_000 }, async (t) => {
  const { start, until, place } = await boot(t, { launchExport: withoutEncoder(launch) });
  const to = join(place, 'Low Energy.pptx');
  const { job } = await start({ format: 'pptx', to });
  const { status, error, message } = await until(job.id, DONE, 200_000);
  assert.notEqual(status, 'failed', error);
  assert.equal(message, `Ready to download. ${SENTENCE}`);
  const file = readFileSync(to);
  assert.equal(file.subarray(0, 2).toString(), 'PK');
  assert.equal(file.includes('.mp4'), false);
  assert.equal(file.includes('ppt/slides/slide1.xml'), true);
});

test('an export onto a full disk fails with one sentence, and the error of the system is in the log only', { timeout: 60_000 }, async (t) => {
  const lines = [];
  const { start, until, left, place } = await boot(t, { launchExport: fullDisk, log: (line) => lines.push(line) });
  for (const format of ['pdf', 'pptx']) {
    const { job } = await start({ format, to: join(place, `Low Energy.${format}`) });
    const { status, error } = await until(job.id, DONE);
    assert.deepEqual([status, error], ['failed', DISK_FULL]);
  }
  assert.equal(lines.filter((line) => line.includes('ENOSPC: no space left on device, write')).length, 2);
  assert.deepEqual([readdirSync(place), left()], [[], []]);
});

test('an export that cannot be started because the disk is full is refused with the same sentence', { timeout: 60_000 }, async (t) => {
  const { start, place, store } = await boot(t);
  store.enqueueExport = fullDisk;
  const { error } = await start({ format: 'pdf', to: join(place, 'Low Energy.pdf') });
  assert.equal(error, DISK_FULL);
});

test('an export that fails because too many files are watched is not told as a full disk', { timeout: 60_000 }, async (t) => {
  const watchers = 'ENOSPC: System limit for number of file watchers reached, watch';
  const { start, until, place } = await boot(t, { launchExport: () => Promise.reject(Object.assign(new Error(watchers), { code: 'ENOSPC' })) });
  const { job } = await start({ format: 'pdf', to: join(place, 'Low Energy.pdf') });
  assert.equal((await until(job.id, DONE)).error, watchers);
});

const SCENES = readFileSync(join(REPO_ROOT, 'test', 'pages', 'viewer-webgl-never.html'), 'utf8').replaceAll('../../theme/', 'theme/').replace(`location.hash === '#/0/0' && true`, 'true');
test('the message of a PDF says that scenes were left out when WebGL is off', { timeout: 240_000 }, async (t) => {
  const { start, until, place } = await boot(t, { html: SCENES });
  const { job } = await start({ format: 'pdf', to: join(place, 'Low Energy.pdf') });
  const { status, error, message } = await until(job.id, DONE, 200_000);
  assert.notEqual(status, 'failed', error);
  assert.equal(message, `Ready to download. ${SENTENCE}`);
});

test('a PowerPoint export fails when WebGL is off, and names no option of the command line', { timeout: 240_000 }, async (t) => {
  const { start, until, place } = await boot(t, { html: SCENES });
  const { job } = await start({ format: 'pptx', to: join(place, 'Low Energy.pptx') });
  const { status, error } = await until(job.id, DONE, 200_000);
  assert.equal(status, 'failed');
  assert.match(error, /the scene on the slide/);
  assert.doesNotMatch(error, /--still/);
});

test('the sentence on what was left out is read from the message of an export', () => {
  assert.equal(LEFT_OUT, SENTENCE);
  assert.equal(leftOutOf(`Ready to download. ${SENTENCE}`), SENTENCE);
  assert.equal(leftOutOf('Ready to download.'), '');
  assert.equal(leftOutOf(undefined), '');
});
