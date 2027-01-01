import { lstat, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { FOLDERS } from '../layout.mjs';
import { movesOf, type Move } from '../references.ts';
import { walkProject, writtenFile } from './files.ts';

type Tree = { files: Map<string, string>; folders: Map<string, number> };

export class MoveWatcher {
  private readonly root: string;
  private readonly follow: (moves: Move[]) => Promise<Move[]>;
  private tree: Tree | null = null;
  private waiting = '';

  constructor(root: string, follow: (moves: Move[]) => Promise<Move[]>) {
    this.root = root;
    this.follow = follow;
  }

  async changed(): Promise<boolean> {
    if (!this.tree || this.waiting) return true;
    const times = await Promise.all([...this.tree.folders].map(async ([path, time]) => (await this.time(path)) === time));
    return times.includes(false);
  }

  async reset(): Promise<void> {
    this.waiting = '';
    this.tree = await this.read();
  }

  async look(): Promise<void> {
    const [before, now] = [this.tree, await this.read()];
    const seen = (tree: Tree, other: Tree) => [...tree.files].filter(([path]) => !other.files.has(path)).map(([path, key]) => ({ path, key }));
    const moves = before ? movesOf(seen(before, now), seen(now, before), [...now.files.keys()].filter((path) => before.files.has(path))) : [];
    const found = moves.length ? JSON.stringify(moves) : '';
    if (found !== this.waiting && found) {
      this.waiting = found;
      return;
    }
    this.waiting = '';
    this.tree = now;
    if (!moves.length) return;
    for (const { from, to } of await this.follow(moves)) {
      const key = now.files.get(from);
      if (key && now.files.delete(from)) now.files.set(to, key);
    }
    for (const [path, key] of (await this.read()).files) if (now.files.has(path)) now.files.set(path, key);
  }

  private time(path: string): Promise<number> {
    return stat(join(this.root, path)).then((s) => s.mtimeMs, () => 0);
  }

  private async read(): Promise<Tree> {
    const folders = new Map<string, number>(await Promise.all(FOLDERS.map(async (path) => [path, await this.time(path)] as const)));
    const found: string[] = [];
    await walkProject(this.root, writtenFile, (path, info) => {
      if (info.isDirectory()) folders.set(path, info.mtimeMs);
      else if (path.includes('/')) found.push(path);
    });
    const keyed = await Promise.all(found.map(async (path) => {
      const info = await lstat(join(this.root, path), { bigint: true }).catch(() => null);
      return info && ([path, `${info.ino}:${info.mtimeNs}:${info.size || path.slice(path.lastIndexOf('/'))}`] as const);
    }));
    return { files: new Map(keyed.filter((file) => file !== null)), folders };
  }
}
