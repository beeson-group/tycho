import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, watch, type FSWatcher } from 'node:fs';
import { extname, join } from 'node:path';
import { ROLE_FOLDERS } from '../layout.mjs';

const WATCHED_DIRS: string[] = [ROLE_FOLDERS.image, ROLE_FOLDERS.video];
const MEDIA_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.bmp', '.mp4', '.m4v', '.webm', '.mov', '.ogv']);

export class MediaWatcher {
  private readonly root: string;
  private readonly onChange: () => void;
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly hashes = new Map<string, string>();
  private readonly stamps = new Map<string, string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  rev = 0;

  constructor(root: string, onChange: () => void) {
    this.root = root;
    this.onChange = onChange;
    this.scan(false, true);
    this.attach();
  }

  snapshot(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [path, hash] of this.hashes) out[path] = hash;
    return out;
  }

  refresh(): void {
    if (this.stopped) return;
    this.attach();
    this.scan(true);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    for (const w of this.watchers.values()) w.close();
    this.watchers.clear();
  }

  private attach(): void {
    if (this.stopped) return;
    const listen = (key: string, dir: string, recursive: boolean, react: (name: string | null) => void) => {
      if (this.watchers.has(key) || !existsSync(dir)) return;
      try {
        const w = watch(dir, { recursive }, (_event, name) => react(name === null ? null : String(name)));
        w.on('error', () => {
          w.close();
          this.watchers.delete(key);
        });
        this.watchers.set(key, w);
      } catch {}
    };
    listen('', this.root, false, (name) => {
      if (name === null || WATCHED_DIRS.includes(name)) this.schedule();
    });
    for (const dirName of WATCHED_DIRS) listen(dirName, join(this.root, dirName), true, () => this.schedule());
  }

  private schedule(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.attach();
      this.scan(true);
    }, 60);
  }

  private scan(notify: boolean, lazy = false): void {
    const seen = new Set<string>();
    let changed = false;
    const walk = (dir: string, relBase: string) => {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const abs = join(dir, entry.name);
        const rel = `${relBase}/${entry.name}`;
        if (entry.isDirectory()) {
          walk(abs, rel);
          continue;
        }
        if (!entry.isFile() || !MEDIA_EXT.has(extname(entry.name).toLowerCase())) continue;
        seen.add(rel);
        let st;
        try {
          st = statSync(abs);
        } catch {
          continue;
        }
        const stamp = `${st.ino}:${st.size}:${st.mtimeMs}`;
        if (this.stamps.get(rel) === stamp && this.hashes.has(rel)) continue;
        let hash = '';
        try {
          if (!lazy && st.size <= 16 * 1024 * 1024) {
            hash = createHash('sha256').update(readFileSync(abs)).digest('hex').slice(0, 12);
          } else {
            hash = createHash('sha256').update(stamp).digest('hex').slice(0, 12);
          }
        } catch {
          continue;
        }
        this.stamps.set(rel, stamp);
        if (this.hashes.get(rel) !== hash) {
          this.hashes.set(rel, hash);
          changed = true;
        }
      }
    };
    for (const dirName of WATCHED_DIRS) {
      const full = join(this.root, dirName);
      if (existsSync(full)) walk(full, dirName);
    }
    for (const key of [...this.hashes.keys()]) {
      if (seen.has(key)) continue;
      this.hashes.delete(key);
      this.stamps.delete(key);
      changed = true;
    }
    if (changed) {
      this.rev++;
      if (notify) this.onChange();
    }
  }
}
