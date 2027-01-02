import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { readProjectMeta, type ProjectKind } from '../../src/edit/project.ts';
import { ProjectPathError } from './files.ts';
import type { Repositories } from './git.ts';

export const TITLE_MARK = '<title>';
export const DEFAULT_NAME = `talk-${TITLE_MARK}`;
const DEFAULT_MINUTES = 15;

export type DeviceSettings = { location: string; name: string; autoBackupMinutes: number };
export type OpenedFolder = { dir: string; title: string; kind: ProjectKind; themeVersion: string | null };

type Saved = Partial<DeviceSettings> & { folders: Record<string, string>; repositories?: Record<string, string> };

const NAME_BYTES = 200;
const NOT_IN_NAMES = /[/\\:\p{Cc}]/gu;

function within(text: string, bytes: number): string {
  let kept = '';
  let size = 0;
  for (const letter of text) {
    size += Buffer.byteLength(letter);
    if (size > bytes) break;
    kept += letter;
  }
  return kept;
}

const slugOf = (title: string) =>
  (title.normalize('NFC').toLowerCase().replace(/['’]/g, '').match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).join('-');

const trimmed = (name: string) => name.replace(/^[\s.-]+|[\s.-]+$/g, '');

export function folderName(pattern: string, title: string): string {
  const filled = pattern.normalize('NFC').replaceAll(TITLE_MARK, () => slugOf(title)).replace(NOT_IN_NAMES, '-');
  return trimmed(within(trimmed(filled), NAME_BYTES)) || 'talk';
}

function inside(parent: string, dir: string): boolean {
  const way = relative(parent, dir);
  return way !== '' && way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way);
}

function realFolder(path: string): string {
  if (!isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isDirectory()) throw new ProjectPathError(404, `The folder ${path} was not found`);
  return realpathSync.native(path);
}

export function newFolderIn(to: string, name: string): string {
  const parent = realFolder(to);
  const dir = join(parent, name);
  if (existsSync(dir)) throw new ProjectPathError(409, `${basename(parent)} already has a folder ${name}`);
  return dir;
}

export const shownPath = (dir: string) => (process.platform !== 'win32' && inside(homedir(), dir) ? `~${dir.slice(homedir().length)}` : dir);

const inodeOf = (dir: string) => statSync(join(dir, '.git'), { bigint: true, throwIfNoEntry: false })?.ino.toString();

const titleOf = (html: string) => /<title>([^<]*)<\/title>/i.exec(html)?.[1].trim();

export function cannotWrite(dir: string, code: string | undefined, isKept: boolean): string | null {
  const isThere = existsSync(dir);
  const [what, next] =
    code === 'ENOENT'
      ? isThere
        ? ['The file index.html of this talk was not found.', `Put it back into ${shownPath(dir)} to save them.`]
        : ['The folder of this talk was not found.', `Put it back at ${shownPath(dir)} to save them.`]
      : ['EACCES', 'EPERM', 'EROFS'].includes(code ?? '')
        ? ['The folder of this talk is read-only.', `Allow changes to ${shownPath(dir)} to save them.`]
        : code === 'ENOSPC'
          ? ['The disk is full.', 'Free some space to save them.']
          : [];
  return what ? `${what} New edits are ${isKept ? 'kept in the app' : 'not saved'}. ${next}` : null;
}

export function readTalkFolder(path: string): OpenedFolder {
  const dir = realFolder(path);
  const deck = join(dir, 'index.html');
  if (!lstatSync(deck, { throwIfNoEntry: false })?.isFile()) throw new ProjectPathError(400, `${basename(dir)} is not a talk`);
  const meta = readProjectMeta(dir);
  return { dir, title: meta?.title ?? (titleOf(readFileSync(deck, 'utf8')) || basename(dir)), kind: meta?.kind ?? 'talk', themeVersion: meta?.themeVersion ?? null };
}

export class Device {
  private readonly dataDir: string;
  private readonly file: string;
  private saved: Saved;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.dataDir = realpathSync.native(dataDir);
    this.file = join(this.dataDir, 'device.json');
    this.saved = existsSync(this.file) ? { folders: {}, ...JSON.parse(readFileSync(this.file, 'utf8')) } : { folders: {} };
  }

  private save(change: Partial<Saved>): void {
    const next = { ...this.saved, ...change };
    const tmp = `${this.file}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.file);
    this.saved = next;
  }

  private get ownLocation(): string {
    return join(this.dataDir, 'talks');
  }

  settings(): DeviceSettings {
    const { location = this.ownLocation, name = DEFAULT_NAME, autoBackupMinutes = DEFAULT_MINUTES } = this.saved;
    return { location, name, autoBackupMinutes };
  }

  change({ location, name, autoBackupMinutes }: Partial<DeviceSettings>): DeviceSettings {
    this.save({
      ...(location === undefined ? {} : { location: location === this.ownLocation ? undefined : realFolder(location) }),
      ...(name === undefined ? {} : { name: name.trim() || undefined }),
      ...(autoBackupMinutes === undefined ? {} : { autoBackupMinutes }),
    });
    return this.settings();
  }

  private knows(projectId: string): boolean {
    return Object.hasOwn(this.saved.folders, projectId);
  }

  projects(): string[] | null {
    return existsSync(this.file) ? Object.keys(this.saved.folders) : null;
  }

  dirOf(projectId: string): string {
    if (!this.knows(projectId)) throw new ProjectPathError(404, 'project not found');
    return this.saved.folders[projectId]!;
  }

  idOf(dir: string): string | null {
    return Object.entries(this.saved.folders).find(([, at]) => at === dir)?.[0] ?? null;
  }

  add(projectId: string, dir: string): string {
    this.save({ folders: { ...this.saved.folders, [projectId]: dir } });
    return dir;
  }

  addNew(projectId: string, title: string): string {
    const { location, name } = this.settings();
    if (location === this.ownLocation) mkdirSync(location, { recursive: true });
    const parent = realFolder(location);
    const first = folderName(name, title);
    const taken = (at: string) => existsSync(join(parent, at)) || this.idOf(join(parent, at)) !== null;
    let free = first;
    for (let n = 2; taken(free); n++) free = `${first}-${n}`;
    return this.add(projectId, join(parent, free));
  }

  forget(projectId: string): void {
    const [{ [projectId]: _, ...folders }, { [projectId]: __, ...repositories }] = [this.saved.folders, this.saved.repositories ?? {}];
    this.save({ folders, repositories });
  }

  readonly repositories: Repositories = {
    has: (dir) => {
      const inode = inodeOf(dir);
      return !!inode && this.saved.repositories?.[this.idOf(dir) ?? ''] === inode;
    },
    add: (dir) => {
      const [projectId, inode] = [this.idOf(dir), inodeOf(dir)];
      if (projectId && inode && !this.repositories.has(dir)) this.save({ repositories: { ...this.saved.repositories, [projectId]: inode } });
    },
  };

  owns(projectId: string): boolean {
    return this.knows(projectId) && inside(this.dataDir, this.dirOf(projectId));
  }

  move(projectId: string, to: string): string {
    const from = realFolder(this.dirOf(projectId));
    const parent = realFolder(to);
    if (parent === dirname(from)) return from;
    if (parent === from || inside(from, parent)) throw new ProjectPathError(400, 'A folder cannot be moved into itself');
    const dir = newFolderIn(parent, basename(from));
    try {
      renameSync(from, dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
      try {
        cpSync(from, dir, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true, verbatimSymlinks: true });
      } catch (failed) {
        rmSync(dir, { recursive: true, force: true });
        throw failed;
      }
      const isTrusted = this.repositories.has(from);
      this.add(projectId, dir);
      if (isTrusted) this.repositories.add(dir);
      rmSync(from, { recursive: true, force: true });
      return dir;
    }
    return this.add(projectId, dir);
  }
}
