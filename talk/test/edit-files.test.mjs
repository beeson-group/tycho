import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { startRelay } from '../scripts/relay.mjs';
import { serveFile } from '../src/edit/http.ts';
import { outsideLayout } from '../src/layout.mjs';
import { DECK, post, raw, startEdit, stopEdit, talkFolder, until } from './helpers/session.mjs';
import { entries } from './helpers/zip.mjs';

const PNG = Buffer.from([137, 80, 78, 71, 1, 2, 3]);
const SECRET = 'correct-horse-battery-staple';

async function session(t, { files = {}, env = {}, deck = DECK } = {}) {
  const { root, talk, config } = talkFolder(t, deck);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, bytes] of Object.entries(files)) {
    mkdirSync(join(talk, name, '..'), { recursive: true });
    writeFileSync(join(talk, name), bytes);
  }
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config, ...env } });
  t.after(() => stopEdit(edit));
  const at = (port, base) => {
    const s = {
      join: async (name) => {
        s.token = (await post(port, `${base}.session/hello`, { name })).json().token;
        await raw(port, 'GET', `${base}.session/events?token=${s.token}&hold=0`);
      },
      list: () => raw(port, 'GET', `${base}.session/files?token=${s.token}`),
      send: (body) => post(port, `${base}.session/files`, { token: s.token, ...body }),
      put: (path, body, query = '') => raw(port, 'PUT', `${base}.session/files/${path}?token=${s.token}${query}`, { body }),
      zip: (folder) => raw(port, 'POST', `${base}.session/zip?token=${s.token}&folder=${encodeURIComponent(folder)}`),
      piece: (id) => raw(port, 'GET', `${base}.session/zip/${id}?token=${s.token}&at=0`),
    };
    return s;
  };
  const host = at(edit.port, edit.base);
  await host.join('Ann');
  return { root, talk, edit, at, host, has: (path) => existsSync(join(talk, path)), read: (path) => readFileSync(join(talk, path)) };
}

const paths = (answer) => answer.json().files.map((f) => f.path);

test('a file that is renamed after it was found is answered with 404', async (t) => {
  const { root, talk } = talkFolder(t, DECK);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { status } = await serveFile(join(talk, 'figures', 'renamed.svg'), { headers: {} });
  assert.equal(status, 404);
});

test('the edit command lists the files of the talk without the theme and without what is written from a source', async (t) => {
  const s = await session(t, {
    files: { 'figures/a.png': PNG, 'theme/beeson.js': '', 'theme/vendor/x.js': '', 'styles/a.sty': '', 'check/a.png': PNG, 'tikz/ring.tex': '', 'tikz/ring.js': '', 'tex.js': '', 'project.json': '{}', 'media/old.png': PNG, 'node_modules/a/b.js': '', '.env': 'x' },
  });
  mkdirSync(join(s.talk, 'figures', 'logos'));
  const listed = await s.host.list();
  assert.equal(listed.status, 200, listed.text);
  assert.deepEqual(paths(listed), ['figures/a.png', 'index.html', 'media/old.png', 'tikz/ring.tex']);
  assert.deepEqual(listed.json().folders, ['figures', 'figures/logos', 'media', 'tikz']);
  assert.equal(listed.json().files[0].size, PNG.length);
  assert.equal((await raw(s.edit.port, 'GET', `${s.edit.base}.session/files?token=none`)).status, 404);
});

test('the host writes, renames, moves, and deletes files and folders of the talk, and the deck keeps every byte', async (t) => {
  const s = await session(t);
  assert.equal((await s.host.put('figures/orbit.png', PNG)).status, 200);
  assert.deepEqual(s.read('figures/orbit.png'), PNG);
  assert.equal((await s.host.put('figures/orbit.png', Buffer.from('new'))).status, 200);
  assert.equal(s.read('figures/orbit.png').toString(), 'new');
  assert.equal((await s.host.put('figures/orbit.png', '', '&new')).status, 409);
  assert.equal(s.read('figures/orbit.png').toString(), 'new');
  assert.equal((await s.host.put('src/run.py', '', '&new')).status, 200);
  assert.equal((await s.host.send({ op: 'make', path: 'figures/logos' })).status, 200);
  assert.equal((await s.host.send({ op: 'make', path: 'figures/logos' })).status, 409);
  assert.equal((await s.host.send({ op: 'rename', path: 'figures/orbit.png', to: 'figures/logos/halo.png' })).status, 200);
  assert.ok(s.has('figures/logos/halo.png') && !s.has('figures/orbit.png'));
  assert.equal((await s.host.send({ op: 'rename', folder: true, path: 'figures/logos', to: 'data/logos' })).status, 200);
  assert.ok(s.has('data/logos/halo.png'));
  assert.equal((await s.host.send({ op: 'delete', path: 'data/logos/halo.png' })).status, 200);
  assert.equal((await s.host.send({ op: 'delete', folder: true, path: 'data/logos' })).status, 200);
  assert.equal(s.has('data/logos'), false);
  assert.equal(s.read('index.html').toString(), DECK);
});

test('a plain mv in the folder of a running edit command changes the references in the deck and in the files', async (t) => {
  const names = (figure, folder) => DECK.replace('  <h2>One</h2>', `  <h2>One</h2>\n  <img src="figures/${figure}.png" alt="figures/a.png">\n  <iframe data-src="src/tycho/${folder}/h.html"></iframe>`);
  const s = await session(t, { deck: names('a', 'old'), files: { 'figures/a.png': PNG, 'figures/c.png': Buffer.from('other'), 'src/tycho/old/h.html': 'halo', 'src/look.css': 'p { background: url(../figures/a.png) }' } });
  const css = join(s.talk, 'src/marker.css');
  const marker = (n) => `figures/marker-${n}.png`;
  let n = 0;
  writeFileSync(join(s.talk, marker(n)), 'marker');
  const looked = async () => {
    for (let followed = false; !followed;) {
      writeFileSync(css, `p { background: url(../${marker(n)}) }`);
      renameSync(join(s.talk, marker(n)), join(s.talk, marker(++n)));
      followed = await until(() => readFileSync(css, 'utf8').includes(marker(n)), 'the new name of the marker', 5000).then(() => true, () => false);
    }
  };
  await looked();
  renameSync(join(s.talk, 'figures/a.png'), join(s.talk, 'figures/b.png'));
  await until(() => s.read('index.html').toString() === names('b', 'old'), 'the deck to name b.png');
  assert.equal(s.read('src/look.css').toString(), 'p { background: url(../figures/b.png) }');
  renameSync(join(s.talk, 'src/tycho/old'), join(s.talk, 'src/tycho/new'));
  await until(() => s.read('index.html').toString() === names('b', 'new'), 'the deck to name the new folder');
  renameSync(join(s.talk, 'figures/b.png'), join(s.talk, 'figures/d.png'));
  writeFileSync(join(s.talk, 'figures/d.png'), Buffer.alloc(PNG.length, 7));
  await looked();
  assert.equal(s.read('index.html').toString(), names('b', 'new'), 'another file of the same size in the same inode is not the renamed file');
  assert.equal((await s.host.send({ op: 'rename', path: 'src/look.css', to: 'src/styles/look.css' })).status, 200);
  await looked();
  assert.equal(s.read('src/styles/look.css').toString(), 'p { background: url(../../figures/b.png) }');
});

test('a dropped index.html becomes the deck of the session', async (t) => {
  const s = await session(t);
  const next = DECK.replace('First slide', 'Other slide');
  assert.equal((await s.host.put('index.html', next)).status, 200);
  await until(() => s.read('index.html').toString() === next, 'the deck to be written');
});

test('a path out of the talk folder, of the theme, of a link, or of a fixed folder is refused', async (t) => {
  const s = await session(t, { files: { 'figures/a.png': PNG, 'theme/beeson.js': 'theme', 'brand/logo.png': PNG, 'tikz/ring.js': 'compiled', 'project.json': '{}', 'package.json': '{}' } });
  writeFileSync(join(s.root, 'outside.png'), PNG);
  const links = process.platform !== 'win32';
  if (links) {
    symlinkSync(join(s.root, 'outside.png'), join(s.talk, 'figures', 'link.png'));
    symlinkSync(s.root, join(s.talk, 'figures', 'out'));
  }
  for (const [body, status, error] of [
    [{ op: 'make', path: 'figures' }, 400, 'figures/ is fixed'],
    [{ op: 'make', path: 'media' }, 400, outsideLayout('media')],
    [{ op: 'make', path: 'figures/../../x' }, 400],
    [{ op: 'make', path: '.session/x' }, 400],
    [{ op: 'rename', path: 'figures/a.png', to: '../a.png' }, 400],
    [{ op: 'rename', path: 'figures/a.png', to: 'media/a.png' }, 400, outsideLayout('media/a.png')],
    [{ op: 'rename', path: 'figures/a.png', to: 'tikz/a.js' }, 403],
    [{ op: 'rename', path: 'index.html', to: 'figures/index.html' }, 400],
    [{ op: 'rename', path: 'theme/beeson.js', to: 'src/beeson.js' }, 403],
    [{ op: 'rename', folder: true, path: 'theme', to: 'src/theme' }, 403],
    [{ op: 'delete', path: 'theme/beeson.js' }, 403],
    [{ op: 'delete', path: 'THEME/beeson.js' }, 403],
    [{ op: 'delete', path: 'brand/logo.png' }, 403],
    [{ op: 'delete', path: 'tikz/ring.js' }, 403],
    [{ op: 'delete', path: 'index.html' }, 400],
    [{ op: 'delete', path: 'package.json' }, 400],
    [{ op: 'delete', path: '../outside.png' }, 400],
    [{ op: 'delete', path: '/etc/hosts' }, 404],
    [{ op: 'delete', path: 'figures\\..\\..\\outside.png' }, 400],
    [{ op: 'delete', folder: true, path: 'figures' }, 400],
    [{ op: 'delete', path: 'figures/none.png' }, 404],
    [{ op: 'delete', path: 7 }, 400],
    [{ op: 'burn', path: 'figures/a.png' }, 400],
    ...(links ? [[{ op: 'delete', path: 'figures/link.png' }, 403], [{ op: 'delete', path: 'figures/out/outside.png' }, 403], [{ op: 'rename', path: 'figures/a.png', to: 'figures/out/a.png' }, 403]] : []),
  ]) {
    const answer = await s.host.send(body);
    assert.equal(answer.status, status, `${JSON.stringify(body)} ${answer.text}`);
    if (error) assert.equal(answer.json().error, error);
  }
  for (const [path, status] of [
    ['..%2Foutside.png', 400],
    ['%2e%2e/outside.png', 400],
    ['project.json', 403],
    ['theme/beeson.js', 403],
    ['media/a.png', 400],
    ['.session/key', 400],
    ...(links ? [['figures/link.png', 403], ['figures/out/new.png', 403]] : []),
  ])
    assert.equal((await s.host.put(path, 'x')).status, status, path);
  assert.deepEqual(readFileSync(join(s.root, 'outside.png')), PNG);
  assert.equal(existsSync(join(s.root, 'new.png')), false);
  assert.equal(s.read('theme/beeson.js').toString(), 'theme');
  assert.ok(s.has('figures/a.png') && s.has('brand/logo.png') && s.has('tikz/ring.js'));
  assert.equal((await raw(s.edit.port, 'POST', `${s.edit.base}.session/files`, { body: '{}', headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await raw(s.edit.port, 'DELETE', `${s.edit.base}.session/files?token=${s.host.token}`)).status, 405);
});

test('files of the tree count to the limit of new files of a session', async (t) => {
  const s = await session(t, { env: { TYCHO_TALK_UPLOADS_MAX: '1' } });
  assert.equal((await s.host.put('figures/a.png', PNG)).status, 200);
  assert.equal((await s.host.put('figures/b.png', PNG)).status, 413);
  assert.equal(s.has('figures/b.png'), false);
});

test('a folder is downloaded as a zip of its files only', async (t) => {
  const s = await session(t, { files: { 'figures/logos/a.png': PNG, 'videos/b.mp4': 'x' } });
  const made = await s.host.zip('figures');
  assert.equal(made.status, 200, made.text);
  assert.equal(made.json().name, 'figures.zip');
  assert.deepEqual(entries((await s.host.piece(made.json().id)).body).map((e) => e.name), ['figures/logos/a.png']);
  assert.equal((await s.host.zip('data/none')).status, 404);
  assert.equal((await s.host.zip('../talk')).status, 400);
  assert.equal((await s.host.zip('figures/logos/a.png')).status, 404);
});

test('a guest lists and downloads the files of the talk, and changes none of them', async (t) => {
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET });
  t.after(() => relay.close());
  const s = await session(t, { files: { 'figures/a.png': PNG } });
  const shared = await post(s.edit.port, `${s.edit.base}.session/share`, { relay: relay.url, secret: SECRET });
  assert.equal(shared.status, 200, shared.text);
  const link = new URL(shared.json().link);
  const guest = s.at(Number(link.port), link.pathname.replace(/[^/]*$/, ''));
  await guest.join('Ben');
  assert.deepEqual(paths(await guest.list()), ['figures/a.png', 'index.html']);
  assert.equal((await guest.zip('figures')).status, 200);
  for (const body of [
    { op: 'make', path: 'figures/logos' },
    { op: 'rename', path: 'figures/a.png', to: 'figures/b.png' },
    { op: 'delete', path: 'figures/a.png' },
    { op: 'delete', folder: true, path: 'figures/logos' },
  ]) {
    const answer = await guest.send(body);
    assert.deepEqual([answer.status, answer.json().error], [403, 'only the host changes the files of the talk'], JSON.stringify(body));
  }
  assert.equal((await guest.put('figures/b.png', PNG)).status, 403);
  assert.ok(s.has('figures/a.png') && !s.has('figures/b.png') && !s.has('figures/logos'));
});
