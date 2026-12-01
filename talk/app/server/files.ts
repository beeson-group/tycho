import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, extname, join, relative, sep } from 'node:path';
import { hiddenSegment, servedSegment } from '../../src/edit/http.ts';
import type { ProjectKind, ProjectSession } from '../../src/edit/project.ts';
import { diff } from '../../src/session/patch.ts';
import { writeProjectMeta } from './themes.ts';

export type ProjectFileEntry = {
  path: string;
  size: number;
  mtimeMs: number;
  kind: 'deck' | 'tex' | 'bib' | 'figure' | 'media' | 'other';
};

const EDITABLE_ROOT = new Set(['index.html', 'preamble.tex', 'references.bib']);
const EDITABLE_DIRS = new Set(['figures', 'media']);
const TEXT_EXTS = new Set(['.html', '.tex', '.bib', '.csv', '.txt', '.json', '.svg', '.sty', '.cls', '.md']);

function escapeHtml(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function blankDeckHtml(title: string): string {
  const safe = escapeHtml(title.trim() || 'Untitled Talk');
  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${safe}</title>
  <link rel="stylesheet" href="theme/vendor/reveal/reveal.css">
  <link rel="stylesheet" href="theme/beeson.css">
  <script src="theme/mathjax-config.js"></script>
  <script src="tex.js"></script>
  <script defer src="theme/vendor/mathjax/tex-svg.js"></script>
</head>
<body>
  <div class="reveal">
    <div class="slides">
      <section class="title">
        <div class="backdrop" data-backdrop="tubes"></div>
        <div class="title-text">
          <h1>${safe}</h1>
          <p class="sub">Beeson Group</p>
        </div>
      </section>
      <section>
        <h2>First slide</h2>
        <p>Start editing here.</p>
      </section>
    </div>
  </div>
  <script src="theme/vendor/reveal/reveal.js"></script>
  <script src="theme/beeson.js"></script>
</body>
</html>
`;
}

export function initProjectFolder(
  targetDir: string,
  options: { title: string; kind: ProjectKind; themeVersion: string; template?: 'blank' | 'demo'; repoRoot: string },
): void {
  mkdirSync(join(targetDir, 'media'), { recursive: true });
  mkdirSync(join(targetDir, 'figures'), { recursive: true });
  if (options.template === 'demo' && existsSync(join(options.repoRoot, 'index.html'))) {
    const raw = readFileSync(join(options.repoRoot, 'index.html'), 'utf8');
    const titled = raw.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(options.title.trim() || 'Untitled Talk')}</title>`);
    writeFileSync(join(targetDir, 'index.html'), titled, 'utf8');
    for (const file of ['preamble.tex', 'references.bib', 'tex.js']) {
      const src = join(options.repoRoot, file);
      if (existsSync(src)) cpSync(src, join(targetDir, file));
    }
    for (const dir of ['figures', 'demo']) {
      const src = join(options.repoRoot, dir);
      if (existsSync(src)) cpSync(src, join(targetDir, dir), { recursive: true });
    }
  } else {
    writeFileSync(join(targetDir, 'index.html'), blankDeckHtml(options.title), 'utf8');
    writeFileSync(join(targetDir, 'preamble.tex'), '', 'utf8');
    writeFileSync(join(targetDir, 'references.bib'), '', 'utf8');
    writeFileSync(join(targetDir, 'tex.js'), 'window.beesonTex = { macros: {}, references: {} };\n', 'utf8');
  }
  writeProjectMeta(targetDir, { kind: options.kind, themeVersion: options.themeVersion, title: options.title });
}

export function duplicateProjectFolder(
  sourceDir: string,
  targetDir: string,
  options: { title: string; kind: ProjectKind; themeVersion: string },
): void {
  mkdirSync(targetDir, { recursive: true });
  for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
    if (hiddenSegment(entry.name) || entry.name === 'project.json' || entry.name === 'check' || entry.name === 'slides.pdf' || entry.name === 'slides.pptx') continue;
    cpSync(join(sourceDir, entry.name), join(targetDir, entry.name), { recursive: true });
  }
  if (!existsSync(join(targetDir, 'media'))) mkdirSync(join(targetDir, 'media'), { recursive: true });
  if (!existsSync(join(targetDir, 'figures'))) mkdirSync(join(targetDir, 'figures'), { recursive: true });
  writeProjectMeta(targetDir, { kind: options.kind, themeVersion: options.themeVersion, title: options.title });
}

function validateRelativePath(relPath: string): string[] | null {
  const clean = relPath.replace(/^\/+/, '');
  if (!clean) return null;
  const parts = clean.split('/');
  if (!parts.every(servedSegment)) return null;
  if (parts.length === 1) return EDITABLE_ROOT.has(parts[0]) ? parts : null;
  if (EDITABLE_DIRS.has(parts[0])) return parts;
  return null;
}

function kindOf(relPath: string): ProjectFileEntry['kind'] {
  if (relPath === 'index.html') return 'deck';
  if (relPath === 'preamble.tex') return 'tex';
  if (relPath === 'references.bib') return 'bib';
  if (relPath.startsWith('figures/')) return 'figure';
  if (relPath.startsWith('media/')) return 'media';
  return 'other';
}

export async function listProjectFiles(root: string): Promise<ProjectFileEntry[]> {
  const realRoot = await realpath(root);
  const out: ProjectFileEntry[] = [];
  const walk = async (rel: string[]) => {
    const dir = rel.length ? join(realRoot, ...rel) : realRoot;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!servedSegment(entry.name)) continue;
      if (rel.length === 0 && !EDITABLE_ROOT.has(entry.name) && !EDITABLE_DIRS.has(entry.name)) continue;
      const next = [...rel, entry.name];
      const full = join(realRoot, ...next);
      const real = await realpath(full).catch(() => null);
      if (!real || !real.startsWith(realRoot + sep) || relative(realRoot, real).split(sep).some(hiddenSegment)) continue;
      const info = await stat(real).catch(() => null);
      if (!info) continue;
      if (info.isDirectory()) await walk(next);
      else if (info.isFile()) {
        const path = next.join('/');
        out.push({ path, size: info.size, mtimeMs: info.mtimeMs, kind: kindOf(path) });
      }
    }
  };
  await walk([]);
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

export async function projectSizeBytes(root: string): Promise<number> {
  let total = 0;
  const walk = async (dir: string) => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const full = join(dir, entry.name);
      const info = await stat(full).catch(() => null);
      if (!info) continue;
      if (info.isDirectory()) await walk(full);
      else if (info.isFile()) total += info.size;
    }
  };
  await walk(root);
  return total;
}

export async function readProjectFile(root: string, relPath: string): Promise<{ bytes: Buffer; isText: boolean } | null> {
  const parts = validateRelativePath(relPath);
  if (!parts) return null;
  const realRoot = await realpath(root);
  const full = join(realRoot, ...parts);
  const real = await realpath(full).catch(() => null);
  if (!real || !real.startsWith(realRoot + sep)) return null;
  const info = await stat(real).catch(() => null);
  if (!info || !info.isFile()) return null;
  const bytes = await readFile(real);
  return { bytes, isText: TEXT_EXTS.has(extname(relPath).toLowerCase()) };
}

export async function writeProjectFile(
  root: string,
  relPath: string,
  bytes: Buffer,
  maxBytes: number,
  session?: ProjectSession,
  personId?: string,
): Promise<{ ok: true; path: string; size: number } | { ok: false; status: number; error: string }> {
  const parts = validateRelativePath(relPath);
  if (!parts) return { ok: false, status: 400, error: 'file path is outside the editable project tree' };
  if (bytes.length > maxBytes) return { ok: false, status: 413, error: `file exceeds limit of ${Math.round(maxBytes / (1024 * 1024))} MB` };
  const normalized = parts.join('/');
  if (normalized === 'index.html' && session) {
    const next = bytes.toString('utf8');
    const before = session.authority.text;
    if (next !== before) {
      const patches = diff(before, next);
      session.authority.submit({ client: 'file-tree', seq: Date.now(), base: session.authority.version, patches }, personId ?? 'file');
    }
    return { ok: true, path: normalized, size: bytes.length };
  }
  const realRoot = await realpath(root);
  const target = join(realRoot, ...parts);
  await mkdir(dirname(target), { recursive: true });
  const parentReal = await realpath(dirname(target));
  if (parentReal !== realRoot && !parentReal.startsWith(realRoot + sep)) {
    return { ok: false, status: 403, error: 'path escapes project folder' };
  }
  await writeFile(target, bytes);
  if (session) {
    if (normalized === 'preamble.tex' || normalized === 'references.bib') session.tex.sourceWritten();
    if (normalized.startsWith('figures/')) session.figures.changed();
  }
  return { ok: true, path: normalized, size: bytes.length };
}

export async function renameProjectFile(
  root: string,
  fromPath: string,
  toPath: string,
  session?: ProjectSession,
): Promise<{ ok: true; from: string; to: string } | { ok: false; status: number; error: string }> {
  const fromParts = validateRelativePath(fromPath);
  const toParts = validateRelativePath(toPath);
  if (!fromParts || !toParts) return { ok: false, status: 400, error: 'invalid file path' };
  if (fromParts.length === 1 || toParts.length === 1) return { ok: false, status: 400, error: 'root deck files cannot be renamed' };
  const realRoot = await realpath(root);
  const fromFull = await realpath(join(realRoot, ...fromParts)).catch(() => null);
  if (!fromFull || !fromFull.startsWith(realRoot + sep)) return { ok: false, status: 404, error: 'source file not found' };
  const toFull = join(realRoot, ...toParts);
  await mkdir(dirname(toFull), { recursive: true });
  const toParent = await realpath(dirname(toFull));
  if (!toParent.startsWith(realRoot + sep)) return { ok: false, status: 403, error: 'destination escapes project folder' };
  if (existsSync(toFull)) return { ok: false, status: 409, error: 'destination file already exists' };
  await rename(fromFull, toFull);
  if (session && (fromParts[0] === 'figures' || toParts[0] === 'figures')) session.figures.changed();
  return { ok: true, from: fromParts.join('/'), to: toParts.join('/') };
}

export async function deleteProjectFile(
  root: string,
  relPath: string,
  session?: ProjectSession,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const parts = validateRelativePath(relPath);
  if (!parts) return { ok: false, status: 400, error: 'invalid file path' };
  if (parts.length === 1) return { ok: false, status: 400, error: 'root deck files cannot be deleted' };
  const realRoot = await realpath(root);
  const full = await realpath(join(realRoot, ...parts)).catch(() => null);
  if (!full || !full.startsWith(realRoot + sep)) return { ok: false, status: 404, error: 'file not found' };
  const info = await stat(full).catch(() => null);
  if (!info || !info.isFile()) return { ok: false, status: 404, error: 'file not found' };
  await unlink(full);
  if (session && parts[0] === 'figures') session.figures.changed();
  return { ok: true };
}

export function deleteProjectFolder(dir: string): void {
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}

export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

export function moveProjectFileSync(from: string, to: string): void {
  renameSync(from, to);
}

export async function removeDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

export function statProjectFileSync(path: string) {
  return statSync(path);
}
