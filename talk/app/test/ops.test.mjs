import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { mirrorArgs, runBackup, runRestore, stageMetadataSnapshot } from '../ops/backup.mjs';
import { renderLaunchAgents } from '../ops/install-launchagents.mjs';
import { migrateTalkFolder, templateBlobHashes } from '../ops/migrate-talks.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BACKUP_CLI = fileURLToPath(new URL('../ops/backup.mjs', import.meta.url));
const MIGRATE_CLI = fileURLToPath(new URL('../ops/migrate-talks.mjs', import.meta.url));
const AGENTS_CLI = fileURLToPath(new URL('../ops/install-launchagents.mjs', import.meta.url));
const IDENTITY = {
  GIT_AUTHOR_NAME: 'Test Author',
  GIT_AUTHOR_EMAIL: 'author@example.com',
  GIT_COMMITTER_NAME: 'Test Author',
  GIT_COMMITTER_EMAIL: 'author@example.com',
};
const gitEnv = { ...process.env, ...IDENTITY };
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function scratch(t, name) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `slides-ops-${name}-`)));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function fakeBin(dir, name, body) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

function withFakes(bin) {
  return { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` };
}

function dataFolder(root) {
  const dataDir = join(root, 'data');
  mkdirSync(join(dataDir, 'projects', 'prj_1', '.session'), { recursive: true });
  mkdirSync(join(dataDir, 'projects', 'prj_1', 'media'), { recursive: true });
  mkdirSync(join(dataDir, 'exports', 'exp_1'), { recursive: true });
  writeFileSync(join(dataDir, 'store.json'), '{"users":[]}\n');
  writeFileSync(join(dataDir, 'projects', 'prj_1', 'index.html'), '<!doctype html><html><body>hi</body></html>');
  writeFileSync(join(dataDir, 'projects', 'prj_1', '.session', 'history.jsonl'), '{"kind":"base","time":1,"text":"hi"}\n');
  writeFileSync(join(dataDir, 'projects', 'prj_1', 'media', 'big.mp4'), Buffer.alloc(1024));
  writeFileSync(join(dataDir, 'exports', 'exp_1', 'out.pdf'), '%PDF-1.4');
  return dataDir;
}

function bareRemote(root) {
  const bare = join(root, 'backups.git');
  execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', bare]);
  return bare;
}

const trackedIn = (bare) => execFileSync('git', ['--git-dir', bare, 'ls-tree', '-r', '--name-only', 'main'], { encoding: 'utf8' });

test('renderLaunchAgents runs node with argv and an env file, and gives all three jobs the same data folder', () => {
  const plists = renderLaunchAgents({
    repoRoot: '/srv/slides',
    dataDir: '/srv/tycho-talk-data',
    envFile: '/srv/config/server.env',
    nodeBin: '/opt/homebrew/bin/node',
    convexBin: '/opt/homebrew/bin/convex-local-backend',
    logDir: '/srv/logs',
    convex: true,
  });
  assert.deepEqual(Object.keys(plists).sort(), ['org.beeson.tycho-talk-backup.plist', 'org.beeson.tycho-talk-convex.plist', 'org.beeson.tycho-talk-server.plist']);
  const args = (xml) => [...xml.split('<key>ProgramArguments</key>')[1].split('</array>')[0].matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]);
  assert.deepEqual(args(plists['org.beeson.tycho-talk-server.plist']), ['/opt/homebrew/bin/node', '--experimental-strip-types', '--env-file=/srv/config/server.env', '/srv/slides/app/server/main.ts']);
  assert.deepEqual(args(plists['org.beeson.tycho-talk-backup.plist']), ['/opt/homebrew/bin/node', '--env-file=/srv/config/server.env', '/srv/slides/app/ops/backup.mjs']);
  assert.equal(args(plists['org.beeson.tycho-talk-convex.plist'])[0], '/opt/homebrew/bin/convex-local-backend');
  assert.match(plists['org.beeson.tycho-talk-backup.plist'], /<key>Hour<\/key>\s*<integer>3<\/integer>/);
  for (const xml of Object.values(plists)) {
    assert.doesNotMatch(xml, /\/bin\/sh/);
    assert.match(xml, /<key>EnvironmentVariables<\/key>\s*<dict>\s*<key>TYCHO_TALK_DATA_DIR<\/key>\s*<string>\/srv\/tycho-talk-data<\/string>/);
    assert.doesNotMatch(xml, /lab-host\.example\.ts\.net/);
  }
  assert.match(plists['org.beeson.tycho-talk-backup.plist'], /<key>PATH<\/key>\s*<string>\/opt\/homebrew\/bin:\/usr\/local\/bin:\/usr\/bin:\/bin<\/string>/);
  assert.match(plists['org.beeson.tycho-talk-server.plist'], /<key>ProcessType<\/key>\s*<string>Interactive<\/string>/);
  assert.match(plists['org.beeson.tycho-talk-convex.plist'], /<key>ProcessType<\/key>\s*<string>Interactive<\/string>/);
  assert.doesNotMatch(plists['org.beeson.tycho-talk-backup.plist'], /<key>ProcessType<\/key>/);
});

test('the LaunchAgent of Convex is written only for a settings file that sets TYCHO_TALK_CONVEX_URL', (t) => {
  const withoutConvex = renderLaunchAgents({ repoRoot: '/srv/slides', dataDir: '/srv/tycho-talk-data', envFile: '/srv/config/server.env' });
  assert.deepEqual(Object.keys(withoutConvex).sort(), ['org.beeson.tycho-talk-backup.plist', 'org.beeson.tycho-talk-server.plist']);

  const root = scratch(t, 'agents');
  const envFile = join(root, 'server.env');
  const install = (name) => {
    const dataDir = join(root, name, 'data');
    const outDir = join(root, name, 'LaunchAgents');
    execFileSync(process.execPath, [AGENTS_CLI, '--data-dir', dataDir, '--env-file', envFile, '--out-dir', outDir, '--write'], { encoding: 'utf8' });
    return { written: readdirSync(outDir).sort(), storage: existsSync(join(dataDir, 'convex', 'storage')) };
  };
  writeFileSync(envFile, 'TYCHO_TALK_INTERNAL_SECRET=very-secret-value\nTYCHO_TALK_CONVEX_URL=\n');
  assert.deepEqual(install('file-store'), { written: ['org.beeson.tycho-talk-backup.plist', 'org.beeson.tycho-talk-server.plist'], storage: false });
  writeFileSync(envFile, 'TYCHO_TALK_INTERNAL_SECRET=very-secret-value\nTYCHO_TALK_CONVEX_URL=http://127.0.0.1:3210\n');
  assert.deepEqual(install('convex'), {
    written: ['org.beeson.tycho-talk-backup.plist', 'org.beeson.tycho-talk-convex.plist', 'org.beeson.tycho-talk-server.plist'],
    storage: true,
  });
});

test('the data folder of the LaunchAgents wins over the one in the env file', (t) => {
  const root = scratch(t, 'envfile');
  const envFile = join(root, 'server.env');
  writeFileSync(envFile, 'TYCHO_TALK_DATA_DIR=/from/the/file\nTYCHO_TALK_PUBLIC_URL=https://lab-host.example.ts.net:8443\n');
  const out = execFileSync(process.execPath, [`--env-file=${envFile}`, '-e', 'console.log(process.env.TYCHO_TALK_DATA_DIR, process.env.TYCHO_TALK_PUBLIC_URL)'], {
    env: { ...process.env, TYCHO_TALK_DATA_DIR: '/from/the/plist' },
    encoding: 'utf8',
  });
  assert.equal(out.trim(), '/from/the/plist https://lab-host.example.ts.net:8443');
});

test('a backup refuses an unset, blank, or missing data folder', (t) => {
  const root = scratch(t, 'nodata');
  assert.throws(() => runBackup({ env: {} }), /TYCHO_TALK_DATA_DIR is not set/);
  assert.throws(() => runBackup({ env: { TYCHO_TALK_DATA_DIR: '   ' } }), /TYCHO_TALK_DATA_DIR is not set/);
  assert.throws(() => runBackup({ dataDir: '', env: {} }), /TYCHO_TALK_DATA_DIR is not set/);
  assert.throws(() => runBackup({ dataDir: join(root, 'missing'), env: {} }), /does not exist/);
  const res = spawnSync(process.execPath, [BACKUP_CLI, '--dry-run'], { env: { ...process.env, TYCHO_TALK_DATA_DIR: '' }, encoding: 'utf8', cwd: root });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /TYCHO_TALK_DATA_DIR is not set/);
});

test('runBackup snapshots metadata and session history to git while skipping large videos and exports', (t) => {
  const root = scratch(t, 'backup');
  const dataDir = dataFolder(root);
  const bare = bareRemote(root);
  const stageDir = join(root, 'stage', 'nested');

  const res = runBackup({ dataDir, gitRemote: bare, stageDir, env: process.env });
  assert.equal(res.metadataGit, 'pushed');
  assert.equal(res.skippedLarge, 1);
  assert.deepEqual(res.errors, []);
  assert.equal(existsSync(stageDir), true);
  assert.deepEqual(readdirSync(stageDir), []);

  const tracked = trackedIn(bare);
  assert.match(tracked, /store\.json/);
  assert.match(tracked, /projects\/prj_1\/\.session\/history\.jsonl/);
  assert.doesNotMatch(tracked, /big\.mp4/);
  assert.doesNotMatch(tracked, /out\.pdf/);
});

test('the stage folder is read from TYCHO_TALK_BACKUP_STAGE_DIR', (t) => {
  const root = scratch(t, 'stage');
  const dataDir = dataFolder(root);
  const bare = bareRemote(root);
  const stageDir = join(root, 'from-env');
  const bin = join(root, 'bin');
  fakeBin(bin, 'git', `case "$*" in *commit*) ls -d "${stageDir}"/tycho-talk-backup-git-* > "${join(root, 'seen')}";; esac\nexec "${execFileSync('which', ['git'], { encoding: 'utf8' }).trim()}" "$@"`);
  const res = runBackup({ dataDir, gitRemote: bare, env: { ...withFakes(bin), TYCHO_TALK_BACKUP_STAGE_DIR: stageDir } });
  assert.equal(res.metadataGit, 'pushed');
  assert.match(readFileSync(join(root, 'seen'), 'utf8'), /from-env\/tycho-talk-backup-git-/);
});

test('a sqlite3 failure records an error and never commits a copy of the live database', (t) => {
  const root = scratch(t, 'sqlitefail');
  const dataDir = dataFolder(root);
  mkdirSync(join(dataDir, 'convex'), { recursive: true });
  writeFileSync(join(dataDir, 'convex', 'db.sqlite3'), 'live-database-bytes');
  const bare = bareRemote(root);
  const bin = join(root, 'bin');
  fakeBin(bin, 'sqlite3', 'echo "database is locked" >&2\nexit 1');

  const res = runBackup({ dataDir, gitRemote: bare, env: withFakes(bin) });
  assert.equal(res.sqliteFailed, true);
  assert.equal(res.metadataGit, 'pushed');
  assert.equal(res.errors.length, 1);
  assert.match(res.errors[0], /^sqlite3 could not snapshot convex\/db\.sqlite3 \(database is locked\)/);
  const tracked = trackedIn(bare);
  assert.doesNotMatch(tracked, /db\.sqlite3/);
  assert.match(tracked, /store\.json/);
});

test('runBackup creates backup-snapshot.sqlite3 and preserves the previous git db snapshot when sqlite3 later fails', (t) => {
  try {
    execFileSync('sqlite3', ['-version'], { stdio: 'pipe' });
  } catch {
    t.skip('sqlite3 is not installed');
    return;
  }
  const root = scratch(t, 'sqlite-preserve');
  const dataDir = dataFolder(root);
  mkdirSync(join(dataDir, 'convex'), { recursive: true });
  execFileSync('sqlite3', [join(dataDir, 'convex', 'db.sqlite3'), "CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('good');"]);
  const bare = bareRemote(root);

  const ok = runBackup({ dataDir, gitRemote: bare, env: process.env });
  assert.equal(ok.sqliteFailed, false);
  assert.equal(ok.metadataGit, 'pushed');
  assert.equal(existsSync(join(dataDir, 'convex', 'backup-snapshot.sqlite3')), true);
  assert.match(trackedIn(bare), /convex\/db\.sqlite3/);

  writeFileSync(join(dataDir, 'store.json'), '{"users":[{"id":"u1"}]}\n');
  const bin = join(root, 'bin');
  fakeBin(bin, 'sqlite3', 'echo "locked" >&2\nexit 1');
  const failed = runBackup({ dataDir, gitRemote: bare, env: withFakes(bin) });
  assert.equal(failed.sqliteFailed, true);
  assert.equal(failed.metadataGit, 'pushed');
  assert.match(trackedIn(bare), /convex\/db\.sqlite3/);
  assert.equal(execFileSync('git', ['--git-dir', bare, 'show', 'main:store.json'], { encoding: 'utf8' }), '{"users":[{"id":"u1"}]}\n');
});

test('failed restic and rsync runs are recorded, git still runs, and the command exits with 1', (t) => {
  const root = scratch(t, 'mirrorfail');
  const dataDir = dataFolder(root);
  const bare = bareRemote(root);
  const bin = join(root, 'bin');
  fakeBin(bin, 'restic', 'echo "repository does not exist" >&2\nexit 1');
  fakeBin(bin, 'rsync', 'echo "connection refused" >&2\nexit 12');
  const env = withFakes(bin);

  const res = runBackup({ dataDir, resticRepo: join(root, 'restic'), sshTarget: 'backup@lab-host.example.ts.net:slides', gitRemote: bare, env });
  assert.equal(res.restic, 'failed');
  assert.equal(res.rsync, 'failed');
  assert.equal(res.metadataGit, 'pushed');
  assert.deepEqual(res.errors, ['restic: repository does not exist', 'rsync: connection refused']);
  assert.match(trackedIn(bare), /store\.json/);

  const cli = spawnSync(process.execPath, [BACKUP_CLI], {
    env: { ...env, TYCHO_TALK_DATA_DIR: dataDir, TYCHO_TALK_BACKUP_SSH_TARGET: 'backup@lab-host.example.ts.net:slides', TYCHO_TALK_RESTIC_REPOSITORY: '', TYCHO_TALK_BACKUP_GITHUB_REPO: '' },
    encoding: 'utf8',
  });
  assert.equal(cli.status, 1);
  assert.equal(JSON.parse(cli.stdout).rsync, 'failed');
});

test('the mirrors leave out only the exports and the live Convex database, refuse unsafe targets, and end their options before the paths', (t) => {
  const root = scratch(t, 'mirrorargs');
  const dataDir = dataFolder(root);
  const bin = join(root, 'bin');
  const log = join(root, 'argv');
  fakeBin(bin, 'rsync', `printf '%s\\n' "$@" > "${log}.rsync"`);
  fakeBin(bin, 'restic', `printf '%s\\n' "$@" > "${log}.restic"`);
  const env = withFakes(bin);

  const unsafe = runBackup({ dataDir, sshTarget: '-e sh backup@lab-host.example.ts.net:slides', env });
  assert.equal(unsafe.rsync, 'failed');
  assert.equal(existsSync(`${log}.rsync`), false);
  assert.deepEqual(unsafe.errors, ['rsync: unsafe ssh target']);

  const target = 'backup@lab-host.example.ts.net:slides';
  const repo = join(root, 'restic');
  const res = runBackup({ dataDir, resticRepo: repo, sshTarget: target, env: { ...env, TYCHO_TALK_UPLOAD_MAX_BYTES: '1234' } });
  assert.equal(res.rsync, 'ok');
  assert.equal(res.restic, 'ok');
  const rsync = readFileSync(`${log}.rsync`, 'utf8').trim().split('\n');
  assert.deepEqual(rsync, ['-az', '--delete', '--exclude', '/exports/', '--exclude', '/convex/db.sqlite3*', '--', `${dataDir}/`, target]);
  const restic = readFileSync(`${log}.restic`, 'utf8').trim().split('\n');
  assert.deepEqual(restic, ['-r', repo, 'backup', dataDir, '--exclude', join(dataDir, 'exports'), '--exclude', join(dataDir, 'convex', 'db.sqlite3*')]);
  assert.deepEqual(mirrorArgs(dataDir), { rsync: rsync.slice(0, -3), restic: restic.slice(2) });
});

test('the Convex database is snapshot by sqlite3 into a folder whose path contains quotes and spaces', (t) => {
  try {
    execFileSync('sqlite3', ['-version'], { stdio: 'pipe' });
  } catch {
    t.skip('sqlite3 is not installed');
    return;
  }
  const root = scratch(t, 'sqlite');
  const dataDir = join(root, "Ann's data");
  mkdirSync(join(dataDir, 'convex'), { recursive: true });
  execFileSync('sqlite3', [join(dataDir, 'convex', 'db.sqlite3'), "CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('kept');"]);
  const dest = join(root, "it's a \"stage\" ; .quit");

  const counts = stageMetadataSnapshot(dataDir, dest);
  assert.deepEqual(counts.errors, []);
  assert.equal(counts.sqliteFailed, false);
  assert.equal(execFileSync('sqlite3', [join(dest, 'convex', 'db.sqlite3'), 'SELECT v FROM t;'], { encoding: 'utf8' }).trim(), 'kept');
});

function legacyTalk(src) {
  mkdirSync(join(src, 'theme', 'backdrops'), { recursive: true });
  mkdirSync(join(src, 'scripts'), { recursive: true });
  mkdirSync(join(src, 'figures'), { recursive: true });
  mkdirSync(join(src, 'media'), { recursive: true });
  writeFileSync(join(src, 'index.html'), '<!doctype html><html><head><title>Normal Forms Talk</title></head><body></body></html>\n');
  for (const rel of ['theme/beeson.js', 'theme/backdrops/tori.js', 'scripts/check.mjs']) {
    writeFileSync(join(src, rel), readFileSync(join(REPO_ROOT, rel)));
  }
  writeFileSync(join(src, 'theme', 'backdrops', 'custom.js'), 'authored for this talk');
  writeFileSync(join(src, 'figures', 'diagram.tex'), '\\begin{tikzpicture}\\end{tikzpicture}\n');
  writeFileSync(join(src, 'media', 'plot.png'), 'pngbytes');
  mkdirSync(join(src, 'src', 'demos'), { recursive: true });
  writeFileSync(join(src, 'src', 'layout.mjs'), readFileSync(join(REPO_ROOT, 'src', 'layout.mjs')));
  writeFileSync(join(src, 'src', 'demos', 'custom.js'), 'window.custom = 1;\n');
}

test('migrateTalkFolder removes only template files, keeps custom ones, pins the theme, and commits in a fresh clone', async (t) => {
  const root = scratch(t, 'migrate');
  const src = join(root, 'legacy-talk');
  const dst = join(root, 'migrated-talk');
  legacyTalk(src);
  execFileSync('git', ['init', '--quiet', '-b', 'main', src]);
  git(src, 'add', '-A');
  git(src, 'commit', '--quiet', '-m', 'Initial legacy talk');
  git(src, 'remote', 'add', 'origin', 'https://github.com/example/legacy-talk.git');

  const result = await migrateTalkFolder({ sourceDir: src, destDir: dst, themeVersion: '0.9.0-beta.2', commit: true, env: gitEnv });
  assert.equal(result.title, 'Normal Forms Talk');
  assert.ok(result.commitSha);
  for (const rel of ['theme/beeson.js', 'theme/backdrops/tori.js', 'scripts/check.mjs', 'src/layout.mjs']) assert.ok(result.removed.includes(rel), rel);
  assert.deepEqual(result.kept, ['theme/backdrops/custom.js']);
  assert.equal(readFileSync(join(dst, 'src', 'demos', 'custom.js'), 'utf8'), 'window.custom = 1;\n');
  assert.deepEqual(result.moves, [
    { from: 'figures/diagram.tex', to: 'tikz/diagram.tex' },
    { from: 'media/plot.png', to: 'figures/plot.png' },
  ]);
  assert.equal(readFileSync(join(dst, 'theme', 'backdrops', 'custom.js'), 'utf8'), 'authored for this talk');
  assert.equal(existsSync(join(dst, 'theme', 'beeson.js')), false);
  assert.equal(existsSync(join(dst, 'scripts')), false);
  assert.equal(existsSync(join(dst, 'tikz', 'diagram.tex')), true);
  assert.equal(existsSync(join(dst, 'figures', 'plot.png')), true);
  assert.equal(existsSync(join(dst, 'media')), false);
  assert.equal(git(dst, 'status', '--porcelain'), '');
  assert.deepEqual(JSON.parse(readFileSync(join(dst, 'project.json'), 'utf8')), { kind: 'talk', themeVersion: '0.9.0-beta.2', title: 'Normal Forms Talk' });
  assert.equal(git(dst, 'rev-list', '--count', 'HEAD'), '2');
  assert.equal(git(dst, 'log', '-1', '--format=%an <%ae>'), 'Test Author <author@example.com>');
  assert.equal(git(dst, 'remote', 'get-url', 'origin'), 'https://github.com/example/legacy-talk.git');
  assert.equal(existsSync(join(src, 'theme', 'beeson.js')), true);
});

test('migrateTalkFolder refuses the same folder, a folder inside the source, a non-empty destination, and a dirty source', async (t) => {
  const root = scratch(t, 'migrate-refuse');
  const src = join(root, 'talk');
  legacyTalk(src);
  await assert.rejects(migrateTalkFolder({ sourceDir: src, destDir: src }), /separate folder/);
  await assert.rejects(migrateTalkFolder({ sourceDir: src, destDir: join(src, 'migrated') }), /separate folder/);
  const full = join(root, 'full');
  mkdirSync(full);
  writeFileSync(join(full, 'notes.txt'), 'keep me');
  await assert.rejects(migrateTalkFolder({ sourceDir: src, destDir: full }), /not empty/);
  assert.equal(readFileSync(join(full, 'notes.txt'), 'utf8'), 'keep me');

  execFileSync('git', ['init', '--quiet', '-b', 'main', src]);
  git(src, 'add', '-A');
  git(src, 'commit', '--quiet', '-m', 'talk');
  writeFileSync(join(src, 'index.html'), '<!doctype html><title>edited</title>\n');
  await assert.rejects(migrateTalkFolder({ sourceDir: src, destDir: join(root, 'out'), env: gitEnv }), /uncommitted changes/);
  assert.equal(existsSync(join(root, 'out')), false);
});

test('migrating a linked worktree makes an independent repository and leaves the source index and HEAD alone', async (t) => {
  const root = scratch(t, 'migrate-worktree');
  const main = join(root, 'main');
  const linked = join(root, 'linked');
  const dst = join(root, 'migrated');
  legacyTalk(main);
  execFileSync('git', ['init', '--quiet', '-b', 'main', main]);
  git(main, 'add', '-A');
  git(main, 'commit', '--quiet', '-m', 'talk');
  git(main, 'worktree', 'add', '--quiet', '-b', 'talk-v2', linked);
  writeFileSync(join(linked, 'figures', 'extra.tex'), '\\begin{tikzpicture}\\end{tikzpicture}\n');
  git(linked, 'add', '-A');
  git(linked, 'commit', '--quiet', '-m', 'extra figure');
  const before = { main: git(main, 'rev-parse', 'HEAD'), linked: git(linked, 'rev-parse', 'HEAD'), index: readFileSync(join(main, '.git', 'worktrees', 'linked', 'index')) };

  const result = await migrateTalkFolder({ sourceDir: linked, destDir: dst, commit: true, env: gitEnv });
  assert.ok(result.commitSha);
  assert.equal(git(dst, 'branch', '--show-current'), 'talk-v2');
  assert.equal(existsSync(join(dst, 'tikz', 'extra.tex')), true);
  assert.equal(readFileSync(join(dst, '.git', 'HEAD'), 'utf8').trim(), 'ref: refs/heads/talk-v2');
  assert.throws(() => git(dst, 'remote', 'get-url', 'origin'));
  assert.equal(git(main, 'rev-parse', 'HEAD'), before.main);
  assert.equal(git(linked, 'rev-parse', 'HEAD'), before.linked);
  assert.deepEqual(readFileSync(join(main, '.git', 'worktrees', 'linked', 'index')), before.index);
  assert.equal(git(linked, 'status', '--porcelain'), '');
  assert.equal(git(main, 'rev-parse', 'talk-v2'), before.linked);
});

test('migrateTalkFolder keeps customized template files by hash and warns about shadowed theme or brand paths', (t) => {
  const root = scratch(t, 'migrate-custom');
  const src = join(root, 'custom-talk');
  const dst = join(root, 'migrated');
  legacyTalk(src);
  writeFileSync(join(src, 'theme', 'beeson.css'), 'body { color: navy; }\n');
  writeFileSync(join(src, 'package.json'), '{"name":"custom-talk"}\n');

  const run = spawnSync(process.execPath, [MIGRATE_CLI, '--source', src, '--dest', dst], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const parsed = JSON.parse(run.stdout);
  assert.deepEqual(parsed.kept.sort(), ['package.json', 'theme/backdrops/custom.js', 'theme/beeson.css']);
  assert.deepEqual(parsed.shadowed.sort(), ['theme/backdrops/custom.js', 'theme/beeson.css']);
  assert.equal(readFileSync(join(dst, 'theme', 'beeson.css'), 'utf8'), 'body { color: navy; }\n');
  assert.equal(readFileSync(join(dst, 'package.json'), 'utf8'), '{"name":"custom-talk"}\n');
  for (const rel of ['theme/beeson.css', 'theme/backdrops/custom.js'])
    assert.ok(run.stderr.includes(`warning: ${rel} is outside the layout, so it is not served. Move it into figures/, videos/, tikz/, data/, or src/, and fix its path in index.html.\n`), run.stderr);
});

function skillLink(dir) {
  mkdirSync(join(dir, '.agents', 'skills', 'x'), { recursive: true });
  mkdirSync(join(dir, '.claude'), { recursive: true });
  writeFileSync(join(dir, '.agents', 'skills', 'x', 'SKILL.md'), '# x\n');
  symlinkSync('../.agents/skills', join(dir, '.claude', 'skills'));
}

const trackedLinks = (dir) => git(dir, 'ls-files', '-s').split('\n').filter((entry) => entry.startsWith('120000 '));

test('the template blobs of a template in a folder of a larger repository contain the earlier versions of its files under their paths in the template', (t) => {
  const root = scratch(t, 'migrate-subfolder');
  const template = join(root, 'talk');
  mkdirSync(join(template, 'theme'), { recursive: true });
  execFileSync('git', ['init', '--quiet', '-b', 'main', root]);
  writeFileSync(join(template, 'theme', 'beeson.css'), 'old\n');
  git(root, 'add', '-A');
  git(root, 'commit', '--quiet', '-m', 'old');
  writeFileSync(join(template, 'theme', 'beeson.css'), 'new\n');
  git(root, 'commit', '--quiet', '-am', 'new');

  const blobs = templateBlobHashes(template).get('theme/beeson.css');
  assert.equal(blobs?.size, 2);
});

test('migrateTalkFolder removes the .claude/skills link of the template', async (t) => {
  const root = scratch(t, 'migrate-link');
  const template = join(root, 'template');
  const src = join(root, 'talk');
  const dst = join(root, 'migrated');
  skillLink(template);
  skillLink(src);
  writeFileSync(join(src, 'index.html'), '<!doctype html><title>Linked Talk</title>\n');
  execFileSync('git', ['init', '--quiet', '-b', 'main', src]);
  git(src, 'add', '-A');
  git(src, 'commit', '--quiet', '-m', 'talk');

  const result = await migrateTalkFolder({ sourceDir: src, destDir: dst, commit: true, templateRoot: template, env: gitEnv });
  assert.ok(result.removed.includes('.claude/skills'), JSON.stringify(result.kept));
  assert.ok(result.commitSha);
  assert.equal(existsSync(join(dst, '.claude')), false);
  assert.deepEqual(trackedLinks(dst), []);
});

test('a symbolic link of the talk fails the migration, which commits nothing', (t) => {
  const root = scratch(t, 'migrate-own-link');
  const src = join(root, 'talk');
  const dst = join(root, 'migrated');
  legacyTalk(src);
  skillLink(src);
  symlinkSync('../../shared/orbit.png', join(src, 'figures', 'orbit.png'));
  execFileSync('git', ['init', '--quiet', '-b', 'main', src]);
  git(src, 'add', '-A');
  git(src, 'commit', '--quiet', '-m', 'talk');

  const run = spawnSync(process.execPath, [MIGRATE_CLI, '--source', src, '--dest', dst, '--commit'], { env: gitEnv, encoding: 'utf8' });
  assert.equal(run.status, 1, run.stderr);
  const parsed = JSON.parse(run.stdout);
  assert.deepEqual(parsed.refused, ['figures/orbit.png (a link)']);
  assert.equal(parsed.commitSha, null);
  assert.match(run.stderr, /error: nothing was committed, since a branch that contains figures\/orbit\.png \(a link\)/);
  assert.equal(git(dst, 'rev-list', '--count', 'HEAD'), '1');
  assert.equal(existsSync(join(dst, '.claude')), false);
  assert.notEqual(git(dst, 'status', '--porcelain'), '');
});

test('a symbolic link in a talk folder without git fails the migration, which leaves the folder without git', (t) => {
  const root = scratch(t, 'migrate-plain-link');
  const src = join(root, 'talk');
  const dst = join(root, 'migrated');
  legacyTalk(src);
  symlinkSync('../../shared/orbit.png', join(src, 'figures', 'orbit.png'));

  const run = spawnSync(process.execPath, [MIGRATE_CLI, '--source', src, '--dest', dst, '--commit'], { env: gitEnv, encoding: 'utf8' });
  assert.equal(run.status, 1, run.stderr);
  const parsed = JSON.parse(run.stdout);
  assert.deepEqual(parsed.refused, ['figures/orbit.png (a link)']);
  assert.equal(parsed.commitSha, null);
  assert.equal(existsSync(join(dst, '.git')), false);
});

for (const [name, fromGit] of [['project.json', true], ['.gitignore', true], ['index.html', true], ['project.json', false], ['.gitignore', false]]) {
  test(`the migration writes nothing through a link of the talk at ${name}${fromGit ? ' in a repository' : ''}`, async (t) => {
    const root = scratch(t, 'migrate-link-target');
    const src = join(root, 'talk');
    const outside = join(root, 'outside.txt');
    writeFileSync(outside, 'kept\n');
    legacyTalk(src);
    if (name === 'index.html') rmSync(join(src, 'index.html'));
    symlinkSync(outside, join(src, name));
    if (fromGit) {
      execFileSync('git', ['init', '--quiet', '-b', 'main', src]);
      git(src, 'add', '-A');
      git(src, 'commit', '--quiet', '-m', 'talk');
    }
    await assert.rejects(migrateTalkFolder({ sourceDir: src, destDir: join(root, 'migrated'), env: gitEnv }), /link/);
    assert.equal(readFileSync(outside, 'utf8'), 'kept\n');
  });
}

test('a submodule of the talk fails the migration with the rule of the pull, and nothing is committed', (t) => {
  const root = scratch(t, 'migrate-submodule');
  const shared = join(root, 'shared');
  const src = join(root, 'talk');
  const dst = join(root, 'migrated');
  mkdirSync(shared);
  writeFileSync(join(shared, 'orbit.png'), 'pngbytes');
  execFileSync('git', ['init', '--quiet', '-b', 'main', shared]);
  git(shared, 'add', '-A');
  git(shared, 'commit', '--quiet', '-m', 'shared figures');
  legacyTalk(src);
  execFileSync('git', ['init', '--quiet', '-b', 'main', src]);
  git(src, '-c', 'protocol.file.allow=always', 'submodule', 'add', '--quiet', shared, 'shared');
  git(src, 'add', '-A');
  git(src, 'commit', '--quiet', '-m', 'talk');

  const run = spawnSync(process.execPath, [MIGRATE_CLI, '--source', src, '--dest', dst, '--commit'], { env: gitEnv, encoding: 'utf8' });
  assert.equal(run.status, 1, run.stderr);
  const parsed = JSON.parse(run.stdout);
  assert.deepEqual(parsed.refused, ['shared (a submodule)']);
  assert.equal(parsed.commitSha, null);
  assert.match(run.stderr, /contains shared \(a submodule\)/);
  assert.equal(git(dst, 'rev-list', '--count', 'HEAD'), '1');
});

test('the mirrors keep the snapshot of the Convex database in place of the live one, and fail when the database cannot be snapshot', (t) => {
  try {
    execFileSync('sqlite3', ['-version'], { stdio: 'pipe' });
    execFileSync('rsync', ['--version'], { stdio: 'pipe' });
  } catch {
    t.skip('sqlite3 or rsync is not installed');
    return;
  }
  const root = scratch(t, 'mirrordb');
  const dataDir = dataFolder(root);
  mkdirSync(join(dataDir, 'convex'), { recursive: true });
  execFileSync('sqlite3', [join(dataDir, 'convex', 'db.sqlite3'), 'CREATE TABLE t (v BLOB); INSERT INTO t VALUES (randomblob(100000));']);
  const mirror = join(root, 'mirror');
  mkdirSync(mirror);
  const bin = join(root, 'bin');
  const log = join(root, 'restic-argv');
  fakeBin(bin, 'restic', `printf '%s\\n' "$@" -- >> "${log}"`);

  const res = runBackup({ dataDir, sshTarget: mirror, resticRepo: join(root, 'restic'), env: withFakes(bin) });
  assert.deepEqual([res.rsync, res.restic, res.errors], ['ok', 'ok', []]);
  assert.equal(execFileSync('sqlite3', [join(mirror, 'convex', 'backup-snapshot.sqlite3'), 'SELECT length(v) FROM t;'], { encoding: 'utf8' }).trim(), '100000');
  assert.equal(existsSync(join(mirror, 'convex', 'db.sqlite3')), false);
  assert.equal(existsSync(join(mirror, 'projects', 'prj_1', 'media', 'big.mp4')), true);
  assert.equal(existsSync(join(mirror, 'exports')), false);
  const calls = readFileSync(log, 'utf8').split('--\n').filter(Boolean).map((call) => call.trim().split('\n'));
  assert.equal(calls.length, 1, JSON.stringify(calls));
  assert.equal(calls[0].some((arg) => arg.includes('backup-snapshot')), false);

  fakeBin(bin, 'sqlite3', 'echo "locked" >&2\nexit 1');
  const failed = runBackup({ dataDir, sshTarget: mirror, resticRepo: join(root, 'restic'), env: withFakes(bin) });
  assert.deepEqual([failed.rsync, failed.restic, failed.sqliteFailed], ['failed', 'failed', true]);
});

test('a restore writes the newest snapshot of the repository into an empty folder, whatever the path of the data folder was', (t) => {
  const root = scratch(t, 'restore');
  const bin = join(root, 'bin');
  const log = join(root, 'restic-argv');
  const snapshots = [
    { time: '2026-12-05T03:15:02.123456789-05:00', id: 'older', paths: ['/Users/a/tycho-talk-data'] },
    { time: '2026-12-06T09:15:02.123456789+01:00', id: 'newest', paths: ['/Users/b/tycho-talk-data'] },
    { time: '2026-12-06T03:14:02.123456789-05:00', id: 'middle', paths: ['/Users/a/tycho-talk-data'] },
  ];
  fakeBin(
    bin,
    'restic',
    `printf '%s\\n' "$@" -- >> "${log}"\nif [ "$3" = snapshots ]; then echo '${JSON.stringify(snapshots)}'; fi\nif [ "$3" = restore ]; then mkdir -p "$6/convex" && echo snapshot > "$6/convex/backup-snapshot.sqlite3"; fi`,
  );
  const env = withFakes(bin);
  const repo = join(root, 'restic');
  const target = join(root, 'restored');

  assert.throws(() => runRestore(target, { env }), /TYCHO_TALK_RESTIC_REPOSITORY is not set/);
  const full = join(root, 'full');
  mkdirSync(full);
  writeFileSync(join(full, 'store.json'), 'live');
  assert.throws(() => runRestore(full, { resticRepo: repo, env }), /is not empty/);
  assert.equal(existsSync(log), false);
  assert.equal(readFileSync(join(full, 'store.json'), 'utf8'), 'live');

  const res = runRestore(target, { resticRepo: repo, env });
  assert.deepEqual(res, { snapshot: 'newest', time: snapshots[1].time, from: '/Users/b/tycho-talk-data', to: target });
  const calls = readFileSync(log, 'utf8').split('--\n').filter(Boolean).map((call) => call.trim().split('\n'));
  assert.deepEqual(calls, [
    ['-r', repo, 'snapshots', '--json'],
    ['-r', repo, 'restore', 'newest:/Users/b/tycho-talk-data', '--target', target],
  ]);
  assert.equal(readFileSync(join(target, 'convex', 'db.sqlite3'), 'utf8'), 'snapshot\n');
  assert.equal(existsSync(join(target, 'convex', 'backup-snapshot.sqlite3')), false);

  const cli = spawnSync(process.execPath, [BACKUP_CLI, '--restore', join(root, 'by-cli')], { env: { ...env, TYCHO_TALK_RESTIC_REPOSITORY: repo }, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).to, join(root, 'by-cli'));
  const missing = spawnSync(process.execPath, [BACKUP_CLI, '--restore'], { env: { ...env, TYCHO_TALK_RESTIC_REPOSITORY: repo }, encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /--restore needs the path of an empty folder/);
});

test('a backup into a restic repository is restored with the videos and the git packs of the talks, and without the exports', (t) => {
  try {
    execFileSync('restic', ['version'], { stdio: 'pipe' });
  } catch {
    t.skip('restic is not installed');
    return;
  }
  const root = scratch(t, 'roundtrip');
  const dataDir = dataFolder(root);
  const pack = join(dataDir, 'projects', 'prj_1', '.git', 'objects', 'pack');
  mkdirSync(pack, { recursive: true });
  writeFileSync(join(pack, 'pack-1.pack'), Buffer.alloc(6 * 1024 * 1024, 7));
  const repo = join(root, 'restic');
  const env = { ...process.env, RESTIC_PASSWORD: 'a password of the test' };
  execFileSync('restic', ['-r', repo, 'init'], { stdio: 'pipe', env });

  const res = runBackup({ dataDir, resticRepo: repo, env });
  assert.deepEqual([res.restic, res.errors], ['ok', []]);
  const target = join(root, 'restored');
  assert.equal(runRestore(target, { resticRepo: repo, env }).from, dataDir);
  const files = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(dir.length)).sort();
  assert.deepEqual(files(target), files(dataDir).filter((rel) => !rel.startsWith('/exports/')));
  for (const rel of files(target)) assert.ok(readFileSync(join(target, rel)).equals(readFileSync(join(dataDir, rel))), rel);
  assert.ok(files(target).includes('/projects/prj_1/media/big.mp4'));
  assert.ok(files(target).includes('/projects/prj_1/.git/objects/pack/pack-1.pack'));
});
