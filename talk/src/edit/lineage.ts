import { randomBytes } from 'node:crypto';
import { unlinkSync, writeFileSync } from 'node:fs';
import { apply, checksum, diff } from '../session/patch.ts';
import { formatVersion, parseVersion, PAST_MAX, type Patch, type Version } from '../session/protocol.ts';
import { Replica } from '../session/replica.ts';
import { appendOwnFile, readOwnFile, renameRetriedSync } from './disk.ts';

type Entry = { v: Version; sum?: string };

export type Fork = { v: Version; text: string };

const ENTRIES = 10_000;

export function isEarlier(file: string, text: string): boolean {
  const sums = read(file).flatMap((e) => e.sum ?? []);
  return sums.slice(0, -1).includes(checksum(text)) && sums[sums.length - 1] !== checksum(text);
}

export function merged(from: Version, base: string, mine: string, theirs: string): string {
  const replica = new Replica('', base, from);
  replica.edit(mine);
  replica.resync(theirs, from);
  return replica.mine;
}

function read(file: string): Entry[] {
  let lines: string[];
  try {
    lines = readOwnFile(file).split('\n');
  } catch {
    return [];
  }
  return lines.slice(-ENTRIES).flatMap((line) => {
    try {
      const { v, sum } = JSON.parse(line) as Entry;
      return parseVersion(v) ? [{ v, sum }] : [];
    } catch {
      return [];
    }
  });
}

const within = (v: Version, last: Version): boolean => {
  const a = parseVersion(v)!,
    b = parseVersion(last)!;
  return a.epoch === b.epoch && a.n <= b.n;
};

const lineOf = (entry: Entry): string => `${JSON.stringify(entry)}\n`;

export class Lineage {
  private readonly file: string;
  private readonly log: (message: string) => void;
  private readonly epoch: string;
  private readonly last = new Map<string, number>();
  private readonly texts = new Map<Version, string>();
  private sent: { v: Version; patches: Patch[] }[] = [];
  private failed = false;

  constructor(file: string, v: Version, text: string, shared: string, log: (message: string) => void, recovered = false) {
    this.file = file;
    this.log = log;
    this.epoch = parseVersion(v)!.epoch;
    const sum = checksum(text);
    const entries = read(file);
    const at = recovered ? -1 : entries.map((e) => e.sum).lastIndexOf(sum);
    if (at >= 0) entries.length = at + 1;
    for (const e of entries) this.reach(e.v);
    for (let i = at; i >= 0 && entries[i].sum === sum; i--) this.texts.set(entries[i].v, shared);
    this.last.set(this.epoch, Infinity);
    this.attempt(() => {
      const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
      try {
        writeFileSync(tmp, [...entries, { v, sum }].map(lineOf).join(''));
        renameRetriedSync(tmp, file);
      } catch (e) {
        try {
          unlinkSync(tmp);
        } catch {}
        throw e;
      }
    });
  }

  get past(): Version[] {
    return [...this.last]
      .filter(([epoch]) => epoch !== this.epoch)
      .map(([epoch, n]) => formatVersion(epoch, n))
      .slice(1 - PAST_MAX);
  }

  knows(v: Version): boolean {
    const at = parseVersion(v);
    return !!at && at.n <= (this.last.get(at.epoch) ?? -1);
  }

  fork(past: Version[]): Fork | null {
    for (const version of [...past].reverse()) {
      const { epoch, n } = parseVersion(version)!;
      const last = this.last.get(epoch);
      if (last === undefined) continue;
      const v = formatVersion(epoch, Math.min(n, last));
      const text = this.texts.get(v);
      if (text === undefined) return null;
      const seen = this.sent.filter((s) => within(s.v, past[past.length - 1]));
      return {
        v,
        text: seen.reduce((all, s) => merged(v, text, apply(text, s.patches), all), text),
      };
    }
    return null;
  }

  learn(past: Version[], text: string, fork: Version, op?: { v: Version; patches: Patch[] }): void {
    const v = past[past.length - 1],
      before = this.texts.get(fork)!;
    if (v !== fork) {
      this.sent = this.sent
        .filter((s) => !within(s.v, v))
        .map((s) => ({
          v: s.v,
          patches: diff(text, merged(v, before, apply(before, s.patches), text)),
        }));
    }
    if (op) this.sent.push(op);
    const fresh = past.filter((v) => !this.knows(v));
    for (const v of fresh) this.reach(v);
    this.texts.set(v, text);
    this.append(fresh.map((v) => ({ v })));
  }

  written(v: Version, text: string): void {
    this.append([{ v, sum: checksum(text) }]);
  }

  private reach(v: Version): void {
    const { epoch, n } = parseVersion(v)!;
    this.last.set(epoch, Math.max(n, this.last.get(epoch) ?? 0));
  }

  private append(entries: Entry[]): void {
    this.attempt(() => appendOwnFile(this.file, entries.map(lineOf).join('')));
  }

  private attempt(write: () => void): void {
    try {
      write();
      this.failed = false;
    } catch (e) {
      if (!this.failed) this.log(`could not write ${this.file}: ${(e as Error).message}`);
      this.failed = true;
    }
  }
}
