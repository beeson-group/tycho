import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../server/config.ts';
import { collectCoAuthors, createAppJwt } from '../server/git.ts';
import { startAppServer } from '../server/http.ts';
import { personIdOf } from '../../src/edit/people.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

async function login(base, loginName, name, isOrgMember = false) {
  const res = await fetch(`${base}/api/auth/dev-login`, {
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

test('GitHub sync pane supports co-author attribution, safe pull, branch-on-conflict, and auto-backup', async (t) => {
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

  const created = await fetch(`${srv.url}/api/projects`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Git Sync Talk', template: 'blank' }),
  });
  assert.equal(created.status, 201);
  const { project } = await created.json();

  for (const [who, role] of [[bob, 'editor'], [carol, 'viewer']]) {
    await fetch(`${srv.url}/api/projects/${project.id}/shares`, {
      method: 'POST',
      headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: who.user.login, role }),
    });
    await fetch(`${srv.url}/api/projects/${project.id}/invite/respond`, {
      method: 'POST',
      headers: { Cookie: who.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'accept' }),
    });
  }

  const editorLink = await fetch(`${srv.url}/api/projects/${project.id}/git/link`, {
    method: 'POST',
    headers: { Cookie: bob.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo: bareRemote, branch: 'main' }),
  });
  assert.equal(editorLink.status, 403);

  const bobCreated = await fetch(`${srv.url}/api/projects`, {
    method: 'POST',
    headers: { Cookie: bob.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Bob Talk', template: 'blank' }),
  });
  assert.equal(bobCreated.status, 201);
  const bobProject = (await bobCreated.json()).project;
  const ownerLocalLink = await fetch(`${srv.url}/api/projects/${bobProject.id}/git/link`, {
    method: 'POST',
    headers: { Cookie: bob.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo: bareRemote, branch: 'main' }),
  });
  assert.equal(ownerLocalLink.status, 403);

  const viewerCommit = await fetch(`${srv.url}/api/projects/${project.id}/git/commit`, {
    method: 'POST',
    headers: { Cookie: carol.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'Should fail' }),
  });
  assert.equal(viewerCommit.status, 403);

  const linkRes = await fetch(`${srv.url}/api/projects/${project.id}/git/link`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo: bareRemote, branch: 'main', autoBackupMinutes: 5 }),
  });
  assert.equal(linkRes.status, 200);

  const orig = await (await fetch(`${srv.url}/api/projects/${project.id}/files/index.html`, { headers: { Cookie: bob.cookie } })).json();
  const bobEdit = orig.text.replace('Start editing here.', 'Bob edited slide one.');
  const putBob = await fetch(`${srv.url}/api/projects/${project.id}/files/index.html`, {
    method: 'PUT',
    headers: { Cookie: bob.cookie },
    body: bobEdit,
  });
  assert.equal(putBob.status, 200);

  const syncRes = await fetch(`${srv.url}/api/projects/${project.id}/git/commit`, {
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

  const stale = await (await fetch(`${srv.url}/api/projects/${project.id}/git/status`, { headers: { Cookie: alice.cookie } })).json();
  assert.equal(stale.status.behind, 0);
  const fetched = await (await fetch(`${srv.url}/api/projects/${project.id}/git/status?fetch=1`, { headers: { Cookie: alice.cookie } })).json();
  assert.equal(fetched.status.behind, 1);

  const cleanPull = await fetch(`${srv.url}/api/projects/${project.id}/git/pull`, {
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
  await fetch(`${srv.url}/api/projects/${project.id}/files/index.html`, {
    method: 'PUT',
    headers: { Cookie: alice.cookie },
    body: localDeck,
  });

  const conflictPull = await fetch(`${srv.url}/api/projects/${project.id}/git/pull`, {
    method: 'POST',
    headers: { Cookie: alice.cookie, 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(conflictPull.status, 200);
  const conflictData = await conflictPull.json();
  assert.equal(conflictData.pull.status, 'conflict-branch');
  assert.match(conflictData.pull.conflictBranch, /^slides-conflict-\d{14}-[0-9a-f]{4}$/);

  const liveHtml = readFileSync(join(srv.pool.projectDir(project.id), 'index.html'), 'utf8');
  assert.doesNotMatch(liveHtml, /^<{7}/m);
  assert.doesNotMatch(liveHtml, /^={7}/m);
  assert.doesNotMatch(liveHtml, /^>{7}/m);
  assert.match(liveHtml, /Local conflicting headline/);

  const remoteBranches = execFileSync('git', ['--git-dir', bareRemote, 'branch', '--list'], { encoding: 'utf8' });
  assert.match(remoteBranches, new RegExp(conflictData.pull.conflictBranch));

  const logRes = await fetch(`${srv.url}/api/projects/${project.id}/git/log`, { headers: { Cookie: carol.cookie } });
  assert.equal(logRes.status, 200);
  const { commits } = await logRes.json();
  assert.ok(commits.length >= 2);

  await fetch(`${srv.url}/api/projects/${project.id}/files/references.bib`, {
    method: 'PUT',
    headers: { Cookie: alice.cookie },
    body: '@article{test2026, author={Test}, title={Auto}, year={2026}}\n',
  });
  const ran = await srv.gitAutoBackup.tick(Date.now() + 10 * 60_000);
  assert.deepEqual(ran, [project.id]);
});

test('collectCoAuthors credits open authors only when their open version began after the last commit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'slides-coauthors-test-'));
  try {
    mkdirSync(join(dir, '.session'));
    const members = ['bob', 'carol', 'dave'].map((login) => ({ userId: `u-${login}`, login, name: login }));
    const pid = (login) => personIdOf(`u-${login}`);
    const primary = { id: 'u-alice', login: 'alice', name: 'alice' };
    const names = (lines, since) => {
      writeFileSync(join(dir, '.session', 'history.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n'));
      return collectCoAuthors(dir, since, primary, members).map((c) => c.name).sort();
    };
    assert.deepEqual(names([{ kind: 'version', time: 1000, authors: [pid('bob')] }, { kind: 'open', author: pid('carol') }], 2000), []);
    assert.deepEqual(
      names([{ kind: 'version', time: 1000, authors: [pid('bob')] }, { kind: 'open', author: pid('bob') }, { kind: 'version', time: 3000, authors: [pid('carol')] }, { kind: 'open', author: pid('dave') }], 2000),
      ['carol', 'dave'],
    );
    assert.deepEqual(names([{ kind: 'open', author: pid('dave') }], 0), ['dave']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
