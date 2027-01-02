import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs, {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { personIdOf } from '../../src/edit/people.ts';
import { Device } from '../server/device.ts';
import { findGit } from '../server/device-git.ts';
import { gitEnv, useGit } from '../server/git.ts';
import { computer, program } from './helpers/computer.mjs';
import { boot, folder, releases, talkIn } from './helpers/device.mjs';

const TIME = { timeout: 120_000 };
const MINUTE = 60_000;
const rename = fs.renameSync;
process.env.TZ = 'America/New_York';
const START = new Date(2027, 0, 4, 14).getTime();
const AUTO = 'Auto-Backup (2027-01-04 14:00)';

const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

async function device(t, { inside = false, ...options } = {}) {
  const on = computer(t, inside ? { git: false } : options);
  if (inside) on.insideApp();
  const started = await boot(t);
  const on_ = (id) => {
    const api = (path, body) => (body === undefined ? started.app.get(`/api/projects/${id}/${path}`) : started.app.post(`/api/projects/${id}/${path}`, body));
    const good = async (path, body) => {
      const res = await api(path, body);
      assert.equal(res.status, 200, res.text);
      return res.data;
    };
    return { id, api, good };
  };
  const tick = (minutes = 0) => started.running.gitAutoBackup.tick(START + minutes * MINUTE);
  const open = async (dir) => {
    const res = await started.app.post('/api/device/open', { folder: dir });
    assert.equal(res.status, 200, res.text);
    return on_(res.data.id);
  };
  const marks = async (again = false) => (await started.app.get(`/api/device/saved${again ? '?again' : ''}`)).data;
  const mark = async (id) => {
    started.running.gitAutoBackup.changed(id);
    return (await marks())[id];
  };
  return { ...on, ...started, tick, open, marks, mark, talkOf: on_ };
}

async function connected(t, { commit = true, ...options } = {}) {
  const on = await device(t, options);
  const remote = on.remote('ann/talk');
  const made = await on.create('Low Energy');
  const talk = { ...on.talkOf(made.id), dir: made.folder, made };
  const link = await talk.good('git/link', { repo: 'ann/talk' });
  const git = (...args) => on.git(talk.dir, ...args);
  const head = () => git('rev-parse', 'HEAD');
  const write = (name, text) => writeFileSync(join(talk.dir, name), text);
  const pushed = (format = '%H') => on.git(remote, 'log', '-1', `--format=${format}`, 'main');
  const peer = () => {
    const dir = join(on.root, 'peer');
    on.git(on.root, 'clone', '-q', remote, dir);
    on.git(dir, 'config', 'user.name', 'Ben');
    on.git(dir, 'config', 'user.email', 'ben@example.com');
    return dir;
  };
  if (commit) await talk.good('git/commit', { message: 'First', sync: true });
  return { ...on, ...talk, link, remote, git, head, write, pushed, peer, gitOn: on.git };
}

const names = (text) => text.split('\n').filter(Boolean);

test('the first git that works and is recent is taken from the PATH of the login shell, with the environment of this shell', TIME, async (t) => {
  const on = computer(t);
  const places = ['old', 'broken', 'empty', 'bin', 'later'].map((name) => join(on.root, name));
  program(join(places[0], 'git'), `echo 'git version 2.37.9'`);
  program(join(places[1], 'git'), 'exit 1');
  program(join(places[4], 'git'), `echo 'git version 9.0.0'`);
  program(
    process.env.SHELL,
    `echo 'Welcome'`,
    `exec /usr/bin/env -i HOME='${on.home}' PATH='${['', 'relative', ...places].join(':')}' GIT_DIR=/a GIT_WORK_TREE=/b GIT_INDEX_FILE=/c MANY='a\nb=c' /bin/sh -c "$2; echo Bye"`,
  );
  const found = await findGit();
  assert.equal(found.file, join(on.bin, 'git'));
  assert.deepEqual([found.env.HOME, found.env.MANY, found.env.USER], [on.home, 'a\nb=c', undefined]);
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) assert.ok(!(name in found.env), name);
  for (const place of places.slice(3)) rmSync(place, { recursive: true });
  assert.equal(await findGit(), null);
});

test('on macOS the developer tools are looked for, and the git of Apple that opens the install dialog is never run', TIME, async (t) => {
  const on = computer(t, { git: false });
  const ran = join(on.root, 'ran');
  const apple = program(join(on.root, 'usr', 'bin', 'git'), `echo ran >> '${ran}'`, `echo 'git version 2.50.0'`);
  mkdirSync(join(on.root, 'linked'));
  symlinkSync(apple, join(on.root, 'linked', 'git'));
  const own = program(join(on.root, 'own', 'git'), `echo 'git version 2.50.0'`);
  const tools = join(on.root, 'tools');
  const xcodeSelect = join(on.root, 'xcode-select');
  const mac = { platform: 'darwin', apple, xcodeSelect };
  const shell = (...parts) => program(process.env.SHELL, `exec /usr/bin/env -i PATH='${parts.map((part) => join(on.root, part)).join(':')}' /bin/sh -c "$2"`);
  const from = process.cwd();
  process.chdir(on.root);
  t.after(() => process.chdir(from));

  shell('linked', 'usr/bin');
  assert.equal(await findGit(mac), null);
  program(xcodeSelect, 'echo "no developer tools were found" >&2', 'exit 2');
  assert.equal(await findGit(mac), null);
  program(xcodeSelect, `[ "$*" = -p ] && echo '${tools}'`);
  assert.equal(await findGit(mac), null);
  program(join(tools, 'usr', 'bin', 'git'), `echo 'git version 2.50.0 (Apple Git-1)'`);
  assert.equal((await findGit(mac)).file, join(tools, 'usr', 'bin', 'git'));
  program(xcodeSelect, 'exit 2');
  shell('linked', 'usr/bin', 'own');
  assert.equal((await findGit(mac)).file, own);
  assert.equal(existsSync(ran), false);
});

test('a login shell that does not end is ended with what it started, and git is then run without its environment', TIME, async (t) => {
  const on = computer(t, { git: false });
  const pids = join(on.root, 'pids');
  program(process.env.SHELL, `/bin/sleep 60 & echo $! >> '${pids}'`, `echo $$ >> '${pids}'`, 'wait');
  const path = process.env.PATH;
  process.env.PATH = join(on.root, 'own');
  t.after(() => void (process.env.PATH = path));
  const own = program(join(on.root, 'own', 'git'), `echo 'git version 2.50.0'`);
  assert.equal((await findGit({ limit: 500 })).file, own);
  const started = names(readFileSync(pids, 'utf8')).map(Number);
  assert.equal(started.length, 2);
  for (let i = 0; i < 100 && started.some(alive); i++) await wait(50);
  assert.deepEqual(started.filter(alive), []);
});

test('the environment of a login shell is taken at once, also when a program that it started goes on', TIME, async (t) => {
  const on = computer(t);
  const shell = readFileSync(process.env.SHELL, 'utf8').split('\n').slice(1);
  program(process.env.SHELL, `(while [ -d '${on.root}' ]; do /bin/sleep 0.1; done) &`, ...shell);
  const pipes = () => process.getActiveResourcesInfo().filter((name) => name === 'PipeWrap').length;
  const before = pipes();
  const found = await findGit({ limit: 20_000 });
  assert.equal(found.env.FROM_LOGIN_SHELL, 'yes');
  assert.ok(await until(() => pipes() === before, 5000), 'the app still waits for the output of the program');
});

test('a login shell that ends at the same moment as the time for it is no error', TIME, async (t) => {
  computer(t);
  program(process.env.SHELL, 'exec /bin/sleep 0.1');
  const found = findGit({ limit: 300 });
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600);
  assert.notEqual(await found, null);
});

test('git is chosen once, when it is first asked for, and never while a talk is made and opened', TIME, async (t) => {
  const on = await device(t);
  const made = await on.create('Low Energy');
  const opened = await on.open(talkIn(on.home, 'mine'));
  for (const id of [made.id, opened.id]) {
    const talk = on.talkOf(id);
    await talk.good('files');
    await talk.good('slides');
  }
  await on.tick();
  assert.deepEqual([on.shells(), on.calls()], [0, []]);
  assert.deepEqual(await Promise.all([made, opened].map(({ id }) => on.talkOf(id).good('git'))), [{ git: true }, { git: true }]);
  await on.talkOf(made.id).good('git/status');
  assert.equal(on.shells(), 1);
});

test('without a git the app has no git, and the talks are as before', TIME, async (t) => {
  const on = await device(t, { git: false });
  const made = await on.create('Low Energy');
  const talk = on.talkOf(made.id);
  assert.deepEqual(await talk.good('git'), { git: false });
  for (const path of ['status', 'log', 'branches']) assert.equal((await talk.api(`git/${path}`)).status, 404, path);
  for (const path of ['link', 'commit']) assert.equal((await talk.api(`git/${path}`, { repo: 'ann/talk', sync: true })).status, 404, path);
  await on.running.store.setGitBinding(made.id, { repo: 'ann/talk', branch: 'main', minutes: 5 });
  assert.deepEqual(await on.tick(), []);
  assert.equal(existsSync(join(made.folder, '.git')), false);
  assert.equal((await talk.good('files')).git, null);
});

test('a talk is connected with every 15 min and is committed and pushed as the person, without an access of the app', TIME, async (t) => {
  const on = await connected(t, { commit: false });
  appendFileSync(join(on.home, '.gitconfig'), '[init]\n\tdefaultRefFormat = reftable\n\tdefaultObjectFormat = sha256\n');
  assert.deepEqual([on.link.githubRepo, on.link.githubBranch, on.link.autoBackupMinutes], ['ann/talk', 'main', 15]);
  assert.equal(on.git('config', '--get', 'remote.origin.url'), 'https://github.com/ann/talk.git');
  const before = await on.good('git/status?fetch=1');
  assert.deepEqual([before.fetchError, before.githubUrl, before.autoBackupMinutes], [null, 'https://github.com/ann/talk', 15]);
  const done = await on.good('git/commit', { message: 'Outline', sync: true });
  assert.deepEqual([done.commit.committed, done.pushed, done.status.dirty, done.status.ahead], [true, true, false, 0]);
  assert.equal(on.pushed('%an <%ae> | %cn <%ce> | %B'), 'Ann Lee <ann@example.com> | Ann Lee <ann@example.com> | Outline');
  const { commits } = await on.good('git/log');
  assert.deepEqual(
    commits.map((c) => [c.authorName, c.subject, c.auto, c.pushed]),
    [['Ann Lee', 'Outline', false, true]],
  );
  assert.deepEqual(await on.good('git/repositories?q='), { owner: '', repositories: [] });
  assert.deepEqual(await on.good('git/branches'), { branches: ['main'] });
  assert.equal((await on.good('files')).git, null);
  assert.equal((await on.good('git/unlink', {})).githubRepo, null);
  assert.deepEqual(await on.good('git/status').then((s) => [s.githubRepo, s.autoBackupMinutes]), [null, 0]);
});

test('a talk is connected with the value of Auto-Backup in the settings, and the talks before keep theirs', TIME, async (t) => {
  const on = await device(t);
  const talks = [];
  for (const autoBackupMinutes of [60, 0]) {
    assert.equal((await on.app.patch('/api/device', { autoBackupMinutes })).status, 200);
    on.remote(`ann/every-${autoBackupMinutes}`);
    talks.push(on.talkOf((await on.create(`Every ${autoBackupMinutes}`)).id));
    await talks.at(-1).good('git/link', { repo: `ann/every-${autoBackupMinutes}` });
  }
  assert.deepEqual(await Promise.all(talks.map(async (talk) => (await talk.good('git/status')).autoBackupMinutes)), [60, 0]);
});

test('a repository that the app makes can be read by an older git', TIME, async (t) => {
  const on = await device(t);
  appendFileSync(join(on.home, '.gitconfig'), '[init]\n\tdefaultRefFormat = reftable\n\tdefaultObjectFormat = sha256\n');
  on.remote('ann/talk');
  const [first, second] = [await on.create('First'), await on.create('Second')];
  await on.talkOf(first.id).good('git/link', { repo: 'ann/talk' });
  await on.talkOf(second.id).good('git/commit', { message: 'Outline' });
  for (const { folder: dir } of [first, second]) {
    assert.ok(existsSync(join(dir, '.git', 'refs', 'heads')));
    assert.doesNotMatch(readFileSync(join(dir, '.git', 'config'), 'utf8'), /extensions|repositoryformatversion = 1/);
    assert.equal(on.git(dir, 'rev-parse', '--show-object-format'), 'sha1');
  }
});

async function cloning(t, options) {
  const on = await device(t, options);
  const remote = on.remote('ann/orbits');
  const place = folder(t);
  const push = (meta, { deck = true } = {}) => {
    const dir = join(on.root, 'made');
    rmSync(dir, { recursive: true, force: true });
    on.git(on.root, 'clone', '-q', remote, dir);
    if (deck) talkIn(on.root, 'made', meta);
    writeFileSync(join(dir, '.gitignore'), '/theme/\n/brand/\n.session/\n');
    on.git(dir, 'add', '-A');
    on.git(dir, 'commit', '-q', '-m', 'First');
    on.git(dir, 'push', '-q', 'origin', 'HEAD:main');
  };
  const clone = (repo = 'ann/orbits', to = place) => on.app.post('/api/device/clone', { repo, folder: to });
  return { ...on, remote, place, push, clone };
}

test('a repository is cloned into a folder with its name, and is opened as a talk that is connected', TIME, async (t) => {
  const on = await cloning(t);
  on.push();
  appendFileSync(join(on.home, '.gitconfig'), '[clone]\n\tdefaultRemoteName = upstream\n');
  const res = await on.clone();
  assert.equal(res.status, 200, res.text);
  const dir = join(on.place, 'orbits');
  const [talk] = await on.talks();
  assert.deepEqual([talk.id, talk.title, talk.folder], [res.data.id, 'From the page', dir]);
  const status = await on.talkOf(talk.id).good('git/status?fetch=1');
  assert.deepEqual([status.githubRepo, status.githubBranch, status.fetchError, status.autoBackupMinutes], ['ann/orbits', 'main', null, 15]);
  assert.deepEqual([status.status.dirty, status.status.ahead, status.status.behind], [false, 0, 0]);
  assert.equal(on.git(dir, 'config', '--get', 'remote.origin.url'), 'https://github.com/ann/orbits.git');
});

for (const [minutes, mayPush] of [
  [5, true],
  [5, false],
  [0, true],
])
  test(`a cloned talk has the Auto-Backup of Settings (${minutes}), ${mayPush ? 'with' : 'without'} the right to push`, TIME, async (t) => {
    const on = await cloning(t);
    on.push();
    assert.equal((await on.app.patch('/api/device', { autoBackupMinutes: minutes })).status, 200);
    const talk = on.talkOf((await on.clone()).data.id);
    assert.equal((await talk.good('git/status')).autoBackupMinutes, minutes);
    if (!mayPush) refuse(on);
    writeFileSync(join(on.place, 'orbits', 'notes.txt'), 'one\n');
    await on.tick();
    const pushed = on.git(on.remote, 'log', '-1', '--format=%s', 'main');
    assert.equal(/^Auto-Backup/.test(pushed), minutes > 0 && mayPush, pushed);
    assert.equal(!!(await talk.good('git/status')).backupError, !mayPush);
  });

for (const [what, track] of [
  ['a link', (on, dir) => symlinkSync(join(on.root, 'outside'), join(dir, '.session'))],
  ['files', (on, dir) => (mkdirSync(join(dir, '.session')), writeFileSync(join(dir, '.session', 'history.jsonl'), 'theirs\n'))],
])
  test(`a repository that tracks .session as ${what} is not cloned, and nothing is written`, TIME, async (t) => {
    const on = await cloning(t);
    on.push();
    const made = join(on.root, 'made');
    const outside = join(on.root, 'outside');
    mkdirSync(outside);
    track(on, made);
    on.git(made, 'add', '-f', '.session');
    on.git(made, 'commit', '-qm', 'Session');
    on.git(made, 'push', '-q', 'origin', 'HEAD:main');
    const res = await on.clone();
    assert.deepEqual(
      [res.status, res.data.error],
      [422, `the remote branch was not taken, since it contains .session${what === 'files' ? '/history.jsonl' : ''} (reserved for the server)`],
    );
    assert.deepEqual([readdirSync(on.place), await on.talks(), readdirSync(outside)], [[], [], []]);
  });

test('of two clones into the same folder at once, one is opened and the other one is refused', TIME, async (t) => {
  const on = await cloning(t);
  on.push();
  const both = await Promise.all([on.clone(), on.clone()]);
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 409]);
  const [talk, ...more] = await on.talks();
  assert.deepEqual([talk.folder, more, existsSync(join(talk.folder, 'index.html'))], [join(on.place, 'orbits'), [], true]);
});

test('a repository that pins an older theme is cloned and opened, and its folder is as on GitHub', TIME, async (t) => {
  const { release } = releases(t);
  release('0.9.0-beta.5', { 'theme/beeson.css': 'older {}', 'brand/logo.svg': '<svg/>' });
  const on = await cloning(t);
  on.push({ kind: 'talk', title: 'Orbits', themeVersion: '0.9.0-beta.5' });
  const res = await on.clone();
  assert.equal(res.status, 200, res.text);
  assert.equal((await on.app.get(`/api/projects/${res.data.id}/theme/theme/beeson.css`)).text, 'older {}');
  assert.equal(on.git(join(on.place, 'orbits'), 'status', '--porcelain', '--ignored').replace('!! .session/', ''), '');
});

test('a repository that cannot be opened as a talk leaves no folder, and a folder that is there is not changed', TIME, async (t) => {
  releases(t);
  const on = await cloning(t);
  const refused = async (status, error, ...args) => {
    const res = await on.clone(...args);
    assert.deepEqual([res.status, error.test(res.data.error)], [status, true], res.text);
  };
  await refused(400, /^orbits is not a talk$/);
  on.push(null, { deck: false });
  await refused(400, /^orbits is not a talk$/);
  on.push({ kind: 'talk', title: 'Orbits', themeVersion: '99.0.0' });
  await refused(400, /theme 99\.0\.0/);
  await refused(500, /ann\/missing/, 'ann/missing');
  for (const repo of ['orbits', '--upload-pack=x/y', 'ann/..', '/etc/passwd', 'file:///etc/x']) await refused(400, /repository/, repo);
  await refused(404, /was not found/, 'ann/orbits', join(on.place, 'missing'));
  assert.deepEqual([readdirSync(on.place), await on.talks()], [[], []]);
  mkdirSync(join(on.place, 'orbits'));
  writeFileSync(join(on.place, 'orbits', 'notes.txt'), 'mine');
  await refused(409, /already has a folder orbits/);
  assert.deepEqual(readdirSync(join(on.place, 'orbits')), ['notes.txt']);
});

for (const ended of ['the person cancels', 'the app is quit'])
  test(`when ${ended} while a repository is cloned, git is ended and no folder is left`, TIME, async (t) => {
    const on = await cloning(t);
    on.push({ kind: 'talk', title: 'Orbits' });
    const pid = join(on.root, 'pid');
    program(
      join(on.bin, 'git'),
      `case " $* " in *" clone "*) /bin/sleep 60 & echo $! $$ > '${pid}'; touch '${join(on.place, 'orbits', 'part')}'; exec /bin/sleep 60;; esac`,
      `exec '${on.GIT}' "$@"`,
    );
    const body = JSON.stringify({ repo: 'ann/orbits', folder: on.place });
    const headers = { ...on.as, origin: on.origin, 'x-slides-app': '1', 'content-type': 'application/json' };
    const asked = request({ host: '127.0.0.1', port: on.ports.home, path: '/api/device/clone', method: 'POST', headers }).on('error', () => {});
    asked.end(body);
    for (let i = 0; i < 200 && !existsSync(join(on.place, 'orbits', 'part')); i++) await wait(50);
    assert.ok(existsSync(join(on.place, 'orbits', 'part')));
    if (ended === 'the person cancels') asked.destroy();
    else await on.close();
    for (let i = 0; i < 100 && ended === 'the person cancels' && existsSync(join(on.place, 'orbits')); i++) await wait(50);
    assert.deepEqual(readdirSync(on.place), []);
    assert.deepEqual(readFileSync(pid, 'utf8').split(' ').map(Number).filter(alive), []);
  });

test('without a git no repository is cloned', TIME, async (t) => {
  const on = await cloning(t, { git: false });
  const res = await on.clone();
  assert.deepEqual([res.status, res.data.error, readdirSync(on.place)], [404, 'git was not found', []]);
});

async function silent(t, on) {
  const reached = [];
  const server = createServer((socket) => {
    reached.push(socket);
    socket.on('error', () => {});
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    for (const socket of reached) socket.destroy();
    server.close();
  });
  appendFileSync(join(on.home, '.gitconfig'), `[url "http://127.0.0.1:${server.address().port}/"]\n\tinsteadOf = https://github.com/silent/\n`);
  return reached;
}

const until = async (what, limit = 30_000) => {
  for (const end = Date.now() + limit; Date.now() < end; await wait(50)) if (await what()) return true;
  return false;
};

test('a repository that never answers does not stop the backup of another talk, and the app ends without waiting for it', TIME, async (t) => {
  const on = await device(t, { variables: { GIT_HTTP_LOW_SPEED_TIME: '600' } });
  const reached = await silent(t, on);
  const talks = [];
  for (const name of ['stuck', 'free']) {
    on.remote(`ann/${name}`);
    const { id, folder: dir } = await on.create(name);
    await on.talkOf(id).good('git/link', { repo: `ann/${name}` });
    await on.talkOf(id).good('git/commit', { message: 'First', sync: true });
    talks.push({ id, dir, change: (text) => writeFileSync(join(dir, 'notes.txt'), text) });
  }
  const [stuck, free] = talks;
  const pushed = () => on.git(free.dir, 'ls-remote', 'origin', 'main').split('\t')[0] === on.git(free.dir, 'rev-parse', 'HEAD');
  on.git(stuck.dir, 'remote', 'set-url', 'origin', 'https://github.com/silent/talk.git');
  for (const talk of talks) talk.change('one\n');
  const pid = join(on.root, 'pid');
  program(join(on.root, 'before'), `case "$PWD $*" in *stuck*' fetch '* | *stuck*' push '*) /bin/sleep 60 & echo $! > '${pid}';; esac`);
  let ended = false;
  const first = on.tick().finally(() => (ended = true));
  assert.ok(await until(() => reached.length && on.git(free.dir, 'status', '--porcelain') === '' && pushed()));
  free.change('two\n');
  assert.ok(await until(async () => (await on.tick(15)).join() === free.id));
  assert.deepEqual([pushed(), on.git(free.dir, 'show', 'HEAD:notes.txt'), ended, reached.length], [true, 'two', false, 1]);
  const closed = Date.now();
  await on.close();
  await first;
  assert.ok(Date.now() - closed < 10_000, `the app ended after ${Date.now() - closed} ms`);
  assert.ok(await until(() => !alive(Number(readFileSync(pid, 'utf8'))), 10_000), 'a program of git is still running after the end of the app');
  assert.deepEqual([on.git(stuck.dir, 'log', '-1', '--format=%s'), on.git(stuck.dir, 'status', '--porcelain')], [AUTO, '']);
});

test('a fetch by hand is ended with the app', TIME, async (t) => {
  const on = await device(t, { variables: { GIT_HTTP_LOW_SPEED_TIME: '600' } });
  const reached = await silent(t, on);
  on.remote('ann/talk');
  const { id, folder: dir } = await on.create('Low Energy');
  await on.talkOf(id).good('git/link', { repo: 'ann/talk' });
  on.git(dir, 'remote', 'set-url', 'origin', 'https://github.com/silent/talk.git');
  const fetched = on
    .talkOf(id)
    .api('git/status?fetch=1')
    .catch(() => {});
  assert.ok(await until(() => reached.length));
  reached[0].resume();
  await on.close();
  await fetched;
  assert.ok(await until(() => reached[0].destroyed, 5000), 'git goes on after the app has ended');
});

test('a fetch, a push, and a list of the branches end when nothing arrives', TIME, async (t) => {
  const on = await connected(t);
  const reached = await silent(t, on);
  for (const git of [await findGit(), null]) {
    useGit(git, { has: () => true, add() {} });
    assert.deepEqual([gitEnv().GIT_HTTP_LOW_SPEED_LIMIT, gitEnv().GIT_HTTP_LOW_SPEED_TIME], ['1', '30']);
  }
  const { env, ...git } = await findGit();
  useGit({ ...git, env: { ...env, GIT_HTTP_LOW_SPEED_TIME: '1' } }, { has: () => true, add() {} });
  const slow = /transferred the last 1 seconds/;
  on.git('remote', 'set-url', 'origin', 'https://github.com/silent/talk.git');
  const { fetchError, offline } = await on.good('git/status?fetch=1');
  assert.match(fetchError, slow);
  assert.equal(offline, false);
  on.write('notes.txt', 'one\n');
  await on.good('git/commit', { message: 'One' });
  assert.match((await on.api('git/push', {})).data.error, slow);
  assert.match((await on.api('git/branches')).data.error, slow);
  const other = on.talkOf((await on.create('Other')).id);
  assert.match((await other.api('git/link', { repo: 'silent/talk' })).data.error, slow);
  assert.equal(reached.length >= 4, true);
});

test('a connection of ssh ends when nothing arrives, with the command of the person, and another program is run as it is', TIME, async (t) => {
  const on = await connected(t);
  const log = join(on.root, 'ssh.log');
  const ssh = (name) =>
    program(
      join(on.root, name, 'ssh'),
      `echo "${name}" >> '${log}'`,
      `/usr/bin/ssh -F none -G "$@" | grep -E '^(port|connecttimeout|serveralive.*) ' >> '${log}'`,
      'exit 1',
    );
  const other = program(join(on.root, 'plink'), `printf '%s\\n' plink "$@" >> '${log}'`, 'exit 1');
  program(join(on.bin, 'ssh'), `exec '${ssh('path')}' "$@"`);
  const { env, ...git } = await findGit();
  const ends = ['port 22', 'serveralivecountmax 3', 'serveraliveinterval 10', 'connecttimeout 30'];
  on.git('remote', 'set-url', 'origin', 'git@example.org:ann/talk.git');
  const seen = async (variables = {}) => {
    useGit({ ...git, env: { ...env, ...variables } }, { has: () => true, add() {} });
    rmSync(log, { force: true });
    assert.match((await on.good('git/status?fetch=1')).fetchError, /git fetch failed/);
    return names(readFileSync(log, 'utf8'));
  };
  const at = (name, port = 22) => [name, `port ${port}`, ...ends.slice(1)].sort();
  assert.deepEqual((await seen()).sort(), at('path'));
  assert.deepEqual(
    (await seen({ GIT_SSH: other })).filter((line) => /plink|=/.test(line)),
    ['plink'],
  );
  on.git('config', 'core.sshCommand', `'${ssh('of the folder')}' -p 2222`);
  assert.deepEqual((await seen({ GIT_SSH: other })).sort(), at('of the folder', 2222));
  assert.deepEqual((await seen({ GIT_SSH_COMMAND: `${ssh('chosen')} -p 2223` })).sort(), at('chosen', 2223));
  on.git('config', 'core.sshCommand', `${other} -x`);
  assert.deepEqual(
    (await seen()).filter((line) => /plink|=|-x/.test(line)),
    ['plink', '-x'],
  );
});

const refuse = (on) => program(join(on.remote, 'hooks', 'pre-receive'), 'echo "this branch is protected" >&2', 'exit 1');

test('the error of a backup is displayed until a backup succeeds or the person has synced', TIME, async (t) => {
  const on = await connected(t);
  const shown = async () => (await on.good('git/status')).backupError;
  const hook = refuse(on);
  on.write('notes.txt', 'one\n');
  await on.tick();
  assert.match(await shown(), /^git push failed: [^]*this branch is protected[^]*pre-receive hook declined/);
  rmSync(hook);
  assert.deepEqual([await on.tick(15), await shown()], [[on.id], null]);
  refuse(on);
  on.write('notes.txt', 'two\n');
  await on.tick(30);
  rmSync(hook);
  assert.ok(await shown());
  await on.good('git/commit', { message: 'By hand', sync: true });
  assert.equal(await shown(), null);
  on.write('notes.txt', 'three\n');
  assert.equal(await shown(), null);
});

test('the listing says which talks are on GitHub without running git, with the last known state of each one', TIME, async (t) => {
  const on = await connected(t);
  const other = await on.create('Other');
  const theirs = folder(t);
  cpSync(on.dir, theirs, { recursive: true });
  const opened = await on.open(theirs);
  const listed = async () => Object.fromEntries((await on.app.get('/api/projects')).data.projects.map((p) => [p.id, [p.githubRepo ?? null, p.saved ?? null]]));
  on.forget();
  assert.deepEqual([await listed(), on.calls()], [{ [on.id]: ['ann/talk', null], [other.id]: [null, null], [opened.id]: [null, null] }, []]);
  assert.deepEqual(await on.marks(), { [on.id]: 'saved' });
  on.forget();
  assert.deepEqual([(await listed())[on.id], on.calls()], [['ann/talk', 'saved'], []]);
  for (const [change, repo] of [
    [['set-url', 'origin', 'https://example.com/ann/talk.git'], null],
    [['set-url', 'origin', 'git@github.com:ann/talk.git'], 'ann/talk'],
    [['rename', 'origin', 'upstream'], null],
    [['add', 'origin', 'https://github.com/ann/fork.git'], 'ann/fork'],
  ]) {
    on.git('remote', ...change);
    assert.equal((await listed())[on.id][0], repo, change.join(' '));
  }
});

test('the states of the talks are read with one process of git for each one, and again only after 30 s or a change by the app', TIME, async (t) => {
  const on = await device(t);
  const ids = [];
  for (const name of ['halo', 'lunar', 'solar']) {
    const { id } = await on.create(name);
    on.remote(`ann/${name}`);
    await on.talkOf(id).good('git/link', { repo: `ann/${name}` });
    await on.talkOf(id).good('git/commit', { message: 'First', sync: true });
    ids.push(id);
  }
  const folders = Object.fromEntries((await on.talks()).map((talk) => [talk.id, talk.folder]));
  const clock = Date.now.bind(Date);
  let later = 0;
  t.mock.method(Date, 'now', () => clock() + later);
  const read = async (again) => {
    on.forget();
    const marks = await on.marks(again);
    const calls = on.calls();
    assert.deepEqual(
      calls.filter(({ args }) => !args.includes('status')),
      [],
    );
    return [ids.map((id) => marks[id]), calls.length];
  };
  assert.deepEqual(await read(), [['saved', 'saved', 'saved'], 3]);
  assert.deepEqual(await read(), [['saved', 'saved', 'saved'], 0]);
  writeFileSync(join(folders[ids[0]], 'notes.txt'), 'one\n');
  assert.deepEqual(await read(), [['saved', 'saved', 'saved'], 0]);
  assert.equal((await on.app.patch(`/api/projects/${ids[0]}`, { title: 'Halo Orbits' })).status, 200);
  assert.deepEqual(await read(), [['unsaved', 'saved', 'saved'], 1]);
  later += 31_000;
  assert.deepEqual(await read(true), [['unsaved', 'saved', 'saved'], 1]);
  assert.deepEqual(await read(), [['unsaved', 'saved', 'saved'], 2]);
  on.git(folders[ids[0]], 'config', 'branch.main.remote', 'elsewhere');
  on.git(folders[ids[0]], 'config', 'branch.main.merge', 'refs/heads/main');
  later += 31_000;
  assert.deepEqual(await read(), [['unsaved', 'saved', 'saved'], 3]);
  await on.tick();
  assert.deepEqual(await read(), [['saved', 'saved', 'saved'], 3]);
  await Promise.all([on.marks(), on.marks()]);
  later += 31_000;
  on.forget();
  await Promise.all([on.marks(), on.marks()]);
  assert.equal(on.calls().length, 3);
});

test('what was typed a moment before is in the state of the talk', TIME, async (t) => {
  const on = await connected(t);
  assert.equal(await on.mark(on.id), 'saved');
  await on.running.pool.lease(on.id, 'talk', on.made.themeVersion, async (session) => {
    const at = session.authority.text.indexOf('Low Energy');
    assert.equal(session.authority.enter([{ start: at, end: at + 10, text: 'Typed' }], 'p').answer.ok, true);
    assert.deepEqual(await on.marks(), { [on.id]: 'unsaved' });
  });
});

test('a talk is being saved only while a backup or a push runs or is scheduled', TIME, async (t) => {
  const on = await connected(t);
  const mark = () => on.mark(on.id);
  on.write('notes.txt', 'one\n');
  assert.equal(await mark(), 'unsaved', 'before the first backup after a start');
  const during = async (command, run) => {
    const [reached, go] = ['reached', 'go'].map((name) => join(on.root, name));
    for (const file of [reached, go]) rmSync(file, { force: true });
    on.justBefore(command, `touch '${reached}'`, `while [ -d '${on.root}' ] && [ ! -e '${go}' ]; do /bin/sleep 0.05; done`);
    const running = run();
    assert.ok(await until(() => existsSync(reached)), command);
    const now = await mark();
    writeFileSync(go, '');
    await running;
    return now;
  };
  assert.equal(await during('push', () => on.tick()), 'waiting');
  assert.equal(await mark(), 'saved');
  on.write('notes.txt', 'two\n');
  assert.equal(await mark(), 'waiting', 'scheduled');
  const hook = refuse(on);
  await on.tick(15);
  assert.equal(await mark(), 'failed');
  rmSync(hook);
  await on.tick(30);
  assert.equal(await mark(), 'saved');
  await on.good('git/link', { repo: 'ann/talk', autoBackupMinutes: 0 });
  on.write('notes.txt', 'three\n');
  assert.equal(await mark(), 'unsaved', 'No Backups');
  assert.equal(await during('push', () => on.good('git/commit', { message: 'By hand', sync: true })), 'waiting');
  assert.equal(await mark(), 'saved');
  on.git('commit', '-q', '--allow-empty', '-m', 'In a terminal');
  assert.equal(await mark(), 'unsaved');
  assert.equal(await during('push', () => on.good('git/push', {})), 'waiting');
  assert.equal(await mark(), 'saved');
  await on.good('git/link', { repo: 'ann/talk', autoBackupMinutes: 15 });
  on.git('switch', '-qc', 'topic');
  on.git('commit', '-q', '--allow-empty', '-m', 'In a terminal');
  on.git('push', '-q', '-u', 'origin', 'topic');
  assert.equal(await mark(), 'saved');
  const peer = on.peer();
  on.gitOn(peer, 'switch', '-q', 'topic');
  writeFileSync(join(peer, 'notes.txt'), 'of Ben\n');
  on.gitOn(peer, 'commit', '-qam', 'Of Ben');
  on.gitOn(peer, 'push', '-q');
  on.write('notes.txt', 'of Ann\n');
  await on.tick(45);
  assert.equal(await mark(), 'failed', 'a conflict');
});

test('the error of a backup belongs to its repository', TIME, async (t) => {
  const on = await connected(t);
  const shown = async () => (await on.good('git/status')).backupError;
  refuse(on);
  on.write('notes.txt', 'one\n');
  await on.tick();
  await on.good('git/link', { repo: 'ann/talk', autoBackupMinutes: 5 });
  assert.ok(await shown());
  on.gitOn(on.root, 'init', '-q', '--bare', join(on.remotes, 'ann', 'other.git'));
  await on.good('git/link', { repo: 'ann/other' });
  assert.equal(await shown(), null);
});

test('a backup without a network is no error', TIME, async (t) => {
  const on = await connected(t);
  refuse(on);
  on.write('notes.txt', 'one\n');
  await on.tick();
  assert.ok((await on.good('git/status')).backupError);
  appendFileSync(join(on.home, '.gitconfig'), `[url "http://127.0.0.1:9/"]\n\tinsteadOf = https://github.com/away/\n`);
  on.git('remote', 'set-url', 'origin', 'https://github.com/away/talk.git');
  await on.tick(15);
  const status = await on.good('git/status?fetch=1');
  assert.deepEqual([status.backupError, status.offline, status.status.ahead], [null, true, 1]);
  assert.equal(await on.mark(on.id), 'unsaved');
});

test('a repository inside the talk stops the backup and a commit by hand with the message of git, and nothing is left staged', TIME, async (t) => {
  const on = await connected(t);
  const before = on.head();
  const inside = join(on.dir, 'code');
  on.write('notes.txt', 'one\n');
  mkdirSync(inside);
  on.gitOn(inside, 'init', '-q');
  writeFileSync(join(inside, 'a.txt'), 'a\n');
  let minutes = 0;
  const stops = async (message) => {
    await on.tick(minutes);
    minutes += 15;
    const { backupError } = await on.good('git/status');
    const refused = await on.api('git/commit', { message: 'By hand', sync: true });
    assert.match(backupError, message);
    assert.notEqual(refused.status, 200);
    assert.match(refused.data.error, message);
    assert.deepEqual([on.head(), names(on.git('status', '--porcelain'))], [before, ['?? code/', '?? notes.txt']]);
  };
  await stops(/^git add failed: [^]*'code\/' does not have a commit checked out/);
  on.gitOn(inside, 'add', '-A');
  on.gitOn(inside, 'commit', '-qm', 'Inside');
  await stops(/^git add failed: warning: adding embedded git repository: code$/);
  rmSync(join(inside, '.git'), { recursive: true });
  assert.deepEqual(await on.tick(minutes), [on.id]);
  assert.deepEqual([on.git('show', 'HEAD:code/a.txt'), (await on.good('git/status')).backupError], ['a', null]);
});

const LFS = (() => {
  try {
    return execFileSync('/bin/sh', ['-c', 'command -v git-lfs'], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
})();
const POINTER = /^version https:\/\/git-lfs\.github\.com\/spec\/v1\n/;
const ATTRIBUTES = '*.bin filter=lfs diff=lfs merge=lfs -text\n';

for (const inside of [false, true])
  test(
    `the files of Git LFS are uploaded by a backup and by Commit and Sync${inside ? ' with the git inside the app' : ''}, and a new clone has them`,
    { ...TIME, skip: !LFS && !process.env.CI && 'git-lfs was not found' },
    async (t) => {
      const on = await connected(t, { inside });
      symlinkSync(LFS, join(on.bin, 'git-lfs'));
      if (inside) symlinkSync('/bin/sh', join(on.bin, 'sh'));
      on.write('.gitattributes', ATTRIBUTES);
      const dir = join(on.root, 'fresh');
      const byHand = () => on.good('git/commit', { message: 'By hand', sync: true });
      for (const [text, save, message] of [
        ['one', () => on.tick(), /^Auto-Backup/],
        ['two', () => on.tick(15), /^Auto-Backup/],
        ['six', byHand, /^By hand/],
      ]) {
        const bytes = text.repeat(2000);
        on.write('data.bin', bytes);
        await save();
        assert.equal((await on.good('git/status')).backupError, null);
        assert.match(on.pushed('%s'), message);
        assert.match(on.gitOn(on.remote, 'show', 'main:data.bin'), POINTER);
        rmSync(dir, { recursive: true, force: true });
        on.gitOn(on.root, 'clone', '-q', on.remote, dir);
        on.gitOn(dir, 'lfs', 'install', '--local');
        on.gitOn(dir, 'lfs', 'pull');
        assert.equal(readFileSync(join(dir, 'data.bin'), 'utf8'), bytes);
      }
    },
  );

test('without Git LFS a repository that uses it is not backed up, and the error is displayed', TIME, async (t) => {
  const on = await connected(t);
  on.withoutLfs();
  const before = on.head();
  on.write('.gitattributes', ATTRIBUTES);
  on.write('data.bin', 'one'.repeat(2000));
  assert.deepEqual(await on.tick(), []);
  assert.deepEqual(
    [(await on.good('git/status')).backupError, on.head(), on.pushed()],
    [`git lfs failed: git: 'lfs' is not a git command. See 'git --help'.`, before, before],
  );
  for (const [path, body] of [
    ['git/commit', { message: 'By hand', sync: true }],
    ['git/commit', { message: 'By hand' }],
    ['git/push', {}],
  ])
    assert.equal((await on.api(path, body)).data.error, `git lfs failed: git: 'lfs' is not a git command. See 'git --help'.`, path);
  assert.deepEqual([on.head(), on.pushed(), on.git('diff', '--cached', '--name-only')], [before, before, '']);
  on.write('.gitattributes', '');
  assert.deepEqual([await on.tick(15), (await on.good('git/status')).backupError], [[on.id], null]);
});

test('a repository that cannot be reached is not connected, and the talk stays as it was', TIME, async (t) => {
  const on = await device(t);
  const made = await on.create('Low Energy');
  const res = await on.talkOf(made.id).api('git/link', { repo: 'ann/missing' });
  assert.equal(res.status, 500, res.text);
  assert.match(res.data.error, /ann\/missing/);
  assert.equal(existsSync(join(made.folder, '.git')), false);
  assert.equal((await on.talkOf(made.id).good('git/status')).githubRepo, null);
});

test('the repository and the branch are read from the folder, and its remote is kept as it is', TIME, async (t) => {
  const on = await device(t);
  on.remote('ann/talk');
  const { id, folder: dir } = await on.create('Low Energy');
  const talk = on.talkOf(id);
  const git = (...args) => on.git(dir, ...args);
  await talk.good('git/commit', { message: 'Mine' });
  git('switch', '-q', '-c', 'generals');
  git('remote', 'add', 'origin', 'git@github.com:ann/talk.git');
  git('push', '-q', 'origin', 'generals');
  const shown = async () => {
    const s = await talk.good('git/status?fetch=1');
    return [s.githubRepo, s.githubUrl, s.githubBranch, s.autoBackupMinutes, s.status.ahead, s.fetchError];
  };
  assert.deepEqual(await shown(), ['ann/talk', 'https://github.com/ann/talk', 'generals', 0, 0, null]);
  assert.deepEqual(await on.tick(), []);
  await talk.good('git/link', { repo: 'ann/talk', branch: 'generals', autoBackupMinutes: 5 });
  assert.equal(git('config', '--get', 'remote.origin.url'), 'git@github.com:ann/talk.git');
  git('switch', '-q', '-c', 'next');
  writeFileSync(join(dir, 'notes.txt'), 'one\n');
  assert.deepEqual(await shown(), ['ann/talk', 'https://github.com/ann/talk', 'next', 5, 1, null]);
  assert.deepEqual(await on.tick(), [talk.id]);
  assert.equal(git('ls-remote', '--heads', 'origin', 'next').split('\t')[0], git('rev-parse', 'HEAD'));
  for (const [url, name] of [
    ['https://ann:secret@example.org/group/talk.git', 'https://example.org/group/talk.git'],
    ['https://token@github.com/Ann/Talk', 'Ann/Talk'],
    ['ssh://git@ssh.github.com:443/ann/talk.git', 'ann/talk'],
  ]) {
    git('remote', 'set-url', 'origin', url);
    const { githubRepo, githubUrl } = await talk.good('git/status');
    assert.deepEqual([githubRepo, githubUrl], [name, name.startsWith('https') ? null : `https://github.com/${name}`]);
  }
  git('remote', 'set-url', 'origin', 'https://ann:secret@example.org/group/talk.git');
  assert.equal((await talk.good('git/link', { repo: 'https://example.org/group/talk.git', branch: 'next', autoBackupMinutes: 30 })).autoBackupMinutes, 30);
  assert.equal(git('config', '--get', 'remote.origin.url'), 'https://ann:secret@example.org/group/talk.git');
  git('remote', 'remove', 'origin');
  assert.deepEqual((await shown()).slice(0, 4), [null, null, 'next', 0]);
  assert.deepEqual(await on.tick(60), []);
});

test('the programs of a repository inside the talk are not run, and only its next commit is a change', TIME, async (t) => {
  const on = await connected(t);
  const inside = join(on.dir, 'code');
  const text = join(inside, 'a.txt');
  mkdirSync(inside);
  on.gitOn(inside, 'init', '-q');
  writeFileSync(join(inside, '.gitattributes'), '*.txt filter=trap\n');
  writeFileSync(text, 'a\n');
  on.gitOn(inside, 'add', '-A');
  on.gitOn(inside, 'commit', '-qm', 'Inside');
  on.git('add', 'code');
  const traps = trapped(on, (...args) => on.gitOn(inside, ...args), join(inside, '.git'));
  writeFileSync(text, 'b\n');
  const { status } = await on.good('git/status?fetch=1');
  assert.deepEqual([status.staged, status.files], [true, [{ status: 'A', path: 'code' }]]);
  await on.good('git/diff');
  assert.deepEqual([await on.tick(), traps.ran()], [[], []]);
  await on.good('git/commit', { message: 'Staged', sync: true });
  assert.deepEqual([on.pushed(), (await on.good('git/status')).status.files, (await on.good('git/diff')).diff, await on.tick(15)], [on.head(), [], '', []]);
  on.write('notes.txt', 'one\n');
  assert.deepEqual(await on.tick(30), [on.id]);
  on.gitOn(inside, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'filter.trap.clean=cat', 'commit', '-qam', 'Next');
  writeFileSync(text, 'c\n');
  assert.deepEqual((await on.good('git/status')).status.files, [{ status: 'M', path: 'code' }]);
  assert.match((await on.good('git/diff')).diff, /^\+Subproject commit [0-9a-f]+$/m);
  assert.deepEqual([await on.tick(45), on.git('rev-parse', 'HEAD:code')], [[on.id], on.gitOn(inside, 'rev-parse', 'HEAD')]);
  writeFileSync(text, 'd\n');
  on.write('notes.txt', 'two\n');
  await on.good('git/commit', { message: 'By hand', sync: true });
  assert.deepEqual([on.pushed(), traps.ran()], [on.head(), []]);
  const peer = on.peer();
  writeFileSync(join(peer, 'notes.txt'), 'three\n');
  on.gitOn(peer, 'commit', '-qam', 'Theirs');
  on.gitOn(peer, 'push', '-q');
  writeFileSync(text, 'e\n');
  on.write('mine.txt', 'one\n');
  assert.deepEqual([await on.tick(60), on.pushed()], [[on.id], on.head()]);
  assert.deepEqual([on.git('show', 'HEAD:notes.txt'), readFileSync(text, 'utf8'), traps.ran()], ['three', 'e\n', []]);
  rmSync(inside, { recursive: true });
  assert.deepEqual(await on.tick(75), [on.id]);
  assert.deepEqual([on.git('ls-files', 'code'), on.pushed()], ['', on.head()]);
});

const ROUTES = [
  ...['status', 'status?fetch=1', 'diff', 'log', 'deck?ref=0123456789012345678901234567890123456789', 'branches', 'repositories'].map((path) => [path]),
  ['link', { repo: 'ann/talk' }],
  ['link', { repo: 'ann/talk', branch: 'next', autoBackupMinutes: 5 }],
  ['commit', { message: 'Mine' }],
  ['commit', { message: 'Mine', sync: true }],
  ['pull', {}],
  ['push', {}],
  ['resolve', { sha: 'a'.repeat(40), slide: 0, use: 'github' }],
  ['offline-branch', { branch: 'offline', start: 'a'.repeat(40), files: [] }],
  ['unlink', {}],
];

function trapped(on, git, gitDir) {
  const ran = join(on.root, 'ran');
  const trap = (name) => program(join(on.root, 'traps', name), `echo ${name} >> '${ran}'`, 'exit 1');
  const settings = {
    'core.fsmonitor': trap('fsmonitor'),
    'core.sshCommand': trap('ssh'),
    'core.askPass': trap('askpass'),
    'credential.helper': `!${trap('credential')}`,
    'gpg.program': trap('gpg'),
    'remote.origin.uploadpack': trap('uploadpack'),
    'remote.origin.receivepack': trap('receivepack'),
    'filter.trap.clean': trap('clean'),
    'filter.trap.smudge': trap('smudge'),
    'diff.trap.textconv': trap('textconv'),
    'diff.external': trap('external'),
    'protocol.ext.allow': 'always',
  };
  for (const [name, value] of Object.entries(settings)) git('config', name, value);
  for (const hook of ['pre-commit', 'pre-push', 'post-checkout', 'post-index-change', 'reference-transaction'])
    program(join(gitDir, 'hooks', hook), `echo hook >> '${ran}'`);
  return { ran: () => (existsSync(ran) ? names(readFileSync(ran, 'utf8')) : []), ext: `ext::${trap('ext')}` };
}

test('in a folder with a repository that the app did not make, no git command is run until the person trusts the folder', TIME, async (t) => {
  const on = await device(t);
  const remote = on.remote('ann/talk');
  const dir = talkIn(on.home, 'theirs');
  const git = (...args) => on.git(dir, ...args);
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', 'Theirs');
  git('remote', 'add', 'origin', 'https://github.com/ann/talk.git');
  const traps = trapped(on, git, join(dir, '.git'));
  writeFileSync(join(dir, '.gitattributes'), '* filter=trap diff=trap\n');
  writeFileSync(join(dir, 'notes.txt'), 'one\n');
  const files = () => ['config', 'HEAD', 'index'].map((name) => readFileSync(join(dir, '.git', name), 'utf8'));
  const before = files();
  const talk = await on.open(dir);
  const mine = await on.create('Mine');
  assert.deepEqual([await talk.good('git'), await on.talkOf(mine.id).good('git')], [{ git: true, untrusted: dir }, { git: true }]);
  on.forget();
  for (const [path, body] of ROUTES) {
    const res = await talk.api(`git/${path}`, body);
    assert.deepEqual([res.status, res.data.error], [404, 'git was not found'], path);
  }
  await on.running.store.setGitBinding(talk.id, { repo: 'ann/talk', branch: 'main', minutes: 5 });
  assert.deepEqual(await on.tick(), []);
  await talk.good('files');
  await on.talks();
  assert.deepEqual([on.calls(), traps.ran(), files()], [[], [], before]);
  git('add', '-A');
  on.fails(dir, 'fetch', '-q', 'origin');
  assert.deepEqual([...new Set(traps.ran())].sort(), ['clean', 'fsmonitor', 'hook', 'uploadpack']);
  assert.deepEqual(await talk.good('git/trust', {}), { git: true });
  assert.deepEqual(await talk.good('git'), { git: true });
  const { githubRepo, status } = await talk.good('git/status');
  assert.deepEqual([githubRepo, status.initialized, existsSync(remote)], ['ann/talk', true, true]);
});

test('a folder that was trusted is asked about again when its repository was replaced, and not after it was moved', TIME, async (t) => {
  const on = await device(t);
  const made = await on.create('Low Energy');
  on.remote('ann/talk');
  const talk = on.talkOf(made.id);
  await talk.good('git/link', { repo: 'ann/talk' });
  assert.deepEqual(await talk.good('git'), { git: true });
  const places = ['first', 'second'].map((name) => join(on.home, name));
  for (const place of places) mkdirSync(place);
  const { folder: dir } = await talk.good('move', { to: places[0] });
  assert.deepEqual(await talk.good('git'), { git: true });
  const other = talkIn(on.home, 'other');
  on.git(other, 'init', '-q');
  renameSync(join(dir, '.git'), join(on.home, 'before.git'));
  renameSync(join(other, '.git'), join(dir, '.git'));
  const traps = trapped(on, (...args) => on.git(dir, ...args), join(dir, '.git'));
  on.forget();
  assert.deepEqual(await talk.good('git'), { git: true, untrusted: dir });
  assert.equal((await talk.api('git/status')).status, 404);
  assert.deepEqual(await on.tick(60), []);
  await on.talks();
  assert.deepEqual([on.calls(), traps.ran()], [[], []]);
  const again = new Device(on.dataDir);
  assert.equal(again.repositories.has(dir), false);
  again.repositories.add(dir);
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (from === dir) throw Object.assign(new Error('another disk'), { code: 'EXDEV' });
    return rename(from, to);
  });
  syncBuiltinESMExports();
  t.after(() => (t.mock.restoreAll(), syncBuiltinESMExports()));
  assert.equal(again.repositories.has(again.move(made.id, places[1])), true);
});

test('a talk inside another repository, and one whose files are those of a bare repository, are connected without running a program of it', TIME, async (t) => {
  const on = await device(t);
  const around = join(on.home, 'theirs');
  const inside = talkIn(around, 'inside');
  const bare = talkIn(on.home, 'bare');
  on.git(around, 'init', '-q');
  on.git(on.root, 'init', '-q', '--bare', bare);
  for (const [dir, gitDir, name] of [
    [inside, join(around, '.git'), 'ann/inside'],
    [bare, bare, 'ann/bare'],
  ]) {
    on.remote(name);
    const traps = trapped(on, (...args) => on.git(dir, ...args), gitDir);
    on.git(dir, 'config', 'url.git@example.org:.insteadOf', 'https://github.com/ann/');
    const talk = await on.open(dir);
    assert.deepEqual(await talk.good('git'), { git: true });
    assert.equal((await talk.good('git/status?fetch=1')).status.initialized, false);
    await talk.good('git/link', { repo: name });
    assert.equal((await talk.good('git/commit', { message: 'First', sync: true })).pushed, true, name);
    assert.deepEqual(traps.ran(), [], name);
    assert.ok(existsSync(join(dir, '.git')), name);
  }
});

test('in a repository that the app made, neither a monitor of files nor an address of a program nor a converter of a diff is run', TIME, async (t) => {
  const on = await connected(t);
  const traps = trapped(on, on.git, join(on.dir, '.git'));
  on.write('.gitattributes', '*.txt diff=trap\n');
  on.write('notes.txt', 'one\n');
  on.git('config', 'remote.origin.uploadpack', 'git-upload-pack');
  rmSync(join(on.dir, '.git', 'hooks'), { recursive: true });
  on.git('-c', 'core.fsmonitor=false', 'add', '-N', '.');
  assert.match((await on.good('git/diff')).diff, /\+one/);
  on.git('config', 'remote.origin.url', `${traps.ext} x`);
  assert.match((await on.good('git/status?fetch=1')).fetchError, /transport 'ext' not allowed/);
  assert.deepEqual(traps.ran(), []);
});

test('a branch that is chosen in the panel is switched to, unless a change would be lost', TIME, async (t) => {
  const on = await connected(t);
  on.git('switch', '-q', '-c', 'next');
  on.write('notes.txt', 'of next\n');
  on.git('add', 'notes.txt');
  on.git('commit', '-qm', 'Next');
  on.git('push', '-q', 'origin', 'next');
  on.git('switch', '-q', 'main');
  on.git('branch', '-qD', 'next');
  on.write('notes.txt', 'mine\n');
  on.git('remote', 'set-url', 'origin', 'git@github.com:ann/talk.git');
  const refused = await on.api('git/link', { repo: 'ann/talk', branch: 'next', autoBackupMinutes: 15 });
  assert.equal(refused.status, 500);
  assert.match(refused.data.error, /would be overwritten/);
  assert.deepEqual([on.git('branch', '--show-current'), readFileSync(join(on.dir, 'notes.txt'), 'utf8')], ['main', 'mine\n']);
  rmSync(join(on.dir, 'notes.txt'));
  const { githubBranch, autoBackupMinutes } = await on.good('git/link', { repo: 'ann/talk', branch: 'next', autoBackupMinutes: 15 });
  assert.deepEqual([githubBranch, autoBackupMinutes, on.git('branch', '--show-current')], ['next', 15, 'next']);
  assert.equal(readFileSync(join(on.dir, 'notes.txt'), 'utf8'), 'of next\n');
  await on.good('git/link', { repo: 'ann/talk', branch: 'main', autoBackupMinutes: 15 });
  assert.deepEqual([on.git('branch', '--show-current'), on.git('config', '--get', 'remote.origin.url')], ['main', 'git@github.com:ann/talk.git']);
  on.git('switch', '-q', '--orphan', 'pages');
  on.git('commit', '-q', '--allow-empty', '-m', 'Pages');
  on.git('push', '-q', 'origin', 'pages');
  on.git('switch', '-q', 'main');
  assert.equal((await on.api('git/link', { repo: 'ann/talk', branch: 'pages' })).status, 409);
  assert.ok(existsSync(join(on.dir, 'index.html')));
});

test('a text that is not saved yet is written before the branch is switched, so that git sees it', TIME, async (t) => {
  const on = await connected(t);
  const file = join(on.dir, 'index.html');
  on.git('switch', '-q', '-c', 'next');
  writeFileSync(file, readFileSync(file, 'utf8').replace('Low Energy', 'Of Next'));
  on.git('commit', '-qam', 'Next');
  on.git('switch', '-q', 'main');
  const { slug, themeVersion } = on.made;
  await on.running.pool.evict(on.id);
  await on.running.pool.lease(on.id, slug, themeVersion, async (session) => {
    const at = session.authority.text.indexOf('Low Energy');
    assert.equal(session.authority.enter([{ start: at, end: at + 10, text: 'Typed' }], 'p').answer.ok, true);
    clearTimeout(session.disk.timer);
  });
  assert.doesNotMatch(readFileSync(file, 'utf8'), /Typed/);
  const refused = await on.api('git/link', { repo: 'ann/talk', branch: 'next' });
  assert.match(refused.data.error, /would be overwritten/);
  assert.deepEqual([on.git('branch', '--show-current'), /Typed/.test(readFileSync(file, 'utf8'))], ['main', true]);
});

test('the files of the app are never listed, committed, or taken from a branch, and FETCH_HEAD is left to the person', TIME, async (t) => {
  const on = await connected(t);
  const fetched = join(on.dir, '.git', 'FETCH_HEAD');
  writeFileSync(fetched, 'of the person\n');
  on.write('.gitignore', '');
  on.git('commit', '-qam', 'No ignored files');
  on.git('push', '-q', 'origin', 'main');
  assert.match(on.git('status', '--porcelain'), /^\?\? \.session\/$/);
  const { status } = await on.good('git/status?fetch=1');
  assert.deepEqual([status.files, status.dirty, readFileSync(fetched, 'utf8')], [[], false, 'of the person\n']);
  assert.deepEqual(await on.tick(), []);
  on.git('switch', '-q', '-c', 'next');
  on.git('add', '-f', '.session');
  on.git('commit', '-qm', 'Files of the app');
  on.git('rm', '-rq', '--cached', '.session');
  on.git('symbolic-ref', 'HEAD', 'refs/heads/main');
  const refused = await on.api('git/link', { repo: 'ann/talk', branch: 'next' });
  assert.deepEqual([refused.status, on.git('branch', '--show-current')], [422, 'main']);
});

test('with Commit and Sync, what is staged is committed alone with the hooks and the signature of the person, and it is never unstaged', TIME, async (t) => {
  const on = await connected(t);
  const seen = join(on.root, 'hook');
  const signed = join(on.root, 'signed');
  on.write('one.txt', 'one\n');
  on.write('two.txt', 'two\n');
  on.git('add', 'one.txt');
  program(join(on.dir, '.git', 'hooks', 'pre-commit'), `echo "$FROM_LOGIN_SHELL" >> '${seen}'`, 'echo "The spelling is wrong" >&2', 'exit 1');
  const refused = await on.api('git/commit', { message: 'One', sync: true });
  assert.match(refused.data.error, /The spelling is wrong/);
  assert.deepEqual([names(on.git('status', '--porcelain')), readFileSync(seen, 'utf8')], [['A  one.txt', '?? two.txt'], 'yes\n']);
  program(join(on.dir, '.git', 'hooks', 'pre-commit'), 'exit 0');
  on.git('config', 'commit.gpgSign', 'true');
  on.git(
    'config',
    'gpg.program',
    program(join(on.root, 'gpg'), `echo signed >> '${signed}'`, 'cat > /dev/null', 'echo "[GNUPG:] SIG_CREATED " >&2', `echo '-----BEGIN PGP SIGNATURE-----'`),
  );
  const done = await on.good('git/commit', { message: 'One', sync: true });
  assert.deepEqual([done.commit.committed, done.pushed, existsSync(signed)], [true, true, true]);
  assert.deepEqual(names(on.git('show', '--name-only', '--format=')), ['one.txt']);
  assert.deepEqual(names(on.git('status', '--porcelain')), ['?? two.txt']);
  on.git('config', 'log.showSignature', 'true');
  rmSync(signed);
  assert.deepEqual([(await on.good('git/log')).commits[0].hash, existsSync(signed)], [on.head(), false]);
  on.git('config', 'commit.gpgSign', 'false');
  program(join(on.dir, '.git', 'hooks', 'pre-commit'), 'exit 1');
  assert.equal((await on.api('git/commit', { message: 'Two', sync: true })).status, 500);
  assert.deepEqual(names(on.git('status', '--porcelain')), ['?? two.txt']);
});

test('a backup is a commit of the person with the other people as co-authors, and it leaves nothing staged', TIME, async (t) => {
  const on = await connected(t);
  const { state } = on.running.store;
  const ann = state.users[0].id;
  state.users.push({ ...state.users[0], id: 'usr_ben', login: 'ben', name: 'Ben', externalId: 'ben' });
  state.memberships.push({ projectId: on.id, userId: 'usr_ben', role: 'editor', status: 'accepted', createdAt: 0 });
  mkdirSync(join(on.dir, '.session'), { recursive: true });
  appendFileSync(
    join(on.dir, '.session', 'history.jsonl'),
    [ann, 'usr_ben'].map((id) => `${JSON.stringify({ kind: 'open', author: personIdOf(id) })}\n`).join(''),
  );
  on.write('notes.txt', 'one\n');
  rmSync(join(on.dir, 'preamble.tex'));
  writeFileSync(join(on.dir, 'index.html'), readFileSync(join(on.dir, 'index.html'), 'utf8').replace('Low Energy', 'Weak Stability'));
  assert.deepEqual(await on.tick(), [on.id]);
  assert.equal(on.pushed('%an <%ae> | %cn <%ce>'), 'Ann Lee <ann@example.com> | Ann Lee <ann@example.com>');
  assert.equal(on.pushed('%B'), `${AUTO}\n\nCo-authored-by: Ben <ben@users.noreply.github.com>`);
  assert.deepEqual([on.pushed(), on.git('status', '--porcelain')], [on.head(), '']);
  assert.deepEqual(names(on.git('show', '--name-status', '--format=')), ['M\tindex.html', 'A\tnotes.txt', 'D\tpreamble.tex']);
  assert.match(on.git('show', 'HEAD:index.html'), /Weak Stability/);
  assert.match(on.git('reflog', '-1'), /commit/);
  on.write('notes.txt', 'two\n');
  await on.good('git/commit', { message: 'Auto-Backup is explained', sync: true });
  assert.deepEqual(
    (await on.good('git/log')).commits.map((c) => [c.subject, c.auto]),
    [
      ['Auto-Backup is explained', false],
      [AUTO, true],
      ['First', false],
    ],
  );
});

test('a backup is made only when something has changed, and not before its time', TIME, async (t) => {
  const on = await connected(t);
  const before = on.head();
  const later = new Date(Date.now() + 10_000);
  utimesSync(join(on.dir, 'index.html'), later, later);
  on.forget();
  assert.deepEqual(await on.tick(), []);
  assert.deepEqual([on.head(), on.calls().filter(({ args }) => args.some((a) => ['push', 'fetch', 'commit-tree', 'commit'].includes(a)))], [before, []]);
  on.write('notes.txt', 'one\n');
  assert.deepEqual(await on.tick(14), []);
  assert.deepEqual(await on.tick(15), [on.id]);
  on.write('notes.txt', 'two\n');
  assert.deepEqual(await on.tick(29), []);
  assert.equal(on.git('rev-list', '--count', `${before}..`), '1');
  assert.deepEqual(await on.tick(30), [on.id]);
  on.write('notes.txt', 'another\n');
  on.justBefore('rev-parse --git-path index', `echo two > '${join(on.dir, 'notes.txt')}'`);
  await on.tick(45);
  assert.deepEqual([on.git('rev-list', '--count', `${before}..`), on.git('status', '--porcelain')], ['2', '']);
});

test('a first backup is made in a talk without a commit', TIME, async (t) => {
  const on = await connected(t, { commit: false });
  assert.deepEqual(await on.tick(), [on.id]);
  assert.deepEqual([on.pushed('%H %s'), on.git('status', '--porcelain')], [`${on.head()} ${AUTO}`, '']);
  assert.ok(names(on.git('ls-files')).includes('index.html'));
});

const STATES = {
  'something is staged': {
    start: ({ write, git }) => (write('staged.txt', 'staged\n'), git('add', 'staged.txt')),
    end: ({ git }) => git('commit', '-qm', 'Staged'),
  },
  'Merge in progress': {
    start: ({ git }) => git('merge', '-q', '--no-commit', '--no-ff', '-s', 'ours', 'other'),
    end: ({ git }) => git('merge', '--abort'),
  },
  'Rebase in progress': {
    start: ({ git, fails }) => fails('rebase', '-q', '--exec', 'false', 'HEAD~1'),
    end: ({ git }) => git('rebase', '--abort'),
  },
  'a rebase that applies patches': {
    said: 'Rebase in progress',
    start: ({ fails }) => fails('rebase', '-q', '--apply', 'other'),
    end: ({ git, dir }) => (rmSync(join(dir, 'notes.txt')), git('rebase', '--abort')),
  },
  'Cherry-pick in progress': {
    start: ({ git, fails }) => (fails('cherry-pick', 'other'), git('checkout', '--ours', 'same.txt'), git('add', 'same.txt')),
    end: ({ git }) => git('cherry-pick', '--abort'),
  },
  'a commit of a cherry-pick before the next one': {
    said: 'Cherry-pick in progress',
    start: ({ git, fails }) => (
      fails('cherry-pick', 'other', ':/^one'),
      git('checkout', '--ours', 'same.txt'),
      git('commit', '-q', '--allow-empty', '-am', 'Picked')
    ),
    end: ({ git }) => git('cherry-pick', '--quit'),
  },
  'Revert in progress': {
    start: ({ git, fails }) => (fails('revert', '--no-edit', ':/^one'), git('checkout', '--ours', 'same.txt'), git('add', 'same.txt')),
    end: ({ git }) => git('revert', '--abort'),
  },
  'Bisect in progress': {
    start: ({ git }) => git('bisect', 'start'),
    end: ({ git }) => git('bisect', 'reset'),
  },
  'Detached HEAD': {
    start: ({ git }) => git('checkout', '-q', '--detach'),
    end: ({ git }) => git('switch', '-q', 'main'),
  },
};

for (const format of ['files', 'reftable'])
  test(
    `a backup waits while something is staged, in a merge, a rebase, a cherry-pick, a revert, and a bisect, and on a detached HEAD, with the references as ${format}`,
    { timeout: 300_000 },
    async (t) => {
      const on = await connected(t);
      if (format === 'reftable')
        try {
          on.git('refs', 'migrate', '--ref-format=reftable');
        } catch {
          return t.skip('this git cannot store references in this format');
        }
      on.write('same.txt', 'base\n');
      on.git('add', 'same.txt');
      on.git('commit', '-qm', 'Base');
      on.git('switch', '-q', '-c', 'other');
      on.write('same.txt', 'other\n');
      on.git('commit', '-qam', 'Other');
      on.git('switch', '-q', 'main');
      for (const text of ['one', 'two']) {
        on.write('same.txt', `${text}\n`);
        on.git('commit', '-qam', text);
      }
      const at = { ...on, fails: (...args) => on.fails(on.dir, ...args) };
      let minutes = 0;
      for (const [state, { said = state, start, end }] of Object.entries(STATES)) {
        start(at);
        on.write('notes.txt', `${state}\n`);
        const [head, status] = [on.head(), on.git('status', '--porcelain=v2')];
        if (minutes && format === 'files') assert.equal(await on.mark(on.id), 'unsaved', state);
        assert.deepEqual(await on.tick(minutes), [], state);
        assert.equal(await on.mark(on.id), 'unsaved', state);
        assert.deepEqual([on.head(), on.git('status', '--porcelain=v2')], [head, status], state);
        const waiting = /^[A-Z]/.test(said) ? [said] : [null, true];
        const shown = async () => on.good('git/status').then((s) => [s.inProgress, s.status.staged]);
        assert.deepEqual((await shown()).slice(0, waiting.length), waiting, state);
        if (/^[A-Z]/.test(said)) {
          const pushed = on.pushed();
          for (const [path, body] of Object.entries({ 'git/commit': { message: 'By hand', sync: true }, 'git/push': {} })) {
            const refused = await on.api(path, body);
            assert.deepEqual([refused.status, refused.data.error], [409, said], path);
          }
          assert.deepEqual([on.head(), on.git('status', '--porcelain=v2'), on.pushed()], [head, status, pushed], state);
        }
        end(at);
        assert.deepEqual(await shown(), [null, false], state);
        on.write('notes.txt', `after ${state}\n`);
        const before = on.head();
        assert.deepEqual(await on.tick(minutes + 1), [on.id], state);
        assert.notEqual(on.head(), before, state);
        assert.equal(await on.mark(on.id), 'saved', state);
        assert.deepEqual([on.git('status', '--porcelain'), on.pushed('%s').slice(0, 11)], ['', 'Auto-Backup'], state);
        minutes += 60;
      }
    },
  );

test('what is staged while a backup is made stays staged and is not committed', TIME, async (t) => {
  const on = await connected(t);
  let minutes = 0;
  for (const [command, state] of [
    ['rev-parse --git-path index', 'A '],
    ['add', 'AM'],
    ['write-tree', 'AM'],
    ['commit-tree', 'AM'],
  ]) {
    const file = `${command.split(' ')[0]}.txt`;
    const before = on.head();
    on.write('notes.txt', `${command}\n`);
    on.write(file, 'first\n');
    on.justBefore(
      command,
      `cd '${on.dir}'`,
      'unset GIT_INDEX_FILE',
      `echo staged > ${file}`,
      `$GIT add ${file}`,
      state === 'AM' ? `echo changed > ${file}` : '',
    );
    await on.tick(minutes);
    assert.equal(on.head(), before, command);
    assert.ok(names(on.git('status', '--porcelain')).includes(`${state} ${file}`), command);
    assert.equal(on.git('show', `:${file}`), 'staged', command);
    assert.equal((await on.good('git/status')).backupError, null, command);
    assert.deepEqual(await on.tick(minutes + 15), [], command);
    on.git('commit', '-qm', 'Staged');
    assert.deepEqual(await on.tick(minutes + 30), [on.id], command);
    assert.deepEqual([on.git('status', '--porcelain'), on.pushed()], ['', on.head()], command);
    minutes += 60;
  }
});

test('a commit that the person makes while a backup is made is kept, and nothing is staged by it', TIME, async (t) => {
  const on = await connected(t);
  let minutes = 0;
  for (const [command, ...mine] of [
    ['update-ref -m', '$GIT commit -q --allow-empty -m Mine'],
    ['read-tree -i -m', '$GIT commit -q --allow-empty -m Mine'],
    ['read-tree -i -m', 'echo mine > mine.txt', '$GIT add mine.txt', '$GIT commit -qm Mine'],
    ['read-tree -i -m', '$GIT add notes.txt', '$GIT commit -qm Mine'],
  ]) {
    const what = [command, ...mine].join(', ');
    const before = on.head();
    on.write('notes.txt', `${what}\n`);
    on.write('new.txt', `${what}\n`);
    on.justBefore(command, `cd '${on.dir}'`, ...mine);
    await on.tick(minutes);
    assert.deepEqual([on.git('log', '-1', '--format=%s %P'), on.git('diff', '--cached', '--name-only')], [`Mine ${before}`, ''], what);
    assert.equal((await on.good('git/status')).backupError, null, what);
    on.write('notes.txt', 'two\n');
    assert.deepEqual(await on.tick(minutes + 15), [on.id], what);
    assert.deepEqual([on.pushed('%s').slice(0, 11), on.pushed(), on.git('status', '--porcelain')], [AUTO.slice(0, 11), on.head(), ''], what);
    minutes += 30;
  }
});

test('a change of the same size in the same second as the commit before is backed up', TIME, async (t) => {
  const on = await connected(t);
  on.git('config', 'core.trustctime', 'false');
  on.write('notes.txt', 'one\n');
  const at = new Date((Math.floor(Date.now() / 1000) - 10) * 1000);
  const same = () => [join(on.dir, 'notes.txt'), join(on.dir, '.git', 'index')].forEach((file) => utimesSync(file, at, at));
  same();
  on.git('add', '-A');
  on.git('commit', '-qm', 'One');
  on.write('notes.txt', 'two\n');
  same();
  assert.deepEqual(await on.tick(), [on.id]);
  assert.deepEqual([on.git('show', 'HEAD:notes.txt'), on.git('status', '--porcelain')], ['two', '']);
});

test('a lock file is never deleted, and a backup waits for it without an error until the next minute', TIME, async (t) => {
  const on = await connected(t);
  const shown = async () => (await on.good('git/status')).backupError;
  let minutes = 0;
  for (const name of ['index.lock', 'HEAD.lock', 'refs/heads/main.lock']) {
    const before = on.head();
    const lock = join(on.dir, '.git', name);
    on.write('notes.txt', `${name}\n`);
    const changed = on.git('status', '--porcelain');
    writeFileSync(lock, '');
    assert.deepEqual(
      [await on.tick(minutes), existsSync(lock), on.head(), on.git('status', '--porcelain'), await shown()],
      [[], true, before, changed, null],
      name,
    );
    rmSync(lock);
    assert.deepEqual([await on.tick(minutes), on.pushed(), on.git('status', '--porcelain')], [[on.id], on.head(), ''], name);
    minutes += 15;
  }
  const lock = join(on.dir, '.git', 'refs', 'remotes', 'origin', 'main.lock');
  writeFileSync(lock, '');
  on.write('notes.txt', 'pushed\n');
  await on.tick(minutes);
  assert.deepEqual([existsSync(lock), await shown(), (await on.good('git/status')).status.ahead], [true, null, 1]);
  rmSync(lock);
  assert.deepEqual([await on.tick(minutes), (await on.good('git/status')).status.ahead], [[on.id], 0]);
});

test('Commit and Sync waits about 3 s for a commit in a terminal whose editor is open, and then displays the message of git', TIME, async (t) => {
  const on = await connected(t);
  const [open, over] = ['open', 'over'].map((name) => join(on.root, name));
  const editor = program(
    join(on.root, 'editor'),
    `echo Mine > "$1"`,
    `echo > '${open}'`,
    `while [ -d '${on.root}' ] && [ ! -e '${over}' ]; do /bin/sleep 0.05; done`,
  );
  on.write('notes.txt', 'one\n');
  await on.good('git/commit', { message: 'Notes', sync: true });
  on.write('notes.txt', 'two\n');
  const inTerminal = promisify(execFile)(on.GIT, ['commit', '-a'], { cwd: on.dir, env: { ...on.env, GIT_EDITOR: editor } });
  assert.ok(await until(() => existsSync(open)));
  const before = on.head();
  on.write('other.txt', 'one\n');
  const began = Date.now();
  const refused = await on.api('git/commit', { message: 'By hand', sync: true });
  assert.match(refused.data.error, /^git add failed: [^]*Unable to create '[^']*index\.lock': File exists/);
  assert.ok(Date.now() - began >= 2500, `it waited ${Date.now() - began} ms`);
  assert.deepEqual([await on.tick(), on.head(), (await on.good('git/status')).backupError], [[], before, null]);
  setTimeout(() => writeFileSync(over, ''), 1000);
  const done = await on.good('git/commit', { message: 'By hand', sync: true });
  await inTerminal;
  assert.deepEqual([done.pushed, on.git('log', '-2', '--format=%s'), on.pushed(), on.git('status', '--porcelain')], [true, 'By hand\nMine', on.head(), '']);
});

test('a backup never pushes with force, and what was pushed meanwhile is merged with the next one', TIME, async (t) => {
  const on = await connected(t);
  const peer = on.peer();
  on.git('config', '--add', 'remote.origin.push', '+refs/heads/*:refs/heads/*');
  writeFileSync(join(peer, 'ben.txt'), 'ben\n');
  on.write('notes.txt', 'one\n');
  on.justBefore('push', `cd '${peer}'`, '$GIT add -A', '$GIT commit -qm Ben', '$GIT push -q origin main');
  await on.tick();
  assert.equal(on.pushed('%an'), 'Ben');
  for (const { args } of on.calls())
    assert.ok(!args.includes('push') || !args.some((a) => a.startsWith('--force') || a === '-f' || a.startsWith('+')), args.join(' '));
  assert.deepEqual(await on.tick(15), [on.id]);
  assert.deepEqual([on.pushed(), on.git('status', '--porcelain')], [on.head(), '']);
  assert.deepEqual([readFileSync(join(on.dir, 'ben.txt'), 'utf8'), on.git('show', 'HEAD:notes.txt')], ['ben\n', 'one']);
});

test('a backup runs no hook, asks for no signature, and never asks for a password', TIME, async (t) => {
  const on = await connected(t);
  const peer = on.peer();
  const ran = join(on.root, 'ran');
  const note = (name) => program(join(on.root, 'hooks', name), `echo ${name} >> '${ran}'`, 'exit 1');
  for (const name of [
    'pre-commit',
    'commit-msg',
    'post-commit',
    'pre-push',
    'post-merge',
    'post-checkout',
    'post-index-change',
    'reference-transaction',
    'pre-merge-commit',
  ])
    note(name);
  writeFileSync(join(peer, 'ben.txt'), 'ben\n');
  on.gitOn(peer, 'add', '-A');
  on.gitOn(peer, 'commit', '-qm', 'Ben');
  on.gitOn(peer, 'push', '-q', 'origin', 'main');
  on.git('tag', '-a', '-m', 'Mine', 'mine');
  on.git('config', 'core.hooksPath', join(on.root, 'hooks'));
  on.git('config', 'hook.a name.command', note('config'));
  for (const event of ['pre-push', 'reference-transaction', 'post-merge']) on.git('config', '--add', 'hook.a name.event', event);
  on.git('config', 'commit.gpgSign', 'true');
  on.git('config', 'push.gpgSign', 'true');
  on.git('config', 'push.followTags', 'true');
  on.git('config', 'gpg.program', note('gpg'));
  on.write('notes.txt', 'one\n');
  on.forget();
  assert.deepEqual(await on.tick(), [on.id]);
  assert.equal(existsSync(ran) ? readFileSync(ran, 'utf8') : '', '');
  assert.deepEqual([on.pushed(), on.pushed('%P').split(' ').length], [on.head(), 2]);
  assert.equal(on.gitOn(on.remote, 'tag'), '');
  const remote = on.calls().filter(({ args }) => args.includes('fetch') || args.includes('push'));
  assert.deepEqual(
    remote.map(({ asks }) => asks),
    ['nevernever', 'nevernever'],
  );
  on.forget();
  await on.good('git/status?fetch=1');
  assert.ok(on.calls().every(({ asks }) => asks === 'person'));
});

test('the status is read without the lock of the index', TIME, async (t) => {
  const on = await connected(t);
  const index = join(on.dir, '.git', 'index');
  const later = new Date(Date.now() + 10_000);
  utimesSync(join(on.dir, 'index.html'), later, later);
  const before = readFileSync(index);
  const { status } = await on.good('git/status');
  assert.equal(status.dirty, false);
  assert.ok(before.equals(readFileSync(index)));
  on.git('status');
  assert.ok(!before.equals(readFileSync(index)));
});

test('a backup that meets a conflict stops, and the person chooses in the panel', TIME, async (t) => {
  const on = await connected(t);
  const peer = on.peer();
  const change = (dir, text) =>
    writeFileSync(join(dir, 'index.html'), readFileSync(join(dir, 'index.html'), 'utf8').replace(/<h1>[^<]*<\/h1>/, `<h1>${text}</h1>`));
  change(peer, 'Of Ben');
  on.gitOn(peer, 'commit', '-qam', 'Ben');
  on.gitOn(peer, 'push', '-q', 'origin', 'main');
  change(on.dir, 'Of Ann');
  assert.deepEqual(await on.tick(), [on.id]);
  const mine = on.head();
  assert.equal(on.pushed('%an'), 'Ben');
  change(on.dir, 'Of Ann again');
  assert.deepEqual(await on.tick(15), []);
  assert.deepEqual([on.head(), on.pushed('%an')], [mine, 'Ben']);
  const { conflicts } = await on.good('git/status');
  assert.deepEqual([conflicts.authorName, conflicts.slides.length, conflicts.files], ['Ben', 1, []]);
});

const fileOf = (sha, path) => `git/file?${new URLSearchParams({ sha, path })}`;

const SAME = {
  'a line of a text': { name: 'line.txt', base: 'one\ntwo\n', mine: 'one\nof Ann\n', theirs: 'one\nof Ben\n' },
  'a file that is not a text': { name: 'images/a b.bin', base: '\0one', mine: '\0of Ann', theirs: '\0of Ben' },
  'a new file': { name: 'new.txt', base: null, mine: 'of Ann\n', theirs: 'of Ben\n' },
  'a file that GitHub does not have any more': { name: 'left.txt', base: 'one\n', mine: 'of Ann\n', theirs: null },
  'a file that the talk does not have any more': { name: 'gone.txt', base: 'one\n', mine: null, theirs: 'of Ben\n' },
};

test('when two devices change the same file, no side is pushed over the other until the person chooses one for each file', TIME, async (t) => {
  const on = await connected(t);
  const files = Object.entries(SAME).flatMap(([what, file]) => ['github', 'current'].map((use) => ({ ...file, what, use, name: join(use, file.name) })));
  const put = (dir, side) => {
    for (const { name, [side]: text } of files) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      if (text === null) rmSync(join(dir, name), { force: true });
      else writeFileSync(join(dir, name), text);
    }
  };
  const inFolder = () => files.map(({ name }) => (existsSync(join(on.dir, name)) ? readFileSync(join(on.dir, name), 'utf8') : null));
  const of = (side) => files.map((file) => file[side]);
  put(on.dir, 'base');
  await on.good('git/commit', { message: 'Base', sync: true });
  const peer = on.peer();
  put(peer, 'theirs');
  on.gitOn(peer, 'add', '-A');
  on.gitOn(peer, 'commit', '-qm', 'Of Ben');
  on.gitOn(peer, 'push', '-q', 'origin', 'main');
  const other = on.gitOn(peer, 'rev-parse', 'HEAD');
  put(on.dir, 'mine');
  assert.deepEqual(await on.tick(), [on.id]);
  const before = on.head();
  on.write('other.txt', 'later\n');
  assert.deepEqual([await on.tick(15), on.head(), on.pushed(), inFolder()], [[], before, other, of('mine')]);
  const { conflicts } = await on.good('git/status');
  const paths = files.map((file) => file.name.replaceAll('\\', '/'));
  assert.deepEqual([conflicts.authorName, conflicts.sha, conflicts.slides, conflicts.files], ['Ben', other, [], paths.toSorted()]);
  const shown = (text) => text && { size: text.length, text: text.includes('\0') ? null : text };
  for (const [i, { what, mine, theirs }] of files.entries())
    assert.deepEqual(await on.good(fileOf(other, paths[i])), { current: shown(mine), github: shown(theirs) }, what);
  assert.deepEqual([(await on.api(fileOf(other, 'other.txt'))).status, (await on.api(fileOf(before, paths[0]))).status], [409, 409]);
  const again = await on.good('git/commit', { message: 'By hand', sync: true });
  assert.deepEqual([again.pull.message, again.pushed, on.pushed()], [`${files.length} conflicts`, false, other]);
  assert.equal((await on.api('git/resolve', { sha: other, path: 'other.txt', use: 'github' })).status, 409);
  assert.equal((await on.api('git/resolve', { sha: before, path: paths[0], use: 'github' })).status, 409);
  for (const [i, { use }] of files.entries()) {
    const left = (await on.good('git/resolve', { sha: other, path: paths[i], use })).conflicts;
    assert.deepEqual(left?.files ?? [], paths.slice(i + 1).toSorted());
  }
  assert.deepEqual(inFolder(), of('mine'));
  const done = await on.good('git/commit', { message: 'Resolved', sync: true });
  assert.deepEqual([done.pull.status, done.pushed, on.pushed(), on.git('status', '--porcelain')], ['merged', true, on.head(), '']);
  for (const [i, file] of files.entries()) assert.equal(inFolder()[i], file[file.use === 'github' ? 'theirs' : 'mine'], `${file.what}, ${file.use}`);
  assert.equal(on.git('merge-base', other, 'HEAD'), other);
});

for (const replaced of ['GitHub', 'the talk'])
  for (const use of ['github', 'current'])
    test(`a file that became a folder of the same name in ${replaced} is asked for once, and the choice of ${use} is pushed`, TIME, async (t) => {
      const on = await connected(t);
      on.write('notes', 'base\n');
      await on.good('git/commit', { message: 'Base', sync: true });
      const peer = on.peer();
      const [inFolder, inFile] = replaced === 'GitHub' ? [peer, on.dir] : [on.dir, peer];
      rmSync(join(inFolder, 'notes'));
      mkdirSync(join(inFolder, 'notes'));
      writeFileSync(join(inFolder, 'notes', 'a.txt'), 'in the folder\n');
      writeFileSync(join(inFile, 'notes'), 'changed\n');
      on.gitOn(peer, 'add', '-A');
      on.gitOn(peer, 'commit', '-qm', 'Of Ben');
      on.gitOn(peer, 'push', '-q', 'origin', 'main');
      await on.tick();
      const { sha, files } = (await on.good('git/status')).conflicts;
      assert.equal(files.length, 1);
      const changed = { size: 8, text: 'changed\n' };
      assert.deepEqual(await on.good(fileOf(sha, files[0])), replaced === 'GitHub' ? { current: changed, github: null } : { current: null, github: changed });
      assert.equal((await on.good('git/resolve', { sha, path: files[0], use })).conflicts, null);
      on.write('other.txt', 'later\n');
      assert.deepEqual([await on.tick(15), on.pushed(), on.git('status', '--porcelain')], [[on.id], on.head(), '']);
      const kept = (use === 'current') === (replaced === 'GitHub');
      assert.equal(on.git('show', 'HEAD:notes/a.txt'), 'in the folder');
      assert.deepEqual(
        names(on.git('ls-tree', '--name-only', 'HEAD')).filter((name) => name.startsWith('notes')),
        ['notes', ...(kept ? files : [])],
      );
      if (kept) assert.equal(on.git('show', `HEAD:${files[0]}`), 'changed');
    });

test('of a file that two devices changed, a long text, a picture, and a file of Git LFS are read by their size alone', TIME, async (t) => {
  const on = await connected(t);
  const peer = on.peer();
  const long = (who) => `${who}\n`.repeat(400_000);
  const pointer = (size) => `version https://git-lfs.github.com/spec/v1\noid sha256:${'0'.repeat(64)}\nsize ${size}\n`;
  for (const [dir, who, size] of [
    [peer, 'Ben', 52_000_000],
    [on.dir, 'Anna', 7],
  ]) {
    writeFileSync(join(dir, 'long.txt'), long(who));
    writeFileSync(join(dir, 'clip.mp4'), pointer(size));
    writeFileSync(join(dir, 'photo.jpg'), Buffer.from([0xff, 0xd8, who.length]));
  }
  on.gitOn(peer, 'add', '-A');
  on.gitOn(peer, 'commit', '-qm', 'Of Ben');
  on.gitOn(peer, 'push', '-q', 'origin', 'main');
  await on.tick();
  const { conflicts } = await on.good('git/status');
  const read = (path) => on.good(fileOf(conflicts.sha, path));
  assert.deepEqual(conflicts.files, ['clip.mp4', 'long.txt', 'photo.jpg']);
  assert.deepEqual(await read('long.txt'), { current: { size: 2_000_000, text: null }, github: { size: 1_600_000, text: null } });
  assert.deepEqual(await read('photo.jpg'), { current: { size: 3, text: null }, github: { size: 3, text: null } });
  assert.deepEqual(await read('clip.mp4'), { current: { size: 7, text: null }, github: { size: 52_000_000, text: null } });
});

test('a choice is asked again when the file has changed since, and with several files each is asked', TIME, async (t) => {
  const on = await connected(t);
  const peer = on.peer();
  for (const [dir, who] of [
    [peer, 'Ben'],
    [on.dir, 'Ann'],
  ])
    for (const name of [':a.txt', 'b.txt']) writeFileSync(join(dir, name), `of ${who}\n`);
  on.gitOn(peer, 'add', '-A');
  on.gitOn(peer, 'commit', '-qm', 'Of Ben');
  on.gitOn(peer, 'push', '-q', 'origin', 'main');
  await on.tick();
  const { conflicts } = await on.good('git/status');
  const choose = async (path) => (await on.good('git/resolve', { sha: conflicts.sha, path, use: 'github' })).conflicts?.files ?? null;
  assert.deepEqual([conflicts.files, await choose(':a.txt'), await choose('b.txt')], [[':a.txt', 'b.txt'], ['b.txt'], null]);
  on.write(':a.txt', 'of Ann again\n');
  const stopped = await on.good('git/commit', { message: 'Again', sync: true });
  const left = (await on.good('git/status')).conflicts;
  assert.deepEqual([stopped.pull.message, left.files, left.authorName], ['1 conflict', [':a.txt'], 'Ben']);
  assert.equal(await choose(':a.txt'), null);
  assert.equal((await on.good('git/commit', { message: 'Resolved', sync: true })).pushed, true);
  assert.deepEqual([on.git('show', 'HEAD::a.txt'), on.git('show', 'HEAD:b.txt')], ['of Ben', 'of Ben']);
});

test('changes of two devices at different lines of a file, and to the file that the app derives, are merged without a question', TIME, async (t) => {
  const on = await connected(t);
  const lines = (first, last) => `${[first, 'two', 'three', 'four', last].join('\n')}\n`;
  on.write('notes.txt', lines('one', 'five'));
  on.write('tex.js', 'base\n');
  await on.good('git/commit', { message: 'Base', sync: true });
  const peer = on.peer();
  writeFileSync(join(peer, 'notes.txt'), lines('one', 'of Ben'));
  writeFileSync(join(peer, 'tex.js'), 'of Ben\n');
  on.gitOn(peer, 'commit', '-qam', 'Ben');
  on.gitOn(peer, 'push', '-q', 'origin', 'main');
  on.write('notes.txt', lines('of Ann', 'five'));
  on.write('tex.js', 'of Ann\n');
  assert.deepEqual(await on.tick(), [on.id]);
  assert.deepEqual([on.pushed(), on.git('show', 'HEAD:notes.txt'), on.git('show', 'HEAD:tex.js')], [on.head(), lines('of Ann', 'of Ben').trim(), 'of Ann']);
  assert.equal((await on.good('git/status')).conflicts, null);
});

test('a file that is announced with git add -N is not staged, and it is committed with the others', TIME, async (t) => {
  const on = await connected(t);
  on.write('notes.txt', 'none\n');
  await on.tick();
  on.write('notes*.txt', 'announced\n');
  on.write('notes.txt', 'one\n');
  on.git('add', '-N', 'notes*.txt');
  assert.equal((await on.good('git/status')).status.staged, false);
  const before = on.head();
  const real = readFileSync(join(on.bin, 'git'), 'utf8');
  program(join(on.bin, 'git'), `case " $* " in *' update-ref -m '*) exit 1;; esac`, ...real.split('\n').slice(1));
  await on.tick(15);
  assert.deepEqual([on.head(), names(on.git('status', '--porcelain'))], [before, ['A notes*.txt', ' M notes.txt']]);
  writeFileSync(join(on.bin, 'git'), real);
  assert.deepEqual(await on.tick(30), [on.id]);
  assert.deepEqual([on.git('show', 'HEAD:notes*.txt'), on.git('show', 'HEAD:notes.txt'), on.git('status', '--porcelain')], ['announced', 'one', '']);
  on.write('by hand.txt', 'announced\n');
  on.write('notes.txt', 'two\n');
  on.git('add', '-N', 'by hand.txt');
  await on.good('git/commit', { message: 'By hand', sync: true });
  assert.deepEqual([on.git('show', 'HEAD:by hand.txt'), on.git('show', 'HEAD:notes.txt'), on.git('status', '--porcelain')], ['announced', 'two', '']);
});

test('commits that would be on no branch are not left by a choice in the panel', TIME, async (t) => {
  const on = await connected(t);
  on.git('push', '-q', 'origin', 'main:next');
  on.git('fetch', '-q', 'origin');
  on.git('checkout', '-q', '--detach');
  const shown = async () => on.good('git/status').then((s) => [s.inProgress, s.looseCommits]);
  const choose = (branch) => on.api('git/link', { repo: 'ann/talk', branch });
  assert.deepEqual(await shown(), ['Detached HEAD', false]);
  assert.deepEqual([(await choose('next')).status, on.git('branch', '--show-current')], [200, 'next']);
  on.git('checkout', '-q', '--detach');
  on.git('commit', '-q', '--allow-empty', '-m', 'Loose');
  const loose = on.head();
  assert.deepEqual(await shown(), ['Detached HEAD', true]);
  const refused = await choose('main');
  assert.deepEqual([refused.status, refused.data.error, on.head()], [409, 'Detached HEAD', loose]);
  on.git('branch', 'kept');
  assert.deepEqual(await shown(), ['Detached HEAD', false]);
  assert.deepEqual([(await choose('main')).status, on.git('branch', '--show-current')], [200, 'main']);
  assert.deepEqual(await shown(), [null, false]);
});

test('a commit is not made with an address that git makes up', TIME, async (t) => {
  const on = await connected(t);
  const before = on.head();
  writeFileSync(join(on.home, '.gitconfig'), readFileSync(join(on.home, '.gitconfig'), 'utf8').replace(/\temail.*\n/, ''));
  on.write('notes.txt', 'one\n');
  await on.tick();
  const refused = await on.api('git/commit', { message: 'By hand', sync: true });
  assert.match(refused.data.error, /user\.email/);
  assert.deepEqual([on.head(), names(on.git('status', '--porcelain'))], [before, ['?? notes.txt']]);
});

test('a link in the repository of the person is committed and pulled as in a terminal', TIME, async (t) => {
  const on = await connected(t);
  const peer = on.peer();
  symlinkSync('index.html', join(on.dir, 'mine.html'));
  assert.deepEqual(await on.tick(), [on.id]);
  on.gitOn(peer, 'pull', '-q');
  symlinkSync('index.html', join(peer, 'theirs.html'));
  on.gitOn(peer, 'add', '-A');
  on.gitOn(peer, 'commit', '-qm', 'Link');
  on.gitOn(peer, 'push', '-q', 'origin', 'main');
  const { pull } = await on.good('git/pull', {});
  assert.equal(pull.status, 'fast-forward');
  assert.match(on.git('ls-files', '-s', 'mine.html', 'theirs.html'), /^120000 .*\n120000 /);
});

test('a .gitignore that is a link is left as it is, and nothing is written through it', TIME, async (t) => {
  const on = await connected(t);
  const [there, missing] = ['there', 'missing'].map((name) => join(on.root, name));
  const ignore = join(on.dir, '.gitignore');
  writeFileSync(there, '*.log\n');
  for (const target of [there, missing]) {
    rmSync(ignore);
    symlinkSync(target, ignore);
    on.write('notes.txt', `${target}\n`);
    await on.good('git/commit', { message: 'Link', sync: true });
    assert.deepEqual([readFileSync(there, 'utf8'), existsSync(missing), readlinkSync(ignore)], ['*.log\n', false, target]);
    assert.deepEqual(
      names(on.git('ls-files')).filter((name) => /session/.test(name)),
      [],
    );
  }
});
