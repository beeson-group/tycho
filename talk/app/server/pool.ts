import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { openProject, type ProjectSession } from '../../src/edit/project.ts';
import type { ServerConfig } from './config.ts';
import { deleteProjectFolder, projectFolder } from './files.ts';
import { resolveTheme } from './themes.ts';

type Entry = {
  projectId: string;
  themeVersion: string;
  session: ProjectSession;
};

export class ProjectPool {
  private readonly config: ServerConfig;
  private readonly log: (message: string) => void;
  private readonly active = new Map<string, Entry>();
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly deleting = new Set<string>();
  private readonly leases = new Map<string, number>();
  private readonly sweeper: ReturnType<typeof setInterval> | null;
  private closed = false;

  constructor(config: ServerConfig, log: (message: string) => void = (m) => process.stderr.write(`${m}\n`)) {
    this.config = config;
    this.log = log;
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

  async lease<T>(projectId: string, name: string, themeVersion: string, work: (session: ProjectSession | undefined) => Promise<T>, open = true): Promise<T> {
    this.leases.set(projectId, this.leased(projectId) + 1);
    try {
      const session = open || this.isLoaded(projectId) ? await this.get(projectId, name, themeVersion) : undefined;
      return await work(session);
    } finally {
      const left = this.leased(projectId) - 1;
      if (left > 0) this.leases.set(projectId, left);
      else this.leases.delete(projectId);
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

  async get(projectId: string, name: string, themeVersion: string): Promise<ProjectSession> {
    const existing = this.active.get(projectId);
    if (existing && existing.themeVersion === themeVersion && !this.inFlight.has(projectId) && !this.closed && !this.deleting.has(projectId)) return existing.session;
    return this.serial(projectId, async () => {
      if (this.closed) throw new Error('the server is shutting down');
      if (this.deleting.has(projectId)) throw new Error('project not found');
      const current = this.active.get(projectId);
      if (current && current.themeVersion === themeVersion) return current.session;
      const root = this.projectDir(projectId);
      if (!existsSync(join(root, 'index.html'))) throw new Error('project not found');
      const resolved = resolveTheme(this.config, themeVersion);
      if (current) {
        await current.session.close();
        this.active.delete(projectId);
      }
      const session = openProject({
        root,
        name,
        overlays: resolved.overlays,
        managed: true,
        limits: { mediaMax: this.config.uploadMaxBytes },
        history: { maxBytes: this.config.historyMaxBytes },
        comments: { maxThreads: this.config.commentThreadsMax },
        log: (m) => this.log(`[${projectId}] ${m}`),
      });
      this.active.set(projectId, { projectId, themeVersion, session });
      return session;
    });
  }

  async loaded(projectId: string, name: string, themeVersion: string): Promise<ProjectSession | undefined> {
    return this.isLoaded(projectId) ? this.get(projectId, name, themeVersion) : undefined;
  }

  evict(projectId: string): Promise<void> {
    return this.serial(projectId, async () => {
      const entry = this.active.get(projectId);
      if (!entry) return;
      await entry.session.close();
      if (this.active.get(projectId) === entry) this.active.delete(projectId);
    });
  }

  async remove(projectId: string): Promise<void> {
    this.deleting.add(projectId);
    try {
      await this.evict(projectId);
      await this.serial(projectId, () => deleteProjectFolder(this.projectDir(projectId)));
    } finally {
      this.deleting.delete(projectId);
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
    await Promise.all([...ids].map((id) => this.evict(id)));
  }
}
