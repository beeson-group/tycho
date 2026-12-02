import { createReadStream, existsSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { extname, join, resolve } from 'node:path';
import { error, MIME, type Request, type Response } from '../../src/edit/http.ts';
import { personIdOf } from '../../src/edit/people.ts';
import { cleanStem, type Caller, type ProjectKind } from '../../src/edit/project.ts';
import { canEdit } from '../../src/session/protocol.ts';
import {
  apiWriteAllowed,
  buildGithubAuthUrl,
  cookieHeader,
  currentUser,
  devSignIn,
  finishGithubOAuth,
  generateCliToken,
  mintProjectTicket,
  parseCookies,
  projectCookieName,
  projectCookiePath,
  SESSION_COOKIE,
  verifyProjectTicket,
} from './auth.ts';
import type { ServerConfig } from './config.ts';
import {
  deleteProjectFolder,
  deleteProjectFile,
  duplicateProjectFolder,
  initProjectFolder,
  listProjectFiles,
  normalizeRelPath,
  ProjectPathError,
  projectSizeBytes,
  readOnlyNoFollow,
  readProjectFile,
  renameProjectFile,
  statProjectFile,
  writeProjectFile,
} from './files.ts';
import { ProjectPool } from './pool.ts';
import { createStore, type AppStore, type ProjectAccess } from './store.ts';
import { listThemeVersions, previewThemeMigration, themeVersionOf, upgradeProjectTheme } from './themes.ts';
import { transferSlideAssets } from './transfer.ts';

export type RunningAppServer = {
  server: Server;
  url: string;
  port: number;
  deckServer: Server | null;
  deckPort: number | null;
  deckOrigin: string | null;
  store: AppStore;
  pool: ProjectPool;
  close: () => Promise<void>;
};

const JSON_MAX = 16 * 1024 * 1024;
const TICKET_TTL_MS = 60_000;
const PROJECT_COOKIE_TTL_MS = 12 * 60 * 60 * 1000;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const SHARED_ORIGIN_CSP = "object-src 'none'; base-uri 'self'; form-action 'self'";
const RAW_CSP = "default-src 'none'; sandbox";

function writeJson(res: ServerResponse, status: number, data: unknown, extraHeaders: Record<string, string | string[]> = {}): void {
  const body = Buffer.from(JSON.stringify(data), 'utf8');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': String(body.length), ...extraHeaders });
  res.end(body);
}

function sendResponse(req: IncomingMessage, res: ServerResponse, response: Response): void {
  if (res.headersSent) return;
  const headers = { ...response.headers };
  const b = response.body;
  const head = req.method === 'HEAD';
  if (b !== undefined && typeof b === 'object' && !Buffer.isBuffer(b)) {
    const length = b.end - b.start + 1;
    headers['Content-Length'] = String(length);
    res.writeHead(response.status, headers);
    if (head || length <= 0) {
      res.end();
      return;
    }
    const stream = createReadStream(b.file, { start: b.start, end: b.end });
    stream.on('error', () => res.destroy());
    stream.on('end', () => (stream.bytesRead < length ? res.destroy() : res.end()));
    stream.pipe(res, { end: false });
    return;
  }
  const bytes = b === undefined ? Buffer.alloc(0) : Buffer.isBuffer(b) ? b : Buffer.from(b);
  headers['Content-Length'] = String(bytes.length);
  res.writeHead(response.status, headers);
  res.end(head ? undefined : bytes);
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    length += (chunk as Buffer).length;
    if (length > limit) throw new Error('body too large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readBody(req, JSON_MAX);
  if (!raw.length) return {};
  const parsed = JSON.parse(raw.toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('JSON object required');
  return parsed as Record<string, unknown>;
}

function toProjectRequest(req: IncomingMessage, pathname: string, query: string, body: Buffer): Request {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(', ') : v;
  return { method: req.method ?? 'GET', path: pathname, query, headers, body, direct: true };
}

function statusFromError(message: string): number {
  if (/sign in|unauthorized/i.test(message)) return 401;
  if (/shutting down/i.test(message)) return 503;
  if (/changed during/i.test(message)) return 409;
  if (/permission|disabled|denied|membership|cannot disable|already owner|browser session/i.test(message)) return 403;
  if (/not found/i.test(message)) return 404;
  if (/too large/i.test(message)) return 413;
  return 400;
}

function serveStaticSpa(req: IncomingMessage, res: ServerResponse, webDistDir: string, pathname: string): boolean {
  if (!existsSync(webDistDir)) return false;
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const candidate = resolve(webDistDir, rel);
  let target: string | null = null;
  if (candidate.startsWith(resolve(webDistDir)) && existsSync(candidate) && statSync(candidate).isFile()) {
    target = candidate;
  } else if (!pathname.startsWith('/api/') && !pathname.startsWith('/p/') && !pathname.startsWith('/s/')) {
    const fallback = join(webDistDir, 'index.html');
    if (existsSync(fallback)) target = fallback;
  }
  if (!target) return false;
  const ext = extname(target).toLowerCase();
  const info = statSync(target);
  const immutable = pathname.startsWith('/assets/');
  res.writeHead(200, {
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Content-Length': String(info.size),
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  createReadStream(target).pipe(res);
  return true;
}

export async function startAppServer(
  config: ServerConfig,
  options: { store?: AppStore; log?: (message: string) => void } = {},
): Promise<RunningAppServer> {
  const log = options.log ?? ((m: string) => process.stderr.write(`${m}\n`));
  const store = options.store ?? createStore(config.convexUrl, config.internalSecret, config.dataDir);
  const pool = new ProjectPool(config, log);
  const ticketSecret = config.internalSecret || randomBytes(32).toString('base64url');
  const usedTickets = new Map<string, number>();
  let closing = false;
  let publicUrl = config.publicUrl;
  let dashboardOrigin = '';
  let deckOrigin: string | null = null;

  const ticketFor = (access: ProjectAccess, ttl: number) =>
    mintProjectTicket(ticketSecret, { uid: access.user.id, pid: access.project.id, role: access.role, name: access.user.name, exp: Date.now() + ttl });

  async function recheck(tokenHash: string, projectId: string, allowed: (role: ProjectAccess['role']) => boolean): Promise<ProjectAccess | null> {
    const again = await store.getAccess(tokenHash, projectId).catch(() => null);
    return again && allowed(again.role) ? again : null;
  }

  const anyRole = () => true;

  async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const method = req.method ?? 'GET';
    const path = url.pathname;
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (!SAFE_METHODS.has(method) && !apiWriteAllowed(req, dashboardOrigin)) {
      writeJson(res, 403, { error: 'cross-origin write rejected' });
      return;
    }

    if (path === '/api/health' && method === 'GET') {
      writeJson(res, 200, { ok: true, loadedProjects: pool.loadedCount(), themeVersion: config.currentThemeVersion });
      return;
    }

    if (path === '/api/config' && method === 'GET') {
      writeJson(res, 200, {
        githubEnabled: !!(config.githubClientId && config.githubClientSecret),
        devAuth: config.devAuth,
        currentThemeVersion: config.currentThemeVersion,
        availableThemeVersions: listThemeVersions(config),
        deckOrigin,
        limits: {
          idleEvictMs: config.idleEvictMs,
          exportConcurrency: config.exportConcurrency,
          warmChromeTabs: config.warmChromeTabs,
          uploadMaxBytes: config.uploadMaxBytes,
          projectWarnBytes: config.projectWarnBytes,
        },
      });
      return;
    }

    if (path === '/api/auth/github' && method === 'GET') {
      if (!config.githubClientId || !config.githubClientSecret) {
        writeJson(res, 503, { error: 'GitHub OAuth is not configured on this server' });
        return;
      }
      const invite = url.searchParams.get('invite') ?? undefined;
      const { url: redirect, stateCookie } = buildGithubAuthUrl({ ...config, publicUrl }, invite);
      res.writeHead(302, { Location: redirect, 'Set-Cookie': stateCookie, 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    if (path === '/api/auth/github/callback' && method === 'GET') {
      const code = url.searchParams.get('code') ?? '';
      const state = url.searchParams.get('state') ?? '';
      try {
        const { sessionCookie, clearStateCookie } = await finishGithubOAuth(req, code, state, { ...config, publicUrl }, store);
        res.writeHead(302, { Location: '/', 'Set-Cookie': [sessionCookie, clearStateCookie], 'Cache-Control': 'no-store' });
        res.end();
      } catch (e) {
        const msg = encodeURIComponent((e as Error).message);
        res.writeHead(302, { Location: `/login?error=${msg}`, 'Cache-Control': 'no-store' });
        res.end();
      }
      return;
    }

    if (path === '/api/auth/dev-login' && method === 'POST') {
      if (!config.devAuth) {
        writeJson(res, 404, { error: 'not found' });
        return;
      }
      const body = await readJsonBody(req);
      const { user, sessionCookie } = await devSignIn(
        {
          login: String(body.login ?? ''),
          name: typeof body.name === 'string' ? body.name : undefined,
          inviteToken: typeof body.inviteToken === 'string' ? body.inviteToken : undefined,
          isOrgMember: body.isOrgMember === true,
          externalId: typeof body.externalId === 'string' ? body.externalId : undefined,
        },
        config,
        store,
      );
      writeJson(res, 200, { user }, { 'Set-Cookie': sessionCookie });
      return;
    }

    if (path === '/api/auth/logout' && method === 'POST') {
      const auth = await currentUser(req, store);
      if (auth) await store.signOut(auth.tokenHash);
      writeJson(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader(SESSION_COOKIE, '', { maxAge: 0, secure: config.secureCookies }) });
      return;
    }

    if (path === '/api/auth/me' && method === 'GET') {
      const auth = await currentUser(req, store);
      if (!auth) {
        writeJson(res, 200, { user: null });
        return;
      }
      writeJson(res, 200, { user: auth.user });
      return;
    }

    const auth = await currentUser(req, store);
    if (!auth) {
      writeJson(res, 401, { error: 'sign in required' });
      return;
    }

    if (path === '/api/auth/cli-tokens') {
      if (method === 'GET') {
        writeJson(res, 200, { tokens: await store.listCliTokens(auth.tokenHash) });
        return;
      }
      if (method === 'POST') {
        const body = await readJsonBody(req);
        const { raw, hash } = generateCliToken();
        const created = await store.createCliToken(auth.tokenHash, hash, String(body.name ?? 'Laptop CLI'));
        writeJson(res, 201, { id: created.id, token: raw });
        return;
      }
    }

    const cliDelete = /^\/api\/auth\/cli-tokens\/([^/]+)$/.exec(path);
    if (cliDelete && method === 'DELETE') {
      await store.revokeCliToken(auth.tokenHash, decodeURIComponent(cliDelete[1]));
      writeJson(res, 200, { ok: true });
      return;
    }

    if (path === '/api/projects') {
      if (method === 'GET') {
        const dashboard = await store.listDashboard(auth.tokenHash);
        writeJson(res, 200, {
          ...dashboard,
          currentThemeVersion: config.currentThemeVersion,
          projectWarnBytes: config.projectWarnBytes,
        });
        return;
      }
      if (method === 'POST') {
        const body = await readJsonBody(req);
        const title = String(body.title ?? '').trim() || 'Untitled Talk';
        const kind: ProjectKind = body.kind === 'poster' ? 'poster' : 'talk';
        const template = body.template === 'demo' ? 'demo' : 'blank';
        const slug = `${cleanStem(title, 'talk')}-${randomBytes(3).toString('hex')}`;
        const project = await store.createProject(auth.tokenHash, {
          slug,
          title,
          kind,
          themeVersion: config.currentThemeVersion,
        });
        const dir = pool.projectDir(project.id);
        try {
          initProjectFolder(dir, { title: project.title, kind: project.kind, themeVersion: project.themeVersion, template, repoRoot: config.repoRoot });
        } catch (e) {
          log(`could not create the folder of ${project.id}: ${(e as Error).message}`);
          await store.deleteProject(auth.tokenHash, project.id).catch(() => {});
          deleteProjectFolder(dir);
          writeJson(res, 500, { error: 'the project folder could not be created' });
          return;
        }
        const sizeBytes = await projectSizeBytes(dir);
        const updated = await store.updateProject(auth.tokenHash, project.id, { sizeBytes });
        writeJson(res, 201, { project: { ...updated, role: 'owner' } });
        return;
      }
    }

    const projectMatch = /^\/api\/projects\/([^/]+)(?:\/(.*))?$/.exec(path);
    if (projectMatch) {
      const projectId = decodeURIComponent(projectMatch[1]);
      const sub = projectMatch[2] ?? '';

      if (sub === 'invite/respond' && method === 'POST') {
        const body = await readJsonBody(req);
        const action = body.action === 'decline' ? 'decline' : 'accept';
        writeJson(res, 200, await store.respondInvite(auth.tokenHash, projectId, action));
        return;
      }

      const access = await store.getAccess(auth.tokenHash, projectId);
      if (!access) {
        writeJson(res, 404, { error: 'project not found' });
        return;
      }
      const { project, role } = access;
      const dir = pool.projectDir(project.id);

      if (sub === '') {
        if (method === 'GET') {
          const sizeBytes = await projectSizeBytes(dir);
          writeJson(res, 200, {
            project: { ...project, sizeBytes, role },
            currentThemeVersion: config.currentThemeVersion,
            upgradeAvailable: project.themeVersion !== config.currentThemeVersion,
            sizeWarning: sizeBytes >= config.projectWarnBytes,
            projectWarnBytes: config.projectWarnBytes,
          });
          return;
        }
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          if (!(await recheck(auth.tokenHash, project.id, canEdit))) {
            writeJson(res, 403, { error: 'editor permission required' });
            return;
          }
          const updated = await store.updateProject(auth.tokenHash, project.id, {
            ...(typeof body.title === 'string' ? { title: body.title } : {}),
            ...(typeof body.githubRepo === 'string' ? { githubRepo: body.githubRepo } : {}),
            ...(typeof body.githubBranch === 'string' ? { githubBranch: body.githubBranch } : {}),
            ...(typeof body.autoBackupMinutes === 'number' ? { autoBackupMinutes: body.autoBackupMinutes } : {}),
          });
          writeJson(res, 200, { project: { ...updated, role } });
          return;
        }
        if (method === 'DELETE') {
          await store.deleteProject(auth.tokenHash, project.id);
          await pool.remove(project.id);
          writeJson(res, 200, { ok: true });
          return;
        }
      }

      if (sub === 'ticket' && method === 'POST') {
        const ticket = ticketFor(access, TICKET_TTL_MS);
        writeJson(res, 200, { ticket, launchUrl: `${deckOrigin ?? dashboardOrigin}/p/${encodeURIComponent(project.id)}/.auth?ticket=${encodeURIComponent(ticket)}` });
        return;
      }

      if (sub === 'duplicate' && method === 'POST') {
        const body = await readJsonBody(req);
        if (!(await recheck(auth.tokenHash, project.id, anyRole))) {
          writeJson(res, 404, { error: 'project not found' });
          return;
        }
        const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : `${project.title} (Copy)`;
        const slug = `${cleanStem(title, 'talk')}-${randomBytes(3).toString('hex')}`;
        const copy = await store.createProject(auth.tokenHash, {
          slug,
          title,
          kind: project.kind,
          themeVersion: project.themeVersion,
        });
        const copyDir = pool.projectDir(copy.id);
        try {
          const source = await pool.loaded(project.id, project.slug, project.themeVersion);
          const deck = source ? Buffer.from(`${source.disk.bom ? '\ufeff' : ''}${source.authority.text}`, 'utf8') : undefined;
          duplicateProjectFolder(dir, copyDir, { title: copy.title, kind: copy.kind, themeVersion: copy.themeVersion, deck });
        } catch (e) {
          log(`could not duplicate ${project.id}: ${(e as Error).message}`);
          await store.deleteProject(auth.tokenHash, copy.id).catch(() => {});
          deleteProjectFolder(copyDir);
          writeJson(res, 500, { error: 'the project could not be duplicated' });
          return;
        }
        const sizeBytes = await projectSizeBytes(copyDir);
        const updated = await store.updateProject(auth.tokenHash, copy.id, { sizeBytes });
        writeJson(res, 201, { project: { ...updated, role: 'owner' } });
        return;
      }

      if (sub === 'shares') {
        if (method === 'GET') {
          writeJson(res, 200, { members: await store.listMembers(auth.tokenHash, project.id) });
          return;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const targetRole = body.role === 'viewer' ? 'viewer' : 'editor';
          const result = await store.shareProject(auth.tokenHash, project.id, String(body.login ?? ''), targetRole);
          writeJson(res, 200, result);
          return;
        }
      }

      const revokeMatch = /^shares\/([^/]+)$/.exec(sub);
      if (revokeMatch && method === 'DELETE') {
        const targetUserId = decodeURIComponent(revokeMatch[1]);
        const result = await store.revokeMember(auth.tokenHash, project.id, targetUserId);
        await pool.disconnectUser(project.id, targetUserId, result.revokedBy);
        writeJson(res, 200, { ok: true });
        return;
      }

      if (sub === 'show-link' && method === 'POST') {
        const body = await readJsonBody(req);
        const enabled = body.enabled !== false;
        const rotate = body.rotate === true;
        const token = rotate || (!project.showLinkToken && enabled) ? randomBytes(18).toString('base64url') : undefined;
        const result = await store.setShowLink(auth.tokenHash, project.id, enabled, token);
        writeJson(res, 200, {
          ...result,
          url: result.showLinkEnabled && result.showLinkToken ? `${deckOrigin ?? publicUrl}/s/${result.showLinkToken}/` : null,
        });
        return;
      }

      if (sub === 'theme-upgrade') {
        if (method === 'GET') {
          const session = await pool.get(project.id, project.slug, project.themeVersion);
          const preview = previewThemeMigration(session.authority.text);
          writeJson(res, 200, {
            currentVersion: project.themeVersion,
            targetVersion: config.currentThemeVersion,
            hits: preview.hits,
          });
          return;
        }
        if (method === 'POST') {
          if (!canEdit(role)) {
            writeJson(res, 403, { error: 'editor permission required' });
            return;
          }
          const body = await readJsonBody(req);
          const targetVersion = themeVersionOf(config, body.targetVersion);
          if (!targetVersion) {
            writeJson(res, 400, { error: 'this theme version is not installed on the server' });
            return;
          }
          if (!(await recheck(auth.tokenHash, project.id, canEdit))) {
            writeJson(res, 403, { error: 'editor permission required' });
            return;
          }
          const session = await pool.get(project.id, project.slug, project.themeVersion);
          const result = await upgradeProjectTheme(session, targetVersion, personIdOf(auth.user.id));
          await store.updateProject(auth.tokenHash, project.id, { themeVersion: targetVersion });
          await pool.evict(project.id);
          writeJson(res, 200, result);
          return;
        }
      }

      if (sub === 'files' && method === 'GET') {
        const files = await listProjectFiles(dir);
        const sizeBytes = await projectSizeBytes(dir);
        writeJson(res, 200, { files, sizeBytes, sizeWarning: sizeBytes >= config.projectWarnBytes });
        return;
      }

      if (sub === 'files-rename' && method === 'POST') {
        if (!canEdit(role)) {
          writeJson(res, 403, { error: 'editor permission required' });
          return;
        }
        const body = await readJsonBody(req);
        if (!(await recheck(auth.tokenHash, project.id, canEdit))) {
          writeJson(res, 403, { error: 'editor permission required' });
          return;
        }
        const session = await pool.loaded(project.id, project.slug, project.themeVersion);
        const result = await renameProjectFile(dir, String(body.from ?? ''), String(body.to ?? ''), session);
        if (!result.ok) {
          writeJson(res, result.status, { error: result.error });
          return;
        }
        writeJson(res, 200, result);
        return;
      }

      if (sub.startsWith('files/')) {
        const relPath = sub
          .slice('files/'.length)
          .split('/')
          .map((s) => decodeURIComponent(s))
          .join('/');
        if (method === 'GET' && url.searchParams.get('raw') === '1') {
          const file = await statProjectFile(dir, relPath);
          if (!file) {
            writeJson(res, 404, { error: 'file not found' });
            return;
          }
          const handle = await open(file.full, readOnlyNoFollow).catch(() => null);
          if (!handle) {
            writeJson(res, 404, { error: 'file not found' });
            return;
          }
          const stream = handle.createReadStream();
          stream.on('error', () => res.destroy());
          res.writeHead(200, {
            'Content-Type': MIME[extname(file.rel).toLowerCase()] ?? 'application/octet-stream',
            'Content-Length': String(file.size),
            'Cache-Control': 'no-store',
            'Content-Security-Policy': RAW_CSP,
          });
          stream.pipe(res);
          res.on('close', () => stream.destroy());
          return;
        }
        if (method === 'GET') {
          const found = await readProjectFile(dir, relPath);
          if (!found) {
            writeJson(res, 404, { error: 'file not found' });
            return;
          }
          writeJson(res, 200, {
            path: relPath,
            isText: found.isText,
            size: found.bytes.length,
            ...(found.isText ? { text: found.bytes.toString('utf8') } : { base64: found.bytes.toString('base64') }),
          });
          return;
        }
        if (method === 'PUT') {
          if (!canEdit(role)) {
            writeJson(res, 403, { error: 'editor permission required' });
            return;
          }
          const bytes = await readBody(req, config.uploadMaxBytes);
          if (!(await recheck(auth.tokenHash, project.id, canEdit))) {
            writeJson(res, 403, { error: 'editor permission required' });
            return;
          }
          const session = normalizeRelPath(relPath) === 'index.html' ? await pool.get(project.id, project.slug, project.themeVersion) : await pool.loaded(project.id, project.slug, project.themeVersion);
          const result = await writeProjectFile(dir, relPath, bytes, config.uploadMaxBytes, session, personIdOf(auth.user.id));
          if (!result.ok) {
            writeJson(res, result.status, { error: result.error });
            return;
          }
          writeJson(res, 200, result);
          return;
        }
        if (method === 'DELETE') {
          if (!canEdit(role)) {
            writeJson(res, 403, { error: 'editor permission required' });
            return;
          }
          const session = await pool.loaded(project.id, project.slug, project.themeVersion);
          const result = await deleteProjectFile(dir, relPath, session);
          if (!result.ok) {
            writeJson(res, result.status, { error: result.error });
            return;
          }
          writeJson(res, 200, result);
          return;
        }
      }

      if (sub === 'transfer-slide' && method === 'POST') {
        if (!canEdit(role)) {
          writeJson(res, 403, { error: 'editor permission required' });
          return;
        }
        const body = await readJsonBody(req);
        const sourceProjectId = String(body.sourceProjectId ?? '');
        const slideHtml = String(body.slideHtml ?? '');
        if (!sourceProjectId || !slideHtml) {
          writeJson(res, 400, { error: 'sourceProjectId and slideHtml are required' });
          return;
        }
        if (!(await recheck(auth.tokenHash, project.id, canEdit))) {
          writeJson(res, 403, { error: 'editor permission required' });
          return;
        }
        const sourceAccess = await store.getAccess(auth.tokenHash, sourceProjectId);
        if (!sourceAccess) {
          writeJson(res, 403, { error: 'no read access to source project' });
          return;
        }
        const targetSession = await pool.loaded(project.id, project.slug, project.themeVersion);
        const transferred = await transferSlideAssets(pool.projectDir(sourceAccess.project.id), dir, slideHtml, targetSession);
        writeJson(res, 200, transferred);
        return;
      }
    }

    if (path.startsWith('/api/admin/')) {
      if (auth.user.role !== 'admin') {
        writeJson(res, 403, { error: 'admin permission required' });
        return;
      }
      if (path === '/api/admin/users' && method === 'GET') {
        writeJson(res, 200, { users: await store.listUsers(auth.tokenHash) });
        return;
      }
      const userStatus = /^\/api\/admin\/users\/([^/]+)\/status$/.exec(path);
      if (userStatus && method === 'POST') {
        const targetUserId = decodeURIComponent(userStatus[1]);
        const body = await readJsonBody(req);
        const status = body.status === 'disabled' ? 'disabled' : 'active';
        const resStatus = await store.setUserStatus(auth.tokenHash, targetUserId, status);
        if (status === 'disabled') await pool.disconnectUserEverywhere(targetUserId, resStatus.by);
        writeJson(res, 200, { ok: true, status });
        return;
      }
      if (path === '/api/admin/projects' && method === 'GET') {
        writeJson(res, 200, { projects: await store.listAllProjects(auth.tokenHash) });
        return;
      }
      const reassign = /^\/api\/admin\/projects\/([^/]+)\/reassign$/.exec(path);
      if (reassign && method === 'POST') {
        const body = await readJsonBody(req);
        await store.reassignProjectOwner(auth.tokenHash, decodeURIComponent(reassign[1]), String(body.newOwnerId ?? ''));
        writeJson(res, 200, { ok: true });
        return;
      }
      if (path === '/api/admin/allowlist') {
        if (method === 'GET') {
          writeJson(res, 200, { allowlist: await store.listAllowlist(auth.tokenHash) });
          return;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const created = await store.addAllowlist(auth.tokenHash, String(body.login ?? ''), typeof body.note === 'string' ? body.note : undefined);
          writeJson(res, 201, created);
          return;
        }
      }
      const allowDelete = /^\/api\/admin\/allowlist\/([^/]+)$/.exec(path);
      if (allowDelete && method === 'DELETE') {
        await store.removeAllowlist(auth.tokenHash, decodeURIComponent(allowDelete[1]));
        writeJson(res, 200, { ok: true });
        return;
      }
      if (path === '/api/admin/invites') {
        if (method === 'GET') {
          writeJson(res, 200, { invites: await store.listInvites(auth.tokenHash) });
          return;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const token = randomBytes(16).toString('base64url');
          const maxUses = Number.isInteger(body.maxUses) ? Number(body.maxUses) : 1;
          const expiresAt = typeof body.expiresInDays === 'number' && body.expiresInDays > 0 ? Date.now() + body.expiresInDays * 86400 * 1000 : undefined;
          const created = await store.createInvite(auth.tokenHash, token, maxUses, expiresAt);
          writeJson(res, 201, { ...created, url: `${publicUrl}/login?invite=${encodeURIComponent(created.token)}` });
          return;
        }
      }
      const inviteDelete = /^\/api\/admin\/invites\/([^/]+)$/.exec(path);
      if (inviteDelete && method === 'DELETE') {
        await store.revokeInvite(auth.tokenHash, decodeURIComponent(inviteDelete[1]));
        writeJson(res, 200, { ok: true });
        return;
      }
    }

    writeJson(res, 404, { error: 'not found' });
  }

  function rawQueryWithout(search: string, name: string): string {
    const kept = search
      .replace(/^\?/, '')
      .split('&')
      .filter((part) => part && part.split('=')[0] !== name);
    return kept.length ? `?${kept.join('&')}` : '';
  }

  async function projectCaller(req: IncomingMessage, projectId: string, deck: boolean): Promise<ProjectAccess | 'none' | null> {
    const bearer = await currentUser(req, store, deck);
    if (bearer) return store.getAccess(bearer.tokenHash, projectId);
    const raw = parseCookies(req.headers.cookie)[projectCookieName(projectId)];
    const claims = raw ? verifyProjectTicket(ticketSecret, raw, projectId) : null;
    if (claims) return store.getAccessForUser(claims.uid, projectId);
    return 'none';
  }

  async function serveProjectRoute(req: IncomingMessage, res: ServerResponse, url: URL, match: RegExpExecArray, deck: boolean): Promise<void> {
    const projectId = decodeURIComponent(match[1]);
    const base = `/p/${encodeURIComponent(projectId)}`;
    if (!match[2]) {
      res.writeHead(302, { Location: `${base}/${url.search}` });
      res.end();
      return;
    }
    const rest = match[2].slice(1);
    if (rest === '.auth') {
      const claims = verifyProjectTicket(ticketSecret, url.searchParams.get('ticket') ?? '', projectId);
      const now = Date.now();
      for (const [nonce, exp] of usedTickets) if (exp <= now) usedTickets.delete(nonce);
      if (!claims || usedTickets.has(claims.n)) {
        sendResponse(req, res, error(401, 'this link has expired, open the deck again from the dashboard'));
        return;
      }
      usedTickets.set(claims.n, claims.exp);
      const access = await store.getAccessForUser(claims.uid, projectId);
      if (!access) {
        sendResponse(req, res, error(403, 'access denied'));
        return;
      }
      const secure = (deckOrigin ?? publicUrl).startsWith('https://') || config.secureCookies;
      res.writeHead(302, {
        Location: `${base}/index.html${rawQueryWithout(url.search, 'ticket')}`,
        'Set-Cookie': cookieHeader(projectCookieName(projectId), ticketFor(access, PROJECT_COOKIE_TTL_MS), {
          maxAge: Math.floor(PROJECT_COOKIE_TTL_MS / 1000),
          secure,
          path: projectCookiePath(projectId),
        }),
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store',
      });
      res.end();
      return;
    }
    if (!deck && deckOrigin) {
      const auth = await currentUser(req, store);
      if (!auth) {
        sendResponse(req, res, error(401, 'sign in required'));
        return;
      }
      const access = await store.getAccess(auth.tokenHash, projectId);
      if (!access) {
        sendResponse(req, res, error(403, 'access denied'));
        return;
      }
      const query = rawQueryWithout(url.search, 'ticket').replace(/^\?/, '&');
      res.writeHead(302, { Location: `${deckOrigin}${base}/.auth?ticket=${encodeURIComponent(ticketFor(access, TICKET_TTL_MS))}${query}`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
      res.end();
      return;
    }
    const access = await projectCaller(req, projectId, deck);
    if (access === 'none') {
      sendResponse(req, res, error(401, 'sign in required'));
      return;
    }
    if (!access) {
      sendResponse(req, res, error(403, 'access denied'));
      return;
    }
    const limit = req.method === 'PUT' ? config.uploadMaxBytes : JSON_MAX;
    let body: Buffer;
    try {
      body = await readBody(req, limit);
    } catch {
      sendResponse(req, res, error(413, 'the body is too large'));
      return;
    }
    const again = await projectCaller(req, projectId, deck);
    if (!again || again === 'none' || again.role !== access.role) {
      sendResponse(req, res, error(403, 'access denied'));
      return;
    }
    const session = await pool.get(again.project.id, again.project.slug, again.project.themeVersion);
    const caller: Caller = { userId: again.user.id, name: again.user.name, role: again.role, direct: true };
    const query = url.search.startsWith('?') ? url.search.slice(1) : '';
    const response = await session.handle(toProjectRequest(req, url.pathname, query, body), rest, caller);
    sendResponse(req, res, { ...response, headers: { ...protect(response.headers), 'x-edit-command': '1' } });
  }

  function protect(headers: Record<string, string>): Record<string, string> {
    if (deckOrigin || Object.keys(headers).some((k) => k.toLowerCase() === 'content-security-policy')) return headers;
    return { ...headers, 'Content-Security-Policy': SHARED_ORIGIN_CSP };
  }

  async function serveShowRoute(req: IncomingMessage, res: ServerResponse, url: URL, match: RegExpExecArray, deck: boolean): Promise<void> {
    if (!deck && deckOrigin) {
      res.writeHead(302, { Location: `${deckOrigin}${url.pathname}${url.search}`, 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    const showToken = decodeURIComponent(match[1]);
    if (!match[2]) {
      res.writeHead(302, { Location: `/s/${encodeURIComponent(showToken)}/${url.search}` });
      res.end();
      return;
    }
    const project = await store.getByShowToken(showToken);
    if (!project) {
      sendResponse(req, res, error(404, 'show link not found'));
      return;
    }
    const session = await pool.get(project.id, project.slug, project.themeVersion);
    const caller: Caller = { userId: `show:${showToken}`, name: 'Show', role: 'show', direct: true };
    const query = url.search.startsWith('?') ? url.search.slice(1) : '';
    const response = await session.handle(toProjectRequest(req, url.pathname, query, Buffer.alloc(0)), match[2].slice(1), caller);
    sendResponse(req, res, { ...response, headers: protect(response.headers) });
  }

  async function onRequest(req: IncomingMessage, res: ServerResponse, deck: boolean): Promise<void> {
    if (closing) {
      writeJson(res, 503, { error: 'the server is shutting down' }, { Connection: 'close' });
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = url.pathname;

    if (!deck && pathname.startsWith('/api/')) {
      try {
        await handleApi(req, res, url);
      } catch (e) {
        const message = (e as Error).message || 'request failed';
        writeJson(res, e instanceof ProjectPathError ? e.status : statusFromError(message), { error: message });
      }
      return;
    }

    const projectRoute = /^\/p\/([^/]+)(\/.*)?$/.exec(pathname);
    if (projectRoute) {
      try {
        await serveProjectRoute(req, res, url, projectRoute, deck);
      } catch (e) {
        const message = (e as Error).message || 'request failed';
        sendResponse(req, res, error(statusFromError(message), message));
      }
      return;
    }

    const showRoute = /^\/s\/([^/]+)(\/.*)?$/.exec(pathname);
    if (showRoute) {
      await serveShowRoute(req, res, url, showRoute, deck);
      return;
    }

    if (!deck && serveStaticSpa(req, res, config.webDistDir, pathname)) return;

    writeJson(res, 404, { error: 'not found' });
  }

  const listen = async (port: number, deck: boolean): Promise<{ server: Server; port: number }> => {
    const server = createServer((req, res) => {
      void onRequest(req, res, deck).catch((e) => {
        log(`request failed: ${(e as Error).message}`);
        if (!res.headersSent) writeJson(res, 500, { error: 'internal server error' });
        else res.destroy();
      });
    });
    server.headersTimeout = 20_000;
    server.requestTimeout = 120_000;
    await new Promise<void>((done, fail) => {
      server.once('error', fail);
      server.listen(port, config.host, () => {
        server.removeListener('error', fail);
        done();
      });
    });
    return { server, port: (server.address() as { port: number }).port };
  };

  const main = await listen(config.port, false);
  const url = `http://${config.host}:${main.port}`;
  if (config.port === 0 && /:0$/.test(publicUrl)) publicUrl = url;
  dashboardOrigin = new URL(publicUrl).origin;
  const deckListener = config.deckPort === null ? null : await listen(config.deckPort, true);
  if (deckListener) deckOrigin = config.deckOrigin ?? `http://${config.host}:${deckListener.port}`;
  else log('decks are served from the origin of the dashboard; set SLIDES_DECK_PORT and SLIDES_DECK_ORIGIN to isolate them on their own origin');
  const servers = [main.server, ...(deckListener ? [deckListener.server] : [])];

  return {
    server: main.server,
    url,
    port: main.port,
    deckServer: deckListener?.server ?? null,
    deckPort: deckListener?.port ?? null,
    deckOrigin,
    store,
    pool,
    close: async () => {
      closing = true;
      const stopped = Promise.all(servers.map((server) => new Promise<void>((done) => server.close(() => done()))));
      const force = setTimeout(() => servers.forEach((server) => server.closeAllConnections()), 300);
      force.unref();
      await pool.closeAll();
      await stopped;
      clearTimeout(force);
    },
  };
}
