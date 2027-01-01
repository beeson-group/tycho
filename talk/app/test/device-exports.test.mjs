import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { launch } from '../../scripts/chrome.mjs';
import { deliver } from '../server/deliver.ts';
import { startDeviceServer } from '../server/device-server.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');

const folder = (t) => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-device-exports-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

async function boot(t, options = {}) {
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
  return { start, until, close, left, place, dataDir };
}

const DONE = ['done', 'expired', 'failed'];
const WITHOUT_ENCODER = `if (window.VideoEncoder) VideoEncoder.isConfigSupported = async (config) => ({ supported: false, config });`;
const withoutEncoder = async (options) => {
  const browser = await launch(options);
  const newPage = async (...args) => {
    const page = await browser.newPage(...args);
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: WITHOUT_ENCODER });
    return page;
  };
  return { ...browser, newPage };
};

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

test('an export is not written to a place that is no full path, or that is given for another format', async (t) => {
  const { start, place } = await boot(t);
  assert.equal((await start({ format: 'pdf', to: 'Low Energy.pdf' })).status, 400);
  assert.equal((await start({ format: 'zip', to: join(place, 'Low Energy.zip') })).status, 400);
});

test('an export whose chosen folder is gone fails, and leaves no file behind', { timeout: 120_000 }, async (t) => {
  const { start, until, left, place } = await boot(t);
  const { job } = await start({ format: 'pdf', to: join(place, 'gone', 'Low Energy.pdf') });
  const { status, error } = await until(job.id, DONE);
  assert.equal(status, 'failed');
  assert.match(error, /ENOENT/);
  assert.deepEqual(readdirSync(place), []);
  assert.deepEqual(left(), []);
});

test('a PowerPoint export without an H.264 encoder is made without recordings, and its job says so', { timeout: 240_000 }, async (t) => {
  const { start, until, place } = await boot(t, { launchExport: withoutEncoder });
  const to = join(place, 'Low Energy.pptx');
  const { job } = await start({ format: 'pptx', to });
  const { status, error, withoutRecordings } = await until(job.id, DONE, 200_000);
  assert.notEqual(status, 'failed', error);
  assert.equal(withoutRecordings, true);
  const file = readFileSync(to);
  assert.equal(file.subarray(0, 2).toString(), 'PK');
  assert.equal(file.includes('.mp4'), false);
  assert.equal(file.includes('ppt/slides/slide1.xml'), true);
});

test('a server on the device that closes during an export ends its browser and leaves no file behind', { timeout: 120_000 }, async (t) => {
  const browsers = [];
  const launchExport = async (options) => {
    const browser = await launch(options);
    browsers.push({ open: true });
    const own = browsers.at(-1);
    return { ...browser, close: async () => (await browser.close(), void (own.open = false)) };
  };
  const { start, until, close, left, place, dataDir } = await boot(t, { launchExport });
  const { job } = await start({ format: 'pptx', to: join(place, 'Low Energy.pptx') });
  await start({ format: 'pdf', to: join(place, 'Low Energy.pdf') });
  await until(job.id, ['running']);
  while (!browsers.length) await new Promise((done) => setTimeout(done, 20));
  const at = Date.now();
  await close();
  assert.ok(Date.now() - at < 8000, `closed after ${Date.now() - at} ms`);
  assert.deepEqual(browsers, [{ open: false }]);
  assert.deepEqual(readdirSync(place), []);
  assert.deepEqual(left(), []);
  const { exportJobs } = JSON.parse(readFileSync(join(dataDir, 'store.json'), 'utf8'));
  assert.deepEqual(exportJobs.map((j) => j.status), ['failed', 'failed']);
});

test('a file is not delivered after the export was ended', async (t) => {
  const dir = folder(t);
  const [file, to] = [join(dir, 'made'), join(dir, 'chosen')];
  writeFileSync(file, 'x');
  await assert.rejects(deliver(file, to, AbortSignal.abort(new Error('ended'))), /ended/);
  assert.deepEqual(readdirSync(dir), ['made']);
  await deliver(file, to);
  assert.deepEqual(readdirSync(dir), ['chosen']);
});
