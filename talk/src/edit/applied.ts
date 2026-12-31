import { randomBytes } from 'node:crypto';
import { unlinkSync, writeFileSync } from 'node:fs';
import { unlink, writeFile } from 'node:fs/promises';
import type { AppliedSeq } from '../session/authority.ts';
import { parseVersion } from '../session/protocol.ts';
import { readOwnFile, renameRetried, renameRetriedSync } from './disk.ts';

export function readApplied(file: string): AppliedSeq[] {
  try {
    const value = JSON.parse(readOwnFile(file));
    if (!Array.isArray(value)) return [];
    return value.filter(
      (e) =>
        Array.isArray(e) && typeof e[0] === 'string' && e[0].length <= 64 && Number.isSafeInteger(e[1]) && e[1] >= 1 && (e[2] === undefined || parseVersion(e[2])),
    );
  } catch {
    return [];
  }
}

function writeApplied(file: string, table: AppliedSeq[], log: (message: string) => void): void {
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(table));
    renameRetriedSync(tmp, file);
  } catch (e) {
    log(`could not write ${file}: ${(e as Error).message}`);
    try {
      unlinkSync(tmp);
    } catch {}
  }
}

export class AppliedTable {
  private next: AppliedSeq[] | null = null;
  private saving: Promise<void> | null = null;
  private stopped = false;
  private readonly file: string;
  private readonly log: (message: string) => void;

  constructor(file: string, log: (message: string) => void) {
    this.file = file;
    this.log = log;
  }

  write(table: AppliedSeq[]): void {
    this.next = table;
    if (!this.saving && !this.stopped) this.saving = this.flush();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.saving;
    if (this.next) writeApplied(this.file, this.next, this.log);
    this.next = null;
  }

  private async flush(): Promise<void> {
    while (this.next && !this.stopped) {
      const table = this.next;
      this.next = null;
      const tmp = `${this.file}.${randomBytes(6).toString('hex')}.tmp`;
      try {
        await writeFile(tmp, JSON.stringify(table));
        await renameRetried(tmp, this.file);
      } catch (e) {
        await unlink(tmp).catch(() => {});
        this.log(`could not write ${this.file}: ${(e as Error).message}`);
      }
    }
    this.saving = null;
  }
}
