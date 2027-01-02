import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { request } from 'node:http';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { figureHash, figureScript, parseFigure } from '../../scripts/figures.mjs';
import { loadConfig, projectOrigin } from '../server/config.ts';
import { blankDeckHtml, duplicateProjectFolder, initProjectFolder, projectFolder, readOnlyNoFollow, writeProjectFile } from '../server/files.ts';
import { startAppServer } from '../server/http.ts';
import { transferSlideAssets } from '../server/transfer.ts';
import { getFunctionName, makeFunctionReference } from 'convex/server';
import { convexToJson, jsonToConvex } from 'convex/values';
import { Storage } from '../server/storage.ts';
import { ConvexStore, FileStore } from '../server/store.ts';
import * as adminModule from '../convex/admin.ts';
import * as authModule from '../convex/auth.ts';
import * as exportsModule from '../convex/exports.ts';
import * as projectsModule from '../convex/projects.ts';
import { listAllProjects, reassignProjectOwner, revokeInvite } from '../convex/admin.ts';
import { authenticateOAuth } from '../convex/auth.ts';
import { enqueue, listForProject } from '../convex/exports.ts';
import { deleteProject, getAccess, getAccessForUser, listDashboard, listMembers, setShowLink, updateProject } from '../convex/projects.ts';
import schema from '../convex/schema.ts';
import { listThemeVersions, previewThemeMigration, resolveTheme } from '../server/themes.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const LOGO_BACKDROP = '<div class="backdrop" data-trajectories="brand/transfer.js" data-duration="20" data-cx="-0.84" data-cy="0" data-half="1.128"></div>';
const LEGACY_BACKDROP = '<div class="backdrop" data-scene="tubes"></div>';

test('the title slide of a blank talk has the transfer of the Beeson logo as its backdrop, as in the demo deck', () => {
  const demo = readFileSync(join(REPO_ROOT, 'index.html'), 'utf8');
  assert.ok(demo.includes(LOGO_BACKDROP));
  const blank = blankDeckHtml('Orbits');
  assert.ok(blank.includes(`<section class="title">\n  ${LOGO_BACKDROP}`));
  assert.doesNotMatch(blank, /tubes/);
  assert.match(blankDeckHtml('  '), /<h1>Your Title<\/h1>/);
});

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

async function bootServer(t, extra = {}, log = () => {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'tycho-talk-test-'));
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
  const running = await startAppServer(config, { log });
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
  assert.equal(reuseInvite.data.error, 'this invite link no longer works, ask for a new one');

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
  assert.deepEqual(pollRes.data.ended, { by: 'Claudio', removed: true });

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
  assert.match(showOff.headers.get('content-type'), /^text\/html/);
  assert.match(showOff.data, /This show link no longer works/);
  const showOffRoot = await jsonReq(base, `/s/${showToken}/`);
  assert.match(showOffRoot.data, /This show link no longer works/);
  const showOffAsset = await jsonReq(base, `/s/${showToken}/theme/beeson.css`);
  assert.deepEqual([showOffAsset.status, showOffAsset.data.error], [404, 'show link not found']);

  const showAgain = await jsonReq(base, `/api/projects/${projectId}/show-link`, { method: 'POST', cookie: claudioCookie, body: { enabled: true } });
  assert.notEqual(showAgain.data.showLinkToken, showToken);
  assert.equal((await jsonReq(base, `/s/${showToken}/index.html`)).status, 404);
  assert.equal((await jsonReq(base, `/s/${showAgain.data.showLinkToken}/index.html`)).status, 200);
  const showStill = await jsonReq(base, `/api/projects/${projectId}/show-link`, { method: 'POST', cookie: claudioCookie, body: { enabled: true } });
  assert.equal(showStill.data.showLinkToken, showAgain.data.showLinkToken);
  await jsonReq(base, `/api/projects/${projectId}/show-link`, { method: 'POST', cookie: claudioCookie, body: { enabled: false } });

  const allAdmin = await jsonReq(base, '/api/admin/projects', { cookie: ryneCookie });
  assert.equal(allAdmin.status, 200);
  assert.equal(allAdmin.data.projects.length, 2);
  assert.ok(allAdmin.data.projects.every((p) => !('showLinkToken' in p) && !('slug' in p)));
  assert.equal((await jsonReq(base, `/api/projects/${projectId}`, { cookie: ryneCookie })).status, 404);
  assert.equal((await jsonReq(base, `/p/${projectId}/index.html`, { cookie: ryneCookie })).status, 403);
  assert.equal((await jsonReq(base, `/api/projects/${projectId}/exports`, { method: 'POST', cookie: ryneCookie, body: { format: 'pdf' } })).status, 404);
  assert.equal((await jsonReq(base, `/api/projects/${projectId}/git/link`, { method: 'POST', cookie: ryneCookie, body: { repo: 'beeson-group/x' } })).status, 404);
  assert.equal((await jsonReq(base, `/api/projects/${projectId}`, { method: 'DELETE', cookie: ryneCookie })).status, 404);

  const disableJannik = await jsonReq(base, `/api/admin/users/${jannikId}/status`, { method: 'POST', cookie: ryneCookie, body: { status: 'disabled' } });
  assert.equal(disableJannik.status, 200);
  const disabledMe = await jsonReq(base, '/api/auth/me', { cookie: jannikCookie });
  assert.equal(disabledMe.data.user, null);

  const ryneMe = await jsonReq(base, '/api/auth/me', { cookie: ryneCookie });
  const toRyne = () => jsonReq(base, `/api/admin/projects/${projectId}/reassign`, { method: 'POST', cookie: ryneCookie, body: { newOwnerId: ryneMe.data.user.id } });
  const unshared = await toRyne();
  assert.deepEqual([unshared.status, unshared.data.error], [400, 'the talk must be shared with its new owner']);
  await shareAccepted(base, claudioCookie, projectId, 'ryne', ryneCookie, 'viewer');
  assert.equal((await toRyne()).status, 200);
  assert.equal((await jsonReq(base, `/api/projects/${projectId}`, { cookie: ryneCookie })).data.project.role, 'owner');
  const claudioAfterReassign = await jsonReq(base, `/api/projects/${projectId}`, { cookie: claudioCookie });
  assert.equal(claudioAfterReassign.status, 404);
  assert.ok(claudioId);
});

test('the token of the show link of a project is sent to its owner and to no other role', async (t) => {
  const { running } = await bootServer(t);
  const base = running.url;
  const member = async (login) => cookieOf(await jsonReq(base, '/api/auth/dev-login', { method: 'POST', body: { login, name: login, isOrgMember: true } }));
  const owner = await member('claudio');
  const editor = await member('jannik');
  const viewer = await member('maria');
  const projectId = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner, body: { title: 'Show Link' } })).data.project.id;
  await shareAccepted(base, owner, projectId, 'jannik', editor, 'editor');
  await shareAccepted(base, owner, projectId, 'maria', viewer, 'viewer');
  const token = (await jsonReq(base, `/api/projects/${projectId}/show-link`, { method: 'POST', cookie: owner, body: { enabled: true } })).data.showLinkToken;
  assert.ok(token);

  const seen = async (cookie) => {
    const listed = (await jsonReq(base, '/api/projects', { cookie })).data.projects.find((p) => p.id === projectId);
    const one = (await jsonReq(base, `/api/projects/${projectId}`, { cookie })).data.project;
    assert.equal(listed.showLinkEnabled, true);
    assert.equal(one.showLinkEnabled, true);
    return [listed.showLinkToken, one.showLinkToken];
  };
  assert.deepEqual(await seen(owner), [token, token]);
  assert.deepEqual(await seen(editor), [undefined, undefined]);
  assert.deepEqual(await seen(viewer), [undefined, undefined]);
  const renamed = await jsonReq(base, `/api/projects/${projectId}`, { method: 'PATCH', cookie: editor, body: { title: 'Renamed' } });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.project.title, 'Renamed');
  assert.equal('showLinkToken' in renamed.data.project, false);
  const owned = await jsonReq(base, `/api/projects/${projectId}`, { method: 'PATCH', cookie: owner, body: { title: 'Owned' } });
  assert.equal(owned.data.project.showLinkToken, token);
});

test('scoped file tree, duplicate, cross-project slide transfer, theme upgrade, and idle project eviction', async (t) => {
  const { running } = await bootServer(t, { idleEvictMs: 40 });
  const base = running.url;
  const cookie = cookieOf(await jsonReq(base, '/api/auth/dev-login', { method: 'POST', body: { login: 'claudio', name: 'Claudio', isOrgMember: true } }));

  const src = (await jsonReq(base, '/api/projects', { method: 'POST', cookie, body: { title: 'Source Talk' } })).data.project;
  const dst = (await jsonReq(base, '/api/projects', { method: 'POST', cookie, body: { title: 'Target Talk' } })).data.project;

  const putImg = await put(base, `/api/projects/${src.id}/files/figures/orbit.png`, cookie, Buffer.from([137, 80, 78, 71, 1, 2, 3]));
  assert.equal(putImg.status, 200);

  await put(base, `/api/projects/${src.id}/files/tikz/phase.tex`, cookie, '\\begin{tikzpicture}\\addplot table {data/data.csv};\\end{tikzpicture}\n');
  await put(base, `/api/projects/${src.id}/files/data/data.csv`, cookie, 'x,y\n0,1\n');
  await put(base, `/api/projects/${src.id}/files/tikz/phase.js`, cookie, figureScript('phase', { hash: 'old', dark: '<svg/>', light: '<svg/>' }));
  await put(base, `/api/projects/${src.id}/files/preamble.tex`, cookie, '\\newcommand{\\R}{\\mathbb{R}}\n');
  await put(base, `/api/projects/${src.id}/files/references.bib`, cookie, '@article{koon2000,\n  author = {Koon, W. S.},\n  title = {Heteroclinic connections},\n  year = {2000}\n}\n');

  const tree = await jsonReq(base, `/api/projects/${src.id}/files`, { cookie });
  assert.equal(tree.status, 200);
  const paths = tree.data.files.map((f) => f.path);
  assert.ok(paths.includes('index.html'));
  assert.ok(paths.includes('figures/orbit.png'));
  assert.ok(paths.includes('tikz/phase.tex'));

  const badDelete = await jsonReq(base, `/api/projects/${src.id}/files/index.html`, { method: 'DELETE', cookie });
  assert.equal(badDelete.status, 400);

  await put(base, `/api/projects/${dst.id}/files/figures/orbit.png`, cookie, Buffer.from([9, 9, 9, 9]));

  const slideHtml = '<section><h2>Copied</h2><p>In $\\R^3$ <cite data-key="koon2000"></cite></p><img src="figures/orbit.png"><div class="tikz" data-figure="phase"></div></section>';
  const transfer = await jsonReq(base, `/api/projects/${dst.id}/transfer-slide`, {
    method: 'POST',
    cookie,
    body: { sourceProjectId: src.id, slideHtml },
  });
  assert.equal(transfer.status, 200);
  assert.match(transfer.data.slideHtml, /src="figures\/orbit-2\.png"/);
  assert.deepEqual(transfer.data.addedCitations, ['koon2000']);
  assert.deepEqual(transfer.data.addedMacros, ['\\R']);
  assert.ok(existsSync(join(running.pool.projectDir(dst.id), 'figures', 'orbit-2.png')));
  assert.ok(existsSync(join(running.pool.projectDir(dst.id), 'tikz', 'phase.tex')));
  assert.ok(existsSync(join(running.pool.projectDir(dst.id), 'data', 'data.csv')));

  const dup = await jsonReq(base, `/api/projects/${dst.id}/duplicate`, { method: 'POST', cookie, body: { title: 'Target Copy' } });
  assert.equal(dup.status, 201);
  assert.ok(existsSync(join(running.pool.projectDir(dup.data.project.id), 'figures', 'orbit-2.png')));

  const legacyHtml = readFileSync(join(running.pool.projectDir(src.id), 'index.html'), 'utf8').replace(LOGO_BACKDROP, LEGACY_BACKDROP) + '\n';
  await put(base, `/api/projects/${src.id}/files/index.html`, cookie, legacyHtml);
  const preview = await jsonReq(base, `/api/projects/${src.id}/theme-upgrade`, { cookie });
  assert.equal(preview.status, 200);
  assert.ok(preview.data.hits.some((h) => h.rule.includes('data-scene')));

  const upgraded = await jsonReq(base, `/api/projects/${src.id}/theme-upgrade`, { method: 'POST', cookie, body: { targetVersion: preview.data.targetVersion } });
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
  assert.match(projectCookie, /Max-Age=3600(;|$)/);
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

test('a request with two cookies of the session, or of one project, is answered as signed out', async (t) => {
  const { running } = await bootServer(t, { deckPort: 0 });
  const base = running.url;
  const deck = running.deckOrigin;
  const claudio = await signIn(base, 'claudio');
  const jannik = await signIn(base, 'jannik');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: claudio.cookie, body: { title: 'Twice' } })).data.project;
  await shareAccepted(base, claudio.cookie, project.id, 'jannik', jannik.cookie, 'editor');
  const loginOf = async (cookie) => (await jsonReq(base, '/api/auth/me', { cookie })).data.user?.login ?? null;
  assert.equal(await loginOf(claudio.cookie), 'claudio');
  for (const cookie of [`${claudio.cookie}; ${jannik.cookie}`, `${jannik.cookie}; ${claudio.cookie}`, `${claudio.cookie}; other=1; ${claudio.cookie}`]) {
    assert.equal(await loginOf(cookie), null, cookie);
    assert.equal((await jsonReq(base, '/api/projects', { cookie })).status, 401, cookie);
    assert.equal((await jsonReq(base, '/api/projects', { method: 'POST', cookie, body: { title: 'As somebody else' } })).status, 401, cookie);
    assert.equal((await jsonReq(base, `/p/${project.id}/index.html`, { cookie })).status, 401, cookie);
  }
  assert.equal(await loginOf(`constructor=1; ${claudio.cookie}; other=1`), 'claudio');

  const page = `/p/${project.id}/index.html`;
  const landed = async (cookie) => (await land(deck, (await jsonReq(base, `/api/projects/${project.id}/ticket`, { method: 'POST', cookie })).data.launchUrl)).cookie;
  const [mine, theirs] = [await landed(claudio.cookie), await landed(jannik.cookie)];
  assert.equal((await jsonReq(deck, page, { cookie: mine })).status, 200);
  for (const cookie of [`${mine}; ${theirs}`, `${theirs}; ${mine}`]) {
    assert.equal((await jsonReq(deck, page, { cookie })).status, 401, cookie);
  }
});

test('over HTTPS, the session and the OAuth state are read only from cookies that are bound to the host of the dashboard', async (t) => {
  const { running } = await bootServer(t, { secureCookies: true, githubClientId: 'id', githubClientSecret: 'secret' });
  const base = running.url;
  const fetched = globalThis.fetch;
  globalThis.fetch = (url, init) => (String(url).startsWith(base) ? fetched(url, init) : Promise.reject(new Error(`a test reached ${url}`)));
  t.after(() => {
    globalThis.fetch = fetched;
  });
  const bound = (name, maxAge) => new RegExp(`^__Host-${name}=[^;]*; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax; Secure$`);

  const login = await jsonReq(base, '/api/auth/dev-login', { method: 'POST', body: { login: 'claudio', name: 'Claudio', isOrgMember: true } });
  assert.match(login.setCookie[0], bound('slides_session', 2592000));
  const token = login.setCookie[0].split(';')[0].split('=')[1];
  const loginOf = async (cookie) => (await jsonReq(base, '/api/auth/me', { cookie })).data.user?.login ?? null;
  assert.equal(await loginOf(`__Host-slides_session=${token}`), 'claudio');
  assert.equal(await loginOf(`slides_session=${token}`), null);
  assert.equal(await loginOf(`__host-slides_session=${token}`), null);
  assert.equal(await loginOf(`slides_session=${token}; __Host-slides_session=${token}`), 'claudio');

  const start = await jsonReq(base, '/api/auth/github');
  assert.match(start.setCookie[0], bound('slides_oauth_state', 600));
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const callback = (cookie) => jsonReq(base, `/api/auth/github/callback?code=x&state=${state}`, { cookie });
  for (const cookie of [`slides_oauth_state=${state}`, `__Host-slides_oauth_state=${state}; __Host-slides_oauth_state=${state}`]) {
    const refused = await callback(cookie);
    assert.equal(refused.headers.get('location'), '/login?error=The%20sign-in%20expired.%20Please%20try%20again.', cookie);
    assert.deepEqual(refused.setCookie, [], cookie);
  }
  assert.match((await callback(`__Host-slides_oauth_state=${state}`)).headers.get('location'), /^\/login\?error=a%20test%20reached%20https%3A%2F%2Fgithub\.com/);

  const out = await jsonReq(base, '/api/auth/logout', { method: 'POST', cookie: `__Host-slides_session=${token}` });
  assert.match(out.setCookie[0], bound('slides_session', 0));
  assert.equal(await loginOf(`__Host-slides_session=${token}`), null);
});

test('raw previews are sandboxed, and decks on the shared origin get a protective policy', async (t) => {
  const { running } = await bootServer(t);
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Raw' } })).data.project;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
  assert.equal((await put(base, `/api/projects/${project.id}/files/figures/evil.svg`, owner.cookie, svg)).status, 200);
  const raw = await fetch(`${base}/api/projects/${project.id}/files/figures/evil.svg?raw=1`, { headers: { cookie: owner.cookie } });
  assert.equal(raw.status, 200);
  assert.equal(raw.headers.get('content-security-policy'), "default-src 'none'; sandbox");
  assert.equal(raw.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await raw.text(), svg);
  const page = await jsonReq(base, `/p/${project.id}/index.html`, { cookie: owner.cookie });
  assert.equal(page.headers.get('content-security-policy'), "object-src 'none'; base-uri 'self'; form-action 'self'");
  assert.match(page.data, /Beeson\.start\(\{\}\);/);
  assert.match(page.data, /theme\/vendor\/reveal\/reveal\.js/);
});

test('a proxy is told to keep every byte of the deck and of the files that the editor and the CLI read, e.g. the email obfuscation of Cloudflare', async (t) => {
  const { running } = await bootServer(t);
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Proxied' } })).data.project;
  assert.equal((await put(base, `/api/projects/${project.id}/files/figures/plot.png`, owner.cookie, 'png')).status, 200);
  for (const path of [`/api/projects/${project.id}/files/index.html?raw=1`, `/api/projects/${project.id}/files/figures/plot.png?raw=1`, `/p/${project.id}/index.html`, `/p/${project.id}/index.html?edit&session`, `/p/${project.id}/figures/plot.png`]) {
    const res = await fetch(`${base}${path}`, { headers: { cookie: owner.cookie, 'sec-fetch-mode': 'cors' } });
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('cache-control') ?? '', /(^|, )no-transform(,|$)/, path);
  }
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
  assert.deepEqual(ended.data.ended, { by: 'ryne', removed: true });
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

test('the limit of an account is stored only after its talks are measured', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'slides-storage-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const MB = 1024 ** 2;
  const account = { ownerId: 'owner', projectIds: ['talk', 'unread'], ofLab: false };
  const store = { storageOf: async () => ({ ...account }), setStorageLimit: async (_id, limitBytes) => void (account.limitBytes = limitBytes) };
  const started = () => new Storage({ dataDir, accountBytes: MB, freeBytes: 0, projectWarnBytes: MB }, store);
  const [talk, unread] = account.projectIds.map((id) => join(dataDir, 'projects', id));
  mkdirSync(talk, { recursive: true });
  writeFileSync(join(talk, 'video.mp4'), Buffer.alloc(3 * MB));
  writeFileSync(unread, '');
  await started().take('talk', 1);
  assert.equal(account.limitBytes, undefined);

  rmSync(unread);
  const storage = started();
  const opening = storage.isLarge('talk');
  await storage.take('talk', 1);
  await opening;
  assert.ok(account.limitBytes >= 6 * MB);
  await storage.take('talk', MB);
  await assert.rejects(storage.take('talk', 4 * MB), { status: 413 });
});

test('a stranger with a talk of their own reaches no talk of somebody else, and no answer names a path of the server', async (t) => {
  const { running, dataDir } = await bootServer(t, { deckPort: 0 });
  const base = running.url;
  const admin = await signIn(base, 'ryne');
  const owner = await signIn(base, 'claudio');
  const invite = (await jsonReq(base, '/api/admin/invites', { method: 'POST', cookie: admin.cookie, body: { maxUses: 1 } })).data.token;
  const stranger = await signIn(base, 'mallory', { isOrgMember: false, inviteToken: invite });
  const make = async ({ cookie }, title) => (await jsonReq(base, '/api/projects', { method: 'POST', cookie, body: { title } })).data.project;
  const [theirs, own] = [await make(owner, 'Theirs'), await make(stranger, 'Own')];
  assert.equal((await put(base, `/api/projects/${theirs.id}/files/data/secret.txt`, owner.cookie, 'top secret')).status, 200);
  const dir = running.pool.projectDir(theirs.id);
  const files = () => readdirSync(dir, { recursive: true }).filter((name) => !/^\.(session|git)/.test(name)).sort();
  const before = [files(), readFileSync(join(dir, 'index.html'), 'utf8')];
  writeFileSync(join(dataDir, 'outside.txt'), 'top secret');

  const refused = async (origin, method, path, cookie, body) => {
    const answer = await jsonReq(origin, path, { method, cookie, body });
    assert.ok(answer.status >= 400 && answer.status < 500, `${method} ${path} is answered with ${answer.status}`);
    assert.doesNotMatch(JSON.stringify(answer.data), /top secret/);
    assert.ok(!JSON.stringify(answer.data).includes(dataDir), `${method} ${path} names a folder of the server`);
  };
  const secret = 'data/secret.txt';
  for (const [method, path, body] of [
    ['GET', ''],
    ['PATCH', '', { title: 'Taken' }],
    ['DELETE', ''],
    ['POST', '/ticket'],
    ['POST', '/duplicate', {}],
    ['GET', '/shares'],
    ['POST', '/shares', { login: 'mallory', role: 'editor' }],
    ['DELETE', `/shares/${owner.id}`],
    ['POST', '/show-link', { enabled: true }],
    ['GET', '/files'],
    ['GET', '/slides'],
    ['GET', '/thumb'],
    ['GET', `/files/${secret}`],
    ['GET', `/files/${secret}?raw=1`],
    ['PUT', `/files/${secret}`, {}],
    ['DELETE', `/files/${secret}`],
    ['GET', '/zip/data'],
    ['POST', '/files-rename', { from: secret, to: 'data/mine.txt' }],
    ['DELETE', '/folders/data'],
    ['GET', '/exports'],
    ['POST', '/exports', { format: 'zip' }],
    ['POST', '/check', {}],
    ['GET', '/git/status'],
    ['GET', '/git/log'],
    ['POST', '/git/link', { repo: 'mallory/talk' }],
    ['POST', '/git/commit', { message: 'Taken' }],
  ]) {
    await refused(base, method, `/api/projects/${theirs.id}${path}`, stranger.cookie, body);
  }
  await refused(base, 'POST', `/api/projects/${own.id}/transfer-slide`, stranger.cookie, { sourceProjectId: theirs.id, slideHtml: `<section><img src="${secret}"></section>` });
  await refused(base, 'POST', `/api/projects/${own.id}/git/link`, stranger.cookie, { repo: dir });
  for (const path of ['..%2f..%2foutside.txt', `..%2f${theirs.id}%2f${encodeURIComponent(secret)}`, encodeURIComponent(join(dataDir, 'outside.txt')), '.git%2fconfig', '%ff']) {
    await refused(base, 'GET', `/api/projects/${own.id}/files/${path}`, stranger.cookie);
  }

  const { ticket } = (await jsonReq(base, `/api/projects/${own.id}/ticket`, { method: 'POST', cookie: stranger.cookie })).data;
  const entered = await jsonReq(running.deckOrigin, `/p/${own.id}/.auth?ticket=${ticket}`);
  const cookie = entered.setCookie.map((c) => c.split(';')[0]).join('; ');
  assert.equal((await jsonReq(running.deckOrigin, `/p/${own.id}/index.html`, { cookie })).status, 200);
  for (const [method, path, body] of [
    ['GET', 'index.html'],
    ['GET', secret],
    ['GET', '.session/live'],
    ['POST', '.session/hello', { name: '' }],
    ['POST', '.session/op', {}],
    ['POST', '.copy', { grant: 'a'.repeat(32), paths: [secret] }],
  ]) {
    await refused(running.deckOrigin, method, `/p/${theirs.id}/${path}`, cookie, body);
  }
  await refused(running.deckOrigin, 'GET', `/p/${own.id}/..%2f${theirs.id}%2f${encodeURIComponent(secret)}`, cookie);
  assert.deepEqual([files(), readFileSync(join(dir, 'index.html'), 'utf8')], before);

  running.store.listMembers = async () => readFileSync(join(dataDir, 'missing', 'members.json'), 'utf8');
  const failed = await jsonReq(base, `/api/projects/${own.id}/shares`, { cookie: stranger.cookie });
  assert.deepEqual([failed.status, failed.data], [500, { error: 'request failed' }]);
});

test('a mixed PATCH changes nothing, and access lost while a body is read refuses the write', async (t) => {
  const { running } = await bootServer(t);
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const editor = await signIn(base, 'jannik');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Kept' } })).data.project;
  await shareAccepted(base, owner.cookie, project.id, 'jannik', editor.cookie, 'editor');

  const mixed = await jsonReq(base, `/api/projects/${project.id}`, { method: 'PATCH', cookie: editor.cookie, body: { title: 'Changed', githubRepo: 'evil/repo' } });
  assert.equal(mixed.status, 400);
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
  await pool.remove(project.id);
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
  symlinkSync(join(outside, 'secret.png'), join(srcDir, 'figures', 'leak.png'));
  symlinkSync(outside, join(srcDir, 'figures', 'out'));

  const tree = (await jsonReq(base, `/api/projects/${src.id}/files`, { cookie: owner.cookie })).data.files.map((f) => f.path);
  assert.ok(!tree.some((p) => p.includes('leak') || p.includes('out/')));
  assert.equal((await jsonReq(base, `/api/projects/${src.id}/files/figures/leak.png`, { cookie: owner.cookie })).status, 404);
  assert.equal((await fetch(`${base}/api/projects/${src.id}/files/figures/leak.png?raw=1`, { headers: { cookie: owner.cookie } })).status, 404);
  assert.equal((await put(base, `/api/projects/${src.id}/files/figures/leak.png`, owner.cookie, 'overwrite')).status, 403);
  assert.equal((await put(base, `/api/projects/${src.id}/files/figures/out/new.png`, owner.cookie, 'escape')).status, 403);
  assert.equal(readFileSync(join(outside, 'secret.png'), 'utf8'), 'secret');
  assert.deepEqual(readdirSync(outside), ['secret.png']);

  const leak = await jsonReq(base, `/api/projects/${dst.id}/transfer-slide`, { method: 'POST', cookie: owner.cookie, body: { sourceProjectId: src.id, slideHtml: '<section><img src="figures/leak.png"></section>' } });
  assert.equal(leak.status, 200);
  assert.deepEqual(leak.data.copiedMedia, []);
  assert.equal(existsSync(join(dstDir, 'figures', 'leak.png')), false);

  const figure = { hash: 'abc', dark: '<svg/>', light: '<svg/>' };
  await put(base, `/api/projects/${src.id}/files/tikz/phase.tex`, owner.cookie, '\\begin{tikzpicture}\\addplot table {data/data.csv};\\end{tikzpicture}\n');
  await put(base, `/api/projects/${src.id}/files/data/data.csv`, owner.cookie, 'x,y\n0,1\n');
  await put(base, `/api/projects/${src.id}/files/tikz/phase.js`, owner.cookie, figureScript('phase', figure));
  await put(base, `/api/projects/${dst.id}/files/tikz/phase.tex`, owner.cookie, '\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}\n');
  await put(base, `/api/projects/${dst.id}/files/data/data.csv`, owner.cookie, 'x,y\n9,9\n');
  const moved = await jsonReq(base, `/api/projects/${dst.id}/transfer-slide`, {
    method: 'POST',
    cookie: owner.cookie,
    body: { sourceProjectId: src.id, slideHtml: '<section><div class="tikz" data-figure="phase"></div></section>' },
  });
  assert.equal(moved.status, 200);
  assert.match(moved.data.slideHtml, /data-figure="phase-2"/);
  assert.match(readFileSync(join(dstDir, 'tikz', 'phase-2.tex'), 'utf8'), /table \{data\/data-2\.csv\}/);
  assert.equal(readFileSync(join(dstDir, 'data', 'data-2.csv'), 'utf8'), 'x,y\n0,1\n');
  assert.deepEqual(parseFigure(readFileSync(join(dstDir, 'tikz', 'phase-2.js'), 'utf8'), 'phase-2'), figure);
  assert.match(readFileSync(join(dstDir, 'tikz', 'phase.tex'), 'utf8'), /\\draw/);

  rmSync(join(dstDir, 'figures'), { recursive: true });
  symlinkSync(outside, join(dstDir, 'figures'));
  await put(base, `/api/projects/${src.id}/files/figures/orbit.png`, owner.cookie, 'orbit');
  const escaped = await jsonReq(base, `/api/projects/${dst.id}/transfer-slide`, { method: 'POST', cookie: owner.cookie, body: { sourceProjectId: src.id, slideHtml: '<section><img src="figures/orbit.png"></section>' } });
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
    '<div class="plot" data-plot="plot"></div>',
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
      '<div class="plot" data-plot="plot"></div>',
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

async function land(deck, launchUrl) {
  const url = new URL(launchUrl);
  const landed = await jsonReq(deck, url.pathname + url.search);
  return { landed, cookie: landed.setCookie[0]?.split(';')[0] ?? '' };
}

test('a project cookie is bound to the dashboard session that launched it, and a refused one is cleared', async (t) => {
  const { running } = await bootServer(t, { deckPort: 0 });
  const base = running.url;
  const deck = running.deckOrigin;
  const admin = await signIn(base, 'ryne');
  const owner = await signIn(base, 'claudio');
  const editor = await signIn(base, 'jannik');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Bound' } })).data.project;
  await shareAccepted(base, owner.cookie, project.id, 'jannik', editor.cookie, 'editor');
  const path = `/p/${project.id}`;
  const ticketOf = async (cookie) => (await jsonReq(base, `/api/projects/${project.id}/ticket`, { method: 'POST', cookie })).data.launchUrl;

  const launch = await ticketOf(owner.cookie);
  const ticket = new URL(launch).searchParams.get('ticket');
  const sessionHash = createHash('sha256').update(owner.cookie.split('=')[1]).digest('hex');
  assert.ok(!Buffer.from(ticket, 'base64url').toString('latin1').includes(sessionHash));
  assert.ok(!Buffer.from(ticket, 'base64url').toString('latin1').includes(owner.id));
  const asCookie = await jsonReq(deck, `${path}/index.html`, { cookie: `slides_proj_${project.id}=${ticket}` });
  assert.equal(asCookie.status, 401);
  assert.match(asCookie.setCookie[0], /Max-Age=0/);

  const { cookie } = await land(deck, launch);
  assert.equal((await jsonReq(deck, `${path}/index.html`, { cookie })).status, 200);
  assert.equal((await jsonReq(deck, `${path}/.auth?ticket=${encodeURIComponent(cookie.split('=')[1])}`)).status, 401);

  await jsonReq(base, '/api/auth/logout', { method: 'POST', cookie: owner.cookie });
  const loggedOut = await jsonReq(deck, `${path}/index.html`, { cookie });
  assert.equal(loggedOut.status, 403);
  assert.match(loggedOut.setCookie[0], new RegExp(`^slides_proj_${project.id}=; Path=${path}; Max-Age=0`));

  const editorLaunch = await ticketOf(editor.cookie);
  const editorCookie = (await land(deck, editorLaunch)).cookie;
  assert.equal((await jsonReq(deck, `${path}/index.html`, { cookie: editorCookie })).status, 200);
  await jsonReq(base, `/api/admin/users/${editor.id}/status`, { method: 'POST', cookie: admin.cookie, body: { status: 'disabled' } });
  await jsonReq(base, `/api/admin/users/${editor.id}/status`, { method: 'POST', cookie: admin.cookie, body: { status: 'active' } });
  const reenabled = await jsonReq(deck, `${path}/index.html`, { cookie: editorCookie });
  assert.equal(reenabled.status, 403);
  assert.match(reenabled.setCookie[0], /Max-Age=0/);

  assert.equal((await jsonReq(base, `/api/projects/${project.id}/ticket`, { method: 'POST', cookie: admin.cookie })).status, 404);
  const again = await signIn(base, 'claudio');
  const unused = await ticketOf(again.cookie);
  await jsonReq(base, '/api/auth/logout', { method: 'POST', cookie: again.cookie });
  assert.equal((await land(deck, unused)).landed.status, 403);
});

test('show links are served from an origin of their own, without the speaker notes, and the deck origin refuses them', async (t) => {
  const { running } = await bootServer(t, { deckPort: 0, showPort: 0 });
  const base = running.url;
  const deck = running.deckOrigin;
  const show = running.showOrigin;
  assert.ok(show && show !== deck && show !== base);
  assert.equal((await jsonReq(base, '/api/config')).data.showOrigin, show);

  const owner = await signIn(base, 'claudio');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Public' } })).data.project;
  const path = `/p/${project.id}`;
  const html = '<!doctype html>\n<html><body><div class="reveal"><div class="slides">\n<section><h2>Public</h2><aside class="notes">Answer to Q2</aside></section>\n</div></div></body></html>\n';
  assert.equal((await put(base, `/api/projects/${project.id}/files/index.html`, owner.cookie, html)).status, 200);

  const link = await jsonReq(base, `/api/projects/${project.id}/show-link`, { method: 'POST', cookie: owner.cookie, body: { enabled: true } });
  const token = link.data.showLinkToken;
  assert.equal(link.data.url, `${show}/s/${token}/`);
  const visited = await new Promise((done, fail) => {
    request(`${show}/s/${token}/index.html`, { headers: { 'sec-fetch-mode': 'navigate' } }, async (res) => done(Buffer.concat(await res.toArray()).toString())).on('error', fail).end();
  });
  const shown = await jsonReq(show, `/s/${token}/index.html`);
  assert.equal(shown.status, 200);
  const withoutLiveShow = (page) => page.replace(/<script defer src="\.session\/live-show\.js"[^>]*><\/script>\n/, '');
  assert.ok(visited.startsWith('<!doctype html>\n<html>\n<script>window.__slidesDefer='));
  assert.equal(withoutLiveShow(shown.data), html.replace('<aside class="notes">Answer to Q2</aside>', ''));
  const { cookie } = await land(deck, (await jsonReq(base, `/api/projects/${project.id}/ticket`, { method: 'POST', cookie: owner.cookie })).data.launchUrl);
  assert.equal(withoutLiveShow((await jsonReq(deck, `${path}/index.html`, { cookie })).data), html);

  const fromDashboard = await jsonReq(base, `/s/${token}/index.html`);
  assert.equal(fromDashboard.status, 302);
  assert.equal(fromDashboard.headers.get('location'), `${show}/s/${token}/index.html`);
  assert.equal((await jsonReq(deck, `/s/${token}/index.html`)).status, 404);
  assert.equal((await jsonReq(show, `${path}/index.html`, { cookie })).status, 404);
  assert.equal((await jsonReq(show, '/api/config')).status, 404);
  assert.equal((await jsonReq(show, '/')).status, 404);
});

test('a show link loads its live script when the path of the repository contains a link', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'slides-repo-link-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  symlinkSync(REPO_ROOT, join(dir, 'repo'), 'junction');
  const { running } = await bootServer(t, { repoRoot: join(dir, 'repo') });
  const owner = await signIn(running.url, 'claudio');
  const project = (await jsonReq(running.url, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Linked' } })).data.project;
  const token = (await jsonReq(running.url, `/api/projects/${project.id}/show-link`, { method: 'POST', cookie: owner.cookie, body: { enabled: true } })).data.showLinkToken;
  assert.equal((await jsonReq(running.url, `/s/${token}/.session/live-show.js`)).status, 200);
});

test('an origin for show links needs its port, and differs from the dashboard and the decks', () => {
  const base = { port: 0, host: '127.0.0.1', repoRoot: REPO_ROOT, devAuth: false, publicUrl: 'https://slides.example.org:8443', deckPort: 9000, deckOrigin: 'https://slides.example.org:10000' };
  assert.deepEqual([loadConfig({}, base).showPort, loadConfig({}, base).showOrigin], [null, null]);
  assert.throws(() => loadConfig({ TYCHO_TALK_SHOW_ORIGIN: 'https://slides.example.org' }, base), /TYCHO_TALK_SHOW_ORIGIN needs TYCHO_TALK_SHOW_PORT/);
  for (const taken of ['https://slides.example.org:8443/', 'https://slides.example.org:10000']) {
    assert.throws(() => loadConfig({ TYCHO_TALK_SHOW_PORT: '9001', TYCHO_TALK_SHOW_ORIGIN: taken }, base), /TYCHO_TALK_SHOW_ORIGIN must differ from the origins of TYCHO_TALK_PUBLIC_URL and TYCHO_TALK_DECK_ORIGIN/);
  }
  const config = loadConfig({ TYCHO_TALK_SHOW_PORT: '9001', TYCHO_TALK_SHOW_ORIGIN: 'https://slides.example.org/' }, base);
  assert.deepEqual([config.showPort, config.showOrigin], [9001, 'https://slides.example.org']);
});

test('a file of a project is not opened through a linked parent folder on macOS', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'slides-nofollow-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'real'));
  writeFileSync(join(dir, 'real', 'index.html'), 'deck');
  symlinkSync(join(dir, 'real'), join(dir, 'linked'), 'junction');
  await (await open(join(dir, 'real', 'index.html'), readOnlyNoFollow)).close();
  const linked = open(join(dir, 'linked', 'index.html'), readOnlyNoFollow);
  if (process.platform === 'darwin') await assert.rejects(linked, { code: 'ELOOP' });
  else await (await linked).close();
});

test('a file is not written over project.json under another spelling, nor through a short name of a hidden folder', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'slides-names-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'project.json'), '{}\n');
  mkdirSync(join(dir, '.git', 'hooks'), { recursive: true });
  for (const rel of ['project.jſon', 'Project.JSON', 'PROJECT.JSON', 'GIT~1/hooks/pre-commit', 'SESSIO~1/x.txt', 'media/CLAUDE~2/x.txt']) {
    const written = await writeProjectFile(dir, rel, Buffer.from('planted'), 1024);
    assert.equal(written.ok, false, rel);
    assert.ok([400, 403].includes(written.status), rel);
  }
  assert.equal(readFileSync(join(dir, 'project.json'), 'utf8'), '{}\n');
  assert.deepEqual(readdirSync(dir).sort(), ['.git', 'project.json']);
  assert.equal((await writeProjectFile(dir, 'data/notes~draft.txt', Buffer.from('kept'), 1024)).ok, true);
});

test('a new file outside the layout is refused, while a file of a project not moved yet is read, written, deleted, and renamed into the layout', async (t) => {
  const { running } = await bootServer(t);
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Old Talk' } })).data.project;
  const dir = running.pool.projectDir(project.id);
  const files = `/api/projects/${project.id}/files`;
  mkdirSync(join(dir, 'media'), { recursive: true });
  writeFileSync(join(dir, 'media', 'old.png'), 'old');
  writeFileSync(join(dir, 'media', 'gone.png'), 'gone');

  const refused = await put(base, `${files}/media/new.png`, owner.cookie, 'new');
  assert.equal(refused.status, 400);
  assert.deepEqual(await refused.json(), { error: 'media/new.png is not in figures/, videos/, tikz/, data/, or src/' });
  assert.equal(existsSync(join(dir, 'media', 'new.png')), false);
  assert.equal((await put(base, `${files}/talk.css`, owner.cookie, 'p {}')).status, 400);

  assert.equal(await (await fetch(`${base}${files}/media/old.png?raw=1`, { headers: { cookie: owner.cookie } })).text(), 'old');
  assert.equal((await put(base, `${files}/media/old.png`, owner.cookie, 'older')).status, 200);
  assert.equal(readFileSync(join(dir, 'media', 'old.png'), 'utf8'), 'older');
  assert.equal((await jsonReq(base, `${files}/media/gone.png`, { method: 'DELETE', cookie: owner.cookie })).status, 200);
  assert.equal(existsSync(join(dir, 'media', 'gone.png')), false);

  const rename = (from, to) => jsonReq(base, `/api/projects/${project.id}/files-rename`, { method: 'POST', cookie: owner.cookie, body: { from, to } });
  const outside = await rename('media/old.png', 'tools/old.png');
  assert.equal(outside.status, 400);
  assert.equal(outside.data.error, 'tools/old.png is not in figures/, videos/, tikz/, data/, or src/');
  assert.equal(existsSync(join(dir, 'tools')), false);
  assert.equal((await rename('media/old.png', 'figures/old.png')).status, 200);
  assert.equal(readFileSync(join(dir, 'figures', 'old.png'), 'utf8'), 'older');

  for (const rel of ['videos/a.mp4', 'tikz/a.tex', 'data/a.csv', 'src/demos/a.js', 'media/kept.txt']) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), rel);
  }
  const listed = (await jsonReq(base, files, { cookie: owner.cookie })).data.files;
  assert.deepEqual(Object.fromEntries(listed.map((f) => [f.path, f.kind])), {
    'data/a.csv': 'data',
    'figures/old.png': 'figures',
    'index.html': 'deck',
    'media/kept.txt': 'other',
    'preamble.tex': 'tex',
    'references.bib': 'bib',
    'src/demos/a.js': 'src',
    'tex.js': 'other',
    'tikz/a.tex': 'tikz',
    'videos/a.mp4': 'videos',
  });
});

test('a project made from the demo template of talk/ has every file its deck loads, and none of the TypeScript of talk/src/', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'slides-demo-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'demo');
  initProjectFolder(dir, { title: 'Orbits', kind: 'talk', themeVersion: '0.0.0', template: 'demo', repoRoot: REPO_ROOT });
  const deck = readFileSync(join(dir, 'index.html'), 'utf8');
  const loaded = [...deck.matchAll(/\s(?:src|poster|data-pdf|data-trajectories)="([^"]+)"/g)].map((m) => m[1]);
  for (const [, name] of deck.matchAll(/\sdata-figure="([\w-]+)"/g)) loaded.push(`tikz/${name}.js`);
  const own = loaded.filter((rel) => !/^(theme|brand)\//.test(rel));
  assert.ok(own.includes('src/backdrops/broucke-sample.js') && own.includes('videos/clip-dark.png'), own.join(', '));
  for (const rel of own) assert.ok(existsSync(join(dir, rel)), `${rel} is missing from the project`);
  const files = (rel) =>
    readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${rel}/${e.name}`) : [`${rel}/${e.name}`]));
  assert.deepEqual(files('src').filter((rel) => rel.endsWith('.ts')), []);
  assert.ok(deck.includes('class="qr fragment"'), 'the logo of its QR code is the one chosen for the project');
});

test('a new project and a copy of one have the five folders, and the demo copies the files its deck loads from the layout', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'slides-layout-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repoRoot = join(root, 'talk');
  const figure = { hash: 'abc', inputs: ['data/table.csv'], dark: '<svg/>', light: '<svg/>' };
  const deck = [
    '<!doctype html><html><head><title>Demo</title><script src="theme/beeson.js"></script><script src="tex.js"></script></head><body>',
    '<img src="figures/halo-dark.png"><img src="./figures/map.png?v=2" data-pdf="figures/map.pdf">',
    '<video src="videos/clip.mp4" poster="videos/clip.png"></video>',
    '<div class="backdrop" data-trajectories="src/backdrops/broucke.js"></div>',
    '<div class="tikz" data-figure="cr3bp"></div>',
    '<img src="https://example.org/x.png"><img src="demo/old.png">',
    '</body></html>',
  ].join('\n');
  const sources = {
    'index.html': deck,
    'preamble.tex': '\\newcommand{\\R}{\\mathbb{R}}\n',
    'references.bib': '',
    'tex.js': 'window.beesonTex = {};\n',
    'figures/halo-dark.png': 'halo',
    'figures/map.png': 'map',
    'figures/map.pdf': 'pdf',
    'figures/unused.png': 'unused',
    'videos/clip.mp4': 'clip',
    'videos/clip.png': 'poster',
    'tikz/cr3bp.tex': '\\addplot table {data/table.csv};\n',
    'tikz/cr3bp.js': figureScript('cr3bp', figure),
    'data/table.csv': 'x,y\n0,1\n',
    'src/backdrops/broucke.js': 'broucke',
    'src/tycho/tycho-scene.py': 'scene',
    'src/main.ts': 'theme',
    'demo/old.png': 'old',
  };
  for (const [rel, text] of Object.entries(sources)) {
    mkdirSync(dirname(join(repoRoot, rel)), { recursive: true });
    writeFileSync(join(repoRoot, rel), text);
  }
  const five = ['data', 'figures', 'src', 'tikz', 'videos'];
  const folders = (dir) =>
    readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort();
  const filesOf = (dir, rel = '') =>
    readdirSync(join(dir, rel), { withFileTypes: true })
      .filter((e) => !e.name.startsWith('.'))
      .flatMap((e) => (e.isDirectory() ? filesOf(dir, rel ? `${rel}/${e.name}` : e.name) : [rel ? `${rel}/${e.name}` : e.name]))
      .sort();
  const options = { title: 'Orbits', kind: 'talk', themeVersion: '0.0.0', repoRoot };

  initProjectFolder(join(root, 'blank'), options);
  assert.deepEqual(folders(join(root, 'blank')), five);

  initProjectFolder(join(root, 'demo'), { ...options, template: 'demo' });
  assert.deepEqual(folders(join(root, 'demo')), five);
  assert.deepEqual(filesOf(join(root, 'demo')), [
    'data/table.csv',
    'figures/halo-dark.png',
    'figures/map.pdf',
    'figures/map.png',
    'index.html',
    'preamble.tex',
    'project.json',
    'references.bib',
    'src/backdrops/broucke.js',
    'tex.js',
    'tikz/cr3bp.js',
    'tikz/cr3bp.tex',
    'videos/clip.mp4',
    'videos/clip.png',
  ]);
  for (const rel of ['figures/map.pdf', 'tikz/cr3bp.js', 'src/backdrops/broucke.js']) {
    assert.equal(readFileSync(join(root, 'demo', rel), 'utf8'), sources[rel], rel);
  }

  rmSync(join(root, 'demo', 'videos'), { recursive: true });
  duplicateProjectFolder(join(root, 'demo'), join(root, 'copy'), { title: 'Copy', kind: 'talk', themeVersion: '0.0.0' });
  assert.deepEqual(folders(join(root, 'copy')), five);
});

const labelOf = (projectId) => createHash('sha256').update(projectId).digest('hex').slice(0, 32);
const pathOf = (address) => new URL(address).pathname + new URL(address).search;

function hostReq(port, host, path, { method = 'GET', cookie, origin, body } = {}) {
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  const headers = { host, ...(cookie ? { cookie } : {}), ...(origin ? { origin } : {}) };
  if (payload) Object.assign(headers, { 'content-type': 'application/json', 'content-length': String(payload.length) });
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = text;
        try {
          data = JSON.parse(text);
        } catch {}
        done({ status: res.statusCode, headers: res.headers, setCookie: res.headers['set-cookie'] ?? [], data });
      });
    });
    req.on('error', fail);
    req.end(payload);
  });
}

test('with a wildcard deck origin, each project is served only from the host of its own label', async (t) => {
  const logged = [];
  const { running } = await bootServer(t, { deckPort: 0, deckOrigin: 'http://*.Decks.test' }, (m) => logged.push(m));
  assert.equal(logged.filter((m) => /one shared origin/.test(m)).length, 0);
  const base = running.url;
  const port = running.deckPort;
  const owner = await signIn(base, 'claudio');
  const a = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Alpha' } })).data.project;
  const b = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Beta' } })).data.project;
  const hostA = `${labelOf(a.id)}.decks.test`;
  const hostB = `${labelOf(b.id)}.decks.test`;
  assert.equal(projectOrigin('http://*.decks.test', a.id), `http://${hostA}`);

  const handoff = await jsonReq(base, `/p/${a.id}/index.html?edit`, { cookie: owner.cookie });
  assert.equal(handoff.status, 302);
  const location = new URL(handoff.headers.get('location'));
  assert.equal(location.origin, `http://${hostA}`);
  assert.equal(location.pathname, `/p/${a.id}/.auth`);
  assert.equal((await jsonReq(base, `/api/projects/${a.id}`, { cookie: owner.cookie })).data.deckOrigin, `http://${hostA}`);
  const ticketOf = async (project) => (await jsonReq(base, `/api/projects/${project.id}/ticket`, { method: 'POST', cookie: owner.cookie })).data.launchUrl;
  const launchA = await ticketOf(a);
  assert.ok(launchA.startsWith(`http://${hostA}/p/${a.id}/.auth?ticket=`));

  const misplaced = await hostReq(port, hostA, pathOf(await ticketOf(b)));
  assert.deepEqual([misplaced.status, misplaced.setCookie], [404, []]);
  const landedA = await hostReq(port, hostA.toUpperCase(), pathOf(launchA));
  assert.equal(landedA.status, 302);
  assert.doesNotMatch(landedA.setCookie[0], /Domain=/i);
  const cookieA = landedA.setCookie[0].split(';')[0];
  const landedB = await hostReq(port, hostB, pathOf(await ticketOf(b)));
  const cookieB = landedB.setCookie[0].split(';')[0];

  const page = await hostReq(port, hostA, `/p/${a.id}/index.html`, { cookie: cookieA });
  assert.equal(page.status, 200);
  assert.match(page.data, /Alpha/);
  assert.equal(page.headers['content-security-policy'], `frame-ancestors 'self' ${base}`);
  assert.equal((await hostReq(port, hostB, `/p/${b.id}/index.html`, { cookie: cookieB })).status, 200);
  for (const cookie of [`${cookieA}; ${cookieB}`, `slides_proj_${b.id}=expired`]) {
    const crossed = await hostReq(port, hostA, `/p/${b.id}/index.html`, { cookie });
    assert.deepEqual([crossed.status, crossed.setCookie], [404, []]);
  }
  for (const host of ['decks.test', `${labelOf('other')}.decks.test`, `x${hostA}`, `${hostA}.evil.test`, '127.0.0.1', '']) {
    for (const path of [`/p/${a.id}/index.html`, `/p/${a.id}`, pathOf(await ticketOf(a))]) {
      const refused = await hostReq(port, host, path, { cookie: cookieA });
      assert.deepEqual([refused.status, refused.setCookie], [404, []], `${host} ${path}`);
    }
  }

  const forged = await hostReq(port, hostB, `/p/${b.id}/.session/hello`, { method: 'POST', cookie: cookieB, origin: `http://${hostA}`, body: { name: '' } });
  assert.equal(forged.status, 403);
  const own = await hostReq(port, hostB, `/p/${b.id}/.session/hello`, { method: 'POST', cookie: cookieB, origin: `http://${hostB}`, body: { name: '' } });
  assert.equal(own.status, 200);

  const link = await jsonReq(base, `/api/projects/${a.id}/show-link`, { method: 'POST', cookie: owner.cookie, body: { enabled: true } });
  const token = link.data.showLinkToken;
  assert.equal(link.data.url, `http://${hostA}/s/${token}/`);
  assert.equal((await jsonReq(base, `/api/projects/${a.id}`, { cookie: owner.cookie })).data.showLinkUrl, link.data.url);
  const fromDashboard = await jsonReq(base, `/s/${token}/index.html`);
  assert.equal(fromDashboard.status, 302);
  assert.equal(fromDashboard.headers.get('location'), `http://${hostA}/s/${token}/index.html`);
  assert.equal((await jsonReq(base, '/s/unknown-token/index.html')).status, 404);
  assert.equal((await hostReq(port, hostA, `/s/${token}/index.html`)).status, 200);
  for (const host of [hostB, 'decks.test', `${labelOf('other')}.decks.test`]) {
    assert.equal((await hostReq(port, host, `/s/${token}/index.html`)).status, 404, host);
  }
});

test('with a hyphen wildcard deck origin, each project is served only from the host of its own label', async (t) => {
  const { running } = await bootServer(t, { deckPort: 0, deckOrigin: 'http://*-Deck.test' });
  const base = running.url;
  const port = running.deckPort;
  const owner = await signIn(base, 'claudio');
  const a = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Alpha' } })).data.project;
  const b = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Beta' } })).data.project;
  const hostA = `${labelOf(a.id)}-deck.test`;
  const hostB = `${labelOf(b.id)}-deck.test`;
  assert.equal((await jsonReq(base, `/api/projects/${a.id}`, { cookie: owner.cookie })).data.deckOrigin, `http://${hostA}`);
  const ticketOf = async (project) => (await jsonReq(base, `/api/projects/${project.id}/ticket`, { method: 'POST', cookie: owner.cookie })).data.launchUrl;
  const launchA = await ticketOf(a);
  assert.ok(launchA.startsWith(`http://${hostA}/p/${a.id}/.auth?ticket=`));
  const landedA = await hostReq(port, hostA, pathOf(launchA));
  assert.equal(landedA.status, 302);
  assert.doesNotMatch(landedA.setCookie[0], /Domain=/i);
  const cookieA = landedA.setCookie[0].split(';')[0];
  const page = await hostReq(port, hostA, `/p/${a.id}/index.html`, { cookie: cookieA });
  assert.equal(page.status, 200);
  assert.match(page.data, /Alpha/);
  assert.equal(page.headers['content-security-policy'], `frame-ancestors 'self' ${base}`);
  for (const host of [hostB, 'deck.test', `${labelOf(a.id)}.deck.test`, `${labelOf('other')}-deck.test`, `x${hostA}`, `${hostA}.evil.test`, '127.0.0.1']) {
    for (const path of [`/p/${a.id}/index.html`, pathOf(await ticketOf(a))]) {
      const refused = await hostReq(port, host, path, { cookie: cookieA });
      assert.deepEqual([refused.status, refused.setCookie], [404, []], `${host} ${path}`);
    }
  }
  const forged = await hostReq(port, hostA, `/p/${a.id}/.session/hello`, { method: 'POST', cookie: cookieA, origin: `http://${hostB}`, body: { name: '' } });
  assert.equal(forged.status, 403);
  const own = await hostReq(port, hostA, `/p/${a.id}/.session/hello`, { method: 'POST', cookie: cookieA, origin: `http://${hostA}`, body: { name: '' } });
  assert.equal(own.status, 200);
});

test('with a wildcard show origin, a show link is served only from the host of the label of its project', async (t) => {
  const { running } = await bootServer(t, { deckPort: 0, deckOrigin: 'http://*.decks.test', showPort: 0, showOrigin: 'http://*.show.test' });
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const a = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Alpha' } })).data.project;
  const b = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Beta' } })).data.project;
  const enable = async (project) =>
    (await jsonReq(base, `/api/projects/${project.id}/show-link`, { method: 'POST', cookie: owner.cookie, body: { enabled: true } })).data;
  const [linkA, linkB] = [await enable(a), await enable(b)];
  const [hostA, hostB] = [`${labelOf(a.id)}.show.test`, `${labelOf(b.id)}.show.test`];
  assert.equal(linkA.url, `http://${hostA}/s/${linkA.showLinkToken}/`);
  const fromDashboard = await jsonReq(base, `/s/${linkA.showLinkToken}/index.html`);
  assert.equal(fromDashboard.headers.get('location'), `http://${hostA}/s/${linkA.showLinkToken}/index.html`);

  const port = running.showPort;
  const shown = await hostReq(port, hostA.toUpperCase(), `/s/${linkA.showLinkToken}/index.html`);
  assert.equal(shown.status, 200);
  assert.match(shown.data, /Alpha/);
  assert.equal((await hostReq(port, hostB, `/s/${linkB.showLinkToken}/index.html`)).status, 200);
  for (const host of [hostB, 'show.test', `${labelOf(a.id)}.decks.test`, `${labelOf('other')}.show.test`, '127.0.0.1']) {
    assert.equal((await hostReq(port, host, `/s/${linkA.showLinkToken}/index.html`)).status, 404, host);
  }
  assert.equal((await hostReq(running.deckPort, `${labelOf(a.id)}.decks.test`, `/s/${linkA.showLinkToken}/index.html`)).status, 404);
});

test('a server whose decks share one origin says so at start, with the way to give each project its own', async (t) => {
  const logged = [];
  await bootServer(t, { deckPort: 0 }, (m) => logged.push(m));
  const lines = logged.filter((m) => /one shared origin/.test(m));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /TYCHO_TALK_DECK_ORIGIN/);
  assert.match(lines[0], /\*\./);
});

test('a wildcard origin covers neither the dashboard nor the other wildcard, and takes its * only at the start of its host', () => {
  const base = {
    port: 0,
    host: '127.0.0.1',
    repoRoot: REPO_ROOT,
    devAuth: false,
    publicUrl: 'https://talk.example.org',
    deckPort: 9000,
    deckOrigin: 'https://*.decks.example.org',
  };
  assert.equal(loadConfig({}, base).deckOrigin, 'https://*.decks.example.org');
  assert.equal(loadConfig({}, { ...base, deckOrigin: 'https://*.Decks.example.org:8443/' }).deckOrigin, 'https://*.decks.example.org:8443');
  const misplaced = ['https://decks.*.example.org', 'https://*.*.example.org', 'https://*decks.example.org', 'https://*.decks.example.org/path'];
  const hyphens = ['https://*-.example.org', 'https://*--deck.example.org', 'https://a*-deck.example.org', 'https://*-deck.*.example.org', 'https://*_deck.example.org'];
  for (const deckOrigin of [...misplaced, ...hyphens, 'https://user@*.decks.example.org']) {
    assert.throws(() => loadConfig({}, { ...base, deckOrigin }), /TYCHO_TALK_DECK_ORIGIN may have a \* only at the start of its host/, deckOrigin);
  }
  for (const deckOrigin of ['https://*.example.org', 'https://*.talk.example.org', 'https://*.example.org:8443']) {
    assert.throws(() => loadConfig({}, { ...base, deckOrigin }), /must differ from the origin of TYCHO_TALK_PUBLIC_URL/, deckOrigin);
  }
  assert.throws(() => loadConfig({}, { ...base, publicUrl: 'https://decks.example.org' }), /must differ from the origin of TYCHO_TALK_PUBLIC_URL/);
  assert.throws(() => loadConfig({}, { ...base, publicUrl: 'https://a.b.decks.example.org' }), /must differ from the origin of TYCHO_TALK_PUBLIC_URL/);
  const show = { ...base, showPort: 9001 };
  const covered = ['https://*.decks.example.org', 'https://*.decks.example.org:8443', 'https://*.example.org', 'https://decks.example.org'];
  for (const showOrigin of [...covered, 'https://x.decks.example.org']) {
    assert.throws(() => loadConfig({}, { ...show, showOrigin }), /TYCHO_TALK_SHOW_ORIGIN must differ from the origins of TYCHO_TALK_PUBLIC_URL and TYCHO_TALK_DECK_ORIGIN/, showOrigin);
  }
  const under = { ...show, deckOrigin: 'https://decks.show.example.org', showOrigin: 'https://*.show.example.org' };
  assert.throws(() => loadConfig({}, under), /TYCHO_TALK_SHOW_ORIGIN must differ/);
  assert.equal(loadConfig({}, { ...show, showOrigin: 'https://*.show.example.org' }).showOrigin, 'https://*.show.example.org');
  assert.equal(loadConfig({}, { ...show, showOrigin: 'https://show.example.org' }).showOrigin, 'https://show.example.org');
  assert.equal(projectOrigin('https://*.decks.example.org:8443', 'prj_1'), `https://${labelOf('prj_1')}.decks.example.org:8443`);
  assert.equal(projectOrigin('https://decks.example.org', 'prj_1'), 'https://decks.example.org');

  const hyphen = { ...base, deckOrigin: 'https://*-deck.example.org' };
  assert.equal(loadConfig({}, { ...base, deckOrigin: 'https://*-Deck.example.org:8443/' }).deckOrigin, 'https://*-deck.example.org:8443');
  assert.equal(loadConfig({}, { ...hyphen, publicUrl: 'https://example.org' }).deckOrigin, 'https://*-deck.example.org');
  assert.equal(projectOrigin('https://*-deck.example.org:8443', 'prj_1'), `https://${labelOf('prj_1')}-deck.example.org:8443`);
  for (const publicUrl of ['https://talk-deck.example.org', 'https://a.b-deck.example.org']) {
    assert.throws(() => loadConfig({}, { ...hyphen, publicUrl }), /must differ from the origin of TYCHO_TALK_PUBLIC_URL/, publicUrl);
  }
  for (const showOrigin of ['https://*-deck.example.org', 'https://x-deck.example.org']) {
    assert.throws(() => loadConfig({}, { ...hyphen, showPort: 9001, showOrigin }), /TYCHO_TALK_SHOW_ORIGIN must differ/, showOrigin);
  }
  for (const showOrigin of ['https://show.example.org', 'https://deck.example.org', 'https://*-show.example.org']) {
    assert.equal(loadConfig({}, { ...hyphen, showPort: 9001, showOrigin }).showOrigin, showOrigin);
  }
});

test('a server without dev sign-in refuses to share the dashboard origin with decks unless told to', () => {
  const base = { port: 0, host: '127.0.0.1', repoRoot: REPO_ROOT, devAuth: false };
  assert.throws(() => loadConfig({}, base), /TYCHO_TALK_DECK_PORT and TYCHO_TALK_DECK_ORIGIN/);
  assert.equal(loadConfig({ TYCHO_TALK_ALLOW_SHARED_DECK_ORIGIN: '1' }, base).allowSharedDeckOrigin, true);
  assert.equal(loadConfig({}, { ...base, deckPort: 9000 }).deckPort, 9000);
  assert.throws(
    () => loadConfig({}, { ...base, publicUrl: 'https://slides.example.org', deckPort: 9000, deckOrigin: 'https://slides.example.org/' }),
    /must differ from the origin of TYCHO_TALK_PUBLIC_URL/,
  );
  assert.equal(loadConfig({}, { ...base, publicUrl: 'https://slides.example.org', deckPort: 9000, deckOrigin: 'https://decks.example.org' }).deckOrigin, 'https://decks.example.org');
});

test('project folders stay canonical children of the projects root, and large files are not buffered as JSON', async (t) => {
  const { running, dataDir } = await bootServer(t);
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const projects = join(dataDir, 'projects');
  const outside = mkdtempSync(join(tmpdir(), 'slides-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  mkdirSync(projects, { recursive: true });
  symlinkSync(outside, join(projects, 'prj_linked'));
  assert.throws(() => projectFolder(projects, 'prj_linked'), /not a folder of the projects root/);
  assert.throws(() => projectFolder(projects, '../escape'), /project not found/);
  assert.equal(projectFolder(projects, 'prj_new'), join(realpathOf(projects), 'prj_new'));

  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Large' } })).data.project;
  const big = Buffer.alloc(17 * 1024 * 1024, 7);
  assert.equal((await put(base, `/api/projects/${project.id}/files/figures/big.png`, owner.cookie, big)).status, 200);
  assert.equal((await jsonReq(base, `/api/projects/${project.id}/files/figures/big.png`, { cookie: owner.cookie })).status, 413);
  const raw = await fetch(`${base}/api/projects/${project.id}/files/figures/big.png?raw=1`, { headers: { cookie: owner.cookie } });
  assert.equal((await raw.arrayBuffer()).byteLength, big.length);

  for (let i = 0; i < 3; i++) {
    const controller = new AbortController();
    const dropped = await fetch(`${base}/p/${project.id}/figures/big.png`, { headers: { cookie: owner.cookie }, signal: controller.signal });
    assert.equal(dropped.status, 200);
    const reader = dropped.body.getReader();
    await reader.read();
    controller.abort();
    await reader.read().catch(() => {});
  }
  const page = await jsonReq(base, `/p/${project.id}/index.html`, { cookie: owner.cookie });
  assert.equal(page.status, 200);
});

function realpathOf(path) {
  return execFileSync('realpath', [path], { encoding: 'utf8' }).trim();
}

test('the migration leaves strings, other scripts, and inherited keys alone, and a failed store update restores the deck and project.json', async (t) => {
  const html = [
    '<p class="constructor toString panel">x</p>',
    '<style>.a::after { content: "--late"; } .b { --late: 1s; } /* --late */</style>',
    '<script type="application/json" id="settings">{"draw": 1}</script>',
  ].join('\n');
  const { nextHtml } = previewThemeMigration(html);
  assert.equal(
    nextHtml,
    [
      '<p class="constructor toString text-column">x</p>',
      '<style>.a::after { content: "--late"; } .b { --delay: 1s; } /* --late */</style>',
      '<script type="application/json" id="settings">{"draw": 1}</script>',
    ].join('\n'),
  );

  const { running, config } = await bootServer(t);
  const release = join(config.themesDir, 'test-1');
  mkdirSync(join(release, 'theme'), { recursive: true });
  const linked = join(config.themesDir, 'test-2');
  mkdirSync(linked, { recursive: true });
  symlinkSync(join(REPO_ROOT, 'theme'), join(linked, 'theme'));
  assert.deepEqual(listThemeVersions(config).sort(), [config.currentThemeVersion, 'test-1'].sort());
  assert.throws(() => resolveTheme(config, 'test-2'), /not installed/);
  assert.throws(() => resolveTheme(config, 'removed-9'), /not installed/);

  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Restored' } })).data.project;
  for (const body of [{}, { targetVersion: 7 }, { targetVersion: ' ' }, { targetVersion: 'test-2' }]) {
    assert.equal((await jsonReq(base, `/api/projects/${project.id}/theme-upgrade`, { method: 'POST', cookie: owner.cookie, body })).status, 400);
  }

  const dir = running.pool.projectDir(project.id);
  const legacy = readFileSync(join(dir, 'index.html'), 'utf8').replace(LOGO_BACKDROP, LEGACY_BACKDROP);
  await put(base, `/api/projects/${project.id}/files/index.html`, owner.cookie, legacy);
  const meta = readFileSync(join(dir, 'project.json'), 'utf8');
  const update = running.store.updateProject.bind(running.store);
  running.store.updateProject = async (tokenHash, id, patch) => {
    if (patch.themeVersion) throw new Error('the store is unreachable');
    return update(tokenHash, id, patch);
  };
  const failed = await jsonReq(base, `/api/projects/${project.id}/theme-upgrade`, { method: 'POST', cookie: owner.cookie, body: { targetVersion: 'test-1' } });
  assert.equal(failed.status, 400);
  assert.equal(readFileSync(join(dir, 'project.json'), 'utf8'), meta);
  const session = await running.pool.get(project.id, project.slug, project.themeVersion);
  assert.match(session.authority.text, /data-scene="tubes"/);

  running.store.updateProject = update;
  const upgraded = await jsonReq(base, `/api/projects/${project.id}/theme-upgrade`, { method: 'POST', cookie: owner.cookie, body: { targetVersion: 'test-1' } });
  assert.equal(upgraded.status, 200);
  assert.equal(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')).themeVersion, 'test-1');
  rmSync(release, { recursive: true });
  assert.equal((await jsonReq(base, `/p/${project.id}/index.html`, { cookie: owner.cookie })).status, 400);
});

test('the migration renames custom properties only where declared or referenced, and a failed upgrade restores the store, tex.js, and the history', async (t) => {
  const style = '<style>.c { background: url(img/--late.png); --late : 2s; transition-delay: var( --late); } .e { mask: url(--paper.svg); }</style>';
  assert.equal(
    previewThemeMigration(style).nextHtml,
    '<style>.c { background: url(img/--late.png); --delay : 2s; transition-delay: var( --delay); } .e { mask: url(--paper.svg); }</style>',
  );

  const { running, config } = await bootServer(t);
  mkdirSync(join(config.themesDir, 'test-1', 'theme'), { recursive: true });
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Upgraded' } })).data.project;
  const dir = running.pool.projectDir(project.id);
  const legacy = readFileSync(join(dir, 'index.html'), 'utf8').replace(LOGO_BACKDROP, LEGACY_BACKDROP);
  await put(base, `/api/projects/${project.id}/files/index.html`, owner.cookie, legacy);
  await put(base, `/api/projects/${project.id}/files/preamble.tex`, owner.cookie, '\\newcommand{\\dv}{\\delta v}\n');
  const session = await running.pool.get(project.id, project.slug, project.themeVersion);
  await session.tex.idle();
  rmSync(join(dir, 'tex.js'));
  const names = () => session.history.list().versions.map((v) => v.name ?? null);
  const named = names();
  const meta = readFileSync(join(dir, 'project.json'), 'utf8');
  const written = session.tex.sourceWritten.bind(session.tex);
  let thrown = false;
  session.tex.sourceWritten = () => {
    if (!thrown) {
      thrown = true;
      throw new Error('disk full');
    }
    written();
  };
  const failed = await jsonReq(base, `/api/projects/${project.id}/theme-upgrade`, { method: 'POST', cookie: owner.cookie, body: { targetVersion: 'test-1' } });
  assert.equal(failed.status, 400);
  assert.equal(existsSync(join(dir, 'tex.js')), false);
  assert.equal(readFileSync(join(dir, 'project.json'), 'utf8'), meta);
  assert.deepEqual(names(), named);
  assert.match(session.authority.text, /data-scene="tubes"/);
  const stored = (await jsonReq(base, '/api/projects', { cookie: owner.cookie })).data.projects.find((p) => p.id === project.id);
  assert.equal(stored.themeVersion, project.themeVersion);
});

test('the file store keeps the theme of a project it could not save', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'slides-store-'));
  t.after(() => {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  });
  const store = new FileStore(join(dir, 'store.json'));
  await store.authenticateOAuth({ provider: 'local', externalId: 'c', login: 'claudio', name: 'Claudio', isOrgMember: true, isBootstrapAdmin: true, sessionTokenHash: 'h', sessionExpiresAt: Date.now() + 60_000 });
  const project = await store.createProject('h', { slug: 's', title: 'T', kind: 'talk', themeVersion: 'v1' });
  chmodSync(dir, 0o500);
  await assert.rejects(store.updateProject('h', project.id, { themeVersion: 'v2', title: 'U' }));
  chmodSync(dir, 0o700);
  const { project: kept } = await store.getAccess('h', project.id);
  assert.deepEqual([kept.themeVersion, kept.title], ['v1', 'T']);
});

test('the file store refuses a store.json that it cannot read, names the file, and leaves its bytes as they were', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'slides-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'store.json');
  const store = new FileStore(file);
  await store.authenticateOAuth({ provider: 'local', externalId: 'c', login: 'claudio', name: 'Claudio', isOrgMember: true, isBootstrapAdmin: true, sessionTokenHash: 'h', sessionExpiresAt: Date.now() + 60_000 });
  const whole = readFileSync(file);
  const namesFile = (error) => error.message.includes(file);
  for (const content of [whole.subarray(0, whole.length / 2), '', 'null', '7', '"users"', '[]']) {
    const bytes = Buffer.from(content);
    writeFileSync(file, bytes);
    assert.throws(() => new FileStore(file), namesFile, `started with ${bytes}`);
    assert.deepEqual(readFileSync(file), bytes);
  }
  rmSync(file);
  mkdirSync(file);
  assert.throws(() => new FileStore(file), namesFile);
  assert.deepEqual(readdirSync(dir), ['store.json']);
});

test('configured admin logins only bootstrap the first admin, ambiguous logins are not shared with, and only bearer calls touch CLI tokens', async (t) => {
  const { running } = await bootServer(t);
  const base = running.url;
  const first = await signIn(base, 'ryne', { externalId: 'gh-1' });
  assert.equal((await jsonReq(base, '/api/auth/me', { cookie: first.cookie })).data.user.role, 'admin');
  const recycled = await signIn(base, 'ryne', { externalId: 'gh-9' });
  assert.equal((await jsonReq(base, '/api/auth/me', { cookie: recycled.cookie })).data.user.role, 'member');

  const owner = await signIn(base, 'claudio');
  await signIn(base, 'alice', { externalId: 'a-1' });
  await signIn(base, 'alice', { externalId: 'a-2' });
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Shared' } })).data.project;
  const ambiguous = await jsonReq(base, `/api/projects/${project.id}/shares`, { method: 'POST', cookie: owner.cookie, body: { login: 'alice', role: 'viewer' } });
  assert.equal(ambiguous.status, 400);
  assert.match(ambiguous.data.error, /several active accounts/);
  assert.equal((await jsonReq(base, `/api/projects/${project.id}`, { method: 'PATCH', cookie: owner.cookie, body: { autoBackupMinutes: -5 } })).status, 400);

  const touched = [];
  const touch = running.store.touchCliToken.bind(running.store);
  running.store.touchCliToken = async (hash) => {
    touched.push(hash);
    return touch(hash);
  };
  const cli = await jsonReq(base, '/api/auth/cli-tokens', { method: 'POST', cookie: owner.cookie, body: { name: 'Laptop' } });
  await jsonReq(base, '/api/projects', { cookie: owner.cookie });
  assert.deepEqual(touched, []);
  assert.equal((await jsonReq(base, '/api/auth/cli-tokens', { cookie: owner.cookie })).data.tokens[0].lastUsedAt, undefined);
  await jsonReq(base, '/api/projects', { bearer: cli.data.token });
  assert.equal(touched.length, 1);
  assert.equal(typeof (await jsonReq(base, '/api/auth/cli-tokens', { cookie: owner.cookie })).data.tokens[0].lastUsedAt, 'number');
});

test('the Convex store returns records without database fields, like the file store', async () => {
  const store = new ConvexStore('http://127.0.0.1:9', 'secret');
  const row = (id, extra) => ({ _id: id, _creationTime: 1, ...extra });
  const calls = [];
  store.client = {
    query: async (ref, args) => {
      calls.push(args);
      if (args.projectId) return { project: { ...row('p1', { title: 'T' }), id: 'p1' }, role: 'owner', user: row('u1', { login: 'claudio' }) };
      return [row('u1', { login: 'claudio' })];
    },
    mutation: async () => ({ ...row('p2', { title: 'Made' }), id: 'p2' }),
  };
  const access = await store.getAccess('hash', 'p1');
  assert.deepEqual(access.project, { id: 'p1', title: 'T' });
  assert.deepEqual(access.user, { id: 'u1', login: 'claudio' });
  assert.deepEqual(await store.listUsers('hash'), [{ id: 'u1', login: 'claudio' }]);
  assert.deepEqual(await store.createProject('hash', { slug: 's', title: 'Made', kind: 'talk', themeVersion: '1' }), { id: 'p2', title: 'Made' });
});

const indexFields = (table, name) => {
  const fields = schema.tables[table]?.export().indexes.find((i) => i.indexDescriptor === name)?.fields;
  if (!fields) throw new Error(`the table ${table} has no index ${name}`);
  return fields;
};
const documentType = (table) => JSON.parse(JSON.stringify(schema.tables[table].export().documentType));

function fakeDb(tables) {
  const find = (id) => Object.values(tables).flat().find((r) => r._id === id) ?? null;
  const tableOf = (id) => Object.keys(tables).find((t) => tables[t].some((r) => r._id === id));
  const inserted = {};
  const reads = { rows: 0 };
  const chain = (rows, table, scanned = rows) => ({
    withIndex: (name, by) => {
      const conds = [];
      const q = { eq: (k, v) => (conds.push([k, v]), q) };
      by(q);
      const fields = indexFields(table, name);
      const skipped = conds.find(([k], i) => k !== fields[i]);
      if (skipped) throw new Error(`the index ${name} of ${table} cannot be ranged by ${skipped[0]}`);
      const keys = [...fields, '_creationTime'];
      const order = (a, b) => keys.map((k) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0)).find((c) => c !== 0) ?? 0;
      return chain(rows.filter((r) => conds.every(([k, v]) => r[k] === v)).toSorted(order), table);
    },
    filter: (by) => {
      let cond;
      by({ field: (k) => k, eq: (k, v) => (cond = [k, v]) });
      return chain(rows.filter((r) => r[cond[0]] === cond[1]), table, scanned);
    },
    order: (dir) => (dir === 'desc' ? chain(rows.toReversed(), table, scanned.toReversed()) : chain(rows, table, scanned)),
    take: async (n) => {
      const taken = rows.slice(0, n);
      reads.rows += taken.length < n ? scanned.length : scanned.indexOf(taken.at(-1)) + 1;
      return taken;
    },
    first: async () => rows[0] ?? null,
    collect: async () => ((reads.rows += scanned.length), rows),
  });
  return {
    reads,
    query: (table) => chain((tables[table] ??= []), table),
    get: async (id) => {
      const row = find(id);
      return row ? { ...row } : row;
    },
    normalizeId: (table, id) => (id.startsWith(table) ? id : null),
    patch: async (id, fields) => {
      const row = find(id);
      if (!row) throw new Error(`no document ${id}`);
      const declared = documentType(tableOf(id)).value;
      for (const [k, v] of Object.entries(fields)) {
        const error = !declared[k] ? `${k} is not declared` : v === undefined ? null : argsError(declared[k].fieldType, v, k);
        if (error) throw new Error(`the patch of ${id} is invalid, ${error}`);
      }
      Object.assign(row, fields);
    },
    delete: async (id) => {
      for (const rows of Object.values(tables)) {
        const at = rows.findIndex((r) => r._id === id);
        if (at >= 0) rows.splice(at, 1);
      }
    },
    insert: async (table, doc) => {
      const error = argsError(documentType(table), doc, table);
      if (error) throw new Error(`the insert is invalid, ${error}`);
      inserted[table] = (inserted[table] ?? (tables[table] ??= []).length) + 1;
      const _id = `${table}${inserted[table]}`;
      tables[table].push({ ...doc, _id, _creationTime: Date.now() });
      return _id;
    },
  };
}

test('both stores revoke a missing invite as a no-op, and keep the email and avatar of an account that signs in without them', async () => {
  process.env.TYCHO_TALK_INTERNAL_SECRET = 'secret';
  const db = fakeDb({
    users: [{ _id: 'users1', provider: 'github', externalId: '7', login: 'ryne', name: 'Ryne', email: 'r@lab', avatarUrl: 'https://a/r', role: 'admin', status: 'active' }],
    sessions: [{ _id: 'sessions1', tokenHash: 'hash', userId: 'users1', expiresAt: Date.now() + 60_000 }],
  });
  const ctx = { db };
  assert.deepEqual(await revokeInvite._handler(ctx, { tokenHash: 'hash', id: 'invites9' }), { ok: true });
  assert.deepEqual(await revokeInvite._handler(ctx, { tokenHash: 'hash', id: 'nonsense' }), { ok: true });
  const login = { secret: 'secret', provider: 'github', externalId: '7', login: 'ryne', name: '', email: '', avatarUrl: '', isOrgMember: true, isBootstrapAdmin: false, sessionTokenHash: 'h2', sessionExpiresAt: Date.now() + 60_000 };
  const { user } = await authenticateOAuth._handler(ctx, login);
  assert.deepEqual([user.email, user.avatarUrl, user.name], ['r@lab', 'https://a/r', 'Ryne']);

  const files = new FileStore();
  await files.authenticateOAuth({ ...login, name: 'Ryne', email: 'r@lab', avatarUrl: 'https://a/r', isBootstrapAdmin: true, sessionTokenHash: 'f1' });
  await files.revokeInvite('f1', 'inv_missing');
  const again = (await files.authenticateOAuth({ ...login, sessionTokenHash: 'f2' })).user;
  assert.deepEqual([again.email, again.avatarUrl, again.name], ['r@lab', 'https://a/r', 'Ryne']);
});

test('the picture of an account is passed to the sessions of its talks', async (t) => {
  const { running } = await bootServer(t);
  const login = { provider: 'github', externalId: '7', login: 'ana', name: 'Ana', avatarUrl: 'https://a/ana', isOrgMember: true, isBootstrapAdmin: false };
  await running.store.authenticateOAuth({ ...login, sessionTokenHash: createHash('sha256').update('raw').digest('hex'), sessionExpiresAt: Date.now() + 60_000 });
  const cookie = 'slides_session=raw';
  const { data } = await jsonReq(running.url, '/api/projects', { method: 'POST', cookie, body: { title: 'Orbits', kind: 'talk' } });
  const hello = await jsonReq(running.url, `/p/${data.project.id}/.session/hello`, { method: 'POST', cookie, body: { name: '' } });
  assert.deepEqual(hello.data.known.map((p) => [p.name, p.avatarUrl]), [['Ana', 'https://a/ana']]);
});

const ADMIN_LIST_KEYS = ['createdAt', 'id', 'kind', 'ownerId', 'ownerLogin', 'ownerName', 'sharedWith', 'themeVersion', 'title', 'updatedAt'];

test('in both stores an admin reaches a talk only as its owner or through a share, and lists every talk without a way to read it', async () => {
  const files = new FileStore();
  const login = (name, hash, extra) => files.authenticateOAuth({ provider: 'github', externalId: name, login: name, name, email: '', avatarUrl: '', isOrgMember: true, isBootstrapAdmin: false, sessionTokenHash: hash, sessionExpiresAt: Date.now() + 60_000, ...extra });
  const admin = (await login('ryne', 'a', { isBootstrapAdmin: true })).user;
  assert.equal(admin.role, 'admin');
  await login('claudio', 'c');
  const talk = await files.createProject('c', { slug: 'orbits', title: 'Orbits', kind: 'talk', themeVersion: '1' });
  await files.setShowLink('c', talk.id, true, 'show-secret');

  assert.equal(await files.getAccess('a', talk.id), null);
  assert.equal(await files.getAccessForUser(admin.id, talk.id), null);
  await assert.rejects(files.updateProject('a', talk.id, { title: 'Taken' }), /editor permission required/);
  await assert.rejects(files.deleteProject('a', talk.id), /owner permission required/);
  await assert.rejects(files.shareProject('a', talk.id, 'ryne', 'editor'), /owner permission required/);
  await assert.rejects(files.setShowLink('a', talk.id, true), /owner permission required/);
  await assert.rejects(files.revokeMember('a', talk.id, admin.id), /owner permission required/);
  await assert.rejects(files.listMembers('a', talk.id), /access denied/);
  await assert.rejects(files.enqueueExport('a', talk.id, 'pdf', 'dark'), /access denied/);
  await assert.rejects(files.listExportJobs('a', talk.id), /access denied/);
  assert.deepEqual((await files.listDashboard('a')).projects, []);
  const [listed] = await files.listAllProjects('a');
  assert.deepEqual(Object.keys(listed).sort(), ADMIN_LIST_KEYS);
  assert.deepEqual([listed.title, listed.ownerLogin, listed.sharedWith], ['Orbits', 'claudio', []]);
  await assert.rejects(files.reassignProjectOwner('a', talk.id, admin.id), /the talk must be shared with its new owner/);

  await files.shareProject('c', talk.id, 'ryne', 'viewer');
  await assert.rejects(files.reassignProjectOwner('a', talk.id, admin.id), /the talk must be shared with its new owner/);
  await files.respondInvite('a', talk.id, 'accept');
  assert.equal((await files.getAccess('a', talk.id)).role, 'viewer');
  assert.deepEqual((await files.listAllProjects('a'))[0].sharedWith, [{ id: admin.id, name: 'ryne', login: 'ryne' }]);
  await assert.rejects(files.updateProject('a', talk.id, { title: 'Taken' }), /editor permission required/);
  await files.reassignProjectOwner('a', talk.id, admin.id);
  assert.equal((await files.getAccess('a', talk.id)).role, 'owner');

  const db = fakeDb({
    users: [
      { _id: 'users1', login: 'ryne', name: 'Ryne', role: 'admin', status: 'active' },
      { _id: 'users2', login: 'claudio', name: 'Claudio', role: 'member', status: 'active' },
    ],
    sessions: [{ _id: 'sessions1', tokenHash: 'a', userId: 'users1', expiresAt: Date.now() + 60_000 }],
    projects: [{ _id: 'projects1', slug: 'orbits', title: 'Orbits', kind: 'talk', ownerId: 'users2', themeVersion: '1', showLinkEnabled: true, showLinkToken: 'show-secret', githubRepo: 'beeson-group/orbits', sizeBytes: 5, archived: false, createdAt: 1, updatedAt: 2 }],
    memberships: [],
    exportJobs: [],
  });
  const ctx = { db };
  const asAdmin = { tokenHash: 'a', projectId: 'projects1' };
  process.env.TYCHO_TALK_INTERNAL_SECRET = 'secret';
  assert.equal(await getAccess._handler(ctx, asAdmin), null);
  assert.equal(await getAccessForUser._handler(ctx, { secret: 'secret', userId: 'users1', projectId: 'projects1' }), null);
  await assert.rejects(updateProject._handler(ctx, { ...asAdmin, title: 'Taken' }), /editor permission required/);
  await assert.rejects(deleteProject._handler(ctx, asAdmin), /owner permission required/);
  await assert.rejects(setShowLink._handler(ctx, { ...asAdmin, enabled: true }), /owner permission required/);
  await assert.rejects(listMembers._handler(ctx, asAdmin), /access denied/);
  await assert.rejects(enqueue._handler(ctx, { ...asAdmin, format: 'pdf', mode: 'dark' }), /access denied/);
  await assert.rejects(listForProject._handler(ctx, asAdmin), /access denied/);
  assert.deepEqual((await listDashboard._handler(ctx, { tokenHash: 'a' })).projects, []);
  const [row] = await listAllProjects._handler(ctx, { tokenHash: 'a' });
  assert.deepEqual(Object.keys(row).sort(), ADMIN_LIST_KEYS);
  assert.deepEqual([row.title, row.ownerLogin, row.sharedWith], ['Orbits', 'claudio', []]);
  await assert.rejects(reassignProjectOwner._handler(ctx, { tokenHash: 'a', projectId: 'projects1', newOwnerId: 'users1' }), /the talk must be shared with its new owner/);

  const share = { _id: 'memberships1', projectId: 'projects1', userId: 'users1', role: 'viewer', status: 'pending' };
  (await db.query('memberships').collect()).push(share);
  await assert.rejects(reassignProjectOwner._handler(ctx, { tokenHash: 'a', projectId: 'projects1', newOwnerId: 'users1' }), /the talk must be shared with its new owner/);
  share.status = 'accepted';
  assert.deepEqual((await listAllProjects._handler(ctx, { tokenHash: 'a' }))[0].sharedWith, [{ id: 'users1', name: 'Ryne', login: 'ryne' }]);
  db.delete = async (id) => {
    const rows = await db.query('memberships').collect();
    rows.splice(rows.findIndex((r) => r._id === id), 1);
  };
  await reassignProjectOwner._handler(ctx, { tokenHash: 'a', projectId: 'projects1', newOwnerId: 'users1' });
  assert.equal((await getAccess._handler(ctx, asAdmin)).role, 'owner');
});

test('a token name or a title past its cap is refused with 400, and the file store still saves and signs people in', async (t) => {
  const { running, dataDir } = await bootServer(t);
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const tooLong = await jsonReq(base, '/api/auth/cli-tokens', { method: 'POST', cookie: owner.cookie, body: { name: 'n'.repeat(101) } });
  assert.equal(tooLong.status, 400);
  assert.match(tooLong.data.error, /longer than 100 characters/);
  assert.equal((await jsonReq(base, '/api/auth/cli-tokens', { method: 'POST', cookie: owner.cookie, body: { name: 'n'.repeat(100) } })).status, 201);
  const longTitle = await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'T'.repeat(201) } });
  assert.equal(longTitle.status, 400);
  assert.match(longTitle.data.error, /longer than 200 characters/);
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'T'.repeat(200) } })).data.project;
  assert.equal(project.title, 'T'.repeat(200));
  const renamed = await jsonReq(base, `/api/projects/${project.id}`, { method: 'PATCH', cookie: owner.cookie, body: { title: 'R'.repeat(201) } });
  assert.equal(renamed.status, 400);
  assert.equal((await signIn(base, 'ryne')).status, 200);
  const saved = readFileSync(join(dataDir, 'store.json'), 'utf8');
  assert.ok(saved.length < 100_000);
  assert.ok(!saved.includes('R'.repeat(201)));
});

test('both stores cap the strings that a signed-in person writes', async () => {
  const files = new FileStore();
  const login = (name, hash, extra) => files.authenticateOAuth({ provider: 'github', externalId: name, login: name, name, email: '', avatarUrl: '', isOrgMember: true, isBootstrapAdmin: false, sessionTokenHash: hash, sessionExpiresAt: Date.now() + 60_000, ...extra });
  await login('ryne', 'a', { isBootstrapAdmin: true });
  await assert.rejects(files.createCliToken('a', 'cli', 'n'.repeat(101)), /longer than 100 characters/);
  await assert.rejects(files.createProject('a', { slug: 's', title: 'T'.repeat(201), kind: 'talk', themeVersion: '1' }), /longer than 200 characters/);
  const talk = await files.createProject('a', { slug: 's', title: 'Orbits', kind: 'talk', themeVersion: '1' });
  await assert.rejects(files.updateProject('a', talk.id, { title: 'T'.repeat(201) }), /longer than 200 characters/);
  assert.equal((await files.getAccess('a', talk.id)).project.title, 'Orbits');
  await assert.rejects(files.addAllowlist('a', 'l'.repeat(101)), /longer than 100 characters/);
  await assert.rejects(files.addAllowlist('a', 'ana', 'n'.repeat(1001)), /longer than 1000 characters/);

  process.env.TYCHO_TALK_INTERNAL_SECRET = 'secret';
  const db = fakeDb({
    users: [{ _id: 'users1', login: 'ryne', name: 'Ryne', role: 'admin', status: 'active' }],
    sessions: [{ _id: 'sessions1', tokenHash: 'a', userId: 'users1', expiresAt: Date.now() + 60_000 }],
    projects: [{ _id: 'projects1', slug: 'orbits', title: 'Orbits', kind: 'talk', ownerId: 'users1', themeVersion: '1', showLinkEnabled: false, sizeBytes: 5, archived: false, createdAt: 1, updatedAt: 2 }],
    memberships: [],
    allowlist: [],
    cliTokens: [],
  });
  const ctx = { db };
  const create = { tokenHash: 'a', slug: 'orbits-2', title: 'Orbits', kind: 'talk', themeVersion: '1' };
  await assert.rejects(projectsModule.createProject._handler(ctx, { ...create, title: 'T'.repeat(201) }), /longer than 200 characters/);
  await assert.rejects(projectsModule.createProject._handler(ctx, { ...create, slug: 's'.repeat(201) }), /longer than 200 characters/);
  await assert.rejects(projectsModule.createProject._handler(ctx, { ...create, themeVersion: 'v'.repeat(101) }), /longer than 100 characters/);
  await assert.rejects(updateProject._handler(ctx, { tokenHash: 'a', projectId: 'projects1', title: 'T'.repeat(201) }), /longer than 200 characters/);
  await assert.rejects(updateProject._handler(ctx, { tokenHash: 'a', projectId: 'projects1', themeVersion: 'v'.repeat(101) }), /longer than 100 characters/);
  assert.equal((await db.get('projects1')).title, 'Orbits');
  await assert.rejects(authModule.createCliToken._handler(ctx, { sessionTokenHash: 'a', cliTokenHash: 'c', name: 'n'.repeat(101) }), /longer than 100 characters/);
  await assert.rejects(adminModule.addAllowlist._handler(ctx, { tokenHash: 'a', login: 'l'.repeat(101) }), /longer than 100 characters/);
  await assert.rejects(adminModule.addAllowlist._handler(ctx, { tokenHash: 'a', login: 'ana', note: 'n'.repeat(1001) }), /longer than 1000 characters/);
  assert.equal((await projectsModule.createProject._handler(ctx, { ...create, title: 'T'.repeat(200) })).title, 'T'.repeat(200));
});

test('the Convex store refuses a used-up invite with its own message', async () => {
  process.env.TYCHO_TALK_INTERNAL_SECRET = 'secret';
  const db = fakeDb({ invites: [{ _id: 'invites1', token: 'used', maxUses: 1, usedCount: 1, revoked: false }] });
  const login = { secret: 'secret', provider: 'local', externalId: 'local:stranger', login: 'stranger', name: 'S', email: '', avatarUrl: '', isOrgMember: false, isBootstrapAdmin: false, sessionTokenHash: 'h', sessionExpiresAt: Date.now() + 60_000 };
  await assert.rejects(authenticateOAuth._handler({ db }, { ...login, inviteToken: 'used' }), { message: 'this invite link no longer works, ask for a new one' });
  await assert.rejects(authenticateOAuth._handler({ db }, login), { message: 'membership in the group organization or an invite is required' });
});

test('the Convex store lists the 20 newest exports of a talk, newest created first in a shared millisecond, and reads only them', async () => {
  const jobs = Array.from({ length: 45 }, (_, n) => ({ _id: `exportJobs${n + 1}`, _creationTime: n, projectId: n % 9 ? 'projects1' : 'projects2', createdAt: (n * 7) % 5 }));
  const inserted = jobs.map((_, n) => jobs[(n * 17) % jobs.length]);
  const db = fakeDb({
    users: [{ _id: 'users1', login: 'ryne', role: 'admin', status: 'active' }],
    sessions: [{ _id: 'sessions1', tokenHash: 'hash', userId: 'users1', expiresAt: Date.now() + 60_000 }],
    projects: [{ _id: 'projects1', ownerId: 'users1', archived: false }],
    exportJobs: inserted,
  });
  const newest = jobs
    .filter((j) => j.projectId === 'projects1')
    .sort((a, b) => b.createdAt - a.createdAt || b._creationTime - a._creationTime)
    .slice(0, 20);
  const before = db.reads.rows;
  const listed = await listForProject._handler({ db }, { tokenHash: 'hash', projectId: 'projects1' });
  assert.deepEqual(listed.map((j) => j.id), newest.map((j) => j._id));
  assert.deepEqual(listed[0], { ...newest[0], id: newest[0]._id });
  assert.equal(db.reads.rows - before, 20);
});

test('a lease keeps a project from idle eviction, and a removed project is forgotten once its folder is gone', async (t) => {
  const { running } = await bootServer(t, { idleEvictMs: 20 });
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Leased' } })).data.project;
  const { pool } = running;
  let release;
  const held = new Promise((done) => (release = done));
  let entered;
  const inside = new Promise((done) => (entered = done));
  const leased = pool.lease(project.id, project.slug, project.themeVersion, async (session) => {
    entered();
    await held;
    return session.authority.text.length;
  });
  await inside;
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(await pool.sweepIdle(), []);
  assert.equal(pool.isLoaded(project.id), true);
  release();
  assert.ok((await leased) > 0);
  assert.equal(pool.leased(project.id), 0);
  assert.deepEqual(await pool.sweepIdle(Date.now() + 1000), [project.id]);

  await jsonReq(base, `/api/projects/${project.id}`, { method: 'DELETE', cookie: owner.cookie });
  assert.equal(pool.isDeleting(project.id), true);
  await pool.remove(project.id);
  assert.equal(pool.isDeleting(project.id), false);
  await assert.rejects(pool.get(project.id, project.slug, project.themeVersion), /project not found/);
});

test('the pool closes a session or deletes a folder only once its writers are done, keeps a known pin, and does not wait for readers', async (t) => {
  const { running, config } = await bootServer(t);
  mkdirSync(join(config.themesDir, 'test-1', 'theme'), { recursive: true });
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Drained' } })).data.project;
  const { pool } = running;
  const pending = (promise) => Promise.race([promise.then(() => false), new Promise((r) => setTimeout(() => r(true), 60))]);
  const held = (open = true, light = false) => {
    let release;
    let entered;
    const inside = new Promise((done) => (entered = done));
    const gate = new Promise((done) => (release = done));
    const done = pool.lease(project.id, project.slug, project.themeVersion, async (session) => (entered(session), await gate, session), open, light);
    return { inside, release, done };
  };

  const writer = held();
  const session = await writer.inside;
  const evicted = pool.evict(project.id);
  assert.equal(await pending(evicted), true);
  assert.equal(pool.isLoaded(project.id), true);
  writer.release();
  await evicted;
  assert.equal(pool.isLoaded(project.id), false);

  const holder = held();
  const opened = await holder.inside;
  assert.notEqual(opened, session);
  pool.repin(project.id, project.themeVersion);
  assert.equal(await pool.get(project.id, project.slug, 'test-1'), opened);
  pool.repin(project.id, 'test-1');
  const replaced = pool.lease(project.id, project.slug, project.themeVersion, async (s) => s);
  assert.equal(await pending(replaced), true);
  holder.release();
  const fresh = await replaced;
  assert.notEqual(fresh, opened);
  assert.equal(fresh, await pool.get(project.id, project.slug, project.themeVersion));

  const reader = held(true, true);
  await reader.inside;
  await pool.evict(project.id);
  reader.release();
  await reader.done;

  const folder = held(false);
  assert.equal(await folder.inside, undefined);
  const removed = pool.remove(project.id);
  assert.equal(await pending(removed), true);
  assert.equal(existsSync(pool.projectDir(project.id)), true);
  folder.release();
  await removed;
  assert.equal(existsSync(pool.projectDir(project.id)), false);
});

test('a revocation returns once the writes admitted before it are done, and a show request rechecks its link after it waits for the session', async (t) => {
  const { running } = await bootServer(t);
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const editor = await signIn(base, 'jannik');
  const src = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Source' } })).data.project;
  const dst = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Target' } })).data.project;
  await shareAccepted(base, owner.cookie, src.id, 'jannik', editor.cookie, 'viewer');
  await shareAccepted(base, owner.cookie, dst.id, 'jannik', editor.cookie, 'editor');
  await put(base, `/api/projects/${src.id}/files/media/orbit.png`, owner.cookie, 'orbit');

  const getAccess = running.store.getAccess.bind(running.store);
  let release;
  const gate = new Promise((done) => (release = done));
  let entered;
  const looking = new Promise((done) => (entered = done));
  running.store.getAccess = async (tokenHash, id) => {
    if (id === src.id) {
      entered();
      await gate;
    }
    return getAccess(tokenHash, id);
  };
  const order = [];
  const moved = jsonReq(base, `/api/projects/${dst.id}/transfer-slide`, { method: 'POST', cookie: editor.cookie, body: { sourceProjectId: src.id, slideHtml: '<section><img src="media/orbit.png"></section>' } }).then((r) => (order.push('transfer'), r));
  await looking;
  const revoked = jsonReq(base, `/api/projects/${dst.id}/shares/${editor.id}`, { method: 'DELETE', cookie: owner.cookie }).then((r) => (order.push('revoke'), r));
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(order, []);
  release();
  assert.equal((await revoked).status, 200);
  assert.equal((await moved).status, 200);
  assert.deepEqual(order, ['transfer', 'revoke']);
  running.store.getAccess = getAccess;

  const link = (await jsonReq(base, `/api/projects/${src.id}/show-link`, { method: 'POST', cookie: owner.cookie, body: { enabled: true } })).data;
  assert.equal((await fetch(link.url)).status, 200);
  const { pool } = running;
  let free;
  const busy = new Promise((done) => (free = done));
  let inside;
  const holding = new Promise((done) => (inside = done));
  const writer = pool.lease(src.id, src.slug, src.themeVersion, async () => (inside(), await busy));
  await holding;
  const evicted = pool.evict(src.id);
  const shown = fetch(link.url);
  await new Promise((r) => setTimeout(r, 60));
  await jsonReq(base, `/api/projects/${src.id}/show-link`, { method: 'POST', cookie: owner.cookie, body: { enabled: false } });
  free();
  await Promise.all([writer, evicted]);
  assert.equal((await shown).status, 404);
});

test('a transfer refuses a figure it cannot parse before it copies anything, rehashes a figure whose table it renames, and removes what it copied when it fails', async (t) => {
  const { running } = await bootServer(t);
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const src = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Source' } })).data.project;
  const dst = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Target' } })).data.project;
  const srcDir = running.pool.projectDir(src.id);
  const dstDir = running.pool.projectDir(dst.id);
  const transfer = (slideHtml) => jsonReq(base, `/api/projects/${dst.id}/transfer-slide`, { method: 'POST', cookie: owner.cookie, body: { sourceProjectId: src.id, slideHtml } });

  await put(base, `/api/projects/${src.id}/files/figures/orbit.png`, owner.cookie, 'orbit');
  await put(base, `/api/projects/${src.id}/files/tikz/broken.js`, owner.cookie, 'window.broken = 1;\n');
  const broken = await transfer('<section><img src="figures/orbit.png"><div class="tikz" data-figure="broken"></div></section>');
  assert.equal(broken.status, 400);
  assert.match(broken.data.error, /tikz\/broken\.js/);
  assert.equal(existsSync(join(dstDir, 'figures', 'orbit.png')), false);

  const tex = '\\begin{tikzpicture}\\addplot table {data/data.csv};\\end{tikzpicture}\n';
  await put(base, `/api/projects/${src.id}/files/tikz/phase.tex`, owner.cookie, tex);
  await put(base, `/api/projects/${src.id}/files/data/data.csv`, owner.cookie, 'x,y\n0,1\n');
  const box = { width: null, height: null };
  const hash = figureHash({ dir: srcDir, source: tex, box, inputs: ['data/data.csv'] });
  await put(base, `/api/projects/${src.id}/files/tikz/phase.js`, owner.cookie, figureScript('phase', { hash, content: figureHash({ dir: srcDir, source: tex, box, inputs: ['data/data.csv'], styled: false }), version: '0.0.1', inputs: ['data/data.csv'], dark: '<svg/>', light: '<svg/>' }));
  await put(base, `/api/projects/${dst.id}/files/data/data.csv`, owner.cookie, 'x,y\n9,9\n');
  const moved = await transfer('<section><div class="tikz" data-figure="phase"></div></section>');
  assert.equal(moved.status, 200);
  const copiedTex = readFileSync(join(dstDir, 'tikz', 'phase.tex'), 'utf8');
  assert.match(copiedTex, /data\/data-2\.csv/);
  const copied = parseFigure(readFileSync(join(dstDir, 'tikz', 'phase.js'), 'utf8'), 'phase');
  assert.deepEqual(copied.inputs, ['data/data-2.csv']);
  assert.notEqual(copied.hash, hash);
  assert.equal(copied.hash, figureHash({ dir: dstDir, source: copiedTex, box, inputs: ['data/data-2.csv'] }));
  assert.deepEqual([copied.content, copied.version], [figureHash({ dir: dstDir, source: copiedTex, box, inputs: ['data/data-2.csv'], styled: false }), '0.0.1']);

  await put(base, `/api/projects/${src.id}/files/references.bib`, owner.cookie, '@article{koon2000,\n  title = {T}\n}\n');
  await put(base, `/api/projects/${src.id}/files/figures/new.png`, owner.cookie, 'new');
  const outside = mkdtempSync(join(tmpdir(), 'slides-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(join(outside, 'refs.bib'), '');
  rmSync(join(dstDir, 'references.bib'));
  symlinkSync(join(outside, 'refs.bib'), join(dstDir, 'references.bib'));
  const failed = await transfer('<section><img src="figures/new.png"><cite data-key="koon2000"></cite></section>');
  assert.equal(failed.status, 403);
  assert.equal(existsSync(join(dstDir, 'figures', 'new.png')), false);
  assert.equal(readFileSync(join(outside, 'refs.bib'), 'utf8'), '');
});

test('a transfer carries every recorded input of a figure, refuses a figure only the target has, and removes a bibliography it created when it fails', async (t) => {
  const { running } = await bootServer(t);
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const src = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Source' } })).data.project;
  const dst = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Target' } })).data.project;
  const srcDir = running.pool.projectDir(src.id);
  const dstDir = running.pool.projectDir(dst.id);
  const transfer = (slideHtml) => jsonReq(base, `/api/projects/${dst.id}/transfer-slide`, { method: 'POST', cookie: owner.cookie, body: { sourceProjectId: src.id, slideHtml } });

  const tex = '\\begin{tikzpicture}\\input{figures/style.tex}\\end{tikzpicture}\n';
  await put(base, `/api/projects/${src.id}/files/figures/inc.tex`, owner.cookie, tex);
  await put(base, `/api/projects/${src.id}/files/figures/style.tex`, owner.cookie, '\\tikzset{a/.style={}}\n');
  await put(base, `/api/projects/${src.id}/files/figures/inc.js`, owner.cookie, figureScript('inc', { hash: 'h', inputs: ['figures/style.tex'], dark: '<svg/>', light: '<svg/>' }));
  await put(base, `/api/projects/${dst.id}/files/figures/style.tex`, owner.cookie, 'other\n');
  const clash = await transfer('<section><div class="tikz" data-figure="inc"></div></section>');
  assert.equal(clash.status, 400);
  assert.match(clash.data.error, /figures\/style\.tex/);
  assert.equal(existsSync(join(dstDir, 'tikz', 'inc.tex')), false);
  rmSync(join(dstDir, 'figures', 'style.tex'));
  const carried = await transfer('<section><div class="tikz" data-figure="inc"></div></section>');
  assert.equal(carried.status, 200);
  assert.equal(readFileSync(join(dstDir, 'figures', 'style.tex'), 'utf8'), '\\tikzset{a/.style={}}\n');

  await put(base, `/api/projects/${dst.id}/files/tikz/ghost.tex`, owner.cookie, tex);
  const ghost = await transfer('<section><div class="tikz" data-figure="ghost"></div></section>');
  assert.equal(ghost.status, 400);
  assert.match(ghost.data.error, /ghost/);

  await put(base, `/api/projects/${src.id}/files/references.bib`, owner.cookie, '@article{koon2000,\n  title = {T}\n}\n');
  await put(base, `/api/projects/${src.id}/files/preamble.tex`, owner.cookie, '\\newcommand{\\dv}{\\delta v}\n');
  const outside = mkdtempSync(join(tmpdir(), 'slides-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(join(outside, 'preamble.tex'), '');
  rmSync(join(dstDir, 'references.bib'));
  rmSync(join(dstDir, 'preamble.tex'));
  symlinkSync(join(outside, 'preamble.tex'), join(dstDir, 'preamble.tex'));
  const failed = await transfer('<section><p>\\(\\dv\\)</p><cite data-key="koon2000"></cite></section>');
  assert.equal(failed.status, 403);
  assert.equal(existsSync(join(dstDir, 'references.bib')), false);
  assert.equal(readFileSync(join(outside, 'preamble.tex'), 'utf8'), '');
});

test('a duplicate needs the deck of its source, and a failed creation is rolled back without the credentials of its caller', async (t) => {
  const { running, dataDir } = await bootServer(t);
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Gone' } })).data.project;
  rmSync(join(running.pool.projectDir(project.id), 'index.html'));
  const dup = await jsonReq(base, `/api/projects/${project.id}/duplicate`, { method: 'POST', cookie: owner.cookie, body: {} });
  assert.equal(dup.status, 500);
  const listed = (await jsonReq(base, '/api/projects', { cookie: owner.cookie })).data.projects;
  assert.deepEqual(listed.map((p) => p.id), [project.id]);

  running.store.deleteProject = async () => {
    throw new Error('owner permission required');
  };
  chmodSync(join(dataDir, 'projects'), 0o500);
  let refused;
  try {
    refused = await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'No Folder' } });
  } finally {
    chmodSync(join(dataDir, 'projects'), 0o700);
  }
  assert.equal(refused.status, 500);
  assert.equal((await jsonReq(base, '/api/projects', { cookie: owner.cookie })).data.projects.length, 1);
});

test('rapid consecutive saves of index.html over HTTP all land in order', async (t) => {
  const { running } = await bootServer(t);
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Saves' } })).data.project;
  const html = (await jsonReq(base, `/api/projects/${project.id}/files/index.html`, { cookie: owner.cookie })).data.text;
  for (let i = 1; i <= 6; i++) {
    const saved = await put(base, `/api/projects/${project.id}/files/index.html`, owner.cookie, html.replace('First slide', `Slide ${i}`));
    assert.equal(saved.status, 200);
  }
  assert.match((await running.pool.get(project.id, project.slug, project.themeVersion)).authority.text, /Slide 6/);
  const both = await Promise.all([7, 8].map((i) => put(base, `/api/projects/${project.id}/files/index.html`, owner.cookie, html.replace('First slide', `Slide ${i}`))));
  assert.deepEqual(both.map((r) => r.status), [200, 200]);
  const session = await running.pool.get(project.id, project.slug, project.themeVersion);
  assert.match(session.authority.text, /Slide [78]/);
  assert.doesNotMatch(session.authority.text, /Slide [1-6]\b|First slide/);
  await running.pool.evict(project.id);
  const disk = readFileSync(join(running.pool.projectDir(project.id), 'index.html'), 'utf8');
  assert.equal(disk, session.authority.text);
});

test('an edit in the editor moves the update time of the project on the dashboard, at most once a minute', async (t) => {
  const { running } = await bootServer(t);
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Touched' } })).data.project;
  const updated = async () => (await jsonReq(base, '/api/projects', { cookie: owner.cookie })).data.projects.find((p) => p.id === project.id).updatedAt;
  const before = await updated();
  let writes = 0;
  const touch = running.store.touchProject.bind(running.store);
  running.store.touchProject = (id) => (writes++, touch(id));
  await new Promise((done) => setTimeout(done, 5));
  const session = await running.pool.get(project.id, project.slug, project.themeVersion);
  const edit = (text) => {
    const at = session.authority.text.indexOf('</h1>');
    session.authority.enter([{ start: at, end: at, text }], 'test');
  };
  edit(' once');
  await new Promise((done) => setTimeout(done, 20));
  const first = await updated();
  assert.ok(first > before, `${first} > ${before}`);
  await new Promise((done) => setTimeout(done, 5));
  edit(' twice');
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(await updated(), first);
  assert.equal(writes, 1);
});

function argsError(validator, value, path = 'args') {
  const { type } = validator;
  if (type === 'object') {
    if (typeof value !== 'object' || value === null) return `${path} is not an object`;
    const extra = Object.keys(value).find((k) => value[k] !== undefined && !(k in validator.value));
    if (extra) return `${path}.${extra} is not declared`;
    for (const [k, field] of Object.entries(validator.value)) {
      if (value[k] === undefined) {
        if (!field.optional) return `${path}.${k} is missing`;
      } else {
        const error = argsError(field.fieldType, value[k], `${path}.${k}`);
        if (error) return error;
      }
    }
    return null;
  }
  if (type === 'union') return validator.value.some((v) => !argsError(v, value, path)) ? null : `${path} matches no member of its union`;
  if (type === 'literal') return value === validator.value ? null : `${path} is not ${JSON.stringify(validator.value)}`;
  if (type === 'id') return typeof value === 'string' && value.startsWith(validator.tableName) ? null : `${path} is not an id of ${validator.tableName}`;
  return typeof value === type ? null : `${path} is not a ${type}`;
}

function convexStoreOver(db) {
  const modules = { admin: adminModule, auth: authModule, exports: exportsModule, projects: projectsModule };
  const call = (kind) => async (ref, args) => {
    const [module, name] = getFunctionName(ref).split(':');
    const fn = modules[module][name];
    if (!(kind === 'query' ? fn.isQuery : fn.isMutation)) throw new Error(`${module}:${name} is not a ${kind}`);
    const sent = jsonToConvex(convexToJson(Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined))));
    const error = argsError(JSON.parse(fn.exportArgs()), sent);
    if (error) throw new Error(`${module}:${name} rejects its arguments, ${error}`);
    const result = await fn._handler({ db }, sent);
    return result === undefined ? null : jsonToConvex(convexToJson(result));
  };
  const store = new ConvexStore('http://127.0.0.1:9', 'secret');
  store.client = { query: call('query'), mutation: call('mutation') };
  return store;
}

async function contractScenario(store, travel) {
  const start = Date.now();
  const results = [];
  const step = async (name, run) => {
    try {
      results.push([name, await run()]);
    } catch (error) {
      results.push([name, { rejected: error.message }]);
    }
  };
  const later = Date.now() + 400 * DAY;
  const signIn = (login, hash, extra = {}) =>
    store.authenticateOAuth({ secret: 'secret', provider: 'github', externalId: login, login, name: login, email: `${login}@lab`, avatarUrl: '', isOrgMember: true, isBootstrapAdmin: false, sessionTokenHash: hash, sessionExpiresAt: later, ...extra });
  await step('admin signs in', () => signIn('ryne', 'a', { isBootstrapAdmin: true }));
  await step('owner signs in', () => signIn('claudio', 'o'));
  await step('editor signs in', () => signIn('ann', 'e'));
  await step('viewer signs in', () => signIn('vic', 'v'));
  await step('a stranger is turned away', () => signIn('stranger', 's', { isOrgMember: false }));
  await step('the owner sets a default logo', () => store.setLogo('o', 'logo', 'none'));
  await step('a stranger sets a default logo', () => store.setLogo('s', 'logo', 'none'));
  await step('whoami', () => store.whoami('o'));
  const project = await store.createProject('o', { slug: 'orbits', title: 'Orbits', kind: 'talk', themeVersion: 'v1' });
  results.push(['create a project', project]);
  const users = await store.listUsers('a');
  results.push(['admin lists users', users]);
  const idOf = (login) => users.find((u) => u.login === login).id;
  await step('a member cannot list users', () => store.listUsers('o'));
  await step('share with the editor', () => store.shareProject('o', project.id, 'ann', 'editor'));
  await step('share with the viewer', () => store.shareProject('o', project.id, ' VIC ', 'viewer'));
  await step('share with an unknown login', () => store.shareProject('o', project.id, 'nobody', 'viewer'));
  await step('the editor cannot share', () => store.shareProject('e', project.id, 'vic', 'editor'));
  await step('the editor sees an invite', () => store.listDashboard('e'));
  await step('the editor has no access before accepting', () => store.getAccess('e', project.id));
  await step('the editor accepts', () => store.respondInvite('e', project.id, 'accept'));
  await step('the viewer accepts', () => store.respondInvite('v', project.id, 'accept'));
  await step('the editor dashboard', () => store.listDashboard('e'));
  await step('the editor access', () => store.getAccess('e', project.id));
  await step('the viewer access by user', () => store.getAccessForUser(idOf('vic'), project.id));
  await step('the editor renames', () => store.updateProject('e', project.id, { title: 'Orbits II' }));
  await step('the viewer cannot rename', () => store.updateProject('v', project.id, { title: 'No' }));
  await step('members', () => store.listMembers('v', project.id));
  await step('the editor cannot open a show link', () => store.setShowLink('e', project.id, true, 'show1'));
  await step('the owner opens a show link', () => store.setShowLink('o', project.id, true, 'show1'));
  await step('the show link', () => store.getByShowToken('show1'));
  await step('the owner closes the show link', () => store.setShowLink('o', project.id, false));
  await step('the closed show link', () => store.getByShowToken('show1'));
  await step('bind a git repository', () => store.setGitBinding(project.id, { repo: 'git@x:y.git', branch: 'main', minutes: 30 }));
  await step('the scheduled backup', () => store.scheduledBackup(project.id));
  await step('scheduled backups', () => store.listScheduledBackups());
  await step('the viewer queues an export', () => store.enqueueExport('v', project.id, 'pdf', 'dark'));
  await step('exports', () => store.listExportJobs('o', project.id));
  const [job] = await store.listExportJobs('o', project.id);
  await step('the export runs', () => store.updateExportJob(job.id, { status: 'running', progress: 0.5, message: 'half' }));
  await step('the export', () => store.getExportJob('e', project.id, job.id));
  await step('stale exports fail', () => store.failStaleExports('restarted'));
  await step('the failed export', () => store.getExportJob('o', project.id, job.id));
  await step('the owner revokes the viewer', () => store.revokeMember('o', project.id, idOf('vic')));
  await step('the revoked viewer has no access', () => store.getAccess('v', project.id));
  await step('the admin cannot reassign to a stranger to the talk', () => store.reassignProjectOwner('a', project.id, idOf('vic')));
  await step('the admin reassigns to the editor', () => store.reassignProjectOwner('a', project.id, idOf('ann')));
  await step('the new owner access', () => store.getAccess('e', project.id));
  await step('the old owner access', () => store.getAccess('o', project.id));
  await step('all projects', () => store.listAllProjects('a'));
  await step('a CLI token', () => store.createCliToken('o', 'cli1', 'Laptop'));
  await step('a CLI token cannot make another', () => store.createCliToken('cli1', 'cli2', 'Phone'));
  await step('whoami by CLI token', () => store.whoami('cli1'));
  await step('a CLI token under a taken name', () => store.createCliToken('o', 'cli2', ' LAPTOP '));
  await step('a CLI token without a name', () => store.createCliToken('o', 'cli2', ' '));
  travel(60 * DAY);
  await step('use the second CLI token', () => store.touchCliToken('cli2'));
  travel(31 * DAY);
  await step('touch the CLI token unused for 91 days', () => store.touchCliToken('cli1'));
  await step('whoami by the CLI token unused for 91 days', () => store.whoami('cli1'));
  await step('whoami by the CLI token used 31 days ago', () => store.whoami('cli2'));
  await step('a CLI token under the name of an expired one', () => store.createCliToken('o', 'cli3', 'laptop'));
  for (let n = 4; n <= 10; n++) await step(`CLI token ${n}`, () => store.createCliToken('o', `cli${n}`, ''));
  await step('an eleventh CLI token', () => store.createCliToken('o', 'cli11', 'Spare'));
  await step('CLI tokens', () => store.listCliTokens('o'));
  const [cli] = await store.listCliTokens('o');
  await step('revoke the CLI token', () => store.revokeCliToken('o', cli.id));
  await step('whoami by the revoked CLI token', () => store.whoami('cli1'));
  await step('CLI tokens after the revocation', () => store.listCliTokens('o'));
  await step('a tenth CLI token after the revocation', () => store.createCliToken('o', 'cli11', 'Spare'));
  for (let n = 1; n <= 10; n++) await step(`CLI token ${n} of the viewer`, () => store.createCliToken('v', `clv${n}`, `Laptop ${n}`));
  await step('allow a login', () => store.addAllowlist('a', 'guest', 'visitor'));
  await step('the allowlist', () => store.listAllowlist('a'));
  await step('the allowed guest signs in', () => signIn('guest', 'g', { isOrgMember: false }));
  const [allowed] = await store.listAllowlist('a');
  await step('remove the login', () => store.removeAllowlist('a', allowed.id));
  await step('the allowlist after the removal', () => store.listAllowlist('a'));
  await step('the removed guest is turned away', () => signIn('guest', 'g2', { isOrgMember: false }));
  await step('an invite', () => store.createInvite('a', 'inv1', 1, later));
  await step('the invited visitor signs in', () => signIn('visitor', 'i', { isOrgMember: false, inviteToken: 'inv1' }));
  await step('the used invite fails', () => signIn('other', 'x', { isOrgMember: false, inviteToken: 'inv1' }));
  await step('invites', () => store.listInvites('a'));
  const [invite] = await store.listInvites('a');
  await step('revoke the invite', () => store.revokeInvite('a', invite.id));
  await step('invites after revoking', () => store.listInvites('a'));
  await step('open the talk', () => store.touchProject(project.id));
  await step('the dashboard of the new owner', () => store.listDashboard('e'));
  const draft = await store.createProject('o', { slug: 'draft', title: 'Draft', kind: 'talk', themeVersion: 'v1' });
  await step('roll back a new talk', () => store.rollbackProjectCreation(draft.id));
  await step('the dashboard after the rollback', () => store.listDashboard('o'));
  await step('the admin cannot disable itself', () => store.setUserStatus('a', idOf('ryne'), 'disabled'));
  await step('disable the viewer', () => store.setUserStatus('a', idOf('vic'), 'disabled'));
  await step('the disabled viewer', () => store.whoami('v'));
  await step('enable the viewer', () => store.setUserStatus('a', idOf('vic'), 'active'));
  await step('the enabled viewer signs in', () => signIn('vic', 'v2'));
  await step('CLI tokens of the enabled viewer', () => store.listCliTokens('v2'));
  await step('whoami by a CLI token of the disabled viewer', () => store.whoami('clv1'));
  await step('a CLI token of the enabled viewer under an old name', () => store.createCliToken('v2', 'clv11', 'Laptop 1'));
  await step('sign out', () => store.signOut('o'));
  await step('whoami after signing out', () => store.whoami('o'));
  await step('the owner opens the show link again', () => store.setShowLink('e', project.id, true, 'show2'));
  await step('the editor cannot delete the talk', () => store.deleteProject('v2', project.id));
  await step('the new owner deletes the talk', () => store.deleteProject('e', project.id));
  await step('the deleted talk', () => store.getAccessForUser(idOf('ann'), project.id));
  await step('the show link of the deleted talk', () => store.getByShowToken('show2'));
  await step('the dashboard with a deleted talk', () => store.listDashboard('e'));
  await step('the admin cannot restore the talk of the owner', () => store.restoreProject('a', project.id));
  await step('a new deploy moves the deleted talk to its theme', () => store.setThemeVersion(project.id, 'v2'));
  travel(30 * DAY - 60_000);
  await step('nothing is expired before 30 days', () => store.listExpiredProjects());
  await step('a talk that is not expired is not forgotten', () => store.forgetProject(project.id));
  await step('the owner restores the talk', () => store.restoreProject('e', project.id));
  await step('the owner cannot restore it twice', () => store.restoreProject('e', project.id));
  await step('the restored talk', () => store.getAccess('e', project.id));
  await step('the show link of the restored talk', () => store.getByShowToken('show2'));
  await step('the dashboard with the restored talk', () => store.listDashboard('e'));
  await step('the owner deletes the talk again', () => store.deleteProject('e', project.id));
  travel(30 * DAY);
  await step('the talk is expired after 30 days', () => store.listExpiredProjects());
  await step('an expired talk is not listed', () => store.listDashboard('e'));
  await step('an expired talk cannot be restored', () => store.restoreProject('e', project.id));
  await step('the expired talk is forgotten', () => store.forgetProject(project.id));
  await step('a forgotten talk is not expired again', () => store.listExpiredProjects());
  return { results, start, later, finish: Date.now() };
}

const DAY = 86_400_000;

const ID_KINDS = { usr: 'users', prj: 'projects', inv: 'invites', alw: 'allowlist', cli: 'cliTokens', exp: 'exportJobs', mem: 'memberships' };

function canonical({ results, start, later, finish }) {
  const labels = new Map();
  const counts = {};
  const kindOf = (value) => ID_KINDS[/^([a-z]{3})_[\w-]{16}$/.exec(value)?.[1]] ?? /^([a-zA-Z]+?)\d+$/.exec(value)?.[1];
  const label = (value) => {
    const kind = kindOf(value);
    if (!kind || !Object.values(ID_KINDS).includes(kind)) return value;
    if (!labels.has(value)) labels.set(value, `${kind}#${(counts[kind] = (counts[kind] ?? 0) + 1)}`);
    return labels.get(value);
  };
  const time = (value) => (value === later ? 'later' : value >= start && value <= finish ? 'now' : value);
  const rewrite = (value, key) => {
    if (Array.isArray(value)) return value.map((v) => rewrite(v, key));
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.keys(value)
          .toSorted()
          .filter((k) => value[k] !== undefined)
          .map((k) => [k, rewrite(value[k], k)]),
      );
    if (typeof value === 'string') return label(value);
    if (typeof value === 'number' && /At$/.test(key)) return time(value);
    return value;
  };
  return rewrite(results);
}

test('the file store and the Convex functions answer one scenario of three members, a show link, an export, CLI tokens, and admin calls alike', async (t) => {
  process.env.TYCHO_TALK_INTERNAL_SECRET = 'secret';
  const clock = Date.now.bind(Date);
  let shift = 0;
  t.mock.method(Date, 'now', () => clock() + shift);
  const travel = (ms) => {
    shift += ms;
  };
  const files = canonical(await contractScenario(new FileStore(), travel));
  shift = 0;
  const convex = canonical(await contractScenario(convexStoreOver(fakeDb({})), travel));
  for (const [i, [name, answer]] of files.entries()) assert.deepEqual([name, convex[i][1]], [name, answer]);
  assert.equal(convex.length, files.length);
  const answer = (name) => files.find(([step]) => step === name)[1];
  const names = (list) => list.map((t) => [t.name, t.expired]);
  assert.deepEqual(answer('a CLI token under a taken name'), { rejected: 'One of your CLI tokens already has this name. Choose another name.' });
  assert.deepEqual(answer('whoami by the CLI token unused for 91 days'), {
    rejected: 'This CLI token expired after 90 days without use. Sign in to the dashboard and create a new one under CLI tokens in the account menu.',
  });
  assert.equal(answer('whoami by the CLI token used 31 days ago').login, 'claudio');
  const deletedOf = (name) => answer(name).deleted.map((p) => [p.title, p.kind]);
  assert.deepEqual(answer('the show link of the deleted talk'), null);
  assert.deepEqual([answer('the dashboard with a deleted talk').projects, deletedOf('the dashboard with a deleted talk')], [[], [['Orbits II', 'talk']]]);
  assert.deepEqual(answer('the admin cannot restore the talk of the owner'), { rejected: 'project not found' });
  assert.deepEqual(answer('nothing is expired before 30 days'), []);
  assert.deepEqual([answer('the restored talk').role, answer('the restored talk').project.themeVersion], ['owner', 'v2']);
  assert.equal(answer('the show link of the restored talk').title, 'Orbits II');
  assert.deepEqual(answer('the dashboard with the restored talk').projects[0].people.map((p) => p.name), ['ann']);
  assert.equal(answer('the talk is expired after 30 days').length, 1);
  assert.deepEqual(deletedOf('an expired talk is not listed'), []);
  assert.deepEqual(answer('an expired talk cannot be restored'), { rejected: 'project not found' });
  assert.deepEqual(answer('a forgotten talk is not expired again'), []);
  assert.deepEqual(answer('an eleventh CLI token'), { rejected: 'You have 10 CLI tokens, which is the limit. Delete one to create a new one.' });
  assert.deepEqual(names(answer('CLI tokens')), [
    ['Laptop', true],
    ['Laptop 2', false],
    ['laptop', false],
    ...[3, 4, 5, 6, 7, 8, 9].map((n) => [`Laptop ${n}`, false]),
  ]);
  assert.equal(answer('whoami by the revoked CLI token'), null);
  assert.equal(answer('CLI tokens after the revocation').length, 9);
  assert.ok(answer('a tenth CLI token after the revocation').id);
  assert.deepEqual(answer('CLI tokens of the enabled viewer'), []);
  assert.equal(answer('whoami by a CLI token of the disabled viewer'), null);
  assert.ok(answer('a CLI token of the enabled viewer under an old name').id);
});

function oldFunctions(store) {
  const { query, mutation } = store.client;
  const nameOf = (ref, args, call) => {
    const name = getFunctionName(ref);
    if (/:(restoreProject|listExpiredProjects|forgetProject)$/.test(name)) throw new Error(`Could not find public function for '${name}'`);
    if (name === 'projects:deleteProject' && Object.keys(args).some((k) => !['tokenHash', 'projectId'].includes(k))) throw new Error('ArgumentValidationError: Object contains an extra field');
    return call(ref, args);
  };
  store.client = {
    mutation: async (ref, args) => nameOf(ref, args, mutation),
    query: async (ref, args) => {
      const answer = await nameOf(ref, args, query);
      if (getFunctionName(ref) !== 'projects:listDashboard') return answer;
      return { projects: answer.projects.map(({ people: _, ...p }) => p), pendingInvites: answer.pendingInvites.map(({ inviterAvatarUrl: _, ...i }) => i) };
    },
  };
  return store;
}

test('the server lists the talks and deletes none for good while the Convex functions are those from before Recently Deleted', async (t) => {
  process.env.TYCHO_TALK_INTERNAL_SECRET = 'secret';
  const dataDir = mkdtempSync(join(tmpdir(), 'tycho-talk-test-'));
  const config = loadConfig({}, { port: 0, host: '127.0.0.1', repoRoot: REPO_ROOT, dataDir, devAuth: true, secureCookies: false, idleEvictMs: 0 });
  const running = await startAppServer(config, { log: () => {}, store: oldFunctions(convexStoreOver(fakeDb({}))) });
  t.after(async () => {
    await running.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const owner = await signIn(running.url, 'claudio');
  const project = (await jsonReq(running.url, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Kept' } })).data.project;
  const list = () => jsonReq(running.url, '/api/projects', { cookie: owner.cookie });
  const before = await list();
  assert.equal(before.status, 200);
  assert.deepEqual([before.data.projects.map((p) => p.title), before.data.pendingInvites, before.data.deleted], [['Kept'], [], []]);
  assert.equal((await jsonReq(running.url, `/api/projects/${project.id}`, { method: 'DELETE', cookie: owner.cookie })).status, 400);
  assert.deepEqual((await list()).data.projects.map((p) => p.title), ['Kept']);
  assert.ok(existsSync(join(running.pool.projectDir(project.id), 'index.html')));
  assert.equal((await jsonReq(running.url, `/api/projects/${project.id}`, { cookie: owner.cookie })).status, 200);
});

test('a talk that a server from before Recently Deleted deletes, with its files, is never offered for a restore', async () => {
  process.env.TYCHO_TALK_INTERNAL_SECRET = 'secret';
  const store = convexStoreOver(fakeDb({}));
  const later = Date.now() + DAY;
  await store.authenticateOAuth({ provider: 'github', externalId: 'ann', login: 'ann', name: 'Ann', isOrgMember: true, isBootstrapAdmin: false, sessionTokenHash: 'a', sessionExpiresAt: later });
  const { id } = await store.createProject('a', { slug: 'gone', title: 'Gone', kind: 'talk', themeVersion: '1' });
  await store.setShowLink('a', id, true, 'show');
  await store.client.mutation(makeFunctionReference('projects:deleteProject'), { tokenHash: 'a', projectId: id });
  const { projects, deleted } = await store.listDashboard('a');
  assert.deepEqual([projects, deleted, await store.getByShowToken('show')], [[], [], null]);
  await assert.rejects(store.restoreProject('a', id), /project not found/);
});

test('the CLI token routes propose a free name, refuse a taken name and an eleventh token, and refuse a token unused for 90 days until it is deleted', async (t) => {
  const { running } = await bootServer(t);
  const base = running.url;
  const clock = Date.now.bind(Date);
  let shift = 0;
  t.mock.method(Date, 'now', () => clock() + shift);
  let owner = await signIn(base, 'claudio');
  const list = async () => (await jsonReq(base, '/api/auth/cli-tokens', { cookie: owner.cookie })).data;
  const create = (body) => jsonReq(base, '/api/auth/cli-tokens', { method: 'POST', cookie: owner.cookie, body });
  assert.equal((await list()).defaultName, 'Laptop');
  const first = await create({});
  assert.equal(first.status, 201);
  assert.equal((await list()).defaultName, 'Laptop 2');
  const taken = await create({ name: ' laptop ' });
  assert.deepEqual([taken.status, taken.data.error], [400, 'One of your CLI tokens already has this name. Choose another name.']);
  const second = await create({ name: '' });
  assert.deepEqual((await list()).tokens.map((t) => [t.name, t.expired]), [
    ['Laptop', false],
    ['Laptop 2', false],
  ]);

  shift = 60 * DAY;
  assert.equal((await jsonReq(base, '/api/projects', { bearer: second.data.token })).status, 200);
  shift = 91 * DAY;
  owner = await signIn(base, 'claudio');
  for (const path of ['/api/projects', '/api/auth/me']) {
    const refused = await jsonReq(base, path, { bearer: first.data.token });
    assert.deepEqual(
      [refused.status, refused.data.error],
      [401, 'This CLI token expired after 90 days without use. Sign in to the dashboard and create a new one under CLI tokens in the account menu.'],
      path,
    );
  }
  assert.equal((await jsonReq(base, '/api/projects', { bearer: second.data.token })).status, 200);
  const listed = await list();
  assert.deepEqual(listed.tokens.map((t) => [t.name, t.expired]), [
    ['Laptop', true],
    ['Laptop 2', false],
  ]);
  assert.equal(listed.defaultName, 'Laptop 3');
  for (let n = 3; n <= 10; n++) assert.equal((await create({})).status, 201);
  const eleventh = await create({ name: 'Spare' });
  assert.deepEqual([eleventh.status, eleventh.data.error], [400, 'You have 10 CLI tokens, which is the limit. Delete one to create a new one.']);
  assert.equal((await jsonReq(base, `/api/auth/cli-tokens/${first.data.id}`, { method: 'DELETE', cookie: owner.cookie })).status, 200);
  assert.equal((await list()).tokens.some((t) => t.id === first.data.id), false);
  assert.equal((await jsonReq(base, '/api/auth/me', { bearer: first.data.token })).data.user, null);
  assert.equal((await create({ name: 'Laptop' })).status, 201);
});

test('an imported slide styled by a stylesheet of its talk names the files of that talk that the other talk does not load', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-own-files-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [from, into] = [join(root, 'from'), join(root, 'into')];
  for (const dir of [from, into]) mkdirSync(dir);
  const head = (links) => `<!doctype html><html><head><link rel="stylesheet" href="theme/beeson.css">${links}</head><body><div class="reveal"><div class="slides"></div></div></body></html>`;
  writeFileSync(join(from, 'index.html'), head('<link rel="stylesheet" href="talk.css"><script src="./talk.js"></script>'));
  writeFileSync(join(from, 'talk.css'), '/* .commented { } */\n@media (min-width: 1px) { .reveal .orbit-frame { width: 400px; } }\n.reveal .figure-box p { margin: 0; }\n');
  writeFileSync(join(into, 'index.html'), head(''));
  const themeCss = join(root, 'beeson.css');
  writeFileSync(themeCss, '.reveal .figure-box { margin: 0 auto; }\n');
  const own = '<section><h2>A frame</h2><div class="orbit-frame figure-box commented"></div></section>';
  assert.deepEqual((await transferSlideAssets(from, into, own, undefined, themeCss)).ownFiles, { classes: ['orbit-frame'], styles: ['talk.css'], scripts: ['talk.js'] });
  assert.equal((await transferSlideAssets(from, into, '<section><h2>Plain</h2><p class="figure-box">A paragraph.</p></section>', undefined, themeCss)).ownFiles, null);
  writeFileSync(join(into, 'index.html'), head('<link rel="stylesheet" href="talk.css"><script src="talk.js"></script>'));
  assert.equal((await transferSlideAssets(from, into, own, undefined, themeCss)).ownFiles, null);
});

test('the server compresses text responses with Brotli or gzip and serves versioned theme and brand files as immutable', async (t) => {
  const { running } = await bootServer(t);
  const base = running.url;
  const owner = await signIn(base, 'claudio');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Fast', template: 'demo' } })).data.project;

  const rawGet = (path, headers = {}) =>
    new Promise((done, fail) => {
      const u = new URL(path, base);
      const req = request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: 'GET', headers: { cookie: owner.cookie, ...headers } }, async (res) => {
        const chunks = [];
        for await (const c of res) chunks.push(c);
        done({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
      });
      req.on('error', fail);
      req.end();
    });

  const plainPage = await rawGet(`/p/${project.id}/index.html`, { 'accept-encoding': 'br, gzip' });
  assert.equal(plainPage.status, 200);
  assert.equal(plainPage.headers['content-encoding'], 'br');
  assert.match(String(plainPage.headers.vary), /accept-encoding/i);
  const plainText = brotliDecompressSync(plainPage.body).toString('utf8');
  assert.match(plainText, /href="theme\/beeson\.css"/);

  const editPage = await rawGet(`/p/${project.id}/index.html?edit&session`, { 'accept-encoding': 'gzip, br;q=0' });
  assert.equal(editPage.status, 200);
  assert.equal(editPage.headers['content-encoding'], 'gzip');
  const editText = gunzipSync(editPage.body).toString('utf8');
  const match = /href="@([0-9a-f]{12})\/theme\/beeson\.css"/.exec(editText);
  assert.ok(match, 'versioned theme URL missing in ?edit&session HTML');
  const fp = match[1];
  assert.match(editText, new RegExp(`src="@${fp}/theme/beeson\\.js"`));
  assert.match(editText, /data-trajectories="brand\/transfer\.js"/);
  const stored = (await jsonReq(base, `/api/projects/${project.id}/files/index.html`, { cookie: owner.cookie })).data.text;
  assert.match(stored, /href="theme\/beeson\.css"/);
  assert.doesNotMatch(stored, new RegExp(`@${fp}/`));

  const asset = await rawGet(`/p/${project.id}/@${fp}/theme/beeson.js`, { 'accept-encoding': 'br' });
  assert.equal(asset.status, 200);
  assert.equal(asset.headers['content-encoding'], 'br');
  assert.match(String(asset.headers['cache-control']), /private, max-age=31536000, immutable, no-transform/);
  assert.ok(asset.body.length < brotliDecompressSync(asset.body).length / 2);

  const badFp = await rawGet(`/p/${project.id}/@000000000000/theme/beeson.js`);
  assert.equal(badFp.status, 404);
  const unauth = await new Promise((done, fail) => {
    const u = new URL(`/p/${project.id}/@${fp}/theme/beeson.js`, base);
    const req = request({ host: u.hostname, port: u.port, path: u.pathname, method: 'GET' }, (res) => {
      res.resume();
      done(res.statusCode);
    });
    req.on('error', fail);
    req.end();
  });
  assert.equal(unauth, 401);

  const ranged = await rawGet(`/p/${project.id}/@${fp}/theme/beeson.js`, { 'accept-encoding': 'br', range: 'bytes=0-19' });
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers['content-encoding'], undefined);
  assert.equal(ranged.body.length, 20);
});

test('dashboard returns launch tickets and index.html redeems a ticket once in one round trip', async (t) => {
  const { running } = await bootServer(t, { deckPort: 0 });
  const base = running.url;
  const deck = running.deckOrigin;
  const owner = await signIn(base, 'claudio');
  const viewer = await signIn(base, 'jannik');
  const project = (await jsonReq(base, '/api/projects', { method: 'POST', cookie: owner.cookie, body: { title: 'Fast', template: 'demo' } })).data.project;
  await shareAccepted(base, owner.cookie, project.id, 'jannik', viewer.cookie, 'viewer');
  const link = (await jsonReq(base, `/api/projects/${project.id}/show-link`, { method: 'POST', cookie: owner.cookie, body: { enabled: true } })).data;

  const ownerDash = (await jsonReq(base, '/api/projects', { cookie: owner.cookie })).data;
  const ownerLaunch = ownerDash.launches[project.id];
  assert.equal(ownerLaunch.deckOrigin, deck);
  assert.equal(ownerLaunch.showLinkUrl, link.url);
  assert.ok(ownerLaunch.ticket);

  const viewerDash = (await jsonReq(base, '/api/projects', { cookie: viewer.cookie })).data;
  assert.equal(viewerDash.launches[project.id].showLinkUrl, null);
  assert.ok(viewerDash.launches[project.id].ticket);

  const navGet = (url, headers = {}) =>
    new Promise((done, fail) => {
      const u = new URL(url);
      const req = request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: 'GET', headers }, async (res) => {
        const chunks = [];
        for await (const c of res) chunks.push(c);
        done({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') });
      });
      req.on('error', fail);
      req.end();
    });

  const target = `${deck}/p/${project.id}/index.html?ticket=${encodeURIComponent(ownerLaunch.ticket)}&edit&session`;
  const res = await navGet(target, { 'sec-fetch-mode': 'navigate' });
  assert.equal(res.status, 200);
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  assert.match(String(res.headers['set-cookie'] ?? ''), new RegExp(`slides_proj_${project.id.replace(/[^A-Za-z0-9_-]/g, '_')}=`));
  const boot = JSON.parse(/<script type="application\/json" id="beeson-session-boot">([\s\S]*?)<\/script>/.exec(res.text)[1]);
  assert.match(boot.text, /<script src="tex\.js"><\/script>/);
  assert.match(boot.text, /src="figures\/figure-dark\.png"/);
  assert.match(boot.text, /poster="videos\/clip-dark\.png"/);
  assert.doesNotMatch(boot.text, /data-defer-/);

  const reused = await navGet(target, { 'sec-fetch-mode': 'navigate' });
  assert.equal(reused.status, 401);
});
