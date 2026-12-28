import { spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Authority } from '../session/authority.ts';
import type { CommentsOptions } from './comments.ts';
import { renameRetriedSync } from './disk.ts';
import type { HistoryOptions } from './history.ts';
import { error, json, serveFile, type Request, type Response } from './http.ts';
import { printed } from '../../scripts/figures.mjs';
import { hostPolicy } from './policy.ts';
import { cleanName, GUEST_MEDIA_MAX, MEDIA_MAX, openProject, type ProjectSession } from './project.ts';
import { ADDRESS_RULE, loadConfig, relayAddress, RelayLink, saveConfig, Taken } from './relay.ts';

export { cleanName, GUEST_MEDIA_MAX, MEDIA_MAX };
export const DEFAULT_PORT = 8765;
const JSON_MAX = 16 * 1024 * 1024;
const LOCK_WAIT = Number(process.env.TYCHO_TALK_LOCK_TIMEOUT_MS) || 2000;
const END_WAIT = Number(process.env.TYCHO_TALK_END_WAIT_MS) || 1000;
const CLOSE_WAIT = 200;
const TOLD_WAIT = 3000;

export type StartOptions = {
  folder?: string;
  port?: number;
  relay?: string;
  log?: (message: string) => void;
  history?: Omit<HistoryOptions, 'now' | 'clock' | 'log'>;
  comments?: Omit<CommentsOptions, 'now' | 'log'>;
  exportPptx?: (folder: string, mode: 'dark' | 'light') => Promise<void>;
};

export type Running = {
  url: string;
  port: number;
  key: string;
  root: string;
  authority: Authority;
  link: () => string | null;
  close: () => Promise<number>;
  unwritten: Promise<number>;
};

export type Found = { url: string; port: number; key: string };

export class AlreadyRunning extends Error {
  readonly found: Found;
  constructor(found: Found) {
    super(`the edit command already runs for this folder at ${found.url}`);
    this.found = found;
  }
}

type Lock = { pid: number; port: number; root: string };

async function holderOf(file: string, root: string, key: string, log: (message: string) => void): Promise<Found | null> {
  let lock: Lock;
  try {
    lock = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  if (!Number.isInteger(lock?.pid) || !Number.isInteger(lock?.port) || lock.root !== root || lock.pid === process.pid) return null;
  try {
    process.kill(lock.pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') return null;
  }
  const url = `http://127.0.0.1:${lock.port}/${key}/`;
  try {
    const answer = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(LOCK_WAIT) });
    await answer.body?.cancel();
    return answer.status === 302 ? { url, port: lock.port, key } : null;
  } catch (e) {
    if ((e as Error).name !== 'TimeoutError') return null;
    log(`the edit command of process ${lock.pid} has this folder open and does not answer. Bring it back to the front, or end it`);
    return { url, port: lock.port, key };
  }
}

function savedKey(root: string, name: 'key' | 'guest-key'): string | null {
  try {
    const key = readFileSync(join(root, '.session', name), 'utf8').trim();
    return /^[A-Za-z0-9_-]{22,128}$/.test(key) ? key : null;
  } catch {
    return null;
  }
}

const newKey = (): string => randomBytes(16).toString('base64url');

function saveKey(root: string, name: 'key' | 'guest-key', key: string): string {
  const dir = join(root, '.session');
  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(join(dir, '.gitignore'), '*\n', { flag: 'wx' });
  } catch {}
  writeFileSync(join(dir, name), `${key}\n`, { mode: 0o600 });
  return key;
}

function forgetGuestKey(root: string): string | null {
  const file = join(root, '.session', 'guest-key');
  try {
    rmSync(file, { force: true });
    return null;
  } catch (e) {
    try {
      writeFileSync(file, '');
      return null;
    } catch {
      return (e as Error).message;
    }
  }
}

function savedPort(root: string): number | null {
  try {
    const port = Number(readFileSync(join(root, '.session', 'port'), 'utf8').trim());
    return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
  } catch {
    return null;
  }
}

function exportPptx(folder: string, mode: 'dark' | 'light'): Promise<void> {
  const script = ['scripts/export-pptx.mjs', '../scripts/export-pptx.mjs'].map((path) => fileURLToPath(new URL(path, import.meta.url))).find((path) => existsSync(path));
  if (!script) return Promise.reject(new Error('the exporter of PowerPoint files is missing from the theme'));
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [script, '--mode', mode, 'index.html', 'slides.pptx'], { cwd: folder, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr = (stderr + chunk).slice(-2000)));
    child.once('error', fail);
    child.once('exit', (code) => (code === 0 ? done() : fail(new Error(stderr.trim().split('\n').at(-1) || `the export exited with ${code}`))));
  });
}

const isJson = (request: Request) => (request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() === 'application/json';

function fromAnotherSite(method: string, headers: Record<string, string>): boolean {
  const site = headers['sec-fetch-site'];
  if (site === undefined) return headers.origin !== undefined && headers.origin !== `http://${headers.host}`;
  if (site === 'same-origin' || site === 'none') return false;
  return method !== 'GET' || headers['sec-fetch-mode'] !== 'navigate' || headers['sec-fetch-dest'] !== 'document';
}

export async function start(options: StartOptions = {}): Promise<Running> {
  const tell = options.log ?? ((m: string) => process.stderr.write(`${m}\n`));
  const log = (m: string) => tell(printed(m));
  const root = realpathSync.native(resolve(options.folder ?? '.'));
  const key = savedKey(root, 'key') ?? saveKey(root, 'key', newKey());
  const lockFile = join(root, '.session', 'lock');
  const earlier = await holderOf(lockFile, root, key, log);
  if (earlier) throw new AlreadyRunning(earlier);

  let port = 0;
  let relay: RelayLink | null = null;
  let guestKey: string | null = null;
  let endedKeyOnDisk = false;
  let closed = false;
  let relayQueue: Promise<unknown> = Promise.resolve();
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const run = relayQueue.then(task, task);
    relayQueue = run.catch(() => {});
    return run;
  };

  let project!: ProjectSession;

  async function share(request: Request): Promise<Response> {
    if (!request.direct) return error(403, 'only the host can share a session');
    if (request.method === 'GET') return json(200, { link: relay?.active ? relay.link : null });
    if (request.method === 'DELETE') {
      return serial(async () => {
        guestKey = null;
        const failed = forgetGuestKey(root);
        endedKeyOnDisk = failed !== null;
        const told = project.people.endGuests();
        if (relay) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([told, new Promise((done) => (timer = setTimeout(done, END_WAIT)))]);
          clearTimeout(timer);
        }
        await relay?.stop(project.people.endedBy());
        relay = null;
        if (failed === null) return json(200, { link: null });
        const message = 'the session has ended, but the file .session/guest-key of the talk folder could not be deleted. Delete this file, since the earlier link may work again after a restart of the edit command.';
        log(`${message} (${failed})`);
        return json(200, { link: null, error: message });
      });
    }
    if (request.method !== 'POST') return error(405, 'GET, POST, or DELETE');
    if (!isJson(request)) return error(415, 'the body must be application/json');
    let body: { relay?: unknown; secret?: unknown };
    try {
      body = JSON.parse(request.body.toString('utf8') || '{}');
    } catch {
      return error(400, 'the body is not JSON');
    }
    const saved = loadConfig();
    const address = relayAddress(body.relay ?? saved.relay);
    const secret = body.secret ?? (address !== null && address === relayAddress(saved.relay) ? saved.secret : undefined);
    if (!address) return json(400, { link: null, error: ADDRESS_RULE });
    if (secret === undefined) return json(400, { link: null, error: 'a new address of the relay needs the secret' });
    if (typeof secret !== 'string' || secret.length < 16) return json(400, { link: null, error: 'the secret has fewer than 16 characters' });
    return serial(async () => {
      try {
        await connect(address, secret);
      } catch (e) {
        return json(e instanceof Taken ? 409 : 502, { link: null, error: (e as Error).message });
      }
      if (body.relay !== undefined || body.secret !== undefined) saveConfig({ relay: address, secret });
      return json(200, { link: relay!.link });
    });
  }

  async function connect(address: string, secret: string): Promise<void> {
    if (relay && relay.relay !== address) void project.people.endGuests();
    await relay?.stop();
    relay = null;
    if (closed) throw new Error('the edit command is stopping');
    guestKey ??= endedKeyOnDisk ? null : savedKey(root, 'guest-key');
    if (!guestKey) {
      guestKey = newKey();
      try {
        saveKey(root, 'guest-key', guestKey);
        endedKeyOnDisk = false;
      } catch (e) {
        log(`the link is not kept after a restart of the edit command, since .session/guest-key could not be written: ${(e as Error).message}`);
      }
    }
    const shared = guestKey;
    const next = new RelayLink(address, secret, shared, (request) => handle(request, shared), log, { file: join(root, '.session', 'relay.json'), folder: root });
    await next.start();
    if (closed) {
      await next.stop();
      throw new Error('the edit command is stopping');
    }
    relay = next;
  }

  project = openProject({
    root,
    managed: false,
    history: options.history,
    comments: options.comments,
    log,
    onShare: share,
  });

  type PptxJob = { running: boolean; error: string | null };
  let pptx: PptxJob | null = null;
  async function exportApi(request: Request): Promise<Response> {
    if (!request.direct) return error(403, 'only the host can export to PowerPoint');
    if (request.method === 'GET') {
      if (!pptx) return error(404, 'no export to PowerPoint has started');
      if (pptx.running) return json(202, { running: true });
      if (pptx.error) return error(500, pptx.error);
      const served = await serveFile(join(root, 'slides.pptx'), request);
      return { ...served, headers: { ...served.headers, 'Content-Type': 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'Content-Disposition': 'attachment; filename="slides.pptx"' } };
    }
    if (request.method !== 'POST') return error(405, 'GET or POST');
    const mode = new URLSearchParams(request.query).get('mode');
    if (mode !== 'dark' && mode !== 'light') return error(400, 'mode must be dark or light');
    if (pptx?.running) return error(409, 'a PowerPoint file is already being written, wait until it is done');
    const job: PptxJob = { running: true, error: null };
    pptx = job;
    (options.exportPptx ?? exportPptx)(root, mode).then(
      () => (job.running = false),
      (e) => ((job.running = false), (job.error = (e as Error).message)),
    );
    return json(202, { running: true });
  }

  async function handle(request: Request, ownKey: string): Promise<Response> {
    const prefix = `/${ownKey}/`;
    if (!request.path.startsWith(prefix)) return error(404, 'not found');
    const rest = request.path.slice(prefix.length);
    const response = rest === '.session/pptx' ? await exportApi(request) : await project.handle(request, rest);
    const guard: Record<string, string> = { 'Content-Security-Policy': hostPolicy(), ...(response.status < 400 && { 'X-Content-Type-Options': 'nosniff' }) };
    return { ...response, headers: { ...guard, ...response.headers, 'x-edit-command': '1' } };
  }

  async function onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = req.url ?? '/';
    const q = url.indexOf('?');
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(', ') : v;
    if (headers.host !== `127.0.0.1:${port}` && headers.host !== `localhost:${port}`) return send(req, res, error(403, 'the Host header is not this computer'));
    if (fromAnotherSite(req.method ?? 'GET', headers)) return send(req, res, error(403, 'a page of another site cannot use the edit command'));
    const limit = req.method === 'PUT' ? MEDIA_MAX : JSON_MAX;
    const chunks: Buffer[] = [];
    let length = 0;
    if (Number(headers['content-length'] ?? 0) > limit) return send(req, res, error(413, 'the body is too large'), true);
    try {
      for await (const chunk of req) {
        length += (chunk as Buffer).length;
        if (length > limit) return send(req, res, error(413, 'the body is too large'), true);
        chunks.push(chunk as Buffer);
      }
    } catch {
      res.destroy();
      return;
    }
    const request: Request = { method: req.method ?? 'GET', path: q < 0 ? url : url.slice(0, q), query: q < 0 ? '' : url.slice(q + 1), headers, body: Buffer.concat(chunks), direct: true };
    let response: Response;
    try {
      response = await handle(request, key);
    } catch (e) {
      log(`a request failed: ${(e as Error).message}`);
      response = error(500, 'the request failed');
    }
    send(req, res, response);
  }

  function send(req: IncomingMessage, res: ServerResponse, response: Response, close = false): void {
    if (res.headersSent || res.destroyed) return;
    const headers = { ...response.headers };
    const b = response.body;
    if (close) headers.Connection = 'close';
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
      res.on('close', () => stream.destroy());
      stream.pipe(res, { end: false });
      return;
    }
    const bytes = b === undefined ? Buffer.alloc(0) : Buffer.isBuffer(b) ? b : Buffer.from(b);
    headers['Content-Length'] = String(bytes.length);
    res.writeHead(response.status, headers);
    res.end(head ? undefined : bytes);
  }

  const server = createServer((req, res) =>
    onRequest(req, res).catch((e) => {
      log(`a request failed: ${(e as Error).message}`);
      res.destroy();
    }),
  );
  server.headersTimeout = 20_000;
  server.requestTimeout = 120_000;
  const takenOrReservedByWindows = (code?: string) => code === 'EADDRINUSE' || code === 'EACCES';
  const ports = options.port !== undefined ? [options.port] : [...new Set([savedPort(root) ?? DEFAULT_PORT, DEFAULT_PORT, 0])];
  try {
    await new Promise<void>((done, fail) => {
      const tryListen = (i: number) => {
        server.once('error', (e: NodeJS.ErrnoException) => {
          if (takenOrReservedByWindows(e.code) && i + 1 < ports.length) tryListen(i + 1);
          else fail(e);
        });
        server.listen(ports[i], '127.0.0.1', () => {
          server.removeAllListeners('error');
          done();
        });
      };
      tryListen(0);
    });
  } catch (e) {
    await project.close();
    throw e;
  }
  port = (server.address() as { port: number }).port;
  const lock = JSON.stringify({ pid: process.pid, port, root } satisfies Lock);
  try {
    writeFileSync(lockFile, lock, { flag: 'wx' });
  } catch {
    const other = await holderOf(lockFile, root, key, log);
    if (other && other.port !== port) {
      await project.close();
      await new Promise((done) => server.close(done));
      throw new AlreadyRunning(other);
    }
    const tmp = `${lockFile}.${randomBytes(6).toString('hex')}.tmp`;
    writeFileSync(tmp, lock);
    renameRetriedSync(tmp, lockFile);
  }
  const unlock = () => {
    try {
      if (readFileSync(lockFile, 'utf8') === lock) unlinkSync(lockFile);
    } catch {}
  };
  try {
    writeFileSync(join(root, '.session', 'port'), `${port}\n`);
  } catch {}

  if (options.relay) {
    const address = relayAddress(options.relay);
    const saved = loadConfig();
    const secret = process.env.TYCHO_TALK_RELAY_SECRET || process.env.SLIDES_RELAY_SECRET || (address !== null && address === relayAddress(saved.relay) ? saved.secret : undefined);
    if (!address) log(`${ADDRESS_RULE}, and the session is not shared`);
    else if (!secret || secret.length < 16) log('the secret of the relay is not set, and the session is not shared');
    else void serial(() => connect(address, secret)).then(() => log(`shared at ${relay!.link}`), (e) => log(`the session is not shared: ${(e as Error).message}`));
  }

  let closing: Promise<number> | null = null;
  return {
    url: `http://127.0.0.1:${port}/${key}/`,
    port,
    key,
    root,
    authority: project.authority,
    link: () => (relay?.active ? relay.link : null),
    unwritten: project.unwritten,
    close: () =>
      (closing ??= (async () => {
        closed = true;
        unlock();
        const all = await project.close({
          closeWaitMs: CLOSE_WAIT,
          toldWaitMs: TOLD_WAIT,
          afterFlush: async () => {
            await Promise.race([serial(async () => {
              await relay?.stop(project.people.endedBy());
              if (endedKeyOnDisk) forgetGuestKey(root);
            }), new Promise((done) => setTimeout(done, 2500))]);
          },
        });
        await new Promise<void>((done) => {
          server.close(() => done());
          setTimeout(() => {
            server.closeAllConnections();
          }, 300);
        });
        return all;
      })()),
  };
}
