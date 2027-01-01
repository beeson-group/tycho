import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../server/config.ts';
import { findGit } from '../server/device-git.ts';
import { cloneRepo, gitCommitAndSync, gitEnv, gitFetch, linkGitRepo, listRepositories, ownRepositories, useGit } from '../server/git.ts';
import { computer, program } from './helpers/computer.mjs';
import { boot, folder, REPO_ROOT, talkIn } from './helpers/device.mjs';
import { github } from './helpers/github.mjs';

const TIME = { timeout: 120_000 };
const TOKEN = 'ghu_0123456789abcdef';
const ANN = { login: 'ann', name: 'Ann Lee-Park', email: '7+ann@users.noreply.github.com', token: TOKEN };
const ACTOR = { login: 'device', role: 'member' };
const POINTER = (size) => `version https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize ${size}\n`;

async function inside(t, { account = ANN, config = '', options = { token: TOKEN } } = {}) {
  const on = computer(t, { git: false });
  on.insideApp();
  writeFileSync(join(on.home, '.gitconfig'), config);
  const site = await github(t, on, options);
  useGit(await findGit(), async () => account);
  t.after(() => useGit(null));
  const settings = loadConfig({}, { repoRoot: REPO_ROOT, dataDir: join(on.root, 'data'), githubHost: site.url, githubApiBase: site.url, allowSharedDeckOrigin: true });
  const dir = talkIn(on.root, 'talk');
  const sync = () => gitCommitAndSync(dir, settings, { repo: 'ann/talk', branch: 'main', message: 'Outline', authorName: 'Device', authorEmail: 'device@example.com', actor: ACTOR });
  const log = (format) => on.git(site.path('ann/talk'), 'log', '-1', `--format=${format}`, 'main');
  return { ...on, site, settings, dir, sync, log };
}

test('the git inside the app is the last choice, after each git of the computer that works and is recent', TIME, async (t) => {
  const on = computer(t, { git: false });
  assert.equal(await findGit(), null);
  const own = on.insideApp();
  const shown = ({ file, env, inside: of }) => [file, env.GIT_EXEC_PATH, env.GIT_TEMPLATE_DIR, env.HOME, of];
  assert.deepEqual(shown(await findGit()), [own, dirname(own), '', on.home, true]);
  program(join(on.bin, 'git'), `echo 'git version 2.37.9'`);
  assert.equal((await findGit()).file, own);
  program(join(on.bin, 'git'), `echo 'git version 2.38.0'`);
  assert.deepEqual(shown(await findGit()), [join(on.bin, 'git'), undefined, undefined, on.home, undefined]);
});

test('with the git inside the app, a talk is connected, committed, and pushed with the sign-in of the app, which is written nowhere', TIME, async (t) => {
  const on = await inside(t);
  on.remote('ann/talk');
  await linkGitRepo(on.dir, on.settings, 'ann/talk');
  const done = await on.sync();
  assert.deepEqual([done.commit.committed, done.pushed, done.pushError], [true, true, undefined]);
  assert.equal(on.log('%an <%ae> | %cn <%ce> | %s'), `${ANN.name} <${ANN.email}> | ${ANN.name} <${ANN.email}> | Outline`);
  assert.match(readFileSync(join(on.root, 'git.log'), 'utf8'), / user\.useConfigOnly=true var GIT_AUTHOR_IDENT\x1e/, 'a name that git makes up from the computer is not the name of the person');
  assert.equal(await gitFetch(on.dir, on.settings, 'ann/talk', 'main', ACTOR), true);
  const copy = join(on.root, 'copy');
  mkdirSync(copy);
  await cloneRepo(on.settings, 'ann/talk', copy, new AbortController().signal);
  assert.equal(readFileSync(join(copy, 'index.html'), 'utf8'), readFileSync(join(on.dir, 'index.html'), 'utf8'));
  const secret = [TOKEN, Buffer.from(`x-access-token:${TOKEN}`).toString('base64')];
  for (const text of [readFileSync(join(on.root, 'git.log'), 'utf8'), ...[on.dir, copy].map((dir) => readFileSync(join(dir, '.git', 'config'), 'utf8'))])
    for (const part of secret) assert.ok(!text.includes(part));
  assert.ok(on.site.asked.every(([, sent]) => sent === `basic ${secret[1]}`));
});

test('a remote with an address of SSH is reached with the sign-in of the app', TIME, async (t) => {
  const on = await inside(t);
  on.remote('ann/talk');
  await linkGitRepo(on.dir, on.settings, 'ann/talk');
  const line = readFileSync(join(on.root, 'git.log'), 'utf8').split('\x1e').find((call) => call.includes(' ls-files ') || call.includes(' init ') || call.includes(' config '));
  const settings = line.split(' ').flatMap((word, i, words) => (words[i - 1] === '-c' ? ['-c', word] : []));
  for (const address of ['git@github.com:ann/talk.git', 'ssh://git@github.com/ann/talk.git'])
    assert.equal(on.git(on.dir, ...settings, 'ls-remote', '--get-url', address), 'https://github.com/ann/talk.git');
});

test('the name and the email of the git config are kept, also when the person has signed in', TIME, async (t) => {
  const on = await inside(t, { config: '[user]\n\tname = Ann\n\temail = ann@example.com\n' });
  on.remote('ann/talk');
  await linkGitRepo(on.dir, on.settings, 'ann/talk');
  assert.equal((await on.sync()).pushed, true);
  assert.equal(on.log('%an <%ae> | %cn <%ce>'), 'Ann <ann@example.com> | Ann <ann@example.com>');
});

test('without a sign-in a push ends with an error and asks for nothing', TIME, async (t) => {
  const on = await inside(t, { account: null });
  const asked = join(on.root, 'asked');
  const asks = program(join(on.root, 'asks'), `touch '${asked}'`, 'echo ann');
  writeFileSync(join(on.home, '.gitconfig'), `[user]\n\tname = Ann\n\temail = ann@example.com\n[core]\n\taskPass = ${asks}\n[credential]\n\thelper = ${asks}\n`);
  on.git(on.root, 'init', '-q', '-b', 'main', on.dir);
  on.git(on.dir, 'remote', 'add', 'origin', `${on.site.url}/ann/talk.git`);
  on.git(on.dir, 'commit', '-q', '--allow-empty', '-m', 'First');
  on.remote('ann/talk');
  await assert.rejects(on.sync(), /could not read Username/);
  assert.equal(existsSync(asked), false);
  assert.equal(on.git(on.dir, 'log', '--format=%s'), 'Outline\nFirst');
});

test('a push to a server that does not answer ends', TIME, async (t) => {
  const on = await inside(t);
  assert.deepEqual([gitEnv().GIT_HTTP_LOW_SPEED_LIMIT, gitEnv().GIT_HTTP_LOW_SPEED_TIME], ['1', '60']);
  on.remote('ann/talk');
  await linkGitRepo(on.dir, on.settings, 'ann/talk');
  on.site.state.stalled = true;
  const { env, ...git } = await findGit();
  useGit({ ...git, env: { ...env, GIT_HTTP_LOW_SPEED_TIME: '1' } }, async () => ANN);
  await assert.rejects(on.sync(), /too slow/i);
});

test('a public repository is cloned without a sign-in', TIME, async (t) => {
  const on = await inside(t, { account: null, options: {} });
  const remote = on.remote('ann/talk');
  on.git(on.root, 'clone', '-q', remote, join(on.root, 'made'));
  talkIn(on.root, 'made');
  on.git(join(on.root, 'made'), 'add', '-A');
  on.git(join(on.root, 'made'), '-c', 'user.name=Ann', '-c', 'user.email=ann@example.com', 'commit', '-q', '-m', 'First');
  on.git(join(on.root, 'made'), 'push', '-q', remote, 'HEAD:main');
  const copy = join(on.root, 'copy');
  mkdirSync(copy);
  await cloneRepo(on.settings, 'ann/talk', copy, new AbortController().signal);
  assert.ok(existsSync(join(copy, 'index.html')));
  assert.ok(on.site.asked.every(([, sent]) => sent === null));
});

test('the repositories of the person are listed, the ones without write access only for Clone Repository…', TIME, async (t) => {
  const of = (full_name, push, more) => ({ full_name, pushed_at: '2027-01-04T10:00:00Z', private: false, permissions: { push }, ...more });
  const many = Array.from({ length: 120 }, (_, i) => of(`ann/notes-${i}`, true));
  const repositories = [of('ann/orbits', true, { private: true }), of('group/orbits-old', true, { archived: true }), of('group/orbits', false), ...many, of('group/last-orbits', true)];
  const on = await inside(t, { options: { token: TOKEN, repositories } });
  const time = Date.parse('2027-01-04T10:00:00Z');
  const named = async (...args) => (await ownRepositories(on.settings, ...args)).repositories.map((r) => r.repo);
  assert.deepEqual(await listRepositories(on.settings, ACTOR, 'Orbits'), {
    owner: 'ann',
    repositories: [
      { repo: 'ann/orbits', time, private: true },
      { repo: 'group/last-orbits', time, private: false },
    ],
  });
  assert.deepEqual(await named('read', 'orbits'), ['ann/orbits', 'group/orbits', 'group/last-orbits']);
  assert.equal((await named('read', '')).length, 20);
  useGit(await findGit(), async () => null);
  assert.deepEqual(await ownRepositories(on.settings, 'read', ''), { owner: '', repositories: [] });
  useGit(await findGit(), async () => ({ ...ANN, token: 'expired' }));
  await assert.rejects(ownRepositories(on.settings, 'read', ''), /GitHub could not list the repositories of ann \(401\)/);
});

for (const [where, options] of [
  ['the git inside the app', { git: false }],
  ['the git of the computer', {}],
])
  test(`with ${where} and without Git LFS, a repository with files of Git LFS is cloned, and Auto-Backup never commits a changed pointer file`, TIME, async (t) => {
    const on = computer(t, options);
    if (options.git === false) on.insideApp();
    const started = await boot(t);
    const remote = on.remote('ann/orbits');
    const made = talkIn(on.root, 'made');
    on.git(made, 'init', '-q', '-b', 'main');
    writeFileSync(join(made, '.gitattributes'), '*.mp4 filter=lfs diff=lfs merge=lfs -text\n');
    for (const name of ['a b.mp4', '[c].mp4']) writeFileSync(join(made, name), POINTER(5));
    writeFileSync(join(made, 'raw.mp4'), 'raw');
    writeFileSync(join(made, 'notes.txt'), 'one\n');
    on.git(made, 'add', '-A');
    on.git(made, 'commit', '-q', '-m', 'First');
    on.git(made, 'push', '-q', remote, 'main');
    if (options.git === false) appendFileSync(join(on.home, '.gitconfig'), '[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n');
    const res = await started.app.post('/api/device/clone', { repo: 'ann/orbits', folder: folder(t) });
    assert.equal(res.status, 200, res.text);
    const talk = `/api/projects/${res.data.id}`;
    const [{ folder: dir }] = await started.talks();
    assert.equal(readFileSync(join(dir, 'a b.mp4'), 'utf8'), POINTER(5));
    const backup = async (minutes) => {
      assert.equal((await started.app.post(`${talk}/git/link`, { repo: 'ann/orbits', autoBackupMinutes: 15 })).status, 200);
      await started.running.gitAutoBackup.tick(Date.now() + minutes * 60_000);
      return on.git(remote, 'log', '-1', '--name-only', '--format=%an', 'main').split('\n').filter(Boolean);
    };
    for (const name of ['a b.mp4', '[c].mp4', 'raw.mp4', 'new.mp4', 'notes.txt']) writeFileSync(join(dir, name), 'changed');
    assert.deepEqual(await backup(20), ['Ann Lee', '.gitignore', 'new.mp4', 'notes.txt', 'raw.mp4']);
    assert.equal(on.git(remote, 'show', 'main:a b.mp4'), POINTER(5).trim());
    assert.equal(readFileSync(join(dir, 'a b.mp4'), 'utf8'), 'changed');
    writeFileSync(join(dir, 'a b.mp4'), POINTER(6));
    rmSync(join(dir, '[c].mp4'));
    assert.deepEqual(await backup(40), ['Ann Lee', '[c].mp4', 'a b.mp4']);
    writeFileSync(join(dir, 'a b.mp4'), 'changed');
    const pushed = await started.app.post(`${talk}/git/commit`, { message: 'Video', sync: true });
    assert.equal(pushed.data.pushed, true, pushed.text);
    assert.equal(on.git(remote, 'show', 'main:a b.mp4'), 'changed');
  });
