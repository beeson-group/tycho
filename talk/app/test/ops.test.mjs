import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runBackup } from '../ops/backup.mjs';
import { renderLaunchAgents } from '../ops/install-launchagents.mjs';
import { migrateTalkFolder } from '../ops/migrate-talks.mjs';

test('renderLaunchAgents emits valid plists for Convex, server, and nightly backup without hardcoded secrets', () => {
  const plists = renderLaunchAgents({
    repoRoot: '/srv/slides',
    dataDir: '/srv/slides-data',
    envFile: '/srv/config/server.env',
    nodeBin: '/opt/homebrew/bin/node',
    convexBin: '/opt/homebrew/bin/convex-local-backend',
    logDir: '/srv/logs',
  });
  assert.deepEqual(Object.keys(plists).sort(), [
    'org.beeson.slides-backup.plist',
    'org.beeson.slides-convex.plist',
    'org.beeson.slides-server.plist',
  ]);
  assert.match(plists['org.beeson.slides-convex.plist'], /convex-local-backend/);
  assert.match(plists['org.beeson.slides-server.plist'], /app\/server\/main\.ts/);
  assert.match(plists['org.beeson.slides-backup.plist'], /<key>Hour<\/key>\s*<integer>3<\/integer>/);
  for (const xml of Object.values(plists)) {
    assert.doesNotMatch(xml, /tail46620a/);
  }
});

test('runBackup snapshots metadata and session history to git while skipping large videos and exports', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-ops-backup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, 'data');
  const bare = join(root, 'backups.git');
  execFileSync('git', ['init', '--bare', '-b', 'main', bare]);

  mkdirSync(join(dataDir, 'projects', 'prj_1', '.session'), { recursive: true });
  mkdirSync(join(dataDir, 'projects', 'prj_1', 'media'), { recursive: true });
  mkdirSync(join(dataDir, 'exports', 'exp_1'), { recursive: true });
  mkdirSync(join(dataDir, 'convex'), { recursive: true });

  writeFileSync(join(dataDir, 'store.json'), '{"users":[]}\n');
  writeFileSync(join(dataDir, 'convex', 'db.sqlite3'), 'sqlite-placeholder');
  writeFileSync(join(dataDir, 'projects', 'prj_1', 'index.html'), '<!doctype html><html><body>hi</body></html>');
  writeFileSync(join(dataDir, 'projects', 'prj_1', '.session', 'history.jsonl'), '{"kind":"base","time":1,"text":"hi"}\n');
  writeFileSync(join(dataDir, 'projects', 'prj_1', 'media', 'big.mp4'), Buffer.alloc(1024));
  writeFileSync(join(dataDir, 'exports', 'exp_1', 'out.pdf'), '%PDF-1.4');

  const res = runBackup({ dataDir, gitRemote: bare });
  assert.equal(res.metadataGit, 'pushed');
  assert.equal(res.skippedLarge, 1);

  const tracked = execFileSync('git', ['--git-dir', bare, 'ls-tree', '-r', '--name-only', 'main'], { encoding: 'utf8' });
  assert.match(tracked, /store\.json/);
  assert.match(tracked, /convex\/db\.sqlite3/);
  assert.match(tracked, /projects\/prj_1\/\.session\/history\.jsonl/);
  assert.doesNotMatch(tracked, /big\.mp4/);
  assert.doesNotMatch(tracked, /out\.pdf/);
});

test('migrateTalkFolder strips legacy template files, pins theme version, and creates a clean local commit', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-ops-migrate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const src = join(root, 'legacy-talk');
  const dst = join(root, 'migrated-talk');
  mkdirSync(join(src, 'theme'), { recursive: true });
  mkdirSync(join(src, 'scripts'), { recursive: true });
  mkdirSync(join(src, 'figures'), { recursive: true });
  mkdirSync(join(src, 'media'), { recursive: true });
  writeFileSync(join(src, 'index.html'), '<!doctype html><html><head><title>Normal Forms Talk</title></head><body></body></html>\n');
  writeFileSync(join(src, 'theme', 'beeson.js'), 'legacy');
  writeFileSync(join(src, 'scripts', 'check.mjs'), 'legacy');
  writeFileSync(join(src, 'Edit.command'), 'legacy');
  writeFileSync(join(src, 'figures', 'diagram.tex'), '\\begin{tikzpicture}\\end{tikzpicture}\n');
  writeFileSync(join(src, 'media', 'plot.png'), 'pngbytes');

  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Claudio',
    GIT_AUTHOR_EMAIL: 'claudio@example.com',
    GIT_COMMITTER_NAME: 'Claudio',
    GIT_COMMITTER_EMAIL: 'claudio@example.com',
  };
  execFileSync('git', ['init', '-b', 'main', src], { env });
  execFileSync('git', ['-C', src, 'add', '-A'], { env });
  execFileSync('git', ['-C', src, 'commit', '-m', 'Initial legacy talk'], { env });

  const result = migrateTalkFolder({ sourceDir: src, destDir: dst, themeVersion: '0.9.0-beta.2', commit: true });
  assert.equal(result.title, 'Normal Forms Talk');
  assert.equal(result.themeVersion, '0.9.0-beta.2');
  assert.ok(result.commitSha);
  assert.ok(result.removed.includes('theme'));
  assert.ok(result.removed.includes('scripts'));
  assert.ok(result.removed.includes('Edit.command'));
  assert.equal(existsSync(join(dst, 'theme')), false);
  assert.equal(existsSync(join(dst, 'scripts')), false);
  assert.equal(existsSync(join(dst, 'figures', 'diagram.tex')), true);
  assert.equal(existsSync(join(dst, 'media', 'plot.png')), true);
  const meta = JSON.parse(readFileSync(join(dst, 'project.json'), 'utf8'));
  assert.deepEqual(meta, { kind: 'talk', themeVersion: '0.9.0-beta.2', title: 'Normal Forms Talk' });
  const logCount = execFileSync('git', ['-C', dst, 'rev-list', '--count', 'HEAD'], { encoding: 'utf8' }).trim();
  assert.equal(logCount, '2');
});
