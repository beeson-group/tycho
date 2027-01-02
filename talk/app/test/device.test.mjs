import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, Server } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { loadConfig } from '../server/config.ts';
import { Device, folderName, shownPath } from '../server/device.ts';
import { ask, atEnd, boot, folder, releases, REPO_ROOT, talkIn } from './helpers/device.mjs';

test('the folder of a new talk is named after its title', () => {
  const names = [
    ['talk-<title>', 'Transfers in the Three-Body Problem', 'talk-transfers-in-the-three-body-problem'],
    ['talk-<title>', "Tom's  talk, part 2!", 'talk-toms-talk-part-2'],
    ['talk-<title>', 'Übergänge zu Lagrange-Punkten', 'talk-übergänge-zu-lagrange-punkten'],
    ['talk-<title>', '三体問題の軌道', 'talk-三体問題の軌道'],
    ['talk-<title>', 'हिन्दी में', 'talk-हिन्दी-में'],
    ['talk-<title>', 'Cafe\u0301', 'talk-caf\u00e9'],
    ['talk-<title>', '???', 'talk'],
    ['<title>', '../../etc', 'etc'],
    ['../<title>/x', 'A', 'a-x'],
    ['<title> $&', 'Costs $1', 'costs-1 $&'],
    ['', 'A', 'talk'],
    ['2026 <title>', 'Generals', '2026 generals'],
  ];
  for (const [pattern, title, expected] of names) assert.equal(folderName(pattern, title), expected);
  const long = folderName('talk-<title>', '軌'.repeat(400));
  assert.ok(Buffer.byteLength(long) <= 200 && long.endsWith('軌'));
});

test('a new talk is a normal folder in the data folder of the app, with -2 for the same title, and a renamed talk keeps its folder', { timeout: 60_000 }, async (t) => {
  const { app, create, talks, dataDir } = await boot(t);
  const first = await create('Low Energy');
  const second = await create('Low Energy');
  assert.equal(first.folder, join(dataDir, 'talks', 'talk-low-energy'));
  assert.equal(second.folder, join(dataDir, 'talks', 'talk-low-energy-2'));
  assert.ok(existsSync(join(first.folder, 'index.html')));
  assert.equal((await app.patch(`/api/projects/${first.id}`, { title: 'Weak Stability' })).status, 200);
  const renamed = (await talks()).find((p) => p.id === first.id);
  assert.deepEqual([renamed.title, renamed.folder], ['Weak Stability', first.folder]);
  const copy = (await app.post(`/api/projects/${first.id}/duplicate`, { title: 'Weak Stability (Copy)' })).data.project;
  assert.equal((await talks()).find((p) => p.id === copy.id).folder, join(dataDir, 'talks', 'talk-weak-stability-copy'));
});

test('the settings name the place and the name of new talks and are kept over a restart, and talks made before stay where they are', { timeout: 60_000 }, async (t) => {
  const { app, create, dataDir, close } = await boot(t);
  assert.deepEqual((await app.get('/api/device')).data, { location: join(dataDir, 'talks'), name: 'talk-<title>', autoBackupMinutes: 15 });
  const before = await create('Before');
  const place = folder(t);
  assert.deepEqual((await app.patch('/api/device', { location: place, name: '2026 <title>' })).data, {
    location: place,
    name: '2026 <title>',
    autoBackupMinutes: 15,
  });
  assert.equal((await app.patch('/api/device', { autoBackupMinutes: 60 })).data.autoBackupMinutes, 60);
  assert.equal((await app.patch('/api/device', { autoBackupMinutes: -1 })).data.autoBackupMinutes, 60);
  assert.equal((await create('After')).folder, join(place, '2026 after'));
  assert.equal((await app.patch('/api/device', { location: join(place, 'missing') })).status, 404);
  await close();
  const again = await boot(t, dataDir);
  assert.deepEqual((await again.app.get('/api/device')).data, { location: place, name: '2026 <title>', autoBackupMinutes: 60 });
  assert.deepEqual((await again.talks()).map((p) => basename(p.folder)).sort(), ['2026 after', 'talk-before']);
  assert.equal((await again.talks()).find((p) => p.id === before.id).folder, before.folder);
  renameSync(place, `${place}-away`);
  const refused = await again.app.post('/api/projects', { title: 'No place' });
  renameSync(`${place}-away`, place);
  assert.equal(refused.status, 500);
  assert.match(refused.data.error, /was not found/);
  assert.equal((await again.talks()).length, 2);
  assert.equal((await again.app.patch('/api/device', { name: '  ' })).data.name, 'talk-<title>');
});

test('Open Folder… takes a folder as it is, once', { timeout: 60_000 }, async (t) => {
  const { app, talks } = await boot(t);
  const place = folder(t);
  const plain = talkIn(place, 'mine');
  const version = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).version;
  const templated = talkIn(place, 'templated', { kind: 'talk', themeVersion: version, title: 'Generals' });
  const files = readdirSync(plain);
  const first = await app.post('/api/device/open', { folder: plain });
  assert.equal(first.status, 200, first.text);
  assert.equal((await app.post('/api/device/open', { folder: `${plain}/` })).data.id, first.data.id);
  assert.equal((await app.post('/api/device/open', { folder: templated })).status, 200);
  assert.deepEqual(readdirSync(plain), files);
  assert.deepEqual((await talks()).map((p) => [p.title, p.folder]).sort(), [['From the page', plain], ['Generals', templated]]);
  mkdirSync(join(place, 'other'));
  const other = await app.post('/api/device/open', { folder: join(place, 'other') });
  assert.equal(other.status, 400);
  assert.equal(other.data.error, 'other is not a talk');
  assert.equal((await app.remove(`/api/projects/${first.data.id}`)).status, 200);
  assert.equal((await app.post('/api/device/open', { folder: plain })).data.id, first.data.id);
  assert.equal((await talks()).length, 2);
});

test('a theme that is older than the app is downloaded once, and a talk that pins it is opened, also after the app was updated', { timeout: 60_000 }, async (t) => {
  const { asked, release } = releases(t);
  const older = release('0.9.0-beta.5', { 'theme/beeson.css': 'older {}', 'brand/logo.svg': '<svg/>', 'styles/beeson-talk.css': '' });
  const { app, dataDir } = await boot(t);
  const place = folder(t);
  const pinned = (name, themeVersion) => talkIn(place, name, { kind: 'talk', themeVersion, title: name });
  const open = (dir) => app.post('/api/device/open', { folder: dir });
  const cssOf = (id) => app.get(`/api/projects/${id}/theme/theme/beeson.css`);
  const both = [pinned('first', '0.9.0-beta.5'), pinned('second', '0.9.0-beta.5')];
  const opened = await Promise.all(both.map(open));
  for (const res of opened) {
    assert.equal(res.status, 200, res.text);
    assert.equal((await cssOf(res.data.id)).text, 'older {}');
  }
  assert.deepEqual(asked, [older]);
  assert.deepEqual(readdirSync(both[0]).filter((name) => !name.startsWith('.')), ['index.html', 'project.json']);
  assert.deepEqual(readdirSync(join(dataDir, 'themes')), ['0.9.0-beta.5']);

  rmSync(join(dataDir, 'themes'), { recursive: true });
  for (const css of await Promise.all(opened.map((res) => cssOf(res.data.id)))) assert.equal(css.text, 'older {}');
  assert.deepEqual(asked, [older, older]);

  release('0.0.1', { 'notes.txt': '' });
  const parts = (archive) => [() => archive, () => assert.fail('the connection was lost')];
  const broken = (archive, left = parts(archive)) => new ReadableStream({ pull: (stream) => stream.enqueue(left.shift()()) });
  release('0.0.2', { 'theme/beeson.css': 'broken {}' }, broken);
  for (const version of ['0.0.1', '0.0.2', '0.9.0-beta.4', '99.0.0', '../../beeson-group']) {
    const res = await open(pinned(`with-${version.replaceAll('/', '-')}`, version));
    assert.equal(res.status, 400, version);
    assert.ok(res.data.error.includes(`theme ${version} of this project is not installed`), res.data.error);
  }
  assert.deepEqual(
    asked.slice(2).map((url) => /talk-v(.*)\//.exec(url)[1]),
    ['0.0.1', '0.0.2', '0.9.0-beta.4'],
  );
  assert.deepEqual(readdirSync(join(dataDir, 'themes')), ['0.9.0-beta.5']);
});

test('the talks are listed while the theme of one of them is being downloaded', { timeout: 60_000 }, async (t) => {
  const { asked, release } = releases(t);
  const { app, dataDir, talks } = await boot(t);
  release('0.9.0-beta.5', { 'theme/beeson.css': 'older {}' });
  const opened = await app.post('/api/device/open', { folder: talkIn(folder(t), 'older', { kind: 'talk', themeVersion: '0.9.0-beta.5', title: 'Older' }) });
  assert.equal(opened.status, 200, opened.text);
  rmSync(join(dataDir, 'themes'), { recursive: true });
  const endless = new ReadableStream({ start: (sent) => t.after(() => sent.close()) });
  release('0.9.0-beta.5', { 'theme/beeson.css': 'older {}' }, () => endless);
  void app.get(`/api/projects/${opened.data.id}/theme/theme/beeson.css`).catch(() => {});
  for (let i = 0; i < 100 && asked.length < 2; i++) await wait(50);
  const listed = await Promise.race([talks(), wait(5000)]);
  assert.deepEqual([asked.length, listed?.map(({ title }) => title)], [2, ['Older']]);
});

test('a folder with another theme is served with the theme that it contains, which no other talk gets', { timeout: 60_000 }, async (t) => {
  releases(t);
  const { app, dataDir, talks } = await boot(t);
  const place = folder(t);
  const pinned = (name, css) => {
    const dir = talkIn(place, name, { kind: 'talk', themeVersion: '0.1.0', title: name });
    if (css === undefined) return dir;
    mkdirSync(join(dir, 'theme'));
    writeFileSync(join(dir, 'theme', '.version'), '0.1.0\n');
    writeFileSync(join(dir, 'theme', 'beeson.css'), css);
    return dir;
  };
  const open = (dir) => app.post('/api/device/open', { folder: dir });
  const cssOf = async (id) => (await app.get(`/api/projects/${id}/theme/theme/beeson.css`)).text;
  const first = await open(pinned('first', 'first {}'));
  assert.equal(first.status, 200, first.text);
  const bare = pinned('bare');
  const refused = await open(bare);
  assert.equal(refused.status, 400);
  assert.match(refused.data.error, /theme 0\.1\.0/);
  symlinkSync(join(place, 'first', 'theme'), join(bare, 'theme'));
  assert.equal((await open(bare)).status, 400);
  const second = await open(pinned('second', 'second {}'));
  assert.deepEqual([await cssOf(first.data.id), await cssOf(second.data.id)], ['first {}', 'second {}']);
  assert.equal(existsSync(join(dataDir, 'themes')), false);
  assert.ok(!(await app.get('/api/config')).data.availableThemeVersions.includes('0.1.0'));
  assert.equal((await app.post(`/api/projects/${second.data.id}/move`, { to: folder(t) })).status, 200);
  assert.equal(await cssOf(second.data.id), 'second {}');
  const copy = await app.post(`/api/projects/${second.data.id}/duplicate`, { title: 'Copy' });
  assert.equal(copy.status, 201, copy.text);
  assert.equal(await cssOf(copy.data.project.id), 'second {}');
  assert.deepEqual((await talks()).map((p) => p.themeVersion), ['0.1.0', '0.1.0', '0.1.0']);
});

test('Move To… moves the folder with every file, and the talk is edited from its new place', { timeout: 60_000 }, async (t) => {
  const { app, create, talks, running } = await boot(t);
  const place = folder(t);
  const talk = await create('Moved');
  writeFileSync(join(talk.folder, 'figures', 'orbit.bin'), Buffer.from([0, 1, 255]));
  await running.pool.lease(talk.id, talk.slug, talk.themeVersion, async (session) => {
    const at = session.authority.text.indexOf('Moved');
    assert.equal(session.authority.enter([{ start: at, end: at + 5, text: 'Taken' }], 'p').answer.ok, true);
  });
  const res = await app.post(`/api/projects/${talk.id}/move`, { to: place });
  assert.deepEqual([res.status, res.data], [200, { folder: join(place, 'talk-moved') }]);
  assert.equal(existsSync(talk.folder), false);
  assert.deepEqual([...readFileSync(join(place, 'talk-moved', 'figures', 'orbit.bin'))], [0, 1, 255]);
  assert.match(readFileSync(join(place, 'talk-moved', 'index.html'), 'utf8'), /Taken/);
  assert.equal((await talks())[0].folder, join(place, 'talk-moved'));
  assert.match((await running.pool.get(talk.id, talk.slug, talk.themeVersion)).authority.text, /Taken/);
  const second = await create('Moved');
  const kept = await app.post(`/api/projects/${second.id}/move`, { to: place });
  assert.equal(kept.status, 409);
  assert.ok(existsSync(join(second.folder, 'index.html')));
  assert.equal((await app.post(`/api/projects/${second.id}/move`, { to: join(second.folder, 'figures') })).status, 400);
  assert.equal((await app.get(`/api/projects/${second.id}`)).status, 200);
});

test('30 days after Delete only a folder in the data folder of the app is removed', { timeout: 60_000 }, async (t) => {
  const { app, create, dataDir, close } = await boot(t);
  const place = folder(t);
  const inside = await create('Inside');
  const outside = await create('Outside');
  const moved = (await app.post(`/api/projects/${outside.id}/move`, { to: place })).data.folder;
  for (const talk of [inside, outside]) assert.equal((await app.remove(`/api/projects/${talk.id}`)).status, 200);
  await close();
  const file = join(dataDir, 'store.json');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  for (const p of state.projects) p.deletedAt = Date.now() - 31 * 86_400_000;
  writeFileSync(file, JSON.stringify(state));
  const { running } = await boot(t, dataDir);
  await running.purgeDeleted();
  assert.equal(existsSync(inside.folder), false);
  assert.ok(existsSync(join(moved, 'index.html')));
  assert.deepEqual(new Device(dataDir).idOf(moved), null);
});

test('the server on the device answers only a request with the key of this start, on every address and every path', { timeout: 60_000 }, async (t) => {
  const { ports, key, create, as, close, dataDir, origin, running } = await boot(t);
  const talk = await create('Guarded');
  for (const server of [running.server, running.deckServer]) assert.equal(server.address().address, '127.0.0.1');
  assert.equal(running.showServer, null);
  const { 'x-tycho-app': _, ...withoutKey } = as;
  const wrong = [withoutKey, { ...withoutKey, 'x-tycho-app': '' }, { ...withoutKey, 'x-tycho-app': `${key}x` }, {}];
  const paths = ['/', '/api/config', '/api/health', '/api/projects', `/p/${talk.id}/index.html`, '/s/any/', '/sw.js'];
  for (const port of [ports.home, ports.decks])
    for (const path of paths)
      for (const headers of wrong) {
        const res = await ask(port, path, { headers });
        assert.deepEqual([res.status, res.data], [403, { error: 'access denied' }], `${port} ${path}`);
      }
  assert.equal((await ask(ports.home, '/api/projects', { headers: as })).status, 200);
  assert.equal((await ask(ports.home, '/api/projects', { headers: { ...as, cookie: '' } })).status, 401);
  assert.equal((await ask(ports.home, '/api/device/open', { method: 'POST', body: { folder: '/' }, headers: { ...as, origin: 'http://evil.example', 'content-type': 'application/json' } })).status, 403);
  for (const name of readdirSync(dataDir)) if (name.endsWith('.json')) assert.ok(!readFileSync(join(dataDir, name), 'utf8').includes(key));
  await close();
  const next = await boot(t, dataDir);
  assert.notEqual(next.key, key);
  assert.equal(next.origin, origin);
  assert.equal((await ask(next.ports.home, '/api/projects', { headers: as })).status, 403);
});

test('the server on the device takes another port when its port is in use', { timeout: 60_000 }, async (t) => {
  const dataDir = folder(t);
  const first = await boot(t, dataDir);
  const second = await boot(t, folder(t));
  await second.close();
  writeFileSync(join(second.dataDir, 'ports.json'), JSON.stringify(first.ports));
  const third = await boot(t, second.dataDir);
  assert.notEqual(third.ports.home, first.ports.home);
  assert.deepEqual(await third.talks(), []);
});

test('the server on the device starts when each port that is closed is taken by another process', { timeout: 60_000 }, async (t) => {
  const { close } = Server.prototype;
  const thieves = [];
  Server.prototype.close = function (done) {
    const port = this.address()?.port;
    return close.call(this, () => {
      const thief = createServer();
      thieves.push(thief);
      thief.once('error', () => done?.());
      thief.listen(port, '127.0.0.1', () => done?.());
    });
  };
  let started;
  try {
    started = await boot(t);
  } finally {
    Server.prototype.close = close;
    for (const thief of thieves) thief.close();
  }
  assert.deepEqual(await started.talks(), []);
  assert.deepEqual(JSON.parse(readFileSync(join(started.dataDir, 'ports.json'), 'utf8')), started.ports);
  await started.close();
  assert.deepEqual((await boot(t, started.dataDir)).ports, started.ports);
});

test('a web server has no routes and no fields of the device', { timeout: 60_000 }, async (t) => {
  const { startAppServer } = await import('../server/http.ts');
  const dataDir = folder(t);
  const running = await startAppServer(loadConfig({}, { port: 0, host: '127.0.0.1', repoRoot: REPO_ROOT, dataDir, devAuth: true, secureCookies: false, idleEvictMs: 0 }), { log: () => {} });
  atEnd(t, () => running.close());
  const own = { origin: running.url, 'x-slides-app': '1', 'content-type': 'application/json' };
  const login = await ask(running.port, '/api/auth/dev-login', { method: 'POST', headers: own, body: { login: 'ann', isOrgMember: true } });
  const cookie = login.headers['set-cookie'].find((c) => c.startsWith('slides_session=')).split(';')[0];
  const { id } = (await ask(running.port, '/api/projects', { method: 'POST', headers: { ...own, cookie }, body: { title: 'Web' } })).data.project;
  for (const [method, path] of [['GET', '/api/device'], ['GET', `/api/projects/${id}/git`], ['PATCH', '/api/device'], ['POST', '/api/device/open'], ['POST', `/api/projects/${id}/move`]])
    assert.equal((await ask(running.port, path, { method, headers: { ...own, cookie }, body: method === 'GET' ? undefined : { folder: dirname(dataDir), to: dataDir } })).status, 404, path);
  assert.equal('folder' in (await ask(running.port, '/api/projects', { headers: { cookie } })).data.projects[0], false);
});

test('a folder in the home folder is displayed with ~, and another one with its whole path', { skip: process.platform === 'win32' }, (t) => {
  const before = process.env.HOME;
  t.after(() => void (process.env.HOME = before));
  process.env.HOME = '/home/ann';
  assert.deepEqual(['/home/ann/Talks/Low Energy', '/home/anna/Talks', '/home/ann'].map(shownPath), ['~/Talks/Low Energy', '/home/anna/Talks', '/home/ann']);
});
