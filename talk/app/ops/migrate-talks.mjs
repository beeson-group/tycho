#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LEGACY_TEMPLATE_PATHS = [
  'theme',
  'brand',
  'scripts',
  'src',
  'test',
  'styles',
  'node_modules',
  '.github',
  '.agents',
  '.claude',
  'Edit.command',
  'Edit.cmd',
  'Edit.sh',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'build.mjs',
  'AGENTS.md',
  'REFERENCE.md',
  'GLOSSARY.md',
];

const IGNORE_ENTRIES = ['.session/', '.slides-sync/', '.DS_Store'];

function ensureIgnore(dir) {
  const file = join(dir, '.gitignore');
  const existing = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const lines = existing.split(/\r?\n/).map((l) => l.trim());
  const missing = IGNORE_ENTRIES.filter((entry) => !lines.includes(entry));
  if (!missing.length) return;
  const prefix = existing && !existing.endsWith('\n') ? `${existing}\n` : existing;
  writeFileSync(file, `${prefix}${missing.join('\n')}\n`, 'utf8');
}

function titleFromDeck(html, fallback) {
  const m = /<title>([\s\S]*?)<\/title>/i.exec(html);
  return m?.[1]?.trim() || fallback;
}

export function migrateTalkFolder({ sourceDir, destDir, themeVersion = '0.9.0-beta.2', title, kind = 'talk', commit = false, authorName = 'Slides Migration', authorEmail = 'slides-migration@users.noreply.github.com' }) {
  const src = resolve(sourceDir);
  const dst = resolve(destDir);
  if (!existsSync(join(src, 'index.html'))) throw new Error(`index.html not found in ${src}`);
  if (src !== dst) {
    mkdirSync(dst, { recursive: true });
    cpSync(src, dst, { recursive: true });
  }
  const removed = [];
  for (const rel of LEGACY_TEMPLATE_PATHS) {
    const abs = join(dst, rel);
    if (!existsSync(abs)) continue;
    rmSync(abs, { recursive: true, force: true });
    removed.push(rel);
  }
  mkdirSync(join(dst, 'media'), { recursive: true });
  mkdirSync(join(dst, 'figures'), { recursive: true });
  const html = readFileSync(join(dst, 'index.html'), 'utf8');
  const finalTitle = title?.trim() || titleFromDeck(html, basename(dst));
  writeFileSync(join(dst, 'project.json'), `${JSON.stringify({ kind, themeVersion, title: finalTitle }, null, 2)}\n`, 'utf8');
  ensureIgnore(dst);

  let commitSha = null;
  if (commit && existsSync(join(dst, '.git'))) {
    const env = {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: authorName,
      GIT_AUTHOR_EMAIL: authorEmail,
      GIT_COMMITTER_NAME: authorName,
      GIT_COMMITTER_EMAIL: authorEmail,
    };
    execFileSync('git', ['-C', dst, 'add', '-A'], { env, stdio: 'pipe' });
    const dirty = execFileSync('git', ['-C', dst, 'status', '--porcelain'], { env, encoding: 'utf8' }).trim();
    if (dirty) {
      execFileSync('git', ['-C', dst, 'commit', '-m', `Migrate talk to content-only project pinned to theme ${themeVersion}`], { env, stdio: 'pipe' });
      commitSha = execFileSync('git', ['-C', dst, 'rev-parse', 'HEAD'], { env, encoding: 'utf8' }).trim();
    }
  }
  return { destDir: dst, title: finalTitle, themeVersion, removed, commitSha };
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

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const flags = parseFlags(process.argv.slice(2));
  if (!flags.source || !flags.dest) {
    console.error('Usage: migrate-talks.mjs --source <dir> --dest <dir> [--theme-version 0.9.0-beta.2] [--title "Title"] [--commit]');
    process.exit(1);
  }
  const result = migrateTalkFolder({
    sourceDir: String(flags.source),
    destDir: String(flags.dest),
    themeVersion: String(flags['theme-version'] || '0.9.0-beta.2'),
    title: typeof flags.title === 'string' ? flags.title : undefined,
    commit: flags.commit === true,
  });
  console.log(JSON.stringify(result, null, 2));
}
