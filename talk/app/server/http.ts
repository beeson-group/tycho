import { createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { lstat, open, readFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { basename, extname, isAbsolute, join, resolve } from 'node:path';
import { pipeline } from 'node:stream';
import { promisify } from 'node:util';
import { brotliCompress, brotliCompressSync, constants as zlibConstants, createBrotliCompress, gzip, gzipSync } from 'node:zlib';
import { STYLE } from '../../scripts/figures.mjs';
import { readChecked } from '../../src/edit/disk.ts';
import { engineIn } from '../../src/edit/figure-offers.ts';
import type { EditJournals } from '../../src/edit/journal.ts';
import { error, fileInside, MIME, rangeOf, segmentsOf, serveFile, type Request, type Response } from '../../src/edit/http.ts';
import { personIdOf } from '../../src/edit/people.ts';
import { TooLarge, zipOf } from '../../src/edit/zip.ts';
import { cleanStem, LOGO_CSP, readProjectMeta, type Caller, type ProjectKind, type ProjectSession } from '../../src/edit/project.ts';
import { ENGINE_FOLDER } from '../../src/layout.mjs';
import { LONGEST, paperIn, SHORTEST, withPaper } from '../../src/paper.ts';
import { diff } from '../../src/session/patch.ts';
import { canEdit, type AgentVendor, type VersionOrigin } from '../../src/session/protocol.ts';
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
  sessionCookie,
  verifyProjectTicket,
  type TicketPurpose,
} from './auth.ts';
import { addressOf, Busy, closed, freeCliTokenName, Gate, MAX_TALKS, MAX_TITLE, Pace, SharedTurns, STORAGE_FULL, Turns } from './limits.ts';
import { isWildcardOrigin, projectLabel, projectOrigin, type ServerConfig } from './config.ts';
import { askToDeliver } from './deliver.ts';
import { newFolderIn, readTalkFolder, type Device, type OpenedFolder, shownPath } from './device.ts';
import { ExportQueue, type LaunchExport } from './exports.ts';
import { CopyGrants, serveCopy } from './grants.ts';
import {
  assertSafeProjectPath,
  deleteProjectFolder,
  deleteProjectFile,
  deleteProjectSubfolder,
  duplicateProjectFolder,
  withTitle,
  editablePath,
  initProjectFolder,
  listProjectTree,
  makeProjectFolder,
  mediaFile,
  normalizeRelPath,
  ProjectPathError,
  projectSizeBytes,
  readOnlyNoFollow,
  readProjectFile,
  renameAllInProject,
  renameInProject,
  statProjectFile,
  writeProjectFile,
} from './files.ts';
import { findGit } from './device-git.ts';
import { authorizeRepoLink, cloneRepo, flushSession, GitAutoBackup, gitBinding, gitBranches, gitCommit, gitCommitAndSync, gitConflicts, gitDeck, gitDiff, GitError, gitFetch, gitHead, gitInProgress, gitLog, gitOfflineBranch, gitPullSafe, gitPush, gitStatus, inLanes, isRepoSlug, isUnreachable, leavesCommits, linkGitRepo, linkTarget, listRepositories, mayRunGit, ownRepositories, redact, repositoryIn, resolveFile, resolveSlide, unlinkGitRepo, useGit, userGitEmail, validateRepoInput, versionsOfFile, withGitLock, withRemoteRollback, type BackupSchedules, type GitPullResult, type Saved, type SignedIn } from './git.ts';
import { APP_KEY_HEADER } from './key.ts';
import { isLogoName, LOGO_MAX, LogoFiles, logosOf, mayUseDefaults } from './logos.ts';
import { pictured } from './picture.ts';
import { ProjectPool, type Guard } from './pool.ts';
import { SYNC_PATH } from '../../src/sync/protocol.ts';
import type { Mark } from '../web/src/desktop-labels.ts';
import { isPosterTemplate, posterPaper, type PosterTemplate } from './posters.ts';
import { Storage, StorageFull, sizeOnDisk, templatesOf } from './storage.ts';
import { OwnTemplates } from './templates.ts';
import { FileStore, isOfLab, type AppStore, type Dashboard, type ProjectAccess, type ProjectRecord, type UserRecord } from './store.ts';
import { SyncServer } from './sync.ts';
import { themeFiles, themeFingerprint } from './themes.ts';
import { told } from './told.ts';
import { transferSlideAssets } from './transfer.ts';
import { Thumbs, type Picture, type Talk } from './thumbs.ts';
import { CHECK_MS, WarmVerifier, withCover, type LaunchBrowser, type Mode } from './verify.ts';

export type RunningAppServer = {
  server: Server;
  url: string;
  port: number;
  deckServer: Server | null;
  deckPort: number | null;
  deckOrigin: string | null;
  showServer: Server | null;
  showPort: number | null;
  showOrigin: string | null;
  store: AppStore;
  sync: SyncServer | null;
  pool: ProjectPool;
  exportsQueue: ExportQueue;
  gitAutoBackup: GitAutoBackup;
  verifier: WarmVerifier;
  purgeDeleted: () => Promise<string[]>;
  close: () => Promise<void>;
};

export type DeviceAccounts = { arriving: boolean; mark: (id: string) => Mark | undefined; signIn: () => void; signOut: () => Promise<void> };

const JSON_MAX = 16 * 1024 * 1024;
const ZIP_PIECE = 1024 * 1024;
const TICKET_TTL_MS = 60_000;
const PURGE_MS = 60 * 60_000;
const BUSY_MS = 3000;
const STALLED_MS = 120_000;
const REQUEST_MS = 30 * 60_000;
const GUEST_JSON_MAX = 4 * 1024 * 1024;
const SMALL_BODY = 256 * 1024;
const NEW_TALK_BYTES = 1024 * 1024;
const LANDING = '/landing/index.html';
type Face = 'dashboard' | 'deck' | 'show';
const digest = (text: string) => createHash('sha256').update(text).digest();
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const SHARED_ORIGIN_CSP = "object-src 'none'; base-uri 'self'; form-action 'self'";
const RAW_CSP = "default-src 'none'; sandbox";

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
const COMPRESS_MIN = 512;
const COMPRESS_FILE_MAX = 4 * 1024 * 1024;
const STREAM_MIN = 1024 * 1024;
const COMPRESSED_CACHE_MAX = 256;
const COMPRESSIBLE_TYPE = /^(?:text\/|application\/(?:json|javascript|xml)|image\/svg\+xml)/i;
const compressedCache = new Map<string, Promise<Buffer>>();

function headerValue(headers: Record<string, string | string[]>, name: string): string | undefined {
  const lower = name.toLowerCase();
  const key = Object.keys(headers).find((k) => k.toLowerCase() === lower);
  if (!key) return undefined;
  const val = headers[key];
  return Array.isArray(val) ? val.join(', ') : val;
}

function addVary(headers: Record<string, string | string[]>, token: string): void {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === 'vary') ?? 'Vary';
  const prev = headers[key];
  const list = (Array.isArray(prev) ? prev.join(',') : (prev ?? ''))
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!list.some((s) => s.toLowerCase() === token.toLowerCase())) list.push(token);
  headers[key] = list.join(', ');
}

function pickEncoding(header: string | undefined): 'br' | 'gzip' | null {
  if (!header) return null;
  const weights: Record<string, number> = {};
  for (const part of header.split(',')) {
    const [rawName, ...params] = part.split(';').map((s) => s.trim().toLowerCase());
    if (!rawName) continue;
    let q = 1;
    for (const p of params) {
      const m = /^q=([0-9.]+)$/.exec(p);
      if (m) q = Number(m[1]);
    }
    if (!Number.isFinite(q) || q < 0) q = 0;
    weights[rawName] = Math.min(1, q);
  }
  const br = weights.br ?? 0;
  const gz = weights.gzip ?? 0;
  if (br > 0 && br >= gz) return 'br';
  if (gz > 0) return 'gzip';
  return null;
}

function compressBytes(bytes: Buffer, enc: 'br' | 'gzip', high: boolean): Promise<Buffer> {
  if (enc === 'br') {
    return brotliAsync(bytes, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: high ? 6 : 4 } });
  }
  return gzipAsync(bytes, { level: high ? 9 : 6 });
}

function cachedCompress(key: string, readRaw: () => Promise<Buffer>, enc: 'br' | 'gzip', high: boolean): Promise<Buffer> {
  const hit = compressedCache.get(key);
  if (hit) return hit;
  const pending = readRaw().then((raw) => compressBytes(raw, enc, high));
  pending.catch(() => compressedCache.delete(key));
  if (compressedCache.size >= COMPRESSED_CACHE_MAX) {
    const oldest = compressedCache.keys().next().value;
    if (oldest !== undefined) compressedCache.delete(oldest);
  }
  compressedCache.set(key, pending);
  return pending;
}

const SYNC_COMPRESS_MAX = 64 * 1024;

function writeJson(res: ServerResponse, status: number, data: unknown, extraHeaders: Record<string, string | string[]> = {}): void {
  const send = (body: Buffer) => {
    headers['Content-Length'] = String(body.length);
    res.writeHead(status, headers);
    res.end(body);
  };
  let body: Buffer = Buffer.from(JSON.stringify(data), 'utf8');
  const headers: Record<string, string | string[]> = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders };
  if (status === 200 && body.length >= COMPRESS_MIN && res.req?.method !== 'HEAD') {
    addVary(headers, 'Accept-Encoding');
    const enc = pickEncoding(res.req?.headers?.['accept-encoding']);
    if (enc && body.length > SYNC_COMPRESS_MAX) {
      void compressBytes(body, enc, false).then(
        (compressed) => {
          headers['Content-Encoding'] = enc;
          send(compressed);
        },
        () => send(body),
      );
      return;
    }
    if (enc === 'br') {
      body = brotliCompressSync(body, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } });
      headers['Content-Encoding'] = 'br';
    } else if (enc === 'gzip') {
      body = gzipSync(body, { level: 6 });
      headers['Content-Encoding'] = 'gzip';
    }
  }
  send(body);
}

const DEAD_SHOW = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Show link not found</title>
<body style="margin: 0; padding: 16px; font-family: system-ui, sans-serif; text-align: center">
<h1>This show link no longer works</h1>
<p>It was turned off or replaced by a new one. Ask the speaker for the current link.</p>
</body>
</html>
`;

async function sendResponse(req: IncomingMessage, res: ServerResponse, response: Response): Promise<void> {
  if (res.headersSent) return;
  const headers: Record<string, string | string[]> = { ...response.headers };
  const b = response.body;
  const head = req.method === 'HEAD';
  const contentType = headerValue(headers, 'content-type');
  const alreadyEncoded = !!headerValue(headers, 'content-encoding');
  const cacheControl = headerValue(headers, 'cache-control') ?? '';
  const immutable = /\bimmutable\b/i.test(cacheControl);
  const enc = !head && response.status === 200 && !alreadyEncoded && COMPRESSIBLE_TYPE.test(contentType ?? '') ? pickEncoding(req.headers['accept-encoding']) : null;
  if (b !== undefined && typeof b === 'object' && !Buffer.isBuffer(b)) {
    const length = b.end - b.start + 1;
    const handle = head || length <= 0 ? null : await open(b.file, readOnlyNoFollow).catch(() => null);
    if (!head && length > 0 && !handle) return sendResponse(req, res, error(404, 'not found'));
    if (res.destroyed || res.headersSent) {
      await handle?.close();
      return;
    }
    if (handle && enc && b.start === 0 && !req.headers.range && length >= COMPRESS_MIN && length <= COMPRESS_FILE_MAX) {
      await handle.close();
      const etag = headerValue(headers, 'etag') ?? `${length}`;
      const key = `${b.file}\0${etag}\0${enc}\0${immutable ? 'hi' : 'lo'}`;
      try {
        const compressed = await cachedCompress(
          key,
          async () => {
            const own = await open(b.file, readOnlyNoFollow);
            try {
              const raw = Buffer.alloc(length);
              let at = 0;
              while (at < length) {
                const { bytesRead } = await own.read(raw, at, length - at, b.start + at);
                if (bytesRead === 0) break;
                at += bytesRead;
              }
              return at === length ? raw : raw.subarray(0, at);
            } finally {
              await own.close();
            }
          },
          enc,
          immutable,
        );
        if (res.destroyed || res.headersSent) return;
        addVary(headers, 'Accept-Encoding');
        headers['Content-Encoding'] = enc;
        headers['Content-Length'] = String(compressed.length);
        res.writeHead(response.status, headers);
        res.end(compressed);
        return;
      } catch {
        if (res.destroyed || res.headersSent) return;
        return sendResponse(req, res, error(500, 'could not compress response'));
      }
    }
    if (response.status === 200 && length >= COMPRESS_MIN && COMPRESSIBLE_TYPE.test(contentType ?? '') && !alreadyEncoded) addVary(headers, 'Accept-Encoding');
    headers['Content-Length'] = String(length);
    res.writeHead(response.status, headers);
    if (!handle) {
      res.end();
      return;
    }
    const stream = handle.createReadStream({ start: b.start, end: b.end });
    stream.on('error', () => res.destroy());
    stream.on('end', () => (stream.bytesRead < length ? res.destroy() : res.end()));
    res.on('close', () => stream.destroy());
    stream.pipe(res, { end: false });
    return;
  }
  let bytes = b === undefined ? Buffer.alloc(0) : Buffer.isBuffer(b) ? b : Buffer.from(b);
  if (response.status === 200 && bytes.length >= COMPRESS_MIN && COMPRESSIBLE_TYPE.test(contentType ?? '') && !alreadyEncoded) {
    addVary(headers, 'Accept-Encoding');
    if (enc === 'br' && bytes.length > STREAM_MIN && !head) {
      headers['Content-Encoding'] = enc;
      res.writeHead(response.status, headers);
      const packed = createBrotliCompress({ params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 7, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: bytes.length } });
      packed.pipe(res);
      packed.end(bytes);
      return;
    }
    if (enc) {
      bytes = await compressBytes(bytes, enc, immutable);
      headers['Content-Encoding'] = enc;
    }
  }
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

const guests = new WeakSet<IncomingMessage>();

async function readJsonBody(req: IncomingMessage, limit = JSON_MAX): Promise<Record<string, unknown>> {
  const raw = await readBody(req, guests.has(req) ? GUEST_JSON_MAX : limit);
  if (!raw.length) return {};
  const parsed = (() => {
    try {
      return JSON.parse(raw.toString('utf8'));
    } catch {
      return null;
    }
  })();
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('JSON object required');
  return parsed as Record<string, unknown>;
}

const bytesSent = (req: IncomingMessage): number => Number(req.headers['content-length'] ?? (req.headers['transfer-encoding'] ? Infinity : 0));

function toProjectRequest(req: IncomingMessage, pathname: string, query: string, body: Buffer): Request {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(', ') : v;
  return { method: req.method ?? 'GET', path: pathname, query, headers, body, direct: true };
}

function statusFromError(message: string): number {
  if (/sign in|unauthorized/i.test(message)) return 401;
  if (/shutting down/i.test(message)) return 503;
  if (/changed during/i.test(message)) return 409;
  if (/permission|disabled|denied|membership|invite link no longer works|cannot disable|already owner|browser session/i.test(message)) return 403;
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
  } else if (!/^\/(api|landing|p|s)\//.test(pathname)) {
    const fallback = join(webDistDir, 'index.html');
    if (existsSync(fallback)) target = fallback;
  }
  if (!target) return false;
  const ext = extname(target).toLowerCase();
  const info = statSync(target);
  const immutable = pathname.startsWith('/assets/') || /^\/landing\/[^/]+$/.test(pathname);
  const contentType = MIME[ext] ?? 'application/octet-stream';
  const range = rangeOf(req.headers.range, info.size);
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'Cache-Control': pathname === LANDING ? 'no-store' : immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    'Accept-Ranges': 'bytes',
    ...(ext === '.html' ? { 'Content-Security-Policy': "frame-ancestors 'self'" } : {}),
    ETag: `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`,
    ...(pathname === '/landing/template/index.html' ? { 'Document-Isolation-Policy': 'isolate-and-require-corp' } : {}),
  };
  const enc = !range && req.method !== 'HEAD' && info.size >= COMPRESS_MIN && info.size <= COMPRESS_FILE_MAX && COMPRESSIBLE_TYPE.test(contentType) ? pickEncoding(req.headers['accept-encoding']) : null;
  if (COMPRESSIBLE_TYPE.test(contentType) && info.size >= COMPRESS_MIN) addVary(headers, 'Accept-Encoding');
  if (req.headers['if-none-match'] === headers.ETag) {
    res.writeHead(304, headers).end();
    return true;
  }
  if (enc) {
    const key = `${target}\0${info.size}\0${Math.floor(info.mtimeMs)}\0${enc}\0${immutable ? 'hi' : 'lo'}`;
    void cachedCompress(key, () => readFile(target), enc, immutable).then(
      (compressed) => {
        if (res.destroyed || res.headersSent) return;
        headers['Content-Encoding'] = enc;
        headers['Content-Length'] = String(compressed.length);
        res.writeHead(200, headers);
        res.end(compressed);
      },
      () => {
        if (!res.destroyed && !res.headersSent) res.writeHead(500).end();
      },
    );
    return true;
  }
  if (range === 'bad') {
    res.writeHead(416, { ...headers, 'Content-Range': `bytes */${info.size}` }).end();
    return true;
  }
  if (range) res.writeHead(206, { ...headers, 'Content-Length': String(range.end - range.start + 1), 'Content-Range': `bytes ${range.start}-${range.end}/${info.size}` });
  else res.writeHead(200, { ...headers, 'Content-Length': String(info.size) });
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  if (!res.destroyed) pipeline(createReadStream(target, range ?? {}), res, () => {});
  return true;
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const fileVersion = (bytes: Buffer): string => sha256(bytes).slice(0, 20);
const deckBytes = (session: ProjectSession): Buffer => Buffer.from(`${session.disk.bom ? '\ufeff' : ''}${session.authority.text}`, 'utf8');
const AGENT_HOOK_MAX = 32 * 1024;
const AGENT_VENDORS: AgentVendor[] = ['anthropic', 'openai', 'google', 'other'];
const AGENT_PHASES = ['reading', 'editing', 'working', 'done'];
const AGENT_FIELDS = new Set(['agentId', 'vendor', 'model', 'harness', 'phase', 'line', 'snippet', 'turnDone', 'wrote', 'nudge']);
const AGENT_SESSION = /^[A-Za-z0-9._-]{1,128}$/;
const AGENT_LABEL = /^[\p{L}\p{N} ._()+-]{1,64}$/u;

function framedBy(headers: Record<string, string>, ancestors: string): Record<string, string> {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === 'content-security-policy');
  const policy = `frame-ancestors ${ancestors}`;
  return key ? { ...headers, [key]: `${headers[key]}, ${policy}` } : { ...headers, 'Content-Security-Policy': policy };
}

function labelAt(req: IncomingMessage, home: string): string | null {
  const domain = new URL(home).hostname.slice(1);
  const host = String(req.headers.host ?? '')
    .toLowerCase()
    .replace(/:\d*$/, '');
  const label = host.endsWith(domain) ? host.slice(0, -domain.length) : '';
  return /^[0-9a-f]{32}$/.test(label) ? label : null;
}

function forRole<T extends { showLinkToken?: string; role: string }>(project: T): Omit<T, 'showLinkToken'> {
  if (project.role === 'owner') return project;
  const { showLinkToken: _, ...rest } = project;
  return rest;
}

function agentOriginOf(session: string, vendor: string | null, model: string | null, harness: string | null): { session: string; origin: VersionOrigin } | null {
  if (!AGENT_SESSION.test(session) || !AGENT_VENDORS.includes(vendor as AgentVendor) || !model || !AGENT_LABEL.test(model) || !harness || !AGENT_LABEL.test(harness)) return null;
  return { session, origin: { kind: 'agent', vendor: vendor as AgentVendor, model, harness } };
}

type Agent = NonNullable<ReturnType<typeof agentOriginOf>>;

function agentOf(req: IncomingMessage, res: ServerResponse): Agent | null | undefined {
  const [session, vendor, model, harness] = ['session', 'vendor', 'model', 'harness'].map((name) => {
    const value = req.headers[`x-slides-agent-${name}`];
    return typeof value === 'string' ? value : null;
  });
  if (session === null) return null;
  const agent = agentOriginOf(session, vendor, model, harness);
  if (agent) return agent;
  writeJson(res, 400, { error: 'the agent headers are not valid' });
}

const agentWork =
  (session: ProjectSession, userId: string, agent: Agent | null) =>
  <T>(work: () => T): T =>
    agent ? session.history.agentWrite(`${personIdOf(userId)}:${agent.session}`, agent.origin, work) : work();

const moveOf = (value: unknown): { from: string; to: string; folder: boolean } => {
  const { from, to, folder } = (value ?? {}) as Record<string, unknown>;
  return { from: String(from ?? ''), to: String(to ?? ''), folder: folder === true };
};

const modeOf = (url: URL): Mode => (url.searchParams.get('mode') === 'light' ? 'light' : 'dark');

function writeThumb(req: IncomingMessage, res: ServerResponse, url: URL, thumb: Picture | null): void {
  if (!thumb) {
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
    return;
  }
  const etag = `"${thumb.at}"`;
  const kept = { ETag: etag, 'Cache-Control': [url.searchParams.get('at'), url.searchParams.get('slide')].includes(thumb.at) ? 'private, max-age=31536000, immutable' : 'private, no-cache' };
  if (req.headers['if-none-match']?.includes(etag)) {
    res.writeHead(304, kept);
    res.end();
    return;
  }
  res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': String(thumb.image.length), ...kept });
  res.end(thumb.image);
}

function endWhenStalled(req: IncomingMessage, res: ServerResponse): void {
  let { bytesRead } = req.socket;
  const check = setInterval(() => {
    if (req.complete) return clearInterval(check);
    if (req.socket.bytesRead === bytesRead) req.socket.destroy();
    ({ bytesRead } = req.socket);
  }, STALLED_MS);
  check.unref();
  res.once('close', () => clearInterval(check));
}

export async function startAppServer(
  config: ServerConfig,
  options: {
    store?: AppStore;
    log?: (message: string) => void;
    grants?: CopyGrants;
    device?: Device;
    journals?: EditJournals;
    github?: SignedIn;
    key?: string;
    launchBrowser?: LaunchBrowser;
    launchExport?: LaunchExport;
    freeBytes?: () => number;
    account?: DeviceAccounts;
  } = {},
): Promise<RunningAppServer> {
  const log = options.log ?? ((m: string) => process.stderr.write(`${m}\n`));
  const store = options.store ?? new FileStore(join(config.dataDir, 'store.json'));
  const device = options.device ?? null;
  const sync = device ? null : new SyncServer(config, log, options.freeBytes);
  const engine = engineIn(config.repoRoot);
  const storage = device ? null : new Storage(config, store, log);
  const deckCheck = async (id: string) => storage?.deckCheck(id);
  const compiles = new SharedTurns(2);
  const checks = new SharedTurns(config.warmChromeTabs, 3);
  const zips = new Turns(Infinity, 2, 4);
  const uploads = new Turns(Infinity, 4);
  const passes = new Turns(Infinity);
  const pass = async (person: string): Promise<void> => device ? undefined : passes.run(person, () => new Promise((done) => setImmediate(done)));
  const gate = new Gate(new Pace(5000, 100), 500);
  const shows = new Gate(new Pace(50_000, 200), 2000);
  const guestGit = new Pace(60, 0.1);
  const isLimited = (user: UserRecord): boolean => !device && !isOfLab(user);
  const guard: Guard = storage ? {
    checkDeck: (id) => storage.deckCheck(id),
    room: (id, bytes) => storage.take(id, bytes),
    turn: async (id, work) => {
      const account = await storage.accountOf(id);
      return compiles.run(account?.ownerId ?? id, account?.ofLab ?? true, work);
    },
  } : {};
  const pool = new ProjectPool(config, log, device, options.journals, () => engine && `${dashboardOrigin}/engine/${engine}`, guard);
  const grants = options.grants ?? new CopyGrants();
  const ticketSecret = config.internalSecret || randomBytes(32).toString('base64url');
  const usedTickets = new Map<string, number>();
  const fileLocks = new Map<string, Promise<unknown>>();
  let closing = false;
  let shutting: Promise<void> | null = null;

  const withFileLock = <T>(projectId: string, work: () => Promise<T>): Promise<T> => {
    const prev = fileLocks.get(projectId) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(work);
    const tail = run.then(
      () => {},
      () => {},
    );
    fileLocks.set(projectId, tail);
    void tail.then(() => {
      if (fileLocks.get(projectId) === tail) fileLocks.delete(projectId);
    });
    return run;
  };

  const exporter = (user: UserRecord) => ({ person: device ? randomUUID() : user.id, guest: isLimited(user) });

  async function enter(person: string | null, limited: boolean, req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (limited) guests.add(req);
    if (device || person === null) return;
    gate.enter(person, res);
    if (bytesSent(req) > SMALL_BODY) await uploads.hold(person, () => closed(res));
    await pass(person);
  }

  function answerTo(e: unknown, req: IncomingMessage, res?: ServerResponse): { status: number; message: string } {
    const message = device ? (e as Error).message || 'request failed' : told(e, [config.dataDir, config.repoRoot]);
    if (message !== null) return { status: (e as { status?: number }).status ?? statusFromError(message), message };
    if (!res?.destroyed) log(`${req.method} ${(req.url ?? '').split('?')[0]} failed: ${e instanceof Error ? e.stack : String(e)}`);
    return { status: 500, message: 'request failed' };
  }

  let publicUrl = config.publicUrl;
  const githubEnabled = !!(config.githubClientId && config.githubClientSecret);
  let dashboardOrigin = '';
  let deckOrigin: string | null = null;
  let showOrigin: string | null = null;
  const deckOf = (projectId: string) => projectOrigin(deckOrigin ?? dashboardOrigin, projectId);
  const showUrlOf = (projectId: string, token: string) => `${projectOrigin(showOrigin ?? deckOrigin ?? publicUrl, projectId)}/s/${token}/`;

  const ticketFor = (access: ProjectAccess, sid: string, purpose: TicketPurpose, ttl: number) =>
    mintProjectTicket(ticketSecret, { uid: access.user.id, pid: access.project.id, sid, purpose, exp: Date.now() + ttl });

  async function recheck(tokenHash: string, projectId: string, allowed: (role: ProjectAccess['role']) => boolean): Promise<ProjectAccess | null> {
    const again = await store.getAccess(tokenHash, projectId).catch(() => null);
    return again && allowed(again.role) ? again : null;
  }

  const anyRole = () => true;
  const exportsQueue = new ExportQueue(config, store, pool, log, options.launchExport);
  await exportsQueue.reconcile().catch((e: unknown) => log(`exports: could not mark unfinished exports as failed: ${e instanceof Error ? e.message : String(e)}`));

  const admitted = new Map<string, Set<Promise<unknown>>>();

  async function admit<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    const running = admitted.get(projectId) ?? new Set();
    admitted.set(projectId, running);
    const run = work();
    const tracked = run.catch(() => {});
    running.add(tracked);
    try {
      return await run;
    } finally {
      running.delete(tracked);
      if (!running.size) admitted.delete(projectId);
    }
  }

  const admittedDone = async (projectId?: string) => {
    await Promise.all(projectId ? [...(admitted.get(projectId) ?? [])] : [...admitted.values()].flatMap((running) => [...running]));
  };

  async function withProject(
    res: ServerResponse,
    tokenHash: string,
    access: ProjectAccess,
    allowed: (role: ProjectAccess['role']) => boolean,
    open: boolean,
    work: (again: ProjectAccess, session: ProjectSession | undefined) => Promise<void>,
    denied: [number, string] = [403, 'editor permission required'],
  ): Promise<void> {
    const { project } = access;
    await admit(project.id, () =>
      pool.lease(
        project.id,
        project.slug,
        project.themeVersion,
        async (session) => {
          const again = await recheck(tokenHash, project.id, allowed);
          if (!again) return writeJson(res, denied[0], { error: denied[1] });
          await work(again, session);
        },
        open,
      ),
    );
  }

  async function rollbackCreation(projectId: string, dir: string | null): Promise<void> {
    storage?.forget(projectId);
    try {
      if (dir) await deleteProjectFolder(dir);
      device?.forget(projectId);
    } catch (e) {
      log(`could not remove the folder of ${projectId}: ${(e as Error).message}`);
    }
    try {
      await store.rollbackProjectCreation(projectId);
    } catch (e) {
      log(`could not remove the record of ${projectId}: ${(e as Error).message}`);
    }
  }

  async function openFolder(on: Device, tokenHash: string, folder: OpenedFolder): Promise<string> {
    const known = on.idOf(folder.dir);
    if (known) {
      if (await store.getAccess(tokenHash, known)) return known;
      try {
        await store.restoreProject(tokenHash, known);
        pool.readmit(known);
        return known;
      } catch {
        on.forget(known);
      }
    }
    const themeVersion = folder.themeVersion ?? config.currentThemeVersion;
    const slug = `${cleanStem(folder.title, 'talk')}-${randomBytes(3).toString('hex')}`;
    const project = await store.createProject(tokenHash, { slug, title: folder.title.slice(0, MAX_TITLE), kind: folder.kind, themeVersion });
    if (known) pool.renameJournal(known, project.id);
    on.add(project.id, folder.dir);
    return project.id;
  }

  const cloning = new Set<Promise<string>>();

  async function cloneTalk(on: Device, tokenHash: string, repo: string, to: string, signal: AbortSignal): Promise<string> {
    const dir = newFolderIn(to, repo.split('/')[1]!);
    mkdirSync(dir);
    try {
      const folder = await cloneRepo(config, repo, dir, signal, readTalkFolder);
      signal.throwIfAborted();
      return await withFileLock('opened folders', async () => {
        const id = await openFolder(on, tokenHash, folder);
        on.repositories.add(on.dirOf(id));
        await store.setGitBinding(id, { repo, branch: (await gitBinding(dir)).githubBranch, minutes: on.settings().autoBackupMinutes });
        return id;
      });
    } catch (e) {
      await rm(dir, { recursive: true, force: true, maxRetries: 10 });
      throw e;
    }
  }

  async function pinTheme(projectId: string, { themeVersion }: GitPullResult): Promise<void> {
    if (themeVersion && (await store.setThemeVersion(projectId, themeVersion)) !== null) await store.touchProject(projectId);
  }

  let gitFound: Promise<boolean> | null = null;
  const hasGit = async () => !device || (gitFound ??= findGit().then((git) => (useGit(git, device.repositories, options.github, gitAutoBackup.signal), !!git)));
  const bound = async <T extends { githubRepo?: string; githubBranch?: string }>(project: T, dir: string): Promise<T> =>
    device ? { ...project, ...(await gitBinding(dir, project.githubBranch)) } : project;
  const schedules: BackupSchedules = {
    list: async () => {
      const listed = await store.listScheduledBackups();
      return listed.length && (await hasGit()) ? listed : [];
    },
    one: async (id) => {
      const schedule = await store.scheduledBackup(id);
      if (!device || !schedule) return schedule;
      const { githubRepo, githubBranch } = await gitBinding(pool.projectDir(id), schedule.branch);
      return githubRepo ? { ...schedule, repo: githubRepo, branch: githubBranch } : null;
    },
  };
  const gitAutoBackup = new GitAutoBackup(config, pool, schedules, pinTheme, log, async (id) => storage?.gitLimits(id) ?? {});
  const verifier = new WarmVerifier(config, pool, log, undefined, undefined, undefined, undefined, options.launchBrowser);
  const logoFiles = new LogoFiles(join(config.dataDir, 'logos'));
  const ownTemplates = new OwnTemplates(join(config.dataDir, 'templates'), device ? Infinity : MAX_TALKS);
  const themeOf = (): Promise<string> => themeFingerprint(pool.theme.overlays).catch(() => config.currentThemeVersion);
  const talkAt = async (id: string, themeVersion: string): Promise<Talk> => {
    const root = pool.projectDir(id);
    return { id, root, themeVersion, theme: await themeOf(), poster: readProjectMeta(root)?.kind === 'poster', checkDeck: await deckCheck(id) };
  };
  const talkFor = async (reader: string, { id, themeVersion }: Pick<ProjectRecord, 'id' | 'themeVersion'>): Promise<Talk> => {
    const talk = await talkAt(id, themeVersion);
    await pass(reader);
    return talk;
  };
  let requested = -Infinity;
  const thumbs = new Thumbs(
    join(config.dataDir, 'thumbs'),
    ({ root, themeVersion, poster, checkDeck }, mode, slides, keep, html, signal) => verifier.thumbnails(root, themeVersion, mode, poster, slides, keep, html, signal, checkDeck),
    talkAt,
    log,
    { busy: () => exportsQueue.busy || performance.now() - requested < BUSY_MS },
  );
  pool.onEvict((projectId) => verifier.evictProject(projectId));
  const touched = new Map<string, number>();
  pool.onReturn((projectId, themeVersion) => thumbs.returned(projectId, themeVersion));
  pool.onEdit((projectId, themeVersion) => {
    thumbs.edited(projectId, themeVersion);
    gitAutoBackup.changed(projectId);
    const now = Date.now();
    if (now - (touched.get(projectId) ?? 0) < 60_000) return;
    touched.set(projectId, now);
    store.touchProject(projectId).catch((e) => log(`could not record the edit of ${projectId}: ${(e as Error).message}`));
  });
  gitAutoBackup.start();

  async function purge(): Promise<string[]> {
    const purged: string[] = [];
    for (const projectId of await store.listExpiredProjects()) {
      try {
        await pool.remove(projectId);
        thumbs.remove(projectId);
        storage?.forget(projectId);
        await store.forgetProject(projectId);
        purged.push(projectId);
      } catch (e) {
        log(`could not remove the deleted talk ${projectId}: ${(e as Error).message}`);
      }
    }
    pool.removeOldJournals();
    return purged;
  }

  let purging: Promise<string[]> = Promise.resolve([]);
  const purgeDeleted = () => (purging = purging.catch(() => []).then(purge));
  const purgeOnTime = () => {
    void purgeDeleted().catch((e) => log(`could not list the deleted talks: ${(e as Error).message}`));
    void exportsQueue.deleteOld();
  };
  purgeOnTime();
  const purger = setInterval(() => {
    purgeOnTime();
    try {
      sync?.purge();
    } catch (e) {
      log(`the old data of the synced talks was not removed: ${(e as Error).message}`);
    }
  }, PURGE_MS);
  purger.unref();

  const templates = new Map<PosterTemplate | 'demo', string>();
  function templateDir(name: PosterTemplate | 'demo'): string {
    const known = templates.get(name);
    if (known) return known;
    const dir = join(config.dataDir, name === 'demo' ? 'template' : `poster-${name}`);
    rmSync(dir, { recursive: true, force: true });
    const start = name === 'demo' ? { kind: 'talk' as const, template: name } : { kind: 'poster' as const, poster: { template: name, paper: posterPaper(undefined)! } };
    initProjectFolder(dir, { title: '', themeVersion: config.currentThemeVersion, repoRoot: config.repoRoot, ...start });
    templates.set(name, dir);
    return dir;
  }

  async function onDevice(on: Device, { id, autoBackupMinutes }: ProjectRecord): Promise<{ folder: string; githubRepo?: string; saved?: Saved | null }> {
    const folder = on.dirOf(id);
    const githubRepo = on.repositories.has(folder) ? await repositoryIn(folder) : undefined;
    return { folder, githubRepo, saved: githubRepo ? gitAutoBackup.savedOf(id, autoBackupMinutes) : undefined };
  }

  const mayReadClipboard = async ({ id, ownerId }: Pick<ProjectRecord, 'id' | 'ownerId'>, role: string): Promise<boolean> => {
    const owner = role === 'owner' ? null : (await store.getAccessForUser(ownerId, id))?.user;
    return owner === null || (!!owner && mayUseDefaults(owner));
  };

  async function cardOf({ people, ...project }: Dashboard['projects'][number], reader: string) {
    const pictures = new Map(people.map((p) => [personIdOf(p.id), p.avatarUrl]));
    const owner = people.find((p) => p.id === project.ownerId);
    const talk = await talkFor(reader, project);
    const cover = thumbs.cover(talk);
    return {
      ...forRole(project),
      ...(device && { ...(await onDevice(device, project)), mark: options.account?.mark(project.id) }),
      readsClipboard: await mayReadClipboard(project, project.role),
      thumbRev: cover?.at ?? null,
      thumbOld: cover?.old,
      paper: thumbs.onPaper(talk),
      owner: { name: owner?.name ?? '', avatarUrl: owner?.avatarUrl },
      shared: people.length > 1,
      present: (device ? [] : pool.peopleIn(project.id)).map(({ person, name, color }) => ({ name, color, avatarUrl: pictures.get(person) })),
    };
  }

  async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const method = req.method ?? 'GET';
    const path = url.pathname;
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (sync && path.startsWith(SYNC_PATH)) return sync.handle(req, res, url);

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
        githubEnabled,
        githubAppEnabled: !!(config.githubAppId && config.githubAppPrivateKey),
        devAuth: config.devAuth,
        currentThemeVersion: config.currentThemeVersion,
        deckOrigin,
        showOrigin: showOrigin ?? deckOrigin,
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

    const auth = await currentUser(req, store, config.secureCookies);
    await enter(auth?.user.id ?? addressOf(req), !auth || isLimited(auth.user), req, res);

    if (path === '/api/auth/github' && method === 'GET') {
      if (!githubEnabled) {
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
        const msg = encodeURIComponent(answerTo(e, req).message);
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
      if (auth) await store.signOut(auth.tokenHash);
      writeJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', config.secureCookies) });
      return;
    }

    if (path === '/api/auth/me' && method === 'GET') {
      writeJson(res, 200, auth ? { user: auth.user, signedIn: options.account && auth.user.account !== undefined } : { user: null });
      return;
    }

    if (!auth) {
      writeJson(res, 401, { error: 'sign in required' });
      return;
    }

    const docMatch = /^\/api\/docs\/(AGENTS\.md)$/.exec(path);
    if (docMatch && method === 'GET') {
      const docPath = join(config.repoRoot, docMatch[1]);
      if (!existsSync(docPath)) {
        writeJson(res, 404, { error: 'doc not found' });
        return;
      }
      const text = readFileSync(docPath, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-cache', 'Content-Length': String(Buffer.byteLength(text)) });
      res.end(text);
      return;
    }

    const logoMatch = /^\/api\/logos(?:\/([a-z]+))?$/.exec(path);
    if (logoMatch) {
      const name = logoMatch[1];
      if (name === undefined && method === 'GET') return writeJson(res, 200, { logos: logosOf(auth.user), member: mayUseDefaults(auth.user) });
      if (name === undefined || !isLogoName(name)) return writeJson(res, 404, { error: 'not found' });
      if (method === 'GET') {
        const choice = logosOf(auth.user)[name];
        const bytes = choice === 'default' || choice === 'none' ? null : await readFile(logoFiles.pathOf(auth.user.id, choice)).catch(() => null);
        if (!bytes) return writeJson(res, 404, { error: 'not found' });
        res.writeHead(200, { 'Content-Type': MIME[extname(choice)] ?? 'application/octet-stream', 'Content-Length': String(bytes.length), 'Cache-Control': 'private, no-cache', 'Content-Security-Policy': LOGO_CSP, 'Content-Disposition': 'attachment' });
        res.end(bytes);
        return;
      }
      if (method !== 'PUT' && method !== 'POST') return writeJson(res, 405, { error: 'GET, POST, or PUT' });
      if (Number(req.headers['content-length']) > LOGO_MAX) return writeJson(res, 413, { error: `a logo may have at most ${LOGO_MAX / 1024 / 1024} MB` });
      const bytes = method === 'PUT' ? await readBody(req, LOGO_MAX) : null;
      const chosen = bytes ? '' : String((await readJsonBody(req)).choice);
      if (!bytes && chosen !== 'default' && chosen !== 'none') return writeJson(res, 400, { error: 'choice must be default or none' });
      if (chosen === 'default' && !mayUseDefaults(auth.user)) return writeJson(res, 403, { error: 'the logos of the lab are for its members' });
      return withFileLock(`logos of ${auth.user.id}`, async () => {
        const choice = bytes ? logoFiles.write(auth.user.id, name, url.searchParams.get('name') ?? '', bytes) : chosen;
        if (!choice) return writeJson(res, 415, { error: 'a logo must be an image' });
        await store.setLogo(auth.tokenHash, name, choice);
        logoFiles.keepOnly(auth.user.id, name, choice);
        writeJson(res, 200, { logos: { ...logosOf(auth.user), [name]: choice }, member: mayUseDefaults(auth.user) });
      });
    }

    if (path === '/api/auth/cli-tokens') {
      if (method === 'GET') {
        const tokens = await store.listCliTokens(auth.tokenHash);
        writeJson(res, 200, { tokens, defaultName: freeCliTokenName(tokens.map((t) => t.name)) });
        return;
      }
      if (method === 'POST') {
        const body = await readJsonBody(req);
        const { raw, hash } = generateCliToken();
        const created = await store.createCliToken(auth.tokenHash, hash, typeof body.name === 'string' ? body.name : '');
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

    const templateThumb = /^\/api\/template\/(?:(\w+)\/)?thumb$/.exec(path);
    if (templateThumb && method === 'GET') {
      const name = templateThumb[1] ?? 'demo';
      const own = ownTemplates.find(auth.user.id, name);
      if (!own && name !== 'demo' && !isPosterTemplate(name)) {
        writeJson(res, 404, { error: 'not found' });
        return;
      }
      const root = own ?? templateDir(name as PosterTemplate | 'demo');
      const themeVersion = (own && readProjectMeta(own)?.themeVersion) || config.currentThemeVersion;
      const talk = { id: own ? `poster-${name}` : basename(root), root, themeVersion, theme: await themeOf(), poster: name !== 'demo' };
      writeThumb(req, res, url, thumbs.coverPicture(talk, modeOf(url), ''));
      return;
    }

    if (path === '/api/templates' && method === 'GET') {
      writeJson(res, 200, { templates: await ownTemplates.list(auth.user.id) });
      return;
    }

    const ownTemplate = /^\/api\/templates\/(\w+)$/.exec(path);
    if (ownTemplate && method === 'DELETE') {
      const removed = await ownTemplates.remove(auth.user.id, ownTemplate[1]);
      if (removed) {
        thumbs.remove(`poster-${ownTemplate[1]}`);
        storage?.changed(templatesOf(auth.user.id));
      }
      writeJson(res, removed ? 200 : 404, removed ? { ok: true } : { error: 'not found' });
      return;
    }

    if (path === '/api/people' && method === 'GET') {
      const { projects } = await store.listDashboard(auth.tokenHash);
      const shares = await Promise.all(projects.filter((p) => p.role === 'owner').map((p) => store.listMembers(auth.tokenHash, p.id)));
      const people = shares.flat().filter((m) => m.role !== 'owner');
      writeJson(res, 200, { people: [...new Map(people.map(({ login, name, avatarUrl }) => [login, { login, name, avatarUrl }])).values()] });
      return;
    }

    if (path === '/api/projects') {
      if (method === 'GET') {
        const dashboard = await store.listDashboard(auth.tokenHash);
        const top = new Set([...dashboard.projects].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 24).map((p) => p.id));
        const launches: Record<string, { deckOrigin: string; showLinkUrl: string | null; ticket: string }> = {};
        for (const p of dashboard.projects) {
          if (!top.has(p.id)) continue;
          launches[p.id] = {
            deckOrigin: deckOf(p.id),
            showLinkUrl: p.role === 'owner' && p.showLinkEnabled && p.showLinkToken ? showUrlOf(p.id, p.showLinkToken) : null,
            ticket: ticketFor({ user: auth.user, project: p, role: p.role }, auth.tokenHash, 'ticket', TICKET_TTL_MS),
          };
        }
        writeJson(res, 200, {
          ...dashboard,
          projects: await Promise.all(dashboard.projects.map((project) => cardOf(project, auth.user.id))),
          launches,
          arriving: options.account?.arriving,
        });
        return;
      }
      if (method === 'POST') {
        const body = await readJsonBody(req);
        const title = String(body.title ?? '').trim() || 'Your Title';
        const kind: ProjectKind = body.kind === 'poster' ? 'poster' : 'talk';
        const template = body.template === 'demo' ? 'demo' : 'blank';
        const paper = posterPaper(body.paper);
        if (kind === 'poster' && !paper) {
          writeJson(res, 400, { error: `each side of a poster is ${SHORTEST} to ${LONGEST} in` });
          return;
        }
        const own = kind === 'poster' ? ownTemplates.find(auth.user.id, body.template) : null;
        const poster = kind === 'poster' && paper ? { template: isPosterTemplate(body.template) ? body.template : 'better' as const, paper } : undefined;
        const slug = `${cleanStem(title, 'talk')}-${randomBytes(3).toString('hex')}`;
        const project = await store.createProject(auth.tokenHash, {
          slug,
          title,
          kind,
          themeVersion: (own && readProjectMeta(own)?.themeVersion) || config.currentThemeVersion,
        });
        let dir: string | null = null;
        try {
          const logos = await withFileLock(`logos of ${auth.user.id}`, async () => logoFiles.forNewTalk((await store.whoami(auth.tokenHash)) ?? auth.user));
          await storage?.take(project.id, own ? await projectSizeBytes(own) : NEW_TALK_BYTES);
          dir = pool.newProjectDir(project.id, project.title);
          if (own) {
            const deck = Buffer.from(withPaper(withTitle(readChecked(join(own, 'index.html'), await deckCheck(project.id)).toString('utf8'), title), paper!), 'utf8');
            await duplicateProjectFolder(own, dir, { title: project.title, kind: project.kind, themeVersion: project.themeVersion, deck });
          } else initProjectFolder(dir, { title: project.title, kind: project.kind, themeVersion: project.themeVersion, template, poster, repoRoot: config.repoRoot, logos });
        } catch (e) {
          log(`could not create the folder of ${project.id}: ${(e as Error).message}`);
          await rollbackCreation(project.id, dir && (e as NodeJS.ErrnoException).code !== 'EEXIST' ? dir : null);
          if (e instanceof StorageFull) throw e;
          writeJson(res, 500, { error: e instanceof ProjectPathError ? e.message : 'the project folder could not be created' });
          return;
        }
        storage?.changed(project.id);
        writeJson(res, 201, { project: { ...project, role: 'owner' } });
        return;
      }
    }

    if (device && path === '/api/device' && method === 'GET') {
      writeJson(res, 200, device.settings());
      return;
    }

    if (device && path === '/api/device' && method === 'PATCH') {
      const body = await readJsonBody(req);
      const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
      const autoBackupMinutes = Number.isInteger(body.autoBackupMinutes) && Number(body.autoBackupMinutes) >= 0 ? Number(body.autoBackupMinutes) : undefined;
      writeJson(res, 200, device.change({ location: text(body.location), name: text(body.name), autoBackupMinutes }));
      return;
    }

    if (options.account && path === '/api/device/sign-in' && method === 'POST') {
      options.account.signIn();
      writeJson(res, 200, { ok: true });
      return;
    }

    if (options.account && path === '/api/device/sign-out' && method === 'POST') {
      await options.account.signOut();
      writeJson(res, 200, { ok: true });
      return;
    }

    if (device && path === '/api/device/open' && method === 'POST') {
      const folder = readTalkFolder(String((await readJsonBody(req)).folder ?? ''));
      const id = await withFileLock('opened folders', () => openFolder(device, auth.tokenHash, folder));
      writeJson(res, 200, { id, mark: options.account?.mark(id) });
      return;
    }

    if (device && path === '/api/device/repositories' && method === 'GET') {
      if (await hasGit()) writeJson(res, 200, await ownRepositories(config, 'read', url.searchParams.get('q') ?? ''));
      else writeJson(res, 404, { error: 'git was not found' });
      return;
    }

    if (device && path === '/api/device/saved' && method === 'GET') {
      const { projects } = await store.listDashboard(auth.tokenHash);
      const connected = await Promise.all(projects.map(async (project) => ((await onDevice(device, project)).githubRepo ? [project] : [])));
      const talks = connected.flat();
      if (await hasGit()) await inLanes(talks, (project) => gitAutoBackup.read(project, url.searchParams.has('again')));
      writeJson(res, 200, Object.fromEntries(talks.map(({ id, autoBackupMinutes }) => [id, gitAutoBackup.savedOf(id, autoBackupMinutes)])));
      return;
    }

    if (device && path === '/api/device/clone' && method === 'POST') {
      if (!(await hasGit())) {
        writeJson(res, 404, { error: 'git was not found' });
        return;
      }
      const body = await readJsonBody(req);
      const { normalized } = validateRepoInput(String(body.repo ?? ''), false);
      const stop = new AbortController();
      const clone = cloneTalk(device, auth.tokenHash, normalized, String(body.folder ?? ''), stop.signal);
      cloning.add(clone);
      res.once('close', () => stop.abort());
      try {
        writeJson(res, 200, { id: await clone });
      } finally {
        cloning.delete(clone);
      }
      return;
    }

    const projectMatch = /^\/api\/projects\/([^/]+)(?:\/(.*))?$/.exec(path);
    if (projectMatch) {
      const projectId = decodeURIComponent(projectMatch[1]);
      const sub = projectMatch[2] ?? '';
      if (!SAFE_METHODS.has(method)) res.once('close', () => gitAutoBackup.changed(projectId));

      if (sub === 'invite/respond' && method === 'POST') {
        const body = await readJsonBody(req);
        const action = body.action === 'decline' ? 'decline' : 'accept';
        writeJson(res, 200, await store.respondInvite(auth.tokenHash, projectId, action));
        return;
      }

      if (sub === 'restore' && method === 'POST') {
        await store.restoreProject(auth.tokenHash, projectId);
        pool.readmit(projectId);
        writeJson(res, 200, { ok: true });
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
          writeJson(res, 200, {
            project: forRole({ ...project, role, readsClipboard: await mayReadClipboard(project, role), ...(device && { folder: dir }) }),
            missing: !!device && !pool.current(project.id) && !existsSync(join(dir, 'index.html')),
            deckOrigin: deckOf(project.id),
            showLinkUrl: role === 'owner' && project.showLinkEnabled && project.showLinkToken ? showUrlOf(project.id, project.showLinkToken) : null,
            sizeWarning: !!(await storage?.isLarge(project.id)),
          });
          return;
        }
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          if (['githubRepo', 'githubBranch', 'autoBackupMinutes'].some((key) => key in body)) {
            writeJson(res, 400, { error: 'the repository of a project is changed in its Git pane' });
            return;
          }
          if (!(await recheck(auth.tokenHash, project.id, canEdit))) {
            writeJson(res, 403, { error: 'editor permission required' });
            return;
          }
          const updated = await store.updateProject(auth.tokenHash, project.id, {
            ...(typeof body.title === 'string' ? { title: body.title } : {}),
          });
          writeJson(res, 200, { project: forRole({ ...updated, role }) });
          return;
        }
        if (method === 'DELETE') {
          await store.deleteProject(auth.tokenHash, project.id);
          await pool.withdraw(project.id);
          writeJson(res, 200, { ok: true });
          return;
        }
      }

      if (device && sub === 'move' && method === 'POST') {
        const to = String((await readJsonBody(req)).to ?? '');
        writeJson(res, 200, { folder: await pool.relocate(project.id, () => device.move(project.id, to)) });
        return;
      }

      if (device && sub === 'folder' && method === 'POST') {
        const body = await readJsonBody(req);
        const found = readTalkFolder(String(body.folder ?? ''));
        if (found.title !== project.title && body.isSure !== true) {
          writeJson(res, 200, { otherTitle: found.title });
          return;
        }
        await withFileLock('opened folders', async () => {
          if (![null, project.id].includes(device.idOf(found.dir))) throw new ProjectPathError(409, `${basename(found.dir)} is the folder of another talk`);
          await pool.relocate(project.id, () => device.add(project.id, found.dir));
        });
        writeJson(res, 200, {});
        return;
      }

      if (sub === 'ticket' && method === 'POST') {
        const ticket = ticketFor(access, auth.tokenHash, 'ticket', TICKET_TTL_MS);
        writeJson(res, 200, { ticket, launchUrl: `${deckOf(project.id)}/p/${encodeURIComponent(project.id)}/.auth?ticket=${encodeURIComponent(ticket)}` });
        return;
      }

      if (sub === 'duplicate' && method === 'POST') {
        const body = await readJsonBody(req);
        await withProject(
          res,
          auth.tokenHash,
          access,
          anyRole,
          false,
          async (again, source) => {
            const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : `${again.project.title} (Copy)`;
            const slug = `${cleanStem(title, 'talk')}-${randomBytes(3).toString('hex')}`;
            const copy = await store.createProject(auth.tokenHash, { slug, title, kind: again.project.kind, themeVersion: again.project.themeVersion });
            let copyDir: string | null = null;
            try {
              await storage?.take(copy.id, await projectSizeBytes(dir));
              copyDir = pool.newProjectDir(copy.id, copy.title);
              const deck = source ? Buffer.from(`${source.disk.bom ? '\ufeff' : ''}${source.authority.text}`, 'utf8') : undefined;
              await duplicateProjectFolder(dir, copyDir, { title: copy.title, kind: copy.kind, themeVersion: copy.themeVersion, deck, checkDeck: await deckCheck(copy.id) });
            } catch (e) {
              log(`could not duplicate ${project.id}: ${(e as Error).message}`);
              await rollbackCreation(copy.id, copyDir && (e as NodeJS.ErrnoException).code !== 'EEXIST' ? copyDir : null);
              if (e instanceof StorageFull) throw e;
              writeJson(res, 500, { error: 'the project could not be duplicated' });
              return;
            }
            storage?.changed(copy.id);
            writeJson(res, 201, { project: { ...copy, role: 'owner' } });
          },
          [404, 'project not found'],
        );
        return;
      }

      if (sub === 'template' && method === 'POST') {
        await withProject(
          res,
          auth.tokenHash,
          access,
          anyRole,
          false,
          async ({ project: { title, themeVersion } }, source) => {
            const mine = templatesOf(auth.user.id);
            const checkDeck = await deckCheck(mine);
            const deck = source ? Buffer.from(`${source.disk.bom ? '\ufeff' : ''}${source.authority.text}`, 'utf8') : readChecked(join(dir, 'index.html'), checkDeck);
            if (!paperIn(deck.toString('utf8'))) return writeJson(res, 400, { error: 'only a poster with a paper size can be a template' });
            try {
              await storage?.take(mine, await projectSizeBytes(dir));
              const id = await ownTemplates.save(auth.user.id, dir, { name: title, themeVersion, deck, checkDeck });
              storage?.changed(mine);
              writeJson(res, 201, { id });
            } catch (e) {
              if (e instanceof StorageFull) throw e;
              log(`could not save ${project.id} as a template: ${(e as Error).message}`);
              writeJson(res, 500, { error: 'That did not work' });
            }
          },
          [404, 'project not found'],
        );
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
        await admittedDone(project.id);
        writeJson(res, 200, { ok: true });
        return;
      }

      if (sub === 'show-link' && method === 'POST') {
        const body = await readJsonBody(req);
        const enabled = body.enabled !== false;
        const rotate = body.rotate === true;
        const token = rotate || (enabled && !(project.showLinkEnabled && project.showLinkToken)) ? randomBytes(18).toString('base64url') : undefined;
        const result = await store.setShowLink(auth.tokenHash, project.id, enabled, token);
        writeJson(res, 200, {
          ...result,
          url: result.showLinkEnabled && result.showLinkToken ? showUrlOf(project.id, result.showLinkToken) : null,
        });
        return;
      }

      if (sub === 'files' && method === 'GET') {
        const { files, folders } = await listProjectTree(dir);
        const git = project.githubRepo && !device ? { repo: project.githubRepo, branch: project.githubBranch || 'main', head: await gitHead(dir) } : null;
        writeJson(res, 200, { files, folders, sizeWarning: !!(await storage?.isLarge(project.id)), git });
        return;
      }

      if (sub === 'slides' && method === 'GET') {
        const slides = thumbs.slides(await talkFor(auth.user.id, project), modeOf(url));
        writeJson(res, slides ? 200 : 404, slides ?? { error: 'file not found' });
        return;
      }

      if (sub === 'cover' && method === 'PUT') {
        const { slide } = await readJsonBody(req);
        await withProject(res, auth.tokenHash, access, canEdit, true, async (_again, session) => {
          const html = session!.authority.text;
          const number = pictured(html).slides.findIndex(({ own }) => own === slide) + 1;
          const { answer } = session!.authority.enter(diff(html, withCover(html, number)), personIdOf(auth.user.id));
          if (!answer.ok) return writeJson(res, 409, { error: `the deck changed during the request: ${answer.reason}` });
          await flushSession(session);
          writeJson(res, 200, { ok: true });
        });
        return;
      }

      if (sub === 'thumb' && method === 'GET') {
        const slide = url.searchParams.get('slide');
        const thumb =
          slide === null
            ? thumbs.coverPicture(await talkFor(auth.user.id, project), modeOf(url), url.searchParams.get('at') ?? '')
            : thumbs.picture(project.id, modeOf(url), slide);
        writeThumb(req, res, url, thumb);
        return;
      }

      if (sub === 'tex.js' && method === 'GET') {
        const file = join(dir, 'tex.js');
        const bytes = (await lstat(file).catch(() => null))?.isFile() ? await readFile(file) : null;
        if (!bytes) {
          writeJson(res, 404, { error: 'file not found' });
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Length': String(bytes.length), 'Cache-Control': 'no-store' });
        res.end(bytes);
        return;
      }

      if ((sub === 'theme' || sub.startsWith('theme/')) && method === 'GET') {
        const theme = pool.theme;
        const files = new Map([...(await themeFiles(theme.overlays)), ['styles/beeson-tikz.sty', STYLE]]);
        if (sub === 'theme') {
          writeJson(res, 200, { version: theme.version, files: [...files.keys()] });
          return;
        }
        const full = files.get(sub.slice('theme/'.length).split('/').map(decodeURIComponent).join('/'));
        if (!full) {
          writeJson(res, 404, { error: 'file not found' });
          return;
        }
        const bytes = await readFile(full);
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.length), 'Cache-Control': 'no-store' });
        res.end(bytes);
        return;
      }

      if (sub === 'files-rename' && method === 'POST') {
        if (!canEdit(role)) {
          writeJson(res, 403, { error: 'editor permission required' });
          return;
        }
        const agent = agentOf(req, res);
        if (agent === undefined) return;
        const body = await readJsonBody(req);
        await withFileLock(access.project.id, () =>
          withProject(res, auth.tokenHash, access, canEdit, true, async (_again, session) => {
            const by = { person: personIdOf(auth.user.id), within: agentWork(session!, auth.user.id, agent) };
            const result = Array.isArray(body.moves)
              ? await renameAllInProject(dir, body.moves.map(moveOf), session!, by)
              : await renameInProject(dir, moveOf(body), session!, by);
            await session!.saved();
            if (!result.ok) writeJson(res, result.status, { error: result.error });
            else writeJson(res, 200, result);
          }),
        );
        return;
      }

      if ((sub === 'folders' || sub === 'folders-rename') && method === 'POST') {
        if (!canEdit(role)) {
          writeJson(res, 403, { error: 'editor permission required' });
          return;
        }
        const body = await readJsonBody(req);
        await withFileLock(access.project.id, () =>
          withProject(res, auth.tokenHash, access, canEdit, sub === 'folders-rename', async (_again, session) => {
            if (sub === 'folders') await storage?.take(project.id, sizeOnDisk(0));
            const result =
              sub === 'folders' ? await makeProjectFolder(dir, String(body.path ?? '')) : await renameInProject(dir, { ...moveOf(body), folder: true }, session!, { person: personIdOf(auth.user.id) });
            await session?.saved();
            if (!result.ok) writeJson(res, result.status, { error: result.error });
            else writeJson(res, sub === 'folders' ? 201 : 200, result);
          }),
        );
        return;
      }

      if (sub.startsWith('folders/') && method === 'DELETE') {
        if (!canEdit(role)) {
          writeJson(res, 403, { error: 'editor permission required' });
          return;
        }
        const relPath = sub.slice('folders/'.length).split('/').map(decodeURIComponent).join('/');
        await withFileLock(access.project.id, () =>
          withProject(res, auth.tokenHash, access, canEdit, false, async (_again, session) => {
            const result = await deleteProjectSubfolder(dir, relPath, session);
            storage?.changed(project.id);
            if (!result.ok) writeJson(res, result.status, { error: result.error });
            else writeJson(res, 200, result);
          }),
        );
        return;
      }

      if (sub.startsWith('zip/') && method === 'GET') {
        const rel = editablePath(sub.slice('zip/'.length).split('/').map(decodeURIComponent).join('/'));
        if (!rel) {
          writeJson(res, 400, { error: 'invalid file path' });
          return;
        }
        let full: string;
        try {
          full = assertSafeProjectPath(dir, rel).full;
        } catch (e) {
          if (!(e instanceof ProjectPathError)) throw e;
          writeJson(res, e.status, { error: e.message });
          return;
        }
        if (!lstatSync(full).isDirectory()) {
          writeJson(res, 404, { error: 'folder not found' });
          return;
        }
        const name = rel.slice(rel.lastIndexOf('/') + 1);
        if (!device) await zips.hold(auth.user.id, () => closed(res));
        let zip;
        try {
          zip = await zipOf(full, name, null, config.exportMaxBytes, () => true);
        } catch (e) {
          if (e instanceof TooLarge) {
            writeJson(res, 413, { error: `${rel} is too large for a zip` });
            return;
          }
          throw e;
        }
        if (!zip) {
          writeJson(res, 503, { error: 'try again' });
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': String(zip.size),
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}.zip`,
          'Cache-Control': 'no-store',
        });
        for (let at = 0; at < zip.size && !res.destroyed; at += ZIP_PIECE) if (!res.write(await zip.piece(at, Math.min(ZIP_PIECE, zip.size - at)))) await Promise.race([once(res, 'drain'), once(res, 'close')]);
        res.end();
        return;
      }

      if (sub.startsWith('files/')) {
        const relPath = sub
          .slice('files/'.length)
          .split('/')
          .map((s) => decodeURIComponent(s))
          .join('/');
        if (method === 'GET' && url.searchParams.get('raw') === '1' && normalizeRelPath(relPath) === 'index.html') {
          await pool.lease(project.id, project.slug, project.themeVersion, async (session) => {
            const bytes = deckBytes(session!);
            res.writeHead(200, {
              'Content-Type': 'text/html; charset=utf-8',
              'Content-Length': String(bytes.length),
              'Cache-Control': 'no-store, no-transform',
              'Content-Security-Policy': RAW_CSP,
              'x-slides-version': String(session!.authority.version),
              'x-slides-sha256': sha256(bytes),
            });
            res.end(bytes);
          });
          return;
        }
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
          if (res.destroyed) {
            await handle.close();
            return;
          }
          const range = rangeOf(req.headers.range, file.size);
          const headers = {
            'Content-Type': MIME[extname(file.rel).toLowerCase()] ?? 'application/octet-stream',
            'Cache-Control': 'no-store, no-transform',
            'Content-Security-Policy': RAW_CSP,
            'Accept-Ranges': 'bytes',
          };
          if (range === 'bad') {
            await handle.close();
            res.writeHead(416, { ...headers, 'Content-Range': `bytes */${file.size}` });
            res.end();
            return;
          }
          const stream = handle.createReadStream(range ? { start: range.start, end: range.end } : {});
          stream.on('error', () => res.destroy());
          if (range) res.writeHead(206, { ...headers, 'Content-Length': String(range.end - range.start + 1), 'Content-Range': `bytes ${range.start}-${range.end}/${file.size}` });
          else res.writeHead(200, { ...headers, 'Content-Length': String(file.size) });
          stream.pipe(res);
          res.on('close', () => stream.destroy());
          return;
        }
        if (method === 'GET') {
          if (normalizeRelPath(relPath) === 'index.html') {
            await pool.lease(project.id, project.slug, project.themeVersion, async (session) => {
              const text = session!.authority.text;
              writeJson(res, 200, { path: 'index.html', isText: true, size: Buffer.byteLength(text), text, version: String(session!.authority.version) });
            });
            return;
          }
          const found = await readProjectFile(dir, relPath, JSON_MAX);
          if (!found) {
            writeJson(res, 404, { error: 'file not found' });
            return;
          }
          writeJson(res, 200, {
            path: relPath,
            isText: found.isText,
            size: found.bytes.length,
            version: fileVersion(found.bytes),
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
          const isDeck = normalizeRelPath(relPath) === 'index.html';
          const header = (name: string) => (typeof req.headers[name] === 'string' ? (req.headers[name] as string) : null);
          const expected = header('if-match');
          const expectedVersion = header('x-slides-expected-version');
          const expectedSha = header('x-slides-expected-sha256');
          const agent = agentOf(req, res);
          if (agent === undefined) return;
          const put = (open: boolean) =>
            withProject(res, auth.tokenHash, access, canEdit, open, async (_again, session) => {
              if (isDeck && !session) (await deckCheck(project.id))?.(bytes.toString('utf8'));
              const current = async (): Promise<Buffer | null> => (isDeck && session ? deckBytes(session) : ((await readProjectFile(dir, relPath, config.uploadMaxBytes).catch(() => null))?.bytes ?? null));
              if (expected !== null || expectedSha !== null || expectedVersion !== null) {
                const found = await current();
                const version = isDeck && session ? String(session.authority.version) : null;
                const sha = found ? sha256(found) : 'absent';
                if (expected !== null && (version ?? (found ? fileVersion(found) : '')) !== expected) {
                  writeJson(res, 412, { error: 'the file changed since it was opened, open it again' });
                  return;
                }
                if ((expectedVersion !== null && expectedVersion !== version) || (expectedSha !== null && expectedSha !== sha)) {
                  writeJson(res, 409, { error: `${relPath} changed on the server since it was synced`, ...(version === null ? {} : { version }), sha256: sha });
                  return;
                }
              }
              const before = isDeck && session ? deckBytes(session).length : (await statProjectFile(dir, relPath).catch(() => null))?.size;
              await storage?.take(project.id, before === undefined ? sizeOnDisk(bytes.length) : bytes.length - before);
              const write = () => writeProjectFile(dir, relPath, bytes, config.uploadMaxBytes, session, personIdOf(auth.user.id));
              const result = await (isDeck && session ? agentWork(session, auth.user.id, agent)(write) : write());
              if (!result.ok) {
                writeJson(res, result.status, { error: result.error });
                return;
              }
              if (session && mediaFile(result.path)) session.mediaWatcher.refresh();
              const answer = isDeck && session ? { ...result, version: String(session.authority.version), sha256: sha256(deckBytes(session)) } : result;
              if (isDeck) await session?.saved();
              writeJson(res, 200, answer);
            });
          await withFileLock(access.project.id, () =>
            put(isDeck).catch((e) => {
              if (!isDeck || !(e instanceof StorageFull)) throw e;
              return put(false);
            }),
          );
          return;
        }
        if (method === 'DELETE') {
          if (!canEdit(role)) {
            writeJson(res, 403, { error: 'editor permission required' });
            return;
          }
          await withFileLock(access.project.id, () =>
            withProject(res, auth.tokenHash, access, canEdit, false, async (_again, session) => {
              const result = await deleteProjectFile(dir, relPath, session);
              storage?.changed(project.id);
              if (!result.ok) writeJson(res, result.status, { error: result.error });
              else writeJson(res, 200, result);
            }),
          );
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
        await withProject(res, auth.tokenHash, access, canEdit, false, async (_again, targetSession) => {
          const sourceAccess = await store.getAccess(auth.tokenHash, sourceProjectId).catch(() => null);
          if (!sourceAccess) {
            writeJson(res, 403, { error: 'no read access to source project' });
            return;
          }
          let themeCss: string | undefined;
          try {
            themeCss = join(pool.theme.overlays.theme, 'beeson.css');
          } catch {
            themeCss = undefined;
          }
          const transferred = await transferSlideAssets(pool.projectDir(sourceAccess.project.id), dir, slideHtml, targetSession, themeCss, async (bytes) => storage?.take(project.id, bytes), {
            source: await deckCheck(sourceAccess.project.id),
            target: await deckCheck(project.id),
          });
          writeJson(res, 200, transferred);
        });
        return;
      }

      if (sub === 'exports') {
        if (method === 'GET') {
          writeJson(res, 200, { jobs: (await store.listExportJobs(auth.tokenHash, project.id)).map((job) => exportsQueue.listed(job)) });
          return;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const format = body.format;
          if (format !== 'pdf' && format !== 'pptx' && format !== 'single' && format !== 'zip') {
            writeJson(res, 400, { error: 'format must be pdf, pptx, single, or zip' });
            return;
          }
          const mode = body.mode === 'light' ? 'light' : 'dark';
          storage?.checkDisk();
          const to = typeof body.to === 'string' ? body.to : undefined;
          if (to !== undefined && (!device || !isAbsolute(to) || (format !== 'pdf' && format !== 'pptx') || extname(to).toLowerCase() !== `.${format}`)) {
            writeJson(res, 400, { error: 'this export cannot be written to a chosen place' });
            return;
          }
          const refused = to === undefined ? null : await askToDeliver(to).then(() => null, (e: Error) => e.message);
          if (refused !== null) {
            writeJson(res, 400, { error: refused });
            return;
          }
          const job = await exportsQueue.admit(() => store.enqueueExport(auth.tokenHash, project.id, format, mode), {
            ...exporter(auth.user),
            projectSlug: project.slug,
            themeVersion: project.themeVersion,
            still: body.still === true,
            to,
          });
          if (!job) {
            writeJson(res, 503, { error: 'the server is shutting down' }, { Connection: 'close' });
            return;
          }
          writeJson(res, 202, { job });
          return;
        }
      }

      const exportDownload = /^exports\/([^/]+)\/download$/.exec(sub);
      if (exportDownload && method === 'GET') {
        const jobId = decodeURIComponent(exportDownload[1]);
        const job = await store.getExportJob(auth.tokenHash, project.id, jobId);
        if (!job || job.status !== 'done' || !job.fileName) {
          writeJson(res, 404, { error: 'export artifact not ready' });
          return;
        }
        const filePath = exportsQueue.artifactOf(job);
        if (!filePath) {
          writeJson(res, 404, { error: 'this export has expired, export it again' });
          return;
        }
        if (res.destroyed) return;
        const info = statSync(filePath);
        const mime =
          job.format === 'pdf'
            ? 'application/pdf'
            : job.format === 'pptx'
              ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
              : job.format === 'zip'
                ? 'application/zip'
                : 'text/html; charset=utf-8';
        const safeName = job.fileName.replace(/["\\\r\n]/g, '_');
        res.writeHead(200, {
          'Content-Type': mime,
          'Content-Length': String(info.size),
          'Content-Disposition': `attachment; filename="${safeName}"`,
          'Cache-Control': 'no-store',
        });
        const stream = createReadStream(filePath);
        stream.on('error', (e) => {
          log(`export ${job.id}: download failed: ${e.message}`);
          res.destroy(e);
        });
        res.on('close', () => stream.destroy());
        stream.pipe(res);
        return;
      }

      const exportAgain = /^exports\/([^/]+)\/again$/.exec(sub);
      if (exportAgain && method === 'POST') {
        const job = await store.getExportJob(auth.tokenHash, project.id, decodeURIComponent(exportAgain[1]));
        if (!job) {
          writeJson(res, 404, { error: 'export not found' });
          return;
        }
        storage?.checkDisk();
        const again = await exportsQueue.exportAgain(job, { ...exporter(auth.user), projectSlug: project.slug, themeVersion: project.themeVersion });
        if (again === 'not expired') {
          writeJson(res, 409, { error: 'this export has not expired' });
          return;
        }
        if (!again) {
          writeJson(res, 503, { error: 'the server is shutting down' }, { Connection: 'close' });
          return;
        }
        writeJson(res, 202, { job: again });
        return;
      }

      const withGit = (
        allowed: (role: ProjectAccess['role']) => boolean,
        work: (again: ProjectAccess, session: ProjectSession | undefined) => Promise<void>,
        denied?: [number, string],
      ) =>
        withGitLock(project.id, () =>
          withProject(
            res,
            auth.tokenHash,
            access,
            allowed,
            false,
            async (again, session) => work({ ...again, project: await bound(again.project, dir) }, session),
            denied,
          ),
        ).finally(() => storage?.changed(project.id));
      const gitConfig: ServerConfig = { ...config, ...(await storage?.gitLimits(project.id)) };
      const asksGithub = sub.startsWith('git/') && (method === 'POST' || url.searchParams.get('fetch') === '1' || sub === 'git/branches');
      if (asksGithub && !device && !mayUseDefaults(auth.user) && !guestGit.allows(auth.user.id)) throw new Busy();
      const membersOf = async () =>
        (await store.listMembers(auth.tokenHash, project.id)).filter((m) => m.status === 'accepted').map((m) => ({ userId: m.userId, login: m.login, name: m.name }));
      const canManage = (r: ProjectAccess['role']) => r === 'owner';

      const found = (sub === 'git' || sub.startsWith('git/')) && (await hasGit());
      const git = found && mayRunGit(dir);

      if (device && sub === 'git' && method === 'GET') {
        writeJson(res, 200, { git: found, ...(found && !git && { untrusted: shownPath(dir) }) });
        return;
      }

      if (device && sub === 'git/trust' && method === 'POST') {
        device.repositories.add(dir);
        writeJson(res, 200, { git: found });
        return;
      }

      if (sub.startsWith('git/') && !git) {
        writeJson(res, 404, { error: 'git was not found' });
        return;
      }

      if (sub === 'git/status' && method === 'GET') {
        const members = await membersOf();
        await withGit(anyRole, async ({ project: current }, session) => {
          await flushSession(session);
          const branch = current.githubBranch || 'main';
          let fetchError: string | null = null;
          let offline = false;
          let found: boolean | null = null;
          if (url.searchParams.get('fetch') === '1' && current.githubRepo) {
            try {
              found = await gitFetch(dir, gitConfig, current.githubRepo, branch, auth.user);
            } catch (e) {
              fetchError = redact(answerTo(e, req).message);
              offline = isUnreachable(e);
            }
          }
          const status = await gitStatus(dir, branch);
          const inProgress = await gitInProgress(dir);
          writeJson(res, 200, {
            status,
            inProgress,
            looseCommits: !!inProgress && (await leavesCommits(dir)),
            backupError: gitAutoBackup.errorOf(project.id, status),
            conflicts: current.githubRepo ? await gitConflicts(dir, branch, session, members, gitConfig.checkDeck) : null,
            fetchError,
            offline,
            branchMissing: status.initialized && found === false,
            githubRepo: current.githubRepo ?? null,
            githubUrl: current.githubRepo && isRepoSlug(current.githubRepo) ? `${config.githubHost}/${current.githubRepo}` : null,
            githubBranch: branch,
            autoBackupMinutes: current.githubRepo ? (current.autoBackupMinutes ?? 0) : 0,
            githubAppEnabled: !!(config.githubAppId && config.githubAppPrivateKey),
          });
        });
        return;
      }

      if (sub === 'git/diff' && method === 'GET') {
        await withGit(anyRole, async (_again, session) => {
          await flushSession(session);
          writeJson(res, 200, await gitDiff(dir));
        });
        return;
      }

      if (sub === 'git/log' && method === 'GET') {
        const limit = Number(url.searchParams.get('limit') ?? 30);
        const { githubRepo, githubBranch } = await bound(project, dir);
        writeJson(res, 200, { commits: await gitLog(dir, Number.isFinite(limit) ? limit : 30, await membersOf(), githubRepo ? githubBranch || 'main' : null) });
        return;
      }

      if (sub === 'git/deck' && method === 'GET') {
        await withGit(anyRole, async (_again, session) => {
          const text = await gitDeck(dir, gitConfig, url.searchParams.get('ref') ?? '');
          if (text === null) return writeJson(res, 404, { error: 'the commit has no index.html' });
          writeJson(res, 200, { text: session ? session.short(text.replace(/^\ufeff/, '')) : text });
        });
        return;
      }

      if (sub === 'git/file' && method === 'GET') {
        const [sha, path] = ['sha', 'path'].map((name) => url.searchParams.get(name) ?? '');
        await withGit(anyRole, async ({ project: current }, session) =>
          writeJson(res, 200, await versionsOfFile(dir, { branch: current.githubBranch || 'main', sha, path, session })),
        );
        return;
      }

      if (sub === 'git/branches' && method === 'GET') {
        const repo = (await bound(project, dir)).githubRepo;
        writeJson(res, 200, { branches: repo ? await gitBranches(dir, config, repo, auth.user) : [] });
        return;
      }

      if (sub === 'git/repositories' && method === 'GET') {
        if (!canManage(role)) {
          writeJson(res, 403, { error: 'owner permission required to link a repository' });
          return;
        }
        writeJson(res, 200, await listRepositories(config, auth.user, url.searchParams.get('q') ?? ''));
        return;
      }

      if (sub === 'git/resolve' && method === 'POST') {
        if (!canEdit(role)) {
          writeJson(res, 403, { error: 'editor permission required' });
          return;
        }
        const { sha, slide, path, use } = await readJsonBody(req);
        if (typeof sha !== 'string' || (!Number.isInteger(slide) && typeof path !== 'string') || (use !== 'github' && use !== 'current')) {
          writeJson(res, 400, { error: 'sha, slide or path, and use are required' });
          return;
        }
        const members = await membersOf();
        await withGit(canEdit, async ({ project: current }, session) => {
          const branch = current.githubBranch || 'main';
          if (typeof path === 'string') await resolveFile(dir, { branch, sha, path, use, session });
          else await resolveSlide(dir, { branch, sha, slide: slide as number, use, person: personIdOf(auth.user.id), session, check: gitConfig.checkDeck });
          await session?.saved();
          writeJson(res, 200, { conflicts: await gitConflicts(dir, branch, session, members, gitConfig.checkDeck) });
        });
        return;
      }

      if ((sub === 'git/link' || sub === 'git/unlink') && method === 'POST') {
        if (!canManage(role)) {
          writeJson(res, 403, { error: 'owner permission required to link a repository' });
          return;
        }
        const body = sub === 'git/link' ? await readJsonBody(req) : {};
        const repo = typeof body.repo === 'string' ? body.repo.trim() : '';
        const wanted = typeof body.branch === 'string' ? body.branch.trim() : '';
        const minutes = typeof body.autoBackupMinutes === 'number' && Number.isFinite(body.autoBackupMinutes) && body.autoBackupMinutes >= 0 ? Math.floor(body.autoBackupMinutes) : null;
        await withGit(
          canManage,
          async ({ project: current }, session) => {
            if (!repo) {
              await withRemoteRollback(dir, async () => {
                await unlinkGitRepo(dir);
                await store.setGitBinding(current.id, { repo: null, branch: 'main', minutes: 0 });
              });
              writeJson(res, 200, { githubRepo: null, githubBranch: 'main', autoBackupMinutes: 0, status: await gitStatus(dir, 'main') });
              return;
            }
            const parsed = device && repo === current.githubRepo ? { normalized: repo, isLocal: false } : validateRepoInput(repo, config.allowLocalGitRemotes);
            if (parsed.isLocal && auth.user.role !== 'admin') throw new GitError('admin permission required to link a local repository', 403);
            if (!parsed.isLocal) await authorizeRepoLink(config, parsed.normalized, { login: auth.user.login, role: auth.user.role });
            const autoBackupMinutes = minutes ?? (current.githubRepo ? (current.autoBackupMinutes ?? 0) : (device?.settings().autoBackupMinutes ?? 0));
            const link = { repo: current.githubRepo, branch: current.githubBranch || 'main' };
            const target = await linkTarget(config, parsed, wanted, link, dir);
            const unchanged = target.repo === link.repo && target.branch === link.branch;
            await flushSession(session);
            const linked = await withRemoteRollback(dir, async () => {
              const done = unchanged ? target : await linkGitRepo(dir, gitConfig, target.repo, target.branch);
              await store.setGitBinding(current.id, { repo: done.repo, branch: done.branch, minutes: autoBackupMinutes });
              return done;
            });
            if (!unchanged) gitAutoBackup.forget(project.id);
            await session?.disk.nudge();
            writeJson(res, 200, { githubRepo: linked.repo, githubBranch: linked.branch, autoBackupMinutes, status: await gitStatus(dir, linked.branch) });
          },
          [403, 'owner permission required to link a repository'],
        );
        return;
      }

      if (sub === 'git/commit' && method === 'POST') {
        if (!canEdit(role)) {
          writeJson(res, 403, { error: 'editor permission required' });
          return;
        }
        const body = await readJsonBody(req);
        const message = typeof body.message === 'string' ? body.message : '';
        const mergeMessage = typeof body.mergeMessage === 'string' ? body.mergeMessage : '';
        const sync = body.sync === true;
        const agent = agentOf(req, res);
        if (agent === undefined) return;
        const harness = agent?.origin.harness ?? null;
        const members = await membersOf();
        let answer: object | undefined;
        const commit = () =>
          withGit(canEdit, async ({ project: current }, session) => {
            const branch = current.githubBranch || 'main';
            const authorName = auth.user.name || auth.user.login;
            const authorEmail = userGitEmail(auth.user);
            if (sync) {
              if (!current.githubRepo) throw new GitError('link a GitHub repository before syncing', 400);
              const result = await gitCommitAndSync(dir, gitConfig, { repo: current.githubRepo, branch, message, mergeMessage, authorName, authorEmail, primaryUserId: auth.user.id, members, session, actor: auth.user, agent: harness });
              await pinTheme(project.id, result.pull);
              answer = { ...result, coAuthors: result.commit.coAuthors, status: await gitStatus(dir, branch) };
              return;
            }
            const made = await gitCommit(dir, { message, authorName, authorEmail, primaryUserId: auth.user.id, members, session, agent: harness, limits: gitConfig });
            answer = { commit: made, coAuthors: made.coAuthors, status: await gitStatus(dir, branch) };
          });
        await (sync ? gitAutoBackup.pushing(project.id, commit) : commit());
        if (answer) writeJson(res, 200, answer);
        return;
      }

      if (sub === 'git/pull' && method === 'POST') {
        if (!canEdit(role)) {
          writeJson(res, 403, { error: 'editor permission required' });
          return;
        }
        const members = await membersOf();
        let pulled: { pull: Awaited<ReturnType<typeof gitPullSafe>>; status: Awaited<ReturnType<typeof gitStatus>> } | undefined;
        await withGit(canEdit, async ({ project: current }, session) => {
          if (!current.githubRepo) throw new GitError('link a GitHub repository before pulling', 400);
          const branch = current.githubBranch || 'main';
          const pull = await gitPullSafe(dir, gitConfig, {
            repo: current.githubRepo,
            branch,
            authorName: auth.user.name || auth.user.login,
            authorEmail: userGitEmail(auth.user),
            primaryUserId: auth.user.id,
            members,
            session,
            actor: auth.user,
          });
          await pinTheme(project.id, pull);
          pulled = { pull, status: await gitStatus(dir, branch) };
        });
        if (pulled) writeJson(res, 200, pulled);
        return;
      }

      if (sub === 'git/push' && method === 'POST') {
        if (!canEdit(role)) {
          writeJson(res, 403, { error: 'editor permission required' });
          return;
        }
        const push = () =>
          withGit(canEdit, async ({ project: current }) => {
            if (!current.githubRepo) throw new GitError('link a GitHub repository before pushing', 400);
            const branch = current.githubBranch || 'main';
            const pushed = await gitPush(dir, config, current.githubRepo, branch, auth.user);
            writeJson(res, 200, { pushed, status: await gitStatus(dir, branch) });
          });
        await gitAutoBackup.pushing(project.id, push);
        return;
      }

      if (sub === 'git/offline-branch' && method === 'POST') {
        if (!canEdit(role)) {
          writeJson(res, 403, { error: 'editor permission required' });
          return;
        }
        const body = await readJsonBody(req, config.uploadMaxBytes);
        const files = (Array.isArray(body.files) ? body.files : []).map((f: { path?: unknown; base64?: unknown }) => ({ path: String(f?.path ?? ''), bytes: Buffer.from(String(f?.base64 ?? ''), 'base64') }));
        await storage?.take(project.id, files.reduce((sum, { bytes }) => sum + sizeOnDisk(bytes.length), 0));
        const members = await membersOf();
        await withGit(canEdit, async ({ project: current }, session) => {
          if (!current.githubRepo) throw new GitError('the project is not linked to a GitHub repository', 400);
          const made = await gitOfflineBranch(dir, gitConfig, {
            repo: current.githubRepo,
            linkedBranch: current.githubBranch || 'main',
            branch: String(body.branch ?? ''),
            start: String(body.start ?? ''),
            files,
            authorName: auth.user.name || auth.user.login,
            authorEmail: userGitEmail(auth.user),
            primaryUserId: auth.user.id,
            members,
            session,
            actor: auth.user,
          });
          writeJson(res, 200, { repo: current.githubRepo, ...made });
        });
        return;
      }

      if (sub === 'check' && method === 'POST') {
        const body = await readJsonBody(req);
        const slides = Array.isArray(body.slides) ? body.slides.map(Number).filter((n) => Number.isInteger(n) && n >= 1) : undefined;
        if (closing) {
          writeJson(res, 503, { error: 'the server is stopping' });
          return;
        }
        const check = async () => {
          if (res.destroyed) return;
          const result = await verifier.check({
            projectId: project.id,
            projectSlug: project.slug,
            themeVersion: project.themeVersion,
            slides,
            changedOnly: body.changedOnly === true,
            includeImages: body.includeImages !== false,
          });
          writeJson(res, 200, result);
        };
        await (device ? check() : checks.run(auth.user.id, isOfLab(auth.user), check));
        return;
      }

      if (sub === 'agent-hook' && method === 'POST') {
        if (!canEdit(role)) {
          writeJson(res, 403, { error: 'editor permission required' });
          return;
        }
        const raw = await readBody(req, AGENT_HOOK_MAX).catch(() => null);
        if (!raw) {
          writeJson(res, 413, { error: 'the agent hook is larger than 32 kB' });
          return;
        }
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(raw.toString('utf8') || '{}');
        } catch {
          body = [] as unknown as Record<string, unknown>;
        }
        const invalid = (why: string) => writeJson(res, 400, { error: `the agent hook is not valid: ${why}` });
        if (!body || typeof body !== 'object' || Array.isArray(body)) return invalid('a JSON object is required');
        const unknown = Object.keys(body).filter((key) => !AGENT_FIELDS.has(key));
        if (unknown.length) return invalid(`unknown fields ${unknown.join(', ')}`);
        const agent = agentOriginOf(String(body.agentId ?? ''), String(body.vendor ?? ''), typeof body.model === 'string' ? body.model : null, typeof body.harness === 'string' ? body.harness : null);
        if (!agent) return invalid('agentId, vendor, model, or harness');
        const phase = body.phase === undefined ? 'working' : body.phase;
        if (typeof phase !== 'string' || !AGENT_PHASES.includes(phase)) return invalid('phase');
        if (body.line !== undefined && !(Number.isInteger(body.line) && (body.line as number) > 0)) return invalid('line');
        if (body.snippet !== undefined && (typeof body.snippet !== 'string' || body.snippet.length > 200)) return invalid('snippet');
        for (const flag of ['turnDone', 'wrote', 'nudge']) if (body[flag] !== undefined && typeof body[flag] !== 'boolean') return invalid(flag);
        const turnDone = body.turnDone === true;
        const owner = personIdOf(auth.user.id);
        const key = `${owner}:${agent.session}`;
        await withProject(res, auth.tokenHash, access, canEdit, true, async (_again, session) => {
          if (!session) return;
          let slideOffset: number | null = null;
          const selected: number[] = [];
          const html = session.shared.text;
          let offset = -1;
          const snippet = typeof body.snippet === 'string' ? body.snippet.trim() : '';
          if (snippet) offset = html.indexOf(snippet);
          if (offset < 0 && typeof body.line === 'number') {
            let cur = 0;
            for (let i = 1; i < body.line && cur < html.length; i++) {
              const nl = html.indexOf('\n', cur);
              if (nl < 0) break;
              cur = nl + 1;
            }
            offset = cur;
          }
          if (offset >= 0) {
            const secStart = html.lastIndexOf('<section', offset);
            if (secStart >= 0) slideOffset = secStart;
            const tagStart = html.lastIndexOf('<', offset);
            if (tagStart >= 0 && tagStart > secStart) selected.push(tagStart);
          }
          const person = session.people.updateAgent({
            key,
            ownerUserId: auth.user.id,
            ownerName: auth.user.name,
            vendor: agent.origin.vendor,
            model: agent.origin.model,
            harness: agent.origin.harness,
            phase,
            done: turnDone,
            state: {
              v: session.authority.version,
              slide: slideOffset,
              selected,
              caret: null,
              typing: false,
              active: !turnDone,
              following: null,
              mode: 'edit',
              away: false,
              sheet: null,
            },
          });
          if (person === 'full') {
            writeJson(res, 429, { error: 'this project has too many active agents' });
            return;
          }
          let versionId: string | null = null;
          if (turnDone && body.wrote === true) {
            await session.disk.nudge();
            versionId = session.history.closeAgentTurn(key)?.id ?? null;
          } else if (body.nudge === true) {
            await session.disk.nudge();
          }
          writeJson(res, 200, { ok: true, agent: person, versionId });
        });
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
        if (status === 'disabled') {
          await pool.disconnectUserEverywhere(targetUserId, resStatus.by);
          await admittedDone();
        }
        writeJson(res, 200, { ok: true, status });
        return;
      }
      const userStorage = /^\/api\/admin\/users\/([^/]+)\/storage$/.exec(path);
      if (userStorage && method === 'POST') {
        const { limitBytes } = await readJsonBody(req);
        if (!Number.isSafeInteger(limitBytes) || (limitBytes as number) <= 0) return writeJson(res, 400, { error: 'limitBytes must be a positive integer' });
        await store.setStorageLimit(decodeURIComponent(userStorage[1]), limitBytes as number);
        writeJson(res, 200, { ok: true });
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

  type Calling = { access: ProjectAccess | null; via: 'token' | 'cookie' | 'expired' | 'none' };

  async function projectCaller(req: IncomingMessage, projectId: string, deck: boolean): Promise<Calling> {
    const auth = await currentUser(req, store, config.secureCookies, deck);
    if (auth) return { access: await store.getAccess(auth.tokenHash, projectId).catch(() => null), via: 'token' };
    const raw = parseCookies(req.headers.cookie)[projectCookieName(projectId)];
    if (!raw) return { access: null, via: 'none' };
    const claims = verifyProjectTicket(ticketSecret, raw, projectId, 'project');
    if (!claims) return { access: null, via: 'expired' };
    const access = await store.getAccess(claims.sid, projectId).catch(() => null);
    return { access: access && access.user.id === claims.uid ? access : null, via: 'cookie' };
  }

  async function serveProjectRoute(req: IncomingMessage, res: ServerResponse, url: URL, match: RegExpExecArray, deck: boolean): Promise<void> {
    const projectId = decodeURIComponent(match[1]);
    const base = `/p/${encodeURIComponent(projectId)}`;
    const isolated = deck && isWildcardOrigin(deckOrigin);
    if (isolated && labelAt(req, deckOrigin!) !== projectLabel(projectId)) {
      await sendResponse(req, res, error(404, 'not found'));
      return;
    }
    if (isolated && !SAFE_METHODS.has(req.method ?? 'GET')) {
      const site = req.headers['sec-fetch-site'];
      if ((site !== undefined && site !== 'same-origin') || (req.headers.origin !== undefined && req.headers.origin !== deckOf(projectId))) {
        await sendResponse(req, res, error(403, 'cross-origin write rejected'));
        return;
      }
    }
    if (!match[2]) {
      res.writeHead(302, { Location: `${base}/${url.search}` });
      res.end();
      return;
    }
    const rest = match[2].slice(1);
    const secure = (deckOrigin ?? publicUrl).startsWith('https://') || config.secureCookies;
    const cookiePath = projectCookiePath(projectId);
    const deny = (calling: Calling) => {
      const status = calling.via === 'none' || calling.via === 'expired' ? 401 : 403;
      const response = error(status, status === 401 ? 'sign in required' : 'access denied');
      const clear = calling.via === 'cookie' || calling.via === 'expired';
      return sendResponse(req, res, clear ? { ...response, headers: { ...response.headers, 'Set-Cookie': cookieHeader(projectCookieName(projectId), '', { maxAge: 0, secure, path: cookiePath }) } } : response);
    };
    const redeemTicket = async (rawTicket: string): Promise<{ access: ProjectAccess; sid: string; setCookie: string } | { status: 401 | 403; message: string }> => {
      const claims = verifyProjectTicket(ticketSecret, rawTicket, projectId, 'ticket');
      const now = Date.now();
      for (const [nonce, exp] of usedTickets) if (exp <= now) usedTickets.delete(nonce);
      if (!claims || usedTickets.has(claims.n)) return { status: 401, message: 'this link has expired, open the deck again from the dashboard' };
      usedTickets.set(claims.n, claims.exp);
      const found = await store.getAccess(claims.sid, projectId).catch(() => null);
      const access = found && found.user.id === claims.uid ? found : null;
      if (!access) return { status: 403, message: 'access denied' };
      const setCookie = cookieHeader(projectCookieName(projectId), ticketFor(access, claims.sid, 'project', config.projectCookieTtlMs), {
        maxAge: Math.floor(config.projectCookieTtlMs / 1000),
        secure,
        path: cookiePath,
      });
      return { access, sid: claims.sid, setCookie };
    };
    if (rest === '.auth') {
      const redeemed = await redeemTicket(url.searchParams.get('ticket') ?? '');
      if ('status' in redeemed) {
        await sendResponse(req, res, error(redeemed.status, redeemed.message));
        return;
      }
      res.writeHead(302, {
        Location: `${base}/index.html${rawQueryWithout(url.search, 'ticket')}`,
        'Set-Cookie': redeemed.setCookie,
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store',
      });
      res.end();
      return;
    }
    if (!deck && deckOrigin) {
      const auth = await currentUser(req, store, config.secureCookies);
      if (!auth) {
        await sendResponse(req, res, error(401, 'sign in required'));
        return;
      }
      const access = await store.getAccess(auth.tokenHash, projectId);
      if (!access) {
        await sendResponse(req, res, error(403, 'access denied'));
        return;
      }
      const query = rawQueryWithout(url.search, 'ticket').replace(/^\?/, '&');
      res.writeHead(302, {
        Location: `${deckOf(projectId)}${base}/.auth?ticket=${encodeURIComponent(ticketFor(access, auth.tokenHash, 'ticket', TICKET_TTL_MS))}${query}`,
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      });
      res.end();
      return;
    }
    const directTicket = deck && req.method === 'GET' && rest.toLowerCase() === 'index.html' && url.searchParams.has('ticket') ? url.searchParams.get('ticket') ?? '' : null;
    let ticketSid: string | null = null;
    let extraAuthHeaders: Record<string, string> = {};
    let first: Calling;
    if (directTicket !== null) {
      const redeemed = await redeemTicket(directTicket);
      if ('status' in redeemed) {
        await sendResponse(req, res, error(redeemed.status, redeemed.message));
        return;
      }
      first = { access: redeemed.access, via: 'cookie' };
      ticketSid = redeemed.sid;
      extraAuthHeaders = { 'Set-Cookie': redeemed.setCookie, 'Referrer-Policy': 'no-referrer' };
    } else {
      first = await projectCaller(req, projectId, deck);
      if (!first.access) return deny(first);
    }
    if (!first.access) return deny(first);
    const firstAccess = first.access;
    const limited = isLimited(firstAccess.user);
    await enter(firstAccess.user.id, limited, req, res);
    const isJson = (req.headers['content-type'] ?? '').toLowerCase().includes('application/json');
    const limit = isJson && limited ? GUEST_JSON_MAX : req.method === 'PUT' ? config.uploadMaxBytes : JSON_MAX;
    let body: Buffer;
    try {
      body = await readBody(req, limit);
    } catch {
      await sendResponse(req, res, limited && rest === '.session/op' ? error(507, STORAGE_FULL) : error(413, 'the body is too large'));
      return;
    }
    if (/^\.copy(\/|$)/.test(rest)) {
      const userId = firstAccess.user.id;
      const call = { method: req.method ?? 'GET', rest, body, headers: req.headers, origin: deckOf(projectId), userId, projectId };
      await sendResponse(req, res, await serveCopy(grants, { ...call, canRead: async (id) => !!(await store.getAccessForUser(userId, id)), dirOf: (id) => pool.projectDir(id) }));
      return;
    }
    const role = firstAccess.role;
    const reading = req.method === 'GET' || req.method === 'HEAD';
    if (!reading && (canEdit(role) || rest.startsWith('.session/comments'))) await storage?.takeRequest(projectId, rest, body);
    const lease = () => pool.lease(projectId, firstAccess.project.slug, firstAccess.project.themeVersion, async (session): Promise<Calling | null> => {
      const again: Calling = ticketSid !== null
        ? await store.getAccess(ticketSid, projectId).then(
            (found) => ({ access: found && found.user.id === firstAccess.user.id ? found : null, via: 'cookie' as const }),
            () => ({ access: null, via: 'cookie' as const }),
          )
        : await projectCaller(req, projectId, deck);
      if (!again.access || again.access.role !== role) return again;
      const caller: Caller = { userId: again.access.user.id, name: again.access.user.name, role: again.access.role, avatarUrl: again.access.user.avatarUrl, direct: true };
      const query = url.search.startsWith('?') ? url.search.slice(1) : '';
      await pass(caller.userId);
      const response = await session!.handle(toProjectRequest(req, url.pathname, query, body), rest, caller);
      const headers = isolated ? framedBy(response.headers, `'self' ${dashboardOrigin}`) : protect(response.headers);
      await sendResponse(req, res, { ...response, headers: { ...headers, ...extraAuthHeaders, 'x-edit-command': '1' } });
      return null;
    }, true, reading);
    const denied = reading ? await lease() : await admit(projectId, lease);
    if (denied) return deny(denied);
  }

  function protect(headers: Record<string, string>): Record<string, string> {
    if (deckOrigin || Object.keys(headers).some((k) => k.toLowerCase() === 'content-security-policy')) return headers;
    return { ...headers, 'Content-Security-Policy': SHARED_ORIGIN_CSP };
  }

  async function serveShowRoute(req: IncomingMessage, res: ServerResponse, url: URL, match: RegExpExecArray, face: Face): Promise<void> {
    const address = device ? null : addressOf(req);
    if (address !== null) {
      shows.enter(address, res);
      await pass(address);
    }
    const home = showOrigin ?? deckOrigin;
    const showToken = decodeURIComponent(match[1]);
    const gone = (): Promise<void> => sendResponse(req, res, /^\/(index\.html)?$/.test(match[2] ?? '/') ? { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, body: DEAD_SHOW } : error(404, 'show link not found'));
    if (face === 'dashboard' && home) {
      const found = isWildcardOrigin(home) ? await store.getByShowToken(showToken) : null;
      if (isWildcardOrigin(home) && !found) return gone();
      res.writeHead(302, { Location: `${found ? projectOrigin(home, found.id) : home}${url.pathname}${url.search}`, 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    if (face === 'deck' && showOrigin) {
      await sendResponse(req, res, error(404, 'show links are served from their own origin'));
      return;
    }
    const label = isWildcardOrigin(home) ? labelAt(req, home) : null;
    if (isWildcardOrigin(home) && !label) {
      await sendResponse(req, res, error(404, 'not found'));
      return;
    }
    if (!match[2]) {
      res.writeHead(302, { Location: `/s/${encodeURIComponent(showToken)}/${url.search}` });
      res.end();
      return;
    }
    const project = await store.getByShowToken(showToken);
    if (!project || (label && projectLabel(project.id) !== label)) {
      await gone();
      return;
    }
    await pool.lease(project.id, project.slug, project.themeVersion, async (session) => {
      const again = await store.getByShowToken(showToken);
      if (again?.id !== project.id) return gone();
      const caller: Caller = { userId: `show:${showToken}`, name: 'Show', role: 'show', direct: true };
      const query = url.search.startsWith('?') ? url.search.slice(1) : '';
      if (address !== null) await pass(address);
      const response = await session!.handle(toProjectRequest(req, url.pathname, query, Buffer.alloc(0)), match[2].slice(1), caller);
      await sendResponse(req, res, { ...response, headers: protect(response.headers) });
    }, true, true);
  }

  const keyDigest = options.key ? digest(options.key) : null;
  const holdsKey = (req: IncomingMessage) => !keyDigest || timingSafeEqual(digest(String(req.headers[APP_KEY_HEADER] ?? '')), keyDigest);

  async function onRequest(req: IncomingMessage, res: ServerResponse, face: Face): Promise<void> {
    if (!holdsKey(req)) {
      writeJson(res, 403, { error: 'access denied' }, { Connection: 'close' });
      return;
    }
    requested = performance.now();
    if (closing) {
      writeJson(res, 503, { error: 'the server is shutting down' }, { Connection: 'close' });
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = url.pathname;

    if (face === 'dashboard' && pathname.startsWith('/api/')) {
      try {
        await handleApi(req, res, url);
      } catch (e) {
        const { status, message } = answerTo(e, req, res);
        writeJson(res, status, { error: message });
      }
      return;
    }

    const projectRoute = face === 'show' ? null : /^\/p\/([^/]+)(\/.*)?$/.exec(pathname);
    if (projectRoute) {
      try {
        await serveProjectRoute(req, res, url, projectRoute, face === 'deck');
      } catch (e) {
        const { status, message } = answerTo(e, req, res);
        await sendResponse(req, res, error(status, message));
      }
      return;
    }

    const showRoute = /^\/s\/([^/]+)(\/.*)?$/.exec(pathname);
    if (showRoute) {
      try {
        await serveShowRoute(req, res, url, showRoute, face);
      } catch (e) {
        const { status, message } = answerTo(e, req, res);
        await sendResponse(req, res, error(status, message));
      }
      return;
    }

    const engineRoute = face === 'dashboard' ? /^\/engine\/(.+)$/.exec(pathname) : null;
    if (engineRoute) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendResponse(req, res, error(405, 'GET'));
      const segments = segmentsOf(engineRoute[1]);
      const file = segments && (await fileInside(join(config.repoRoot, ENGINE_FOLDER), segments));
      if (!file) return sendResponse(req, res, error(404, 'not found'));
      const served = await serveFile(file, toProjectRequest(req, pathname, '', Buffer.alloc(0)), Infinity, /\.[0-9a-f]{16}\.(?:gz|mjs)$/.test(file));
      await sendResponse(req, res, { ...served, headers: { ...served.headers, 'Access-Control-Allow-Origin': '*', 'Cache-Control': served.headers['Cache-Control'].replace('private', 'public') } });
      return;
    }

    if (face === 'dashboard') {
      const signedOut = githubEnabled && !config.devAuth && (pathname === '/' || pathname === '/login') && !(await currentUser(req, store, config.secureCookies).catch(() => true));
      if ((signedOut && serveStaticSpa(req, res, config.webDistDir, LANDING)) || serveStaticSpa(req, res, config.webDistDir, pathname)) return;
    }

    writeJson(res, 404, { error: 'not found' });
  }

  const listen = async (port: number, face: Face): Promise<{ server: Server; port: number }> => {
    const server = createServer((req, res) => {
      endWhenStalled(req, res);
      void onRequest(req, res, face).catch((e) => {
        log(`request failed: ${(e as Error).stack}`);
        if (!res.headersSent) writeJson(res, 500, { error: 'internal server error' });
        else res.destroy();
      });
    });
    server.headersTimeout = 20_000;
    server.requestTimeout = REQUEST_MS;
    server.timeout = 2 * CHECK_MS;
    const listenOn = (at: number) =>
      new Promise<void>((done, fail) => {
        server.once('error', fail);
        server.listen(at, config.host, () => {
          server.removeListener('error', fail);
          done();
        });
      });
    await listenOn(port).catch((e: NodeJS.ErrnoException) => {
      if (!device || port === 0 || e.code !== 'EADDRINUSE') throw e;
      return listenOn(0);
    });
    return { server, port: (server.address() as { port: number }).port };
  };

  const main = await listen(config.port, 'dashboard');
  const url = `http://${config.host}:${main.port}`;
  publicUrl = publicUrl.replace(/:0$/, `:${main.port}`);
  dashboardOrigin = new URL(publicUrl).origin;
  const deckListener = config.deckPort === null ? null : await listen(config.deckPort, 'deck');
  if (deckListener) deckOrigin = config.deckOrigin?.replace(/:0$/, `:${deckListener.port}`) ?? `http://${config.host}:${deckListener.port}`;
  if (!isWildcardOrigin(deckOrigin)) {
    log(
      `all decks are served from one shared origin, ${deckOrigin ?? `${dashboardOrigin}, the origin of the dashboard`}. To serve each project from an origin of its own, set TYCHO_TALK_DECK_PORT, and set TYCHO_TALK_DECK_ORIGIN to a wildcard such as https://*.decks.example.org or https://*-deck.example.org with DNS records and a certificate for it.`,
    );
  }
  const showListener = config.showPort === null ? null : await listen(config.showPort, 'show');
  if (showListener) showOrigin = config.showOrigin ?? `http://${config.host}:${showListener.port}`;
  const servers = [main, deckListener, showListener].flatMap((listener) => (listener ? [listener.server] : []));

  const shutDown = async (): Promise<void> => {
    closing = true;
    thumbs.close();
    clearInterval(purger);
    sync?.stop();
    const stopped = Promise.all(servers.map((server) => new Promise<void>((done) => server.close(() => done()))));
    const force = setTimeout(() => servers.forEach((server) => server.closeAllConnections()), 300);
    force.unref();
    const exported = exportsQueue.drain({ stop: device !== null });
    await Promise.allSettled(cloning);
    await gitAutoBackup.stop();
    await purging.catch(() => {});
    await verifier.close();
    await exported;
    await pool.closeAll();
    await stopped;
    await sync?.close();
    clearTimeout(force);
  };

  return {
    server: main.server,
    url,
    port: main.port,
    deckServer: deckListener?.server ?? null,
    deckPort: deckListener?.port ?? null,
    deckOrigin,
    showServer: showListener?.server ?? null,
    showPort: showListener?.port ?? null,
    showOrigin,
    store,
    sync,
    pool,
    exportsQueue,
    gitAutoBackup,
    verifier,
    purgeDeleted,
    close: () => (shutting ??= shutDown()),
  };
}
