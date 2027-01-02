import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { openProject, type ProjectSession } from '../../src/edit/project.ts';
import type { DeckCheck } from '../../src/session/authority.ts';
import type { Person } from '../../src/session/protocol.ts';
import type { ServerConfig } from './config.ts';
import { deleteProjectFolder, projectFolder } from './files.ts';
import { resolveTheme, themeFingerprint } from './themes.ts';

export type Guard = {
  checkDeck?: (projectId: string) => Promise<DeckCheck>;
  room?: (projectId: string, bytes: number) => Promise<void>;
  turn?: <T>(projectId: string, work: () => Promise<T>) => Promise<T>;
};

type Entry = {
  projectId: string;
  themeVersion: string;
  session: ProjectSession;
};

export class ProjectPool {
  private readonly config: ServerConfig;
  private readonly log: (message: string) => void;
  private readonly engine: () => string | null;
  private readonly guard: Guard;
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
  private readonly returned = new Set<(projectId: string, themeVersion: string) => void>();

  constructor(
    config: ServerConfig,
    log: (message: string) => void = (m) => process.stderr.write(`${m}\n`),
    engine: () => string | null = () => null,
    guard: Guard = {},
  ) {
    this.config = config;
    this.log = log;
    this.engine = engine;
    this.guard = guard;
    if (config.idleEvictMs > 0) {
      const interval = Math.max(1000, Math.min(60_000, Math.floor(config.idleEvictMs / 3)));
      this.sweeper = setInterval(() => void this.sweepIdle(), interval);
      this.sweeper.unref();
    } else {
      this.sweeper = null;
    }
  }

  projectDir(projectId: string): string {
    return projectFolder(join(this.config.dataDir, 'projects'), projectId);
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

  private async acquire(projectId: string, name: string, requested: string, hold: boolean): Promise<ProjectSession> {
    const found = (session: ProjectSession) => (hold && this.hold(projectId), session);
    const existing = this.active.get(projectId);
    if (existing && existing.themeVersion === (this.pins.get(projectId) ?? requested) && !this.inFlight.has(projectId) && !this.closed && !this.deleting.has(projectId)) return found(existing.session);
    return this.serial(projectId, async () => {
      if (this.closed) throw new Error('the server is shutting down');
      if (this.deleting.has(projectId)) throw new Error('project not found');
      const themeVersion = this.pins.get(projectId) ?? requested;
      let current = this.active.get(projectId);
      if (current && current.themeVersion === themeVersion) return found(current.session);
      const root = this.projectDir(projectId);
      if (!existsSync(join(root, 'index.html'))) throw new Error('project not found');
      const resolved = resolveTheme(this.config, themeVersion);
      const fingerprint = await themeFingerprint(resolved.overlays);
      if (current) {
        await this.drained(projectId);
        await current.session.close();
        this.active.delete(projectId);
      }
      const { room, turn } = this.guard;
      const checkDeck = await this.guard.checkDeck?.(projectId);
      const session = openProject({
        root,
        name,
        overlays: resolved.overlays,
        themeFingerprint: fingerprint,
        engine: this.engine(),
        managed: true,
        room: room && ((bytes) => room(projectId, bytes)),
        turn: turn && ((work) => turn(projectId, work)),
        limits: { mediaMax: this.config.uploadMaxBytes, checkDeck },
        history: { maxBytes: this.config.historyMaxBytes },
        comments: { maxThreads: this.config.commentThreadsMax },
        log: (m) => this.log(`[${projectId}] ${m}`),
        liveShow: join(realpathSync.native(this.config.repoRoot), 'theme', 'live-show.js'),
      });
      session.authority.observe(() => {
        for (const fn of this.edited) fn(projectId, themeVersion);
      });
      this.active.set(projectId, { projectId, themeVersion, session });
      return found(session);
    });
  }

  async loaded(projectId: string, name: string, themeVersion: string): Promise<ProjectSession | undefined> {
    return this.isLoaded(projectId) ? this.get(projectId, name, themeVersion) : undefined;
  }

  onEvict(fn: (projectId: string) => void): void {
    this.evicted.add(fn);
  }

  onEdit(fn: (projectId: string, themeVersion: string) => void): void {
    this.edited.add(fn);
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
        await deleteProjectFolder(this.projectDir(projectId));
      });
      this.dropped(projectId);
    } finally {
      this.deleting.delete(projectId);
      this.pins.delete(projectId);
    }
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
      if (!idle(entry)) continue;
      const done = await this.serial(id, async () => {
        if (this.active.get(id) !== entry || !idle(entry)) return false;
        await entry.session.close();
        if (this.active.get(id) === entry) this.active.delete(id);
        this.dropped(id);
        return true;
      });
      if (done) evicted.push(id);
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
