import { constants, existsSync, lstatSync, realpathSync } from 'node:fs';
import { lstat, mkdir, open, readdir, rm, unlink } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { folderRefusal, FOLDERS, inLayout, isWritten, outsideLayout, ROLE_FOLDERS } from '../layout.mjs';
import { diff } from '../session/patch.ts';
import { NO_FOLLOW, renameRetried } from './disk.ts';
import { sameName, servedSegment } from './http.ts';
import type { ProjectSession } from './project.ts';

type Told = Pick<ProjectSession, 'authority' | 'tex' | 'figures' | 'mediaWatcher'>;

export type ProjectFileEntry = {
  path: string;
  size: number;
  mtimeMs: number;
  kind: 'deck' | 'tex' | 'bib' | (typeof FOLDERS)[number] | 'other';
};

type Failure = { ok: false; status: number; error: string };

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

export const under = (rel: string, folders: string[]): boolean => folders.some((folder) => rel.startsWith(`${folder}/`));

export const figureFile = (rel: string): boolean => under(rel, [ROLE_FOLDERS.tikz, ROLE_FOLDERS.table]);

function refusedNew(root: string, rel: string): Failure | null {
  if (inLayout(rel)) return null;
  try {
    if (assertSafeProjectPath(root, rel, { allowCreate: true }).exists) return null;
  } catch {
    return null;
  }
  return { ok: false, status: 400, error: outsideLayout(rel) };
}

export const writtenFile = (rel: string): boolean => isWritten(sameName(rel).toLowerCase());

export async function listProjectTree(root: string, skip: (path: string) => boolean = () => false): Promise<{ files: ProjectFileEntry[]; folders: string[] }> {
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
        if (skip(`${next.join('/')}/_`)) continue;
        folders.push(next.join('/'));
        await walk(next);
      } else if (info.isFile()) {
        const path = next.join('/');
        if (skip(path)) continue;
        out.push({ path, size: info.size, mtimeMs: info.mtimeMs, kind: kindOf(path) });
      }
    }
  };
  await walk([]);
  return { files: out.sort((a, b) => (a.path < b.path ? -1 : 1)), folders: folders.sort() };
}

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
  session?: Told,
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
  session?: Told,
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
    await renameRetried(source.full, full);
  } catch (e) {
    return failure(e);
  }
  if (session && (figureFile(from) || figureFile(to))) session.figures.changed();
  return { ok: true, from, to };
}

export async function deleteProjectFile(root: string, relPath: string, session?: Told): Promise<{ ok: true } | Failure> {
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

export async function renameProjectFolder(root: string, fromPath: string, toPath: string, session?: Told): Promise<{ ok: true; from: string; to: string } | Failure> {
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
    await renameRetried(source.full, target.full);
    if (session && touchesFigures(source.rel, to)) session.figures.changed();
    session?.mediaWatcher.refresh();
    return { ok: true, from: source.rel, to };
  } catch (e) {
    return failure(e);
  }
}

export async function deleteProjectSubfolder(root: string, relPath: string, session?: Told): Promise<{ ok: true } | Failure> {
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
