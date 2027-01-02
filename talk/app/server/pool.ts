import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { openProject, type ProjectSession } from '../../src/edit/project.ts';
import type { EditJournals } from '../../src/edit/journal.ts';
import type { Person } from '../../src/session/protocol.ts';
import { DELETED_KEPT_DAYS } from './limits.ts';
import type { ServerConfig } from './config.ts';
import type { Device } from './device.ts';
import { deleteProjectFolder, projectFolder } from './files.ts';
import { installOlderTheme, resolveTheme, themeFingerprint, type ResolvedTheme } from './themes.ts';

type Entry = {
  projectId: string;
  themeVersion: string;
  session: ProjectSession;
  asked: boolean;
};

export class ProjectPool {
  private readonly config: ServerConfig;
  private readonly log: (message: string) => void;
  private readonly device: Device | null;
  private readonly journals: EditJournals | null;
  private readonly engine: () => string | null;
  private readonly active = new Map<string, Entry>();
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly deleting = new Set<string>();
  private readonly leases = new Map<string, number>();
  private readonly holders = new Map<string, number>();
  private readonly drains = new Map<string, (() => void)[]>();
  private readonly pins = new Map<string, string>();
  private readonly sweeper: ReturnType<typeof setInterval> | null;
  private closed = false;
  private readonly evicted = new Set<(projectId: string) => void>();
  private readonly edited = new Set<(projectId: string, themeVersion: string) => void>();
  private readonly opened = new Set<(projectId: string) => void>();
  private readonly returned = new Set<(projectId: string, themeVersion: string) => void>();

  constructor(
    config: ServerConfig,
    log: (message: string) => void = (m) => process.stderr.write(`${m}\n`),
    device: Device | null = null,
    journals: EditJournals | null = null,
    engine: () => string | null = () => null,
  ) {
    this.config = config;
    this.log = log;
    this.device = device;
    this.journals = journals;
    this.engine = engine;
    if (config.idleEvictMs > 0) {
      const interval = Math.max(1000, Math.min(60_000, Math.floor(config.idleEvictMs / 3)));
      this.sweeper = setInterval(() => void this.sweepIdle(), interval);
      this.sweeper.unref();
    } else {
      this.sweeper = null;
    }
  }

  projectDir(projectId: string): string {
    if (this.device) return this.device.dirOf(projectId);
    return projectFolder(join(this.config.dataDir, 'projects'), projectId);
  }

  async themeIn(dir: string, themeVersion: string): Promise<ResolvedTheme> {
    const resolve = () => resolveTheme(this.config, themeVersion, this.device && dir);
    try {
      return resolve();
    } catch (e) {
      if (!this.device) throw e;
      await installOlderTheme(this.config, themeVersion);
      return resolve();
    }
  }

  async themeFor(dir: string, themeVersion: string): Promise<string> {
    try {
      return (await this.themeIn(dir, themeVersion)).version;
    } catch {
      return this.config.currentThemeVersion;
    }
  }

  newProjectDir(projectId: string, title: string): string {
    return this.device ? this.device.addNew(projectId, title) : this.projectDir(projectId);
  }

  async moveProject(device: Device, projectId: string, to: string): Promise<string> {
    if (this.deleting.has(projectId)) throw new Error('project not found');
    this.deleting.add(projectId);
    try {
      await this.evict(projectId);
      return await this.serial(projectId, async () => {
        await this.drained(projectId);
        return device.move(projectId, to);
      });
    } finally {
      this.deleting.delete(projectId);
    }
  }

  leased(projectId: string): number {
    return this.leases.get(projectId) ?? 0;
  }

  repin(projectId: string, themeVersion: string): void {
    this.pins.set(projectId, themeVersion);
  }

  private hold(projectId: string): void {
    this.holders.set(projectId, (this.holders.get(projectId) ?? 0) + 1);
  }

  private release(projectId: string): void {
    const left = (this.holders.get(projectId) ?? 0) - 1;
    if (left > 0) return void this.holders.set(projectId, left);
    this.holders.delete(projectId);
    for (const done of this.drains.get(projectId) ?? []) done();
    this.drains.delete(projectId);
  }

  private drained(projectId: string): Promise<void> {
    if (!this.holders.get(projectId)) return Promise.resolve();
    return new Promise((done) => this.drains.set(projectId, [...(this.drains.get(projectId) ?? []), done]));
  }

  async lease<T>(projectId: string, name: string, themeVersion: string, work: (session: ProjectSession | undefined) => Promise<T>, open = true, light = false): Promise<T> {
    this.leases.set(projectId, this.leased(projectId) + 1);
    let held = false;
    try {
      let session: ProjectSession | undefined;
      if (open || this.isLoaded(projectId)) session = await this.acquire(projectId, name, themeVersion, !light);
      else if (!light) this.hold(projectId);
      held = !light;
      return await work(session);
    } finally {
      if (held) this.release(projectId);
      const left = this.leased(projectId) - 1;
      if (left > 0) this.leases.set(projectId, left);
      else this.leases.delete(projectId);
      if (!light) for (const fn of this.returned) fn(projectId, this.pins.get(projectId) ?? themeVersion);
    }
  }

  loadedCount(): number {
    return this.active.size;
  }

  isLoaded(projectId: string): boolean {
    return this.active.has(projectId);
  }

  private serial<T>(projectId: string, work: () => T | Promise<T>): Promise<T> {
    const run = (this.inFlight.get(projectId) ?? Promise.resolve()).then(work);
    const settled = run.then(
      () => {},
      () => {},
    );
    this.inFlight.set(projectId, settled);
    void settled.then(() => {
      if (this.inFlight.get(projectId) === settled) this.inFlight.delete(projectId);
    });
    return run;
  }

  get(projectId: string, name: string, themeVersion: string): Promise<ProjectSession> {
    return this.acquire(projectId, name, themeVersion, false);
  }

  current(projectId: string): ProjectSession | null {
    if (this.closed || this.inFlight.has(projectId) || this.deleting.has(projectId)) return null;
    return this.active.get(projectId)?.session ?? null;
  }

  isAsked(projectId: string): boolean {
    return this.active.get(projectId)?.asked === true;
  }

  async quietly<T>(projectId: string, name: string, themeVersion: string, work: (session: ProjectSession) => Promise<T>): Promise<T> {
    try {
      return await work(await this.acquire(projectId, name, themeVersion, false, true));
    } finally {
      await this.closeIf(projectId, (entry) => !entry.asked && !this.leased(projectId) && entry.session.activeClients() === 0);
    }
  }

  private closeIf(projectId: string, allowed: (entry: Entry) => boolean): Promise<boolean> {
    return this.serial(projectId, async () => {
      const entry = this.active.get(projectId);
      if (!entry || !allowed(entry)) return false;
      await entry.session.close();
      if (this.active.get(projectId) === entry) this.active.delete(projectId);
      this.dropped(projectId);
      return true;
    });
  }

  private async acquire(projectId: string, name: string, requested: string, hold: boolean, quiet = false): Promise<ProjectSession> {
    const found = (entry: Entry) => {
      if (hold) this.hold(projectId);
      if (!quiet && !entry.asked) {
        entry.asked = true;
        for (const fn of this.opened) fn(projectId);
      }
      return entry.session;
    };
    const existing = this.active.get(projectId);
    if (existing && existing.themeVersion === (this.pins.get(projectId) ?? requested) && !this.inFlight.has(projectId) && !this.closed && !this.deleting.has(projectId)) return found(existing);
    return this.serial(projectId, async () => {
      if (this.closed) throw new Error('the server is shutting down');
      if (this.deleting.has(projectId)) throw new Error('project not found');
      const themeVersion = this.pins.get(projectId) ?? requested;
      let current = this.active.get(projectId);
      if (current && current.themeVersion === themeVersion) return found(current);
      const root = this.projectDir(projectId);
      if (!existsSync(join(root, 'index.html'))) throw new Error('project not found');
      const resolved = await this.themeIn(root, themeVersion);
      const fingerprint = await themeFingerprint(resolved.overlays);
      if (current) {
        await this.drained(projectId);
        await current.session.close();
        this.active.delete(projectId);
      }
      const session = openProject({
        root,
        name,
        overlays: resolved.overlays,
        themeFingerprint: fingerprint,
        engine: this.engine(),
        managed: true,
        limits: { mediaMax: this.config.uploadMaxBytes },
        history: { maxBytes: this.config.historyMaxBytes },
        comments: { maxThreads: this.config.commentThreadsMax },
        log: (m) => this.log(`[${projectId}] ${m}`),
        liveShow: join(realpathSync.native(this.config.repoRoot), 'theme', 'live-show.js'),
        journal: this.journals?.of(projectId),
      });
      session.authority.observe(() => {
        for (const fn of this.edited) fn(projectId, themeVersion);
      });
      const entry = { projectId, themeVersion, session, asked: false };
      this.active.set(projectId, entry);
      return found(entry);
    });
  }

  async loaded(projectId: string, name: string, themeVersion: string): Promise<ProjectSession | undefined> {
    return this.isLoaded(projectId) ? this.get(projectId, name, themeVersion) : undefined;
  }

  onEvict(fn: (projectId: string) => void): () => void {
    this.evicted.add(fn);
    return () => void this.evicted.delete(fn);
  }

  onEdit(fn: (projectId: string, themeVersion: string) => void): () => void {
    this.edited.add(fn);
    return () => void this.edited.delete(fn);
  }

  onOpen(fn: (projectId: string) => void): () => void {
    this.opened.add(fn);
    return () => void this.opened.delete(fn);
  }

  onReturn(fn: (projectId: string, themeVersion: string) => void): void {
    this.returned.add(fn);
  }

  private dropped(projectId: string): void {
    for (const fn of this.evicted) fn(projectId);
  }

  evict(projectId: string, drain = true): Promise<void> {
    return this.serial(projectId, async () => {
      const entry = this.active.get(projectId);
      if (!entry) return;
      if (drain) await this.drained(projectId);
      await entry.session.close();
      if (this.active.get(projectId) === entry) this.active.delete(projectId);
      this.dropped(projectId);
    });
  }

  async withdraw(projectId: string): Promise<void> {
    this.deleting.add(projectId);
    await this.evict(projectId);
    this.pins.delete(projectId);
  }

  readmit(projectId: string): void {
    this.deleting.delete(projectId);
  }

  peopleIn(projectId: string): Person[] {
    const people = this.active.get(projectId)?.session.people.list() ?? [];
    return [...new Map(people.filter((p) => !p.agent && p.role !== 'show').map((p) => [p.person, p])).values()];
  }

  async remove(projectId: string): Promise<void> {
    this.deleting.add(projectId);
    try {
      await this.evict(projectId);
      await this.serial(projectId, async () => {
        await this.drained(projectId);
        if (!this.device || this.device.owns(projectId)) {
          deleteProjectFolder(this.projectDir(projectId));
          this.inJournals(`could not remove the journal of ${projectId}`, (journals) => journals.forget(projectId));
        }
        this.device?.forget(projectId);
      });
      this.dropped(projectId);
    } finally {
      this.deleting.delete(projectId);
      this.pins.delete(projectId);
    }
  }

  private inJournals(failure: string, work: (journals: EditJournals) => void): void {
    try {
      if (this.journals) work(this.journals);
    } catch (e) {
      this.log(`${failure}: ${(e as Error).message}`);
    }
  }

  renameJournal(from: string, to: string): void {
    this.inJournals(`could not give the journal of ${from} to ${to}`, (journals) => journals.rename(from, to));
  }

  removeOldJournals(): void {
    const known = this.device?.projects();
    if (known) this.inJournals('could not remove the journals of deleted talks', (journals) => journals.removeUnknown(known, Date.now() - DELETED_KEPT_DAYS * 86_400_000));
  }

  isDeleting(projectId: string): boolean {
    return this.deleting.has(projectId);
  }

  async disconnectUser(projectId: string, userId: string, by: string | null = null): Promise<void> {
    const entry = this.active.get(projectId);
    if (!entry) return;
    await entry.session.disconnectUser(userId, by);
  }

  async disconnectUserEverywhere(userId: string, by: string | null = null): Promise<void> {
    await Promise.all([...this.active.values()].map((e) => e.session.disconnectUser(userId, by)));
  }

  async sweepIdle(now = Date.now()): Promise<string[]> {
    if (this.config.idleEvictMs <= 0) return [];
    const idle = (entry: Entry) => !this.leased(entry.projectId) && entry.session.activeClients() === 0 && now - entry.session.lastActiveAt() >= this.config.idleEvictMs;
    const evicted: string[] = [];
    for (const [id, entry] of [...this.active.entries()]) {
      if (idle(entry) && (await this.closeIf(id, (found) => found === entry && idle(entry)))) evicted.push(id);
    }
    return evicted;
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    if (this.sweeper) clearInterval(this.sweeper);
    const ids = new Set([...this.active.keys(), ...this.inFlight.keys()]);
    await Promise.all([...ids].map((id) => this.evict(id, false)));
  }
}
