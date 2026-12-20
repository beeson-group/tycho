import { createHash } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { extname } from 'node:path';
import { error, MIME, type Response } from '../../src/edit/http.ts';
import { statProjectFile } from './files.ts';

export const GRANT_TTL_MS = 24 * 60 * 60 * 1000;
export const GRANT_PATHS = 200;
export const USER_GRANTS = 50;
const PATH_MAX = 1024;
const NUMBER = /^[0-9a-f]{32}$/;
const RAW_CSP = "default-src 'none'; sandbox";

type Grant = { userId: string; projectId: string; paths: Set<string>; expires: number };

const hashOf = (number: string): string => createHash('sha256').update(number).digest('hex');

export class CopyGrants {
  private readonly byHash = new Map<string, Grant>();
  private readonly byUser = new Map<string, string[]>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  add(number: string, userId: string, projectId: string, paths: string[]): boolean {
    if (!NUMBER.test(number) || paths.length > GRANT_PATHS) return false;
    const hash = hashOf(number);
    const there = this.byHash.get(hash);
    if (there && there.userId !== userId) return false;
    this.prune();
    const kept = (this.byUser.get(userId) ?? []).filter((h) => h !== hash);
    kept.push(hash);
    while (kept.length > USER_GRANTS) this.byHash.delete(kept.shift()!);
    this.byUser.set(userId, kept);
    this.byHash.set(hash, { userId, projectId, paths: new Set(paths), expires: this.now() + GRANT_TTL_MS });
    return true;
  }

  find(number: string, userId: string, path: string): string | null {
    if (!NUMBER.test(number)) return null;
    const grant = this.byHash.get(hashOf(number));
    if (!grant || grant.expires <= this.now() || grant.userId !== userId || !grant.paths.has(path)) return null;
    return grant.projectId;
  }

  private prune(): void {
    const now = this.now();
    for (const [userId, hashes] of this.byUser) {
      const live = hashes.filter((h) => {
        const g = this.byHash.get(h);
        if (g && g.expires > now) return true;
        this.byHash.delete(h);
        return false;
      });
      if (live.length) this.byUser.set(userId, live);
      else this.byUser.delete(userId);
    }
  }
}

export type CopyCall = {
  method: string;
  rest: string;
  body: Buffer;
  headers: IncomingHttpHeaders;
  origin: string;
  userId: string;
  projectId: string;
  canRead(projectId: string): Promise<boolean>;
  dirOf(projectId: string): string;
};

const NOT_FOUND = (): Response => error(404, 'not found');

function bodyOf(body: Buffer): { grant: string; paths: string[] } | null {
  try {
    const o = JSON.parse(body.toString('utf8'));
    if (typeof o?.grant !== 'string' || !Array.isArray(o.paths) || o.paths.length > GRANT_PATHS) return null;
    if (!o.paths.every((p: unknown) => typeof p === 'string' && p.length > 0 && p.length <= PATH_MAX)) return null;
    return { grant: o.grant, paths: o.paths };
  } catch {
    return null;
  }
}

function fileOf(path: string): string | null {
  try {
    return path
      .split(/[?#]/)[0]
      .split('/')
      .map((p) => decodeURIComponent(p))
      .join('/');
  } catch {
    return null;
  }
}

export async function serveCopy(grants: CopyGrants, call: CopyCall): Promise<Response> {
  if (call.rest === '.copy') {
    if (call.method !== 'POST') return NOT_FOUND();
    const site = call.headers['sec-fetch-site'];
    if ((site !== undefined && site !== 'same-origin') || (call.headers.origin !== undefined && call.headers.origin !== call.origin))
      return error(403, 'cross-origin write rejected');
    const asked = bodyOf(call.body);
    if (!asked || !grants.add(asked.grant, call.userId, call.projectId, asked.paths)) return NOT_FOUND();
    return { status: 204, headers: { 'Cache-Control': 'no-store' } };
  }
  const m = /^\.copy\/([^/]+)\/([^/]+)$/.exec(call.rest);
  if (!m || (call.method !== 'GET' && call.method !== 'HEAD')) return NOT_FOUND();
  let path: string;
  try {
    path = decodeURIComponent(m[2]);
  } catch {
    return NOT_FOUND();
  }
  const source = grants.find(m[1], call.userId, path);
  const rel = source && fileOf(path);
  if (!source || !rel || !(await call.canRead(source).catch(() => false))) return NOT_FOUND();
  const file = await Promise.resolve()
    .then(() => statProjectFile(call.dirOf(source), rel))
    .catch(() => null);
  if (!file) return NOT_FOUND();
  return {
    status: 200,
    headers: {
      'Content-Type': MIME[extname(file.rel).toLowerCase()] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': RAW_CSP,
      'X-Content-Type-Options': 'nosniff',
    },
    body: { file: file.full, start: 0, end: file.size - 1 },
  };
}
