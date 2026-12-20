import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findTools } from '../../scripts/figures.mjs';
import { loadConfig } from '../server/config.ts';
import { ExportQueue, localVideoFile, offline, pageSteps, readyMessage, stageDeckForChrome } from '../server/exports.ts';
import { hashToken } from '../server/store.ts';
import { startAppServer } from '../server/http.ts';

const send = (url, init = {}) =>
  fetch(url, init.method && init.method !== 'GET' ? { ...init, headers: { Origin: new URL(url).origin, 'X-Slides-App': '1', ...init.headers } } : init);

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

async function login(base, loginName, name, isOrgMember = false) {
  const res = await send(`${base}/api/auth/dev-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ login: loginName, name, isOrgMember }),
  });
  assert.equal(res.status, 200);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const { user } = await res.json();
  return { cookie, user };
}

async function waitForExport(base, cookie, projectId, jobId, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await send(`${base}/api/projects/${projectId}/exports`, { headers: { Cookie: cookie } });
    assert.equal(res.status, 200);
    const { jobs } = await res.json();
    const job = jobs.find((j) => j.id === jobId);
    if (job && (job.status === 'done' || job.status === 'failed')) return job;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timed out waiting for export job ${jobId}`);
}

test('findTools never looks for TinyTeX under the working folder when HOME and APPDATA are unset', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'slides-tinytex-'));
  const before = process.cwd();
  t.after(() => {
    process.chdir(before);
    rmSync(dir, { recursive: true, force: true });
  });
  for (const tiny of ['.TinyTeX', 'TinyTeX']) {
    const bin = join(dir, tiny, 'bin', 'arch');
    mkdirSync(bin, { recursive: true });
    for (const tool of ['latex', 'dvisvgm']) {
      writeFileSync(join(bin, tool), '#!/bin/sh\n');
      chmodSync(join(bin, tool), 0o755);
    }
  }
  process.chdir(dir);
  const tools = findTools({ PATH: '' });
  for (const found of [tools.latex, tools.dvisvgm]) assert.ok(found === null || !resolve(found).startsWith(`${resolve(dir)}${sep}`), found);
});

test('server export queue builds single, zip, dark/light PDF, and PPTX with viewer access', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'slides-exports-test-'));
  const config = loadConfig(
    {},
    {
      host: '127.0.0.1',
      port: 0,
      dataDir,
      repoRoot: REPO_ROOT,
      devAuth: true,
      secureCookies: false,
      adminLogins: ['alice'],
      exportConcurrency: 1,
    },
  );
  const srv = await startAppServer(config, { log: () => {} });
  t.after(async () => {
    await srv.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const alice = await login(srv.url, 'alice', 'Alice');
  const bob = await login(srv.url, 'bob', 'Bob', true);
  const outsider = await login(srv.url, 'eve', 'Eve', true);

  const created = await send(`${srv.url}/api/projects`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Export Demo', template: 'blank' }),
  });
  assert.equal(created.status, 201);
  const { project } = await created.json();

  await send(`${srv.url}/api/projects/${project.id}/shares`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ login: 'bob', role: 'viewer' }),
  });
  await send(`${srv.url}/api/projects/${project.id}/invite/respond`, {
    method: 'POST',
    headers: { Cookie: bob.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'accept' }),
  });

  const denied = await send(`${srv.url}/api/projects/${project.id}/exports`, {
    method: 'POST',
    headers: { Cookie: outsider.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'single', mode: 'dark' }),
  });
  assert.equal(denied.status, 404);

  const singleRes = await send(`${srv.url}/api/projects/${project.id}/exports`, {
    method: 'POST',
    headers: { Cookie: bob.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'single', mode: 'dark' }),
  });
  assert.equal(singleRes.status, 202);
  const { job: singleJob } = await singleRes.json();

  const zipRes = await send(`${srv.url}/api/projects/${project.id}/exports`, {
    method: 'POST',
    headers: { Cookie: bob.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'zip', mode: 'dark' }),
  });
  assert.equal(zipRes.status, 202);
  const { job: zipJob } = await zipRes.json();

  const [singleDone, zipDone] = await Promise.all([
    waitForExport(srv.url, bob.cookie, project.id, singleJob.id),
    waitForExport(srv.url, bob.cookie, project.id, zipJob.id),
  ]);
  assert.equal(singleDone.status, 'done', singleDone.error);
  assert.equal(zipDone.status, 'done', zipDone.error);

  const singleDl = await send(`${srv.url}/api/projects/${project.id}/exports/${singleJob.id}/download`, {
    headers: { Cookie: bob.cookie },
  });
  assert.equal(singleDl.status, 200);
  const singleText = await singleDl.text();
  assert.match(singleText, /Export Demo/);
  assert.doesNotMatch(singleText, /live-show\.js/);

  const zipDl = await send(`${srv.url}/api/projects/${project.id}/exports/${zipJob.id}/download`, {
    headers: { Cookie: bob.cookie },
  });
  assert.equal(zipDl.status, 200);
  const zipBytes = Buffer.from(await zipDl.arrayBuffer());
  assert.equal(zipBytes.subarray(0, 2).toString('utf8'), 'PK');
  assert.ok(zipBytes.includes(Buffer.from('theme/beeson.js')));

  const pdfDarkRes = await send(`${srv.url}/api/projects/${project.id}/exports`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'pdf', mode: 'dark' }),
  });
  assert.equal(pdfDarkRes.status, 202);
  const { job: pdfDarkJob } = await pdfDarkRes.json();

  const pdfLightRes = await send(`${srv.url}/api/projects/${project.id}/exports`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'pdf', mode: 'light' }),
  });
  assert.equal(pdfLightRes.status, 202);
  const { job: pdfLightJob } = await pdfLightRes.json();

  const pptxRes = await send(`${srv.url}/api/projects/${project.id}/exports`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'pptx', mode: 'light', still: true }),
  });
  assert.equal(pptxRes.status, 202);
  const { job: pptxJob } = await pptxRes.json();

  const [pdfDarkDone, pdfLightDone, pptxDone] = await Promise.all([
    waitForExport(srv.url, alice.cookie, project.id, pdfDarkJob.id),
    waitForExport(srv.url, alice.cookie, project.id, pdfLightJob.id),
    waitForExport(srv.url, alice.cookie, project.id, pptxJob.id),
  ]);
  assert.equal(pdfDarkDone.status, 'done', pdfDarkDone.error);
  assert.equal(pdfLightDone.status, 'done', pdfLightDone.error);
  assert.equal(pptxDone.status, 'done', pptxDone.error);

  const pdfDarkBytes = Buffer.from(
    await (await send(`${srv.url}/api/projects/${project.id}/exports/${pdfDarkJob.id}/download`, { headers: { Cookie: alice.cookie } })).arrayBuffer(),
  );
  const pdfLightBytes = Buffer.from(
    await (await send(`${srv.url}/api/projects/${project.id}/exports/${pdfLightJob.id}/download`, { headers: { Cookie: alice.cookie } })).arrayBuffer(),
  );
  const pptxBytes = Buffer.from(
    await (await send(`${srv.url}/api/projects/${project.id}/exports/${pptxJob.id}/download`, { headers: { Cookie: alice.cookie } })).arrayBuffer(),
  );
  assert.equal(pdfDarkBytes.subarray(0, 5).toString('utf8'), '%PDF-');
  assert.equal(pdfLightBytes.subarray(0, 5).toString('utf8'), '%PDF-');
  assert.notEqual(pdfDarkBytes.compare(pdfLightBytes), 0);
  assert.equal(pptxBytes.subarray(0, 2).toString('utf8'), 'PK');
});

test('draining the export queue marks every queued job that has not started as failed', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'slides-drain-test-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const updates = [];
  let release;
  const held = new Promise((r) => (release = r));
  const store = {
    async updateExportJob(id, patch) {
      updates.push({ id, ...patch });
      if (id === 'first' && patch.status === 'running') await held;
    },
  };
  const pool = {
    get() {
      throw new Error('no project');
    },
  };
  const queue = new ExportQueue({ dataDir, exportConcurrency: 1 }, store, pool);
  const job = (id) => ({ job: { id, projectId: 'p', format: 'single', mode: 'dark' }, projectSlug: 'talk', themeVersion: 'current' });
  queue.enqueue(job('first'));
  queue.enqueue(job('second'));
  const drained = queue.drain();
  release();
  await drained;
  assert.deepEqual(
    updates.filter((u) => u.id === 'second'),
    [{ id: 'second', status: 'failed', progress: 0, error: 'Server shutting down' }],
  );
  assert.equal(updates.filter((u) => u.id === 'first').at(-1).status, 'failed');
});

const cookieHash = (cookie) => hashToken(decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1)));

test('export downloads are looked up by project and job, older than the latest 20 included, and carry download headers', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'slides-download-test-'));
  const config = loadConfig({}, { host: '127.0.0.1', port: 0, dataDir, repoRoot: REPO_ROOT, devAuth: true, secureCookies: false, adminLogins: ['alice'] });
  const srv = await startAppServer(config, { log: () => {} });
  t.after(async () => {
    await srv.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const alice = await login(srv.url, 'alice', 'Alice');
  const make = async (title) => {
    const res = await send(`${srv.url}/api/projects`, {
      method: 'POST',
      headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, template: 'blank' }),
    });
    assert.equal(res.status, 201);
    return (await res.json()).project;
  };
  const a = await make('Project A');
  const b = await make('Project B');
  const hash = cookieHash(alice.cookie);
  const clock = Date.now;
  const tick = clock();
  Date.now = () => tick;
  t.after(() => (Date.now = clock));
  const oldest = await srv.store.enqueueExport(hash, a.id, 'single', 'dark');
  await srv.store.updateExportJob(oldest.id, { status: 'done', progress: 100, fileName: 'talk "one".html' });
  const artifact = srv.exportsQueue.artifactPath(oldest.id, 'talk "one".html');
  mkdirSync(dirname(artifact), { recursive: true });
  writeFileSync(artifact, '<!doctype html><title>old</title>');
  for (let n = 0; n < 21; n++) {
    const job = await srv.store.enqueueExport(hash, a.id, 'pdf', 'dark');
    await srv.store.updateExportJob(job.id, { status: 'failed', progress: 0, error: 'filler' });
  }
  Date.now = clock;
  const listed = await (await send(`${srv.url}/api/projects/${a.id}/exports`, { headers: { Cookie: alice.cookie } })).json();
  assert.equal(listed.jobs.length, 20);
  assert.ok(!listed.jobs.some((j) => j.id === oldest.id));

  const ok = await send(`${srv.url}/api/projects/${a.id}/exports/${oldest.id}/download`, { headers: { Cookie: alice.cookie } });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal(ok.headers.get('content-disposition'), 'attachment; filename="talk _one_.html"');
  assert.equal(ok.headers.get('content-length'), String(Buffer.byteLength('<!doctype html><title>old</title>')));
  assert.equal(await ok.text(), '<!doctype html><title>old</title>');

  const foreign = await send(`${srv.url}/api/projects/${b.id}/exports/${oldest.id}/download`, { headers: { Cookie: alice.cookie } });
  assert.equal(foreign.status, 404);
  await foreign.arrayBuffer();
});

test('a restart marks exports left queued or running as failed', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'slides-stale-test-'));
  const config = loadConfig({}, { host: '127.0.0.1', port: 0, dataDir, repoRoot: REPO_ROOT, devAuth: true, secureCookies: false, adminLogins: ['alice'] });
  try {
    const first = await startAppServer(config, { log: () => {} });
    const alice = await login(first.url, 'alice', 'Alice');
    const created = await send(`${first.url}/api/projects`, {
      method: 'POST',
      headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Stale', template: 'blank' }),
    });
    const { project } = await created.json();
    const hash = cookieHash(alice.cookie);
    const queued = await first.store.enqueueExport(hash, project.id, 'pdf', 'dark');
    const running = await first.store.enqueueExport(hash, project.id, 'pdf', 'light');
    await first.store.updateExportJob(running.id, { status: 'running', progress: 40, message: 'Rendering' });
    await first.close();
    const second = await startAppServer(config, { log: () => {} });
    try {
      for (const id of [queued.id, running.id]) {
        const job = await second.store.getExportJob(hash, project.id, id);
        assert.equal(job.status, 'failed');
        assert.equal(job.error, 'The server restarted before this export finished');
      }
    } finally {
      await second.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('an export admitted while the server shuts down is marked failed and never runs', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'slides-late-test-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const updates = [];
  let release;
  const created = new Promise((r) => (release = r));
  const store = {
    async updateExportJob(id, patch) {
      updates.push({ id, ...patch });
    },
  };
  let started = false;
  const pool = {
    async get() {
      started = true;
      throw new Error('no project');
    },
  };
  const queue = new ExportQueue({ dataDir, exportConcurrency: 1 }, store, pool);
  const admitted = queue.admit(() => created, { projectSlug: 'talk', themeVersion: 'current' });
  const drained = queue.drain();
  release({ id: 'late', projectId: 'p', format: 'single', mode: 'dark' });
  assert.equal(await admitted, null);
  await drained;
  assert.equal(started, false);
  assert.deepEqual(updates, [{ id: 'late', status: 'failed', progress: 0, error: 'Server shutting down' }]);
  assert.equal(await queue.admit(() => Promise.reject(new Error('never called')), { projectSlug: 'talk', themeVersion: 'current' }), null);
});

test('the message of a finished export names the files left out and the addresses that need the network', () => {
  assert.equal(readyMessage([], []), 'Ready to download.');
  const message = readyMessage(['img media/gone.png'], ['https://cdn.example.com/a.css']);
  assert.match(message, /1 files could not be included: img media\/gone\.png\./);
  assert.match(message, /1 addresses need the network at show time: https:\/\/cdn\.example\.com\/a\.css\./);
  const many = readyMessage([], Array.from({ length: 7 }, (_, n) => `https://x.example.com/${n}.png`));
  assert.match(many, /7 addresses need the network at show time: .*4\.png, and 2 more\./);
});

test('a talk folder or single web page export that needs the network at show time fails and names the addresses', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'slides-external-test-'));
  const config = loadConfig({}, { host: '127.0.0.1', port: 0, dataDir, repoRoot: REPO_ROOT, devAuth: true, secureCookies: false, adminLogins: ['alice'] });
  const srv = await startAppServer(config, { log: () => {} });
  t.after(async () => {
    await srv.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const alice = await login(srv.url, 'alice', 'Alice');
  const created = await send(`${srv.url}/api/projects`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'External', template: 'blank' }),
  });
  const { project } = await created.json();
  const read = await (await send(`${srv.url}/api/projects/${project.id}/files/index.html`, { headers: { Cookie: alice.cookie } })).json();
  const html = read.text.replace('<h2>First slide</h2>', '<h2>First slide</h2>\n  <img src="https://img.example.com/plot.png">');
  const put = await send(`${srv.url}/api/projects/${project.id}/files/index.html`, {
    method: 'PUT',
    headers: { Cookie: alice.cookie, 'Content-Type': 'text/html' },
    body: html,
  });
  assert.ok(put.ok, await put.text());
  const res = await send(`${srv.url}/api/projects/${project.id}/exports`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'zip', mode: 'dark' }),
  });
  assert.equal(res.status, 202);
  const { job } = await res.json();
  const done = await waitForExport(srv.url, alice.cookie, project.id, job.id);
  assert.equal(done.status, 'failed');
  assert.match(done.error, /1 addresses need the network at show time: https:\/\/img\.example\.com\/plot\.png/);
  assert.equal(done.fileName ?? null, null);
  const single = await send(`${srv.url}/api/projects/${project.id}/exports`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'single', mode: 'dark' }),
  });
  const singleDone = await waitForExport(srv.url, alice.cookie, project.id, (await single.json()).job.id);
  assert.equal(singleDone.status, 'failed');
  assert.match(singleDone.error, /https:\/\/img\.example\.com\/plot\.png/);
  assert.equal(singleDone.fileName ?? null, null);
});

test('a PowerPoint video must be a real file inside the staged project', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'slides-pptx-media-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const outside = join(base, 'outside');
  mkdirSync(join(project, 'media'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(project, 'media', 'ok.mp4'), 'mp4');
  writeFileSync(join(outside, 'secret.mp4'), 'secret');
  symlinkSync(join(outside, 'secret.mp4'), join(project, 'media', 'escape.mp4'));
  symlinkSync(outside, join(project, 'linked'));
  const staged = stageDeckForChrome(project, '<!doctype html>', null, {}, () => {});
  t.after(() => staged.cleanup());
  const roots = [staged.dir, project];
  const video = (path) => ({ sources: [pathToFileURL(path).href], duration: 1000 });
  assert.equal(localVideoFile(video(join(staged.dir, 'media', 'ok.mp4')), roots), realpathSync(join(project, 'media', 'ok.mp4')));
  assert.throws(() => localVideoFile(video(join(staged.dir, 'media', 'escape.mp4')), roots), /outside the project/);
  assert.throws(() => localVideoFile(video(join(staged.dir, 'linked', 'secret.mp4')), roots), /outside the project/);
  assert.throws(() => localVideoFile({ sources: [`${pathToFileURL(join(project, 'media')).href}/../../outside/secret.mp4`], duration: 1 }, roots), /outside the project/);
  assert.throws(() => localVideoFile(video(join(staged.dir, 'media', 'gone.mp4')), roots), /missing/);
  assert.throws(() => localVideoFile({ sources: ['http://10.0.0.1/a.mp4'], duration: 1 }, roots), /not a file of the project/);
});

test('a PowerPoint export keeps only the fields of the steps that it reads, so the deck cannot name a file to embed', () => {
  const secret = '/etc/passwd';
  const listed = [
    {
      top: 0,
      continues: false,
      name: 'Title',
      notes: ['First note', 7],
      recording: { path: secret, data: secret },
      images: [secret],
      tops: [secret],
      offsets: [0],
      videos: [
        { sources: ['file:///talk/a.mp4', 3], x: 1, y: 2, width: 3, height: 4, duration: 5, loop: true, muted: false, data: secret, path: secret },
        { scene: 0, x: 1, y: 2, width: 3, height: 4, data: secret, path: secret },
      ],
    },
    { top: '0', continues: 'yes', name: { length: 1 }, notes: secret, videos: [{ sources: secret, x: '1', duration: null, loop: 1, muted: 'yes' }] },
    null,
  ];
  assert.deepEqual(pageSteps(listed), [
    {
      top: 0,
      continues: false,
      name: 'Title',
      notes: ['First note'],
      videos: [
        { sources: ['file:///talk/a.mp4'], x: 1, y: 2, width: 3, height: 4, duration: 5, loop: true, muted: false },
        { scene: 0, x: 1, y: 2, width: 3, height: 4 },
      ],
    },
    {
      top: NaN,
      continues: false,
      name: '',
      notes: [],
      videos: [{ sources: [], x: NaN, y: NaN, width: NaN, height: NaN, duration: NaN, loop: false, muted: false }],
    },
    { top: NaN, continues: false, name: '', notes: [], videos: [] },
  ]);
  assert.deepEqual(pageSteps({ length: 1, 0: listed[0] }), []);
});

test('staging cleans up its folder and fails when a file cannot be staged', (t) => {
  const project = mkdtempSync(join(tmpdir(), 'slides-stage-fail-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  writeFileSync(join(project, 'figure.png'), 'png');
  const before = new Set(readdirSync(tmpdir()).filter((n) => n.startsWith('slides-export-stage-')));
  assert.throws(
    () =>
      stageDeckForChrome(project, '<!doctype html>', null, {}, () => {}, () => {
        throw new Error('could not stage figure.png for the export: disk full');
      }),
    /disk full/,
  );
  const after = readdirSync(tmpdir()).filter((n) => n.startsWith('slides-export-stage-') && !before.has(n));
  assert.deepEqual(after, []);
});

test('pages of an export browser block every network request before they load anything', async () => {
  const calls = [];
  const page = { send: async (method, params) => calls.push([method, params]), close: async () => {} };
  const browser = offline({ newPage: async () => page, close: async () => {} });
  assert.equal(await browser.newPage(), page);
  assert.deepEqual(calls, [
    ['Network.enable', undefined],
    ['Network.setBlockedURLs', { urls: ['http://*', 'https://*', 'ws://*', 'wss://*', 'ftp://*'] }],
  ]);
});
