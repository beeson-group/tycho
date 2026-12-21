#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FOLDERS } from '../../src/layout.mjs';
import { applyMove, planMove } from '../cli/migrate.mjs';
import { unsafeEntries } from '../server/git.ts';

export const TEMPLATE_DIRS = ['theme', 'brand', 'scripts', 'test', 'styles', '.github', '.agents', '.claude'];
const TEMPLATE_COPIES = ['src'];
export const TEMPLATE_ROOT_FILES = ['Edit.command', 'Edit.cmd', 'Edit.sh', 'package.json', 'package-lock.json', 'tsconfig.json', 'build.mjs', 'AGENTS.md'];
const TEMPLATE_ROOT = resolve(fileURLToPath(import.meta.url), '..', '..', '..');
const IGNORE_ENTRIES = ['.session/', '.slides-sync/', '.DS_Store'];
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

function gitBlobSha1(bytes) {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

function fileBlobSha1(abs) {
  const stat = lstatSync(abs);
  if (stat.isSymbolicLink()) return gitBlobSha1(Buffer.from(readlinkSync(abs), 'utf8'));
  if (stat.isFile()) return gitBlobSha1(readFileSync(abs));
  return null;
}

function walkFiles(root, rel, out) {
  const abs = join(root, rel);
  const stat = lstatSync(abs, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isDirectory()) {
    out.add(rel.split(sep).join('/'));
    return;
  }
  for (const name of readdirSync(abs)) {
    if (name === 'node_modules') continue;
    walkFiles(root, join(rel, name), out);
  }
}

export function templateBlobHashes(templateRoot = TEMPLATE_ROOT) {
  const hashes = new Map();
  const add = (rel, sha) => {
    if (!sha || /^0+$/.test(sha)) return;
    let set = hashes.get(rel);
    if (!set) {
      set = new Set();
      hashes.set(rel, set);
    }
    set.add(sha);
  };
  const walkHash = (rel) => {
    const abs = join(templateRoot, rel);
    if (!existsSync(abs)) return;
    const stat = lstatSync(abs);
    if (!stat.isDirectory()) {
      const sha = fileBlobSha1(abs);
      if (sha) add(rel.split(sep).join('/'), sha);
      return;
    }
    for (const name of readdirSync(abs)) {
      if (name === 'node_modules') continue;
      walkHash(join(rel, name));
    }
  };
  for (const file of TEMPLATE_ROOT_FILES) walkHash(file);
  for (const dir of [...TEMPLATE_DIRS, ...TEMPLATE_COPIES]) walkHash(dir);
  try {
    const log = execFileSync(
      'git',
      ['-C', templateRoot, 'log', '--all', '--relative', '--raw', '--no-abbrev', '--format=', '--', ...TEMPLATE_ROOT_FILES, ...TEMPLATE_DIRS, ...TEMPLATE_COPIES],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 },
    );
    for (const line of log.split('\n')) {
      if (!line.startsWith(':')) continue;
      const tab = line.indexOf('\t');
      if (tab < 0) continue;
      const parts = line.slice(1, tab).split(' ');
      const paths = line.slice(tab + 1).split('\t');
      const oldSha = parts[2];
      const newSha = parts[3];
      if (paths.length === 1) {
        add(paths[0], oldSha);
        add(paths[0], newSha);
      } else if (paths.length >= 2) {
        add(paths[0], oldSha);
        add(paths[1], newSha);
      }
    }
  } catch {}
  return hashes;
}

function ownFile(file) {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (info?.isSymbolicLink()) throw new Error(`refusing the link ${basename(file)} of the talk, replace it with the file it points to`);
  if (info && !info.isFile()) throw new Error(`${basename(file)} of the talk is not a file`);
  return !!info;
}

function readOwn(file) {
  if (!ownFile(file)) return null;
  const fd = openSync(file, constants.O_RDONLY | NOFOLLOW);
  try {
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

function writeOwn(file, text) {
  ownFile(file);
  const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | NOFOLLOW, 0o644);
  try {
    writeFileSync(fd, text, 'utf8');
  } finally {
    closeSync(fd);
  }
}

function ensureIgnore(dir) {
  const file = join(dir, '.gitignore');
  const existing = readOwn(file) ?? '';
  const lines = existing.split(/\r?\n/).map((l) => l.trim());
  const missing = IGNORE_ENTRIES.filter((entry) => !lines.includes(entry));
  if (!missing.length) return;
  const prefix = existing && !existing.endsWith('\n') ? `${existing}\n` : existing;
  writeOwn(file, `${prefix}${missing.join('\n')}\n`);
}

function titleFromDeck(html, fallback) {
  const m = /<title>([\s\S]*?)<\/title>/i.exec(html);
  return m?.[1]?.trim() || fallback;
}

function realOrResolved(path) {
  const abs = resolve(path);
  if (existsSync(abs)) return realpathSync(abs);
  const parent = dirname(abs);
  return parent === abs ? abs : join(realOrResolved(parent), basename(abs));
}

function inside(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function pruneEmpty(root, rel) {
  const abs = join(root, rel);
  if (!existsSync(abs) || !lstatSync(abs).isDirectory()) return;
  for (const name of readdirSync(abs)) pruneEmpty(root, join(rel, name));
  if (!readdirSync(abs).length) rmdirSync(abs);
}

function gitOf(dir, env) {
  return (...args) => execFileSync('git', ['-C', dir, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function isGitWorkTree(dir, env) {
  try {
    return gitOf(dir, env)('rev-parse', '--show-toplevel') === realOrResolved(dir);
  } catch {
    return false;
  }
}

async function unsafeEntriesWithoutGit(dir, env) {
  const scratch = mkdtempSync(join(tmpdir(), 'slides-migrate-'));
  try {
    gitOf(scratch, env)('init', '--quiet');
    const git = (...args) => gitOf(dir, env)('--git-dir', join(scratch, '.git'), '--work-tree', dir, ...args);
    git('add', '-A');
    return await unsafeEntries(scratch, git('write-tree'));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export async function migrateTalkFolder({ sourceDir, destDir, themeVersion = '0.9.0-beta.6', title, kind = 'talk', commit = false, templateRoot = TEMPLATE_ROOT, env = process.env }) {
  const src = realOrResolved(sourceDir);
  const dst = realOrResolved(destDir);
  if (!existsSync(join(src, 'index.html'))) throw new Error(`index.html not found in ${src}`);
  if (inside(src, dst) || inside(dst, src)) throw new Error('the destination must be a separate folder, neither the source nor inside it');
  if (existsSync(dst) && (!lstatSync(dst).isDirectory() || readdirSync(dst).length)) throw new Error(`the destination is not empty: ${dst}`);
  const gitEnv = { ...env, GIT_TERMINAL_PROMPT: '0' };

  const fromGit = isGitWorkTree(src, gitEnv);
  if (fromGit) {
    const srcGit = gitOf(src, gitEnv);
    if (srcGit('--no-optional-locks', 'status', '--porcelain')) throw new Error(`the source has uncommitted changes; commit or discard them first: ${src}`);
    const branch = srcGit('branch', '--show-current');
    let originUrl = '';
    try {
      originUrl = srcGit('remote', 'get-url', 'origin');
    } catch {}
    mkdirSync(dirname(dst), { recursive: true });
    execFileSync('git', ['clone', '--quiet', '--no-hardlinks', ...(branch ? ['--branch', branch] : []), src, dst], { env: gitEnv, stdio: 'pipe' });
    if (!branch) gitOf(dst, gitEnv)('checkout', '--quiet', '--detach', srcGit('rev-parse', 'HEAD'));
    if (originUrl) gitOf(dst, gitEnv)('remote', 'set-url', 'origin', originUrl);
    else gitOf(dst, gitEnv)('remote', 'remove', 'origin');
  } else {
    mkdirSync(dst, { recursive: true });
    cpSync(src, dst, { recursive: true, verbatimSymlinks: true, filter: (from) => basename(from) !== 'node_modules' });
  }

  const hashes = templateBlobHashes(templateRoot);
  const removed = [];
  const kept = [];
  rmSync(join(dst, 'node_modules'), { recursive: true, force: true });
  for (const file of TEMPLATE_ROOT_FILES) {
    const abs = join(dst, file);
    if (!existsSync(abs)) continue;
    const sha = fileBlobSha1(abs);
    if (sha && hashes.get(file)?.has(sha)) {
      rmSync(abs, { force: true });
      removed.push(file);
    } else {
      kept.push(file);
    }
  }
  for (const dir of [...TEMPLATE_DIRS, ...TEMPLATE_COPIES]) {
    const files = new Set();
    walkFiles(dst, dir, files);
    for (const rel of [...files].sort()) {
      const abs = join(dst, rel);
      const sha = fileBlobSha1(abs);
      if (sha && hashes.get(rel)?.has(sha)) {
        rmSync(abs, { force: true });
        removed.push(rel);
      } else if (!TEMPLATE_COPIES.includes(dir)) {
        kept.push(rel);
      }
    }
    pruneEmpty(dst, dir);
  }
  const shadowed = kept.filter((rel) => rel.startsWith('theme/') || rel.startsWith('brand/'));
  const plan = planMove(dst);
  const { moved: moves } = applyMove(dst, plan);
  const unplaced = plan.unplaced.map((u) => u.path);

  for (const folder of FOLDERS) mkdirSync(join(dst, folder), { recursive: true });
  const html = readOwn(join(dst, 'index.html')) ?? '';
  const finalTitle = title?.trim() || titleFromDeck(html, basename(dst));
  writeOwn(join(dst, 'project.json'), `${JSON.stringify({ kind, themeVersion, title: finalTitle }, null, 2)}\n`);
  ensureIgnore(dst);

  let commitSha = null;
  let refused;
  if (fromGit) {
    const git = gitOf(dst, gitEnv);
    git('add', '-A');
    refused = await unsafeEntries(dst, git('write-tree'));
    if (commit && !refused.length && git('status', '--porcelain')) {
      git('commit', '--quiet', '-m', `Migrate talk to content-only project pinned to theme ${themeVersion}`);
      commitSha = git('rev-parse', 'HEAD');
    } else {
      git('reset', '--quiet');
    }
  } else {
    refused = await unsafeEntriesWithoutGit(dst, gitEnv);
  }
  return { destDir: dst, title: finalTitle, themeVersion, removed, kept, shadowed, moves, unplaced, refused, commitSha };
}

function parseFlags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq >= 0) out[arg.slice(2, eq)] = arg.slice(eq + 1);
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[arg.slice(2)] = argv[++i];
    else out[arg.slice(2)] = true;
  }
  return out;
}

function invokedDirectly() {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  const flags = parseFlags(process.argv.slice(2));
  if (!flags.source || !flags.dest) {
    console.error('Usage: migrate-talks.mjs --source <dir> --dest <new dir> [--theme-version 0.9.0-beta.6] [--title "Title"] [--commit]');
    process.exit(1);
  }
  try {
    const result = await migrateTalkFolder({
      sourceDir: String(flags.source),
      destDir: String(flags.dest),
      themeVersion: String(flags['theme-version'] || '0.9.0-beta.6'),
      title: typeof flags.title === 'string' ? flags.title : undefined,
      commit: flags.commit === true,
    });
    for (const rel of result.kept) console.error(`kept custom file ${rel}`);
    const named = FOLDERS.map((folder) => `${folder}/`);
    const folders = `${named.slice(0, -1).join(', ')}, or ${named.at(-1)}`;
    for (const rel of result.shadowed) {
      console.error(`warning: ${rel} is outside the layout, so it is not served. Move it into ${folders}, and fix its path in index.html.`);
    }
    if (result.refused.length) {
      console.error(`error: nothing was committed, since a branch that contains ${result.refused.join(', ')} cannot be pulled into the web app. Replace each link with the file it points to, and each submodule with its files, then commit.`);
      process.exitCode = 1;
    }
    console.log(JSON.stringify(result, null, 2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  }
}
