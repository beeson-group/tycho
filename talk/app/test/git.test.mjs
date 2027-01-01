import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig } from '../server/config.ts';
import { collectCoAuthors, createAppJwt, gitDiff, gitEnv, githubHooks, gitStatus, recordCommitCursor } from '../server/git.ts';
import { startAppServer } from '../server/http.ts';
import { personIdOf } from '../../src/edit/people.ts';

const send = (url, init = {}) =>
  fetch(url, init.method && init.method !== 'GET' ? { ...init, headers: { Origin: new URL(url).origin, 'X-Slides-App': '1', ...init.headers } } : init);

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: PEER_ENV }).trim();

const PEER_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Remote Peer',
  GIT_AUTHOR_EMAIL: 'peer@example.com',
  GIT_COMMITTER_NAME: 'Remote Peer',
  GIT_COMMITTER_EMAIL: 'peer@example.com',
};

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

async function login(base, loginName, name, isOrgMember = false) {
  const res = await send(`${base}/api/auth/dev-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ login: loginName, name, isOrgMember }),
  });
  assert.equal(res.status, 200);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const { user } = await res.json();
  return { cookie, user };
}

test('createAppJwt produces valid RS256 signed JWT', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
  const token = createAppJwt('12345', pem, 1700000000);
  const [h, p, s] = token.split('.');
  assert.ok(h && p && s);
  const header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
  const payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
  assert.equal(header.alg, 'RS256');
  assert.equal(payload.iss, '12345');
  assert.equal(payload.iat, 1699999940);
  assert.equal(payload.exp, 1700000540);
  const verifier = createVerify('RSA-SHA256');
  verifier.update(`${h}.${p}`);
  assert.equal(verifier.verify(publicKey, Buffer.from(s, 'base64url')), true);
});

test('GitHub sync pane supports co-author attribution, safe pull, a stop at a conflict, and auto-backup', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-test-'));
  const dataDir = join(root, 'data');
  const bareRemote = join(root, 'remote.git');
  const peerDir = join(root, 'peer');
  execFileSync('git', ['init', '--bare', '-b', 'main', bareRemote]);

  const config = loadConfig(
    {},
    {
      host: '127.0.0.1',
      port: 0,
      dataDir,
      repoRoot: REPO_ROOT,
      devAuth: true,
      secureCookies: false,
      adminLogins: ['alice'],
      allowLocalGitRemotes: true,
    },
  );
  const srv = await startAppServer(config, { log: () => {} });
  t.after(async () => {
    await srv.close();
    rmSync(root, { recursive: true, force: true });
  });

  const alice = await login(srv.url, 'alice', 'Alice');
  const bob = await login(srv.url, 'bob', 'Bob', true);
  const carol = await login(srv.url, 'carol', 'Carol', true);

  const created = await send(`${srv.url}/api/projects`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Git Sync Talk', template: 'blank' }),
  });
  assert.equal(created.status, 201);
  const { project } = await created.json();

  for (const [who, role] of [[bob, 'editor'], [carol, 'viewer']]) {
    await send(`${srv.url}/api/projects/${project.id}/shares`, {
      method: 'POST',
      headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: who.user.login, role }),
    });
    await send(`${srv.url}/api/projects/${project.id}/invite/respond`, {
      method: 'POST',
      headers: { Cookie: who.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'accept' }),
    });
  }

  const editorLink = await send(`${srv.url}/api/projects/${project.id}/git/link`, {
    method: 'POST',
    headers: { Cookie: bob.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo: bareRemote, branch: 'main' }),
  });
  assert.equal(editorLink.status, 403);

  const bobCreated = await send(`${srv.url}/api/projects`, {
    method: 'POST',
    headers: { Cookie: bob.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Bob Talk', template: 'blank' }),
  });
  assert.equal(bobCreated.status, 201);
  const bobProject = (await bobCreated.json()).project;
  const ownerLocalLink = await send(`${srv.url}/api/projects/${bobProject.id}/git/link`, {
    method: 'POST',
    headers: { Cookie: bob.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo: bareRemote, branch: 'main' }),
  });
  assert.equal(ownerLocalLink.status, 403);

  const viewerCommit = await send(`${srv.url}/api/projects/${project.id}/git/commit`, {
    method: 'POST',
    headers: { Cookie: carol.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'Should fail' }),
  });
  assert.equal(viewerCommit.status, 403);

  const linkRes = await send(`${srv.url}/api/projects/${project.id}/git/link`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo: bareRemote, branch: 'main', autoBackupMinutes: 5 }),
  });
  assert.equal(linkRes.status, 200);

  const orig = await (await send(`${srv.url}/api/projects/${project.id}/files/index.html`, { headers: { Cookie: bob.cookie } })).json();
  const bobEdit = orig.text.replace('Start editing here.', 'Bob edited slide one.');
  const putBob = await send(`${srv.url}/api/projects/${project.id}/files/index.html`, {
    method: 'PUT',
    headers: { Cookie: bob.cookie },
    body: bobEdit,
  });
  assert.equal(putBob.status, 200);

  const syncRes = await send(`${srv.url}/api/projects/${project.id}/git/commit`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'Initial slide sync', sync: true }),
  });
  assert.equal(syncRes.status, 200);
  const syncData = await syncRes.json();
  assert.equal(syncData.commit.committed, true);
  assert.equal(syncData.pushed, true);
  assert.equal(syncData.coAuthors.some((c) => c.name === 'Bob'), true);

  const showBody = execFileSync('git', ['--git-dir', bareRemote, 'log', '-1', '--format=%B', 'main'], { encoding: 'utf8' });
  assert.match(showBody, /Co-authored-by: Bob <bob@users\.noreply\.github\.com>/);
  const treeFiles = execFileSync('git', ['--git-dir', bareRemote, 'ls-tree', '-r', '--name-only', 'main'], { encoding: 'utf8' });
  assert.doesNotMatch(treeFiles, /\.session/);

  execFileSync('git', ['clone', bareRemote, peerDir]);
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Remote Peer',
    GIT_AUTHOR_EMAIL: 'peer@example.com',
    GIT_COMMITTER_NAME: 'Remote Peer',
    GIT_COMMITTER_EMAIL: 'peer@example.com',
  };
  writeFileSync(join(peerDir, 'preamble.tex'), '\\newcommand{\\vecx}{\\mathbf{x}}\n', 'utf8');
  execFileSync('git', ['-C', peerDir, 'add', 'preamble.tex'], { env: gitEnv });
  execFileSync('git', ['-C', peerDir, 'commit', '-m', 'Add macro remotely'], { env: gitEnv });
  execFileSync('git', ['-C', peerDir, 'push', 'origin', 'main'], { env: gitEnv });

  const stale = await (await send(`${srv.url}/api/projects/${project.id}/git/status`, { headers: { Cookie: alice.cookie } })).json();
  assert.equal(stale.status.behind, 0);
  const fetched = await (await send(`${srv.url}/api/projects/${project.id}/git/status?fetch=1`, { headers: { Cookie: alice.cookie } })).json();
  assert.equal(fetched.status.behind, 1);

  const cleanPull = await send(`${srv.url}/api/projects/${project.id}/git/pull`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(cleanPull.status, 200);
  const cleanPullData = await cleanPull.json();
  assert.ok(cleanPullData.pull.status === 'fast-forward' || cleanPullData.pull.status === 'merged');
  const pulledPreamble = readFileSync(join(srv.pool.projectDir(project.id), 'preamble.tex'), 'utf8');
  assert.match(pulledPreamble, /\\vecx/);

  const peerDeck = readFileSync(join(peerDir, 'index.html'), 'utf8').replace('Bob edited slide one.', 'Remote conflicting headline.');
  writeFileSync(join(peerDir, 'index.html'), peerDeck, 'utf8');
  execFileSync('git', ['-C', peerDir, 'add', 'index.html'], { env: gitEnv });
  execFileSync('git', ['-C', peerDir, 'commit', '-m', 'Remote conflicting edit'], { env: gitEnv });
  execFileSync('git', ['-C', peerDir, 'push', 'origin', 'main'], { env: gitEnv });

  const localDeck = bobEdit.replace('Bob edited slide one.', 'Local conflicting headline.');
  await send(`${srv.url}/api/projects/${project.id}/files/index.html`, {
    method: 'PUT',
    headers: { Cookie: alice.cookie },
    body: localDeck,
  });

  const conflictPull = await send(`${srv.url}/api/projects/${project.id}/git/pull`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(conflictPull.status, 200);
  const conflictData = await conflictPull.json();
  assert.equal(conflictData.pull.status, 'conflict');
  assert.equal(conflictData.pull.conflicts, 1);

  const liveHtml = readFileSync(join(srv.pool.projectDir(project.id), 'index.html'), 'utf8');
  assert.doesNotMatch(liveHtml, /^<{7}/m);
  assert.doesNotMatch(liveHtml, /^={7}/m);
  assert.doesNotMatch(liveHtml, /^>{7}/m);
  assert.match(liveHtml, /Local conflicting headline/);

  assert.equal(execFileSync('git', ['--git-dir', bareRemote, 'for-each-ref', '--format=%(refname)'], { encoding: 'utf8' }).trim(), 'refs/heads/main');

  const logRes = await send(`${srv.url}/api/projects/${project.id}/git/log`, { headers: { Cookie: carol.cookie } });
  assert.equal(logRes.status, 200);
  const { commits } = await logRes.json();
  assert.ok(commits.length >= 2);

  await send(`${srv.url}/api/projects/${project.id}/files/references.bib`, {
    method: 'PUT',
    headers: { Cookie: alice.cookie },
    body: '@article{test2026, author={Test}, title={Auto}, year={2026}}\n',
  });
  assert.deepEqual(await srv.gitAutoBackup.tick(Date.now() + 10 * 60_000), []);
});

test('co-authors are counted from the last commit on, across compaction of the history and auto-backups', () => {
  const dir = mkdtempSync(join(tmpdir(), 'slides-coauthors-test-'));
  try {
    mkdirSync(join(dir, '.session'));
    const members = ['alice', 'bob', 'carol', 'dave'].map((login) => ({ userId: `u-${login}`, login, name: login }));
    const pid = (login) => personIdOf(`u-${login}`);
    const write = (lines) => writeFileSync(join(dir, '.session', 'history.jsonl'), lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
    const names = (primary) => collectCoAuthors(dir, primary, members).map((c) => c.name).sort();

    const first = [{ kind: 'version', id: 'v1', time: 1, authors: [pid('alice'), pid('bob')] }, { kind: 'open', author: pid('carol') }];
    write(first);
    assert.deepEqual(names('u-alice'), ['bob', 'carol']);
    assert.deepEqual(names(null), ['alice', 'bob', 'carol']);
    recordCommitCursor(dir);
    assert.deepEqual(names('u-alice'), []);

    const second = [...first, { kind: 'version', id: 'v2', time: 2, authors: [pid('carol'), pid('dave')] }];
    write(second);
    assert.deepEqual(names('u-alice'), ['dave']);
    recordCommitCursor(dir);

    write([{ kind: 'version', id: 'v2', time: 2, authors: [pid('carol'), pid('dave')] }, { kind: 'version', id: 'v3', time: 3, authors: [pid('bob')] }]);
    assert.deepEqual(names(null), ['bob']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the environment of git contains no secret of the server', () => {
  const before = process.env.TYCHO_TALK_GITHUB_APP_PRIVATE_KEY;
  process.env.TYCHO_TALK_GITHUB_APP_PRIVATE_KEY = 'secret-key';
  try {
    const env = gitEnv();
    assert.equal(env.TYCHO_TALK_GITHUB_APP_PRIVATE_KEY, undefined);
    assert.equal(Object.keys(env).some((k) => k.startsWith('TYCHO_TALK_')), false);
    assert.equal(env.GIT_TERMINAL_PROMPT, '0');
  } finally {
    if (before === undefined) delete process.env.TYCHO_TALK_GITHUB_APP_PRIVATE_KEY;
    else process.env.TYCHO_TALK_GITHUB_APP_PRIVATE_KEY = before;
  }
});

test('the diff of the Git drawer leaves out project.json and tex.js before it is cut to its size limit', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'slides-diff-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, 'init', '-q');
  for (const file of ['index.html', 'project.json', 'tex.js']) writeFileSync(join(dir, file), 'one\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'start');
  writeFileSync(join(dir, 'tex.js'), 'x'.repeat(300 * 1024));
  writeFileSync(join(dir, 'project.json'), 'two\n');
  writeFileSync(join(dir, 'index.html'), 'two\n');
  mkdirSync(join(dir, 'figures'));
  writeFileSync(join(dir, 'figures', 'tex.js'), 'kept\n');
  const { diff, truncated } = await gitDiff(dir);
  assert.equal(truncated, false);
  assert.match(diff, /diff --git a\/index\.html /);
  assert.match(diff, /figures\/tex\.js/);
  assert.doesNotMatch(diff, /a\/(project\.json|tex\.js) /);
});

test('the diff of the Git drawer shows staged files before the first commit', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'slides-diff-unborn-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, 'init', '-q');
  writeFileSync(join(dir, 'notes.txt'), 'staged\n');
  writeFileSync(join(dir, 'project.json'), 'one\n');
  git(dir, 'add', '.');
  const { diff } = await gitDiff(dir);
  assert.match(diff, /diff --git a\/notes\.txt /);
  assert.match(diff, /\+staged/);
  assert.doesNotMatch(diff, /project\.json/);
});

async function gitServer(t, dataDir, extra = {}) {
  const config = loadConfig({}, { host: '127.0.0.1', port: 0, dataDir, repoRoot: REPO_ROOT, devAuth: true, secureCookies: false, adminLogins: ['alice'], allowLocalGitRemotes: true, githubOrg: 'beeson-group', ...extra });
  const srv = await startAppServer(config, { log: () => {} });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await srv.close();
  };
  t.after(close);
  return { srv, close };
}

const post = (srv, cookie, path, body = {}) =>
  send(`${srv.url}${path}`, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function newProject(srv, who, title) {
  const res = await post(srv, who.cookie, '/api/projects', { title, template: 'blank' });
  assert.equal(res.status, 201);
  return (await res.json()).project;
}

test('links to GitHub are checked against the account, and only the git routes change them', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-link-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { srv } = await gitServer(t, join(root, 'data'));
  const granted = new Map();
  const permission = githubHooks.permission;
  githubHooks.permission = async (_config, repo, loginName) => granted.get(`${repo}:${loginName}`) ?? 'none';
  t.after(() => {
    githubHooks.permission = permission;
  });
  const bob = await login(srv.url, 'bob', 'Bob', true);
  const project = await newProject(srv, bob, 'Bob Talk');
  const base = `/api/projects/${project.id}`;
  const dir = srv.pool.projectDir(project.id);

  assert.equal((await post(srv, bob.cookie, `${base}/git/link`, { repo: 'beeson-group/talk' })).status, 403);
  granted.set('beeson-group/talk:bob', 'read');
  assert.equal((await post(srv, bob.cookie, `${base}/git/link`, { repo: 'beeson-group/talk' })).status, 403);
  granted.set('elsewhere/talk:bob', 'admin');
  assert.equal((await post(srv, bob.cookie, `${base}/git/link`, { repo: 'elsewhere/talk' })).status, 403);
  granted.set('beeson-group/talk:bob', 'write');
  for (const branch of ['topic//name', 'HEAD', '-x', 'a..b', 'x@{1}']) {
    assert.equal((await post(srv, bob.cookie, `${base}/git/link`, { repo: 'beeson-group/talk', branch })).status, 400, branch);
  }
  const linked = await post(srv, bob.cookie, `${base}/git/link`, { repo: 'beeson-group/talk', branch: 'slides', autoBackupMinutes: 5 });
  assert.equal(linked.status, 200);
  assert.equal(git(dir, 'remote', 'get-url', 'origin'), 'https://github.com/beeson-group/talk.git');

  const patched = await send(`${srv.url}${base}`, {
    method: 'PATCH',
    headers: { Cookie: bob.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Renamed', githubRepo: 'elsewhere/evil', githubBranch: 'x', autoBackupMinutes: 1 }),
  });
  assert.equal(patched.status, 400);
  assert.equal((await (await send(`${srv.url}${base}`, { headers: { Cookie: bob.cookie } })).json()).project.title, 'Bob Talk');
  const status = await (await send(`${srv.url}${base}/git/status`, { headers: { Cookie: bob.cookie } })).json();
  assert.deepEqual([status.githubRepo, status.githubBranch, status.autoBackupMinutes], ['beeson-group/talk', 'slides', 5]);

  const unlinked = await post(srv, bob.cookie, `${base}/git/unlink`);
  assert.equal(unlinked.status, 200);
  assert.equal(git(dir, 'remote'), '');
  const after = await (await send(`${srv.url}${base}/git/status`, { headers: { Cookie: bob.cookie } })).json();
  assert.deepEqual([after.githubRepo, after.autoBackupMinutes], [null, 0]);
  assert.deepEqual(await srv.store.listScheduledBackups(), []);
});

test('the Git status and a pull of a GitHub repository need read access of the person who starts them, a push needs write access, and an auto-backup needs that of the owner', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-access-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const hub = join(root, 'hub');
  const bare = join(hub, 'beeson-group', 'talk.git');
  mkdirSync(dirname(bare), { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const { srv } = await gitServer(t, join(root, 'data'), { githubHost: pathToFileURL(hub).href });
  const granted = new Map([['beeson-group/talk:bob', 'write']]);
  const permission = githubHooks.permission;
  githubHooks.permission = async (_config, repo, loginName) => granted.get(`${repo}:${loginName}`) ?? 'none';
  t.after(() => {
    githubHooks.permission = permission;
  });
  const bob = await login(srv.url, 'bob', 'Bob', true);
  const carol = await login(srv.url, 'carol', 'Carol', true);
  const project = await newProject(srv, bob, 'Access');
  const base = `/api/projects/${project.id}`;
  assert.equal((await post(srv, bob.cookie, `${base}/git/link`, { repo: 'beeson-group/talk', autoBackupMinutes: 5 })).status, 200);
  assert.equal((await (await post(srv, bob.cookie, `${base}/git/commit`, { message: 'Init', sync: true })).json()).pushed, true);
  await post(srv, bob.cookie, `${base}/shares`, { login: 'carol', role: 'editor' });
  await post(srv, carol.cookie, `${base}/invite/respond`, { action: 'accept' });
  const remoteHead = () => execFileSync('git', ['--git-dir', bare, 'rev-parse', 'main'], { encoding: 'utf8' }).trim();
  const start = remoteHead();

  const edit = async (who, text) => {
    const cur = await (await send(`${srv.url}${base}/files/index.html`, { headers: { Cookie: who.cookie } })).json();
    await send(`${srv.url}${base}/files/index.html`, { method: 'PUT', headers: { Cookie: who.cookie }, body: cur.text.replace(/<p>[^<]*<\/p>/, `<p>${text}</p>`) });
  };
  await edit(carol, 'Carol was here.');
  const writes = [
    ['git/push', {}],
    ['git/commit', { message: 'Sync', sync: true }],
    ['git/offline-branch', { branch: 'carol/offline', start, files: [] }],
  ];
  const refused = async (sub, body, access) => {
    const res = await post(srv, carol.cookie, `${base}/${sub}`, body);
    assert.equal(res.status, 403, sub);
    assert.match((await res.json()).error, new RegExp(`^you need ${access} access to beeson-group/talk to `), sub);
  };
  await refused('git/pull', {}, 'read');
  for (const [sub, body] of writes) await refused(sub, body, 'write');
  const fetched = async () => (await send(`${srv.url}${base}/git/status?fetch=1`, { headers: { Cookie: carol.cookie } })).json();
  assert.match((await fetched()).fetchError, /^you need read access to beeson-group\/talk to fetch from it$/);
  assert.equal((await (await post(srv, carol.cookie, `${base}/git/commit`, { message: 'Local only' })).json()).commit.committed, true);
  assert.equal(remoteHead(), start);

  granted.set('beeson-group/talk:carol', 'read');
  const peer = join(root, 'peer');
  execFileSync('git', ['clone', '-q', bare, peer]);
  writeFileSync(join(peer, 'index.html'), readFileSync(join(peer, 'index.html'), 'utf8').replace(/<p>[^<]*<\/p>/, '<p>The peer was here.</p>'));
  git(peer, 'commit', '-q', '-am', 'Peer edit');
  git(peer, 'push', '-q', 'origin', 'main');
  const peerHead = remoteHead();
  assert.equal((await fetched()).fetchError, null);
  for (const [sub, body] of writes) await refused(sub, body, 'write');
  const pulled = await post(srv, carol.cookie, `${base}/git/pull`);
  assert.equal(pulled.status, 200);
  const { pull } = await pulled.json();
  assert.equal(pull.status, 'conflict');
  assert.equal(remoteHead(), peerHead);
  git(peer, 'push', '-q', '-f', 'origin', `${start}:main`);
  granted.set('beeson-group/talk:carol', 'write');
  assert.equal((await post(srv, carol.cookie, `${base}/git/push`)).status, 200);
  assert.notEqual(remoteHead(), start);

  granted.delete('beeson-group/talk:bob');
  assert.equal((await post(srv, bob.cookie, `${base}/git/pull`)).status, 403);
  await edit(bob, 'Bob edited after losing access.');
  const pushed = remoteHead();
  const now = Date.now();
  assert.deepEqual(await srv.gitAutoBackup.tick(now), []);
  assert.equal(remoteHead(), pushed);
  granted.set('beeson-group/talk:bob', 'write');
  assert.deepEqual(await srv.gitAutoBackup.tick(now + 6 * 60_000), [project.id]);
  assert.notEqual(remoteHead(), pushed);
});

test('a project keeps its history on a relink, a branch with unrelated history is refused with a pointer to an empty repository or a new branch, and the backup interval of the refused branch can still be changed', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-unrelated-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [first, other, empty] = ['first.git', 'other.git', 'empty.git'].map((name) => join(root, name));
  for (const bare of [first, other, empty]) execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const talk = join(root, 'talk');
  execFileSync('git', ['init', '-q', '-b', 'main', talk]);
  writeFileSync(join(talk, 'index.html'), '<!doctype html>\n<html><body><div class="reveal"><div class="slides"><section><h2>Other talk</h2></section></div></div></body></html>\n');
  git(talk, 'add', '-A');
  git(talk, 'commit', '-q', '-m', 'Other talk');
  git(talk, 'push', '-q', other, 'main');
  const { srv } = await gitServer(t, join(root, 'data'));
  const alice = await login(srv.url, 'alice', 'Alice');
  const status = async (base) => (await send(`${srv.url}${base}/git/status`, { headers: { Cookie: alice.cookie } })).json();
  const refused = async (res) => {
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /unrelated.*an empty repository or a branch that does not exist yet/);
  };

  const project = await newProject(srv, alice, 'Relinked');
  const base = `/api/projects/${project.id}`;
  const dir = srv.pool.projectDir(project.id);
  assert.equal((await post(srv, alice.cookie, `${base}/git/link`, { repo: first })).status, 200);
  assert.equal((await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Init', sync: true })).json()).pushed, true);
  await refused(await post(srv, alice.cookie, `${base}/git/link`, { repo: other }));
  assert.equal(git(dir, 'remote', 'get-url', 'origin'), first);
  const kept = await status(base);
  assert.deepEqual([kept.githubRepo, kept.status.ahead, kept.status.behind], [first, 0, 0]);

  const unlinked = await newProject(srv, alice, 'Linked late');
  const unlinkedBase = `/api/projects/${unlinked.id}`;
  assert.equal((await (await post(srv, alice.cookie, `${unlinkedBase}/git/commit`, { message: 'Local only' })).json()).commit.committed, true);
  await refused(await post(srv, alice.cookie, `${unlinkedBase}/git/link`, { repo: other }));
  assert.equal(git(srv.pool.projectDir(unlinked.id), 'remote'), '');
  assert.equal((await status(unlinkedBase)).githubRepo, null);
  assert.equal((await post(srv, alice.cookie, `${unlinkedBase}/git/link`, { repo: other, branch: 'slides' })).status, 200);
  assert.equal((await (await post(srv, alice.cookie, `${unlinkedBase}/git/commit`, { message: 'New branch', sync: true })).json()).pushed, true);

  assert.equal((await post(srv, alice.cookie, `${base}/git/link`, { repo: empty, autoBackupMinutes: 5 })).status, 200);
  assert.equal((await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Relinked', sync: true })).json()).pushed, true);
  assert.match(execFileSync('git', ['--git-dir', empty, 'log', '--format=%s', 'main'], { encoding: 'utf8' }), /^Init$/m);

  git(talk, 'push', '-q', '-f', empty, 'main');
  await refused(await post(srv, alice.cookie, `${base}/git/pull`));
  await refused(await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Sync', sync: true }));
  const off = await post(srv, alice.cookie, `${base}/git/link`, { repo: empty, branch: 'main', autoBackupMinutes: 0 });
  assert.equal(off.status, 200);
  assert.deepEqual([(await status(base)).autoBackupMinutes, await srv.store.listScheduledBackups()], [0, []]);
});

test('a link or unlink that cannot be saved keeps the earlier link working', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-bind-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [bare, other] = ['remote.git', 'other.git'].map((name) => join(root, name));
  for (const repo of [bare, other]) execFileSync('git', ['init', '-q', '--bare', '-b', 'main', repo]);
  const { srv } = await gitServer(t, join(root, 'data'));
  const alice = await login(srv.url, 'alice', 'Alice');
  const project = await newProject(srv, alice, 'Bound');
  const base = `/api/projects/${project.id}`;
  const dir = srv.pool.projectDir(project.id);
  assert.equal((await post(srv, alice.cookie, `${base}/git/link`, { repo: bare })).status, 200);
  assert.equal((await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Init', sync: true })).json()).pushed, true);
  const kept = async () => {
    assert.equal(git(dir, 'remote', 'get-url', 'origin'), bare);
    const body = await (await send(`${srv.url}${base}/git/status`, { headers: { Cookie: alice.cookie } })).json();
    assert.deepEqual([body.githubRepo, body.status.ahead], [bare, 0]);
  };

  const setGitBinding = srv.store.setGitBinding;
  srv.store.setGitBinding = async () => {
    throw new Error('the store is down');
  };
  t.after(() => (srv.store.setGitBinding = setGitBinding));
  assert.notEqual((await post(srv, alice.cookie, `${base}/git/link`, { repo: other })).status, 200);
  await kept();
  assert.notEqual((await post(srv, alice.cookie, `${base}/git/unlink`)).status, 200);
  await kept();
  srv.store.setGitBinding = setGitBinding;

  writeFileSync(join(dir, '.git', 'config.lock'), '');
  const locked = await post(srv, alice.cookie, `${base}/git/unlink`);
  rmSync(join(dir, '.git', 'config.lock'));
  assert.notEqual(locked.status, 200);
  await kept();
  assert.equal((await post(srv, alice.cookie, `${base}/git/push`)).status, 200);
});

test('pulls refuse links, submodules, and reserved folders, and fetch failures are reported', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-pull-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bare = join(root, 'remote.git');
  const peer = join(root, 'peer');
  execFileSync('git', ['init', '--bare', '-b', 'main', bare]);
  const { srv } = await gitServer(t, join(root, 'data'));
  const alice = await login(srv.url, 'alice', 'Alice');
  const project = await newProject(srv, alice, 'Safe Talk');
  const base = `/api/projects/${project.id}`;
  const dir = srv.pool.projectDir(project.id);
  assert.equal((await post(srv, alice.cookie, `${base}/git/link`, { repo: bare })).status, 200);
  const synced = await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Start', sync: true })).json();
  assert.equal(synced.pushed, true);

  execFileSync('git', ['clone', '-q', bare, peer]);
  symlinkSync('/etc/hosts', join(peer, 'hosts'));
  git(peer, 'add', 'hosts');
  git(peer, 'commit', '-q', '-m', 'Add a link');
  git(peer, 'push', '-q', 'origin', 'main');
  const head = git(dir, 'rev-parse', 'HEAD');
  const deck = readFileSync(join(dir, 'index.html'), 'utf8');
  const linkPull = await post(srv, alice.cookie, `${base}/git/pull`);
  assert.equal(linkPull.status, 422);
  assert.match((await linkPull.json()).error, /hosts \(a link\)/);

  git(peer, 'rm', '-q', 'hosts');
  mkdirSync(join(peer, '.session'));
  writeFileSync(join(peer, '.session', 'foo'), 'planted\n');
  git(peer, 'add', '-f', '.session/foo');
  git(peer, 'commit', '-q', '-m', 'Plant a session file');
  git(peer, 'push', '-q', 'origin', 'main');
  const sessionPull = await post(srv, alice.cookie, `${base}/git/pull`);
  assert.equal(sessionPull.status, 422);
  assert.match((await sessionPull.json()).error, /\.session\/foo/);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
  assert.equal(readFileSync(join(dir, 'index.html'), 'utf8'), deck);
  assert.equal(existsSync(join(dir, 'hosts')), false);
  assert.equal(existsSync(join(dir, '.session', 'foo')), false);

  assert.equal((await post(srv, alice.cookie, `${base}/git/link`, { repo: join(root, 'missing.git') })).status, 200);
  const failed = await send(`${srv.url}${base}/git/status?fetch=1`, { headers: { Cookie: alice.cookie } });
  assert.equal(failed.status, 200);
  assert.match((await failed.json()).fetchError, /git fetch failed/);
});

test('a refresh after the linked branch was deleted on the remote says so and counts the local commits as ahead', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-gone-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bare = join(root, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const { srv } = await gitServer(t, join(root, 'data'));
  const alice = await login(srv.url, 'alice', 'Alice');
  const project = await newProject(srv, alice, 'Gone');
  const base = `/api/projects/${project.id}`;
  const dir = srv.pool.projectDir(project.id);
  assert.equal((await post(srv, alice.cookie, `${base}/git/link`, { repo: bare })).status, 200);
  assert.equal((await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Init', sync: true })).json()).pushed, true);
  const refresh = async () => (await send(`${srv.url}${base}/git/status?fetch=1`, { headers: { Cookie: alice.cookie } })).json();

  execFileSync('git', ['--git-dir', bare, 'update-ref', '-d', 'refs/heads/main']);
  const gone = await refresh();
  assert.deepEqual([gone.fetchError, gone.branchMissing, gone.status.dirty, gone.status.ahead, gone.status.behind], [null, true, false, 1, 0]);
  assert.equal(git(dir, 'for-each-ref', 'refs/remotes/origin/main'), '');

  rmSync(join(dir, '.git'), { recursive: true, force: true });
  assert.equal((await refresh()).branchMissing, false);
});

test('auto-backup schedules survive a restart and push commits that are ahead', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-backup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bare = join(root, 'remote.git');
  const dataDir = join(root, 'data');
  execFileSync('git', ['init', '--bare', '-b', 'main', bare]);
  const first = await gitServer(t, dataDir);
  const alice = await login(first.srv.url, 'alice', 'Alice');
  const project = await newProject(first.srv, alice, 'Backup Talk');
  const base = `/api/projects/${project.id}`;
  assert.equal((await post(first.srv, alice.cookie, `${base}/git/link`, { repo: bare, autoBackupMinutes: 5 })).status, 200);
  const local = await (await post(first.srv, alice.cookie, `${base}/git/commit`, { message: 'Local only' })).json();
  assert.equal(local.commit.committed, true);
  assert.equal(local.status.dirty, false);
  assert.ok(local.status.ahead > 0);
  await first.close();

  const { srv } = await gitServer(t, dataDir);
  assert.deepEqual(
    (await srv.store.listScheduledBackups()).map((s) => [s.projectId, s.repo, s.minutes]),
    [[project.id, bare, 5]],
  );
  assert.deepEqual(await srv.gitAutoBackup.tick(Date.now()), [project.id]);
  assert.equal(execFileSync('git', ['--git-dir', bare, 'rev-parse', 'main'], { encoding: 'utf8' }).trim(), local.commit.sha);
  assert.deepEqual(await srv.gitAutoBackup.tick(Date.now() + 10 * 60_000), []);
});

test('pulls refuse remote trees without a regular index.html file', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-nodeck-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bare = join(root, 'remote.git');
  const peer = join(root, 'peer');
  execFileSync('git', ['init', '--bare', '-b', 'main', bare]);
  const { srv } = await gitServer(t, join(root, 'data'));
  const alice = await login(srv.url, 'alice', 'Alice');
  const project = await newProject(srv, alice, 'Deck Required');
  const base = `/api/projects/${project.id}`;
  const dir = srv.pool.projectDir(project.id);
  assert.equal((await post(srv, alice.cookie, `${base}/git/link`, { repo: bare })).status, 200);
  const first = await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Start', sync: true })).json();
  assert.equal(first.pushed, true);

  execFileSync('git', ['clone', '-q', bare, peer]);
  git(peer, 'rm', '-q', 'index.html');
  mkdirSync(join(peer, 'index.html'));
  writeFileSync(join(peer, 'index.html', 'nested.html'), '<p>not a deck</p>\n');
  git(peer, 'add', 'index.html/nested.html');
  git(peer, 'commit', '-q', '-m', 'Replace index.html with directory');
  git(peer, 'push', '-q', 'origin', 'main');

  const head = git(dir, 'rev-parse', 'HEAD');
  const deck = readFileSync(join(dir, 'index.html'), 'utf8');
  const pullRes = await post(srv, alice.cookie, `${base}/git/pull`);
  assert.equal(pullRes.status, 422);
  assert.match((await pullRes.json()).error, /index\.html/);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
  assert.equal(readFileSync(join(dir, 'index.html'), 'utf8'), deck);
});

test('repository link accepts GitHub custom roles when permission grants write access', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-customrole-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
  const api = createServer((req, res) => {
    const url = req.url ?? '';
    res.setHeader('Content-Type', 'application/json');
    if (url.endsWith('/app/installations/99/access_tokens')) {
      res.end(JSON.stringify({ token: 'ghs_test_token', expires_at: new Date(Date.now() + 600_000).toISOString() }));
      return;
    }
    if (url.endsWith('/collaborators/bob/permission')) {
      res.end(JSON.stringify({ permission: 'write', role_name: 'Lab Maintainer' }));
      return;
    }
    if (url === '/repos/beeson-group/custom-role-test') {
      res.end(JSON.stringify({ full_name: 'beeson-group/custom-role-test', default_branch: 'talks' }));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  t.after(() => api.close());
  const { port } = api.address();
  const { srv } = await gitServer(t, join(root, 'data'), {
    githubApiBase: `http://127.0.0.1:${port}`,
    githubAppId: '999',
    githubAppInstallationId: '99',
    githubAppPrivateKey: pem,
  });
  const bob = await login(srv.url, 'bob', 'Bob', true);
  const project = await newProject(srv, bob, 'Custom Role');
  const linked = await post(srv, bob.cookie, `/api/projects/${project.id}/git/link`, { repo: 'beeson-group/custom-role-test' });
  assert.equal(linked.status, 200);
  assert.equal((await linked.json()).githubBranch, 'talks');
});

test('auto-backup reloads the schedule inside the lock and pulls clean remote commits before pushing ahead', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-recheck-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bare = join(root, 'remote.git');
  const peer = join(root, 'peer');
  execFileSync('git', ['init', '--bare', '-b', 'main', bare]);
  const { srv } = await gitServer(t, join(root, 'data'));
  const alice = await login(srv.url, 'alice', 'Alice');
  const project = await newProject(srv, alice, 'Ahead And Behind');
  const base = `/api/projects/${project.id}`;
  assert.equal((await post(srv, alice.cookie, `${base}/git/link`, { repo: bare, branch: 'main', autoBackupMinutes: 5 })).status, 200);
  const initial = await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Init', sync: true })).json();
  assert.equal(initial.pushed, true);

  execFileSync('git', ['clone', '-q', bare, peer]);
  writeFileSync(join(peer, 'notes.txt'), 'Remote note\n');
  git(peer, 'add', 'notes.txt');
  git(peer, 'commit', '-q', '-m', 'Remote note');
  git(peer, 'push', '-q', 'origin', 'main');

  const cur = await (await send(`${srv.url}${base}/files/index.html`, { headers: { Cookie: alice.cookie } })).json();
  await send(`${srv.url}${base}/files/index.html`, { method: 'PUT', headers: { Cookie: alice.cookie }, body: cur.text.replace('Start editing here.', 'Local ahead commit') });
  const localOnly = await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Local commit' })).json();
  assert.equal(localOnly.commit.committed, true);

  const ran = await srv.gitAutoBackup.tick(Date.now());
  assert.deepEqual(ran, [project.id]);
  const dir = srv.pool.projectDir(project.id);
  assert.equal(readFileSync(join(dir, 'notes.txt'), 'utf8'), 'Remote note\n');
  const remoteHead = execFileSync('git', ['--git-dir', bare, 'rev-parse', 'main'], { encoding: 'utf8' }).trim();
  assert.equal(git(dir, 'rev-parse', 'HEAD'), remoteHead);

  assert.equal((await post(srv, alice.cookie, `${base}/git/link`, { repo: bare, branch: 'main', autoBackupMinutes: 0 })).status, 200);
  const cur2 = await (await send(`${srv.url}${base}/files/index.html`, { headers: { Cookie: alice.cookie } })).json();
  await send(`${srv.url}${base}/files/index.html`, { method: 'PUT', headers: { Cookie: alice.cookie }, body: cur2.text.replace('Local ahead commit', 'Disabled backup edit') });
  await post(srv, alice.cookie, `${base}/git/commit`, { message: 'After disable' });
  assert.deepEqual(await srv.gitAutoBackup.tick(Date.now() + 20 * 60_000), []);
  assert.equal(execFileSync('git', ['--git-dir', bare, 'rev-parse', 'main'], { encoding: 'utf8' }).trim(), remoteHead);
});

test('repeat edits by the same contributor across consecutive live commits keep co-author trailers', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-repeat-author-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { srv } = await gitServer(t, join(root, 'data'));
  const alice = await login(srv.url, 'alice', 'Alice');
  const bob = await login(srv.url, 'bob', 'Bob', true);
  const project = await newProject(srv, alice, 'Repeat Author');
  const base = `/api/projects/${project.id}`;
  await post(srv, alice.cookie, `${base}/shares`, { login: 'bob', role: 'editor' });
  await post(srv, bob.cookie, `${base}/invite/respond`, { action: 'accept' });

  const firstDeck = await (await send(`${srv.url}${base}/files/index.html`, { headers: { Cookie: bob.cookie } })).json();
  await send(`${srv.url}${base}/files/index.html`, { method: 'PUT', headers: { Cookie: bob.cookie }, body: firstDeck.text.replace('Start editing here.', 'Bob first live edit.') });
  const c1 = await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'First commit' })).json();
  assert.equal(c1.commit.committed, true);
  assert.equal(c1.coAuthors.some((c) => c.name === 'Bob'), true);

  await send(`${srv.url}${base}/files/index.html`, { method: 'PUT', headers: { Cookie: bob.cookie }, body: firstDeck.text.replace('Start editing here.', 'Bob second live edit.') });
  const c2 = await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Second commit' })).json();
  assert.equal(c2.commit.committed, true);
  assert.equal(c2.coAuthors.some((c) => c.name === 'Bob'), true);
  const body = git(srv.pool.projectDir(project.id), 'log', '-1', '--format=%B');
  assert.match(body, /Co-authored-by: Bob <bob@users\.noreply\.github\.com>/);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pausingGit(t, root) {
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const [armed, reached, go] = ['armed', 'reached', 'go'].map((f) => join(root, f));
  writeFileSync(
    join(bin, 'git'),
    `#!/bin/sh\np=$(cat '${armed}' 2>/dev/null)\nif [ -n "$p" ]; then\n  case " $*" in\n    *" $p"*) if rm '${armed}' 2>/dev/null; then : > '${reached}'; while [ ! -e '${go}' ]; do sleep 0.05; done; rm -f '${go}'; fi;;\n  esac\nfi\nexec '${realGit}' "$@"\n`,
  );
  chmodSync(join(bin, 'git'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  t.after(() => (process.env.PATH = path));
  return async (command, start, meanwhile) => {
    writeFileSync(armed, command);
    const pending = start();
    for (let i = 0; i < 400 && !existsSync(reached); i++) await sleep(25);
    assert.ok(existsSync(reached), `git never ran ${command}`);
    rmSync(reached);
    try {
      await meanwhile();
    } finally {
      writeFileSync(go, '');
    }
    return pending;
  };
}

const unixOnly = { skip: process.platform === 'win32' && 'the git wrapper is a shell script' };

test('a live edit made while git stages the deck is credited to the commit that contains it', unixOnly, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-staged-edit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { srv } = await gitServer(t, join(root, 'data'));
  const alice = await login(srv.url, 'alice', 'Alice');
  const bob = await login(srv.url, 'bob', 'Bob', true);
  const during = pausingGit(t, root);

  for (const live of [false, true]) {
    const project = await newProject(srv, alice, `Staged Edit ${live}`);
    const base = `/api/projects/${project.id}`;
    const dir = srv.pool.projectDir(project.id);
    await post(srv, alice.cookie, `${base}/shares`, { login: 'bob', role: 'editor' });
    await post(srv, bob.cookie, `${base}/invite/respond`, { action: 'accept' });
    assert.equal((await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Start' })).json()).commit.committed, true);
    const readDeck = async () => (await (await send(`${srv.url}${base}/files/index.html`, { headers: { Cookie: bob.cookie } })).json()).text;
    const deck = live ? await readDeck() : null;
    writeFileSync(join(dir, 'preamble.tex'), '\\newcommand{\\x}{1}\n');

    const first = await during(
      'add -A',
      () => post(srv, alice.cookie, `${base}/git/commit`, { message: 'Preamble' }),
      async () => {
        const text = deck ?? (await readDeck());
        const edited = text.replace('Start editing here.', 'Bob edits while git stages.');
        assert.notEqual(edited, text);
        await send(`${srv.url}${base}/files/index.html`, { method: 'PUT', headers: { Cookie: bob.cookie }, body: edited });
        for (let i = 0; i < 200 && !readFileSync(join(dir, 'index.html'), 'utf8').includes('Bob edits'); i++) await sleep(50);
        assert.ok(readFileSync(join(dir, 'index.html'), 'utf8').includes('Bob edits'));
      },
    );
    const c1 = await first.json();
    assert.equal(c1.commit.committed, true);
    const staged = git(dir, 'show', 'HEAD:index.html').includes('Bob edits');
    assert.equal(c1.coAuthors.some((c) => c.name === 'Bob'), staged, `live ${live}: staged ${staged}, co-authors ${JSON.stringify(c1.coAuthors)}`);

    writeFileSync(join(dir, 'preamble.tex'), '\\newcommand{\\x}{2}\n');
    const c2 = await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Later' })).json();
    assert.equal(c2.commit.committed, true);
    assert.ok(git(dir, 'show', 'HEAD:index.html').includes('Bob edits'));
    assert.equal(c2.coAuthors.some((c) => c.name === 'Bob'), !staged, `live ${live}: later co-authors ${JSON.stringify(c2.coAuthors)}`);
  }
});

test('a file saved in the editor while a pull updates the worktree is kept', unixOnly, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-saved-file-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { srv } = await gitServer(t, join(root, 'data'));
  const alice = await login(srv.url, 'alice', 'Alice');
  const during = pausingGit(t, root);

  for (const [kind, command] of [
    ['merged', 'commit-tree'],
    ['fast-forward', 'merge -q --ff-only'],
  ]) {
    const bare = join(root, `${kind}.git`);
    const peer = join(root, `${kind}-peer`);
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    const project = await newProject(srv, alice, `Saved During ${kind}`);
    const base = `/api/projects/${project.id}`;
    const dir = srv.pool.projectDir(project.id);
    assert.equal((await post(srv, alice.cookie, `${base}/git/link`, { repo: bare })).status, 200);
    writeFileSync(join(dir, 'preamble.tex'), '% v1\n');
    assert.equal((await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Init', sync: true })).json()).pushed, true);
    execFileSync('git', ['clone', '-q', bare, peer]);
    writeFileSync(join(peer, 'remote.txt'), 'remote\n');
    git(peer, 'add', 'remote.txt');
    git(peer, 'commit', '-q', '-m', 'Peer');
    git(peer, 'push', '-q', 'origin', 'main');
    if (kind === 'merged') {
      writeFileSync(join(dir, 'local.txt'), 'local\n');
      assert.equal((await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Local' })).json()).commit.committed, true);
    }
    const { token } = await (await post(srv, alice.cookie, `/p/${project.id}/.session/hello`, { name: '' })).json();
    let saved;
    const pulled = await during(
      command,
      () => post(srv, alice.cookie, `${base}/git/pull`),
      async () => {
        saved = await send(`${srv.url}/p/${project.id}/.session/source/preamble.tex`, {
          method: 'PUT',
          headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ token, base: '% v1\n', text: '% v2\n' }),
        });
      },
    );
    assert.equal(saved.status, 200);
    const body = await pulled.json();
    assert.equal(pulled.status, 200, JSON.stringify(body));
    assert.equal(body.pull.status, kind);
    assert.equal(readFileSync(join(dir, 'remote.txt'), 'utf8'), 'remote\n');
    assert.equal(readFileSync(join(dir, 'preamble.tex'), 'utf8'), '% v2\n', `${kind} pull`);
  }
});

test('a live edit written during a fast-forward pull is committed and merged instead of failing the pull', unixOnly, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-ff-edit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bare = join(root, 'remote.git');
  const peer = join(root, 'peer');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const { srv } = await gitServer(t, join(root, 'data'));
  const alice = await login(srv.url, 'alice', 'Alice');
  const during = pausingGit(t, root);
  const project = await newProject(srv, alice, 'Edit During Pull');
  const base = `/api/projects/${project.id}`;
  const dir = srv.pool.projectDir(project.id);
  assert.equal((await post(srv, alice.cookie, `${base}/git/link`, { repo: bare })).status, 200);
  assert.equal((await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Init', sync: true })).json()).pushed, true);
  execFileSync('git', ['clone', '-q', bare, peer]);
  writeFileSync(join(peer, 'index.html'), readFileSync(join(peer, 'index.html'), 'utf8').replace('Beeson Group</p>', 'Remote group</p>'));
  git(peer, 'commit', '-q', '-am', 'Peer');
  git(peer, 'push', '-q', 'origin', 'main');
  const readDeck = async () => (await (await send(`${srv.url}${base}/files/index.html`, { headers: { Cookie: alice.cookie } })).json()).text;

  const pulled = await during(
    'merge -q --ff-only',
    () => post(srv, alice.cookie, `${base}/git/pull`),
    async () => {
      await send(`${srv.url}${base}/files/index.html`, { method: 'PUT', headers: { Cookie: alice.cookie }, body: (await readDeck()).replace('First slide</h2>', 'Injected slide</h2>') });
      for (let i = 0; i < 200 && !readFileSync(join(dir, 'index.html'), 'utf8').includes('Injected slide'); i++) await sleep(25);
      assert.ok(readFileSync(join(dir, 'index.html'), 'utf8').includes('Injected slide'));
    },
  );
  const body = await pulled.json();
  assert.equal(pulled.status, 200, JSON.stringify(body));
  assert.equal(body.pull.status, 'merged');
  const committed = git(dir, 'show', 'HEAD:index.html');
  assert.ok(committed.includes('Remote group') && committed.includes('Injected slide'));
  let deck = '';
  for (let i = 0; i < 40 && !((deck = await readDeck()).includes('Remote group') && deck.includes('Injected slide')); i++) await sleep(100);
  assert.ok(deck.includes('Remote group') && deck.includes('Injected slide'));
});

test('a pull takes a remote change to index.html while the file on disk contains conflict markers that the open session refuses, since the deck of the session is the one in HEAD, and is written back to disk after the merge', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-markers-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { srv } = await gitServer(t, join(root, 'data'));
  const alice = await login(srv.url, 'alice', 'Alice');
  const withMarkers = (text) => text.replace('<body', '<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> other\n<body');
  const fixed = (text) => text.replace('</body>', '<!-- fixed -->\n</body>');

  for (const [flow, expected] of [
    ['commit', 'merged'],
    ['sync', 'fast-forward'],
    ['disk', 'merged'],
  ]) {
    const bare = join(root, `${flow}.git`);
    const peer = join(root, `${flow}-peer`);
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    const project = await newProject(srv, alice, `Markers ${flow}`);
    const base = `/api/projects/${project.id}`;
    const dir = srv.pool.projectDir(project.id);
    const pull = async () => {
      const res = await post(srv, alice.cookie, `${base}/git/pull`);
      const body = await res.json();
      assert.equal(res.status, 200, `${flow}: ${JSON.stringify(body)}`);
      return body.pull.status;
    };
    const push = (text, message) => {
      writeFileSync(join(peer, 'index.html'), text);
      git(peer, 'commit', '-q', '-am', message);
      git(peer, 'push', '-q', 'origin', 'main');
    };
    const open = async () => assert.equal((await post(srv, alice.cookie, `/p/${project.id}/.session/hello`, { name: '' })).status, 200);
    assert.equal((await post(srv, alice.cookie, `${base}/git/link`, { repo: bare })).status, 200);
    assert.equal((await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Init', sync: true })).json()).pushed, true);
    execFileSync('git', ['clone', '-q', bare, peer]);
    const clean = readFileSync(join(peer, 'index.html'), 'utf8');
    if (flow === 'disk') {
      push(fixed(clean), 'Peer');
      writeFileSync(join(dir, 'local.txt'), 'local\n');
      assert.equal((await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Local' })).json()).commit.committed, true);
      await open();
      writeFileSync(join(dir, 'index.html'), withMarkers(clean));
    } else {
      await open();
      push(withMarkers(clean), 'Bad merge');
      assert.equal(await pull(), 'fast-forward');
      assert.equal((await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Keep my deck', sync: flow === 'sync' })).json()).commit.committed, true);
      if (flow === 'sync') git(peer, 'pull', '-q', '--ff-only', 'origin', 'main');
      push(fixed(clean), 'Fix merge');
    }

    assert.equal(await pull(), expected, flow);
    assert.equal(await pull(), 'up-to-date', flow);
    const deck = (await (await send(`${srv.url}${base}/files/index.html`, { headers: { Cookie: alice.cookie } })).json()).text;
    for (const text of [git(dir, 'show', 'HEAD:index.html'), readFileSync(join(dir, 'index.html'), 'utf8'), deck]) {
      assert.ok(text.includes('<!-- fixed -->') && !text.includes('<<<<<<<'), flow);
    }
  }
});

test('a scheduled backup stops at a conflict, makes no branch, and commits nothing until it is resolved', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-conflict-reuse-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bare = join(root, 'remote.git');
  const peer = join(root, 'peer');
  execFileSync('git', ['init', '--bare', '-b', 'main', bare]);
  const { srv } = await gitServer(t, join(root, 'data'));
  const alice = await login(srv.url, 'alice', 'Alice');
  const project = await newProject(srv, alice, 'Conflict Reuse');
  const base = `/api/projects/${project.id}`;
  assert.equal((await post(srv, alice.cookie, `${base}/git/link`, { repo: bare, branch: 'main', autoBackupMinutes: 5 })).status, 200);
  assert.equal((await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Init', sync: true })).json()).pushed, true);

  execFileSync('git', ['clone', '-q', bare, peer]);
  writeFileSync(join(peer, 'index.html'), readFileSync(join(peer, 'index.html'), 'utf8').replace('Start editing here.', 'Peer text.'));
  git(peer, 'commit', '-q', '-am', 'Peer edit');
  git(peer, 'push', '-q', 'origin', 'main');
  const cur = await (await send(`${srv.url}${base}/files/index.html`, { headers: { Cookie: alice.cookie } })).json();
  await send(`${srv.url}${base}/files/index.html`, { method: 'PUT', headers: { Cookie: alice.cookie }, body: cur.text.replace('Start editing here.', 'Local text.') });
  assert.equal((await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Local edit' })).json()).commit.committed, true);

  const dir = srv.pool.projectDir(project.id);
  const refs = (where) => execFileSync('git', [...where, 'for-each-ref', '--format=%(refname)', 'refs/heads'], { encoding: 'utf8' }).trim();
  const now = Date.now();
  assert.deepEqual(await srv.gitAutoBackup.tick(now), [project.id]);
  const status = async () => (await send(`${srv.url}${base}/git/status`, { headers: { Cookie: alice.cookie } })).json();
  assert.equal((await status()).conflicts.slides.length, 1);
  const head = git(dir, 'rev-parse', 'HEAD');
  writeFileSync(join(dir, 'notes.txt'), 'A note\n');
  assert.deepEqual(await srv.gitAutoBackup.tick(now + 6 * 60_000), []);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
  for (const where of [['--git-dir', bare], ['-C', dir]]) assert.equal(refs(where), 'refs/heads/main');
});

test('a backup tick reads the list of schedules once and then only the schedule of each due project', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-schedule-reads-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bare = join(root, 'remote.git');
  execFileSync('git', ['init', '--bare', '-b', 'main', bare]);
  const { srv } = await gitServer(t, join(root, 'data'));
  const alice = await login(srv.url, 'alice', 'Alice');
  const ids = [];
  for (const title of ['Idle One', 'Idle Two']) {
    const project = await newProject(srv, alice, title);
    assert.equal((await post(srv, alice.cookie, `/api/projects/${project.id}/git/link`, { repo: bare, branch: title.replace(' ', '-'), autoBackupMinutes: 5 })).status, 200);
    ids.push(project.id);
  }
  const list = srv.store.listScheduledBackups;
  const one = srv.store.scheduledBackup;
  let lists = 0;
  const ones = [];
  srv.store.listScheduledBackups = (...args) => (lists++, list.apply(srv.store, args));
  srv.store.scheduledBackup = (id) => (ones.push(id), one.call(srv.store, id));
  await srv.gitAutoBackup.tick(Date.now());
  assert.equal(lists, 1);
  assert.deepEqual(ones.sort(), [...ids].sort());
  assert.equal((await one.call(srv.store, ids[0])).minutes, 5);
  assert.equal(await one.call(srv.store, 'missing'), null);
});

test('an idle scheduled project is checked once per interval, not at every tick', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-idle-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bare = join(root, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const { srv } = await gitServer(t, join(root, 'data'));
  const alice = await login(srv.url, 'alice', 'Alice');
  const ids = [];
  for (const branch of ['idle', 'without-git']) {
    const project = await newProject(srv, alice, branch);
    const base = `/api/projects/${project.id}`;
    assert.equal((await post(srv, alice.cookie, `${base}/git/link`, { repo: bare, branch, autoBackupMinutes: 5 })).status, 200);
    assert.equal((await (await post(srv, alice.cookie, `${base}/git/commit`, { message: 'Init', sync: true })).json()).pushed, true);
    ids.push(project.id);
  }
  rmSync(join(srv.pool.projectDir(ids[1]), '.git'), { recursive: true, force: true });
  const one = srv.store.scheduledBackup;
  const checked = [];
  srv.store.scheduledBackup = (id) => (checked.push(id), one.call(srv.store, id));
  const now = Date.now();
  assert.deepEqual(await srv.gitAutoBackup.tick(now), []);
  assert.deepEqual(await srv.gitAutoBackup.tick(now + 60_000), []);
  assert.deepEqual(checked.sort(), [...ids].sort());
});

test('the first pull into a new project imports the remote talk and its theme pin, and an edited project is left as it was', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-import-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bare = join(root, 'remote.git');
  const talk = join(root, 'talk');
  const dataDir = join(root, 'data');
  mkdirSync(join(dataDir, 'themes', '0.8.0', 'theme'), { recursive: true });
  execFileSync('git', ['init', '--bare', '-b', 'main', bare]);
  mkdirSync(join(talk, 'figures'), { recursive: true });
  writeFileSync(join(talk, 'index.html'), '<!doctype html>\n<html><body><div class="reveal"><div class="slides"><section><h2>Migrated talk</h2></section></div></div></body></html>\n');
  writeFileSync(join(talk, 'project.json'), `${JSON.stringify({ kind: 'talk', themeVersion: '0.8.0', title: 'Migrated' }, null, 2)}\n`);
  writeFileSync(join(talk, 'figures', 'orbit.txt'), 'orbit\n');
  writeFileSync(join(talk, '.gitignore'), '.session/\n.slides-sync/\n.DS_Store\n');
  execFileSync('git', ['init', '-q', '-b', 'main', talk]);
  git(talk, 'add', '-A');
  git(talk, 'commit', '-q', '-m', 'Migrate talk');
  git(talk, 'push', '-q', bare, 'main');

  const { srv } = await gitServer(t, dataDir);
  const alice = await login(srv.url, 'alice', 'Alice');
  const project = await newProject(srv, alice, 'Imported');
  const base = `/api/projects/${project.id}`;
  const dir = srv.pool.projectDir(project.id);
  assert.equal((await send(`${srv.url}${base}/files/index.html`, { headers: { Cookie: alice.cookie } })).status, 200);
  assert.equal((await post(srv, alice.cookie, `${base}/git/link`, { repo: bare, branch: 'main' })).status, 200);
  const pulled = await (await post(srv, alice.cookie, `${base}/git/pull`)).json();
  assert.equal(pulled.pull.status, 'fast-forward', JSON.stringify(pulled));
  assert.equal(pulled.status.dirty, false, JSON.stringify(pulled.status));
  assert.equal(git(dir, 'rev-parse', 'HEAD'), git(talk, 'rev-parse', 'HEAD'));
  assert.equal(existsSync(join(dir, 'preamble.tex')), false);
  const deck = await (await send(`${srv.url}${base}/files/index.html`, { headers: { Cookie: alice.cookie } })).json();
  assert.match(deck.text, /Migrated talk/);
  const listed = await (await send(`${srv.url}/api/projects/${project.id}`, { headers: { Cookie: alice.cookie } })).json();
  assert.equal(listed.project.themeVersion, '0.8.0');
  assert.equal(execFileSync('git', ['--git-dir', bare, 'for-each-ref', 'refs/heads/slides-conflict-*'], { encoding: 'utf8' }).trim(), '');

  const synced = await newProject(srv, alice, 'Synced');
  assert.equal((await post(srv, alice.cookie, `/api/projects/${synced.id}/git/link`, { repo: bare, branch: 'main' })).status, 200);
  const sync = await (await post(srv, alice.cookie, `/api/projects/${synced.id}/git/commit`, { message: 'First', sync: true })).json();
  assert.deepEqual([sync.commit.committed, sync.pull.status, sync.pushed, sync.status.dirty], [false, 'fast-forward', true, false], JSON.stringify(sync));
  assert.equal((await (await send(`${srv.url}/api/projects/${synced.id}`, { headers: { Cookie: alice.cookie } })).json()).project.themeVersion, '0.8.0');

  const backed = await newProject(srv, alice, 'Backed up');
  assert.equal((await post(srv, alice.cookie, `/api/projects/${backed.id}/git/link`, { repo: bare, branch: 'main', autoBackupMinutes: 5 })).status, 200);
  assert.deepEqual(await srv.gitAutoBackup.tick(Date.now()), [backed.id]);
  const pinned = JSON.parse(readFileSync(join(srv.pool.projectDir(backed.id), 'project.json'), 'utf8')).themeVersion;
  assert.equal(pinned, '0.8.0', 'the backup did not import the talk');
  assert.equal((await (await send(`${srv.url}/api/projects/${backed.id}`, { headers: { Cookie: alice.cookie } })).json()).project.themeVersion, pinned);
  assert.equal(existsSync(join(srv.pool.projectDir(backed.id), 'preamble.tex')), false);

  const edited = await newProject(srv, alice, 'Edited first');
  const editedBase = `/api/projects/${edited.id}`;
  const cur = await (await send(`${srv.url}${editedBase}/files/index.html`, { headers: { Cookie: alice.cookie } })).json();
  await send(`${srv.url}${editedBase}/files/index.html`, { method: 'PUT', headers: { Cookie: alice.cookie }, body: cur.text.replace('Start editing here.', 'My own slide.') });
  assert.equal((await post(srv, alice.cookie, `${editedBase}/git/link`, { repo: bare, branch: 'main' })).status, 200);
  const kept = await post(srv, alice.cookie, `${editedBase}/git/pull`);
  assert.equal(kept.status, 409);
  assert.match((await kept.json()).error, /unrelated to the history of this project/);
  assert.equal(existsSync(join(srv.pool.projectDir(edited.id), 'index.html')), true);
  assert.match(readFileSync(join(srv.pool.projectDir(edited.id), 'index.html'), 'utf8'), /My own slide\./);
});

test('gitStatus matches branch, remote, dirty files, ahead, and behind with packed and missing tracking refs', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-git-status-fast-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bare = join(root, 'remote.git');
  const dir = join(root, 'work');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  assert.equal((await gitStatus(join(root, 'missing'), 'main')).initialized, false);
  writeFileSync(join(dir, 'index.html'), '<h1>one</h1>\n');
  git(dir, 'add', 'index.html');
  git(dir, 'commit', '-q', '-m', 'init');
  const localOnly = await gitStatus(dir, 'main');
  assert.deepEqual([localOnly.initialized, localOnly.branch, localOnly.remote, localOnly.dirty, localOnly.ahead, localOnly.behind], [true, 'main', null, false, 1, 0]);
  git(dir, 'remote', 'add', 'origin', bare);
  git(dir, 'push', '-q', '-u', 'origin', 'main');
  git(dir, 'pack-refs', '--all');
  const packedClean = await gitStatus(dir, 'main');
  assert.deepEqual([packedClean.remote, packedClean.dirty, packedClean.ahead, packedClean.behind], [bare, false, 0, 0]);
  writeFileSync(join(dir, 'index.html'), '<h1>two</h1>\n');
  writeFileSync(join(dir, 'new.txt'), 'untracked\n');
  const dirty = await gitStatus(dir, 'main');
  assert.equal(dirty.dirty, true);
  assert.deepEqual(dirty.files.map((f) => f.path).sort(), ['index.html', 'new.txt']);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'ahead');
  const ahead = await gitStatus(dir, 'main');
  assert.deepEqual([ahead.dirty, ahead.ahead, ahead.behind], [false, 1, 0]);
});

test('the Git status leaves the index as it is, so that a commit made at the same time is not refused', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tycho-talk-git-lock-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'index.html'), 'one');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'One');
  utimesSync(join(dir, 'index.html'), 1, 1);
  const index = () => readFileSync(join(dir, '.git', 'index'));
  const before = index();
  assert.equal((await gitStatus(dir, 'main')).dirty, false);
  assert.deepEqual(index(), before);
});
