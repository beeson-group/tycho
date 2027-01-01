import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { open, rm, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parentPort, receiveMessageOnPort, workerData, type MessagePort } from 'node:worker_threads';
import { operationOf } from '../src/edit/history.ts';
import { shift, type Patch } from '../src/session/patch.ts';
import type { Version } from '../src/session/protocol.ts';
import { areValid, compose, shiftWhole } from '../src/sync/patches.ts';
import { PersonKey, TalkKey, toBase64Url, utf8, type Bytes } from '../src/sync/seal.ts';
import { PIECE_BYTES, startAt, SyncAccount, SyncError, SyncTalk, type Arrived, type Source, type Start, type TalkState } from '../src/sync/talk.ts';
import { patient } from './patient.ts';
import {
  errorOf,
  failedOf,
  type Batch,
  type Content,
  type FromWorker,
  type KeptAside,
  type Met,
  type PartInfo,
  type Row,
  type SavedRows,
  type SyncCalls,
  type SyncResult,
  type ToWorker,
} from './sync-calls.ts';
import { swapped } from './swapped.ts';

type KeptStart = Omit<Start, 'text'> & { file: string };
type KeptUnsent = Pick<TalkState, 'flight' | 'buffer' | 'base'>;
type KeptState = Omit<TalkState, 'parts' | keyof KeptUnsent> & { time: number };
type SavedFrom = { start: KeptStart | null; changes: Arrived[]; time: number };
type Given<Name extends keyof SyncCalls> = Parameters<SyncCalls[Name]>[0];

export type SyncWorkerData = { dir: string; answers: MessagePort; signal: SharedArrayBuffer };

const { dir, answers, signal: shared } = workerData as SyncWorkerData;
const port = parentPort!;
const signal = new Int32Array(shared);

const post = (message: FromWorker) => port.postMessage(message);
const closed = () => new SyncError(0, 'closed', 'this talk is not synced any more');
const changed = () => new SyncError(0, 'changed', 'this file was changed in the meantime');

function writeDurably(path: string, text: string): void {
  writeFileSync(path, text);
  for (const one of [path, dirname(path)]) {
    const fd = openSync(one, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
}

function kept(extension: string, text: string, files: string[] = []): string {
  const file = `${randomBytes(6).toString('hex')}.${extension}`;
  files.push(file);
  writeDurably(join(dir, file), text);
  return file;
}

const keptStart = ({ text, ...start }: Start, files?: string[]): KeptStart => ({ ...start, file: kept('html', text, files) });
const textIn = (file: string): string => readFileSync(join(dir, file), 'utf8');

async function read(handle: FileHandle, bytes: Uint8Array, start: number): Promise<number> {
  let at = 0;
  while (at < bytes.length) {
    const { bytesRead } = await handle.read(bytes, at, bytes.length - at, start + at);
    if (!bytesRead) break;
    at += bytesRead;
  }
  return at;
}

async function withSource<T>(path: string, work: (source: Source) => Promise<T>): Promise<T> {
  const handle = await open(path, 'r');
  try {
    const { size, mtimeMs } = await handle.stat();
    const piece = async (start: number, end: number) => {
      const bytes = new Uint8Array(end - start);
      const got = await read(handle, bytes, start);
      const now = await handle.stat();
      if (got !== bytes.length || now.size !== size || now.mtimeMs !== mtimeMs) throw changed();
      return bytes;
    };
    return await work({ size, read: piece });
  } finally {
    await handle.close();
  }
}

let person: PersonKey;
let account: { url: string; session: string };
const renewals: { done: (session: string) => void; fail: (e: Error) => void }[] = [];

const renew = () =>
  new Promise<string>((done, fail) => {
    renewals.push({ done, fail });
    if (renewals.length === 1) post({ renew: true });
  });

function accountFor(stop: AbortSignal): SyncAccount {
  const fetch = async (url: string, init: RequestInit) => {
    try {
      return await patient(url, { ...init, signal: stop });
    } catch (e) {
      throw stop.aborted ? closed() : new SyncError(0, 'offline', `the server was not reached: ${(e as Error).message}`);
    }
  };
  return new SyncAccount({ ...account, key: person, fetch, renew });
}

type Prepared = { start: KeptStart; rows: Row[] };

class OpenTalk {
  readonly talk: SyncTalk;
  private readonly project: string;
  private readonly stop: AbortController;
  private v: Version | null = null;
  private start: KeptStart | null;
  private next: Start | null = null;
  private changes: Arrived[];
  private arrived: Arrived[] = [];
  private pending: Patch[] = [];
  private isBehind = false;
  private parts = '';
  private told = '';
  private time: number;

  constructor(project: string, talk: SyncTalk, stop: AbortController, { start, changes, time }: SavedFrom = { start: null, changes: [], time: 0 }) {
    this.project = project;
    this.talk = talk;
    this.stop = stop;
    this.start = start;
    this.changes = changes;
    this.time = time;
    talk.onSave = (changes, start) => this.keep(changes, start);
  }

  follow(): this {
    const { talk } = this;
    talk.beforePatches = () => this.look();
    talk.onPatches = (patches) => void (this.pending = compose(this.pending, patches));
    talk.onSave = (changes, start) => {
      this.keep(changes, start);
      this.save();
    };
    const { text, ops } = this.ask(null);
    for (const step of ops) {
      if (!areValid(step, talk.text.length)) break;
      this.take(step);
    }
    if (talk.text !== text) this.take(operationOf(talk.text, text!));
    return this;
  }

  close(): void {
    this.stop.abort();
    if (talks.get(this.project) === this) talks.delete(this.project);
  }

  look(): void {
    for (const step of this.ask(null).ops) this.take(step);
  }

  settle(): void {
    if (this.isBehind) this.save();
  }

  batch(): Batch {
    return this.batchOf(this.prepared());
  }

  result(): SyncResult {
    const parts = this.told === this.parts ? null : this.infos();
    this.told = this.parts;
    return { unsent: this.talk.unsent, parts };
  }

  infos(): PartInfo[] {
    return [...this.talk.parts.keys()].map((name) => this.info(name));
  }

  info(part: string): PartInfo {
    const { name, version, file, size = 0 } = this.talk.parts.get(part)!;
    return file ? { name, version, file, size } : { name, version, size };
  }

  private take(patches: Patch[]): void {
    if (!patches.length) return;
    this.talk.change(patches);
    this.isBehind = true;
  }

  private keep(changes: Arrived[], start?: Start): void {
    if (start) [this.next, this.changes, this.arrived] = [start, [], []];
    this.arrived.push(...changes);
  }

  private prepared(files?: string[]): Prepared {
    const { talk, next } = this;
    const { upto } = talk.state;
    const changes = [...this.changes, ...this.arrived];
    let start = this.start!;
    if (next) start = keptStart(next, files);
    else if (upto > start.n) start = keptStart(startAt(upto, { start: { ...start, text: textIn(start.file) }, changes }), files);
    const asides = talk.asides.map((aside): KeptAside => ({ file: kept('json', JSON.stringify(aside), files), time: Date.now() }));
    const rows = asides.map((aside): Row => ['aside', aside.file, JSON.stringify(aside)]);
    for (const change of this.arrived) if (change.n > start.n) rows.push(['change', change.n, JSON.stringify(change)]);
    if (start !== this.start) rows.push(['start', '', JSON.stringify(start)]);
    return { start, rows };
  }

  private batchOf({ start, rows }: Prepared): Batch {
    const { parts, flight, buffer, base, ...state } = this.talk.state;
    this.time = Math.max(this.time, ...this.arrived.map(({ time }) => time), ...parts.map(({ time }) => time));
    const own: Row[] = [
      ['state', '', JSON.stringify({ ...state, time: this.time } satisfies KeptState)],
      ['unsent', '', flight || buffer.length ? JSON.stringify({ flight, buffer, base } satisfies KeptUnsent) : null],
    ];
    const text = JSON.stringify(parts);
    if (text !== this.parts) own.push(['parts', '', text]);
    return { again: this.next !== null, upto: start.n, rows: [...rows, ...own] };
  }

  private save(): void {
    const files: string[] = [];
    let prepared: Prepared;
    try {
      prepared = this.prepared(files);
      for (;;) {
        const batch = this.batchOf(prepared);
        const { ops, stored } = this.ask(batch);
        if (stored) {
          this.parts = (batch.rows.find(([kind]) => kind === 'parts')?.[2] as string | undefined) ?? this.parts;
          break;
        }
        for (const step of ops) {
          const mine = shiftWhole(step, this.pending, true);
          if (!mine) throw closed();
          this.pending = shift(this.pending, step, false)!;
          this.talk.change(mine);
        }
      }
    } catch (e) {
      for (const file of files) rmSync(join(dir, file), { force: true });
      this.close();
      throw e;
    }
    const { start } = prepared;
    this.talk.asides.length = 0;
    if (this.start && start !== this.start) rmSync(join(dir, this.start.file), { force: true });
    this.changes = [...this.changes, ...this.arrived].filter(({ n }) => n > start.n);
    Object.assign(this, { start, next: null, arrived: [], pending: [], isBehind: false });
  }

  private ask(batch: Batch | null): Exclude<Met, { error: string }> {
    if (this.stop.signal.aborted) throw closed();
    post({ meet: { project: this.project, v: this.v, batch, patches: batch ? this.pending : [] } });
    Atomics.wait(signal, 0, 0);
    Atomics.store(signal, 0, 0);
    const { message } = receiveMessageOnPort(answers) as { message: Met };
    if ('error' in message) throw message.error === 'closed' ? closed() : new Error(message.error);
    this.v = message.v;
    return message;
  }
}

const talks = new Map<string, OpenTalk>();

function of(project: string): OpenTalk {
  const found = talks.get(project);
  if (!found) throw closed();
  return found;
}

function starting(project: string): AbortController {
  talks.get(project)?.close();
  return new AbortController();
}

async function openTalk({ project, id, key, saved }: Given<'open'>): Promise<PartInfo[]> {
  const stop = starting(project);
  const on = accountFor(stop.signal);
  const from = savedFrom(saved);
  const start = { ...from.start, text: textIn(from.start.file) };
  const talk = new SyncTalk(on, await on.keyOf({ id, key }), { ...from, start });
  const open = new OpenTalk(project, talk, stop, from).follow();
  talks.set(project, open);
  if (!talk.isStored) await created(talk);
  return open.infos();
}

function created(talk: SyncTalk): Promise<void> {
  return talk.begin().catch((e) => {
    if (!(e instanceof SyncError) || e.code !== 'taken') throw e;
    return talk.receive();
  });
}

function savedFrom({ start, changes, state, unsent, parts }: SavedRows) {
  const kept = state === null ? null : (JSON.parse(state) as KeptState);
  const { flight, buffer, base } = JSON.parse(unsent ?? '{"flight":null,"buffer":[],"base":null}') as KeptUnsent;
  return {
    start: JSON.parse(start) as KeptStart,
    changes: changes.map((change) => JSON.parse(change) as Arrived),
    state: kept && { ...kept, flight, buffer, base, parts: JSON.parse(parts ?? '[]') as TalkState['parts'] },
    time: kept?.time ?? 0,
  };
}

const calls: { [Name in keyof SyncCalls]: (given: Given<Name>) => ReturnType<SyncCalls[Name]> | Promise<ReturnType<SyncCalls[Name]>> } = {
  signIn: async ({ url, session, key }) => {
    account = { url, session };
    person = await PersonKey.from(key);
  },

  begin: async ({ text }) => {
    const key = await TalkKey.make();
    return { id: key.id, key: toBase64Url(await key.wrapFor(person.publicKey)), start: JSON.stringify(keptStart({ n: 0, text, folded: { applied: [] } })) };
  },

  open: openTalk,

  arrive: async ({ project, id, key }) => {
    const stop = starting(project);
    const on = accountFor(stop.signal);
    const open = new OpenTalk(project, new SyncTalk(on, await on.keyOf({ id, key })), stop);
    await open.talk.receive();
    talks.set(project, open);
    return open.infos();
  },

  arrived: ({ project, deck }) => {
    const open = of(project);
    writeDurably(deck, open.talk.text);
    return open.batch();
  },

  create: ({ project }) => created(of(project).talk),

  sync: async ({ project, wait }) => {
    const open = of(project);
    open.look();
    await open.talk.sync(wait);
    open.settle();
    return open.result();
  },

  send: async ({ project }) => {
    const open = of(project);
    open.look();
    await open.talk.send();
  },

  write: async ({ project, name, over, content }) => {
    const open = of(project);
    if ((open.talk.parts.get(name)?.version ?? '') !== over) throw changed();
    await writePart(open.talk, name, over, content);
    return open.info(name);
  },

  read: async ({ project, name }) => {
    const pieces: Bytes[] = [];
    await of(project).talk.readPieces(name, async (piece) => void pieces.push(piece.slice()));
    return Buffer.concat(pieces).toString('utf8');
  },

  download: async ({ project, name, file, to, swap }) => {
    const { talk } = of(project);
    if (talk.parts.get(name)?.file !== file) throw changed();
    const raw = swap ? `${to}.raw` : to;
    const handle = await open(raw, 'a', 0o600);
    try {
      const from = Math.floor((await handle.stat()).size / PIECE_BYTES);
      await handle.truncate(from * PIECE_BYTES);
      await talk.readPieces(name, async (piece) => void (await handle.writeFile(piece)), from);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (!swap) return;
    await swapped(raw, to, swap);
    await rm(raw);
  },

  fileId: ({ project, name, path }) => withSource(path, (source) => of(project).talk.fileOf(name, source)),

  close: ({ project }) => talks.get(project)?.close(),
};

async function writePart(talk: SyncTalk, name: string, over: string, content: Content): Promise<void> {
  if (content === null) return talk.write(name, null, over);
  if ('text' in content) return talk.write(name, utf8(content.text), over);
  const { path, swap } = content;
  if (!swap) return withSource(path, (source) => talk.write(name, source, over));
  const copy = `${path}.outgoing`;
  try {
    await swapped(path, copy, swap);
    await withSource(copy, (source) => talk.write(name, source, over));
  } finally {
    await rm(copy, { force: true });
  }
}

port.on('message', (message: ToWorker) => {
  if ('session' in message) for (const { done } of renewals.splice(0)) done((account.session = message.session));
  else if ('sessionFailed' in message) for (const { fail } of renewals.splice(0)) fail(errorOf(message.sessionFailed));
  else {
    const { id, name, given } = message;
    const run = calls[name] as (given: unknown) => unknown;
    Promise.resolve()
      .then(() => run(given))
      .then(
        (value) => post({ id, value }),
        (e) => post({ id, failed: failedOf(e) }),
      );
  }
});
