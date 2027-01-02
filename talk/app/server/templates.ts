import { mkdirSync, readdirSync, renameSync, statSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { basename, join } from 'node:path';
import { readProjectMeta } from '../../src/edit/project.ts';
import { paperIn, paperText } from '../../src/paper.ts';
import type { DeckCheck } from '../../src/session/authority.ts';
import { deleteProjectFolder, duplicateProjectFolder } from './files.ts';
import { StorageFull } from './storage.ts';

export type OwnTemplate = { id: string; name: string; paper: string };

const ID = /^[0-9a-f]{16}$/;

export class OwnTemplates {
  private readonly root: string;
  private readonly most: number;
  private readonly known = new Map<string, Promise<OwnTemplate | null>>();

  constructor(root: string, most: number) {
    this.root = root;
    this.most = most;
  }

  find(userId: string, id: unknown): string | null {
    if (typeof id !== 'string' || !ID.test(id)) return null;
    const dir = join(this.root, basename(userId), id);
    return statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? dir : null;
  }

  async list(userId: string): Promise<OwnTemplate[]> {
    const own: OwnTemplate[] = [];
    for (const id of await readdir(join(this.root, basename(userId))).catch(() => [])) {
      const dir = this.find(userId, id);
      if (!dir) continue;
      if (!this.known.has(dir)) this.known.set(dir, this.read(dir));
      const template = await this.known.get(dir);
      if (template) own.push(template);
    }
    return own.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  private async read(dir: string): Promise<OwnTemplate | null> {
    try {
      const paper = paperIn(await readFile(join(dir, 'index.html'), 'utf8'));
      return paper && { id: basename(dir), name: readProjectMeta(dir)?.title ?? '', paper: paperText(paper) };
    } catch {
      this.known.delete(dir);
      return null;
    }
  }

  async save(
    userId: string,
    sourceDir: string,
    { name, themeVersion, deck, checkDeck }: { name: string; themeVersion: string; deck?: Buffer; checkDeck?: DeckCheck },
  ): Promise<string> {
    const own = join(this.root, basename(userId));
    mkdirSync(own, { recursive: true });
    if (readdirSync(own).length >= this.most) throw new StorageFull();
    const id = randomBytes(8).toString('hex');
    const unfinished = join(own, `${id}.partial`);
    try {
      await duplicateProjectFolder(sourceDir, unfinished, { title: name, kind: 'poster', themeVersion, deck, checkDeck });
      renameSync(unfinished, join(own, id));
    } catch (e) {
      await deleteProjectFolder(unfinished);
      throw e;
    }
    return id;
  }

  async remove(userId: string, id: string): Promise<boolean> {
    const dir = this.find(userId, id);
    if (!dir) return false;
    renameSync(dir, `${dir}.partial`);
    this.known.delete(dir);
    await deleteProjectFolder(`${dir}.partial`);
    return true;
  }
}
