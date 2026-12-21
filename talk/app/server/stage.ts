import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { error, fileInside, sameName, segmentsOf, serveFile, type Overlays, type Request, type Response } from '../../src/edit/http.ts';

const HEADER = 'x-tycho-stage';

type Folder = { root: string; html: string; tex: string | null; overlays: Overlays; token: string };

export type Staged = {
  url: string;
  open: (page: { send: (method: string, params?: Record<string, unknown>) => Promise<unknown> }) => Promise<unknown>;
  fileOf: (address: string) => Promise<string | null>;
  cleanup: () => void;
};

const folders = new Map<string, Folder>();
let listening: Promise<string> | null = null;

const refused = (): Response => error(403, 'this address is not a staged deck');

const named = (segments: string[], name: string) => segments.length === 1 && sameName(segments[0]) === sameName(name);

async function answer(folder: Folder, segments: string[], request: Request): Promise<Response> {
  const text = (body: string, type: string): Response => ({ status: 200, headers: { 'Content-Type': type, 'Cache-Control': 'no-store' }, body });
  if (named(segments, 'index.html')) return text(folder.html, 'text/html; charset=utf-8');
  if (named(segments, 'project.json')) return error(404, 'not found');
  if (named(segments, 'tex.js') && folder.tex !== null) return text(folder.tex, 'text/javascript; charset=utf-8');
  const file = await fileInside(folder.root, segments, folder.overlays);
  return file ? serveFile(file, request) : error(404, 'not found');
}

function located(address: string | undefined): { folder: Folder; segments: string[] } | null {
  let url: URL;
  try {
    url = new URL(address ?? '');
  } catch {
    return null;
  }
  const id = /^([0-9a-f]{32})\.localhost$/.exec(url.hostname)?.[1];
  const folder = url.protocol === 'http:' && !url.port && id ? folders.get(id) : undefined;
  const segments = folder ? segmentsOf(url.pathname.slice(1)) : null;
  return folder && segments ? { folder, segments } : null;
}

async function respond(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const headers = Object.fromEntries(Object.entries(req.headers).flatMap(([name, value]) => (typeof value === 'string' ? [[name, value]] : [])));
  const request: Request = { method: req.method ?? '', path: '', query: '', headers, body: Buffer.alloc(0), direct: true };
  let response: Response;
  try {
    const found = req.method === 'GET' || req.method === 'HEAD' ? located(req.url) : null;
    response = found && headers[HEADER] === found.folder.token ? await answer(found.folder, found.segments, request) : refused();
  } catch {
    response = error(404, 'not found');
  }
  const body = response.body;
  const file = body && typeof body === 'object' && !Buffer.isBuffer(body) ? body : null;
  const length = file ? Math.max(0, file.end - file.start + 1) : body === undefined ? 0 : Buffer.byteLength(body as Buffer | string);
  res.writeHead(response.status, { ...response.headers, 'Content-Length': String(length) });
  if (req.method === 'HEAD' || !length) {
    res.end();
  } else if (file) {
    const stream = createReadStream(file.file, { start: file.start, end: file.end });
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  } else {
    res.end(body);
  }
}

export function stageProxy(): Promise<string> {
  listening ??= new Promise<string>((done, fail) => {
    const server = createServer((req, res) => void respond(req, res));
    server.on('connect', (_req, socket) => socket.on('error', () => socket.destroy()).end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n'));
    server.on('upgrade', (_req, socket) => socket.destroy());
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      server.unref();
      done(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });
  }).catch((e) => {
    listening = null;
    throw e;
  });
  return listening;
}

export function stage(root: string, html: string, tex: string | null, overlays: Overlays): Staged {
  const id = randomBytes(16).toString('hex');
  const token = randomBytes(24).toString('base64url');
  const folder = { root, html, tex, overlays, token };
  folders.set(id, folder);
  return {
    url: `http://${id}.localhost/index.html`,
    open: (page) => page.send('Network.setExtraHTTPHeaders', { headers: { [HEADER]: token } }),
    fileOf: async (address) => {
      const found = located(address);
      if (found?.folder !== folder || named(found.segments, 'index.html') || named(found.segments, 'project.json') || named(found.segments, 'tex.js'))
        return null;
      return fileInside(root, found.segments, overlays);
    },
    cleanup: () => folders.delete(id),
  };
}
