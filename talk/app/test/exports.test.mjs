import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { findTools } from '../../scripts/figures.mjs';
import { loadConfig } from '../server/config.ts';
import { ExportQueue } from '../server/exports.ts';
import { startAppServer } from '../server/http.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

async function login(base, loginName, name, isOrgMember = false) {
  const res = await fetch(`${base}/api/auth/dev-login`, {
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
    const res = await fetch(`${base}/api/projects/${projectId}/exports`, { headers: { Cookie: cookie } });
    assert.equal(res.status, 200);
    const { jobs } = await res.json();
    const job = jobs.find((j) => j.id === jobId);
    if (job && (job.status === 'done' || job.status === 'failed')) return job;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timed out waiting for export job ${jobId}`);
}

test('findTools succeeds and checks TinyTeX paths cleanly', () => {
  const tools = findTools();
  assert.ok(tools.latex === null || typeof tools.latex === 'string');
  assert.ok(tools.dvisvgm === null || typeof tools.dvisvgm === 'string');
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

  const created = await fetch(`${srv.url}/api/projects`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Export Demo', template: 'blank' }),
  });
  assert.equal(created.status, 201);
  const { project } = await created.json();

  await fetch(`${srv.url}/api/projects/${project.id}/shares`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ login: 'bob', role: 'viewer' }),
  });
  await fetch(`${srv.url}/api/projects/${project.id}/invite/respond`, {
    method: 'POST',
    headers: { Cookie: bob.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'accept' }),
  });

  const denied = await fetch(`${srv.url}/api/projects/${project.id}/exports`, {
    method: 'POST',
    headers: { Cookie: outsider.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'single', mode: 'dark' }),
  });
  assert.equal(denied.status, 404);

  const singleRes = await fetch(`${srv.url}/api/projects/${project.id}/exports`, {
    method: 'POST',
    headers: { Cookie: bob.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'single', mode: 'dark' }),
  });
  assert.equal(singleRes.status, 202);
  const { job: singleJob } = await singleRes.json();

  const zipRes = await fetch(`${srv.url}/api/projects/${project.id}/exports`, {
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

  const singleDl = await fetch(`${srv.url}/api/projects/${project.id}/exports/${singleJob.id}/download`, {
    headers: { Cookie: bob.cookie },
  });
  assert.equal(singleDl.status, 200);
  const singleText = await singleDl.text();
  assert.match(singleText, /Export Demo/);
  assert.doesNotMatch(singleText, /live-show\.js/);

  const zipDl = await fetch(`${srv.url}/api/projects/${project.id}/exports/${zipJob.id}/download`, {
    headers: { Cookie: bob.cookie },
  });
  assert.equal(zipDl.status, 200);
  const zipBytes = Buffer.from(await zipDl.arrayBuffer());
  assert.equal(zipBytes.subarray(0, 2).toString('utf8'), 'PK');
  assert.ok(zipBytes.includes(Buffer.from('theme/beeson.js')));

  const pdfDarkRes = await fetch(`${srv.url}/api/projects/${project.id}/exports`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'pdf', mode: 'dark' }),
  });
  assert.equal(pdfDarkRes.status, 202);
  const { job: pdfDarkJob } = await pdfDarkRes.json();

  const pdfLightRes = await fetch(`${srv.url}/api/projects/${project.id}/exports`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'pdf', mode: 'light' }),
  });
  assert.equal(pdfLightRes.status, 202);
  const { job: pdfLightJob } = await pdfLightRes.json();

  const pptxRes = await fetch(`${srv.url}/api/projects/${project.id}/exports`, {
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
    await (await fetch(`${srv.url}/api/projects/${project.id}/exports/${pdfDarkJob.id}/download`, { headers: { Cookie: alice.cookie } })).arrayBuffer(),
  );
  const pdfLightBytes = Buffer.from(
    await (await fetch(`${srv.url}/api/projects/${project.id}/exports/${pdfLightJob.id}/download`, { headers: { Cookie: alice.cookie } })).arrayBuffer(),
  );
  const pptxBytes = Buffer.from(
    await (await fetch(`${srv.url}/api/projects/${project.id}/exports/${pptxJob.id}/download`, { headers: { Cookie: alice.cookie } })).arrayBuffer(),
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
