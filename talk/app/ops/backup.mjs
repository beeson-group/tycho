#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const VIDEO_EXTS = new Set(['.mp4', '.m4v', '.webm', '.mov', '.ogv']);
const MAX_SNAPSHOT_FILE_BYTES = 5 * 1024 * 1024;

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
      const st = statSync(srcPath);
      if (VIDEO_EXTS.has(extname(entry.name).toLowerCase()) || st.size > MAX_SNAPSHOT_FILE_BYTES) {
        skippedLarge++;
        continue;
      }
      mkdirSync(to, { recursive: true });
      copyFileSync(srcPath, dstPath);
      files++;
    }
  };
  walk(srcDir, destDir);
  return { files, skippedLarge };
}

export function stageMetadataSnapshot(dataDir, destDir) {
  mkdirSync(destDir, { recursive: true });
  let files = 0;
  let skippedLarge = 0;
  const warnings = [];

  const storeJson = join(dataDir, 'store.json');
  if (existsSync(storeJson)) {
    copyFileSync(storeJson, join(destDir, 'store.json'));
    files++;
  }

  const convexDb = join(dataDir, 'convex', 'db.sqlite3');
  if (existsSync(convexDb)) {
    mkdirSync(join(destDir, 'convex'), { recursive: true });
    const targetDb = join(destDir, 'convex', 'db.sqlite3');
    rmSync(targetDb, { force: true });
    try {
      execFileSync('sqlite3', [convexDb, `VACUUM INTO '${targetDb.replace(/'/g, "''")}'`], { stdio: 'pipe' });
    } catch (e) {
      const reason = String(e.stderr || e.message).trim().split('\n')[0];
      warnings.push(`sqlite3 could not snapshot convex/db.sqlite3 (${reason}), and the file was copied while the database may be in use`);
      rmSync(targetDb, { force: true });
      copyFileSync(convexDb, targetDb);
    }
    files++;
  }

  const projectsDir = join(dataDir, 'projects');
  if (existsSync(projectsDir)) {
    const res = copyMetadataTree(projectsDir, join(destDir, 'projects'));
    files += res.files;
    skippedLarge += res.skippedLarge;
  }

  return { files, skippedLarge, warnings };
}

export function runBackup(options = {}) {
  const dataDir = resolve(options.dataDir || process.env.SLIDES_DATA_DIR || '');
  if (!dataDir || !existsSync(dataDir)) throw new Error(`data directory does not exist: ${dataDir}`);
  const sshTarget = options.sshTarget ?? process.env.SLIDES_BACKUP_SSH_TARGET ?? '';
  const resticRepo = options.resticRepo ?? process.env.SLIDES_RESTIC_REPOSITORY ?? '';
  const gitRemote = options.gitRemote ?? process.env.SLIDES_BACKUP_GITHUB_REPO ?? '';
  const dryRun = options.dryRun === true;
  const summary = { mirror: 'skipped', metadataGit: 'skipped', files: 0, skippedLarge: 0, warnings: [] };

  if (resticRepo) {
    if (dryRun) {
      summary.mirror = 'dry-run-restic';
    } else {
      try {
        execFileSync('restic', ['-r', resticRepo, 'backup', dataDir, '--exclude', 'exports'], { stdio: 'inherit' });
        summary.mirror = 'restic-ok';
      } catch (e) {
        summary.mirror = 'restic-failed';
        summary.warnings.push(`restic: ${e.message}`);
      }
    }
  } else if (sshTarget) {
    if (!dryRun) {
      try {
        execFileSync('rsync', ['-az', '--delete', '--exclude', 'exports/', `${dataDir}/`, sshTarget], { stdio: 'inherit' });
        summary.mirror = 'rsync-ok';
      } catch (e) {
        summary.mirror = `rsync-skipped: ${(e).message}`;
      }
    } else {
      summary.mirror = 'dry-run-rsync';
    }
  }

  if (gitRemote) {
    const stage = mkdtempSync(join(tmpdir(), 'slides-backup-git-'));
    try {
      const remoteUrl = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(gitRemote) ? `https://github.com/${gitRemote}.git` : gitRemote;
      const gitEnv = {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_AUTHOR_NAME: 'Slides Backup',
        GIT_AUTHOR_EMAIL: 'slides-backup@users.noreply.github.com',
        GIT_COMMITTER_NAME: 'Slides Backup',
        GIT_COMMITTER_EMAIL: 'slides-backup@users.noreply.github.com',
      };
      if (!dryRun) {
        execFileSync('git', ['init', '-b', 'main', stage], { env: gitEnv, stdio: 'pipe' });
        execFileSync('git', ['-C', stage, 'remote', 'add', 'origin', remoteUrl], { env: gitEnv, stdio: 'pipe' });
        try {
          execFileSync('git', ['-C', stage, 'fetch', 'origin', 'main'], { env: gitEnv, stdio: 'pipe' });
          execFileSync('git', ['-C', stage, 'reset', '--soft', 'FETCH_HEAD'], { env: gitEnv, stdio: 'pipe' });
        } catch {}
      }
      const counts = stageMetadataSnapshot(dataDir, stage);
      summary.files = counts.files;
      summary.skippedLarge = counts.skippedLarge;
      summary.warnings.push(...counts.warnings);
      if (!dryRun) {
        execFileSync('git', ['-C', stage, 'add', '-A'], { env: gitEnv, stdio: 'pipe' });
        const dirty = execFileSync('git', ['-C', stage, 'status', '--porcelain'], { env: gitEnv, encoding: 'utf8' }).trim();
        if (dirty) {
          const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
          execFileSync('git', ['-C', stage, 'commit', '-m', `Nightly backup ${stamp}`], { env: gitEnv, stdio: 'pipe' });
          execFileSync('git', ['-C', stage, 'push', '-u', 'origin', 'main'], { env: gitEnv, stdio: 'pipe' });
          summary.metadataGit = 'pushed';
        } else {
          summary.metadataGit = 'unchanged';
        }
      } else {
        summary.metadataGit = 'dry-run-git';
      }
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }

  return summary;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const dryRun = process.argv.includes('--dry-run');
  const res = runBackup({ dryRun });
  console.log(JSON.stringify(res, null, 2));
}
