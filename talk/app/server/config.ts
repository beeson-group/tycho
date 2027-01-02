import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FULL_SIZE } from '../../scripts/record.mjs';
import type { DeckCheck } from '../../src/session/authority.ts';

export type ServerConfig = {
  port: number;
  host: string;
  publicUrl: string;
  repoRoot: string;
  dataDir: string;
  webDistDir: string;
  currentThemeVersion: string;
  internalSecret: string;
  githubClientId: string;
  githubClientSecret: string;
  githubDesktopClientId: string;
  githubDesktopClientSecret: string;
  githubOrg: string;
  githubAllowedOrgs: string[];
  githubAppId: string;
  githubAppPrivateKey: string;
  githubAppInstallationId: string;
  githubApiBase: string;
  githubHost: string;
  allowLocalGitRemotes: boolean;
  adminLogins: string[];
  adminExternalIds: string[];
  deckPort: number | null;
  deckOrigin: string | null;
  showPort: number | null;
  showOrigin: string | null;
  allowSharedDeckOrigin: boolean;
  devAuth: boolean;
  secureCookies: boolean;
  idleEvictMs: number;
  exportConcurrency: number;
  warmChromeTabs: number;
  warmChromeIdleMs: number;
  uploadMaxBytes: number;
  exportMaxBytes: number;
  exportSize: { scale: number; fps: number };
  exportTimeoutMs: number;
  projectWarnBytes: number;
  accountBytes: number;
  freeBytes: number;
  gitRoom?: () => Promise<number>;
  checkDeck?: DeckCheck;
  historyMaxBytes: number;
  commentThreadsMax: number;
  projectCookieTtlMs: number;
};

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function originOf(url: string, name: string): string {
  try {
    return new URL(url).origin;
  } catch {
    throw new Error(`${name} is not a URL: ${url}`);
  }
}

export const projectLabel = (projectId: string): string => createHash('sha256').update(projectId, 'utf8').digest('hex').slice(0, 32);

export const isWildcardOrigin = (origin: string | null): origin is string => !!origin && /^[a-z][a-z0-9+.-]*:\/\/\*[.-]/i.test(origin);

export const projectOrigin = (origin: string, projectId: string): string => (isWildcardOrigin(origin) ? origin.replace('*', projectLabel(projectId)) : origin);

function wildcardOf(raw: string | null, name: string): string | null {
  if (!raw?.includes('*')) return raw;
  originOf(raw, name);
  const url = new URL(raw);
  if (!/^\*[.-][a-z0-9][^*]*$/.test(url.hostname) || raw.split('*').length !== 2 || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`${name} may have a * only at the start of its host, before a dot or a hyphen, as in https://*.decks.example.org or https://*-deck.example.org`);
  }
  return url.origin;
}

function overlaps(a: string, b: string): boolean {
  const [ha, hb] = [new URL(a).hostname, new URL(b).hostname];
  const [wa, wb] = [isWildcardOrigin(a), isWildcardOrigin(b)];
  if (!wa && !wb) return new URL(a).origin === new URL(b).origin;
  if (wa && wb) return ha === hb;
  const [tail, host] = wa ? [ha.slice(1), hb] : [hb.slice(1), ha];
  return host.endsWith(tail) || `.${host}` === tail;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<ServerConfig> = {}): ServerConfig {
  const here = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(overrides.repoRoot ?? env.TYCHO_TALK_REPO_ROOT ?? join(here, '..', '..'));
  let currentThemeVersion = '0.9.0-beta.6';
  try {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
    if (typeof pkg.version === 'string' && pkg.version) currentThemeVersion = pkg.version;
  } catch {}
  const dataDir = resolve(overrides.dataDir ?? env.TYCHO_TALK_DATA_DIR ?? join(repoRoot, 'app', '.data'));
  const webDistDir = resolve(overrides.webDistDir ?? env.TYCHO_TALK_WEB_DIST ?? join(repoRoot, 'app', 'web', 'dist'));
  const port = overrides.port ?? positiveInt(env.TYCHO_TALK_PORT, 8787);
  const host = overrides.host ?? env.TYCHO_TALK_HOST ?? '127.0.0.1';
  const publicUrl = (overrides.publicUrl ?? env.TYCHO_TALK_PUBLIC_URL ?? `http://${host}:${port}`).replace(/\/+$/, '');
  const adminLogins = (overrides.adminLogins ?? (env.TYCHO_TALK_ADMIN_LOGINS ?? '').split(',')).map((s) => s.trim().toLowerCase()).filter(Boolean);
  const adminExternalIds = (overrides.adminExternalIds ?? (env.TYCHO_TALK_ADMIN_EXTERNAL_IDS ?? '').split(','))
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (s.includes(':') ? s : `github:${s}`));
  const deckPort = overrides.deckPort !== undefined ? overrides.deckPort : env.TYCHO_TALK_DECK_PORT?.trim() ? positiveInt(env.TYCHO_TALK_DECK_PORT, 0) : null;
  const deckOrigin = wildcardOf(
    (overrides.deckOrigin !== undefined ? overrides.deckOrigin : env.TYCHO_TALK_DECK_ORIGIN?.trim() || null)?.replace(/\/+$/, '') || null,
    'TYCHO_TALK_DECK_ORIGIN',
  );
  if (deckOrigin && deckPort === null) throw new Error('TYCHO_TALK_DECK_ORIGIN needs TYCHO_TALK_DECK_PORT, the port that serves it');
  if (deckOrigin && overlaps(originOf(deckOrigin, 'TYCHO_TALK_DECK_ORIGIN'), originOf(publicUrl, 'TYCHO_TALK_PUBLIC_URL'))) {
    throw new Error('TYCHO_TALK_DECK_ORIGIN must differ from the origin of TYCHO_TALK_PUBLIC_URL, and a wildcard must not cover its host, or decks could act as the signed-in user of the dashboard');
  }
  const showPort = overrides.showPort !== undefined ? overrides.showPort : env.TYCHO_TALK_SHOW_PORT?.trim() ? positiveInt(env.TYCHO_TALK_SHOW_PORT, 0) : null;
  const showOrigin = wildcardOf(
    (overrides.showOrigin !== undefined ? overrides.showOrigin : env.TYCHO_TALK_SHOW_ORIGIN?.trim() || null)?.replace(/\/+$/, '') || null,
    'TYCHO_TALK_SHOW_ORIGIN',
  );
  if (showOrigin && showPort === null) throw new Error('TYCHO_TALK_SHOW_ORIGIN needs TYCHO_TALK_SHOW_PORT, the port that serves it');
  const taken = [publicUrl, ...(deckOrigin ? [deckOrigin] : [])];
  if (showOrigin && taken.some((url) => overlaps(originOf(url, 'TYCHO_TALK_PUBLIC_URL'), originOf(showOrigin, 'TYCHO_TALK_SHOW_ORIGIN')))) {
    throw new Error('TYCHO_TALK_SHOW_ORIGIN must differ from the origins of TYCHO_TALK_PUBLIC_URL and TYCHO_TALK_DECK_ORIGIN, and a wildcard must not cover their hosts, or a public deck could act as a signed-in user');
  }
  const devAuth = overrides.devAuth ?? env.TYCHO_TALK_DEV_AUTH === '1';
  const allowSharedDeckOrigin = overrides.allowSharedDeckOrigin ?? env.TYCHO_TALK_ALLOW_SHARED_DECK_ORIGIN === '1';
  if (!devAuth && deckPort === null && !allowSharedDeckOrigin) {
    throw new Error(
      'decks need an origin of their own: set TYCHO_TALK_DECK_PORT and TYCHO_TALK_DECK_ORIGIN, or set TYCHO_TALK_ALLOW_SHARED_DECK_ORIGIN=1 to serve them from the origin of the dashboard, where a deck can act as the signed-in user and every deck shares one origin',
    );
  }
  let githubAppPrivateKey = overrides.githubAppPrivateKey ?? env.TYCHO_TALK_GITHUB_APP_PRIVATE_KEY ?? '';
  if (!githubAppPrivateKey && env.TYCHO_TALK_GITHUB_APP_PRIVATE_KEY_PATH) {
    try {
      githubAppPrivateKey = readFileSync(env.TYCHO_TALK_GITHUB_APP_PRIVATE_KEY_PATH, 'utf8');
    } catch {}
  }
  githubAppPrivateKey = githubAppPrivateKey.replace(/\\n/g, '\n').trim();
  return {
    port,
    host,
    publicUrl,
    repoRoot,
    dataDir,
    webDistDir,
    currentThemeVersion: overrides.currentThemeVersion ?? currentThemeVersion,
    internalSecret: overrides.internalSecret ?? env.TYCHO_TALK_INTERNAL_SECRET ?? '',
    githubClientId: overrides.githubClientId ?? env.TYCHO_TALK_GITHUB_CLIENT_ID ?? '',
    githubClientSecret: overrides.githubClientSecret ?? env.TYCHO_TALK_GITHUB_CLIENT_SECRET ?? '',
    githubDesktopClientId: overrides.githubDesktopClientId ?? env.TYCHO_TALK_GITHUB_DESKTOP_CLIENT_ID ?? '',
    githubDesktopClientSecret: overrides.githubDesktopClientSecret ?? env.TYCHO_TALK_GITHUB_DESKTOP_CLIENT_SECRET ?? '',
    githubOrg: overrides.githubOrg ?? env.TYCHO_TALK_GITHUB_ORG ?? '',
    githubAllowedOrgs: (overrides.githubAllowedOrgs ?? (env.TYCHO_TALK_GITHUB_ALLOWED_ORGS ?? '').split(',')).map((s) => s.trim()).filter(Boolean),
    githubAppId: overrides.githubAppId ?? env.TYCHO_TALK_GITHUB_APP_ID ?? '',
    githubAppPrivateKey,
    githubAppInstallationId: overrides.githubAppInstallationId ?? env.TYCHO_TALK_GITHUB_APP_INSTALLATION_ID ?? '',
    githubApiBase: (overrides.githubApiBase ?? env.TYCHO_TALK_GITHUB_API_BASE ?? 'https://api.github.com').replace(/\/+$/, ''),
    githubHost: (overrides.githubHost ?? env.TYCHO_TALK_GITHUB_HOST ?? 'https://github.com').replace(/\/+$/, ''),
    allowLocalGitRemotes: overrides.allowLocalGitRemotes ?? env.TYCHO_TALK_ALLOW_LOCAL_GIT_REMOTES === '1',
    adminLogins,
    adminExternalIds,
    deckPort,
    deckOrigin,
    showPort,
    showOrigin,
    allowSharedDeckOrigin,
    devAuth,
    secureCookies: overrides.secureCookies ?? publicUrl.startsWith('https://'),
    idleEvictMs: overrides.idleEvictMs ?? positiveInt(env.TYCHO_TALK_IDLE_EVICT_MS, 15 * 60 * 1000),
    exportConcurrency: overrides.exportConcurrency ?? Math.max(1, positiveInt(env.TYCHO_TALK_EXPORT_CONCURRENCY, 2)),
    warmChromeTabs: overrides.warmChromeTabs ?? Math.max(1, positiveInt(env.TYCHO_TALK_WARM_CHROME_TABS, 2)),
    warmChromeIdleMs: overrides.warmChromeIdleMs ?? positiveInt(env.TYCHO_TALK_WARM_CHROME_IDLE_MS, 5 * 60 * 1000),
    uploadMaxBytes: overrides.uploadMaxBytes ?? positiveInt(env.TYCHO_TALK_UPLOAD_MAX_BYTES, 64 * 1024 * 1024),
    exportMaxBytes: overrides.exportMaxBytes ?? positiveInt(env.TYCHO_TALK_EXPORT_MAX_BYTES, 2 * 1024 * 1024 * 1024),
    exportSize: overrides.exportSize ?? FULL_SIZE,
    exportTimeoutMs: overrides.exportTimeoutMs ?? (positiveInt(env.TYCHO_TALK_EXPORT_TIMEOUT_MS, 0) || 90 * 60 * 1000),
    projectWarnBytes: overrides.projectWarnBytes ?? positiveInt(env.TYCHO_TALK_PROJECT_WARN_BYTES, 2 * 1024 * 1024 * 1024),
    accountBytes: overrides.accountBytes ?? positiveInt(env.TYCHO_TALK_ACCOUNT_BYTES, 1024 ** 3),
    freeBytes: overrides.freeBytes ?? positiveInt(env.TYCHO_TALK_FREE_BYTES, 5 * 1024 ** 3),
    historyMaxBytes: overrides.historyMaxBytes ?? positiveInt(env.TYCHO_TALK_HISTORY_MAX_BYTES, 32 * 1024 * 1024),
    commentThreadsMax: overrides.commentThreadsMax ?? positiveInt(env.TYCHO_TALK_COMMENT_THREADS_MAX, 2000),
    projectCookieTtlMs: overrides.projectCookieTtlMs ?? 60 * 60 * 1000,
  };
}
