import { unlinkSync } from 'node:fs';
import { apply, valid } from '../session/patch.ts';
import type { AppliedOp, Patch } from '../session/protocol.ts';
import { appendOwnFile, AUTHOR, readOwnFile } from './disk.ts';
import { operationOf } from './history.ts';

type Entry = { base?: string; applied: [string, number][]; patches: Patch[] };

export type Unwritten = { base: string; ops: Patch[][]; text: string; applied: [string, number][] };

export type EditJournal = {
  readonly failed: boolean;
  read(deck: string, fileWith: (text: string) => string | null): Unwritten | null;
  record(op: AppliedOp, text: string): void;
  taken(deck: string, text: string): void;
  written(deck: string, text: string): void;
  empty(): void;
};

export type EditJournals = {
  of(projectId: string): EditJournal;
  forget(projectId: string): void;
  rename(from: string, to: string): void;
  removeUnknown(known: string[], before: number): void;
};

function parsed(line: string): Entry | null {
  try {
    const entry = JSON.parse(line);
    return entry && Array.isArray(entry.applied) && Array.isArray(entry.patches) ? entry : null;
  } catch {
    return null;
  }
}

export class Journal implements EditJournal {
  private readonly file: string;
  private readonly log: (message: string) => void;
  private deck: string;
  private begun = false;
  failed = false;
  private applied = new Map<string, number>();

  constructor(file: string, deck: string, log: (message: string) => void) {
    this.file = file;
    this.deck = deck;
    this.log = log;
  }

  read(): Unwritten | null {
    let lines: string[];
    try {
      lines = readOwnFile(this.file).split('\n');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.log(`could not read ${this.file}: ${(e as Error).message}`);
      return null;
    }
    let found: Unwritten | null = null;
    for (const line of lines) {
      const entry = parsed(line);
      if (typeof entry?.base === 'string') {
        found = { base: entry.base, ops: [], text: entry.base, applied: [] };
        this.applied.clear();
      }
      if (!entry || !found || !valid(entry.patches, found.text.length)) continue;
      found.ops.push(entry.patches);
      found.text = apply(found.text, entry.patches);
      for (const [client, seq] of entry.applied) this.applied.set(client, seq);
    }
    if (!found) return null;
    this.begun = true;
    return { ...found, applied: [...this.applied] };
  }

  record(op: AppliedOp, text: string): void {
    if (op.author === AUTHOR) return;
    this.applied.set(op.client, op.seq);
    if (this.begun) this.append({ applied: [[op.client, op.seq]], patches: op.patches });
    else this.begin(text);
  }

  taken(deck: string, text: string): void {
    this.deck = deck;
    this.begin(text);
  }

  written(deck: string, text: string): void {
    this.deck = deck;
    if (deck === text) this.empty();
  }

  empty(): void {
    if (this.begun) {
      try {
        unlinkSync(this.file);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return;
      }
      this.begun = false;
    }
    this.applied.clear();
  }

  private begin(text: string): void {
    this.append({ base: this.deck, applied: [...this.applied], patches: operationOf(this.deck, text) });
  }

  private append(entry: Entry): void {
    try {
      appendOwnFile(this.file, `\n${JSON.stringify(entry)}`);
      this.begun = true;
      this.failed = false;
    } catch (e) {
      if (!this.failed) this.log(`could not write ${this.file}: ${(e as Error).message}`);
      this.begun = false;
      this.failed = true;
    }
  }
}
