import { mkdirSync, rmSync } from 'node:fs';
import { cp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Device } from '../app/server/device.ts';
import { makeFolders, projectSizeBytes } from '../app/server/files.ts';
import type { ProjectPool } from '../app/server/pool.ts';
import { newId, type FileStore, type ProjectRecord } from '../app/server/store.ts';
import { writeProjectMeta } from '../app/server/themes.ts';
import { Comments, type SharedComments } from '../src/edit/comments.ts';
import { personIdOf } from '../src/edit/people.ts';
import type { ProjectSession } from '../src/edit/project.ts';
import { deriveTex } from '../src/edit/tex.ts';
import { invert, MAX_PATCHES, type Patch } from '../src/session/patch.ts';
import { FORMAT, type TalkInfo } from '../src/sync/protocol.ts';
import { NewerFormat } from '../src/sync/seal.ts';
import { SyncError, type SyncAccount } from '../src/sync/talk.ts';
import { SYNC, type DeviceJournals } from './journal.ts';
import type { Meeting, Met, PartInfo, Swap, SyncResult } from './sync-calls.ts';
import { DECK, FileSync, isChanged, statOf, isSame, type Folder, LARGE } from './sync-files.ts';
import { closed, isClosed, SyncThread } from './sync-thread.ts';
import type { SyncedRow, SyncedTalks } from './synced.ts';
import { syncToDisk } from './to-disk.ts';

export const TIMES = {
  round: 30_000,
  soon: 1000,
  offline: 5000,
  offlineMost: 60_000,
  opened: 1000,
  quiet: 300,
  gap: 100,
  wait: 25_000,
  walk: 5 * 60_000,
  parts: 30_000,
  most: 5 * 60_000,
  again: 10_000,
};

export type DeviceSyncOptions = {
  account: SyncAccount;
  person: string;
  dataDir: string;
  store: FileStore;
  device: Device;
  pool: ProjectPool;
  journals: DeviceJournals;
  synced: SyncedTalks;
  log: (message: string) => void;
  onNews: () => void;
  onSynced?: () => void;
  onEnd?: () => void;
  times?: Partial<typeof TIMES>;
};

type Meta = Pick<ProjectRecord, 'title' | 'kind' | 'themeVersion' | 'createdAt'>;
type KnownMeta = { here: Meta; there: Meta };
type Later = { until: number; delay: number };

const TRIES = 5;
const META: (keyof Meta)[] = ['title', 'kind', 'themeVersion', 'createdAt'];
const OWN_FILES = { history: '.session/history.jsonl', people: '.session/people.json' };
const NO_COMMENTS = Comments.wordsOf({ sum: '', comments: [] });

const metaOf = ({ title, kind, themeVersion, createdAt }: Meta): Meta => ({ title, kind, themeVersion, createdAt });
const isFull = (e: unknown) => e instanceof SyncError && e.status === 507;
const isDown = (e: unknown) => e instanceof SyncError && e.status >= 500 && !isFull(e);
const isOffline = (e: unknown) => e instanceof TypeError || (e instanceof SyncError && (e.code === 'offline' || e.code === 'signed-out'));
const byName = (parts: PartInfo[]) => new Map(parts.map((part) => [part.name, part]));

async function moved(from: string, to: string): Promise<void> {
  try {
    await rename(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    await cp(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
  }
}

class Sleep {
  private wake: (() => void) | null = null;
  private due = false;
  private readonly timers = new Set<NodeJS.Timeout>();

  soon(ms = 0): void {
    if (!ms) {
      this.due = true;
      return this.wake?.();
    }
    if (this.timers.size) return;
    const timer = setTimeout(() => (this.timers.delete(timer), this.soon()), ms);
    this.timers.add(timer);
  }

  async upTo(ms: number): Promise<void> {
    if (!this.due) {
      await new Promise<void>((done) => {
        const timer = setTimeout(done, ms);
        this.wake = () => (clearTimeout(timer), done());
      });
    }
    this.wake = null;
    this.due = false;
  }

  end(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.soon();
  }
}

class Live {
  ended = false;
  ready = false;
  sending: NodeJS.Timeout | null = null;
  readonly text = new Sleep();
  readonly parts = new Sleep();

  end(): void {
    this.ended = true;
    this.ready = false;
    if (this.sending) clearTimeout(this.sending);
    this.text.end();
    this.parts.end();
  }
}

export class DeviceSync {
  private readonly options: DeviceSyncOptions;
  private readonly times: typeof TIMES;
  private readonly synced: SyncedTalks;
  private readonly thread: SyncThread;
  private readonly files: FileSync;
  private readonly own: Swap;
  private readonly live = new Map<string, Live>();
  private readonly turns = new Map<string, Promise<unknown>>();
  private readonly parts = new Map<string, Map<string, PartInfo>>();
  private readonly later = new Map<string, Later>();
  private readonly told = new Map<string, string>();
  private readonly walked = new Map<string, number>();
  private readonly notReady = new Map<string, number>();
  private readonly large = new Set<string>();
  private readonly tasks = new Set<Promise<unknown>>();
  private readonly rest = new Sleep();
  private waiting = new Set<string>();
  private fresh: Set<string> | null = null;
  private connected = false;
  private off: (() => void)[] = [];
  private offline = 0;
  private ended = false;

  constructor(options: DeviceSyncOptions) {
    this.options = options;
    this.times = { ...TIMES, ...options.times };
    this.synced = options.synced;
    this.thread = new SyncThread({ dir: this.synced.dir, meet: (meeting) => this.meet(meeting), renew: () => this.renew() });
    this.thread.onEnd = () => this.crashed();
    this.files = new FileSync(this.thread, this.synced);
    this.own = [personIdOf(options.person), personIdOf(`github:${options.account.id}`)];
  }

  isReached(id: string): boolean {
    return this.connected && !this.later.has(id);
  }

  get arriving(): boolean {
    return this.fresh === null || this.fresh.size > 0;
  }

  start(): void {
    const { pool, store, account, journals } = this.options;
    for (const id of journals.unwritten()) this.synced.change(id, { settled: false });
    rmSync(this.arrivals, { recursive: true, force: true });
    void this.thread.call('signIn', { url: account.url, session: account.session, key: account.key.text }).catch(() => {});
    this.off = [pool.onOpen((id) => this.follow(id)), pool.onEdit((id) => this.edited(id)), pool.onEvict((id) => this.live.get(id)?.end())];
    store.onSave = () => this.saved();
    this.lookAtUnsent();
    for (const { id } of store.records()) if (pool.isAsked(id)) this.follow(id);
    this.track(this.run());
  }

  async stop(): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    for (const off of this.off) off();
    this.options.store.onSave = null;
    for (const live of this.live.values()) live.end();
    this.rest.end();
    await this.thread.stop();
    while (this.tasks.size) await Promise.all(this.tasks);
  }

  private get arrivals(): string {
    return join(this.options.dataDir, 'arriving');
  }

  private track(work: Promise<unknown>): void {
    const task: Promise<unknown> = work.catch((e: Error) => this.options.log(`sync: ${e.stack ?? e.message}`)).finally(() => this.tasks.delete(task));
    this.tasks.add(task);
  }

  private crashed(): void {
    this.options.log('sync: the thread of the sync ended');
    void this.stop().then(() => this.options.onEnd?.());
  }

  private async renew(): Promise<string> {
    await this.options.account.account();
    return this.options.account.session;
  }

  private saved(): void {
    if (!this.offline) this.rest.soon(this.times.soon);
    for (const live of this.live.values()) live.parts.soon(this.times.soon);
  }

  private tell(key: string, what: string, e: unknown): void {
    const { message } = e as Error;
    if (this.told.get(key) === message) return;
    this.told.set(key, message);
    this.options.log(`${what}: ${message}`);
  }

  private record(id: string): ProjectRecord | undefined {
    return this.options.store.records().find((record) => record.id === id);
  }

  private exclusive<T>(id: string, work: () => Promise<T>): Promise<T> {
    const run = (this.turns.get(id) ?? Promise.resolve()).then(() => {
      if (this.ended) throw closed();
      return work();
    });
    const turn = run.catch(() => {}).finally(() => this.turns.get(id) === turn && this.turns.delete(id));
    this.turns.set(id, turn);
    return run;
  }

  private connect(isConnected: boolean): void {
    if (this.connected === isConnected) return;
    this.connected = isConnected;
    this.lookAtUnsent();
  }

  private lookAtUnsent(): void {
    if (this.ended) return;
    const waiting = new Set(this.synced.unsent().filter((id) => !this.isReached(id)));
    if (isDeepStrictEqual(waiting, this.waiting)) return;
    this.waiting = waiting;
    this.options.onNews();
  }

  private reached(id: string): void {
    this.told.delete(id);
    if (this.later.delete(id)) this.lookAtUnsent();
  }

  private notReached(id: string, later: Later): void {
    this.later.set(id, later);
    this.lookAtUnsent();
  }

  private missed(e: unknown): void {
    if (isOffline(e) || isDown(e)) this.connect(false);
  }

  private meet({ project, v, batch, patches }: Meeting): Met {
    const session = this.ended ? null : this.options.pool.current(project);
    if (!session) throw closed();
    const { authority } = session;
    if (v === null) return { v: authority.version, ops: this.synced.edits(project), text: authority.text, stored: false };
    const since = authority.since(v);
    if (!since) throw closed();
    if (!batch || since.length) return { v: authority.version, ops: since.map((op) => op.patches), stored: false };
    const undo: Patch[][] = [];
    const enter = (change: Patch[]) => {
      const inverse = invert(authority.text, change);
      const seq = (authority.applied(SYNC) ?? 0) + 1;
      const { answer } = authority.submit({ client: SYNC, seq, base: authority.version, patches: change }, this.own[0]);
      if (!answer.ok) throw new Error(`the changes of the server were refused: ${answer.reason}`);
      undo.unshift(inverse);
    };
    try {
      this.synced.together(() => {
        this.synced.store(project, batch);
        for (let end = patches.length; end > 0; end -= MAX_PATCHES) enter(patches.slice(Math.max(0, end - MAX_PATCHES), end));
      });
    } catch (e) {
      for (const change of [...undo]) enter(change);
      throw e;
    }
    return { v: authority.version, ops: [], stored: true };
  }

  private async run(): Promise<void> {
    while (!this.ended) {
      let rest = this.times.round;
      try {
        await this.round();
        this.offline = 0;
        this.connect(true);
        this.told.delete('');
        if (!this.ended && [...this.live.values()].every(({ ready }) => ready)) this.options.onSynced?.();
      } catch (e) {
        if (this.ended) return;
        this.connect(false);
        rest = this.offline = Math.min(this.times.offlineMost, this.offline * 2 || this.times.offline);
        this.tell('', 'the talks could not be synced', e);
      }
      await this.rest.upTo(rest);
    }
  }

  private async round(): Promise<void> {
    const { account, store, device } = this.options;
    const infos = (await account.talks()).filter(({ owner }) => owner === account.id);
    if (this.ended) return;
    if (this.offline) for (const live of this.live.values()) live.text.soon();
    const records = new Map(store.records().map((record) => [record.id, record]));
    for (const id of this.synced.projects())
      if (!records.has(id)) {
        this.synced.forget(id);
        device.forget(id);
      }
    const rows = this.synced.rows();
    const there = new Map(infos.map((info) => [info.id, info]));
    const known = new Set([...rows.values()].map(({ id }) => id));
    const jobs: { key: string; time: number; here: boolean; work: () => Promise<void> }[] = [];
    for (const { id, updatedAt } of records.values()) {
      const row = rows.get(id);
      if (!row || row.account === account.id) jobs.push({ key: id, time: updatedAt, here: true, work: () => this.keep(id, row && there.get(row.id)) });
    }
    const fresh = infos.filter(({ id, time }) => !known.has(id) && this.notReady.get(id) !== time);
    const before = this.arriving;
    this.fresh = new Set(fresh.map(({ id }) => id).filter((id) => !this.later.has(id)));
    if (before !== this.arriving) this.options.onNews();
    for (const info of fresh) jobs.push({ key: info.id, time: info.time, here: false, work: () => this.arrive(info) });
    for (const { key, work } of jobs.sort((a, b) => Number(a.here) - Number(b.here) || b.time - a.time)) await this.attempt(key, work);
    for (const id of [...this.large]) await this.attempt(id, () => this.pull(id, undefined, true));
  }

  private async attempt(key: string, work: () => Promise<void>): Promise<void> {
    if (this.ended || (this.later.get(key)?.until ?? 0) > Date.now()) return;
    try {
      await work();
      if (!this.live.has(key)) this.reached(key);
    } catch (e) {
      if (this.ended || isClosed(e)) return;
      if (isOffline(e)) throw e;
      this.postpone(key, e);
    } finally {
      if (this.fresh?.delete(key) && !this.ended) this.options.onNews();
    }
  }

  private note(id: string, change: Partial<SyncedRow>): void {
    const { account, onNews } = this.options;
    const mark = () => this.synced.mark(id, account.id, this.isReached(id));
    const before = mark();
    this.synced.change(id, change);
    if (mark() !== before) onNews();
  }

  private refuse(id: string, e: unknown): void {
    if (isFull(e) || e instanceof NewerFormat) this.note(id, { refused: { mark: isFull(e) ? 'full' : 'update', format: FORMAT } });
  }

  private complete(id: string): void {
    if (!this.large.has(id)) this.note(id, { sent: true, refused: null });
  }

  private postpone(key: string, e: unknown): number {
    this.refuse(key, e);
    const delay = isFull(e) ? this.times.most : Math.min(this.times.most, (this.later.get(key)?.delay ?? this.times.offline / 2) * 2);
    this.notReached(key, { until: Date.now() + delay, delay });
    this.tell(key, `the talk ${key} could not be synced`, e);
    return delay;
  }

  private async keep(id: string, info: TalkInfo | undefined): Promise<void> {
    const [record, row] = [this.record(id), this.synced.row(id)];
    if (record && row) await this.agree(record, row, info);
    await this.pull(id, info, false);
  }

  private async agree(record: ProjectRecord, row: SyncedRow, info: TalkInfo | undefined): Promise<void> {
    const { account, store, pool, onNews } = this.options;
    const { id } = record;
    const isPurged = record.archived && record.deletedAt === undefined;
    const here = record.deletedAt ?? null;
    const wasDeleted = row.deletedAt !== null;
    if (isPurged ? !info || (wasDeleted && info.deletedAt === null) : !info && wasDeleted && here === null) return this.synced.drop(id);
    if (!info || (isPurged && wasDeleted)) return;
    const deletedAt = here === row.deletedAt && !isPurged ? info.deletedAt : await account.setDeleted(row.id, record.archived);
    this.synced.change(id, { deletedAt });
    if (this.ended || isPurged || deletedAt === here || (this.record(id)?.deletedAt ?? null) !== here) return;
    store.changeRecord(id, { deletedAt: deletedAt ?? undefined });
    if (deletedAt === null) pool.readmit(id);
    else if (here === null) this.track(pool.withdraw(id));
    onNews();
  }

  private async pull(id: string, info: TalkInfo | undefined, large: boolean): Promise<void> {
    const { pool } = this.options;
    const record = this.record(id);
    if (!record || record.archived || pool.isAsked(id)) return;
    if (!large && !(await this.isDue(record, this.synced.row(id), info))) return;
    await this.exclusive(id, async () => {
      const done = await pool.quietly(id, record.slug, record.themeVersion, (session) => this.pass(id, session, large));
      if (this.ended || pool.isLoaded(id)) return;
      await this.thread.call('close', { project: id });
      const deck = await statOf(join(pool.projectDir(id), DECK));
      if (deck) this.synced.setFile(id, DECK, { ...deck, file: '' });
      this.synced.change(id, { settled: done && !this.large.has(id) });
      if (done) this.complete(id);
      else this.rest.soon(this.times.soon);
    });
  }

  private async isDue(record: ProjectRecord, row: SyncedRow | null, info: TalkInfo | undefined): Promise<boolean> {
    const { id } = record;
    if (!row?.settled || info?.time !== this.synced.timeOf(id) || this.isRenamed(record) || this.synced.isUnsent(id)) return true;
    if (Date.now() - (this.walked.get(id) ?? 0) < this.times.walk) return false;
    this.walked.set(id, Date.now());
    return this.files.differ(id, this.options.pool.projectDir(id));
  }

  private isRenamed(record: ProjectRecord): boolean {
    const base = this.synced.base<KnownMeta>(record.id, 'project');
    const own = metaOf(record);
    return !base || META.some((name) => base.value.here[name] !== own[name]);
  }

  private async open(id: string, session: ProjectSession): Promise<void> {
    if (!this.synced.row(id)) {
      const { authority } = session;
      const { text, version } = authority;
      const { start, ...talk } = await this.thread.call('begin', { text });
      const row = { ...talk, account: this.options.account.id, settled: false, sent: false, refused: null, deletedAt: null };
      this.synced.begin(id, row, start, authority.since(version) ?? []);
    }
    const { id: talk, key } = this.synced.row(id)!;
    this.parts.set(id, byName(await this.found(id, () => this.thread.call('open', { project: id, id: talk, key, saved: this.synced.saved(id)! }))));
  }

  private async sync(id: string, wait: number): Promise<SyncResult> {
    const result = await this.found(id, () => this.thread.call('sync', { project: id, wait }));
    this.connect(true);
    if (result.parts) this.parts.set(id, byName(result.parts));
    return result;
  }

  private async found<T>(id: string, work: () => Promise<T>): Promise<T> {
    const { store, pool } = this.options;
    try {
      return await work();
    } catch (e) {
      const { status } = e as SyncError;
      if (!(e instanceof SyncError) || (status !== 404 && status !== 410) || !this.synced.row(id)) throw e;
      if (status === 404) {
        this.note(id, { settled: false, sent: false, refused: null, deletedAt: null });
        await this.thread.call('create', { project: id });
      } else {
        const isKept = this.synced.isUnsent(id) || !this.synced.saved(id)!.state;
        this.synced.drop(id);
        if (!isKept) {
          store.changeRecord(id, { deletedAt: Date.now() });
          this.track(pool.withdraw(id).then(() => this.options.onNews()));
        }
      }
      this.rest.soon(this.times.soon);
      throw closed();
    }
  }

  private folder(id: string, session: ProjectSession): Folder {
    return { project: id, root: session.root, parts: this.parts.get(id)!, session };
  }

  private async pass(id: string, session: ProjectSession, large: boolean): Promise<boolean> {
    const { n } = session.authority;
    const step = <T>(work: () => Promise<T>): Promise<T> => {
      if (this.live.has(id)) throw closed();
      return work();
    };
    await step(() => this.open(id, session));
    const own = await this.ownChanged(id, session);
    for (let i = 0; i < TRIES; i++) {
      for (let tries = 0; (await step(() => this.sync(id, 0))).unsent && tries < TRIES;) tries++;
      const seen = this.parts.get(id)!;
      const again = await step(() => this.small(id, session, own));
      if (large) await step(() => this.big(id, session));
      await step(() => this.sync(id, 0));
      if (again || [...this.parts.get(id)!.values()].some(({ name, version }) => seen.get(name)?.version !== version)) continue;
      if (session.authority.n !== n) this.options.onNews();
      return true;
    }
    return false;
  }

  private async small(id: string, session: ProjectSession, closing: Set<string> | null): Promise<boolean> {
    const folder = this.folder(id, session);
    const { left, again } = await this.files.run(folder, false);
    if (left) this.large.add(id);
    else this.large.delete(id);
    try {
      await this.comments(folder, session, closing !== null);
      if (closing) session.history.flush();
      if (closing || !folder.parts.has('project')) await this.ownFiles(folder, closing ?? new Set(Object.values(OWN_FILES)));
      await this.meta(id);
    } catch (e) {
      if (!isChanged(e)) throw e;
      return true;
    }
    return again;
  }

  private async big(id: string, session: ProjectSession): Promise<void> {
    if (!this.large.has(id)) return;
    const { again } = await this.files.run(this.folder(id, session), true);
    if (!again) this.large.delete(id);
  }

  private async write(id: string, name: string, over: PartInfo | undefined, content: { text: string } | { path: string; swap: Swap }): Promise<PartInfo> {
    const part = await this.thread.call('write', { project: id, name, over: over?.version ?? '', content });
    this.parts.get(id)?.set(name, part);
    return part;
  }

  private async comments({ project, root, parts }: Folder, { comments }: ProjectSession, closing: boolean): Promise<void> {
    const [here, there] = this.own;
    const part = parts.get('comments');
    let base = part ? this.synced.base<SharedComments>(project, 'comments') : null;
    if (part && part.version !== base?.version) {
      const value = JSON.parse((await this.thread.call('read', { project, name: 'comments' })).replaceAll(there, here)) as SharedComments;
      comments.merge(base?.value ?? null, value);
      await syncToDisk(join(root, '.session', 'comments.json')).catch(() => {});
      this.synced.setBase(project, 'comments', (base = { version: part.version, value }));
    }
    const value = comments.shared();
    const moved = closing && value.comments.length > 0 && value.sum !== base?.value.sum;
    if (comments.words() === (base ? Comments.wordsOf(base.value) : NO_COMMENTS) && !moved) return;
    const { version } = await this.write(project, 'comments', part, { text: JSON.stringify(value).replaceAll(here, there) });
    this.synced.setBase(project, 'comments', { version, value });
  }

  private async ownChanged(id: string, { root }: ProjectSession): Promise<Set<string>> {
    const rows = this.synced.files(id);
    const changed = new Set<string>();
    for (const path of Object.values(OWN_FILES)) if (!isSame(rows.get(path), await statOf(join(root, path)))) changed.add(path);
    return changed;
  }

  private async ownFiles({ project, root, parts }: Folder, changed: Set<string>): Promise<void> {
    const rows = this.synced.files(project);
    for (const [name, path] of Object.entries(OWN_FILES)) {
      const [stat, row] = [await statOf(join(root, path)), rows.get(path)];
      if (!stat || (isSame(stat, row) && parts.has(name))) continue;
      const file =
        row && parts.has(name) && !changed.has(path)
          ? row.file
          : (await this.write(project, name, parts.get(name), { path: join(root, path), swap: this.own })).file!;
      this.synced.setFile(project, path, { ...stat, file });
    }
  }

  private async meta(id: string): Promise<void> {
    const part = this.parts.get(id)!.get('project');
    let base = part ? this.synced.base<KnownMeta>(id, 'project') : null;
    let there = base ? metaOf(base.value.there) : undefined;
    if (part && part.version !== base?.version) there = metaOf(JSON.parse(await this.thread.call('read', { project: id, name: 'project' })));
    const before = this.record(id);
    if (!before) return;
    const isInstalled = !there || there.themeVersion === before.themeVersion || (await this.hasTheme(id, there.themeVersion));
    const record = this.record(id);
    if (!record) return;
    const own = metaOf(record);
    const changed = META.filter((name) => (base ? base.value.here[name] !== own[name] : !there));
    const next = { ...own, ...there, ...Object.fromEntries(changed.map((name) => [name, own[name]])) };
    const here = this.apply(record, isInstalled ? next : { ...next, themeVersion: own.themeVersion });
    const version =
      there && META.every((name) => there[name] === next[name])
        ? part!.version
        : (await this.write(id, 'project', part, { text: JSON.stringify(next) })).version;
    this.synced.setBase(id, 'project', { version, value: { here, there: next } });
  }

  private async hasTheme(id: string, version: string): Promise<boolean> {
    const { pool } = this.options;
    return (await pool.themeFor(pool.projectDir(id), version)) === version;
  }

  private apply(record: ProjectRecord, { title, themeVersion: theme }: Meta): Meta {
    const { store, pool, onNews } = this.options;
    const { id, kind } = record;
    const root = pool.projectDir(id);
    if (title === record.title && theme === record.themeVersion) return metaOf(record);
    store.changeRecord(id, { title, themeVersion: theme });
    if (theme !== record.themeVersion) {
      writeProjectMeta(root, { kind, themeVersion: theme, title });
      pool.repin(id, theme);
      this.track(pool.evict(id));
    }
    onNews();
    return metaOf({ ...record, title, themeVersion: theme });
  }

  private follow(id: string): void {
    const row = this.synced.row(id);
    if (this.ended || this.live.has(id) || (row && row.account !== this.options.account.id)) return;
    const live = new Live();
    this.live.set(id, live);
    void this.thread.call('close', { project: id }).catch(() => {});
    this.track(
      this.exclusive(id, () => this.stay(id, live))
        .catch((e) => {
          if (!isClosed(e)) throw e;
        })
        .finally(() => {
          this.live.delete(id);
          if (this.ended) return;
          if (this.options.pool.isAsked(id)) return this.follow(id);
          this.synced.change(id, { settled: false });
          this.rest.soon(this.times.soon);
        }),
    );
  }

  private edited(id: string): void {
    if (!this.waiting.has(id) && !this.isReached(id)) this.lookAtUnsent();
    const live = this.live.get(id);
    if (!live?.ready || live.sending) return;
    live.sending = setTimeout(() => {
      live.sending = null;
      if (!live.ready) return;
      this.thread.call('send', { project: id }).then(
        () => this.reached(id),
        (e) => {
          if (this.ended || isClosed(e)) return;
          this.missed(e);
          this.notReached(id, this.later.get(id) ?? { until: 0, delay: this.times.offline / 2 });
        },
      );
    }, this.times.quiet);
  }

  private async stay(id: string, live: Live): Promise<void> {
    const { pool } = this.options;
    await live.text.upTo(this.times.opened);
    const parts = this.stayWithParts(id, live);
    while (!live.ended) {
      try {
        const session = pool.current(id);
        if (!session) throw closed();
        if (!live.ready) {
          this.synced.change(id, { settled: false });
          await this.open(id, session);
          await this.sync(id, 0);
          this.reached(id);
          live.ready = !live.ended;
          live.parts.soon();
        }
        const { parts: news, unsent } = await this.sync(id, this.times.wait);
        if (news) live.parts.soon();
        if (!unsent) this.reached(id);
        await live.text.upTo(this.times.gap);
      } catch (e) {
        live.ready = false;
        if (live.ended) break;
        this.missed(e);
        await live.text.upTo(isClosed(e) ? this.times.soon : this.postpone(id, e));
      }
    }
    await parts;
    await this.thread.call('close', { project: id });
  }

  private async stayWithParts(id: string, live: Live): Promise<void> {
    const { pool } = this.options;
    let big: Promise<void> | null = null;
    let listened: ProjectSession | null = null;
    while (!live.ended) {
      const session = live.ready ? pool.current(id) : null;
      if (session && session !== listened) {
        listened = session;
        session.comments.onChange(() => live.parts.soon(this.times.soon));
      }
      const failed = (e: unknown) => {
        if (live.ended || isClosed(e) || isOffline(e)) return;
        this.refuse(id, e);
        this.tell(id, `the files of the talk ${id} could not be synced`, e);
      };
      if (session)
        try {
          const again = await this.small(id, session, null);
          if (again) live.parts.soon(this.times.soon);
          big ??= this.big(id, session)
            .then(() => {
              if (live.ready && !again) this.complete(id);
            })
            .catch(failed)
            .finally(() => (big = null));
        } catch (e) {
          failed(e);
        }
      await live.parts.upTo(this.times.parts);
    }
    await big;
  }

  private async arrive(info: TalkInfo): Promise<void> {
    const { pool, store, account } = this.options;
    const root = join(this.arrivals, info.id);
    const [here, there] = this.own;
    try {
      const parts = byName(await this.thread.call('arrive', { project: info.id, id: info.id, key: info.key }));
      if (!parts.get('project')?.file) return void this.notReady.set(info.id, info.time);
      const read = (name: string) => this.thread.call('read', { project: info.id, name });
      const meta = JSON.parse(await read('project')) as Meta;
      rmSync(root, { recursive: true, force: true });
      mkdirSync(join(root, '.session'), { recursive: true });
      makeFolders(root);
      const folder: Folder = { project: info.id, root, parts, session: null };
      const files = new Map<string, { size: number; mtime: number; file: string }>();
      let large = false;
      for (const part of parts.values()) {
        if (!part.name.startsWith('files/') || !part.file) continue;
        if (part.size > LARGE) large = true;
        else files.set(part.name.slice('files/'.length), await this.files.fetch(folder, part, undefined));
      }
      const comments = parts.get('comments');
      const shared = comments?.file ? (JSON.parse((await read('comments')).replaceAll(there, here)) as SharedComments) : null;
      if (shared) await writeFile(join(root, '.session', 'comments.json'), JSON.stringify({ ...shared, seen: {}, read: {} }));
      for (const [name, path] of Object.entries(OWN_FILES)) {
        const file = parts.get(name)?.file;
        if (!file) continue;
        await this.thread.call('download', { project: info.id, name, file, to: join(root, path), swap: [there, here] });
        files.set(path, { ...(await statOf(join(root, path)))!, file });
      }
      const themeVersion = await pool.themeFor(root, meta.themeVersion);
      writeProjectMeta(root, { kind: meta.kind, themeVersion, title: meta.title });
      const batch = await this.thread.call('arrived', { project: info.id, deck: join(root, DECK) });
      const { sources, text } = deriveTex(root, await readFile(join(root, DECK), 'utf8'));
      if (sources) await writeFile(join(root, 'tex.js'), text);
      const sizeBytes = await projectSizeBytes(root);
      if (this.ended) return;
      const id = newId('prj');
      const at = pool.newProjectDir(id, meta.title);
      await moved(root, at);
      files.set(DECK, { ...(await statOf(join(at, DECK)))!, file: '' });
      const own = { ...meta, themeVersion };
      this.synced.together(() => {
        this.synced.begin(id, { id: info.id, key: info.key, account: account.id, settled: !large, sent: true, refused: null, deletedAt: info.deletedAt }, '');
        this.synced.store(id, batch);
        for (const [name, file] of files) this.synced.setFile(id, name, file);
        if (comments && shared) this.synced.setBase(id, 'comments', { version: comments.version, value: shared });
        this.synced.setBase(id, 'project', { version: parts.get('project')!.version, value: { here: own, there: meta } });
      });
      store.addRecord({ ...own, id, sizeBytes, updatedAt: info.time, deletedAt: info.deletedAt ?? undefined });
      this.walked.set(id, Date.now());
      if (large) this.large.add(id);
    } finally {
      await this.thread.call('close', { project: info.id }).catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  }
}
