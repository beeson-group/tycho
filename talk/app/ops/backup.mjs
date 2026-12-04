#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const VIDEO_EXTS = ['.mp4', '.m4v', '.webm', '.mov', '.ogv', '.avi', '.mkv'];
const MAX_SNAPSHOT_FILE_BYTES = 5 * 1024 * 1024;
const MIRROR_MAX_BYTES = 64 * 1024 * 1024;

const reasonOf = (e) => String(e?.stderr || e?.message || e).trim().split('\n')[0];
const ciGlob = (ext) => `*${ext.replace(/[a-z]/gi, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`)}`;

function copyMetadataTree(srcDir, destDir) {
  if (!existsSync(srcDir)) return { files: 0, skippedLarge: 0 };
  mkdirSync(destDir, { recursive: true });
  let files = 0;
  let skippedLarge = 0;
  const walk = (from, to) => {
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'exports') continue;
      const srcPath = join(from, entry.name);
      const dstPath = join(to, entry.name);
      if (entry.isDirectory()) {
        mkdirSync(dstPath, { recursive: true });
        walk(srcPath, dstPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (VIDEO_EXTS.includes(extname(entry.name).toLowerCase()) || statSync(srcPath).size > MAX_SNAPSHOT_FILE_BYTES) {
        skippedLarge++;
        continue;
      }
      copyFileSync(srcPath, dstPath);
      files++;
    }
  };
  walk(srcDir, destDir);
  return { files, skippedLarge };
}

export function snapshotConvexDb(dataDir, env = process.env) {
  const convexDb = join(dataDir, 'convex', 'db.sqlite3');
  if (!existsSync(convexDb)) return { exists: false, ok: true, path: null, error: null };
  const snapPath = join(dataDir, 'convex', 'backup-snapshot.sqlite3');
  const partPath = `${snapPath}.part`;
  rmSync(partPath, { force: true });
  try {
    execFileSync('sqlite3', [convexDb, `VACUUM INTO '${partPath.replace(/'/g, "''")}'`], { stdio: 'pipe', env });
    renameSync(partPath, snapPath);
    return { exists: true, ok: true, path: snapPath, error: null };
  } catch (e) {
    rmSync(partPath, { force: true });
    return {
      exists: true,
      ok: false,
      path: null,
      error: `sqlite3 could not snapshot convex/db.sqlite3 (${reasonOf(e)}), and the live database was not copied`,
    };
  }
}

export function stageMetadataSnapshot(dataDir, destDir, env = process.env, dbSnap = null) {
  mkdirSync(destDir, { recursive: true });
  let files = 0;
  let skippedLarge = 0;
  const errors = [];
  let sqliteFailed = false;

  const storeJson = join(dataDir, 'store.json');
  if (existsSync(storeJson)) {
    copyFileSync(storeJson, join(destDir, 'store.json'));
    files++;
  }

  if (dbSnap) {
    if (dbSnap.exists) {
      if (dbSnap.ok && dbSnap.path) {
        mkdirSync(join(destDir, 'convex'), { recursive: true });
        copyFileSync(dbSnap.path, join(destDir, 'convex', 'db.sqlite3'));
        files++;
      } else {
        sqliteFailed = true;
        if (dbSnap.error) errors.push(dbSnap.error);
      }
    }
  } else {
    const convexDb = join(dataDir, 'convex', 'db.sqlite3');
    if (existsSync(convexDb)) {
      mkdirSync(join(destDir, 'convex'), { recursive: true });
      const targetDb = join(destDir, 'convex', 'db.sqlite3');
      rmSync(targetDb, { force: true });
      try {
        execFileSync('sqlite3', [convexDb, `VACUUM INTO '${targetDb.replace(/'/g, "''")}'`], { stdio: 'pipe', env });
        files++;
      } catch (e) {
        rmSync(targetDb, { force: true });
        sqliteFailed = true;
        errors.push(`sqlite3 could not snapshot convex/db.sqlite3 (${reasonOf(e)}), and the live database was not copied`);
      }
    }
  }

  const projectsDir = join(dataDir, 'projects');
  if (existsSync(projectsDir)) {
    const res = copyMetadataTree(projectsDir, join(destDir, 'projects'));
    files += res.files;
    skippedLarge += res.skippedLarge;
  }

  return { files, skippedLarge, errors, sqliteFailed };
}

export function dataDirOf(raw) {
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('TYCHO_TALK_DATA_DIR is not set');
  const dataDir = resolve(raw);
  if (!existsSync(dataDir) || !statSync(dataDir).isDirectory()) throw new Error(`the data directory does not exist: ${dataDir}`);
  return realpathSync(dataDir);
}

export function mirrorArgs(dataDir, maxBytes = MIRROR_MAX_BYTES) {
  const videos = VIDEO_EXTS.map(ciGlob);
  return {
    rsync: ['-az', '--delete', `--max-size=${maxBytes}`, '--exclude', '/exports/', '--exclude', '/convex/db.sqlite3*', '--exclude', '/convex/backup-snapshot.sqlite3*', ...videos.flatMap((p) => ['--exclude', p])],
    restic: [
      'backup',
      dataDir,
      '--exclude',
      join(dataDir, 'exports'),
      '--exclude',
      join(dataDir, 'convex', 'db.sqlite3*'),
      '--exclude',
      join(dataDir, 'convex', 'backup-snapshot.sqlite3*'),
      '--exclude-larger-than',
      String(maxBytes),
      ...VIDEO_EXTS.flatMap((ext) => ['--iexclude', `*${ext}`]),
    ],
  };
}

export function runBackup(options = {}) {
  const env = options.env ?? process.env;
  const dataDir = dataDirOf(options.dataDir ?? env.TYCHO_TALK_DATA_DIR);
  const sshTarget = options.sshTarget ?? env.TYCHO_TALK_BACKUP_SSH_TARGET ?? '';
  const resticRepo = options.resticRepo ?? env.TYCHO_TALK_RESTIC_REPOSITORY ?? '';
  const gitRemote = options.gitRemote ?? env.TYCHO_TALK_BACKUP_GITHUB_REPO ?? '';
  const stageBase = resolve(options.stageDir || env.TYCHO_TALK_BACKUP_STAGE_DIR || tmpdir());
  const maxBytes = Number(options.maxBytes ?? env.TYCHO_TALK_UPLOAD_MAX_BYTES) || MIRROR_MAX_BYTES;
  const dryRun = options.dryRun === true;
  const summary = { restic: 'skipped', rsync: 'skipped', metadataGit: 'skipped', files: 0, skippedLarge: 0, sqliteFailed: false, errors: [] };
  const args = mirrorArgs(dataDir, maxBytes);
  const dbSnap = !dryRun && (resticRepo || sshTarget || gitRemote) ? snapshotConvexDb(dataDir, env) : null;
  if (dbSnap && !dbSnap.ok) {
    summary.sqliteFailed = true;
    if (dbSnap.error) summary.errors.push(dbSnap.error);
  }
  const databaseBackedUp = () => {
    if (dbSnap && !dbSnap.ok) throw new Error('the Convex database was not backed up');
  };

  if (resticRepo) {
    if (dryRun) {
      summary.restic = 'dry-run';
    } else {
      try {
        execFileSync('restic', ['-r', resticRepo, ...args.restic], { stdio: 'pipe', env });
        if (dbSnap?.path) execFileSync('restic', ['-r', resticRepo, 'backup', dbSnap.path], { stdio: 'pipe', env });
        databaseBackedUp();
        summary.restic = 'ok';
      } catch (e) {
        summary.restic = 'failed';
        summary.errors.push(`restic: ${reasonOf(e)}`);
      }
    }
  }

  if (sshTarget) {
    if (dryRun) {
      summary.rsync = 'dry-run';
    } else {
      try {
        if (sshTarget.startsWith('-') || /[\0\r\n\s;&|$`<>'"\\]/.test(sshTarget)) throw new Error('unsafe ssh target');
        execFileSync('rsync', [...args.rsync, '--', `${dataDir}/`, sshTarget], { stdio: 'pipe', env });
        const convexTarget = sshTarget.endsWith(':') ? `${sshTarget}convex/` : `${sshTarget.replace(/\/+$/, '')}/convex/`;
        if (dbSnap?.path) execFileSync('rsync', ['-az', '--', dbSnap.path, convexTarget], { stdio: 'pipe', env });
        databaseBackedUp();
        summary.rsync = 'ok';
      } catch (e) {
        summary.rsync = 'failed';
        summary.errors.push(`rsync: ${reasonOf(e)}`);
      }
    }
  }

  if (gitRemote) {
    mkdirSync(stageBase, { recursive: true });
    const stage = mkdtempSync(join(stageBase, 'tycho-talk-backup-git-'));
    try {
      const remoteUrl = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(gitRemote) ? `https://github.com/${gitRemote}.git` : gitRemote;
      const gitEnv = {
        ...env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_AUTHOR_NAME: 'Tycho Talk Backup',
        GIT_AUTHOR_EMAIL: 'tycho-talk-backup@users.noreply.github.com',
        GIT_COMMITTER_NAME: 'Tycho Talk Backup',
        GIT_COMMITTER_EMAIL: 'tycho-talk-backup@users.noreply.github.com',
      };
      const git = (...a) => execFileSync('git', ['-C', stage, ...a], { env: gitEnv, encoding: 'utf8', stdio: 'pipe' });
      if (!dryRun) {
        git('init', '-b', 'main');
        git('remote', 'add', 'origin', remoteUrl);
        try {
          git('fetch', 'origin', 'main');
          git('reset', '--soft', 'FETCH_HEAD');
        } catch {}
      }
      const counts = stageMetadataSnapshot(dataDir, stage, env, dbSnap);
      summary.files = counts.files;
      summary.skippedLarge = counts.skippedLarge;
      summary.sqliteFailed = counts.sqliteFailed;
      for (const err of counts.errors) if (!summary.errors.includes(err)) summary.errors.push(err);
      if (dryRun) {
        summary.metadataGit = 'dry-run';
      } else {
        if (counts.sqliteFailed) {
          try {
            git('checkout', 'FETCH_HEAD', '--', 'convex/db.sqlite3');
          } catch {}
        }
        git('add', '-A');
        if (git('status', '--porcelain').trim()) {
          git('commit', '-m', `Nightly backup ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`);
          git('push', '-u', 'origin', 'main');
          summary.metadataGit = 'pushed';
        } else {
          summary.metadataGit = 'unchanged';
        }
      }
    } catch (e) {
      summary.metadataGit = 'failed';
      summary.errors.push(`git: ${reasonOf(e)}`);
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }

  return summary;
}

function invokedDirectly() {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  try {
    const res = runBackup({ dryRun: process.argv.includes('--dry-run') });
    console.log(JSON.stringify(res, null, 2));
    if (res.errors.length) process.exitCode = 1;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  }
}
