import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { canConfine, compileFigure, findTools, sandboxProfile } from '../scripts/figures.mjs';
import { externalUrlsOf, openProject, readProjectMeta } from '../theme/edit.mjs';
import { coldRun, coldTail } from '../src/edit/cold.ts';
import { cleanStem } from '../src/edit/project.ts';
import { cssExternalUrls, singleOf } from '../src/edit/single.ts';
import { install as installEnd } from '../src/session/client/end.ts';
import { textOf } from '../src/session/client/dom.ts';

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
  assert.equal(JSON.parse(okMedia.body).path, 'figures/small.png');

  const badPreamble = await project.handle(
    req('PUT', '/p/1/.session/source/preamble.tex', { body: { token: eHello.token, base: '', text: '\\input{../secret}' } }),
    '.session/source/preamble.tex',
    editor,
  );
  assert.equal(badPreamble.status, 403);
});

test('the first page over a far link contains the trajectories of the project as they are on disk', async (t) => {
  const { base, projectDir, themeDir, brandDir } = makeFixture();
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(projectDir, 'data'));
  writeFileSync(join(projectDir, 'data', 'halo.js'), 'window.halo = "first";\n');
  writeFileSync(join(projectDir, 'index.html'), DECK.replace('<h2>First', '<div class="backdrop" data-trajectories="data/halo.js"></div><h2>First'));
  const project = openProject({ root: projectDir, managed: true, themeFingerprint: 'abcdef012345', overlays: { theme: themeDir, brand: brandDir } });
  t.after(() => project.close());
  const owner = { userId: 'u1', name: 'Owner', role: 'owner' };
  const page = async () => {
    const res = await project.handle(req('GET', '/index.html', { query: `edit&session&far&v=${project.shared.version}`, headers: { 'sec-fetch-mode': 'navigate', accept: 'text/html' } }), 'index.html', owner);
    assert.equal(res.status, 200);
    return /window\.halo = "(\w+)"/.exec(res.body.toString('utf8'))?.[1];
  };
  assert.equal(await page(), 'first');
  writeFileSync(join(projectDir, 'data', 'halo.js'), 'window.halo = "second";\n');
  assert.equal(await page(), 'second');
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
  assert.deepEqual(events.ended, { by: 'Ryne', removed: true });
  assert.equal(project.activeClients(), 0);

  const afterRevoke = await project.handle(
    req('POST', '/p/1/.session/presence', { body: { token: hello.token, state: { slide: 0 } } }),
    '.session/presence',
    editor,
  );
  assert.equal(afterRevoke.status, 404);
});

function endedClient({ host, acked }) {
  globalThis.document ??= { createElement: (tag) => ({ tag, className: '', textContent: '' }) };
  const on = {};
  const shown = [];
  installEnd({
    left: false,
    host,
    reloading: false,
    on: (event, fn) => ((on[event] = fn), () => {}),
    acked: () => acked,
    snapshot: () => ({ base: 'a', mine: 'b' }),
    port: { text: () => 'b' },
    shell: {
      changedSlides: () => [],
      onSlides: () => '',
      download: () => {},
      dialog: (options) => {
        const d = { title: options.title, text: '', heading: { replaceChildren: (...p) => (d.title = textOf(p)) }, el: { remove() {} }, open: async () => 'close' };
        d.text = { replaceChildren: (...p) => (d.said = textOf(p)) };
        shown.push(d);
        return d;
      },
    },
  });
  return (ended) => (on.ended(ended), shown.map((d) => ({ title: d.title, text: d.said })));
}

test('a person whose access is removed is told so, and not that the session ended', () => {
  assert.deepEqual(endedClient({ host: true, acked: true })({ by: 'Ryne', removed: true }), [
    { title: 'Ryne removed your access to this deck', text: 'Your changes up to now are kept in it.' },
  ]);
  assert.deepEqual(endedClient({ host: false, acked: false })({ by: null, removed: true }), [
    { title: 'Your access to this deck was removed', text: 'Your changes up to now are kept in it. Your last changes did not reach it.' },
  ]);
  assert.equal(endedClient({ host: true, acked: true })({ by: null })[0].title, 'The session has ended');
});

test('a managed client stays in its session after the end, so nothing asks to save a deck kept on the server', async (t) => {
  const had = { location: globalThis.location, window: globalThis.window };
  globalThis.location ??= { href: 'http://127.0.0.1/p/1/index.html?edit&session' };
  globalThis.window ??= { addEventListener() {}, removeEventListener() {} };
  t.after(() => Object.assign(globalThis, had));
  const { Client } = await import('../src/session/client/client.ts');
  const run = (managed, ended) => {
    const calls = [];
    const port = { onChange() {}, onSave() {}, onShow() {}, onReload() {}, setStatus: (s) => calls.push(`status ${s}`), end: () => calls.push('end') };
    const client = new Client({ app: {}, port });
    client.managed = managed;
    client.end(ended);
    return calls;
  };
  assert.deepEqual(run(true, { by: 'Ryne', removed: true }), ['status Your access to this deck was removed']);
  assert.deepEqual(run(true, { by: null }), ['status The session has ended']);
  assert.deepEqual(run(false, { by: null }), ['status null', 'end']);
});

const OVERLAY_JS = 'window.Beeson = {};\n';
const OVERLAY_CSS = 'body { color: #fff; }\n';

async function hello(project, caller) {
  const res = await project.handle(req('POST', '/p/1/.session/hello', { body: { name: '' } }), '.session/hello', caller);
  assert.equal(res.status, 200);
  return JSON.parse(res.body);
}

async function download(project, kind, token, caller) {
  const made = await project.handle(req('POST', `/p/1/.session/${kind}`, { query: `token=${encodeURIComponent(token)}` }), `.session/${kind}`, caller);
  assert.equal(made.status, 200, made.body);
  const meta = JSON.parse(made.body);
  const pieces = [];
  for (let at = 0; at < meta.size; ) {
    const piece = await project.handle(req('GET', `/p/1/.session/${kind}/${meta.id}`, { query: `token=${encodeURIComponent(token)}&at=${at}` }), `.session/${kind}/${meta.id}`, caller);
    assert.equal(piece.status, 200);
    pieces.push(piece.body);
    at += piece.body.length;
  }
  return { meta, bytes: Buffer.concat(pieces) };
}

function unzip(bytes) {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  const files = new Map();
  for (let i = 0; i < count; i++) {
    const method = bytes.readUInt16LE(at + 10);
    const packed = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extra = bytes.readUInt16LE(at + 30);
    const comment = bytes.readUInt16LE(at + 32);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const dataAt = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const data = bytes.subarray(dataAt, dataAt + packed);
    files.set(name, method === 8 ? inflateRawSync(data) : Buffer.from(data));
    at += 46 + nameLength + extra + comment;
  }
  return files;
}

const dataOf = (html, pattern) => {
  const m = pattern.exec(html);
  assert.ok(m, `${pattern} is in the single web page`);
  return Buffer.from(m[1], 'base64').toString('utf8');
};

test('pinned overlays win over stale theme files of the project in live serving, the single web page, and the zip, which leaves out project.json', async (t) => {
  const { base, projectDir, themeDir, brandDir } = makeFixture();
  mkdirSync(join(projectDir, 'theme'));
  writeFileSync(join(projectDir, 'theme', 'beeson.js'), 'window.Beeson = "stale";\n');
  writeFileSync(join(projectDir, 'theme', 'beeson.css'), 'body { color: red; }\n');
  writeFileSync(join(projectDir, 'theme', 'old.js'), 'window.old = 1;\n');
  const project = openProject({ root: projectDir, name: 'orbital-talk', managed: true, overlays: { theme: themeDir, brand: brandDir } });
  t.after(async () => {
    await project.close();
    rmSync(base, { recursive: true, force: true });
  });
  const owner = { userId: 'gh-owner-1', name: 'Claudio', role: 'owner' };

  const js = await project.handle(req('GET', '/p/1/theme/beeson.js'), 'theme/beeson.js', owner);
  assert.equal(readFileSync(js.body.file, 'utf8'), OVERLAY_JS);
  const css = await project.handle(req('GET', '/p/1/theme/beeson.css'), 'theme/beeson.css', owner);
  assert.equal(readFileSync(css.body.file, 'utf8'), OVERLAY_CSS);
  assert.equal((await project.handle(req('GET', '/p/1/theme/old.js'), 'theme/old.js', owner)).status, 404);

  const { token } = await hello(project, owner);
  const single = await download(project, 'single', token, owner);
  assert.deepEqual(single.meta.missing, []);
  assert.deepEqual(single.meta.external, []);
  const page = single.bytes.toString('utf8');
  assert.equal(dataOf(page, /<script src="data:text\/javascript;base64,([^"]+)"/), OVERLAY_JS);
  assert.equal(dataOf(page, /<link rel="stylesheet" href="data:text\/css;base64,([^"]+)"/), OVERLAY_CSS);

  const zip = unzip((await download(project, 'zip', token, owner)).bytes);
  assert.equal(zip.get('orbital-talk/theme/beeson.js')?.toString('utf8'), OVERLAY_JS);
  assert.equal(zip.get('orbital-talk/theme/beeson.css')?.toString('utf8'), OVERLAY_CSS);
  assert.equal(zip.get('orbital-talk/brand/mark.svg')?.toString('utf8'), '<svg></svg>\n');
  assert.ok(!zip.has('orbital-talk/theme/old.js'));
  assert.ok(!zip.has('orbital-talk/project.json'));
  assert.ok(zip.has('orbital-talk/index.html'));
});

test('live serving, the single web page, and the zip take mount names and their case and accent variants by exact spelling', async (t) => {
  const { base, projectDir, themeDir, brandDir } = makeFixture();
  const accented = 'Th\u00e8me';
  mkdirSync(join(projectDir, accented));
  writeFileSync(join(projectDir, accented, 'note.txt'), 'project file\n');
  writeFileSync(join(projectDir, 'index.html'), DECK.replace('</head>', '<link rel="stylesheet" href="Theme/beeson.css">\n</head>'));
  const project = openProject({ root: projectDir, name: 'orbital-talk', managed: true, overlays: { theme: themeDir, brand: brandDir } });
  t.after(async () => {
    await project.close();
    rmSync(base, { recursive: true, force: true });
  });
  const owner = { userId: 'gh-owner-1', name: 'Claudio', role: 'owner' };
  assert.equal((await project.handle(req('GET', '/p/1/Theme/beeson.css'), 'Theme/beeson.css', owner)).status, 404);
  const note = await project.handle(req('GET', `/p/1/${encodeURIComponent(accented)}/note.txt`), `${encodeURIComponent(accented)}/note.txt`, owner);
  assert.equal(note.status, 200);
  assert.equal(readFileSync(note.body.file, 'utf8'), 'project file\n');
  const { token } = await hello(project, owner);
  assert.deepEqual((await download(project, 'single', token, owner)).meta.missing, ['link Theme/beeson.css']);
  const zip = unzip((await download(project, 'zip', token, owner)).bytes);
  assert.equal(zip.get(`orbital-talk/${accented}/note.txt`)?.toString('utf8'), 'project file\n');
  assert.ok(zip.has('orbital-talk/theme/beeson.css'));
  assert.ok(![...zip.keys()].some((name) => name.startsWith('orbital-talk/Theme/')));
});

test('a show link reads the deck and its published files only', async (t) => {
  const { base, projectDir, themeDir, brandDir } = makeFixture();
  writeFileSync(join(projectDir, 'preamble.tex'), '\\newcommand{\\unpublished}{1}\n');
  writeFileSync(join(projectDir, 'references.bib'), '@misc{a, title={b}}\n');
  const files = {
    'tikz/fig.tex': '\\draw (0,0) -- (1,1);\n',
    'tikz/fig.js': '(window.beesonFigures ??= {})["fig"] = {\n};\n',
    'figures/a.png': 'png',
    'figures/logos/b.svg': '<svg/>',
    'videos/clip.mp4': 'mp4',
    'src/backdrops/arcs.js': 'Beeson.trajectories([]);',
    'src/demos/map.js': 'demo',
    'src/tycho/scene.html': 'scene',
    'src/vendor/font.woff2': 'font',
    'src/figures/halo.py': 'print(1)',
    'data/decay.csv': 't,x',
    'media/old.png': 'png',
    'demo/clip.mp4': 'mp4',
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(projectDir, path, '..'), { recursive: true });
    writeFileSync(join(projectDir, path), text);
  }
  writeFileSync(join(projectDir, 'notes.md'), 'draft\n');
  const project = openProject({ root: projectDir, managed: true, overlays: { theme: themeDir, brand: brandDir } });
  t.after(async () => {
    await project.close();
    rmSync(base, { recursive: true, force: true });
  });
  const show = { userId: 'show-anon', name: 'Show', role: 'show' };
  const status = async (path, caller = show) => (await project.handle(req('GET', `/p/1/${path}`), path, caller)).status;
  const shown = ['index.html', 'theme/beeson.css', 'brand/mark.svg', 'tikz/fig.js', 'figures/a.png', 'figures/logos/b.svg', 'videos/clip.mp4', 'src/backdrops/arcs.js', 'src/demos/map.js', 'src/tycho/scene.html', 'src/vendor/font.woff2'];
  for (const path of shown) assert.equal(await status(path), 200, path);
  const hidden = ['project.json', 'preamble.tex', 'references.bib', 'tikz/fig.tex', 'notes.md', 'src/figures/halo.py', 'data/decay.csv', 'media/old.png', 'demo/clip.mp4'];
  for (const path of hidden) assert.equal(await status(path), 404, path);
  const owner = { userId: 'gh-owner-1', name: 'Claudio', role: 'owner' };
  assert.equal(await status('preamble.tex', owner), 200);
});

test('a show link reads the scripts and styles outside the published folders that its deck loads, and no other file there', async (t) => {
  const { base, projectDir, themeDir, brandDir } = makeFixture();
  const loaded = { 'media/talk.css': 'media/talk.css?v=2', 'talk.js': './talk.js', 'media/my scene.js': 'media/my%20scene.js', 'a&b.css': 'a&amp;b.css' };
  const tags = Object.entries(loaded).map(([path, url]) => (path.endsWith('.css') ? `<link href="${url}" rel="preload stylesheet">` : `<script defer src="${url}"></script>`));
  const refused = ['media/other.js', 'old.js', 'notes.js', 'icon.css', 'keys.json', 'preamble.tex'];
  tags.push('<!-- <script src="old.js"></script> -->', '<aside class="notes"><script src="notes.js"></script></aside>', '<link rel="icon" href="icon.css">', '<script src="keys.json"></script>', '<script src="preamble.tex"></script>');
  tags.push('<script src="../outside.js"></script>', '<script src="https://example.org/media/other.js"></script>');
  writeFileSync(join(projectDir, 'index.html'), `<!doctype html>\n<html><head></head><body>${tags.join('\n')}</body></html>\n`);
  mkdirSync(join(projectDir, 'media'), { recursive: true });
  for (const path of [...Object.keys(loaded), ...refused]) writeFileSync(join(projectDir, path), path);
  writeFileSync(join(projectDir, '..', 'outside.js'), 'outside');
  const project = openProject({ root: projectDir, managed: true, overlays: { theme: themeDir, brand: brandDir } });
  t.after(async () => {
    await project.close();
    rmSync(base, { recursive: true, force: true });
  });
  const show = { userId: 'show-anon', name: 'Show', role: 'show' };
  const status = async (path) => (await project.handle(req('GET', `/p/1/${path}`), path, show)).status;
  for (const path of Object.keys(loaded)) assert.equal(await status(path.split('/').map(encodeURIComponent).join('/')), 200, path);
  for (const path of [...refused, '../outside.js', '%2e%2e/outside.js']) assert.equal(await status(path), 404, path);
});

test('a show link reads the deck and its live text without the speaker notes, and a member reads every byte', async (t) => {
  const { base, projectDir, themeDir, brandDir } = makeFixture();
  const notes = ['<aside class="notes">Answer to Q2 <aside>inner</aside> end</aside>', '<ASIDE data-x class="fragment notes">Second</ASIDE>'];
  const deck = `﻿<!doctype html>\r\n<html><body><div class="reveal"><div class="slides">\r\n<section><h2>One</h2>${notes[0]}</section>\r\n<section><h2>Two</h2>${notes[1]}<aside class="note">kept</aside><script>"<aside class=notes>"</script></section>\r\n</div></div></body></html>\r\n`;
  writeFileSync(join(projectDir, 'index.html'), deck);
  const project = openProject({ root: projectDir, managed: true, overlays: { theme: themeDir, brand: brandDir } });
  t.after(async () => {
    await project.close();
    rmSync(base, { recursive: true, force: true });
  });
  const show = { userId: 'show-anon', name: 'Show', role: 'show' };
  const owner = { userId: 'gh-owner-1', name: 'Claudio', role: 'owner' };
  const get = (path, caller, query = '') => project.handle(req('GET', `/p/1/${path}`, { query }), path, caller);
  const stripped = deck.replace(notes[0], '').replace(notes[1], '');
  const page = await get('index.html', show);
  assert.equal(page.body.toString('utf8'), stripped);
  assert.equal((await get('index.html', owner)).body.toString('utf8'), deck);
  const live = async (caller, query) => JSON.parse((await get('.session/live', caller, query)).body.toString('utf8'));
  const text = deck.slice(1);
  assert.equal((await live(show, '')).text, stripped.slice(1));
  assert.equal((await live(show, `since=${encodeURIComponent(page.headers['x-session-version'])}&base`)).base, stripped.slice(1));
  assert.equal((await live(owner, '')).text, text);
});

test('a show link reads no part of a hidden slide on any route, and a member reads every byte', async (t) => {
  const { base, projectDir, themeDir, brandDir } = makeFixture();
  const hide = (html) => html.replace('<section', '<section data-visibility="hidden"');
  const secret = '<section id="secret-id" class="closing secret-class" data-run="secret run" data-background-image="figures/secret.png">\r\n<h2>Secret</h2><script src="figures/secret.js"></script><section>secret inner</section><!-- secret --><aside class="notes">secret notes</aside></section>';
  const nested = '<section data-name="secret"><p>secret step</p></section>';
  const deckOf = (top, inner) => `\ufeff<!doctype html>\r\n<html><head></head><body><div class="reveal"><div class="slides">\r\n<section><h2>One</h2></section>\r\n${top}\r\n<section>${inner}<section><p>Shown step</p></section></section>\r\n<SECTION class=x DATA-VISIBILITY='&#104;idden'>secret upper</SECTION>\r\n<section data-visibility="uncounted"><h2>Last</h2><script>"<section data-visibility=hidden>"</script></section>\r\n</div></div></body></html>\r\n`;
  const deck = deckOf(hide(secret), hide(nested));
  const empty = '<section data-visibility="hidden"></section>';
  const stripped = deckOf('<section class="closing" data-visibility="hidden"></section>', empty).replace(/<SECTION.*<\/SECTION>/, empty);
  writeFileSync(join(projectDir, 'index.html'), deck);
  const project = openProject({ root: projectDir, managed: true, overlays: { theme: themeDir, brand: brandDir }, liveShow: join(themeDir, 'beeson.js'), themeFingerprint: 'a1b2c3d4e5f6' });
  t.after(async () => {
    await project.close();
    rmSync(base, { recursive: true, force: true });
  });
  const show = { userId: 'show-anon', name: 'Show', role: 'show' };
  const owner = { userId: 'gh-owner-1', name: 'Claudio', role: 'owner' };
  const navigate = { 'sec-fetch-mode': 'navigate' };
  const get = async (path, caller, query = '', headers = {}) => {
    const answer = await project.handle(req('GET', `/p/1/${path}`, { query, headers }), path, caller);
    return { status: answer.status, version: answer.headers['x-session-version'], text: Buffer.isBuffer(answer.body) ? answer.body.toString('utf8') : String(answer.body ?? '') };
  };
  const withoutTag = (text) => text.replace(/<script defer src="\.session\/live-show\.js"[^>]*><\/script>\n/, '');
  const page = await get('index.html', show);
  assert.equal(withoutTag(page.text), stripped);
  assert.equal((await get('index.html', show, 'print-pdf')).text, stripped);
  for (const query of ['', 'print-pdf', 'from-editor', 'far', 'receiver']) {
    for (const headers of [{}, navigate]) {
      const { status, text } = await get('index.html', show, query, headers);
      assert.equal(status, 200, query);
      assert.match(text, /Shown step/, query);
      assert.doesNotMatch(text, /secret/i, `${query} ${JSON.stringify(headers)}`);
    }
  }
  const since = `since=${encodeURIComponent(page.version)}`;
  assert.equal(JSON.parse((await get('.session/live', show)).text).text, stripped.slice(1));
  assert.equal(JSON.parse((await get('.session/live', show, `${since}&base`)).text).base, stripped.slice(1));
  for (const query of ['edit', 'session', 'edit&session', `version=${encodeURIComponent(page.version)}`, 'aside=1']) assert.equal((await get('index.html', show, query, navigate)).status, 403, query);
  for (const route of ['hello', 'events', 'history', 'aside', 'comments', 'zip', 'single', 'files', 'source/index.html', 'figures/source', 'media/x.png', 'share']) assert.equal((await get(`.session/${route}`, show)).status, 403, route);

  const shown = deckOf(secret, nested);
  const at = deck.slice(1).indexOf(' data-visibility="hidden"');
  const first = [{ start: at, end: at + ' data-visibility="hidden"'.length, text: '' }];
  project.authority.enter(first, 'test');
  const second = project.authority.text.indexOf(' data-visibility="hidden"');
  project.authority.enter([{ start: second, end: second + ' data-visibility="hidden"'.length, text: '' }], 'test');
  const back = JSON.parse((await get('.session/live', show, `${since}&base`)).text);
  assert.equal(back.text, shown.slice(1).replace('<aside class="notes">secret notes</aside>', '').replace(/<SECTION.*<\/SECTION>/, empty));
  assert.equal(back.base, undefined);

  assert.equal(withoutTag((await get('index.html', owner)).text), shown);
  assert.equal(JSON.parse((await get('.session/live', owner, `${since}&base`)).text).base, deck.slice(1));
});

test('a viewer comments up to the configured number of threads and writes no figure, source, or version, and an editor cannot submit with the token of another editor', async (t) => {
  const { base, projectDir, themeDir, brandDir } = makeFixture();
  const project = openProject({ root: projectDir, managed: true, overlays: { theme: themeDir, brand: brandDir }, comments: { maxThreads: 1 } });
  t.after(async () => {
    await project.close();
    rmSync(base, { recursive: true, force: true });
  });
  const viewer = { userId: 'gh-viewer-2', name: 'Jannik', role: 'viewer' };
  const first = { userId: 'gh-editor-3', name: 'Ryne', role: 'editor' };
  const second = { userId: 'gh-editor-4', name: 'Bea', role: 'editor' };
  const v = await hello(project, viewer);
  const a = await hello(project, first);
  const b = await hello(project, second);
  const post = (route, body, caller) => project.handle(req('POST', `/p/1/.session/${route}`, { body }), `.session/${route}`, caller);

  assert.equal((await post('figures/source', { token: v.token, name: 'fig', base: null, source: 'x' }, viewer)).status, 403);
  assert.equal((await post('figures/data', { token: v.token, stem: 'd', text: '1,2' }, viewer)).status, 403);
  assert.equal((await post('figures/preview', { token: v.token, name: 'fig', source: 'x', box: { width: null, height: null } }, viewer)).status, 403);
  assert.equal((await project.handle(req('PUT', '/p/1/.session/source/references.bib', { body: { token: v.token, base: '', text: '@misc{x}' } }), '.session/source/references.bib', viewer)).status, 403);
  assert.equal((await post('history/0/restore', { token: v.token }, viewer)).status, 403);
  assert.equal((await post('aside', { token: v.token, text: 'x' }, viewer)).status, 403);

  const slideStart = DECK.indexOf('<section>');
  const comment = (text) => post('comments', { token: v.token, anchor: null, slide: { start: slideStart, end: slideStart + 9 }, base: v.v, text }, viewer);
  assert.equal((await comment('One')).status, 200);
  assert.equal((await comment('Two')).status, 409);
  const listed = await project.handle(req('GET', '/p/1/.session/comments', { query: `token=${encodeURIComponent(v.token)}` }), '.session/comments', viewer);
  assert.deepEqual(JSON.parse(listed.body).comments.map((x) => x.text), ['One']);

  const at = DECK.indexOf('Hello world');
  const stolen = await post('op', { token: a.token, client: a.client, seq: 1, base: a.v, patches: [{ start: at, end: at + 5, text: 'Stole' }] }, second);
  assert.equal(stolen.status, 200);
  assert.equal(JSON.parse(stolen.body).ok, false);
  assert.ok(!project.authority.text.includes('Stole'));
  const own = await post('op', { token: b.token, client: b.client, seq: 1, base: b.v, patches: [{ start: at, end: at + 5, text: 'Owned' }] }, second);
  assert.equal(JSON.parse(own.body).ok, true);
});

test('a saved edit keeps every byte of index.html outside the edited text, with its byte order mark and line ends', async (t) => {
  const { base, projectDir, themeDir, brandDir } = makeFixture();
  const original = `﻿${DECK.replace(/\n/g, '\r\n').replace('<p>Hello world</p>', '<p  class=x>Hello\tworld</p>')}`;
  writeFileSync(join(projectDir, 'index.html'), original);
  const project = openProject({ root: projectDir, managed: true, overlays: { theme: themeDir, brand: brandDir } });
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const editor = { userId: 'gh-editor-3', name: 'Ryne', role: 'editor' };
  const e = await hello(project, editor);
  const at = project.authority.text.indexOf('Hello');
  const op = await project.handle(req('POST', '/p/1/.session/op', { body: { token: e.token, client: e.client, seq: 1, base: e.v, patches: [{ start: at, end: at + 5, text: 'Orbit' }] } }), '.session/op', editor);
  assert.equal(JSON.parse(op.body).ok, true);
  await project.close();
  assert.ok(readFileSync(join(projectDir, 'index.html')).equals(Buffer.from(original.replace('Hello\tworld', 'Orbit\tworld'), 'utf8')));
});

test('an uploaded picture is never answered with a file of other bytes, also when this file has the same size and time', async (t) => {
  const { base, projectDir, themeDir, brandDir } = makeFixture();
  const project = openProject({ root: projectDir, managed: true, overlays: { theme: themeDir, brand: brandDir } });
  t.after(async () => {
    await project.close();
    rmSync(base, { recursive: true, force: true });
  });
  const editor = { userId: 'gh-editor-3', name: 'Ryne', role: 'editor' };
  const { token } = await hello(project, editor);
  const picture = Buffer.from([1, 2, 3, 4]);
  const upload = async () => {
    const headers = { 'x-content-sha256': createHash('sha256').update(picture).digest('hex') };
    const answer = await project.handle(req('PUT', '/p/1/.session/media/shot.png', { query: `token=${encodeURIComponent(token)}`, body: picture, headers }), '.session/media/shot.png', editor);
    return JSON.parse(answer.body).path;
  };
  const time = new Date(1_700_000_000_000);
  const first = await upload();
  utimesSync(join(projectDir, first), time, time);
  assert.equal(await upload(), first);
  writeFileSync(join(projectDir, first), Buffer.from([5, 6, 7, 8]));
  utimesSync(join(projectDir, first), time, time);
  assert.deepEqual(readFileSync(join(projectDir, await upload())), picture);
});

test('a managed project reads no source through a link out of its folder and refuses a linked deck', async (t) => {
  const { base, projectDir, themeDir, brandDir } = makeFixture();
  writeFileSync(join(base, 'secret.tex'), '\\newcommand{\\leaked}{TOPSECRET}\n');
  symlinkSync(join(base, 'secret.tex'), join(projectDir, 'preamble.tex'));
  mkdirSync(join(projectDir, 'tikz'));
  symlinkSync(join(base, 'secret.tex'), join(projectDir, 'tikz', 'fig.tex'));
  const project = openProject({ root: projectDir, name: 'orbital-talk', managed: true, overlays: { theme: themeDir, brand: brandDir } });
  t.after(async () => {
    await project.close();
    rmSync(base, { recursive: true, force: true });
  });
  const editor = { userId: 'gh-editor-3', name: 'Ryne', role: 'editor' };
  const e = await hello(project, editor);
  const write = await project.handle(req('POST', '/p/1/.session/figures/source', { body: { token: e.token, name: 'fig', base: '', source: 'x' } }), '.session/figures/source', editor);
  assert.equal(write.status, 403);
  assert.ok(!write.body.includes('TOPSECRET'));
  const zip = (await download(project, 'zip', e.token, editor)).bytes;
  assert.ok(!zip.includes('TOPSECRET'));
  assert.ok(!inflateAll(zip).includes('TOPSECRET'));
  assert.equal(readFileSync(join(base, 'secret.tex'), 'utf8'), '\\newcommand{\\leaked}{TOPSECRET}\n');

  const linked = join(base, 'linked');
  mkdirSync(linked);
  symlinkSync(join(projectDir, 'index.html'), join(linked, 'index.html'));
  assert.throws(() => openProject({ root: linked, managed: true }), /link/);
});

function inflateAll(bytes) {
  return [...unzip(bytes).values()].map((b) => b.toString('utf8')).join('\n');
}

test('a TikZ figure of a project is compiled in a staged folder, with an environment of TeX alone and no secret of the server', { skip: !canConfine() }, async (t) => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'slides-tikz-env-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(base, 'talk', 'data'), { recursive: true });
  mkdirSync(join(base, 'talk', 'figures'), { recursive: true });
  mkdirSync(join(base, 'bin'));
  writeFileSync(join(base, 'talk', 'data', 'data.csv'), 'x,y\n1,2\n');
  writeFileSync(join(base, 'talk', 'figures', 'logo.png'), 'png\n');
  writeFileSync(join(base, 'outside.csv'), 'secret\n');
  symlinkSync(join(base, 'outside.csv'), join(base, 'talk', 'data', 'linked.csv'));
  const latex = join(base, 'bin', 'latex');
  writeFileSync(latex, '#!/bin/sh\n{ env; echo "PWD=$(pwd -P)"; ls data figures; cat ../outside.csv 2>&1; } | sed "s/^/beeson-figure-source.tex:1: /" > beeson-figure.log\nexit 1\n');
  chmodSync(latex, 0o755);
  process.env.TYCHO_TALK_INTERNAL_SECRET = 'server-only-value';
  process.env.CONVEX_DEPLOY_KEY = 'convex-only-value';
  t.after(() => {
    delete process.env.TYCHO_TALK_INTERNAL_SECRET;
    delete process.env.CONVEX_DEPLOY_KEY;
  });
  const out = await compileFigure({ dir: join(base, 'talk'), name: 'fig', source: '\\draw (0,0) -- (1,1);', tools: { latex, dvisvgm: latex }, isolated: true });
  const lines = out.errors.map((e) => e.message);
  const text = lines.join('\n');
  assert.ok(!text.includes('server-only-value') && !text.includes('convex-only-value'), text);
  assert.ok(!/^(TYCHO_TALK_|SLIDES_|CONVEX_|GITHUB_)/m.test(text), text);
  for (const line of ['openin_any=p', 'openout_any=p', 'shell_escape=f']) assert.ok(lines.includes(line), line);
  const pwd = lines.find((line) => line.startsWith('PWD='));
  assert.ok(pwd && !pwd.includes(join(base, 'talk')), pwd);
  assert.ok(lines.includes('data.csv'));
  assert.ok(!lines.includes('linked.csv'));
  assert.ok(!lines.includes('logo.png'));
  assert.ok(!lines.includes('secret'));
});

const tools = findTools();
test('TeX of a project figure reads the files of its folder and no file outside it', { skip: !(canConfine() && tools.latex && tools.dvisvgm) }, async (t) => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'slides-tikz-confined-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(base, 'talk', 'tikz'), { recursive: true });
  writeFileSync(join(base, 'talk', 'tikz', 'part.tex'), '\\draw (0,0) -- (1,1);\n');
  writeFileSync(join(base, 'secret.tex'), 'TOPSECRETWORD\n');
  const good = await compileFigure({ dir: join(base, 'talk'), name: 'fig', source: '\\begin{tikzpicture}\\input{tikz/part}\\end{tikzpicture}\n', tools, isolated: true });
  assert.ok(good.figure, JSON.stringify(good.errors));
  assert.deepEqual(good.figure.inputs, ['tikz/part.tex']);
  const bad = await compileFigure({ dir: join(base, 'talk'), name: 'fig', source: `\\begin{tikzpicture}\\node {\\input{${join(base, 'secret.tex')}}};\\end{tikzpicture}\n`, tools, isolated: true });
  assert.ok(bad.errors?.length);
  assert.ok(!JSON.stringify(bad).includes('TOPSECRETWORD'));
});

test('a show link reads the videos folder and no unpublished file through a link in a published folder', async (t) => {
  const { base, projectDir, themeDir, brandDir } = makeFixture();
  mkdirSync(join(projectDir, 'videos'));
  mkdirSync(join(projectDir, 'figures'));
  writeFileSync(join(projectDir, 'videos', 'clip.mp4'), Buffer.from([0, 0, 0, 24]));
  writeFileSync(join(projectDir, 'preamble.tex'), '\\newcommand{\\unpublished}{TOPSECRET}\n');
  symlinkSync('../preamble.tex', join(projectDir, 'figures', 'leak.png'));
  const project = openProject({ root: projectDir, managed: true, overlays: { theme: themeDir, brand: brandDir } });
  t.after(async () => {
    await project.close();
    rmSync(base, { recursive: true, force: true });
  });
  const show = { userId: 'show-anon', name: 'Show', role: 'show' };
  const owner = { userId: 'gh-owner-1', name: 'Claudio', role: 'owner' };
  const status = async (path, caller = show) => (await project.handle(req('GET', `/p/1/${path}`), path, caller)).status;
  assert.equal(await status('videos/clip.mp4'), 200);
  assert.equal(await status('figures/leak.png'), 404);
  assert.equal(await status('figures/leak.png', owner), 200);
});

test('a managed project writes no linked source and reads no linked metadata or session state', async (t) => {
  const { base, projectDir, themeDir, brandDir } = makeFixture();
  mkdirSync(join(projectDir, '.git'));
  writeFileSync(join(projectDir, '.git', 'config'), '[core]\n');
  symlinkSync(join(projectDir, '.git', 'config'), join(projectDir, 'preamble.tex'));
  const outsidePeople = join(base, 'people.json');
  const record = [{ person: 'p'.repeat(22), name: 'Intruder', color: 0, first: 1, last: 1 }];
  writeFileSync(outsidePeople, JSON.stringify(record));
  mkdirSync(join(projectDir, '.session'));
  symlinkSync(outsidePeople, join(projectDir, '.session', 'people.json'));
  writeFileSync(join(base, 'meta.json'), JSON.stringify({ kind: 'talk', themeVersion: '0.9.0' }));
  const linkedMeta = join(base, 'linked-meta');
  mkdirSync(linkedMeta);
  symlinkSync(join(base, 'meta.json'), join(linkedMeta, 'project.json'));
  assert.equal(readProjectMeta(linkedMeta), null);
  const project = openProject({ root: projectDir, managed: true, overlays: { theme: themeDir, brand: brandDir } });
  t.after(async () => {
    await project.close();
    rmSync(base, { recursive: true, force: true });
  });
  const editor = { userId: 'gh-editor-3', name: 'Ryne', role: 'editor' };
  const e = await hello(project, editor);
  assert.ok(!JSON.stringify(e.known).includes('Intruder'));
  const put = await project.handle(req('PUT', '/p/1/.session/source/preamble.tex', { body: { token: e.token, base: '[core]\n', text: 'x' } }), '.session/source/preamble.tex', editor);
  assert.equal(put.status, 403);
  assert.equal(readFileSync(join(projectDir, '.git', 'config'), 'utf8'), '[core]\n');
  await project.close();
  assert.equal(readFileSync(outsidePeople, 'utf8'), JSON.stringify(record));
});

test('both exports refuse a deck that needs the network, and list the addresses of srcset, nested @import, data-src, trajectories, Reveal backgrounds, SVG links, preloads, legacy backgrounds, and the base', async (t) => {
  const { base, projectDir, themeDir, brandDir } = makeFixture();
  mkdirSync(join(projectDir, 'styles'));
  writeFileSync(join(projectDir, 'styles', 'nested.css'), '@import url(https://nested.example.com/f.css);\n');
  writeFileSync(join(projectDir, 'local.css'), '@import "https://fonts.example.com/a.css";\n@import "styles/nested.css";\nbody { background: url(https://cdn.example.com/b.png); }\n');
  const deck = DECK.replace(
    '</head>',
    '<base href="https://cdn.example.com/base/"><link rel="preload" as="font" href="https://cdn.example.com/j.woff2"><link rel="stylesheet" href="local.css"><style>@import url("https://cdn.example.com/c.css");</style>\n</head>',
  ).replace('<p>Hello world</p>', '<img srcset="media/a.png 1x, https://cdn.example.com/d.png 2x"><div data-backdrop="tubes" data-trajectories="https://cdn.example.com/e.json"></div><img data-src="https://cdn.example.com/g.png"><svg><image href="https://cdn.example.com/i.png"/><use xlink:href="https://cdn.example.com/m.svg#a"/></svg><table background="https://cdn.example.com/n.png"><tr><td>x</td></tr></table>')
    .replace('</section>', '</section>\n<section data-background-image="media/a.png,https://cdn.example.com/h.png" data-background-video="media/v.mp4, https://cdn.example.com/k.mp4"><h2>Two</h2></section>\n<section data-background-iframe="https://cdn.example.com/l.html"><h2>Three</h2></section>\n<section data-background="https://cdn.example.com/o.png"><h2>Four</h2></section>');
  writeFileSync(join(projectDir, 'index.html'), deck);
  const project = openProject({ root: projectDir, managed: true, overlays: { theme: themeDir, brand: brandDir } });
  t.after(async () => {
    await project.close();
    rmSync(base, { recursive: true, force: true });
  });
  const inDeck = ['base/', 'c.css', 'd.png', 'e.json', 'g.png', 'h.png', 'i.png', 'j.woff2', 'k.mp4', 'l.html', 'm.svg#a', 'n.png', 'o.png'].map((f) => `https://cdn.example.com/${f}`);
  assert.deepEqual(externalUrlsOf(deck).sort(), inDeck);
  const owner = { userId: 'gh-owner-1', name: 'Claudio', role: 'owner' };
  const o = await hello(project, owner);
  const all = [...inDeck, 'https://cdn.example.com/b.png', 'https://fonts.example.com/a.css', 'https://nested.example.com/f.css'].sort();
  for (const kind of ['single', 'zip']) {
    const made = await project.handle(req('POST', `/p/1/.session/${kind}`, { query: `token=${encodeURIComponent(o.token)}` }), `.session/${kind}`, owner);
    assert.equal(made.status, 422, made.body);
    const answer = JSON.parse(made.body);
    assert.deepEqual(answer.external.sort(), all, kind);
    assert.match(answer.error, /^The deck needs the network at show time, for .*https:\/\/nested\.example\.com\/f\.css/);
  }
});

test('the export scan reads a legacy background as Reveal does, and lists the addresses of gradients and of previews of images and videos', () => {
  const deck = [
    '<section data-background="url(https://cdn.example.com/a.png)"><h2>A</h2></section>',
    `<section data-background="#000 url('https://cdn.example.com/b.png') no-repeat"><h2>B</h2></section>`,
    '<section data-background="media/a.png,https://cdn.example.com/c.png"><h2>C</h2></section>',
    '<section data-background-gradient="linear-gradient(red, blue), url(https://cdn.example.com/d.png)"><h2>D</h2></section>',
    '<section data-background="#123" data-background-gradient="radial-gradient(#fff, #000)"><img src="media/a.png" data-preview-image="https://cdn.example.com/e.png"><video data-preview-video="https://cdn.example.com/f.mp4"></video><img src="media/a.png" data-preview-image></section>',
  ].join('\n');
  assert.deepEqual(externalUrlsOf(deck).sort(), ['a.png', 'b.png', 'c.png', 'd.png', 'e.png', 'f.mp4'].map((f) => `https://cdn.example.com/${f}`));
});

test('the single web page inlines local srcset candidates, and the zip wraps no managed metadata named by data-trajectories', async (t) => {
  const { base, projectDir, themeDir, brandDir } = makeFixture();
  mkdirSync(join(projectDir, 'media'));
  writeFileSync(join(projectDir, 'media', 'a.png'), 'one');
  writeFileSync(join(projectDir, 'media', 'b.png'), 'two');
  writeFileSync(join(projectDir, 'index.html'), DECK.replace('<p>Hello world</p>', '<img src="media/a.png" srcset="media/a.png 1x, media/b.png 2x"><div data-trajectories="project.json"></div>'));
  const project = openProject({ root: projectDir, name: 'orbital-talk', managed: true, overlays: { theme: themeDir, brand: brandDir } });
  t.after(async () => {
    await project.close();
    rmSync(base, { recursive: true, force: true });
  });
  const owner = { userId: 'gh-owner-1', name: 'Claudio', role: 'owner' };
  const { token } = await hello(project, owner);
  const page = (await download(project, 'single', token, owner)).bytes.toString('utf8');
  const one = Buffer.from('one').toString('base64');
  const two = Buffer.from('two').toString('base64');
  assert.ok(page.includes(`srcset="data:image/png;base64,${one} 1x, data:image/png;base64,${two} 2x"`), page.slice(page.indexOf('<img'), page.indexOf('<img') + 200));
  const zip = unzip((await download(project, 'zip', token, owner)).bytes);
  assert.ok(![...zip.keys()].some((name) => /project\.json/.test(name)), [...zip.keys()].join(' '));
});

test('the single web page reserves memory for each inlined file before it reads it', async (t) => {
  const { base, projectDir, themeDir } = makeFixture();
  t.after(() => rmSync(base, { recursive: true, force: true }));
  writeFileSync(join(projectDir, 'local.css'), 'body { color: red; }\n'.repeat(1000));
  const html = DECK.replace('</head>', '<link rel="stylesheet" href="local.css">\n</head>');
  const css = 4 * Math.ceil(21000 / 3);
  const asked = [];
  const built = await singleOf(projectDir, html, null, 64 * 1024 * 1024, { theme: themeDir }, (more) => (asked.push(more), more !== css));
  assert.equal(built, null);
  assert.equal(asked.at(-1), css);
  assert.ok(asked[0] >= Buffer.byteLength(html));
});

test('the single web page refuses an oversized stylesheet before it reads it', async (t) => {
  const { base, projectDir, themeDir, brandDir } = makeFixture();
  writeFileSync(join(projectDir, 'big.css'), 'a{}');
  truncateSync(join(projectDir, 'big.css'), 4 * 1024 * 1024);
  writeFileSync(join(projectDir, 'index.html'), DECK.replace('</head>', '<link rel="stylesheet" href="big.css">\n</head>'));
  const project = openProject({ root: projectDir, managed: true, overlays: { theme: themeDir, brand: brandDir }, limits: { zipMax: 1024 * 1024 } });
  t.after(async () => {
    await project.close();
    rmSync(base, { recursive: true, force: true });
  });
  const owner = { userId: 'gh-owner-1', name: 'Claudio', role: 'owner' };
  const o = await hello(project, owner);
  const made = await project.handle(req('POST', '/p/1/.session/single', { query: `token=${encodeURIComponent(o.token)}` }), '.session/single', owner);
  assert.equal(made.status, 413);
});

test('the TeX sandbox reads no whole system tree and no tool folder around managed data', () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'slides-profile-')));
  try {
    const project = join(base, 'projects', 'talk');
    mkdirSync(join(project, 'bin'), { recursive: true });
    mkdirSync(join(base, 'projects', 'texmf-dist'), { recursive: true });
    const stage = join(base, 'stage');
    mkdirSync(stage);
    const latex = join(project, 'bin', 'latex');
    writeFileSync(latex, '');
    const profile = sandboxProfile(stage, [latex, '/usr/bin/true'], project);
    for (const path of ['/usr', '/private/etc', '/opt/homebrew', '/dev', project, join(base, 'projects'), join(project, 'bin')]) assert.ok(!profile.includes(`(subpath ${JSON.stringify(path)})`), path);
    assert.ok(profile.includes(`(subpath ${JSON.stringify(stage)})`));
    assert.ok(profile.includes('(literal "/dev/null")'));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('a managed figure on a host without confinement is answered as unsupported, not as a missing TeX', async (t) => {
  const { base, projectDir, themeDir, brandDir } = makeFixture();
  const bin = join(base, 'bin');
  mkdirSync(bin);
  for (const name of ['latex', 'dvisvgm']) {
    writeFileSync(join(bin, name), '#!/bin/sh\nexit 0\n');
    chmodSync(join(bin, name), 0o755);
  }
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  const texbin = process.env.TYCHO_TALK_TEXBIN;
  Object.defineProperty(process, 'platform', { value: 'linux' });
  process.env.TYCHO_TALK_TEXBIN = bin;
  let project;
  try {
    project = openProject({ root: projectDir, managed: true, overlays: { theme: themeDir, brand: brandDir } });
    const out = await compileFigure({ dir: projectDir, name: 'fig', source: 'x', tools: findTools(), isolated: true });
    assert.equal(out.unsupported, true);
  } finally {
    Object.defineProperty(process, 'platform', platform);
    if (texbin === undefined) delete process.env.TYCHO_TALK_TEXBIN;
    else process.env.TYCHO_TALK_TEXBIN = texbin;
  }
  t.after(async () => {
    await project.close();
    rmSync(base, { recursive: true, force: true });
  });
  const owner = { userId: 'gh-owner-1', name: 'Claudio', role: 'owner' };
  const o = await hello(project, owner);
  assert.equal(o.figures.compiler, 'unsupported');
  const preview = await project.handle(req('POST', '/p/1/.session/figures/preview', { body: { token: o.token, name: 'fig', source: 'x', box: { width: null, height: null } } }), '.session/figures/preview', owner);
  assert.equal(preview.status, 503);
  assert.match(JSON.parse(preview.body).error, /confined/);
});

test('a managed figure stages no oversized input or output and leaves no staging folder', { skip: !canConfine() }, async (t) => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'slides-tikz-bounds-')));
  const temp = join(base, 'tmp');
  mkdirSync(temp);
  const before = process.env.TMPDIR;
  process.env.TMPDIR = temp;
  t.after(() => {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
    rmSync(base, { recursive: true, force: true });
  });
  mkdirSync(join(base, 'talk', 'data'), { recursive: true });
  mkdirSync(join(base, 'bin'));
  const latex = join(base, 'bin', 'latex');
  const dvisvgm = join(base, 'bin', 'dvisvgm');
  writeFileSync(latex, '#!/bin/sh\nexit 0\n');
  writeFileSync(dvisvgm, '#!/bin/sh\nfor a in "$@"; do case "$a" in --output=*) out="${a#--output=}";; esac; done\n{ printf "<svg width=\'10pt\' height=\'10pt\'>"; /usr/bin/yes a | /usr/bin/head -c 17000000; printf "</svg>"; } > "$out"\n');
  chmodSync(latex, 0o755);
  chmodSync(dvisvgm, 0o755);
  const output = await compileFigure({ dir: join(base, 'talk'), name: 'fig', source: 'x', tools: { latex, dvisvgm }, isolated: true });
  assert.match(output.errors?.[0]?.message ?? '', /tikz\/fig\.js would be larger than 16 MB/);
  writeFileSync(join(base, 'talk', 'data', 'big.csv'), '');
  truncateSync(join(base, 'talk', 'data', 'big.csv'), 17 * 1024 * 1024);
  const input = await compileFigure({ dir: join(base, 'talk'), name: 'fig', source: 'x', tools: { latex, dvisvgm }, isolated: true });
  assert.match(input.errors?.[0]?.message ?? '', /data\/big\.csv is larger than 16 MB/);
  assert.deepEqual(readdirSync(temp), []);
});

test('a managed figure bounds the files that TeX writes and does not read an oversized log', { skip: !canConfine() }, async (t) => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'slides-tikz-written-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(base, 'talk', 'tikz'), { recursive: true });
  mkdirSync(join(base, 'bin'));
  const latex = join(base, 'bin', 'latex');
  writeFileSync(latex, '#!/bin/sh\n/usr/bin/yes a | /usr/bin/head -c 100000000 > beeson-figure.dvi\nprintf "! wrote %s\\n" "$(/usr/bin/wc -c < beeson-figure.dvi | /usr/bin/tr -d \' \')"\nexit 1\n');
  chmodSync(latex, 0o755);
  const written = await compileFigure({ dir: join(base, 'talk'), name: 'fig', source: 'x', tools: { latex, dvisvgm: latex }, isolated: true });
  const bytes = Number(/wrote (\d+)/.exec(written.errors?.[0]?.message ?? '')?.[1]);
  assert.ok(bytes > 0 && bytes <= 64 * 1024 * 1024, written.errors?.[0]?.message);
  writeFileSync(latex, '#!/bin/sh\n{ echo "beeson-figure-source.tex:1: from the log"; /usr/bin/yes a | /usr/bin/head -c 20000000; } > beeson-figure.log\necho "! from stdout"\nexit 1\n');
  const log = await compileFigure({ dir: join(base, 'talk'), name: 'fig', source: 'x', tools: { latex, dvisvgm: latex }, isolated: true });
  assert.equal(log.errors?.[0]?.message, 'from stdout');
});

test('a stem is cleaned in linear time, with its dashes and underscores trimmed at both ends before it is cut to 80 characters', () => {
  const start = performance.now();
  assert.equal(cleanStem(`a${'_'.repeat(200_000)}a`, 'x'), `a${'_'.repeat(79)}`);
  assert.ok(performance.now() - start < 5000, `${performance.now() - start} ms`);
  assert.equal(cleanStem('_-Été à Paris!_-', 'x'), 'ete-a-paris');
  assert.equal(cleanStem('__--__', 'media'), 'media');
  assert.equal(cleanStem('con', 'x'), 'con-file');
});

test('the URLs of a style are read in linear time when a url( is not closed', () => {
  for (const tail of [`url(${' '.repeat(300_000)}`, 'url('.repeat(75_000), `url("a"${' '.repeat(300_000)}`, `url(${"url('a'".repeat(40_000)}`]) {
    const start = performance.now();
    assert.deepEqual(cssExternalUrls(`a { background: url( "https://a.test/x.png" ) } ${tail}`), ['https://a.test/x.png']);
    assert.ok(performance.now() - start < 5000, `${tail.slice(0, 8)} took ${performance.now() - start} ms`);
  }
  assert.deepEqual(cssExternalUrls(`a{b:url(https://b.test/y.woff)} c{d:URL('//c.test/z')} e{f:url()} g{h:url("data:x")} i{j:url(https://d.test/a b)}`), ['https://b.test/y.woff', '//c.test/z']);
});

test('a file name of a deck cannot end the inline scripts of the first visit', () => {
  const name = 'a</script><script>alert(1)</script>.js';
  for (const html of [coldRun([name]), coldTail('abc', [name])]) {
    assert.equal(html.match(/<\/script/g).length, 1);
    const [list] = JSON.parse(/\["a.*?\.js"\]/.exec(html)[0]);
    assert.equal(list, name);
  }
});
