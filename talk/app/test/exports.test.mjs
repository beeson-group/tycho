import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { deckUrl, launch } from '../../scripts/chrome.mjs';
import { findTools } from '../../scripts/figures.mjs';
import { loadConfig } from '../server/config.ts';
import { EXPORT_KEPT_MS, ExportQueue, STEPS_MAX, VIDEOS_MAX, localVideoFile, offline, pageSteps, readyMessage } from '../server/exports.ts';
import { stage, stageProxy } from '../server/stage.ts';
import { hashToken } from '../server/store.ts';
import { startAppServer } from '../server/http.ts';
import { unzip } from '../../test/helpers/pptx.mjs';
import { SMALL } from '../../test/helpers/small.mjs';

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
      exportSize: SMALL,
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

  const index = `${srv.url}/api/projects/${project.id}/files/index.html`;
  const { text: html } = await (await send(index, { headers: { Cookie: alice.cookie } })).json();
  const noted = html.replace('</section>', '<aside class="notes">Before \\(x^2\\) after.</aside></section>');
  assert.ok((await send(index, { method: 'PUT', headers: { Cookie: alice.cookie }, body: noted })).ok);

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
  assert.match(unzip(pptxBytes).get('ppt/notesSlides/notesSlide1.xml').toString('utf8'), /Before \\\(x\^2\\\) after\./);
});

function posters(file) {
  const end = file.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const found = [];
  let at = file.readUInt32LE(end + 16);
  for (let n = 0; n < file.readUInt16LE(end + 10); n += 1) {
    const method = file.readUInt16LE(at + 10);
    const size = file.readUInt32LE(at + 20);
    const nameLength = file.readUInt16LE(at + 28);
    const local = file.readUInt32LE(at + 42);
    const name = file.toString('utf8', at + 46, at + 46 + nameLength);
    const start = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28);
    const data = file.subarray(start, start + size);
    if (name.startsWith('ppt/media/') && name.endsWith('.png')) found.push(method === 8 ? inflateRawSync(data) : data);
    at += 46 + nameLength + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32);
  }
  return found;
}

test('a PowerPoint export of the app is at twice the size of the slide and 60 frames per second by default', () => {
  assert.deepEqual(loadConfig({}, { devAuth: true }).exportSize, { scale: 2, fps: 60 });
});

test('a light PowerPoint export of the app records its scenes in the light mode', { timeout: 600_000 }, async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'slides-exports-scene-'));
  const config = loadConfig({}, { host: '127.0.0.1', port: 0, dataDir, repoRoot: REPO_ROOT, devAuth: true, secureCookies: false, adminLogins: ['alice'], exportSize: SMALL });
  const srv = await startAppServer(config, { log: () => {} });
  t.after(async () => {
    await srv.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const alice = await login(srv.url, 'alice', 'Alice');
  const { project } = await (
    await send(`${srv.url}/api/projects`, {
      method: 'POST',
      headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Scene', template: 'blank' }),
    })
  ).json();
  const files = `${srv.url}/api/projects/${project.id}/files`;
  const blank = (await (await send(`${files}/index.html`, { headers: { Cookie: alice.cookie } })).json()).text;
  const viewer = readFileSync(join(REPO_ROOT, 'test', 'pages', 'scene-long.html'), 'utf8').match(/<tycho-viewer[^]*<\/tycho-viewer>/)[0];
  const put = await send(`${files}/index.html`, { method: 'PUT', headers: { Cookie: alice.cookie }, body: blank.replace('<p>Start editing here.</p>', viewer) });
  assert.ok(put.ok, await put.text());

  const exported = await send(`${srv.url}/api/projects/${project.id}/exports`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'pptx', mode: 'light', still: false }),
  });
  const { job } = await exported.json();
  const done = await waitForExport(srv.url, alice.cookie, project.id, job.id, 540_000);
  assert.equal(done.status, 'done', done.error);
  const pptx = Buffer.from(
    await (await send(`${srv.url}/api/projects/${project.id}/exports/${job.id}/download`, { headers: { Cookie: alice.cookie } })).arrayBuffer(),
  );
  const pngs = posters(pptx);
  assert.ok(pngs.length > 0);

  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const corners = [];
  for (const png of pngs) {
    corners.push(
      await page.evaluate(`(async () => {
        const image = new Image();
        image.src = 'data:image/png;base64,${png.toString('base64')}';
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        const [r, g, b] = context.getImageData(4, 4, 1, 1).data;
        return { width: image.naturalWidth, light: r + g + b > 600 };
      })()`),
    );
  }
  const scene = corners.find((c) => c.width !== 1920 * SMALL.scale);
  assert.ok(scene, JSON.stringify(corners));
  assert.equal(scene.light, true);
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

async function finishedExport(srv, hash, projectId, format, mode) {
  const job = await srv.store.enqueueExport(hash, projectId, format, mode);
  await srv.store.updateExportJob(job.id, { status: 'done', progress: 100, fileName: `talk.${format}` });
  const path = srv.exportsQueue.artifactPath(job.id, `talk.${format}`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, 'made');
  return { job, path };
}

async function bootTalk(t, extra = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'slides-expired-test-'));
  const config = loadConfig({}, { host: '127.0.0.1', port: 0, dataDir, repoRoot: REPO_ROOT, devAuth: true, secureCookies: false, ...extra });
  const srv = await startAppServer(config, { log: () => {} });
  t.after(async () => {
    await srv.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const alice = await login(srv.url, 'alice', 'Alice', true);
  const created = await send(`${srv.url}/api/projects`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Talk', template: 'blank' }),
  });
  assert.equal(created.status, 201);
  return { srv, alice, project: (await created.json()).project, hash: cookieHash(alice.cookie) };
}

test('a finished export without its file is listed as expired, and is made again in its place', async (t) => {
  const { srv, alice, project, hash } = await bootTalk(t);
  const { job, path } = await finishedExport(srv, hash, project.id, 'single', 'light');
  const newer = await finishedExport(srv, hash, project.id, 'pdf', 'dark');
  const url = `${srv.url}/api/projects/${project.id}/exports`;
  const list = async () => (await (await send(url, { headers: { Cookie: alice.cookie } })).json()).jobs;
  const again = (id, cookie = alice.cookie) => send(`${url}/${id}/again`, { method: 'POST', headers: { Cookie: cookie } });
  const states = async () => (await list()).map((j) => [j.id, j.status]);

  assert.deepEqual(await states(), [[newer.job.id, 'done'], [job.id, 'done']]);
  assert.equal((await again(job.id)).status, 409);
  rmSync(path);
  assert.deepEqual(await states(), [[newer.job.id, 'done'], [job.id, 'expired']]);
  assert.equal((await srv.store.getExportJob(hash, project.id, job.id)).status, 'done');
  writeFileSync(path, 'restored');
  assert.deepEqual(await states(), [[newer.job.id, 'done'], [job.id, 'done']]);
  rmSync(path);

  const bob = await login(srv.url, 'bob', 'Bob', true);
  assert.equal((await again(job.id, bob.cookie)).status, 404);
  assert.equal((await again('exp_unknown')).status, 404);
  assert.deepEqual((await Promise.all([again(job.id), again(job.id)])).map((r) => r.status).sort(), [202, 409]);
  const done = await waitForExport(srv.url, alice.cookie, project.id, job.id);
  assert.equal(done.status, 'done', done.error);
  assert.deepEqual([done.format, done.mode, done.createdAt], ['single', 'light', job.createdAt]);
  assert.deepEqual((await list()).map((j) => j.id), [newer.job.id, job.id]);
  const file = await send(`${url}/${job.id}/download`, { headers: { Cookie: alice.cookie } });
  assert.equal(file.status, 200);
  assert.match(await file.text(), /<!doctype html>/i);
});

test('only finished exports older than an hour are deleted', async (t) => {
  const { srv, alice, project, hash } = await bootTalk(t);
  const made = {};
  for (const name of ['old', 'fresh', 'unfinished']) made[name] = await finishedExport(srv, hash, project.id, 'zip', 'dark');
  let finish;
  srv.exportsQueue.runOne = () => new Promise((done) => (finish = done));
  srv.exportsQueue.enqueue({ job: made.unfinished.job, person: alice.user.id, projectSlug: 'talk', themeVersion: project.themeVersion });
  const kept = () => Object.keys(made).filter((name) => existsSync(made[name].path));

  const now = Date.now();
  await srv.exportsQueue.deleteOld(now);
  assert.deepEqual(kept(), ['old', 'fresh', 'unfinished']);
  const earlier = new Date(now - 2 * EXPORT_KEPT_MS);
  for (const name of ['old', 'unfinished']) utimesSync(dirname(made[name].path), earlier, earlier);
  await srv.exportsQueue.deleteOld(now);
  finish();
  assert.deepEqual(kept(), ['fresh', 'unfinished']);
  assert.ok(existsSync(join(srv.pool.projectDir(project.id), 'index.html')));
});

test('nothing else in the export history moves when an export expires, is made again, or fails', { timeout: 180_000 }, async (t) => {
  const { srv, project, hash } = await bootTalk(t, { deckPort: 0 });
  const { job, path } = await finishedExport(srv, hash, project.id, 'single', 'light');
  await finishedExport(srv, hash, project.id, 'pdf', 'dark');
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const shots = process.env.EXPORT_SHOTS;
  for (const [size, width, height] of [['desktop', 1280, 800], ['phone', 390, 844]]) {
    await srv.store.updateExportJob(job.id, { status: 'done', progress: 100, fileName: 'talk.single' });
    writeFileSync(path, 'made');
    const page = await browser.newPage({ width, height, mobile: size === 'phone' });
    await page.goto(`${srv.url}/`);
    await page.evaluate(
      `fetch('/api/auth/dev-login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ login: 'alice', name: 'Alice', isOrgMember: true }) })`,
    );
    await page.goto(`${srv.url}/project/${encodeURIComponent(project.id)}`);
    await page.waitFor(`!!document.querySelector('.workspace') && !document.querySelector('.titlebar')`, 60_000);
    const command = `(() => {
      const frame = document.querySelector('iframe');
      dispatchEvent(new MessageEvent('message', { data: { type: 'slides:command', id: 'exports' }, origin: new URL(frame.src).origin, source: frame.contentWindow }));
    })()`;
    const row = `document.querySelectorAll('.dialog .export')[1]`;
    const show = async (text) => {
      await page.evaluate(`document.querySelector('.dialog .end button')?.click()`);
      await page.waitFor(`!document.querySelector('.dialog')`);
      await page.evaluate(command);
      await page.waitFor(`${row}?.textContent.includes(${JSON.stringify(text)})`);
    };
    const places = () =>
      page.evaluate(`JSON.stringify([...document.querySelectorAll('.dialog, .dialog > *, .dialog .list > *, .dialog .list .grow, .dialog .end button')].map((el) => {
        const r = el.getBoundingClientRect();
        return [el.className, r.x, r.y, el.matches('.export .grow') ? 0 : r.width, r.height];
      }))`);
    const shoot = async (state) => {
      if (!shots) return;
      for (const value of ['light', 'dark']) {
        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
        writeFileSync(join(shots, `${state}-${size}-${value}.png`), await page.screenshot());
      }
    };

    await show('Download');
    const before = await places();
    await shoot('done');
    rmSync(path);
    await show('Expired');
    assert.equal(await places(), before);
    assert.equal(await page.evaluate(`!!${row}.querySelector('a')`), false);
    await shoot('expired');
    for (const patch of [{ status: 'queued', progress: 0 }, { status: 'running', progress: 45 }, { status: 'failed', progress: 0, error: 'a reason '.repeat(30) }]) {
      await srv.store.updateExportJob(job.id, patch);
      await show({ queued: 'Waiting', running: 'Building', failed: 'Failed' }[patch.status]);
      assert.equal(await places(), before, patch.status);
      await shoot(patch.status);
    }
    await page.evaluate(`${row}.querySelector('summary').click()`);
    assert.ok(await page.evaluate(`${row}.querySelector('.error').getBoundingClientRect().height > 0`));

    await srv.store.updateExportJob(job.id, { status: 'done', progress: 100 });
    await show('Expired');
    await page.evaluate(`${row}.querySelector('button').click()`);
    await page.waitFor(`${row}.textContent.includes('Download')`, 60_000);
    assert.equal(await places(), before);
    await page.close();
  }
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

test('a PowerPoint video must be a real file inside the staged project', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'slides-pptx-media-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const outside = join(base, 'outside');
  mkdirSync(join(project, 'media'), { recursive: true });
  mkdirSync(join(base, 'other', 'media'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(project, 'media', 'ok.mp4'), 'mp4');
  writeFileSync(join(base, 'other', 'media', 'ok.mp4'), 'other');
  writeFileSync(join(outside, 'secret.mp4'), 'secret');
  symlinkSync(join(outside, 'secret.mp4'), join(project, 'media', 'escape.mp4'));
  symlinkSync(outside, join(project, 'linked'));
  const staged = stage(project, '<!doctype html>', null, {});
  const other = stage(join(base, 'other'), '<!doctype html>', null, {});
  t.after(() => {
    staged.cleanup();
    other.cleanup();
  });
  const video = (address) => ({ sources: [address], duration: 1000 });
  const at = (path, deck = staged) => new URL(path, deck.url).href;
  assert.equal(await localVideoFile(video(at('media/ok.mp4')), staged), realpathSync(join(project, 'media', 'ok.mp4')));
  const refused = [
    at('media/escape.mp4'),
    at('linked/secret.mp4'),
    `${at('media')}/%2e%2e/%2e%2e/outside/secret.mp4`,
    at('media/gone.mp4'),
    at('media/ok.mp4', other),
    pathToFileURL(join(project, 'media', 'ok.mp4')).href,
    'http://10.0.0.1/a.mp4',
  ];
  for (const address of refused) await assert.rejects(localVideoFile(video(address), staged), /not a file of the project/, address);
  staged.cleanup();
  await assert.rejects(localVideoFile(video(at('media/ok.mp4')), staged), /not a file of the project/);
});

test('a PowerPoint export refuses a deck with too many steps or videos in a step, and cuts long text', () => {
  const step = { top: 0, continues: false, name: 'x'.repeat(200_000), notes: ['n'.repeat(80_000), 'm'.repeat(80_000), 'never'], videos: [] };
  assert.equal(pageSteps(Array.from({ length: STEPS_MAX }, () => ({ top: 0 }))).length, STEPS_MAX);
  assert.throws(() => pageSteps(Array.from({ length: STEPS_MAX + 1 }, () => ({ top: 0 }))), /2001 steps, more than the 2000/);
  const box = { x: 0, y: 0, width: 1, height: 1, duration: 1, sources: Array.from({ length: 50 }, (_, n) => `http://a/${n}.mp4`) };
  assert.equal(pageSteps([{ videos: Array.from({ length: VIDEOS_MAX }, () => box) }])[0].videos.length, VIDEOS_MAX);
  assert.throws(() => pageSteps([{ videos: Array.from({ length: VIDEOS_MAX + 1 }, () => box) }]), /101 videos and scenes, more than the 100/);
  const [kept] = pageSteps([step]);
  assert.equal(kept.name.length, 100_000);
  assert.deepEqual(
    kept.notes.map((note) => note.length),
    [80_000, 20_000],
  );
  assert.equal(pageSteps([{ videos: [box] }])[0].videos[0].sources.length, 10);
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

test('pages of an export browser block every network request before they load anything, and send the key of their staged deck', async () => {
  const calls = [];
  const page = { send: async (method, params) => calls.push([method, params]), close: async () => {} };
  const browser = offline(
    { newPage: async () => page, close: async () => {} },
    { open: (p) => p.send('Network.setExtraHTTPHeaders', { headers: { key: 'k' } }) },
  );
  assert.equal(await browser.newPage(), page);
  assert.deepEqual(calls, [
    ['Network.enable', undefined],
    ['Network.setBlockedURLs', { urls: ['https://*', 'ws://*', 'wss://*', 'ftp://*'] }],
    ['Network.setExtraHTTPHeaders', { headers: { key: 'k' } }],
  ]);
});

test('the staging listener answers only GET and HEAD for a file of a staged deck that carries its key', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'slides-stage-proxy-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(base, 'a', 'media'), { recursive: true });
  writeFileSync(join(base, 'a', 'media', 'x.txt'), 'inside');
  writeFileSync(join(base, 'a', 'project.json'), '{"secret":1}');
  const proxy = new URL(await stageProxy());
  const keys = [];
  const deck = stage(join(base, 'a'), '<!doctype html><p>deck</p>', 'tex', {});
  await deck.open({ send: async (_m, params) => keys.push(params.headers) });
  t.after(() => deck.cleanup());
  const ask = (method, path, headers = keys[0]) =>
    new Promise((done, fail) => {
      const req = request({ host: proxy.hostname, port: proxy.port, method, path, headers }, (res) => {
        const parts = [];
        res.on('data', (part) => parts.push(part));
        res.on('end', () => done({ status: res.statusCode, body: Buffer.concat(parts).toString('utf8') }));
      });
      req.on('error', fail);
      req.end();
    });
  const at = (path) => new URL(path, deck.url).href;
  assert.deepEqual(await ask('GET', deck.url), { status: 200, body: '<!doctype html><p>deck</p>' });
  assert.deepEqual(await ask('GET', at('media/x.txt')), { status: 200, body: 'inside' });
  assert.deepEqual(await ask('GET', at('tex.js')), { status: 200, body: 'tex' });
  assert.equal((await ask('HEAD', at('media/x.txt'))).status, 200);
  assert.equal((await ask('GET', at('project.json'))).status, 404);
  assert.equal((await ask('GET', at('media/x.txt'), {})).status, 403);
  assert.equal((await ask('GET', at('media/x.txt'), { 'x-tycho-stage': 'wrong' })).status, 403);
  assert.equal((await ask('POST', at('media/x.txt'))).status, 403);
  assert.equal((await ask('OPTIONS', at('media/x.txt'))).status, 403);
  assert.equal((await ask('GET', 'http://127.0.0.1:1/media/x.txt')).status, 403);
  assert.equal((await ask('GET', 'http://example.com/media/x.txt')).status, 403);
  assert.equal((await ask('GET', '/media/x.txt')).status, 403);
  assert.equal((await ask('GET', at('media/x.txt').replace('.localhost/', '.localhost:8080/'))).status, 403);
  const connect = await new Promise((done, fail) => {
    const req = request({ host: proxy.hostname, port: proxy.port, method: 'CONNECT', path: 'example.com:443' });
    req.on('connect', (res, socket) => {
      socket.destroy();
      done(res.statusCode);
    });
    req.on('error', fail);
    req.end();
  });
  assert.equal(connect, 403);
  deck.cleanup();
  assert.equal((await ask('GET', at('media/x.txt'))).status, 403);
});

test('the staging listener stays up when a browser resets the connection of a CONNECT that it refused', async () => {
  const proxy = new URL(await stageProxy());
  for (let i = 0; i < 20; i++) {
    await new Promise((done, fail) => {
      const socket = connect(Number(proxy.port), proxy.hostname, () => socket.write('CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n'));
      socket.on('error', fail);
      socket.once('data', () => {
        socket.write('more');
        socket.resetAndDestroy();
        done();
      });
    });
  }
  await new Promise((done) => setTimeout(done, 200));
  const answered = await new Promise((done, fail) =>
    request({ host: proxy.hostname, port: proxy.port, path: '/' }, (res) => done(res.resume().statusCode))
      .on('error', fail)
      .end(),
  );
  assert.equal(answered, 403);
});

const CLIP = join(REPO_ROOT, 'test', 'pages', 'clip-a.mp4');
const FIGURE = join(REPO_ROOT, 'test', 'pages', 'clip-a.png');

async function listener(t) {
  const hits = [];
  const server = createServer((req, res) => {
    hits.push(req.url);
    res.end('<script>parent.postMessage("loopback", "*")</script>');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => server.close(done)));
  return { hits, port: server.address().port };
}

const hostile = (html, { secret, other, port }) =>
  html.replace(
    '<h2>First slide</h2>',
    `<h2>First slide</h2>
  <script>window.seen = []; addEventListener('message', (event) => window.seen.push(String(event.data)));</script>
  <img id="figure" src="figures/figure.png" style="width: 10%">
  <video src="videos/clip.mp4" preload="auto" muted style="width: 20%"></video>
  <iframe src="src/tycho/own.html" style="width: 1px; height: 1px"></iframe>
  <iframe src="${pathToFileURL(secret).href}" style="width: 1px; height: 1px"></iframe>
  <iframe src="http://127.0.0.1:${port}/frame" style="width: 1px; height: 1px"></iframe>
  <iframe src="${other}" style="width: 1px; height: 1px"></iframe>
  <script>
    for (const address of ['http://127.0.0.1:${port}/fetch', 'http://localhost:${port}/fetch', '${new URL('media/secret.txt', other).href}'])
      fetch(address).then((response) => response.text()).then((text) => window.seen.push('read ' + text), () => {});
  </script>`,
  );

test('a deck staged for an export browser renders its theme, figure, and video, and reaches no outside file, loopback port, or other deck', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'slides-stage-reach-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const spy = await listener(t);
  const secret = join(base, 'secret.html');
  writeFileSync(secret, '<script>parent.postMessage("file", "*")</script>');
  mkdirSync(join(base, 'other', 'media'), { recursive: true });
  writeFileSync(join(base, 'other', 'media', 'secret.txt'), 'other deck');
  const other = stage(join(base, 'other'), '<script>parent.postMessage("other deck", "*")</script>', null, {});
  t.after(() => other.cleanup());

  const dataDir = mkdtempSync(join(tmpdir(), 'slides-stage-reach-data-'));
  const config = loadConfig({}, { host: '127.0.0.1', port: 0, dataDir, repoRoot: REPO_ROOT, devAuth: true, secureCookies: false, adminLogins: ['alice'], exportSize: SMALL });
  const srv = await startAppServer(config, { log: () => {} });
  t.after(async () => {
    await srv.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const alice = await login(srv.url, 'alice', 'Alice');
  const { project } = await (
    await send(`${srv.url}/api/projects`, {
      method: 'POST',
      headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Reach', template: 'blank' }),
    })
  ).json();
  const files = `${srv.url}/api/projects/${project.id}/files`;
  const blank = (await (await send(`${files}/index.html`, { headers: { Cookie: alice.cookie } })).json()).text;
  const html = hostile(blank, { secret, other: other.url, port: spy.port });
  const own = '<script>parent.postMessage("own", "*")</script>';
  for (const [path, body] of [
    ['videos/clip.mp4', readFileSync(CLIP)],
    ['figures/figure.png', readFileSync(FIGURE)],
    ['src/tycho/own.html', own],
    ['index.html', html],
  ]) {
    const put = await send(`${files}/${path}`, { method: 'PUT', headers: { Cookie: alice.cookie }, body });
    assert.ok(put.ok, await put.text());
  }

  const exported = await send(`${srv.url}/api/projects/${project.id}/exports`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'pptx', mode: 'dark', still: true }),
  });
  const { job } = await exported.json();
  const done = await waitForExport(srv.url, alice.cookie, project.id, job.id, 180_000);
  assert.equal(done.status, 'done', done.error);
  const pptx = Buffer.from(
    await (await send(`${srv.url}/api/projects/${project.id}/exports/${job.id}/download`, { headers: { Cookie: alice.cookie } })).arrayBuffer(),
  );
  assert.ok(pptx.includes('ppt/media/video1.mp4'));
  assert.ok(!pptx.includes('ppt/media/video2.mp4'));
  assert.ok(pptx.includes(readFileSync(CLIP)));

  const folder = join(base, 'deck');
  for (const sub of ['videos', 'figures', 'src/tycho']) mkdirSync(join(folder, sub), { recursive: true });
  copyFileSync(CLIP, join(folder, 'videos', 'clip.mp4'));
  copyFileSync(FIGURE, join(folder, 'figures', 'figure.png'));
  writeFileSync(join(folder, 'src', 'tycho', 'own.html'), own);
  const deck = stage(folder, html, null, { theme: join(REPO_ROOT, 'theme'), brand: join(REPO_ROOT, 'brand') });
  t.after(() => deck.cleanup());
  const browser = offline(await launch({ proxy: await stageProxy() }), deck);
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(deckUrl(deck.url));
  await page.waitFor(`window.Reveal?.isReady() && document.getElementById('figure').complete && document.querySelector('video').readyState >= 2`, 60_000);
  await page.waitFor(`window.seen.includes('own')`, 30_000);
  await new Promise((done) => setTimeout(done, 3000));
  const shown = await page.evaluate(`({
    origin: location.origin,
    secure: isSecureContext,
    figure: document.getElementById('figure').naturalWidth,
    video: document.querySelector('video').duration,
    theme: [...document.styleSheets].filter((sheet) => sheet.href?.includes('/theme/')).reduce((sum, sheet) => sum + sheet.cssRules.length, 0),
    seen: window.seen,
  })`);
  assert.equal(shown.origin, new URL(deck.url).origin);
  assert.equal(shown.secure, true);
  assert.equal(shown.figure, 240);
  assert.ok(shown.video > 0, String(shown.video));
  assert.ok(shown.theme > 100, String(shown.theme));
  assert.deepEqual(shown.seen, ['own']);
  assert.deepEqual(spy.hits, []);
});

test('an export that does not finish by its deadline fails with a clear message, and the export after it runs', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'slides-export-deadline-'));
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
      exportTimeoutMs: 3000,
    },
  );
  const srv = await startAppServer(config, { log: () => {} });
  t.after(async () => {
    await srv.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const alice = await login(srv.url, 'alice', 'Alice');
  const { project } = await (
    await send(`${srv.url}/api/projects`, {
      method: 'POST',
      headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Stuck', template: 'blank' }),
    })
  ).json();
  const files = `${srv.url}/api/projects/${project.id}/files`;
  const blank = (await (await send(`${files}/index.html`, { headers: { Cookie: alice.cookie } })).json()).text;
  const stuck = blank.replace('<script>Beeson.start({});</script>', '');
  assert.notEqual(stuck, blank);
  const put = await send(`${files}/index.html`, { method: 'PUT', headers: { Cookie: alice.cookie }, body: stuck });
  assert.ok(put.ok, await put.text());
  const start = Date.now();
  const ask = async (format) =>
    (
      await (
        await send(`${srv.url}/api/projects/${project.id}/exports`, {
          method: 'POST',
          headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ format, mode: 'dark' }),
        })
      ).json()
    ).job;
  const pdf = await ask('pdf');
  const single = await ask('single');
  const [pdfDone, singleDone] = await Promise.all([
    waitForExport(srv.url, alice.cookie, project.id, pdf.id),
    waitForExport(srv.url, alice.cookie, project.id, single.id),
  ]);
  assert.equal(pdfDone.status, 'failed');
  assert.match(pdfDone.error, /the export did not finish within 3 s, hence it was stopped/);
  assert.equal(singleDone.status, 'done', singleDone.error);
  assert.ok(Date.now() - start < 60_000);
});
