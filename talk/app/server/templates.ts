import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, join } from 'node:path';
import { readProjectMeta } from '../../src/edit/project.ts';
import { paperIn, paperText } from '../../src/paper.ts';
import { deleteProjectFolder, duplicateProjectFolder } from './files.ts';

export type OwnTemplate = { id: string; name: string; paper: string };

const ID = /^[0-9a-f]{16}$/;

export class OwnTemplates {
  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  find(userId: string, id: unknown): string | null {
    if (typeof id !== 'string' || !ID.test(id)) return null;
    const dir = join(this.root, basename(userId), id);
    return statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? dir : null;
  }

  list(userId: string): OwnTemplate[] {
    let ids: string[] = [];
    try {
      ids = readdirSync(join(this.root, basename(userId)));
    } catch {}
    return ids
      .flatMap((id) => {
        const dir = this.find(userId, id);
        const paper = dir && paperIn(readFileSync(join(dir, 'index.html'), 'utf8'));
        return dir && paper ? [{ id, name: readProjectMeta(dir)?.title ?? '', paper: paperText(paper) }] : [];
      })
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  save(userId: string, sourceDir: string, { name, themeVersion, deck }: { name: string; themeVersion: string; deck?: Buffer }): string {
    const own = join(this.root, basename(userId));
    mkdirSync(own, { recursive: true });
    const id = randomBytes(8).toString('hex');
    const unfinished = join(own, `${id}.partial`);
    try {
      duplicateProjectFolder(sourceDir, unfinished, { title: name, kind: 'poster', themeVersion, deck });
      renameSync(unfinished, join(own, id));
    } catch (e) {
      rmSync(unfinished, { recursive: true, force: true });
      throw e;
    }
    return id;
  }

  remove(userId: string, id: string): boolean {
    const dir = this.find(userId, id);
    if (dir) deleteProjectFolder(dir);
    return !!dir;
  }
}
