import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, constants, copyFileSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { AUTHOR, readText } from '../src/edit/disk.ts';
import { operationOf } from '../src/edit/history.ts';
import type { EditJournal, EditJournals, Unwritten } from '../src/edit/journal.ts';
import { applyEach, checksum } from '../src/session/patch.ts';
import type { AppliedOp, Patch } from '../src/session/protocol.ts';

type Base = { file: string; sum: string };
type Step = { applied: string; patches: string; sum: string };
type Applied = [client: string, seq: number][];

export const SYNC = 'sync';
const DAMAGED = 11;
const NOT_READABLE = new Set([DAMAGED, 26]);
const DATABASE = 'journal.sqlite';
const BASE = /^[0-9a-f]{12}\.html$/;
const ASIDE = /-unreadable-\d+$/;
const ADD_STEP = 'INSERT INTO steps (project, n, at, applied, patches, sum) VALUES (?, ?, ?, ?, ?, ?)';
export const KEEP_SYNCED = 'INSERT OR REPLACE INTO synced (project, kind, name, value) VALUES (?, ?, ?, ?)';
const LAST_BEFORE = 'SELECT project FROM bases WHERE ? > (SELECT coalesce(max(at), 0) FROM steps WHERE steps.project = bases.project)';
const TABLES = `
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = FULL;
  PRAGMA fullfsync = ON;
  CREATE TABLE IF NOT EXISTS bases (project TEXT PRIMARY KEY, file TEXT NOT NULL, sum TEXT NOT NULL) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS steps (project TEXT NOT NULL, n INTEGER NOT NULL, at INTEGER NOT NULL, applied TEXT NOT NULL, patches TEXT NOT NULL, sum TEXT NOT NULL, PRIMARY KEY (project, n)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS synced (project TEXT NOT NULL, kind TEXT NOT NULL, name NOT NULL, value TEXT NOT NULL, PRIMARY KEY (project, kind, name));
`;

const IS_WINDOWS = process.platform === 'win32';

export function syncToDisk(path: string): void {
  if (IS_WINDOWS && statSync(path).isDirectory()) return;
  const fd = openSync(path, IS_WINDOWS ? 'r+' : 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function cloned(from: string, to: string): boolean {
  try {
    if (process.platform === 'darwin') execFileSync('/bin/cp', ['-c', from, to], { stdio: 'pipe' });
    else copyFileSync(from, to, constants.COPYFILE_FICLONE);
    return true;
  } catch {
    return false;
  }
}

const NO_JOURNAL: EditJournal = { failed: true, read: () => null, record() {}, taken() {}, written() {}, empty() {} };

export function openJournals(dir: string, log: (message: string) => void): EditJournals & { close(): void } {
  try {
    return new DeviceJournals(dir, log);
  } catch (e) {
    log(`the journal could not be opened, hence each change is written to index.html at once: ${(e as Error).message}`);
    return { of: () => NO_JOURNAL, forget() {}, rename() {}, removeUnknown() {}, close() {} };
  }
}

export class DeviceJournals implements EditJournals {
  readonly log: (message: string) => void;
  onEdit: (project: string, patches: Patch[]) => void = () => {};
  private readonly dir: string;
  private readonly database: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private readonly written = new Set<DeviceJournal>();
  private broken: Error | null = null;

  constructor(dir: string, log: (message: string) => void) {
    this.dir = dir;
    this.log = log;
    try {
      this.database = this.open();
    } catch (e) {
      if (!NOT_READABLE.has((e as { errcode?: number }).errcode ?? 0)) throw e;
      const aside = `${dir}-unreadable-${Date.now()}`;
      renameSync(dir, aside);
      log(`the journal could not be read, hence it was kept in ${aside} and a new journal begins: ${(e as Error).message}`);
      this.database = this.open();
      this.takeFrom(aside);
    }
  }

  private open(): DatabaseSync {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const database = new DatabaseSync(join(this.dir, DATABASE));
    try {
      database.exec(TABLES);
      const [{ quick_check: found }] = database.prepare('PRAGMA quick_check(1)').all() as { quick_check: string }[];
      if (found !== 'ok') throw Object.assign(new Error(found), { errcode: DAMAGED });
      const used = new Set((database.prepare('SELECT file FROM bases').all() as Base[]).map(({ file }) => file));
      for (const name of readdirSync(this.dir)) if (BASE.test(name) && !used.has(name)) rmSync(join(this.dir, name));
      return database;
    } catch (e) {
      database.close();
      throw e;
    }
  }

  private takeFrom(aside: string): void {
    let old: DatabaseSync | null = null;
    try {
      old = new DatabaseSync(join(aside, DATABASE), { readOnly: true });
      for (const { project, file, sum } of old.prepare('SELECT project, file, sum FROM bases').all() as (Base & { project: string })[])
        try {
          const steps = old.prepare('SELECT n, at, applied, patches, sum FROM steps WHERE project = ? ORDER BY n').all(project) as (Step & {
            n: number;
            at: number;
          })[];
          this.keep(file, readText(join(aside, file)).text, () => join(aside, file));
          this.together(() => {
            this.run('INSERT INTO bases (project, file, sum) VALUES (?, ?, ?)', project, file, sum);
            for (const step of steps) this.run(ADD_STEP, project, step.n, step.at, step.applied, step.patches, step.sum);
          });
        } catch (e) {
          this.log(`could not take the journal of ${project} into the new journal: ${(e as Error).message}`);
        }
      const synced = old.prepare('SELECT project, kind, name, value FROM synced').all() as { project: string; kind: string; name: string | number; value: string }[];
      this.together(() => {
        for (const { project, kind, name, value } of synced) this.run(KEEP_SYNCED, project, kind, name, value);
      });
    } catch {
    } finally {
      old?.close();
    }
  }

  run(sql: string, ...values: (string | number)[]): unknown[] {
    let statement = this.statements.get(sql);
    if (!statement) this.statements.set(sql, (statement = this.database.prepare(sql)));
    return statement.all(...values);
  }

  together(work: () => void): void {
    if (this.database.isTransaction) return this.inside(work);
    this.database.exec('BEGIN IMMEDIATE');
    try {
      work();
      if (this.broken) throw this.broken;
      this.database.exec('COMMIT');
    } catch (e) {
      if (this.database.isTransaction) this.database.exec('ROLLBACK');
      for (const journal of this.written) journal.undone();
      throw e;
    } finally {
      this.written.clear();
      this.broken = null;
    }
  }

  private inside(work: () => void): void {
    this.database.exec('SAVEPOINT inside');
    try {
      work();
    } catch (e) {
      if (this.database.isTransaction) this.database.exec('ROLLBACK TO inside');
      throw e;
    } finally {
      if (this.database.isTransaction) this.database.exec('RELEASE inside');
    }
  }

  wrote(journal: DeviceJournal, failed: Error | null): void {
    if (!this.database.isTransaction) return;
    this.written.add(journal);
    this.broken ??= failed;
  }

  textIn(file: string): string {
    return readText(join(this.dir, file)).text;
  }

  keep(file: string, text: string, fileWith: (text: string) => string | null): void {
    const to = join(this.dir, file);
    const from = fileWith(text);
    if (!from || !cloned(from, to) || fileWith(text) !== from) writeFileSync(to, text);
    syncToDisk(to);
    syncToDisk(this.dir);
  }

  remove(file: string): void {
    rmSync(join(this.dir, file), { force: true });
  }

  unwritten(): string[] {
    return (this.run('SELECT project FROM bases') as { project: string }[]).map(({ project }) => project);
  }

  of(projectId: string): EditJournal {
    return new DeviceJournal(this, projectId);
  }

  forget(projectId: string): void {
    const bases = this.run('SELECT file, sum FROM bases WHERE project = ?', projectId) as Base[];
    if (!bases.length) return;
    this.together(() => {
      this.run('DELETE FROM bases WHERE project = ?', projectId);
      this.run('DELETE FROM steps WHERE project = ?', projectId);
    });
    for (const { file } of bases) this.remove(file);
  }

  rename(from: string, to: string): void {
    this.together(() => this.give(from, to));
  }

  give(from: string, to: string): void {
    for (const table of ['bases', 'steps']) this.run(`UPDATE ${table} SET project = ? WHERE project = ?`, to, from);
  }

  removeUnknown(known: string[], before: number): void {
    const kept = new Set(known);
    for (const { project } of this.run(LAST_BEFORE, before) as { project: string }[]) if (!kept.has(project.replace(ASIDE, ''))) this.forget(project);
  }

  close(): void {
    this.database.close();
  }
}

class DeviceJournal implements EditJournal {
  failed = false;
  private readonly journals: DeviceJournals;
  private readonly project: string;
  private deck = '';
  private fileWith: (text: string) => string | null = () => null;
  private stored = false;
  private steps = 0;
  private readonly applied = new Map<string, number>();

  constructor(journals: DeviceJournals, project: string) {
    this.journals = journals;
    this.project = project;
  }

  read(deck: string, fileWith: (text: string) => string | null): Unwritten | null {
    this.deck = deck;
    this.fileWith = fileWith;
    try {
      const [base] = this.journals.run('SELECT file, sum FROM bases WHERE project = ?', this.project) as Base[];
      if (!base) return null;
      const steps = this.journals.run('SELECT applied, patches, sum FROM steps WHERE project = ? ORDER BY n', this.project) as Step[];
      const sums = [base.sum, ...steps.map((step) => step.sum)];
      const at = sums.lastIndexOf(checksum(deck));
      const from = at < 0 ? this.journals.textIn(base.file) : deck;
      if (at < 0 && checksum(from) !== base.sum) throw new Error(`${base.file} was changed`);
      const ops = steps.slice(Math.max(at, 0)).map((step) => JSON.parse(step.patches) as Patch[]);
      const text = applyEach(from, ops);
      if (checksum(text) !== sums.at(-1)) throw new Error('its changes do not lead to the last text');
      for (const step of steps) for (const [client, seq] of JSON.parse(step.applied) as Applied) this.applied.set(client, seq);
      this.steps = steps.length;
      this.stored = true;
      return { base: from, ops: [operationOf(from, text)], text, applied: [...this.applied] };
    } catch (e) {
      this.journals.log(`could not read the journal of ${this.project}: ${(e as Error).message}`);
      return null;
    }
  }

  record(op: AppliedOp, text: string): void {
    const edited = () => {
      if (op.client !== SYNC) this.journals.onEdit(this.project, op.patches);
    };
    if (op.client === AUTHOR) return this.attempt(edited);
    this.applied.set(op.client, op.seq);
    this.attempt(() => {
      if (!this.steps) return this.begin(text, op.sum, edited);
      this.journals.together(() => {
        this.append([[op.client, op.seq]], op.patches, op.sum);
        edited();
      });
    });
  }

  taken(deck: string, text: string): void {
    this.deck = deck;
    this.attempt(() => this.begin(text, checksum(text)));
  }

  written(deck: string, text: string): void {
    if (deck === text) {
      this.deck = deck;
      this.empty();
    } else this.taken(deck, text);
  }

  empty(): void {
    this.steps = 0;
    this.applied.clear();
    if (!this.stored) return;
    try {
      this.journals.forget(this.project);
      this.stored = false;
    } catch (e) {
      this.journals.log(`could not empty the journal of ${this.project}: ${(e as Error).message}`);
    }
  }

  private begin(text: string, sum: string, edited = () => {}): void {
    const before = this.journals.run('SELECT file, sum FROM bases WHERE project = ?', this.project) as Base[];
    const aside = before.length && !this.stored ? `${this.project}-unreadable-${Date.now()}` : null;
    const file = `${randomBytes(6).toString('hex')}.html`;
    try {
      this.journals.keep(file, this.deck, this.fileWith);
      this.journals.together(() => {
        if (aside) this.journals.give(this.project, aside);
        this.journals.run('DELETE FROM steps WHERE project = ?', this.project);
        this.journals.run('INSERT OR REPLACE INTO bases (project, file, sum) VALUES (?, ?, ?)', this.project, file, checksum(this.deck));
        this.steps = 0;
        this.append([...this.applied], operationOf(this.deck, text), sum);
        edited();
      });
    } catch (e) {
      this.journals.remove(file);
      throw e;
    }
    this.stored = true;
    if (aside) this.journals.log(`the changes that could not be read were kept in the journal as ${aside}`);
    else for (const base of before) this.journals.remove(base.file);
  }

  private append(applied: Applied, patches: Patch[], sum: string): void {
    const n = this.steps + 1;
    this.journals.run(ADD_STEP, this.project, n, Date.now(), JSON.stringify(applied), JSON.stringify(patches), sum);
    this.steps = n;
  }

  undone(): void {
    this.steps = 0;
    this.failed = true;
  }

  private attempt(work: () => void): void {
    try {
      work();
      this.failed = false;
      this.journals.wrote(this, null);
    } catch (e) {
      if (!this.failed) this.journals.log(`could not write the journal of ${this.project}: ${(e as Error).message}`);
      this.undone();
      this.journals.wrote(this, e as Error);
    }
  }
}
