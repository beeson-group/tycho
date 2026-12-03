import { createHash } from 'node:crypto';
import { closeSync, constants, cpSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import { dirname, extname, join, sep } from 'node:path';
import { servedSegment } from '../../src/edit/http.ts';
import type { ProjectKind, ProjectSession } from '../../src/edit/project.ts';
import { diff } from '../../src/session/patch.ts';
import { writeProjectMeta } from './themes.ts';

export type ProjectFileEntry = {
  path: string;
  size: number;
  mtimeMs: number;
  kind: 'deck' | 'tex' | 'bib' | 'figure' | 'media' | 'other';
};

type Failure = { ok: false; status: number; error: string };

const EDITABLE_ROOT = new Set(['index.html', 'preamble.tex', 'references.bib']);
const EDITABLE_DIRS = new Set(['figures', 'media']);
const TEXT_EXTS = new Set(['.html', '.tex', '.bib', '.csv', '.txt', '.json', '.svg', '.sty', '.cls', '.md']);
const RESERVED = new Set(['.session', '.git', '.slides-sync']);
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const FILE_CLIENT = 'file-tree';
let nextFileSeq = 1;

export class ProjectPathError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const failure = (e: unknown): Failure => {
  if (e instanceof ProjectPathError) return { ok: false, status: e.status, error: e.message };
  throw e;
};

const PROJECT_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function projectFolder(projectsRoot: string, projectId: string): string {
  if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId)) throw new ProjectPathError(404, 'project not found');
  if (!existsSync(projectsRoot)) mkdirSync(projectsRoot, { recursive: true });
  const dir = join(realpathSync.native(projectsRoot), projectId);
  let info;
  try {
    info = lstatSync(dir);
  } catch {
    return dir;
  }
  if (info.isSymbolicLink() || !info.isDirectory()) throw new ProjectPathError(403, 'the project folder is not a folder of the projects root');
  return dir;
}

export function normalizeRelPath(relPath: string): string | null {
  if (typeof relPath !== 'string' || relPath.includes('\0')) return null;
  const parts = relPath.replace(/\\/g, '/').split('/').filter((p) => p !== '' && p !== '.');
  if (!parts.length || parts.includes('..')) return null;
  return parts.join('/');
}

export function assertSafeProjectPath(
  root: string,
  relPath: string,
  options: { allowCreate?: boolean; allowHidden?: boolean; allowMeta?: boolean } = {},
): { full: string; rel: string; parts: string[]; exists: boolean } {
  const rel = normalizeRelPath(relPath);
  if (!rel) throw new ProjectPathError(400, 'invalid file path');
  const parts = rel.split('/');
  for (const part of parts) {
    if (RESERVED.has(part.toLowerCase())) throw new ProjectPathError(403, `${part} is reserved for the server`);
    if (!options.allowHidden && !servedSegment(part)) throw new ProjectPathError(400, 'invalid file path');
  }
  if (!options.allowMeta && parts.length === 1 && parts[0].toLowerCase() === 'project.json') throw new ProjectPathError(403, 'project.json is written by the server only');
  const realRoot = realpathSync.native(root);
  let current = realRoot;
  let exists = true;
  for (let i = 0; i < parts.length; i++) {
    const next = join(current, parts[i]);
    let info;
    try {
      info = lstatSync(next);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new ProjectPathError(400, 'invalid file path');
      if (!options.allowCreate) throw new ProjectPathError(404, 'file not found');
      exists = false;
      break;
    }
    if (info.isSymbolicLink()) throw new ProjectPathError(403, 'links are not followed in a project folder');
    if (i < parts.length - 1 && !info.isDirectory()) throw new ProjectPathError(400, 'a folder of the path is a file');
    current = next;
  }
  const real = realpathSync.native(current);
  if (real !== realRoot && !real.startsWith(realRoot + sep)) throw new ProjectPathError(403, 'path escapes the project folder');
  return { full: join(realRoot, ...parts), rel, parts, exists };
}

async function writeNoFollow(full: string, bytes: Buffer | string): Promise<void> {
  const handle = await open(full, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | NOFOLLOW, 0o644);
  try {
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
}

export function writeSafeProjectFileSync(root: string, relPath: string, text: string, options: { allowMeta?: boolean } = {}): void {
  const { full } = assertSafeProjectPath(root, relPath, { allowCreate: true, ...options });
  const fd = openSync(full, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | NOFOLLOW, 0o644);
  try {
    writeFileSync(fd, text, 'utf8');
  } finally {
    closeSync(fd);
  }
}

function escapeHtml(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function blankDeckHtml(title: string): string {
  const safe = escapeHtml(title.trim() || 'Your Title');
  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safe}</title>
<link rel="icon" href="brand/favicon-32x32.png" sizes="32x32" type="image/png">
<link rel="icon" href="brand/favicon-192x192.png" sizes="192x192" type="image/png">
<link rel="apple-touch-icon" href="brand/apple-touch-icon-180x180.png">
<link rel="stylesheet" href="theme/vendor/reveal/reset.css">
<link rel="stylesheet" href="theme/vendor/reveal/reveal.css">
<link rel="stylesheet" href="theme/vendor/fonts/stix-two-text.css">
<link rel="stylesheet" href="theme/beeson.css">
<script>
try {
  const t = new URLSearchParams(location.search).get('theme') || localStorage.getItem('beeson-theme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
} catch (e) {}
</script>
<script src="tex.js"></script>
<script src="theme/mathjax-config.js"></script>
<script src="theme/vendor/mathjax/tex-svg.js"></script>
</head>
<body>
<div class="reveal">
<div class="slides">
<section class="title">
  <div class="backdrop" data-trajectories="brand/transfer.js" data-duration="20" data-cx="-0.84" data-cy="0" data-half="1.128"></div>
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
<script src="theme/vendor/reveal/notes.js"></script>
<script src="theme/vendor/reveal/highlight.js"></script>
<script src="theme/vendor/tycho/tycho.js"></script>
<script src="theme/vendor/three/three.js"></script>
<script src="theme/beeson.js"></script>
<script>Beeson.start({});</script>
</body>
</html>
`;
}

export function initProjectFolder(
  targetDir: string,
  options: { title: string; kind: ProjectKind; themeVersion: string; template?: 'blank' | 'demo'; repoRoot: string },
): void {
  mkdirSync(targetDir);
  mkdirSync(join(targetDir, 'media'), { recursive: true });
  mkdirSync(join(targetDir, 'figures'), { recursive: true });
  if (options.template === 'demo' && existsSync(join(options.repoRoot, 'index.html'))) {
    const raw = readFileSync(join(options.repoRoot, 'index.html'), 'utf8');
    const titled = raw.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(options.title.trim() || 'Your Title')}</title>`);
    writeFileSync(join(targetDir, 'index.html'), titled, 'utf8');
    for (const file of ['preamble.tex', 'references.bib', 'tex.js']) {
      const src = join(options.repoRoot, file);
      if (existsSync(src)) cpSync(src, join(targetDir, file));
    }
    for (const dir of ['figures', 'demo']) {
      const src = join(options.repoRoot, dir);
      if (existsSync(src)) cpSync(src, join(targetDir, dir), { recursive: true, filter: (from) => !lstatSync(from).isSymbolicLink() });
    }
  } else {
    writeFileSync(join(targetDir, 'index.html'), blankDeckHtml(options.title), 'utf8');
    writeFileSync(join(targetDir, 'preamble.tex'), '', 'utf8');
    writeFileSync(join(targetDir, 'references.bib'), '', 'utf8');
    writeFileSync(join(targetDir, 'tex.js'), 'window.beesonTex = { macros: {}, references: {} };\n', 'utf8');
  }
  writeProjectMeta(targetDir, { kind: options.kind, themeVersion: options.themeVersion, title: options.title });
  mkdirSync(join(targetDir, '.session'), { recursive: true });
  writeFileSync(createdTreeFile(targetDir), `${JSON.stringify(treeDigests(targetDir))}\n`, 'utf8');
}

const OUTSIDE_TREE = new Set(['.git', '.session', '.slides-sync', '.gitignore', '.DS_Store']);
const createdTreeFile = (root: string): string => join(root, '.session', 'created.json');

function treeDigests(root: string, rel = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
    if (OUTSIDE_TREE.has(entry.name)) continue;
    const path = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(out, treeDigests(root, path));
    else out[path] = entry.isFile() ? createHash('sha256').update(readFileSync(join(root, path))).digest('hex') : 'not a file';
  }
  return out;
}

export function untouchedCreatedFiles(root: string): string[] | null {
  let created: Record<string, string>;
  try {
    created = JSON.parse(readFileSync(createdTreeFile(root), 'utf8'));
  } catch {
    return null;
  }
  const now = treeDigests(root);
  const paths = Object.keys(created);
  if (paths.length !== Object.keys(now).length || paths.some((p) => now[p] !== created[p])) return null;
  return paths;
}

export function forgetCreatedTree(root: string): void {
  rmSync(createdTreeFile(root), { force: true });
}

const SKIPPED_IN_COPY = new Set(['project.json', 'check', 'slides.pdf', 'slides.pptx']);

export function duplicateProjectFolder(
  sourceDir: string,
  targetDir: string,
  options: { title: string; kind: ProjectKind; themeVersion: string; deck?: Buffer },
): void {
  const deck = options.deck ?? readSourceDeck(sourceDir);
  mkdirSync(targetDir);
  for (const name of readdirSync(sourceDir)) {
    if (!servedSegment(name) || SKIPPED_IN_COPY.has(name)) continue;
    const from = join(sourceDir, name);
    if (lstatSync(from).isSymbolicLink()) continue;
    cpSync(from, join(targetDir, name), { recursive: true, filter: (path) => !lstatSync(path).isSymbolicLink() });
  }
  writeFileSync(join(targetDir, 'index.html'), deck);
  mkdirSync(join(targetDir, 'media'), { recursive: true });
  mkdirSync(join(targetDir, 'figures'), { recursive: true });
  writeProjectMeta(targetDir, { kind: options.kind, themeVersion: options.themeVersion, title: options.title });
}

function readSourceDeck(sourceDir: string): Buffer {
  const fd = openSync(join(sourceDir, 'index.html'), constants.O_RDONLY | NOFOLLOW);
  try {
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

function editablePath(relPath: string): string | null {
  const rel = normalizeRelPath(relPath);
  if (!rel) return null;
  const parts = rel.split('/');
  if (!parts.every(servedSegment)) return null;
  if (parts.length === 1) return EDITABLE_ROOT.has(parts[0]) ? rel : null;
  return EDITABLE_DIRS.has(parts[0]) ? rel : null;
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
  const realRoot = realpathSync.native(root);
  const out: ProjectFileEntry[] = [];
  const walk = async (rel: string[]) => {
    const entries = await readdir(join(realRoot, ...rel), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!servedSegment(entry.name) || entry.isSymbolicLink()) continue;
      if (rel.length === 0 && !EDITABLE_ROOT.has(entry.name) && !EDITABLE_DIRS.has(entry.name)) continue;
      const next = [...rel, entry.name];
      const info = await lstat(join(realRoot, ...next)).catch(() => null);
      if (!info || info.isSymbolicLink()) continue;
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
      if (entry.name === '.git' || entry.name === 'node_modules' || entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      const info = await lstat(full).catch(() => null);
      if (!info) continue;
      if (info.isDirectory()) await walk(full);
      else if (info.isFile()) total += info.size;
    }
  };
  await walk(root);
  return total;
}

export async function statProjectFile(root: string, relPath: string): Promise<{ full: string; rel: string; size: number; isText: boolean } | null> {
  const rel = editablePath(relPath);
  if (!rel) return null;
  try {
    const { full } = assertSafeProjectPath(root, rel);
    const info = lstatSync(full);
    if (!info.isFile()) return null;
    return { full, rel, size: info.size, isText: TEXT_EXTS.has(extname(rel).toLowerCase()) };
  } catch (e) {
    if (e instanceof ProjectPathError) return null;
    throw e;
  }
}

export async function readProjectFile(root: string, relPath: string, maxBytes = Infinity): Promise<{ bytes: Buffer; isText: boolean } | null> {
  const found = await statProjectFile(root, relPath);
  if (!found) return null;
  if (found.size > maxBytes) throw new ProjectPathError(413, 'the file is too large to be read here, download it with raw=1');
  const handle = await open(found.full, constants.O_RDONLY | NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile()) return null;
    if (info.size > maxBytes) throw new ProjectPathError(413, 'the file is too large to be read here, download it with raw=1');
    return { bytes: await handle.readFile(), isText: found.isText };
  } finally {
    await handle.close();
  }
}

export const readOnlyNoFollow = constants.O_RDONLY | NOFOLLOW;

async function creatable(root: string, rel: string): Promise<string> {
  const first = assertSafeProjectPath(root, rel, { allowCreate: true });
  await mkdir(dirname(first.full), { recursive: true });
  const checked = assertSafeProjectPath(root, rel, { allowCreate: true });
  if (checked.exists && !lstatSync(checked.full).isFile()) throw new ProjectPathError(409, 'a folder has this name');
  return checked.full;
}

export async function writeProjectFile(
  root: string,
  relPath: string,
  bytes: Buffer,
  maxBytes: number,
  session?: ProjectSession,
  personId?: string,
): Promise<{ ok: true; path: string; size: number } | Failure> {
  const rel = editablePath(relPath);
  if (!rel) return { ok: false, status: 400, error: 'file path is outside the editable project tree' };
  if (bytes.length > maxBytes) return { ok: false, status: 413, error: `file exceeds limit of ${Math.round(maxBytes / (1024 * 1024))} MB` };
  if (rel === 'index.html' && session) {
    const next = bytes.toString('utf8').replace(/^\ufeff/, '');
    const before = session.authority.text;
    if (next !== before) {
      const { answer } = session.authority.submit({ client: FILE_CLIENT, seq: nextFileSeq++, base: session.authority.version, patches: diff(before, next) }, personId ?? 'file');
      if (!answer.ok) return { ok: false, status: 409, error: `the deck was not saved: ${answer.reason}` };
    }
    return { ok: true, path: rel, size: bytes.length };
  }
  try {
    await writeNoFollow(await creatable(root, rel), bytes);
  } catch (e) {
    return failure(e);
  }
  if (session) {
    if (rel === 'preamble.tex' || rel === 'references.bib') session.tex.sourceWritten();
    if (rel.startsWith('figures/')) session.figures.changed();
  }
  return { ok: true, path: rel, size: bytes.length };
}

export async function renameProjectFile(
  root: string,
  fromPath: string,
  toPath: string,
  session?: ProjectSession,
): Promise<{ ok: true; from: string; to: string } | Failure> {
  const from = editablePath(fromPath);
  const to = editablePath(toPath);
  if (!from || !to) return { ok: false, status: 400, error: 'invalid file path' };
  if (!from.includes('/') || !to.includes('/')) return { ok: false, status: 400, error: 'root deck files cannot be renamed' };
  try {
    const source = assertSafeProjectPath(root, from);
    if (!lstatSync(source.full).isFile()) return { ok: false, status: 404, error: 'source file not found' };
    const target = assertSafeProjectPath(root, to, { allowCreate: true });
    if (target.exists) return { ok: false, status: 409, error: 'destination file already exists' };
    const full = await creatable(root, to);
    if (existsSync(full)) return { ok: false, status: 409, error: 'destination file already exists' };
    await rename(source.full, full);
  } catch (e) {
    return failure(e);
  }
  if (session && (from.startsWith('figures/') || to.startsWith('figures/'))) session.figures.changed();
  return { ok: true, from, to };
}

export async function deleteProjectFile(root: string, relPath: string, session?: ProjectSession): Promise<{ ok: true } | Failure> {
  const rel = editablePath(relPath);
  if (!rel) return { ok: false, status: 400, error: 'invalid file path' };
  if (!rel.includes('/')) return { ok: false, status: 400, error: 'root deck files cannot be deleted' };
  try {
    const { full } = assertSafeProjectPath(root, rel);
    if (!lstatSync(full).isFile()) return { ok: false, status: 404, error: 'file not found' };
    await unlink(full);
  } catch (e) {
    return failure(e);
  }
  if (session && rel.startsWith('figures/')) session.figures.changed();
  return { ok: true };
}

export function deleteProjectFolder(dir: string): void {
  let info;
  try {
    info = lstatSync(dir);
  } catch {
    return;
  }
  if (info.isSymbolicLink() || !info.isDirectory()) throw new ProjectPathError(403, 'the project folder is not a folder of the projects root');
  rmSync(dir, { recursive: true, force: true });
}
