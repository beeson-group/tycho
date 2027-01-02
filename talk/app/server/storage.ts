import { statfsSync } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { STORAGE_FULL } from '../convex/lib.ts';
import type { ServerConfig } from './config.ts';
import type { AccountStorage, AppStore } from './store.ts';

const FILE_LEAST = 16 * 1024;
const HIDDEN_LEAST = 4096;
const TYPED_RESERVE = 64 * 1024 ** 2;
const MEASURED_MS = 60_000;

export class StorageFull extends Error {
  readonly status: number;
  constructor(typed = false) {
    super(STORAGE_FULL);
    this.status = typed ? 507 : 413;
  }
}

const textOf = (body: Record<string, unknown>, key: string): number => (typeof body[key] === 'string' ? Buffer.byteLength(body[key]) : 0);

function makesSmaller(route: string, raw: Buffer): boolean {
  try {
    const body = JSON.parse(raw.toString('utf8'));
    if (route === 'op')
      return body.patches.reduce((sum: number, p: { start: number; end: number; text: string }) => sum + p.text.length - (p.end - p.start), 0) <= 0;
    return (
      /^(source\/|figures\/source$)/.test(route) &&
      typeof body.base === 'string' &&
      textOf(body, route === 'figures/source' ? 'source' : 'text') <= textOf(body, 'base')
    );
  } catch {
    return false;
  }
}

export const sizeOnDisk = (bytes: number): number => Math.max(FILE_LEAST, bytes);

async function storedBytes(dir: string, hidden = false): Promise<number> {
  let sum = 0;
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const inside = hidden || entry.name.startsWith('.');
    const least = inside ? HIDDEN_LEAST : FILE_LEAST;
    const full = join(dir, entry.name);
    sum += entry.isDirectory() ? least + (await storedBytes(full, inside)) : Math.max(least, (await lstat(full).catch(() => null))?.size ?? 0);
  }
  return sum;
}

type Count = {
  bytes: number;
  added: number;
  changed: boolean;
  at: number;
  walk: Promise<void> | null;
};

export class Storage {
  private readonly counts = new Map<string, Count>();
  private readonly config: Pick<ServerConfig, 'dataDir' | 'accountBytes' | 'freeBytes' | 'projectWarnBytes'>;
  private readonly store: Pick<AppStore, 'storageOf' | 'setStorageLimit'>;
  private readonly log: (message: string) => void;

  constructor(config: Storage['config'], store: Storage['store'], log: Storage['log'] = () => {}) {
    this.config = config;
    this.store = store;
    this.log = log;
  }

  async take(projectId: string, bytes: number, typed = false): Promise<void> {
    if (bytes <= 0) return this.changed(projectId);
    this.checkDisk(bytes, typed);
    const account = await this.store.storageOf(projectId);
    if (!account) return;
    const taken = (limit: number): boolean => {
      if (this.sumOf(this.foldersOf(account)) + bytes > limit + (typed ? TYPED_RESERVE : 0)) return false;
      const count = this.countOf(this.folderOf(projectId));
      count.added += bytes;
      count.changed = true;
      return true;
    };
    if (typed) {
      void this.limitOf(account).catch((e) => this.log(`could not measure the talks of ${account.ownerId}: ${(e as Error).message}`));
      if (taken(account.limitBytes ?? this.config.accountBytes)) return;
    }
    const limit = await this.limitOf(account);
    if (taken(limit)) return;
    await this.measureChanged(account);
    if (!taken(limit)) throw new StorageFull(typed);
  }

  checkDisk(bytes = 0, typed = false): void {
    const { freeBytes } = this.config;
    if (this.freeBytes() - bytes >= (typed ? freeBytes / 5 : freeBytes)) return;
    this.log('the disk is almost full, hence new data is refused');
    throw new StorageFull(typed);
  }

  async takeRequest(projectId: string, rest: string, body: Buffer): Promise<void> {
    const route = /^\.session\/(.+)$/.exec(rest)?.[1] ?? '';
    if (/^(media\/|figures\/(data|transfer)(\/|$))/.test(route)) return this.take(projectId, sizeOnDisk(body.length));
    if (!/^(op|aside|(source|history|comments)(\/|$).*|figures\/source)$/.test(route)) return;
    await this.take(projectId, body.length, true).catch((e) => {
      if (!makesSmaller(route, body)) throw e;
      this.changed(projectId);
    });
  }

  async left(projectId: string): Promise<number> {
    const account = await this.store.storageOf(projectId);
    if (!account) return 0;
    this.changed(projectId);
    const limit = await this.limitOf(account);
    await this.measureChanged(account);
    return Math.max(0, Math.min(this.freeBytes() - this.config.freeBytes, limit - this.sumOf(this.foldersOf(account))));
  }

  async isLarge(projectId: string): Promise<boolean> {
    const limit = (await this.store.storageOf(projectId))?.limitBytes ?? this.config.accountBytes;
    return (await this.sizeOf([this.folderOf(projectId)])) >= Math.min(this.config.projectWarnBytes, 0.8 * limit);
  }

  changed(projectId: string): void {
    this.countOf(this.folderOf(projectId)).changed = true;
  }

  forget(projectId: string): void {
    this.counts.delete(this.folderOf(projectId));
  }

  private folderOf(projectId: string): string {
    return join(this.config.dataDir, 'projects', projectId);
  }

  private foldersOf({ projectIds }: AccountStorage): string[] {
    return projectIds.map((id) => this.folderOf(id));
  }

  private async sizeOf(folders: string[]): Promise<number> {
    for (const folder of folders) {
      const count = this.countOf(folder);
      if (count.changed && performance.now() - count.at > MEASURED_MS) await this.measure(folder);
    }
    return this.sumOf(folders);
  }

  private sumOf(folders: string[]): number {
    return folders.map((folder) => this.countOf(folder)).reduce((sum, count) => sum + count.bytes + count.added, 0);
  }

  private async limitOf(account: AccountStorage): Promise<number> {
    const used = await this.sizeOf(this.foldersOf(account));
    if (account.limitBytes !== undefined) return account.limitBytes;
    const { accountBytes } = this.config;
    const limit = Math.max(1, Math.ceil((2 * used) / accountBytes)) * accountBytes;
    await this.store.setStorageLimit(account.ownerId, limit);
    return limit;
  }

  private freeBytes(): number {
    const { bavail, bsize } = statfsSync(this.config.dataDir);
    return bavail * bsize;
  }

  private countOf(folder: string): Count {
    const count = this.counts.get(folder) ?? {
      bytes: 0,
      added: 0,
      changed: true,
      at: -Infinity,
      walk: null,
    };
    this.counts.set(folder, count);
    return count;
  }

  private async measureChanged(account: AccountStorage): Promise<void> {
    for (const folder of this.foldersOf(account)) if (this.countOf(folder).changed) await this.measure(folder);
  }

  private measure(folder: string): Promise<void> {
    const count = this.countOf(folder);
    return (count.walk ??= (async () => {
      const before = count.added;
      count.changed = false;
      count.bytes = await storedBytes(folder);
      count.added -= before;
      count.at = performance.now();
    })().finally(() => (count.walk = null)));
  }
}
