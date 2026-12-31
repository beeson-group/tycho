import { createHash, randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { open, rm, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parentPort, receiveMessageOnPort, workerData, type MessagePort } from 'node:worker_threads';
import { operationOf } from '../src/edit/history.ts';
import { applyEach } from '../src/session/patch.ts';
import type { Version } from '../src/session/protocol.ts';
import { PersonKey, TalkKey, toBase64Url, utf8, type Bytes } from '../src/sync/seal.ts';
import { PIECE_BYTES, SyncAccount, SyncError, SyncTalk, type Applied, type Change, type Source, type TalkState } from '../src/sync/talk.ts';
import { patient } from './patient.ts';
import type { Batch, Content, Failed, FromWorker, Met, PartInfo, Row, SavedRows, SyncCalls, SyncResult, ToWorker } from './sync-calls.ts';
import { swapped } from './swapped.ts';

type KeptStart = { n: number; file: string; applied: Applied };
type KeptState = Omit<TalkState, 'parts'> & { time: number };
type Given<Name extends keyof SyncCalls> = Parameters<SyncCalls[Name]>[0];

export type SyncWorkerData = { dir: string; answers: MessagePort; signal: SharedArrayBuffer };

const { dir, answers, signal: shared } = workerData as SyncWorkerData;
const port = parentPort!;
const signal = new Int32Array(shared);
const CHUNK = 1024 * 1024;
const TRIES = 5;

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

function keptStart(n: number, text: string, applied: Applied): KeptStart {
  const file = `${randomBytes(6).toString('hex')}.html`;
  writeDurably(join(dir, file), text);
  return { n, file, applied };
}

async function read(handle: FileHandle, bytes: Uint8Array, start: number): Promise<number> {
  let at = 0;
  while (at < bytes.length) {
    const { bytesRead } = await handle.read(bytes, at, bytes.length - at, start + at);
    if (!bytesRead) break;
    at += bytesRead;
  }
  return at;
}

async function sumOf(handle: FileHandle): Promise<Bytes> {
  const hash = createHash('sha256');
  const chunk = new Uint8Array(CHUNK);
  for (let at = 0, size = CHUNK; size === CHUNK; at += size) {
    size = await read(handle, chunk, at);
    hash.update(chunk.subarray(0, size));
  }
  return new Uint8Array(hash.digest());
}

async function withSource<T>(path: string, work: (source: Source) => Promise<T>): Promise<T> {
  const handle = await open(path, 'r');
  try {
    const { size, mtimeMs } = await handle.stat();
    const sum = await sumOf(handle);
    const piece = async (start: number, end: number) => {
      const bytes = new Uint8Array(end - start);
      const got = await read(handle, bytes, start);
      const now = await handle.stat();
      if (got !== bytes.length || now.size !== size || now.mtimeMs !== mtimeMs) throw changed();
      return bytes;
    };
    return await work({ size, sum, read: piece });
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

class OpenTalk {
  readonly talk: SyncTalk;
  private readonly project: string;
  private readonly stop: AbortController;
  private v: Version | null = null;
  private mirror = '';
  private common: string;
  private start: string;
  private parts = '';
  private told = '';
  private time: number;

  constructor(project: string, talk: SyncTalk, stop: AbortController, { common, start = '', time = 0 }: { common: string; start?: string; time?: number }) {
    this.project = project;
    this.talk = talk;
    this.stop = stop;
    this.common = common;
    this.start = start;
    this.time = time;
  }

  follow(): this {
    this.talk.onChange = () => this.meet();
    return this;
  }

  close(): void {
    this.stop.abort();
  }

  batch(): Batch {
    const { start, again, changes, state } = this.talk.unsaved();
    const { parts, ...rest } = state;
    this.time = Math.max(this.time, ...changes.map(({ time }) => time), ...parts.map(({ time }) => time));
    const rows: Row[] = changes.map((change) => ['change', change.n, JSON.stringify(change)]);
    if (start) rows.push(['start', '', JSON.stringify(keptStart(start.n, start.text, start.applied))]);
    rows.push(['state', '', JSON.stringify({ ...rest, time: this.time } satisfies KeptState)]);
    const text = JSON.stringify(parts);
    if (text !== this.parts) rows.push(['parts', '', (this.parts = text)]);
    return { again, upto: start?.n ?? null, rows };
  }

  look(): void {
    this.absorb(this.ask(null, null));
  }

  meet(): void {
    const batch = this.batch();
    const start = batch.rows.find(([kind]) => kind === 'start')?.[2];
    const file = start && (JSON.parse(start) as KeptStart).file;
    try {
      this.store(batch);
    } catch (e) {
      if (file) rmSync(join(dir, file), { force: true });
      throw e;
    }
    if (!file) return;
    if (this.start) rmSync(join(dir, this.start), { force: true });
    this.start = file;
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

  private store(batch: Batch): void {
    for (let i = 0; i < TRIES; i++) {
      const { text } = this.talk;
      const answer = this.ask(batch, text === this.mirror ? null : operationOf(this.mirror, text));
      if (answer.stored) this.common = text;
      this.absorb(answer);
      if (answer.stored) return;
    }
    throw new Error('the changes of the server could not be put into this talk');
  }

  private absorb({ v, ops, text }: Exclude<Met, { error: string }>): void {
    this.v = v;
    this.mirror = text ?? applyEach(this.mirror, ops!);
    if (this.mirror === this.common) return;
    this.talk.edit(this.mirror, this.common);
    this.common = this.mirror;
  }

  private ask(batch: Batch | null, patches: ReturnType<typeof operationOf> | null): Exclude<Met, { error: string }> {
    if (this.stop.signal.aborted) throw closed();
    post({ meet: { project: this.project, v: this.v, batch, patches } });
    Atomics.wait(signal, 0, 0);
    Atomics.store(signal, 0, 0);
    const { message } = receiveMessageOnPort(answers) as { message: Met };
    if ('error' in message) throw message.error === 'closed' ? closed() : new Error(message.error);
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
  talks.delete(project);
  return new AbortController();
}

async function openTalk({ project, id, key, saved }: Given<'open'>): Promise<PartInfo[]> {
  const stop = starting(project);
  const on = accountFor(stop.signal);
  const talkKey = await on.keyOf({ id, key });
  const { n, file, applied } = JSON.parse(saved.start) as KeptStart;
  const text = readFileSync(join(dir, file), 'utf8');
  const known = savedTalk({ n, text, applied }, saved);
  const talk = known ? new SyncTalk(on, talkKey, known.talk) : await on.create(text, talkKey, applied);
  const open = new OpenTalk(project, talk, stop, { common: known ? talk.text : text, start: file, time: known?.time }).follow();
  if (!known) open.meet();
  talks.set(project, open);
  return open.infos();
}

function savedTalk(start: { n: number; text: string; applied: Applied }, { state, parts, changes }: SavedRows) {
  if (state === null) return null;
  const { time, ...rest } = JSON.parse(state) as KeptState;
  return { time, talk: { start, changes: changes.map((change) => JSON.parse(change) as Change), state: { ...rest, parts: JSON.parse(parts ?? '[]') } } };
}

const calls: { [Name in keyof SyncCalls]: (given: Given<Name>) => ReturnType<SyncCalls[Name]> | Promise<ReturnType<SyncCalls[Name]>> } = {
  signIn: async ({ url, session, key }) => {
    account = { url, session };
    person = await PersonKey.from(key);
  },

  begin: async ({ text }) => {
    const key = await TalkKey.make();
    return { id: key.id, key: toBase64Url(await key.wrapFor(person.publicKey)), start: JSON.stringify(keptStart(0, text, [])) };
  },

  open: openTalk,

  arrive: async ({ project, id, key }) => {
    const stop = starting(project);
    const on = accountFor(stop.signal);
    const talk = new SyncTalk(on, await on.keyOf({ id, key }));
    await talk.receive();
    const open = new OpenTalk(project, talk, stop, { common: talk.text });
    talks.set(project, open);
    return open.infos();
  },

  arrived: ({ project, deck }) => {
    const open = of(project);
    writeDurably(deck, open.talk.text);
    return open.batch();
  },

  again: ({ project }) => {
    const { confirmed, unsent } = of(project).talk;
    return { start: JSON.stringify(keptStart(0, confirmed.text, confirmed.applied)), unsent };
  },

  sync: async ({ project, wait }) => {
    const open = of(project);
    open.look();
    await open.talk.sync(wait);
    return open.result();
  },

  send: async ({ project }) => {
    const open = of(project);
    open.look();
    await open.talk.send();
  },

  write: async ({ project, name, content }) => {
    const open = of(project);
    await writePart(open.talk, name, content);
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

  fileId: ({ project, name, path }) => withSource(path, async ({ sum }) => of(project).talk.key.fileIdOf(await of(project).talk.key.partId(name), sum)),

  close: ({ project }) => {
    talks.get(project)?.close();
    talks.delete(project);
  },
};

async function writePart(talk: SyncTalk, name: string, content: Content): Promise<void> {
  if (content === null) return talk.write(name, null);
  if ('text' in content) return talk.write(name, utf8(content.text));
  const { path, swap } = content;
  if (!swap) return withSource(path, (source) => talk.write(name, source));
  const copy = `${path}.outgoing`;
  try {
    await swapped(path, copy, swap);
    await withSource(copy, (source) => talk.write(name, source));
  } finally {
    await rm(copy, { force: true });
  }
}

const failedOf = (e: unknown): Failed => {
  const { message, status, code } = e as SyncError;
  return e instanceof SyncError ? { message, status, code } : { message: String(message ?? e) };
};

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

const errorOf = ({ message, status, code }: Failed): Error => (code === undefined ? new Error(message) : new SyncError(status ?? 0, code, message));
