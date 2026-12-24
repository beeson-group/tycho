import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, extname, join } from 'node:path';
import { cleanName } from '../../src/edit/project.ts';
import { LOGO_LABELS, ROLE_FOLDERS } from '../../src/layout.mjs';
import type { UserRecord } from './store.ts';

export type LogoName = keyof typeof LOGO_LABELS;
export type Logos = Record<LogoName, string>;
export type NewLogos = Record<LogoName, 'default' | 'none' | { ext: string; bytes: Buffer }>;

export const LOGO_NAMES = Object.keys(LOGO_LABELS) as LogoName[];
export const LOGO_MAX = 5 * 1024 * 1024;

const each = <T>(make: (name: LogoName) => T): Record<LogoName, T> => ({ lockup: make('lockup'), logo: make('logo') });

export const isLogoName = (name: string): name is LogoName => LOGO_NAMES.includes(name as LogoName);

type Chooser = Pick<UserRecord, 'isOrgMember' | 'logos'>;

export const mayUseDefaults = (user: Chooser): boolean => user.isOrgMember !== false;

export const logosOf = (user: Chooser): Logos =>
  each((name) => {
    const choice = user.logos?.[name] ?? 'default';
    return choice === 'default' && !mayUseDefaults(user) ? 'none' : choice;
  });

export class LogoFiles {
  private root: string;

  constructor(root: string) {
    this.root = root;
  }

  pathOf(userId: string, file: string): string {
    return join(this.root, basename(userId), basename(file));
  }

  write(userId: string, name: LogoName, fileName: string, bytes: Buffer): string | null {
    const clean = cleanName(`${ROLE_FOLDERS.logo}/${basename(fileName)}`);
    if (!clean?.startsWith(`${ROLE_FOLDERS.logo}/`) || !bytes.length) return null;
    const file = `${name}-${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}${extname(clean)}`;
    const full = this.pathOf(userId, file);
    mkdirSync(join(this.root, basename(userId)), { recursive: true });
    writeFileSync(`${full}.partial`, bytes);
    renameSync(`${full}.partial`, full);
    return file;
  }

  keepOnly(userId: string, name: LogoName, kept: string): void {
    const dir = join(this.root, basename(userId));
    let files: string[] = [];
    try {
      files = readdirSync(dir);
    } catch {}
    for (const file of files) if (file.startsWith(`${name}-`) && file !== kept) rmSync(join(dir, file), { force: true });
  }

  forNewTalk(user: UserRecord): NewLogos {
    const logos = logosOf(user);
    return each((name) => {
      const choice = logos[name];
      if (choice === 'default' || choice === 'none') return choice;
      const file = this.pathOf(user.id, choice);
      return existsSync(file) ? { ext: extname(choice).slice(1), bytes: readFileSync(file) } : 'none';
    });
  }
}
