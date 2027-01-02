import { closeSync, constants, copyFileSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, watch, writeFileSync, type FSWatcher, type Stats } from 'node:fs';
import { access, open, readFile, realpath, rename, stat } from 'node:fs/promises';
import { isUtf8 } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import type { Authority, DeckCheck } from '../session/authority.ts';
import { apply, diff, mergePatches, type Patch } from '../session/patch.ts';
import { BUDGET, EarlierTexts } from './earlier.ts';
import { reasonOf } from './http.ts';

export const AUTHOR = 'file';
const QUIET = 250;
const LATEST = 1000;
const POLL = 500;
const STABLE = 300;
const SETTLE = 2000;
const SETTLE_EMPTY = 5000;
const SETTLE_AT_STOP = 7000;
const REFUSALS = 2;
const FILES_PER_DECK = 3;
const READ_LEAST = 64 * 1024;

export class NotUtf8 extends Error {}

export function decode(bytes: Buffer): { text: string; bom: boolean } {
  const text = bytes.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(bytes)) throw new NotUtf8('the file is not valid UTF-8');
  return text.charCodeAt(0) === 0xfeff ? { text: text.slice(1), bom: true } : { text, bom: false };
}

const encode = (text: string, bom: boolean) => Buffer.from(bom ? `﻿${text}` : text, 'utf8');

const endsHtml = (text: string | Buffer) => /<\/html>\s*$/i.test(typeof text === 'string' ? text.slice(-256) : text.subarray(-256).toString('latin1'));

export const hasConflict = (text: string) => /^<{7}(?: |\r?$)/m.test(text) && /^={7}\r?$/m.test(text) && /^>{7}(?: |\r?$)/m.test(text);
const CONFLICT = 'index.html contains the conflict markers of git. The session keeps the last text without them, and takes the file again once they are resolved';

export const signature = (s: Stats) => `${s.size}:${s.mtimeMs}:${s.ino}`;

const modeOf = (s: Stats) => (process.platform === 'win32' ? null : s.mode & 0o7777);

const RETRY = new Set(['EPERM', 'EBUSY', 'EACCES']);

export async function renameRetried(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (e) {
      if (attempt >= 20 || !RETRY.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
      await new Promise((done) => setTimeout(done, 10 * (attempt + 1)));
    }
  }
}

export function renameRetriedSync(from: string, to: string, tries = 21): void {
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; ; attempt++) {
    try {
      return renameSync(from, to);
    } catch (e) {
      if (attempt + 1 >= tries || !RETRY.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
      Atomics.wait(wait, 0, 0, 10 * (attempt + 1));
    }
  }
}

const O_NOFOLLOW_ANY = 0x20000000;
export const NO_FOLLOW = process.platform === 'darwin' ? O_NOFOLLOW_ANY : (constants.O_NOFOLLOW ?? 0);

const linked = (file: string) => Object.assign(new Error(`${file} is a symbolic link`), { code: 'ELOOP' });

export function openOwnSync(file: string, flags: number, noFollow = NO_FOLLOW): number {
  if (noFollow) return openSync(file, flags | noFollow, 0o644);
  for (let attempt = 0; ; attempt++) {
    let before;
    try {
      before = lstatSync(file, { bigint: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || !(flags & constants.O_CREAT)) throw e;
      try {
        return openSync(file, flags | constants.O_EXCL, 0o644);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || attempt >= 3) throw e;
        continue;
      }
    }
    if (before.isSymbolicLink()) throw linked(file);
    let fd;
    try {
      fd = openSync(file, flags & ~constants.O_CREAT, 0o644);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || !(flags & constants.O_CREAT) || attempt >= 3) throw e;
      continue;
    }
    const after = fstatSync(fd, { bigint: true });
    if (after.ino === before.ino && after.dev === before.dev) return fd;
    closeSync(fd);
    if (attempt >= 3) throw linked(file);
  }
}

export function readOwnFile(file: string): string {
  const fd = openOwnSync(file, constants.O_RDONLY);
  try {
    if (!fstatSync(fd).isFile()) throw Object.assign(new Error(`${file} is not a file`), { code: 'EISDIR' });
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

export function appendOwnFile(file: string, data: string): void {
  const fd = openOwnSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT);
  try {
    writeFileSync(fd, data);
  } finally {
    closeSync(fd);
  }
}

export function setAsideSync(file: string, aside: string, move = true): boolean {
  if (move) {
    try {
      renameRetriedSync(file, aside);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return true;
    }
  }
  try {
    copyFileSync(file, aside, constants.COPYFILE_EXCL);
    return true;
  } catch {
    return false;
  }
}

type Step = { stat: string } | { resolve: string } | { read: string } | { write: string; bytes: Buffer; mode: number | null } | { syncFolder: string } | { refused: string } | { sleep: number };
type Task<T = void> = Generator<Step, T, any>;

const missing = (e: NodeJS.ErrnoException) => {
  if (e.code === 'ENOENT') return null;
  throw e;
};

function perform(step: Step): Promise<unknown> {
  if ('sleep' in step) return new Promise((done) => setTimeout(done, step.sleep));
  if ('stat' in step) return stat(step.stat).catch(missing);
  if ('resolve' in step) return realpath(step.resolve).catch(() => step.resolve);
  if ('read' in step) return readFile(step.read);
  if ('syncFolder' in step) return syncFolder(step.syncFolder);
  if ('refused' in step) return refused(step.refused);
  return writeSynced(step.write, step.bytes, step.mode);
}

async function refused(file: string): Promise<NodeJS.ErrnoException | null> {
  try {
    await access(file);
    await access(dirname(file), constants.W_OK);
    return null;
  } catch (e) {
    return e as NodeJS.ErrnoException;
  }
}

async function writeSynced(file: string, bytes: Buffer, mode: number | null): Promise<void> {
  const handle = await open(file, 'w');
  try {
    await handle.writeFile(bytes);
    if (mode !== null) await handle.chmod(mode);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function syncFolder(dir: string): Promise<void> {
  if (process.platform === 'win32') return;
  try {
    const handle = await open(dir, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {}
}

function removeQuietly(file: string): void {
  try {
    unlinkSync(file);
  } catch {}
}

export type WriteError = { message: string; code?: string; unwritten: number };

export type DiskOptions = {
  log?: (message: string) => void;
  onWriteError?: (error: WriteError | null) => void;
  onWritten?: (n: number, text: string) => void;
  onTaken?: (text: string) => void;
  onPoll?: () => void;
  quiet?: number;
  latest?: number;
  poll?: number;
  stable?: number;
  partial?: number;
  budget?: number;
};

export class Disk {
  readonly file: string;
  private target: string;
  private mode: number | null = null;
  bom: boolean;
  private authority: Authority;
  private known = '';
  private same = '';
  private written: string;
  private taken: string | null = null;
  private conflict: string | null = null;
  private writtenN: number;
  private failures = 0;
  private refusals = 0;
  private retryAt = 0;
  private earlier: EarlierTexts;
  private firstUnwritten: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private poller: ReturnType<typeof setInterval> | null = null;
  private watcher: FSWatcher | null = null;
  private watchTimer: ReturnType<typeof setTimeout> | null = null;
  private busy: Promise<void> | null = null;
  private stopped = false;
  private stopping: Promise<number> | null = null;
  private log: (message: string) => void;
  private onWriteError: (error: WriteError | null) => void;
  private onWritten: (n: number, text: string) => void;
  private onTaken: (text: string) => void;
  private onPoll: () => void;
  private timing: { quiet: number; latest: number; poll: number; stable: number; partial: number; budget: number };

  constructor(file: string, authority: Authority, bom: boolean, options: DiskOptions = {}) {
    this.file = file;
    this.authority = authority;
    this.bom = bom;
    this.written = authority.text;
    this.writtenN = authority.n;
    this.log = options.log ?? (() => {});
    this.onWriteError = options.onWriteError ?? (() => {});
    this.onWritten = options.onWritten ?? (() => {});
    this.onTaken = options.onTaken ?? (() => {});
    this.onPoll = options.onPoll ?? (() => {});
    this.timing = {
      quiet: options.quiet ?? QUIET,
      latest: options.latest ?? LATEST,
      poll: options.poll ?? POLL,
      stable: options.stable ?? STABLE,
      partial: options.partial ?? SETTLE,
      budget: options.budget ?? BUDGET,
    };
    this.earlier = new EarlierTexts(authority.text);
    try {
      this.target = realpathSync(file);
    } catch {
      this.target = file;
    }
    try {
      const info = statSync(this.target);
      this.known = this.same = signature(info);
      this.mode = modeOf(info);
    } catch {}
    const dir = dirname(this.target), prefix = `.${basename(this.target)}.`;
    try {
      for (const name of readdirSync(dir)) {
        if (name.startsWith(prefix) && /^[0-9a-f]{12}\.tmp$/.test(name.slice(prefix.length))) removeQuietly(join(dir, name));
      }
    } catch {}
    authority.observe(() => this.schedule());
  }

  recover(base: string, ops: Patch[][]): void {
    this.earlier = new EarlierTexts(base);
    this.written = base;
    this.writtenN = -1;
    this.known = this.same = '';
    let text = base;
    for (const patches of ops) this.earlier.remember((text = apply(text, patches)));
    this.schedule();
  }

  fileWith(text: string): string | null {
    const now = statSync(this.target, { throwIfNoEntry: false });
    return now && signature(now) === this.same && text === this.written ? this.target : null;
  }

  start(): void {
    const base = basename(this.target);
    try {
      this.watcher = watch(dirname(this.target), (_ev, name) => {
        if (this.stopped) return;
        if (name && String(name) !== base) return;
        if (this.watchTimer) clearTimeout(this.watchTimer);
        this.watchTimer = setTimeout(() => {
          this.watchTimer = null;
          void this.exclusive(() => this.check(Infinity));
        }, 25);
      });
      this.watcher.on('error', () => {
        this.watcher?.close();
        this.watcher = null;
      });
    } catch {
      this.watcher = null;
    }
    this.poller = setInterval(() => {
      void this.exclusive(() => this.look());
      this.onPoll();
    }, this.timing.poll);
  }

  schedule(): void {
    if (this.stopped) return;
    const now = performance.now();
    this.firstUnwritten ??= now;
    if (this.timer) clearTimeout(this.timer);
    const wait = Math.max(0, Math.min(this.timing.quiet, this.firstUnwritten + this.timing.latest - now), this.retryAt - now);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.exclusive(() => this.write());
    }, wait);
  }

  stop(): Promise<number> {
    return (this.stopping ??= (async () => {
      this.stopped = true;
      if (this.timer) clearTimeout(this.timer);
      if (this.watchTimer) clearTimeout(this.watchTimer);
      if (this.poller) clearInterval(this.poller);
      if (this.watcher) {
        this.watcher.close();
        this.watcher = null;
      }
      try {
        await this.drive(this.write(SETTLE_AT_STOP), true);
      } catch (e) {
        this.log(`could not write ${this.file}: ${(e as Error).message}`);
      }
      const unwritten = this.authority.n - this.writtenN;
      if (unwritten) this.log(`${unwritten} operations are not written into ${this.file}`);
      return unwritten;
    })());
  }

  async idle(): Promise<void> {
    while (this.busy) await this.busy;
  }

  async flush(): Promise<boolean> {
    const target = this.authority.n;
    if (this.stopped) return this.writtenN >= target;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.exclusive(() => this.write());
    return this.writtenN >= target;
  }

  async nudge(): Promise<void> {
    if (this.stopped) return;
    await this.exclusive(() => this.check(Infinity));
  }

  private async exclusive(task: () => Task<unknown>): Promise<void> {
    while (this.busy) await this.busy;
    if (this.stopped) return;
    const run = this.drive(task()).catch((e) => this.log(String(e?.message ?? e)));
    this.busy = run.finally(() => {
      this.busy = null;
    });
    await this.busy;
  }

  private async drive(task: Task<unknown>, last = false): Promise<void> {
    let next = task.next();
    while (!next.done) {
      let value: unknown, failed = false;
      try {
        value = await perform(next.value);
      } catch (e) {
        [value, failed] = [e, true];
      }
      if (this.stopped && !last) return void task.return(undefined);
      next = failed ? task.throw(value) : task.next(value);
    }
  }

  private tmpName(): string {
    return join(dirname(this.target), `.${basename(this.target)}.${randomBytes(6).toString('hex')}.tmp`);
  }

  private *write(limit = Infinity): Task {
    this.firstUnwritten = null;
    for (let tries = 0; tries < 5; tries++) {
      if (!(yield* this.check(limit))) {
        this.log(`${this.file} is still being written by another program, and the edit command does not write it`);
        return;
      }
      if ((yield* this.put()) !== 'changed') return;
    }
    this.schedule();
  }

  private *look(): Task {
    yield* this.check(Infinity);
    const error: NodeJS.ErrnoException | null = yield { refused: this.target };
    if (error) {
      if (++this.refusals === REFUSALS) this.fail(error);
    } else if (this.refusals) {
      const wasTold = this.refusals >= REFUSALS;
      this.refusals = this.retryAt = 0;
      if (this.failures) this.schedule();
      else if (wasTold && this.conflict === null) this.onWriteError(null);
    }
  }

  private fail(e: NodeJS.ErrnoException): void {
    this.onWriteError({ message: reasonOf(e), code: e.code, unwritten: this.authority.n - this.writtenN });
  }

  private *put(): Task<'changed' | void> {
    const text = this.authority.text, n = this.authority.n;
    if (this.conflict) return;
    if (text === this.written) {
      this.writtenN = n;
      this.onWritten(n, text);
      return;
    }
    const tmp = this.tmpName();
    let renamed = false, made: Stats;
    try {
      yield { write: tmp, bytes: encode(text, this.bom), mode: this.mode };
      made = yield { stat: tmp };
      for (let attempt = 0; !renamed; attempt++) {
        const now = statSync(this.target, { throwIfNoEntry: false });
        if ((now ? signature(now) : '') !== this.known) return 'changed';
        try {
          renameSync(tmp, this.target);
          renamed = true;
        } catch (e) {
          if (attempt >= 20 || !RETRY.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
          yield { sleep: 10 * (attempt + 1) };
        }
      }
    } catch (e) {
      const message = (e as Error).message;
      this.log(`could not write ${this.file}${this.stopped ? '' : ', trying again'}: ${message}`);
      this.failures++;
      this.retryAt = performance.now() + Math.min(5000, this.timing.quiet * 2 ** this.failures);
      this.fail(e as NodeJS.ErrnoException);
      this.schedule();
      return;
    } finally {
      if (!renamed) removeQuietly(tmp);
    }
    this.written = text;
    this.known = this.same = signature(made!);
    this.earlier.remember(text);
    yield { syncFolder: dirname(this.target) };
    this.writtenN = n;
    this.onWritten(n, text);
    if (this.failures || this.refusals) {
      this.failures = this.refusals = this.retryAt = 0;
      this.onWriteError(null);
    }
  }

  private refused(info: Stats): boolean {
    try {
      this.authority.check(info.size);
      return false;
    } catch (e) {
      this.log(`the change of ${this.file} was not taken: ${(e as Error).message}`);
      this.known = signature(info);
      this.written = '';
      this.schedule();
      return true;
    }
  }

  private *check(limit: number): Task<boolean> {
    const target: string = yield { resolve: this.file };
    if (target !== this.target) [this.target, this.known] = [target, ''];
    const info: Stats | null = yield { stat: this.target };
    if (!info) {
      this.known = '';
      return true;
    }
    this.mode = modeOf(info);
    let sig = signature(info);
    if (sig === this.known || this.refused(info)) return true;
    let bytes: Buffer = yield { read: this.target };
    const { stable, partial } = this.timing;
    const before = Buffer.byteLength(this.written), ended = endsHtml(this.written), started = performance.now();
    let since = started, told = false;
    for (;;) {
      const wait = bytes.length === 0 ? SETTLE_EMPTY : bytes.length * 2 < before || !isUtf8(bytes) || (ended && !endsHtml(bytes)) ? partial : stable;
      if (wait > stable && !told) {
        this.log(`${this.file} looks partly written, and the edit command waits until it has not changed for ${wait / 1000} s`);
        told = true;
      }
      if (performance.now() - started > limit) return false;
      yield { sleep: Math.min(100, Math.ceil(wait / 3)) };
      const now: Stats | null = yield { stat: this.target };
      if (!now) {
        this.known = '';
        return true;
      }
      if (signature(now) !== sig) {
        if (this.refused(now)) return true;
        [sig, since] = [signature(now), performance.now()];
        bytes = yield { read: this.target };
      } else if (performance.now() - since >= wait) {
        const again: Buffer = yield { read: this.target };
        if (again.equals(bytes)) break;
        [bytes, since] = [again, performance.now()];
      }
    }
    let read: { text: string; bom: boolean };
    try {
      read = decode(bytes);
    } catch {
      this.log(`${this.file} was changed into a file that is not valid UTF-8, and the change is left out`);
      this.known = sig;
      return true;
    }
    if (hasConflict(read.text) && !hasConflict(this.written)) {
      if (this.conflict === null) this.log(`${this.file} contains the conflict markers of git, hence it is not taken, and the edits of the session are written into it once the markers are gone`);
      this.conflict = this.known = sig;
      this.onWriteError({ message: CONFLICT, unwritten: this.authority.n - this.writtenN });
      return true;
    }
    if (this.conflict !== null) {
      this.conflict = null;
      if (!this.failures && this.refusals < REFUSALS) this.onWriteError(null);
    }
    if (read.text === this.written && read.bom === this.bom) {
      this.known = this.same = sig;
      return true;
    }
    try {
      yield* this.merge(read.text);
    } catch (e) {
      this.log(`the change of ${this.file} was not taken: ${(e as Error).message}`);
    }
    this.known = this.same = sig;
    this.bom = read.bom;
    this.written = this.taken = read.text;
    if (this.authority.text === read.text) this.onWritten((this.writtenN = this.authority.n), read.text);
    else {
      this.onTaken(read.text);
      this.schedule();
    }
    return true;
  }

  private *merge(theirs: string): Task {
    if (theirs !== this.authority.text) {
      this.authority.check(theirs, this.authority.text);
      const base = this.taken !== null && theirs.startsWith(this.taken) ? this.taken : yield* this.nearest(theirs);
      if (base === theirs) this.log(`${this.file} was written with an earlier text of the session, and the edit command keeps the newer edits and writes them back`);
      const current = this.authority.text;
      const file = diff(base, theirs);
      const session = diff(base, current);
      const merged = apply(base, mergePatches(session, file, 'ours').patches);
      const patches = diff(current, merged);
      if (patches.length) this.authority.enter(patches, AUTHOR);
    }
    this.earlier.take(theirs);
  }

  private *nearest(theirs: string): Task<string> {
    const { budget } = this.timing;
    const { text, cut } = yield* this.earlier.nearest(theirs, budget);
    if (cut) this.log(`the search for the text that another program changed into ${this.file} was cut after ${budget / 1000} s, and the change is merged on the nearest text found by then`);
    return text;
  }
}

export function readChecked(file: string, check?: DeckCheck, flags = constants.O_RDONLY): Buffer {
  const fd = openSync(file, flags);
  try {
    check?.(fstatSync(fd).size);
    const bytes = readFileSync(fd);
    check?.(bytes.toString('utf8'));
    return bytes;
  } finally {
    closeSync(fd);
  }
}

export function meterOf(check?: DeckCheck): (bytes: number) => number {
  let total = 0;
  return (bytes) => {
    const counted = Math.max(bytes, READ_LEAST);
    check?.((total += counted) / FILES_PER_DECK);
    return counted;
  };
}

export const readText = (file: string, check?: DeckCheck): { text: string; bom: boolean } => decode(readChecked(file, check));
