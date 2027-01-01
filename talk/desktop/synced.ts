import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Mark } from '../app/web/src/desktop-labels.ts';
import type { AppliedOp, Patch } from '../src/session/protocol.ts';
import type { Aside } from '../src/sync/device.ts';
import { composed } from '../src/sync/patches.ts';
import { FORMAT } from '../src/sync/protocol.ts';
import { KEEP_SYNCED, type DeviceJournals } from './journal.ts';
import type { Batch, KeptAside, Kind, SavedRows } from './sync-calls.ts';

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
export type StoredAside = Aside & { id: string; time: number };

const READ = 'SELECT value FROM synced WHERE project = ? AND kind = ? AND name = ?';
const LIST = 'SELECT name, value FROM synced WHERE project = ? AND kind = ? ORDER BY name';
const REMOVE = 'DELETE FROM synced WHERE project = ? AND kind = ? AND name = ?';
const TALKS = "SELECT project, value FROM synced WHERE kind = 'talk'";
const PROJECTS = 'SELECT DISTINCT project FROM synced';
const FILES = "SELECT json_extract(value, '$.file') AS file FROM synced WHERE kind IN ('start', 'aside')";
const FORGET = 'DELETE FROM synced WHERE project = ? AND kind = ?';
const UNSENT = "SELECT DISTINCT project FROM synced WHERE kind IN ('edit', 'unsent')";
const ADD_EDIT = `INSERT INTO synced (project, kind, name, value)
  SELECT ?1, 'edit', coalesce((SELECT max(name) FROM synced WHERE project = ?1 AND kind = 'edit'), 0) + 1, ?2
  WHERE EXISTS (SELECT 1 FROM synced WHERE project = ?1 AND kind = 'talk') RETURNING name`;
const EDITS = 256;

export class SyncedTalks {
  readonly dir: string;
  private readonly journals: DeviceJournals;

  constructor(journals: DeviceJournals, dir: string) {
    this.journals = journals;
    this.dir = dir;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const used = new Set((journals.run(FILES) as { file: string }[]).map(({ file }) => file));
    for (const file of readdirSync(dir)) if (!used.has(file)) rmSync(join(dir, file));
    journals.onEdit = (project, patches) => this.addEdit(project, patches);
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

  private list(project: string, kind: Kind): { name: string; value: string }[] {
    return this.journals.run(LIST, project, kind) as { name: string; value: string }[];
  }

  projects(): string[] {
    return (this.journals.run(PROJECTS) as { project: string }[]).map(({ project }) => project);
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

  mark(project: string, account: number | undefined, isReached: boolean): Mark | undefined {
    const row = this.row(project);
    if (!row || row.account !== account) return 'device';
    if (row.refused && row.refused.format >= FORMAT) return row.refused.mark;
    return row.sent && (isReached || !this.isUnsent(project)) ? undefined : 'device';
  }

  isUnsent(project: string): boolean {
    return this.journals.run(`${UNSENT} AND project = ?`, project).length > 0;
  }

  unsent(): string[] {
    return (this.journals.run(UNSENT) as { project: string }[]).map(({ project }) => project);
  }

  edits(project: string): Patch[] {
    return composed(this.list(project, 'edit').map(({ value }) => JSON.parse(value) as Patch[]));
  }

  private addEdit(project: string, patches: Patch[]): void {
    const [row] = this.journals.run(ADD_EDIT, project, JSON.stringify(patches)) as { name: number }[];
    if (!row || row.name % EDITS) return;
    const all = this.edits(project);
    this.together(() => {
      this.journals.run(FORGET, project, 'edit');
      this.journals.run(KEEP_SYNCED, project, 'edit', row.name, JSON.stringify(all));
    });
  }

  begin(project: string, row: SyncedRow, start: string, since: AppliedOp[] = []): void {
    this.together(() => {
      this.drop(project);
      this.keep(project, 'talk', '', row);
      this.journals.run(KEEP_SYNCED, project, 'start', '', start);
      for (const { patches } of since) this.addEdit(project, patches);
    });
  }

  saved(project: string): SavedRows | null {
    const start = this.text(project, 'start');
    if (start === null) return null;
    const [state, unsent, parts] = (['state', 'unsent', 'parts'] as const).map((kind) => this.text(project, kind));
    return { start, state, unsent, parts, changes: this.list(project, 'change').map(({ value }) => value) };
  }

  timeOf(project: string): number {
    return this.read<{ time: number }>(project, 'state')?.time ?? 0;
  }

  store(project: string, { again, upto, rows }: Batch): void {
    this.journals.run(FORGET, project, 'edit');
    if (again) this.journals.run(FORGET, project, 'change');
    else this.journals.run(`${FORGET} AND name <= ?`, project, 'change', upto);
    for (const [kind, name, value] of rows)
      if (value === null) this.journals.run(REMOVE, project, kind, name);
      else this.journals.run(KEEP_SYNCED, project, kind, name, value);
  }

  asides(project: string): StoredAside[] {
    return this.list(project, 'aside').map(({ name, value }) => {
      const { file, time } = JSON.parse(value) as KeptAside;
      return { id: name, time, ...(JSON.parse(readFileSync(join(this.dir, file), 'utf8')) as Aside) };
    });
  }

  removeAside(project: string, id: string): void {
    const kept = this.read<KeptAside>(project, 'aside', id);
    this.journals.run(REMOVE, project, 'aside', id);
    if (kept) rmSync(join(this.dir, kept.file), { force: true });
  }

  base<T>(project: string, name: string): Base<T> | null {
    return this.read(project, 'base', name);
  }

  setBase<T>(project: string, name: string, base: Base<T>): void {
    this.keep(project, 'base', name, base);
  }

  files(project: string): Map<string, SyncedFile> {
    return new Map(this.list(project, 'file').map(({ name, value }) => [name, JSON.parse(value) as SyncedFile]));
  }

  setFile(project: string, name: string, file: SyncedFile | null): void {
    if (file) this.keep(project, 'file', name, file);
    else this.journals.run(REMOVE, project, 'file', name);
  }

  drop(project: string): void {
    this.journals.run("DELETE FROM synced WHERE project = ? AND kind <> 'aside'", project);
  }

  forget(project: string): void {
    for (const { name } of this.list(project, 'aside')) this.removeAside(project, name);
    this.drop(project);
  }
}
