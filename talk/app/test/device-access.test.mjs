import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../server/config.ts';
import { findGit } from '../server/device-git.ts';
import { readTalkFolder } from '../server/device.ts';
import { cloneRepo, gitCommitAndSync, gitEnv, gitFetch, linkGitRepo, listRepositories, ownRepositories, useGit } from '../server/git.ts';
import { computer, program } from './helpers/computer.mjs';
import { boot, folder, REPO_ROOT, talkIn } from './helpers/device.mjs';
import { github } from './helpers/github.mjs';

const TIME = { timeout: 120_000 };
const TOKEN = 'ghu_0123456789abcdef';
const ANN = { login: 'ann', name: 'Ann Lee-Park', email: '7+ann@users.noreply.github.com', token: TOKEN };
const ACTOR = { login: 'device', role: 'member' };
const ALL = { has: () => true, add() {} };
const POINTER = (size) => `version https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize ${size}\n`;

async function inside(t, { account = ANN, config = '', options = { token: TOKEN } } = {}) {
  const on = computer(t, { git: false });
  on.insideApp();
  writeFileSync(join(on.home, '.gitconfig'), config);
  const site = await github(t, on, options);
  useGit(await findGit(), ALL, async () => account);
  t.after(() => useGit(null));
  const settings = loadConfig(
    {},
    { repoRoot: REPO_ROOT, dataDir: join(on.root, 'data'), githubHost: site.url, githubApiBase: site.url, allowSharedDeckOrigin: true },
  );
  const dir = talkIn(on.root, 'talk');
  const sync = () =>
    gitCommitAndSync(dir, settings, {
      repo: 'ann/talk',
      branch: 'main',
      message: 'Outline',
      authorName: 'Device',
      authorEmail: 'device@example.com',
      actor: ACTOR,
    });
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
  assert.equal(await gitFetch(on.dir, on.settings, 'ann/talk', 'main', ACTOR), true);
  const copy = join(on.root, 'copy');
  mkdirSync(copy);
  await cloneRepo(on.settings, 'ann/talk', copy, new AbortController().signal, readTalkFolder);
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
  const line = readFileSync(join(on.root, 'git.log'), 'utf8')
    .split('\x1e')
    .find((call) => call.includes(' ls-files ') || call.includes(' init ') || call.includes(' config '));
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
  const asks = program(join(on.root, 'asks'), `: > '${asked}'`, 'echo ann');
  writeFileSync(
    join(on.home, '.gitconfig'),
    `[user]\n\tname = Ann\n\temail = ann@example.com\n[core]\n\taskPass = ${asks}\n[credential]\n\thelper = ${asks}\n`,
  );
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
  assert.deepEqual([gitEnv().GIT_HTTP_LOW_SPEED_LIMIT, gitEnv().GIT_HTTP_LOW_SPEED_TIME], ['1', '30']);
  on.remote('ann/talk');
  await linkGitRepo(on.dir, on.settings, 'ann/talk');
  on.site.state.stalled = true;
  const { env, ...git } = await findGit();
  useGit({ ...git, env: { ...env, GIT_HTTP_LOW_SPEED_TIME: '1' } }, ALL, async () => ANN);
  assert.equal(gitEnv().GIT_HTTP_LOW_SPEED_TIME, '1');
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
  await cloneRepo(on.settings, 'ann/talk', copy, new AbortController().signal, readTalkFolder);
  assert.ok(existsSync(join(copy, 'index.html')));
  assert.ok(on.site.asked.every(([, sent]) => sent === null));
});

test('the repositories of the person are listed, the ones without write access only for Clone Repository…', TIME, async (t) => {
  const of = (full_name, push, more) => ({ full_name, pushed_at: '2027-01-04T10:00:00Z', private: false, permissions: { push }, ...more });
  const many = Array.from({ length: 120 }, (_, i) => of(`ann/notes-${i}`, true));
  const repositories = [
    of('ann/orbits', true, { private: true }),
    of('group/orbits-old', true, { archived: true }),
    of('group/orbits', false),
    ...many,
    of('group/last-orbits', true),
  ];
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
  useGit(await findGit(), ALL, async () => null);
  assert.deepEqual(await ownRepositories(on.settings, 'read', ''), { owner: '', repositories: [] });
  useGit(await findGit(), ALL, async () => ({ ...ANN, token: 'expired' }));
  await assert.rejects(ownRepositories(on.settings, 'read', ''), /GitHub could not list the repositories of ann \(401\)/);
});

for (const [where, options] of [
  ['the git inside the app', { git: false }],
  ['the git of the computer', {}],
])
  test(`with ${where} and without Git LFS, a repository with files of Git LFS is cloned, and neither Auto-Backup nor Commit and Sync commits anything in it`, TIME, async (t) => {
    const on = computer(t, options);
    if (options.git === false) on.insideApp();
    else on.withoutLfs();
    const started = await boot(t);
    const remote = on.remote('ann/orbits');
    const made = talkIn(on.root, 'made');
    on.git(made, 'init', '-q', '-b', 'main');
    writeFileSync(join(made, '.gitattributes'), '*.mp4 filter=lfs diff=lfs merge=lfs -text\n');
    writeFileSync(join(made, 'a.mp4'), POINTER(5));
    on.git(made, 'add', '-A');
    on.git(made, 'commit', '-q', '-m', 'First');
    on.git(made, 'push', '-q', remote, 'main');
    if (options.git === false)
      appendFileSync(
        join(on.home, '.gitconfig'),
        '[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n',
      );
    const res = await started.app.post('/api/device/clone', { repo: 'ann/orbits', folder: folder(t) });
    assert.equal(res.status, 200, res.text);
    const talk = `/api/projects/${res.data.id}`;
    const [{ folder: dir }] = await started.talks();
    assert.equal(readFileSync(join(dir, 'a.mp4'), 'utf8'), POINTER(5));
    assert.equal((await started.app.post(`${talk}/git/link`, { repo: 'ann/orbits', autoBackupMinutes: 15 })).status, 200);
    const before = on.git(remote, 'rev-parse', 'main');
    writeFileSync(join(dir, 'a.mp4'), 'changed');
    assert.deepEqual(await started.running.gitAutoBackup.tick(Date.now() + 20 * 60_000), []);
    assert.match((await started.app.get(`${talk}/git/status`)).data.backupError, /^git lfs failed: [^]*'lfs' is not a git command/);
    assert.match((await started.app.post(`${talk}/git/commit`, { message: 'By hand', sync: true })).data.error, /^git lfs failed: [^]*'lfs' is not a git command/);
    assert.deepEqual([on.git(dir, 'rev-parse', 'HEAD'), on.git(remote, 'rev-parse', 'main')], [before, before]);
    assert.equal(readFileSync(join(dir, 'a.mp4'), 'utf8'), 'changed');
  });
