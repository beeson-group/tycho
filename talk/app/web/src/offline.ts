import { api } from './api.ts';

const KEY = 'beeson-slides-offline-projects';
const RECENT_KEY = 'beeson-slides-recent-projects';
const MAX_RECENT = 4;

const CORE_THEME_ASSETS = [
  'theme/beeson.css',
  'theme/beeson.js',
  'theme/editor.js',
  'theme/editor-session.js',
  'theme/session.js',
  'theme/session-history.js',
  'theme/mathjax-config.js',
  'theme/vendor/reveal/reveal.css',
  'theme/vendor/reveal/reveal.js',
  'theme/vendor/mathjax/tex-svg.js',
  'tex.js',
];

function readSet(key: string): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeSet(key: string, items: string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(items));
  } catch {}
}

export function getOfflineProjectIds(): Set<string> {
  return new Set(readSet(KEY));
}

export function registerServiceWorker(): void {
  if ('serviceWorker' in navigator) {
    void navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}

export async function cacheProjectForOffline(projectId: string): Promise<void> {
  const prefix = `/p/${encodeURIComponent(projectId)}/`;
  const urls = [`${prefix}index.html?edit&session`, `${prefix}index.html`, ...CORE_THEME_ASSETS.map((a) => `${prefix}${a}`)];
  try {
    const { files } = await api.listFiles(projectId);
    for (const file of files) {
      if (file.size <= 32 * 1024 * 1024) urls.push(`${prefix}${file.path}`);
    }
  } catch {}
  const reg = await navigator.serviceWorker?.ready.catch(() => null);
  reg?.active?.postMessage({ type: 'CACHE_PROJECT', urls });
}

export async function setProjectOffline(projectId: string, enabled: boolean): Promise<Set<string>> {
  const list = readSet(KEY).filter((id) => id !== projectId);
  if (enabled) {
    list.push(projectId);
    writeSet(KEY, list);
    await cacheProjectForOffline(projectId);
  } else {
    writeSet(KEY, list);
    const reg = await navigator.serviceWorker?.ready.catch(() => null);
    reg?.active?.postMessage({ type: 'EVICT_PROJECT', prefix: `/p/${encodeURIComponent(projectId)}/` });
  }
  return new Set(list);
}

export function markRecentlyOpened(projectId: string): void {
  const recent = [projectId, ...readSet(RECENT_KEY).filter((id) => id !== projectId)].slice(0, MAX_RECENT);
  writeSet(RECENT_KEY, recent);
  void cacheProjectForOffline(projectId);
}
