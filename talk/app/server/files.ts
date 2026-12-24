import { createHash } from 'node:crypto';
import { closeSync, constants, cpSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm, unlink } from 'node:fs/promises';
import { dirname, extname, join, sep } from 'node:path';
import { deckFigures, parseFigure } from '../../scripts/figures.mjs';
import { NO_FOLLOW } from '../../src/edit/disk.ts';
import { sameName, segmentsOf, servedSegment } from '../../src/edit/http.ts';
import { decodeAttr, LOGO_ATTRS, tokenize } from '../../src/editor/tokens.ts';
import { folderRefusal, FOLDERS, inLayout, outsideLayout, ROLE_FOLDERS } from '../../src/layout.mjs';
import type { NewLogos } from './logos.ts';
import type { ProjectKind, ProjectSession } from '../../src/edit/project.ts';
import { diff } from '../../src/session/patch.ts';
import { writeProjectMeta } from './themes.ts';

export type ProjectFileEntry = {
  path: string;
  size: number;
  mtimeMs: number;
  kind: 'deck' | 'tex' | 'bib' | (typeof FOLDERS)[number] | 'other';
};

type Failure = { ok: false; status: number; error: string };

const TEXT_EXTS = new Set(['.html', '.tex', '.bib', '.csv', '.tsv', '.txt', '.json', '.svg', '.sty', '.cls', '.md', '.py', '.js', '.mjs', '.ts']);
const RESERVED = new Set(['.session', '.git', '.slides-sync'].map(sameName));
const META = sameName('project.json');
const SHORT_NAME = /~\d/;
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
    if (RESERVED.has(sameName(part))) throw new ProjectPathError(403, `${part} is reserved for the server`);
    if (SHORT_NAME.test(part) || (!options.allowHidden && !servedSegment(part))) throw new ProjectPathError(400, 'invalid file path');
  }
  if (!options.allowMeta && parts.length === 1 && sameName(parts[0]) === META) throw new ProjectPathError(403, 'project.json is written by the server only');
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
  const handle = await open(full, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | NO_FOLLOW, 0o644);
  try {
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
}

export function writeSafeProjectFileSync(root: string, relPath: string, text: string, options: { allowMeta?: boolean } = {}): void {
  const { full } = assertSafeProjectPath(root, relPath, { allowCreate: true, ...options });
  const fd = openSync(full, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | NO_FOLLOW, 0o644);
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
<script src="theme/beeson.js"></script>
<script>Beeson.start({});</script>
</body>
</html>
`;
}

const NEW_LOGOS = { lockup: 'title-logo', logo: 'slide-logo' } as const;

function placeLogos(targetDir: string, logos: NewLogos): void {
  const names = ['lockup', 'logo'] as const;
  const none = names.filter((name) => logos[name] === 'none').map((name) => `no-${name}`);
  const attrs = none.length ? [`class="${none.join(' ')}"`] : [];
  for (const name of names) {
    const own = logos[name];
    if (typeof own === 'string') continue;
    const file = `${ROLE_FOLDERS.logo}/${NEW_LOGOS[name]}.${own.ext}`;
    mkdirSync(join(targetDir, ROLE_FOLDERS.logo), { recursive: true });
    writeFileSync(join(targetDir, file), own.bytes);
    attrs.push(`data-${name}="${file}"`);
  }
  if (!attrs.length) return;
  const deck = join(targetDir, 'index.html');
  writeFileSync(deck, readFileSync(deck, 'utf8').replace('<body>', `<body ${attrs.join(' ')}>`), 'utf8');
}

export function initProjectFolder(
  targetDir: string,
  options: { title: string; kind: ProjectKind; themeVersion: string; template?: 'blank' | 'demo'; repoRoot: string; logos?: NewLogos },
): void {
  mkdirSync(targetDir);
  makeFolders(targetDir);
  if (options.template === 'demo' && existsSync(join(options.repoRoot, 'index.html'))) {
    const raw = readFileSync(join(options.repoRoot, 'index.html'), 'utf8');
    const titled = raw.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(options.title.trim() || 'Your Title')}</title>`);
    writeFileSync(join(targetDir, 'index.html'), titled, 'utf8');
    for (const file of ['preamble.tex', 'references.bib', 'tex.js', ...deckFiles(options.repoRoot, raw)]) {
      const src = join(options.repoRoot, file);
      if (!lstatSync(src, { throwIfNoEntry: false })?.isFile()) continue;
      mkdirSync(dirname(join(targetDir, file)), { recursive: true });
      cpSync(src, join(targetDir, file));
    }
  } else {
    writeFileSync(join(targetDir, 'index.html'), blankDeckHtml(options.title), 'utf8');
    writeFileSync(join(targetDir, 'preamble.tex'), '', 'utf8');
    writeFileSync(join(targetDir, 'references.bib'), '', 'utf8');
    writeFileSync(join(targetDir, 'tex.js'), 'window.beesonTex = { macros: {}, references: {} };\n', 'utf8');
  }
  if (options.logos) placeLogos(targetDir, options.logos);
  writeProjectMeta(targetDir, { kind: options.kind, themeVersion: options.themeVersion, title: options.title });
  mkdirSync(join(targetDir, '.session'), { recursive: true });
  writeFileSync(createdTreeFile(targetDir), `${JSON.stringify(treeDigests(targetDir))}\n`, 'utf8');
}

const makeFolders = (dir: string): void => {
  for (const folder of FOLDERS) mkdirSync(join(dir, folder), { recursive: true });
};

const LOADED = new Set(['src', 'poster', 'data-pdf', 'data-trajectories', ...LOGO_ATTRS]);

function deckFiles(root: string, html: string): string[] {
  const out = new Set<string>();
  const add = (path: string) => {
    const rel = segmentsOf(path.replace(/[?#].*$/, '').replace(/^\.\//, ''))?.join('/');
    if (rel?.includes('/') && inLayout(rel)) out.add(rel);
  };
  for (const t of tokenize(html)) {
    if (t.type !== 'start') continue;
    for (const a of t.attrs) if (LOADED.has(a.name) && a.value !== null) add(decodeAttr(a.value).trim());
  }
  for (const { name } of deckFigures(html) as { name: string | null }[]) {
    if (!name || !/^[\w-]+$/.test(name)) continue;
    add(`${ROLE_FOLDERS.tikz}/${name}.tex`);
    add(`${ROLE_FOLDERS.tikz}/${name}.js`);
    const script = join(root, ROLE_FOLDERS.tikz, `${name}.js`);
    const text = lstatSync(script, { throwIfNoEntry: false })?.isFile() ? readFileSync(script, 'utf8') : null;
    const figure = text === null ? null : (parseFigure(text, name) as { inputs?: unknown } | null);
    for (const input of Array.isArray(figure?.inputs) ? figure.inputs : []) if (typeof input === 'string') add(input);
  }
  return [...out];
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
  makeFolders(targetDir);
  writeProjectMeta(targetDir, { kind: options.kind, themeVersion: options.themeVersion, title: options.title });
}

function readSourceDeck(sourceDir: string): Buffer {
  const fd = openSync(join(sourceDir, 'index.html'), constants.O_RDONLY | NO_FOLLOW);
  try {
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function editablePath(relPath: string): string | null {
  const rel = normalizeRelPath(relPath);
  if (!rel || sameName(rel) === META) return null;
  return rel.split('/').every((s) => servedSegment(s) && !SHORT_NAME.test(s)) ? rel : null;
}

function kindOf(relPath: string): ProjectFileEntry['kind'] {
  if (relPath === 'index.html') return 'deck';
  if (relPath === 'preamble.tex') return 'tex';
  if (relPath === 'references.bib') return 'bib';
  const folder = relPath.split('/')[0] as (typeof FOLDERS)[number];
  return relPath.includes('/') && inLayout(relPath) ? folder : 'other';
}

const under = (rel: string, folders: string[]): boolean => folders.some((folder) => rel.startsWith(`${folder}/`));

export const figureFile = (rel: string): boolean => under(rel, [ROLE_FOLDERS.tikz, ROLE_FOLDERS.table]);

export const mediaFile = (rel: string): boolean => under(rel, [ROLE_FOLDERS.image, ROLE_FOLDERS.video, 'media']);

function refusedNew(root: string, rel: string): Failure | null {
  if (inLayout(rel)) return null;
  try {
    if (assertSafeProjectPath(root, rel, { allowCreate: true }).exists) return null;
  } catch {
    return null;
  }
  return { ok: false, status: 400, error: outsideLayout(rel) };
}

export async function listProjectFiles(root: string): Promise<ProjectFileEntry[]> {
  return (await listProjectTree(root)).files;
}

export async function listProjectTree(root: string): Promise<{ files: ProjectFileEntry[]; folders: string[] }> {
  const realRoot = realpathSync.native(root);
  const out: ProjectFileEntry[] = [];
  const folders: string[] = [];
  const walk = async (rel: string[]) => {
    const entries = await readdir(join(realRoot, ...rel), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!servedSegment(entry.name) || entry.isSymbolicLink()) continue;
      if (rel.length === 0 && entry.name === 'project.json') continue;
      const next = [...rel, entry.name];
      const info = await lstat(join(realRoot, ...next)).catch(() => null);
      if (!info || info.isSymbolicLink()) continue;
      if (info.isDirectory()) {
        folders.push(next.join('/'));
        await walk(next);
      } else if (info.isFile()) {
        const path = next.join('/');
        out.push({ path, size: info.size, mtimeMs: info.mtimeMs, kind: kindOf(path) });
      }
    }
  };
  await walk([]);
  return { files: out.sort((a, b) => (a.path < b.path ? -1 : 1)), folders: folders.sort() };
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
  const handle = await open(found.full, constants.O_RDONLY | NO_FOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile()) return null;
    if (info.size > maxBytes) throw new ProjectPathError(413, 'the file is too large to be read here, download it with raw=1');
    return { bytes: await handle.readFile(), isText: found.isText };
  } finally {
    await handle.close();
  }
}

export const readOnlyNoFollow = constants.O_RDONLY | NO_FOLLOW;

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
  const refused = refusedNew(root, rel);
  if (refused) return refused;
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
    if (figureFile(rel)) session.figures.changed();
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
  if (!inLayout(to)) return { ok: false, status: 400, error: outsideLayout(to) };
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
  if (session && (figureFile(from) || figureFile(to))) session.figures.changed();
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
  if (session && figureFile(rel)) session.figures.changed();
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

const touchesFigures = (...paths: string[]) => paths.some((p) => p === 'tikz' || p.startsWith('tikz/') || p === 'figures' || p.startsWith('figures/'));

function changedFolder(root: string, relPath: string): { full: string; rel: string } {
  const rel = editablePath(relPath);
  const refused = folderRefusal(rel ?? relPath);
  if (!rel || refused) throw new ProjectPathError(400, refused ?? 'invalid file path');
  const found = assertSafeProjectPath(root, rel);
  if (!lstatSync(found.full).isDirectory()) throw new ProjectPathError(404, 'folder not found');
  return found;
}

export async function makeProjectFolder(root: string, relPath: string): Promise<{ ok: true; path: string } | Failure> {
  try {
    const rel = editablePath(relPath);
    const refused = folderRefusal(rel ?? relPath);
    if (!rel || refused) throw new ProjectPathError(400, refused ?? 'invalid file path');
    const target = assertSafeProjectPath(root, rel, { allowCreate: true });
    if (target.exists) throw new ProjectPathError(409, `${rel} exists`);
    await mkdir(dirname(target.full), { recursive: true });
    assertSafeProjectPath(root, rel, { allowCreate: true });
    await mkdir(target.full);
    return { ok: true, path: rel };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return { ok: false, status: 409, error: `${relPath} exists` };
    return failure(e);
  }
}

export async function renameProjectFolder(root: string, fromPath: string, toPath: string, session?: ProjectSession): Promise<{ ok: true; from: string; to: string } | Failure> {
  try {
    const source = changedFolder(root, fromPath);
    const to = editablePath(toPath);
    const refused = folderRefusal(to ?? toPath);
    if (!to || refused) throw new ProjectPathError(400, refused ?? 'invalid file path');
    if (to === source.rel || to.startsWith(`${source.rel}/`)) throw new ProjectPathError(400, `${source.rel} cannot be moved into itself`);
    const target = assertSafeProjectPath(root, to, { allowCreate: true });
    if (target.exists) throw new ProjectPathError(409, `${to} exists`);
    await mkdir(dirname(target.full), { recursive: true });
    if (assertSafeProjectPath(root, to, { allowCreate: true }).exists) throw new ProjectPathError(409, `${to} exists`);
    await rename(source.full, target.full);
    if (session && touchesFigures(source.rel, to)) session.figures.changed();
    session?.mediaWatcher.refresh();
    return { ok: true, from: source.rel, to };
  } catch (e) {
    return failure(e);
  }
}

export async function deleteProjectSubfolder(root: string, relPath: string, session?: ProjectSession): Promise<{ ok: true } | Failure> {
  try {
    const { full, rel } = changedFolder(root, relPath);
    await rm(full, { recursive: true });
    if (session && touchesFigures(rel)) session.figures.changed();
    session?.mediaWatcher.refresh();
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}
