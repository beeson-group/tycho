import { existsSync } from 'node:fs';
import { lstat, open, readdir, rename, unlink } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { creatable, editablePath, figureFile, walkProject } from '../src/edit/files.ts';
import { sameName } from '../src/edit/http.ts';
import type { ProjectSession } from '../src/edit/project.ts';
import { SyncError } from '../src/sync/talk.ts';
import type { PartInfo } from './sync-calls.ts';
import type { SyncThread } from './sync-thread.ts';
import type { SyncedFile, SyncedTalks } from './synced.ts';

export type Stat = { size: number; mtime: number };
export type Folder = { project: string; root: string; parts: Map<string, PartInfo>; session: ProjectSession | null };
type Files = { here: Map<string, Stat>; rows: Map<string, SyncedFile> };

export const LARGE = 4 * 1024 * 1024;
export const DECK = 'index.html';
const PART = 'files/';
const SKIPPED = new Set([DECK, 'slides.pdf', 'slides.pptx', 'check', 'node_modules']);
const TEX = ['preamble.tex', 'references.bib'];
const DERIVED = 'tex.js';

const isSkipped = (path: string) => SKIPPED.has(path.split('/')[0]!);
const isShared = (path: string) => editablePath(path) === path && !isSkipped(path);
const isOwn = (path: string) => path !== DECK && !path.startsWith('.session/');
export const isChanged = (e: unknown) => e instanceof SyncError && (e.status === 409 || e.code === 'changed');

export async function statOf(path: string): Promise<Stat | undefined> {
  const info = await lstat(path).catch(() => null);
  return info?.isFile() ? { size: info.size, mtime: info.mtimeMs } : undefined;
}

export const isSame = (a: Stat | undefined, b: Stat | undefined) => a?.size === b?.size && a?.mtime === b?.mtime;

export async function syncToDisk(path: string): Promise<void> {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function filesIn(root: string): Promise<Map<string, Stat>> {
  const here = new Map<string, Stat>();
  await walkProject(root, isSkipped, (path, info) => void (info.isFile() && here.set(path, { size: info.size, mtime: info.mtimeMs })));
  if (TEX.some((name) => here.has(name))) here.delete(DERIVED);
  return here;
}

async function isMissing(root: string, name: string): Promise<boolean> {
  let dir = root;
  for (const part of name.split('/')) {
    const names = await readdir(dir).catch((e: NodeJS.ErrnoException): string[] | null => (e.code === 'ENOTDIR' ? [] : null));
    if (!names) return false;
    if (!names.includes(part)) return true;
    dir = join(dir, part);
  }
  return false;
}

export class FileSync {
  private readonly thread: SyncThread;
  private readonly synced: SyncedTalks;

  constructor(thread: SyncThread, synced: SyncedTalks) {
    this.thread = thread;
    this.synced = synced;
  }

  async differ(project: string, root: string): Promise<boolean> {
    if (!existsSync(join(root, DECK))) return false;
    const rows = this.synced.files(project);
    const here = await filesIn(root);
    if (!isSame(rows.get(DECK), await statOf(join(root, DECK)))) return true;
    for (const [name, stat] of here) if (!isSame(rows.get(name), stat)) return true;
    for (const name of rows.keys()) if (isOwn(name) && name !== DERIVED && !here.has(name) && (await isMissing(root, name))) return true;
    return false;
  }

  async run(folder: Folder, large: boolean): Promise<{ left: boolean; again: boolean }> {
    const { project, root, parts, session } = folder;
    if (!existsSync(join(root, DECK))) throw new Error(`${root} has no ${DECK}`);
    const files: Files = { here: await filesIn(root), rows: this.synced.files(project) };
    const shared = [...parts.keys()].filter((name) => name.startsWith(PART)).map((name) => name.slice(PART.length));
    const names = [...new Set([...shared.filter(isShared), ...files.here.keys(), ...[...files.rows.keys()].filter(isOwn)])];
    const fileOf = (name: string) => parts.get(PART + name)?.file ?? '';
    const isDerived = TEX.some((name) => files.here.has(name) || fileOf(name));
    const changed: string[] = [];
    let [left, again] = [false, false];
    for (const name of names.filter((one) => one !== DERIVED || !isDerived).sort((a, b) => Number(fileOf(a) !== '') - Number(fileOf(b) !== ''))) {
      const size = Math.max(files.here.get(name)?.size ?? 0, parts.get(PART + name)?.size ?? 0);
      if (size > LARGE !== large) {
        left ||= !large && (fileOf(name) !== (files.rows.get(name)?.file ?? '') || !isSame(files.rows.get(name), files.here.get(name)));
        continue;
      }
      try {
        if (await this.one(folder, files, name)) changed.push(name);
      } catch (e) {
        if (!isChanged(e)) throw e;
        again = true;
      }
    }
    if (session && TEX.some((name) => changed.includes(name))) session.tex.sourceWritten();
    if (session && changed.some(figureFile)) session.figures.changed();
    if (session && changed.length) session.mediaWatcher.refresh();
    return { left, again };
  }

  async fetch({ project, root }: Folder, { name, file }: PartInfo, mine: Stat | undefined): Promise<SyncedFile> {
    const to = join(root, '.session', `incoming-${file}`);
    await this.thread.call('download', { project, name, file: file!, to });
    const full = await creatable(root, name.slice(PART.length));
    const stat = (await statOf(to))!;
    if (!isSame(mine, await statOf(full))) throw new SyncError(0, 'changed', `${name} was changed in the meantime`);
    await rename(to, full);
    await syncToDisk(dirname(full));
    return { ...stat, file: file! };
  }

  private async one(folder: Folder, { here, rows }: Files, name: string): Promise<boolean> {
    const { project, root, parts } = folder;
    const part = parts.get(PART + name);
    const there = part?.file ?? '';
    const mine = here.get(name);
    const row = part && rows.get(name);
    if (!part && !mine && rows.has(name)) this.synced.setFile(project, name, null);
    const full = join(root, name);
    const moved = there !== (row?.file ?? '');
    let edited = !isSame(mine, row);
    if (mine && edited) {
      const file = await this.thread.call('fileId', { project, name: PART + name, path: full });
      edited = file !== row?.file;
      if (file === there || !edited) this.synced.setFile(project, name, { ...mine, file });
      if (file === there) return false;
    } else if (edited && !(await isMissing(root, name))) return false;
    if (!edited && !moved) return false;
    if (edited && (!moved || (mine && !there))) {
      const sent =
        part || mine ? await this.thread.call('write', { project, name: PART + name, over: part?.version ?? '', content: mine ? { path: full } : null }) : null;
      if (sent) parts.set(sent.name, sent);
      this.synced.setFile(project, name, mine && sent?.file ? { ...mine, file: sent.file } : null);
      return false;
    }
    if (!there) {
      if (mine && isSame(mine, await statOf(full))) await unlink(full);
      this.synced.setFile(project, name, null);
      return true;
    }
    if ([...here.keys()].some((other) => other !== name && sameName(other) === sameName(name) && existsSync(join(root, other)))) return false;
    if (mine && edited) await rename(full, await this.free(root, name));
    this.synced.setFile(project, name, await this.fetch(folder, part!, mine && edited ? undefined : mine));
    return true;
  }

  private async free(root: string, name: string): Promise<string> {
    const extension = extname(name);
    const stem = name.slice(0, name.length - extension.length);
    for (let n = 2; ; n++) {
      const free = join(root, `${stem}-${n}${extension}`);
      if (!existsSync(free)) return free;
    }
  }
}
