import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../server/config.ts';
import { startAppServer } from '../server/http.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');

async function jsonReq(baseUrl, path, { method = 'GET', cookie, bearer, body } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const setCookie = res.headers.getSetCookie?.() ?? [];
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data, setCookie, headers: res.headers };
}

function cookieOf(res) {
  const first = res.setCookie.find((c) => c.startsWith('slides_session='));
  return first ? first.split(';')[0] : '';
}

async function bootServer(t, extra = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'slides-app-test-'));
  const config = loadConfig(
    {},
    {
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      dataDir,
      adminLogins: ['ryne'],
      devAuth: true,
      secureCookies: false,
      idleEvictMs: 0,
      ...extra,
    },
  );
  const running = await startAppServer(config, { log: () => {} });
  t.after(async () => {
    await running.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return { running, dataDir, config };
}

test('auth gating, invites, allowlist, zero-project onboarding, and CLI bearer tokens', async (t) => {
  const { running } = await bootServer(t);
  const base = running.url;

  const stranger = await jsonReq(base, '/api/auth/dev-login', { method: 'POST', body: { login: 'stranger', name: 'Stranger', isOrgMember: false } });
  assert.equal(stranger.status, 403);

  const ryneRes = await jsonReq(base, '/api/auth/dev-login', { method: 'POST', body: { login: 'ryne', name: 'Ryne Beeson' } });
  assert.equal(ryneRes.status, 200);
  assert.equal(ryneRes.data.user.role, 'admin');
  const ryneCookie = cookieOf(ryneRes);

  const inviteRes = await jsonReq(base, '/api/admin/invites', { method: 'POST', cookie: ryneCookie, body: { maxUses: 1 } });
  assert.equal(inviteRes.status, 201);
  const inviteToken = inviteRes.data.token;

  const invitedRes = await jsonReq(base, '/api/auth/dev-login', { method: 'POST', body: { login: 'guest-student', name: 'Guest Student', inviteToken } });
  assert.equal(invitedRes.status, 200);
  const guestCookie = cookieOf(invitedRes);

  const reuseInvite = await jsonReq(base, '/api/auth/dev-login', { method: 'POST', body: { login: 'second-stranger', inviteToken } });
  assert.equal(reuseInvite.status, 403);

  const dash = await jsonReq(base, '/api/projects', { cookie: guestCookie });
  assert.equal(dash.status, 200);
  assert.deepEqual(dash.data.projects, []);
  assert.deepEqual(dash.data.pendingInvites, []);

  const allowRes = await jsonReq(base, '/api/admin/allowlist', { method: 'POST', cookie: ryneCookie, body: { login: 'jannik', note: 'PhD student' } });
  assert.equal(allowRes.status, 201);
  const jannikRes = await jsonReq(base, '/api/auth/dev-login', { method: 'POST', body: { login: 'jannik', name: 'Jannik' } });
  assert.equal(jannikRes.status, 200);

  const cliCreate = await jsonReq(base, '/api/auth/cli-tokens', { method: 'POST', cookie: ryneCookie, body: { name: 'MacBook' } });
  assert.equal(cliCreate.status, 201);
  assert.match(cliCreate.data.token, /^slides_/);

  const viaBearer = await jsonReq(base, '/api/auth/me', { bearer: cliCreate.data.token });
  assert.equal(viaBearer.status, 200);
  assert.equal(viaBearer.data.user.login, 'ryne');

  const revokeCli = await jsonReq(base, `/api/auth/cli-tokens/${cliCreate.data.id}`, { method: 'DELETE', cookie: ryneCookie });
  assert.equal(revokeCli.status, 200);
  const afterRevoke = await jsonReq(base, '/api/auth/me', { bearer: cliCreate.data.token });
  assert.equal(afterRevoke.data.user, null);
});

test('pending shares accept and decline, viewer commenting, immediate revocation, show links, and admin ownership reassignment', async (t) => {
  const { running } = await bootServer(t);
  const base = running.url;

  const ryneCookie = cookieOf(await jsonReq(base, '/api/auth/dev-login', { method: 'POST', body: { login: 'ryne', name: 'Ryne' } }));
  const claudioLogin = await jsonReq(base, '/api/auth/dev-login', { method: 'POST', body: { login: 'claudio', name: 'Claudio', isOrgMember: true } });
  const claudioCookie = cookieOf(claudioLogin);
  const jannikLogin = await jsonReq(base, '/api/auth/dev-login', { method: 'POST', body: { login: 'jannik', name: 'Jannik', isOrgMember: true } });
  const jannikCookie = cookieOf(jannikLogin);
  const jannikId = jannikLogin.data.user.id;
  const claudioId = claudioLogin.data.user.id;

  const created = await jsonReq(base, '/api/projects', { method: 'POST', cookie: claudioCookie, body: { title: 'Bifurcation Tracking', kind: 'talk' } });
  assert.equal(created.status, 201);
  const projectId = created.data.project.id;

  const shareRes = await jsonReq(base, `/api/projects/${projectId}/shares`, { method: 'POST', cookie: claudioCookie, body: { login: 'jannik', role: 'viewer' } });
  assert.equal(shareRes.status, 200);
  assert.equal(shareRes.data.status, 'pending');

  const beforeAccept = await jsonReq(base, '/api/projects', { cookie: jannikCookie });
  assert.equal(beforeAccept.data.projects.length, 0);
  assert.equal(beforeAccept.data.pendingInvites.length, 1);
  assert.equal(beforeAccept.data.pendingInvites[0].projectId, projectId);

  const deniedBeforeAccept = await jsonReq(base, `/p/${projectId}/index.html`, { cookie: jannikCookie });
  assert.equal(deniedBeforeAccept.status, 403);

  const accepted = await jsonReq(base, `/api/projects/${projectId}/invite/respond`, { method: 'POST', cookie: jannikCookie, body: { action: 'accept' } });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.data.status, 'accepted');

  const afterAccept = await jsonReq(base, '/api/projects', { cookie: jannikCookie });
  assert.equal(afterAccept.data.projects.length, 1);
  assert.equal(afterAccept.data.projects[0].role, 'viewer');

  const vHello = await jsonReq(base, `/p/${projectId}/.session/hello`, { method: 'POST', cookie: jannikCookie, body: { name: '' } });
  assert.equal(vHello.status, 200);
  assert.equal(vHello.data.role, 'viewer');

  const vOp = await jsonReq(base, `/p/${projectId}/.session/op`, {
    method: 'POST',
    cookie: jannikCookie,
    body: { token: vHello.data.token, client: vHello.data.client, seq: 1, base: vHello.data.v, patches: [{ start: 0, end: 0, text: 'x' }] },
  });
  assert.equal(vOp.status, 403);

  const firstSync = await jsonReq(base, `/p/${projectId}/.session/events?token=${encodeURIComponent(vHello.data.token)}&since=${encodeURIComponent(vHello.data.v)}&hold=0`, {
    cookie: jannikCookie,
  });
  assert.equal(firstSync.status, 200);

  const pollPromise = jsonReq(base, `/p/${projectId}/.session/events?token=${encodeURIComponent(vHello.data.token)}&since=${encodeURIComponent(vHello.data.v)}&hold=5000`, {
    cookie: jannikCookie,
  });
  await new Promise((r) => setTimeout(r, 40));
  const revoke = await jsonReq(base, `/api/projects/${projectId}/shares/${jannikId}`, { method: 'DELETE', cookie: claudioCookie });
  assert.equal(revoke.status, 200);
  const pollRes = await pollPromise;
  assert.equal(pollRes.status, 200);
  assert.deepEqual(pollRes.data.ended, { by: 'Claudio' });

  const afterRevoke = await jsonReq(base, `/p/${projectId}/index.html`, { cookie: jannikCookie });
  assert.equal(afterRevoke.status, 403);

  const second = await jsonReq(base, '/api/projects', { method: 'POST', cookie: claudioCookie, body: { title: 'Poster Draft', kind: 'poster' } });
  assert.equal(second.data.project.kind, 'poster');
  await jsonReq(base, `/api/projects/${second.data.project.id}/shares`, { method: 'POST', cookie: claudioCookie, body: { login: 'jannik', role: 'editor' } });
  const declined = await jsonReq(base, `/api/projects/${second.data.project.id}/invite/respond`, { method: 'POST', cookie: jannikCookie, body: { action: 'decline' } });
  assert.equal(declined.data.status, 'declined');
  const afterDecline = await jsonReq(base, '/api/projects', { cookie: jannikCookie });
  assert.equal(afterDecline.data.projects.length, 0);
  assert.equal(afterDecline.data.pendingInvites.length, 0);

  const showOn = await jsonReq(base, `/api/projects/${projectId}/show-link`, { method: 'POST', cookie: claudioCookie, body: { enabled: true } });
  assert.equal(showOn.status, 200);
  const showToken = showOn.data.showLinkToken;
  assert.ok(showToken);

  const showDeck = await jsonReq(base, `/s/${showToken}/index.html`);
  assert.equal(showDeck.status, 200);
  assert.match(showDeck.data, /Bifurcation Tracking/);
  const showTheme = await jsonReq(base, `/s/${showToken}/theme/beeson.css`);
  assert.equal(showTheme.status, 200);
  const showEdit = await jsonReq(base, `/s/${showToken}/index.html?edit`);
  assert.equal(showEdit.status, 403);
  const showApi = await jsonReq(base, `/s/${showToken}/.session/hello`, { method: 'POST', body: { name: 'Anon' } });
  assert.equal(showApi.status, 403);

  await jsonReq(base, `/api/projects/${projectId}/show-link`, { method: 'POST', cookie: claudioCookie, body: { enabled: false } });
  const showOff = await jsonReq(base, `/s/${showToken}/index.html`);
  assert.equal(showOff.status, 404);

  const allAdmin = await jsonReq(base, '/api/admin/projects', { cookie: ryneCookie });
  assert.equal(allAdmin.status, 200);
  assert.equal(allAdmin.data.projects.length, 2);

  const disableJannik = await jsonReq(base, `/api/admin/users/${jannikId}/status`, { method: 'POST', cookie: ryneCookie, body: { status: 'disabled' } });
  assert.equal(disableJannik.status, 200);
  const disabledMe = await jsonReq(base, '/api/auth/me', { cookie: jannikCookie });
  assert.equal(disabledMe.data.user, null);

  const ryneMe = await jsonReq(base, '/api/auth/me', { cookie: ryneCookie });
  const reassign = await jsonReq(base, `/api/admin/projects/${projectId}/reassign`, {
    method: 'POST',
    cookie: ryneCookie,
    body: { newOwnerId: ryneMe.data.user.id },
  });
  assert.equal(reassign.status, 200);
  const claudioAfterReassign = await jsonReq(base, `/api/projects/${projectId}`, { cookie: claudioCookie });
  assert.equal(claudioAfterReassign.status, 404);
  assert.ok(claudioId);
});

test('scoped file tree, duplicate, cross-project slide transfer, theme upgrade, and idle project eviction', async (t) => {
  const { running } = await bootServer(t, { idleEvictMs: 40 });
  const base = running.url;
  const cookie = cookieOf(await jsonReq(base, '/api/auth/dev-login', { method: 'POST', body: { login: 'claudio', name: 'Claudio', isOrgMember: true } }));

  const src = (await jsonReq(base, '/api/projects', { method: 'POST', cookie, body: { title: 'Source Talk' } })).data.project;
  const dst = (await jsonReq(base, '/api/projects', { method: 'POST', cookie, body: { title: 'Target Talk' } })).data.project;

  const putImg = await fetch(`${base}/api/projects/${src.id}/files/media/orbit.png`, {
    method: 'PUT',
    headers: { cookie },
    body: Buffer.from([137, 80, 78, 71, 1, 2, 3]),
  });
  assert.equal(putImg.status, 200);

  await fetch(`${base}/api/projects/${src.id}/files/figures/phase.tex`, {
    method: 'PUT',
    headers: { cookie },
    body: '\\begin{tikzpicture}\\addplot table {figures/data.csv};\\end{tikzpicture}\n',
  });
  await fetch(`${base}/api/projects/${src.id}/files/figures/data.csv`, {
    method: 'PUT',
    headers: { cookie },
    body: 'x,y\n0,1\n',
  });
  await fetch(`${base}/api/projects/${src.id}/files/figures/phase.js`, {
    method: 'PUT',
    headers: { cookie },
    body: 'Beeson.figure("phase", { dark: "<svg/>", light: "<svg/>" });\n',
  });
  await fetch(`${base}/api/projects/${src.id}/files/preamble.tex`, {
    method: 'PUT',
    headers: { cookie },
    body: '\\newcommand{\\R}{\\mathbb{R}}\n',
  });
  await fetch(`${base}/api/projects/${src.id}/files/references.bib`, {
    method: 'PUT',
    headers: { cookie },
    body: '@article{koon2000,\n  author = {Koon, W. S.},\n  title = {Heteroclinic connections},\n  year = {2000}\n}\n',
  });

  const tree = await jsonReq(base, `/api/projects/${src.id}/files`, { cookie });
  assert.equal(tree.status, 200);
  const paths = tree.data.files.map((f) => f.path);
  assert.ok(paths.includes('index.html'));
  assert.ok(paths.includes('media/orbit.png'));
  assert.ok(paths.includes('figures/phase.tex'));

  const badDelete = await jsonReq(base, `/api/projects/${src.id}/files/index.html`, { method: 'DELETE', cookie });
  assert.equal(badDelete.status, 400);

  await fetch(`${base}/api/projects/${dst.id}/files/media/orbit.png`, {
    method: 'PUT',
    headers: { cookie },
    body: Buffer.from([9, 9, 9, 9]),
  });

  const slideHtml = '<section><h2>Copied</h2><p>In $\\R^3$ <cite data-key="koon2000"></cite></p><img src="media/orbit.png"><div class="tikz" data-figure="phase"></div></section>';
  const transfer = await jsonReq(base, `/api/projects/${dst.id}/transfer-slide`, {
    method: 'POST',
    cookie,
    body: { sourceProjectId: src.id, slideHtml },
  });
  assert.equal(transfer.status, 200);
  assert.match(transfer.data.slideHtml, /src="media\/orbit-2\.png"/);
  assert.deepEqual(transfer.data.addedCitations, ['koon2000']);
  assert.deepEqual(transfer.data.addedMacros, ['\\R']);
  assert.ok(existsSync(join(running.pool.projectDir(dst.id), 'media', 'orbit-2.png')));
  assert.ok(existsSync(join(running.pool.projectDir(dst.id), 'figures', 'phase.tex')));
  assert.ok(existsSync(join(running.pool.projectDir(dst.id), 'figures', 'data.csv')));

  const dup = await jsonReq(base, `/api/projects/${dst.id}/duplicate`, { method: 'POST', cookie, body: { title: 'Target Copy' } });
  assert.equal(dup.status, 201);
  assert.ok(existsSync(join(running.pool.projectDir(dup.data.project.id), 'media', 'orbit-2.png')));

  const legacyHtml = readFileSync(join(running.pool.projectDir(src.id), 'index.html'), 'utf8').replace(
    'data-backdrop="tubes"',
    'data-scene="tubes"',
  ) + '\n';
  await fetch(`${base}/api/projects/${src.id}/files/index.html`, { method: 'PUT', headers: { cookie }, body: legacyHtml });
  const preview = await jsonReq(base, `/api/projects/${src.id}/theme-upgrade`, { cookie });
  assert.equal(preview.status, 200);
  assert.ok(preview.data.hits.some((h) => h.rule.includes('data-scene')));

  const upgraded = await jsonReq(base, `/api/projects/${src.id}/theme-upgrade`, { method: 'POST', cookie, body: {} });
  assert.equal(upgraded.status, 200);
  assert.ok(upgraded.data.hits.some((h) => h.rule.includes('data-scene')));
  const afterHtml = readFileSync(join(running.pool.projectDir(src.id), 'index.html'), 'utf8');
  assert.ok(afterHtml.includes('data-backdrop="tubes"'));

  const deckHit = await jsonReq(base, `/p/${dst.id}/index.html`, { cookie });
  assert.equal(deckHit.status, 200);
  assert.equal(running.pool.isLoaded(dst.id), true);
  await new Promise((r) => setTimeout(r, 70));
  const evicted = await running.pool.sweepIdle();
  assert.ok(evicted.includes(dst.id));
  assert.equal(running.pool.isLoaded(dst.id), false);
});
