import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Mark } from '../app/web/src/desktop-labels.ts';
import { FORMAT } from '../src/sync/protocol.ts';
import { KEEP_SYNCED, type DeviceJournals } from './journal.ts';
import type { Batch, Kind, SavedRows } from './sync-calls.ts';

export type Refused = { mark: Mark; format: number };
export type SyncedRow = {
  account: number;
  id: string;
  key: string;
  settled: boolean;
  sent: boolean;
  refused: Refused | null;
  deletedAt: number | null;
};
export type SyncedFile = { size: number; mtime: number; file: string };
export type Base<T> = { version: string; value: T };

const READ = 'SELECT value FROM synced WHERE project = ? AND kind = ? AND name = ?';
const LIST = 'SELECT name, value FROM synced WHERE project = ? AND kind = ? ORDER BY name';
const REMOVE = 'DELETE FROM synced WHERE project = ? AND kind = ? AND name = ?';
const TALKS = "SELECT project, value FROM synced WHERE kind = 'talk'";
const STARTS = "SELECT json_extract(value, '$.file') AS file FROM synced WHERE kind = 'start'";
const FORGET_CHANGES = "DELETE FROM synced WHERE project = ? AND kind = 'change'";

export class SyncedTalks {
  readonly dir: string;
  private readonly journals: DeviceJournals;

  constructor(journals: DeviceJournals, dir: string) {
    this.journals = journals;
    this.dir = dir;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const used = new Set((journals.run(STARTS) as { file: string }[]).map(({ file }) => file));
    for (const file of readdirSync(dir)) if (!used.has(file)) rmSync(join(dir, file));
  }

  together(work: () => void): void {
    this.journals.together(work);
  }

  private text(project: string, kind: Kind, name = ''): string | null {
    const [row] = this.journals.run(READ, project, kind, name) as { value: string }[];
    return row?.value ?? null;
  }

  private read<T>(project: string, kind: Kind, name?: string): T | null {
    return JSON.parse(this.text(project, kind, name) ?? 'null');
  }

  private keep(project: string, kind: Kind, name: string, value: unknown): void {
    this.journals.run(KEEP_SYNCED, project, kind, name, JSON.stringify(value));
  }

  rows(): Map<string, SyncedRow> {
    const rows = this.journals.run(TALKS) as { project: string; value: string }[];
    return new Map(rows.map(({ project, value }) => [project, JSON.parse(value) as SyncedRow]));
  }

  row(project: string): SyncedRow | null {
    return this.read(project, 'talk');
  }

  change(project: string, change: Partial<SyncedRow>): void {
    const row = this.row(project);
    if (row && Object.entries(change).some(([name, value]) => row[name as keyof SyncedRow] !== value)) this.keep(project, 'talk', '', { ...row, ...change });
  }

  mark(project: string, account: number | undefined): Mark | undefined {
    const row = this.row(project);
    if (!row || row.account !== account) return 'device';
    if (row.refused && row.refused.format >= FORMAT) return row.refused.mark;
    return row.sent ? undefined : 'device';
  }

  begin(project: string, row: SyncedRow, start: string): void {
    this.together(() => {
      this.drop(project);
      this.keep(project, 'talk', '', row);
      this.journals.run(KEEP_SYNCED, project, 'start', '', start);
    });
  }

  saved(project: string): SavedRows | null {
    const start = this.text(project, 'start');
    if (start === null) return null;
    const changes = (this.journals.run(LIST, project, 'change') as { value: string }[]).map(({ value }) => value);
    return { start, state: this.text(project, 'state'), parts: this.text(project, 'parts'), changes };
  }

  timeOf(project: string): number {
    return this.read<{ time: number }>(project, 'state')?.time ?? 0;
  }

  store(project: string, { again, upto, rows }: Batch): void {
    if (again) this.journals.run(FORGET_CHANGES, project);
    else if (upto !== null) this.journals.run(`${FORGET_CHANGES} AND name <= ?`, project, upto);
    for (const [kind, name, value] of rows) this.journals.run(KEEP_SYNCED, project, kind, name, value);
  }

  base<T>(project: string, name: string): Base<T> | null {
    return this.read(project, 'base', name);
  }

  setBase<T>(project: string, name: string, base: Base<T>): void {
    this.keep(project, 'base', name, base);
  }

  files(project: string): Map<string, SyncedFile> {
    const rows = this.journals.run(LIST, project, 'file') as { name: string; value: string }[];
    return new Map(rows.map(({ name, value }) => [name, JSON.parse(value) as SyncedFile]));
  }

  setFile(project: string, name: string, file: SyncedFile | null): void {
    if (file) this.keep(project, 'file', name, file);
    else this.journals.run(REMOVE, project, 'file', name);
  }

  drop(project: string): void {
    this.journals.run('DELETE FROM synced WHERE project = ?', project);
  }
}
