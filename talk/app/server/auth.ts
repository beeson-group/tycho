import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { ServerConfig } from './config.ts';
import { hashToken, type AppStore, type UserRecord } from './store.ts';

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const hostCookieName = (name: 'slides_session' | 'slides_oauth_state', secure: boolean) => (secure ? `__Host-${name}` : name);

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  const repeated = new Set<string>();
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) {
      if (Object.hasOwn(out, k)) repeated.add(k);
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  for (const k of repeated) delete out[k];
  return out;
}

export function cookieHeader(name: string, value: string, options: { maxAge?: number; secure?: boolean; httpOnly?: boolean; sameSite?: 'Lax' | 'Strict'; path?: string } = {}): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${options.path ?? '/'}`];
  if (options.maxAge !== undefined) parts.push(`Max-Age=${options.maxAge}`);
  if (options.httpOnly !== false) parts.push('HttpOnly');
  parts.push(`SameSite=${options.sameSite ?? 'Lax'}`);
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

export const sessionCookie = (rawSession: string, secure: boolean): string =>
  cookieHeader(hostCookieName('slides_session', secure), rawSession, { maxAge: rawSession ? Math.floor(SESSION_TTL_MS / 1000) : 0, secure });

export function extractToken(req: IncomingMessage, secure: boolean): { raw: string; hash: string; via: 'cookie' | 'bearer' } | null {
  const bearer = bearerOf(req);
  if (bearer) return bearer;
  const raw = parseCookies(req.headers.cookie)[hostCookieName('slides_session', secure)];
  if (raw) return { raw, hash: hashToken(raw), via: 'cookie' };
  return null;
}

export function bearerOf(req: IncomingMessage): { raw: string; hash: string; via: 'bearer' } | null {
  const auth = req.headers.authorization;
  if (typeof auth !== 'string' || !auth.toLowerCase().startsWith('bearer ')) return null;
  const raw = auth.slice(7).trim();
  return raw ? { raw, hash: hashToken(raw), via: 'bearer' } : null;
}

export function apiWriteAllowed(req: IncomingMessage, dashboardOrigin: string): boolean {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  if (bearerOf(req)) return true;
  if (req.headers.origin !== dashboardOrigin) return false;
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  return req.headers['x-slides-app'] === '1' || type === 'application/json';
}

export type TicketPurpose = 'ticket' | 'project';

export type ProjectTicket = { uid: string; pid: string; sid: string; purpose: TicketPurpose; exp: number; n: string };

const ticketKey = (secret: string) => createHash('sha256').update(`slides project ticket\0${secret}`).digest();

export function mintProjectTicket(secret: string, claims: Omit<ProjectTicket, 'n'>): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', ticketKey(secret), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify({ ...claims, n: randomBytes(9).toString('base64url') }), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

export function verifyProjectTicket(secret: string, ticket: string, projectId: string, purpose: TicketPurpose, now = Date.now()): ProjectTicket | null {
  if (typeof ticket !== 'string' || !/^[A-Za-z0-9_-]{40,4096}$/.test(ticket)) return null;
  try {
    const raw = Buffer.from(ticket, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', ticketKey(secret), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const claims = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')) as ProjectTicket;
    if (claims.purpose !== purpose || claims.pid !== projectId || typeof claims.uid !== 'string' || typeof claims.sid !== 'string' || !claims.sid) return null;
    if (typeof claims.exp !== 'number' || claims.exp <= now || typeof claims.n !== 'string') return null;
    return claims;
  } catch {
    return null;
  }
}

export const projectCookieName = (projectId: string) => `slides_proj_${projectId.replace(/[^A-Za-z0-9_-]/g, '_')}`;

export const projectCookiePath = (projectId: string) => `/p/${encodeURIComponent(projectId)}`;

export async function currentUser(
  req: IncomingMessage,
  store: AppStore,
  secureCookies: boolean,
  bearerOnly = false,
): Promise<{ user: UserRecord; tokenHash: string; via: 'cookie' | 'bearer' } | null> {
  const token = bearerOnly ? bearerOf(req) : extractToken(req, secureCookies);
  if (!token) return null;
  const user = await store.whoami(token.hash);
  if (!user) return null;
  if (token.via === 'bearer') await store.touchCliToken(token.hash).catch(() => {});
  return { user, tokenHash: token.hash, via: token.via };
}

export function buildGithubAuthUrl(config: ServerConfig, inviteToken?: string): { url: string; stateCookie: string } {
  const nonce = randomBytes(16).toString('base64url');
  const payload = JSON.stringify({ nonce, invite: inviteToken || '' });
  const encodedState = Buffer.from(payload, 'utf8').toString('base64url');
  const params = new URLSearchParams({
    client_id: config.githubClientId,
    redirect_uri: `${config.publicUrl}/api/auth/github/callback`,
    scope: 'read:user user:email read:org',
    state: encodedState,
  });
  return {
    url: `https://github.com/login/oauth/authorize?${params.toString()}`,
    stateCookie: cookieHeader(hostCookieName('slides_oauth_state', config.secureCookies), encodedState, { maxAge: 600, secure: config.secureCookies }),
  };
}

export async function finishGithubOAuth(
  req: IncomingMessage,
  code: string,
  state: string,
  config: ServerConfig,
  store: AppStore,
): Promise<{ user: UserRecord; sessionCookie: string; clearStateCookie: string }> {
  const stateCookie = hostCookieName('slides_oauth_state', config.secureCookies);
  if (!state || parseCookies(req.headers.cookie)[stateCookie] !== state) throw new Error('The sign-in expired. Please try again.');
  let inviteToken = '';
  try {
    const parsed = JSON.parse(Buffer.from(state, 'base64url').toString('utf8'));
    if (typeof parsed.invite === 'string') inviteToken = parsed.invite;
  } catch {}
  const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: config.githubClientId,
      client_secret: config.githubClientSecret,
      code,
      redirect_uri: `${config.publicUrl}/api/auth/github/callback`,
    }),
  });
  const tokenJson = (await tokenRes.json()) as { access_token?: string; error_description?: string };
  if (!tokenJson.access_token) throw new Error(tokenJson.error_description || 'GitHub OAuth token exchange failed');

  const ghHeaders = { Authorization: `Bearer ${tokenJson.access_token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'tycho-talk-web' };
  const userRes = await fetch('https://api.github.com/user', { headers: ghHeaders });
  if (!userRes.ok) throw new Error('GitHub user lookup failed');
  const profile = (await userRes.json()) as { id: number; login: string; name?: string | null; email?: string | null; avatar_url?: string | null };

  let isOrgMember: boolean | undefined;
  if (config.githubOrg) {
    const orgRes = await fetch(`https://api.github.com/user/memberships/orgs/${encodeURIComponent(config.githubOrg)}`, { headers: ghHeaders });
    if (orgRes.ok) {
      const mem = (await orgRes.json()) as { state?: string };
      isOrgMember = mem.state === 'active';
    } else if (orgRes.status === 404) isOrgMember = false;
  }

  const login = profile.login.toLowerCase();
  const isBootstrapAdmin = config.adminExternalIds.includes(`github:${profile.id}`);
  const isAdminLogin = config.adminLogins.includes(login);
  const rawSession = randomBytes(32).toString('base64url');
  const { user } = await store.authenticateOAuth({
    provider: 'github',
    externalId: String(profile.id),
    login,
    name: profile.name?.trim() || profile.login,
    email: profile.email ?? undefined,
    avatarUrl: profile.avatar_url ?? undefined,
    isOrgMember,
    isBootstrapAdmin,
    isAdminLogin,
    inviteToken: inviteToken || undefined,
    sessionTokenHash: hashToken(rawSession),
    sessionExpiresAt: Date.now() + SESSION_TTL_MS,
  });

  return {
    user,
    sessionCookie: sessionCookie(rawSession, config.secureCookies),
    clearStateCookie: cookieHeader(stateCookie, '', { maxAge: 0, secure: config.secureCookies }),
  };
}

export async function devSignIn(
  input: { login: string; name?: string; inviteToken?: string; isOrgMember?: boolean; externalId?: string },
  config: ServerConfig,
  store: AppStore,
): Promise<{ user: UserRecord; sessionCookie: string }> {
  const login = input.login.trim().toLowerCase();
  if (!login) throw new Error('login is required');
  const externalId = input.externalId?.trim() || login;
  const rawSession = randomBytes(32).toString('base64url');
  const { user } = await store.authenticateOAuth({
    provider: 'local',
    externalId,
    login,
    name: input.name?.trim() || login,
    isOrgMember: input.isOrgMember ?? false,
    isBootstrapAdmin: config.adminExternalIds.includes(`local:${externalId}`),
    isAdminLogin: config.adminLogins.includes(login),
    inviteToken: input.inviteToken || undefined,
    sessionTokenHash: hashToken(rawSession),
    sessionExpiresAt: Date.now() + SESSION_TTL_MS,
  });
  return {
    user,
    sessionCookie: sessionCookie(rawSession, config.secureCookies),
  };
}

export function generateCliToken(): { raw: string; hash: string } {
  const raw = `slides_${randomBytes(24).toString('base64url')}`;
  return { raw, hash: hashToken(raw) };
}
