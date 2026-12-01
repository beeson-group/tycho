import { join } from 'node:path';
import { openProject, type ProjectSession } from '../../src/edit/project.ts';
import type { ServerConfig } from './config.ts';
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
  private readonly sweeper: ReturnType<typeof setInterval> | null;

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
    return join(this.config.dataDir, 'projects', projectId);
  }

  loadedCount(): number {
    return this.active.size;
  }

  isLoaded(projectId: string): boolean {
    return this.active.has(projectId);
  }

  get(projectId: string, name: string, themeVersion: string): ProjectSession {
    const existing = this.active.get(projectId);
    if (existing && existing.themeVersion === themeVersion) return existing.session;
    if (existing) void existing.session.close();
    const resolved = resolveTheme(this.config, themeVersion);
    const session = openProject({
      root: this.projectDir(projectId),
      name,
      overlays: resolved.overlays,
      managed: true,
      limits: {
        mediaMax: this.config.uploadMaxBytes,
      },
      history: {
        maxBytes: this.config.historyMaxBytes,
      },
      log: (m) => this.log(`[${projectId}] ${m}`),
    });
    this.active.set(projectId, { projectId, themeVersion, session });
    return session;
  }

  async evict(projectId: string): Promise<void> {
    const entry = this.active.get(projectId);
    if (!entry) return;
    this.active.delete(projectId);
    await entry.session.close();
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
    const evicted: string[] = [];
    for (const [id, entry] of [...this.active.entries()]) {
      if (entry.session.activeClients() > 0) continue;
      if (now - entry.session.lastActiveAt() < this.config.idleEvictMs) continue;
      this.active.delete(id);
      await entry.session.close();
      evicted.push(id);
    }
    return evicted;
  }

  async closeAll(): Promise<void> {
    if (this.sweeper) clearInterval(this.sweeper);
    const entries = [...this.active.values()];
    this.active.clear();
    await Promise.all(entries.map((e) => e.session.close()));
  }
}
