import { api, type AppConfig } from './api.ts';

const KEY = 'beeson-slides-offline-projects';
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const ANSWER_MS = 120_000;
const READY_MS = 5000;
const LAZY_ASSETS = ['theme/editor.js', 'theme/session.js', 'theme/editor-session.js', 'theme/session-history.js', 'tex.js'];

export type OfflineAnswer = { ok: boolean; count?: number; error?: string };

function readSet(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeSet(items: string[]): void {
  try {
    if (items.length) localStorage.setItem(KEY, JSON.stringify(items));
    else localStorage.removeItem(KEY);
  } catch {}
}

export function getOfflineProjectIds(): Set<string> {
  return new Set(readSet());
}

export function registerServiceWorker(): void {
  if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(() => {});
}

export function offlineUnavailable(config: AppConfig | null): string | null {
  if (!('serviceWorker' in navigator)) return 'This browser cannot keep projects for offline use.';
  if (config?.deckOrigin && new URL(config.deckOrigin).origin !== window.location.origin) {
    return 'This server shows decks from a separate address, so projects cannot be kept for offline use here.';
  }
  return null;
}

async function worker(): Promise<ServiceWorker | null> {
  if (!('serviceWorker' in navigator)) return null;
  const timeout = new Promise<null>((done) => setTimeout(() => done(null), READY_MS));
  const reg = await Promise.race([navigator.serviceWorker.ready.catch(() => null), timeout]);
  return reg?.active ?? null;
}

async function post(message: Record<string, unknown>): Promise<OfflineAnswer> {
  const active = await worker();
  if (!active) return { ok: false, error: 'The offline worker is not running in this browser.' };
  return new Promise((done) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => done({ ok: false, error: 'The offline worker did not answer.' }), ANSWER_MS);
    channel.port1.onmessage = (ev: MessageEvent<OfflineAnswer>) => {
      clearTimeout(timer);
      done(ev.data && typeof ev.data === 'object' ? ev.data : { ok: false, error: 'The offline worker gave no answer.' });
    };
    active.postMessage(message, [channel.port2]);
  });
}

async function accountKey(userId: string): Promise<string> {
  const bytes = new TextEncoder().encode(`beeson-slides:${userId}`);
  if (crypto.subtle) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(digest.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 128).padEnd(8, '0');
}

export async function bindAccountCache(userId: string): Promise<OfflineAnswer> {
  return post({ type: 'SET_USER', key: await accountKey(userId) });
}

export async function clearAccountCaches(): Promise<OfflineAnswer> {
  writeSet([]);
  return post({ type: 'CLEAR_USER_CACHES' });
}

const relative = (ref: string): boolean => !!ref && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\/)/i.test(ref);

export function deckDependencies(html: string): string[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const refs = new Set<string>();
  for (const el of doc.querySelectorAll('[src], [href], [poster], [data-src]')) {
    if (el.tagName === 'A') continue;
    for (const name of ['src', 'href', 'poster', 'data-src']) {
      const ref = el.getAttribute(name)?.trim().split('#')[0];
      if (ref && relative(ref)) refs.add(ref);
    }
  }
  return [...refs];
}

async function cssDependencies(prefix: string, css: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const file of css) {
    try {
      const res = await fetch(`${prefix}${file}`, { credentials: 'same-origin' });
      if (!res.ok) continue;
      const text = await res.text();
      const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/') + 1) : '';
      for (const m of text.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) {
        const ref = m[1].split(/[?#]/)[0];
        if (!relative(ref)) continue;
        const joined = new URL(ref, `https://x/${dir}`).pathname.slice(1);
        out.push(joined);
      }
    } catch {}
  }
  return out;
}

export async function saveProjectOffline(projectId: string, config: AppConfig | null): Promise<OfflineAnswer> {
  const unavailable = offlineUnavailable(config);
  if (unavailable) return { ok: false, error: unavailable };
  const prefix = `/p/${encodeURIComponent(projectId)}/`;
  let deps: string[];
  try {
    const deck = await api.readFile(projectId, 'index.html');
    deps = deckDependencies(deck.text ?? '');
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'The deck could not be read.' };
  }
  const files = new Set([...LAZY_ASSETS, ...deps]);
  for (const font of await cssDependencies(prefix, deps.filter((d) => d.endsWith('.css')))) files.add(font);
  try {
    const listed = await api.listFiles(projectId);
    for (const f of listed.files) if (f.kind !== 'deck' && f.size <= MAX_FILE_BYTES && /^(?:media|figures)\//.test(f.path)) files.add(f.path);
  } catch {}
  const answer = await post({ type: 'PREFETCH_PROJECT', projectId, urls: [...files].map((f) => `${prefix}${f.split('/').map(encodeURIComponent).join('/')}`) });
  if (answer.ok) writeSet([...readSet().filter((id) => id !== projectId), projectId].slice(-4));
  return answer;
}

export async function removeProjectOffline(projectId: string): Promise<OfflineAnswer> {
  writeSet(readSet().filter((id) => id !== projectId));
  return post({ type: 'EVICT_PROJECT', projectId });
}

export async function clearProjectCache(projectId: string): Promise<OfflineAnswer> {
  return post({ type: 'CLEAR_PROJECT', projectId });
}
