import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openProject, readProjectMeta } from '../theme/edit.mjs';

const DECK = `<!doctype html>
<html>
<head>
<link rel="stylesheet" href="theme/beeson.css">
<script src="theme/beeson.js"></script>
</head>
<body>
<div class="reveal"><div class="slides">
<section><h2>First slide</h2><p>Hello world</p></section>
</div></div>
</body>
</html>
`;

function req(method, path, { query = '', body, headers = {}, direct = false } = {}) {
  const buf = body === undefined ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
  const merged = { ...(body !== undefined && !Buffer.isBuffer(body) && typeof body !== 'string' ? { 'content-type': 'application/json' } : {}), ...headers };
  return { method, path, query, headers: merged, body: buf, direct };
}

function makeFixture() {
  const base = mkdtempSync(join(tmpdir(), 'slides-project-'));
  const projectDir = join(base, 'content-only');
  const themeDir = join(base, 'theme-0.9.0');
  const brandDir = join(base, 'brand');
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(themeDir, { recursive: true });
  mkdirSync(brandDir, { recursive: true });
  writeFileSync(join(projectDir, 'index.html'), DECK, 'utf8');
  writeFileSync(join(projectDir, 'project.json'), JSON.stringify({ kind: 'talk', themeVersion: '0.9.0-beta.2', title: 'Orbital Talk' }) + '\n', 'utf8');
  writeFileSync(join(themeDir, 'beeson.css'), 'body { color: #fff; }\n', 'utf8');
  writeFileSync(join(themeDir, 'beeson.js'), 'window.Beeson = {};\n', 'utf8');
  writeFileSync(join(brandDir, 'mark.svg'), '<svg></svg>\n', 'utf8');
  return { base, projectDir, themeDir, brandDir };
}

test('content-only project serves overlaid theme and brand and bundles them in single and zip exports', async (t) => {
  const { base, projectDir, themeDir, brandDir } = makeFixture();
  const meta = readProjectMeta(projectDir);
  assert.deepEqual(meta, { kind: 'talk', themeVersion: '0.9.0-beta.2', title: 'Orbital Talk' });

  const project = openProject({
    root: projectDir,
    name: 'orbital-talk',
    managed: true,
    overlays: { theme: themeDir, brand: brandDir },
  });
  t.after(async () => {
    await project.close();
    rmSync(base, { recursive: true, force: true });
  });

  const owner = { userId: 'gh-owner-1', name: 'Claudio', role: 'owner' };

  const cssRes = await project.handle(req('GET', '/p/1/theme/beeson.css'), 'theme/beeson.css', owner);
  assert.equal(cssRes.status, 200);
  assert.equal(readFileSync(cssRes.body.file, 'utf8'), 'body { color: #fff; }\n');

  const brandRes = await project.handle(req('GET', '/p/1/brand/mark.svg'), 'brand/mark.svg', owner);
  assert.equal(brandRes.status, 200);

  const escapeRes = await project.handle(req('GET', '/p/1/theme/../project.json'), 'theme/../project.json', owner);
  assert.equal(escapeRes.status, 404);

  const helloRes = await project.handle(req('POST', '/p/1/.session/hello', { body: { name: '' } }), '.session/hello', owner);
  assert.equal(helloRes.status, 200);
  const hello = JSON.parse(helloRes.body);
  assert.equal(hello.name, 'Claudio');
  assert.equal(hello.role, 'owner');
  assert.equal(hello.managed, true);

  const singleRes = await project.handle(req('POST', '/p/1/.session/single', { query: `token=${encodeURIComponent(hello.token)}` }), '.session/single', owner);
  assert.equal(singleRes.status, 200);
  const singleMeta = JSON.parse(singleRes.body);
  assert.deepEqual(singleMeta.missing, []);
  const singleChunk = await project.handle(req('GET', `/p/1/.session/single/${singleMeta.id}`, { query: `token=${encodeURIComponent(hello.token)}&at=0` }), `.session/single/${singleMeta.id}`, owner);
  assert.equal(singleChunk.status, 200);
  const singleHtml = singleChunk.body.toString('utf8');
  assert.match(singleHtml, /data:text\/css;base64,/);
  assert.match(singleHtml, /data:text\/javascript;base64,/);

  const zipRes = await project.handle(req('POST', '/p/1/.session/zip', { query: `token=${encodeURIComponent(hello.token)}` }), '.session/zip', owner);
  assert.equal(zipRes.status, 200);
  const zipMeta = JSON.parse(zipRes.body);
  const zipChunk = await project.handle(req('GET', `/p/1/.session/zip/${zipMeta.id}`, { query: `token=${encodeURIComponent(hello.token)}&at=0` }), `.session/zip/${zipMeta.id}`, owner);
  assert.equal(zipChunk.status, 200);
  const zipText = zipChunk.body.toString('latin1');
  assert.ok(zipText.includes('orbital-talk/theme/beeson.css'));
  assert.ok(zipText.includes('orbital-talk/brand/mark.svg'));
  assert.ok(zipText.includes('orbital-talk/index.html'));
});

test('managed project enforces auth, show link, viewer commenting without editing, editor writes, and token binding', async (t) => {
  const { base, projectDir, themeDir, brandDir } = makeFixture();
  const project = openProject({
    root: projectDir,
    managed: true,
    overlays: { theme: themeDir, brand: brandDir },
    limits: { mediaMax: 1024 },
  });
  t.after(async () => {
    await project.close();
    rmSync(base, { recursive: true, force: true });
  });

  const unauth = await project.handle(req('GET', '/p/1/index.html'), 'index.html');
  assert.equal(unauth.status, 401);

  const showCaller = { userId: 'show-anon', name: 'Show', role: 'show' };
  const showOk = await project.handle(req('GET', '/p/1/index.html'), 'index.html', showCaller);
  assert.equal(showOk.status, 200);
  const showEdit = await project.handle(req('GET', '/p/1/index.html', { query: 'edit&session' }), 'index.html', showCaller);
  assert.equal(showEdit.status, 403);
  const showApi = await project.handle(req('POST', '/p/1/.session/hello', { body: { name: 'Anon' } }), '.session/hello', showCaller);
  assert.equal(showApi.status, 403);

  const viewer = { userId: 'gh-viewer-2', name: 'Jannik', role: 'viewer' };
  const editor = { userId: 'gh-editor-3', name: 'Ryne', role: 'editor' };

  const viewerPage = await project.handle(req('GET', '/p/1/index.html', { query: 'edit&session' }), 'index.html', viewer);
  assert.equal(viewerPage.status, 200);
  assert.equal(viewerPage.headers['x-slides-managed'], '1');
  assert.equal(viewerPage.headers['x-slides-role'], 'viewer');

  const vHello = JSON.parse((await project.handle(req('POST', '/p/1/.session/hello', { body: { name: 'Spoofed' } }), '.session/hello', viewer)).body);
  assert.equal(vHello.name, 'Jannik');
  assert.equal(vHello.role, 'viewer');
  assert.equal(vHello.host, false);

  const eHello = JSON.parse((await project.handle(req('POST', '/p/1/.session/hello', { body: { name: '' } }), '.session/hello', editor)).body);
  assert.equal(eHello.name, 'Ryne');
  assert.equal(eHello.role, 'editor');
  assert.equal(eHello.host, true);

  const vOp = await project.handle(
    req('POST', '/p/1/.session/op', { body: { token: vHello.token, client: vHello.client, seq: 1, base: vHello.v, patches: [{ start: 0, end: 0, text: 'x' }] } }),
    '.session/op',
    viewer,
  );
  assert.equal(vOp.status, 403);

  const vMedia = await project.handle(req('PUT', '/p/1/.session/media/a.png', { query: `token=${encodeURIComponent(vHello.token)}`, body: Buffer.from([1, 2, 3]) }), '.session/media/a.png', viewer);
  assert.equal(vMedia.status, 403);

  const vSource = await project.handle(req('PUT', '/p/1/.session/source/preamble.tex', { body: { token: vHello.token, base: '', text: '\\newcommand{\\x}{1}' } }), '.session/source/preamble.tex', viewer);
  assert.equal(vSource.status, 403);

  const vRename = await project.handle(req('POST', '/p/1/.session/name', { body: { token: vHello.token, name: 'Other' } }), '.session/name', viewer);
  assert.equal(vRename.status, 403);

  const slideStart = DECK.indexOf('<section>');
  const vComment = await project.handle(
    req('POST', '/p/1/.session/comments', { body: { token: vHello.token, anchor: null, slide: { start: slideStart, end: slideStart + 9 }, base: vHello.v, text: 'Looks clear' } }),
    '.session/comments',
    viewer,
  );
  assert.equal(vComment.status, 200);

  const replayOp = await project.handle(
    req('POST', '/p/1/.session/op', { body: { token: eHello.token, client: eHello.client, seq: 1, base: eHello.v, patches: [{ start: 0, end: 0, text: 'x' }] } }),
    '.session/op',
    viewer,
  );
  assert.equal(replayOp.status, 403);

  const crossTokenComment = await project.handle(
    req('POST', '/p/1/.session/comments', { body: { token: vHello.token, anchor: null, slide: { start: slideStart, end: slideStart + 9 }, base: eHello.v, text: 'Impersonation' } }),
    '.session/comments',
    editor,
  );
  assert.equal(crossTokenComment.status, 404);

  const targetAt = DECK.indexOf('Hello world');
  const eOp = await project.handle(
    req('POST', '/p/1/.session/op', { body: { token: eHello.token, client: eHello.client, seq: 1, base: eHello.v, patches: [{ start: targetAt, end: targetAt + 5, text: 'Orbit' }] } }),
    '.session/op',
    editor,
  );
  assert.equal(eOp.status, 200);
  assert.equal(JSON.parse(eOp.body).ok, true);
  assert.ok(project.authority.text.includes('Orbit world'));

  const tooBigMedia = await project.handle(
    req('PUT', '/p/1/.session/media/big.png', { query: `token=${encodeURIComponent(eHello.token)}`, body: Buffer.alloc(2048) }),
    '.session/media/big.png',
    editor,
  );
  assert.equal(tooBigMedia.status, 413);

  const okMedia = await project.handle(
    req('PUT', '/p/1/.session/media/small.png', { query: `token=${encodeURIComponent(eHello.token)}`, body: Buffer.from([1, 2, 3, 4]) }),
    '.session/media/small.png',
    editor,
  );
  assert.equal(okMedia.status, 200);
  assert.equal(JSON.parse(okMedia.body).path, 'media/small.png');

  const badPreamble = await project.handle(
    req('PUT', '/p/1/.session/source/preamble.tex', { body: { token: eHello.token, base: '', text: '\\input{../secret}' } }),
    '.session/source/preamble.tex',
    editor,
  );
  assert.equal(badPreamble.status, 403);
});

test('disconnectUser immediately ends active polls and revokes tokens', async (t) => {
  const { base, projectDir, themeDir, brandDir } = makeFixture();
  const project = openProject({
    root: projectDir,
    managed: true,
    overlays: { theme: themeDir, brand: brandDir },
  });
  t.after(async () => {
    await project.close();
    rmSync(base, { recursive: true, force: true });
  });

  const editor = { userId: 'gh-member-9', name: 'Member', role: 'editor' };
  const hello = JSON.parse((await project.handle(req('POST', '/p/1/.session/hello', { body: { name: '' } }), '.session/hello', editor)).body);
  assert.equal(project.activeClients(), 1);
  assert.ok(project.lastActiveAt() > 0);

  const pollPromise = project.handle(
    req('GET', '/p/1/.session/events', { query: `token=${encodeURIComponent(hello.token)}&since=${encodeURIComponent(hello.v)}&hold=5000` }),
    '.session/events',
    editor,
  );

  await project.disconnectUser(editor.userId, 'Ryne');
  const pollRes = await pollPromise;
  assert.equal(pollRes.status, 200);
  const events = JSON.parse(pollRes.body);
  assert.deepEqual(events.ended, { by: 'Ryne' });
  assert.equal(project.activeClients(), 0);

  const afterRevoke = await project.handle(
    req('POST', '/p/1/.session/presence', { body: { token: hello.token, state: { slide: 0 } } }),
    '.session/presence',
    editor,
  );
  assert.equal(afterRevoke.status, 404);
});
