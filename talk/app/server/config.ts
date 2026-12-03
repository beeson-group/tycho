import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type ServerConfig = {
  port: number;
  host: string;
  publicUrl: string;
  repoRoot: string;
  dataDir: string;
  themesDir: string;
  webDistDir: string;
  currentThemeVersion: string;
  convexUrl: string | null;
  internalSecret: string;
  githubClientId: string;
  githubClientSecret: string;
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
  projectWarnBytes: number;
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

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<ServerConfig> = {}): ServerConfig {
  const here = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(overrides.repoRoot ?? env.SLIDES_REPO_ROOT ?? join(here, '..', '..'));
  let currentThemeVersion = '0.9.0-beta.2';
  try {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
    if (typeof pkg.version === 'string' && pkg.version) currentThemeVersion = pkg.version;
  } catch {}
  const dataDir = resolve(overrides.dataDir ?? env.SLIDES_DATA_DIR ?? join(repoRoot, 'app', '.data'));
  const themesDir = resolve(overrides.themesDir ?? env.SLIDES_THEMES_DIR ?? join(dataDir, 'themes'));
  const webDistDir = resolve(overrides.webDistDir ?? env.SLIDES_WEB_DIST ?? join(repoRoot, 'app', 'web', 'dist'));
  const port = overrides.port ?? positiveInt(env.SLIDES_PORT, 8787);
  const host = overrides.host ?? env.SLIDES_HOST ?? '127.0.0.1';
  const publicUrl = (overrides.publicUrl ?? env.SLIDES_PUBLIC_URL ?? `http://${host}:${port}`).replace(/\/+$/, '');
  const adminLogins = (overrides.adminLogins ?? (env.SLIDES_ADMIN_LOGINS ?? '').split(',')).map((s) => s.trim().toLowerCase()).filter(Boolean);
  const adminExternalIds = (overrides.adminExternalIds ?? (env.SLIDES_ADMIN_EXTERNAL_IDS ?? '').split(','))
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (s.includes(':') ? s : `github:${s}`));
  const deckPort = overrides.deckPort !== undefined ? overrides.deckPort : env.SLIDES_DECK_PORT?.trim() ? positiveInt(env.SLIDES_DECK_PORT, 0) : null;
  const deckOrigin = (overrides.deckOrigin !== undefined ? overrides.deckOrigin : env.SLIDES_DECK_ORIGIN?.trim() || null)?.replace(/\/+$/, '') || null;
  if (deckOrigin && deckPort === null) throw new Error('SLIDES_DECK_ORIGIN needs SLIDES_DECK_PORT, the port that serves it');
  if (deckOrigin && originOf(deckOrigin, 'SLIDES_DECK_ORIGIN') === originOf(publicUrl, 'SLIDES_PUBLIC_URL')) {
    throw new Error('SLIDES_DECK_ORIGIN must differ from the origin of SLIDES_PUBLIC_URL, or decks could act as the signed-in user of the dashboard');
  }
  const showPort = overrides.showPort !== undefined ? overrides.showPort : env.SLIDES_SHOW_PORT?.trim() ? positiveInt(env.SLIDES_SHOW_PORT, 0) : null;
  const showOrigin = (overrides.showOrigin !== undefined ? overrides.showOrigin : env.SLIDES_SHOW_ORIGIN?.trim() || null)?.replace(/\/+$/, '') || null;
  if (showOrigin && showPort === null) throw new Error('SLIDES_SHOW_ORIGIN needs SLIDES_SHOW_PORT, the port that serves it');
  if (showOrigin && [publicUrl, ...(deckOrigin ? [deckOrigin] : [])].some((url) => originOf(url, 'SLIDES_PUBLIC_URL') === originOf(showOrigin, 'SLIDES_SHOW_ORIGIN'))) {
    throw new Error('SLIDES_SHOW_ORIGIN must differ from the origins of SLIDES_PUBLIC_URL and SLIDES_DECK_ORIGIN, or a public deck could act as a signed-in user');
  }
  const devAuth = overrides.devAuth ?? env.SLIDES_DEV_AUTH === '1';
  const allowSharedDeckOrigin = overrides.allowSharedDeckOrigin ?? env.SLIDES_ALLOW_SHARED_DECK_ORIGIN === '1';
  if (!devAuth && deckPort === null && !allowSharedDeckOrigin) {
    throw new Error(
      'decks need an origin of their own: set SLIDES_DECK_PORT and SLIDES_DECK_ORIGIN, or set SLIDES_ALLOW_SHARED_DECK_ORIGIN=1 to serve them from the origin of the dashboard, where a deck can act as the signed-in user and every deck shares one origin',
    );
  }
  let githubAppPrivateKey = overrides.githubAppPrivateKey ?? env.SLIDES_GITHUB_APP_PRIVATE_KEY ?? '';
  if (!githubAppPrivateKey && env.SLIDES_GITHUB_APP_PRIVATE_KEY_PATH) {
    try {
      githubAppPrivateKey = readFileSync(env.SLIDES_GITHUB_APP_PRIVATE_KEY_PATH, 'utf8');
    } catch {}
  }
  githubAppPrivateKey = githubAppPrivateKey.replace(/\\n/g, '\n').trim();
  return {
    port,
    host,
    publicUrl,
    repoRoot,
    dataDir,
    themesDir,
    webDistDir,
    currentThemeVersion: overrides.currentThemeVersion ?? currentThemeVersion,
    convexUrl: overrides.convexUrl !== undefined ? overrides.convexUrl : env.SLIDES_CONVEX_URL?.trim() || null,
    internalSecret: overrides.internalSecret ?? env.SLIDES_INTERNAL_SECRET ?? '',
    githubClientId: overrides.githubClientId ?? env.SLIDES_GITHUB_CLIENT_ID ?? '',
    githubClientSecret: overrides.githubClientSecret ?? env.SLIDES_GITHUB_CLIENT_SECRET ?? '',
    githubOrg: overrides.githubOrg ?? env.SLIDES_GITHUB_ORG ?? '',
    githubAllowedOrgs: (overrides.githubAllowedOrgs ?? (env.SLIDES_GITHUB_ALLOWED_ORGS ?? '').split(',')).map((s) => s.trim()).filter(Boolean),
    githubAppId: overrides.githubAppId ?? env.SLIDES_GITHUB_APP_ID ?? '',
    githubAppPrivateKey,
    githubAppInstallationId: overrides.githubAppInstallationId ?? env.SLIDES_GITHUB_APP_INSTALLATION_ID ?? '',
    githubApiBase: (overrides.githubApiBase ?? env.SLIDES_GITHUB_API_BASE ?? 'https://api.github.com').replace(/\/+$/, ''),
    githubHost: (overrides.githubHost ?? env.SLIDES_GITHUB_HOST ?? 'https://github.com').replace(/\/+$/, ''),
    allowLocalGitRemotes: overrides.allowLocalGitRemotes ?? env.SLIDES_ALLOW_LOCAL_GIT_REMOTES === '1',
    adminLogins,
    adminExternalIds,
    deckPort,
    deckOrigin,
    showPort,
    showOrigin,
    allowSharedDeckOrigin,
    devAuth,
    secureCookies: overrides.secureCookies ?? publicUrl.startsWith('https://'),
    idleEvictMs: overrides.idleEvictMs ?? positiveInt(env.SLIDES_IDLE_EVICT_MS, 15 * 60 * 1000),
    exportConcurrency: overrides.exportConcurrency ?? Math.max(1, positiveInt(env.SLIDES_EXPORT_CONCURRENCY, 1)),
    warmChromeTabs: overrides.warmChromeTabs ?? Math.max(1, positiveInt(env.SLIDES_WARM_CHROME_TABS, 1)),
    warmChromeIdleMs: overrides.warmChromeIdleMs ?? positiveInt(env.SLIDES_WARM_CHROME_IDLE_MS, 5 * 60 * 1000),
    uploadMaxBytes: overrides.uploadMaxBytes ?? positiveInt(env.SLIDES_UPLOAD_MAX_BYTES, 64 * 1024 * 1024),
    exportMaxBytes: overrides.exportMaxBytes ?? positiveInt(env.SLIDES_EXPORT_MAX_BYTES, 2 * 1024 * 1024 * 1024),
    projectWarnBytes: overrides.projectWarnBytes ?? positiveInt(env.SLIDES_PROJECT_WARN_BYTES, 2 * 1024 * 1024 * 1024),
    historyMaxBytes: overrides.historyMaxBytes ?? positiveInt(env.SLIDES_HISTORY_MAX_BYTES, 32 * 1024 * 1024),
    commentThreadsMax: overrides.commentThreadsMax ?? positiveInt(env.SLIDES_COMMENT_THREADS_MAX, 2000),
    projectCookieTtlMs: overrides.projectCookieTtlMs ?? 60 * 60 * 1000,
  };
}
