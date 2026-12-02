import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { figureScript, parseFigure } from '../../scripts/figures.mjs';
import { loadConfig } from '../server/config.ts';
import { writeProjectFile } from '../server/files.ts';
import { startAppServer } from '../server/http.ts';
import { previewThemeMigration } from '../server/themes.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');

async function jsonReq(baseUrl, path, { method = 'GET', cookie, bearer, body, origin = baseUrl, app = true, headers: extra = {} } = {}) {
  const headers = { ...extra };
  if (cookie) headers.cookie = cookie;
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET' && origin) headers.origin = origin;
  if (method !== 'GET' && app) headers['x-slides-app'] = '1';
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

function put(baseUrl, path, cookie, body) {
  return fetch(`${baseUrl}${path}`, { method: 'PUT', headers: { cookie, origin: baseUrl, 'x-slides-app': '1' }, body });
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

  const putImg = await put(base, `/api/projects/${src.id}/files/media/orbit.png`, cookie, Buffer.from([137, 80, 78, 71, 1, 2, 3]));
  assert.equal(putImg.status, 200);

  await put(base, `/api/projects/${src.id}/files/figures/phase.tex`, cookie, '\\begin{tikzpicture}\\addplot table {figures/data.csv};\\end{tikzpicture}\n');
  await put(base, `/api/projects/${src.id}/files/figures/data.csv`, cookie, 'x,y\n0,1\n');
  await put(base, `/api/projects/${src.id}/files/figures/phase.js`, cookie, 'Beeson.figure("phase", { dark: "<svg/>", light: "<svg/>" });\n');
  await put(base, `/api/projects/${src.id}/files/preamble.tex`, cookie, '\\newcommand{\\R}{\\mathbb{R}}\n');
  await put(base, `/api/projects/${src.id}/files/references.bib`, cookie, '@article{koon2000,\n  author = {Koon, W. S.},\n  title = {Heteroclinic connections},\n  year = {2000}\n}\n');

  const tree = await jsonReq(base, `/api/projects/${src.id}/files`, { cookie });
  assert.equal(tree.status, 200);
  const paths = tree.data.files.map((f) => f.path);
  assert.ok(paths.includes('index.html'));
  assert.ok(paths.includes('media/orbit.png'));
  assert.ok(paths.includes('figures/phase.tex'));

  const badDelete = await jsonReq(base, `/api/projects/${src.id}/files/index.html`, { method: 'DELETE', cookie });
  assert.equal(badDelete.status, 400);

  await put(base, `/api/projects/${dst.id}/files/media/orbit.png`, cookie, Buffer.from([9, 9, 9, 9]));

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
  await put(base, `/api/projects/${src.id}/files/index.html`, cookie, legacyHtml);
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

async function signIn(base, login, extra = {}) {
  const res = await jsonReq(base, '/api/auth/dev-login', { method: 'POST', body: { login, name: login, isOrgMember: true, ...extra } });
  return { cookie: cookieOf(res), id: res.data.user?.id, status: res.status };
}

async function shareAccepted(base, ownerCookie, projectId, login, cookie, role) {
  await jsonReq(base, `/api/projects/${projectId}/shares`, { method: 'POST', cookie: ownerCookie, body: { login, role } });
  await jsonReq(base, `/api/projects/${projectId}/invite/respond`, { method: 'POST', cookie, body: { action: 'accept' } });
}

test('a deck origin of its own takes a one-time ticket, never the dashboard cookie, and the API refuses cross-origin writes', async (t) => {
  const { running } = await bootServer(t, { deckPort: 0 });
  const base = running.url;
  const deck = running.deckOrigin;
  assert.ok(deck && deck !== base);

  const config = await jsonReq(base, '/api/config');
  assert.equal(config.data.deckOrigin, deck);
  assert.equal(config.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(config.headers.get('x-content-type-options'), 'nosniff');

  const owner = await signIn(base, 'claudio');
  const viewer = await signIn(base, 'jannik');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Isolated' } })).data.project;
  const path = `/p/${project.id}`;

  const handoff = await jsonReq(base, `${path}/index.html?edit`, { cookie: owner.cookie });
  assert.equal(handoff.status, 302);
  const location = new URL(handoff.headers.get('location'));
  assert.equal(location.origin, deck);
  assert.equal(location.pathname, `${path}/.auth`);

  assert.equal((await jsonReq(deck, `${path}/index.html`, { cookie: owner.cookie })).status, 401);
  assert.equal((await jsonReq(deck, '/api/auth/me', { cookie: owner.cookie })).status, 404);

  const landed = await jsonReq(deck, `${location.pathname}${location.search}`);
  assert.equal(landed.status, 302);
  assert.equal(landed.headers.get('location'), `${path}/index.html?edit`);
  const projectCookie = landed.setCookie.find((c) => c.startsWith(`slides_proj_${project.id}=`));
  assert.match(projectCookie, /HttpOnly/);
  assert.match(projectCookie, /SameSite=Lax/);
  assert.match(projectCookie, new RegExp(`Path=${path}(;|$)`));
  assert.equal((await jsonReq(deck, `${location.pathname}${location.search}`)).status, 401);

  const deckCookie = projectCookie.split(';')[0];
  const page = await jsonReq(deck, `${path}/index.html`, { cookie: deckCookie });
  assert.equal(page.status, 200);
  assert.match(page.data, /Isolated/);
  assert.equal(page.headers.get('content-security-policy'), null);
  assert.equal((await jsonReq(deck, `/p/other/index.html`, { cookie: deckCookie })).status, 401);

  const minted = await jsonReq(base, `/api/projects/${project.id}/ticket`, { method: 'POST', cookie: owner.cookie });
  assert.equal(minted.status, 200);
  assert.ok(minted.data.launchUrl.startsWith(`${deck}${path}/.auth?ticket=`));

  assert.equal((await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, origin: deck, body: { title: 'Forged' } })).status, 403);
  assert.equal((await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, origin: '' , body: { title: 'Forged' } })).status, 403);
  const formPost = await fetch(`${base}/api/projects`, { method: 'POST', headers: { cookie: owner.cookie, origin: base, 'content-type': 'text/plain' }, body: '{"title":"Forged"}' });
  assert.equal(formPost.status, 403);
  assert.equal((await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, headers: { 'sec-fetch-site': 'cross-site' }, body: { title: 'Forged' } })).status, 403);
  const cli = await jsonReq(base, '/api/auth/cli-tokens', { method: 'POST', cookie: owner.cookie, body: { name: 'Laptop' } });
  assert.equal((await jsonReq(base, '/api/projects', { method: 'POST', bearer: cli.data.token, origin: '', app: false, body: { title: 'From CLI' } })).status, 201);
  assert.equal((await jsonReq(base, '/api/projects', { cookie: owner.cookie })).data.projects.length, 2);

  await jsonReq(base, `/api/projects/${project.id}/show-link`, { method: 'POST', cookie: owner.cookie, body: { enabled: true } });
  const showToken = (await jsonReq(base, `/api/projects/${project.id}/show-link`, { method: 'POST', cookie: owner.cookie, body: { enabled: true } })).data.showLinkToken;
  const showRedirect = await jsonReq(base, `/s/${showToken}/index.html`);
  assert.equal(showRedirect.status, 302);
  assert.equal(showRedirect.headers.get('location'), `${deck}/s/${showToken}/index.html`);
  assert.equal((await jsonReq(deck, `/s/${showToken}/index.html`)).status, 200);
  const shown = await running.store.getByShowToken(showToken);
  assert.deepEqual(Object.keys(shown).sort(), ['id', 'kind', 'showLinkEnabled', 'slug', 'themeVersion', 'title']);

  await shareAccepted(base, owner.cookie, project.id, 'jannik', viewer.cookie, 'viewer');
  const viewerTicket = (await jsonReq(base, `/api/projects/${project.id}/ticket`, { method: 'POST', cookie: viewer.cookie })).data.launchUrl;
  const viewerLanded = await jsonReq(deck, new URL(viewerTicket).pathname + new URL(viewerTicket).search);
  const viewerCookie = viewerLanded.setCookie[0].split(';')[0];
  assert.equal((await jsonReq(deck, `${path}/index.html`, { cookie: viewerCookie })).status, 200);
  await jsonReq(base, `/api/projects/${project.id}/shares/${viewer.id}`, { method: 'DELETE', cookie: owner.cookie });
  assert.equal((await jsonReq(deck, `${path}/index.html`, { cookie: viewerCookie })).status, 403);
});

test('raw previews are sandboxed, and decks on the shared origin get a protective policy', async (t) => {
  const { running } = await bootServer(t);
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Raw' } })).data.project;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
  assert.equal((await put(base, `/api/projects/${project.id}/files/media/evil.svg`, owner.cookie, svg)).status, 200);
  const raw = await fetch(`${base}/api/projects/${project.id}/files/media/evil.svg?raw=1`, { headers: { cookie: owner.cookie } });
  assert.equal(raw.status, 200);
  assert.equal(raw.headers.get('content-security-policy'), "default-src 'none'; sandbox");
  assert.equal(raw.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await raw.text(), svg);
  const page = await jsonReq(base, `/p/${project.id}/index.html`, { cookie: owner.cookie });
  assert.equal(page.headers.get('content-security-policy'), "object-src 'none'; base-uri 'self'; form-action 'self'");
  assert.match(page.data, /Beeson\.start\(\{\}\);/);
  assert.match(page.data, /theme\/vendor\/reveal\/reveal\.js/);
});

test('a viewer comments, a disabled user loses polls and CLI tokens, a CLI token mints no other, and OAuth binds to the provider id', async (t) => {
  const { running } = await bootServer(t);
  const base = running.url;
  const admin = await signIn(base, 'ryne');
  const owner = await signIn(base, 'claudio');
  const viewer = await signIn(base, 'jannik');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Comments' } })).data.project;
  await shareAccepted(base, owner.cookie, project.id, 'jannik', viewer.cookie, 'viewer');

  const hello = (await jsonReq(base, `/p/${project.id}/.session/hello`, { method: 'POST', cookie: viewer.cookie, body: { name: '' } })).data;
  const html = (await jsonReq(base, `/api/projects/${project.id}/files/index.html`, { cookie: owner.cookie })).data.text;
  const slideStart = html.indexOf('<section>');
  const posted = await jsonReq(base, `/p/${project.id}/.session/comments`, {
    method: 'POST',
    cookie: viewer.cookie,
    body: { token: hello.token, anchor: null, slide: { start: slideStart, end: slideStart + 9 }, base: hello.v, text: 'Clear slide' },
  });
  assert.equal(posted.status, 200);
  const listed = await jsonReq(base, `/p/${project.id}/.session/comments?token=${encodeURIComponent(hello.token)}`, { cookie: viewer.cookie });
  assert.deepEqual(listed.data.comments.map((c) => c.text), ['Clear slide']);

  const cli = await jsonReq(base, '/api/auth/cli-tokens', { method: 'POST', cookie: viewer.cookie, body: { name: 'Laptop' } });
  assert.equal(cli.status, 201);
  const minted = await jsonReq(base, '/api/auth/cli-tokens', { method: 'POST', bearer: cli.data.token, body: { name: 'Second' } });
  assert.equal(minted.status, 403);
  assert.equal((await jsonReq(base, '/api/auth/cli-tokens', { cookie: viewer.cookie })).data.tokens.length, 1);

  const events = (hold) => jsonReq(base, `/p/${project.id}/.session/events?token=${encodeURIComponent(hello.token)}&since=${encodeURIComponent(hello.v)}&hold=${hold}`, { cookie: viewer.cookie });
  assert.equal((await events(0)).status, 200);
  const poll = events(5000);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal((await jsonReq(base, `/api/admin/users/${viewer.id}/status`, { method: 'POST', cookie: admin.cookie, body: { status: 'disabled' } })).status, 200);
  const ended = await poll;
  assert.equal(ended.status, 200);
  assert.deepEqual(ended.data.ended, { by: 'ryne' });
  assert.equal((await jsonReq(base, '/api/auth/me', { bearer: cli.data.token })).data.user, null);
  assert.equal((await jsonReq(base, `/p/${project.id}/index.html`, { bearer: cli.data.token })).status, 401);

  const first = await signIn(base, 'alice', { externalId: 'gh-1' });
  assert.equal(first.status, 200);
  const recycled = await signIn(base, 'alice', { externalId: 'gh-2', isOrgMember: false });
  assert.equal(recycled.status, 403);
  const newcomer = await signIn(base, 'alice', { externalId: 'gh-3' });
  assert.notEqual(newcomer.id, first.id);
  const renamed = await signIn(base, 'alice-renamed', { externalId: 'gh-1' });
  assert.equal(renamed.id, first.id);
  assert.equal((await jsonReq(base, '/api/auth/me', { cookie: renamed.cookie })).data.user.login, 'alice-renamed');
});

test('a mixed PATCH changes nothing, and access lost while a body is read refuses the write', async (t) => {
  const { running } = await bootServer(t);
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const editor = await signIn(base, 'jannik');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Kept' } })).data.project;
  await shareAccepted(base, owner.cookie, project.id, 'jannik', editor.cookie, 'editor');

  const mixed = await jsonReq(base, `/api/projects/${project.id}`, { method: 'PATCH', cookie: editor.cookie, body: { title: 'Changed', githubRepo: 'evil/repo' } });
  assert.equal(mixed.status, 403);
  const after = (await jsonReq(base, `/api/projects/${project.id}`, { cookie: owner.cookie })).data.project;
  assert.equal(after.title, 'Kept');
  assert.equal(after.githubRepo, undefined);

  const target = new URL(`${base}/api/projects/${project.id}/files/media/late.png`);
  const slow = new Promise((done, fail) => {
    const req = request(
      { host: target.hostname, port: target.port, path: target.pathname, method: 'PUT', headers: { cookie: editor.cookie, origin: base, 'x-slides-app': '1', 'content-length': 8 } },
      (res) => {
        res.resume();
        res.on('end', () => done(res.statusCode));
      },
    );
    req.on('error', fail);
    req.write(Buffer.from([1, 2, 3, 4]));
    setTimeout(async () => {
      await jsonReq(base, `/api/projects/${project.id}/shares/${editor.id}`, { method: 'DELETE', cookie: owner.cookie });
      req.end(Buffer.from([5, 6, 7, 8]));
    }, 40);
  });
  assert.equal(await slow, 403);
  assert.equal(existsSync(join(running.pool.projectDir(project.id), 'media', 'late.png')), false);
});

test('the pool serializes evictions and opens, refuses deleted projects, and two saves of index.html in one millisecond both land', async (t) => {
  const { running } = await bootServer(t);
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Pool' } })).data.project;
  const { pool } = running;

  const first = await pool.get(project.id, project.slug, project.themeVersion);
  const order = [];
  const close = first.close;
  first.close = async (...args) => {
    const unwritten = await close(...args);
    order.push('closed');
    return unwritten;
  };
  const evicting = pool.evict(project.id);
  const reopening = pool.get(project.id, project.slug, project.themeVersion).then((session) => {
    order.push('opened');
    return session;
  });
  await evicting;
  const second = await reopening;
  assert.deepEqual(order, ['closed', 'opened']);
  assert.notEqual(first, second);
  assert.equal(pool.isLoaded(project.id), true);
  assert.equal(await pool.get(project.id, project.slug, project.themeVersion), second);

  const dir = pool.projectDir(project.id);
  const before = second.authority.text;
  const one = Buffer.from(before.replace('First slide', 'Second slide'));
  const two = Buffer.from(before.replace('First slide', 'Third slide'));
  const clock = Date.now;
  const frozen = clock();
  Date.now = () => frozen;
  let saves;
  try {
    saves = await Promise.all([writeProjectFile(dir, 'index.html', one, 1e6, second, 'p'), writeProjectFile(dir, './index.html', two, 1e6, second, 'p')]);
  } finally {
    Date.now = clock;
  }
  assert.deepEqual(saves.map((s) => s.ok), [true, true]);
  assert.match(second.authority.text, /Third slide/);
  assert.doesNotMatch(second.authority.text, /First slide/);

  const deleted = await jsonReq(base, `/api/projects/${project.id}`, { method: 'DELETE', cookie: owner.cookie });
  assert.equal(deleted.status, 200);
  await assert.rejects(pool.get(project.id, project.slug, project.themeVersion), /project not found/);
  assert.equal(existsSync(dir), false);
});

test('links are neither listed, read, written, nor followed by a transfer, and a colliding figure is transferred under one new name', async (t) => {
  const { running } = await bootServer(t);
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const src = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Source' } })).data.project;
  const dst = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Target' } })).data.project;
  const srcDir = running.pool.projectDir(src.id);
  const dstDir = running.pool.projectDir(dst.id);
  const outside = mkdtempSync(join(tmpdir(), 'slides-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(join(outside, 'secret.png'), 'secret');
  symlinkSync(join(outside, 'secret.png'), join(srcDir, 'media', 'leak.png'));
  symlinkSync(outside, join(srcDir, 'media', 'out'));

  const tree = (await jsonReq(base, `/api/projects/${src.id}/files`, { cookie: owner.cookie })).data.files.map((f) => f.path);
  assert.ok(!tree.some((p) => p.includes('leak') || p.includes('out/')));
  assert.equal((await jsonReq(base, `/api/projects/${src.id}/files/media/leak.png`, { cookie: owner.cookie })).status, 404);
  assert.equal((await fetch(`${base}/api/projects/${src.id}/files/media/leak.png?raw=1`, { headers: { cookie: owner.cookie } })).status, 404);
  assert.equal((await put(base, `/api/projects/${src.id}/files/media/leak.png`, owner.cookie, 'overwrite')).status, 403);
  assert.equal((await put(base, `/api/projects/${src.id}/files/media/out/new.png`, owner.cookie, 'escape')).status, 403);
  assert.equal(readFileSync(join(outside, 'secret.png'), 'utf8'), 'secret');
  assert.deepEqual(readdirSync(outside), ['secret.png']);

  const leak = await jsonReq(base, `/api/projects/${dst.id}/transfer-slide`, { method: 'POST', cookie: owner.cookie, body: { sourceProjectId: src.id, slideHtml: '<section><img src="media/leak.png"></section>' } });
  assert.equal(leak.status, 200);
  assert.deepEqual(leak.data.copiedMedia, []);
  assert.equal(existsSync(join(dstDir, 'media', 'leak.png')), false);

  const figure = { hash: 'abc', dark: '<svg/>', light: '<svg/>' };
  await put(base, `/api/projects/${src.id}/files/figures/phase.tex`, owner.cookie, '\\begin{tikzpicture}\\addplot table {figures/data.csv};\\end{tikzpicture}\n');
  await put(base, `/api/projects/${src.id}/files/figures/data.csv`, owner.cookie, 'x,y\n0,1\n');
  await put(base, `/api/projects/${src.id}/files/figures/phase.js`, owner.cookie, figureScript('phase', figure));
  await put(base, `/api/projects/${dst.id}/files/figures/phase.tex`, owner.cookie, '\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}\n');
  await put(base, `/api/projects/${dst.id}/files/figures/data.csv`, owner.cookie, 'x,y\n9,9\n');
  const moved = await jsonReq(base, `/api/projects/${dst.id}/transfer-slide`, {
    method: 'POST',
    cookie: owner.cookie,
    body: { sourceProjectId: src.id, slideHtml: '<section><div class="tikz" data-figure="phase"></div></section>' },
  });
  assert.equal(moved.status, 200);
  assert.match(moved.data.slideHtml, /data-figure="phase-2"/);
  assert.match(readFileSync(join(dstDir, 'figures', 'phase-2.tex'), 'utf8'), /table \{figures\/data-2\.csv\}/);
  assert.equal(readFileSync(join(dstDir, 'figures', 'data-2.csv'), 'utf8'), 'x,y\n0,1\n');
  assert.deepEqual(parseFigure(readFileSync(join(dstDir, 'figures', 'phase-2.js'), 'utf8'), 'phase-2'), figure);
  assert.match(readFileSync(join(dstDir, 'figures', 'phase.tex'), 'utf8'), /\\draw/);

  rmSync(join(dstDir, 'media'), { recursive: true });
  symlinkSync(outside, join(dstDir, 'media'));
  await put(base, `/api/projects/${src.id}/files/media/orbit.png`, owner.cookie, 'orbit');
  const escaped = await jsonReq(base, `/api/projects/${dst.id}/transfer-slide`, { method: 'POST', cookie: owner.cookie, body: { sourceProjectId: src.id, slideHtml: '<section><img src="media/orbit.png"></section>' } });
  assert.equal(escaped.status, 403);
  assert.deepEqual(readdirSync(outside), ['secret.png']);
});

test('the theme migration patches start tags only, and an unknown theme version is refused', async (t) => {
  const html = [
    '<pre>data-scene="tubes" class="panel"</pre>',
    '<code class="panel">x</code>',
    "<div class='panel figure' data-plot-run='1' data-scene=\"tubes\">panel data-scene=</div>",
    '<p class="fragment late" style="--late: 1.2s; --panel-text: red">x</p>',
    '<div data-surface-stage="wells"></div>',
    '<script type="application/json" id="plot">{"curves": [{"draw": 2, "label": "draw"}], "regions": [{"spread": 1}]}</script>',
    '<style>.x { color: var(--panel); }</style>',
  ].join('\n');
  const { nextHtml, hits } = previewThemeMigration(html);
  assert.equal(
    nextHtml,
    [
      '<pre>data-scene="tubes" class="panel"</pre>',
      '<code class="panel">x</code>',
      "<div class='text-column figure' data-plot-once='1' data-backdrop=\"tubes\">panel data-scene=</div>",
      '<p class="fragment late" style="--delay: 1.2s; --text-column-text: red">x</p>',
      '<div data-surface-state="gravitational"></div>',
      '<script type="application/json" id="plot">{"curves": [{"wipe": 2, "label": "draw"}], "regions": [{"iris": 1}]}</script>',
      '<style>.x { color: var(--text-column); }</style>',
    ].join('\n'),
  );
  assert.ok(hits.some((h) => h.rule === 'data-scene to data-backdrop' && h.count === 1));

  const { running } = await bootServer(t);
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Versions' } })).data.project;
  for (const targetVersion of ['../../etc', 'not-installed']) {
    const refused = await jsonReq(base, `/api/projects/${project.id}/theme-upgrade`, { method: 'POST', cookie: owner.cookie, body: { targetVersion } });
    assert.equal(refused.status, 400);
  }
  assert.equal((await jsonReq(base, `/api/projects/${project.id}`, { cookie: owner.cookie })).data.project.themeVersion, project.themeVersion);
  execFileSync('git', ['check-ignore', '-q', 'app/.data/store.json'], { cwd: REPO_ROOT });
});
